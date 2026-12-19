/* == 48-sphere.js == 记忆球体：全部卡片贴在一个透明球壳上，按月聚成簇
   职责：SPHERE / spherePlan / sphereUnit / sphereTransform / sphereFitDist / sphereFrame / sphereFocusMonth / sphereWheel / sphereStats / drawSphereScene / sphereSpinTick / sphereCfg* / spherePaneToggle
   依赖：07（world.months 的 g）08（project/updateBasis/cam）09（occludeCull）11（drawCard）
   ========================================================================== */
/* 记忆球体（1.12.0）
   为什么值得单独一个视图：螺旋、纵深、地点轴、主题轨道都是"沿着某条线走"，
   球体是唯一一个"一眼看整体"的形态 —— 所有记忆贴在一个球壳上，自转着慢慢转过来。
   几何：把时间铺成球面上的一条螺旋（纬度 = 时间，经度 = 转圈），每个月是螺旋上的一个点，
   这个月的卡片围着它在一小块球冠上散开 —— 于是"年月"这条脑链在球面上也是连续的，
   不会像纯黄金角采样那样把同月的内容打散到球两侧。
   朝向：卡片法线 = 球心到卡片的径向。边缘的卡被压缩、变扁（近似 3D 转面），而不是一张张
   平铺的"贴纸"，这是它看起来像球而不是"圆形贴图"的关键。 */

const SPHERE = {
  R0: 620,             // 基础半径（内容少时）
  rMin: 470, rMax: 900,
  countRef: 120,       // 参考条数：R = R0 × sqrt(总数 / 这个数)
  turns: 4.2,          // 时间螺旋绕球几圈（越大越密，月份之间越近）
  phi0: 0.14, phi1: 0.86,   // 时间占的纬度带（避开两极：极点上朝向会退化）
  capMin: 0.05, capMax: 1.20,   // 球冠角半径的上下限；实际 = fill · capK · √(这月张数 / 总数)（见 spherePlan）
  capK: 1.55,          // 角半径系数：张数占比 63% 的月 ≈ 0.62×1.55×0.79 ≈ 0.76 rad（43°）
  liftMin: 1.0, liftMax: 1.14,              // 卡片离球面的径向距离（叠一点，有厚度感）
  wMin: 40, wMax: 260,
  tilt: 0.09,          // 除了切线朝向，再给一点随机歪（否则整圈像印刷品）
  spin: 0.055,         // 自转角速度 rad/s
  idleMs: 2200,        // 停手多久之后继续自转
  camMin: 520, camMax: 4600,
  fitK: 2.55,          // 把整球装进视口的距离系数
  backFade: 0.30,      // 背半球卡片的透明度（透过球壳看到的"里面"）
  limbMin: 0.14,       // 边缘最薄处的压缩比
  latRings: 7, meridians: 12, seg: 40
};

/* 球体参数：都能在「⚙ 球体参数」里调，改完存 localStorage。
   为什么这些必须能调：一团的"好看"跟内容量绑死 —— 三个月只有 19 张时球面必然空，
   一大月占七成内容时又会把别的月压成小点。把"块多大 / 卡片多大 / 绕几圈"交给用户，
   比在代码里猜一个折中值靠谱。 */
const SPHERE_CFG_KEY = 'mem.sphereCfg.v1';
const SPHERE_CFG_RANGE = { turns: [1, 8], fill: [0.3, 0.95], size: [0.6, 1.8], spin: [0, 0.2], back: [0.05, 1], radius: [0.7, 1.6] };
const SPHERE_CFG_DEFAULT = { turns: 4.2, fill: 0.62, size: 1, spin: 0.055, back: 0.3, radius: 1 };
const sphereCfg = Object.assign({}, SPHERE_CFG_DEFAULT);

function sphereCfgLoad() {
  try {
    const raw = localStorage.getItem(SPHERE_CFG_KEY);
    if (!raw) return sphereCfg;
    const o = JSON.parse(raw);
    Object.keys(SPHERE_CFG_RANGE).forEach(k => {
      const v = Number(o && o[k]);
      if (isFinite(v)) sphereCfg[k] = clamp(v, SPHERE_CFG_RANGE[k][0], SPHERE_CFG_RANGE[k][1]);
    });
  } catch (e) { /* 坏存档就当没存过 */ }
  return sphereCfg;
}
function sphereCfgSave() {
  try { localStorage.setItem(SPHERE_CFG_KEY, JSON.stringify(sphereCfg)); } catch (e) { /* 隐私模式写不进去就算了 */ }
}

/* 世界没变就一直用（worldRev 每次 rebuildUserLayer +1） */
const sphereCache = { rev: -1, plan: { months: [], n: 0, total: 0, R: SPHERE.R0 } };

/* 单位球上的方向：极角 phi（0 = 正上方）、方位 psi */
function sphereUnit(phi, psi) {
  const sp = Math.sin(phi);
  return { x: sp * Math.sin(psi), y: Math.cos(phi), z: sp * Math.cos(psi) };
}
/* 某方向处的切向基：(东, 北)。近极点时用"世界 x 轴"兜底，避免叉积退化 */
function sphereBasis(d) {
  let e = { x: -d.z, y: 0, z: d.x };          // cross(worldUp, d)
  let l = Math.hypot(e.x, e.y, e.z);
  if (l < 1e-4) { e = { x: 1, y: 0, z: 0 }; l = 1; }
  e = { x: e.x / l, y: e.y / l, z: e.z / l };
  const n = { x: e.y * d.z - e.z * d.y, y: e.z * d.x - e.x * d.z, z: e.x * d.y - e.y * d.x };
  return { e, n };                            // e = 东向，n = 北向（都在切平面里）
}

function spherePlan(force) {
  if (!force && sphereCache.rev === worldRev) return sphereCache.plan;
  const months = (world.months || []).slice().sort((a, b) => a.g - b.g);
  const total = months.reduce((s, mo) => s + (mo.entries ? mo.entries.length : 0), 0);
  /* 系数乘在**夹取上下限**上，不是乘完再夹：内容少时 sqrt 项本来就小于 rMin，
     乘在前面会被 rMin 一刀切平，「球大小」滑杆就完全没反应（测试抓到的）。 */
  const R = clamp(SPHERE.R0 * Math.sqrt(Math.max(1, total) / SPHERE.countRef),
    SPHERE.rMin * sphereCfg.radius, SPHERE.rMax * sphereCfg.radius);
  const S = SPHERE;
  const n = months.length;
  const g0 = n ? months[0].g : 0;
  const g1 = n ? months[n - 1].g : 0;
  const span = Math.max(1e-6, g1 - g0);
  months.forEach((mo, i) => {
    /* 只有一个月时把它放在球心高度，不然会被压到赤道上（看起来像缺了半个球） */
    const t = n === 1 ? 0.5 : clamp((mo.g - g0) / span, 0, 1);
    const phi = (S.phi0 + (S.phi1 - S.phi0) * t) * Math.PI;
    const psi = t * TAU * sphereCfg.turns;
    const dir = sphereUnit(phi, psi);
    mo.sDir = dir;
    mo.sPhi = phi; mo.sPsi = psi; mo.sT = t;
    /* 球冠**面积** ∝ 这个月的张数 ⇒ 角半径 ∝ √(张数/总数)。
       这是唯一自洽的分配：下面 sphereTransform 里卡宽也按 (块直径 ÷ √张数) 算，
       于是"每张卡分到的球面面积"在每个月都一样 —— 12 张的月和 2 张的月看起来密度相同，
       既不会 12 张叠成一块砖，也不会 2 张旁边空一大圈。
       早先是 capMin + capK·√n（2 张与 12 张同时顶到上限，大月挤死），
       中间试过 1-cosθ = 2·share（面积按比例，但卡宽还卡在 52~104，
       大月摊成一片稀、小月还是一坨），都不如现在这条。 */
    const share = Math.max(1, mo.entries ? mo.entries.length : 0) / Math.max(1, total);
    mo.sCap = clamp(sphereCfg.fill * S.capK * Math.sqrt(share), S.capMin, S.capMax);
    mo.sNo = i + 1;
  });
  const plan = { months, n, total, R };
  sphereCache.rev = worldRev; sphereCache.plan = plan;
  return plan;
}

/* 一张卡在球面上的位置与朝向。w 会被"离镜头多远/多侧"压扁 —— 这就是 3D 感 */
function sphereTransform(en, mo, plan) {
  const S = SPHERE, R = plan.R;
  const rnd = mulberry32(((en.seed || 1) ^ 0x27d4eb2f) >>> 0);
  const cnt = Math.max(1, mo.entries.length);
  const idx = en.idx || 0;
  const a = idx * 2.399963229728653 + (rnd() - 0.5) * 0.4;
  const rad = mo.sCap * Math.sqrt((idx + 0.5) / cnt);
  const base = mo.sDir, bs = sphereBasis(base);
  /* 球冠上的点：绕 base 转 rad，方位 a —— 用切平面插值再归一，张数几十也不用担心错位 */
  const dx = bs.e.x * Math.cos(a) + bs.n.x * Math.sin(a);
  const dy = bs.e.y * Math.cos(a) + bs.n.y * Math.sin(a);
  const dz = bs.e.z * Math.cos(a) + bs.n.z * Math.sin(a);
  const cs = Math.cos(rad), sn = Math.sin(rad);
  let d = { x: base.x * cs + dx * sn, y: base.y * cs + dy * sn, z: base.z * cs + dz * sn };
  const dl = Math.hypot(d.x, d.y, d.z) || 1;
  d = { x: d.x / dl, y: d.y / dl, z: d.z / dl };

  /* 自转：整球一起绕 y 轴转（转的是方向，不是镜头）*/
  const spin = sphereSpinNow();
  if (spin) {
    const c = Math.cos(spin), s = Math.sin(spin);
    d = { x: d.x * c + d.z * s, y: d.y, z: -d.x * s + d.z * c };
  }

  const lift = S.liftMin + rnd() * (S.liftMax - S.liftMin);
  const pos = { x: d.x * R * lift, y: d.y * R * lift, z: d.z * R * lift };

  /* 朝向：把"世界的上"投到切平面，得到屏幕上的"上"；卡片绕这个角度站好 */
  const dotU = d.y;                                   // dot(worldUp, d)
  let ux = -d.x * dotU, uy = 1 - d.y * dotU, uz = -d.z * dotU;   // up - d*dot
  const ul = Math.hypot(ux, uy, uz);
  let rot = 0;
  if (ul > 1e-3) {
    ux /= ul; uy /= ul; uz /= ul;
    const p1 = project(pos);
    const p2 = project({ x: pos.x + ux * 18, y: pos.y + uy * 18, z: pos.z + uz * 18 });
    if (p1 && p2) rot = Math.atan2(p2.y - p1.y, p2.x - p1.x) + Math.PI * 0.5;
  }
  rot += (rnd() - 0.5) * S.tilt;

  /* 视角相关性：卡片法线是 d，看它和"到镜头方向"的夹角 */
  const vx = cam.pos.x - pos.x, vy = cam.pos.y - pos.y, vz = cam.pos.z - pos.z;
  const vl = Math.hypot(vx, vy, vz) || 1;
  const cosA = (d.x * vx + d.y * vy + d.z * vz) / vl;
  /* 卡宽 = 块直径 ÷ √张数 ÷ 间距系数：每张卡分到的面积恒定 ⇒ 各月密度一致。
     块直径 = 2·sin(cap)·R（球冠弦长）；cap ∝ √张数 ⇒ w 几乎不随张数变，
     所以"2 张的月"和"12 张的月"里卡片一样大，只是前者块小、后者块大 —— 这正是想要的。
     系数 1.45：太阳花采样（黄金角）在圆盘上平均间距是 1.1·√(A/n) 量级，留 1.45 倍不叠。 */
  const capSpan = 2 * Math.sin(Math.min(mo.sCap, Math.PI * 0.5)) * R;
  const wAuto = clamp(capSpan / (1.45 * Math.sqrt(cnt)), S.wMin, S.wMax);
  const w0 = wAuto * (0.9 + rnd() * 0.2) * sphereCfg.size;
  const k = 0.34 + 0.66 * Math.max(S.limbMin, Math.abs(cosA));
  return {
    x: pos.x, y: pos.y, z: pos.z,
    w: w0 * k, wFull: w0, h: w0 * 0.66 * (0.6 + 0.4 * Math.abs(cosA)),
    rot,
    quiet: true,
    alpha: cosA < 0 ? sphereCfg.back : null,     // 背半球半透明：隔着球壳看"里面"
    cosA
  };
}

/* 自转角：停手 idleMs 之后才继续转（正在看/正在拖的时候别让画面自己动） */
let sphereSpin = 0, sphereSpinAt = 0;
function sphereSpinNow() { return sphereSpin; }
function sphereSpinTick() {
  const now = performance.now();
  if (!sphereSpinAt) { sphereSpinAt = now; return sphereSpin; }
  const dt = clamp((now - sphereSpinAt) / 1000, 0, 0.06);
  sphereSpinAt = now;
  const idle = now - (typeof lastInput === 'number' ? lastInput : 0);
  if (idle > SPHERE.idleMs) sphereSpin = (sphereSpin + dt * sphereCfg.spin) % TAU;
  return sphereSpin;
}

function sphereFitDist(plan) {
  const p = plan || spherePlan();
  const focal = cam.focal || ((H * 0.5) / Math.tan(21 * Math.PI / 180));
  return clamp((p.R * SPHERE.fitK * focal) / Math.max(1, H * 0.5 * 0.9), SPHERE.camMin, SPHERE.camMax);
}

/* 整球装进视口 */
function sphereFrame() {
  const p = spherePlan();
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  cam.wantT = { x: 0, y: 0, z: 0 };
  cam.wantYaw = 0.55;
  cam.wantPitch = 0.10;
  cam.wantDist = sphereFitDist(p);
  renderCrumb(); markTimeline();
}

/* 聚焦某个月的那一团：镜头沿着它的径向法线看过去 */
function sphereFocusMonth(mo) {
  if (!mo) return false;
  const p = spherePlan();
  sphereFrame();
  const d = mo.sDir;
  const spin = sphereSpinNow(), c = Math.cos(spin), s = Math.sin(spin);
  const dd = { x: d.x * c + d.z * s, y: d.y, z: -d.x * s + d.z * c };
  cam.wantT = { x: dd.x * p.R * 0.72, y: dd.y * p.R * 0.72, z: dd.z * p.R * 0.72 };
  cam.wantYaw = Math.atan2(dd.x, dd.z);
  cam.wantPitch = Math.asin(clamp(dd.y, -1, 1)) * 0.85;
  cam.wantDist = clamp(p.R * 0.92, SPHERE.camMin, SPHERE.camMax);
  state.level = 'month'; state.month = mo; state.year = mo.y;
  renderCrumb(); markTimeline();
  return true;
}

/* 滚轮：推近 / 拉远（这个视图没有"沿轴走"，球就是全部的纵深） */
function sphereWheel(deltaY, shiftKey) {
  const p = spherePlan();
  const k = shiftKey ? 0.0006 : 0.0012;
  const next = clamp(cam.wantDist * Math.exp(deltaY * k), SPHERE.camMin, p.R * 3.6);
  if (Math.abs(next - cam.wantDist) < 1e-9) return 'edge';
  cam.wantDist = next;
  return 'dist';
}

function sphereStats() {
  const p = spherePlan();
  return { months: p.months.length, entries: p.total, R: Math.round(p.R), fit: Math.round(sphereFitDist(p)) };
}

/* ---------------- 绘制 ---------------- */
/* 球壳网格：纬线圈 + 经线。用极短的段数就够，多了是白画 */
function sphereShell(plan, now) {
  const S = SPHERE, R = plan.R, seg = S.seg;
  const spin = sphereSpinNow();
  const cs = Math.cos(spin), sn = Math.sin(spin);
  const rot = v => ({ x: v.x * cs + v.z * sn, y: v.y, z: -v.x * sn + v.z * cs });
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  /* 纬线：越靠赤道越亮（极区那几圈几乎看不见，正好当"球顶")*/
  for (let r = 0; r <= S.latRings; r++) {
    const phi = (S.phi0 + (S.phi1 - S.phi0) * (r / S.latRings)) * Math.PI;
    const y = Math.cos(phi) * R, rr = Math.sin(phi) * R;
    const eq = 1 - Math.abs(y / R);
    ctx.strokeStyle = `rgba(140,180,240,${(0.05 + 0.16 * eq)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let on = false;
    for (let i = 0; i <= seg; i++) {
      const th = (i / seg) * TAU;
      const p = project(rot({ x: Math.cos(th) * rr, y, z: Math.sin(th) * rr }));
      if (!p) { on = false; continue; }
      if (on) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); on = true; }
    }
    ctx.stroke();
  }
  /* 经线：从北到南的一圈半圆，只在"正对镜头"那侧亮 */
  for (let m = 0; m < S.meridians; m++) {
    const th = (m / S.meridians) * TAU;
    ctx.strokeStyle = `rgba(120,160,230,${0.045 + 0.045 * (0.5 + 0.5 * Math.cos(th))})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let on = false;
    for (let i = 0; i <= 24; i++) {
      const phi = Math.PI * (i / 24);
      const p = project(rot({ x: Math.sin(phi) * R * Math.sin(th), y: Math.cos(phi) * R, z: Math.sin(phi) * R * Math.cos(th) }));
      if (!p) { on = false; continue; }
      if (on) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); on = true; }
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawSphereScene() {
  const plan = spherePlan();
  const now = performance.now();
  sphereSpinTick();
  const items = [];
  const node = {};

  /* 1) 球体本身的辉光：中心一团极淡的冷光，让人看出"这是个实心球不是一圈卡" */
  const c = project({ x: 0, y: 0, z: 0 });
  if (c) {
    const rr = clamp(plan.R * c.f * 0.62, 30, 900);
    const g = ctx.createRadialGradient(c.x, c.y, rr * 0.1, c.x, c.y, rr);
    g.addColorStop(0, 'rgba(120,170,255,0.10)');
    g.addColorStop(0.55, 'rgba(90,130,220,0.05)');
    g.addColorStop(1, 'rgba(60,90,180,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c.x, c.y, rr, 0, TAU);
    ctx.fill();
  }
  sphereShell(plan, now);

  /* 2) 卡片：全部按纵深排序（画家算法），背面半透明 */
  let back = 0;
  for (const mo of plan.months) {
    for (const en of mo.entries) {
      const tr = sphereTransform(en, mo, plan);
      if (tr.cosA < 0) back++;
      const p = project(tr);
      if (!p) continue;
      node[en.id] = { tr, p };
      items.push({ z: p.z, en, tr, p, fn: () => drawCard(en, tr, p) });
    }
  }
  items.sort((x, y) => y.z - x.z);
  if (typeof drawBrainLinks === 'function') drawBrainLinks(node);
  const skip = occludeCull(items);
  diagCull = 0;
  for (let i = 0; i < items.length; i++) if (!skip[i]) items[i].fn(); else diagCull++;
  imgPump();

  /* 3) 角标：转了几下、一共几张、球多大 —— 这三样是"这个视图读不读得懂"的关键读数 */
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(176,198,228,0.52)';
  ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText(`${plan.months.length} 个月 · ${plan.total} 张 · 球面半径 ${Math.round(plan.R)}` +
    (back ? ` · 背面 ${back} 张（半透明）` : ''), 18, H - 14);
  ctx.restore();
  sphereBack = back;
}

let sphereBack = 0;

/* ---------------- 参数面板 ---------------- */
function sphereCfgLabels() {
  const c = sphereCfg;
  const map = [['turns', 'sp-turns', 1], ['fill', 'sp-fill', 2], ['size', 'sp-size', 1], ['spin', 'sp-spin', 3], ['back', 'sp-back', 2], ['radius', 'sp-rad', 2]];
  map.forEach(([k, id, dp]) => {
    const inp = $(id), out = $(id + '-v');
    if (inp && 'value' in inp && String(inp.value) !== String(c[k])) inp.value = c[k];
    if (out) out.textContent = c[k].toFixed(dp) + (k === 'size' || k === 'radius' ? '×' : '');
  });
  const note = $('sp-note');
  if (note) {
    const p = spherePlan();
    const big = p.months.reduce((m, mo) => (!m || mo.sCap > m.sCap ? mo : m), null);
    const small = p.months.reduce((m, mo) => (!m || mo.sCap < m.sCap ? mo : m), null);
    note.textContent = p.months.length
      ? `${p.months.length} 个月 · ${p.total} 张 · 球面半径 ${Math.round(p.R)}` +
        (big ? ` · 最大一块 ${Math.round(big.sCap * 180 / Math.PI)}°（${big.y}.${big.m}）` : '') +
        (small && small !== big ? ` · 最小 ${Math.round(small.sCap * 180 / Math.PI)}°` : '')
      : '还没有记忆，先记一条再看';
  }
}
/* 改一个滑杆：存档 → 重算球面 → 镜头重新装球（不然改完还停在原来的距离上） */
function sphereCfgSet(key, val) {
  if (!SPHERE_CFG_RANGE[key]) return false;
  const [lo, hi] = SPHERE_CFG_RANGE[key];
  sphereCfg[key] = clamp(Number(val), lo, hi);
  sphereCfgSave();
  spherePlan(true);
  sphereCfgLabels();
  if (state.scene === 'sphere') {
    cam.wantDist = sphereFitDist();
    cam.wantT = { x: 0, y: 0, z: 0 };
  }
  lastInput = performance.now();
  return true;
}
function sphereCfgReset() {
  Object.assign(sphereCfg, SPHERE_CFG_DEFAULT);
  sphereCfgSave(); spherePlan(true); sphereCfgLabels();
  if (state.scene === 'sphere') cam.wantDist = sphereFitDist();
  return true;
}
function spherePaneToggle(force) {
  const pane = $('spane'), btn = $('spherecfg');
  if (!pane || !btn) return false;
  const on = force === undefined ? !pane.classList.contains('on') : !!force;
  /* 两个面板都在左下同一个位置：开这个就把「画面参数」收起来（它里面的滑杆在球体视图里多半无效） */
  if (on && typeof depthPaneToggle === 'function') depthPaneToggle(false);
  pane.classList.toggle('on', on);
  btn.classList.toggle('on', on);
  if (btn.setAttribute) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  if (on) sphereCfgLabels();
  return on;
}
/* 面板 / 快捷键两处都能开合；面板里每一行都自己接线（顶栏是 pointer-events:none，靠按钮自己打开） */
sphereCfgLoad();
(function wireSpherePane() {
  [['turns', 'sp-turns'], ['fill', 'sp-fill'], ['size', 'sp-size'], ['spin', 'sp-spin'], ['back', 'sp-back'], ['radius', 'sp-rad']]
    .forEach(([k, id]) => {
      const inp = $(id);
      if (inp && inp.addEventListener) inp.addEventListener('input', () => sphereCfgSet(k, inp.value));
    });
  const close = $('sp-close');
  if (close && close.addEventListener) close.addEventListener('click', () => spherePaneToggle(false));
  const fit = $('sp-fit');
  if (fit && fit.addEventListener) fit.addEventListener('click', () => { sphereFrame(); toast('整球已装进视口 · 半径 ' + Math.round(spherePlan().R)); });
  const rs = $('sp-reset');
  if (rs && rs.addEventListener) rs.addEventListener('click', () => { sphereCfgReset(); sphereFrame(); toast('球体参数已复位'); });
  const btn = $('spherecfg');
  if (btn && btn.addEventListener) btn.addEventListener('click', () => spherePaneToggle());
  sphereCfgLabels();
})();
