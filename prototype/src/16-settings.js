/* == 16-settings.js == 纵深参数滑杆 / 景深配置 / toast / 统计 / bootStore 读回（原 app.js:3010-3223）
   职责：depthCfgLoad|Save|Set / syncDepthLabels / depthPaneToggle / blurCfgLoad|Save|Set / toast / updateStats / bootStore
   依赖：15（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 10.6 纵深参数：四个滑杆 + 适应视口 ----------------
   为什么要有：一团的"好看"是跟张数绑在一起的。12 张时刚好的壳，装 80 张就成了一坨；
   反过来壳放大了，12 张又显得稀稀拉拉。所以把三件事拆成三个可调系数，默认值按张数自适应。
   第四个（壳曲率）是另一回事：正圆的壳最"稳"、最像球；可照片是 3:2 的，扁一点的壳
   反而把照片摊得更开、更少遮挡。所以给一个 0（正圆）到 1（最扁）的滑杆自己选。
   键名带 v2：老存档里 radius/size 存的 1/1 会把新默认压掉，只好换键重开一次。 */
const DEPTH_CFG_KEY = 'mem.depthCfg.v2';
const DEPTH_CFG_RANGE = { gap: [0.4, 3], radius: [0.5, 2], size: [0.6, 1.8], curve: [0, 1] };
const DEPTH_CFG_DEFAULT = { gap: 1, radius: 0.75, size: 1.25, curve: 0.65 };
const DEPTH_CFG_KEYS = ['gap', 'radius', 'size', 'curve'];

function depthCfgLoad() {
  try {
    const raw = localStorage.getItem(DEPTH_CFG_KEY);
    if (raw) {
      const o = JSON.parse(raw);
      DEPTH_CFG_KEYS.forEach(k => {
        const v = Number(o && o[k]);
        if (isFinite(v)) state.depthCfg[k] = clamp(v, DEPTH_CFG_RANGE[k][0], DEPTH_CFG_RANGE[k][1]);
      });
    }
  } catch (e) { /* 坏数据就当没存过 */ }
}
function depthCfgSave() {
  try { localStorage.setItem(DEPTH_CFG_KEY, JSON.stringify(state.depthCfg)); } catch (e) { /* 隐私模式写不进去就算了 */ }
}
function syncDepthLabels() {
  const c = state.depthCfg;
  const map = [['gap', 'dp-gap', 1], ['radius', 'dp-rad', 1], ['size', 'dp-size', 1], ['curve', 'dp-cur', 0]];
  map.forEach(([k, id, pct]) => {
    const inp = $(id), out = $(id + '-v');
    if (inp && 'value' in inp && String(inp.value) !== String(c[k])) inp.value = c[k];
    // 前三个是倍数（带 ×），曲率是 0…1 的档位，写成倍数会读成"曲率 0.65 倍"很奇怪
    if (out) out.textContent = pct ? c[k].toFixed(2) + '×' : c[k].toFixed(2);
  });
  const note = $('dp-note');
  if (note) {
    const mo = state.month;
    const g = depthGeometry(mo);
    note.textContent = (mo ? mo.y + '年' + mo.m + '月 · ' + g.n + ' 张' : '展开某个月之后才有数')
      + ' · 壳半径 ' + Math.round(g.R) + 'px · 竖 ' + Math.round(g.yR) + 'px · 前后 ±' + Math.round(g.bandHalf) + 'px';
  }
}
/* 改任意一个滑杆：存档 → 标签 → 镜头立刻重新装进视口（不然拉完还得自己滚轮） */
function depthCfgSet(key, val) {
  if (!(key in state.depthCfg)) return false;
  const r = DEPTH_CFG_RANGE[key];
  state.depthCfg[key] = clamp(Number(val), r[0], r[1]);
  depthCfgSave();
  syncDepthLabels();
  if (state.scene === 'depth' && state.month) cam.wantDist = depthFitDist(state.month);
  lastInput = performance.now();
  return true;
}
function depthPaneToggle(force) {
  const pane = $('dpane'), btn = $('depthcfg');
  if (!pane || !btn) return false;
  const on = force === undefined ? !pane.classList.contains('on') : !!force;
  pane.classList.toggle('on', on);
  btn.classList.toggle('on', on);
  if (btn.setAttribute) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  if (on) syncDepthLabels();
  return on;
}
DEPTH_CFG_KEYS.forEach(k => {
  const id = { gap: 'dp-gap', radius: 'dp-rad', size: 'dp-size', curve: 'dp-cur' }[k];
  const inp = $(id);
  if (inp && inp.addEventListener) inp.addEventListener('input', () => depthCfgSet(k, inp.value));
});
if ($('dp-close') && $('dp-close').addEventListener) $('dp-close').addEventListener('click', () => depthPaneToggle(false));
if ($('dp-fit') && $('dp-fit').addEventListener) $('dp-fit').addEventListener('click', () => {
  if (!state.month) { toast('先展开一个月份，再让它装进视口'); return; }
  cam.wantDist = depthFitDist(state.month);
  syncDepthLabels();
  toast('整团已装进视口 · 壳半径 ' + Math.round(depthGeometry(state.month).R) + 'px');
});
if ($('dp-reset') && $('dp-reset').addEventListener) $('dp-reset').addEventListener('click', () => {
  state.depthCfg = Object.assign({}, DEPTH_CFG_DEFAULT);
  depthCfgSave(); syncDepthLabels();
  if (state.scene === 'depth' && state.month) cam.wantDist = depthFitDist(state.month);
  toast('画面参数已复位');
});
if ($('depthcfg') && $('depthcfg').addEventListener) $('depthcfg').addEventListener('click', () => depthPaneToggle());
depthCfgLoad();
syncDepthLabels();

/* ---------------- 10.7 景深：远处的照片用低清档 ----------------
   为什么：远景卡片除了变暗（fogAlpha）还会"糊"，人眼就把它归到背景里，
   近处那几张反而跳出来 —— 这是照片堆里唯一能做出"有距离"的办法。
   实现方式在 2026-12 改过：早先是逐卡 ctx.filter = 'blur(Npx)'，但那个阈值
   和 tinyZOf() 是同一个值（都是这里的 start），z 过线之后卡早就在画 128px
   小图了，放大几倍本来就糊；再叠一层真高斯是把同一件事做第二遍，还要付
   每卡一次离屏合成。现在只留"过线换低清档"，糊不糊看 IMG_TINY（03-media）。
   blurPxOf() 保留着：smoke 仍在测它的三段曲线，将来要换 WebGL 着色器模糊
   还能直接复用这套参数。 */
const BLUR_CFG_KEY = 'mem.blurCfg';
const BLUR_CFG_RANGE = { start: [300, 5000], span: [200, 6000], max: [0, 6] };
const BLUR_CFG_DEFAULT = { on: true, start: 1400, span: 2600, max: 2.6 };

function blurCfgLoad() {
  try {
    const raw = localStorage.getItem(BLUR_CFG_KEY);
    if (raw) {
      const o = JSON.parse(raw);
      Object.keys(BLUR_CFG_RANGE).forEach(k => {
        const v = Number(o && o[k]);
        if (isFinite(v)) state.blurCfg[k] = clamp(v, BLUR_CFG_RANGE[k][0], BLUR_CFG_RANGE[k][1]);
      });
      if (o && typeof o.on === 'boolean') state.blurCfg.on = o.on;
    }
  } catch (e) { /* 坏数据当没存过 */ }
}
function blurCfgSave() {
  try { localStorage.setItem(BLUR_CFG_KEY, JSON.stringify(state.blurCfg)); } catch (e) { /* 哑然 */ }
}
function syncBlurLabels() {
  const c = state.blurCfg;
  const pairs = [['start', 'dp-blur']];
  pairs.forEach(([k, id]) => {
    const inp = $(id), out = $(id + '-v');
    if (inp && 'value' in inp && String(inp.value) !== String(c[k])) inp.value = c[k];
    if (out) out.textContent = String(Math.round(c[k]));
  });
  const on = $('dp-blur-on');
  if (on && 'checked' in on && on.checked !== !!c.on) on.checked = !!c.on;
}
function blurCfgSet(key, val) {
  if (key === 'on') state.blurCfg.on = !!val;
  else if (key in BLUR_CFG_RANGE) {
    const r = BLUR_CFG_RANGE[key];
    state.blurCfg[key] = clamp(Number(val), r[0], r[1]);
  } else return false;
  blurCfgSave(); syncBlurLabels();
  lastInput = performance.now();
  return true;
}
[['dp-blur', 'start']].forEach(([id, k]) => {
  const inp = $(id);
  if (inp && inp.addEventListener) inp.addEventListener('input', () => blurCfgSet(k, inp.value));
});
if ($('dp-blur-on') && $('dp-blur-on').addEventListener) {
  $('dp-blur-on').addEventListener('change', () => blurCfgSet('on', $('dp-blur-on').checked));
}
blurCfgLoad();
syncBlurLabels();

/* 渲染精度：画布的 DPR 上限。DPR 2 的笔记本屏在 2× 下就是 4.3MP 的画布，每帧整屏重绘一遍；
   掉帧时先降这里，比降卡片数见效快。选择记在 localStorage，刷新还记得。 */
const RENDER_DPR_KEY = 'mem.renderDpr';
function syncDprLabel() {
  const sel = $('dp-dpr'), out = $('dp-dpr-v');
  if (sel && 'value' in sel && String(sel.value) !== String(dprCapOf())) sel.value = String(dprCapOf());
  if (out) out.textContent = dprCapOf() + '×';
}
function renderDprLoad() {
  try {
    const v = Number(localStorage.getItem(RENDER_DPR_KEY));
    if (isFinite(v) && v >= 1 && v <= 3) setDprCap(v);
  } catch (e) { /* 隐私模式：用默认 2× */ }
  syncDprLabel();
}
if ($('dp-dpr') && $('dp-dpr').addEventListener) {
  $('dp-dpr').addEventListener('change', () => {
    const v = setDprCap(Number($('dp-dpr').value));
    try { localStorage.setItem(RENDER_DPR_KEY, String(v)); } catch (e) { /* 哑然 */ }
    syncDprLabel();
  });
}
renderDprLoad();

$('rotbtn').addEventListener('click', () => toggleLeftRotate());
$('replaybtn').addEventListener('click', () => { if (replay.on) stopReplay(); else startReplay(); });
$('rp-speed').addEventListener('click', () => replaySpeedCycle(1));
$('rp-play').addEventListener('click', () => replayTogglePlay());
$('rp-prev').addEventListener('click', () => replayStep(-1));
$('rp-next').addEventListener('click', () => replayStep(1));
$('rp-exit').addEventListener('click', () => stopReplay());
try { if (localStorage.getItem('mem.leftRotate') === '1') toggleLeftRotate(true, true); } catch (e) {}

// 空间形态切换：螺旋记忆 ⇄ 纵深碎片；按钮 + V 键，刷新后保留
const sceneBtns = document.querySelectorAll('#scene-switch button');
sceneBtns.forEach(btn => {
  // 点当前已选中的那个不做事，避免重复触发镜头飞行动画
  btn.addEventListener('click', () => setScene(btn.dataset.scene));
});

let toastTimer = 0;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 1600);
}

function updateStats() {
  const n = world.entries.length;
  $('stats').innerHTML =
    `<span>${world.years.length}<i> 年</i></span>` +
    `<span>${world.quarters.length}<i> 季</i></span>` +
    `<span>${world.months.length}<i> 月</i></span>` +
    `<span>${n}<i> 条记忆</i></span>`;
}
/* 把上次存的记忆先挂回各自月份，再算 HUD —— 顺序反了统计会少算。
   这三步也必须护住：任何一处抛错都不能让后面的 bootStore() 不执行，
   否则 booting 永远停在初始的 true，页面就锁死在「正在把记忆读回来…」。 */
try {
  userEntries = loadUserEntries() || [];   // 01-core 只留空数组，读回统一在这里做
  rebuildUserLayer();
  updateStats();
  renderCrumb();
} catch (e) {
  bootErr = msgOf(e);
  try { rebuildUserLayer(); updateStats(); } catch (e2) { }
}

/* 原图（IndexedDB）与磁盘文件夹（data/）异步读回，不阻塞首帧。
   整段 try/catch/finally：中间哪一步抛错、或某个 await 永不落地，
   最后都必须把 booting 放掉 —— 这是「页面变只读」的唯一解药。 */
let bootTries = 0;                  // 读到一半世界被改（版本冲突）时的重读次数

async function bootStore() {
  booting = true; bootNote = ''; bootErr = '';
  const rev0 = worldRev;              // 开工时的版本号：收工时对不上就说明中途有人改过
  try {
    let lsList = [];
    try { lsList = loadUserEntries() || []; } catch (e) { lsList = []; }
    let list = [];
    let ok = false;
    try {
      ok = await withTimeout(idbOpen(), 5000, '打开 IndexedDB');
    } catch (e) { bootErr = msgOf(e); ok = false; }
    if (ok) {
      try { list = await withTimeout(storeAllEntries(), 6000, '读回浏览器里的记忆'); }
      catch (e) { bootErr = msgOf(e); list = []; }
    }
    /* 两边都可能各有一份（旧版只写了 localStorage；IDB 也可能写了一半就断电）。
       按 id 合并、IDB 优先 —— 宁可多读一遍，也不能让哪一边的数据凭空消失。 */
    const byId = new Map();
    lsList.forEach(r => { if (r && r.id) byId.set(r.id, r); });
    list.forEach(r => { if (r && r.id) byId.set(r.id, r); });
    /* 回收站标记以「谁有标记算谁」为准：IDB 里那份若是打标记之前写下的，
       直接覆盖会让刚删的卡复活、或者让回收站里的卡凭空空降。 */
    byId.forEach((r, id) => {
      const a = lsList.find(x => x && x.id === id);
      const b = list.find(x => x && x.id === id);
      if (a && b) { if (trashOf(a)) r.dead = a.dead; else if (trashOf(b)) r.dead = b.dead; }
    });
    const merged = Array.from(byId.values());
    /* 空空间也必须重建一次 world。只清 urlCache 却不动 world 的话，上一个空间的卡片
       还留在屏幕上：图片没了（blob 被 revoke），但标题、日期都还在，视频甚至还能顺着
       磁盘地址继续播 —— 这正是"切到新空间却看到主线卡片"的原因。 */
    /* 读回途中有人改过：这份快照不能直接盖上去，但也不能就这么丢掉 ——
       老代码在这里 `return`，磁盘上那一堆条目就再没人读了，画面停在「data/ 已连接、
       一张卡都没有」。要不要撞上这个窗口取决于 IDB 读回的快慢，所以表现为"多刷几次才好"。
       现在错开一拍重读一遍（最多 3 次）；实在一直冲突就以当前世界为准，不再纠缠。 */
    if (worldRev !== rev0) {
      bootNote = '';
      if (bootTries < 3) { bootTries++; setTimeout(() => { bootStore(); }, 260); }
      return;
    }
    userEntries = merged;
    rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
    if (merged.length) {
      bootNote = `已读回 ${merged.length} 条 · 图片稍后补上`;
      if (ok && merged.length !== list.length) {
        for (const rec of merged) { try { await storePutEntry(rec); } catch (e) { break; } }
      }
    }
    updateStoreChip();
    bootTries = 0;                       // 这一次读干净了，冲突计数归零
    try { await withTimeout(diskPing(), 3000, '探测 data/ 目录'); }
    catch (e) { bootErr = bootErr || msgOf(e); }
    if (DISK.on) {
      /* 阶段① 一结束 diskImport 自己会放掉 booting；这里再套一个上限，
         免得一百张大图把首屏一直挂着（超时不算错，图片会在后台慢慢补完） */
      try { await withTimeout(diskImport(true), 30000, '读回磁盘里的记忆'); }
      catch (e) { if (!/超时/.test(msgOf(e))) bootErr = bootErr || msgOf(e); }
    }
  } catch (e) {
    bootErr = msgOf(e);
  } finally {
    booting = false;                            // 收工：从此空态才真说「这里还是空的」
  }
}
bootStore();

/* 手动重读：画面空白 / 读回卡住时按 Shift+R（顶栏「☰ 更多 → ↻ 重新读回」） */
function bootReload() {
  bootTries = 0;
  try { runErrClear(); } catch (e) { }
  toast('重新读回中…');
  bootStore();
  return true;
}

// 上次停在哪个视图就回哪个视图
try { if (localStorage.getItem('mem.scene') === 'depth') setScene('depth', true); } catch (e) {}

