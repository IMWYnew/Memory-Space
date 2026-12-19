/* == 45-audit.js == 数据体检（只读对账：磁盘 / entry.json / 浏览器三方）
   职责：auditOpen / auditRender / auditClose / auditCopy / auditText —— 把 /api/audit 的孤儿目录、坏 json、丢了文件、没记账的文件、根下异物列出来，再和浏览器里那本账对一遍；一个字都不删，只报给人看
   依赖：06-disk.js 的 diskAudit（只读接口）、02-store.js 的 userEntries、38-md.js 的 mdEsc（没有就自己转义）、01-core.js 的 $ / toast
   ========================================================================== */
/* 一次体检的结果留在这里：复制报告、重复打开都直接用它，不用再扫一遍磁盘 */
let auditLast = null;

function auditEsc(v) {
  const s = String(v == null ? '' : v);
  if (typeof mdEsc === 'function') return mdEsc(s);
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function auditList(o, k) {
  return o && Array.isArray(o[k]) ? o[k] : [];
}

/* 体积按人眼好读的单位，别在面板里堆一串字节数 */
function auditBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

/* 浏览器里那本账：没有 dir 的条目说明它只在 IndexedDB，磁盘上没有 */
function auditBrowserOnly() {
  const list = typeof userEntries !== 'undefined' && Array.isArray(userEntries) ? userEntries : [];
  return list.filter(e => e && e.id && !e.dir).map(e => e.id);
}

function auditRow(title, list, hint) {
  const n = list.length;
  const cls = n ? 'au-bad' : 'au-ok';
  let h = '<div class="au-sec ' + cls + '"><b>' + (n ? '⚠ ' : '✓ ') + auditEsc(title) + '（' + n + '）</b>';
  if (hint) h += '<span class="au-hint">' + auditEsc(hint) + '</span>';
  h += '</div>';
  if (n) {
    h += '<div class="au-list">';
    for (let i = 0; i < Math.min(n, 60); i++) h += '<div class="au-line">' + auditEsc(list[i]) + '</div>';
    if (n > 60) h += '<div class="au-line au-dim">…还有 ' + (n - 60) + ' 条，点「复制报告」拿全量</div>';
    h += '</div>';
  }
  return h;
}

/* 一个空间的分节（summary + 五行对账）。单空间与「所有空间」两条路都调它 */
function auditSec(res, only) {
  let h = '';
  h += '<div class="au-line au-sum">条目 ' + res.entries + ' · 文件 ' + res.files + ' · ' + auditBytes(res.bytes)
    + ' · <span class="au-dim">data/' + auditEsc(res.root || '') + '</span></div>';
  h += auditRow('有条目文件夹却没有 entry.json', auditList(res, 'orphanDirs'), '写到一半断电 / 手动搬过目录');
  h += auditRow('entry.json 解析失败', auditList(res, 'badJson'), '这份文件坏了，里面的媒体还在');
  h += auditRow('记了文件但磁盘上没有', auditList(res, 'missing'), '打开这条会缺图 / 缺视频');
  h += auditRow('磁盘上有却没记账', auditList(res, 'unreferenced'), '删到一半或被手动塞进来的');
  h += auditRow('data/ 根下的异物', auditList(res, 'stray'), '不是四位年份的目录或散落媒体文件');
  if (only) h += auditRow('只在浏览器里的条目', only, '换机器 / 清缓存就没了');
  if (res.capped) h += '<div class="au-line au-dim">列表超过 400 条已截断（复制报告也只有前 400 条）</div>';
  return h;
}

function auditRender(res) {
  const body = $('audit-body'), sub = $('audit-sub');
  if (!body) return false;
  if (!res || !res.ok) {
    body.innerHTML = '<div class="au-line au-bad">读不到体检结果 —— 本地服务（启动.bat / node tools/serve.js）没起来时只能看浏览器这一侧。</div>'
      + auditRow('只在浏览器里（IndexedDB）的条目', auditBrowserOnly(), '磁盘上没有对应目录：导出 zip 前先确认这些也在');
    if (sub) sub.textContent = '只读 · 服务未连上';
    return false;
  }
  body.innerHTML = auditSec(res, auditBrowserOnly());
  if (sub) sub.textContent = '只读 · 没改动任何文件 · 点空白处或 Esc 关闭';
  return true;
}

/* 所有空间一次扫完：每块一个空间；别的空间只列数字，红行照样给 */
function auditRenderAll(list) {
  const body = $('audit-body'), sub = $('audit-sub');
  if (!body) return false;
  const all = (list || []).filter(r => r && r.ok);
  if (!all.length) return auditRender(null);
  const only = auditBrowserOnly();
  let h = '';
  all.forEach((r, i) => {
    if (i) h += '<div class="au-line au-dim" style="margin-top:12px">·</div>';
    h += '<div class="au-sec"><b>' + auditEsc(r.name || r.space || 'main') + '</b>'
      + '<span class="au-hint">' + (r.space === 'main' ? '主空间' : '记忆空间') + '</span></div>';
    h += auditSec(r, r.space === 'main' ? only : null);
    if (r.spaceDirs && r.spaceDirs.length) {
      h += '<div class="au-line au-dim">另外还有 ' + r.spaceDirs.length + ' 个记忆空间：'
        + auditEsc(r.spaceDirs.slice(0, 12).join(' · ')) + '（各自单独对账，这里只查了 ' + auditEsc(r.space || 'main') + '）</div>';
    }
  });
  body.innerHTML = h;
  if (sub) sub.textContent = '只读 · ' + all.length + ' 个空间 · 没改动任何文件 · Esc 关闭';
  return true;
}

/* 纯文本版报告：贴给别人看 / 存进笔记 */
function auditText(res) {
  const L = [];
  if (res && res.spaces) {
    res.spaces.filter(r => r && r.ok).forEach(r => {
      L.push('数据体检 · ' + (r.space || 'main') + ' · data/' + (r.root || '')
        + ' · 条目 ' + r.entries + ' · 文件 ' + r.files + ' · ' + auditBytes(r.bytes));
      const sec2 = (t, arr, hint) => {
        L.push('  [' + (arr.length ? '⚠' : '✓') + '] ' + t + '（' + arr.length + '）' + (hint ? ' —— ' + hint : ''));
        arr.forEach(v => L.push('    ' + v));
      };
      sec2('有条目文件夹却没有 entry.json', auditList(r, 'orphanDirs'), '写到一半断电 / 手动搬过目录');
      sec2('entry.json 解析失败', auditList(r, 'badJson'), '文件坏了，媒体还在');
      sec2('记了文件但磁盘上没有', auditList(r, 'missing'), '打开这条会缺图 / 缺视频');
      sec2('磁盘上有却没记账', auditList(r, 'unreferenced'), '删到一半或被手动塞进来的');
      sec2('data/ 根下的异物', auditList(r, 'stray'), '不是四位年份的目录或散落媒体文件');
      if (r.spaceDirs && r.spaceDirs.length) L.push('  · 另有记忆空间：' + r.spaceDirs.join(' · '));
      L.push('');
    });
    return L.join('\n');
  }
  const only = auditBrowserOnly();
  if (!res || !res.ok) {
    L.push('数据体检 · 读不到服务端结果（本地服务没起来）');
    L.push('只在浏览器里（IndexedDB）的条目（' + only.length + '）：');
    only.forEach(v => L.push('  ' + v));
    return L.join('\n');
  }
  L.push('数据体检 · data/' + (res.root || '') + ' · 条目 ' + res.entries + ' · 文件 ' + res.files + ' · ' + auditBytes(res.bytes));
  const sec = (t, arr, hint) => {
    L.push('');
    L.push('[' + (arr.length ? '⚠' : '✓') + '] ' + t + '（' + arr.length + '）' + (hint ? ' —— ' + hint : ''));
    arr.forEach(v => L.push('  ' + v));
  };
  sec('有条目文件夹却没有 entry.json', auditList(res, 'orphanDirs'), '写到一半断电 / 手动搬过目录');
  sec('entry.json 解析失败', auditList(res, 'badJson'), '文件坏了，媒体还在');
  sec('记了文件但磁盘上没有', auditList(res, 'missing'), '打开这条会缺图 / 缺视频');
  sec('磁盘上有却没记账', auditList(res, 'unreferenced'), '删到一半或被手动塞进来的');
  sec('data/ 根下的异物', auditList(res, 'stray'), '不是四位年份的目录或散落文件');
  sec('只在浏览器里的条目', only, '换机器 / 清缓存就没了');
  if (res.capped) L.push('', '（列表超过 400 条已截断）');
  return L.join('\n');
}

async function auditCopy() {
  const txt = auditText(auditLast);
  let done = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(txt);
      done = true;
    }
  } catch (e) { done = false; }
  if (!done) {
    /* file:// 下剪贴板常被拒：退回一个临时 textarea + execCommand */
    try {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      done = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) { done = false; }
  }
  toast(done ? '体检报告已复制到剪贴板' : '复制失败 · 报告已打到控制台（F12）');
  if (!done && typeof console !== 'undefined') console.log(txt);
  return done;
}

function auditIsOpen() {
  const box = typeof $ === 'function' ? $('audit') : null;
  return !!(box && !box.hidden);
}

function auditClose() {
  const box = $('audit');
  if (!box) return false;
  box.hidden = true;
  return true;
}

async function auditOpen() {
  const box = $('audit'), body = $('audit-body'), sub = $('audit-sub');
  if (!box || !body) return false;
  box.hidden = false;
  body.innerHTML = '<div class="au-line au-dim">正在扫 data/ …（只读，不会动任何文件）</div>';
  if (sub) sub.textContent = '只读';
  /* 客户端才知道有哪些空间（存在 localStorage 里），逐个问服务端要一份对账结果 */
  const spaces = (typeof spaceList === 'function') ? (spaceList() || []) : [];
  const want = spaces.length ? spaces.slice(0, 12) : [{ id: 'main', name: '主空间' }];
  const got = [];
  for (const sp of want) {
    let r = null;
    try { r = await diskAudit(sp.id); } catch (e) { r = null; }
    if (r && r.ok) { r.name = sp.name || sp.id; got.push(r); }
  }
  const res = got.length ? { ok: true, spaces: got } : null;
  auditLast = res;
  if (got.length > 1) auditRenderAll(got); else auditRender(got[0] || null);
  return !!res;
}

try {
  (function auditWire() {
    if (typeof $ !== 'function') return;
    const b = $('auditbtn');
    if (b && b.addEventListener) b.addEventListener('click', function () { auditOpen(); });
    const x = $('audit-x');
    if (x && x.addEventListener) x.addEventListener('click', function () { auditClose(); });
    const c = $('audit-copy');
    if (c && c.addEventListener) c.addEventListener('click', function () { auditCopy(); });
    /* 点背板关掉：和快捷键面板一样，只认「点到的正是背板」 */
    const box = $('audit');
    if (box && box.addEventListener) {
      box.addEventListener('click', function (ev) {
        if (ev && ev.target === box) auditClose();
      });
    }
  })();
} catch (e) { /* 载入期报错不该拖垮整页 */ }
