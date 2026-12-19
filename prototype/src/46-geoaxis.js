/* == 46-geoaxis.js == 地点轴：把带 GPS 的记忆铺成一条"走过的路线"
   职责：geoPlan / geoStations / geoTransform / geoFitDist / geoFocus / geoFrame / geoWheel / drawGeoScene / geoStats
   依赖：07（LAYOUT）08（project/fogAlpha）09（occludeCull）11（drawCard）02（worldRev）
   ========================================================================== */
/* 地点轴（1.8.0）
   月份是"时间"的骨架，地点轴是"空间"的骨架：同一处的照片合成一站，站与站之间连成走过的路线。
   只有照片自带 EXIF 坐标才进得来（手机拍的几乎都有；截图、下载的图没有）。
   几何：x 跟经度、y 跟纬度（北在上），z 跟第一次到访的先后 —— 越深越早，跟纵深视图一个直觉。
   不做反查地名的网络请求（本程序零网络），站名就用"第 N 站 + 坐标"，标签上给张数与日期跨度。 */

const GEOAXIS = {
  cell: 0.0045,          // 聚类格：0.0045° ≈ 500m，同一个街区落进同一格
  gap: 640,              // 相邻两站沿 z 的间距
  plate: 260,            // 经纬摊开后的半宽（最大那一维铺到 ±plate）
  ring: 42,              // 站点光环基础半径
  rMin: 46, rMax: 128,   // 一团的半径（张数越多越大）
  bandZ: 120,            // 同一站里卡片的前后抖
  wMin: 50, wMax: 92,
  tiltMax: 0.30,
  spiral: 2.399963229728653,
  camMin: 220, camMax: 2600
};

/* 一次算好，世界没变就一直用（worldRev 每次 rebuildUserLayer 都会 +1） */
const geoCache = { rev: -1, plan: { stations: [], miss: 0, total: 0 } };

function geoCoordOf(en) {
  const x = en && en.exif;
  if (!x || typeof x.lat !== 'number' || typeof x.lon !== 'number') return null;
  if (!isFinite(x.lat) || !isFinite(x.lon)) return null;
  if (Math.abs(x.lat) > 90 || Math.abs(x.lon) > 180) return null;
  return x;
}

function geoPlan(force) {
  if (!force && geoCache.rev === worldRev) return geoCache.plan;
  const cell = GEOAXIS.cell, cellM = GEOAXIS.gap;
  const bucket = new Map();
  let total = 0, miss = 0;
  const list = (world && world.entries) || [];
  for (const en of list) {
    total++;
    const c = geoCoordOf(en);
    if (!c) { miss++; continue; }
    const key = Math.round(c.lat / cell) + ',' + Math.round(c.lon / cell);
    let gr = bucket.get(key);
    if (!gr) {
      gr = { key, lat: 0, lon: 0, n: 0, entries: [], first: '', last: '' };
      bucket.set(key, gr);
    }
    gr.n++; gr.lat += c.lat; gr.lon += c.lon; gr.entries.push(en);
    const dt = en.date || '';
    if (dt && (!gr.first || dt < gr.first)) gr.first = dt;
    if (dt && (!gr.last || dt > gr.last)) gr.last = dt;
  }
  const stations = Array.from(bucket.values());
  stations.forEach(gr => { gr.lat /= Math.max(1, gr.n); gr.lon /= Math.max(1, gr.n); });

  /* 路线顺序 = 第一次到访的先后；最新的站在 z=0，最老的沉到最深处 */
  stations.sort((a, b) => (a.first < b.first ? -1 : a.first > b.first ? 1 : (a.key < b.key ? -1 : 1)));
  const lats = stations.map(g => g.lat), lons = stations.map(g => g.lon);
  const latMin = lats.length ? Math.min.apply(null, lats) : 0;
  const latMax = lats.length ? Math.max.apply(null, lats) : 0;
  const lonMin = lons.length ? Math.min.apply(null, lons) : 0;
  const lonMax = lons.length ? Math.max.apply(null, lons) : 0;
  const latMid = (latMin + latMax) / 2, lonMid = (lonMin + lonMax) / 2;
  const span = Math.max(lonMax - lonMin, (latMax - latMin) * 1.5, 1e-4);
  const sc = (GEOAXIS.plate * 2) / span;      // 最大那一维铺到 ±plate，另一维按真实比例缩
  const n = stations.length;
  stations.forEach((gr, i) => {
    gr.no = i + 1;
    gr.x = (gr.lon - lonMid) * sc;
    gr.y = (gr.lat - latMid) * sc;
    gr.z = -(n - 1 - i) * cellM;
    gr.coord = Math.abs(gr.lat).toFixed(2) + (gr.lat >= 0 ? '°N' : '°S') + ' ' +
               Math.abs(gr.lon).toFixed(2) + (gr.lon >= 0 ? '°E' : '°W');
  });
  const plan = { stations, miss, total, n };
  geoCache.rev = worldRev; geoCache.plan = plan;
  return plan;
}

/* 一团的半径：张数越多越大（跟 depth 的 countScale 一个道理，别 80 张挤在 12 张的壳里） */
function geoRadiusOf(gr) {
  const k = clamp(Math.sqrt(Math.max(1, gr.n) / 6), 0.8, 2.4);
  return { R: GEOAXIS.rMax * k, Rmin: GEOAXIS.rMin * k };
}

function geoTransform(en, gr) {
  const rnd = mulberry32((en.seed || 1) ^ 0x5bd1e995);
  const g = geoRadiusOf(gr);
  const t = ((en.idx || 0) + 0.5) / Math.max(1, gr.n);
  const rad = g.Rmin + (g.R - g.Rmin) * Math.sqrt(t);
  const ang = (en.idx || 0) * GEOAXIS.spiral + (rnd() - 0.5) * 0.38;
  const w = GEOAXIS.wMin + rnd() * (GEOAXIS.wMax - GEOAXIS.wMin);
  return {
    x: gr.x + Math.cos(ang) * rad,
    y: gr.y + Math.sin(ang) * rad * 0.86,
    z: gr.z + (rnd() * 2 - 1) * GEOAXIS.bandZ,
    w, h: w * 0.68,
    rot: (rnd() * 2 - 1) * GEOAXIS.tiltMax,
    quiet: true
  };
}

/* 把一站装进视口 */
function geoFitDist(gr) {
  const g = geoRadiusOf(gr);
  const focal = cam.focal || ((H * 0.5) / Math.tan(21 * Math.PI / 180));
  const dW = (g.R + GEOAXIS.wMax) * focal / Math.max(1, W * 0.42);
  const dH = (g.R * 0.86 + GEOAXIS.wMax * 0.7) * focal / Math.max(1, H * 0.40);
  return clamp(Math.max(dW, dH), GEOAXIS.camMin, GEOAXIS.camMax);
}

function geoFocus(gr, instant) {
  if (!gr) return false;
  if (state.scene !== 'geo') setScene('geo', true);
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  cam.wantT = { x: gr.x, y: gr.y, z: gr.z + 70 };
  cam.wantYaw = 0;
  cam.wantPitch = 0.06;
  cam.wantDist = geoFitDist(gr);
  if (instant) snapCam();
  renderCrumb(); markTimeline();
  toast(`第 ${gr.no} 站 · ${gr.coord} · ${gr.n} 张` + (gr.first ? ` · ${gr.first}${gr.last && gr.last !== gr.first ? ' → ' + gr.last : ''}` : ''));
  return true;
}

/* 整条路线装进视口 */
function geoFrame() {
  const plan = geoPlan();
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  if (!plan.stations.length) {
    cam.wantT = { x: 0, y: 0, z: 0 }; cam.wantDist = 900;
    return;
  }
  const zs = plan.stations.map(g => g.z);
  const zMid = (Math.min.apply(null, zs) + Math.max.apply(null, zs)) / 2;
  const xr = Math.max.apply(null, plan.stations.map(g => Math.abs(g.x)));
  const yr = Math.max.apply(null, plan.stations.map(g => Math.abs(g.y)));
  cam.wantT = { x: 0, y: 0, z: zMid };
  cam.wantYaw = 0;
  cam.wantPitch = 0.08;
  const spanZ = Math.max(1, Math.max.apply(null, zs) - Math.min.apply(null, zs));
  cam.wantDist = clamp(Math.max(spanZ * 0.78, xr * 2.1, yr * 2.4, 620), GEOAXIS.camMin, GEOAXIS.camMax);
  renderCrumb(); markTimeline();
}

/* 滚轮：沿路线走（跟纵深一样"往前滚 = 往下走一站"），Shift 只拉远拉近 */
function geoWheel(deltaY, shiftKey) {
  const plan = geoPlan();
  if (!plan.stations.length) return 'none';
  if (shiftKey) {
    cam.wantDist = clamp(cam.wantDist * Math.exp(deltaY * 0.0012), GEOAXIS.camMin, GEOAXIS.camMax);
    return 'dist';
  }
  const zs = plan.stations.map(g => g.z);
  const lo = Math.min.apply(null, zs) - 200, hi = Math.max.apply(null, zs) + 500;
  const next = clamp(cam.wantT.z + deltaY * 0.9, lo, hi);
  if (Math.abs(next - cam.wantT.z) < 1e-9) return 'edge';
  cam.wantT.z = next;
  cam.wantT.x = 0; cam.wantT.y = 0;
  return 'axis';
}

/* 诊断/测试用的一句读数 */
function geoStats() {
  const p = geoPlan();
  return { stations: p.stations.length, withCoord: p.total - p.miss, miss: p.miss, total: p.total };
}

/* ---------------- 绘制 ---------------- */
function drawGeoScene() {
  const plan = geoPlan();
  const now = performance.now();
  const D = GEOAXIS;
  if (!plan.stations.length) return;

  /* 1) 路线：按到访顺序连成一串，虚线慢慢流（"走过的路"而不是"一堆点"） */
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = 'rgba(150,205,255,0.26)';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([11, 13]);
  ctx.lineDashOffset = -(now * 0.02) % 24;
  ctx.beginPath();
  let on = false;
  for (const gr of plan.stations) {
    const p = project({ x: gr.x, y: gr.y, z: gr.z });
    if (!p) { on = false; continue; }
    if (on) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); on = true; }
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();

  /* 2) 站点：光环 + 序号 + 坐标 + 张数（站多了就只给小字，别糊满屏） */
  const wide = plan.stations.length <= 14;
  for (const gr of plan.stations) {
    const c = project({ x: gr.x, y: gr.y, z: gr.z });
    if (!c) continue;
    const fg = fogAlpha(c.z);
    const hov = state.hover && state.hover.kind === 'geostation' && state.hover.ref === gr;
    const rr = clamp(D.ring * c.f / 400, 10, 46) * (hov ? 1.16 : 1);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `rgba(160,212,255,${(hov ? 0.62 : 0.24) * fg})`;
    ctx.lineWidth = hov ? 2 : 1.2;
    ctx.beginPath();
    ctx.arc(c.x, c.y, rr, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(1.6, rr * 0.16), 0, TAU);
    ctx.fillStyle = `rgba(198,228,255,${0.7 * fg})`;
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = `rgba(214,232,255,${(hov ? 0.96 : 0.62) * fg})`;
    ctx.font = '600 11px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(`第 ${gr.no} 站 · ${gr.n} 张`, c.x + rr + 8, c.y - 6);
    if (wide || hov) {
      ctx.fillStyle = `rgba(176,198,228,${0.52 * fg})`;
      ctx.font = '10px ui-monospace,Menlo,Consolas,monospace';
      ctx.fillText(gr.coord, c.x + rr + 8, c.y + 8);
    }
    ctx.restore();
    hits.push({ x: c.x, y: c.y, r: Math.max(14, rr), kind: 'geostation', ref: gr });
  }

  /* 3) 卡片：同一站围着站心散开，按纵深排序画 */
  const items = [];
  const node = {};
  for (const gr of plan.stations) {
    for (const en of gr.entries) {
      const tr = geoTransform(en, gr);
      const p = project(tr);
      if (!p) continue;
      node[en.id] = { tr, p };      // 连线光丝要用
      items.push({ z: p.z, en, tr, p, fn: () => drawCard(en, tr, p) });
    }
  }
  items.sort((a, b) => b.z - a.z);
  if (typeof drawBrainLinks === 'function') drawBrainLinks(node);
  const skip = occludeCull(items);
  diagCull = 0;
  for (let i = 0; i < items.length; i++) if (!skip[i]) items[i].fn(); else diagCull++;
  imgPump();

  /* 4) 没坐标的那些：一句说明，别让人以为照片丢了 */
  if (plan.miss > 0) {
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(176,198,228,0.52)';
    ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(`${plan.miss} 条记忆没有坐标（手机/相机拍的照片才带 GPS），地点轴里不显示`, 18, H - 14);
    ctx.restore();
  }
}

/* 顶栏「🧭 地点轴」：开了就进去，已经在里面就退回螺旋（跟 Y 键一个行为） */
try {
  (function geoBtnWire() {
    const b = typeof $ === 'function' ? $('geobtn') : null;
    if (!b || !b.addEventListener) return;
    b.addEventListener('click', function () {
      setScene(state.scene === 'geo' ? 'spiral' : 'geo');
    });
  })();
} catch (e) {}
