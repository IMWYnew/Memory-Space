/* == 01-core.js == 基础工具 + 年月骨架（原 app.js:1-116）
   职责：mulberry32 / shortAngle / rr / fitText / TAU / normTags / buildWorld
   依赖：无（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
'use strict';

/* ============================================================
   脑链空间 · 记忆回廊 — 交互原型 v0.1
   零依赖：Canvas 2D + 手写透视投影 + 手写轨道相机
   结构：数据 → 布局 → 相机 → 绘制 → 交互 → HUD
   ============================================================ */

/* ---------------- 0. 工具 ---------------- */
/* 版本号：界面上常显（顶栏 v1.3.2）。发版只改这两行，别在 HTML 里再写一遍 */
/* 绘制降级阶梯（F4 循环，只在诊断时用）：Canvas2D 的命令是入队，真正烧 CPU 的栅格化
   发生在 JS 返回之后，draw 计时看不见它。要判断 29ms 花在哪一类上，只能分别关掉再看帧率。
   0 全开 / 1 关阴影 / 2 关照片 / 3 关文字 */
let drawLite = 0;
const DRAW_LITE_LABEL = ['全开', '关阴影', '关照片', '关文字', '照片免裁剪', '低重采样', '免暗角', '关卡底', '关边框'];
const PHOTO_CLIP_MIN = 150;
const PHOTO_TINY_W = 150;     // 屏上宽不到这个就直接拿 128px 的 tiny 当源（1:1 画，重采样几乎免费）   // 屏上宽过这个才值得为圆角开一次离屏裁剪（小卡看不出来）
function drawShadowOn() { return drawLite !== 1; }
/* 5 档：照片那块的另一半代价是"把 560px 缩略图缩到一百多像素"的重采样质量 */
function applyLiteCtx() {
  if (typeof ctx === 'undefined' || !ctx) return;
  try { ctx.imageSmoothingQuality = (drawLite === 5) ? 'low' : 'high'; } catch (e) { /* 老浏览器没这个属性 */ }
}

const APP_VER = '1.13.1';
const APP_BUILD = '2026-12-15';
const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const pad2 = n => String(n).padStart(2, '0');
const pickOf = (r, arr) => arr[Math.min(arr.length - 1, Math.floor(r() * arr.length))];
const hsl = (h, s, l, a) => `hsla(${h},${s}%,${l}%,${a === undefined ? 1 : a})`;

/* 标签：字符串（空格 / 逗号 / 顿号 / 分号分隔）或数组都收，清洗成 0~6 个短词。
   去重不分大小写（`旅行` 与 `旅行 `、`Trip` 与 `trip` 都算同一个），每词 ≤12 字。 */
function normTags(v) {
  const raw = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\s,，、;；|#]+/);
  const out = [];
  raw.forEach(t => {
    let s = String(t == null ? '' : t).replace(/^#+/, '').trim();
    if (!s) return;
    if (s.length > 12) s = s.slice(0, 12);
    if (!out.some(x => x.toLowerCase() === s.toLowerCase())) out.push(s);
  });
  return out.slice(0, 6);
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shortAngle(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}
function rr(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
/* 文字度量缓存。measureText 是最贵的同步 Canvas 调用之一（要按字形逐个走一遍字形表）：
   一张卡一帧至少量一次标题、量角标时再量两三次，500 张卡就是每帧上千次。
   而画面里同一段字下一次、下下帧还会再量 —— 标题不变、字号也只在推拉时才变。
   键里必须带 g.font：11-cards 的字号是跟着卡宽算的，不同字号量出来宽度不一样，混用会截错。 */
const MT_CACHE = new Map();
const MT_MAX = 4000;
function mtw(g, text) {
  const s = String(text == null ? '' : text);
  if (!g || typeof g.measureText !== 'function') return s.length * 6;   // mock/降级：按 6px 一个字估
  const key = (g.font || '') + '\u0001' + s;
  const hit = MT_CACHE.get(key);
  if (hit !== undefined) return hit;
  const v = g.measureText(s).width;
  if (MT_CACHE.size >= MT_MAX) MT_CACHE.clear();   // 满了整体清，不做 LRU：这里存的是几十 KB 的数字
  MT_CACHE.set(key, v);
  return v;
}
const FIT_CACHE = new Map();
const FIT_MAX = 4000;
function fitText(g, text, maxW) {
  const t = String(text == null ? '' : text);
  const f = (g && g.font) ? g.font : '';
  /* maxW 量化到 4px 再进键：推拉时卡宽逐帧都在变，不量化就是每帧全 miss（缓存白建）。
     量化向下取整，截出来的字只会比 maxW 更窄，不会溢出。 */
  const q = Math.max(0, Math.floor((maxW || 0) / 4) * 4);
  const key = f + '\u0001' + q + '\u0001' + t;
  const hit = FIT_CACHE.get(key);
  if (hit !== undefined) return hit;
  let out = t;
  if (mtw(g, t) > maxW) {                    // 逐字回退时每一步也走缓存：同一批卡下一帧直接命中
    let s = t;
    while (s.length > 1 && mtw(g, s + '…') > maxW) s = s.slice(0, -1);
    out = s + '…';
  }
  if (FIT_CACHE.size >= FIT_MAX) FIT_CACHE.clear();
  FIT_CACHE.set(key, out);
  return out;
}

/* ---------------- 1. 时间骨架（不含任何预制内容） ----------------
   空间里只保留 年 / 季 / 月 三层骨架；内容一律来自本地：
   IndexedDB（原图 + 条目）或 data/年/月/日/ 文件夹。
   没有数据就是空空间 —— 这就是"只读本地数据"的意思。 */
const NOW = { y: 2026, m: 11, d: 24 };
/* 没有固定年表：年份、季度、月份全都是"有数据才存在"。
   空空间就是 0 年 0 月 —— 画面中间只留一句提示，不铺任何空壳。 */

const HUE = { 2022: 196, 2023: 220, 2024: 248, 2025: 282, 2026: 318 };
/* 窗口外的年份也得有稳定色相（同一年永远同一个颜色） */
const hueOf = y => (HUE[y] === undefined ? (196 + ((y * 7) % 150)) % 360 : HUE[y]);
const TYPE = {
  photo: { label: '图片', hue: 200, glyph: '◍' },
  video: { label: '视频', hue: 205, glyph: '▶' },
  audio: { label: '音频', hue: 186, glyph: '♪' },
  diary: { label: '日记', hue: 268, glyph: '✎' },
  event: { label: '事件', hue: 40,  glyph: '✦' },
  note:  { label: '便签', hue: 162, glyph: '❏' }
};

/* 骨架由数据决定：只造"有内容的年 / 季 / 月"，空年空月一律不出现。
   y0 = 最早有数据的那一年；螺旋的绝对月份序号 g 用它当原点，
   中间隔着没有数据的年份时，螺旋上自然留出一段空档，而不是把两年硬挤在一起。 */
function buildWorld(list) {
  list = Array.isArray(list) ? list : [];
  const years = [], months = [], quarters = [];
  const has = new Set();
  list.forEach(r => { if (r && r.y && r.m) has.add(+r.y * 100 + +r.m); });
  const ys = Array.from(new Set(list.filter(r => r && r.y && r.m).map(r => +r.y))).sort((a, b) => a - b);
  const y0 = ys.length ? ys[0] : 0;

  ys.forEach((y, yi) => {
    const yr = { kind: 'year', id: 'y' + y, y, yi, months: [], quarters: [], count: 0, pos: null };
    for (let q = 1; q <= 4; q++) {
      const any = [1, 2, 3].some(k => has.has(y * 100 + (q - 1) * 3 + k));
      if (!any) continue;                        // 这个季度一条内容都没有 → 连季度节点都不建
      const qt = { kind: 'quarter', id: `q${y}-${q}`, y, yi, q, months: [], count: 0, pos: null, theta: 0 };
      yr.quarters.push(qt);
      quarters.push(qt);
    }
    for (let m = 1; m <= 12; m++) {
      if (!has.has(y * 100 + m)) continue;        // 这个月没有内容 → 不建
      const mo = {
        kind: 'month', id: `m${y}-${pad2(m)}`, key: `${y}-${pad2(m)}`,
        y, yi, m, q: Math.ceil(m / 3),
        entries: [], count: 0, future: false,
        pos: null, scr: null, u: null, v: null, theta: 0, g: 0,
        gAbs: (y - y0) * 12 + (m - 1)        // 绝对月份序号（跨年连续，遇空档自然跳号）
      };
      months.push(mo);
      yr.months.push(mo);
      const qt = yr.quarters.find(x => x.q === mo.q);
      if (qt) qt.months.push(mo);
    }
    years.push(yr);
  });

  return {
    years, months, quarters, entries: [], y0,
    gmax: months.length ? months[months.length - 1].gAbs : 0
  };
}

let world = buildWorld([]);

/* ---------------- 1.5 我自己的记忆：存哪、怎么挂到月份上 ---------------- */
/* ---------------- 1.4 多层记忆空间：一个页面装多个互相独立的房间 ----------------
   三层存储都得跟着空间走，而且**默认空间 main 一概沿用老名字**，老数据一条都不用搬：
   · 条目  localStorage → main: mem.entries.v1        其它: mem.entries.<id>.v1
   · 媒体  IndexedDB    → main: 库 memchain           其它: 库 memchain.<id>（删空间＝删库）
   · 磁盘  data/        → main: data/                 其它: data/<id>/（服务端按 ?space= 路由）
   这份常量与三个命名函数的顺序很关键：05-idb / 02-store 在启动时就要用它。 */
const SPACE_KEY = 'mem.spaces.v1';
const SPACE_ACTIVE_KEY = 'mem.space.active';
const SPACE_MAIN_NAME = '主线记忆';
const SPACE_COLORS = ['#7ad0ff', '#ffb877', '#9fe8b6', '#f2a9dd', '#ffe066', '#9db4ff', '#7affd4', '#ff9d9d'];
const SPACE_RE = /^[a-z][a-z0-9_-]{0,31}$/;   // 与服务端 spaceId() 同一套规则
let spaceActiveId = 'main';
try {
  const want = localStorage.getItem(SPACE_ACTIVE_KEY) || '';
  if (want && want !== 'main' && SPACE_RE.test(want)) spaceActiveId = want;
} catch (e) { /* 隐私模式：本次会话就待在主线里 */ }

function spaceEntriesKey(id) { return id === 'main' ? 'mem.entries.v1' : 'mem.entries.' + id + '.v1'; }
function spaceWhereKey(id) { return 'mem.where.' + id; }
function spaceDbName(id) { return id === 'main' ? 'memchain' : 'memchain.' + id; }

/* 存 localStorage：附件压成缩略图后才存，否则 5MB 塞不下几张原图。
   打不开 localStorage（隐私模式 / file:// 被限制）时退回"只在本次会话有效"。
   注意它是 let：切空间时由 26-space.js 换成新空间的键（02-store 里直接读它）。 */
let STORE_KEY = spaceEntriesKey(spaceActiveId);
let storageOk = true;
/* 这里不能直接调 loadUserEntries()：它是 02-store.js 里的函数，
   拆成多个 <script> 后本行执行时 02 还没加载（浏览器会报 loadUserEntries is not defined，
   连带后面所有引用 userEntries 的模块一起死）。真正的读回在 16-settings.js 启动时做。 */
let userEntries = [];


/* ---------------- 运行期错误记录 ----------------
   为什么要它：卡在「data/ 已连接，但一张卡都没有、连缩放拖动都没反应」时，
   控制台里那条异常是唯一线索 —— 而这个项目是双击 .bat 启动的，没人会去开 F12。
   所以把 window.onerror / unhandledrejection 收进一个环形数组，由 F3 角标和空态提示
   一并显示。同时它也是主循环兜底（25-boot.js 的 loop）用来留证据的地方。 */
const runErrors = [];
let runErrToastAt = 0;

function runErrNote(message, source, line) {
  const msg = String((message && message.message) || message || '未知错误');
  const prev = runErrors[runErrors.length - 1];
  if (prev && prev.msg === msg) { prev.n++; prev.t = Date.now(); return prev; }
  const rec = { t: Date.now(), msg: msg, src: source || '', line: line || 0, n: 1 };
  runErrors.push(rec);
  if (runErrors.length > 8) runErrors.shift();
  /* 一分钟内最多提醒一次：一帧一条的话会刷屏，反而看不清 */
  const now = Date.now();
  if (now - runErrToastAt > 60000 && typeof toast === 'function') {
    runErrToastAt = now;
    try { toast('出错了：' + msg.slice(0, 56) + ' · 按 F3 看详情'); } catch (e) { /* 提示失败不影响正事 */ }
  }
  return rec;
}
function runErrLast() { return runErrors.length ? runErrors[runErrors.length - 1] : null; }
function runErrText() {
  const r = runErrLast();
  if (!r) return '';
  return r.msg + (r.n > 1 ? ' ×' + r.n : '') + (r.line ? ' @' + r.line : '');
}
function runErrClear() { runErrors.length = 0; return true; }

(function wireRunErrors() {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  window.addEventListener('error', function (ev) {
    const e = ev && ev.error;
    runErrNote((e && e.message) || (ev && ev.message) || '脚本错误', ev && ev.filename, ev && ev.lineno);
  });
  window.addEventListener('unhandledrejection', function (ev) {
    const r = ev && ev.reason;
    runErrNote((r && (r.message || String(r))) || '未处理的 Promise 拒绝');
  });
})();
