'use strict';
/* node 冒烟：用 tools/load.js 的垫片加载 prototype/app.js，跑几帧、切几个视图、读 window.__mem 断言
   用法：node tools/smoke-load.js        （退出码 0 = 全通过） */
const path = require('path');
const load = require('./load');

const fails = [];
function check(name, cond, info) {
  const line = name + (info !== undefined ? ' · ' + info : '');
  console.log((cond ? '  ✓ ' : '  ✗ ') + line);
  if (!cond) fails.push(line);
}

let M;
try {
  M = load({ width: 1600, height: 900, dpr: 2 });
  check('加载不抛异常（无 window.addEventListener / addColorStop 报错）', true);
} catch (e) {
  console.error('  ✗ 加载失败:', (e && e.stack) || e);
  process.exit(1);
}

check('window.__mem 已挂上', !!M && typeof M.frameAll === 'function');
check('出厂是空空间：一条预置内容都没有，也不铺空壳年/月', M.world && M.world.months.length === 0 && M.world.years.length === 0,
  M.world && (M.world.months.length + ' 月 / ' + M.world.years.length + ' 年'));
check('window 是 EventTarget：keydown/resize/pointermove 都注册上了',
  ['resize', 'keydown', 'pointermove', 'pointerup', 'drop'].every(t => (M.$win.__on.get(t) || []).length > 0),
  ['resize', 'keydown', 'pointermove', 'pointerup', 'drop'].map(t => t + ':' + (M.$win.__on.get(t) || []).length).join(' '));

const cv = M.$el('stage');
check('画布按 innerWidth×dpr 定尺寸', cv.width === 3200 && cv.height === 1800, cv.width + '×' + cv.height);
const grad = cv._ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
check('渐变对象有 addColorStop', typeof grad.addColorStop === 'function');

/* 跑几帧：先塞几条本地数据 → 总览 → 聚焦月份 → 三种视图 → 纵深视图 */
let threw = null;
try {
  M.setUserEntries([
    { id: 'ld1', y: 2026, m: 11, d: 3, type: 'diary', title: '加载测试一', body: '正文' },
    { id: 'ld2', y: 2026, m: 11, d: 9, type: 'photo', title: '加载测试二', body: '正文' },
    { id: 'ld3', y: 2026, m: 10, d: 21, type: 'note', title: '加载测试三', body: '正文' },
  ]);
  M.rebuildUserLayer(); M.updateStats();
  M.frameAll(); M.pump(30);
  const mo = M.world.months.reduce((a, b) => (b.entries.length > a.entries.length ? b : a));
  M.focusMonth(mo); M.pump(30);
  ['corridor', 'pile', 'scatter'].forEach(v => { M.setView(v); M.pump(15); });
  M.setScene('depth'); M.focusStation(M.world.stations ? M.world.stations[0] : mo); M.pump(30);
} catch (e) { threw = e; }
check('frameAll / focusMonth / setView×3 / setScene(depth) 各跑 15~30 帧不抛', !threw, threw ? threw.message : '无异常');
check('画了东西（fillRect/drawImage 有调用）',
  cv._ctx.ops.length > 0, cv._ctx.ops.length + ' 次绘制调用');

/* 交互层：window 上的 keydown 真能派发 */
let keyErr = null;
try {
  ['V', 'R', 'ArrowDown', 'ArrowUp', 'Escape', 'N'].forEach(k => M.$emit(M.$win, 'keydown', { key: k, target: M.$el('body') }));
  M.pump(10);
} catch (e) { keyErr = e; }
check('keydown 派发到 window 不抛（V/R/↑↓/Esc/N）', !keyErr, keyErr ? keyErr.message : '无异常');

/* 拖视频进窗口：不能落到"只认图片"的 addImages（那会提示「没读到可用的图片」） */
let dropErr = null;
try {
  const toastEl = M.$el('toast');
  if (toastEl) toastEl.textContent = '';
  M.$emit(M.$win, 'drop', {
    dataTransfer: { types: ['Files'], files: [{ name: '海边.mp4', type: 'video/mp4', size: 1024, lastModified: Date.now() }] }
  });
} catch (e) { dropErr = e; }
/* drop 回调是 async 的（先 webkitGetAsEntry 展开文件夹，再按 视频 / 音频 / 照片 分流），
   所以断言放到一个 tick 之后；收尾也就一起挪进 finish */
setTimeout(() => {
  const dropToast = String((M.$el('toast') || {}).textContent || '');
  /* 视频进的是 quickImport（垫片里没真解码，所以最后会报「读不出」，但绝不会落到只认图片的 addImages） */
  check('drag&drop：视频进窗口走快速导入，不再落到只认图片的 addImages',
    !dropErr && !/没读到可用/.test(dropToast) && /视频|导入/.test(dropToast),
    dropErr ? dropErr.message : dropToast);

  /* localStorage 读写走的是垫片 */
  check('localStorage 垫片可用', (() => { try { M.$win.localStorage.setItem('_t', '1'); return M.$win.localStorage.getItem('_t') === '1'; } catch (e) { return false; } })());

  console.log(fails.length ? '\n失败 ' + fails.length + ' 项' : '\n全部通过');
  process.exit(fails.length ? 1 : 0);
}, 60);
