/* == 40-today.js == 往年今日
   职责：todayItems / todayRender / todayToggle / todaySyncBtn / todayOpen / wireToday（顶栏 📅 + H 键 + 面板列表）
   依赖：02（userEntries/syncEntryImages）/ 14（openEntry/setScene/focusMonth）/ 15（$）/ 16（toast）/ 30（searchScore 不用）；共享全局作用域
   ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== */

const TODAY_SPAN = 12;   /* 最多往上翻多少年，够用且不至于把面板拉成一长条 */

/* 取本地「今天」的年月日；不用 UTC —— 用户是按自己那天的日期记的 */
function todayStamp() {
  const d = new Date();
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
}

/* 同月同日的所有历史条目（不含今年、不含回收站里的），按「几年前」从近到远排 */
function todayItems() {
  const t = todayStamp();
  const out = [];
  (userEntries || []).forEach(en => {
    if (!en || en.dead) return;
    if (!(en.m === t.m && en.d === t.d)) return;
    const ago = t.y - en.y;
    if (!(ago > 0)) return;                      /* 今年的今天不算「往年」 */
    out.push({ ago, en });
  });
  out.sort((a, b) => (a.ago - b.ago) || String(a.en.title || '').localeCompare(String(b.en.title || '')));
  return out;
}

function todayTypeName(t) {
  return ({ diary: '日记', photo: '照片', event: '事件', video: '视频', note: '随记' })[t] || (t || '记忆');
}

function todaySubtitle() {
  const t = todayStamp();
  const list = todayItems();
  const day = pad2(t.m) + '/' + pad2(t.d);
  if (!list.length) return day + ' · 往年的今天还是空白';
  const years = [];
  list.forEach(x => { if (years.indexOf(x.ago) < 0) years.push(x.ago); });
  return day + ' · ' + years.length + ' 个年份里有 ' + list.length + ' 条记忆';
}

function todayRender() {
  const ul = $('today-list');
  if (!ul) return;
  while (ul.firstChild) ul.removeChild(ul.firstChild);
  const sub = $('today-sub');
  if (sub) sub.textContent = todaySubtitle();
  const list = todayItems();
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'tr-empty';
    li.textContent = '往年的今天还没有记忆 —— 今天记一条，明年就有对照了';
    ul.appendChild(li);
    return;
  }
  const t = todayStamp();
  list.forEach(x => {
    const en = x.en;
    const li = document.createElement('li');
    li.setAttribute('data-id', en.id);
    li.title = '打开这条记忆';
    const b = document.createElement('b');
    b.textContent = en.title || '(无标题)';
    const em = document.createElement('em');
    em.textContent = x.ago + ' 年前 · ' + todayTypeName(en.type) +
      (en.count ? (' · ' + en.count + ' 张') : '');
    li.appendChild(b);
    li.appendChild(em);
    ul.appendChild(li);
  });
}

function todaySyncBtn() {
  const b = $('todaybtn');
  if (!b) return;
  const n = todayItems().length;
  b.classList.toggle('has', n > 0);
  const c = $('todaycount');
  if (c) c.textContent = n ? String(n) : '';
  b.title = n ? ('往年今日：同月同日有 ' + n + ' 条记忆（快捷键 H）') : '往年今日：同月同日还没有记忆（快捷键 H）';
}

function todayOpen() {
  const p = $('today');
  if (!p) return false;
  todayRender();
  todaySyncBtn();
  p.hidden = false;
  return true;
}

function todayClose() {
  const p = $('today');
  if (!p || p.hidden) return false;
  p.hidden = true;
  return true;
}

function todayToggle() {
  const p = $('today');
  if (!p) return false;
  if (p.hidden) {
    todayOpen();
    toast('往年今日 · ' + todaySubtitle());
    return true;
  }
  p.hidden = true;
  return true;
}

/* 点列表里的某条：先把视角挪到它所在的年 / 月，再打开详情 */
function todayGo(id) {
  const en = (userEntries || []).find(x => x && x.id === id && !x.dead);
  if (!en) return false;
  todayClose();
  if (typeof setScene === 'function' && state.scene !== 'spiral') setScene('spiral', true);
  const mo = (world.months || []).find(m => m.y === en.y && m.m === en.m);
  if (mo && typeof focusMonth === 'function') focusMonth(mo);
  if (typeof openEntry === 'function') openEntry(en);
  return true;
}

function todayIsTyping(e) {
  const t = e && e.target;
  if (!t) return false;
  const tag = String(t.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
}

function wireToday() {
  const btn = $('todaybtn');
  if (btn) btn.addEventListener('click', () => todayToggle());
  const close = $('today-close');
  if (close) close.addEventListener('click', () => todayClose());
  const ul = $('today-list');
  if (ul) ul.addEventListener('click', e => {
    let n = e.target;
    while (n && n !== ul) {
      if (n.getAttribute && n.getAttribute('data-id')) { todayGo(n.getAttribute('data-id')); return; }
      n = n.parentNode;
    }
  });
  window.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (todayIsTyping(e)) return;
    const k = e.key;
    if (k === 'h' || k === 'H') {
      if (e.preventDefault) e.preventDefault();
      todayToggle();
      return;
    }
    if (k === 'Escape') {
      if (todayClose() && e.stopPropagation) e.stopPropagation();   /* 面板开着时 Esc 只关面板 */
    }
  }, true);
  todaySyncBtn();
}

try { wireToday(); } catch (e) { /* 首帧前 DOM 未就绪就算了，后面 rebuild 时会再同步 */ }
