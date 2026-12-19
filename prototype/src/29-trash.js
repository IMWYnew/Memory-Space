/* == 29-trash.js == 回收站面板（原 app.js:4345 之后新增）
   职责：顶栏 trashbtn 的角标 / 面板开关 / 列表渲染 / 单条还原与彻底删除 / 清空，两段式确认。
   依赖：02-store.js（trashOf/trashEntries/trashCount/trashRestore/trashPurge/trashEmpty）、15-hud.js（$）、16-settings.js（toast）、26-space.js（spaceMenuToggle）
   ========================================================================== */
const TRASH_ARM_MS = 4000;   /* 两段式确认的有效期 */
let trashArm = '';           /* 已进入「待确认」的条目 id（'' = 没有）；'*' = 清空 */

function trashBtnRender() {
  const b = $('trashbtn');
  if (!b) return;
  const n = trashCount();
  b.classList.toggle('has', n > 0);
  const c = $('trashcount');
  if (c) c.textContent = n ? String(n) : '';
  b.title = n ? ('记忆回收站：' + n + ' 条（Shift+Delete 打开）') : '记忆回收站是空的（Shift+Delete 打开）';
}

function trashTypeName(t) {
  return ({ diary: '日记', photo: '照片', event: '事件', video: '视频', note: '随记' })[t] || (t || '记忆');
}

function trashWhen(rec) {
  const at = rec && rec.dead && rec.dead.at;
  if (!at) return '';
  const d = new Date(at);
  return d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function trashRender() {
  const ul = $('trash-list');
  if (!ul) return;
  while (ul.firstChild) ul.removeChild(ul.firstChild);
  const list = trashEntries();
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'tr-empty';
    li.textContent = '记忆回收站是空的';
    ul.appendChild(li);
    return;
  }
  list.forEach(r => {
    const armored = trashArm === r.id;
    const li = document.createElement('li');
    li.setAttribute('data-id', r.id);
    const b = document.createElement('b');
    b.textContent = r.title || '（无标题）';
    b.title = r.title || '';                       /* 长了就省略，悬停看全名 */
    const em = document.createElement('em');
    em.textContent = trashWhen(r) + ' · ' + trashTypeName(r.type);
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'tr-back';
    back.textContent = '还原';
    const kill = document.createElement('button');
    kill.type = 'button';
    kill.className = 'tr-kill' + (armored ? ' arming' : '');
    kill.textContent = armored ? '真删？' : '彻底删';
    li.appendChild(b); li.appendChild(em); li.appendChild(back); li.appendChild(kill);
    ul.appendChild(li);
  });
}

function trashPanelOpen() {
  const box = $('trash');
  return !!(box && !box.hidden);
}

function trashPanelToggle(force) {
  const box = $('trash');
  if (!box) return;
  const on = typeof force === 'boolean' ? force : box.hidden;
  /* 一次只开一个浮层：空间下拉和回收站挤在同一块地方 */
  if (on) { try { spaceMenuToggle(false); } catch (e) {} }
  box.hidden = !on;
  const b = $('trashbtn');
  if (b) b.classList.toggle('on', on);
  trashArm = '';
  const em = $('trash-empty');
  if (em) { em.classList.remove('arming'); em.textContent = '彻底遗忘'; }
  if (on) trashRender();
  trashBtnRender();
}

function trashPanelRender() { if (trashPanelOpen()) trashRender(); trashBtnRender(); }

async function trashDoRestore(id) {
  const ok = await trashRestore(id);
  toast(ok ? '还原好了（卡片回到原来的月份里）' : '这条已经不在记忆回收站里了');
  trashArm = '';
  trashRender(); trashBtnRender();
  return ok;
}

async function trashDoPurge(id) {
  const rec = userEntries.find(r => r && r.id === id);
  const name = (rec && rec.title) || '这条记忆';
  const ok = await trashPurge(id);
  toast(ok
    ? (name + ' 已被彻底删除（图片和 data/ 里的文件一起清掉了）')
    : '这条已经不在记忆回收站里了');
  trashArm = '';
  trashRender(); trashBtnRender();
  return ok;
}

async function trashDoEmpty() {
  if (!trashCount()) { toast('记忆回收站已经是空的'); return 0; }
  const got = await trashEmpty();
  toast('已彻底遗忘：' + got + ' 条（文件也一起删了）');
  trashArm = '';
  trashRender(); trashBtnRender();
  return got;
}

/* 顶栏那个按钮 */
function trashClick() { spaceMenuToggle(false); trashPanelToggle(); }

/* 面板里的点击：还原 / 彻底删（两段式）/ 清空（两段式）/ 关闭 */
(function wireTrash() {
  const btn = $('trashbtn');
  if (btn) btn.addEventListener('click', trashClick);
  const close = $('trash-close');
  if (close) close.addEventListener('click', () => trashPanelToggle(false));
  const empty = $('trash-empty');
  if (empty) {
    empty.addEventListener('click', () => {
      const n = trashCount();
      if (!n) { toast('记忆回收站已经是空的'); return; }
      if (trashArm !== '*') {
        trashArm = '*';
        empty.classList.add('arming');
        empty.textContent = '真遗忘 ' + n + ' 条？';
        setTimeout(() => {
          if (trashArm !== '*') return;
          trashArm = '';
          empty.classList.remove('arming');
          empty.textContent = '彻底遗忘';
        }, TRASH_ARM_MS);
        return;
      }
      trashArm = '';
      empty.classList.remove('arming');
      empty.textContent = '彻底遗忘';
      trashDoEmpty();
    });
  }
  const ul = $('trash-list');
  if (ul) {
    ul.addEventListener('click', ev => {
      const t = ev.target;
      const li = t && t.closest ? t.closest('li[data-id]') : null;
      if (!li) return;
      const id = li.getAttribute('data-id');
      if (t.classList.contains('tr-back')) { trashDoRestore(id); return; }
      if (!t.classList.contains('tr-kill')) return;
      if (trashArm !== id) {                    /* 第一次先问，别一点就真删 */
        trashArm = id;
        trashRender();
        setTimeout(() => {
          if (trashArm !== id) return;
          trashArm = '';
          trashPanelRender();
        }, TRASH_ARM_MS);
        return;
      }
      trashArm = '';
      trashDoPurge(id);
    });
  }
  /* 点面板外面收起来（顶栏按钮自己会 toggle，别打架） */
  document.addEventListener('pointerdown', ev => {
    if (!trashPanelOpen()) return;
    const box = $('trash');
    const b = $('trashbtn');
    if (box && box.contains(ev.target)) return;
    if (b && b.contains(ev.target)) return;
    trashPanelToggle(false);
  }, true);
  trashBtnRender();
})();
