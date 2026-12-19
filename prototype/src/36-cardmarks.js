/* == 36-cardmarks.js == 回廊上的周刻与周跳：牌、左右跳一周（原 11-cards.js 尾段）
   职责：drawWeekMarks / jumpWeek / walkWeek
   依赖：07-layout（LAYOUT）、10-transform（weekOf / weekSpanOf 之类）、11-cards（drawFilmRails 已经不再用它）
   ============================================================ */

function drawWeekMarks(mo, total) {
  const weeks = weeksOfMonth(mo);
  if (weeks.length < 2) return;                 // 只有一周就不必切段
  const C = LAYOUT.corridor, P = mo.pos, u = mo.u, v = mo.v;
  const cols = corridorCols(total), rows = corridorRows(total, cols);
  const latOut = C.edge + (cols <= 2 ? 0 : (cols - 1) / 2 * C.colGap);
  const half = (rows - 1) / 2;
  const y = P.y + C.yLift;
  const hue = hueOf(mo.y);

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  weeks.forEach((wk, wi) => {
    // 段的范围按"排号"算：一排里横着好几张卡，段头要对齐整排，不能切在一排中间
    const r0 = Math.floor(wk.i0 / cols), r1 = Math.floor(wk.i1 / cols);
    const aA = ((r0 - 0.5) - half) * C.pitch;
    const aB = ((r1 + 0.5) - half) * C.pitch;

    // 交替底纹：隔着看也知道"进下一周了"
    const quad = [[aA, -1], [aB, -1], [aB, 1], [aA, 1]].map(([a, s]) => project({
      x: P.x + v.x * a + u.x * (s * latOut),
      y,
      z: P.z + v.z * a + u.z * (s * latOut)
    }));
    if (quad.every(Boolean)) {
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      for (let k = 1; k < 4; k++) ctx.lineTo(quad[k].x, quad[k].y);
      ctx.closePath();
      ctx.fillStyle = hsl(hue, 70, 62, wi % 2 === 0 ? 0.05 : 0.018);
      ctx.fill();
      ctx.strokeStyle = hsl(hue, 80, 76, 0.15);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      ctx.lineTo(quad[3].x, quad[3].y);
      ctx.stroke();
    }

    // 段头牌子：贴在走廊上方中线（卡片左右交替，中间是空的）
    const aL = aA + C.pitch * 0.12;
    const pL = project({
      x: P.x + v.x * aL,
      y: y + C.h * 0.5 + 34,
      z: P.z + v.z * aL
    });
    if (!pL) return;
    const f = pL.f;
    const fs = clamp(12 * f, 8, 17);
    if (fs < 8.4) return;                           // 太远就别糊一团字
    const sel = state.entry && state.entry.weekNo === wk.no && state.entry.month === mo;
    ctx.font = `${sel ? 600 : 500} ${fs.toFixed(1)}px ui-monospace, "Cascadia Mono", Menlo, monospace`;
    const txt = wk.label;
    const sub = `${wk.entries.length} 条`;
    const tw = ctx.measureText(txt).width;
    ctx.globalAlpha = clamp(0.42 + 0.58 * f, 0, 1);
    ctx.fillStyle = sel ? hsl(hue, 90, 84, 0.95) : hsl(hue, 55, 82, 0.66);
    ctx.fillText(txt, pL.x - tw / 2, pL.y);
    ctx.font = `400 ${Math.max(7, fs * 0.82).toFixed(1)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillStyle = hsl(hue, 40, 90, 0.34);
    ctx.fillText(sub, pL.x - tw / 2 + tw + 8, pL.y + 0.5);
    ctx.globalAlpha = 1;

    hits.push({ x: pL.x, y: pL.y, r: Math.max(16, tw * 0.5), kind: 'week', ref: mo, week: wk });
  });

  ctx.restore();
}

/* 跳到某一周的段头（点段头牌子 / PageUp·PageDown 都走这里） */
function jumpWeek(mo, wk, quiet) {
  if (!mo || !wk) return false;
  const C = LAYOUT.corridor, P = mo.pos, v = mo.v;
  const n = mo.entries.length;
  const cols = corridorCols(n), rows = corridorRows(n, cols);
  const half = (rows - 1) / 2;
  // 一周可能横跨好几排：以"这一周第一张卡所在的那一排"为落点
  const r0 = Math.floor(wk.i0 / cols);
  const along = clamp((r0 - half) * C.pitch, -(half + 1) * C.pitch, (half + 1) * C.pitch);
  cam.wantT = { x: P.x + v.x * along, y: P.y + C.yLift - 8, z: P.z + v.z * along };
  state.walkAt = clamp(r0 + 1, 1, rows);
  if (!quiet) toast(`${wk.label} · ${wk.entries.length} 条`);   // 回放里每条都弹会太吵

  lastInput = performance.now();
  return true;
}

/* 按周走：从当前格所在周跳到上/下一周的段头 */
function walkWeek(dir) {
  const mo = state.month;
  if (state.scene === 'depth') return false;      // 纵深里没有周这一层
  if (!mo || state.view !== 'corridor' || !mo.entries.length) return false;
  const weeks = weeksOfMonth(mo);
  if (weeks.length < 2) { toast('这个月只有一周，就是全部内容'); return false; }
  const n = mo.entries.length;
  const cols = corridorCols(n), rows = corridorRows(n, cols);
  // walkAt 现在是"排号"，换成条目下标才能跟周的 i0/i1 比
  const cur = clamp((state.walkAt || 1) - 1, 0, rows - 1) * cols;
  let wi = weeks.findIndex(w => cur >= w.i0 && cur <= w.i1);
  if (wi < 0) wi = 0;
  const next = clamp(wi + dir, 0, weeks.length - 1);
  if (next === wi && dir !== 0) {
    toast(dir > 0 ? '已经到最后一周' : '已经是第一周');
  }
  return jumpWeek(mo, weeks[next]);
}

/* ---------------- 卡片内的波形 ----------------
   音频卡的封面是后端画好的 JPEG（auCanvas）；这里再给一条「直接画在卡上」的路：
   老数据没有封面、或者封面还在后台生成时，卡片也不至于空着 —— 有 peaks 就能出形状。 */
function drawWaveIn(ctx, x, y, w, h, peaks, a) {
  if (!ctx || !(w > 4) || !(h > 4)) return false;
  const pk = (peaks && peaks.length) ? peaks : null;
  if (!pk) return false;
  const al = a === undefined ? 1 : a;
  const n = Math.min(pk.length, 96);
  const step = pk.length / n;
  const mid = y + h * 0.5;
  const amp = h * 0.42;
  const bw = Math.max(1, w / n);
  const gap = bw > 2.4 ? 1 : 0;
  let g = null;
  try {
    g = ctx.createLinearGradient(0, mid - amp, 0, mid + amp);
    g.addColorStop(0, 'rgba(168,214,255,' + (0.9 * al).toFixed(3) + ')');
    g.addColorStop(0.5, 'rgba(126,176,255,' + (0.95 * al).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(196,178,255,' + (0.85 * al).toFixed(3) + ')');
  } catch (e) { g = 'rgba(150,196,255,' + (0.9 * al).toFixed(3) + ')'; }
  ctx.fillStyle = g;
  for (let i = 0; i < n; i++) {
    const v = pk[Math.min(pk.length - 1, Math.floor(i * step))] || 0;
    const bh = Math.max(1, v * amp);
    ctx.fillRect(x + i * bw, mid - bh, Math.max(1, bw - gap), bh * 2);
  }
  return true;
}

/* ---------------- 版本号 ----------------
   HTML 里那枚 v1.3.0 只是给人看的第一帧；真正的版本以 01-core.js 的 APP_VER 为准，
   这里启动时覆盖一次，免得两处对不上。 */
(function wireVer() {
  const el = document.getElementById('verchip');
  if (!el) return;
  const v = (typeof APP_VER === 'string' && APP_VER) ? APP_VER : '0.0.0';
  el.textContent = 'v' + v;
  el.title = '脑链空间 v' + v + ((typeof APP_BUILD === 'string' && APP_BUILD) ? ' · ' + APP_BUILD : '');
})();
