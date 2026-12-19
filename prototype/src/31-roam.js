/* == 31-roam.js == 随机漫游：随便翻翻（原 app.js:4345 之后新增）
   职责：随机挑一条记忆打开（跨年跨月，避免原地打转），底部浮条显示第几条；空格暂停 / → 下一条 / Esc 退出，`O` 开合
   依赖：01-core.js（spaceActiveId、pad2）、02-store.js（liveEntries）、14-nav.js（openEntry）、15-hud.js（$）、16-settings.js（toast）
   ========================================================================== */
const ROAM_DWELL_DEF = 15000;   /* 每条停多久（毫秒）：设置里可调，默认 15 秒 */
const ROAM_DWELL_MIN = 4000;
const ROAM_DWELL_MAX = 60000;
const ROAM_DWELL = ROAM_DWELL_DEF;
/* 停留时长读回来：localStorage 里是毫秒；越界就退回默认 */
function roamDwellGet() {
  let v = NaN;
  try { v = +localStorage.getItem('mem.roamDwell'); } catch (e) { v = NaN; }
  if (!(v >= ROAM_DWELL_MIN && v <= ROAM_DWELL_MAX)) v = ROAM_DWELL_DEF;
  return v;
}
function roamDwellSet(ms) {
  const v = clamp(Math.round(+ms || 0), ROAM_DWELL_MIN, ROAM_DWELL_MAX);
  try { localStorage.setItem('mem.roamDwell', String(v)); } catch (e) { /* 存不了就只在本页生效 */ }
  roam.dwell = v;
  return v;
}
const ROAM_DECAY = 1.7;         /* 抽过 n 次，权重掉到 (1+n)^-1.7 */
const roam = {
  on: false,
  paused: false,
  timer: null,
  cur: null,                    /* 当前正在看的那条 id（避免连着抽到同一条） */
  n: 0,                         /* 已经漫游了几条 */
  dwell: ROAM_DWELL_DEF,        /* 每次开工前用 roamDwellGet() 刷新 */
};

/* ---- 抽签记录：谁被抽到过几次 ----
   纯随机会反复抽中同一批卡片（用户反馈「有的老是出现、有的永远轮不到」）。
   这里按 id 记次数：没抽过的优先抽，保证每张都能轮到一次；都抽过之后按
   权重 (1+次数)^-1.7 递减 —— 越常出现，下次越难被抽中。次数按记忆空间分开存。 */
let roamSeen = new Map();
let roamSeenSpace = spaceActiveId;
function roamSeenKey() { return 'mem.roamSeen.v1.' + spaceActiveId; }
function roamSeenLoad() {
  roamSeen = new Map();
  roamSeenSpace = spaceActiveId;
  try {
    const raw = localStorage.getItem(roamSeenKey());
    const obj = raw ? JSON.parse(raw) : null;
    if (obj && typeof obj === 'object') {
      Object.keys(obj).forEach(k => { const n = +obj[k]; if (n > 0) roamSeen.set(k, n); });
    }
  } catch (e) { roamSeen = new Map(); }
  return roamSeen;
}
function roamSeenSave() {
  try {
    const obj = {};
    roamSeen.forEach((v, k) => { if (v > 0) obj[k] = v; });
    localStorage.setItem(roamSeenKey(), JSON.stringify(obj));
  } catch (e) {}
}
/* 切了记忆空间就换一张表，否则会拿上一个空间的历史去压新卡片 */
function roamSeenEnsure() {
  if (roamSeenSpace !== spaceActiveId) roamSeenLoad();
  return roamSeen;
}
function roamSeenGet() { roamSeenEnsure(); return roamSeen; }
function roamSeenCount(id) { roamSeenEnsure(); return roamSeen.get(id) || 0; }
function roamSeenReset() { roamSeen = new Map(); roamSeenSpace = spaceActiveId; roamSeenSave(); return roamSeen; }
function roamMark(id) {
  if (!id) return 0;
  roamSeenEnsure();
  const n = (roamSeen.get(id) || 0) + 1;
  roamSeen.set(id, n);
  roamSeenSave();
  return n;
}
/* 权重：没见过 = 1，见过 n 次 = (1+n)^-1.7（1 次 0.31 / 2 次 0.15 / 5 次 0.056） */
function roamWeight(n) {
  if (!(n > 0)) return 1;
  return 1 / Math.pow(1 + n, ROAM_DECAY);
}
/* 这一轮还没抽过的那些（有就优先抽它们） */
function roamFresh(pool) {
  const fresh = pool.filter(r => !(roamSeenCount(r.id) > 0));
  return fresh.length ? fresh : null;
}
function roamWeighted(pool) {
  let total = 0;
  const ws = pool.map(r => { const w = roamWeight(roamSeenCount(r.id)); total += w; return w; });
  if (!(total > 0)) return pool[Math.floor(Math.random() * pool.length)];
  let x = Math.random() * total;
  for (let i = 0; i < pool.length; i++) { x -= ws[i]; if (x <= 0) return pool[i]; }
  return pool[pool.length - 1];
}
/* 已经删掉的条目从表里剔掉，免得表越存越大 */
function roamPrune() {
  roamSeenEnsure();
  const alive = new Set(userEntries.map(r => r && r.id));
  let changed = false;
  Array.from(roamSeen.keys()).forEach(k => { if (!alive.has(k)) { roamSeen.delete(k); changed = true; } });
  if (changed) roamSeenSave();
  return changed;
}
function roamCoverage() {
  const all = liveEntries();
  let seen = 0;
  all.forEach(r => { if (roamSeenCount(r.id) > 0) seen++; });
  return { seen: seen, total: all.length };
}
roamSeenLoad();

function roamPool(excludeId) {
  const pool = liveEntries();
  if (pool.length <= 1) return pool;
  const cut = pool.filter(r => r.id !== excludeId);
  return cut.length ? cut : pool;
}

/* 选一条：先从「这一轮还没抽过的」里等概率抽；全都抽过了再按权重抽。
   不再走「先抽月份再抽条目」—— 那套只是掩盖了纯随机的重复，没解决轮不到的问题。 */
function roamPick() {
  const pool = roamPool(roam.cur);
  if (!pool.length) return null;
  const fresh = roamFresh(pool);
  if (fresh) return fresh[Math.floor(Math.random() * fresh.length)];
  return roamWeighted(pool);
}

function roamInfo() {
  const box = $('roam');
  const t = $('rm-info');
  if (!box || !t) return;
  box.hidden = !roam.on;
  box.classList.toggle('paused', !!roam.paused);
  if (!roam.on) { t.textContent = ''; return; }
  const en = roam.cur ? world.entries.find(x => x.id === roam.cur) : null;
  const where = en ? (en.y + '.' + pad2(en.m) + '.' + pad2(en.d)) : '';
  const cov = roamCoverage();
  t.textContent = (roam.paused ? '⏸ 已暂停 · ' : '🎲 随机漫游 · ') +
    '第 ' + roam.n + ' 条' + (cov.total ? ' · 已看过 ' + cov.seen + '/' + cov.total : '') +
    (where ? ' · ' + where : '') +
    (roam.paused ? ' · 空格继续' : ' · 空格暂停');
}

function roamClearTimer() {
  if (roam.timer) { clearTimeout(roam.timer); roam.timer = null; }
}

function roamStep(immediate) {
  if (!roam.on) return false;
  const pick = roamPick();
  if (!pick) { toast('还没有记忆可以漫游：先记一笔'); roamStop(); return false; }
  roamClearTimer();
  roam.cur = pick.id;
  roam.n += 1;
  roamMark(pick.id);
  const en = world.entries.find(x => x.id === pick.id);
  if (en) openEntry(en);
  roamInfo();
  if (!roam.paused) {
    roam.timer = setTimeout(() => { if (roam.on && !roam.paused) roamStep(); }, roam.dwell);
  }
  return true;
}

function roamStart() {
  if (roam.on) return true;
  roam.on = true;
  roam.paused = false;
  roam.dwell = roamDwellGet();
  roam.n = 0;
  roam.cur = null;
  roamSeenEnsure();
  roamPrune();
  roamInfo();
  const ok = roamStep(true);
  if (ok) toast('随机漫游：空格暂停 · → 下一条 · Esc 退出');
  return ok;
}

function roamStop(quiet) {
  if (!roam.on) return false;
  roam.on = false;
  roam.paused = false;
  roamClearTimer();
  roamInfo();
  if (!quiet) toast('随机漫游已结束');
  return true;
}

function roamToggle() {
  return roam.on ? roamStop() : roamStart();
}

function roamPause(on) {
  if (!roam.on) return false;
  roam.paused = typeof on === 'boolean' ? on : !roam.paused;
  roamClearTimer();
  roamInfo();
  if (!roam.paused) {
    roam.timer = setTimeout(() => { if (roam.on && !roam.paused) roamStep(); }, roam.dwell);
  }
  return roam.paused;
}

/* ---------------- 接线 ---------------- */
(function wireRoam() {
  const box = $('roam');
  const pause = $('rm-pause');
  const next = $('rm-next');
  const close = $('rm-close');
  if (pause && pause.addEventListener) {
    pause.addEventListener('click', () => {
      const p = roamPause();
      toast(p ? '漫游已暂停（空格继续）' : '继续漫游');
    });
  }
  if (next && next.addEventListener) next.addEventListener('click', () => { roamPause(false); roamStep(); });
  const stop = $('rm-stop');
  if (stop && stop.addEventListener) stop.addEventListener('click', () => roamStop());
  if (close && close.addEventListener) close.addEventListener('click', () => roamStop());
  if (box) box.hidden = true;

  /* 设置里的「停留」滑杆：滑动即生效，正在漫游的话下一轮就用新时长 */
  const dw = $('roam-dwell');
  const dwl = $('roam-dwell-v');
  if (dw && dw.addEventListener) {
    const init = roamDwellGet();
    dw.value = String(Math.round(init / 1000));
    if (dwl) dwl.textContent = Math.round(init / 1000) + 's';
    const apply = () => {
      const sec = clamp(+dw.value || 15, ROAM_DWELL_MIN / 1000, ROAM_DWELL_MAX / 1000);
      const ms = roamDwellSet(sec * 1000);
      if (dwl) dwl.textContent = Math.round(ms / 1000) + 's';
      roam.dwell = ms;
      if (roam.on && !roam.paused) {
        roamClearTimer();
        roam.timer = setTimeout(() => { if (roam.on && !roam.paused) roamStep(); }, ms);
      }
    };
    dw.addEventListener('input', apply);
    dw.addEventListener('change', apply);
  }

  /* capture 抢在 13-input 的快捷键之前：漫游开着时 空格/→/Esc 归漫游管，别的键照旧 */
  window.addEventListener('keydown', ev => {
    const tgt = ev.target;
    const typing = !!(tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable));
    if (typing) return;
    if (ev.key === 'o' || ev.key === 'O') {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      roamToggle();
      ev.preventDefault();
      return;
    }
    if (!roam.on) return;
    /* 全屏看图/看视频时，Esc 关面板、空格播暂停、→ 翻这一条里的其它照片，都归查看模式 */
    if (typeof viewer !== 'undefined' && viewer.open) return;
    if (ev.key === 'Escape') {
      roamStop();
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (ev.key === ' ' || ev.key === 'Spacebar') {
      const p = roamPause();
      toast(p ? '漫游已暂停（空格继续）' : '继续漫游');
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (ev.key === 'ArrowRight') {
      roamPause(false);
      roamStep();
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);
})();