/* == 09-draw.js == 螺旋本体绘制（星空/线圈/轴/年/季/月）（原 app.js:1078-1333）
   职责：drawStars / drawCoil / drawAxis / drawYearLabel / drawQuarter / drawMonth / corridorCols|Rows|Span|FitDist
   依赖：08（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 7. 绘制 ---------------- */
let nowMs = 0;

function drawStars() {
  ctx.globalCompositeOperation = 'lighter';
  for (const st of STARS) {
    const p = project(st);
    if (!p) continue;
    const a = clamp(1 - p.z / 3400, 0, 1) * (0.10 + st.s * 0.30);
    if (a <= 0.01) continue;
    const r = 0.5 + st.s * 1.1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TAU);
    ctx.fillStyle = `rgba(190,215,255,${a})`;
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
}

function drawCoil() {
  const pts = world.months.map(mo => ({ p: project(mo.pos), mo })).filter(o => o.p);
  if (pts.length < 2) return;

  // 底层柔光带
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineJoin = 'round';
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const fg = fogAlpha((a.p.z + b.p.z) / 2);
    const hue = hueOf(a.mo.y);
    ctx.beginPath();
    ctx.moveTo(a.p.x, a.p.y);
    ctx.lineTo(b.p.x, b.p.y);
    ctx.strokeStyle = hsl(hue, 85, 62, 0.05 * fg);
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = hsl(hue, 90, 72, 0.20 * fg);
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}

function drawAxis() {
  if (!world.months.length) return;
  const y0 = world.months[world.months.length - 1].pos.y - 40;
  const y1 = world.months[0].pos.y + 60;
  const a = project({ x: 0, y: y0, z: 0 });
  const b = project({ x: 0, y: y1, z: 0 });
  if (!a || !b) return;
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  g.addColorStop(0, 'rgba(150,180,255,0.02)');
  g.addColorStop(0.5, 'rgba(150,180,255,0.16)');
  g.addColorStop(1, 'rgba(150,180,255,0.02)');
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = g;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 7]);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawYearLabel(yr, p) {
  const fg = fogAlpha(p.z);
  const hue = hueOf(yr.y);
  const active = state.year === yr.y;
  const a = fg * (active ? 0.95 : 0.45);
  const size = clamp(9 + 5 * p.f * 2, 10, 15);
  ctx.font = `600 ${size}px "PingFang SC","Microsoft YaHei",sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,.85)';
  ctx.shadowBlur = drawShadowOn() ? 8 : 0;
  ctx.fillStyle = hsl(hue, 80, active ? 88 : 74, a);
  ctx.fillText(String(yr.y), p.x - 12, p.y);
  ctx.shadowBlur = 0;
  ctx.textAlign = 'left';

  if (state.level === 'all' || state.year === yr.y) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.4, 0, TAU);
    ctx.fillStyle = hsl(hue, 90, 80, a * 0.9);
    ctx.fill();
  }
  hits.push({ x: p.x, y: p.y, r: Math.max(14, size), kind: 'year', ref: yr });
}

function drawQuarter(qt, p) {
  const fg = fogAlpha(p.z);
  const hue = hueOf(qt.y);
  const r = 4.2 * p.f;
  if (r < 0.6) return;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.strokeStyle = hsl(hue, 80, 70, 0.30 * fg);
  ctx.lineWidth = 1;
  ctx.stroke();
  if (r > 3.5 && state.year === qt.y) {
    ctx.font = '500 9.5px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = hsl(hue, 60, 72, 0.38 * fg);
    ctx.fillText('Q' + qt.q, p.x, p.y - r - 7);
    ctx.textAlign = 'left';
  }
  hits.push({ x: p.x, y: p.y, r: Math.max(10, r * 1.6), kind: 'quarter', ref: qt });
}

function drawMonth(mo, p) {
  const fg = fogAlpha(p.z);
  const hue = hueOf(mo.y);
  const active = state.year === mo.y;
  const isSel = state.month === mo;
  const isHover = state.hover && state.hover.kind === 'month' && state.hover.ref === mo;
  const vol = monthGlow(mo);                        // 内容量 → 亮度分级
  let a = fg * vol * (active ? 1.05 : 0.62);
  if (mo.future) a *= 0.30;
  if (isSel) a = 1;
  else if (isHover) a = Math.min(1, a * 1.28 + 0.16);   // 悬停再补一档，才能区分"暗淡"和"选中"

  const r = (4.2 + 2.8 * vol) * p.f;                // 除了亮度，满月也给一点体积差

  // 辉光
  const gs = Math.max(11, r * 8.5);
  ctx.globalAlpha = clamp(a * (isSel ? 1 : 0.20 + 0.74 * vol), 0, 1);
  ctx.drawImage(glow(hue), p.x - gs / 2, p.y - gs / 2, gs, gs);
  ctx.globalAlpha = 1;

  // 选中脉冲环
  if (isSel) {
    const pr = r * (2.4 + 0.35 * Math.sin(nowMs * 0.0035));
    ctx.beginPath();
    ctx.arc(p.x, p.y, pr, 0, TAU);
    ctx.strokeStyle = hsl(hue, 95, 78, 0.55);
    ctx.lineWidth = 1.2;
    ctx.stroke();
    const pr2 = r * (3.6 + 0.5 * Math.sin(nowMs * 0.0035 + 1));
    ctx.beginPath();
    ctx.arc(p.x, p.y, pr2, 0, TAU);
    ctx.strokeStyle = hsl(hue, 95, 78, 0.16);
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 核心
  ctx.beginPath();
  ctx.arc(p.x, p.y, Math.max(1.2, r * 0.62), 0, TAU);
  ctx.fillStyle = hsl(hue, 92, 88, a);
  ctx.fill();

  // 外环
  if (r > 2.4) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 1.55, 0, TAU);
    ctx.strokeStyle = hsl(hue, 88, 70, a * (0.16 + 0.30 * vol));
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 悬停：再补一点高亮（比"内容多"更亮，弱于"选中"的脉冲环）
  if (isHover) {
    const hr = Math.max(9, r * 2.7);
    const hg = ctx.createRadialGradient(p.x, p.y, r, p.x, p.y, hr);
    hg.addColorStop(0, hsl(hue, 95, 88, 0.34));
    hg.addColorStop(1, hsl(hue, 95, 88, 0));
    ctx.beginPath();
    ctx.arc(p.x, p.y, hr, 0, TAU);
    ctx.fillStyle = hg;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x, p.y, hr, 0, TAU);
    ctx.strokeStyle = hsl(hue, 98, 92, 0.72);
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  // 标签
  const showLabel = active || isSel || (p.f > 1.6);
  if (showLabel && r > 1.6) {
    ctx.font = `500 ${isSel ? 12.5 : 11}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,.9)';
    ctx.shadowBlur = drawShadowOn() ? 7 : 0;
    const label = (mo.m === 1 && active) ? `${mo.y} · 1月` : `${mo.m}月`;
    ctx.fillStyle = hsl(hue, 70, 88, clamp(a * (isSel ? 1 : 0.82), 0, 1));
    ctx.fillText(label, p.x + Math.max(6, r * 1.7) + 4, p.y);
    if (mo.count > 0 && !isSel) {
      ctx.font = '400 9.5px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillStyle = hsl(hue, 40, 80, a * (0.26 + 0.34 * vol));
      const w = ctx.measureText(label).width;
      ctx.fillText('· ' + mo.count, p.x + Math.max(6, r * 1.7) + 8 + w, p.y + 0.5);
    }
    ctx.shadowBlur = 0;
  }

  hits.push({ x: p.x, y: p.y, r: Math.max(12, r * 1.9), kind: 'month', ref: mo });

  // 未展开月份：两张小卡代表"聚集堆叠"
  if (!isSel && mo.count > 0 && p.f > 0.55) {
    const k = Math.min(2, mo.count);
    for (let i = 0; i < k; i++) {
      const off = 9 + i * 7;
      const q = project({
        x: mo.pos.x + mo.u.x * off,
        y: mo.pos.y + 6 + i * 5,
        z: mo.pos.z + mo.u.z * off
      });
      if (!q) continue;
      const w = 15 * q.f, h = 10.5 * q.f;
      if (w < 1.5) continue;
      ctx.save();
      ctx.translate(q.x, q.y);
      ctx.rotate((i - 1) * 0.10);
      rr(ctx, -w / 2, -h / 2, w, h, 1.6);
      ctx.fillStyle = hsl(hue, 55, 30, a * (0.18 + 0.24 * vol));
      ctx.fill();
      ctx.strokeStyle = hsl(hue, 70, 66, a * (0.16 + 0.22 * vol));
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();
    }
  }
}

/* ---------- 卡片：三种展开形态 ---------- */
/* 回廊里的列数：张数一多，单列蛇形会长到相机推不到尽头，于是横向加列。
   门槛必须**单调递增**（只看张数、纯函数），否则张数在边界上下抖动时列数会来回翻，
   观感上就是"从后向前的两列"突然变成"从左向右的两列"。 */
const CORRIDOR_COL_STEPS = [2, 3, 4, 5];        // 列数阶梯
const CORRIDOR_COL_AT = [36, 96, 220];          // 越过这个张数就多一列

function corridorCols(total) {
  let c = CORRIDOR_COL_STEPS[0];
  for (let i = 0; i < CORRIDOR_COL_AT.length; i++) if (total >= CORRIDOR_COL_AT[i]) c = CORRIDOR_COL_STEPS[i + 1];
  return c;
}

function corridorRows(total, cols) {
  const c = cols || corridorCols(total);
  return Math.max(1, Math.ceil(Math.max(0, total) / c));
}

/* 回廊：整条胶片沿切线的总长度（只数行，同一行里的几列并排不占纵深） */
function corridorSpan(total) {
  return Math.max(0, corridorRows(total) - 1) * LAYOUT.corridor.pitch;
}

/* 聚焦某月时相机该退多远：够远才看得到整条走廊的尽头 */
function corridorFitDist(total) {
  const C = LAYOUT.corridor;
  return clamp(corridorSpan(total) * 0.5 + C.camBack, C.camMin, C.camMax);
}

/* ---------------- 通用：渐变缓存 ----------------
   createLinearGradient / createRadialGradient 每帧每卡都新建一次，纵深视图里
   几百张卡就是每帧几百个对象，比画图本身还贵。渐变坐标是"画的时候的用户空间
   坐标"，只要本地尺寸一致就能跨卡复用；alpha 一律挪到 ctx.globalAlpha 上，
   同一支渐变就能服务不同透明度的卡（替换前 alpha 是烘进 color stop 的）。
   尺寸按 8px 量化：镜头推拉时键的数量有限，不会每帧全失效。 */
const GRAD_CACHE = new Map();
const GRAD_MAX = 900;
function gradCache(key, make) {
  const hit = GRAD_CACHE.get(key);
  if (hit) return hit;
  if (GRAD_CACHE.size >= GRAD_MAX) GRAD_CACHE.clear();
  const g = make();
  GRAD_CACHE.set(key, g);
  return g;
}
const q8 = (v) => Math.round(v / 8) * 8;      // 渐变尺寸量化

/* ---------------- 通用：遮挡剔除 ----------------
   一摞一百张卡叠起来时，屏幕上真正看得见的往往只有前面十来张；被完全盖住的
   那些照样要走一遍阴影 + 渐变 + 图片，白烧填充率。这里拿一张 64×40 的粗网格
   记账，从近到远扫一遍：
     1) 我这一块格子是不是已经被更近的卡占满了？满了就标跳过；
     2) 没跳过（真要画）的，把自己的屏幕矩形涂到网格上。
   判定用旋转矩形的轴对齐包围盒（取外包，宁可多画不可漏画）；
   选中的 / 鼠标底下的 / 多选勾上的卡永不剔除，不然手感会突然断掉。
   阈值分场景：纵深视图叠得狠，0.92 就算"看不见"；堆叠/回廊每张会错开几像素
   露出相纸边，阈值提到 0.99，免得把露出那道边也剔了。
   判定带迟滞（见下面的 OCC_HIDE / OCC_SHOW）：只延迟消失、不延迟出现。 */
const OCC_COLS = 64, OCC_ROWS = 40;
/* 双阈值迟滞：从"画"掉到"不画"要过 hide，从"不画"爬回"画"要掉到 show 以下，中间是死区。
   覆盖率在阈值附近来回抖时不再逐帧横跳 —— 那正是 120fps 下"一堆卡在闪"的成因。
   方向刻意不对称：只延迟消失，不延迟出现。前面的卡移开了，后面那张必须立刻露面，
   否则会看到一块空洞。 */
const OCC_HIDE = { depth: 0.96, flat: 0.995 };
const OCC_SHOW = { depth: 0.90, flat: 0.99 };
/* 迟滞帧数从 3 提到 8：判定本身现在更准（见下面的格子中心点测试），但"停下瞬间少一片"
   仍会被人眼抓住，多等 ~65ms 看不出来，却能把边界抖动全部吃掉。 */
const OCC_HOLD_FRAMES = 8;
const OCC_MIN_CELLS = 4;     // 占不满 4 格的远景小卡不参与判定：剔它省不下填充率，却是闪的主力
const OCC_MIN_PX = 56;       // 屏幕边长不到 56px 的卡同理（格数会随视口大小变，像素不会）
const occHold = new Map();   // en.id → >0 已隐藏 / <0 疑似累计（-1,-2,-3）
/* 浮点覆盖率：卡片本体在远景里是半透明的（08-camera 的 cardCoverOf，远处只有 0.6~0.75），
   一张半透明的卡挡不住后面的卡，布尔格却把它也判成已盖住 —— 现象是「离远了移动被挡的卡缺一块」。
   改成把不透明度累加：一张 0.94 占不满 1，叠够了才盖住，跟眼睛看到的一致。 */
const occGrid = new Float32Array(OCC_COLS * OCC_ROWS);
let occSkip = new Uint8Array(0);
let occOrder = [];
let occLastPose = null;
let occPauseUntil = 0;
const OCC_MOVE_PAUSE_MS = 220;
function occludeCull(items) {
  const n = items.length;
  if (occSkip.length < n) occSkip = new Uint8Array(n * 2);
  occSkip.fill(0, 0, n);
  /* 粗网格在镜头移动时会因像素级格子迁移误判遮挡。移动中及停下后的短暂稳定期全画，
     避免一批卡片反复进出网格。图片仍由 cardImage 缓存，不会因此重复解码。 */
  const pose = [cam.pos.x, cam.pos.y, cam.pos.z, cam.yaw, cam.pitch, cam.dist];
  let moving = false;
  if (occLastPose) {
    const dp = Math.abs(pose[0] - occLastPose[0]) + Math.abs(pose[1] - occLastPose[1]) + Math.abs(pose[2] - occLastPose[2]);
    const da = Math.abs(pose[3] - occLastPose[3]) + Math.abs(pose[4] - occLastPose[4]);
    const dd = Math.abs(pose[5] - occLastPose[5]) / Math.max(1, occLastPose[5]);
    moving = dp > 0.01 || da > 0.00001 || dd > 0.0001;
    /* 只有「瞬移」才整帧暂停（整屏格子同时搬家）。逐帧漂移（拖动/缩放/巡航）只把阈值收到
       最保守，照剔不误 —— 这里原先一律暂停，等于移动中把 500 张卡全画一遍：24fps 的根因。 */
    if (dp > 40 || da > 0.02 || dd > 0.06) occPauseUntil = performance.now() + OCC_MOVE_PAUSE_MS;
  }
  occLastPose = pose;
  if (performance.now() < occPauseUntil) { occHold.clear(); return occSkip; }
  if (n < 10) return occSkip;               // 没几张卡，算账比画的还贵
  /* 惰性清账：切月份 / 删卡之后旧 id 会留在 occHold 里，攒到明显多于本帧卡片数就整体清掉。
     不挑时机、不用挨个删，也就不会在切空间那条路径上多出耦合。 */
  if (occHold.size > n * 6 + 64) occHold.clear();
  occGrid.fill(0);
  const cw = W / OCC_COLS, chh = H / OCC_ROWS;
  const isDepth = state.scene === 'depth';
  /* 移动中只剩「几乎完全被盖住」这一种判定，宁多画不乱剔；停稳后才用场景各自的阈值。 */
  const hideAt = moving ? 0.999 : (isDepth ? OCC_HIDE.depth : OCC_HIDE.flat);
  const showAt = moving ? 0.996 : (isDepth ? OCC_SHOW.depth : OCC_SHOW.flat);
  const cruise = replay.on && replay.mode === 'cruise';
  occOrder.length = 0;
  for (let i = 0; i < n; i++) occOrder.push(i);
  /* 遮挡网格必须按画布的真实绘制顺序反向处理：draw() 以 z 降序绘制，
     所以近到远用 z 升序；同深度时反转稳定绘制序，最后画上的卡优先占格。
     不能量化 z 或用 id 重新排队，否则判定中的前后层会和画面不一致。 */
  occOrder.sort((x, y) => {
    const dz = items[x].z - items[y].z;
    return dz || y - x;
  });
  for (let k = 0; k < n; k++) {
    const i = occOrder[k], it = items[i];
    const en = it.en, tr = it.tr, p = it.p;
    if (!en || !tr || !p) continue;
    const boost = tr.frame && state.entry === en ? 1.06 : 1;
    const w = tr.w * p.f * boost, h = tr.h * p.f * boost;
    if (!(w > 6)) continue;                  // 缩成小圆点的卡不值钱，也不挡光
    const co = Math.abs(Math.cos(tr.rot)), si = Math.abs(Math.sin(tr.rot));
    const hx = (w * co + h * si) * 0.5, hy = (w * si + h * co) * 0.5;
    let x0 = p.x - hx, x1 = p.x + hx, y0 = p.y - hy, y1 = p.y + hy;
    if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) { occSkip[i] = 1; continue; }   // 整张在屏外
    const keep = (state.entry === en && !cruise)
      || (state.hover && state.hover.kind === 'entry' && state.hover.ref === en)
      || (state.multi && state.multi.on && state.multi.ids.has(en.id));
    x0 = clamp(x0, 0, W - 1); x1 = clamp(x1, 0, W - 1);
    y0 = clamp(y0, 0, H - 1); y1 = clamp(y1, 0, H - 1);
    const c0 = Math.floor(x0 / cw), c1 = Math.min(OCC_COLS - 1, Math.floor(x1 / cw));
    const r0 = Math.floor(y0 / chh), r1 = Math.min(OCC_ROWS - 1, Math.floor(y1 / chh));
    /* 精确覆盖：只有"格子中心点落在卡片自己的旋转矩形里"才算我这一格。
       早先用的是轴对齐外包盒（AABB）——旋转过的卡露在盒外的那几条边会被算成已盖住，
       于是停稳后一整片卡被判成"看不见"整片消失，而移动时因为暂停退出判定反而全都在。
       现在按真实矩形取格，覆盖率不再虚高。 */
    const cr = Math.cos(tr.rot), sr = Math.sin(tr.rot);
    const hw = w * 0.5, hh = h * 0.5;
    let own = 0, hit = 0;
    for (let r = r0; r <= r1; r++) {
      const gy = (r + 0.5) * chh - p.y;
      const base = r * OCC_COLS;
      for (let q = c0; q <= c1; q++) {
        const gx = (q + 0.5) * cw - p.x;
        const lx = gx * cr + gy * sr;
        const ly = -gx * sr + gy * cr;
        if (Math.abs(lx) > hw || Math.abs(ly) > hh) continue;   // 这个格心不在卡里
        own++;
        hit += occGrid[base + q];
      }
    }
    /* 小卡豁免：网格一格约 30px，一张 40px 的远景卡只占 1~2 个格心，覆盖率非 0 即 1，
       判定被量化到完全失真 —— 而它恰恰是最不值钱、最不该花力气剔的那种。 */
    const tiny = own < OCC_MIN_CELLS || Math.max(w, h) < OCC_MIN_PX;
    let covered = -1;                       // -1 = 不参与判定（keep / 小卡 / 没格子）
    if (!keep && own > 0 && !tiny) covered = hit / own;
    const held = (occHold.get(en.id) || 0) > 0;
    if (held) {
      if (covered >= 0 && covered >= showAt) { occSkip[i] = 1; continue; }  // 还藏着，也不占格子
      occHold.delete(en.id);                                              // 前面的卡让开了，立刻复出
    } else if (covered >= 0 && covered >= hideAt) {
      const c = (occHold.get(en.id) || 0) - 1;                            // -1, -2, …
      if (c > -OCC_HOLD_FRAMES) { occHold.set(en.id, c); }               // 嫌疑，本帧照画
      else { occHold.set(en.id, 1); occSkip[i] = 1; continue; }          // 连超 3 帧，真藏
    } else {
      occHold.delete(en.id);                                              // 掉回阈值以下，嫌疑清零
    }
    /* 占格：只涂自己真正盖到的格心，浓度 = 这张卡的不透明度（半透明的只糊掉一部分） */
    const cover = cardCoverOf(p);
    for (let r = r0; r <= r1; r++) {
      const gy = (r + 0.5) * chh - p.y;
      const base = r * OCC_COLS;
      for (let q = c0; q <= c1; q++) {
        const gx = (q + 0.5) * cw - p.x;
        const lx = gx * cr + gy * sr;
        const ly = -gx * sr + gy * cr;
        if (Math.abs(lx) > hw || Math.abs(ly) > hh) continue;
        occGrid[base + q] = Math.min(1, occGrid[base + q] + cover);
      }
    }
  }
  return occSkip;
}
