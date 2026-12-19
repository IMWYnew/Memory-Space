/* == 08-camera.js == 相机 / 画布 / 全局 state / 辉光星空（原 app.js:943-1077）
   职责：updateBasis / project / resize / state / hits / monthGlow / glow / STARS
   依赖：07（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 3. 相机 ---------------- */
const cam = {
  t: { x: 0, y: -420, z: 0 },
  wantT: { x: 0, y: -420, z: 0 },
  yaw: 1.0, wantYaw: 1.0,
  pitch: 0.12, wantPitch: 0.12,
  dist: 2600, wantDist: 2600,
  focal: 1100,
  pos: { x: 0, y: 0, z: 0 },
  right: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  fwd: { x: 0, y: 0, z: -1 }
};

function updateBasis() {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const dir = { x: cp * Math.sin(cam.yaw), y: sp, z: cp * Math.cos(cam.yaw) };
  cam.pos = {
    x: cam.t.x + dir.x * cam.dist,
    y: cam.t.y + dir.y * cam.dist,
    z: cam.t.z + dir.z * cam.dist
  };
  const f = { x: -dir.x, y: -dir.y, z: -dir.z };
  cam.fwd = f;
  // right = normalize(cross(fwd, worldUp))
  let rx = -f.z, ry = 0, rz = f.x;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; rz /= rl;
  cam.right = { x: rx, y: ry, z: rz };
  // up = cross(right, fwd)
  cam.up = {
    x: ry * f.z - rz * f.y,
    y: rz * f.x - rx * f.z,
    z: rx * f.y - ry * f.x
  };
}

function project(p) {
  const dx = p.x - cam.pos.x, dy = p.y - cam.pos.y, dz = p.z - cam.pos.z;
  const zc = dx * cam.fwd.x + dy * cam.fwd.y + dz * cam.fwd.z;
  if (zc < 4) return null;
  const sx = dx * cam.right.x + dy * cam.right.y + dz * cam.right.z;
  const sy = dx * cam.up.x + dy * cam.up.y + dz * cam.up.z;
  const f = cam.focal / zc;
  return { x: W * 0.5 + sx * f, y: H * 0.5 - sy * f, z: zc, f };
}

/* ---------------- 相机 NaN 兜底 ----------------
   一个 NaN 就够废掉整个画面：cam.t.x = NaN 之后 project() 全部返回 null（zc 比较恒为假），
   lerp 只会把 NaN 一代代传下去 —— 现象是「一张卡都不画、滚轮缩放和左键拖动全无反应、
   连换视图都看不出变化」，而且不会自愈，只能刷新页面。
   NaN 的来源很杂（本月几何还没算好就被聚焦、除零、坏存档里的坐标），逐个取值点判空既琐碎
   又会漏，所以在这里做一道每帧的统一闸：上一帧全有限的值就是安全点，撞上 NaN 就整组回退。
   update()（13-input.js）每帧在 lerp 之后调它一次。 */
let camLastGood = null;

function camSanitize() {
  const scalars = ['yaw', 'pitch', 'dist', 'wantYaw', 'wantPitch', 'wantDist'];
  let bad = '';
  for (let i = 0; i < scalars.length; i++) {
    const k = scalars[i];
    if (!isFinite(cam[k])) bad = k;
  }
  const vecs = ['t', 'wantT'];
  for (let i = 0; i < vecs.length; i++) {
    const p = vecs[i];
    if (!cam[p] || typeof cam[p] !== 'object') { cam[p] = { x: 0, y: 0, z: 0 }; bad = bad || p; continue; }
    ['x', 'y', 'z'].forEach(a => { if (!isFinite(cam[p][a])) bad = bad || (p + '.' + a); });
  }
  if (!bad) {
    camLastGood = { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, tx: cam.t.x, ty: cam.t.y, tz: cam.t.z };
    return false;
  }
  const g = camLastGood;
  cam.wantYaw = cam.yaw = g ? g.yaw : 1.0;
  cam.wantPitch = cam.pitch = g ? g.pitch : 0.12;
  cam.wantDist = cam.dist = g ? g.dist : 1310;
  const tx = g ? g.tx : 0, ty = g ? g.ty : 0, tz = g ? g.tz : 0;
  cam.t = { x: tx, y: ty, z: tz };
  cam.wantT = { x: tx, y: ty, z: tz };
  if (typeof runErrNote === 'function') runErrNote('相机数值非法（' + bad + '），已回退到上一帧');
  return true;
}

const fogAlpha = z => clamp((3700 - z) / 2700, 0.04, 1);
/* 一张卡在屏幕上"盖掉多少"（0~1）。与 11-cards.js 卡片本体的透明度同一支公式：
   a = fogAlpha(z) × (0.94 - clamp((z-300)/2400, 0, 0.35))，近处 0.94、远处 0.59。
   09-draw 的遮挡剔除用它当"浓度"：半透明的卡只糊掉一部分，后面的卡还看得见。
   两处必须一起改，只改一处等于让剔除和画面各说各话。 */
const cardCoverOf = p => {
  const z = (p && typeof p.z === 'number') ? p.z : 0;   // 手搓的 item 可能没 z：按最近的一档算
  return clamp(fogAlpha(z) * (0.94 - clamp((z - 300) / 2400, 0, 0.35)), 0, 1);
};

/* ---------------- 4. 画布 ---------------- */
const cv = document.getElementById('stage');
const ctx = cv.getContext('2d', { alpha: false });
let W = 0, H = 0, dpr = 1, bgGrad = null;
/* 渲染精度上限：画布的物理像素 = CSS 尺寸 × min(devicePixelRatio, dprCap)。
   1511×716 的窗口在 DPR 2 下就是 3022×1432 ≈ 4.3MP —— 每帧整屏重绘 + 整屏合成上传，
   这一项比画多少张卡片更贵。显卡吃不住时调到 1.5 / 1 立刻见效，代价只是字和图稍软。
   为什么要留这个旋钮：F3 显示 draw 7ms、解码队列 0，帧率却只有 27 —— 瓶颈不在 JS 在合成，
   只能靠减像素量来验。 */
let dprCap = 2;
function dprCapOf() { return dprCap; }
function setDprCap(v) {
  const n = Number(v);
  dprCap = (isFinite(n) && n >= 1 && n <= 3) ? n : 2;
  resize();
  /* 卡片底/边框的位图是按 dpr 烤的（见 43-cardsprite.js）：倍率一换就得重烤，
     否则新倍率下会把按旧倍率烤的图放大，边缘发虚。 */
  if (typeof cardSprClear === 'function') cardSprClear();
  return dprCap;
}

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, dprCap);
  W = window.innerWidth;
  H = window.innerHeight;
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const g = ctx.createRadialGradient(W * 0.5, H * 0.4, 0, W * 0.5, H * 0.46, Math.max(W, H) * 0.8);
  g.addColorStop(0, '#0c1428');
  g.addColorStop(0.42, '#070a16');
  g.addColorStop(1, '#03040a');
  bgGrad = g;
  cam.focal = (H * 0.5) / Math.tan(21 * Math.PI / 180);
}
window.addEventListener('resize', resize);
resize();

/* ---------------- 5. 状态 ---------------- */
const state = {
  level: 'all',       // all | year | month | entry
  year: null,
  month: null,
  entry: null,
  view: 'corridor',   // corridor | pile | scatter
  hover: null,
  leftRotate: false,  // true = 左键长按旋转（右键旋转合并到左键），右/中键仍可用
  walkAt: 1,          // 回廊里当前走到第几格
  scene: 'spiral',    // spiral = 螺旋记忆视图 | depth = 纵深碎片视图
  /* 纵深碎片的三加一滑杆（只影响纵深视图里"一团碎片"的排布，螺旋视图不读它）
     radius 0.75 / size 1.25 是有来历的：默认 1/1 时一股脑塞进来会显小，壳也偏大，
     调成 0.75 的壳 + 1.25 的卡，画面里"人眼先看到照片"而不是先看到一圈空隙。 */
  depthCfg: { gap: 1, radius: 0.75, size: 1.25, curve: 0.65 },
  /* 远景模糊：从镜头多远处开始糊、糊到最浓要过渡多长、最浓几像素 */
  blurCfg: { on: true, start: 1400, span: 2600, max: 2.6 },
  // 多选批量删除：ids 是勾上的卡（存 entry.id），confirmAt 是「再点一次确认」的时刻
  multi: { on: false, ids: new Set(), confirmAt: 0 },
  sceneAt: -1e9       // 上次切换视图的时刻（碎片从站点炸开的过渡动画用）
};
const hits = [];

/* 月节点亮度：内容越多越亮，但必须有个下限——空月份也不能黑到看不见 */
let monthPeak = 0;
function monthGlow(mo) {
  if (!monthPeak) monthPeak = world.months.reduce((m, x) => Math.max(m, x.count || 0), 1);
  const t = clamp((mo.count || 0) / monthPeak, 0, 1);
  return 0.40 + 0.60 * Math.pow(t, 0.62);      // 0.40（空月）… 1.00（最满的月）
}

/* ---------------- 6. 静态资源（辉光/星空） ---------------- */
const glowCache = new Map();
function glow(hue) {
  let c = glowCache.get(hue);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const rg = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  rg.addColorStop(0, `hsla(${hue},95%,80%,.95)`);
  rg.addColorStop(0.22, `hsla(${hue},95%,68%,.42)`);
  rg.addColorStop(0.55, `hsla(${hue},92%,58%,.10)`);
  rg.addColorStop(1, `hsla(${hue},90%,50%,0)`);
  g.fillStyle = rg;
  g.fillRect(0, 0, 128, 128);
  glowCache.set(hue, c);
  return c;
}

const STARS = (() => {
  const r = mulberry32(20221124);
  const out = [];
  for (let i = 0; i < 340; i++) {
    const th = r() * TAU;
    const ph = Math.acos(2 * r() - 1);
    const rad = 950 + r() * 2100;
    out.push({
      x: rad * Math.sin(ph) * Math.cos(th),
      y: rad * Math.cos(ph) * 0.55 - 400,
      z: rad * Math.sin(ph) * Math.sin(th),
      s: r()
    });
  }
  return out;
})();

