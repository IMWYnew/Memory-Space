/* == 12-depth.js == 纵深碎片视图 + draw() 主循环 + 空态/进度条 + 堆叠位次（原 app.js:1802-2195）
   职责：sceneMix / depthGeometry / drawDepthScene / drawEmptyHint / drawBootProgress / draw / pileOrderOf…
   依赖：08 09 10 11（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 7.5 纵深碎片视图 ----------------
   一条中轴 = 时间线。镜头沿 -z 往里走，越深越早（D7=A）。
   碎片只按"月"聚集：同一月的碎片绕自己那一站的环散开，跨月靠站的间距自然分开。
   位置由 en.seed 确定性生成 —— 每次绘制完全一样，不会抖，也点得中。 */

function sceneMix() {
  const t = clamp((performance.now() - state.sceneAt) / 900, 0, 1);
  return t * t * (3 - 2 * t);
}

/* 一团碎片的几何参数：张数越多壳越大（否则 80 张挤在 12 张的壳里）= 用户实测的"太挤"。
   三个滑杆是乘法系数，各管一件事：radius 管壳、gap 管前后抖、size 管卡片尺寸。 */
function depthCountScale(n) {
  const D = LAYOUT.depth;
  return clamp(Math.sqrt(Math.max(1, n) / D.countRef), D.countMin, D.countMax) * state.depthCfg.radius;
}
/* 竖向半径跟着视口宽高比走：16:9 的窗口就摊成扁椭圆，竖屏就摊成竖椭圆。
   这样"适配视口"之后上下/左右都不会再留大片空白。 */
function depthYRatio() {
  return clamp(H / Math.max(1, W), 0.5, 1) * LAYOUT.depth.aspectY;
}
function depthGeometry(mo) {
  const D = LAYOUT.depth, c = state.depthCfg;
  const n = Math.max(mo && mo.entries ? mo.entries.length : 1, 1);
  const k = depthCountScale(n);
  const R = D.radMax * k;                                    // 横向半径
  return {
    n, k, R,
    Rmin: D.radMin * k,
    // 竖半径：curve=0 走老算法（正圆/按窗口裁），curve=1 就是最扁的椭圆。
    // 插值而不是直接乘，是为了让滑杆推到底时还保留窗口比例的影响 —— 不然 16:9 的窗口
    // 在正圆档会白出一大片上下空隙。
    yR: R * (1 - c.curve * (1 - depthYRatio())),                                   // 竖向半径
    bandHalf: Math.min(D.stationGap * 0.45,                   // 前后抖动不许串到隔壁站
      D.bandZ * c.gap * (0.5 + 0.5 * k)),
    wMin: D.wMin * c.size, wMax: D.wMax * c.size
  };
}
/* 让整团正好装进视口：把横向半宽、竖向半高都投影到焦距上，取更远的那个距离 */
function depthFitDist(mo) {
  const D = LAYOUT.depth, g = depthGeometry(mo);
  const focal = cam.focal || ((H * 0.5) / Math.tan(21 * Math.PI / 180));
  const halfW = W * 0.5 * D.fitPad;
  const halfH = H * 0.5 * D.fitPad;
  const dW = (g.R * focal) / Math.max(1, halfW);
  const dH = ((g.yR + g.wMax * 0.7) * focal) / Math.max(1, halfH);
  return clamp(Math.max(dW, dH), D.camMin, D.camMax);
}

function depthTransform(en, mo) {
  // 只按自己那个月（en.month / 传入的 mo）定位：月份是纵深里唯一的边界
  const D = LAYOUT.depth, g = depthGeometry(mo);
  const rnd = mulberry32(en.seed ^ 0x9e3779b9);
  /* 方位 + 半径按"第几张"均摊（黄金角 + sqrt），不是各自乱掷：
     乱掷在几十张时必然内圈堆成一坨，边上一圈空着。 */
  const t = ((en.idx || 0) + 0.5) / g.n;
  const rad = g.Rmin + (g.R - g.Rmin) * Math.sqrt(t);
  const ang = (en.idx || 0) * D.spiral + (rnd() - 0.5) * 0.35;
  const w = g.wMin + rnd() * (g.wMax - g.wMin);
  return {
    x: Math.cos(ang) * rad,
    y: Math.sin(ang) * rad * (g.yR / g.R),
    z: mo.stationZ + (rnd() * 2 - 1) * g.bandHalf,
    w, h: w * 0.68,
    rot: (rnd() * 2 - 1) * D.tiltMax,
    quiet: true       // 碎片多，标题只给悬停/选中的那张（D9=A）
  };
}

/* 只算镜头前方这一段：纵深能拉多长就拉多长，但每帧只画看得见的那几站 */
function depthStations() {
  const D = LAYOUT.depth, eye = cam.pos.z;
  return world.stations.filter(mo => mo.stationZ <= eye - 16 && mo.stationZ >= eye - D.farWin);
}

/* 站点光环：站在轴上、正对镜头的一个圆，随透视自然收成椭圆 */
function depthRing(mo) {
  const N = 44, pts = [];
  const g = depthGeometry(mo);
  const rr = Math.max(LAYOUT.depth.ringR * 0.35, g.R * 1.05);   // 光环正好箍住这一团
  for (let i = 0; i <= N; i++) {
    const th = (i / N) * TAU;
    const p = project({ x: Math.cos(th) * rr, y: Math.sin(th) * rr * (g.yR / g.R), z: mo.stationZ });
    if (!p) return null;
    pts.push(p);
  }
  return pts;
}

function drawDepthScene() {
  const node = {};          // en.id -> { tr, p }，连线光丝用（见 37-brainlink.js）
  const D = LAYOUT.depth;
  const cz = cam.t.z;
  const mix = sceneMix();
  const vis = depthStations();
  const now = performance.now();

  // 1) 中轴：近端清楚，远端融进黑暗（起点取在镜头前面一点，不然会被甩到身后）
  const zNear = cam.pos.z - 60;
  const a = project({ x: 0, y: 0, z: zNear });
  const b = project({ x: 0, y: 0, z: cz - D.farWin });
  if (a && b) {
    const lg = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    lg.addColorStop(0, 'rgba(158,205,255,0.40)');
    lg.addColorStop(0.42, 'rgba(132,172,244,0.19)');
    lg.addColorStop(1, 'rgba(110,140,220,0.015)');
    ctx.strokeStyle = lg;
    ctx.lineWidth = 1.7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // 2) 沿轴流动的光点：时间在往里走
  const flow = 40;
  const zTop = cam.pos.z - 60, zBot = cz - D.farWin;
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < flow; i++) {
    const k = ((now * 0.00006) + i / flow) % 1;
    const p = project({ x: 0, y: 0, z: zTop + (zBot - zTop) * k });
    if (!p) continue;
    const al = Math.pow(1 - k, 1.4) * 0.5 * fogAlpha(p.z);
    ctx.fillStyle = `rgba(184,216,255,${al})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, clamp(2.4 * p.f, 0.5, 3), 0, TAU);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';

  // 3) 站点：光环 + 刻度 + 标签（月份是唯一的分界线）
  for (const mo of vis) {
    const c = project({ x: 0, y: 0, z: mo.stationZ });
    if (!c) continue;
    const fg = fogAlpha(c.z);
    const vol = monthGlow(mo);
    const isSel = state.month === mo;
    const isHov = state.hover && state.hover.kind === 'station' && state.hover.ref === mo;

    const pts = depthRing(mo);
    if (pts) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = hsl(hueOf(mo.y), 86, 74,
        clamp((isSel ? 0.52 : 0.10 + 0.26 * vol) * fg * (isHov ? 1.9 : 1), 0, 1));
      ctx.lineWidth = isSel ? 1.9 : 1.1;
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
    }

    const big = mo.m === 1;                 // 年首刻度长一截
    const tk = big ? 15 : 8;
    ctx.strokeStyle = hsl(hueOf(mo.y), 70, 72, (big ? 0.62 : 0.30) * fg);
    ctx.lineWidth = big ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(c.x - tk, c.y);
    ctx.lineTo(c.x + tk, c.y);
    ctx.moveTo(c.x, c.y - tk * 0.4);
    ctx.lineTo(c.x, c.y + tk * 0.4);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (big) {
      ctx.fillStyle = hsl(hueOf(mo.y), 70, 80, 0.72 * fg);
      ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(String(mo.y), c.x + 14, c.y - 12);
    }
    ctx.fillStyle = hsl(hueOf(mo.y), 55, 82, (isSel ? 0.95 : 0.5) * fg);
    ctx.font = '10px ui-monospace,Menlo,Consolas,monospace';
    ctx.fillText(mo.m + '月 · ' + mo.count, c.x + 14, c.y + (big ? 4 : 0));

    hits.push({ x: c.x, y: c.y, r: 18, kind: 'station', ref: mo });
  }

  // 4) 碎片：从站点炸开（D10=A 过渡动画），然后按纵深排序画
  const items = [];
  for (const mo of vis) {
    for (const en of mo.entries) {
      const tr = depthTransform(en, mo);
      if (mix < 1) {
        const m2 = 0.10 + 0.90 * mix;
        tr.x *= m2;
        tr.y *= m2;
        tr.z = mo.stationZ + (tr.z - mo.stationZ) * m2;
        tr.w *= 0.55 + 0.45 * mix;
        tr.h = tr.w * 0.68;
      }
      const p = project(tr);
      if (!p) continue;
      node[en.id] = { tr, p };        // 给连线光丝用（37-brainlink.js 的 drawBrainLinks）
      items.push({ z: p.z, en, tr, p, fn: () => drawCard(en, tr, p) });
    }
  }
  items.sort((x, y) => y.z - x.z);
  if (typeof drawBrainLinks === 'function') drawBrainLinks(node);   // 卡片之下先铺光丝
  const skipD = occludeCull(items);         // 被前面的卡完全盖住的远处卡不再画
  diagCull = 0;
  for (let i = 0; i < items.length; i++) if (!skipD[i]) items[i].fn(); else diagCull++;
  imgPump();      // 本帧摸到的缩略图才刚排队，这里补一脚：空出来的槽位立刻派下去
}

/* 空空间：一句提示，别让人对着骨架发呆。
   读回期间换成「正在读回…」+ 进度光带 —— 那 8 秒不是空，是在搬数据。 */
function drawEmptyHint() {
  if (world.entries.length) return;
  const cx = W * 0.5, cy = H * 0.5;
  const pulse = 0.74 + 0.26 * Math.sin(nowMs * 0.0011);
  const busy = booting;
  const f1 = clamp(W * 0.017, 14, 20);
  const f2 = clamp(W * 0.0105, 11, 13.5);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = `rgba(232,240,255,${0.86 * pulse})`;
  ctx.font = `500 ${f1}px "PingFang SC","Microsoft YaHei",sans-serif`;
  ctx.fillText(busy ? '正在把记忆读回来…' : '这里还是空的', cx, cy - 10);
  ctx.fillStyle = 'rgba(176,194,224,0.66)';
  ctx.font = `400 ${f2}px "PingFang SC","Microsoft YaHei",sans-serif`;
  ctx.fillText(busy ? (bootNote || '卡片会一张张亮起来，不用等全部读完')
    : '按 N 记下第一条，或者把照片直接拖进窗口', cx, cy + 18);
  if (busy) {
    /* 不确定进度也要有动静：一条轨道 + 一段来回扫的光 */
    const tw = clamp(W * 0.12, 96, 190), th = 3;
    const tx = cx - tw * 0.5, ty = cy + 42;
    ctx.fillStyle = 'rgba(150,180,230,0.20)';
    ctx.fillRect(tx, ty, tw, th);
    const span = tw * 0.34;
    const k = (Math.sin(nowMs * 0.0022) + 1) * 0.5;
    ctx.fillStyle = 'rgba(150,205,255,0.78)';
    ctx.fillRect(tx + (tw - span) * k, ty, span, th);
  }
  /* 读回错误与运行错误都写在空态下面：别只留在控制台，截图就能带走；
     「空」和「坏了」看起来必须不一样（运行错误只有非读回期才可能有）。 */
  if (bootErr || (!busy && typeof runErrText === 'function' && runErrText())) {
    ctx.fillStyle = 'rgba(255,150,150,0.92)'; ctx.font = `400 ${f2}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.fillText((bootErr ? '读回出错：' + bootErr : '运行出错：' + runErrText()), cx, cy + 44);
  }
  ctx.restore();
}

/* 读回进度条：卡片已经挂出来了，这一条告诉你"图还在补"。
   有总数就画真实比例，没总数就画来回扫的光 —— 总之别让人以为界面卡死。 */
function drawBootProgress() {
  /* booting 放掉之后图片可能还在后台补：这条要留到补完；出错也留在这里 */
  if (!booting && !bootErr && !(bootImgs.all > bootImgs.done) && !(bootImgs.eall > bootImgs.edone)) return;
  const note = bootNote || (bootErr ? '读回出错：' + bootErr
    : (booting ? '正在把记忆读回来…' : '图片补上中…'));
  const f = clamp(W * 0.0115, 11.5, 14);
  ctx.save();
  ctx.font = `400 ${f}px "PingFang SC","Microsoft YaHei",sans-serif`;
  const tw = ctx.measureText(note).width;
  const all = bootImgs.all, eall = bootImgs.eall || 0, total = eall || all;   // 进度按条目算，跟亮起来的卡片对得上
  const barW = 86;
  const padX = 12;
  const w = tw + padX * 2 + (total > 0 ? barW + 10 : 0);
  const h = f + 16;
  const x = (W - w) * 0.5;
  const y = 62;
  /* 背板 */
  const r = h * 0.5;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI * 0.5, Math.PI * 0.5);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI * 0.5, Math.PI * 1.5);
  ctx.closePath();
  ctx.fillStyle = 'rgba(10,14,24,0.62)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(150,180,230,0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();
  /* 文字 */
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(214,228,250,0.92)';
  ctx.fillText(note, x + padX, y + h * 0.5);
  /* 比例条 */
  if (total > 0) {
    const bx = x + padX + tw + 10;
    const by = y + h * 0.5 - 1.5;
    ctx.fillStyle = 'rgba(150,180,230,0.22)';
    ctx.fillRect(bx, by, barW, 3);
    const k = clamp((eall ? bootImgs.edone : bootImgs.done) / total, 0, 1);
    ctx.fillStyle = 'rgba(150,205,255,0.85)';
    ctx.fillRect(bx, by, Math.max(3, barW * k), 3);
  }
  ctx.restore();
}

/* ---------- 主绘制 ---------- */
function draw() {
  const node = {};          // en.id -> { tr, p }，月份/螺旋分支的卡片位置
  nowMs = performance.now();
  hits.length = 0;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  drawStars();
  if (state.scene === 'depth') { drawDepthScene(); drawEmptyHint(); drawBootProgress(); return; }
  if (state.scene === 'geo' && typeof drawGeoScene === 'function') { drawGeoScene(); drawEmptyHint(); drawBootProgress(); return; }
  if (state.scene === 'theme' || state.scene === 'sphere' || state.scene === 'orbit') { const sf = state.scene === 'theme' ? drawThemeScene : state.scene === 'orbit' ? (typeof drawOrbitScene === 'function' ? drawOrbitScene : null) : (typeof drawSphereScene === 'function' ? drawSphereScene : null); if (typeof sf === 'function') { sf(); drawEmptyHint(); drawBootProgress(); return; } }
  if (state.scene === 'graph') { drawGraphScene(); return; }
  drawCoil();
  drawAxis();

  const items = [];
  const push = (z, fn, en, tr, p) => items.push({ z, fn, en, tr, p });   // en/tr/p 给遮挡剔除用

  // 月节点
  for (const mo of world.months) {
    const p = project(mo.pos);
    if (!p) continue;
    mo.scr = p;
    push(p.z, () => drawMonth(mo, p));
  }

  // 季度
  for (const qt of world.quarters) {
    const p = project(qt.pos);
    if (!p) continue;
    push(p.z, () => drawQuarter(qt, p));
  }

  // 年
  for (const yr of world.years) {
    const p = project(yr.pos);
    if (!p) continue;
    push(p.z, () => drawYearLabel(yr, p));
  }

  // 选中月份的卡片
  if (state.month) {
    const mo = state.month;
    const total = mo.entries.length;
    if (state.view === 'corridor' && total) { drawFilmRails(mo, total); drawWeekMarks(mo, total); }
    // 连接线（回廊有自己的齿孔轨道，不画放射线）
    const pc = project(mo.pos);
    if (pc && state.view !== 'corridor') {
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < total; i++) {
        const tr = entryTransform(mo.entries[i], i, total, state.view, mo);
        const p = project(tr);
        if (!p) continue;
        ctx.beginPath();
        ctx.moveTo(pc.x, pc.y);
        ctx.lineTo(p.x, p.y);
        ctx.strokeStyle = hsl(hueOf(mo.y), 80, 70, 0.10);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    if (state.view === 'pile') pileSyncOrder(mo);
    const front = pileFrontEntry();
    mo.entries.forEach((en, i) => {
      // 堆叠用"位列顺序"排版：选中那张换到最前位，其余整体顺延一位（是换位，不是浮起来放大）
      const li = state.view === 'pile' ? pileLayoutIndex(mo, en) : i;
      const tr = entryTransform(en, li, total, state.view, mo);
      if (en === front) tr.front = true;
      const p = project(tr);
      if (!p) return;
      node[en.id] = { tr, p };
      push(p.z, () => drawCard(en, tr, p), en, tr, p);
    });
  }

  items.sort((a, b) => b.z - a.z);
  const skipM = occludeCull(items);
  diagCull = 0;
  for (let i = 0; i < items.length; i++) if (!skipM[i]) items[i].fn(); else diagCull++;

  imgPump();      // 月份/螺旋这条绘制路也得补一脚：只入队不出队，卡片永远停在占位
  drawYearHeat();  // 点进某一年时，左下角那张台历（41-heat）
  drawEmptyHint();
  drawBootProgress();
}

/* ---------------- 堆叠"位列顺序" ----------------
   把一摞卡看成一条队列：rank 0 = 最前那张。点谁，谁就换到第 0 位，
   原来的第 0 位退一位，其余相对次序不变 —— 这是"换位"，不是"放大浮起"。 */
function pileOrderOf(mo) {
  if (!mo.pileOrder) mo.pileOrder = mo.entries.slice().reverse();  // 默认：最后一条在最前
  return mo.pileOrder;
}
function pileSyncOrder(mo) {
  const en = state.entry;
  if (!en) return;
  const ord = pileOrderOf(mo);
  const i = ord.indexOf(en);
  if (i > 0) { ord.splice(i, 1); ord.unshift(en); }
}
/* 换位要有过程：用动画值追目标位号，肉眼看到的是"抽出来、滑到最前" */
function pileLayoutIndex(mo, en) {
  const total = mo.entries.length;
  const rank = pileOrderOf(mo).indexOf(en);
  const target = (total - 1) - rank;            // rank 0 → 最前位（i 最大 = 最靠近镜头）
  const anim = mo.pileAnim || (mo.pileAnim = {});
  const cur = anim[en.id] === undefined ? target : anim[en.id];
  const next = cur + (target - cur) * 0.26;
  anim[en.id] = Math.abs(target - next) < 0.002 ? target : next;
  return anim[en.id];
}

/* 堆叠模式：当前是否有一张"最前位"的卡（用于给它一点高光） */
function pileFrontEntry() {
  if (state.view !== 'pile' || !state.entry || !state.month) return null;
  return state.month.entries.indexOf(state.entry) >= 0 ? state.entry : null;
}
