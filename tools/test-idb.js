'use strict';
/* 脑链空间 · IndexedDB 原图链路测试
   为什么要单独一支：tools/smoke.js 的 mock 里没有 indexedDB，
   所以「原图进库、卡片取缩略图、查看模式取原图」这条路它测不到。
   这里给一个内存版 IndexedDB（够 app.js 用：open/upgradeneeded/createObjectStore/put/get/getAll/delete），
   把真实代码跑一遍。

   运行：node tools/test-idb.js */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const srcMod = require('./load-src');
// 21 个 src/NN-*.js 拼起来（等价于浏览器按 <script> 顺序加载）
const runAll = ctx => srcMod.runEach(ctx, vm);    // 逐个 <script>，与浏览器一致

const oks = [];
const fails = [];
function check(name, cond, info) {
  if (cond) oks.push(name + (info !== undefined ? ' · ' + info : ''));
  else fails.push(name + (info !== undefined ? ' · ' + info : ''));
}

/* ---------------- 内存版 IndexedDB ---------------- */
function makeIDB() {
  const stores = new Map();      // name -> Map(key -> value)
  const later = fn => setTimeout(fn, 0);

  function storeAPI(name) {
    const m = stores.get(name);
    const mk = () => ({ result: undefined, onsuccess: null, onerror: null });
    return {
      put(v) { const r = mk(); later(() => { m.set(v.id, v); r.result = v.id; r.onsuccess && r.onsuccess(); }); return r; },
      get(k) { const r = mk(); later(() => { r.result = m.get(k); r.onsuccess && r.onsuccess(); }); return r; },
      getAll() { const r = mk(); later(() => { r.result = Array.from(m.values()); r.onsuccess && r.onsuccess(); }); return r; },
      delete(k) { const r = mk(); later(() => { m.delete(k); r.onsuccess && r.onsuccess(); }); return r; }
    };
  }

  const db = {
    objectStoreNames: { contains: n => stores.has(n) },
    createObjectStore(n) { if (!stores.has(n)) stores.set(n, new Map()); return {}; },
    transaction(names) {
      const n = Array.isArray(names) ? names[0] : names;
      return { objectStore: () => storeAPI(n), oncomplete: null, onerror: null };
    },
    close() {}
  };

  return {
    stores,
    open() {
      const req = { result: db, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      later(() => {
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    }
  };
}

/* ---------------- 最小 DOM / 浏览器 API ---------------- */
function noop() {}
const grad = () => ({ addColorStop() {} });
function makeCtx2d() {
  const base = {
    createLinearGradient: grad,
    createRadialGradient: grad,
    createPattern: () => ({}),
    measureText: t => ({ width: String(t).length * 7 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) })
  };
  return new Proxy(base, {
    get(t, p) { return p in t ? t[p] : noop; },
    set(t, p, v) { t[p] = v; return true; }
  });
}
function makeCanvas() {
  return {
    width: 0, height: 0, style: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    getContext: () => makeCtx2d(),
    toBlob(cb) { cb(new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/jpeg' })); },
    toDataURL() { return 'data:image/jpeg;base64,AQID'; },
    addEventListener: noop, setPointerCapture: noop, releasePointerCapture: noop
  };
}
function el(id) {
  const attrs = {};
  return {
    id, textContent: '', innerHTML: '', value: '', style: {}, dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    addEventListener: noop, appendChild: noop, focus: noop, click: noop, remove: noop,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 900 }),
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    querySelectorAll: () => []
  };
}
const els = new Map();
const modes = ['corridor', 'pile', 'scatter'].map(m => { const b = el('mode-' + m); b.dataset.mode = m; return b; });

class FakeImage {
  constructor() { this.complete = false; this.naturalWidth = 0; this.naturalHeight = 0; this._src = ''; }
  set src(v) {
    this._src = v;
    setTimeout(() => {
      this.complete = true;
      this.naturalWidth = 1200; this.naturalHeight = 900;
      if (this.onload) this.onload();
    }, 0);
  }
  get src() { return this._src; }
}
class FakeBlob {
  constructor(parts, opt) {
    this.parts = parts || [];
    this.type = (opt && opt.type) || '';
    /* 内容决定 size：去重要靠 arrayBuffer() 算摘要，两段一样的 bytes 必须算出同一个摘要 */
    this.size = this.parts.length ? String(this.parts[0]).length : 3;
  }
  async arrayBuffer() {
    const s = this.parts.length ? String(this.parts[0]) : 'abc';
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255;
    return u.buffer;
  }
}
class FakeFileReader {
  readAsDataURL(file) {
    this.result = 'data:' + ((file && file.type) || 'image/jpeg') + ';base64,AQID';
    setTimeout(() => { if (this.onload) this.onload(); }, 0);
  }
}
let urlSeq = 0;
const URL_ = { createObjectURL: () => 'blob:mock-' + (++urlSeq), revokeObjectURL: noop };

const store = new Map();
const localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: k => { store.delete(k); },
  clear: () => store.clear()
};

const document = {
  getElementById(id) {
    if (id === 'stage') { if (!els.has('stage')) els.set('stage', makeCanvas()); return els.get('stage'); }
    if (!els.has(id)) els.set(id, el(id));
    return els.get(id);
  },
  createElement(tag) { return tag === 'canvas' ? makeCanvas() : el(tag); },
  querySelectorAll(sel) { return sel.includes('modes') ? modes : []; },
  addEventListener: noop,
  body: el('body'),
  documentElement: el('html')
};

const rafQ = [];
let clock = 0;
const sandbox = {
  console,
  setTimeout: (fn) => setTimeout(fn, 0), clearTimeout,
  Math, JSON, Date, Object, Array, String, Number, Boolean, Error, Promise, RegExp, Map, Set,
  Uint8Array, Uint8ClampedArray, ArrayBuffer, isNaN, parseInt, parseFloat,
  performance: { now: () => clock },
  requestAnimationFrame: fn => { rafQ.push(fn); return rafQ.length; },
  cancelAnimationFrame: noop,
  Image: FakeImage,
  Blob: FakeBlob,
  File: FakeBlob,
  FileReader: FakeFileReader,
  URL: URL_,
  indexedDB: makeIDB(),
  localStorage,
  URLSearchParams,
  document,
  location: { search: '', protocol: 'http:', href: 'http://127.0.0.1:7788/' },
  navigator: { userAgent: 'node' },
  fetch: () => Promise.reject(new Error('no network in tests')),
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  btoa: s => Buffer.from(s, 'binary').toString('base64')
};
sandbox.window = {
  innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1,
  addEventListener: noop, removeEventListener: noop,
  requestAnimationFrame: sandbox.requestAnimationFrame,
  location: sandbox.location
};
sandbox.globalThis = sandbox;

const context = vm.createContext(sandbox);
try {
  runAll(context);
} catch (e) {
  console.error('app.js 在 IDB 环境下没跑起来', e && e.stack || e);
  process.exit(1);
}
for (let i = 0; i < 8; i++) {
  const q = rafQ.splice(0);
  clock += 16.7;
  for (const cb of q) cb(clock);
}
const M = sandbox.window.__mem;

/* ---------------- 断言 ---------------- */
(async () => {
  const opened = await M.idbOpen();
  check('IDB：能打开 memchain 库', opened === true && M.DB.ok === true, 'mode=' + M.memMode());

  const opened2 = await M.idbOpen();
  check('IDB：重复打开不报错（已经开过就直接用）', opened2 === true);

  M.setUserEntries([]);
  await M.storePutEntry({ id: 'e1', y: 2026, m: 11, d: 24, type: 'photo', title: '窗台', body: '', imgs: [], at: 1 });
  const all = await M.storeAllEntries();
  check('IDB：条目写进 entries 表再读回来', all.length === 1 && all[0].id === 'e1', all.length + ' 条');

  /* 原图 + 缩略图：pushMedia 走的是 FileReader → Image → canvas.toBlob → media 表 */
  const file = new FakeBlob([], { type: 'image/jpeg' });
  file.name = 'a.jpg';
  const media = await M.pushMedia(file);
  check('IDB：pushMedia 返回 mid 与两种尺寸',
    /^m/.test(media.mid) && media.w === 1200 && media.h === 900 && media.tw === 560,
    media.mid + ' ' + media.w + 'x' + media.h + ' → ' + media.tw);

  const row = await M.storeGetMedia(media.mid);
  check('IDB：media 表里同时有原图与缩略图两个 Blob',
    !!row && !!row.blob && !!row.thumb && row.mime === 'image/jpeg');

  /* 刚 pushMedia 过，缓存里已经有了 */
  const hot = M.mediaURL(media.mid, 'thumb');
  check('IDB：刚存进去的图直接命中缓存（列表缩略图不闪）',
    typeof hot === 'string' && hot.indexOf('blob:') === 0);

  /* 不做内容去重（1.7.1 起）：同一张照片存两次就是两份 —— 用户要的正是这个 */
  const idbStores = () => sandbox.indexedDB.stores;
  const rowsOf = n => (idbStores().get(n) || new Map()).size;
  const beforeMedia = rowsOf('media');
  const fb = new FakeBlob(['same-bytes-twice'], { type: 'image/jpeg' });
  const d1 = await M.pushMedia(fb);
  const d2 = await M.pushMedia(fb);
  check('不去重：同一张照片存两次拿到两个 mid', d1.mid !== d2.mid, d1.mid + ' / ' + d2.mid);
  check('不去重：媒体表如实多了两行', rowsOf('media') === beforeMedia + 2, rowsOf('media') + ' 行');
  check('不去重：hash 表不再写入（表留着只为版本兼容）', rowsOf('hash') === 0, rowsOf('hash') + ' 行');

  /* 清掉缓存模拟"刷新页面后从 IDB 重新读"：第一次空，下一拍才有 */
  M.urlCache.clear();
  const first = M.mediaURL(media.mid, 'thumb');
  await new Promise(r => setTimeout(r, 10));
  const second = M.mediaURL(media.mid, 'thumb');
  check('IDB：缩略图 URL 先空后到（画布每帧重问，不用回调）',
    first === null && typeof second === 'string' && second.indexOf('blob:') === 0);

  const origURL = (() => { M.mediaURL(media.mid, 'orig'); return null; })();
  await new Promise(r => setTimeout(r, 10));
  const orig2 = M.mediaURL(media.mid, 'orig');
  check('IDB：查看模式取的是原图那条 URL（与缩略图分开缓存）',
    origURL === null && typeof orig2 === 'string' && orig2 !== second);

  /* 视频那种记录：原片 kind='video' 带 dur，海报帧是单独一条 kind='poster' */
  const vfile = new FakeBlob([], { type: 'video/mp4' });
  await M.storePutMedia({ id: 'vv1', kind: 'video', blob: vfile, thumb: null,
    w: 1920, h: 1080, dur: 7.4, mime: 'video/mp4', name: 'a.mp4', at: 2 });
  const vrow = await M.storeGetMedia('vv1');
  check('IDB：视频原片进 media 表，尺寸与时长都留着',
    !!vrow && vrow.kind === 'video' && vrow.w === 1920 && vrow.h === 1080
    && vrow.dur === 7.4 && vrow.mime === 'video/mp4');

  M.urlCache.delete('vv1:orig');
  const vnull = M.mediaURL('vv1', 'orig');
  await new Promise(r => setTimeout(r, 10));
  const vurl = M.mediaURL('vv1', 'orig');
  check('IDB：视频原片也走同一条 blob URL 路（拿到的地址能 seek）',
    vnull === null && typeof vurl === 'string' && vurl.indexOf('blob:') === 0);

  const en = { id: 'e1', images: [{ mid: media.mid, w: 1200, h: 900 }] };
  check('IDB：entryImageURL 有 mid 时走 IDB，不再回落到 dataURL',
    typeof M.entryImageURL(en, 'orig') === 'string');

  /* 编辑旧条目：草稿里的 mid 原样保留，不会被重新压一遍 */
  const kept = await M.materializeImages([{ mid: media.mid, w: 1200, h: 900, tw: 560, th: 420 }]);
  check('IDB：已有 mid 的图原样保留（编辑不会重压）',
    kept.length === 1 && kept[0].mid === media.mid);

  /* ---- 两级缩略图：远景 128px 档 ---- */
  check('IDB：媒体记录带一份 128px 远景档（tiny）', !!row.tiny);
  const tinyURL0 = M.mediaURL(media.mid, 'tiny');
  await new Promise(r => setTimeout(r, 10));
  const tinyURL = M.mediaURL(media.mid, 'tiny');
  check('IDB：远景档先空后到，命中即返回 blob 地址',
    tinyURL0 === null && typeof tinyURL === 'string' && tinyURL.indexOf('blob:') === 0);

  /* 老记录（当年只存了 560 缩略图）取 tiny 必须退回 thumb，且两个键指向同一个地址 */
  await M.storePutMedia({ id: 'old1', blob: null, thumb: new Uint8Array([1]), w: 40, h: 30,
    tw: 20, th: 15, mime: 'image/jpeg', name: 'old', at: 1 });
  M.urlCache.clear();
  const tf1 = M.mediaURL('old1', 'tiny');
  await new Promise(r => setTimeout(r, 10));
  const tf2 = M.mediaURL('old1', 'tiny');
  check('IDB：没有 tiny 的老记录退回 560 缩略图（不二次解码）',
    tf1 === null && typeof tf2 === 'string'
    && M.urlCache.get('old1:thumb') === M.urlCache.get('old1:tiny'));
  await M.storeDelMedia('old1');

  /* 删除：删条目 + 删媒体 */
  await M.storeDelMedia(media.mid);
  const gone = await M.storeGetMedia(media.mid);
  check('IDB：删掉媒体后就查不到了', gone === undefined || gone === null);

  await M.storeDelEntry('e1');
  const after = await M.storeAllEntries();
  check('IDB：删掉条目后 entries 表为空', after.length === 0);

  /* 退化：没有 indexedDB 时必须老实返回 false（smoke 走的正是这条路） */
  sandbox.indexedDB = undefined;
  const noIdb = await M.idbOpen();
  check('IDB：环境里没有 indexedDB 时返回 false（不抛错）', noIdb === false);

  /* ---- 多层记忆空间：库名随空间走、换库前必须关连接 ---- */
  check('IDB：库名随空间走（main=memchain，别的空间各一个库）',
    M.spaceDbName('main') === 'memchain' && M.spaceDbName('alpha') === 'memchain.alpha');
  check('IDB：idbReset 会把旧连接关掉并标记失效（切空间时不能还占着上一个库）',
    (() => { M.idbReset(); return M.DB.ok === false && M.DB.db === null; })());

  /* ---- 汇总 ---- */
  console.log('通过 ' + oks.length + ' 项：');
  oks.forEach(s => console.log('  ✓ ' + s));
  if (fails.length) {
    console.log('\n失败 ' + fails.length + ' 项：');
    fails.forEach(s => console.log('  ✗ ' + s));
    process.exit(1);
  }
  console.log('\n全部通过。');
})().catch(e => {
  console.error('测试本身出错：', e && e.stack || e);
  process.exit(1);
});