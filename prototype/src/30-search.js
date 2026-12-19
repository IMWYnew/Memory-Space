/* == 30-search.js == 全局搜索：标题 / 正文 / 标签（原 app.js:4345 之后新增）
   职责：即时搜索 + #标签筛选；顶栏按钮或 `/` / Ctrl+K 打开，↑↓ 选、回车跳转，详情里的标签可点
   依赖：02-store.js（liveEntries / normTags）、14-nav.js（openEntry）、15-hud.js（$）、16-settings.js（toast）
   ========================================================================== */
const SEARCH_MAX = 60;          /* 结果最多列这么多条（再多也翻不动） */
let searchSel = 0;              /* 键盘选中的结果下标 */
let searchRows = [];            /* 当前结果（{ rec, score }） */

function searchOpenNow() { const box = $('search'); return !!(box && !box.hidden); }

/* 查询串 → { words:[小写词], tags:[小写标签] }：`#旅行 海边` 拆成标签 + 关键词 */
function searchParse(q) {
  const words = [], tags = [];
  String(q == null ? '' : q).split(/\s+/).forEach(w => {
    if (!w) return;
    if (w.charAt(0) === '#') {
      const t = w.slice(1).toLowerCase();
      if (t) tags.push(t);
    } else {
      words.push(w.toLowerCase());
    }
  });
  return { words, tags };
}

/* 打分：标题 8 / 标签 6 / 正文 3；任一条件不满足直接 -1（= 不匹配）。
   空查询给 0 分，让"最近记的"自然排在前面。 */
function searchScore(rec, p) {
  const tags = normTags(rec.tags).map(t => t.toLowerCase());
  for (const t of p.tags) {
    if (!tags.some(x => x === t || x.indexOf(t) >= 0)) return -1;
  }
  const title = String(rec.title || '').toLowerCase();
  const body = String(rec.body || '').toLowerCase();
  const tagTxt = tags.join(' ');
  let s = p.tags.length * 6;      /* 标签本身也算命中一次（只写 `#旅行` 时不该是 0 分） */
  for (const w of p.words) {
    const inT = title.indexOf(w) >= 0;
    const inB = body.indexOf(w) >= 0;
    const inG = tagTxt.indexOf(w) >= 0;
    if (!inT && !inB && !inG) return -1;
    if (inT) s += 8;
    if (inG) s += 6;
    if (inB) s += 3;
  }
  return s;
}

function searchDay(r) { return r.y * 10000 + r.m * 100 + (r.d || 1); }

function searchRun(q) {
  const p = searchParse(q);
  const rows = [];
  liveEntries().forEach(rec => {
    const sc = searchScore(rec, p);
    if (sc >= 0) rows.push({ rec, score: sc });
  });
  /* 有词就按得分；同分（或空查询）按日期倒序 —— "最近记的"排在前面 */
  rows.sort((a, b) => (b.score - a.score) || (searchDay(b.rec) - searchDay(a.rec)));
  return rows.slice(0, SEARCH_MAX);
}

function searchTopTags(n) {
  const cnt = new Map();
  liveEntries().forEach(r => normTags(r.tags).forEach(t => cnt.set(t, (cnt.get(t) || 0) + 1)));
  return Array.from(cnt.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, n || 8).map(x => x[0]);
}

function searchFillHint(q) {
  const hint = $('s-hint');
  if (!hint) return;
  while (hint.firstChild) hint.removeChild(hint.firstChild);
  const p = searchParse(q);
  if (!q) {
    const span = document.createElement('span');
    span.textContent = '直接输入关键词；也可以点一个标签：';
    hint.appendChild(span);
    searchTopTags(8).forEach(t => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'd-chip';
      b.setAttribute('data-tag', t);
      b.textContent = '#' + t;
      hint.appendChild(b);
    });
    if (!searchTopTags(1).length) {
      const em = document.createElement('em');
      em.textContent = '（还没有标签，在「记一笔」的标签栏里写几个）';
      hint.appendChild(em);
    }
  } else if (!searchRows.length) {
    hint.textContent = '没有匹配「' + q + '」的记忆';
  } else {
    hint.textContent = '找到 ' + searchRows.length + ' 条' +
      (p.tags.length ? ' · 标签 ' + p.tags.map(t => '#' + t).join(' ') : '') +
      ' · ↑↓ 选，回车打开';
  }
}

function searchRender(q) {
  const ul = $('s-list');
  if (!ul) return;
  searchRows = searchRun(q);
  searchSel = 0;
  while (ul.firstChild) ul.removeChild(ul.firstChild);
  searchRows.forEach((row, i) => {
    const rec = row.rec;
    const li = document.createElement('li');
    li.setAttribute('data-id', rec.id);
    if (i === searchSel) li.className = 'on';
    const b = document.createElement('b');
    b.textContent = rec.title || '（无标题）';
    const sp = document.createElement('span');
    const when = rec.y + '.' + pad2(rec.m) + '.' + pad2(rec.d) + ' · ' + (TYPE[rec.type] ? TYPE[rec.type].label : '记忆');
    const bodyTxt = String(rec.body || '').replace(/\s+/g, ' ').slice(0, 46);
    sp.textContent = when + (bodyTxt ? ' · ' + bodyTxt : '');
    li.appendChild(b);
    li.appendChild(sp);
    const tags = normTags(rec.tags);
    if (tags.length) {
      const em = document.createElement('em');
      em.textContent = tags.map(t => '#' + t).join(' ');
      li.appendChild(em);
    }
    ul.appendChild(li);
  });
  if (!searchRows.length && q) {
    const li = document.createElement('li');
    li.className = 's-none';
    li.textContent = '换个词试试：改标题里的字、正文里的词，或只写 #标签';
    ul.appendChild(li);
  }
  searchFillHint(q);
  const first = ul.children && ul.children[searchSel];
  if (first && first.scrollIntoView) { try { first.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
}

function searchSelect(i) {
  if (!searchRows.length) return;
  const max = searchRows.length - 1;
  searchSel = i < 0 ? 0 : i > max ? max : i;
  const ul = $('s-list');
  if (!ul) return;
  /* 不用 classList.toggle：smoke 的元素桩只认 className 字符串 */
  Array.prototype.forEach.call(ul.children, (li, k) => {
    if (String(li.className || '').indexOf('s-none') >= 0) return;
    li.className = k === searchSel ? 'on' : '';
  });
  const cur = ul.children[searchSel];
  if (cur && cur.scrollIntoView) { try { cur.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
}

function searchGoto(id) {
  const en = world.entries.find(x => x.id === id);
  if (!en) { toast('这条不在了（也许在记忆回收站里）'); return false; }
  searchOpen(false);
  openEntry(en);
  return true;
}

function searchOpen(on) {
  const box = $('search');
  if (!box) return false;
  const want = typeof on === 'boolean' ? on : box.hidden;
  if (want) {
    try { trashPanelToggle(false); } catch (e) {}
    try { spaceMenuToggle(false); } catch (e) {}
    box.hidden = false;
    const inp = $('s-input');
    if (inp) { inp.value = ''; try { inp.focus(); } catch (e) {} }
    searchRender('');
  } else {
    box.hidden = true;
  }
  return want;
}

function searchByTag(tag) {
  const t = String(tag || '').replace(/^#+/, '');
  searchOpen(true);
  const inp = $('s-input');
  if (inp) { inp.value = '#' + t; searchRender(inp.value); }
  return t;
}

/* ---------------- 接线：按钮 / 输入 / 键盘 / 详情里的标签 ---------------- */
document.addEventListener('DOMContentLoaded', () => {}, { once: true });
(function wireSearch() {
  const btn = $('searchbtn');
  if (btn) btn.addEventListener('click', () => searchOpen());
  const close = $('s-close');
  if (close) close.addEventListener('click', () => searchOpen(false));
  const inp = $('s-input');
  if (inp && inp.addEventListener) {
    inp.addEventListener('input', () => searchRender(inp.value));
    inp.addEventListener('keydown', ev => {
      if (ev.key === 'ArrowDown') { searchSelect(searchSel + 1); ev.preventDefault(); }
      else if (ev.key === 'ArrowUp') { searchSelect(searchSel - 1); ev.preventDefault(); }
      else if (ev.key === 'Enter') {
        const row = searchRows[searchSel];
        if (row) searchGoto(row.rec.id);
        ev.preventDefault();
      }
    });
  }
  const ul = $('s-list');
  if (ul && ul.addEventListener) {
    ul.addEventListener('click', ev => {
      const li = ev.target && ev.target.closest ? ev.target.closest('li[data-id]') : null;
      if (li) searchGoto(li.getAttribute('data-id'));
    });
  }
  const hint = $('s-hint');
  if (hint && hint.addEventListener) {
    hint.addEventListener('click', ev => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-tag]') : null;
      if (b) searchByTag(b.getAttribute('data-tag'));
    });
  }
  /* 详情面板里的 #标签：点一下就是"搜这个标签" */
  const dt = $('d-tags');
  if (dt && dt.addEventListener) {
    dt.addEventListener('click', ev => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-tag]') : null;
      if (b) searchByTag(b.getAttribute('data-tag'));
    });
  }
  /* 点搜索面板以外收起来（顶栏按钮自己 toggle，别打架） */
  document.addEventListener('pointerdown', ev => {
    if (!searchOpenNow()) return;
    const box = $('search');
    const b = $('searchbtn');
    if (box && box.contains(ev.target)) return;
    if (b && b.contains(ev.target)) return;
    searchOpen(false);
  }, true);
  /* 快捷键：`/` 或 Ctrl+K 打开；Esc 关（capture 抢在 13-input 的 Esc 之前） */
  window.addEventListener('keydown', ev => {
    const tgt = ev.target;
    const typing = !!(tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable));
    if (ev.key === 'Escape' && searchOpenNow()) {
      searchOpen(false);
      if (tgt && tgt.blur) tgt.blur();
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (searchOpenNow()) return;                       /* 面板开着：其它快捷键都别抢 */
    const inSearchBox = tgt && tgt.id === 's-input';
    if (inSearchBox) return;
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'k' || ev.key === 'K')) {
      searchOpen(true); ev.preventDefault(); return;
    }
    if (!typing && ev.key === '/') { searchOpen(true); ev.preventDefault(); }
  }, true);
})();