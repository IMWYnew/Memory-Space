'use strict';
/* 一条命令跑全部测试。每个子测试是独立进程（互不污染全局 mock），
   输出原样透传，最后汇总成一行。任何一个失败 → 退出码 1。
   用法：node tools/test-all.js [--quiet]

   注意：本机沙箱里 spawnSync 开管道会 EPERM（杀软/沙箱拦 handle 创建），
   所以 --quiet 模式改成把子进程输出写进一个临时日志文件再读回来。 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const TOOLS = __dirname;
const quiet = process.argv.indexOf('--quiet') >= 0;
const LOG = path.join(TOOLS, '.test-all.log');

const SUITES = [
  ['smoke.js', '界面 / 布局 / 交互 / 存储退化（mock canvas + mock DOM）'],
  ['smoke-load.js', '真实 load.js 垫片下半程：能画、事件能派'],
  ['test-idb.js', 'IndexedDB 读写（手写内存版）'],
  ['test-disk.js', '本地服务：/api/* + 静态文件 + 路径穿越'],
  ['test-e2e.js', '端到端：保存 → 落盘 → 删除'],
  ['test-geo.js', '地点轴：坐标聚类 / 路线 / 导航 / 脏数据'],
  ['test-theme.js', '主题轨道：标签聚类 / 轨道 / 时间轴 / 导航'],
  ['test-sphere.js', '记忆球体：球面排布 / 年月螺旋 / 朝向压缩 / 导航'],
  ['test-orbit.js', '行星轨道：一年一盘 / 轨道螺旋 / 行星与卫星 / 限远不画卡 / 换年'],
  ['test-structure.js', '结构守卫：模块编号 / script 顺序 / banner / 括号闭合']
];

let total = 0;
let bad = 0;
const rows = [];

for (const [file, desc] of SUITES) {
  const t0 = Date.now();
  let r;
  let out = '';
  if (quiet) {
    let fd = -1;
    try {
      fd = fs.openSync(LOG, 'w');
      r = spawnSync(process.execPath, [path.join(TOOLS, file)], { stdio: ['ignore', fd, fd] });
    } finally {
      if (fd >= 0) { try { fs.closeSync(fd); } catch (e) {} }
    }
    try { out = fs.readFileSync(LOG, 'utf8'); } catch (e) { out = ''; }
  } else {
    r = spawnSync(process.execPath, [path.join(TOOLS, file)], { stdio: 'inherit' });
  }
  const ok = r && r.status === 0;
  const ms = Date.now() - t0;
  // 断言数 = 输出里 ✓ 的个数（六套脚本都是「一条断言一行 ✓」）；
  // 万一某个脚本没打 ✓，退回汇总行里的「N 项」。
  let n = (out.match(/✓/g) || []).length;
  if (!n) {
    const nums = (out.match(/(\d+)\s*项/g) || []).map(s => parseInt(s, 10));
    n = nums.length ? nums[nums.length - 1] : 0;
  }
  total += ok ? n : 0;
  if (!ok) bad++;
  const tail = out.trim() ? out.trim().split('\n').slice(-3).join('\n') : (r && r.error ? String(r.error.message) : '');
  rows.push({ file, desc, ok, ms, n });
  if (quiet) console.log((ok ? '  ✓ ' : '  ✗ ') + file + '  ' + ms + 'ms' + (ok ? '' : '\n' + tail));
}

if (quiet) { try { fs.unlinkSync(LOG); } catch (e) {} }

console.log('');
console.log('—— 汇总 ——');
for (const r of rows) console.log((r.ok ? '  ✓ ' : '  ✗ ') + r.file.padEnd(18) + r.desc);
console.log('');
if (bad) {
  console.log('失败 ' + bad + ' / ' + SUITES.length + ' 套。');
  process.exit(1);
}
console.log('全部通过：' + SUITES.length + ' 套测试' + (total ? '，约 ' + total + ' 项断言' : '') + '。');
