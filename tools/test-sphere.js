'use strict';
/* 记忆球体（1.12.0）：球面排布 → 年月螺旋 → 朝向与压缩 → 镜头 / 滚轮 / 场景环。
   跟 test-geo / test-theme 一样起一个独立实例，不跟 smoke 抢状态。
   用法：node tools/test-sphere.js（退出码 0 = 全通过） */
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

/* 三个月的量各不相同：2 张 / 12 张 / 5 张，跨两个年份 */
const mk = (id, y, m, d, type) => ({ id, y, m, d, type: type || 'photo', title: id });
const es = [];
for (let i = 0; i < 2; i++) es.push(mk('u-sp-a' + i, 2025, 11, 3 + i));
for (let i = 0; i < 12; i++) es.push(mk('u-sp-b' + i, 2025, 12, 5 + (i % 20)));
for (let i = 0; i < 5; i++) es.push(mk('u-sp-c' + i, 2026, 1, 7 + i, i % 2 ? 'note' : 'photo'));
M.setUserEntries(es);
M.rebuildUserLayer();

const p = M.spherePlan(true);
check('球面计划：三个月各占一个位置', p.months.length === 3, p.months.map(m => m.y + '-' + m.m).join(' '));
check('球面计划：总张数与世界一致', p.total === es.length, p.total + ' / ' + es.length);
check('球面计划：半径落在 rMin…rMax 之间', p.R >= 470 && p.R <= 900, Math.round(p.R));

/* 每个月的方向必须是单位向量，否则"贴在球面上"不成立 */
const badUnit = p.months.filter(mo => Math.abs(Math.hypot(mo.sDir.x, mo.sDir.y, mo.sDir.z) - 1) > 1e-6);
check('每个月的位置都在单位球上（|dir| = 1）', badUnit.length === 0, badUnit.map(m => m.m).join(','));

/* 纬度 = 时间：越新的月份越靠下（phi 越大 → y 越小） */
const order = p.months.slice().sort((a, b) => a.g - b.g);
check('纬度跟着时间走：最新的月份在球面下方',
  order[order.length - 1].sDir.y < order[0].sDir.y - 0.02,
  order.map(m => m.sDir.y.toFixed(2)).join(' > '));

/* 经度 = 时间螺旋：相邻月份绕球转过一段，不是都挤在同一条经线上 */
const dpsi = Math.abs(order[1].sPsi - order[0].sPsi);
check('经度跟着时间螺旋转开（相邻两月不同经线）', dpsi > 0.3, dpsi.toFixed(2) + ' rad');

/* 一团的球冠角半径：12 张的月 > 2 张的月 */
const capBig = order[1].sCap, capSmall = order[0].sCap;
check('张数多的月球冠更大（12 张 > 2 张）', capBig > capSmall * 1.3,
  capBig.toFixed(3) + ' vs ' + capSmall.toFixed(3));

/* 卡片必须贴在自己那个月的那块球冠上，且离球心在 [R·liftMin, R·liftMax] 内 */
M.sphereFrame();
M.pump(2);
const mo0 = order[1];
let outOfShell = 0, offCap = 0;
for (const en of mo0.entries) {
  const tr = M.sphereTransform(en, mo0, p);
  const r = Math.hypot(tr.x, tr.y, tr.z) / p.R;
  if (r < 0.99 || r > 1.15) outOfShell++;
  const d = $dir(tr);
  const ang = Math.acos(Math.min(1, d.x * mo0.sDir.x + d.y * mo0.sDir.y + d.z * mo0.sDir.z));
  if (ang > mo0.sCap * 1.6 + 1e-6) offCap++;
}
function $dir(tr) {
  const r = Math.hypot(tr.x, tr.y, tr.z) || 1;
  return { x: tr.x / r, y: tr.y / r, z: tr.z / r };
}
check('卡片都在球壳上（径向距离 ∈ R×[1.00,1.14]）', outOfShell === 0, outOfShell + ' 张越界');
check('同月的卡片都落在那一块球冠里', offCap === 0, offCap + ' 张跑出球冠');

/* 确定性：同一张卡算两次必须完全一样（否则每帧都在抖） */
const e0 = mo0.entries[0];
const t1 = M.sphereTransform(e0, mo0, p), t2 = M.sphereTransform(e0, mo0, p);
check('位置确定性：同一张卡两次结果一致',
  Math.abs(t1.x - t2.x) < 1e-9 && Math.abs(t1.z - t2.z) < 1e-9 && Math.abs(t1.rot - t2.rot) < 1e-9);

/* 朝向：正对镜头那侧厚（w 大），侧面/背面被压缩 */
M.sphereFrame();
M.cam.pos = { x: 0, y: 0, z: M.cam.dist };
const front = M.sphereTransform(e0, mo0, p);
check('正对镜头时卡片不被压扁', front.w > 40 && front.alpha === null,
  'w=' + front.w.toFixed(1) + ' alpha=' + front.alpha);
const dirE0 = $dir(front);
M.cam.pos = { x: -dirE0.x * 900, y: -dirE0.y * 900, z: -dirE0.z * 900 };   // 绕到球的另一侧去（隔着球心看它）
const backTr = M.sphereTransform(e0, mo0, p);
check('背半球的卡变半透明（隔着球壳看"里面"）',
  backTr.cosA < 0 && Math.abs(backTr.alpha - 0.30) < 1e-9, 'cosA=' + backTr.cosA.toFixed(2) + ' alpha=' + backTr.alpha);

/* 镜头：整球装进视口 → 推近 → 夹在 camMin */
M.sphereFrame();
const d0 = M.cam.wantDist;
check('整球装进视口：距离在 camMin…camMax 之间', d0 >= 520 && d0 <= 4600, Math.round(d0));
check('装球时镜头对准球心', M.cam.wantT.x === 0 && M.cam.wantT.y === 0 && M.cam.wantT.z === 0);
M.sphereWheel(-600, false);
const d1 = M.cam.wantDist;
check('往前滚 = 推近（距离变小）', d1 < d0, Math.round(d0) + ' → ' + Math.round(d1));
for (let i = 0; i < 40; i++) M.sphereWheel(-600, false);
check('一路推到底就停在 camMin', Math.abs(M.cam.wantDist - 520) < 1e-6, Math.round(M.cam.wantDist));
for (let i = 0; i < 60; i++) M.sphereWheel(600, false);
check('一路退到底不会跑出球体视距', M.cam.wantDist <= p.R * 3.6 + 1e-6, Math.round(M.cam.wantDist));

/* 聚焦某个月：镜头沿它的径向靠过去，想的是"凑近看这一簇" */
M.sphereFrame();
const farD = M.cam.wantDist;
M.sphereFocusMonth(mo0);
check('聚焦某月：镜头比整体视角近', M.cam.wantDist < farD, Math.round(farD) + ' → ' + Math.round(M.cam.wantDist));
check('聚焦某月：目标是那一簇（不在球心）',
  Math.hypot(M.cam.wantT.x, M.cam.wantT.y, M.cam.wantT.z) > p.R * 0.4);

/* 场景环：V 键一圈要能转回来，Q 键进出，且切过去真的换场景 */
M.setScene('spiral', true);
check('Q / V：从螺旋按 V 走到纵深', M.toggleScene() === 'depth');
check('V：纵深 → 地点轴', M.toggleScene() === 'geo');
check('V：地点轴 → 主题轨道', M.toggleScene() === 'theme');
check('V：主题轨道 → 记忆球体', M.toggleScene() === 'sphere');
check('V：记忆球体 → 行星轨道（1.12.4 起场景环多了这一格）', M.toggleScene() === 'orbit');
M.setScene('sphere', true);
check('setScene("sphere") 真的切过去了', M.state.scene === 'sphere');
M.setScene('sphere', true);
check('重复切同一个场景不重建（幂等）', M.state.scene === 'sphere');

/* 真的能画：切到球体跑几帧，卡片要进 hits（否则点不中） */
let threw = null;
try {
  M.setScene('sphere', true);
  M.sphereFrame();
  M.hits.length = 0;
  M.pump(6);
} catch (e) { threw = e; }
check('球体视图连画 6 帧不抛异常', !threw, threw ? threw.message : '无异常');
const entryHits = M.hits.filter(h => h.kind === 'entry').length;
check('画出来的卡片都登记了点击热区', entryHits > 0, entryHits + ' 个');

/* 滚轮走的是球体自己的分支（不是螺旋那支） */
M.setScene('sphere', true);
M.sphereFrame();
const before = M.cam.wantDist;
const branch = M.wheelStep(-200, false);
check('滚轮在球体视图里走 sphereWheel 分支', branch === 'dist' && M.cam.wantDist < before,
  branch + ' · ' + Math.round(before) + ' → ' + Math.round(M.cam.wantDist));

/* 密度一致（用户反馈的核心）：每张卡分到的球面面积在各月之间必须一样多。
   判据：球冠面积占比 (1-cosθ)/2 与该月张数占比的比值，各月之间不能差太多；
   等价地 角半径 ÷ √张数 近似常数 —— 大了是"挤"，小了是"空"。 */
const dens = p.months.map(mo => ({
  key: mo.y + '-' + mo.m,
  share: mo.entries.length / p.total,
  area: (1 - Math.cos(mo.sCap)) / 2,
  perCard: mo.sCap / Math.sqrt(mo.entries.length)
}));
const areaPer = dens.map(d => d.area / d.share);
const areaSpread = Math.max(...areaPer) / Math.min(...areaPer);
check('球冠面积与该月张数成正比（不挤不空）', areaSpread < 1.12,
  dens.map(d => d.key + ' ' + (d.area / d.share).toFixed(3)).join(' · ') + ' · spread=' + areaSpread.toFixed(2));
const perSpread = Math.max(...dens.map(d => d.perCard)) / Math.min(...dens.map(d => d.perCard));
check('角半径 ÷ √张数 基本恒定（各月密度一致）', perSpread < 1.12, 'spread=' + perSpread.toFixed(2));

/* 卡宽必须跟着块走：大块里的小卡 = 小块里的大卡（每卡面积一致）*/
const wOf = mo => {
  const ws = mo.entries.map(en => M.sphereTransform(en, mo, p).wFull).sort((a, b) => a - b);
  return ws[Math.floor(ws.length / 2)];
};
const spanRatio = (2 * Math.sin(mo0.sCap) * p.R / Math.sqrt(mo0.entries.length)) /
                  (2 * Math.sin(order[0].sCap) * p.R / Math.sqrt(order[0].entries.length));
const wRatio = wOf(mo0) / wOf(order[0]);
check('卡宽自动适配块大小（两块密度接近）', Math.abs(wRatio / spanRatio - 1) < 0.22,
  'w ' + wOf(order[0]).toFixed(0) + '→' + wOf(mo0).toFixed(0) + ' · 块 ' + spanRatio.toFixed(2));

/* 参数面板：六个滑杆各自真的改到了排布上 */
M.sphereFrame();
const capBase = Math.max(...p.months.map(m => m.sCap));
const wBase = wOf(mo0);
const dpsiBase = Math.abs(order[1].sPsi - order[0].sPsi);
check('调「绕圈」到 8：相邻两月经度差变大', (() => {
  M.sphereCfgSet('turns', 8);
  const p2 = M.spherePlan();
  const o2 = p2.months.slice().sort((a, b) => a.g - b.g);
  const d = Math.abs(o2[1].sPsi - o2[0].sPsi);
  M.sphereCfgSet('turns', 4.2);
  return d > dpsiBase * 1.5;
})(), 'turns 4.2 → 8');
check('调「块大小」到 0.9：月球冠变大', (() => {
  M.sphereCfgSet('fill', 0.9);
  const cap2 = Math.max(...M.spherePlan().months.map(m => m.sCap));
  M.sphereCfgSet('fill', 0.62);
  return cap2 > capBase * 1.2;
})(), 'fill 0.62 → 0.9');
check('调「卡片」到 1.8：卡宽按倍数变大', (() => {
  M.sphereCfgSet('size', 1.8);
  const p3 = M.spherePlan();
  const mo3 = p3.months.slice().sort((a, b) => a.g - b.g)[1];
  const w3 = mo3.entries.map(en => M.sphereTransform(en, mo3, p3).w).sort((a, b) => a - b)[Math.floor(mo3.entries.length / 2)];
  M.sphereCfgSet('size', 1);
  return w3 > wBase * 1.5 && w3 < wBase * 2.1;
})(), 'size 1 → 1.8');
check('调「球大小」到 1.4：球面半径变大', (() => {
  const r1 = M.spherePlan().R;
  M.sphereCfgSet('radius', 1.4);
  const r2 = M.spherePlan(true).R;
  M.sphereCfgSet('radius', 1);
  return r2 > r1 * 1.2;
})(), 'radius 1 → 1.4');
check('越界的滑杆值被夹回区间（spin 99 → 0.2）', (() => {
  M.sphereCfgSet('spin', 99);
  const ok = Math.abs(M.sphereCfg().spin - 0.2) < 1e-9;
  M.sphereCfgSet('spin', 0.055);
  return ok;
})());
check('改完立刻生效：cfg 与球面计划同步重算', (() => {
  M.sphereCfgSet('fill', 0.8);
  const cap2 = Math.max(...M.spherePlan().months.map(m => m.sCap));
  const ok = Math.abs(M.sphereCfg().fill - 0.8) < 1e-9 && cap2 > capBase * 1.1;
  M.sphereCfgReset();
  return ok;
})());
check('重置回到默认值', (() => {
  M.sphereCfgSet('fill', 0.9); M.sphereCfgSet('turns', 7);
  M.sphereCfgReset();
  const c = M.sphereCfg();
  return Math.abs(c.fill - 0.62) < 1e-9 && Math.abs(c.turns - 4.2) < 1e-9;
})());
M.sphereFrame();

/* 面板真的能开：DOM 上要拿到 .on（父面板 hidden 时子面板永远看不见 —— 1.12.1 的 bug） */
const paneEl = M.$el ? M.$el('spane') : null;
check('球体参数面板在页面里', !!paneEl);
if (paneEl) {
  M.spherePaneToggle(true);
  check('点按钮能开面板（#spane 拿到 .on）', paneEl.classList.contains('on'));
  M.spherePaneToggle(false);
  check('再点一次能收起', !paneEl.classList.contains('on'));
}
M.sphereFrame();

/* 空空间：不能对着空数组算极值 */
M.setUserEntries([]);
M.rebuildUserLayer();
const empty = M.spherePlan(true);
check('空空间：计划为空但半径仍然合理', empty.months.length === 0 && empty.R > 0, 'R=' + Math.round(empty.R));
let threw2 = null;
try { M.setScene('sphere', true); M.sphereFrame(); M.pump(3); } catch (e) { threw2 = e; }
check('空空间：球体视图不抛异常', !threw2, threw2 ? threw2.message : '无异常');

console.log('');
if (fails.length) {
  console.error('失败 ' + fails.length + ' 项：');
  for (const f of fails) console.error('  - ' + f);
  process.exit(1);
}
console.log('全部通过：45 项（记忆球体）');
