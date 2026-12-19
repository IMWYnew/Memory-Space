/* == 49-orbit.js == 星系导航：布局与相机（1.13.0 起"任意节点都是一个星系"）
   职责：ORBIT / orbitKeyNow / orbitNode / orbitPlan / orbitShellsOf / orbitCardPos / orbitShellNeed / orbitTransform / orbitFitDist / orbitFrame / orbitEnter / orbitUp / orbitPick / orbitSiblingStep / orbitFocusYear / orbitFocusMonth / orbitYearStep / orbitWheel / orbitStats
   依赖：01（clamp/TAU/world/state）08（cam/snapCam/focal）16（toast）50（galaxyNode/Crumb/Validate）；绘制在 51
   ========================================================================== */
/* 从"一年一个太阳系"到"任意节点都是一个星系"（1.13.0）
   用户要的是可无限下钻的脑链空间：空间 → 年 → 月 → 周 → 日 → 组。
   这一份把原来写死"year → months"的布局抽成**通用布局**：给定一个节点（50-galaxy 的树），
   把它的子节点摆成一圈行星、把子节点自己的卡挂成云。换层只是换 state.galaxyKey。

   三条必须守住的几何（改了就回到"卡片挤成一团"）：
   1) **壳半径由张数算出来，不是常数**。实测同壳 N 张卡不重叠需要 R ≈ 1.43·w·√N；
      1.12.4 之前 `oCloud` 被 clamp 的上限钉死在 ~141，30 张卡需要 823 —— 于是全挤在行星表面。
      现在 orbitShellNeed() 直接按"最近邻中心距 ≥ gapMin·卡宽"反解 R（探针法，见该函数），
      一劳永逸，不再有魔法数字。
   2) **一圈放不下就分多壳**。17~24 张分两层同心壳（1.12.4 是硬塞一层）。
   3) **行星圈间距按云半径推**：`oR_i = max(日历半径, oR_{i-1} + (云_{i-1}+云_i)·stepK)`。
      日历半径保证"12 月永远最外"这条心智模型（只有 7 月时它就在第 7 圈），
      推出去的那部分保证"大月不盖住邻居"。 */
const ORBIT = {
  sunR: 86,            // 恒星半径基准（按整棵子树的张数缩放，见 orbitPlan）
  sunMin: 58, sunMax: 120,
  r0: 240,             // 第一颗行星的轨道半径；之后按日历序 +rStep
  rStep: 150,
  rise: 16,            // 每往外一圈抬高多少 —— 盘面是螺旋而不是一张平纸
  ringSeg: 56,
  planetMin: 14, planetMax: 46,
  moonBase: 54,        // 卡团的最小壳半径 = 行星半径 + moonBase
  wMin: 92, wMax: 150, // 卡片世界尺寸
  hRatio: 0.66,
  tilt: 0.14,
  cardMinPx: 40,       // 卡宽投影小于这个像素就不画（远景只留恒星 + 行星）
  spin: 0.05,          // 公转角速度 rad/s
  idleMs: 2000,
  camMin: 300, camMax: 16000,
  fitK: 1.15,
  pitch: 0.58,
  /* 星系嵌套的三把尺子（50-galaxy 也读这三个） */
  cOne: 16,            // 一层壳放得下的卡
  shellsMax: 3,        // 多壳上限
  gapMin: 1.45,        // 同壳相邻卡中心距 ≥ gapMin × 卡宽（采样带随机抖动，留足余量）
  stepK: 0.36,         // 行星圈间距 = (两云半径和) × stepK（再按行星数量放宽，见 orbitPlan）
  sunPad: 1.35,        // 第一圈必须让开「恒星半径 × sunPad + 光晕」
  cloudIn: 0.75,       // 卡团只占壳的外段（最内一张在 0.7×云半径），让位按这段算
  air: 46              // 恒星与第一颗行星之间的最小空气
};

const orbitCache = { rev: -1, key: null, plan: null };

/* 自己的 hsla（01-core 里没有配色助手，别再往 core 塞东西） */
function orbitHSL(h, s, l, a) {
  return 'hsla(' + ((h % 360) + 360) % 360 + ',' + s + '%,' + l + '%,' + a + ')';
}

/* 当前停在哪个节点：键失效（换空间 / 删光了）就落回最新一年 */
function orbitKeyNow() {
  const k = typeof galaxyValidate === 'function' ? galaxyValidate(state.galaxyKey) : state.galaxyKey;
  if (k) return k;
  const nd = typeof galaxyLatest === 'function' ? galaxyLatest() : null;
  state.galaxyKey = nd ? nd.key : null;
  return state.galaxyKey;
}
function orbitNode() {
  const k = orbitKeyNow();
  return k && typeof galaxyNode === 'function' ? galaxyNode(k) : null;
}

/* ---------------- 壳半径：按最近邻反解 ---------------- */
function orbitShellsOf(cnt) {
  return clamp(Math.ceil(Math.max(1, cnt) / ORBIT.cOne), 1, ORBIT.shellsMax);
}

/* 第 idx 张卡在壳内的方向（探针与真渲染共用这一份，否则测的和看的是两回事） */
function orbitCardPos(idx, cnt, oPlanetR, oCloud, phase) {
  const n = Math.max(1, cnt);
  const sh = orbitShellsOf(n);
  const inner = Math.max(oPlanetR * 1.35, oCloud * 0.70);
  const u = (idx + 0.5) / n;
  let rad;
  if (sh <= 1) rad = inner + (oCloud - inner) * Math.sqrt(u);
  else {
    const s = Math.min(sh - 1, Math.floor(idx * sh / n));
    rad = inner + (oCloud - inner) * (s / (sh - 1));
  }
  const yy = 1 - 2 * u;
  const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
  const th = idx * 2.399963229728653 + (phase || 0);
  return { x: Math.cos(th) * rr * rad, y: yy * 0.72 * rad, z: Math.sin(th) * rr * rad };
}

/* 让 n 张宽 w 的卡互不重叠所需的最小壳半径。
   做法：在探针半径上量出最近邻距离，再按"半径 ∝ 距离"一次线性反解（球面采样下确实近似线性），
   最后夹在 [地板, 地板 + 80 卡宽] 之间 —— 上限是防"某个节点 200 张"把盘撑到天上去（那时应该下钻）。 */
function orbitShellNeed(cnt, planetR, wAve, base) {
  const n = Math.max(1, cnt);
  const floor = Math.max(base, planetR * 1.35, wAve * 0.62);
  if (n <= 1) return floor;
  const probe = 1000;
  const ps = [];
  for (let i = 0; i < n; i++) ps.push(orbitCardPos(i, n, planetR, probe, 0.3));
  let minD = Infinity;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = ps[i], b = ps[j];
    const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    if (d < minD) minD = d;
  }
  const need = wAve * ORBIT.gapMin;
  const R = probe * need / Math.max(1e-6, minD);
  return clamp(R, floor, floor + wAve * 80);
}

/* ---------------- 盘面计划 ---------------- */
function orbitPlan(force) {
  const key = orbitKeyNow();
  const nd = key && typeof galaxyNode === 'function' ? galaxyNode(key) : null;
  if (!force && orbitCache.rev === worldRev && orbitCache.key === key && orbitCache.plan) return orbitCache.plan;
  const O = ORBIT;
  const kids = (nd && nd.kids ? nd.kids : []).slice();
  const total = nd ? nd.n : 0;
  const sunR = clamp(O.sunMin * Math.sqrt(Math.max(1, total) / 12), O.sunMin, O.sunMax);
  const wAve = O.wMin + (O.wMax - O.wMin) * 0.775;
  let maxC = 1;
  kids.forEach(k => { if (k.n > maxC) maxC = k.n; });
  let prevR = 0, prevC = 0;
  /* 行星越多，圈间距越松（用户要的"按行星数量自动拉开"）：12 个月时再宽 1.5 倍 */
  const nK = 1 + 0.05 * Math.min(8, Math.max(0, kids.length - 2));
  const stepK = O.stepK * nK;
  /* 恒星也占地方（还有光晕）：第一圈必须让开它，否则那颗行星的卡团直接贴在恒星表面 */
  const sunPad = sunR * O.sunPad;
  kids.forEach((k, i) => {
    const ord = nd.kind === 'year' && k.kind === 'month' && k.m ? k.m - 1 : i;
    const baseR = O.r0 + ord * O.rStep;
    const pr = O.planetMin + (O.planetMax - O.planetMin) * Math.sqrt(Math.max(1, k.n) / maxC);
    const shrink = clamp(1.12 - 0.055 * Math.sqrt(Math.max(1, k.n)), 0.62, 1);
    const leaf = !k.kids || !k.kids.length;
    k.oPlanetR = pr;
    /* 是"卡团"就按张数算壳；是"还有子星的星系"就只留一点自身云（它自己的盘会另算） */
    k.oCloud = leaf
      ? orbitShellNeed(k.n, pr, wAve * shrink, pr + O.moonBase)
      : Math.max(pr + O.moonBase + 40, pr * 1.95);
    const need = i === 0 ? 0 : (prevC + k.oCloud) * stepK;
    /* 让位只按卡团外段算：最内一张卡在 0.7×云半径，用它才不至于把盘撑成一圈孤岛 */
    const clear0 = sunPad + k.oCloud * O.cloudIn + O.air;
    k.oR = i === 0
      ? Math.max(baseR, clear0)
      : Math.max(baseR, prevR + Math.max(O.rStep, need), clear0 * 0.5);
    k.oA = kids.length > 1 ? -Math.PI / 2 + i * (TAU / kids.length) : -Math.PI / 2;
    k.oY = (k.oR - O.r0) / O.rStep * O.rise;
    k.oHue = (i * 34 + 190) % 360;            // 相邻色相差 34°：一眼分得开又不刺眼
    prevR = k.oR; prevC = k.oCloud;
  });
  /* 以盘面中心为 0：镜头 wantT 才好装（原来靠 plan.yMid 补偿，这里直接居中） */
  let midY = 0;
  if (kids.length) {
    let lo = Infinity, hi = -Infinity;
    kids.forEach(k => { lo = Math.min(lo, k.oY); hi = Math.max(hi, k.oY); });
    midY = (lo + hi) / 2;
    kids.forEach(k => { k.oY -= midY; });
  }
  /* 到底了（没有子星）：这一层的卡直接挂在自己恒星那圈壳上 */
  let self = null;
  if (nd && nd.entries && nd.entries.length && !kids.length) {
    const n = nd.entries.length;
    const R = orbitShellNeed(n, sunR, wAve * clamp(1.12 - 0.055 * Math.sqrt(n), 0.62, 1), sunR + O.moonBase);
    self = { key: nd.key + '#self', kind: nd.kind, n, entries: nd.entries, oR: 0, oY: 0, oA: 0, oPlanetR: sunR, oCloud: R };
  }
  let outer = O.r0 * 0.45;
  kids.forEach(k => { outer = Math.max(outer, k.oR); });
  if (self) outer = Math.max(outer, self.oCloud);
  const plan = {
    key, kind: nd ? nd.kind : 'space', label: nd ? nd.label : '', sub: nd ? nd.sub : '',
    node: nd, kids, months: nd && nd.kind === 'year' ? kids : [],
    self, total, sunR, outer, year: nd ? nd.y : null, yMid: 0, maxCount: maxC,
    parent: nd && nd.parent && typeof galaxyNode === 'function' ? galaxyNode(nd.parent) : null,
    crumb: key && typeof galaxyCrumb === 'function' ? galaxyCrumb(key) : []
  };
  orbitCache.rev = worldRev; orbitCache.key = key; orbitCache.plan = plan;
  return plan;
}

/* ---------------- 公转 / 坐标 ---------------- */
let orbitSpin = 0, orbitSpinAt = 0;
function orbitSpinNow() { return orbitSpin; }
function orbitSpinTick() {
  const now = performance.now();
  if (!orbitSpinAt) { orbitSpinAt = now; return orbitSpin; }
  const dt = clamp((now - orbitSpinAt) / 1000, 0, 0.06);
  orbitSpinAt = now;
  const idle = now - (typeof lastInput === 'number' ? lastInput : 0);
  if (idle > ORBIT.idleMs) orbitSpin = (orbitSpin + dt * ORBIT.spin) % TAU;
  return orbitSpin;
}

/* 子节点（行星 / 恒星自己）的世界坐标 */
function orbitPlanetPos(ch, plan) {
  const a = (ch.oA || 0) + orbitSpinNow();
  const R = ch.oR || 0;
  return { x: Math.cos(a) * R, y: ch.oY || 0, z: Math.sin(a) * R };
}

/* 一张卡：挂在自己那颗行星（或恒星）周围的球壳上。黄金角采样 + 逐卡种子抖动 */
function orbitTransform(en, ch, plan) {
  const O = ORBIT;
  const P = orbitPlanetPos(ch, plan);
  const rnd = mulberry32(((en.seed || 1) ^ 0x51ed270b) >>> 0);
  const cnt = Math.max(1, (ch.entries && ch.entries.length) || 1);
  const idx = clamp(en.idx || 0, 0, cnt - 1);
  const u = (idx + 0.5) / cnt;
  const sh = orbitShellsOf(cnt);
  const inner = Math.max((ch.oPlanetR || 1) * 1.35, (ch.oCloud || 1) * 0.70);
  let rad;
  if (sh <= 1) rad = inner + (ch.oCloud - inner) * Math.sqrt(u);
  else {
    const s = Math.min(sh - 1, Math.floor(idx * sh / cnt));
    rad = inner + (ch.oCloud - inner) * (s / (sh - 1));
  }
  const yy = 1 - 2 * u;
  const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
  const th = idx * 2.399963229728653 + rnd() * 0.6;
  const pos = { x: P.x + Math.cos(th) * rr * rad, y: P.y + yy * 0.72 * rad, z: P.z + Math.sin(th) * rr * rad };
  const shrink = clamp(1.12 - 0.055 * Math.sqrt(cnt), 0.62, 1.0);
  const w0 = clamp(O.wMin + (O.wMax - O.wMin) * (0.55 + 0.45 * rnd()), O.wMin, O.wMax) * shrink;
  return {
    x: pos.x, y: pos.y, z: pos.z,
    w: w0, wFull: w0, h: w0 * O.hRatio,
    rot: (rnd() - 0.5) * O.tilt,
    quiet: true
  };
}

function orbitFitDist(plan) {
  const p = plan || orbitPlan();
  const focal = cam.focal || ((H * 0.5) / Math.tan(21 * Math.PI / 180));
  return clamp((p.outer * ORBIT.fitK * focal) / Math.max(1, H * 0.5 * 0.9), ORBIT.camMin, ORBIT.camMax);
}

/* 整盘装进视口：镜头退到盘外上方。这一层是"会话的落脚点"，也是 enter/up 的收尾动作 */
function orbitFrame() {
  const p = orbitPlan(true);
  state.entry = null;
  hideDetail();
  cam.wantT = { x: 0, y: p.yMid, z: 0 };
  cam.wantYaw = 0;
  cam.wantPitch = ORBIT.pitch;
  cam.wantDist = orbitFitDist(p);
  renderCrumb(); markTimeline();
  return p;
}

/* 进一层（点行星 / 点面包屑 / 滚轮推到底） */
function orbitEnter(x) {
  const key = typeof x === 'string' ? x : (x && x.key);
  if (!key || typeof galaxyNode !== 'function') return false;
  const nd = galaxyNode(key);
  if (!nd) return false;
  state.galaxyKey = nd.key;
  state.year = nd.y != null ? nd.y : state.year;
  if (nd.kind === 'month') { state.level = 'month'; state.month = nd; }
  else if (nd.kind === 'week' || nd.kind === 'day' || nd.kind === 'group') { state.level = 'month'; state.month = nd; }
  const p = orbitFrame();
  toast(nd.label + ' · ' + nd.n + ' 条记忆' + (p.kids.length ? ' · ' + p.kids.length + ' 颗' : ''));
  return true;
}

/* 退一层（点恒星 / Esc / 滚轮拉到底）。根节点没上一级，返回 false 让调用方决定 */
function orbitUp() {
  const nd = orbitNode();
  if (!nd || !nd.parent) return false;
  const par = galaxyNode(nd.parent);
  if (!par) return false;
  state.galaxyKey = par.key;
  if (par.kind === 'month') { state.level = 'month'; state.month = par; }
  else if (par.kind === 'space' || par.kind === 'year') { state.level = 'all'; state.month = null; }
  orbitFrame();
  toast('回到 ' + par.label);
  return true;
}

/* 点到了什么：行星 = 进去，恒星 = 退出去 */
function orbitPick(h) {
  if (!h) return false;
  if (h.kind === 'galaxy') return orbitEnter(h.ref);
  if (h.kind === 'galaxyup') return orbitUp();
  if (h.kind === 'galaxycrumb') return orbitEnter(h.ref);
  return false;
}

/* 同级前后换一个（[ ]）：只在本层兄弟之间走 */
function orbitSiblingStep(dir) {
  const nd = orbitNode();
  if (!nd || !nd.parent) return false;
  const sib = galaxySiblings(nd.key);
  if (sib.length < 2) return false;
  let i = sib.findIndex(s => s.key === nd.key);
  if (i < 0) i = 0;
  i = (i + (dir >= 0 ? 1 : -1) + sib.length) % sib.length;
  return orbitEnter(sib[i]);
}

/* 兼容旧接口（螺旋那边点年 / 点月也会走这两个） */
function orbitYearOf() {
  const nd = orbitNode();
  if (nd && nd.y != null) return { y: nd.y, months: [] };
  const ys = world.years || [];
  if (!ys.length) return null;
  const hit = state.year != null ? ys.find(y => y.y === state.year) : null;
  return hit || ys[ys.length - 1];
}
function orbitFocusYear(yr) {
  if (!yr) return false;
  const ys = world.years || [];
  const year = yr.y != null ? yr.y : yr;
  const target = ys.find(x => x.y === year);
  if (!target) return false;
  state.year = year; state.month = null; state.entry = null;
  state.galaxyKey = 'g/' + year;
  const p = orbitFrame();
  toast(year + ' 年 · ' + p.kids.length + ' 个下级 · ' + p.total + ' 条记忆');
  return true;
}
function orbitYearStep(dir) {
  const ys = (world.years || []).slice().sort((a, b) => a.y - b.y);
  if (!ys.length) return false;
  const nd = orbitNode();
  const cur = nd && nd.y != null ? nd.y : null;
  let i = cur != null ? ys.findIndex(x => x.y === cur) : ys.length - 1;
  if (i < 0) i = ys.length - 1;
  i = (i + (dir >= 0 ? 1 : -1) + ys.length) % ys.length;
  return orbitFocusYear(ys[i]);
}
/* 聚焦某颗行星（不进去，只把镜头推到它外侧）：螺旋那边的 focusMonth 复用这个手感 */
function orbitFocusMonth(mo, instant) {
  const p = orbitPlan();
  if (!mo) return false;
  const P = orbitPlanetPos(mo, p);
  const a = (mo.oA || 0) + orbitSpinNow();
  if (mo.m) { state.level = 'month'; state.month = mo; state.year = mo.y; }
  state.entry = null;
  hideDetail();
  cam.wantT = { x: P.x, y: P.y, z: P.z };
  cam.wantYaw = Math.atan2(Math.cos(a), Math.sin(a));
  cam.wantPitch = 0.16;
  cam.wantDist = clamp((mo.oCloud || 200) * 2.35, ORBIT.camMin, ORBIT.camMax);
  if (instant) snapCam();
  renderCrumb(); markTimeline();
  return true;
}

/* 滚轮：推近 / 拉远。推到最近还继续往前 = 进最近的那颗行星；拉到最远还继续 = 退一层 */
function orbitWheel(deltaY, shiftKey) {
  const p = orbitPlan();
  const k = shiftKey ? 0.0006 : 0.0012;
  const top = Math.max(p.outer * 4.2, ORBIT.camMin + 400);
  const want = cam.wantDist * Math.exp(deltaY * k);
  const next = clamp(want, ORBIT.camMin, top);
  /* 已经在尽头还继续滚：换层（这是"滚轮越界自动进出"那条交互） */
  if (deltaY < 0 && next <= ORBIT.camMin + 1 && p.kids && p.kids.length) {
    const near = p.kids.slice().sort((a, b) => (a.oR || 0) - (b.oR || 0))[0];
    if (near && orbitEnter(near)) return 'enter';
  }
  if (deltaY > 0 && want >= top - 1 && p.parent) {
    if (orbitUp()) return 'back';
  }
  if (Math.abs(next - cam.wantDist) < 1e-9) return 'edge';
  cam.wantDist = next;
  return 'dist';
}

function orbitStats() {
  const p = orbitPlan();
  return {
    key: p.key, kind: p.kind, label: p.label,
    year: p.year, months: p.kids.length, entries: p.total,
    sun: Math.round(p.sunR), outer: Math.round(p.outer), fit: Math.round(orbitFitDist(p)),
    depth: p.crumb.length
  };
}
