/* == 22-multisel.js == 多选批量删除：点几张卡片攒成一批，一起删
   职责：多选开关与计数、勾选/全选/取消选中、两段式确认删除、批量打标签、整月清除、退出（快捷键 X）
   依赖：08 的 state.multi / 11 的多选环 / 13 的点击与 Esc 改道 / 02 的 rebuildUserLayer
   ========================================================================== */
/* 「再点一次确认」的窗口：4 秒内没点第二次就当没这回事，按钮退回普通态 */
const MULTI_CONFIRM_MS = 4000;

function multiCount() {
  return state.multi.ids.size;
}

/* 把多选工具条同步成当前状态：显隐、计数、删除按钮的「上膛/待命」 */
function multiSyncBar() {
  const on = state.multi.on, n = multiCount();
  const bar = $('multibar'), btn = $('multibtn'), cnt = $('mb-count'), del = $('mb-del');
  if (bar) bar.hidden = !on;
  if (btn && btn.classList) btn.classList.toggle('on', on);
  if (cnt) cnt.textContent = on ? (n ? '已选 ' + n + ' 张' : '点卡片来选，选好了再删') : '';
  if (del) {
    const armed = on && n > 0 && state.multi.confirmAt && (Date.now() - state.multi.confirmAt) < MULTI_CONFIRM_MS;
    del.textContent = armed ? '再点一次，删掉这 ' + n + ' 张' : (n ? '删除选中（' + n + '）' : '删除选中');
    if (del.classList) del.classList.toggle('arm', !!armed);
    del.disabled = !(on && n > 0);
  }
  /* 打标签跟删除一样：没选东西就没得打；退出多选时把输入行一起收掉 */
  const tagb = $('mb-tag');
  if (tagb) tagb.disabled = !(on && n > 0);
  if (!on || !n) multiTagToggle(false);
}

function multiEnter() {
  if (state.multi.on) return false;
  state.multi.on = true;
  state.multi.ids.clear();
  state.multi.confirmAt = 0;
  /* 进了多选就别再占着一张卡当「打开着」，不然它和勾选框打架 */
  state.entry = null; hideDetail();
  multiSyncBar();
  toast('多选：点卡片勾选，再点「删除选中」一起删');
  return true;
}

function multiClear() {
  state.multi.ids.clear();
  state.multi.confirmAt = 0;
  multiSyncBar();
}

function multiExit() {
  state.multi.on = false;
  state.multi.ids.clear();
  state.multi.confirmAt = 0;
  multiSyncBar();
}

/* Esc 用：只有多选真的开着才「吃掉」这个按键，别抢已有优先级 */
function exitMulti() {
  if (!state.multi.on) return false;
  multiExit();
  toast('退出多选');
  return true;
}

/* 只在本地记录里的条目才删得掉（disk 里那种只读的、导入来的不算） */
function multiToggle(en) {
  if (!en || !en.user) {
    toast('这条不在本地，删不了');
    return false;
  }
  state.multi.confirmAt = 0;          /* 选区一变，之前的「确认」就作废 */
  if (state.multi.ids.has(en.id)) state.multi.ids.delete(en.id);
  else state.multi.ids.add(en.id);
  multiSyncBar();
  return state.multi.ids.has(en.id);
}

/* 「全选本层」：在一层月度视图里就选这个月，否则选全空间 */
function multiLayerList() {
  if (state.month && state.month.entries && state.month.entries.length) return state.month.entries;
  return world.entries || [];
}

function multiSetAll() {
  if (!state.multi.on) multiEnter();
  const list = multiLayerList();
  let n = 0;
  for (const en of list) {
    if (en && en.user) { state.multi.ids.add(en.id); n++; }
  }
  state.multi.confirmAt = 0;
  multiSyncBar();
  toast(n ? '选了 ' + n + ' 张' : '这一层没有能删的');
  return n;
}

/* 两段式删除：第一次只是「上膛」，4 秒内再点一次才真删 */
function multiDelete() {
  const n = multiCount();
  if (!n) { toast('先点几张卡片'); return -1; }
  const now = Date.now();
  if (!state.multi.confirmAt || (now - state.multi.confirmAt) > MULTI_CONFIRM_MS) {
    state.multi.confirmAt = now;
    multiSyncBar();
    toast('再点一次「删除」，这 ' + n + ' 张就一起删掉');
    return -1;
  }
  return multiDoDelete();
}

/* 一次过滤 + 一次 rebuild + 一条 toast；逐条走 deleteEntry 会重建 N 次骨架、弹 N 次提示 */
function multiDoDelete() {
  const ids = Array.from(state.multi.ids);
  const targets = userEntries.filter(r => ids.indexOf(r.id) >= 0);
  if (!targets.length) {
    multiClear();
    toast('这些卡片已经不在本地了');
    return 0;
  }
  /* 回收站：批量也只打标记（一遍循环，不重建骨架 N 次） */
  for (const _r of userEntries) if (_r && ids.indexOf(_r.id) >= 0) trashMark(_r, 'multi');
  saveUserEntries(userEntries);
  state.entry = null; hideDetail();
  rebuildUserLayer();
  if (state.month && world.months.indexOf(state.month) < 0) {
    state.level = 'all'; state.year = null; state.month = null;
  }
  multiExit();
  updateStats(); buildTimeline(); markTimeline();
  toast('已把 ' + targets.length + ' 张移入记忆回收站（可以还原）');
  return targets.length;
}

/* ---------------- 整月清除 ---------------- */
/* 两段式确认的窗口：跟「删除选中」一个规矩，但给宽一点 —— 整月是不可小视的一批 */
const MONTH_WIPE_CONFIRM_MS = 6000;

/* 目标永远是「当前进到的那一个月」：在总览上不许猜（哪一年哪一月说不清） */
function monthWipeTargets() {
  const mo = state.month;
  if (!mo || !mo.y || !mo.m) return { list: [], y: 0, m: 0, label: '' };
  const list = userEntries.filter(r => r && r.y === mo.y && r.m === mo.m && !trashOf(r));
  return { list: list, y: mo.y, m: mo.m, label: mo.y + ' 年 ' + mo.m + ' 月' };
}

let monthWipeAt = 0, monthWipeKey = '';
/* 把这个月的卡片一次全打进回收站。返回张数；-1 = 只是上膛；0 = 没得删。
   走回收站（`trashMark`）而不是真删目录 —— 跟删除选中、回收站一个语义，点了还能还原。 */
function monthWipe() {
  const t = monthWipeTargets();
  if (!t.list.length) {
    toast(state.month ? (t.label + ' 里没有能删的卡片') : '先点进某一个月，再来删它整月');
    return 0;
  }
  const now = Date.now(), key = t.y + '-' + t.m;
  if (!(monthWipeAt && monthWipeKey === key && (now - monthWipeAt) < MONTH_WIPE_CONFIRM_MS)) {
    monthWipeAt = now; monthWipeKey = key;
    toast('再点一次「删掉整月」：' + t.label + ' 的 ' + t.list.length + ' 张一起进回收站');
    return -1;
  }
  monthWipeAt = 0; monthWipeKey = '';
  let n = 0;
  for (const rec of t.list) if (trashMark(rec, 'month-wipe')) n++;
  saveUserEntries(userEntries);
  state.entry = null; hideDetail();
  multiExit();                       /* 整月都清了，留着选区没意义 */
  rebuildUserLayer();
  /* 清空之后骨架里仍然留着这个月（条目是软删的，年月集合没变）：
     直接把视图退回那一年，别把用户丢在一个空壳月里 */
  const mo = state.month;
  if (mo && (!mo.entries || !mo.entries.length)) {
    state.level = mo.y ? 'year' : 'all';
    state.year = mo.y || null;
    state.month = null; state.entry = null;
  }
  renderCrumb();
  updateStats(); buildTimeline(); markTimeline();
  toast(t.label + ' 的 ' + n + ' 张已移入记忆回收站（可以还原）');
  return n;
}

/* ---------------- 批量打标签 ---------------- */
/* 预填：选区里出现最多的那个标签。连着给几批卡片打同一个标签时不用反复敲字 */
function multiTagSuggest() {
  const cnt = new Map();
  for (const rec of userEntries) {
    if (!rec || !state.multi.ids.has(rec.id)) continue;
    for (const t of normTags(rec.tags)) {
      const k = t.toLowerCase();
      cnt.set(k, (cnt.get(k) || 0) + 1);
    }
  }
  let best = '', top = 0;
  cnt.forEach((v, k) => { if (v > top) { top = v; best = k; } });
  if (!best) return '';
  for (const rec of userEntries) {
    if (!rec || !state.multi.ids.has(rec.id)) continue;
    const hit = normTags(rec.tags).find(t => t.toLowerCase() === best);
    if (hit) return hit;
  }
  return '';
}

/* 输入行的显隐。打开时预填 + 聚焦，光标直接落在能打字的地方 */
function multiTagToggle(show) {
  const row = $('mb-tagrow'), btn = $('mb-tag');
  if (!row) return false;
  /* 不带参数＝开关：现在关着就开（hidden 可能是 true，也可能是没赋过值的 undefined） */
  const on = (typeof show === 'boolean') ? show : (row.hidden !== false);
  row.hidden = !on;
  if (btn && btn.classList) btn.classList.toggle('on', on);
  if (on) {
    const inp = $('mb-taginput');
    if (inp) {
      if (!inp.value) inp.value = multiTagSuggest();
      try { inp.focus(); } catch (e) {}
      try { inp.select(); } catch (e) {}
    }
  }
  return on;
}

/* 给「选中的这几张」加上 / 去掉同一个标签。mode = 'add' | 'del'。
   返回真的改了几条：没这个标签的、本来就有这个标签的、标签已经满 6 个的都算跳过。
   跳过的那条一个字段都不碰 —— disk 里只读的条目也就不会被写坏。 */
function multiTagApply(raw, mode) {
  const name = normTags(raw)[0] || '';
  if (!name) { toast('先写个标签名（比如 旅行）'); return 0; }
  const ids = state.multi.ids;
  const targets = userEntries.filter(r => r && ids.has(r.id));
  if (!targets.length) { toast('先点几张卡片'); return 0; }
  const key = name.toLowerCase();
  let hit = 0, skip = 0, full = 0;
  for (const rec of targets) {
    const cur = normTags(rec.tags);
    const has = cur.some(t => t.toLowerCase() === key);
    if (mode === 'del') {
      if (!has) { skip++; continue; }
      rec.tags = cur.filter(t => t.toLowerCase() !== key);
      hit++;
    } else {
      if (has) { skip++; continue; }
      const next = normTags(cur.concat([name]));
      if (next.length === cur.length) { full++; continue; }      // normTags 只留前 6 个
      rec.tags = next;
      hit++;
    }
    /* 磁盘那份 entry.json 也要跟着改，但别把原图重新传一遍（diskMeta 只带元数据） */
    try { diskMeta(rec); } catch (e) {}
  }
  if (!hit) {
    toast(mode === 'del' ? ('这 ' + targets.length + ' 张里没有 #' + name)
      : (full ? ('标签最多 6 个，其中 ' + full + ' 张已经满了')
        : ('这 ' + targets.length + ' 张都已经有 #' + name)));
    return 0;
  }
  saveUserEntries(userEntries);
  rebuildUserLayer();
  multiSyncBar();
  updateStats(); markTimeline();
  toast((mode === 'del' ? '从 ' : '给 ') + hit + ' 张' + (mode === 'del' ? '去掉' : '加上')
    + ' #' + name + (skip ? '（' + skip + ' 张原样）' : ''));
  return hit;
}

/* ---------------- 接线 ---------------- */
(function wireMulti() {
  const btn = $('multibtn');
  if (btn) btn.addEventListener('click', () => {
    if (state.multi.on) { multiExit(); toast('退出多选'); } else multiEnter();
  });
  const all = $('mb-all');
  if (all) all.addEventListener('click', () => multiSetAll());
  const none = $('mb-none');
  if (none) none.addEventListener('click', () => { multiClear(); toast('取消选中（没删任何东西）'); });
  const del = $('mb-del');
  if (del) del.addEventListener('click', () => multiDelete());
  const ex = $('mb-exit');
  if (ex) ex.addEventListener('click', () => { multiExit(); toast('退出多选'); });
  const tagb = $('mb-tag');
  if (tagb) tagb.addEventListener('click', () => multiTagToggle());
  const tagadd = $('mb-tagadd');
  if (tagadd) tagadd.addEventListener('click', () => {
    const inp = $('mb-taginput');
    multiTagApply(inp && inp.value, 'add');
  });
  const tagrm = $('mb-tagrm');
  if (tagrm) tagrm.addEventListener('click', () => {
    const inp = $('mb-taginput');
    multiTagApply(inp && inp.value, 'del');
  });
  const wipe = $('monthwipebtn');
  if (wipe) wipe.addEventListener('click', () => monthWipe());
  const taginp = $('mb-taginput');
  if (taginp) taginp.addEventListener('keydown', e => {
    /* 回车＝加上，Esc＝收起输入行（别顺手把整条多选也退了） */
    if (e.key === 'Enter') { multiTagApply(taginp.value, 'add'); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'Escape') { multiTagToggle(false); e.preventDefault(); e.stopPropagation(); }
  });
  /* X 键：多选开关（M 已被「回放模式」占着，别抢） */
  window.addEventListener('keydown', e => {
    const tgt = e.target;
    const typing = !!(tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable));
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'x' || e.key === 'X') {
      if (state.multi.on) { multiExit(); toast('退出多选'); }
      else multiEnter();
      e.preventDefault();
    }
  });
})();

multiSyncBar();
