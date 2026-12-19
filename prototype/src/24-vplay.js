/* == 24-vplay.js == 动态卡片：视窗里的视频封面自己播（P3）
   职责：vplayCfg（mem.dynCards）读写 / 挑候选 / 元素池与节拍 / 取当前帧 / 掉帧降级 / 面板接线
   依赖：23；读全局 state / hits / replay / viewer / booting
   ========================================================================== */
/* 为什么要有这一层：
   卡片封面本来是一张静止的海报帧，看不出"这是会动的记忆"。让视窗里的视频卡自己播，
   空间一下子活了；但视频解码是最贵的操作，30 张卡同时播能把任何机器拖死。
   做法是：只挑视窗里"大且近"的 N 段（默认 4）进一个固定大小的元素池，其余继续用海报帧；
   掉帧就自动减半档位，并告诉用户改哪个滑杆。 */
const VPLAY_KEY = 'mem.dynCards';
const VPLAY_RANGE = { max: [2, 64], loopSec: [3, 30], holdSec: [2, 30] };
/* relong：长片（时长 > loopSec）也整段循环重播。默认关——一段 3 分钟的片子一直重来很吵 */
const VPLAY_DEFAULT = { on: true, max: 4, near: true, loopSec: 12, holdSec: 8, relong: false };
const VPLAY_POOL_CAP = 24;                 // 元素池上限：max 调到 64 也不会真开 64 个 <video>
const VPLAY_TICK_MS = 350;                 // 挑选节拍（不必每帧）

const vplayCfg = Object.assign({}, VPLAY_DEFAULT);
const vplay = { slots: [], ema: 16, slow: 0, cutAt: 0, at: 0, plan: [], note: '' };

function vplayLoad() {
  let raw = null;
  try { raw = localStorage.getItem(VPLAY_KEY); } catch (e) { raw = null; }
  if (!raw) return Object.assign({}, VPLAY_DEFAULT);
  try {
    const o = JSON.parse(raw) || {};
    const out = Object.assign({}, VPLAY_DEFAULT);
    Object.keys(VPLAY_RANGE).forEach(k => {
      const v = Number(o[k]);
      if (isFinite(v)) out[k] = Math.round(clamp(v, VPLAY_RANGE[k][0], VPLAY_RANGE[k][1]));
    });
    if (typeof o.on === 'boolean') out.on = o.on;
    if (typeof o.near === 'boolean') out.near = o.near;
    if (typeof o.relong === 'boolean') out.relong = o.relong;
    return out;
  } catch (e) { return Object.assign({}, VPLAY_DEFAULT); }
}
function vplaySave() {
  try { localStorage.setItem(VPLAY_KEY, JSON.stringify(vplayCfg)); } catch (e) { /* 隐私模式写不进去就算了 */ }
}
/* 元素池的真实条数：想开到 64 段，也只准备 24 个 <video>，轮着用 */
function vplayPoolSize() { return Math.min(vplayCfg.max * 2, VPLAY_POOL_CAP); }

function vplaySyncLabels() {
  const put = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
  const val = (id, v) => { const el = $(id); if (el) el.value = v; };
  const ck = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
  val('vp-max', vplayCfg.max);   put('vp-max-v', vplayCfg.max + ' 段');
  val('vp-loop', vplayCfg.loopSec); put('vp-loop-v', vplayCfg.loopSec + 's');
  val('vp-hold', vplayCfg.holdSec); put('vp-hold-v', vplayCfg.holdSec + 's');
  ck('vp-on', vplayCfg.on);
  ck('vp-near', vplayCfg.near);
  ck('vp-relong', vplayCfg.relong);
  const note = $('vp-note');
  if (note) {
    note.textContent = vplayCfg.on
      ? (vplayCfg.relong ? '长片也整段循环（' + vplayCfg.max + ' 段同时解码）。' : '') + (vplayCfg.max > 8
        ? '同时播 ' + vplayCfg.max + ' 段很吃显卡（元素池只有 ' + vplayPoolSize() + ' 个播放器）；掉帧会自动减半，也可以自己往下调'
        : '正在播的那 ' + vplayCfg.max + ' 段会占解码器；元素池 ' + vplayPoolSize() + ' 个，来回轮着用')
      : '关掉了：所有视频卡只显示海报帧（点开卡片照样能播）';
  }
  return vplayCfg;
}
/* 改一项：夹紧 → 存档 → 标签 → 立刻重挑（不等下一拍） */
function vplaySet(key, val) {
  if (key === 'on' || key === 'near' || key === 'relong') {
    vplayCfg[key] = !!val;
  } else if (key in VPLAY_RANGE) {
    const r = VPLAY_RANGE[key];
    vplayCfg[key] = Math.round(clamp(Number(val), r[0], r[1]));
  } else {
    return null;
  }
  vplaySave();
  vplaySyncLabels();
  if (!vplayCfg.on) { vplayStopAll(); vplay.plan = []; return vplayCfg; }
  vplay.at = 0;                            // 让 vplayTick 认为"过点了"，立刻重挑
  return vplayCfg;
}

/* ---- 候选：谁该播 ----
   只看这一帧真的画到屏幕上的卡片（drawCard 会把它们塞进 hits），并且带视频。
   nearZ 之内才播：远处的卡本来就糊着、只有几十个像素，给它开解码器纯属浪费。 */
/* 卡宽不到这个数就别给它开解码器：一屏十几段视频在播时，真正吃掉帧的是每帧十几张
   视频帧合成上屏；拉远之后卡只剩四五十像素，动态根本看不出来，给海报帧就够了。
   迟滞 VPLAY_KEEP_W：已经在播的那段要缩到更窄才停，否则在临界点上反复开关解码器。 */
const VPLAY_MIN_W = 130, VPLAY_KEEP_W = 100;
function vplayCandidates() {
  const out = [];
  const nearZ = vplayCfg.near ? (state.blurCfg && state.blurCfg.on ? state.blurCfg.start : 1600) : 0;
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (!h || h.kind !== 'entry' || !h.ref) continue;
    const en = h.ref;
    if (!en.video || !en.video.mid) continue;
    if (nearZ && h.z > nearZ) continue;
    /* 尺寸门槛：已经在播的（vplay.plan 里）允许多缩一点，没在播的要够大才开 */
    const w = h.w || 0;
    const playing = vplay.plan.some(p => p && p.en === en);
    if (w && w < (playing ? VPLAY_KEEP_W : VPLAY_MIN_W)) continue;
    out.push({ en: en, z: h.z || 0, area: h.area || h.r * h.r });
  }
  return out;
}
/* 纯挑选（好测）：面积大 / 距离近的优先，取前 max 个 */
function vplayPlan(list, max, nearZ) {
  const keep = [];
  (list || []).forEach(c => {
    if (!c || !c.en || !c.en.video) return;
    if (nearZ && (c.z || 0) > nearZ) return;
    keep.push(c);
  });
  keep.sort((a, b) =>
    (b.area || 0) / (1 + (b.z || 0) / 1600) - (a.area || 0) / (1 + (a.z || 0) / 1600));
  return keep.slice(0, Math.max(0, max | 0));
}
/* 短片（≤ 循环阈值）无缝绕回去；长片只给前 holdSec 秒，播到那儿停住 */
/* 短片一定循环；开了「长片播完自动重播」之后，长片也整段循环（否则走 holdSec 停在那一帧） */
function vplayLoopOf(dur) { return !(dur > vplayCfg.loopSec) || !!vplayCfg.relong; }

/* ---- 播放器元素池 ---- */
function vplayNew() {
  if (typeof document.createElement !== 'function') return null;
  const el = document.createElement('video');
  el.muted = true;
  el.setAttribute('playsinline', '');
  el.setAttribute('preload', 'auto');
  el.controls = false;
  const s = { el: el, mid: '', en: null, usedAt: 0, held: false };
  vplay.slots.push(s);
  return s;
}
/* 上片：优先用已经缓存的 blob: 地址；没有就查一次库，查到再接上（失败就留海报帧） */
function vplayBind(s, mid, en) {
  if (s.mid === mid) { s.en = en; return true; }
  const meta = en.video || {};
  s.mid = mid; s.en = en; s.held = false;
  const cached = urlCache.get(mid + ':orig');
  const apply = url => {
    if (!url || s.mid !== mid) return false;
    try {
      s.el.src = url;
      s.el.loop = vplayLoopOf(meta.dur);
      s.el.muted = true;
      if (s.el.load) s.el.load();
      return true;
    } catch (e) { return false; }
  };
  if (cached) { apply(cached); return true; }
  if (typeof storeGetMedia === 'function') {
    storeGetMedia(mid).then(m => {
      if (!m || !m.blob) return;
      try {
        const u = URL.createObjectURL(m.blob);
        urlCache.set(mid + ':orig', u);
        apply(u);
        vplay.at = 0;
      } catch (e) { /* 造不出地址就继续用海报帧 */ }
    }).catch(() => { /* 同上 */ });
  }
  return false;
}
function vplayPauseSlot(s) {
  try { if (s.el.pause) s.el.pause(); } catch (e) { /* 忽略 */ }
  s.held = false;
  s.mid = '';
  s.en = null;
  s.usedAt = 0;
}
function vplayStopAll() {
  vplay.slots.forEach(vplayPauseSlot);
  return vplay.slots.length;
}
/* 这段此刻能直接画吗：有画面、在播、元素确实绑在这条内容上 */
function vplayFrameOf(en) {
  const meta = en && en.video;
  if (!meta || !meta.mid) return null;
  for (let i = 0; i < vplay.slots.length; i++) {
    const s = vplay.slots[i];
    if (s.mid !== meta.mid || s.en !== en) continue;
    const el = s.el;
    if (!el || el.paused || s.held) return null;
    if ((el.readyState | 0) < 2) return null;          // 还没解出第一帧
    if (!el.videoWidth || !el.videoHeight) return null;
    return el;
  }
  return null;
}
/* 把一段 <video> 按"铺满 + 居中裁掉多余"画进卡片（和 drawCover 一个意思，但源是视频帧） */
function vplayCover(g, el, x, y, w, h) {
  const vw = el.videoWidth | 0, vh = el.videoHeight | 0;
  if (!vw || !vh) return false;
  const k = Math.max(w / vw, h / vh);
  const dw = vw * k, dh = vh * k;
  g.drawImage(el, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  return true;
}

/* ---- 节拍：每隔 VPLAY_TICK_MS 重新决定谁播 ---- */
function vplayBlocked() {
  if (!vplayCfg.on) return 'off';
  if (typeof document !== 'undefined' && document.hidden) return 'hidden';
  if (typeof booting !== 'undefined' && booting) return 'boot';
  if (state.multi && state.multi.on) return 'multi';
  if (typeof replay !== 'undefined' && replay && replay.on) return 'replay';
  if (typeof viewer !== 'undefined' && viewer && viewer.open) return 'viewer';
  return '';
}
function vplayTick(now) {
  const t = now || (typeof performance !== 'undefined' ? performance.now() : Date.now());
  if (t - vplay.at < VPLAY_TICK_MS) return vplay.plan;
  vplay.at = t;
  if (vplayBlocked()) { if (vplay.slots.some(s => s.mid)) vplayStopAll(); vplay.plan = []; return vplay.plan; }
  const plan = vplayPlan(vplayCandidates(), vplayCfg.max,
    vplayCfg.near ? (state.blurCfg && state.blurCfg.on ? state.blurCfg.start : 1600) : 0);
  vplay.plan = plan;
  const want = new Map();
  plan.forEach(c => want.set(c.en.video.mid, c.en));
  /* 1. 不在这份计划里的先停（腾出解码器给新来的） */
  vplay.slots.forEach(s => { if (s.mid && !want.has(s.mid)) vplayPauseSlot(s); });
  /* 2. 该播的接上；池满了就罢了（绝不超过 poolSize 个 <video>） */
  want.forEach((en, mid) => {
    let s = vplay.slots.find(x => x.mid === mid);
    if (!s) {
      s = vplay.slots.find(x => !x.mid);
      if (!s) {
        if (vplay.slots.length >= vplayPoolSize()) return;
        s = vplayNew();
        if (!s) return;
      }
      vplayBind(s, mid, en);
    }
    s.en = en;
    s.usedAt = t;
    const el = s.el;
    if (!el || !el.play) return;
    const dur = en.video.dur || 0;
    el.loop = vplayLoopOf(dur);
    if (!el.loop && (el.currentTime || 0) >= vplayCfg.holdSec) { s.held = true; try { el.pause(); } catch (e) { /* 忽略 */ } return; }
    if (el.paused) { try { const p = el.play(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* 自动播放被挡：留海报帧 */ } }
  });
  return plan;
}
/* 掉帧就自动减半：连续 2 秒平均帧时 > 22ms，把"同时播放"砍一半，并说明原因。
   只降不升、30 秒内不重复，免得在临界点上抖。 */
function vplayWatch(ms) {
  if (!vplayCfg.on || !(ms > 0)) return 0;
  vplay.ema = vplay.ema * 0.9 + ms * 0.1;
  if (vplay.ema <= 22) { vplay.slow = 0; return 0; }
  vplay.slow += ms;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (vplay.slow < 2000 || vplayCfg.max <= 2 || now < vplay.cutAt) return 0;
  vplay.slow = 0;
  vplay.cutAt = now + 30000;
  const from = vplayCfg.max;
  vplaySet('max', Math.max(2, Math.floor(vplayCfg.max / 2)));
  toast('掉帧了：同时播放从 ' + from + ' 段降到 ' + vplayCfg.max + ' 段（画面参数里能调回去）');
  return vplayCfg.max;
}
function vplayActive() {
  return vplay.slots.filter(s => s.mid && s.el && !s.el.paused && !s.held).length;
}

/* ---- 面板接线 ---- */
function vplayWire() {
  const bind = (id, key, isCheck) => {
    const el = $(id);
    if (!el || !el.addEventListener) return;
    el.addEventListener(isCheck ? 'change' : 'input', () => {
      vplaySet(key, isCheck ? el.checked : el.value);
      lastInput = performance.now();
    });
  };
  bind('vp-on', 'on', true);
  bind('vp-near', 'near', true);
  bind('vp-relong', 'relong', true);
  bind('vp-max', 'max', false);
  bind('vp-loop', 'loopSec', false);
  bind('vp-hold', 'holdSec', false);
}
Object.assign(vplayCfg, vplayLoad());
vplayWire();
vplaySyncLabels();