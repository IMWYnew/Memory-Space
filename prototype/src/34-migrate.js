/* == 34-migrate.js == 数据搬迁：整包导出（含 media/ 原片）+ 新机器落地说明
   职责：migTargetOf / migBytes / migRender / migLoad / migOpen / migStart / wireMig
   依赖：01-core（toast）、26-space（spaceActiveId）、29-trash / 30-search / 22-multisel（打开时先收起）
   ============================================================ */

const MIG_DEFAULT = { files: 0, bytes: 0, entries: 0, err: '', busy: false };

let migState = MIG_DEFAULT;

/* 解压目标：主线空间就在 data/ 下，其它空间在 data/<空间名>/ 下（与服务端 spaceRoot 对齐） */
function migTargetOf(id) {
  const sp = String(id || 'main').trim() || 'main';
  return sp === 'main' ? 'data/' : 'data/' + sp + '/';
}

function migBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1048576) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1073741824) return (v / 1048576).toFixed(1) + ' MB';
  return (v / 1073741824).toFixed(2) + ' GB';
}

function migRender() {
  const stat = $('mig-stat');
  const path = $('mig-path');
  const tip = $('mig-tip');
  const go = $('mig-go');
  const sp = (typeof spaceActiveId !== 'undefined' && spaceActiveId) || 'main';
  if (path) path.textContent = migTargetOf(sp);
  if (stat) {
    if (migState.busy) stat.textContent = '正在数文件…';
    else if (migState.err) stat.textContent = migState.err;
    else stat.textContent = migState.entries + ' 条记忆 · ' + migState.files + ' 个文件 · ' + migBytes(migState.bytes);
  }
  if (tip) {
    tip.textContent = migState.err
      ? '没连上本地服务，导出不了：先双击 启动.bat 再试'
      : (migState.files ? '空间：' + sp : '这个空间还没有落盘的文件');
  }
  if (go) go.disabled = !!migState.err || migState.busy;
}

function migLoad() {
  const sp = (typeof spaceActiveId !== 'undefined' && spaceActiveId) || 'main';
  migState = Object.assign({}, MIG_DEFAULT, { busy: true });
  migRender();
  return fetch('/api/bundle-info?space=' + encodeURIComponent(sp), { cache: 'no-store' })
    .then(r => r.json())
    .then(j => {
      if (!j || !j.ok) throw new Error((j && j.error) || '读不到');
      migState = { files: j.files | 0, bytes: j.bytes | 0, entries: j.entries | 0, err: '', busy: false };
      migRender();
      return migState;
    })
    .catch(e => {
      migState = Object.assign({}, MIG_DEFAULT, { err: '连不上本地服务（' + ((e && e.message) || '网络错误') + '）' });
      migRender();
      return migState;
    });
}

function migOpen(on) {
  const box = $('mig');
  if (!box) return;
  const want = on == null ? box.hidden : !!on;
  /* 打开时把别的浮层收起来，省得叠在一起 */
  if (want) {
    if (typeof searchOpen === 'function') searchOpen(false);
    if (typeof trashRender === 'function' && $('trash') && !$('trash').hidden) $('trash').hidden = true;
    if (typeof multiExit === 'function' && state.multi && state.multi.on) multiExit(false);
    if (typeof spaceMenuToggle === 'function') spaceMenuToggle(false);
  }
  box.hidden = !want;
  if (want) migLoad();
}

/* 真正的下载：交给浏览器原生下载（服务端流式写，不占页面内存） */
function migStart() {
  if (migState.err) { toast('先双击 启动.bat，再导出'); return false; }
  const sp = (typeof spaceActiveId !== 'undefined' && spaceActiveId) || 'main';
  const url = '/api/bundle?space=' + encodeURIComponent(sp);
  toast('开始打包：原片都在里面，空间大的话慢一点…');
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    a.rel = 'noopener';
    if (a.style) a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { document.body.removeChild(a); } catch (e) { /* 已经没了 */ } }, 4000);
    return true;
  } catch (e) {
    window.location.href = url;
    return true;
  }
}

function wireMig() {
  const btn = $('migbtn');
  if (btn) btn.addEventListener('click', () => migOpen());
  const close = $('mig-close');
  if (close) close.addEventListener('click', () => migOpen(false));
  const go = $('mig-go');
  if (go) go.addEventListener('click', () => migStart());
  const re = $('mig-refresh');
  if (re) re.addEventListener('click', () => migLoad());
  /* Shift+P 开合（P 单独被回放占了，Shift 组合还空着） */
  window.addEventListener('keydown', e => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.key === 'P' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      migOpen();
    } else if (e.key === 'Escape' && $('mig') && !$('mig').hidden) {
      e.preventDefault();
      e.stopPropagation();
      migOpen(false);
    }
  }, true);
}

/* 和其他模块一致：脚本都在 body 末尾，DOM 已经解析完，加载即接线 */
try { wireMig(); } catch (e) { /* 面板不在页面上就算了 */ }
