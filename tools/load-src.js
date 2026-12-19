'use strict';
/**
 * 读 prototype/src/NN-*.js（按文件名的数字前缀排序）并拼成一份源码。
 *
 * 为什么要「拼」而不是一个个执行：
 *   页面用的是**经典 script**（`<script src="src/NN-name.js">`），不是 ES module ——
 *   因为双击 index.html 走的是 file:// 协议，ES module 会被 CORS 拦掉。
 *   经典 script 之间共享同一个全局作用域，所以冒烟测试只要把它们按 index.html
 *   里的顺序拼起来丢进同一个 vm context，就等价于浏览器按 <script> 顺序加载。
 *
 * 注意：`'use strict'` 指令只在 01-core.js 文件头部；拼起来之后它对整段生效，
 * 比浏览器里「只有 01 是严格模式」更严 —— 测试通过即说明浏览器里也没问题。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'prototype', 'src');
const NAME_RE = /^\d\d-[a-z0-9-]+\.js$/;

function listSources() {
  return fs.readdirSync(SRC_DIR).filter(f => NAME_RE.test(f)).sort();
}

function readSource(file) {
  return fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
}

/* 按浏览器的语义执行：21 个 <script> 各自一个独立编译单元、共享同一个全局。
   拼接成一份再跑会把「后面的文件才能用前面的符号」这条铁律掩盖掉——
   01-core.js 顶层直接调 02-store.js 里才定义的 loadUserEntries() 就是这么混过去的。 */
function runEach(ctx, vm, files) {
  const list = files || listSources();
  for (const f of list) vm.runInContext(readSource(f), ctx, { filename: 'prototype/src/' + f });
  return list.length;
}

function concatSources() {
  return listSources().map(f => '/* ---- ' + f + ' ---- */\n' + readSource(f)).join('\n');
}

module.exports = { ROOT, SRC_DIR, listSources, readSource, concatSources, runEach };