/* == perf-guard.js == 基准页的只读开关（在 index.html 所有模块之前执行）
   职责：?perf=1 时打上 __perfMode，让所有落盘路径（localStorage / IndexedDB / /api/*）
         变成"假装成功"，合成负载只活在内存里
   依赖：无（必须排在所有模块之前）
   ==========================================================================

   为什么不再假装一个"空 origin 的 iframe"（1.4.3 的做法，1.4.6 拔掉）：
   沙箱 iframe 里 localStorage / indexedDB 会直接抛 SecurityError，用 `= ` 硬覆盖又会在
   严格模式下抛（属性只有 getter），一旦没盖住，02-store.js 顶层的 loadUserEntries()
   就把整条链路带崩 —— 表现为"点了开始，什么都不生成，视图全空"。
   现在不隔离 origin，只**关掉写**：读还是照常读（读完会被合成数据覆盖，并有 500ms 兜底重挂），
   写一律 no-op。这样既碰不到你的真实记忆，也不会把页面搞死。 */
(function () {
  'use strict';
  if (!/[?&]perf=1(?:&|$)/.test(location.search)) return;
  window.__perfMode = true;
  /* 万一有模块在别处直接写 localStorage 也不落盘：把 setItem/removeItem/clear 换成空操作，
     读照旧 —— 不改对象引用，只包一层，所以不会碰上面说的那个坑 */
  try {
    const ls = window.localStorage;
    if (ls) {
      /* 不改引用、只把三个写方法换成空操作，读照旧（读不到就用默认值） */
      Object.defineProperty(ls, 'setItem', { value: () => {}, configurable: true });
      Object.defineProperty(ls, 'removeItem', { value: () => {}, configurable: true });
      Object.defineProperty(ls, 'clear', { value: () => {}, configurable: true });
    }
  } catch (error) { /* 盖子盖不上就算了，02/05/06 里还有 __perfMode 的判断 */ }
})();
