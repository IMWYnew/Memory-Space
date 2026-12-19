/* == 26-space.js == 多层记忆空间：注册表 / 切换 / 位置记忆 / 顶栏胶囊 / 增删改
   职责：spaceList|Save|ById|Ensure|Count|MakeId|New|Rename|Drop|Switch|Unload / spaceWhere* / spaceChip* / spaceMenu* / spaceBoot
   依赖：01（键名推导）/ 16（bootStore）/ 22（退出多选）/ 14（focusMonth）/ 12（setScene）
   ========================================================================== */
/* ---------------- 多层记忆空间（S1–S4） ----------------
   一句话：三层存储各自换命名空间（见 01-core 的 spaceEntriesKey / spaceDbName / serve.js 的 spaceRoot），
   切空间 = 卸掉旧空间占着的东西 → 换库换键 → 从头走一遍 bootStore() 的两阶段读回。
   为什么不"同时加载所有空间"：视频与图片的 blob 会翻好几倍内存，而人一次只看一个房间。 */

const SPACE_DEL_MS = 4000;   // 「再点一次才真删」的窗口，跟多选删除一个手感
const spaceUi = { open: false, delAt: 0, delId: '', busy: false };

/* ---------- 1. 注册表 ---------- */
function spaceList() {
  let list = [];
  try {
    const raw = localStorage.getItem(SPACE_KEY);
    const o = raw ? JSON.parse(raw) : null;
    if (Array.isArray(o)) list = o;
  } catch (e) { list = []; }
  list = list.filter(x => x && typeof x.id === 'string' && SPACE_RE.test(x.id))
    .map(x => ({
      id: x.id,
      name: String(x.name || x.id).slice(0, 20),
      color: /^#[0-9a-fA-F]{3,8}$/.test(String(x.color || '')) ? x.color : SPACE_COLORS[0],
      at: Number(x.at) || 0,
      pin: !!x.pin                       // 常驻：切走时不卸载（见 27-resident.js）
    }));
  if (!list.some(x => x.id === 'main')) {
    list.unshift({ id: 'main', name: SPACE_MAIN_NAME, color: SPACE_COLORS[0], at: 0 });
  }
  return list;
}
function spaceSaveList(list) {
  try { localStorage.setItem(SPACE_KEY, JSON.stringify(list)); return true; }
  catch (e) { return false; }
}
function spaceById(id) { return spaceList().find(x => x.id === id) || null; }
function spaceName(id) { const sp = spaceById(id); return sp ? sp.name : id; }
function spaceActiveName() { return spaceName(spaceActiveId); }

/* 首次打开（或注册表坏了）时把 main 落盘，之后下拉里才有东西可选 */
function spaceEnsure() {
  let raw = '';
  try { raw = localStorage.getItem(SPACE_KEY) || ''; } catch (e) { raw = ''; }
  if (!raw) spaceSaveList(spaceList());
  if (!spaceById(spaceActiveId)) {
    spaceActiveId = 'main';
    STORE_KEY = spaceEntriesKey('main');
    try { localStorage.setItem(SPACE_ACTIVE_KEY, 'main'); } catch (e) { /* ignore */ }
  }
  return spaceList();
}
/* 条数：当前空间看内存里的 userEntries，别的空间直接数 localStorage 里那份 */
function spaceCountOf(id) {
  if (id === spaceActiveId) return userEntries.length;
  /* 常驻的空间在内存里有一份快照，它可能比 localStorage 新 */
  if (typeof spaceCachedCount === 'function') {
    const cached = spaceCachedCount(id);
    if (cached >= 0) return cached;
  }
  try {
    const raw = localStorage.getItem(spaceEntriesKey(id));
    const o = raw ? JSON.parse(raw) : [];
    return Array.isArray(o) ? o.length : 0;
  } catch (e) { return 0; }
}

function spaceMakeId(name) {
  let id = 's' + hashSeed(String(name) + ':' + Date.now().toString(36)).toString(36);
  while (spaceById(id)) id = 's' + hashSeed(id + ':' + Math.random()).toString(36);
  return id;
}

/* 新建：只登记，不切换（调用方决定要不要立刻进去） */
function spaceNew(name, enter) {
  const nm = String(name == null ? '' : name).trim().slice(0, 20) || '新记忆空间';
  const list = spaceList();
  const id = spaceMakeId(nm);
  list.push({ id, name: nm, color: SPACE_COLORS[list.length % SPACE_COLORS.length], at: Date.now() });
  spaceSaveList(list);
  spaceChipRender(); spaceMenuRender();
  if (enter) spaceSwitch(id);
  return id;
}
function spaceRename(id, name) {
  const nm = String(name == null ? '' : name).trim().slice(0, 20);
  if (!nm) return false;
  const list = spaceList();
  const hit = list.find(x => x.id === id);
  if (!hit) return false;
  hit.name = nm;
  spaceSaveList(list);
  spaceChipRender(); spaceMenuRender();
  return true;
}
/* 删除：两段式。删的是三层里的三层 —— 键、库、data/<id>/ 目录（main 永远不许删）。 */
async function spaceDrop(id) {
  const sp = spaceById(id);
  if (!sp) return false;
  if (id === 'main') { toast('主线空间是整份老数据，不能删'); return false; }
  /* 人还站在这个空间里：先退到主线，把库、缓存都放干净再删 */
  if (id === spaceActiveId) {
    const moved = await spaceSwitch('main');
    if (!moved) { toast('切换失败，先不动这个空间'); return false; }
  }
  if (typeof spaceCacheDrop === 'function') spaceCacheDrop(id);   // 内存里那份也一起放掉
  try {
    localStorage.removeItem(spaceEntriesKey(id));
    localStorage.removeItem(spaceWhereKey(id));
  } catch (e) { /* 隐私模式 */ }
  spaceSaveList(spaceList().filter(x => x.id !== id));
  if (DISK.on) {
    try {
      await fetch(apiBase() + '/space-drop' + diskQ(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ space: id })
      });
    } catch (e) { /* 服务没起：只有浏览器那一层，也照样删掉了 */ }
  }
  try { if (typeof indexedDB !== 'undefined' && indexedDB) indexedDB.deleteDatabase(spaceDbName(id)); } catch (e) { /* ignore */ }
  spaceChipRender(); spaceMenuRender();
  toast('删掉了空间「' + sp.name + '」');
  return true;
}

/* ---------- 2. 每个空间看到哪儿 ---------- */
function spaceWhereSave(id) {
  const w = {
    scene: state.scene,
    view: state.view,
    level: state.level,
    y: state.year ? state.year.y : 0,
    m: state.month ? state.month.m : 0,
    at: Date.now()
  };
  try { localStorage.setItem(spaceWhereKey(id), JSON.stringify(w)); return true; }
  catch (e) { return false; }
}
function spaceWhereLoad(id) {
  try {
    const o = JSON.parse(localStorage.getItem(spaceWhereKey(id)) || 'null');
    if (!o || typeof o !== 'object') return null;
    return o;
  } catch (e) { return null; }
}
/* 回到上次待的地方：先挑形态，再挑层，最后把镜头装进去。
   任何一步对不上（那个月已经没数据了）就停在上一层，不要硬闯进空地方。 */
function spaceWhereApply(quiet) {
  const w = spaceWhereLoad(spaceActiveId);
  if (!w) { state.level = 'all'; state.year = null; state.month = null; frameAll(); return false; }
  if (w.view && ['corridor', 'pile', 'scatter'].indexOf(w.view) >= 0) setView(w.view, quiet);
  if (w.scene === 'depth' && state.scene !== 'depth') setScene('depth', quiet);
  if (w.scene === 'spiral' && state.scene !== 'spiral') setScene('spiral', quiet);
  const mo = w.m ? world.months.find(x => x.m === w.m && x.y === (w.y || x.y)) : null;
  const yr = w.y ? world.years.find(x => x.y === w.y) : null;
  if (w.level === 'month' && mo) { focusMonth(mo, quiet); state.level = 'month'; return true; }
  if (w.level === 'year' && yr) { focusYear(yr, quiet); state.level = 'year'; return true; }
  state.level = 'all'; state.year = null; state.month = null;
  frameAll();
  return false;
}

/* ---------- 3. 切换 ---------- */
/* 把旧空间占着的东西放干净：blob URL 是"真的内存"，几百兆视频不清就一直是几百兆 */
/* 停掉所有"正在动"的东西：视频池 / 查看模式 / 详情 / 新建面板 / 回放 / 多选 */
function spaceStopMotion() {
  try { if (typeof vplayStopAll === 'function') vplayStopAll(); } catch (e) { /* ignore */ }
  try { if (typeof closeViewer === 'function') closeViewer(); } catch (e) { /* ignore */ }
  try { if (typeof hideDetail === 'function') hideDetail(); } catch (e) { /* ignore */ }
  try { if (typeof closeComposer === 'function') closeComposer(); } catch (e) { /* ignore */ }
  try { if (typeof stopReplay === 'function' && replay && replay.on) stopReplay(); } catch (e) { /* ignore */ }
  try { if (state.multi && state.multi.on && typeof multiExit === 'function') multiExit(); } catch (e) { /* ignore */ }
}
/* 清掉这个空间占着的内存。revoke=false 是给常驻用的：地址还要留着，装回来才不是一片灰 */
function spaceDropLive(revoke) {
  if (revoke) {
    try {
      const rv = (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') ? URL.revokeObjectURL : null;
      if (rv) urlCache.forEach(u => { if (typeof u === 'string' && u.indexOf('blob:') === 0) rv(u); });
    } catch (e) { /* ignore */ }
  }
  urlCache.clear();
  if (typeof urlMissAt !== 'undefined' && urlMissAt.clear) urlMissAt.clear();
  imgCache.clear();
  if (typeof imgBlobs !== 'undefined') imgBlobs = 0;   // 读数一起归零，否则 F3 的 px 一直停在旧值
  if (typeof cardSprClear === 'function') cardSprClear();
  if (typeof imgNeed !== 'undefined') imgNeed.length = 0;
  if (typeof imgNeedZ !== 'undefined') imgNeedZ.clear();
}
function spaceUnload() {
  spaceStopMotion();
  spaceDropLive(true);
}
/* 软重置：只动"看到哪儿"，不碰手感（纵深半径、模糊、倍速这些是全局偏好） */
function spaceResetState() {
  state.level = 'all';
  state.year = null;
  state.month = null;
  state.entry = null;
  state.hover = null;
  state.walkAt = 1;
  if (state.multi) { state.multi.on = false; state.multi.ids.clear(); state.multi.confirmAt = 0; }
  try { lastInput = performance.now(); } catch (e) { /* ignore */ }
}

async function spaceSwitch(id) {
  const want = String(id == null ? '' : id).toLowerCase();
  if (!SPACE_RE.test(want) || want === spaceActiveId) return false;
  if (!spaceById(want)) return false;
  if (spaceUi.busy) return false;
  spaceUi.busy = true;
  try {
    spaceWhereSave(spaceActiveId);       // 走之前先记下"我看哪儿"
    const leaving = spaceActiveId;
    /* 走人的那一侧：常驻空间打包带走（不 revoke），其它空间按老路卸干净 */
    const kept = (typeof spaceResidentLeaving === 'function') && spaceResidentLeaving(leaving);
    if (!kept) spaceUnload();
    spaceActiveId = want;
    STORE_KEY = spaceEntriesKey(want);
    try { localStorage.setItem(SPACE_ACTIVE_KEY, want); } catch (e) { /* ignore */ }
    idbReset();                          // 换库：main=memchain，其它=memchain.<id>
    /* 进门那一侧：常驻命中就直接装回内存快照 —— 不读库、不读盘、不盖进度条 */
    const hit = (typeof spaceCacheRestore === 'function') && spaceCacheRestore(want);
    if (hit) {
      rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
      bootErr = '';
      try { idbOpen().catch(() => {}); } catch (e) { /* file:// 没有库 */ }
    } else {
      userEntries = [];
      await bootStore();                 // 两阶段读回 + 进度条都是现成的
    }
    spaceResetState();
    spaceWhereApply(true);
    spaceChipRender();
    spaceMenuRender();
    return true;
  } catch (e) {
    bootErr = bootErr || msgOf(e);
    return false;
  } finally {
    spaceUi.busy = false;
  }
}

/* ---------- 4. 顶栏胶囊 + 下拉 ---------- */
function spaceChipRender() {
  const nm = $('space-name'), dot = $('space-dot'), btn = $('spacebtn');
  const sp = spaceById(spaceActiveId) || { name: SPACE_MAIN_NAME, color: SPACE_COLORS[0] };
  if (nm) nm.textContent = sp.name;
  if (dot) dot.style.background = sp.color;
  if (btn) btn.title = '当前空间「' + sp.name + '」· ' + spaceCountOf(spaceActiveId) + ' 条 · Shift+1…9 快速切换';
}

function spaceMenuRender() {
  const ul = $('space-list');
  if (!ul) return;
  const list = spaceList();
  while (ul.firstChild) ul.removeChild(ul.firstChild);
  list.forEach((sp, i) => {
    const li = document.createElement('li');
    li.className = (sp.id === spaceActiveId ? 'on' : '') + (spaceUi.delId === sp.id ? ' arming' : '');
    const dot = document.createElement('i');
    dot.className = 'dot';
    dot.style.background = sp.color;
    const nm = document.createElement('b');
    nm.textContent = sp.name;
    const ct = document.createElement('em');
    ct.textContent = spaceCountOf(sp.id) + ' 条';
    const kb = document.createElement('kbd');
    kb.textContent = i < 9 ? 'Shift+' + (i + 1) : '';
    li.appendChild(dot); li.appendChild(nm); li.appendChild(ct); li.appendChild(kb);
    /* 常驻开关：开关自己吃掉点击，别顺手切了空间 */
    if (typeof spacePinBtn === 'function') li.appendChild(spacePinBtn(sp));
    if (sp.id !== 'main') {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'sm-del';
      del.textContent = spaceUi.delId === sp.id && (Date.now() - spaceUi.delAt) < SPACE_DEL_MS ? '确认删除' : '删除';
      del.addEventListener('click', ev => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        spaceDropAsk(sp.id);
      });
      const ren = document.createElement('button');
      ren.type = 'button';
      ren.className = 'sm-ren';
      ren.textContent = '改名';
      ren.addEventListener('click', ev => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        spaceRenameAsk(sp.id);
      });
      li.appendChild(ren); li.appendChild(del);
    }
    li.addEventListener('click', () => {
      spaceMenuToggle(false);
      spaceSwitch(sp.id);
    });
    ul.appendChild(li);
  });
  const t = $('space-total');
  if (t) t.textContent = list.length + ' 个';
}

function spaceMenuToggle(force) {
  const on = typeof force === 'boolean' ? force : !spaceUi.open;
  spaceUi.open = on;
  const m = $('spacemenu');
  if (m) {
    if ('hidden' in m) m.hidden = !on; else m.style.display = on ? 'block' : 'none';
    m.classList.toggle('on', on);
  }
  if ($('spacebtn')) $('spacebtn').classList.toggle('on', on);
  if (on) spaceMenuRender();
}

function spaceRenameAsk(id) {
  const sp = spaceById(id);
  if (!sp) return false;
  let nm = null;
  try { nm = typeof prompt === 'function' ? prompt('给这个记忆空间换个名字：', sp.name) : null; } catch (e) { nm = null; }
  if (nm == null) return false;
  const ok = spaceRename(id, nm);
  if (ok) toast('改好了');
  return ok;
}

function spaceDropAsk(id) {
  if (id === 'main') { toast('主线空间是整份老数据，不能删'); return false; }
  const now = Date.now();
  if (spaceUi.delId === id && (now - spaceUi.delAt) < SPACE_DEL_MS) {
    spaceUi.delId = ''; spaceUi.delAt = 0;
    spaceDrop(id);                       // 真删：键 + 库 + data/<id>/
    return true;
  }
  spaceUi.delId = id;
  spaceUi.delAt = now;
  spaceMenuRender();
  toast('再点一次「确认删除」，这个空间的条目、图片、data/ 里的文件都会没');
  return false;
}

/* 新建：先问名字，再立刻进去（空空间进去是"这里还是空的"，正好开始记） */
function spaceNewAsk() {
  let nm = null;
  try { nm = typeof prompt === 'function' ? prompt('新记忆空间叫什么？（比如：旅行、工作、读书）', '新记忆空间') : '新记忆空间'; } catch (e) { nm = '新记忆空间'; }
  if (nm == null) return null;
  const id = spaceNew(nm, false);
  spaceMenuToggle(false);
  spaceSwitch(id);
  return id;
}

/* ---------- 5. 启动接线 ---------- */
function spaceWire() {
  const btn = $('spacebtn');
  if (btn) btn.addEventListener('click', ev => {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    spaceMenuToggle();
  });
  const mk = $('space-new');
  if (mk) mk.addEventListener('click', ev => {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    spaceNewAsk();
  });
  /* 点空白处收起下拉 */
  if (typeof document === 'undefined' || !document.addEventListener) return;
  document.addEventListener('click', ev => {
    if (!spaceUi.open) return;
    let t = ev && ev.target;
    for (let i = 0; t && i < 6; i++) {
      if (t.id === 'spacemenu' || t.id === 'spacebtn' || t.id === 'spacewrap') return;
      t = t.parentNode;
    }
    spaceMenuToggle(false);
  });
  /* Shift+1…9 秒切前九个 */
  window.addEventListener('keydown', ev => {
    if (!ev || !ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const m = /^(?:Digit|Numpad)([1-9])$/.exec(String(ev.code || ''));
    if (!m) return;
    const sp = spaceList()[Number(m[1]) - 1];
    if (!sp) return;
    if (ev.preventDefault) ev.preventDefault();
    spaceSwitch(sp.id);
  });
  window.addEventListener('keydown', ev => {
    if (ev && (ev.key === 'Escape' || ev.key === 'Esc') && spaceUi.open) spaceMenuToggle(false);
  });
  /* 合上页面前记一次"看到哪儿"：刷新/关标签都不会把它丢了 */
  window.addEventListener('pagehide', () => { try { spaceWhereSave(spaceActiveId); } catch (e) { /* ignore */ } });
  window.addEventListener('beforeunload', () => { try { spaceWhereSave(spaceActiveId); } catch (e) { /* ignore */ } });
}

/* 启动：登记表落地 + 画胶囊 + 等 bootStore 收工后回上次的位置。
   为什么等：位置里的"2025 年 9 月"要等条目挂上月份之后才找得到。 */
function spaceBoot() {
  spaceEnsure();
  spaceWire();
  spaceChipRender();
  spaceMenuRender();
  const t0 = Date.now();
  (function waitReady() {
    if (!booting) { spaceWhereApply(true); return; }
    if (Date.now() - t0 > 20000) return;      // 读回卡住时别一直等，留在总览
    setTimeout(waitReady, 120);
  })();
}

spaceBoot();