/* == 11-cards.js == 卡片绘制（三形态本体/胶片轨道/周牌/周跳）（原 app.js:1458-1801）
   职责：drawCard / drawFilmRails / drawWeekMarks / jumpWeek / walkWeek
   依赖：10（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
function drawCard(en, tr, p) {
  const fg = fogAlpha(p.z);
  const hue = hueOf(en.y);
  /* 穿越回放时不打"选中白框"：月里图一多，镜头每经过一张都会换选中，
     白框就在屏幕上四处飞窜。回放状态下只用详情面板跟着走。 */
  const sel = state.entry === en && !(replay.on && replay.mode === 'cruise');
  const msel = state.multi.on && state.multi.ids.has(en.id);
  const hov = state.hover && state.hover.kind === 'entry' && state.hover.ref === en;
  /* tr.alpha 是视图自己给的整体透明度（记忆球体的背半球要半透明），没给的照旧 */
  const a = fg * (sel ? 1 : 0.94 - clamp((p.z - 300) / 2400, 0, 0.35)) *
    (tr.alpha == null ? 1 : clamp(tr.alpha, 0, 1));

  // 换位后它已经站在最前位（z 最小、本来就最大），这里不再额外放大——只要选中描边
  const boost = tr.frame && sel ? 1.06 : 1;   // 回廊选中微抬；堆叠里选中的那张浮到最前
  const w = tr.w * p.f * boost, h = tr.h * p.f * boost;
  if (w < 3) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.8, w * 0.4), 0, TAU);
    ctx.fillStyle = hsl(hue, 60, 60, a * 0.5);
    ctx.fill();
    return;
  }
  const rad = Math.min(4, w * 0.07);

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(tr.rot);

  /* 阴影只在"值得看"的卡上花钱：选中的、鼠标底下的、多选勾上的、离镜头近的、
     以及够大的。远处小卡的光晕根本看不见，一帧几十个 shadowBlur 全耗在填充率上。 */
  const cast = drawShadowOn() && (sel || hov || msel || p.z < 900 || w > 220);
  if (cast) {
    ctx.shadowColor = 'rgba(0,0,0,.55)';
    ctx.shadowBlur = Math.min(26, 8 + w * 0.05);
    ctx.shadowOffsetY = Math.min(10, w * 0.02);
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0)';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  rr(ctx, -w / 2, -h / 2, w, h, rad);
  // 底片渐变按 (hue,尺寸) 缓存，alpha 交给 globalAlpha（见 09-draw.js 的 gradCache）
  const qw = q8(w), qh = q8(h);
  /* 降级阶梯 7 档：不填卡底（路径照建，边框还要复用）。用来量"每卡一次圆角路径 + 一次全卡渐变填充"的代价 */
  if (drawLite !== 7) {
    ctx.globalAlpha = a;
    /* 正式版的省法：安静卡（不选中/不悬停/无阴影）的卡底 + 1px 深色硬边是"同一套色相 × 尺寸"
       的固定图形，烤成位图后每卡只剩一次 drawImage。带阴影的卡仍走矢量 —— 阴影要跟着填充走。 */
    const spr = cast ? null : (typeof cardBodySprite === 'function' ? cardBodySprite(hue, w, h, rad, drawLite !== 8) : null);
    if (spr) {
      ctx.drawImage(spr.cv, -spr.box[0] / 2, -spr.box[1] / 2, spr.box[0], spr.box[1]);
    } else {
      const g = gradCache('b|' + hue + '|' + qw + '|' + qh, () => {
        const gg = ctx.createLinearGradient(0, -qh / 2, 0, qh / 2);
        gg.addColorStop(0, hsl(hue, 48, 26, 1));
        gg.addColorStop(0.55, hsl(hue, 52, 17, 1));
        gg.addColorStop(1, hsl(hue, 58, 10, 1));
        return gg;
      });
      ctx.fillStyle = g;
      if (!cast && drawLite !== 8) {     // 8 档同时跳过底层硬边与高亮描边
        ctx.strokeStyle = 'rgba(0,0,0,.34)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  // 真照片（导入的）：铺满整张卡，再压一层暗角让白字读得清
  const vid = vidCoverOf(en);
  const photo = drawLite === 2 ? null : cardImage(en, p.z, w);   /* 降级阶梯：2 关照片 */
  /* 动态卡片（P3）：这段视频此刻正在视窗里播，就直接把当前帧画上去 ——
     海报帧只在它没播/还没解出第一帧时兜底，看着就是"这张卡活了"。 */
  const vframe = (vid && drawLite !== 2) ? vplayFrameOf(en) : null;
  /* 照片这一块的代价全在「圆角裁剪」与「大图缩小重采样」上：F4 的 2 档一关就从 27 跳到 59fps。
     每张卡的 ctx.clip() 都会让 Skia 开一层带蒙版的离屏，几百张就是几百次离屏合成，
     而小卡的圆角本来就看不出 —— 所以裁剪按尺寸免掉（F4 的 4 档是"全免"，用来和 0 档对比）。 */
  if (vframe || photo) {
    const clipOn = drawLite !== 4 && w >= PHOTO_CLIP_MIN;
    const baked = !vframe && !clipOn && drawLite !== 5 && drawLite !== 6
      && typeof photoSprite === 'function' ? photoSprite(photo, w, h) : null;
    ctx.save();
    ctx.globalAlpha = a;
    if (clipOn) { rr(ctx, -w / 2, -h / 2, w, h, rad); ctx.clip(); }
    /* 这里原本盖了一层逐卡「高斯模糊滤镜」，2026-12 实测删掉：
       因为 tinyZOf() 和景深起点是同一个值（1400），z > 1400 的卡早就在画 128px
       小图了，放大三四倍本来就糊；再盖一层真是把同一件事做第二遍，而且每张卡
       都要退到独立图层单独模糊再合成，一百张远景卡就是一百次离屏合成。
       想要远景更糊：调低 03-media.js 的 IMG_TINY（比如 96），比重挂滤镜便宜
       两个数量级。 */
    if (baked) {
      ctx.drawImage(baked, -w / 2, -h / 2, w, h);
    } else if (!(vframe && vplayCover(ctx, vframe, -w / 2, -h / 2, w, h))) {
      if (photo) drawCover(ctx, photo, -w / 2, -h / 2, w, h);
    }
    ctx.globalAlpha = 1;
    /* 降级阶梯 6 档：照片照画、不压暗角。暗角是一次"全卡覆盖的半透明线性渐变填充"，
       377 张叠起来的填充率非常可观 —— 这一档就是量它的 */
    if (drawLite !== 6 && !baked) {
      const pg = gradCache('v|' + qw + '|' + qh, () => {
        const gp = ctx.createLinearGradient(0, -qh * 0.12, 0, qh / 2);
        gp.addColorStop(0, 'rgba(4,7,16,0)');
        gp.addColorStop(1, 'rgba(4,7,16,0.66)');
        return gp;
      });
      ctx.globalAlpha = a;
      ctx.fillStyle = pg;
      ctx.fillRect(-w / 2, -h / 2, w, h);
    }
    ctx.restore();
  }

  /* 音频卡兜底：没有封面（老数据 / 后台还没补完）就把 peaks 直接画在卡上 */
  const audPk = en.audio && en.audio.peaks;
  if (!vframe && !photo && audPk && audPk.length && w > 40) {
    ctx.save();
    rr(ctx, -w / 2, -h / 2, w, h, rad);
    ctx.clip();
    if (typeof drawWaveIn === 'function') {
      drawWaveIn(ctx, -w / 2 + 8, -h / 2 + 10, w - 16, h - 42, audPk, a);
    }
    ctx.restore();
  }

  /* 边框：选中（呼吸白框）/ 多选（暖橙）/ 悬停（加亮）这三类的颜色与线宽逐帧在变，
     矢量描边本来就只有屏幕上一两张，留着；其余全走位图（同一圈 1px，透明度交给 globalAlpha）。 */
  if (drawLite !== 8) {
    const hot = sel || msel || hov;
    const esp = hot ? null : (typeof cardEdgeSprite === 'function' ? cardEdgeSprite(hue, w, h, rad) : null);
    if (esp) {
      ctx.globalAlpha = a;
      ctx.drawImage(esp.cv, -esp.box[0] / 2, -esp.box[1] / 2, esp.box[0], esp.box[1]);
      ctx.globalAlpha = 1;
    } else {
      ctx.strokeStyle = sel
        ? hsl(hue, 95, 82, 0.95)
        : msel ? hsl(26, 100, 68, 0.95)
        : hsl(hue, 80, 70, (hov ? 0.75 : 0.32) * a);
      ctx.lineWidth = sel ? 1.6 : msel ? 2 : 1;
      ctx.stroke();
    }
  }
  if (linkMode.on && w > 10 && typeof linkAura === 'function') linkAura(en, w, h, a);

  /* 多选勾上的卡：左上角一个暖橙对勾。和"打开"的青色白框区分开 */
  if (msel && w > 16) {
    const bx = -w / 2 + 9, by = -h / 2 + 9, br = 5.4;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, TAU);
    ctx.fillStyle = 'rgba(255, 176, 87, .96)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(bx - 2.6, by + 0.2);
    ctx.lineTo(bx - 0.7, by + 2.2);
    ctx.lineTo(bx + 2.9, by - 2.2);
    ctx.strokeStyle = 'rgba(10, 14, 26, .92)';
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // 假照片高光（只有没有真图时才画）
  if (w > 14 && !photo && !vframe && drawLite !== 2) {   /* 没有真图时的假高光，也是逐卡 clip + 渐变 */
    const hg = gradCache('h|' + hue + '|' + qw + '|' + qh, () => {
      const gh = ctx.createRadialGradient(qw * 0.18, -qh * 0.22, 0, qw * 0.18, -qh * 0.22, qw * 0.85);
      gh.addColorStop(0, hsl(hue, 70, 62, 0.34));
      gh.addColorStop(1, hsl(hue, 70, 50, 0));
      return gh;
    });
    ctx.save();
    rr(ctx, -w / 2, -h / 2, w, h, rad);
    ctx.clip();
    ctx.globalAlpha = a;
    ctx.fillStyle = hg;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    // 底部渐隐
    const bg = gradCache('f|' + hue + '|' + qw + '|' + qh, () => {
      const gb = ctx.createLinearGradient(0, qh * 0.15, 0, qh / 2);
      gb.addColorStop(0, 'rgba(0,0,0,0)');
      gb.addColorStop(1, hsl(hue, 40, 6, 0.55));
      return gb;
    });
    ctx.fillStyle = bg;
    ctx.fillRect(-w / 2, h * 0.15, w, h * 0.35);
    ctx.restore();
  }

  // 文字
  if (w > 66 && (!tr.quiet || sel || hov) && drawLite !== 3) {   /* 降级阶梯：3 关文字 */
    ctx.save();
    rr(ctx, -w / 2, -h / 2, w, h, rad);
    ctx.clip();
    ctx.fillStyle = `rgba(232,240,255,${0.94 * a})`;
    ctx.font = `600 ${clamp(w * 0.055, 10, 13.5)}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const pad = w * 0.075;
    const tmax = w - pad * 2 - (vid && w > 96 ? w * 0.28 : 0);
    ctx.fillText(fitText(ctx, en.title, tmax), -w / 2 + pad, h / 2 - (w > 120 ? 15 : 9));
    if (w > 132) {
      ctx.fillStyle = `rgba(180,198,230,${0.62 * a})`;
      ctx.font = `400 ${clamp(w * 0.038, 8.5, 10.5)}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.fillText(en.date, -w / 2 + pad, h / 2 - 5);
      const tg = (en.tags || []).slice(0, 2);
      const tgs = tg.length ? fitText(ctx, tg.map(t => '#' + t).join(' '), w * 0.52) : '';   /* 标签贴日期右边，最多两个 */
      if (tgs) { ctx.textAlign = 'right'; ctx.fillStyle = `rgba(255,205,150,${0.72 * a})`; ctx.fillText(tgs, w / 2 - pad, h / 2 - 5); ctx.textAlign = 'left'; }
    }
    ctx.restore();
  }

  /* 视频卡：右下角「▶ 0:07」。不然跟一张静止照片分不清，也看不出时长 */
  let vidHit = null;
  if (vid && w > 24) {
    ctx.save();
    rr(ctx, -w / 2, -h / 2, w, h, rad);
    ctx.clip();
    /* 卡再小也要有个 ▶：只画三角、不写时长（字会糊成一团） */
    const label = w > 60 ? '▶ ' + mmss(vid.dur) : '▶';
    const fs2 = clamp(w * 0.058, 9, 12);
    ctx.font = `600 ${fs2}px ui-monospace,Menlo,Consolas,monospace`;
    const tw = mtw(ctx, label);
    const ph = clamp(fs2 + 6, 13, 18), pw = tw + (w > 60 ? 10 : 8);
    const bx = w / 2 - 5 - pw, by = h / 2 - 5 - ph;
    rr(ctx, bx, by, pw, ph, ph / 2);
    ctx.fillStyle = `rgba(6,10,20,${0.76 * a})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(170,200,255,${0.4 * a})`;
    ctx.lineWidth = 0.9;
    ctx.stroke();
    vidHit = { cx: bx + pw / 2, cy: by + ph / 2, ch: ph };
    ctx.fillStyle = `rgba(236,244,255,${0.97 * a})`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + pw / 2, by + ph / 2 + 0.4);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.restore();
  }

  /* 音频卡：右下角「♪ 1:23」，跟视频角标同一块地方，以免和照片混成一片 */
  const aud = en.audio || null;
  if (aud && w > 24) {
    ctx.save();
    rr(ctx, -w / 2, -h / 2, w, h, rad);
    ctx.clip();
    const alabel = w > 60 ? '♪ ' + (auLabel(aud.dur) || '') : '♪';
    const af = clamp(w * 0.058, 9, 12);
    ctx.font = `600 ${af}px ui-monospace,Menlo,Consolas,monospace`;
    const atw = mtw(ctx, alabel);
    const aph = clamp(af + 6, 13, 18), apw = atw + (w > 60 ? 10 : 8);
    const abx = w / 2 - 5 - apw, aby = h / 2 - 5 - aph;
    rr(ctx, abx, aby, apw, aph, aph / 2);
    ctx.fillStyle = `rgba(6,18,26,${0.78 * a})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(140,230,255,${0.44 * a})`;
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.fillStyle = `rgba(226,248,255,${0.97 * a})`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(alabel, abx + apw / 2, aby + aph / 2 + 0.4);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.restore();
  }

  // 胶片格编号与内框（只在回廊形态出现）
  if (tr.frame) {
    ctx.strokeStyle = `rgba(255,255,255,${(sel ? 0.5 : 0.16) * a})`;
    ctx.lineWidth = 1;
    rr(ctx, -w / 2 + 2.5, -h / 2 + 2.5, w - 5, h - 5, Math.max(1, rad * 0.6));
    ctx.stroke();
    if (w > 44) {
      ctx.fillStyle = `rgba(228,238,255,${(sel ? 0.95 : 0.42) * a})`;
      ctx.font = `600 ${clamp(w * 0.075, 8, 12)}px ui-monospace,Menlo,Consolas,monospace`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(String(tr.frame).padStart(2, '0'), w / 2 - 7, -h / 2 + 6);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
  }

  // 类型点
  if (w > 30) {
    ctx.beginPath();
    ctx.arc(-w / 2 + 8, -h / 2 + 8, 2.2, 0, TAU);
    ctx.fillStyle = hsl(TYPE[en.type].hue, 95, 68, a * 0.9);
    ctx.fill();
  }

  // 右下角「内容图片」入口：先点卡片选中，再点这里 → 图片放大到屏幕中央
  let chip = null;
  if (sel && w > 78 && h > 46) {
    const cw = w * 0.30, ch = h * 0.42;
    const cx = w / 2 - cw / 2 - 7, cy = h / 2 - ch / 2 - 7;
    chip = { cx, cy, cw, ch };
    ctx.save();
    rr(ctx, cx - cw / 2, cy - ch / 2, cw, ch, 2.4);
    ctx.fillStyle = hsl(hue, 58, 46, 0.55 * a);
    ctx.fill();
    ctx.strokeStyle = `rgba(255,255,255,${0.85 * a})`;
    ctx.lineWidth = 1;
    ctx.stroke();
    const gx = cx - cw / 2, gy = cy - ch / 2;
    ctx.beginPath();
    ctx.moveTo(gx + cw * 0.10, gy + ch * 0.80);
    ctx.lineTo(gx + cw * 0.40, gy + ch * 0.34);
    ctx.lineTo(gx + cw * 0.64, gy + ch * 0.68);
    ctx.lineTo(gx + cw * 0.86, gy + ch * 0.50);
    ctx.lineTo(gx + cw * 0.90, gy + ch * 0.82);
    ctx.closePath();
    ctx.fillStyle = `rgba(255,255,255,${0.78 * a})`;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(gx + cw * 0.74, gy + ch * 0.27, Math.max(1, ch * 0.085), 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();

  hits.push({
    x: p.x, y: p.y,
    r: Math.max(12, Math.hypot(w, h) * 0.42),
    z: p.z, area: w * h, w: w,           // 动态卡片靠这几样挑"该播谁"（w 给视频卡的尺寸门槛用）
    kind: 'entry', ref: en
  });

  /* ▶ 角标本身就是"打开播放器"的按钮：点它比先选中卡片再点右下角那块快得多 */
  if (vidHit) {
    const c = Math.cos(tr.rot), sn = Math.sin(tr.rot);
    hits.push({
      x: p.x + (vidHit.cx * c - vidHit.cy * sn),
      y: p.y + (vidHit.cx * sn + vidHit.cy * c),
      r: Math.max(9, vidHit.ch * 0.85),
      kind: 'image', ref: en
    });
  }

  if (chip) {
    const c = Math.cos(tr.rot), sn = Math.sin(tr.rot);
    hits.push({
      x: p.x + (chip.cx * c - chip.cy * sn),
      y: p.y + (chip.cx * sn + chip.cy * c),
      r: Math.max(10, chip.cw * 0.58),
      kind: 'image', ref: en
    });
  }
}

/* 回廊的"胶片轨道"：两条齿孔线 + 每半格一个孔，把"一格一格"讲明白 */
function drawFilmRails(mo, total) {
  const C = LAYOUT.corridor, P = mo.pos, u = mo.u, v = mo.v;
  const hue = hueOf(mo.y);
  const cols = corridorCols(total), rows = corridorRows(total, cols);
  // 轨道长度跟"排数"走，不跟张数走：多列之后一排能塞 3–5 张，
  // 还按张数算的话轨道会长出卡片阵列两倍，尽头白跑。
  // 三列以上左右两排更宽，轨道必须外移，否则齿孔线直接压在边上的照片上。
  const latOut = C.edge + (cols <= 2 ? 0 : (cols - 1) / 2 * C.colGap);
  const half = (rows - 1) / 2;
  const a0 = -(half + 0.9) * C.pitch;
  const a1 = (half + 0.9) * C.pitch;
  const y = P.y + C.yLift;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  for (const side of [-1, 1]) {
    const ox = P.x + u.x * side * latOut;
    const oz = P.z + u.z * side * latOut;

    const pA = project({ x: ox + v.x * a0, y, z: oz + v.z * a0 });
    const pB = project({ x: ox + v.x * a1, y, z: oz + v.z * a1 });
    if (pA && pB) {
      const grd = ctx.createLinearGradient(pA.x, pA.y, pB.x, pB.y);
      grd.addColorStop(0, hsl(hue, 85, 72, 0.02));
      grd.addColorStop(0.3, hsl(hue, 85, 72, 0.22));
      grd.addColorStop(1, hsl(hue, 85, 72, 0.04));
      ctx.strokeStyle = grd;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.stroke();
    }

    // 齿孔：一排一个（多列时那三张卡共用一对孔，才不会糊成一串点）
    const steps = Math.max(2, rows * 2);
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (a1 - a0) * (s / steps);
      const q = project({ x: ox + v.x * a, y, z: oz + v.z * a });
      if (!q) continue;
      const r = clamp(3.4 * q.f, 1, 7);
      ctx.beginPath();
      ctx.arc(q.x, q.y, r, 0, TAU);
      ctx.fillStyle = hsl(hue, 45, 92, 0.16);
      ctx.fill();
    }
  }

  ctx.restore();
}

/* 周分段在回廊里的可视化：一周一层薄底纹 + 段头牌子（第 N 周 · 11/01–11/07 · 3 条）。
   不做"日"节点 —— 一天一个节点找东西太慢，用周把胶片切成几段就够了，
   段内直接就是内容卡片。 */
