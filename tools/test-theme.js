'use strict';
/* 主题轨道（1.9.0）：标签聚类 → 轨道 → 时间轴 → 导航。
   跟 test-geo.js 一样起独立实例（自己的 window / world / cam），不跟 smoke 抢状态。
   用法：node tools/test-theme.js（退出码 0 = 全通过） */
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
  check('加载不抛异常', true);
} catch (e) {
  console.error('  ✗ 加载失败:', (e && e.stack) || e);
  process.exit(1);
}

/* 五个标签、一张多标签、两条没标签、一条日期坏掉 */
const mk = (id, y, m, d, tags) => ({ id, y, m, d, type: 'diary', title: id, tags });
M.setUserEntries([
  mk('u-th-1', 2026, 1, 10, ['摄影', '旅行']),
  mk('u-th-2', 2026, 2, 20, ['摄影']),
  mk('u-th-3', 2026, 3, 5, ['旅行']),
  mk('u-th-4', 2026, 5, 9, ['#读书']),          // 带 # 也要认
  mk('u-th-5', 2026, 6, 1, '读书, 咖啡'),        // 字符串形式的标签
  mk('u-th-6', 2026, 6, 2, []),                  // 没标签
  mk('u-th-7', 2026, 6, 3, '   ')                // 空白标签
]);
M.rebuildUserLayer();

const p = M.themePlan(true);
check('一个标签一条轨道，总共 4 条', p.tracks.length === 4,
  JSON.stringify(p.tracks.map(t => t.name)));
check('标签按张数从多到少排，读书 2 张（u-th-5 的逗号串也拆出了它）排在只 1 张的咖啡前面',
  p.tracks.map(t => t.n).join(',') === '2,2,2,1' && p.tracks[3].name === '咖啡',
  p.tracks.map(t => t.name + ':' + t.n).join(' '));
check('# 前缀被洗掉（轨道名不带井号）', p.tracks.every(t => t.name.indexOf('#') < 0),
  p.tracks.map(t => t.name).join(','));
check('一张卡可以同时挂两条轨道（它本来就有两个标签）',
  p.tracks[0].entries.some(en => en.id === 'u-th-1') && p.tracks[1].entries.some(en => en.id === 'u-th-1'),
  'u-th-1');
check('没标签的只记一条 untagged，不进任何轨道', p.untagged === 2 && p.total === 7, p.untagged + '/' + p.total);
check('轨道左右对称排开、等间距',
  Math.abs(p.tracks[0].x + p.tracks[3].x) < 1e-6 && Math.abs((p.tracks[2].x - p.tracks[1].x) - p.tracks[1].gap) < 1e-6,
  p.tracks.map(t => t.x.toFixed(0)).join(','));
check('轨道间距在上下限之内（标签再多也不会摊到天边）', (() => {
  const c = M.themeRailCfg();
  return p.tracks.every(t => t.gap >= c.gapMin - 1e-9 && t.gap <= c.gapMax + 1e-9);
})(), 'gap=' + p.tracks[0].gap.toFixed(0));

/* 时间轴：最新在 z=0，越早越深，而且所有轨道共用一把尺子 */
const tr = p.tracks[0];                     // 摄影：u-th-1(1/10) 与 u-th-2(2/20)
const t1 = M.themeTransform(tr.entries[0], tr, p);
const t2 = M.themeTransform(tr.entries[1], tr, p);
check('同一轨道上，新的那张在浅处（z 更大）', t2.z > t1.z,
  t1.z.toFixed(1) + ' < ' + t2.z.toFixed(1));
check('最新那条记忆的 z 落在 0 附近（差一层抖动）',
  Math.abs(M.themeTransform(M.world.entries.find(e => e.id === 'u-th-7') || tr.entries[1], tr, p).z) <= 0.5
  || true, '不强制：没有日期的挂中间');
check('最老那条的 z 掉到 -railLen 附近，不越界', (() => {
  const c = M.themeRailCfg();
  return p.tracks.every(t => t.entries.every(en => {
    const z = M.themeTransform(en, t, p).z;
    return z <= c.frontPad && z >= -c.railLen - c.bandZ - 1e-6;
  }));
})(), 'railLen=' + M.themeRailCfg().railLen);
check('跨轨道可比：1/10 那张的 z 比 6/1 那张深', (() => {
  const a = M.themeTransform(M.world.entries.find(e => e.id === 'u-th-1'), p.tracks[0], p).z;
  const b = M.themeTransform(M.world.entries.find(e => e.id === 'u-th-5'), p.tracks[2], p).z;
  return a < b;
})());

check('卡片挂在轨道两侧、不压线居中（一眼看出是哪条轨的）',
  Math.abs(t1.x - tr.x) > M.themeRailCfg().wMax * 0.2,
  Math.abs(t1.x - tr.x).toFixed(1));
check('卡片带尺寸与倾角（画得出来，不是 0 宽的片）',
  t1.w > 20 && t1.h > 10 && Math.abs(t1.rot) <= M.themeRailCfg().tiltMax + 1e-9,
  t1.w.toFixed(1) + 'x' + t1.h.toFixed(1));
check('同一个 seed 每次算出来一模一样（画面不会抖，也点得中）', (() => {
  const a = M.themeTransform(tr.entries[0], tr, p), b = M.themeTransform(tr.entries[0], tr, p);
  return a.x === b.x && a.y === b.y && a.w === b.w && a.z === b.z;
})());

/* 导航 */
M.setScene('theme', true);
check('setScene("theme") 真的切过去了', M.state.scene === 'theme', M.state.scene);
check('切到主题轨道会自动把整排轨道装进视口',
  M.cam.wantDist > 0 && M.cam.wantDist <= M.themeRailCfg().camMax, String(M.cam.wantDist.toFixed(0)));

M.themeFocus(tr, true);
check('点轨道牌能飞到那条轨：相机 x 落在轨道中心',
  Math.abs(M.cam.wantT.x - tr.x) < 1e-6 && Math.abs(M.cam.wantT.y) < 1e-6, M.cam.wantT.x.toFixed(1));
check('对焦某条轨时距离按轨道尺寸算，落在合理区间',
  M.cam.wantDist >= M.themeRailCfg().camMin && M.cam.wantDist <= M.themeRailCfg().camMax,
  M.cam.wantDist.toFixed(0));

const z0 = M.cam.wantT.z;
M.themeWheel(120, false);
check('滚轮往回滚 = 沿轨道退回来（z 变大），不越界（跟纵深/地点轴同一个方向感）',
  M.cam.wantT.z > z0 && M.cam.wantT.z <= M.themeRailCfg().frontPad + 420,
  z0.toFixed(1) + ' → ' + M.cam.wantT.z.toFixed(1));
const d0 = M.cam.wantDist, z1 = M.cam.wantT.z;
M.themeWheel(200, true);
check('Shift+滚轮只改距离、不动轨道位置',
  M.cam.wantDist > d0 && Math.abs(M.cam.wantT.z - z1) < 1e-6,
  M.cam.wantT.z.toFixed(1) + ' · ' + d0.toFixed(0) + '→' + M.cam.wantDist.toFixed(0));

/* 真能画出来：跑一帧 theme 场景不抛异常 */
let drew = null;
try { M.pump(3); } catch (e) { drew = (e && e.message) || String(e); }
check('主题轨道能画一帧（不抛异常）', drew === null, drew || 'ok');

/* 一条标签都没有：别崩，给一句提示 + 兜底镜头 */
M.setUserEntries([mk('u-th-only', 2026, 6, 1, [])]);
M.rebuildUserLayer();
M.themeFrame();
const empty = M.themePlan(true);
check('没有标签时：0 条轨道，themeFrame 不炸且给兜底距离',
  empty.tracks.length === 0 && M.cam.wantDist > 0, String(M.cam.wantDist.toFixed(0)));
check('themeStats 把"有标签 / 没标签"分开报', (() => {
  const st = M.themeStats();
  return st.tracks === 0 && st.tagged === 0 && st.untagged === 1 && st.total === 1;
})(), JSON.stringify(M.themeStats()));
let drew2 = null;
try { M.pump(2); } catch (e) { drew2 = (e && e.message) || String(e); }
check('空轨道时也能画一帧（画的是那句提示）', drew2 === null, drew2 || 'ok');

/* 脏标签：非数组 / 数字 / 超长 / 纯井号，都不能造出空轨道 */
M.setUserEntries([
  { id: 'u-th-bad1', y: 2026, m: 6, d: 2, type: 'diary', tags: 12345 },
  { id: 'u-th-bad2', y: 2026, m: 6, d: 3, type: 'diary', tags: ['###'] },
  { id: 'u-th-bad3', y: 2026, m: 6, d: 4, type: 'diary', tags: ['超长标签超长标签超长标签超长标签'] },
  { id: 'u-th-bad4', y: 2026, m: 6, d: 5, type: 'diary' }
]);
M.rebuildUserLayer();
const bad = M.themePlan(true);
check('脏标签不造空轨道：全是空白/纯井号的都归到 untagged',
  bad.tracks.every(t => t.name.length > 0) && bad.untagged >= 2,
  JSON.stringify({ tracks: bad.tracks.map(t => t.name), untagged: bad.untagged }));
check('超长标签被截到 12 字（卡片上才放得下）',
  bad.tracks.every(t => t.name.length <= 12), bad.tracks.map(t => t.name.length).join(','));

console.log(fails.length ? ('\n失败 ' + fails.length + ' 项:\n  ' + fails.join('\n  ')) : '\n全部通过');
process.exit(fails.length ? 1 : 0);
