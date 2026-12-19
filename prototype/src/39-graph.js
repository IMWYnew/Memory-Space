/* == 39-graph.js == 网络视图（脑图）
   职责：graphBuild / graphFit / drawGraphScene / graphZoom / graphPanBy / graphToggle / graphToMonth / graphToYear / graphSyncBtn / wireGraph
   依赖：01（hueOf/pad2/TYPE）/ 08（W/H/ctx/cv/state/bgGrad）/ 12（draw() 的 graph 分支）/ 14（setScene/focusMonth/focusYear/syncSceneButtons）/ 16（toast）；共享全局作用域
   ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== */

/* 一张"脑图"：年份沿螺旋排开，每年一群月节点，季度用弧线把三个月串起来，
   年与年之间用一条弯曲的主干相连。全部在屏幕空间算，不借相机 —— 所以视角怎么转都不影响它。 */
const GRAPH = {
  k: 1, ox: 0, oy: 0,
  rev: -1, len: -1,      // 布局缓存键（worldRev + 月数）
  cache: null,
  drag: null,            // { x, y, ox, oy, moved }
  zAt: 0
};

/* 圆角矩形（这里要自己画：01 的那个是给卡片用的内部函数，不保证全局名） */
function gRound(g, x, y, w, h, r) {
  const rr2 = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + rr2, y);
  g.lineTo(x + w - rr2, y);
  g.arcTo(x + w, y, x + w, y + rr2, rr2);
  g.lineTo(x + w, y + h - rr2);
  g.arcTo(x + w, y + h, x + w - rr2, y + h, rr2);
  g.lineTo(x + rr2, y + h);
  g.arcTo(x, y + h, x, y + h - rr2, rr2);
  g.lineTo(x, y + rr2);
  g.arcTo(x, y, x + rr2, y, rr2);
  g.closePath();
}

/* 布局：只算"地图坐标"，跟视口无关；视口变换由 graphFit / 缩放平移负责 */
function graphBuild() {
  const rev = typeof worldRev === 'number' ? worldRev : 0;
  if (GRAPH.cache && GRAPH.rev === rev && GRAPH.len === world.months.length) return GRAPH.cache;
  const months = world.months.slice().sort((a, b) => a.gAbs - b.gAbs);
  const yrs = (world.years || []).slice().sort((a, b) => a.y - b.y);
  const GN = 2.399963229728653;               // 黄金角：节点自然错开，不打堆
  const out = { years: [], months: [], quarters: [], nodes: [] };
  yrs.forEach((yr, i) => {
    const a = i * 0.92 - Math.PI / 2;
    const R = 200 + i * 104;
    const yNode = {
      kind: 'year', ref: yr, yy: yr.y, i,
      x: Math.cos(a) * R,
      y: Math.sin(a) * R * 0.62,
      r: 30 + Math.min(16, (yr.months || []).length * 2)
    };
    out.years.push(yNode);
    out.nodes.push(yNode);
  });
  const byYear = new Map();
  out.years.forEach(n => byYear.set(n.yy, n));
  months.forEach((mo, j) => {
    const yn = byYear.get(mo.y);
    if (!yn) return;
    const mates = months.filter(x => x.y === mo.y);
    const at = mates.indexOf(mo);
    const spread = Math.min(Math.PI * 1.75, mates.length * 0.5);
    const a = (mates.length > 1 ? (at / (mates.length - 1) - 0.5) * spread : 0) + j * GN * 0.12;
    const rd = 78 + Math.min(46, mates.length * 5);
    const n = {
      kind: 'month', ref: mo, key: mo.key,
      x: yn.x + Math.cos(a) * rd,
      y: yn.y + Math.sin(a) * rd * 0.82,
      r: 15 + Math.min(9, (mo.count || 0) * 0.9)
    };
    out.months.push(n);
    out.nodes.push(n);
  });
  /* 季度：三个月节点的重心挂一个小标签，并记下要连的三个点 */
  (world.quarters || []).forEach(qt => {
    const pts = out.months.filter(n => n.ref.y === qt.y && n.ref.q === qt.q);
    if (pts.length < 2) return;
    let sx = 0, sy = 0;
    pts.forEach(p => { sx += p.x; sy += p.y; });
    out.quarters.push({
      kind: 'quarter', ref: qt, y: qt.y, q: qt.q, pts,
      x: sx / pts.length, y: sy / pts.length, r: 11
    });
  });
  GRAPH.cache = out; GRAPH.rev = rev; GRAPH.len = world.months.length;
  return out;
}

/* 把整张图装进视口（留出顶栏和底部浮动条的余量） */
function graphFit() {
  const L = graphBuild();
  if (!L.nodes.length) { GRAPH.k = 1; GRAPH.ox = W / 2; GRAPH.oy = H / 2; return GRAPH; }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  L.nodes.forEach(n => {
    x0 = Math.min(x0, n.x - n.r); x1 = Math.max(x1, n.x + n.r);
    y0 = Math.min(y0, n.y - n.r); y1 = Math.max(y1, n.y + n.r);
  });
  const padX = 90, padTop = 120, padBot = 110;
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const k = Math.max(0.22, Math.min(2.1, Math.min((W - padX * 2) / w, (H - padTop - padBot) / h)));
  GRAPH.k = k;
  GRAPH.ox = W / 2 - ((x0 + x1) / 2) * k;
  GRAPH.oy = (padTop + (H - padBot)) / 2 - ((y0 + y1) / 2) * k;
  return GRAPH;
}

function graphZoom(deltaY) {
  const old = GRAPH.k;
  const f = deltaY < 0 ? 1.12 : 1 / 1.12;
  GRAPH.k = Math.max(0.18, Math.min(4.2, old * f));
  const cx = W / 2, cy = H / 2;
  GRAPH.ox = cx - (cx - GRAPH.ox) * (GRAPH.k / old);
  GRAPH.oy = cy - (cy - GRAPH.oy) * (GRAPH.k / old);
  lastInput = performance.now();
}

function graphPanBy(dx, dy) {
  GRAPH.ox += dx; GRAPH.oy += dy;
  lastInput = performance.now();
}

/* 曲线：a→b，张力朝向原点，像脑图里那种柔和的神经束 */
function gEdge(g, ax, ay, bx, by, bend, color, wide) {
  const mx = (ax + bx) / 2, my = (ay + by) / 2;
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const nx = -(by - ay) / len, ny = (bx - ax) / len;
  const px = mx + nx * len * bend, py = my + ny * len * bend;
  g.strokeStyle = color;
  g.lineWidth = wide;
  g.beginPath();
  g.moveTo(ax, ay);
  g.quadraticCurveTo(px, py, bx, by);
  g.stroke();
}

function drawGraphScene() {
  const L = graphBuild();
  const g = ctx;
  g.save();
  g.fillStyle = bgGrad;
  g.fillRect(0, 0, W, H);
  g.restore();

  if (!L.nodes.length) {
    g.save();
    g.fillStyle = 'rgba(190,215,255,0.75)';
    g.font = '500 15px "Microsoft YaHei", system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText('网络视图还没有骨架 —— 先记一条，年月日就长出来了', W / 2, H / 2);
    g.restore();
    return;
  }
  if (!GRAPH.fitted || GRAPH.rev !== (typeof worldRev === 'number' ? worldRev : 0)) { graphFit(); GRAPH.fitted = true; }
  const k = GRAPH.k, ox = GRAPH.ox, oy = GRAPH.oy;
  const SX = x => ox + x * k, SY = y => oy + y * k;

  /* —— 连线：先画在底层，节点压在上面 —— */
  g.save();
  g.globalCompositeOperation = 'lighter';
  /* 年份主干：相邻年之间连一条弯的 */
  for (let i = 0; i + 1 < L.years.length; i++) {
    const a = L.years[i], b = L.years[i + 1];
    gEdge(g, SX(a.x), SY(a.y), SX(b.x), SY(b.y), 0.16, 'rgba(120,190,255,0.5)', Math.max(1, 2.4 * k));
  }
  /* 年 → 月 */
  L.months.forEach(n => {
    const yn = L.years.find(v => v.y === n.ref.y);
    if (!yn) return;
    gEdge(g, SX(yn.x), SY(yn.y), SX(n.x), SY(n.y), 0.1, 'rgba(150,205,255,0.22)', Math.max(0.6, 1.1 * k));
  });
  /* 季度弧：把同季的三个点串起来 */
  L.quarters.forEach(qt => {
    const hue = hueOf(qt.y);
    g.strokeStyle = `hsla(${hue}, 85%, 70%, 0.34)`;
    g.lineWidth = Math.max(0.8, 1.6 * k);
    g.beginPath();
    qt.pts.forEach((p, i) => {
      const x = SX(p.x), y = SY(p.y);
      if (!i) g.moveTo(x, y);
      else g.lineTo(x, y);
    });
    g.stroke();
  });
  g.restore();

  /* —— 节点 —— */
  const hover = state.hover;
  /* 季度标签 */
  L.quarters.forEach(qt => {
    const x = SX(qt.x), y = SY(qt.y);
    g.save();
    g.fillStyle = `hsla(${hueOf(qt.y)}, 90%, 72%, 0.16)`;
    g.strokeStyle = `hsla(${hueOf(qt.y)}, 90%, 74%, 0.45)`;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(x, y, Math.max(6, qt.r * k), 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.restore();
  });
  /* 月节点 */
  L.months.forEach(n => {
    const x = SX(n.x), y = SY(n.y), r = Math.max(5, n.r * k);
    const hue = hueOf(n.ref.y);
    const hot = hover && hover.kind === 'month' && hover.ref === n.ref;
    g.save();
    g.beginPath();
    g.arc(x, y, r * (hot ? 1.18 : 1), 0, Math.PI * 2);
    g.fillStyle = `hsla(${hue}, 78%, 62%, ${hot ? 0.95 : 0.72})`;
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.lineWidth = 1;
    g.stroke();
    if (k > 0.55) {
      g.fillStyle = 'rgba(12,18,32,0.92)';
      g.font = `600 ${Math.max(8, Math.min(13, 9.5 * k))}px "Microsoft YaHei", system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(n.ref.m), x, y + 0.5);
    }
    /* 月名与条数放在节点外侧 */
    if (k > 0.42) {
      g.fillStyle = hot ? 'rgba(255,255,255,0.95)' : 'rgba(200,222,255,0.62)';
      g.font = `500 ${Math.max(9, Math.min(14, 11 * k))}px "Microsoft YaHei", system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.fillText(`${n.ref.m}月${n.ref.count ? ' · ' + n.ref.count : ''}`, x, y + r + 4);
    }
    g.restore();
    if (!hits.some(h => h.ref === n.ref && h.kind === 'month')) {
      hits.push({ x, y, r: Math.max(12, r), kind: 'month', ref: n.ref });
    }
  });
  /* 年节点（画在月之上，压住线头） */
  L.years.forEach(n => {
    const x = SX(n.x), y = SY(n.y), r = Math.max(12, n.r * k);
    const hue = hueOf(n.y);
    const hot = hover && hover.kind === 'year' && hover.ref === n.ref;
    g.save();
    g.beginPath();
    g.arc(x, y, r * (hot ? 1.1 : 1), 0, Math.PI * 2);
    const grd = g.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r);
    grd.addColorStop(0, `hsla(${hue}, 92%, 74%, 0.98)`);
    grd.addColorStop(1, `hsla(${hue}, 82%, 46%, 0.94)`);
    g.fillStyle = grd;
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.7)';
    g.lineWidth = Math.max(1, 1.4 * k);
    g.stroke();
    g.fillStyle = '#08111f';
    g.font = `700 ${Math.max(10, Math.min(20, 14 * k))}px "Microsoft YaHei", system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(n.y), x, y + 0.5);
    g.fillStyle = 'rgba(200,226,255,0.66)';
    g.font = `500 ${Math.max(8, Math.min(12, 10 * k))}px "Microsoft YaHei", system-ui, sans-serif`;
    g.textBaseline = 'top';
    g.fillText(`${(n.ref.months || []).length} 个月`, x, y + r + 4);
    g.restore();
    hits.push({ x, y, r: Math.max(14, r), kind: 'year', ref: n.ref });
  });

  /* —— 左上角小字说明 —— */
  g.save();
  g.fillStyle = 'rgba(190,215,255,0.60)';
  g.font = '500 12px "Microsoft YaHei", system-ui, sans-serif';
  g.textAlign = 'left';
  g.textBaseline = 'top';
  g.fillText('网络视图 · 年 → 季 → 月 连成一张脑图 · 拖动平移 / 滚轮缩放 / 点月份跳回去 · B 返回', 22, 74);
  g.restore();
}

/* 从网络视图跳到某个月：回螺旋并把它拉到眼前 */
function graphToMonth(mo) {
  if (!mo) return;
  setScene('spiral', true);
  focusMonth(mo);
  toast(`${mo.key} · 已从网络视图跳回螺旋`);
}

function graphToYear(yr) {
  if (!yr) return;
  setScene('spiral', true);
  focusYear(yr);
  toast(`${yr.y} 年 · 共 ${(yr.months || []).length} 个月`);
}

function graphSyncBtn() {
  const b = document.getElementById ? document.getElementById('graphbtn') : null;
  if (!b || !b.classList) return;
  b.classList.toggle('on', state.scene === 'graph');
}

function graphToggle() {
  if (state.scene === 'graph') { setScene('spiral'); return; }
  setScene('graph');
  graphFit();
  toast('网络视图 · 年 / 季 / 月连成一张脑图（B 返回）');
}

/* 事件接线：顶栏按钮 / B 键 / 拖动平移 / 滚轮缩放（只在网络视图里吃事件） */
function wireGraph() {
  const btn = $('graphbtn');
  if (btn && btn.addEventListener) btn.addEventListener('click', () => graphToggle());

  const keyFn = e => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (typing) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'b' || e.key === 'B') { graphToggle(); e.preventDefault(); }
    else if (e.key === 'Escape' && state.scene === 'graph') { setScene('spiral'); }
  };
  if (window.addEventListener) window.addEventListener('keydown', keyFn);
  if (window.__mem) window.__mem.__winGraph = keyFn;

  if (!cv || !cv.addEventListener) return;
  cv.addEventListener('pointerdown', e => {
    if (state.scene !== 'graph') return;
    GRAPH.drag = { x: e.clientX, y: e.clientY, ox: GRAPH.ox, oy: GRAPH.oy, moved: 0 };
  });
  cv.addEventListener('pointermove', e => {
    const d = GRAPH.drag;
    if (!d || state.scene !== 'graph') return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.moved = Math.max(d.moved, Math.hypot(dx, dy));
    if (d.moved > 4) {
      GRAPH.ox = d.ox + dx;
      GRAPH.oy = d.oy + dy;
      lastInput = performance.now();
    }
  });
  cv.addEventListener('pointerup', () => { GRAPH.drag = null; });
  cv.addEventListener('pointercancel', () => { GRAPH.drag = null; });
  cv.addEventListener('wheel', e => {
    if (state.scene !== 'graph') return;
    e.preventDefault();
    graphZoom(e.deltaY);
  }, { passive: false });
}

try { wireGraph(); } catch (e) { if (typeof toast === 'function') toast('网络视图接线失败：' + (e && e.message)); }
