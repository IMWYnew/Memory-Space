/* == 37-brainlink.js == 脑链：记忆之间的连线（数据 + 纵深光丝 + 详情 chip + 连线模式）
   职责：entry.links[] 双向读写（每卡最多 LINK_MAX 条）/ 详情里的连线 chip（跳转与断开）/「连一条线」模式 / drawBrainLinks 画光丝
   依赖：01-core（$ / clamp / hueOf / hsl）、02-store（userEntries / persistEntries）、06-disk（diskPush）、12-depth（调用 drawBrainLinks）、13-input、14-nav、15-hud
   ============================================================ */

const LINK_MAX = 12;                 // 一张卡最多连到 12 张（和标签一样克制，免得光丝糊成一片）
const linkMode = { on: false, from: null };   // 连线模式：from 是起点卡 id

/* 一条链只存一次：用「小 id → 大 id」的字符串做键，避免 A→B / B→A 各画一遍 */
function linkKey(a, b) { return String(a) < String(b) ? a + '|' + b : b + '|' + a; }

function linkRecOf(id) {
  for (const r of userEntries) if (r && r.id === id) return r;
  return null;
}
function linkEnOf(id) {
  for (const e of world.entries) if (e && e.id === id) return e;
  return null;
}
/* 所有「两边都还在」的连线：一次遍历 world.entries 就够（被软删的卡不在 world.entries 里） */
function linkPairs() {
  const out = [], seen = Object.create(null);
  for (const e of world.entries) {
    const ls = e && e.links;
    if (!ls || !ls.length) continue;
    for (const id of ls) {
      if (!id || id === e.id) continue;
      if (!linkEnOf(id)) continue;               // 另一端已经进回收站 / 被删了，就不画
      const k = linkKey(e.id, id);
      if (seen[k]) continue;
      seen[k] = 1;
      out.push([e.id, id]);
    }
  }
  return out;
}
function linkCountOf(en) { return en && en.links ? en.links.length : 0; }

/* 把 links 洗一遍：去空、去自己、去重、截到 LINK_MAX */
function linkNorm(list, selfId) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const id of list) {
    if (!id || typeof id !== 'string' || id === selfId) continue;
    if (out.indexOf(id) >= 0) continue;
    out.push(id);
    if (out.length >= LINK_MAX) break;
  }
  return out;
}

/* 建立一条连线（双向对称）。返回 'ok' / 'self' / 'dup' / 'max' / 'missing' */
function brainLinkAdd(a, b) {
  if (!a || !b || a === b) return 'self';
  const ra = linkRecOf(a), rb = linkRecOf(b);
  if (!ra || !rb) return 'missing';
  const la = linkNorm(ra.links, a), lb = linkNorm(rb.links, b);
  if (la.indexOf(b) >= 0) return 'dup';
  if (la.length >= LINK_MAX || lb.length >= LINK_MAX) return 'max';
  ra.links = la.concat([b]);
  rb.links = lb.concat([a]);
  /* en 是 attachEntry 造出来的对象，不跟着 rec 走，得自己同步一遍渲染用的那两份 */
  const ea = linkEnOf(a), eb = linkEnOf(b);
  if (ea) ea.links = ra.links.slice();
  if (eb) eb.links = rb.links.slice();
  linkPersist(ra, rb);
  return 'ok';
}

function brainLinkDel(a, b) {
  const ra = linkRecOf(a), rb = linkRecOf(b);
  if (!ra && !rb) return false;
  if (ra) ra.links = linkNorm(ra.links, a).filter(id => id !== b);
  if (rb) rb.links = linkNorm(rb.links, b).filter(id => id !== a);
  const ea = linkEnOf(a), eb = linkEnOf(b);
  if (ea) ea.links = (ra && ra.links ? ra.links : linkNorm(ea.links, a)).slice();
  if (eb) eb.links = (rb && rb.links ? rb.links : linkNorm(eb.links, b)).slice();
  linkPersist(ra, rb);
  return true;
}

function brainLinkToggle(a, b) {
  const ea = linkEnOf(a);
  if (ea && linkNorm(ea.links, a).indexOf(b) >= 0) { brainLinkDel(a, b); return 'off'; }
  return brainLinkAdd(a, b);
}

/* 存：浏览器侧走 persistEntries()，磁盘侧只重推这两条（diskPush 自己会 guard DISK.on） */
function linkPersist(ra, rb) {
  try { persistEntries(); } catch (e) {}
  if (typeof diskPush !== 'function' || !DISK || !DISK.on) return;
  for (const rec of [ra, rb]) if (rec) { try { diskPush(rec); } catch (e) {} }
}

/* ---------------- 详情面板里的连线 chip ---------------- */

function brainLinkChips(en) {
  if (!en) return '';
  const ls = linkNorm(en.links, en.id);
  const parts = [];
  for (const id of ls) {
    const o = linkEnOf(id) || linkRecOf(id);
    const t = o ? (o.title || '（无标题）') : '（已删除）';
    const cut = t.length > 14 ? t.slice(0, 13) + '…' : t;
    const hue = o && o.at ? hueOf(new Date(o.at).getFullYear()) : 210;
    parts.push('<b class="d-chip d-lk" data-link="' + hudEsc(id) + '" title="点一下跳到这张卡：' + hudEsc(t) +
      '" style="color:' + hsl(hue, 80, 78) + '">' + hudEsc(cut) +
      '<i class="d-lk-x" data-unlink="' + hudEsc(id) + '" title="断开这条线">×</i></b>');
  }
  if (!ls.length) parts.push('<span class="d-lk-none">还没有连线</span>');
  parts.push('<b class="d-chip d-lk-new" data-linknew="1" title="点一下，再去点另一张卡">+ 连一条线</b>');
  return parts.join('');
}

function brainLinkPaint() {
  const box = $('d-links');
  if (!box) return;
  if (!state.entry) { box.hidden = true; box.classList.remove('on'); box.innerHTML = ''; return; }
  box.hidden = false;
  box.classList.add('on');         // style.css 里 .d-links 默认 display:none，只清 hidden 是看不见的
  box.innerHTML = brainLinkChips(state.entry);
}

/* ---------------- 连线模式（点一张卡 → 再点另一张卡） ---------------- */

function brainLinkBar() {
  const bar = $('linkbar');
  if (!bar) return;
  bar.hidden = !linkMode.on;
  const t = $('linkbar-txt');
  if (t) {
    const src = linkEnOf(linkMode.from);
    t.textContent = linkMode.on
      ? ('从「' + ((src && src.title) || '这张卡') + '」出发：点另一张卡连线 · 点空白或 Esc 取消')
      : '';
  }
}

/* 顶栏 ⛓ 的高亮：连线模式开着就点亮 */
function brainLinkSync() {
  const b = $('linkbtn');
  if (!b || !b.classList) return;
  if (linkMode.on) b.classList.add('on'); else b.classList.remove('on');
}

/* L 键 / 顶栏 ⛓：没有起点就直接进连线模式（下一次点的卡就是起点） */
function brainLinkToggleMode() {
  if (linkMode.on) {
    brainLinkCancel();
    toast('已退出连线模式');
    return false;
  }
  linkMode.on = true;
  linkMode.from = null;
  brainLinkBar();
  brainLinkSync();
  toast('连线模式：点一张卡作为起点，再点另一张连起来 · Esc 或 L 退出');
  return true;
}

function brainLinkStart(en) {
  if (!en) return false;
  linkMode.on = true;
  linkMode.from = en.id;
  brainLinkBar();
  brainLinkSync();
  if (typeof hideDetail === 'function') hideDetail();
  toast('连线模式：点另一张卡，就把这两张连起来');
  return true;
}

function brainLinkCancel() {
  if (!linkMode.on) return false;
  linkMode.on = false;
  linkMode.from = null;
  brainLinkBar();
  brainLinkSync();
  return true;
}

/* 连线模式下点到某张卡 */
function brainLinkPick(en) {
  if (!linkMode.on || !en) return 'none';
  if (!linkMode.from) {           // 从顶栏/快捷键进来时还没有起点：这张就是起点
    linkMode.from = en.id;
    brainLinkBar();
    toast('起点：「' + (en.title || '这张卡') + '」· 再点另一张卡连起来');
    return 'from';
  }
  const from = linkMode.from;
  const r = brainLinkAdd(from, en.id);
  if (r === 'ok') toast('已连线：' + ((linkEnOf(from) && linkEnOf(from).title) || '') + ' ↔ ' + (en.title || ''));
  else if (r === 'dup') toast('这两张卡已经连着了');
  else if (r === 'max') toast('一张卡最多连 ' + LINK_MAX + ' 条线');
  else toast('没能连上');
  brainLinkCancel();
  brainLinkPaint();
  return r;
}

/* ---------------- 连线模式的可见反馈 ---------------- */
/* 由 11-cards.js 的 drawCard 在画完边框后调用（运行期调用，不受脚本顺序影响）：
   起点卡 = 呼吸金环 + 左下角 ⛓ 角标；鼠标停住的候选卡 = 青色虚线框。 */
function linkAura(en, w, h, a) {
  if (!en || !linkMode.on) return;
  const now = performance.now();
  const isFrom = linkMode.from === en.id;
  const hv = state.hover && state.hover.kind === 'entry' ? state.hover.ref : null;
  const cand = !isFrom && !!linkMode.from && hv && (hv === en || hv.id === en.id);
  if (!isFrom && !cand) return;
  const t = 0.5 + 0.5 * Math.sin(now * 0.0022);
  const pad = isFrom ? 3 + 3 * t : 2;
  const hue = isFrom ? 42 : 190;
  const al = clamp((isFrom ? 0.55 + 0.42 * t : 0.5 + 0.3 * t) * Math.max(a, 0.4), 0.08, 1);
  ctx.save();
  ctx.lineWidth = isFrom ? 2.2 : 1.3;
  if (!isFrom) ctx.setLineDash([4, 4]);
  ctx.strokeStyle = hsl(hue, 100, isFrom ? 74 + 14 * t : 78, al);
  ctx.shadowColor = hsl(hue, 100, 68, 0.85);
  ctx.shadowBlur = drawShadowOn() ? (isFrom ? 10 + 9 * t : 6) : 0;
  ctx.beginPath();
  ctx.rect(-w / 2 - pad, -h / 2 - pad, w + pad * 2, h + pad * 2);
  ctx.stroke();
  ctx.restore();

  /* 起点角标：一个暖金色的 ⛓，和"选中白框"区分开 */
  if (isFrom && w > 34 && h > 24) {
    const bx = -w / 2 + 9, by = h / 2 - 9, br = 6.6;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, TAU);
    ctx.fillStyle = 'rgba(255, 200, 96, .96)';
    ctx.fill();
    ctx.fillStyle = 'rgba(12, 16, 28, .95)';
    ctx.font = '600 9px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⛓', bx, by + 0.5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
}

/* ---------------- 纵深视图：光丝 ---------------- */
/* node[id] = { tr, p }，由 12-depth.js 的碎片循环填好、排序后调用 */
function drawBrainLinks(node) {
  if (!node) return;
  const pairs = linkPairs();
  const now = performance.now();
  const focus = state.entry ? state.entry.id : null;
  const hov = state.hover && state.hover.kind === 'entry' && state.hover.ref ? state.hover.ref.id : null;

  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (let i = 0; i < pairs.length; i++) {
    const [a, b] = pairs[i];
    const na = node[a], nb = node[b];
    if (!na || !nb) continue;                          // 有一端不在这一帧的可见范围里
    const p1 = na.p, p2 = nb.p;
    if (!p1 || !p2) continue;
    const zMin = Math.min(p1.z, p2.z);
    const fa = fogAlpha(zMin);
    if (fa <= 0.02) continue;                          // 太远了，光丝自己化掉
    const hot = (a === focus || b === focus || a === hov || b === hov) ? 1 : 0;
    const ea = linkEnOf(a), eb = linkEnOf(b);
    const hue = hueOf(((ea && ea.at) || (eb && eb.at) || Date.now()));
    const pulse = 0.82 + 0.18 * Math.sin(now * 0.0016 + i * 1.7);
    const al = clamp((0.16 + 0.30 * fa) * pulse * (hot ? 1.85 : 1), 0.03, 0.72);

    /* 控制点：中点朝两侧法线推开一点，让成片的线走成弧，别糊成一根绳 */
    const mx = (p1.x + p2.x) * 0.5, my = (p1.y + p2.y) * 0.5;
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const bend = clamp(len * 0.16, 10, 90) * ((i % 2) ? 1 : -1);
    const cx = mx + (-dy / len) * bend, cy = my + (dx / len) * bend;

    /* 两遍：外圈晕 + 内圈芯，才有"光丝"而不是"铅笔线" */
    const w = clamp(0.8 + Math.min(p1.f, p2.f) * 0.22, 0.7, 2.4);

    ctx.strokeStyle = hsl(hue, 88, 70, al * 0.42);
    ctx.lineWidth = w * 3.4;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.quadraticCurveTo(cx, cy, p2.x, p2.y);
    ctx.stroke();

    ctx.strokeStyle = hsl(hue, 96, 84, al);
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.quadraticCurveTo(cx, cy, p2.x, p2.y);
    ctx.stroke();

    /* 两端的小光点：表示"这条线拴在这两张卡上" */
    const dot = clamp(w * 1.5, 1, 3.2);
    ctx.fillStyle = hsl(hue, 96, 88, al * 1.15);
    for (const p of [p1, p2]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, dot, 0, TAU);
      ctx.fill();
    }
  }
  /* 连线模式：从起点卡拉一条虚线皮筋到鼠标（松手点中的那张卡才是终点） */
  if (linkMode.on && linkMode.from) {
    const nf = node[linkMode.from];
    if (nf && nf.p) {
      const t = 0.5 + 0.5 * Math.sin(now * 0.003);
      const px = typeof pointer === 'object' && pointer ? pointer.x : nf.p.x;
      const py = typeof pointer === 'object' && pointer ? pointer.y : nf.p.y;
      ctx.save();
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = hsl(42, 100, 70 + 12 * t, 0.85);
      ctx.shadowColor = hsl(42, 100, 62, 0.9);
      ctx.shadowBlur = drawShadowOn() ? 8 : 0;
      ctx.beginPath();
      ctx.moveTo(nf.p.x, nf.p.y);
      ctx.quadraticCurveTo((nf.p.x + px) / 2, (nf.p.y + py) / 2 - 26, px, py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(px, py, 3 + t * 1.8, 0, TAU);
      ctx.fillStyle = hsl(42, 100, 74, 0.95);
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
}


/* ---------------- 接线：详情面板的两类 chip + 连线浮条 ---------------- */
(function wireBrainLink() {
  const box = $('d-links');
  if (box && box.addEventListener) {
    box.addEventListener('click', ev => {
      const t = ev.target;
      if (!t || !t.closest) return;
      const off = t.closest('[data-unlink]');
      if (off) {
        const id = off.getAttribute('data-unlink');
        const en = state.entry;
        if (en && id) { brainLinkDel(en.id, id); brainLinkPaint(); toast('已断开这条线'); }
        return;
      }
      const go = t.closest('[data-link]');
      if (go) {
        const id = go.getAttribute('data-link');
        const en = linkEnOf(id) || linkRecOf(id);
        if (en && typeof openEntry === 'function') openEntry(en);
        return;
      }
      const neu = t.closest('[data-linknew]');
      if (neu && state.entry) brainLinkStart(state.entry);
    });
  }
  const cancel = $('linkbar-cancel');
  if (cancel && cancel.addEventListener) cancel.addEventListener('click', () => brainLinkCancel());
  const btn = $('linkbtn');
  if (btn && btn.addEventListener) {
    btn.addEventListener('click', (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      brainLinkToggleMode();
    });
  }
  brainLinkSync();
})();
