'use strict';
/* 最小浏览器垫片：让 prototype/app.js 在纯 node 里 require 得起来（无 jsdom、无依赖）
   用法：
     const M = require('./tools/load')({ width: 1600, height: 900 });
     M.world / M.frameAll() ... / M.pump(10)
   正好对上“一加载就崩”的两处：
   1) window 必须是能 listen 的 EventTarget 实例，不是普通对象
      —— app.js:782 window.addEventListener('resize', resize)，以及 pointer/drag/drop/keydown 一堆监听
   2) Canvas 2D ctx 的 createLinearGradient / createRadialGradient 必须真的返回带 addColorStop 的对象
      —— resize() 里立刻 g.addColorStop(0, ...)，返回 undefined 就报 addColorStop of undefined
   额外：document.getElementById 按 index.html 的 id 按需造元素；最末的 requestAnimationFrame(loop)
   只入队不跑，测试里用 M.pump(n) 手动推进帧。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const srcMod = require('./load-src');
const APP = srcMod.SRC_DIR;            // 默认整包：src/ 下所有 NN-*.js

module.exports = function load(opts) {
  opts = opts || {};
  const oneFile = opts.file ? fs.readFileSync(opts.file, 'utf8') : null;
  let clock = 0;
  let rafQ = [];

  /* ---------- Canvas 2D（够画、够断言） ---------- */
  function makeGradient() {
    return { stops: [], addColorStop(o, c) { this.stops.push([o, String(c)]); } };
  }
  function makeCtx(canvas) {
    const ops = [];
    const base = {
      canvas, ops,
      createLinearGradient: () => makeGradient(),
      createRadialGradient: () => makeGradient(),
      createPattern: () => ({ setTransform() {} }),
      measureText: t => ({ width: String(t).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
      getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(4, (w | 0) * (h | 0) * 4)) }),
      putImageData() {},
      drawImage() { ops.push('drawImage'); },
      fillRect() { ops.push('fillRect'); },
      save() {}, restore() {}, setTransform() {}, resetTransform() {}, translate() {}, rotate() {}, scale() {},
      setLineDash() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, ellipse() {},
      rect() {}, quadraticCurveTo() {}, bezierCurveTo() {}, fill() {}, stroke() {}, clip() {}, fillText() {}, strokeText() {}
    };
    return new Proxy(base, {
      get(t, p) { return p in t ? t[p] : undefined; },
      set(t, p, v) { t[p] = v; return true; }
    });
  }
  function makeCanvas() {
    const cv = {
      tagName: 'CANVAS', width: 0, height: 0, style: {},
      classList: makeClassList(),
      getContext() { return cv._ctx || (cv._ctx = makeCtx(cv)); },
      toDataURL: () => 'data:image/png;base64,',
      toBlob(cb) { if (cb) cb({ type: 'image/png', size: 0 }); },
      addEventListener() {}, removeEventListener() {},
      setPointerCapture() {}, releasePointerCapture() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: cv.width || 1600, height: cv.height || 900, right: 1600, bottom: 900 }; }
    };
    return cv;
  }

  /* ---------- 极小 DOM ---------- */
  function makeClassList() {
    const set = new Set();
    return {
      item: i => Array.from(set)[i] || null, get length() { return set.size; },
      add: (...c) => c.forEach(x => set.add(x)),
      remove: (...c) => c.forEach(x => set.delete(x)),
      toggle(c, f) { const on = f === undefined ? !set.has(c) : !!f; on ? set.add(c) : set.delete(c); return on; },
      contains: c => set.has(c)
    };
  }
  const listenersOf = node => node.__on || (node.__on = new Map());
  function listen(node, type, fn) {
    const m = listenersOf(node);
    if (!m.has(type)) m.set(type, []);
    m.get(type).push(fn);
  }
  function emit(node, type, ev) {
    const fns = (listenersOf(node).get(type) || []).slice();
    ev = Object.assign({ type, target: node, currentTarget: node, preventDefault() {}, stopPropagation() {} }, ev);
    fns.slice().forEach(f => f(ev));
    return fns.length;
  }
  function makeEl(tag) {
    tag = String(tag || 'div').toLowerCase();
    return {
      tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), nodeType: 1, id: '',
      textContent: '', innerHTML: '', value: '', checked: false, files: null, href: '', download: '',
      style: {}, dataset: {}, children: [], parentNode: null,
      classList: makeClassList(), _attrs: Object.create(null), _on: null,
      addEventListener(t, f) { listen(this, t, f); },
      removeEventListener(t, f) { const a = listenersOf(this).get(t); if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); } },
      dispatchEvent(ev) { return emit(this, ev.type, ev) > 0; },
      click() { emit(this, 'click', {}); },
      focus() {}, blur() {}, select() {},
      appendChild(c) { this.children.push(c); if (c) c.parentNode = this; return c; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      setAttribute(k, v) { this._attrs[k] = String(v); },
      getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
      removeAttribute(k) { delete this._attrs[k]; },
      hasAttribute(k) { return k in this._attrs; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; },
      querySelector: () => null,
      querySelectorAll: () => []
    };
  }

  const elCache = new Map();
  const getEl = id => {
    if (!elCache.has(id)) {
      const e = id === 'stage' ? makeCanvas() : makeEl('div');
      e.id = id;
      elCache.set(id, e);
    }
    return elCache.get(id);
  };

  /* index.html 里出现的 id 全建出来；按选择器前缀造按钮，够 querySelectorAll 用 */
  let html = '';
  try { html = fs.readFileSync(path.join(path.dirname(opts.file || APP), 'index.html'), 'utf8'); } catch (e) {}
  const ids = new Set();
  html.replace(/\bid="([^"]+)"/g, (m, id) => { ids.add(id); return m; });
  ids.forEach(getEl);
  const modeBtns = ['corridor', 'pile', 'scatter'].map(m => { const b = makeEl('button'); b.dataset.mode = m; return b; });
  const sceneBtns = ['spiral', 'depth'].map(s => { const b = makeEl('button'); b.dataset.scene = s; return b; });

  function queryAll(sel) {
    if (sel.indexOf('#modes') === 0) return modeBtns;
    if (sel.indexOf('#scene-switch') === 0) return sceneBtns;
    if (sel.indexOf('#tl-list') === 0) return getEl('tl-list').children;
    const m = /^#([\w-]+)/.exec(sel);
    return m ? [getEl(m[1])] : [];
  }

  class FakeEventTarget {
    constructor() { this.__on = null; }
    addEventListener(t, f) { listen(this, t, f); }
    removeEventListener(t, f) { const a = listenersOf(this).get(t); if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); } }
    dispatchEvent(ev) { return emit(this, ev.type, ev) > 0; }
  }

  const doc = {
    nodeType: 9, readyState: 'complete', title: '', cookie: '',
    documentElement: makeEl('html'), head: makeEl('head'), body: makeEl('body'),
    getElementById: id => getEl(id),
    createElement: tag => (String(tag).toLowerCase() === 'canvas' ? makeCanvas() : makeEl(tag)),
    createElementNS: (ns, tag) => (String(tag).toLowerCase() === 'canvas' ? makeCanvas() : makeEl(tag)),
    createTextNode: t => ({ nodeType: 3, textContent: String(t) }),
    querySelector: sel => queryAll(sel)[0] || null,
    querySelectorAll: sel => queryAll(sel),
    getElementsByTagName: tag => (String(tag).toLowerCase() === 'canvas' ? [getEl('stage')] : []),
    addEventListener(t, f) { listen(this, t, f); },
    removeEventListener() {},
    dispatchEvent(ev) { return emit(this, ev.type, ev) > 0; },
    elementFromPoint: () => null
  };

  /* window 是 FakeEventTarget 实例：addEventListener / removeEventListener / dispatchEvent 都在原型上 */
  const win = new FakeEventTarget();
  const location = new URL(opts.url || 'http://127.0.0.1:7788/');
  const storage = makeStorage();
  Object.assign(win, {
    innerWidth: opts.width || 1600, innerHeight: opts.height || 900,
    devicePixelRatio: opts.dpr || 1, scrollX: 0, scrollY: 0,
    document: doc, location, name: '', origin: location.origin, localStorage: opts.noStorage ? undefined : storage,
    sessionStorage: makeStorage(),
    matchMedia: q => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: cb => { rafQ.push(cb); return rafQ.length; },
    cancelAnimationFrame: id => { rafQ = []; },
    alert() {}, focus() {}
  });
  doc.defaultView = win;
  win.window = win; win.self = win; win.top = win; win.parent = win;

  function makeStorage() {
    const m = new Map();
    return {
      get length() { return m.size; },
      key: i => Array.from(m.keys())[i] || null,
      getItem: k => (m.has(String(k)) ? m.get(String(k)) : null),
      setItem: (k, v) => { m.set(String(k), String(v)); },
      removeItem: k => { m.delete(String(k)); },
      clear: () => m.clear()
    };
  }

  const ctx = {
    window: win, document: doc, self: win, top: win, globalThis: null,
    console, Math, Date, JSON, Map, Set, WeakMap, Symbol, Promise, Reflect, Proxy,
    Object, Array, String, Number, Boolean, RegExp, Error, TypeError, isNaN, isFinite,
    parseFloat, parseInt, encodeURIComponent, decodeURIComponent,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms || 0, 0)),
    clearTimeout: id => clearTimeout(id),
    setInterval: () => 0, clearInterval() {},
    performance: { now: () => clock, timeOrigin: 0 },
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    URLSearchParams,
    location,
    navigator: { userAgent: 'node-smoke', language: 'zh-CN', onLine: true, clipboard: null },
    Image: class { constructor() { this.complete = true; this.naturalWidth = 0; this.naturalHeight = 0; this.width = 0; this.height = 0; } set src(v) { this._src = v; } get src() { return this._src || ''; } },
    Blob: class { constructor(parts, o) { this.parts = parts || []; this.type = (o && o.type) || ''; this.size = 0; } },
    URL: Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL() {} }),
    FileReader: class {
      readAsDataURL() { setTimeout(() => { this.result = 'data:application/octet-stream;base64,'; if (this.onload) this.onload(); }, 0); }
      readAsText() { setTimeout(() => { this.result = ''; if (this.onload) this.onload(); }, 0); }
    },
    fetch: opts.fetch || (async () => { throw new Error('Failed to fetch'); }),   // 默认磁盘离线，退回“仅浏览器本地”
    indexedDB: opts.indexedDB,
    Event: class { constructor(t, o) { this.type = t; Object.assign(this, o || {}); } },
    EventTarget: FakeEventTarget
  };
  ctx.globalThis = ctx;
  win.navigator = ctx.navigator;

  vm.createContext(ctx);
  if (oneFile) vm.runInContext(oneFile, ctx, { filename: path.basename(opts.file) });
  else srcMod.runEach(ctx, vm);            // 逐个 <script>，与浏览器一致

  const M = win.__mem || {};
  Object.defineProperties(M, {
    $win: { value: win }, $doc: { value: doc }, $el: { value: getEl }, $emit: { value: emit },
    pump: { value: n => { for (let i = 0; i < (n || 1); i++) { const q = rafQ; rafQ = []; clock += 16.7; for (const cb of q) cb(clock); } } },
    clock: { get() { return clock; } }
  });
  return M;
};