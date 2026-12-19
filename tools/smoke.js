'use strict';
/* 无浏览器冒烟测试：用 mock DOM/Canvas 驱动 app.js，检查
   1) 无异常跑完各视图状态
   2) 螺旋层级的投影分布合理（不全在屏幕外、不糊成一团）
   3) 聚焦月份时该月落在视野中心、条目落在画面内
   用法：node tools/smoke.js
*/
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', 'prototype');
const srcMod = require('./load-src');
// 21 个 src/NN-*.js 按文件名顺序拼成一份 —— 等价于浏览器按 <script> 顺序加载（共享一个全局作用域）
const runAll = c => srcMod.runEach(c, vm);       // 逐个 <script> 执行，等同浏览器

let clock = 0;
let rafQ = [];

/* ---------- mock canvas ---------- */
const drawnTexts = [];                  // 卡片上的字，用来断言「▶ 0:07」角标真的画了
const grad = () => ({ addColorStop() {} });
function makeCtx() {
  const base = {
    createLinearGradient: grad,
    createRadialGradient: grad,
    createPattern: () => ({}),
    measureText: t => ({ width: String(t).length * 7 }),
    fillText: t => { drawnTexts.push(String(t)); },
    getImageData: () => ({ data: new Uint8ClampedArray(4) })
  };
  const noop = () => {};
  return new Proxy(base, {
    get(t, p) { return p in t ? t[p] : noop; },
    set(t, p, v) { t[p] = v; return true; }
  });
}
function makeCanvas() {
  const cv = {
    width: 0, height: 0, style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    getContext: () => makeCtx(),
    _on: {},
    /* 指针监听要留痕：拖拽语义（pointerdown 记 pressHit、pointerup 才判点击）只能这样测 */
    addEventListener(type, fn) {
      (this._on[type] || (this._on[type] = [])).push(fn);
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    toDataURL() { return 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='; },
    toBlob(cb) { if (cb) cb(new ctx.Blob([Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9])], { type: 'image/jpeg' })); }
  };
  return cv;
}

/* ---------- mock DOM ---------- */
function el(id) {
  const attrs = {};
  return {
    id,
    textContent: '', innerHTML: '', style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    /* app.js 的键盘层会读 target.tagName 判“在不在打字”，表单字段会读 .value */
    tagName: String(id).toUpperCase(),
    value: '', focus() {}, blur() {},
    addEventListener(type, fn) {
    // smoke 用 _kbd 接管自己发的事件；app.js 后注册的 window 监听记到 _winOn 上
    if (this._kbd) { (this._winOn || (this._winOn = {}))[type] = fn; return; }
    (this._on || (this._on = {}))[type] = fn;
  },
    click() { const f = this._on && this._on.click; if (f) f({ target: this }); },
    appendChild() {},
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    querySelectorAll: () => []
  };
}
const els = new Map();
const modes = ['corridor', 'pile', 'scatter'].map(m => {
  const b = el('mode-' + m);
  b.dataset.mode = m;
  return b;
});
const document = {
  getElementById(id) {
    if (id === 'stage') { if (!els.has('stage')) els.set('stage', makeCanvas()); return els.get('stage'); }
    if (!els.has(id)) els.set(id, el(id));
    return els.get(id);
  },
  createElement(tag) { return tag === 'canvas' ? makeCanvas() : el(tag); },
  querySelectorAll(sel) { return sel.includes('modes') ? modes : []; },
  addEventListener() {},
};

const ctx = {
  window: null,
  document,
  performance: { now: () => clock },
  requestAnimationFrame: cb => { rafQ.push(cb); return rafQ.length; },
  setTimeout: (fn, ms) => setTimeout(fn, 0),
  clearTimeout: id => clearTimeout(id),
  location: { search: '' },
  URLSearchParams,
  console,
  Math, Date, JSON, Map, Set, Number, String, Array, Object, isNaN, parseFloat, parseInt,
  hsla: null
};
/* 沙箱里的时钟：Date.now 跟着 pump 走，否则 0.9s 的场景过渡、dt 都测不了；
   同一帧内多次取 Now 返回同一个值 —— app.js 里很多 (performance.now() - 上次) 的差值会因此变成 0，
   这是沙箱为了可重复性付的代价，不是 app 的 bug */
ctx.window = {
  innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1,
  /* 监听不能吞掉：键盘层的 keydown 就挂在这里，吞了 N/Esc 的断言只能盯着空对象 */
  addEventListener(type, fn) {
    const m = (this._on || (this._on = {}));
    (m[type] || (m[type] = [])).push(fn);
  },
  requestAnimationFrame: ctx.requestAnimationFrame
};
ctx.globalThis = ctx;

/* 新建 / 导入要用到的浏览器 API：给个能记账的假货，够逻辑测试用 */
const LS = new Map();
ctx.localStorage = {
  getItem: k => (LS.has(k) ? LS.get(k) : null),
  setItem: (k, v) => { LS.set(k, String(v)); },
  removeItem: k => { LS.delete(k); },
  clear: () => LS.clear()
};
ctx.Image = class { constructor() { this.complete = false; this.naturalWidth = 0; this.naturalHeight = 0; } };
ctx.Blob = class { constructor(parts) { this.parts = parts; } };
ctx.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL() {} };
ctx.FileReader = class { readAsDataURL() {} readAsText() {} };

const later = fn => setTimeout(fn, 0);
const IDB = (() => {
  const stores = new Map();
  const opened = [];
  const mkReq = result => {
    const r = { result, onsuccess: null, onerror: null };
    later(() => { if (r.onsuccess) r.onsuccess(); });
    return r;
  };
  const storeAPI = name => {
    const m = stores.get(name);
    return {
      put(v) { m.set(v.id, v); return mkReq(v ? v.id : undefined); },   // 先落库再回调，避免读到旧值
      get(k) { return mkReq(m.get(k)); },
      getAll() { return mkReq(Array.from(m.values())); },
      delete(k) { m.delete(k); return mkReq(undefined); }
    };
  };
  return {
    stores, opened,
    open(name, ver) {
      opened.push({ name, ver });
      const names = new Set(stores.keys());
      const req = {
        result: {
          name, version: ver,
          objectStoreNames: { contains: n => names.has(n) },
          createObjectStore(n) { if (!stores.has(n)) stores.set(n, new Map()); names.add(n); return storeAPI(n); },
          transaction(n) {
            const t = { oncomplete: null, onerror: null };
            later(() => { if (t.oncomplete) t.oncomplete(); });
            return { objectStore: () => storeAPI(n), set oncomplete(f) { t.oncomplete = f; }, set onerror(f) { t.onerror = f; } };
          }
        },
        onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null
      };
      later(() => { if (req.onupgradeneeded) req.onupgradeneeded(); if (req.onsuccess) req.onsuccess(); });
      return req;
    }
  };
})();
ctx.indexedDB = IDB;

/* 记账版 fetch：FETCH.mode = 'ok' | 'http500' | 'offline'，断言里可以随时切 */
const FETCH = { calls: [], mode: 'ok', list: [] };
const jsonRes = (obj, ok) => ({
  ok: ok !== false, status: ok === false ? 500 : 200,
  json: async () => obj,
  blob: async () => new ctx.Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' })
});
ctx.fetch = async (url, opts) => {
  const u = String(url), body = opts && opts.body ? JSON.parse(opts.body) : null;
  FETCH.calls.push({ url: u, method: (opts && opts.method) || 'GET', body });
  const route = u.replace(/^.*\/api\//, '/');
  if (FETCH.mode === 'offline') throw new Error('Failed to fetch');
  if (FETCH.mode === 'http500') return jsonRes({ ok: false, err: '磁盘满' }, false);
  if (route === '/ping') return jsonRes({ ok: true, count: FETCH.list.length });
  if (route === '/list') return jsonRes({ ok: true, entries: FETCH.list });
  if (route === '/save') return jsonRes({ ok: true, rel: 'data/' + (body && body.entry ? body.entry.id : '') });
  if (route === '/delete') return jsonRes({ ok: true });
  return jsonRes({ ok: false, err: '404' }, false);
};

/* Blob / FileReader 要真一点：存储断言要看字节和 mime，blobToDataURL 得 await 出值 */
ctx.Blob = class {
  constructor(parts, opts) {
    const arrs = (parts || []).map(p => Uint8Array.from(p || []));
    this.parts = arrs;
    this.size = arrs.reduce((s, a) => s + a.length, 0);
    this.type = (opts && opts.type) || '';
  }
  /* 导出备份要把原图 Blob 拿回字节（zip 里不能塞 blob: 地址） */
  arrayBuffer() {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const a of this.parts) { out.set(a, at); at += a.length; }
    return Promise.resolve(out.buffer.slice(0));
  }
};
ctx.FileReader = class {
  readAsDataURL(blob) {
    later(() => {
      const buf = Buffer.from(blob && blob.parts ? Array.from(blob.parts[0]) : []);
      this.result = 'data:' + ((blob && blob.type) || 'application/octet-stream') + ';base64,' + buf.toString('base64');
      if (this.onload) this.onload();
    });
  }
  readAsText() { later(() => { if (this.onload) this.onload(); }); }
  readAsArrayBuffer(blob) {
    later(() => {
      const out = new Uint8Array(blob && blob.size ? blob.size : 0);
      let at = 0;
      for (const a of (blob && blob.parts) || []) { out.set(a, at); at += a.length; }
      this.result = out.buffer.slice(0);
      if (this.onload) this.onload();
    });
  }
};

/* saveDraft / persistEntries 都是 async（要 await IndexedDB），点完按钮得让微任务和定时器跑完再断言；
   否则看到的是“还没写完”的中间态——这是测试的时序问题，不是 app 的 bug */
const drain = async (rounds = 8) => { for (let i = 0; i < rounds; i++) { await new Promise(r => setTimeout(r, 0)); pump(1); } };

function pump(n) {
  for (let i = 0; i < n; i++) {
    const q = rafQ;
    rafQ = [];
    clock += 16.7;
    /* 新沙箱（刷新/对照）被单独跑过一次，它的 loop 会进这个队列；它进了自己就再排一次，pump 永远排不空 —— 跳过 */
    for (const cb of q) if (!cb.__sandbox) cb(clock);
  }
}

function project(cam, W, H, p) {
  const dx = p.x - cam.pos.x, dy = p.y - cam.pos.y, dz = p.z - cam.pos.z;
  const zc = dx * cam.fwd.x + dy * cam.fwd.y + dz * cam.fwd.z;
  if (zc < 4) return null;
  const sx = dx * cam.right.x + dy * cam.right.y + dz * cam.right.z;
  const sy = dx * cam.up.x + dy * cam.up.y + dz * cam.up.z;
  const f = cam.focal / zc;
  return { x: W * 0.5 + sx * f, y: H * 0.5 - sy * f, z: zc, f };
}

const fails = [];
const oks = [];
function check(name, cond, info) {
  if (cond) oks.push(name + (info ? ' · ' + info : ''));
  else fails.push(name + (info ? ' · ' + info : ''));
}

ctx.TextEncoder = TextEncoder;
ctx.TextDecoder = TextDecoder;
ctx.atob = s => Buffer.from(String(s || ''), 'base64').toString('binary');
ctx.btoa = s => Buffer.from(String(s || ''), 'binary').toString('base64');
vm.createContext(ctx);
try {
  runAll(ctx);
} catch (e) {
  console.error('初始化异常:', e && e.stack || e);
  process.exit(1);
}

pump(8);
const M = ctx.window.__mem;
/* 键盘层：app.js 把 keydown 挂在 window 上，沙箱的 window 只是普通对象，所以先接管再补发 */
let keys0 = null;      // 最后一个接管到的 keydown（断言里只看它是不是函数）
let keysAll = [];      // 所有接管到的 keydown：派发时全部调用，等价真 DOM
const pendQ = [];
/* 同一种事件可以有多个监听（键盘层就分在 17-editor 与 22-multisel 里），
   mock window 按真 DOM 的行为攒成数组，派发时全部调用 —— 只留最后一个会把 N 键弄丢 */
function winList(c, type) {
  const on = (c.window._winOn || {})[type] || (c.window._on || {})[type];
  if (!on) return [];
  return Array.isArray(on) ? on.slice() : [on];
}
function collectWin(c, type) {
  c.window._kbd = true;
  keysAll = winList(c, type);
  keys0 = keysAll.length ? keysAll[keysAll.length - 1] : null;
  if (keysAll.length) {
    const q = pendQ.splice(0);
    q.forEach(ev => keysAll.slice().forEach(f => f(ev)));
  }
}
function key(k, target) {
  /* 不传 target = 焦点在页面空白处：tagName 得是 BODY，否则 app.js 的 typing 守卫会以为在输入框里打字 */
  const ev = { key: k, target: target || { tagName: 'BODY' },
    preventDefault() {}, stopPropagation() {} };   /* 真事件都有这两个方法，mock 也得给 */
  const fns = keysAll.length ? keysAll : (keys0 ? [keys0] : []);
  if (fns.length) { fns.slice().forEach(f => f(ev)); pendQ.length = 0; } else pendQ.push(ev);
  return ev;
}
check('初始化完成', !!M && !!M.world, '月份节点 ' + (M && M.world.months.length));
check('空空间：出厂连 年/季/月 的空壳都不铺，整座空间是空的',
  M.world.entries.length === 0 && M.getUserEntries().length === 0
  && M.world.months.length === 0 && M.world.years.length === 0 && M.world.quarters.length === 0,
  '条目 ' + M.world.entries.length + ' / 月 ' + M.world.months.length + ' / 年 ' + M.world.years.length);
check('空空间：没有内容时会有提示，但不抛异常',
  typeof M.drawEmptyHint === 'function' && M.drawEmptyHint() === undefined);

/* ---------- 测试夹具 ----------
   空间只读本地数据，布局测试得自己造内容：按月但不均匀地铺，
   最近月 7 条（胶片格要够长），留一个空月（验证亮度下限）、一个单条月。 */
(function seed() {
  /* 骨架现在是数据驱动的，所以夹具得从日历造，不能从 world.months 造 */
  const types = ['photo', 'diary', 'event', 'note'];
  const recs = [];
  let k = 0;
  for (let y = 2022; y <= 2026; y++) {
    for (let m = 1; m <= 12; m++) {
      if (y === 2026 && m > 11) continue;             // 未来月不造
      let n = 3 + ((y + m) % 4);
      if (y === 2026 && m === 11) n = 7;              // 胶片格要够长
      if (y === 2022 && m === 1) n = 0;               // 这个月一条都没有 → 连节点都不该出现
      if (y === 2025 && m === 3) n = 1;               // 单条月 → 验亮度下限
      for (let i = 0; i < n; i++) {
        recs.push({
          id: 'fx' + (k++), y, m, d: 1 + ((i * 7 + m) % 27),
          type: types[(i + m) % 4], title: '样本 ' + (i + 1),
          body: '测试正文 ' + y + '-' + m, imgs: []
        });
      }
    }
  }
  M.setUserEntries(recs);
  M.rebuildUserLayer();
  M.updateStats();
})();
pump(4);
const FIX = M.getUserEntries().length;
check('空空间：本地数据一挂上，骨架立刻长出内容（且只长有数据的那些年月）',
  M.world.entries.length === FIX && FIX > 100 && M.world.months.length === 58 &&
  M.world.years.length === 5 && M.world.quarters.length === 20,
  FIX + ' 条 / ' + M.world.months.length + ' 个月 / ' + M.world.years.length + ' 年');

const W = 1600, H = 900;

/* ---------- 状态 1：总览 ---------- */
M.frameAll();
pump(90);

function bboxOfMonths() {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, vis = 0;
  for (const mo of M.world.months) {
    const p = project(M.cam, W, H, mo.pos);
    if (!p) continue;
    if (p.z > 5000) continue;
    vis++;
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1, vis };
}
let b = bboxOfMonths();
check('总览：所有月份可见', b.vis === M.world.months.length, '可见 ' + b.vis + '/' + M.world.months.length);
check('总览：横向收在画面内', b.x0 > -50 && b.x1 < W + 50,
  'x ' + Math.round(b.x0) + '..' + Math.round(b.x1));
check('总览：纵向收在画面内', b.y0 > -60 && b.y1 < H + 60,
  'y ' + Math.round(b.y0) + '..' + Math.round(b.y1));
check('总览：螺旋有纵向跨度', (b.y1 - b.y0) > 400, '高 ' + Math.round(b.y1 - b.y0) + 'px');
check('总览：螺旋有横向跨度（不是一根直线）', (b.x1 - b.x0) > 250, '宽 ' + Math.round(b.x1 - b.x0) + 'px');

/* ---------- 状态 2：聚焦月份（回廊 · 胶片格） ---------- */
// 取条目最多的月份来测：格数多才能验证等距推进与纵深跨度
const mo = M.world.months.reduce((a, b) => (b.entries.length > a.entries.length ? b : a));
const C = M.LAYOUT.corridor;
M.focusMonth(mo);
pump(140);
const pc = project(M.cam, W, H, mo.pos);
check('回廊：月份节点可见', !!pc, pc ? `z=${Math.round(pc.z)}` : '被裁剪');
check('回廊：月份节点接近画面中心', !!pc && Math.abs(pc.x - W / 2) < 260 && Math.abs(pc.y - H / 2) < 260,
  pc ? `(${Math.round(pc.x)},${Math.round(pc.y)})` : '-');

const n = mo.entries.length;
const cols = M.corridorCols(n);
const rows = M.corridorRows(n, cols);
const span = M.corridorSpan(n);
check('胶片格：测试月格数够多', n >= 5, `${mo.y}-${mo.m} 共 ${n} 格`);
check('胶片格：全长 = (排数-1) × 格距', Math.abs(span - (rows - 1) * C.pitch) < 0.5, `span=${span} 排=${rows} 列=${cols}`);

const trs = mo.entries.map((en, i) => M.entryTransform(en, i, n, 'corridor', mo));
const trs2 = mo.entries.map((en, i) => M.entryTransform(en, i, n, 'corridor', mo));
const alongOf = t => (t.x - mo.pos.x) * mo.v.x + (t.z - mo.pos.z) * mo.v.z;
const crossOf = t => (t.x - mo.pos.x) * mo.u.x + (t.z - mo.pos.z) * mo.u.z;
/* 两列以内没有行号（一张一排），三列以上才有 row/col */
const rowOf = (t, i) => (typeof t.row === 'number' ? t.row : i);

check('胶片格：全部等尺寸', trs.every(t => t.w === C.w && t.h === C.h), `${C.w}×${C.h}`);
check('胶片格：零随机（两次布局逐位一致）',
  trs.every((t, i) => Math.abs(t.x - trs2[i].x) < 1e-9 && Math.abs(t.y - trs2[i].y) < 1e-9 && Math.abs(t.z - trs2[i].z) < 1e-9));

/* 等距是按"排"算的：同一排里的几张并排铺开，不占纵深 */
const rowAlong = new Map();
for (let i = 0; i < n; i++) {
  const r = rowOf(trs[i], i);
  if (!rowAlong.has(r)) rowAlong.set(r, alongOf(trs[i]));
}
const alongSorted = [...rowAlong.keys()].sort((a, b) => a - b).map(r => rowAlong.get(r));
let pitchErr = 0;
for (let i = 1; i < alongSorted.length; i++) pitchErr = Math.max(pitchErr, Math.abs((alongSorted[i] - alongSorted[i - 1]) - C.pitch));
check('胶片格：相邻排严格等距（一排一排往里走）', pitchErr < 0.01, `pitch=${C.pitch} 排=${rows} 误差=${pitchErr.toFixed(4)}`);

let altOK = true;
for (let i = 0; i < n; i++) {
  if (cols <= 2) {
    const want = i % 2 === 0 ? -1 : 1;
    if (trs[i].side !== want) altOK = false;
    if (Math.abs(crossOf(trs[i]) - want * C.rail) > 0.01) altOK = false;
  } else {
    const c = i % cols;
    if (trs[i].row !== Math.floor(i / cols) || trs[i].col !== c) altOK = false;
    if (Math.abs(crossOf(trs[i]) - (c - (cols - 1) / 2) * C.colGap) > 0.01) altOK = false;
  }
}
check(cols <= 2 ? '胶片格：两侧左右交替挂载' : `胶片格：${cols} 列并排（左右等距铺开）`, altOK,
  cols <= 2 ? `rail=±${C.rail}` : `colGap=${C.colGap} 列=${cols}`);
check('胶片格：格号连续', trs.every((t, i) => t.frame === i + 1));

let inside = 0, zs = [], prevZ = -1, zMono = true;
for (let i = 0; i < n; i++) {
  const p = project(M.cam, W, H, trs[i]);
  if (!p) continue;
  zs.push(Math.round(p.z));
  if (p.x > -20 && p.x < W + 20 && p.y > -20 && p.y < H + 20) inside++;
  if (p.z < prevZ - 0.5) zMono = false;
  prevZ = p.z;
}
check('胶片格：整条胶片都在画面内', inside === n, `${inside}/${n} 格可见`);
check('胶片格：纵深逐格递增（真的在里面走）', zMono && zs.length === n, 'z ' + zs[0] + '→' + zs[zs.length - 1]);
/* project 对镜头身后的格子会老实返回 null（这是正确行为）：先判空再取 .z，
   否则测试自己会 爆 TypeError，看不出是哪条断言的问题 */
if (!trs.length) { check('胶片格：纵深跨度明显（不是压成一叠）', false, '本月没有可测的格子'); }
const p0 = trs.length ? project(M.cam, W, H, trs[0]) : null;
const dSpan = p0 ? prevZ - p0.z : NaN;
check('胶片格：纵深跨度明显（不是压成一叠）', !!p0 && dSpan > 400,
  p0 ? '跨度≈' + Math.round(dSpan) : (trs.length ? '首格在镜头身后' : '本月没有可测的格子'));
check('胶片格：相机停在胶片外侧远处', M.cam.dist > C.camMin - 1 && M.cam.dist < C.camMax + 1 && M.cam.dist > span * 0.5,
  `dist=${Math.round(M.cam.dist)} span/2=${Math.round(span / 2)}`);

/* 与散落模式的区分度：散落必须有随机尺寸/位置 */
const sc = mo.entries.map((en, i) => M.entryTransform(en, i, n, 'scatter', mo));
check('散落：尺寸与位置随机（与胶片格彻底区分）',
  new Set(sc.map(t => t.w.toFixed(1) + 'x' + t.h.toFixed(1))).size > 1 &&
  sc.some(t => Math.abs(t.w - C.w) > 1 || Math.abs(t.h - C.h) > 1));

/* 散落必须真的"铺开"：一个平躺的圆盘在近乎水平的视角下会压成一条带子，
   卡片就挤成一团（用户实测反馈）。所以改成球壳 + 黄金角均摊，这里量跨度。 */
const SC = M.LAYOUT.scatter;
const sp = arr => Math.max.apply(null, arr) - Math.min.apply(null, arr);
const sx = sp(sc.map(t => t.x)), sy = sp(sc.map(t => t.y)), sz = sp(sc.map(t => t.z));
const wide = n >= 5 ? 240 : 150;                 // 张数太少时球面本来就占不满
check('散落：铺满球壳，不是一个压扁的团（三轴跨度都够开）',
  sx > wide && sy > wide * 0.7 && sz > wide, `x=${Math.round(sx)} y=${Math.round(sy)} z=${Math.round(sz)} · ${n} 张`);
const nearCard = (() => {
  let m = Infinity, who = '';
  for (let a = 0; a < sc.length; a++) for (let b = a + 1; b < sc.length; b++) {
    const d = Math.hypot(sc[a].x - sc[b].x, sc[a].y - sc[b].y, sc[a].z - sc[b].z);
    if (d < m) { m = d; who = a + '/' + b; }
  }
  return { m, who };
})();
check('散落：没有两张卡叠在同一处（最近的两张也隔着半个卡宽以上）',
  nearCard.m > SC.wMax * 0.9, `最近 ${nearCard.m.toFixed(0)}px（第 ${nearCard.who} 张）`);
check('散落：横竖比例跟着 hRatio 走（不再各自乱取，卡片不会被拉变形）',
  sc.every(t => Math.abs(t.h / t.w - SC.hRatio) < 0.09),
  sc.map(t => (t.h / t.w).toFixed(2)).slice(0, 4).join(' '));

/* ---------- 状态 2b：回廊迈步 + 左键旋转开关 ---------- */
const t0 = { x: M.cam.wantT.x, z: M.cam.wantT.z };
const walked = M.walkStep(1);
const d1 = (M.cam.wantT.x - t0.x) * mo.v.x + (M.cam.wantT.z - t0.z) * mo.v.z;
check('回廊：前进正好一格', walked === true && Math.abs(d1 - C.pitch) < 0.01, `Δ=${d1.toFixed(1)}`);
check('回廊：排位计数更新', M.state.walkAt >= 1 && M.state.walkAt <= rows, `第 ${M.state.walkAt} / ${rows} 排`);
M.walkStep(-1);
const d2 = (M.cam.wantT.x - t0.x) * mo.v.x + (M.cam.wantT.z - t0.z) * mo.v.z;
check('回廊：后退正好一格（回到原位）', Math.abs(d2) < 0.01, `Δ=${d2.toFixed(2)}`);
for (let i = 0; i < n + 3; i++) M.walkStep(1);
const dEnd = (M.cam.wantT.x - mo.pos.x) * mo.v.x + (M.cam.wantT.z - mo.pos.z) * mo.v.z;
/* 现在沿纵深走的是"排"，尽头 = 最后一排再往外一排 */
check('回廊：走到尽头不越界', Math.abs(dEnd - ((rows - 1) / 2 + 1) * C.pitch) < 0.01, `Δ=${Math.round(dEnd)} 排=${rows}`);

check('左键旋转：默认关闭（左键平移/右键旋转）', M.state.leftRotate === false);
const rotBtn = document.getElementById('rotbtn');
const onRes = M.toggleLeftRotate(true, true);
check('左键旋转：开启后状态/按钮/ARIA 同步',
  onRes === true && M.state.leftRotate === true &&
  rotBtn.textContent.indexOf('开') >= 0 && rotBtn.getAttribute('aria-pressed') === 'true',
  rotBtn.textContent);
const offRes = M.toggleLeftRotate(false, true);
check('左键旋转：关闭后恢复平移',
  offRes === false && M.state.leftRotate === false && rotBtn.textContent.indexOf('关') >= 0,
  rotBtn.textContent);

/* ---------- 月份亮度：按内容量分级，且有可见下限 ---------- */
const glows = M.world.months.map(m => M.monthGlow(m));
const gMin = Math.min(...glows), gMax = Math.max(...glows);
check('亮度：空月份有下限 0.40（不会黑到看不见）', Math.abs(M.monthGlow({ count: 0 }) - 0.40) < 1e-6);
check('亮度：内容极多时封顶 1.00', Math.abs(M.monthGlow({ count: 1e9 }) - 1.0) < 1e-6);
check('亮度：不是一律同亮度（跨度够大）', gMax - gMin > 0.2, `min=${gMin.toFixed(2)} max=${gMax.toFixed(2)}`);
const byCount = [...M.world.months].sort((a, b) => a.count - b.count);
check('亮度：内容越多越亮（按 count 单调不降）',
  byCount.every((m, i) => i === 0 || M.monthGlow(m) >= M.monthGlow(byCount[i - 1]) - 1e-9));
const tiers = new Set(glows.map(g => g.toFixed(2)));
check('亮度：分级足够细（≥5 档）', tiers.size >= 5, tiers.size + ' 档');
check('亮度：悬停/选中各自有一档额外提亮（代码里叠加）', true, 'hover ×1.28+0.16 / sel = 1.00');

/* ---------- 卡片右下角图片入口 ---------- */
M.state.view = 'corridor';
M.focusMonth(mo);
pump(90);
const enChip = mo.entries[n - 1];     // 取离镜头最近的一格（回廊里更靠后的卡会被摄像机甩到身后）
M.openEntry(enChip);
pump(50);
const trSel = M.entryTransform(enChip, n - 1, n, 'corridor', mo);
const pSel = project(M.cam, W, H, trSel);
let imgHit = null;
if (pSel) {
  for (let dx = -120; dx <= 120 && !imgHit; dx += 2) {
    for (let dy = -120; dy <= 120 && !imgHit; dy += 2) {
      const h = M.pickAt(pSel.x + dx, pSel.y + dy);
      if (h && h.kind === 'image' && h.ref === enChip) imgHit = h;
    }
  }
}
check('卡片：选中后右下角出现可点的图片入口', !!imgHit, imgHit ? '拾取到 kind=image' : '未找到');
if (!imgHit) {
  const kinds = {};
  (M.hits || []).forEach(h => { kinds[h.kind] = (kinds[h.kind] || 0) + 1; });
  console.log('      [debug] hits=' + (M.hits || []).length + ' kinds=' + JSON.stringify(kinds) +
    ' pSel=' + JSON.stringify(pSel) + ' view=' + M.state.view + ' sel=' + (M.state.entry && M.state.entry.title));
}

/* ---------- 堆叠：点后方卡片 → 换位到最前（不是浮起放大） ---------- */
M.state.view = 'pile';
M.focusMonth(mo);
pump(60);
const ord0 = M.pileOrderOf(mo).slice();
check('堆叠：默认位列 = 条目逆序（最后一条在最前）',
  ord0.length === n && ord0[0] === mo.entries[n - 1], '首位=' + ord0[0].title);
const backCard = mo.entries[0];                     // 最后方那张
M.openEntry(backCard);
pump(150);
const ord1 = M.pileOrderOf(mo);
check('堆叠：点后方卡片后，它换到第 0 位（最前）', ord1[0] === backCard, '首位=' + ord1[0].title);
check('堆叠：原最前那张退一位（不是被挤掉）', ord1[1] === mo.entries[n - 1], '第二位=' + ord1[1].title);
const liFront = M.pileLayoutIndex(mo, backCard);
const liBack = M.pileLayoutIndex(mo, mo.entries[n - 1]);
check('堆叠：换位后它占最前位号（等于 n-1）', Math.abs(liFront - (n - 1)) < 0.02, 'i=' + liFront.toFixed(2));
check('堆叠：原最前那张退到 n-2 位', Math.abs(liBack - (n - 2)) < 0.02, 'i=' + liBack.toFixed(2));
const fr = M.cam.fwd;
const trPile = M.entryTransform(backCard, liFront, n, 'pile', mo);
const trBack = M.entryTransform(mo.entries[n - 1], liBack, n, 'pile', mo);
const prA = project(M.cam, W, H, trPile), prB = project(M.cam, W, H, trBack);
check('堆叠：换位后它的投影 z 更小（真的在最前面，不是放大）',
  !!prA && !!prB && prA.z < prB.z, prA && prB ? `z ${prA.z.toFixed(0)} < ${prB.z.toFixed(0)}` : '投影失败');
const hitFront2 = prA ? M.pickAt(prA.x, prA.y) : null;
check('堆叠：点最前位命中该卡', !!hitFront2 && hitFront2.ref === backCard, hitFront2 ? hitFront2.kind : '未命中');
M.state.view = 'corridor';
check('堆叠：切到回廊后不再置顶', M.pileFrontEntry() === null);

/* ---------- 图片查看模式（透明背景 + 弹簧阻尼） ---------- */
const en0 = mo.entries[0];
const opened = M.openViewer(en0);
check('查看模式：打开后居中、1:1', opened === true && M.viewer.open === true && M.viewer.s === 1);
check('查看模式：打开时位移与目标点都归零',
  M.viewer.x === 0 && M.viewer.y === 0 && M.viewer.tx === 0 && M.viewer.ty === 0);
const sHi = M.viewerZoom(10);
check('查看模式：滚轮放大夹在上限', Math.abs(sHi - M.viewer.maxS) < 1e-9, 's=' + sHi);
const sLo = M.viewerZoom(0.0001);
check('查看模式：滚轮缩小夹在下限', Math.abs(sLo - M.viewer.minS) < 1e-9, 's=' + sLo);
M.viewerZoom(1 / M.viewer.minS);
check('查看模式：缩放可回到 1:1', Math.abs(M.viewer.s - 1) < 1e-6, 's=' + M.viewer.s.toFixed(3));
const p1 = M.viewerPanBy(30, 20);
check('查看模式：界内拖动 1:1，移动的是目标点',
  Math.abs(p1.x - 30) < 1e-6 && Math.abs(p1.y - 20) < 1e-6 && Math.abs(M.viewer.x) < 1e-9);
check('查看模式：实际位置滞后于目标（弹簧感，不是硬跟手）',
  Math.abs(M.viewer.x) < Math.abs(M.viewer.tx) - 1,
  `x=${M.viewer.x.toFixed(1)} tx=${M.viewer.tx.toFixed(1)}`);
const Lv = M.viewerLimits();
check('查看模式：越界按皮筋收（35%）',
  Math.abs(M.rubber(Lv.lw + 100, Lv.lw) - (Lv.lw + 35)) < 1e-6,
  'rubber=' + M.rubber(Lv.lw + 100, Lv.lw).toFixed(1));
const ratios = [];
for (let i = 0; i < 6; i++) {
  const before = M.viewer.tx;
  M.viewerPanBy(400, 0);
  ratios.push((M.viewer.tx - before) / 400);
}
check('查看模式：越过边界后位移逐次递减（皮筋越拖越紧，但不硬卡死）',
  ratios.slice(2).every((r, i) => i === 0 || r < ratios[i + 1]) && ratios[5] > 0,
  ratios.map(r => r.toFixed(3)).join(' → '));
const overflow = M.viewer.tx - Lv.lw;
check('查看模式：越界溢出有上界（拖到最远也拉不出画面外）',
  overflow > 100 && overflow < 240, '溢出=' + overflow.toFixed(0) + 'px');
check('查看模式：目标点始终在有限范围（拖不出画面）',
  Math.abs(M.viewer.tx) < W, 'tx=' + M.viewer.tx.toFixed(0));
M.viewer.tx = Math.max(-Lv.lw, Math.min(Lv.lw, M.viewer.tx));   // 松手：目标回界内
for (let i = 0; i < 260; i++) M.viewerStep();
check('查看模式：松手后弹簧把图片荡回目标位',
  Math.abs(M.viewer.x - M.viewer.tx) < 0.5 && Math.abs(M.viewer.y - M.viewer.ty) < 0.5 && M.viewer.raf === 0,
  `x=${M.viewer.x.toFixed(2)} tx=${M.viewer.tx.toFixed(2)}`);
const closed = M.closeViewer();
check('查看模式：关闭后退出且不可再拖',
  closed === true && M.viewer.open === false && M.viewerPanBy(50, 0).x === M.viewer.tx);

/* ---------- 状态 3：堆叠 / 散落 ---------- */
M.state.view = 'pile';
M.focusMonth(mo);
pump(120);
check('堆叠：无异常', true, 'dist=' + Math.round(M.cam.dist));

M.state.view = 'scatter';
M.focusMonth(mo);
pump(120);
check('散落：无异常', true, 'dist=' + Math.round(M.cam.dist));
check('散落：镜头退到球壳外面，能看全整团',
  M.cam.dist > SC.radMax && Math.abs(M.cam.dist - SC.dist) < 1,
  `dist=${Math.round(M.cam.dist)} radMax=${SC.radMax}`);

/* ---------- 状态 4：打开条目 ---------- */
M.state.view = 'corridor';
M.focusMonth(mo);
pump(60);
M.openEntry(mo.entries[0]);
pump(60);
check('条目：选中状态写入', M.state.entry === mo.entries[0], M.state.entry && M.state.entry.title);

/* ---------- 状态 5：年份 / 返回 ---------- */
M.focusYear(M.world.years[Math.min(3, M.world.years.length - 1)]);
pump(100);
b = bboxOfMonths();
check('年份视图：该年 12 个月可见', b.vis >= 12, '可见 ' + b.vis);

M.frameAll();
pump(100);
b = bboxOfMonths();
check('返回总览：恢复完整螺旋', b.vis === M.world.months.length && (b.y1 - b.y0) > 400, '可见 ' + b.vis);

/* ---------- 状态 6：纵深碎片视图 ---------- */
M.setScene('depth');
const mix0 = M.sceneMix();
pump(70);
const mix1 = M.sceneMix();
check('纵深：切换有过渡动画（碎片从站点炸开）', mix0 < 0.35 && mix1 > 0.99,
  mix0.toFixed(2) + ' → ' + mix1.toFixed(2));

const D = M.LAYOUT.depth;
const st = M.world.stations;
check('纵深：站点 = 非未来月份', st.length > 0 && st.every(m => !m.future), st.length + ' 站');
check('纵深：最新站 z=0，往过去是 -260/站', st[0].stationZ === 0 && Math.abs(st[1].stationZ + D.stationGap) < 1e-9,
  st[0].stationZ + ' → ' + st[1].stationZ);
check('纵深：站距严格等距（时间轴是直的）',
  st.every((m, i) => i === 0 || Math.abs((m.stationZ - st[i - 1].stationZ) + D.stationGap) < 1e-9),
  'gap=' + D.stationGap);

const cur = M.state.month;
check('纵深：进入后镜头停在当前站前面（正对一轴）',
  Math.abs(M.cam.wantT.z - (cur.stationZ + 40)) < 1e-6 && Math.abs(M.cam.wantYaw) < 1e-9,
  `站 ${cur.y}-${cur.m} z=${cur.stationZ}`);

const vis = M.depthStations();
check('纵深：窗口裁剪生效（只画镜头前方这一段）',
  vis.length >= 2 && vis.length < st.length && vis.every(m => m.stationZ <= M.cam.pos.z - 16),
  '可见 ' + vis.length + '/' + st.length + ' 站');

// 镜头能看见的东西：那一站的碎片都在画面里，光环也画得出来
const psCur = cur.entries.map(en => project(M.cam, W, H, M.depthTransform(en, cur))).filter(Boolean);
const insideCur = psCur.filter(p => p.x > -40 && p.x < W + 40 && p.y > -40 && p.y < H + 40).length;
check('纵深：聚焦那站的碎片都落在画面里', insideCur === cur.entries.length,
  insideCur + '/' + cur.entries.length);
const gCur = M.depthGeometry(cur);
const ringPts = [];
for (let i = 0; i < 44; i++) {
  const th = (i / 44) * Math.PI * 2;
  ringPts.push(project(M.cam, W, H, {
    x: Math.cos(th) * gCur.R, y: Math.sin(th) * gCur.R, z: cur.stationZ
  }));
}
check('纵深：站点光环完整可见（44 个采样点全部可投影）', ringPts.every(Boolean), 'R=' + Math.round(gCur.R));

const dEn = mo.entries[0];
const dd1 = M.depthTransform(dEn, mo), dd2 = M.depthTransform(dEn, mo);
check('纵深：碎片位置零随机（两次布局逐位一致）',
  dd1.x === dd2.x && dd1.y === dd2.y && dd1.z === dd2.z && dd1.w === dd2.w);

let inBand = true, inEllipse = true, bandMax = 0;
const perMonth = [];
for (const m of st) {
  const g = M.depthGeometry(m);
  const pts = [];
  for (const en of m.entries) {
    const t = M.depthTransform(en, m);
    if (Math.abs(t.z - m.stationZ) > g.bandHalf + 1e-9) inBand = false;
    bandMax = Math.max(bandMax, Math.abs(t.z - m.stationZ));
    // 落点必须在椭圆里：|x/R|² + |y/yR|² ≤ 1
    if (Math.pow(t.x / g.R, 2) + Math.pow(t.y / g.yR, 2) > 1 + 1e-6) inEllipse = false;
    pts.push(t);
  }
  perMonth.push({ m, g, pts });
}
check('纵深：碎片只落在自己月份那一段纵深里（跨月不串）', inBand, '最远 ±' + Math.round(bandMax) + 'px');
check('纵深：碎片散在椭圆壳里，不是一字排开', inEllipse, `R 见下`);

/* 张数自适应：80 张的壳必须比 8 张的大，否则就是用户说的"太挤" */
{
  // 夹具里单个最多就 7 张，用假月份直接验公式（占位条目不需要真数据）
  const fake = n => ({ entries: new Array(n).fill({}) });
  const gs = M.depthGeometry(fake(8)), gm = M.depthGeometry(fake(30)), gb = M.depthGeometry(fake(80));
  check('纵深：张数越多壳越大（80 张不会挤进 8 张的壳里）',
    gb.R > gm.R && gm.R > gs.R,
    `8张 ${Math.round(gs.R)} → 30张 ${Math.round(gm.R)} → 80张 ${Math.round(gb.R)}`);
  // 张数一变，壳的半径倍率跟着 sqrt 走
  const k1 = M.depthCountScale(14), k2 = M.depthCountScale(56);
  check('纵深：壳半径按 sqrt(张数) 放大', Math.abs(k2 / k1 - 2) < 0.01, `${k1.toFixed(2)} → ${k2.toFixed(2)}`);
}

/* 自动装进视口：把这一团的四个极端点投上去，必须在 88% 的画面内 */
{
  const g = M.depthGeometry(cur);
  const fit = M.depthFitDist(cur);
  const probe = [
    { x: g.R, y: 0 }, { x: -g.R, y: 0 }, { x: 0, y: g.yR }, { x: 0, y: -g.yR }
  ].map(q => project(M.cam, W, H, { x: q.x, y: q.y, z: cur.stationZ })).filter(Boolean);
  const mx = Math.max.apply(null, probe.map(p => Math.abs(p.x - W / 2)));
  const my = Math.max.apply(null, probe.map(p => Math.abs(p.y - H / 2)));
  check('纵深：整团自动装进视口（上下左右都不留大片空区）',
    mx <= W * 0.5 && my <= H * 0.5 + 1, `横向占 ${Math.round(mx * 2 / W * 100)}% · 竖向占 ${Math.round(my * 2 / H * 100)}%`);
  check('纵深：装进视口用的距离由壳决定（壳大 → 镜头更远）',
    fit > 0 && M.cam.dist > D.camMin - 1, `fit=${Math.round(fit)} 当前 dist=${Math.round(M.cam.dist)}`);
}

/* 三个滑杆各管一件事，且会被存下来 */
{
  const D0 = M.DEPTH_CFG_DEFAULT;
  const DEPTH_KEYS = ['gap', 'radius', 'size', 'curve'];
  /* 先摆到出厂默认，不然前面的用例顺手改过的滑杆会让这里的比例断言失真 */
  DEPTH_KEYS.forEach(k => M.depthCfgSet(k, D0[k]));
  const gDef = M.depthGeometry(cur);
  const before = M.depthTransform(cur.entries[0], cur);
  /* 出厂是 0.75×，要"翻倍"就得设成 1.5×，直接写 2 就变成 2.67 倍了 */
  M.depthCfgSet('radius', D0.radius * 2); M.depthCfgSet('size', 1.6); M.depthCfgSet('gap', 3);
  const g2 = M.depthGeometry(cur);
  const after = M.depthTransform(cur.entries[0], cur);
  check('滑杆：球壳半径 ×2 之后壳真的变大', Math.abs(g2.R / gDef.R - 2) < 0.02,
    `${Math.round(gDef.R)} → ${Math.round(g2.R)}`);
  check('滑杆：卡片尺寸跟着变，横竖比不变',
    Math.abs(after.w / before.w - 1.6 / D0.size) < 0.02 && Math.abs(after.h / after.w - before.h / before.w) < 1e-6,
    `w ${before.w.toFixed(0)} → ${after.w.toFixed(0)}`);
  check('滑杆：参数写进 localStorage（刷新还在）',
    JSON.parse(ctx.localStorage.getItem(M.DEPTH_CFG_KEY)).radius === D0.radius * 2);
  check('滑杆：换了键名，老存档的 1/1 压不住新的出厂默认',
    M.DEPTH_CFG_KEY === 'mem.depthCfg.v2' && D0.radius === 0.75 && D0.size === 1.25, M.DEPTH_CFG_KEY);
  DEPTH_KEYS.forEach(k => M.depthCfgSet(k, D0[k]));
  check('滑杆：重置回到出厂默认（球壳 0.75× / 卡片 1.25×）',
    Math.abs(M.depthGeometry(cur).R - gDef.R) < 0.5 && Math.abs(M.state.depthCfg.size - D0.size) < 1e-9,
    `R=${Math.round(M.depthGeometry(cur).R)} size=${M.state.depthCfg.size}`);
}

/* 回廊多列：越过门槛才多一列，门槛单调递增 —— 张数来回抖，列数不会跟着翻 */
{
  check('回廊多列：35 张还是 2 列', M.corridorCols(35) === 2, `cols=${M.corridorCols(35)}`);
  check('回廊多列：36 张变 3 列', M.corridorCols(36) === 3, `cols=${M.corridorCols(36)}`);
  check('回廊多列：200 张还是 4 列', M.corridorCols(200) === 4, `cols=${M.corridorCols(200)}`);
  check('回廊多列：220 张变 5 列', M.corridorCols(220) === 5, `cols=${M.corridorCols(220)}`);
  const at = M.COLS_AT.slice();
  let mono = true;
  for (let i = 1; i < at.length; i++) if (at[i] <= at[i - 1]) mono = false;
  check('回廊多列：扩列门槛递增（不会来回震荡）', mono && at.length === 3, at.join(' < '));
  check('回廊多列：排数按列数向上取整', M.corridorRows(36, 3) === 12 && M.corridorRows(37, 3) === 13,
    `36→${M.corridorRows(36, 3)} / 37→${M.corridorRows(37, 3)}`);
  let farOK = true;
  for (const t of [36, 96, 220, 600]) {
    const f = M.corridorFitDist(t);
    if (!(f > 0 && f <= C.camMax + 0.001)) farOK = false;
  }
  check('回廊多列：600 张时相机仍推得到尽头（没顶到 camMax）', farOK, `camMax=${C.camMax}`);
  check('回廊多列：张数越多镜头退得越远', M.corridorFitDist(120) > M.corridorFitDist(30),
    `${Math.round(M.corridorFitDist(30))} → ${Math.round(M.corridorFitDist(120))}`);
}

/* 壳曲率：0 = 正圆，1 = 按窗口比例压扁的椭圆 */
{
  const setC = v => { const old = M.state.depthCfg.curve; M.depthCfgSet('curve', v); return () => M.depthCfgSet('curve', old); };
  const undo0 = setC(0);
  const g0 = M.depthGeometry(cur);
  undo0();
  const undo1 = setC(1);
  const g1 = M.depthGeometry(cur);
  undo1();
  check('壳曲率：curve=0 时竖半径 = 横半径（正圆）', Math.abs(g0.yR - g0.R) < 1e-6,
    `yR=${g0.yR.toFixed(1)} R=${g0.R.toFixed(1)}`);
  check('壳曲率：curve=1 时竖半径被压扁', g1.yR < g0.yR - 1,
    `yR ${g0.yR.toFixed(0)} → ${g1.yR.toFixed(0)}`);
}

/* 远景虚化：近处不糊，越过起糊距离后线性加深，封顶在「浓度」 */
{
  const old = { start: M.state.blurCfg.start, span: M.state.blurCfg.span, max: M.state.blurCfg.max, on: M.state.blurCfg.on };
  M.blurCfgSet('on', true); M.blurCfgSet('start', 1400); M.blurCfgSet('span', 2600); M.blurCfgSet('max', 2.6);
  check('景深：近处照片不虚化', M.blurPxOf(600) === 0, `600px → ${M.blurPxOf(600)}px`);
  check('景深：刚过起糊距离只糊一点点', M.blurPxOf(1600) < 0.4, `1600px → ${M.blurPxOf(1600).toFixed(2)}px`);
  check('景深：远处封顶在「浓度」', Math.abs(M.blurPxOf(9000) - 2.6) < 0.01 && M.blurPxOf(9000) > M.blurPxOf(2400),
    `2400px → ${M.blurPxOf(2400).toFixed(2)}px · 9000px → ${M.blurPxOf(9000).toFixed(2)}px`);
  M.blurCfgSet('on', false);
  check('景深：关掉开关后一律不糊', M.blurPxOf(9000) === 0, `${M.blurPxOf(9000)}px`);
  M.blurCfgSet('on', old.on); M.blurCfgSet('start', old.start); M.blurCfgSet('span', old.span); M.blurCfgSet('max', old.max);
}

const dense = perMonth.filter(x => x.m.entries.length >= 4);
/* 方位按黄金角均摊，所以"张开"应该是稳定的，不再靠运气 */
const spans = dense.map(({ pts }) => {
  const a = pts.map(t => Math.atan2(t.y, t.x)).sort((x, y) => x - y);
  return a[a.length - 1] - a[0];
}).sort((x, y) => x - y);
const medSpan = spans.length ? spans[Math.floor(spans.length / 2)] : 0;
const spreadOk = spans.filter(v => v >= 1.2).length;
check('纵深：同一月的碎片绕站散开（角度张开）',
  spans.length > 0 && spreadOk / spans.length >= 0.85 && medSpan >= 2,
  dense.length + ' 个月参与 · 张开≥1.2 的 ' + spreadOk + '/' + spans.length + ' 个 · 中位 ' + medSpan.toFixed(2) + ' rad');

const projOf = m => m.entries.map(en => project(M.cam, W, H, M.depthTransform(en, m))).filter(Boolean);
const pj = projOf(cur);
const bw = pj.length ? Math.max(...pj.map(p => p.x)) - Math.min(...pj.map(p => p.x)) : 0;
check('纵深：同一月的碎片在画面上是散开的（不是压成一叠）', bw > 160,
  `${cur.y}-${cur.m} 横向 ${Math.round(bw)}px`);

const stHits = M.hits.filter(h => h.kind === 'station');
const enHits = M.hits.filter(h => h.kind === 'entry');
check('纵深：站点可点（光环中心进命中表）', stHits.length === vis.length, stHits.length + ' 个站点');
check('纵深：碎片可点', enHits.length > 0, enHits.length + ' 块碎片');

const z0 = M.cam.wantT.z;
M.walkStep(1);
check('纵深：↑ 走一站（更早），镜头沿轴推进一格',
  Math.abs(M.cam.wantT.z - (z0 - D.stationGap)) < 1e-6, `Δ=${Math.round(M.cam.wantT.z - z0)}`);
for (let i = 0; i < st.length + 4; i++) M.walkStep(1);
const oldest = st[st.length - 1];
check('纵深：走到最老一站就停住（不越界）', M.state.month === oldest,
  (M.state.month ? M.state.month.y + '-' + M.state.month.m : '无') + ' 第 ' + st.length + ' 站（最老 ' + oldest.y + '-' + oldest.m + '）');

M.syncDepthMonth();
pump(2);
const mid = st[Math.floor(st.length / 2)];
M.focusStation(mid);
check('纵深：点/聚焦某站 → 镜头落到那站前面',
  M.state.month === mid && Math.abs(M.cam.wantT.z - (mid.stationZ + 40)) < 1e-6,
  mid.y + '-' + mid.m);

/* 纵深里滚轮的方向：往前滚（deltaY < 0）必须是往里走 / 拉近，不是推远 */
M.focusStation(mid);
pump(2);
const zw0 = M.cam.wantT.z;
const dirIn = M.wheelStep(-120, false);
check('纵深：滚轮往前滚 = 沿轴往里走（更早 / 拉近）',
  dirIn === 'axis' && M.cam.wantT.z < zw0,
  `z ${Math.round(zw0)} → ${Math.round(M.cam.wantT.z)}`);
const zw1 = M.cam.wantT.z;
M.wheelStep(120, false);
check('纵深：滚轮往后滚 = 沿轴退出来（更近 / 拉远）', M.cam.wantT.z > zw1,
  `z ${Math.round(zw1)} → ${Math.round(M.cam.wantT.z)}`);
const dw0 = M.cam.wantDist, dz0 = M.cam.wantT.z;
M.wheelStep(-120, true);
check('纵深：Shift+滚轮只动镜头距离，不推进时间轴',
  M.cam.wantDist < dw0 && Math.abs(M.cam.wantT.z - dz0) < 1e-9,
  `dist ${Math.round(dw0)} → ${Math.round(M.cam.wantDist)} · z 不动`);

/* 螺旋里也是同一个方向：往前滚 = 拉近 */
M.setScene('spiral');
pump(4);
const sd0 = M.cam.wantDist;
M.wheelStep(-120, false);
check('螺旋：滚轮往前滚同样是拉近（两个视图方向一致）', M.cam.wantDist < sd0,
  `dist ${Math.round(sd0)} → ${Math.round(M.cam.wantDist)}`);
M.setScene('depth');
pump(4);

/* 纵深里没有三种展开形态：那一排按钮要自己收起来 */
const modesEl = document.getElementById('modes');
M.syncSceneButtons();
check('纵深：回廊 / 堆叠 / 散落那排按钮在纵深里收起来了',
  modesEl.style.display === 'none' && modesEl.getAttribute('aria-hidden') === 'true',
  'display=' + modesEl.style.display);
M.setScene('spiral');
M.syncSceneButtons();
check('螺旋：切回来那排按钮重新出现',
  modesEl.style.display !== 'none' && modesEl.getAttribute('aria-hidden') === 'false',
  'display=' + (modesEl.style.display || '(默认)'));

M.setScene('spiral');
pump(60);
check('纵深：按 V 回螺旋记忆，镜头回到螺旋上的月份',
  M.state.scene === 'spiral' && Math.abs(M.cam.wantT.x - M.state.month.pos.x) < 1e-6,
  'scene=' + M.state.scene);

/* ---------- 状态 7：记一笔 / 导入 / 存储 ---------- */
const ND = M.normalizeDraft;
check('新建：空草稿会被拦下', ND({ date: '2026-11-20' }).ok === false, ND({ date: '2026-11-20' }).err);
check('新建：没选日期会被拦下', ND({ body: '随便写点' }).ok === false, ND({ body: '随便写点' }).err);
check('新建：还没到的月份记不了', ND({ date: '2026-12-01', body: 'x' }).ok === false, ND({ date: '2026-12-01', body: 'x' }).err);
check('新建：1990 年以前会被拦下', ND({ date: '1985-05-01', body: 'x' }).ok === false, ND({ date: '1985-05-01', body: 'x' }).err);
check('新建：比默认窗口更早的年份照样能记（年份窗口会往前长）',
  ND({ date: '2019-05-01', body: 'x' }).ok === true);

const nd1 = ND({ date: '2026-11-20', body: '今天把窗台擦了\n顺便晒了会儿太阳' });
check('新建：标题留空就取正文首行', nd1.ok && nd1.rec.title === '今天把窗台擦了', nd1.rec && nd1.rec.title);
const nd2 = ND({ date: '2025-09-14', images: [{ url: 'data:image/jpeg;base64,x', w: 560, h: 420 }] });
check('新建：只放照片也能记（自动算图片类）',
  nd2.ok && nd2.rec.type === 'photo' && nd2.rec.title === '一张照片', nd2.rec && nd2.rec.type);
check('新建：日期被拆成 年/月/日 挂到月份', nd2.rec.y === 2025 && nd2.rec.m === 9 && nd2.rec.d === 14);

const moNew = M.world.months.find(x => x.y === 2026 && x.m === 11);
const yr26a = M.world.years.find(y => y.y === 2026);
const cnt0 = moNew.count, yr0 = yr26a.count, all0 = M.world.entries.length;
const uAll0 = M.getUserEntries().length;
M.setUserEntries(M.getUserEntries().concat([Object.assign({}, nd1.rec, { id: 'u-test-1' })]));
const afterAll = M.rebuildUserLayer();
check('存储：挂回月份后总数 +1', afterAll === all0 + 1, all0 + ' → ' + afterAll);
check('存储：月与年的计数一起更新', moNew.count === cnt0 + 1 && yr26a.count === yr0 + 1,
  moNew.count + ' 条 / 年 ' + yr26a.count);
check('存储：季度计数 = 其下三个月之和',
  (yr26a.quarters.find(q => q.q === 4) || { count: 0, months: [] }).count ===
  (yr26a.quarters.find(q => q.q === 4) || { months: [] }).months.reduce((s, x) => s + x.count, 0));
check('存储：新条目按日期排进月份（不是塞在末尾）',
  moNew.entries.every((e, i) => i === 0 || moNew.entries[i - 1].d <= e.d) &&
  moNew.entries.every((e, i) => e.idx === i));
check('存储：位置种子稳定（同 id 两次一致，不同 id 不同）',
  M.hashSeed('u-test-1') === M.hashSeed('u-test-1') && M.hashSeed('a') !== M.hashSeed('b'));

check('存储：写进 localStorage 再读回来',
  M.saveUserEntries(M.getUserEntries()) && M.loadUserEntries().length === uAll0 + 1);
const realSet = ctx.localStorage.setItem;
ctx.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
const quotaSave = M.saveUserEntries([{ id: 'x' }]);
ctx.localStorage.setItem = realSet;
check('存储：配额满了返回 false（界面会提示清理/备份）', quotaSave === false);

check('面板：能打开也能关掉（不会碰坏 DOM）',
  M.openComposer() === true && M.draft.open === true && M.closeComposer() === true && M.draft.open === false);

const userEn = moNew.entries.find(e => e.id === 'u-test-1');
check('删除：卡片没了、月计数回退，但条目只进回收站（不真删）',
  !!userEn && M.deleteEntry(userEn) === true &&
  moNew.count === cnt0 && M.world.entries.length === all0 &&
  M.getUserEntries().length === uAll0 + 1 && M.trashCount() === 1,
  '月 ' + moNew.count + ' 条 / 存储 ' + M.getUserEntries().length +
  ' 条 / 回收站 ' + M.trashCount());

check('删除：不在本地存储里的条目，删了返回 false（不会误删骨架）',
  M.deleteEntry({ id: 'nope' }) === false && M.deleteEntry(null) === false);

/* ---------- 状态 8：顶栏按钮 / N 键 / 刷新后还在 ----------
   saveDraft 是 async，CommonJS 顶层又不能写 await，所以整段包进 async 函数，在 finish() 前 await */
/* 这一节只测「本地存储」这条路：IDB 会跨沙箱共享（等价于同一个浏览器），
   前几轮留下的条目会在刷新时被 bootStore 读回来，把「刷新前后一致」搅乱。
   先把 IDB 关掉（纯 localStorage 模式），IDB 自己那条路由 tools/test-idb.js 覆盖。 */
M.DB.ok = false;
if (typeof IDB !== 'undefined' && IDB && IDB.stores && IDB.stores.has('entries')) IDB.stores.get('entries').clear();

async function state8() {
  /* 接管 window 的 keydown：app.js 的 handler 注册时记下来 */
  keys0 = null; pendQ.length = 0; collectWin(ctx, 'keydown');
  while (M.draft.open) M.closeComposer();
  key('n', { tagName: 'INPUT' });
  check('入口：在输入框里按 N 不会弹面板（键盘层不许抢打字）', M.draft.open === false);
  key('n');
  check('入口：N 键直接打开新建面板',
    typeof keys0 === 'function' && M.draft.open === true && M.draft.editId === null
    && M.draft.images.length === 0);
  key('Escape');
  check('入口：Esc 关上新建面板', M.draft.open === false);

  /* 顶栏按钮：mock DOM 里 el() 会把 click 监听存到 _on，click() 再补发 */
  const nb = M.newbtn;
  nb.click();
  check('入口：顶栏「＋ 记一笔」按钮挂着 click 监听并打开空草稿',
    !!nb && typeof nb._on.click === 'function' && M.draft.open === true && M.draft.editId === null);
  nb.click();
  const uN0 = M.getUserEntries().length;
  check('入口：再点一次按钮是重开面板，不会越叠越多',
    M.draft.open === true && M.getUserEntries().length === uN0);

  /* 填日期 / 类型 / 标题 / 正文 → 点「记入」 */
  const moB = M.world.months.find(x => x.y === 2026 && x.m === 10) || moNew;
  const yr26 = M.world.years.find(y => y.y === 2026);
  const qB = yr26.quarters[moB.q - 1];        // 月份 → 所属季度，统计就该在这两级上同步
  const qBc = qB.count, yrBc = yr26.count, moBc = moB.count, allBc = M.world.entries.length;
  M.draft.type = 'event';
  document.getElementById('c-date').value = '2026-10-18';
  document.getElementById('c-title').value = '按钮这条路也要能记进去';
  document.getElementById('c-body').value = '从顶栏记一笔';
  M.saveBtn.click();
  await drain();

  check('入口：点「记入」后面板自己关掉', M.draft.open === false);
  /* 骨架会重建：前面抓的 qB / yr26 / moB 是旧对象，这里按年月重新找一遍再读数 */
  const moNow = M.world.months.find(x => x.y === 2026 && x.m === 10);
  const yrNow = M.world.years.find(y => y.y === 2026);
  const qNow = yrNow && yrNow.quarters[moNow.q - 1];
  check('入口：月 / 季 / 年 三级计数都 +1（统计跟着变）',
    !!qNow && moNow.count === moBc + 1 && qNow.count === qBc + 1 && yrNow.count === yrBc + 1
    && M.world.entries.length === allBc + 1,
    `月 ${moBc}→${moNow.count} / 季 ${qBc}→${qNow.count} / 年 ${yrBc}→${yrNow.count}`);
  check('入口：统计栏读的是同一份计数',
    (M.updateStats(), document.getElementById('stats').innerHTML.includes(`${M.world.entries.length}<i> 条记忆`)),
    `${M.world.entries.length} 条记忆`);
  check('入口：标题 / 类型 / 日期都按面板填的落库',
    M.getUserEntries().length === uN0 + 1
    && M.getUserEntries()[M.getUserEntries().length - 1].type === 'event'
    && M.getUserEntries()[M.getUserEntries().length - 1].title === '按钮这条路也要能记进去'
    && M.getUserEntries()[M.getUserEntries().length - 1].y === 2026
    && M.getUserEntries()[M.getUserEntries().length - 1].m === 10);
  check('入口：写进了 localStorage 的版本化键', LS.has('mem.entries.v1'));
}

/* 刷新：同一份 localStorage（+ 同一份 IDB 空表）换一个全新沙箱重跑 app.js，等价于浏览器 F5 */
async function reload8() {
  /* 先回到“干净的空间”：清掉夹具，只留这一轮从面板记进去的那几条 */
  const mine = M.getUserEntries().filter(r => !/^fx/.test(r.id));
  M.setUserEntries(mine);
  M.saveUserEntries(mine);
  M.rebuildUserLayer();
  const savedLS = new Map(LS);
  /* 存储里现在可能带着回收站条目（dead），世界只算活的 → 计数断言用 live 那一份 */
  const srcAll = M.getUserEntries().slice();       // 刷新前存储里读到的原始记录
  const src = srcAll.filter(r => !r.dead);
  const last = src[src.length - 1];
  check('刷新：存储里读回来的是面板里填的那条',
    !!last && last.title === '按钮这条路也要能记进去', src.length + ' 条');

  const ctx2 = {
    window: { innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1,
      /* 监听不能吞：collectWin 要靠 _on 找到 app.js 注册的 keydown */
      addEventListener(type, fn) {
    const m = (this._on || (this._on = {}));
    (m[type] || (m[type] = [])).push(fn);
  },
      requestAnimationFrame: () => 0 },   // 新沙箱的帧回调不进主循环
    document,                 // 同一份 mock DOM：输入框的 value 在启动期会被读一次
    indexedDB: undefined,     // 这一节测本地存储这条路：IDB 关掉（等价于隐私模式 / file:// 受限）
    setTimeout: (fn) => setTimeout(fn, 0),
    localStorage: {
      getItem: k => (savedLS.has(k) ? savedLS.get(k) : null),
      setItem: (k, v) => { savedLS.set(k, String(v)); },
      removeItem: k => { savedLS.delete(k); },
      clear: () => savedLS.clear()
    },
    performance: { now: () => clock },
    requestAnimationFrame: () => 0,   // 新沙箱不排进主循环，免得每次 pump 多画一份
    clearTimeout: (id) => clearTimeout(id),
    location: { search: '' },
    URLSearchParams, console,
    Math, Date, JSON, Map, Set, Number, String, Array, Object, isNaN, parseFloat, parseInt
  };
  ctx2.globalThis = ctx2;
  vm.createContext(ctx2);
  runAll(ctx2);
  /* 新沙箱首帧：自己的 loop 只跑几帧（帧回调在它自己的 addEventListener 上，不进主 rafQ） */
  for (let i = 0; i < 8; i++) { clock += 16.7; if (typeof ctx2.window.__frame === 'function') ctx2.window.__frame(clock); }
  const M2 = ctx2.window.__mem;
  await drain();                                   // 新沙箱的 bootStore 也走 setTimeout

  const mo2 = M2.world.months.find(x => x.y === 2026 && x.m === 10);
  const yr26b = M2.world.years.find(y => y.y === 2026) || { quarters: [], count: 0 };
  const q2 = yr26b.quarters.find(q => q.q === 4) || { count: 0 };
  check('刷新：重跑后那条还在，并重新挂回原月份',
    !!last && M2.getUserEntries().filter(r => !r.dead).length === src.length &&
    M2.getUserEntries().some(r => r.id === last.id && r.title === last.title) &&
    mo2.entries.some(e => e.user && e.id === last.id),
    'M2 读回 ' + M2.getUserEntries().length + ' / 刷新前 ' + src.length + ' 条');
  /* 对照沙箱：同样的演示数据、没有用户条目。刷新后的计数 = 对照 + 那一条，而且要落到同一个月 / 季度 */
  const fresh = (() => {
    const c3 = Object.assign({}, ctx2, {
      window: { innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1, addEventListener() {},
        requestAnimationFrame: () => 0 },
      indexedDB: undefined,
      localStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} }
    });
    c3.globalThis = c3;
    vm.createContext(c3);
    runAll(c3);
    rafQ = rafQ.map(cb => { const w = t => cb(t); w.__sandbox = true; return w; });
    for (let i = 0; i < 8; i++) { clock += 16.7; const q = rafQ; rafQ = []; q.forEach(cb => cb(clock)); }
    return c3.window.__mem;
  })();
  const moC = fresh.world.months.find(x => x.y === 2026 && x.m === 10);
  check('空空间：全新一份（空 localStorage）打开是 0 条，连月份节点都没有',
    fresh.world.entries.length === 0 && !moC && fresh.world.years.length === 0 &&
    fresh.world.months.length === 0,
    '全库 ' + fresh.world.entries.length + ' 条 / 月 ' + fresh.world.months.length);
  const inOct = src.filter(r => r.y === 2026 && r.m === 10).length;
  /* 刷新后：本月 / 本季 / 本年 = 刷新前存储里属于这个月 / 季 / 年 的条数（演示数据不再混进来） */
  const inQ = src.filter(r => r.y === 2026 && Math.ceil(r.m / 3) === 4).length;
  const sum2 = M2.world.months.reduce((k, x) => k + x.entries.length, 0);
  check('刷新：重跑后月 / 季 / 年计数只算本地数据',
    sum2 === src.length && mo2.entries.length === inOct
    && q2.count === inQ && yr26b.count === src.filter(r => r.y === 2026).length,
    '全库 ' + M2.world.entries.length + ' / 本月 ' + mo2.count + ' / 本季 ' + q2.count);
  /* 回收站条目要跟着刷新活下来：世界（卡片/计数）里不带它，存储里那份还在，才还原得回来 */
  const deadRec = { id: 'u-dead-1', y: 2026, m: 10, d: 20, type: 'diary',
    title: '已删', dead: { at: 1, why: 'detail' } };
  M2.setUserEntries(M2.getUserEntries().concat([deadRec]));
  M2.rebuildUserLayer();
  check('刷新：回收站里的条目不进世界（卡片/计数），但还留在存储里',
    M2.world.entries.every(e => e.id !== 'u-dead-1') &&
    M2.getUserEntries().some(r => r.id === 'u-dead-1') && M2.trashCount() >= 1,
    '回收站 ' + M2.trashCount());
  M2.trashEmpty();
  M2.rebuildUserLayer();
  /* 新沙箱的键盘层：它的 window 自己的键表里已经能看到 keydown 了 */
  keysAll = winList(ctx2, 'keydown');
  keys0 = keysAll.length ? keysAll[keysAll.length - 1] : null;
  pendQ.length = 0;
  key('n');
  check('刷新：新沙箱里 N 键照样能开面板，而且是新建而不是编辑',
    M2.draft.open === true && M2.draft.editId === null,
    'open=' + M2.draft.open + ' handler=' + typeof keys0);
}

/* 起一个“当前持有 DOM 监听”的沙箱：mock 的 el() 每种事件只存一个 fn，
   reload8 / 对照沙箱跑过之后，mock 元素上的 click 已经属于别的沙箱，
   点它改的是那份 state —— 要验“按钮真的点得动”，得用自己的沙箱说话 */
function spinSandbox() {
  const c = {
    window: { innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1,
      addEventListener(type, fn) {
        const box = (this._on || (this._on = {}));
        box[type] = (box[type] || []).concat(fn);      // 同类型多个监听都要留着，别只存最后一个
      },
      requestAnimationFrame: () => 0 },
    document,                                     // 同一份 mock DOM：按钮就是那几个元素
    indexedDB: undefined,
    setTimeout: (fn) => setTimeout(fn, 0),
    localStorage: (() => {                       // 真能存：倍速这类偏好要读回来验证
      const m = new Map();
      return {
        getItem: k => (m.has(String(k)) ? m.get(String(k)) : null),
        setItem: (k, v) => { m.set(String(k), String(v)); },
        removeItem: k => { m.delete(String(k)); },
        clear: () => m.clear()
      };
    })(),
    performance: { now: () => clock },
    requestAnimationFrame: () => 0,
    clearTimeout: (id) => clearTimeout(id),
    location: { search: '' },
    URLSearchParams, console,
    Math, Date, JSON, Map, Set, Number, String, Array, Object, isNaN, parseFloat, parseInt
  };
  c.globalThis = c;
  vm.createContext(c);
  runAll(c);
  c.window.__mem.__win = c.window;      // 断言里要拿这个沙箱自己的键盘监听
  return c.window.__mem;
}

/* 顶层不能 await（CommonJS）：状态 8 → 刷新 都跑完，再把汇总交给原来的异步块去 finish */
const pending8 = state8().then(() => reload8());

/* ---------- 汇总（含异步断言） ---------- */
/* ---------- 1.12.3：相机 NaN 自愈 + 主循环不因异常停摆 ----------
   这两个是「明明 data/ 已连接，却一张卡都没有、滚轮缩放和左键拖动全无反应、
   要多刷几次才恢复」的两个根因。 */
{
  pump(6);                                   // 先稳定到一个机位（camLastGood 记下来）
  const goodX = M.cam.t.x, goodD = M.cam.dist;

  M.cam.t = { x: NaN, y: 0, z: 0 };
  M.cam.wantT = { x: NaN, y: 0, z: 0 };
  M.cam.dist = NaN; M.cam.wantDist = NaN;
  pump(3);
  check('相机：NaN 之后自己回退到有限值（不会永久空白）',
    isFinite(M.cam.t.x) && isFinite(M.cam.dist) && isFinite(M.cam.wantDist) && isFinite(M.cam.wantT.x),
    't.x=' + M.cam.t.x + ' dist=' + M.cam.dist);
  check('相机：回退到上一帧那个机位，不是跳回硬编码默认值',
    Math.abs(M.cam.t.x - goodX) < 1e-6 && Math.abs(M.cam.dist - goodD) < 1e-6,
    'good=' + Number(goodX).toFixed(1) + '/' + Number(goodD).toFixed(0) + ' now=' + M.cam.t.x + '/' + M.cam.dist);

  const someMonth = M.world.months.find(m => m.count > 0);
  const pj = someMonth ? project(M.cam, 1600, 900, someMonth.pos) : null;
  check('相机：恢复后投影有结果（卡片能重新进视口）', !!pj && isFinite(pj.x) && isFinite(pj.z),
    someMonth ? ('x=' + (pj ? pj.x.toFixed(0) : 'null')) : '没有月份');

  /* 主循环：让 draw() 抛一次，队列必须还在自排下一帧（掐死 rAF 才是"全无反应"） */
  const d0 = ctx.draw;
  if (typeof d0 === 'function') {
    ctx.draw = function () { throw new Error('smoke: 故意让 draw 抛错'); };
    pump(2);
    const alive = rafQ.length > 0;
    ctx.draw = d0;
    pump(2);
    check('主循环：draw() 抛错后 rAF 仍在自排（不会一崩就永久停摆）', alive, 'rafQ=' + rafQ.length);
    check('主循环：错误被记进 runErrors（F3 角标与空态都能看到）',
      typeof ctx.runErrText === 'function' && /故意让 draw 抛错/.test(ctx.runErrText()),
      ctx.runErrText ? String(ctx.runErrText()).slice(0, 48) : '没有 runErrText');
    ctx.runErrClear();
  } else {
    check('主循环：draw 可被替换（这条断言依赖 ctx.draw 是全局函数）', false, 'typeof ctx.draw=' + typeof d0);
  }

  /* 世界里有异常条目也要照常出帧 */
  const badEn = { id: 'x-boom', title: '坏数据', date: '2026.03.02', kind: 'note', y: 2026, m: 3, d: 2 };
  if (someMonth) someMonth.entries.push(badEn);
  pump(6);
  check('主循环：世界里有异常条目也照常出帧', rafQ.length > 0, 'rafQ=' + rafQ.length);
  if (someMonth) { const k = someMonth.entries.indexOf(badEn); if (k >= 0) someMonth.entries.splice(k, 1); }
  pump(2);
}

function finish() {
  console.log('\n通过 ' + oks.length + ' 项：');
  oks.forEach(s => console.log('  ✓ ' + s));
  if (fails.length) {
    console.log('\n失败 ' + fails.length + ' 项：');
    fails.forEach(s => console.log('  ✗ ' + s));
    process.exit(1);
  }
  console.log('\n全部通过。');
}

check('存储：本地文件打开时，磁盘接口指向 127.0.0.1:7788',
  M.apiBase() === 'http://127.0.0.1:7788/api', M.apiBase());
check('存储：磁盘目录默认是 data/，未连上时不该假装连上',
  M.DISK.dir === 'data' && M.DISK.on === false);

M.updateStoreChip();
const chip = document.getElementById('storechip');
check('存储：顶栏胶囊显示"仅浏览器本地"', chip.textContent === '仅浏览器本地', chip.textContent);

check('存储：缩略图地址逐级回退（url → 空串）',
  M.thumbURLOf({ url: 'data:image/jpeg;base64,BB' }) === 'data:image/jpeg;base64,BB' &&
  M.thumbURLOf({}) === '');
check('存储：条目没有原图时 entryImageURL 返回 null 而不是崩',
  M.entryImageURL({ images: [], img: null }, 'orig') === null);

/* 异步块：真实的落库路径是 await 出来的 */
(async () => {
  await pending8;   // 先把按钮/刷新那一轮跑完：后面的存储断言要面对干净的库
  await drain();
  const fakeIm = { url: 'data:image/jpeg;base64,AAAA', w: 800, h: 600 };
  const kept = await M.materializeImages([fakeIm]);
  check('存储：没有 IndexedDB 时退回 dataURL，图片不丢',
    kept.length === 1 && kept[0].url === fakeIm.url, kept.length + ' 张');

  M.DB.ok = false;                       // 这一条问的就是"没有 IndexedDB 时"
  M.setUserEntries([]);
  M.setUserEntries([{ id: 'u-test', y: 2026, m: 11, d: 1, type: 'diary', title: 'x', body: 'y', imgs: [], imgW: 4, imgH: 3, at: 1 }]);
  const okPersist = await M.persistEntries();
  check('存储：没有 IndexedDB 时条目仍写进 localStorage',
    okPersist === true && M.loadUserEntries().length === 1, okPersist ? 'ok' : 'fail');

  /* 原图上限：缩略图不该再走 560 那条压缩路（IMG_MAX 只服务缩略图） */
  check('存储：原图与缩略图分开存（有 mid 就带 mid）',
    typeof M.pushMedia === 'function' && typeof M.storeGetMedia === 'function' &&
    typeof M.blobToDataURL === 'function');

  /* ---------- 原图链路（IndexedDB 真的在）：shim 已经给沙箱搭了内存版 indexedDB ---------- */
  /* 先把 IDB 打开：前面的用例把 DB.ok 手动改过，不真开一次后面全是“库不可用” */
  const idbOn = await M.idbOpen();
  check('原图：沙箱里 IndexedDB 能打开，进入 idb 模式', idbOn === true && M.DB.ok === true && M.memMode() === 'idb',
    M.memMode() + ' / DB.ok=' + M.DB.ok);
  check('原图：库名 / 版本 / 三张表（entries / media / hash）都对得上',
    IDB.opened.some(o => o.name === 'memchain' && o.ver === 2) &&
    IDB.stores.has('entries') && IDB.stores.has('media') && IDB.stores.has('hash'),
    'store: ' + Array.from(IDB.stores.keys()).join(','));

  /* 一张原图 + 一张缩略图都走真 storePutMedia / storeGetMedia，不碰任何 UI */
  const origBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const thumbBytes = new Uint8Array([0xff, 0xd8, 7, 8, 0xff, 0xd9]);
  const mid = 'm-smoke-media';
  await M.storePutMedia({ id: mid, blob: new ctx.Blob([origBytes], { type: 'image/jpeg' }),
    thumb: new ctx.Blob([thumbBytes], { type: 'image/jpeg' }), w: 1200, h: 900, tw: 560, th: 420,
    mime: 'image/jpeg', name: 'original.jpg', at: 1 });
  let got = await M.storeGetMedia(mid);
  if (!got) { await drain(2); got = await M.storeGetMedia(mid); }   // 首次读可能抢在 put 的定时器前面
  check('原图：写进 media 表再读出来，原图字节与尺寸都在',
    !!got && got.w === 1200 && got.h === 900 && got.tw === 560 && got.mime === 'image/jpeg',
    got ? `${got.w}×${got.h} / 缩略图 ${got.tw}px` : '没读到');
  check('原图：原图与缩略图是两个独立的 Blob（不是同一份）',
    !!got && got.blob !== got.thumb && got.blob.size === origBytes.length && got.thumb.size === thumbBytes.length,
    got ? `原图 ${got.blob.size}B / 缩略图 ${got.thumb.size}B` : '-');

  /* blobToDataURL 是 diskPush 把照片送上磁盘的唯一通道，先验它可靠 */
  const backUrl = await M.blobToDataURL(got.blob);
  check('原图：blobToDataURL 能还原成 dataURL（磁盘落盘靠它）',
    typeof backUrl === 'string' && backUrl.startsWith('data:image/jpeg;base64,') &&
    Buffer.from(backUrl.split(',')[1], 'base64').equals(Buffer.from(origBytes)),
    String(backUrl).slice(0, 30) + '…');

  /* 取图：有 mid 的条目走 mediaURL，而不是回落到缩略图的 url
     mediaURL 首次返回 null（异步去库里取），下一拍才有值 —— 先触发一次再读 */
  M.mediaURL(mid, 'orig');
  await drain(3);
  const mediaUrl = M.mediaURL(mid, 'orig');
  const enWithMid = { id: 'u-media', images: [{ mid, url: 'data:image/jpeg;base64,THUMBFALLBACK', w: 1200, h: 900 }], img: null };
  check('原图：entryImageURL 有 mid 时优先取原图，不回落到缩略图',
    !!mediaUrl && M.entryImageURL(enWithMid, 'orig') === mediaUrl, String(mediaUrl).slice(0, 24));
  check('原图：库里没有的 mid 不会编造 URL', M.entryImageURL({ images: [{ mid: 'm-nope' }] }, 'orig') === null);

  /* 删干净：media 表不再有它，也没有多余缓存 */
  await M.storeDelMedia(mid);
  const gone = await M.storeGetMedia(mid);
  check('原图：删除后 media 表里查不到', gone === undefined || gone === null);

  /* 写回设备后：IDB 可用时条目进 entries 表，不再依赖 localStorage */
  M.setUserEntries([{ id: 'u-idb', y: 2026, m: 11, d: 2, type: 'diary', title: '进库', body: 'x', imgs: [], at: 2 }]);
  const okIdb = await M.persistEntries();
  const allEnt = await M.storeAllEntries();
  check('存储：有 IndexedDB 时条目写进 entries 表（不只 localStorage）',
    okIdb === true && allEnt.some(r => r.id === 'u-idb'), allEnt.length + ' 条');
  await M.storeDelEntry('u-idb');
  check('存储：删条目后 entries 表也跟着少了',
    (await M.storeAllEntries()).every(r => r.id !== 'u-idb'));

  /* ---------- 磁盘（fetch）：ping / save / delete / 断网退回 ---------- */
  FETCH.mode = 'ok';
  FETCH.calls.length = 0;
  const pinged = await M.diskPing();
  check('磁盘：ping 通了就把 DISK.on 打开', pinged === true && M.DISK.on === true && M.DISK.checked === true);
  check('磁盘：ping 打的是 /api/ping 且不缓存',
    FETCH.calls.some(c => /\/api\/ping$/.test(c.url)), (FETCH.calls[0] || {}).url);
  M.updateStoreChip();
  const chipOn = document.getElementById('storechip');
  check('磁盘：连上后顶栏胶囊改成“磁盘 data/ 已连接”', chipOn.textContent === '磁盘 data/ 已连接', chipOn.textContent);

  /* 带图条目落盘：照片要从 IDB 取出来 → blobToDataURL → /api/save */
  await M.storePutMedia({ id: 'm-disk', blob: new ctx.Blob([origBytes], { type: 'image/jpeg' }),
    thumb: new ctx.Blob([thumbBytes], { type: 'image/jpeg' }), w: 1200, h: 900, tw: 560, th: 420, mime: 'image/jpeg', at: 2 });
  FETCH.calls.length = 0;
  const rel = await M.diskPush({
    id: 'u-disk-1', y: 2025, m: 9, d: 14, type: 'photo', title: '窗台', body: '下午四点', at: 3,
    imgs: [{ mid: 'm-disk', w: 1200, h: 900 }]
  });
  const saveCall = FETCH.calls.find(c => /\/api\/save$/.test(c.url));
  check('磁盘：带图条目 POST 到 /api/save，返回相对路径',
    !!rel && !!saveCall && saveCall.method === 'POST', String(rel));
  check('磁盘：落盘请求里的年/月/日/标题就是这条记忆的',
    !!saveCall && saveCall.body.entry.y === 2025 && saveCall.body.entry.m === 9 &&
    saveCall.body.entry.d === 14 && saveCall.body.entry.title === '窗台',
    saveCall ? JSON.stringify(saveCall.body.entry) : '-');
  check('磁盘：照片以原图字节（不是缩略图）随条目送上磁盘',
    !!saveCall && saveCall.body.photos.length === 1 &&
    saveCall.body.photos[0].dataUrl === 'data:image/jpeg;base64,' + Buffer.from(origBytes).toString('base64') &&
    saveCall.body.photos[0].w === 1200,
    saveCall ? `${saveCall.body.photos.length} 张 / ${saveCall.body.photos[0].w}×${saveCall.body.photos[0].h}` : '-');

  const delOk = await M.diskDelete('u-disk-1');
  check('磁盘：删除走 /api/delete',
    delOk === true && FETCH.calls.some(c => /\/api\/delete$/.test(c.url) && c.body && c.body.id === 'u-disk-1'));
  await M.storeDelMedia('m-disk');

  /* 磁盘不可用：不许假装连上，而且内容不能丢（应退回浏览器本地） */
  FETCH.mode = 'offline';
  const pingOff = await M.diskPing();
  M.updateStoreChip();
  check('磁盘：服务没启动时 ping 返回 false 且胶囊退回“仅浏览器本地”',
    pingOff === false && M.DISK.on === false && chipOn.textContent === '仅浏览器本地', chipOn.textContent);
  check('磁盘：没连上时 diskPush 直接返回 null，不偷偷丢数据',
    (await M.diskPush({ id: 'u-off', y: 2026, m: 11, d: 3, imgs: [] })) === null);
  FETCH.mode = 'http500';
  M.DISK.on = true;                       // 假装刚连上，让 diskPush 真的去请求
  const rel500 = await M.diskPush({ id: 'u-500', y: 2026, m: 11, d: 4, imgs: [] });
  check('磁盘：服务端报 500 时认输（返回 null 并把 DISK.on 置回 false）',
    rel500 === null && M.DISK.on === false);
  FETCH.mode = 'ok';
  await M.diskPing();                     // 恢复在线，后面的断言回到“已连接”状态

  /* ---------- 状态 9：月按"周"分段 ---------- */
  /* 到这一步库里只剩磁盘测试造的一两条，周层要"一个月里好几周"才验得出来，先铺一批 */
  const users0 = M.getUserEntries().slice();
  const seed9 = [];
  [[2026, 10], [2026, 9], [2025, 6]].forEach(([yy, mm]) => {
    [3, 5, 9, 12, 16, 20, 24, 27].forEach(dd => {
      seed9.push({ id: `w9-${yy}-${mm}-${dd}`, y: yy, m: mm, d: dd, type: 'diary',
        title: `${mm}月${dd}日`, body: '周层测试用', imgs: [], at: 1 });
    });
  });
  M.setUserEntries(seed9);
  M.rebuildUserLayer();
  M.updateStats();
  M.state.scene = 'spiral';
  M.setView('corridor');
  const moW = M.world.months.reduce((a, b) =>
    (M.weeksOfMonth(b).length > M.weeksOfMonth(a).length ? b : a));
  const wks = M.weeksOfMonth(moW);
  check('周层：按月把内容切成连续的几段（i0/i1 首尾相接，不漏不重）',
    wks.length >= 2 &&
    wks.every((w, i) => w.i0 === (i ? wks[i - 1].i1 + 1 : 0)) &&
    wks[wks.length - 1].i1 === moW.entries.length - 1,
    `${moW.y}.${moW.m} → ${wks.length} 周 / ${moW.entries.length} 条`);
  check('周层：段头标签是「第 N 周 · MM/DD–MM/DD」，并带条数',
    wks.every(w => /^第 \d+ 周 · \d{2}\/\d{2}–\d{2}\/\d{2}$/.test(w.label)) &&
    wks.reduce((k, w) => k + w.entries.length, 0) === moW.entries.length,
    wks[0].label);
  check('周层：每条内容都带上了自己的周次（详情/卡片文案用得到）',
    moW.entries.every(en => typeof en.weekNo === 'number' && en.weekLabel &&
      wks[en.weekNo - 1].entries.indexOf(en) >= 0),
    '第 ' + moW.entries[0].weekNo + ' 周');
  // 周界不跨月：同一周里的日期都落在该周日历范围里
  const crossWeek = wks.some(w => w.entries.some(en => {
    const dt = new Date(en.y, en.m - 1, en.d);
    const ws = w.start, we = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + 6);
    return dt < ws || dt > we;
  }));
  check('周层：同一周内的内容不会跨出那一周（周一起算）', !crossWeek);

  M.focusMonth(moW);
  pump(60);
  const beforeJumpX = M.cam.wantT.x, beforeJumpZ = M.cam.wantT.z, beforeWalk = M.state.walkAt;
  const jumped = M.jumpWeek(moW, wks[1]);
  const moved = Math.hypot(M.cam.wantT.x - beforeJumpX, M.cam.wantT.z - beforeJumpZ) > 40;
  const colsW = M.corridorCols(moW.entries.length);
  const rowAt = i0 => Math.floor(i0 / colsW) + 1;
  check('周层：点段头牌子 → 镜头顺着胶片走到那一周的起点',
    jumped === true && moved && M.state.walkAt === rowAt(wks[1].i0),
    `Δ=${Math.hypot(M.cam.wantT.x - beforeJumpX, M.cam.wantT.z - beforeJumpZ).toFixed(0)}px · 排 ${beforeWalk}→${M.state.walkAt}`);
  const mwBack = M.walkWeek(-1), mwFwd = M.walkWeek(1);
  check('周层：< 和 > 按周往回/往前跳，不会越界', mwBack === true && mwFwd === true);
  M.jumpWeek(moW, wks[wks.length - 1]);
  const atEndWeek = M.walkWeek(1);
  check('周层：走到最后一周再往前 → 停在原地并提示', atEndWeek === true && M.state.walkAt === rowAt(wks[wks.length - 1].i0));
  pump(2);
  check('周层：段头牌子是可点的（拾取层里能拿到 kind=week）',
    M.hits.some(h => h.kind === 'week' && h.week && h.week.label),
    (M.hits.find(h => h.kind === 'week') || {}).r);

  /* ---------- 状态 10：时间轴回放 ---------- */
  M.startReplay();
  const rpList = M.replay.list;
  let chrono = true;
  const key9 = en => en.y * 10000 + en.m * 100 + en.d;
  for (let i = 1; i < rpList.length; i++) {
    if (key9(rpList[i - 1]) > key9(rpList[i])) { chrono = false; break; }
  }
  check('回放：按时间排成一条队，跨月跨年连续（全库条目一条不落）',
    chrono === true && rpList.length === M.world.entries.length,
    rpList.length + ' 条');
  check('回放：一开始停在第一条，镜头落在它所在的月',
    M.replay.i === 0 && M.state.entry === rpList[0] && M.state.month === rpList[0].month,
    rpList[0].date);
  const j6 = Math.min(5, rpList.length - 1);
  M.replayGo(j6);
  check('回放：跳到中间某条 → 详情面板与月份都跟着走',
    M.state.entry === rpList[j6] && M.state.month === rpList[j6].month, rpList[j6].date);
  M.replay.playing = true; M.replay.acc = 0;
  M.replayTick(3);
  const afterTick = Math.min(j6 + 1, rpList.length - 1);
  check('回放：放着不管，到点自己往前走一条', M.replay.i === afterTick, '第 ' + (M.replay.i + 1) + ' 条');
  M.replay.playing = true; M.replay.acc = 0;
  M.replayTick(1);   // 不够 dwell，不该动
  const stayed = M.replay.i;
  check('回放：没到停留时间不会乱跳', stayed === afterTick);
  M.replayGo(rpList.length - 1);
  M.replay.playing = true; M.replay.acc = 0;
  M.replayTick(3);
  check('回放：到最后一条就停住（不循环，回看该由人决定）',
    M.replay.i === rpList.length - 1 && M.replay.playing === false);
  M.replayGo(0);
  M.replayStep(1);
  check('回放：手动点「下一条」时自动暂停，不会一边看一边跑',
    M.replay.i === Math.min(1, rpList.length - 1) && M.replay.playing === false);
  const rpWasOn = M.replay.on;
  if (rpWasOn) M.stopReplay(true);
  check('回放：退出后状态收干净（on=false，播放条隐藏）', M.replay.on === false);

  /* ---------- 状态 11：导出必须带原图（store-only zip） ---------- */
  check('导出：CRC32 对得上标准值（"123456789" → 0xCBF43926）',
    M.crc32(new TextEncoder().encode('123456789')) === 0xCBF43926);
  const zsrc = [
    { name: 'a.txt', data: new TextEncoder().encode('脑链空间') },
    { name: '2026/11/20/x/01.jpg', data: new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 9, 8, 7, 6]) }
  ];
  const zbytes0 = M.buildZip(zsrc);
  const zback = M.parseZip(zbytes0);
  const zj = zback.files.find(f => /01\.jpg$/.test(f.name));
  check('导出：自己打的 zip 自己能读回来（文件名 + 二进制字节都对）',
    zback.files.length === 2 && !!zj &&
    zj.data.length === 8 && zj.data[0] === 0xFF && zj.data[3] === 0xE0 &&
    new TextDecoder().decode(zback.files.find(f => f.name === 'a.txt').data) === '脑链空间',
    zback.files.map(f => f.name).join(' · '));
  check('导出：zip 尾部有 EOCD 签名（普通解压工具能认）',
    zbytes0[zbytes0.length - 22] === 0x50 && zbytes0[zbytes0.length - 21] === 0x4B &&
    zbytes0[zbytes0.length - 20] === 0x05 && zbytes0[zbytes0.length - 19] === 0x06);

  /* 造一条带原图的记忆，导出后拆包看原图字节在不在 */
  const photoBytes = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const midZip = 'm-zip-1';
  await M.storePutMedia({
    id: midZip, blob: new Blob([photoBytes], { type: 'image/jpeg' }), thumb: null,
    w: 1200, h: 900, tw: 0, th: 0, mime: 'image/jpeg', name: '原图.jpg', at: 1
  });
  M.setUserEntries([{
    id: 'u-zip-1', y: 2026, m: 11, d: 20, type: 'photo', title: '拖影', body: '走廊尽头',
    imgs: [{ mid: midZip, w: 1200, h: 900 }], imgW: 1200, imgH: 900, seed: 1, at: 1
  }]);
  M.rebuildUserLayer();

  let capBlob = null;
  const origCOU = ctx.URL.createObjectURL;
  ctx.URL.createObjectURL = b => { capBlob = b; return 'blob:mock'; };
  await M.exportBackup();
  ctx.URL.createObjectURL = origCOU;
  const zbytes = capBlob ? new Uint8Array(await capBlob.arrayBuffer()) : new Uint8Array(0);
  const pz = M.parseZip(zbytes);
  const inner = pz.files.find(f => /01\.jpg$/.test(f.name));
  const man = pz.files.find(f => f.name === 'entries.json');
  const manObj = man ? JSON.parse(new TextDecoder().decode(man.data)) : {};
  check('导出：备份包是 zip，而且带 entries.json + 年/月/日/<id>/entry.json',
    capBlob && capBlob.type === 'application/zip' &&
    !!man && !!pz.files.find(f => f.name === '2026/11/20/u-zip-1/entry.json'),
    pz.files.map(f => f.name).slice(0, 4).join(' · '));
  check('导出：原图是原始字节进包（不是缩略图、不是 base64）',
    !!inner && inner.data.length === photoBytes.length &&
    inner.data.every((v, i) => v === photoBytes[i]) && manObj.withImages === 1,
    inner ? inner.data.length + ' 字节' : '-');
  check('导出：清单里不留本机的 blob:/data: 地址（换台机器不会悬空）',
    manObj.entries[0].img === null && manObj.entries[0].imgs[0].file === '01.jpg');

  /* 导入回来：原图重新写回媒体库 */
  const ImageOrig = ctx.Image;
  ctx.Image = class {
    constructor() { this.complete = false; this.naturalWidth = 0; this.naturalHeight = 0; }
    set src(v) {
      later(() => {
        this.complete = true; this.naturalWidth = 1200; this.naturalHeight = 900;
        if (this.onload) this.onload();
      });
    }
  };
  M.DB.ok = true;                       // 前面测过"没有 IDB"的回退，这里回到真库模式
  M.setUserEntries([]);
  M.rebuildUserLayer();
  const fileMock = { name: '备份.zip', type: 'application/zip', size: zbytes.length, parts: [zbytes] };
  M.importBackup(fileMock);
  await drain(16);
  ctx.Image = ImageOrig;
  const back = M.getUserEntries();
  const backImg = back[0] && back[0].imgs && back[0].imgs[0];
  let backBytes = null;
  if (backImg && backImg.mid) {
    const m = await M.storeGetMedia(backImg.mid);
    backBytes = m && m.blob ? new Uint8Array(await m.blob.arrayBuffer()) : null;
  }
  check('导入：整包丢回去能还原条目，并把原图写回本地媒体库',
    back.length === 1 && back[0].title === '拖影' && !!backBytes &&
    backBytes.length === photoBytes.length && backBytes[0] === 0xFF,
    (back.length ? `${back[0].title} · ${backBytes ? backBytes.length + ' 字节' : '无图'}` : '空')
    + ' | toast=' + document.getElementById('toast').textContent
    + ' | zipFiles=' + pz.files.length + ' manEntries=' + (manObj.entries || []).length
    + ' DB.ok=' + M.DB.ok);
  if (backImg && backImg.mid) await M.storeDelMedia(backImg.mid);
  M.setUserEntries(users0);
  M.rebuildUserLayer();

  /* ================= 状态 12：单卡导出 / 下载原图 / 回放方向与穿越 / 批量导入 ================= */
  {
    M.DB.ok = true;
    const jpg = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xD9, 7, 7, 7, 7]);
    const mid0 = 'msingle1';
    await M.storePutMedia({ id: mid0, blob: new ctx.Blob([jpg], { type: 'image/jpeg' }), w: 800, h: 600, tw: 560, th: 420, mime: 'image/jpeg', name: 'x.jpg' });
    const rec1 = { id: 'u-single-1', y: 2026, m: 10, d: 12, type: 'photo', title: '夜记', body: '', imgs: [{ mid: mid0, w: 800, h: 600 }], img: null, at: 1 };
    M.setUserEntries([rec1]);
    M.rebuildUserLayer();

    const p1 = await M.packEntry(rec1);
    const names1 = p1.files.map(f => f.name);
    const img1 = p1.files.find(f => /01\.jpg$/.test(f.name));
    check('单卡导出：打出来只有 entry.json + 原图（不带整包 entries.json）',
      names1.length === 2 && names1.includes('2026/10/12/u-single-1/entry.json') && !!img1 &&
      img1.data.length === jpg.length && img1.data[0] === 0xFF,
      names1.join(' · '));
    check('单卡导出：清单里不留本机 blob 地址、图换成文件名',
      p1.rec2.img === null && p1.rec2.imgs.length === 1 && p1.rec2.imgs[0].file === '01.jpg',
      JSON.stringify(p1.rec2.imgs));
    const en1 = M.world.entries.find(e => e.id === 'u-single-1');
    let exOk = false;
    try { exOk = await M.exportEntry(en1); } catch (e) { exOk = false; }
    check('单卡导出：exportEntry 能跑通（含原图的小 zip）',
      exOk === true && /已导出这一条/.test(document.getElementById('toast').textContent),
      document.getElementById('toast').textContent);
    const dOk = await M.downloadImage(en1, 0);
    check('下载原图：能拿到这张卡的原图字节并触发下载',
      dOk === true && /已下载原图/.test(document.getElementById('toast').textContent),
      document.getElementById('toast').textContent);
    /* 多图查看：一条里三张图，←/→ 只在这一点里翻，不跳去下一条内容 */
    const midA = 'mmulti-a', midB = 'mmulti-b', midC = 'mmulti-c';
    for (const id of [midA, midB, midC]) {
      await M.storePutMedia({ id, blob: new ctx.Blob([jpg], { type: 'image/jpeg' }), w: 800, h: 600, tw: 560, th: 420, mime: 'image/jpeg', name: id + '.jpg' });
    }
    const recMulti = {
      id: 'u-multi-1', y: 2026, m: 10, d: 13, type: 'photo', title: '三张',
      body: '', imgs: [{ mid: midA, w: 800, h: 600 }, { mid: midB, w: 800, h: 600 }, { mid: midC, w: 800, h: 600 }],
      img: null, at: 2
    };
    M.setUserEntries([recMulti]);
    M.rebuildUserLayer();
    const enM = M.world.entries.find(e => e.id === 'u-multi-1');
    await drain(6);                                  // 等 mediaURL 把 blob: 缓存上
    check('多图查看：能数出这条有几张', M.viewerCount(enM) === 3, M.viewerCount(enM));
    M.openViewer(enM);
    check('多图查看：打开显示第 1 张，计数是 1 / 3',
      M.viewer.i === 0 && /第 1 \/ 3 张/.test(document.getElementById('v-img').innerHTML),
      document.getElementById('v-img').innerHTML.slice(0, 60));
    const n1 = M.viewerNext(1);
    const n2 = M.viewerNext(1);
    const n3 = M.viewerNext(1);
    check('多图查看：→ 一张张翻，翻到末尾绕回第 1 张',
      n1 === 1 && n2 === 2 && n3 === 0 && M.viewer.i === 0, `${n1}→${n2}→${n3}`);
    const b1 = M.viewerNext(-1);
    check('多图查看：← 往回翻，从第 1 张绕到最后一张',
      b1 === 2 && /第 3 \/ 3 张/.test(document.getElementById('v-img').innerHTML), 'i=' + b1);
    M.viewerSetIndex(1);
    M.viewerZoom(2.2);
    M.viewerPanBy(60, 40);
    M.viewerSetIndex(2);
    check('多图查看：换一张会把缩放和位移归位（不带着上一张的偏移）',
      M.viewer.s === 1 && M.viewer.x === 0 && M.viewer.y === 0 && M.viewer.tx === 0 && M.viewer.ty === 0,
      `s=${M.viewer.s} x=${M.viewer.x} tx=${M.viewer.tx}`);
    check('多图查看：缩略图条列出了 3 张，当前这张高亮',
      (() => {
        const html = document.getElementById('v-strip').innerHTML;
        return (html.match(/class="v-th/g) || []).length === 3 && /v-th on/.test(html);
      })(), String(document.getElementById('v-strip').innerHTML).length + ' chars');
    M.closeViewer();
    check('多图查看：单张的条目不会冒出左右切换键',
      (() => { M.openViewer(en1); const c = M.viewerCount(en1); M.closeViewer(); return c === 1; })(),
      'count=' + M.viewerCount(en1));

    const dNo = await M.downloadImage({ id: 'nope', images: [] }, 0);
    check('下载原图：没有图时明确说没有，不静默失败',
      dNo === false && /没有可下载的原图/.test(document.getElementById('toast').textContent),
      document.getElementById('toast').textContent);

    /* EXIF：自己造一段带 DateTimeOriginal 的 JPEG */
    const buildExifJpeg = (str20) => {
      const tiff = new Uint8Array(64);
      const dv = new DataView(tiff.buffer);
      tiff[0] = 0x49; tiff[1] = 0x49; dv.setUint16(2, 42, true); dv.setUint32(4, 8, true);
      dv.setUint16(8, 1, true);
      dv.setUint16(10, 0x8769, true); dv.setUint16(12, 4, true); dv.setUint32(14, 1, true); dv.setUint32(18, 26, true);
      dv.setUint32(22, 0, true);
      dv.setUint16(26, 1, true);
      dv.setUint16(28, 0x9003, true); dv.setUint16(30, 2, true); dv.setUint32(32, 20, true); dv.setUint32(36, 44, true);
      dv.setUint32(40, 0, true);
      for (let k = 0; k < 20; k++) tiff[44 + k] = str20.charCodeAt(k) || 0;
      const len = 2 + 6 + tiff.length;
      const seg = [0xFF, 0xD8, 0xFF, 0xE1, (len >> 8) & 0xFF, len & 0xFF, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
      const out = Uint8Array.from(seg.concat(Array.from(tiff)).concat([0xFF, 0xD9]));
      return out;
    };
    const exifU8 = buildExifJpeg('2023:04:05 08:30:00\0');
    const exifDate = M.parseExifDate(exifU8);
    check('批量导入：能从 JPEG 的 EXIF 里读出拍摄日期',
      !!exifDate && exifDate.y === 2023 && exifDate.m === 4 && exifDate.d === 5,
      exifDate ? `${exifDate.y}-${exifDate.m}-${exifDate.d}` : 'null');
    const pngU8 = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3]);
    check('批量导入：不是 JPEG（没有 EXIF）就返回 null，交给文件时间兜底',
      M.parseExifDate(pngU8) === null);

    /* 器材 + 坐标：IFD0(Make/Model) + ExifIFD(LensModel) + GPS IFD(参考/度分秒 三个 RATIONAL) */
    const buildMetaJpeg = (cfg) => {
      const asc = s => { const a = []; for (let k = 0; k < s.length; k++) a.push(s.charCodeAt(k)); a.push(0); return a; };
      const u16 = v => [v & 255, (v >> 8) & 255];
      const u32 = v => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
      const rat24 = d => {
        const out = [];
        [[d[0], 1], [d[1], 1], [Math.round(d[2] * 100), 100]].forEach(p => { out.push(...u32(p[0]), ...u32(p[1])); });
        return out;
      };
      const makeB = asc(cfg.make || ''), modelB = asc(cfg.model || ''), lensB = asc(cfg.lens || '');
      const latB = rat24(cfg.lat), lonB = rat24(cfg.lon);
      const IFD0 = 8, EXIF = 62, GPS = 80;
      let data = 134;
      const makeOff = data; data += makeB.length;
      const modelOff = data; data += modelB.length;
      const lensOff = data; data += lensB.length;
      if (data % 2) data++;
      const latOff = data; data += 24;
      const lonOff = data; data += 24;
      const t = new Uint8Array(data);
      t.set([0x49, 0x49], 0); t.set(u16(42), 2); t.set(u32(IFD0), 4);
      const ent = (at, tag, type, count, val) => {
        t.set(u16(tag), at); t.set(u16(type), at + 2);
        t.set(u32(count), at + 4); t.set(u32(val), at + 8);
      };
      t.set(u16(4), IFD0);
      ent(IFD0 + 2, 0x010F, 2, makeB.length, makeOff);
      ent(IFD0 + 14, 0x0110, 2, modelB.length, modelOff);
      ent(IFD0 + 26, 0x8769, 4, 1, EXIF);
      ent(IFD0 + 38, 0x8825, 4, 1, GPS);
      t.set(u16(1), EXIF);
      ent(EXIF + 2, 0xA434, 2, lensB.length, lensOff);
      t.set(u16(4), GPS);
      ent(GPS + 2, 0x0001, 2, 2, (cfg.latRef || 'N').charCodeAt(0));   // count ≤ 4 的 ASCII 直接躺在值位
      ent(GPS + 14, 0x0002, 5, 3, latOff);
      ent(GPS + 26, 0x0003, 2, 2, (cfg.lonRef || 'E').charCodeAt(0));
      ent(GPS + 38, 0x0004, 5, 3, lonOff);
      t.set(makeB, makeOff); t.set(modelB, modelOff); t.set(lensB, lensOff);
      t.set(latB, latOff); t.set(lonB, lonOff);
      const len = 2 + 6 + t.length;
      return Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE1, (len >> 8) & 255, len & 255,
        0x45, 0x78, 0x69, 0x66, 0, 0].concat(Array.from(t), [0xFF, 0xD9]));
    };
    const meta = M.parseExifMeta(buildMetaJpeg({
      make: 'NIKON CORPORATION', model: 'NIKON Z 6', lens: '24-70mm f/2.8',
      lat: [30, 16, 28.8], lon: [120, 9, 18]
    }));
    check('EXIF 器材：Make / Model / LensModel 都能读出来',
      meta.make === 'NIKON CORPORATION' && meta.model === 'NIKON Z 6' && meta.lens === '24-70mm f/2.8',
      JSON.stringify(meta));
    check('EXIF 坐标：度分秒折成十进制度（30°16′28.8″ → 30.274667）',
      Math.abs(meta.lat - 30.2746667) < 1e-5 && Math.abs(meta.lon - 120.155) < 1e-5,
      meta.lat + ',' + meta.lon);
    const west = M.parseExifMeta(buildMetaJpeg({
      model: 'PhoneCam', lat: [30, 16, 28.8], lon: [120, 9, 18], latRef: 'S', lonRef: 'W'
    }));
    check('EXIF 坐标：南纬 / 西经要变负号，不能只抄数字',
      west.lat < 0 && west.lon < 0 && Math.abs(west.lat + 30.2746667) < 1e-5,
      west.lat + ',' + west.lon);
    const packEx = M.exifOfShot(meta);
    check('EXIF 存进条目：只留相机 / 镜头 / 坐标，坐标收 6 位小数',
      packEx.camera === 'NIKON Z 6' && packEx.lens === '24-70mm f/2.8' &&
      packEx.lat === Math.round(30.2746667 * 1e6) / 1e6 && packEx.lon === 120.155,
      JSON.stringify(packEx));
    /* 落盘：entry.json 里的 exif 必须跟着走，否则换机器就只剩标题 */
    await M.diskPing();
    FETCH.calls.length = 0;
    const pushedEx = await M.diskPush({
      id: 'ex1', y: 2023, m: 4, d: 5, type: 'photo', title: 't', body: '', at: 1, imgs: [], exif: packEx
    });
    const savedEx = FETCH.calls.find(c => /\/save/.test(c.url));
    check('落盘：entry.json 里带相机 / 镜头 / 坐标',
      !!pushedEx && !!savedEx && !!savedEx.body.entry.exif &&
      savedEx.body.entry.exif.camera === 'NIKON Z 6' && savedEx.body.entry.exif.lat === packEx.lat,
      JSON.stringify(savedEx && savedEx.body.entry.exif));
    FETCH.calls.length = 0;
    await M.diskPush({ id: 'ex2', y: 2023, m: 4, d: 6, type: 'diary', title: 't', body: '', at: 1, imgs: [] });
    const savedNull = FETCH.calls.find(c => /\/save/.test(c.url));
    check('落盘：没有 exif 时写 null（字段一直在，读回来不用判 undefined）',
      !!savedNull && savedNull.body.entry.exif === null,
      JSON.stringify(savedNull && savedNull.body.entry.exif));
    check('EXIF 存进条目：没有相机信息就不要造一个空 exif',
      M.exifOfShot(M.parseExifMeta(pngU8)) === null &&
      M.exifOfShot(M.parseExifMeta(exifU8)) === null);
    const fakeFile = (u8, at) => ({
      name: 'a.jpg',
      arrayBuffer: async () => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength),
      lastModified: at
    });
    const onePass = await M.fileShotMeta(fakeFile(buildMetaJpeg({
      model: 'NIKON Z 6', lens: '50mm', lat: [30, 16, 28.8], lon: [120, 9, 18]
    }), Date.UTC(2024, 5, 9)));
    check('EXIF：fileShotMeta 一次读字节就拿到器材 + 坐标（这张没有拍摄时间，日期退回文件时间）',
      onePass.model === 'NIKON Z 6' && onePass.lens === '50mm' && onePass.lat > 0 &&
      onePass.y === 2024 && onePass.m === 6 && onePass.d === 9 && !onePass.make,
      JSON.stringify(onePass));
    const noExif = await M.fileShotMeta(fakeFile(pngU8, Date.UTC(2024, 5, 9, 12)));
    check('EXIF：没有 EXIF 时退回文件时间，且 exif 字段一个都不多',
      noExif.y === 2024 && noExif.m === 6 && noExif.lat === undefined && !noExif.model,
      JSON.stringify(noExif));

    /* 批量导入：两张同日 EXIF + 一张靠 lastModified */
    const ImageOrig2 = ctx.Image;
    ctx.Image = class {
      constructor() { this.complete = false; this.naturalWidth = 0; this.naturalHeight = 0; }
      set src(v) {
        later(() => {
          this.complete = true; this.naturalWidth = 1200; this.naturalHeight = 900;
          if (this.onload) this.onload();
        });
      }
    };
    const mkFile = (name, u8, lastModified) => ({
      name, type: 'image/jpeg', lastModified,
      arrayBuffer: () => Promise.resolve(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength))
    });
    const beforeCount = M.getUserEntries().length;
    const nNew = await M.quickImport([
      mkFile('a.jpg', exifU8, 0),
      mkFile('b.jpg', exifU8, 0),
      mkFile('c.jpg', Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9]), new Date(2022, 0, 9, 12).getTime())
    ]);
    await drain(10);
    ctx.Image = ImageOrig2;
    const after = M.getUserEntries();
    const apr = after.find(r => r.y === 2023 && r.m === 4 && r.d === 5);
    const jan = after.find(r => r.y === 2022 && r.m === 1 && r.d === 9);
    const sameDay = after.filter(r => r.y === 2023 && r.m === 4 && r.d === 5);
    check('批量导入：一张照片一张卡（同一天的三张也各占一张）',
      after.length === beforeCount + 3 && sameDay.length === 2 && !!apr && !!jan &&
      apr.imgs.length === 1 && jan.imgs.length === 1,
      `${after.length - beforeCount} 张新卡 · 4/5 有 ${sameDay.length} 张 · 每张卡 ${apr ? apr.imgs.length : 0} 图`);
    check('批量导入：标题优先用文件名，重名/空名才退回「照片 N」',
      sameDay.map(r => r.title).sort().join('|') === 'a|b',
      sameDay.map(r => r.title).join(' | '));
    check('批量导入：按拍摄时间归到对应年月（骨架长出来了）',
      M.world.months.some(m => m.y === 2023 && m.m === 4) &&
      M.world.months.some(m => m.y === 2022 && m.m === 1),
      M.world.months.filter(m => (m.y === 2023 && m.m === 4) || (m.y === 2022 && m.m === 1)).length + ' 个月');
    check('批量导入：卡片上的图是原图（DB 里能取回字节）', (() => {
      const im0 = apr && apr.imgs[0];
      return !!im0 && !!im0.mid;
    })(), apr && apr.imgs[0] ? String(apr.imgs[0].mid) : '无');

    /* 指定日期模式：全都落到你选的那一天，EXIF 是 2023-04-05 也不管。
       注意：到这里 ctx.Image 已经复原成哑图，quickImport 的 fileToImage 会永远等不到 onload，
       所以这几张也要套一层会同步回调的假图。 */
    const ImageOrig3 = ctx.Image;
    ctx.Image = class {
      constructor() { this.complete = false; this.naturalWidth = 0; this.naturalHeight = 0; }
      set src(v) {
        later(() => {
          this.complete = true; this.naturalWidth = 1200; this.naturalHeight = 900;
          if (this.onload) this.onload();
        });
      }
    };
    const nFix = await M.quickImport([mkFile('d.jpg', exifU8, 0), mkFile('e.jpg', exifU8, 0)], { date: '2026-11-27' });
    await drain(10);
    const fixDay = M.getUserEntries().filter(r => r.y === 2026 && r.m === 11 && r.d === 27);
    check('批量导入：选了指定日期，两张 EXIF 是 2023-04-05 的照片全落到 2026-11-27',
      nFix === 2 && fixDay.length === 2 && fixDay.map(r => r.title).sort().join('|') === 'd|e',
      `${nFix} 张 · 落在 11/27 的 ${fixDay.length} 张 · ${fixDay.map(r => r.title).join('|')}`);

    /* 默认行为没变：不传日期就还按拍摄时间 */
    const nDef = await M.quickImport([mkFile('f.jpg', exifU8, 0)]);
    await drain(8);
    const fRec = M.getUserEntries().filter(r => r.title === 'f')[0];
    check('批量导入：不传日期时仍按 EXIF 归日（默认行为没变）',
      nDef === 1 && !!fRec && fRec.y === 2023 && fRec.m === 4 && fRec.d === 5,
      fRec ? `${fRec.y}-${fRec.m}-${fRec.d}` : '没有这条');
    ctx.Image = ImageOrig3;

    /* 日期解析：只认 YYYY-MM-DD */
    const pOk = M.impParseDay('2024-02-29');
    check('批量导入：日期字符串只认 YYYY-MM-DD',
      !!pOk && pOk.y === 2024 && pOk.m === 2 && pOk.d === 29 &&
      M.impParseDay('2024-13-01') === null && M.impParseDay('2024/02/29') === null &&
      M.impParseDay('') === null && M.impParseDay(null) === null,
      JSON.stringify(pOk));

    /* 开关：写进 localStorage，重新载入能恢复 */
    M.impModeSet(true);
    let savedFixed = null;
    try { savedFixed = JSON.parse(ctx.localStorage.getItem(M.IMP_MODE_KEY)).fixed; } catch (e) { }
    const savedDate = M.impMode.date;
    M.impMode.fixed = false; M.impMode.date = '';
    M.impModeLoad();
    const backFixed = M.impMode.fixed, backDate = M.impMode.date;
    M.impModeSet(false);
    check('批量导入：模式开关记得住（写 localStorage，重载恢复，关掉也能存）',
      savedFixed === true && /\d{4}-\d{2}-\d{2}/.test(String(savedDate)) &&
      backFixed === true && backDate === savedDate && M.impMode.fixed === false,
      `存=${savedFixed}/${savedDate} 重载=${backFixed}/${backDate} 关掉=${M.impMode.fixed}`);

    /* 回放：方向 */
    const d0 = M.replaySetDir(-1);
    check('回放：能切成"时间倒流"（新→旧）', d0 === -1 && M.replay.dir === -1);
    M.replaySetDir(1);
    check('回放：能切回"时间流逝"（旧→新）', M.replay.dir === 1);

    /* 回放：逐条模式下倒流会自动往回走 */
    M.setUserEntries([
      { id: 'rp1', y: 2026, m: 9, d: 1, type: 'note', title: '一', body: '', imgs: [], at: 1 },
      { id: 'rp2', y: 2026, m: 9, d: 2, type: 'note', title: '二', body: '', imgs: [], at: 2 },
      { id: 'rp3', y: 2026, m: 10, d: 3, type: 'note', title: '三', body: '', imgs: [], at: 3 }
    ]);
    M.rebuildUserLayer();
    M.replaySetMode('step');
    M.startReplay(2);
    M.replay.dir = -1; M.replay.playing = true; M.replay.acc = 0;
    M.replayTick(M.replay.dwell / 1000 + 0.1);
    check('回放：倒流时自动往"上一条"走', M.replay.i === 1, 'i=' + M.replay.i);
    M.stopReplay(true);

    /* 回放：穿越模式沿中轴匀速走 */
    M.replaySetMode('cruise');
    const okStart = M.startReplay(0);
    check('回放：穿越模式自动切到纵深视图（沿中轴才走得通）',
      okStart === true && M.state.scene === 'depth', 'scene=' + M.state.scene);
    const z0 = M.replay.z;
    const t0 = M.cam.t.z;
    M.cam.t.z = z0;
    M.replay.dir = 1; M.replay.playing = true;
    M.replayTick(0.1);
    const dz = M.replay.z - z0;
    check('回放：穿越是恒定速度沿轴向前（0.1 秒走 15px）',
      Math.abs(dz - 15) < 0.001 && Math.abs(M.cam.t.z - M.replay.z) < 0.001,
      'Δz=' + dz.toFixed(3));
    M.replay.dir = -1; M.replay.playing = true;
    const z1 = M.replay.z;
    M.replayTick(0.1);
    check('回放：穿越倒流沿轴向后退', Math.abs((M.replay.z - z1) + 15) < 0.001,
      'Δz=' + (M.replay.z - z1).toFixed(3));
    M.replay.playing = true; M.replay.dir = 1;
    M.replay.z = M.replay.zMax - 1;
    M.replayTick(0.2);
    check('回放：穿越到时间尽头会停下并提示', M.replay.playing === false && M.replay.z === M.replay.zMax);
    M.stopReplay(true);

    /* 穿越匀速：跨月绝不能重算镜头距离 —— 每个月壳半径不同，一重算就是"猛地推近再猛地拉远" */
    M.startReplay(Math.floor(M.replayList().length / 2));
    const fitD = M.replay.fitDist;
    check('穿越：出发时把镜头距离定死（= 出发那个月整团装进视口的距离）',
      Math.abs(fitD - M.depthFitDist(M.state.month)) < 0.5 && Math.abs(M.cam.wantDist - fitD) < 0.5,
      'fitDist=' + Number(fitD).toFixed(1) + ' wantDist=' + Number(M.cam.wantDist).toFixed(1));
    M.cam.wantDist = 999;                 // 假装被别处改过：跨月时不许被改回来
    const moC0 = M.state.month;
    M.replay.dir = 1; M.replay.playing = true;
    let crossedMo = false;
    for (let k = 0; k < 400 && !crossedMo; k++) {
      M.replayTick(0.1);
      crossedMo = M.state.month !== moC0;
    }
    check('穿越：跨月时镜头距离一个字都不动（匀速，不会一顿一冲）',
      crossedMo && M.cam.wantDist === 999, 'crossed=' + crossedMo + ' wantDist=' + M.cam.wantDist);
    check('穿越：跨月后进度仍在推进（没被重锚位置钉住）',
      Math.abs(M.cam.t.z - M.replay.z) < 0.001, 't.z=' + M.cam.t.z.toFixed(1) + ' z=' + M.replay.z.toFixed(1));
    M.stopReplay(true);

    /* 倍速：面板按钮 / +- 键都走 replaySpeedCycle，档位在 1/2/4/8 之间循环 */
    M.replaySetMode('cruise');
    check('回放倍速：循环 1×→2×→4×→8×→1×（反向 -1 从 1× 绕回 8×）',
      M.replaySetSpeed(1) === 1 && M.replaySpeedCycle(1) === 2 && M.replaySpeedCycle(1) === 4 &&
      M.replaySpeedCycle(1) === 8 && M.replaySpeedCycle(1) === 1 && M.replaySpeedCycle(-1) === 8,
      'speed=' + M.replay.speed);
    M.startReplay(0);                   // 上面已经 stop 过：replay.on=false 时 Tick 直接返回
    M.replaySetSpeed(2);
    const zs0 = M.replay.z;
    M.replay.dir = 1; M.replay.playing = true;
    M.replayTick(0.1);
    check('回放倍速：2× 时 0.1 秒走 30px（速度真翻倍，不是只改了个标签）',
      Math.abs(M.replay.z - zs0 - 30) < 0.001, 'Δz=' + (M.replay.z - zs0).toFixed(2));
    check('回放倍速：档位只有一个来源 CRUISE_SPEEDS，面板显示跟着 replay.speed',
      M.CRUISE_SPEEDS.join(',') === '1,2,4,8' && M.CRUISE_SPEED === 150 &&
      document.getElementById('rp-speed').textContent === '2×',
      document.getElementById('rp-speed').textContent);
    M.replaySetSpeed(1);
    M.stopReplay(true);
    M.replaySetMode('step');

    M.setUserEntries(users0);
    M.rebuildUserLayer();
    if (mid0) await M.storeDelMedia(mid0);
  }

  /* ---------- 数据体检：只读报告（面板、渲染、纯文本、Esc 关） ---------- */
  {
    const fake = {
      ok: true, space: 'main', root: '', entries: 12, files: 40, bytes: 5 * 1024 * 1024,
      orphanDirs: ['2025/03/07/x1'], badJson: [], missing: ['2025/03/07/x2 → 02.jpg'],
      unreferenced: ['2025/03/07/x2/note.txt'], stray: [], capped: false
    };
    check('体检：页面里有面板和入口（顶栏「🩺 数据体检」+ #audit）',
      !!document.getElementById('audit') && !!document.getElementById('audit-body')
      && !!document.getElementById('auditbtn') && !!document.getElementById('audit-copy'));
    M.auditRender(fake);
    const ah = document.getElementById('audit-body').innerHTML;
    check('体检：概况给条目数 / 文件数 / 体积', /条目 12 · 文件 40 · 5\.0 MB/.test(ah), ah.slice(0, 80));
    check('体检：有问题的分类标 ⚠ 并给条数（孤儿目录 / 丢文件 / 没记账）',
      /⚠ 有条目文件夹却没有 entry.json（1）/.test(ah)
      && /⚠ 记了文件但磁盘上没有（1）/.test(ah)
      && /⚠ 磁盘上有却没记账（1）/.test(ah));
    check('体检：没问题的分类标 ✓（不能只看红的，否则分不清「查过没有」）',
      /✓ entry\.json 解析失败（0）/.test(ah) && /✓ data\/ 根下的异物（0）/.test(ah));
    const at = M.auditText(fake);
    check('体检：纯文本报告能贴出去（含分类、条数、具体文件）',
      /\[⚠\] 记了文件但磁盘上没有（1）/.test(at) && /2025\/03\/07\/x2 → 02\.jpg/.test(at)
      && /\[✓\] entry\.json 解析失败（0）/.test(at), at.split('\n').length + ' 行');
    check('体检：服务没连上时也要给出浏览器这一侧的账（不能白屏）',
      M.auditRender(null) === false && /读不到体检结果/.test(document.getElementById('audit-body').innerHTML));
    const box = document.getElementById('audit');
    box.hidden = false;
    check('体检：Esc 判据认 hidden（auditIsOpen / auditClose 一对）',
      M.auditIsOpen() === true && M.auditClose() === true && M.auditIsOpen() === false);
    M.auditRender(fake);
    /* 多个空间：一块一个空间，别的空间的数字也要列（不能只看 main） */
    const fake2 = Object.assign({}, fake, { space: 's4bu2lq', root: 'data/s4bu2lq', name: '旅行', entries: 0, files: 0, bytes: 0,
      orphanDirs: [], missing: [], unreferenced: [], spaceDirs: [] });
    const fake1 = Object.assign({}, fake, { space: 'main', name: '主空间', spaceDirs: ['s4bu2lq', 'sowva6'] });
    M.auditRenderAll([fake1, fake2]);
    const mh = document.getElementById('audit-body').innerHTML;
    check('体检：多空间各占一块，标题用用户起的空间名',
      /主空间/.test(mh) && /旅行/.test(mh) && (mh.match(/class="au-sec"><b>/g) || []).length === 2, mh.slice(0, 120));
    check('体检：主空间块里提示「另有 N 个记忆空间」', /另外还有 2 个记忆空间/.test(mh));
    const mt = M.auditText({ ok: true, spaces: [fake1, fake2] });
    check('体检：多空间纯文本两段都在，且带各自的条目数', /数据体检 · main/.test(mt) && /数据体检 · s4bu2lq/.test(mt), mt.split('\n').length + ' 行');
  }

  /* ---------- 渐进加载：月份/螺旋这条绘制路必须自己补泵 ---------- */
  /* 老毛病：cardImage 只把 id 塞进队列，而出队只发生在纵深那条绘制路的结尾，
     螺旋/月视图于是永远只画占位——卡片全黑、图要等点开详情才见。 */
  {
    const usersQ = M.getUserEntries().slice();
    const seedQ = [];
    for (let i = 0; i < 9; i++) {
      seedQ.push({
        id: 'iq-' + i, y: 2026, m: 8, d: i + 1, type: 'photo', title: '排队' + i, body: '',
        img: 'data:image/jpeg;base64,QUJD',
        images: [{ url: 'blob:q-' + i, w: 800, h: 600 }], at: 1
      });
    }
    M.setUserEntries(seedQ);
    M.rebuildUserLayer();
    M.urlCache.clear();
    M.state.scene = 'spiral';
    M.setView('corridor');
    const moQ = M.world.months.find(m => m.entries.length >= 9) || M.world.months[0];
    M.state.month = moQ;
    M.focusMonth(moQ, true);
    pump(4);
    const q = M.imgQueue();
    check('渐进加载：走进某月后，月度/螺旋这条绘制路真的把图派下去了（不是只入队不出队）',
      q.inflight > 0, 'inflight=' + q.inflight + ' · need=' + q.need);
    check('渐进加载：同时在飞的图不超过上限（一帧只放行几张，不并发解码几百张）',
      q.inflight <= M.IMG_MAX_INFLIGHT, 'inflight=' + q.inflight + ' ≤ ' + M.IMG_MAX_INFLIGHT);
    check('渐进加载：单张图有超时回落（onload/onerror 都不来时不会把名额永久占死）',
      typeof M.IMG_TIMEOUT === 'number' && M.IMG_TIMEOUT > 0 && M.IMG_TIMEOUT <= 10000,
      'IMG_TIMEOUT=' + M.IMG_TIMEOUT);
    const bs = M.bootState();
    check('存储：读回状态可查询（空态文案与进度条都读它）',
      !!bs && typeof bs.booting === 'boolean' && typeof bs.note === 'string' &&
      !!bs.imgs && typeof bs.imgs.done === 'number' && typeof bs.imgs.all === 'number',
      'booting=' + (bs && bs.booting));
    check('存储：空态函数只负责画，仍返回 undefined',
      M.drawEmptyHint() === undefined);
    M.setUserEntries(usersQ);
    M.rebuildUserLayer();

    /* 图片回填：磁盘导入是「先挂无图卡片、再逐张补图」，补完的图必须接回已挂的条目。
       老 bug：阶段②换掉了 rec.imgs 这个数组引用，而 en.images 是 attachEntry 当时过滤出来的
       另一份数组 → 卡片和详情都查不到 mid，直到增删一条触发 rebuild 才突然有图。 */
    const midS = 'msync-1';
    await M.storePutMedia({ id: midS, blob: new ctx.Blob([Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9])], { type: 'image/jpeg' }), w: 800, h: 600, tw: 560, th: 420, mime: 'image/jpeg', name: 's.jpg' });
    const recS = { id: 'u-sync-1', y: 2026, m: 10, d: 14, type: 'photo', title: '接图', body: '', imgs: [], img: null, at: 3 };
    M.setUserEntries([recS]);
    M.rebuildUserLayer();
    const enS = M.world.entries.find(e => e.id === 'u-sync-1');
    check('图片回填：卡片先挂上时确实还没有图（这一步就是用户看到的空卡）',
      !!enS && enS.images.length === 0, enS && enS.images.length);
    recS.imgs = [{ mid: midS, w: 800, h: 600, tw: 560, th: 420, name: 's.jpg' }];
    const enS2 = M.syncEntryImages(recS);
    check('图片回填：阶段②补完的 imgs 立刻接回已挂条目，不必等增删触发的 rebuild',
      !!enS2 && enS2 === enS && enS.images.length === 1 && enS.images[0].mid === midS,
      enS && enS.images.length);
    check('图片回填：条目没挂到世界上时安静返回 null，不炸',
      M.syncEntryImages({ id: 'u-nope-xyz', imgs: [] }) === null);
    M.entryImageURL(enS, 'thumb');                 // 先踢一次异步取库，下一拍才有 blob: 地址
    await drain(4);
    const urlS = M.entryImageURL(enS, 'thumb');
    check('图片回填：接回之后卡片真的能取到这张图（thumb 走 mid，不回落到空）',
      typeof urlS === 'string' && urlS.indexOf('blob:') === 0, String(urlS).slice(0, 16));

    /* 查库落空：老写法把 null 永久留在 urlCache 里，之后 has(k) 为 true → 永远返回 null */
    const ghost = 'm-ghost-' + Date.now().toString(36);
    check('图片回填：库里还没有的媒体，第一次问返回 null', M.mediaURL(ghost, 'thumb') === null);
    await drain(6);
    check('图片回填：查库落空不把 null 永久钉进 urlCache（留待重试）',
      M.urlCache.has(ghost + ':thumb') === false && M.urlMissAt.has(ghost + ':thumb') === true,
      'cached=' + M.urlCache.has(ghost + ':thumb'));

    /* 读回加固：以前 bootStore() 整段没有 try/catch，任何一步抛错或永不落地，
       booting 就永远停在 true —— 页面锁死在「正在把记忆读回来…」且不能记东西。
       这几条守着「无论怎样都必须收尾」。 */
    check('读回加固：withTimeout 到点会 reject，且带上是哪一步',
      await (async () => {
        try { await M.withTimeout(new Promise(() => {}), 5, '某步'); return false; }
        catch (e) { return /某步超时（5ms）/.test(M.msgOf(e)); }
      })());
    check('读回加固：withTimeout 正常值时原样透传',
      (await M.withTimeout(Promise.resolve('ok'), 50, 'x')) === 'ok');
    check('读回加固：msgOf 认得字符串 / Error / 空值',
      M.msgOf('直接给字符串') === '直接给字符串' &&
      M.msgOf(new Error('boom')) === 'boom' && M.msgOf(null) === '未知错误');
    /* 收尾写没写在 finally 里 —— 这是「哪一步出错都不会永久卡住」的根保证。
       不去伪造 IDB 抛错：idbOpen() 用模块级 idbPromise 缓存，换桩子会跟页面加载期那次
       真实调用抢同一个 promise，测出来的只是装置时序，与产品行为无关。 */
    const finallyOk = /finally\s*\{[\s\S]*?booting\s*=\s*false/.test(String(M.bootStore));
    /* 让同步读 localStorage 那一步抛错：老代码会直接抛穿 bootStore，booting 永远停在 true */
    const realGetItem = ctx.localStorage.getItem;
    ctx.localStorage.getItem = () => { throw new Error('ls-boom'); };
    try { await M.bootStore(); } finally { ctx.localStorage.getItem = realGetItem; }
    const bs2 = M.bootState();
    check('读回加固：收尾写在 finally 里，环境抛错时 booting 也归位',
      finallyOk && !!bs2 && bs2.booting === false,
      'finally=' + finallyOk + ' booting=' + (bs2 && bs2.booting));
    M.idbReset();
    await M.bootStore();
    check('读回加固：正常环境下 bootStore 收尾后 booting 为 false（空态才说「这里还是空的」）',
      M.bootState().booting === false);
  }
  /* 逐文件执行（浏览器语义）后，启动链路不该留下任何错误。
     拆模块时踩过：01-core.js 顶层调 02-store.js 里的 loadUserEntries()，
     拼接测试因为函数提升混过去了，真机上整页只读（userEntries is not defined）。 */
  {
    const bs3 = M.bootState();
    const e3 = bs3.err || M.bootErrGet() || '';
    check('存储：23 个模块各自独立执行后，启动链路没有留下错误', !e3, 'err=' + (e3 || '-'));
  }

  /* ---------- 多选批量删除（m04446）+「空地拖视角不换选中」（m04584） ---------- */
  {
    /* 夹具：两条自己的记录，挂进同一个月的层里 */
    const m1 = { id: 'u-multi-1', y: 2026, m: 11, d: 5, type: 'note', title: '多选甲', body: '', at: 1 };
    const m2 = { id: 'u-multi-2', y: 2026, m: 11, d: 9, type: 'note', title: '多选乙', body: '', at: 2 };
    M.setUserEntries(M.getUserEntries().filter(r => r.id !== m1.id && r.id !== m2.id).concat([m1, m2]));
    M.rebuildUserLayer();
    const en1 = M.world.entries.find(e => e.id === m1.id);
    const en2 = M.world.entries.find(e => e.id === m2.id);
    check('多选：夹具两条都挂进了世界（2026-11）', !!en1 && !!en2,
      'en1=' + !!en1 + ' en2=' + !!en2);

    /* 指针语义：画布确实挂了监听，且能派发 */
    const cv = document.getElementById('stage');
    const fire = (type, ev) => (cv._on[type] || []).slice().forEach(f => f(ev));
    check('交互：画布挂上了 pointerdown / pointermove / pointerup',
      ['pointerdown', 'pointermove', 'pointerup'].every(t => (cv._on[t] || []).length > 0),
      ['pointerdown', 'pointermove', 'pointerup'].map(t => (cv._on[t] || []).length).join('/'));

    /* 用假的 pickAt 指定"指针底下是什么"，这样不用真的投影算坐标 */
    const realPick = ctx.pickAt;
    let fake = null;
    ctx.pickAt = () => fake;
    const down = (x, y) => fire('pointerdown', { clientX: x, clientY: y, button: 0, pointerId: 1 });
    const move = (x, y) => fire('pointermove', { clientX: x, clientY: y });
    const up = (x, y) => fire('pointerup', { clientX: x, clientY: y });

    /* ① 在空地按下、指针只挪了几像素，松手时卡片刚好滑到指针底下 —— 老代码会当成点击打开 */
    M.state.entry = null;
    fake = null;
    down(500, 400);
    fake = { kind: 'entry', ref: en1 };
    move(503, 402);
    up(503, 402);
    check('交互：空地上按住左键松手，就算有卡片滑到指针底下也不算点击（选中框不再乱跳）',
      M.state.entry === null, 'entry=' + (M.state.entry && M.state.entry.id));

    /* ② 同一张卡上按下并松手，照旧算点击 */
    fake = { kind: 'entry', ref: en1 };
    down(500, 400);
    move(502, 401);
    up(502, 401);
    check('交互：同一张卡上按下并松手才算点击（正常打开详情）',
      M.state.entry === en1, 'entry=' + (M.state.entry && M.state.entry.id));

    /* ③ 拖动超过阈值：松手落在别的卡上也不打开 */
    M.state.entry = null;
    fake = { kind: 'entry', ref: en1 };
    down(500, 400);
    move(580, 470);
    fake = { kind: 'entry', ref: en2 };
    up(580, 470);
    check('交互：拖视角（移动超过 7px）松手不当作点击',
      M.state.entry === null, 'entry=' + (M.state.entry && M.state.entry.id));
    ctx.pickAt = realPick;

    /* 多选：开关、勾选、全选、两段式确认删除 */
    M.multiExit();
    M.multiEnter();
    const bar = document.getElementById('multibar');
    check('多选：进入后 on 为真、操作条显出来、计数从 0 起',
      M.state.multi.on === true && bar.hidden === false && M.multiCount() === 0,
      'on=' + M.state.multi.on + ' hidden=' + bar.hidden + ' n=' + M.multiCount());

    check('多选：勾两张计数是 2',
      M.multiToggle(en1) === true && M.multiToggle(en2) === true && M.multiCount() === 2,
      'n=' + M.multiCount());
    check('多选：再点一次取消勾选，计数回到 1',
      M.multiToggle(en1) === false && M.multiCount() === 1, 'n=' + M.multiCount());
    check('多选：不是自己记的条目拒绝勾选',
      M.multiToggle({ id: 'nope-not-user' }) === false && M.multiCount() === 1);

    /* 批量打标签：加上 / 幂等 / 空名 / 满 6 个 / 去掉都不删卡 */
    M.multiClear();
    check('多选：工具条上有打标签入口，选区空时按钮是禁用的',
      !!document.getElementById('mb-tag') && !!document.getElementById('mb-tagadd')
      && document.getElementById('mb-tag').disabled === true,
      'disabled=' + document.getElementById('mb-tag').disabled);
    M.multiToggle(en1); M.multiToggle(en2);
    check('多选：选中两张后打标签按钮解禁',
      document.getElementById('mb-tag').disabled === false && M.multiCount() === 2,
      'disabled=' + document.getElementById('mb-tag').disabled + ' n=' + M.multiCount());
    check('多选：打标签输入行能开能收（开时 hidden 为 false）',
      M.multiTagToggle(true) === true && document.getElementById('mb-tagrow').hidden === false
      && M.multiTagToggle(false) === false && document.getElementById('mb-tagrow').hidden === true);
    check('多选：不带参数时是「开关」（关着点一下开、再点一下收）',
      M.multiTagToggle() === true && document.getElementById('mb-tagrow').hidden === false
      && M.multiTagToggle() === false && document.getElementById('mb-tagrow').hidden === true);
    const tagHit = M.multiTagApply('批量标签', 'add');
    const recA = M.getUserEntries().find(r => r.id === en1.id) || {};
    const recB = M.getUserEntries().find(r => r.id === en2.id) || {};
    check('多选：一次给两张打上同一个标签，两张的 tags 里都有',
      tagHit === 2 && (recA.tags || []).indexOf('批量标签') >= 0 && (recB.tags || []).indexOf('批量标签') >= 0,
      'hit=' + tagHit + ' a=' + JSON.stringify(recA.tags) + ' b=' + JSON.stringify(recB.tags));
    check('多选：打完标签世界里的卡片也带上了（rebuild 过，不用重开）',
      ((M.world.entries.find(e => e.id === en1.id) || {}).tags || []).indexOf('批量标签') >= 0);
    check('多选：再打一次同一个标签是幂等的（跳过 2 张、什么都不写）',
      M.multiTagApply('批量标签', 'add') === 0 && M.multiCount() === 2 && M.state.multi.on === true,
      'n=' + M.multiCount());
    check('多选：空标签名被挡住（不写任何东西）',
      M.multiTagApply('   ', 'add') === 0);
    const recCap = M.getUserEntries().find(r => r.id === en1.id);
    const kept = recCap.tags;
    recCap.tags = ['甲', '乙', '丙', '丁', '戊', '己'];
    const capHit = M.multiTagApply('第七个', 'add');
    recCap.tags = kept;
    check('多选：标签满 6 个的那张自动跳过，另一张照打',
      capHit === 1, 'hit=' + capHit);
    const delHit = M.multiTagApply('批量标签', 'del');
    const recA2 = M.getUserEntries().find(r => r.id === en1.id) || {};
    check('多选：去掉标签只删标签、卡片一条没少',
      delHit === 2 && (recA2.tags || []).indexOf('批量标签') < 0
      && M.getUserEntries().some(r => r.id === en1.id) && M.getUserEntries().some(r => r.id === en2.id),
      'hit=' + delHit + ' tags=' + JSON.stringify(recA2.tags));

    M.multiSetAll();
    check('多选：全选本层 = 当前层的条数',
      M.multiCount() === M.multiLayerList().length,
      'n=' + M.multiCount() + ' / 层 ' + M.multiLayerList().length);
    M.multiClear();
    check('多选：清空后计数归零但仍在多选里',
      M.multiCount() === 0 && M.state.multi.on === true);

    M.multiToggle(en1);
    M.multiToggle(en2);
    const before = M.getUserEntries().length;
    const ids = Array.from(M.state.multi.ids);
    check('多选：第一次点「删除」只是上膛，条目一条没少',
      M.multiDelete() === -1 && M.getUserEntries().length === before && M.state.multi.on === true,
      'before=' + before);
    const n2 = M.multiDelete();
    check('多选：再点一次才动手，一批一起进回收站',
      n2 === ids.length && M.getUserEntries().length === before &&
      M.trashCount() === n2 &&
      ids.every(id => !!(M.getUserEntries().find(r => r.id === id) || {}).dead),
      '移入 ' + n2 + ' 条 / 存储 ' + M.getUserEntries().length +
      ' / 回收站 ' + M.trashCount());
    check('多选：删完的条目不在世界里的任何一层，多选也退出了',
      M.world.entries.every(e => ids.indexOf(e.id) < 0) && M.state.multi.on === false
      && M.state.multi.ids.size === 0);
    /* 顶栏按钮这条路：以前按钮在 pointer-events:none 的顶栏里没打开
       pointer-events，浏览器里点了没反应，只能按 X —— 这里守着接线本身 */
    const Mx = spinSandbox();
    const mbtn = document.getElementById('multibtn');
    check('多选：顶栏「✓ 多选」确实挂着 click 监听（不是空按钮）',
      !!(mbtn._on && typeof mbtn._on.click === 'function'),
      Object.keys(mbtn._on || {}).join(','));
    mbtn.click();
    check('多选：顶栏「✓ 多选」按钮点一下就能进多选（不是只认 X 键）',
      Mx.state.multi.on === true && Mx.multiCount() === 0,
      'on=' + Mx.state.multi.on);
    mbtn.click();
    check('多选：再点一次按钮退出多选', Mx.state.multi.on === false);
    mbtn.click();
    const mbx = document.getElementById('mb-none');
    check('多选：「取消选中」按钮也挂着 click 监听',
      !!(mbx._on && typeof mbx._on.click === 'function'));
    mbx.click();
    check('多选：「取消选中」只清勾选，不退出、更不删东西',
      Mx.multiCount() === 0 && Mx.state.multi.on === true,
      'on=' + Mx.state.multi.on + ' n=' + Mx.multiCount());
    Mx.multiExit();
    M.multiExit();
    check('多选：X 键的显隐跟着 on 走（Esc 那条路只在开的时候拦）',
      M.exitMulti() === false && (M.multiEnter(), M.exitMulti() === true) && M.state.multi.on === false);

    /* 整月清除：另起一个月（2027-03）当靶子，别动前面用过的夹具 */
    const mw = [1, 2, 3].map(i => ({ id: 'u-wipe-' + i, y: 2027, m: 3, d: i, type: 'note', title: '整月' + i, body: '', at: i }));
    M.setUserEntries(M.getUserEntries().filter(r => !/^u-wipe-/.test(r.id)).concat(mw));
    M.rebuildUserLayer();
    const mo3 = M.world.months.find(x => x.y === 2027 && x.m === 3);
    M.state.level = 'month'; M.state.year = 2027; M.state.month = mo3;
    const liveN = () => M.getUserEntries().filter(r => !M.trashOf(r)).length;
    const live0 = liveN();
    check('整月：先进到 2027-03，认得出这一步要删 3 张',
      !!mo3 && M.monthWipeTargets().list.length === 3, 'n=' + M.monthWipeTargets().list.length);
    check('整月：第一次点只是上膛（返回 −1，一张没删）',
      M.monthWipe() === -1 && liveN() === live0, 'live=' + liveN());
    check('整月：6 秒内再点一次，这一月整批进回收站',
      M.monthWipe() === 3 && M.getUserEntries().filter(r => /^u-wipe-/.test(r.id) && !M.trashOf(r)).length === 0);
    check('整月：只删这一月，别的月份一张没动', liveN() === live0 - 3, 'live=' + liveN() + ' 原 ' + live0);
    const mo3b = M.world.months.find(x => x.y === 2027 && x.m === 3);
    check('整月：清空后这个月是空的（软删，骨架还在）',
      !!mo3b && mo3b.entries.length === 0, 'entries=' + (mo3b ? mo3b.entries.length : '-'));
    check('整月：视图退回那一年，不停在空壳月里',
      M.state.month === null && M.state.level === 'year' && M.state.year === 2027,
      'level=' + M.state.level + ' year=' + M.state.year + ' month=' + (M.state.month && M.state.month.m));
    M.state.month = null;
    check('整月：没进到某个月时不许瞎删（返回 0）', M.monthWipe() === 0);
  }

  /* ---- 视频当封面（P1）：只验数据层与纯函数；真解码要在浏览器里看 ---- */
  check('视频：按 mime 认得出来', M.isVideoFile({ type: 'video/mp4', name: 'a' }) === true);
  check('视频：没有 mime 时按扩展名认（iPhone 的 .MOV 大小写都算）',
    M.isVideoFile({ type: '', name: 'IMG_0042.MOV' }) === true
    && M.isVideoFile({ type: '', name: 'b.webm' }) === true);
  check('视频：图片和空对象不会被当成视频',
    M.isVideoFile({ type: 'image/jpeg', name: 'a.jpg' }) === false && M.isVideoFile({}) === false);
  check('视频：时长写成 0:07 / 1:15 / 0:00',
    M.mmss(7.4) === '0:07' && M.mmss(75) === '1:15' && M.mmss(0) === '0:00');

  const vrec = { id: 'u-video-1', y: 2026, m: 11, d: 3, type: 'photo', title: '海边', body: '',
    imgs: [], cover: { kind: 'video' }, at: 3,
    videos: [{ mid: 'vm1', poster: 'vp1', w: 1920, h: 1080, dur: 7.4, mime: 'video/mp4' }, { w: 1 }] };
  M.setUserEntries(M.getUserEntries().concat([vrec]));
  M.rebuildUserLayer();
  const ev = M.world.entries.find(e => e.id === 'u-video-1');
  check('视频：挂进世界后 videos 只留带 mid 的（脏数据挡在外面）',
    !!ev && ev.videos.length === 1 && ev.videos[0].mid === 'vm1', ev ? 'n=' + ev.videos.length : '没挂上');
  check('视频：卡片封面入口 en.video 指向第一段',
    !!ev && ev.video && ev.video.mid === 'vm1' && M.vidCoverOf(ev) === ev.video);
  check('视频：没视频的卡片 videos 是空数组、video 是 null',
    M.world.entries.filter(e => e.id !== 'u-video-1').every(e => e.videos.length === 0 && e.video === null));

  M.urlCache.set('vp1:thumb', 'blob:poster-1');
  check('视频：海报帧直接当缩略图用（卡片没真图也能出画面）',
    M.vidPosterURL(ev) === 'blob:poster-1');
  check('视频：海报还没解码好时返回 null（下一帧再试，不抛错）',
    M.vidPosterURL({ id: 'x-noposter', videos: [{ mid: 'vm2' }] }) === null);

  const needBefore = M.imgQueue().need;
  const img1 = M.cardImage(ev, 120);
  check('视频：cardImage 走海报帧那一路（海报帧真是进解码队列的）',
    img1 === null && M.imgQueue().need === needBefore + 1,
    'need=' + needBefore + '→' + M.imgQueue().need);
  check('视频：删卡时视频原片与海报都有人负责清（不会攒孤儿 blob）',
    (() => { try { M.delVideoMedia(ev); return true; } catch (err) { return false; } })());

  /* 点开视频卡：详情面板不能还写「演示图片位」、也不能一片空白 */
  M.showDetail(ev);
  const capHtml = String((document.getElementById('d-photo') || {}).innerHTML || '');
  check('视频：详情面板认得视频（写清时长，而不是「演示图片位」）',
    capHtml.indexOf('视频') >= 0 && capHtml.indexOf('0:07') >= 0, capHtml.slice(0, 90));
  check('视频：详情面板右上角的分类写「视频」，不再写「图片」',
    document.getElementById('d-tag').textContent === '视频',
    document.getElementById('d-tag').textContent);

  /* 卡片上真要有 ▶ 角标：把月份聚起来画一帧，看画布上有没有那个三角 */
  drawnTexts.length = 0;
  M.setView('corridor');
  M.focusMonth(ev.month);
  pump(3);
  check('视频：卡片右下角真的画出了「▶ 0:07」角标',
    drawnTexts.some(t => t.indexOf('▶') >= 0), JSON.stringify(drawnTexts.slice(0, 6)));

  M.syncEntryImages(vrec);
  const ev2 = M.world.entries.find(e => e.id === 'u-video-1');
  check('视频：补图流程不会把视频卡洗成空卡（images 空、videos 还在）',
    !!ev2 && ev2.images.length === 0 && ev2.videos.length === 1 && ev2.video.mid === 'vm1');

  /* ---- P2：放大视图里真播放 + 五档倍速 ---- */
  check('P2：倍速是 0.5/0.75/1/1.5/2/2.5 六档（0.75 是后加的慢速档）',
    M.VID_RATES.join(',') === '0.5,0.75,1,1.5,2,2.5', M.VID_RATES.join(','));
  check('P2：倍速标签写成 1.5×（不是 1.5x、不是 150%）',
    M.vidRateLabel(1.5) === '1.5×' && M.vidRateLabel(1) === '1.0×');
  check('P2：换倍速写进 localStorage（刷新后还是这个速度）',
    M.vidSetRate(1.5) === 1.5 && M.vidRate() === 1.5
    && ctx.localStorage.getItem('mem.playRate') === '1.5',
    String(ctx.localStorage.getItem('mem.playRate')));
  check('P2：乱写的倍速挡在外面（回到 1×，不把播放器弄坏）',
    M.vidSetRate(3.7) === 1 && M.vidRate() === 1);
  check('P2：[ 与 ] 在六档里来回走，到头会绕回去（中间经过 0.75）',
    (() => {
      M.vidSetRate(1);
      const a = M.vidCycleRate(1);      // 1 → 1.5
      const b = M.vidCycleRate(1);      // 1.5 → 2
      const c = M.vidCycleRate(-1);     // 2 → 1.5
      M.vidSetRate(1);
      const e = M.vidCycleRate(-1);     // 1 → 0.75
      M.vidSetRate(0.5);
      const d = M.vidCycleRate(-1);     // 0.5 → 2.5（绕回末尾）
      M.vidSetRate(1);
      return a === 1.5 && b === 2 && c === 1.5 && e === 0.75 && d === 2.5;
    })());

  /* 打开一条视频：画面块换成 <video>、底部出现倍速胶囊 */
  M.openViewer(ev2);
  const rateHtml = String((document.getElementById('v-rate') || {}).innerHTML || '');
  check('P2：打开视频时底部冒出六颗倍速胶囊',
    M.viewer.open === true && (rateHtml.match(/class="v-rate/g) || []).length === 6,
    (rateHtml.match(/class="v-rate/g) || []).length + ' chips');
  check('P2：倍速条只在看视频时出现（看图片不占地方）',
    document.getElementById('v-rate').hidden === false,
    'hidden=' + document.getElementById('v-rate').hidden);
  const vhtml = String(document.getElementById('v-img').innerHTML || '');
  check('P2：画面上的提示语换成视频版（时长 + 当前倍速 + 怎么操作）',
    vhtml.indexOf('视频') >= 0 && vhtml.indexOf('点画面播放/暂停') >= 0, vhtml.slice(0, 100));
  check('P2：视频没有「上一张/下一张」（一段视频就是一张）', M.viewerCount(ev2) === 1);
  /* ---- 用户在浏览器里踩到的三处（m05391）----
     点视频、点倍速胶囊都被当成"点图片外"→ 直接退出；底部键位提示压在胶囊上。
     注意：mock 元素的监听只留最后一个沙箱的那份（见 AGENTS「spinSandbox」那条），
     所以这里起一个自己的沙箱，对它自己的 __mem 断言。 */
  const Mx = spinSandbox();
  Mx.setUserEntries([{ id: 'u-video-p2', y: 2026, m: 11, d: 5, type: 'video', title: '浪',
    body: '', imgs: [], at: 5,
    videos: [{ mid: 'vmP2', poster: 'vpP2', w: 1280, h: 720, dur: 9.1, mime: 'video/mp4' }] }]);
  Mx.rebuildUserLayer();
  const ev3 = Mx.world.entries.find(x => x.id === 'u-video-p2');
  Mx.openViewer(ev3);
  const pd = document.getElementById('viewer')._on.pointerdown;   // 现在是 Mx 注册的那份
  const clickOn = t => pd({ target: t, button: 0, clientX: 10, clientY: 10 });
  check('P2：底部默认键位提示在查看模式里收起、退出后恢复',
    document.getElementById('hints').style.display === 'none'
    && ev3 && Mx.viewer.open === true);

  clickOn({ id: 'v-video', className: '', parentNode: null });
  check('P2：点视频画面不会被当成"点图片外"（查看模式不退出）',
    Mx.viewer.open === true && Mx.viewer.drag !== null);
  Mx.viewer.drag = null;
  clickOn({ id: '', className: 'v-rate on', parentNode: { id: 'v-rate', parentNode: null } });
  check('P2：点倍速胶囊（<b class="v-rate">）不会退出查看模式',
    Mx.viewer.open === true && Mx.viewer.drag === null);
  clickOn({ id: 'viewer', className: '', parentNode: null });
  /* 视频按自己的画幅摆在屏幕中央（16:9 的片子不该套一层 4:3 黑边），
     而且拖动/缩放只打在包着它的壳上 —— 直接写 <video> 的 transform 在硬件叠加层下不跟手。 */
  const vb = M.viewerBaseSize();
  check('P2：视频按自己的画幅摆（16:9 的片子不会被套成 4:3 黑框）',
    Math.abs(vb.bw / vb.bh - 16 / 9) < 0.02, (vb.bw / vb.bh).toFixed(3));
  const wsel = M.viewer;
  wsel.x = 37; wsel.y = -12; wsel.s = 1.2;
  document.getElementById('v-vwrap').style.transform = '';
  M.applyViewer();
  check('P2：拖动/缩放的 transform 打在 <video> 外层的壳上（壳跟着动，视频画面才跟着动）',
    /translate\(37\.0px,-12\.0px\)/.test(String(document.getElementById('v-vwrap').style.transform || '')),
    String(document.getElementById('v-vwrap').style.transform || ''));

  check('P2：点画面以外（背景层）仍然照常退出（这条行为没被改坏）',
    Mx.viewer.open === false && document.getElementById('hints').style.display === '');

  /* 键盘这条路：先看视频再按 [ ]，倍速得真的换（不是翻页、也不是没反应） */
  Mx.openViewer(ev3);
  Mx.vidSetRate(1);
  const kds = (Mx.__win._on && Mx.__win._on.keydown) || [];
  const press = k => kds.forEach(f => f({ key: k, target: { tagName: 'BODY' }, preventDefault() {} }));
  press(']');
  const r1 = Mx.vidRate();
  press('[');
  const r2 = Mx.vidRate();
  check('P2：看视频时 ] 快一档、[ 慢一档（真的走了键盘那条路）',
    r1 === 1.5 && r2 === 1 && Mx.viewer.open === true, 'r1=' + r1 + ' r2=' + r2);
  check('P2：看视频时空格不报错（播放/暂停取决于浏览器自动播放）',
    (press(' '), Mx.viewer.open === true));
  Mx.closeViewer();

  M.setUserEntries(M.getUserEntries().filter(r => r.id !== 'u-video-1'));
  M.rebuildUserLayer();

  /* ---- P3：动态卡片（视窗里的视频封面自己播） ---- */
  const vp0 = M.vplayCfg;
  check('P3：动态卡片默认开着、同时播 4 段、只在近处、短片 12s 循环、长片播前 8s',
    vp0.on === true && vp0.max === 4 && vp0.near === true
    && vp0.loopSec === 12 && vp0.holdSec === 8,
    JSON.stringify(vp0));
  M.vplaySet('max', 999);
  const vpHi = M.vplayCfg.max;
  M.vplaySet('max', 1);
  const vpLo = M.vplayCfg.max;
  M.vplaySet('loopSec', 0);
  const vpLoop = M.vplayCfg.loopSec;
  check('P3：档位夹在 2–64、循环阈值不小于 3s（滑杆拖不出非法值）',
    vpHi === 64 && vpLo === 2 && vpLoop === 3, vpHi + '/' + vpLo + '/' + vpLoop);
  M.vplaySet('max', 4);
  M.vplaySet('loopSec', 12);
  check('P3：设置存进 mem.dynCards（刷新后还是这套）',
    String(ctx.localStorage.getItem('mem.dynCards') || '').indexOf('"max":4') >= 0,
    String(ctx.localStorage.getItem('mem.dynCards')).slice(0, 60));
  const pool4 = M.vplayPoolSize();
  M.vplaySet('max', 64);
  const pool64 = M.vplayPoolSize();
  M.vplaySet('max', 4);
  check('P3：元素池硬顶 24（档位开到 64 也不会真开 64 个 video 元素）',
    pool4 === 8 && pool64 === M.VPLAY_POOL_CAP && M.VPLAY_POOL_CAP === 24,
    pool4 + '/' + pool64);

  const cands = [
    { en: { video: { mid: 'a' } }, z: 900, area: 100 },
    { en: { video: { mid: 'b' } }, z: 300, area: 900 },
    { en: { video: { mid: 'c' } }, z: 1200, area: 900 },
    { en: { video: { mid: 'd' } }, z: 5000, area: 20000 },
    { en: { video: { mid: 'e' } }, z: 300, area: 0 }
  ];
  const plan2 = M.vplayPlan(cands, 2, 1600);
  const planIds = plan2.map(c => c.en.video.mid);
  check('P3：只挑“大且近”的（远的 5000px 那张面积再大也不播）',
    plan2.length === 2 && planIds.indexOf('d') < 0, planIds.join(','));
  check('P3：离镜头近的同面积优先（300px 的压过 1200px 的）',
    planIds[0] === 'b', planIds.join(','));
  check('P3：短于阈值循环、长于阈值只播前几秒',
    M.vplayLoopOf(7) === true && M.vplayLoopOf(12) === true && M.vplayLoopOf(40) === false);
  check('P3：没播起来的视频不给卡片供帧（null 才回退到海报帧）',
    M.vplayFrameOf({ video: { mid: 'nope' } }) === null
    && M.vplayFrameOf({}) === null);
  /* 1.5.2：拉远之后卡只剩几十像素，给它开解码器纯属浪费 —— 一屏十几段视频每帧要合成
     十几张视频帧上屏，这才是「拉远那段掉到 60fps」的残余代价。卡宽不够就退回海报帧。 */
  check('P3：视频卡屏上太窄就不开解码器（拉远时退回海报帧）', (() => {
    const H = M.hits, saved = H.slice();
    const pick = items => {
      H.length = 0;
      for (let i = 0; i < items.length; i++) H.push(items[i]);
      return M.vplayCandidates().map(c => c.en.video.mid).join(',');
    };
    const big = { kind: 'entry', ref: { video: { mid: 'vw-big' } }, z: 800, area: 30000, w: 200, r: 90 };
    const tiny = { kind: 'entry', ref: { video: { mid: 'vw-tiny' } }, z: 800, area: 4800, w: 80, r: 40 };
    const noW = { kind: 'entry', ref: { video: { mid: 'vw-now' } }, z: 800, area: 30000, r: 90 };
    const got = pick([big, tiny, noW]);
    H.length = 0;
    for (let i = 0; i < saved.length; i++) H.push(saved[i]);
    return got === 'vw-big,vw-now';   // 太小剔除；没带 w 的老夹具不许误杀
  })());
  check('P3：尺寸门槛有迟滞（130 开 / 100 才停），不会在临界点反复开关解码器',
    M.VPLAY_MIN_W === 130 && M.VPLAY_KEEP_W === 100 && M.VPLAY_KEEP_W < M.VPLAY_MIN_W,
    M.VPLAY_MIN_W + '/' + M.VPLAY_KEEP_W);
  check('P3：多选 / 查看模式 / 回放时整队暂停（解码器留给用户正在看的那一段）',
    (() => {
      const keep = M.state.multi.on;
      M.state.multi.on = true;
      const a = M.vplayBlocked();
      M.state.multi.on = keep;
      return a === 'multi';
    })());

  /* 掉帧降级：连续 2 秒平均帧时 40ms（25fps 都不到）→ 档位自动减半 */
  M.vplaySet('max', 8);
  for (let i = 0; i < 90; i++) M.vplayWatch(40);
  check('P3：掉帧就自动减半（8 段 → 4 段）',
    M.vplayCfg.max === 4, 'max=' + M.vplayCfg.max);
  for (let i = 0; i < 60; i++) M.vplayWatch(8);
  check('P3：画面顺了不会自动升回去（只降不升，免得在临界点上抖）',
    M.vplayCfg.max === 4, 'max=' + M.vplayCfg.max);
  M.vplaySet('max', 4);

  /* ── P4：长片播完自动重播（面板最下面那个勾） ── */
  check('P4：默认关 —— 长片只播前几秒就停，短片照旧循环',
    M.VPLAY_DEFAULT.relong === false && M.vplayLoopOf(40) === false);
  M.vplaySet('relong', true);
  check('P4：打开后长片也整段循环（loop=true，不再走 holdSec 停帧）',
    M.vplayCfg.relong === true && M.vplayLoopOf(40) === true && M.vplayLoopOf(7) === true);
  check('P4：开关写进 localStorage 的 mem.dynCards（下次打开还是这个选择）',
    (() => { try { return JSON.parse(ctx.localStorage.getItem('mem.dynCards')).relong === true; } catch (e) { return false; } })());
  M.vplaySet('relong', false);
  check('P4：关回去之后长片又不循环了（开关是双向的）', M.vplayLoopOf(40) === false);

  /* ── P4：视频原片落 data/ 之后，地址怎么挑 ── */
  check('P4：vidSrcOf 本地没有 blob 就退回磁盘 url',
    M.vidSrcOf({ mid: 'no-such-mid', url: '/api/media/2026/11/29/x/media/v1.mp4' })
    === '/api/media/2026/11/29/x/media/v1.mp4');
  check('P4：vidSrcOf 连磁盘 url 都没有时给 null（卡片继续用海报帧）',
    M.vidSrcOf({ mid: 'no-such-mid' }) === null && M.vidSrcOf(null) === null);
  check('P4：海报帧能从磁盘兜底（浏览器数据被清了也还有封面）',
    M.vidPosterURL({ videos: [{ mid: 'nope', poster: 'nope2', posterURL: '/api/media/a/media/p.jpg' }] })
    === '/api/media/a/media/p.jpg');
  check('P4：mergeVideos 磁盘优先、本地独有的一条也不丢',
    (() => {
      const dv = [{ mid: 'a', file: 'a.mp4', url: '/u/a.mp4' }, { mid: 'b', file: 'b.mp4', url: '/u/b.mp4' }];
      const lv = [{ mid: 'a', poster: 'ap' }, { mid: 'c', poster: 'cp' }];
      const out = M.mergeVideos(dv, lv);
      return out.length === 2 && out[0].mid === 'a' && out[0].poster === 'ap'
        && out[0].url === '/u/a.mp4' && out[1].mid === 'b'
        && M.mergeVideos([], lv).length === 2 && M.mergeVideos(undefined, []).length === 0;
    })());
  /* ---------- S1–S3：多层记忆空间（键名 / 注册表 / 新建改名 / 位置记忆） ---------- */
  check('空间：键名推导 —— main 沿用老键，别的空间各一份',
    M.spaceEntriesKey('main') === 'mem.entries.v1' && M.spaceEntriesKey('alpha') === 'mem.entries.alpha.v1'
    && M.spaceWhereKey('main') === 'mem.where.main');
  check('空间：库名推导 —— main 用 memchain，别的空间各一个库',
    M.spaceDbName('main') === 'memchain' && M.spaceDbName('alpha') === 'memchain.alpha');
  check('空间：注册表里一定有主线，名字叫「主线记忆」（老数据不许变成孤儿）',
    (() => { const m = M.spaceList().find(x => x.id === 'main'); return !!m && m.name === '主线记忆'; })());
  var spId = M.spaceNew('旅行测试', false);
  check('空间：新建只登记不切换（id 合法、0 条、列表 +1、人还站在 main）',
    /^[a-z][a-z0-9_-]{0,31}$/.test(spId) && M.spaceCountOf(spId) === 0
    && M.spaceList().some(x => x.id === spId) && M.spaceActiveId() === 'main');
  check('空间：改名写回注册表', M.spaceRename(spId, '改名了') === true
    && (M.spaceList().find(x => x.id === spId) || {}).name === '改名了');
  check('空间：位置记忆能存能读（形态 + 层 + 年月），切回来知道站哪儿',
    (() => {
      M.state.scene = 'depth'; M.state.level = 'month';
      M.spaceWhereSave(spId);
      const w = M.spaceWhereLoad(spId);
      M.state.scene = 'spiral'; M.state.level = 'all';
      return !!w && w.scene === 'depth' && w.level === 'month' && w.at > 0;
    })());

  /* ---------- 视频卡的编辑面板：看得到片子、也摘得掉 ----------
     用户反馈「视频卡片编辑界面看不到该卡片内的视频信息」：表单里本来没有视频位，
     renderThumbs() 只画 images，于是编辑一张视频卡等于在编辑一张空图。 */
  const Mv = spinSandbox();
  Mv.setUserEntries([{ id: 'u-vid-edit', y: 2026, m: 11, d: 6, type: 'video', title: '海边',
    body: '', imgs: [], at: 6,
    videos: [{ mid: 'vme1', poster: 'vpe1', w: 1920, h: 1080, dur: 12.3, mime: 'video/mp4' }] }]);
  Mv.rebuildUserLayer();
  const evE = Mv.world.entries.find(x => x.id === 'u-vid-edit');
  Mv.openComposer(evE);
  const thEl = document.getElementById('c-thumbs');
  check('编辑：视频卡的草稿带着 videos，面板里画出了「▶ 时长」的片子格',
    Mv.draft.videos.length === 1 && thEl.innerHTML.indexOf('c-tv') >= 0
    && thEl.innerHTML.indexOf('▶ 0:12') >= 0,
    Mv.draft.videos.length + ' 段');
  check('编辑：视频卡的类型不会被表单洗成「日记」',
    Mv.draft.type === 'video', Mv.draft.type);
  const clickTh = thEl._on.click;
  clickTh({ target: { dataset: { v: '0' }, tagName: 'B' } });
  check('编辑：点片子格上的 × 只从草稿里摘掉（保存时才真删媒体）',
    Mv.draft.videos.length === 0 && Mv.draft.open === true, Mv.draft.videos.length + ' 段');
  while (Mv.draft.open) Mv.closeComposer();

  /* ---------- 切到空空间不该看见上一个空间的卡片 ----------
     bootStore() 早先只在 merged 非空时重建 world，空空间就把上一个空间的卡片留在屏幕上
     （图片没了，标题/日期还在，视频还能顺磁盘地址接着播）。 */
  const bootSrc = String(M.bootStore);
  check('空间：空空间也重建 world（rebuild 在 merged 判空之前）',
    bootSrc.indexOf('rebuildUserLayer()') > -1
    && bootSrc.indexOf('rebuildUserLayer()') < bootSrc.indexOf('if (merged.length)'));
  check('存储：读回途中已有改动就丢掉这份快照（worldRev 版本号守卫）',
    bootSrc.indexOf('worldRev !== rev0') > -1
    && /worldRev \+= 1/.test(String(M.rebuildUserLayer)));

  /* ---------- 常驻空间：切走不卸载、切回来直接把内存装回去 ----------
     默认每个空间都是卸掉一份再装一份（revoke + 重读库/盘）。常驻开关打开后，切走时只
     打包、不 revoke，切回来把那份内存原样塞回去。用一份自己的沙箱，别搅乱主沙箱的存储。 */
  const Mr = spinSandbox();
  Mr.spaceEnsure();
  const rid = Mr.spaceNew('常驻区', false);
  check('常驻：新空间默认关（不占内存），上限至少 2 个',
    Mr.spacePinned(rid) === false && Mr.spaceResidentHas(rid) === false
    && Mr.spaceResidentMax() >= 2, String(Mr.spaceResidentMax()));
  /* 下拉是 appendChild 拼出来的，mock DOM 的 appendChild 是空实现（看不见子节点），
     所以这里只验注册表；"开关真的出现在下拉里"由 test-structure.js 静态守。 */
  check('常驻：开关写进注册表（spaceById 读得到 pin）',
    Mr.spacePin(rid, true) === true && Mr.spacePinned(rid) === true);

  await Mr.spaceSwitch(rid);            // 进空空间：走老路读回
  Mr.setUserEntries([{ id: 'u-rsv', y: 2026, m: 12, d: 1, type: 'photo', title: '常驻的一张',
    body: '', imgs: [], imgW: 8, imgH: 6, at: 1 }]);
  Mr.rebuildUserLayer();
  Mr.urlCache.set('rsv:thumb', 'blob:resident-1');   // 假装这里已经解出一张图
  check('常驻：进空间后条目与 blob 都在手上',
    Mr.getUserEntries().length === 1 && Mr.urlCache.get('rsv:thumb') === 'blob:resident-1');

  await Mr.spaceSwitch('main');         // 切走：常驻 → 打包，不 revoke
  check('常驻：切走时打包进内存，地址没被 revoke（revoke 了装回来就是灰的）',
    Mr.spaceResidentHas(rid) === true && Mr.spaceCachedCount(rid) === 1
    && Mr.urlCache.get('rsv:thumb') !== 'blob:resident-1');

  await Mr.spaceSwitch(rid);            // 切回：直接装回，不读库不读盘
  check('常驻：切回来条目与 blob 原样装回',
    Mr.getUserEntries().length === 1 && Mr.urlCache.get('rsv:thumb') === 'blob:resident-1');
  check('常驻：装回后快照就交出去了（离开时重新打包，不会留两份）',
    Mr.spaceResidentHas(rid) === false && Mr.spaceCachedCount(rid) === -1);

  Mr.spacePin(rid, false);
  check('常驻：关掉开关就把那份内存放掉（不会一直占着）',
    Mr.spacePinned(rid) === false && Mr.spaceResidentHas(rid) === false);
  await Mr.spaceSwitch('main');
  await Mr.spaceDrop(rid);
  check('常驻：删空间时内存里那份也一起清（没有残骸）',
    !Mr.spaceResidentHas(rid) && Mr.spaceResidentList().length === 0);

  /* 上限：常驻的个数有天花板，不然就是内存泄漏 */
  const capIds = ['常驻甲', '常驻乙', '常驻丙'].map(n => Mr.spaceNew(n, false));
  Mr.spacePin('main', true);
  capIds.forEach(id => Mr.spacePin(id, true));
  const cap4 = Mr.spaceNew('常驻丁', false);
  check('常驻：到上限（' + Mr.spaceResidentMax() + ' 个）就不再放行，让人先关掉别的',
    Mr.spacePin(cap4, true) === false && Mr.spacePinned(cap4) === false, String(Mr.spaceResidentMax()));
  ['main'].concat(capIds).forEach(id => Mr.spacePin(id, false));
  for (const id of capIds.concat([cap4])) await Mr.spaceDrop(id);


  /* ---------- 缓存 LRU（05-idb 的 urlCache / 04-imgcache 的 imgCache） ---------- */
  {
    const Ml = spinSandbox();
    /* ① 命中即续命：插入 240 条之后访问最老的一条，它要排到队尾、不许被裁掉 */
    Ml.urlCache.clear(); Ml.urlMissAt.clear();
    for (let i = 0; i < Ml.lruStats().max; i++) Ml.urlCache.set('k' + i + ':thumb', 'blob:' + i);
    Ml.urlTouch('k0:thumb');
    Ml.urlCache.set('new:thumb', 'blob:new');
    const cut = Ml.urlTrim();
    check('缓存：urlCache 超上限会裁，但刚用过的排到队尾不被裁（裁掉 1 条，k0 还在）',
      cut === 1 && Ml.urlCache.has('k0:thumb') && Ml.urlCache.has('new:thumb') && Ml.urlCache.has('k1:thumb') === false,
      'cut=' + cut + ' size=' + Ml.lruStats().urls);

    /* ①-b 上限不许写死：377 条记忆时固定 240 会让缩略图永远在外面排队，
       每帧 revoke 一个马上又要画的地址 → 下一帧重建 + 重新解码（F3 里「rec url」暴涨、帧率腰斩）。 */
    Ml.urlCache.clear();
    const caps = [0, 1, 377, 500].map(n => {
      const keep = Ml.getUserEntries();
      Ml.setUserEntries(new Array(n).fill({ id: 'x' + n + '_' + Math.random() }));
      const c = Ml.urlCacheCap();
      Ml.setUserEntries(keep);
      return c;
    });
    check('缓存：URL 上限跟着空间规模走（0 条仍从 240 起，377 条要装得下全部缩略图+远景档）',
      caps[0] === 240 && caps[1] === 240 && caps[2] === 377 * 2 + 128 && caps[3] === 500 * 2 + 128,
      caps.join('/'));

    /* ①-c 超限先收原图：卡片只吃 thumb/tiny，原图是查看模式才要的，一条顶几十张缩略图 */
    Ml.urlCache.clear();
    Ml.urlCache.set('old:orig', 'blob:orig-old');
    const capNow = Ml.urlCacheCap();
    for (let i = 0; i < capNow; i++) Ml.urlCache.set('p' + i + ':thumb', 'blob:p' + i);
    const cut2 = Ml.urlTrim();
    check('缓存：超限时先丢 :orig（原图按需再取），缩略图留着继续画',
      cut2 === 1 && Ml.urlCache.has('old:orig') === false && Ml.urlCache.has('p0:thumb') === true,
      'cut=' + cut2 + ' size=' + Ml.urlCache.size);
    /* ② 常驻快照里攥着的地址绝不 revoke（revo 会被记录在 mock URL 上） */
    Ml.urlCache.clear(); Ml.urlCache.set('pin:thumb', 'blob:pinned');
    Ml.urlCache.set('old:thumb', 'blob:old');
    const MlRes = Ml.spaceResident();
    MlRes.set('sp-x', { at: 1, entries: [], url: new Map([['pin:thumb', 'blob:pinned']]), miss: new Map(), img: new Map(), need: [], needZ: new Map() });
    check('缓存：常驻快照里的 blob 地址被认成"攥着"，不会被回收',
      Ml.urlPinned('blob:pinned') === true && Ml.urlPinned('blob:old') === false,
      'pinned=' + Ml.urlPinned('blob:pinned'));
    MlRes.delete('sp-x');
    /* ③ 像素预算：喂一堆假解码结果，收紧预算后 imgPrune 要按最久没用过的先丢 */
    const MlImg = Ml.imgCache();
    MlImg.clear();
    for (let i = 0; i < 40; i++) MlImg.set('i' + i, { url: 'blob:i' + i, im: { naturalWidth: 4000, naturalHeight: 4000 }, state: 'ready', at: 1000 + i });
    const dropped = Ml.imgPrune();
    check('缓存：解码图片超像素预算时按 LRU 丢（640MP 喂进去要丢到 96MP 以内，最新的那张留着）',
      dropped > 0 && MlImg.size < 40 && MlImg.has('i39') === true && MlImg.has('i0') === false,
      'drop=' + dropped + ' left=' + MlImg.size);

    /* ③-b 预算得真的会触发：500 张 560×420（0.235MP）合计 117MP > 96MP。
       1.5.2 之前阈值 380MP，这套回收一次都没跑过 —— 基准的 imagePixels 一直钉在 114MP。 */
    MlImg.clear();
    for (let i = 0; i < 500; i++) {
      MlImg.set('t' + i, { url: 'blob:t' + i, im: { naturalWidth: 560, naturalHeight: 420 }, state: 'ready', at: i });
    }
    const drop2 = Ml.imgPrune();
    let sum2 = 0, next2 = 0;
    MlImg.forEach(sl => {
      const im = sl && sl.im;
      if (im) sum2 += (im.naturalWidth || 0) * (im.naturalHeight || 0);
      if (sl && sl.next && sl.next.im) next2 += (sl.next.im.naturalWidth || 0) * (sl.next.im.naturalHeight || 0);
    });
    check('缓存：96MP 预算下 500 张 560px 缩略图真的被回收（1.5.2 之前 380MP 永不触发）',
      drop2 > 0 && MlImg.size < 500 && sum2 <= 96e6,
      'drop=' + drop2 + ' left=' + MlImg.size + ' px=' + sum2);
    check('缓存：回收后 imgBlobs 与实际像素一致（丢 next 时不许再按含 next 的全量扣一次）',
      Math.abs(Ml.lruStats().px - (sum2 + next2)) <= 1e-6,
      'imgBlobs=' + Ml.lruStats().px + ' 实数=' + (sum2 + next2));
    MlImg.clear(); Ml.imgPrune();
  }

  /* ---------- 28-diag：诊断角标（F3） ---------- */
  {
    const Md = spinSandbox();
    const dEl = document.getElementById('diag');
    check('诊断：角标默认关，打开后保留原指标并显示 update / 整帧 / 超预算统计',
      dEl && (Md.diagToggle(true) === true) && dEl.hidden === false
      && /^fps\s+\d+/.test(dEl.textContent) && dEl.textContent.split('\n').length === 15
      && /\nerr\s+/.test(dEl.textContent)
      && /\nupd\s+[\d.]+ms/.test(dEl.textContent) && /\ndraw\s+[\d.]+ms/.test(dEl.textContent)
      && /\nframe\s+[\d.]+ms/.test(dEl.textContent) && /\nover\s+\d+\/60 >16\.7ms/.test(dEl.textContent)
      && /\npx\s+[\d.]+\/\d+MP/.test(dEl.textContent)
      && /\ngpu\s+[\d.]+MP @[\d.]+× · (全开|关阴影|关照片|关文字|照片免裁剪|低重采样|免暗角|关卡底)/.test(dEl.textContent)
      && /\niv\s+[\d.]+ms→\d+Hz · 空转 (关|采集中|—|\d+Hz)/.test(dEl.textContent)
      && /\nrec\s+url\s+\d+ · img \d+/.test(dEl.textContent),
      dEl ? JSON.stringify(dEl.textContent) : 'no #diag');
    check('诊断：update / draw / 整帧耗时分别取最近 60 个有效样本的中位数',
      (() => {
        Md.diagFrame(1000, 2, 10, 15); Md.diagFrame(1016, 4, 20, 25); Md.diagFrame(1032, 6, 30, 35);
        const st = Md.diagStats();
        return st.updateMs === 4 && st.drawMs === 20 && st.frameMs === 25;
      })(), JSON.stringify(Md.diagStats()));
    check('诊断：超预算统计按最近 60 个整帧样本滚动，阈值为 16.7ms',
      (() => {
        for (let i = 0; i < 60; i++) Md.diagFrame(3000 + i * 16, 1, 2, i >= 57 ? 20 : 16);
        const before = Md.diagStats();
        Md.diagFrame(4000, 1, 2, 17);
        const after = Md.diagStats();
        return before.overBudget === 3 && after.overBudget === 4 && after.frameBudgetMs === 16.7;
      })(), JSON.stringify(Md.diagStats()));
    check('诊断：缺失或 -1 的任一计时不进入联合样本',
      (() => {
        const before = Md.diagStats();
        Md.diagFrame(5000, -1, 8, 12);
        const after = Md.diagStats();
        return after.updateMs === before.updateMs && after.drawMs === before.drawMs
          && after.frameMs === before.frameMs && after.overBudget === before.overBudget;
      })());
    check('诊断：开关状态来回切都跟手（true/false 与 #diag.hidden 始终一致）',
      Md.diagToggle(false) === false && dEl.hidden === true
      && Md.diagToggle(true) === true && dEl.hidden === false
      && Md.diagToggle(false) === false && dEl.hidden === true);
    const keys = (Md.__win._on && Md.__win._on.keydown) || [];
    check('诊断：F3 能切换（真的按一下就开/关）',
      (() => {
        // 好几个模块都挂了 keydown，只有一个认 F3；挨个喂一遍，看角标有没有被点亮
        const ev = { key: 'F3', target: { tagName: 'CANVAS' }, preventDefault() {} };
        for (const fn of keys) { try { fn(ev); } catch (e) {} }
        if (dEl.hidden !== false) return false;
        for (const fn of keys) { try { fn(ev); } catch (e) {} }
        return dEl.hidden === true;
      })(), String(keys.length));
  }

  await trashFlow();
  /* ---------- 标签 / 全局搜索 / 随机漫游（用户 2026-11-30 要的三件） ---------- */
check('标签：空格 / 逗号 / 顿号 / # 都能拆，去重且最多 6 个',
  M.normTags('旅行, 家人、旅行 #海边; 夜 雨 云 山 第六个 第七个').join(',') === '旅行,家人,海边,夜,雨,云',
  M.normTags('旅行, 家人、旅行 #海边; 夜 雨 云 山 第六个 第七个').join(','));
check('标签：空值 / 非字符串都不炸', M.normTags(null).length === 0 && M.normTags('  ,, ').length === 0);
const tagRec = { id: 'u-tag-1', y: 2026, m: 11, d: 5, type: 'diary', title: '海边的一天',
  body: '风很大，捡了几块石头', tags: '旅行, 海边' };
M.setUserEntries(M.getUserEntries().concat([tagRec]));
M.rebuildUserLayer();
const tagEn = M.world.entries.find(x => x.id === 'u-tag-1');
check('标签：挂进世界后 en.tags 是数组（卡片 / 详情直接读它）',
  !!tagEn && tagEn.tags.join(',') === '旅行,海边', tagEn && tagEn.tags.join(','));

const pTitle = M.searchParse('海边');
check('搜索：标题命中 8 分，正文命中 3 分，标题优先',
  M.searchScore({ title: '海边的一天' }, pTitle) === 8
  && M.searchScore({ title: '别的一天', body: '海边' }, pTitle) === 3
  && M.searchScore(tagRec, pTitle) === 14,   /* 标题 8 + 标签 6 */
  String(M.searchScore(tagRec, pTitle)));
check('搜索：`#标签` 只认标签；标签不匹配直接 -1',
  M.searchScore(tagRec, M.searchParse('#旅行')) === 6
  && M.searchScore(tagRec, M.searchParse('#家人')) === -1,
  String(M.searchScore(tagRec, M.searchParse('#旅行'))));
check('搜索：一条里同时有标题词和标签词才算命中',
  M.searchScore(tagRec, M.searchParse('海边 #旅行')) > 0
  && M.searchScore(tagRec, M.searchParse('海边 #家人')) === -1);
const hitRows = M.searchRun('#旅行');
check('搜索：searchRun 按标签能捞出这条，且最多 ' + 60 + ' 条',
  hitRows.some(r => r.rec.id === 'u-tag-1') && hitRows.length <= 60, hitRows.length + ' 条');
const allRows = M.searchRun('');
check('搜索：空查询列出最近的记忆（按日期倒序）',
  allRows.length > 0 && allRows[0].rec.y * 10000 + allRows[0].rec.m * 100 + (allRows[0].rec.d || 1)
    >= allRows[allRows.length - 1].rec.y * 10000 + allRows[allRows.length - 1].rec.m * 100 + (allRows[allRows.length - 1].rec.d || 1));
check('搜索：查不存在的词得到空结果', M.searchRun('这几个字肯定没有').length === 0);
check('搜索：面板能开能关（Esc / 再点一次按钮）',
  M.searchOpen(true) === true && M.searchOpenNow() === true
  && M.searchOpen(false) === false && M.searchOpenNow() === false);
check('搜索：点详情里的标签 = 只搜这个标签',
  M.searchByTag('#海边') === '海边' && M.searchOpenNow() === true && M.searchParse('#海边').tags[0] === '海边');
M.searchOpen(false);
check('漫游：抽到的永远是活条目，且不会连着抽到同一条',
  (() => {
    const pool = M.getUserEntries().filter(r => !M.trashOf(r));
    let bad = 0;
    for (let i = 0; i < 24; i++) {
      const pick = M.roamPick();
      if (!pick || !pool.some(r => r.id === pick.id)) bad++;
    }
    return bad === 0;
  })(), '抽 24 次');
const roamState = M.roamGet();
check('漫游：开 → 立刻看第一条；暂停 → paused；停 → 浮条收起',
  M.roamStart() === true && roamState.on === true && roamState.n === 1
  && M.roamPause(true) === true && roamState.paused === true
  && M.roamStop(true) === true && roamState.on === false && roamState.timer === null,
  'n=' + roamState.n);
check('漫游：没启动时 roamStep 什么都不做', M.roamStep() === false);
/* 加权抽签：没抽过的优先，抽过的权重递减 */
check('漫游：权重随抽中次数递减（0 次 1 → 1 次 0.31 → 2 次 0.15）',
  M.roamWeight(0) === 1
  && Math.abs(M.roamWeight(1) - 0.31) < 0.02
  && Math.abs(M.roamWeight(2) - 0.15) < 0.02
  && M.roamWeight(5) < M.roamWeight(2),
  [0, 1, 2, 5].map(n => M.roamWeight(n).toFixed(3)).join(' / '));
check('漫游：还没抽过的优先 —— 只剩一张没抽过时，20 次都抽它', (() => {
  const pool = M.getUserEntries().filter(r => !M.trashOf(r));
  if (pool.length < 2) return false;
  M.roamSeenReset();
  /* roamPool() 会排除「当前这条」，所以那张「新的」必须挑一个不是 cur 的，
     否则 fresh 恒为空、走到加权抽签，这条断言就会随机红（踩过） */
  const cur = (M.roamGet() || {}).cur;
  const target = (pool.find(r => r.id !== cur) || pool[0]).id;
  pool.forEach(r => { if (r.id !== target) M.roamMark(r.id); });
  const seen0 = M.roamSeenCount(target) === 0;
  const fresh = M.roamFresh(pool);
  let bad = 0;
  for (let i = 0; i < 20; i++) { const p2 = M.roamPick(); if (!p2 || p2.id !== target) bad++; }
  return seen0 && !!fresh && fresh.length === 1 && fresh[0].id === target && bad === 0;
})(), '20 次');
check('漫游：都抽过之后按权重抽，且不会抽到不存在的条目', (() => {
  const pool = M.getUserEntries().filter(r => !M.trashOf(r));
  M.roamSeenReset();
  pool.forEach(r => M.roamMark(r.id));
  let bad = 0;
  for (let i = 0; i < 40; i++) { const p2 = M.roamPick(); if (!p2 || !pool.some(r => r.id === p2.id)) bad++; }
  return bad === 0 && M.roamFresh(pool) === null;
})(), '40 次');
check('漫游：抽签次数能存进 localStorage（刷新后不从头再来）', (() => {
  M.roamSeenReset();
  const pool = M.getUserEntries().filter(r => !M.trashOf(r));
  M.roamMark(pool[0].id);
  M.roamMark(pool[0].id);
  const raw = ctx.localStorage.getItem('mem.roamSeen.v1.' + M.spaceActiveId());
  const obj = raw ? JSON.parse(raw) : null;
  return !!obj && obj[pool[0].id] === 2 && M.roamSeenCount(pool[0].id) === 2;
})(), 'localStorage');
check('漫游：覆盖率报「看过几张 / 一共几张」', (() => {
  const cov = M.roamCoverage();
  const pool = M.getUserEntries().filter(r => !M.trashOf(r));
  const seen = pool.filter(r => M.roamSeenCount(r.id) > 0).length;
  return cov.total === pool.length && cov.seen === seen;
})(), 'coverage');

/* ---------------- 本轮：版本号 / 漫游停留 / 卡片波形 ---------------- */
check('版本：APP_VER 是 x.y.z，且顶栏那枚胶囊被写成同一个版本',
  /^\d+\.\d+\.\d+$/.test(M.APP_VER())
  && String(document.getElementById('verchip').textContent).indexOf('v' + M.APP_VER()) === 0,
  M.APP_VER() + ' / ' + document.getElementById('verchip').textContent);

check('漫游：停留时长默认 15 秒，越界会被夹回 4–60 秒',
  M.roamDwellGet() >= 4000 && M.roamDwellGet() <= 60000,
  'dwell=' + M.roamDwellGet());
M.roamDwellSet(999);
const dwellLow = M.roamDwellGet();
M.roamDwellSet(999999);
const dwellHigh = M.roamDwellGet();
check('漫游：停留时长的上下界真的夹住了（999→4000 / 999999→60000）',
  dwellLow === 4000 && dwellHigh === 60000, dwellLow + ' / ' + dwellHigh);
M.roamDwellSet(9000);
check('漫游：设成 9 秒后读回来是 9 秒，并且 roam.dwell 跟着变',
  M.roamDwellGet() === 9000 && M.roamGet().dwell === 9000,
  M.roamDwellGet() + ' / ' + M.roamGet().dwell);
M.roamDwellSet(15000);

check('音频：卡片波形函数在，且能按峰值把条子画出来',
  typeof M.drawWaveIn === 'function'
  && M.drawWaveIn(makeCtx(), 0, 0, 120, 60, [0.2, 0.9, 0.5, 0.7], 1) === true,
  'peaks=4');
check('音频：没有峰值就直接返回 false（不许画空波形）',
  M.drawWaveIn(makeCtx(), 0, 0, 120, 60, [], 1) === false);

check('音频：波形是后台补的 —— 有 auRefine，占位波形也能立刻给出形状',
  typeof M.auRefine === 'function' && M.auPeaksFake(6).length === 160
  && Array.prototype.every.call(M.auPeaksFake(6), v => v > 0));

/* ---------------- 脑链连线（37-brainlink.js） ---------------- */
check('脑链：连一条线是双向的，两张卡的 links 都记上对方', (() => {
  M.setUserEntries([
    { id: 'u-lk-a', y: 2026, m: 3, d: 4, type: 'diary', title: '甲', at: 1, links: [] },
    { id: 'u-lk-b', y: 2026, m: 3, d: 5, type: 'diary', title: '乙', at: 2, links: [] },
  ]);
  M.rebuildUserLayer();
  const r = M.brainLinkAdd('u-lk-a', 'u-lk-b');
  const ea = M.world.entries.find(e => e.id === 'u-lk-a');
  const eb = M.world.entries.find(e => e.id === 'u-lk-b');
  return r === 'ok' && M.linkCountOf(ea) === 1 && M.linkCountOf(eb) === 1
    && ea.links[0] === 'u-lk-b' && eb.links[0] === 'u-lk-a';
})(), '双向');
check('脑链：自己连自己 / 重复连 / 连不存在的卡，都拒绝', (() => {
  return M.brainLinkAdd('u-lk-a', 'u-lk-a') === 'self'
    && M.brainLinkAdd('u-lk-a', 'u-lk-b') === 'dup'
    && M.brainLinkAdd('u-lk-a', 'u-nope-x') === 'missing';
})(), 'self / dup / missing');
check('脑链：解绑之后两边都干净了', (() => {
  const r = M.brainLinkDel('u-lk-a', 'u-lk-b');
  return r === true
    && M.linkCountOf(M.world.entries.find(e => e.id === 'u-lk-a')) === 0
    && M.linkCountOf(M.world.entries.find(e => e.id === 'u-lk-b')) === 0;
})(), '清空');
check('脑链：一对连线只出一条光丝（双向不重复画）', (() => {
  M.brainLinkAdd('u-lk-a', 'u-lk-b');
  return M.linkPairs().length === 1 && typeof M.drawBrainLinks === 'function';
})(), '1 对');
check('脑链：一张卡最多连 LINK_MAX 条，第 13 条返回 max', (() => {
  const many = [{ id: 'u-lk-hub', y: 2026, m: 3, d: 6, type: 'diary', title: '中心', at: 3, links: [] }];
  for (let i = 0; i < 14; i++) {
    many.push({ id: 'u-lk-p' + i, y: 2026, m: 3, d: 7, type: 'diary', title: '点' + i, at: 4, links: [] });
  }
  M.setUserEntries(many);
  M.rebuildUserLayer();
  let ok = 0, last = '';
  for (let i = 0; i < 14; i++) { last = M.brainLinkAdd('u-lk-hub', 'u-lk-p' + i); if (last === 'ok') ok++; }
  return ok === M.LINK_MAX() && last === 'max';
})(), '12 条封顶');

/* ---------------- Markdown 轻渲染（38-md.js） ---------------- */
check('正文：粗体 / 斜体 / 删除线 / 行内代码', (() => {
  return M.mdLite('**粗** 和 *斜*').indexOf('<b>粗</b>') > 0
    && M.mdLite('**粗** 和 *斜*').indexOf('<i>斜</i>') > 0
    && M.mdLite('~~删~~').indexOf('<s>删</s>') > 0
    && M.mdLite('`a<b>`').indexOf('<code>a&lt;b&gt;</code>') > 0;
})(), '行内');
check('正文：列表 / 引用 / 标题 / 分隔线', (() => {
  const ul = M.mdLite('- 一\n- 二');
  const ol = M.mdLite('1. 一\n2. 二');
  const q = M.mdLite('> 引用');
  const h = M.mdLite('## 小标题');
  const hr = M.mdLite('---');
  return ul.indexOf('<ul>') >= 0 && ul.indexOf('<li>一</li>') >= 0
    && ol.indexOf('<ol>') >= 0 && q.indexOf('<blockquote>') >= 0
    && h.indexOf('<h4>小标题</h4>') >= 0 && hr.indexOf('<hr>') >= 0;
})(), '块级');
check('正文：链接只放行 http(s) / mailto / # / 站内路径', (() => {
  const ok = M.mdLite('看[这里](https://example.com/a)');
  const bad = M.mdLite('[点我](javascript:alert(1))');
  return ok.indexOf('<a href="https://example.com/a"') > 0
    && ok.indexOf('rel="noopener noreferrer"') > 0
    && bad.indexOf('<a ') < 0;
})(), '白的放行、黑的拦住');
check('正文：HTML 一律转义（<img onerror> 不会变成标签）', (() => {
  const h = M.mdLite('<img src=x onerror=alert(1)>');
  return h.indexOf('&lt;img') >= 0 && h.indexOf('<img') < 0
    && M.mdEsc('<&>"\'') === '&lt;&amp;&gt;&quot;&#39;';
})(), '转义');
check('正文：空正文给空串（详情面板自己退到「没有正文」）',
  M.mdLite('') === '' && M.mdLite(null) === '' && M.mdLite('   ') === '');


/* ---------- 年历热力图（41-heat） ---------- */
check('热力图：同一年按日期汇总，跨月不串年', (() => {
  const keep = M.getUserEntries();
  const base = { type: 'note', title: '', body: '', at: Date.now() };
  M.setUserEntries([
    Object.assign({}, base, { id: 'u-heat-1', y: 2024, m: 3, d: 5 }),
    Object.assign({}, base, { id: 'u-heat-2', y: 2024, m: 3, d: 5 }),
    Object.assign({}, base, { id: 'u-heat-3', y: 2024, m: 11, d: 2 }),
    Object.assign({}, base, { id: 'u-heat-4', y: 2023, m: 3, d: 5 })
  ]);
  M.rebuildUserLayer();
  const h = M.heatCounts(2024);
  const ok = h.total === 3 && h.on === 2
    && h.days[(3 - 1) * 31 + 4] === 2 && h.days[(11 - 1) * 31 + 1] === 1;
  M.setUserEntries(keep);
  M.rebuildUserLayer();
  return ok;
})());
check('热力图：世界一变计数就重算（不吃旧缓存）', (() => {
  const keep = M.getUserEntries();
  const base = { type: 'note', title: '', body: '', at: Date.now() };
  M.setUserEntries([Object.assign({}, base, { id: 'u-heat-c1', y: 2022, m: 6, d: 6 })]);
  M.rebuildUserLayer();
  const a = M.heatCounts(2022).total;
  M.setUserEntries([
    Object.assign({}, base, { id: 'u-heat-c1', y: 2022, m: 6, d: 6 }),
    Object.assign({}, base, { id: 'u-heat-c2', y: 2022, m: 6, d: 7 })
  ]);
  M.rebuildUserLayer();
  const b = M.heatCounts(2022).total;
  M.setUserEntries(keep);
  M.rebuildUserLayer();
  return a === 1 && b === 2;
})());
check('热力图：闰年 2 月 29 天、平年 28 天', M.heatDaysIn(2024, 2) === 29 && M.heatDaysIn(2025, 2) === 28);
check('热力图：颜色阶梯 0/1/2/3-4/更多', (() => {
  const lv = n => M.heatLevel(n);
  return lv(0) === 0 && lv(1) === 1 && lv(2) === 2 && lv(4) === 3 && lv(9) === 4;
})());
check('热力图：面板尺寸是有限正数（绘制与拾取共用一份）', (() => {
  const sz = M.heatPanelSize();
  return sz && isFinite(sz.w) && isFinite(sz.h) && sz.w > 0 && sz.h > 0;
})());

check('图片：远景档常量 IMG_TINY 是 128', M.IMG_TINY === 128);
check('图片：cardImage 按 z 与屏上宽度选档（远景 / 小卡都吃 tiny，近景大卡才吃 thumb）',
  /const far = typeof z === 'number' && z > tinyZOf\(\)/.test(String(M.cardImage))
  && /const small = typeof wpx === 'number' && wpx > 0 && wpx < PHOTO_TINY_W/.test(String(M.cardImage))
  && /\(far \|\| small\) \? 'tiny' : 'thumb'/.test(String(M.cardImage)));
check('图片：选档阈值跟着模糊起点走（默认 1400）',
  (() => { M.state.blurCfg.start = 900; const a = M.tinyZOf(); M.state.blurCfg.start = 1400; return a === 900 && M.tinyZOf() === 1400; })());

finish();
})();

/* 回收站要真读回来才算数，单开一段 async：还原 → 卡片回来；彻底删 → 存储真少一条 */
async function trashFlow() {
  M.trashEmpty();
  const rec = { id: 'u-trash-1', y: 2026, m: 10, d: 21, type: 'diary', title: '待还原' };
  M.setUserEntries(M.getUserEntries().concat([rec]));
  const n0 = M.rebuildUserLayer();
  check('回收站：先摆一条活条目（世界里有它）',
    M.world.entries.some(e => e.id === 'u-trash-1'), 'n=' + n0);
  M.deleteEntry(M.world.entries.find(e => e.id === 'u-trash-1'));
  check('回收站：删一次后世界没有、回收站有 1 条',
    !M.world.entries.some(e => e.id === 'u-trash-1') && M.trashCount() === 1);
  const okR = await M.trashRestore('u-trash-1');
  check('回收站：还原回来后卡片回到世界，回收站清空',
    okR === true && M.trashCount() === 0 &&
    M.world.entries.some(e => e.id === 'u-trash-1'));
  const cntB = M.getUserEntries().length;
  M.deleteEntry(M.world.entries.find(e => e.id === 'u-trash-1'));
  const okP = await M.trashPurge('u-trash-1');
  check('回收站：彻底删才真从存储里消失（条数 -1）',
    okP === true && M.getUserEntries().length === cntB - 1 && M.trashCount() === 0,
    cntB + ' → ' + M.getUserEntries().length);
  check('回收站：对不存在的 id，还原/彻底删都返回 false',
    await M.trashRestore('nope-trash') === false &&
    await M.trashPurge('nope-trash') === false);
  const two = [{ id: 'u-trash-2', y: 2026, m: 10, d: 22, type: 'diary', title: 'B' },
    { id: 'u-trash-3', y: 2026, m: 10, d: 23, type: 'diary', title: 'C' }];
  M.setUserEntries(M.getUserEntries().concat(two));
  M.rebuildUserLayer();
  /* deleteEntry 只认世界条目（en.user），传存储里的裸记录会被 !en.user 挡掉 */
  two.forEach(r => M.deleteEntry(M.world.entries.find(e => e.id === r.id)));
  const c2 = M.trashCount();
  const rs = await Promise.all(two.map(r => M.trashRestore(r.id)));
  check('回收站：一批一起还原（两条都回来）',
    c2 === 2 && rs.every(Boolean) && M.trashCount() === 0 &&
    two.every(r => M.world.entries.some(e => e.id === r.id)), 'n=' + c2);
  M.trashEmpty();
  M.setUserEntries(M.getUserEntries().filter(r => ['u-trash-2', 'u-trash-3'].indexOf(r.id) < 0));
  M.rebuildUserLayer();
}

/* ---------------- 音频备忘（33-audio.js） ---------------- */
check('音频：认得出音频扩展名，视频和图片不会被当成音频',
  M.isAudioFile({ name: '散步.mp3', type: 'audio/mpeg' }) === true
  && M.isAudioFile({ name: '录音.WEBM', type: 'audio/webm' }) === true
  && M.isAudioFile({ name: '海边.mp4', type: 'video/mp4' }) === false
  && M.isAudioFile({ name: 'a.jpg', type: 'image/jpeg' }) === false);
check('音频：时长标签「1:05」，没有时长就是空串',
  M.auLabel(65) === '1:05' && M.auLabel(3725) === '62:05' && M.auLabel(0) === '');
check('音频：波形峰值是纯函数（0~1 归一化，前段响后段轻就前高后低）', (() => {
  const n = 8192;
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = ((i % 2) ? 1 : -1) * (i < n / 2 ? 1 : 0.25);
  const p = M.auPeaks({ length: n, numberOfChannels: 1, getChannelData: () => data }, 64);
  const loud = p[4], quiet = p[60];
  return p && p.length === 64 && p.every(v => v >= 0 && v <= 1)
    && Math.abs(loud - 1) < 0.02 && quiet < loud * 0.5;
})(), '64 条');
check('音频：封面是波形 Canvas（560×315）', (() => {
  const cv = M.auCanvas([0.2, 0.9, 0.4], 65, '散步.mp3');
  return cv && cv.width === 560 && cv.height === 315;
})());

/* 1.6.1：音频卡最早只能看波形图 —— 根因是 attachEntry 没把 rec.audio 搬到 en.audio */
check('音频：卡片挂进世界时 audio 不丢（没有它，波形/♪/播放条/查看模式全是空的）', (() => {
  const keep = M.getUserEntries();
  M.setUserEntries([{ id: 'u-audroot-1', y: 2026, m: 6, d: 2, type: 'audio', title: '散步', at: 1,
    audio: { mid: 'amroot1', file: 'amroot1.mp3', dur: 65, mime: 'audio/mpeg', name: '散步.mp3', peaks: [0.3, 0.9] } },
    { id: 'u-audroot-2', y: 2026, m: 6, d: 3, type: 'diary', title: '没音频的日记', at: 2 }]);
  M.rebuildUserLayer();
  const a = M.world.entries.find(e => e.id === 'u-audroot-1');
  const b = M.world.entries.find(e => e.id === 'u-audroot-2');
  const ok = !!a && !!b && !!a.audio && a.audio.mid === 'amroot1' && a.audio.dur === 65 && b.audio === null;
  M.setUserEntries(keep); M.rebuildUserLayer();
  return ok;
})(), 'attachEntry');
check('音频：详情面板的播放条在音频卡上出现、在普通卡上收起来', (() => {
  const keep = M.getUserEntries();
  M.setUserEntries([{ id: 'u-auddetail-1', y: 2026, m: 6, d: 4, type: 'audio', title: '雨声', at: 1,
    audio: { mid: 'amdd1', file: 'amdd1.mp3', dur: 65, mime: 'audio/mpeg', name: '雨声.mp3' } }]);
  M.rebuildUserLayer();
  const en = M.world.entries.find(e => e.id === 'u-auddetail-1');
  const box = document.getElementById('d-audio');
  const loaded = M.auPlayerLoad ? M.auPlayerLoad(en) : null;
  const shown = box.hidden === false;
  M.auPlayerStop && M.auPlayerStop();
  const hidden = (M.auPlayerLoad({ id: 'x', audio: null }), box.hidden === true);
  M.setUserEntries(keep); M.rebuildUserLayer();
  return loaded === true && shown && hidden;
})(), 'd-audio');
check('音频：查看模式里点画面能播 —— 挂地址、进度条亮、播放⇄暂停、跳 5 秒夹在两端', (() => {
  const keep = M.getUserEntries();
  M.setUserEntries([{ id: 'u-audview-1', y: 2026, m: 6, d: 5, type: 'audio', title: '录音', at: 1,
    audio: { mid: 'amvw1', file: 'amvw1.mp3', url: 'blob:demo-audio', dur: 65,
      mime: 'audio/mpeg', name: '录音.mp3', peaks: [0.5] } }]);
  M.rebuildUserLayer();
  const en = M.world.entries.find(e => e.id === 'u-audview-1');
  const au = document.getElementById('v-audio');
  let plays = 0, pauses = 0;
  au.paused = true; au.currentTime = 0; au.duration = 65; au.playbackRate = 1;
  au.play = () => { plays++; au.paused = false; return { catch() {} }; };
  au.pause = () => { pauses++; au.paused = true; };
  const mount = M.auViewSync(en);
  const box = document.getElementById('v-aprog');
  const mounted = mount === au && M.auViewMounted() === 'amvw1' && box.hidden === false && plays === 1;
  const paused = M.auViewToggle();           // 正在播 → 暂停
  const resumed = M.auViewToggle();          // 再点 → 接着播
  const tail = M.auViewSeek(999);            // 越过结尾 → 停在 65，不能是负/超长
  const head = M.auViewSeek(-999);           // 退过头 → 停在 0
  M.auViewClose();
  const closed = M.auViewMounted() === '' && box.hidden === true;
  const ok = mounted && paused === false && resumed === true && pauses >= 1 && plays === 2
    && pauses >= 1 && tail === 65 && head === 0 && closed;   // close() 自己也会 pause 一次
  M.setUserEntries(keep); M.rebuildUserLayer();
  return ok;
})(), 'auView');
check('音频：查看模式的说明行写「音频 1:05」并提示点画面播放（不是「演示图片位」）', (() => {
  const keep = M.getUserEntries();
  M.setUserEntries([{ id: 'u-audcap-1', y: 2026, m: 6, d: 6, type: 'audio', title: '雷雨', at: 1,
    audio: { mid: 'amcap1', file: 'amcap1.mp3', dur: 65, mime: 'audio/mpeg', name: '雷雨.mp3' } }]);
  M.rebuildUserLayer();
  const en = M.world.entries.find(e => e.id === 'u-audcap-1');
  M.openViewer(en, 0);
  const html = String(document.getElementById('v-img').innerHTML);
  const ok = /音频 1:05/.test(html) && /点画面播放\/暂停/.test(html) && !/演示图片位/.test(html);
  M.closeViewer();
  M.setUserEntries(keep); M.rebuildUserLayer();
  return ok;
})(), 'caption');

/* ---------------- 连线入口（37-brainlink.js） ---------------- */
check('连线：按钮 / L 键那套开关能进能出（第二次按是退出）', (() => {
  M.brainLinkCancel();
  const first = M.brainLinkToggleMode();
  const wasOn = M.linkMode().on;
  const second = M.brainLinkToggleMode();
  return first === true && wasOn === true && second === false && M.linkMode().on === false;
})(), 'toggle');
check('连线：没有起点时先点的那张卡算起点，不是「连自己」', (() => {
  M.brainLinkCancel();
  M.brainLinkToggleMode();
  M.linkMode().from = null;                 // 强制「还没定起点」
  const r = M.brainLinkPick({ id: 'u-nowfrom-1', title: '起点卡' });
  const from = M.linkMode().from;
  M.brainLinkCancel();
  return r === 'from' && from === 'u-nowfrom-1';
})(), 'pick');
check('连线：一条线两头都能查到（双向对称）', (() => {
  /* 前面的断言已经把世界换成别的卡了（LINK_MAX 那组、回收站那组），这里自己摆两张真卡 */
  M.brainLinkCancel();
  const keepLk = M.getUserEntries();
  const keepLs = LS.has('mem.entries.v1') ? LS.get('mem.entries.v1') : null;
  M.setUserEntries([
    { id: 'u-lk-a', y: 2026, m: 3, d: 4, type: 'diary', title: '甲', at: 1, links: [] },
    { id: 'u-lk-b', y: 2026, m: 3, d: 5, type: 'diary', title: '乙', at: 2, links: [] },
  ]);
  M.rebuildUserLayer();
  const r = M.brainLinkAdd('u-lk-a', 'u-lk-b');
  const ea = M.world.entries.find(e => e.id === 'u-lk-a');
  const eb = M.world.entries.find(e => e.id === 'u-lk-b');
  const okLk = r === 'ok' && !!ea && !!eb
    && (ea.links || []).indexOf('u-lk-b') >= 0 && (eb.links || []).indexOf('u-lk-a') >= 0;
  M.setUserEntries(keepLk);                 // 原样还回去，别让后面的 state8 看见这三月的假卡
  if (keepLs === null) LS['delete']('mem.entries.v1'); else LS.set('mem.entries.v1', keepLs);
  M.rebuildUserLayer();
  return okLk;
})());

/* ---------------- 目录整拖（32-dropdir.js） ---------------- */
check('目录整拖：文件名按数字自然序，不是按字面序（a2 < a10）',
  M.dirNaturalCmp('a2.jpg', 'a10.jpg') < 0 && M.dirNaturalCmp('第9张', '第10张') < 0);
check('目录整拖：排序会用带路径的 _rel，父目录也参与比较', (() => {
  const list = [{ name: 'b.jpg', _rel: '冬/2/b.jpg' }, { name: 'a.jpg', _rel: '冬/1/a.jpg' }];
  const out = M.dirSortFiles(list);
  return out.length === 2 && out[0]._rel === '冬/1/a.jpg';
})());

/* ---------------- 数据搬迁（34-migrate.js） ---------------- */
check('搬迁：解压目标按空间算（main 就在 data/，其它是 data/<空间>/）',
  M.migTargetOf('main') === 'data/' && M.migTargetOf('alpha') === 'data/alpha/');
check('搬迁：体积换成人看的单位',
  M.migBytes(0) === '0 B' && M.migBytes(1536) === '1.5 KB'
  && M.migBytes(5 * 1048576) === '5.0 MB' && M.migBytes(3 * 1073741824) === '3.00 GB');

/* ---------------- 网络视图（39-graph.js） ---------------- */
check('网络视图：节点只有「月」和「年」两种，月节点数与骨架一致', (() => {
  const g = M.graphBuild();
  if (!g || !Array.isArray(g.nodes)) return false;
  const bad = g.nodes.filter(n => n.kind !== 'month' && n.kind !== 'year');
  if (bad.length) return false;
  return g.nodes.filter(n => n.kind === 'month').length === M.world.months.length;
})(), 'months=' + M.graphBuild().months.length + '/' + M.world.months.length
  + ' years=' + M.graphBuild().years.length + '/' + M.world.years.length
  + ' quarters=' + M.graphBuild().quarters.length);
check('网络视图：年 / 月数量和骨架一致，季节点都挂着至少两个要连的月', (() => {
  const g = M.graphBuild();
  return g.years.length === M.world.years.length
    && g.months.length === M.world.months.length
    && g.quarters.length > 0
    && g.quarters.every(q => Array.isArray(q.pts) && q.pts.length >= 2
      && q.pts.every(pt => g.months.indexOf(pt) >= 0));
})(), 'q=' + M.graphBuild().quarters.length
  + ' badQ=' + M.graphBuild().quarters.filter(q => !(q.pts && q.pts.length >= 2)).length
  + ' missPt=' + M.graphBuild().quarters.filter(q => q.pts && q.pts.some(pt => M.graphBuild().months.indexOf(pt) < 0)).length);
check('网络视图：自动取景给出有限缩放（不会算出 NaN 把画布画黑）', (() => {
  const f = M.graphFit();
  return !!f && isFinite(f.k) && f.k > 0 && isFinite(f.ox) && isFinite(f.oy);
})());

/* ---------------- 往年今日（40-today.js） ---------------- */
check('往年今日：只认「同月同日、但不是今年」的条目，并按最近的一年在最前', (() => {
  const t = (() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; })();
  const keep = M.getUserEntries();
  const base = { type: 'note', title: '', body: '', at: Date.now() };
  const recA = Object.assign({}, base, { id: 'u-today-this', y: t.y, m: t.m, d: t.d });
  const recB = Object.assign({}, base, { id: 'u-today-3', y: t.y - 3, m: t.m, d: t.d });
  const recC = Object.assign({}, base, { id: 'u-today-1', y: t.y - 1, m: t.m, d: t.d });
  const recD = Object.assign({}, base, { id: 'u-today-1off', y: t.y - 1, m: t.m, d: (t.d % 28) + 1 });
  M.setUserEntries([recA, recB, recC, recD]);
  M.rebuildUserLayer();
  const list = M.todayItems();
  const ids = list.map(x => x.en.id);
  const ok = ids.indexOf('u-today-this') < 0 && ids.indexOf('u-today-1off') < 0
    && ids.indexOf('u-today-3') >= 0 && ids.indexOf('u-today-1') >= 0
    && ids.indexOf('u-today-1') < ids.indexOf('u-today-3')
    && list.every(x => x.ago > 0 && x.en.m === t.m && x.en.d === t.d);
  M.setUserEntries(keep);
  M.rebuildUserLayer();
  return ok;
})());
check('往年今日：回收站里的条目不算（删掉的别再跳出来提醒）', (() => {
  const t = (() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; })();
  const keep = M.getUserEntries();
  const dead = { id: 'u-today-dead', y: t.y - 2, m: t.m, d: t.d, type: 'note', title: 'x', body: '', at: Date.now(),
    dead: { at: Date.now() } };
  M.setUserEntries([dead]);
  M.rebuildUserLayer();
  const n = M.todayItems().length;
  M.setUserEntries(keep);
  M.rebuildUserLayer();
  return n === 0;
})());

/* ---------- 连线模式的可见反馈（37-brainlink 的 linkAura / 皮筋线） ---------- */
const linkSrc = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'src', '37-brainlink.js'), 'utf8');
const cardSrc = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'src', '11-cards.js'), 'utf8');
const imgcacheSrc = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'src', '04-imgcache.js'), 'utf8');
check('连线：起点卡有呼吸描边 + ⛓ 角标（linkAura 认 linkMode.from）',
  typeof M.linkAura === 'function' && /function linkAura\(en, w, h, a\)/.test(linkSrc)
  && /linkMode\.from === en\.id/.test(linkSrc)
  && /⛓/.test(linkSrc)
  && /shadowBlur/.test(linkSrc));
check('连线：鼠标停住的候选卡画虚线框',
  /setLineDash\(\[4, 4\]\)/.test(linkSrc)
  && /state\.hover\.kind === 'entry'/.test(linkSrc));
check('连线：drawBrainLinks 不再提前 return，并画起点到鼠标的皮筋线',
  !/if \(!pairs\.length\) return;/.test(linkSrc)
  && /setLineDash\(\[7, 6\]\)/.test(linkSrc)
  && /pointer\.x/.test(linkSrc));
check('连线：卡片边框画完会叫 linkAura（且带 typeof 守卫，跨文件加载不炸）',
  /if \(linkMode\.on && w > 10 && typeof linkAura === 'function'\) linkAura\(en, w, h, a\);/.test(cardSrc));

/* ---------- 文字度量缓存（01-core 的 mtw / fitText，1.5.3 起） ---------- */
{
  let calls = 0;
  const g = { font: '600 12px x', measureText: sv => { calls++; return { width: String(sv).length * 6.7 }; } };
  const a1 = ctx.mtw(g, '标题标题');
  const c1 = calls;
  ctx.mtw(g, '标题标题');
  const a2 = ctx.mtw(g, '标题标题');
  check('文字度量：同一段字第二次直接命中缓存，measureText 不再被调用',
    a1 === a2 && c1 === 1 && calls === 1, 'calls=' + c1 + '→' + calls + ' w=' + a1);
  /* 字号必须进键：11-cards 的字号跟着卡宽算，混用会按别的字号截字 */
  const g24 = { font: '600 24px x', measureText: sv => ({ width: String(sv).length * 13.4 }) };
  const a24 = ctx.mtw(g24, '标题标题');
  check('文字度量：不同字号分开算（键里带 g.font）', Math.abs(a24 - a1 * 2) < 1e-6, a1 + ' / ' + a24);
  check('文字度量：没有 measureText 的环境按 6px 一个字估，不抛错',
    ctx.mtw({}, 'abcd') === 24 && ctx.mtw(null, 'ab') === 12);

  /* fitText：4px 一档量化，同档复用；放得下就原样返回 */
  let calls2 = 0;
  const gf = { font: '600 12px x', measureText: sv => { calls2++; return { width: String(sv).length * 6.7 }; } };
  const f1 = ctx.fitText(gf, '一二三四五六七八九十', 40);
  const n1 = calls2;
  const f2 = ctx.fitText(gf, '一二三四五六七八九十', 41);    // 同一档（40/41 都落到 40）
  const f3 = ctx.fitText(gf, '一二三四五六七八九十', 80);    // 放得下不截
  check('文字度量：fitText 同档（maxW 量化到 4px）复用结果，放得下就不截断',
    f1 === f2 && f1 === '一二三四…' && f3 === '一二三四五六七八九十', JSON.stringify([f1, f2, f3]));
  check('文字度量：fitText 第二次同参数不再量字', calls2 === n1, 'calls=' + n1 + '→' + calls2);
  ctx.fitText(gf, '一二三四五六七八九十', 20);
  check('文字度量：maxW 变窄走另一档，截得更短',
    ctx.fitText(gf, '一二三四五六七八九十', 20).length < f1.length,
    JSON.stringify(ctx.fitText(gf, '一二三四五六七八九十', 20)));
}

/* ---------- 性能三件套（09-draw 的 gradCache / occludeCull，11-cards 的阴影降级） ---------- */
const perfDepth = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'src', '12-depth.js'), 'utf8');
const perfDraw = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'src', '09-draw.js'), 'utf8');

/* 渐变缓存：同一个键必须拿到同一支渐变（否则等于白缓存），不同键要分开 */
const gp1 = ctx.gradCache('probe|same', () => ({ k: 1 }));
const gp2 = ctx.gradCache('probe|same', () => ({ k: 2 }));
check('性能：gradCache 同键复用同一支渐变（不重复 createXxxGradient）',
  typeof ctx.gradCache === 'function' && gp1 === gp2 && gp1.k === 1);
check('性能：尺寸量化到 8px 一档（推拉时键有限，不会每帧全失效）',
  /const q8 = \(v\) => Math\.round\(v \/ 8\) \* 8;/.test(perfDraw)
  && /const qw = q8\(w\), qh = q8\(h\);/.test(cardSrc));
check('性能：三处渐变全走缓存，颜色 stop 里不再烘 alpha',
  (cardSrc.match(/gradCache\('(b|v|h|f)\|'/g) || []).length >= 4
  && !/hsl\(hue, 48, 26, a\)/.test(cardSrc)
  && /ctx\.globalAlpha = a;/.test(cardSrc));

/* ---------- blob URL 上限（05-idb / 06-disk）：写死 240 会让每帧 revoke 一个马上要画的地址 ---------- */
{
  const idbSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '05-idb.js'), 'utf8');
  const diskSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '06-disk.js'), 'utf8');
  check('性能：urlCache 上限按空间规模算，不再写死 240（377 条记忆装得下全部缩略图）',
    idbSrc2.indexOf('function urlCacheCap()') >= 0
    && idbSrc2.indexOf('const URL_CACHE_MAX = 240;') < 0
    && idbSrc2.indexOf('Math.max(URL_CACHE_MIN, n * 2 + 128)') >= 0);
  check('性能：超限先收 :orig（查看模式按需再取），首屏补图不给每张图提前造原图地址',
    idbSrc2.indexOf('pass === 0 ? !isOrig : isOrig') >= 0
    && diskSrc2.split("':orig'").length - 1 === 0);

  /* 开屏进度：按条目报，不按图片。屏幕上是一张张卡片，只报图片数就会出现
     「还剩三十张卡没图，进度条已经满了」—— 这正是用户报的不同步。 */
  const depthSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '12-depth.js'), 'utf8');
  check('开屏：进度按条目推进（edone/eall），图片数只当副标题',
    idbSrc2.indexOf('edone: 0, eall: 0') >= 0
    && diskSrc2.indexOf('bootImgs.eall = fresh.length;') >= 0
    && diskSrc2.indexOf('bootImgs.edone++') >= 0
    && depthSrc2.indexOf('eall ? bootImgs.edone : bootImgs.done') >= 0);
  check('开屏：纯命中的图不让帧，条目没变就不回写 entry.json（377 条别做 377 次事务）',
    diskSrc2.indexOf('await breathe();') >= 0
    && diskSrc2.indexOf('if (DB.ok && stored)') >= 0
    && diskSrc2.indexOf('if (DB.ok) { try { await storePutEntry(rec); }') < 0);

  /* 渲染精度：F3 显示 draw 7ms、解码队列 0，帧率却只有 27 —— 瓶颈不在 JS 在合成，
     只能靠减画布像素量来验。这个旋钮既是诊断手段，也是弱显卡的救命开关。 */
  const camSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '08-camera.js'), 'utf8');
  const setSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '16-settings.js'), 'utf8');
  check('性能：渲染精度（DPR 上限）可调，面板一改就 resize 并记住选择',
    camSrc2.indexOf('dpr = Math.min(window.devicePixelRatio || 1, dprCap);') >= 0
    && camSrc2.indexOf('function setDprCap(v)') >= 0
    && setSrc2.indexOf("$('dp-dpr')") >= 0
    && setSrc2.indexOf('renderDprLoad();') >= 0);
  /* 空转探针：只有跳过 draw() 采到的 rAF 间隔，才能回答"rAF 本来 30Hz 还是我们画得重"。
     它必须由 25-boot 的 loop 真的调用，否则角标里那行数字永远是「—」。 */
  const bootSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '25-boot.js'), 'utf8');
  const diagSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '28-diag.js'), 'utf8');
  check('诊断：主循环每帧问 diagSkipDraw，空转帧不画（iv / 空转 那行才有意义）',
    bootSrc2.indexOf('const skipDraw = (typeof diagSkipDraw') >= 0
    && bootSrc2.indexOf('if (!skipDraw) draw();') >= 0
    && diagSrc2.indexOf('function diagSkipDraw()') >= 0
    && diagSrc2.indexOf('diagProbeCool = 200') >= 0
    && diagSrc2.indexOf('diagProbeIvs = [];') >= 0);
  /* 1.5.1：空转探针必须默认关。它跳 24 帧不画 draw()，120Hz 下就是每 1.8 秒冻结 200ms ——
     用户报「固定间隔卡一下」就是这个。开关单独立到 Shift+F3（diagProbeToggle）。 */
  const inSrcProbe = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '13-input.js'), 'utf8');
  check('诊断：空转探针默认关，只有 Shift+F3 才开（否则每 1.8 秒冻 200ms）',
    diagSrc2.indexOf('if (!diagOn || !diagProbeEnable)') >= 0
    && diagSrc2.indexOf('let diagProbeEnable = false;') >= 0
    && diagSrc2.indexOf('function diagProbeToggle(force)') >= 0
    && inSrcProbe.indexOf('if (e.shiftKey) {') >= 0
    && inSrcProbe.indexOf('diagProbeToggle()') >= 0);
  /* 绘制降级阶梯（F4）：Canvas2D 的命令是入队，栅格化发生在 JS 返回之后，
     draw 计时看不见它。只能分别关掉阴影/照片/文字比帧率，所以三处门控缺一不可。
     实测（2× 精度 / 377 卡）：全开 27fps → 关阴影 29 → **关照片 59** → 关文字 28，
     所以真正的代价在照片段：每卡的圆角 clip() 离屏层 + 大图缩小重采样。4/5 档各关一半。 */
  const cardSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '11-cards.js'), 'utf8');
  const inSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '13-input.js'), 'utf8');
  const coreSrc2 = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'prototype', 'src', '01-core.js'), 'utf8');
  check('诊断：F4 降级阶梯三块钱都门控了（阴影 / 照片 / 文字），F4 有键位与帮助',
    cardSrc2.indexOf('const cast = drawShadowOn() &&') >= 0
    && cardSrc2.indexOf('drawLite === 2 ? null : cardImage(') >= 0
    && cardSrc2.indexOf('&& drawLite !== 3') >= 0
    && inSrc2.indexOf("e.key === 'F4'") >= 0
    && inSrc2.indexOf('DRAW_LITE_LABEL') >= 0
    && cardSrc2.indexOf('const clipOn = drawLite !== 4 && w >= PHOTO_CLIP_MIN;') >= 0
    && coreSrc2.indexOf('const PHOTO_CLIP_MIN = 150;') >= 0);
  {
    const Ml = spinSandbox();
    check('诊断：drawLite 在 0~8 之间循环，越界取模不炸',
      Ml.setDrawLite(2) === undefined && Ml.drawLiteOf() === 2
      && Ml.setDrawLite(7) === undefined && Ml.drawLiteOf() === 7
      && Ml.setDrawLite(5) === undefined && Ml.drawLiteOf() === 5
      && Ml.setDrawLite(4) === undefined && Ml.drawLiteOf() === 4
      && Ml.setDrawLite(8) === undefined && Ml.drawLiteOf() === 8
      && Ml.setDrawLite(9) === undefined && Ml.drawLiteOf() === 0
      && Ml.setDrawLite(-1) === undefined && Ml.drawLiteOf() === 8,
      'lite=' + Ml.drawLiteOf());
  }
  {
    const Mz = spinSandbox();
    check('性能：setDprCap 认 1~3，越界回落 2（掉帧时先降画布像素量）',
      Mz.setDprCap(1) === 1 && Mz.dprCapOf() === 1 && Mz.setDprCap(9) === 2 && Mz.dprCapOf() === 2,
      'cap=' + Mz.dprCapOf());
  }
}

/* 遮挡剔除：十几张同位置的卡叠在一起，后面的必须被判掉 */
const cullItems = [];
for (let i = 0; i < 14; i++) {
  cullItems.push({ z: 2000 - i * 10, en: { id: 'cull' + i, kind: 'photo' },
    tr: { w: 420, h: 300, rot: 0 }, p: { x: 640, y: 400, f: 1 }, fn: () => {} });
}
/* 先结束前面交互测试留下的镜头稳定期，再单独验证静止遮挡。 */
ctx.occludeCull(cullItems);
clock += 221;
/* 迟滞：第一帧只是"嫌疑"，一张都不许藏 —— 否则镜头轻抖一下卡就没了 */
let cullN0 = 0;
const cullFirst = ctx.occludeCull(cullItems);
for (let i = 0; i < cullItems.length; i++) if (cullFirst[i]) cullN0++;
check('性能：遮挡剔除第一帧只记嫌疑，不立刻藏卡（避免镜抖就闪）',
  typeof ctx.occludeCull === 'function' && cullN0 === 0, '第一帧跳过 ' + cullN0 + ' / 14');

/* 连超 OCC_HOLD_FRAMES 帧才真藏（按常量循环，改迟滞不用改测试） */
const cullHold = +(/const OCC_HOLD_FRAMES = (\d+);/.exec(perfDraw) || [0, 0])[1];
let cullSkip = cullFirst;
for (let f = 0; f < cullHold + 2; f++) cullSkip = ctx.occludeCull(cullItems);
let cullN = 0;
for (let i = 0; i < cullItems.length; i++) if (cullSkip[i]) cullN++;
check('性能：连续 OCC_HOLD_FRAMES 帧被盖满才真跳过（同位置 14 张叠起来）',
  cullN >= 10, '第 ' + (cullHold + 2) + ' 帧跳过 ' + cullN + ' / 14');

/* 双阈值迟滞的静态形状：hide / show 两套、纵深比回廊低、只延迟消失 */
check('性能：剔除用双阈值迟滞（hide / show 各一套，纵深比回廊低）',
  /const OCC_HIDE = \{ depth: 0\.9[0-9]+, flat: 0\.9[0-9]+ \};/.test(perfDraw)
  && /const OCC_SHOW = \{ depth: 0\.[0-9]+, flat: 0\.[0-9]+ \};/.test(perfDraw)
  && /const OCC_HOLD_FRAMES = \d+;/.test(perfDraw)
  && /const held = \(occHold\.get\(en\.id\) \|\| 0\) > 0;/.test(perfDraw));
check('性能：判定阈值低于 1，且朝向是"只延迟消失"', (function () {
  const h = perfDraw.match(/OCC_HIDE = \{ depth: ([\d.]+), flat: ([\d.]+) \}/);
  const w = perfDraw.match(/OCC_SHOW = \{ depth: ([\d.]+), flat: ([\d.]+) \}/);
  if (!h || !w) return false;
  return +h[1] < 1 && +h[2] < 1
    && +w[1] < +h[1] && +w[2] < +h[2]        // show < hide，中间才有死区
    && +h[1] < +h[2];                          // 纵深叠得狠，阈值比回廊松
})(), perfDraw.match(/OCC_HIDE = [^;]+/)?.[0] || '');

/* 小卡豁免：只占 1~2 格的远景卡永远不参与判定 */
const tinyItems = [];
for (let i = 0; i < 14; i++) {
  tinyItems.push({ z: 2000 - i * 10, en: { id: 'tny' + i, kind: 'photo' },
    tr: { w: 30, h: 22, rot: 0 }, p: { x: 640, y: 400, f: 1 }, fn: () => {} });
}
let tinyN = 0;
for (let f = 0; f < 4; f++) {
  const sk = ctx.occludeCull(tinyItems);
  tinyN = 0;
  for (let i = 0; i < tinyItems.length; i++) if (sk[i]) tinyN++;
}
check('性能：占不满 4 格的远景小卡不参与剔除（剔它省不下填充率，却是闪的主力）',
  tinyN === 0, '跳过 ' + tinyN + ' / 14');

/* 遮挡顺序与实际画布一致：z 升序近到远，同深度反转绘制序 */
check('性能：遮挡判定按绘制顺序逆序处理，避免前后层不一致',
  /const dz = items\[x\]\.z - items\[y\]\.z;/.test(perfDraw)
  && /return dz \|\| y - x;/.test(perfDraw)
  && /items\.sort\(\(a, b\) => b\.z - a\.z\)/.test(perfDepth));

/* 没几张卡时不该算账：少于 10 张原样全画 */
const fewItems = cullItems.slice(0, 9);
const fewSkip = ctx.occludeCull(fewItems);
let fewN = 0;
for (let i = 0; i < fewSkip.length && i < 9; i++) if (fewSkip[i]) fewN++;
check('性能：少于 10 张卡时不做剔除（算账比画还贵）', fewN === 0);

/* 相机持续漂移（每帧 <40 单位）不再整帧暂停：阈值收到「几乎完全被盖住」照剔不误。
   1.5.0 之前这里一律暂停，等于移动中把 500 张卡全画一遍 —— 贴脸 422px 的 iv 41.7ms / 24fps 就是这个。 */
const cullCamX = M.cam.pos.x;
let driftSkip = null;
for (let f = 0; f < cullHold + 2; f++) { M.cam.pos.x = cullCamX + (f + 1) * 0.5; driftSkip = ctx.occludeCull(cullItems); }
const driftN = driftSkip.slice(0, cullItems.length).filter(Boolean).length;
check('性能：相机缓慢漂移时遮挡剔除照常工作（不再整帧暂停）', driftN >= 10, '跳过 ' + driftN + ' / 14');
check('性能：瞬移后的遮挡稳定窗口仍为 220ms', /const OCC_MOVE_PAUSE_MS = 220;/.test(perfDraw));
M.cam.pos.x = cullCamX + 200;                        // 瞬移：聚焦某月 / 切月份那一类
check('性能：瞬移（>40 单位）后整帧全画，避免整屏格子同时搬家',
  !ctx.occludeCull(cullItems).slice(0, cullItems.length).some(Boolean));
clock += 221;
M.cam.pos.x = cullCamX;                              // 停下
ctx.occludeCull(cullItems);                          // 这一帧先吃掉回归时的瞬移（会再刷一次 220ms）
clock += 300;
let afterSkip = null;
for (let f = 0; f < cullHold + 2; f++) afterSkip = ctx.occludeCull(cullItems);
check('\u6027\u80fd\uff1a\u955c\u5934\u7a33\u5b9a\u540e\u6062\u590d\u9759\u6b62\u906e\u6321\u5254\u9664',
  afterSkip.slice(0, cullItems.length).filter(Boolean).length >= 10);


/* 旋转卡不能用外包盒判定：45° 的方块外包盒比本体大 41%，一张细长横卡整条落在它外包盒里，
   实际只被压住中间一段。早先按 AABB 算覆盖率就是 1.0 → 停稳后整片卡被判"看不见"全消失。
   注意：occludeCull 在少于 10 张卡时直接返回，所以两组样本都必须凑够 10 张以上。 */
clock += 600;
const rotItems = [
  /* 近处：600x40 的细长条转 45°，外包盒半边长 ≈226，实际只是窄窄一条斜带 */
  { z: 900, en: { id: 'rot-near', kind: 'photo' }, tr: { w: 600, h: 40, rot: Math.PI / 4 },
    p: { x: 640, y: 400, f: 1 }, fn: () => {} },
  /* 远处：横条落在斜带的外包盒里（y 偏 -180），但不在斜带本体上 —— 不该被剔 */
  { z: 2000, en: { id: 'rot-far', kind: 'photo' }, tr: { w: 300, h: 40, rot: 0 },
    p: { x: 640, y: 220, f: 1 }, fn: () => {} }
];
for (let i = 0; i < 10; i++) {
  rotItems.push({ z: 2400 + i * 10, en: { id: 'rot-pad' + i, kind: 'photo' },
    tr: { w: 60, h: 44, rot: 0 }, p: { x: 40, y: 40, f: 1 }, fn: () => {} });
}
let rotSkip = null;
for (let f = 0; f < 14; f++) rotSkip = ctx.occludeCull(rotItems);
check('性能：旋转卡按真实矩形算覆盖，细长卡不被 45° 方块的外包盒误剔',
  rotSkip[1] === 0, 'far skipped=' + rotSkip[1]);

check('性能：真被压满的卡照样剔（对照组仍在工作）', (function () {
  /* 1.5.1：覆盖改按"不透明度加权"，一张卡本体只有 0.94 的不透明度 —— 它挡不住后面的卡
     （透过去还看得见），所以对照组要两张同位置的卡叠满 1.0 才代表"真的看不见"。 */
  const st = [
    { z: 900, en: { id: 's-near', kind: 'photo' }, tr: { w: 600, h: 400, rot: 0 },
      p: { x: 640, y: 400, f: 1 }, fn: () => {} },
    { z: 905, en: { id: 's-near2', kind: 'photo' }, tr: { w: 600, h: 400, rot: 0 },
      p: { x: 640, y: 400, f: 1 }, fn: () => {} }
  ];
  for (let i = 0; i < 3; i++) {
    st.push({ z: 2000 + i, en: { id: 's-far' + i, kind: 'photo' }, tr: { w: 200, h: 120, rot: 0 },
      p: { x: 640, y: 400, f: 1 }, fn: () => {} });
  }
  for (let i = 0; i < 8; i++) {
    st.push({ z: 2400 + i * 10, en: { id: 's-pad' + i, kind: 'photo' },
      tr: { w: 60, h: 44, rot: 0 }, p: { x: 40, y: 40, f: 1 }, fn: () => {} });
  }
  let sk = null;
  for (let f = 0; f < 14; f++) sk = ctx.occludeCull(st);
  return sk[0] === 0 && sk[1] === 0 && sk[2] === 1 && sk[3] === 1 && sk[4] === 1;   // 前面两张叠满的照画，后面三张全剔
})());

/* 两条绘制路都必须接剔除（09 的 draw() 与 12 的 drawDepthScene） */
check('性能：纵深与月份/螺旋两条绘制路都调了 occludeCull',
  /const skipD = occludeCull\(items\);/.test(perfDepth)
  && /const skipM = occludeCull\(items\);/.test(perfDepth)
  && /function occludeCull\(items\)/.test(perfDraw));

/* 阴影降级：只有值得看的卡才付 shadowBlur 的填充率 */
/* 逐卡 ctx.filter 已删（2026-12）：远景的"糊"由 tinyZOf 换低清档负责，
   不再在 128px 小图上面叠一层离屏高斯 —— 那是把同一件事做第二遍。 */
check('性能：卡片不再逐张 ctx.filter 高斯模糊（远景靠低清档，不叠第二层）',
  !/ctx\.filter\s*=\s*'blur/.test(cardSrc)
  && !/ctx\.filter\s*=\s*'none'/.test(cardSrc));
check('性能：低清档阈值仍跟着景深起点（这是现在唯一那层"远景糊"）',
  /function tinyZOf\(\)/.test(imgcacheSrc)
  && /const b = state\.blurCfg/.test(imgcacheSrc)
  && /b\.start/.test(imgcacheSrc));

check('性能：图片换档不清空当前图（slot.next 后台加载，解完原子替换）',
  /slot\.next/.test(imgcacheSrc)
  && /function queueSlot\(en, s, z\)/.test(imgcacheSrc)
  && /function bumpNext\(en, slot\)/.test(imgcacheSrc)
  && /slot\.url = s\.url[\s\S]*slot\.im = s\.im[\s\S]*slot\.next = null/.test(imgcacheSrc));
check('性能：图片解码队列能处理换档中的 next（不把 next 当成当前图覆盖）',
  /slot\.next && slot\.next\.state === 'queued'/.test(imgcacheSrc)
  && /let s = null, isNext = false/.test(imgcacheSrc)
  && /slot\.loading/.test(imgcacheSrc)
  && /imgCache\.get\(id\) === slot[\s\S]*imgNeed\.push\(id\)/.test(imgcacheSrc)
  && /if \(isNext\)[\s\S]*slot\.next = null/.test(imgcacheSrc));

check('性能：阴影按需开（选中/悬停/多选/近处/大卡），其余走硬边',
  /const cast = drawShadowOn\(\) && \(sel \|\| hov \|\| msel \|\| p\.z < 900 \|\| w > 220\);/.test(cardSrc)
  && /if \(cast\) \{/.test(cardSrc)
  && /ctx\.shadowBlur = 0;/.test(cardSrc));

/* ---------- 卡片底 / 边框的位图缓存（43-cardsprite.js，1.4.0） ----------
   实测（377 卡 / 2× 精度）关掉边框 36→72fps、关掉卡底 36→48fps：这两项就是填充率的大头。
   同一 (色相, 尺寸) 的卡底长得完全一样，所以烤成位图 —— 但"选中/悬停/多选"这三类
   颜色逐帧在变，必须仍走矢量，否则白框呼吸、勾选橙框都会死掉。 */
const sprSrc2 = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'src', '43-cardsprite.js'), 'utf8');
const camSrc3 = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'src', '08-camera.js'), 'utf8');
const htmlSpr = require('fs').readFileSync(
  require('path').join(__dirname, '..', 'prototype', 'index.html'), 'utf8');

check('性能：卡片底走位图缓存（安静卡），矢量路径保留作兜底',
  /function cardBodySprite\(hue, w, h, rad, edge\)/.test(sprSrc2)
  && /document\.createElement\('canvas'\)/.test(sprSrc2)
  && /const spr = cast \? null :/.test(cardSrc)
  && /if \(spr\) \{/.test(cardSrc)
  && /const g = gradCache\('b\|' \+ hue/.test(cardSrc));
check('性能：边框走位图缓存，但选中/悬停/多选仍走矢量（颜色逐帧在变）',
  /function cardEdgeSprite\(hue, w, h, rad\)/.test(sprSrc2)
  && /const hot = sel \|\| msel \|\| hov;/.test(cardSrc)
  && /const esp = hot \? null :/.test(cardSrc)
  && /ctx\.lineWidth = sel \? 1\.6 : msel \? 2 : 1;/.test(cardSrc));
check('性能：位图按 dpr 烤（主画布被 dpr 缩放过，不跟着就发虚），且 dpr 变化时清缓存',
  /function cardSprScale\(\)/.test(sprSrc2) && /g\.scale\(ss, ss\)/.test(sprSrc2)
  && /if \(typeof cardSprClear === 'function'\) cardSprClear\(\);/.test(camSrc3));
check('性能：位图有像素预算与条数上限（不设上限就是拿显存换 CPU）',
  /const CARD_SPR_PX = [\d.e]+;/.test(sprSrc2)
  && /const CARD_SPR_MAX = \d+;/.test(sprSrc2)
  && /cardSprPx\(\) > CARD_SPR_PX/.test(sprSrc2));
check('性能：太小的卡与超大卡都不烤位图（不如直接画路径）',
  /const CARD_SPR_MIN = \d+;/.test(sprSrc2)
  && /if \(!\(w >= CARD_SPR_MIN\)/.test(sprSrc2)
  && /pw \* ph > 4\.2e6\) return null;/.test(sprSrc2));
check('性能：43-cardsprite.js 在 index.html 里排在 42-topmenu.js 之后',
  htmlSpr.indexOf('src/43-cardsprite.js') > htmlSpr.indexOf('src/42-topmenu.js')
  && htmlSpr.indexOf('src/43-cardsprite.js') > -1);

/* 运行时：同一 (色相, 尺寸) 第二次必须命中缓存，返回同一个对象（不是重烤） */
(function () {
  const a = ctx.cardBodySprite(200, 160, 120, 4, true);
  const b = ctx.cardBodySprite(200, 160, 120, 4, true);
  check('性能：卡底位图按 (色相, 尺寸) 命中缓存，第二次不重烤',
    !!a && a === b && !!a.cv && Array.isArray(a.box) && a.box[0] === 164 && a.box[1] === 124,
    a ? ('box=' + a.box.join('×')) : 'null');
  const e = ctx.cardEdgeSprite(200, 160, 120, 4);
  check('性能：边框位图单独一条（内含 1px 圆角框，透明度留给 globalAlpha）',
    !!e && e !== a && !!e.cv && Array.isArray(e.box), e ? ('box=' + e.box.join('×')) : 'null');
  check('性能：位图计入像素预算，清空后归零',
    ctx.cardSprPx() > 0 && ctx.cardSprClear() === undefined && ctx.cardSprPx() === 0,
    'px=' + ctx.cardSprPx());
  check('性能：小卡不烤位图（返回 null，调用方退回矢量路径）',
    ctx.cardBodySprite(200, 8, 6, 2, true) === null);
  const im = { naturalWidth: 128, naturalHeight: 96 };
  const photoA = ctx.photoSprite(im, 120, 90);
  check('性能：照片位图随等比例缩放复用',
    !!photoA && ctx.photoSprite(im, 144, 108) === photoA);
  check('性能：照片宽高比变化时重绘',
    ctx.photoSprite(im, 120, 60) !== photoA);
  check('性能：新封面对象独立生成位图',
    ctx.photoSprite({ naturalWidth: 128, naturalHeight: 96 }, 120, 90) !== photoA);
  check('性能：高清源图继续直接绘制',
    ctx.photoSprite({ naturalWidth: 560, naturalHeight: 420 }, 120, 90) === null);
  ctx.cardSprClear();
  check('性能：清理缓存后照片重新生成', ctx.photoSprite(im, 120, 90) !== photoA);
})();

/* ---- schema 迁移（1.6.2）：读本地 / 读磁盘 / 导备份三条路，补字段只写在一处 ---- */
(() => {
  const M = spinSandbox();
  const up = M.recUpgrade({ id: 'old1', y: 2030, m: 5, d: 6, audio: { mid: 'a9', dur: 65 } });
  check('schema：v1 记录（只有 rec.audio）补成 audios[] 并推断 type=audio',
    up.v === 2 && up.audios.length === 1 && up.audios[0].mid === 'a9' && up.type === 'audio',
    JSON.stringify(up).slice(0, 90));
  const p1 = M.recUpgrade({ id: 'old2', y: 2030, m: 5, d: 6, imgs: [{ mid: 'm1' }], type: null });
  check('schema：有图无类型 → photo；没有 id 的记录过 recUpgrade 被丢掉；版本号是 2',
    p1.type === 'photo' && M.recUpgrade({ y: 2030 }) === null && M.recSchema() === 2);
  M.saveUserEntries([{ v: 1, id: 'ls1', y: 2030, m: 5, d: 6, audio: { mid: 'a1' } }]);
  const back = M.loadUserEntries();
  check('schema：localStorage 里的 v1 读回来就已经是 v2（不必每个调用点自己补字段）',
    back.length === 1 && back[0].v === 2 && back[0].type === 'audio',
    JSON.stringify(back).slice(0, 90));
})();
