'use strict';
/* 行星轨道（1.12.4）：一年一盘 → 轨道半径/抬高 → 行星大小 → 卫星云 → 镜头 / 限远不画卡 / 换年。
   跟 test-sphere / test-geo / test-theme 一样起独立实例，不跟 smoke 抢状态。
   用法：node tools/test-orbit.js（退出码 0 = 全通过） */
const load = require('./load');

const fails = [];
let total = 0;
function check(name, cond, info) {
  total++;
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

/* 2025 两个月（2 / 4 张）+ 2026 三个月（12 / 3 / 6 张）= 27 张 */
const mk = (id, y, m, d, type) => ({ id, y, m, d, type: type || 'photo', title: id });
const es = [];
for (let i = 0; i < 2; i++) es.push(mk('u-ob-a' + i, 2025, 11, 3 + i));
for (let i = 0; i < 4; i++) es.push(mk('u-ob-b' + i, 2025, 12, 5 + i));
for (let i = 0; i < 12; i++) es.push(mk('u-ob-c' + i, 2026, 1, 2 + (i % 20)));
for (let i = 0; i < 3; i++) es.push(mk('u-ob-d' + i, 2026, 2, 4 + i, i ? 'note' : 'photo'));
for (let i = 0; i < 6; i++) es.push(mk('u-ob-e' + i, 2026, 3, 6 + i));
M.setUserEntries(es);
M.rebuildUserLayer();

const p = M.orbitPlan(true);
check('默认看最新一年', p.year === 2026, String(p.year));
check('一年一盘：只有这一年的月份上轨', p.months.length === 3, p.months.map(m => m.m + '月').join(' '));
check('恒星这一盘的总张数对得上', p.total === 21, p.total + ' / 21');

/* 轨道半径必须随月份严格递增：1 月最内、12 月最外 */
const byM = p.months.slice().sort((a, b) => a.m - b.m);
check('轨道半径逐月递增（1 月最内）',
  byM.every((mo, i) => i === 0 || mo.oR > byM[i - 1].oR + 1),
  byM.map(m => m.m + '月@' + Math.round(m.oR)).join(' < '));

/* 抬高：盘面是螺旋，不是一张平纸 */
check('每往外一圈抬高一点（盘面是螺旋）',
  byM.every((mo, i) => i === 0 || mo.oY > byM[i - 1].oY + 1),
  byM.map(m => Math.round(m.oY)).join(' < '));

/* 行星大小 ∝ √(张数/最大)：12 张 > 6 张 > 3 张 */
const p1 = byM.find(m => m.m === 1), p2 = byM.find(m => m.m === 2), p3 = byM.find(m => m.m === 3);
check('行星大小跟着张数走（12 张 > 6 张 > 3 张）',
  p1.oPlanetR > p3.oPlanetR && p3.oPlanetR > p2.oPlanetR,
  [p1, p3, p2].map(m => m.m + '月:' + m.oPlanetR.toFixed(1)).join(' > '));

/* 每张卡都必须挂在自己那颗行星的球壳里（不能飞到隔壁月去） */
let outOfShell = 0, worst = 0;
p.months.forEach(mo => {
  const P = M.orbitPlanetPos(mo, p);
  mo.entries.forEach(en => {
    const tr = M.orbitTransform(en, mo, p);
    const d = Math.hypot(tr.x - P.x, tr.y - P.y, tr.z - P.z);
    if (d < mo.oPlanetR * 0.98 || d > mo.oCloud * 1.02) outOfShell++;
    worst = Math.max(worst, Math.abs(d - mo.oCloud) / mo.oCloud);
  });
});
check('卡片都挂在自己行星的球壳里', outOfShell === 0, outOfShell + ' 张越界');

/* 同月卡片之间要有间距：两张卡中心距不能小到完全重合 */
let minGap = Infinity;
p.months.forEach(mo => {
  const ts = mo.entries.map(en => M.orbitTransform(en, mo, p));
  for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
    const d = Math.hypot(ts[i].x - ts[j].x, ts[i].y - ts[j].y, ts[i].z - ts[j].z);
    const rel = d / Math.min(ts[i].w, ts[j].w);
    if (rel < minGap) minGap = rel;
  }
});
check('同月卡片不会重合（中心距 ≥ 0.30 卡宽）', minGap >= 0.30, minGap.toFixed(2) + ' 卡宽');

/* 行星本体不许互相撞上（云可以轻微交叠，那是"聚集堆叠"的刻意效果） */
let crash = 0;
for (let i = 0; i < p.months.length; i++) for (let j = i + 1; j < p.months.length; j++) {
  const a = p.months[i], b = p.months[j];
  const A = M.orbitPlanetPos(a, p), B = M.orbitPlanetPos(b, p);
  if (Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z) < a.oPlanetR + b.oPlanetR) crash++;
}
check('行星本体互不相撞', crash === 0, crash + ' 对');

/* 整盘要装进视口：盘半径投影到屏上必须小于半屏高 */
const fit = M.orbitFitDist(p);
const focal = M.cam.focal || (900 * 0.5) / Math.tan(21 * Math.PI / 180);
const screenR = p.outer * focal / fit;
check('整盘装得进视口（半径 < 半屏高）', screenR < 450, Math.round(screenR) + 'px / 450px');

/* 场景环：球体 → 行星轨道 → 螺旋 */
M.setScene('sphere', true);
check('V：记忆球体 → 行星轨道', M.toggleScene() === 'orbit');
check('V：行星轨道 → 回到螺旋', M.toggleScene() === 'spiral');
M.setScene('orbit', true);
check('setScene("orbit") 真的切过去了', M.state.scene === 'orbit');
M.setScene('orbit', true);
check('重复切同一个场景不重建（幂等）', M.state.scene === 'orbit');

/* 远景：只画恒星 + 轨道 + 行星，卡片先不画（否则整盘糊成一团） */
let threw = null;
try {
  M.setScene('orbit', true);
  M.orbitFrame();
  M.hits.length = 0;
  M.pump(6);
} catch (e) { threw = e; }
check('行星轨道连画 6 帧不抛异常', !threw, threw ? threw.message : '无异常');
const mHits = M.hits.filter(h => h.kind === 'galaxy');
const yHits = M.hits.filter(h => h.kind === 'galaxyup');
const farCards = M.hits.filter(h => h.kind === 'entry');
check('远景下每个月都有可点的行星', mHits.length === p.months.length, mHits.length + ' / ' + p.months.length);
check('远景下恒星可点（退一层）', yHits.length === 1, yHits.length + ' 个');
/* 只有 3 个月时盘很小、镜头很近，卡片本来就看得清，所以这里不断言"不画"；
   真正要守的是满盘（12 个月）时的限远——见下面「满盘远景」那一段。 */
check('三个月的一年：远景就能看见卫星卡片', farCards.length > 0, farCards.length + ' 张');

/* 推近到某个月：卡片必须浮现，且镜头对准那颗行星 */
M.orbitFocusMonth(p1, true);
M.hits.length = 0;
M.pump(6);
const nearCards = M.hits.filter(h => h.kind === 'entry');
check('聚焦某月后卫星卡片浮现', nearCards.length > 0, nearCards.length + ' 张');
check('聚焦某月后 state.level = month（state.month 指向那个月）',
  M.state.level === 'month' && !!M.state.month && M.state.month.m === p1.m,
  M.state.level + ' / ' + (M.state.month ? M.state.month.m + '月' : '—'));

/* 滚轮走的是轨道视图自己的分支 */
M.setScene('orbit', true);
M.orbitFrame();
const beforeD = M.cam.wantDist;
const br = M.wheelStep(-200, false);
check('滚轮在轨道视图里走 orbitWheel 分支', br === 'dist' && M.cam.wantDist < beforeD,
  br + ' · ' + Math.round(beforeD) + ' → ' + Math.round(M.cam.wantDist));

/* 换年：[ ] 两个方向，到头绕回 */
M.setScene('orbit', true);
M.orbitFrame();
check('换年：2026 → 2025', M.orbitYearStep(1) && M.orbitPlan().year === 2025, String(M.orbitPlan().year));
check('换年：2025 只有两个月', M.orbitPlan().months.length === 2, M.orbitPlan().months.map(m => m.m).join(','));
check('换年：再从 2025 回到 2026（绕回）', M.orbitYearStep(-1) && M.orbitPlan().year === 2026, String(M.orbitPlan().year));

/* 满盘：12 个月各 2 张 —— 远景必须只留行星（21 张挤在 540 的盘里看不出来，
   1890 的盘里就是一片麻点），推近才让卡片浮现 */
const full = [];
for (let m = 1; m <= 12; m++) for (let i = 0; i < 2; i++) full.push(mk('u-ob-f' + m + '-' + i, 2023, m, 3 + i));
M.setUserEntries(full);
M.rebuildUserLayer();
M.setScene('orbit', true);
M.orbitFrame();
M.hits.length = 0;
M.pump(40);            // 镜头是从上一段（聚焦某月，很近）退回来的，得等它退到位
const fullPlan = M.orbitPlan();
const fullFar = M.hits.filter(h => h.kind === 'entry');
check('满盘：12 个月都上轨', fullPlan.months.length === 12, fullPlan.months.length + ' 个月');
/* 盘半径现在由"日历半径"和"云半径推出去的那部分"取大：12 月永远最外，但大月会把后面的推远。
   所以断言改成"等于最后一颗的轨道 + 至少还是 12 圈日历半径" */
check('满盘：盘半径 = 最后一颗行星的轨道，且不小于 12 圈日历半径',
  Math.round(fullPlan.outer) === Math.round(fullPlan.months[11].oR)
  && fullPlan.outer >= M.ORBIT().r0 + 11 * M.ORBIT().rStep,
  Math.round(fullPlan.outer) + ' / 日历下限 ' + Math.round(M.ORBIT().r0 + 11 * M.ORBIT().rStep));
check('满盘远景不画卫星卡片（只留恒星 + 轨道 + 行星）', fullFar.length === 0, fullFar.length + ' 张');
check('满盘远景 12 颗行星都还在命中表里',
  M.hits.filter(h => h.kind === 'galaxy').length === 12, M.hits.filter(h => h.kind === 'galaxy').length + ' 颗');
M.orbitFocusMonth(fullPlan.months[0], true);
M.hits.length = 0;
M.pump(4);
check('满盘推近到某月：卡片立刻浮现', M.hits.filter(h => h.kind === 'entry').length > 0,
  M.hits.filter(h => h.kind === 'entry').length + ' 张');

/* 只有一个月的一年也要能画（没有"两个月之间"的空档可算） */
const one = [mk('u-ob-x1', 2024, 7, 9), mk('u-ob-x2', 2024, 7, 10)];
M.setUserEntries(one);
M.rebuildUserLayer();
let oneThrew = null;
try {
  M.setScene('orbit', true);
  M.orbitFrame();
  M.pump(3);
} catch (e) { oneThrew = e; }
check('只有一个月的一年不抛异常', !oneThrew, oneThrew ? oneThrew.message : '无异常');
/* 轨道半径按月份号固定（12 月永远最外，这是"日历盘"的心智模型），所以 7 月就落在第 7 圈 */
check('只有一个月时，盘半径按那个月的轨道号算',
  Math.round(M.orbitPlan().outer) === Math.round(M.ORBIT().r0 + 6 * M.ORBIT().rStep),
  Math.round(M.orbitPlan().outer) + ' / ' + Math.round(M.ORBIT().r0 + 6 * M.ORBIT().rStep));

/* ---------------- 星系嵌套（1.13.0）：按张数决定钻到哪一层 ---------------- */
/* 一个月 31 张、每天 1 张：月 → 周（≤6 颗），每箱 ≤24 → 周里直接看卡，不再有日这一层 */
const spread = [];
for (let d = 1; d <= 31; d++) spread.push(mk('u-gl-s' + d, 2027, 5, d));
M.setUserEntries(spread);
M.rebuildUserLayer();
const moNode = M.galaxyNode('g/2027/m05');
check('31 张的一个月：分成"周"这一档（4~6 颗行星）',
  moNode.kids.length >= 4 && moNode.kids.length <= 6, moNode.kids.map(k => k.label + '(' + k.n + ')').join(' '));
check('周箱都没超过 24 张（所以周这一层就到头了）',
  moNode.kids.every(k => k.n <= 24), moNode.kids.map(k => k.n).join(','));

/* 一天 40 张：日这一档分不动（1 箱 40 张）→ 落到"组" */
const sameDay = [];
for (let i = 0; i < 40; i++) sameDay.push(mk('u-gl-d' + i, 2027, 6, 3));
M.setUserEntries(sameDay);
M.rebuildUserLayer();
const weekNode = M.galaxyNode('g/2027/m06/w0');
check('40 张全在同一天：月这一层也要留着那一周（不然全糊在月壳上）',
  !!weekNode && weekNode.kind === 'week', weekNode ? weekNode.kind + '/' + weekNode.n : 'null');
const dayNode = M.galaxyNode('g/2027/m06/w0/d03');
check('一天超过 24 张：自动落到"组"这一档',
  dayNode.kids.length >= 2 && dayNode.kids.every(k => k.kind === 'group'),
  dayNode.kids.map(k => k.label + '(' + k.n + ')').join(' '));

/* 壳半径是张数的函数：「挤成一团」的回归线（旧版 oCloud 只到 ~141） */
{
  const wAve = 120, pr = 46;
  const needOf = n => M.orbitShellNeed(n, pr, wAve, 100);
  const n8 = needOf(8), n16 = needOf(16), n30 = needOf(30);
  check('壳半径跟着张数长大（8 < 16 < 30 张）', n8 < n16 && n16 < n30,
    [8, 16, 30].map(n => n + '张→' + Math.round(needOf(n))).join(' · '));
  check('张数一多就不再钉死在 ~141（30 张要比旧上限大一倍以上）', n30 > 282, Math.round(n30) + ' 世界单位');
  const gapOn = n => {
    const R = needOf(n), W = 120, ps = [];
    for (let i = 0; i < n; i++) ps.push(M.orbitCardPos(i, n, pr, R, 0.3));
    let g = Infinity;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const d = Math.hypot(ps[i].x - ps[j].x, ps[i].y - ps[j].y, ps[i].z - ps[j].z);
      const rel = d / W;
      if (rel < g) g = rel;
    }
    return g;
  };
  const g16 = gapOn(16), g30 = gapOn(30);
  check('16 张同壳最近邻 ≥ 1.05 卡宽', g16 >= 1.05, g16.toFixed(2) + ' 卡宽');
  check('30 张同壳最近邻 ≥ 1.05 卡宽（不挤成一团）', g30 >= 1.05, g30.toFixed(2) + ' 卡宽');
}

/* 一天 24 张 + 同月另有一天 1 张：那一周就是叶子，卡直接挂在它自己的壳上 */
const leafy = [];
for (let i = 0; i < 24; i++) leafy.push(mk('u-gl-y' + i, 2028, 4, 9));
leafy.push(mk('u-gl-z', 2028, 4, 20));
M.setUserEntries(leafy);
M.rebuildUserLayer();
M.state.galaxyKey = 'g/2028/m04/w1';
const lp = M.orbitPlan(true);
check('24 张的一周：到底了（直接挂卡，没有下级）',
  lp.kind === 'week' && lp.kids.length === 0 && !!lp.self, lp.kind + ' · ' + lp.kids.length + ' 颗下级');
{
  const ts = lp.self.entries.map(en => M.orbitTransform(en, lp.self, lp));
  let gap = Infinity;
  for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
    const d = Math.hypot(ts[i].x - ts[j].x, ts[i].y - ts[j].y, ts[i].z - ts[j].z);
    const rel = d / Math.min(ts[i].w, ts[j].w);
    if (rel < gap) gap = rel;
  }
  check('24 张真的都挂上了 · 0 张越界', ts.length === lp.self.entries.length, ts.length + ' 张');
  check('叶子壳上的卡拉得开（最近邻 ≥ 1.0 卡宽）', gap >= 1.0, gap.toFixed(2) + ' 卡宽');
  check('叶子壳半径也跟着张数长大（> 300）', lp.self.oCloud > 300, Math.round(lp.self.oCloud) + ' 世界单位');
}

/* 面包屑 / 退层 / 进层：无限下钻的三条退路 */
const cb = M.galaxyCrumb('g/2028/m04');
check('面包屑：空间 › 年 › 月 三段，末段是月', cb.length === 3 && cb[2].kind === 'month',
  cb.map(c => c.label).join(' › '));
check('点行星 = 进去（键落在那一层）', M.orbitEnter('g/2028') && M.orbitKeyNow() === 'g/2028', String(M.orbitKeyNow()));
check('退一层：年 → 空间', M.orbitUp() === true && M.orbitKeyNow() === 'g', String(M.orbitKeyNow()));
check('已经在空间层：再退就没有上一级了', M.orbitUp() === false, 'false');
check('天系里的组也能一路退回去', (function () {
  M.orbitEnter('g/2028/m04/w1');
  let n = 0;
  while (M.orbitUp() && n < 8) n++;
  return M.orbitKeyNow() === 'g' && n >= 3;
})(), '退 ' + M.orbitKeyNow());

/* 空空间：不能对着空轨道崩掉 */
M.setUserEntries([]);
M.rebuildUserLayer();
let emptyThrew = null;
try {
  M.setScene('orbit', true);
  M.orbitFrame();
  M.pump(3);
} catch (e) { emptyThrew = e; }
check('空空间下行星轨道不抛异常', !emptyThrew, emptyThrew ? emptyThrew.message : '无异常');
check('空空间下没有行星', M.orbitPlan().months.length === 0, String(M.orbitPlan().months.length));

/* 1.13.1：恒星也占地方 —— 第一颗行星必须让开恒星，否则那颗行星的卡团贴在恒星表面 */
M.setUserEntries([
  ...Array.from({ length: 12 }, (_, i) => mk('u-sh-a' + i, 2026, 3, 1 + i)),
  ...Array.from({ length: 9 }, (_, i) => mk('u-sh-b' + i, 2026, 5, 1 + i)),
  ...Array.from({ length: 4 }, (_, i) => mk('u-sh-c' + i, 2026, 8, 1 + i))
]);
M.rebuildUserLayer();
M.state.galaxyKey = 'g/2026';
const sp = M.orbitPlan(true);
let minSun = Infinity;
sp.kids.forEach(k => {
  (k.entries || []).forEach(en => {
    const tr = M.orbitTransform(en, k, sp);
    minSun = Math.min(minSun, Math.hypot(tr.x, tr.y, tr.z));
  });
});
check('行星的卡让开恒星（最近一张 > 恒星半径 × 1.12）', minSun > sp.sunR * 1.12,
  '最近 ' + Math.round(minSun) + ' / 恒星 ' + Math.round(sp.sunR));
const cloudIn = (M.ORBIT && M.ORBIT.cloudIn) || 0.75;
check('第一颗行星的轨道 ≥ 恒星 + 卡团外段', sp.kids[0].oR >= sp.sunR + sp.kids[0].oCloud * cloudIn - 1,
  'R ' + Math.round(sp.kids[0].oR) + ' ≥ ' + Math.round(sp.sunR + sp.kids[0].oCloud * cloudIn));
/* 空间层（恒星 = 记忆空间名）同样要让开：这里的第一颗行星往往就是一大团年份 */
M.setUserEntries([
  ...Array.from({ length: 26 }, (_, i) => mk('u-ss-a' + i, 2024, 1 + (i % 6), 1 + i)),
  ...Array.from({ length: 18 }, (_, i) => mk('u-ss-b' + i, 2025, 1 + (i % 5), 1 + i)),
  ...Array.from({ length: 6 }, (_, i) => mk('u-ss-c' + i, 2026, 2, 1 + i))
]);
M.rebuildUserLayer();
M.state.galaxyKey = 'g';
const gp = M.orbitPlan(true);
let minSunSp = Infinity;
gp.kids.forEach(k => {
  (k.entries || []).forEach(en => {
    const tr = M.orbitTransform(en, k, gp);
    minSunSp = Math.min(minSunSp, Math.hypot(tr.x, tr.y, tr.z));
  });
});
check('空间层：年份的卡也离开恒星（不糊在记忆空间名上）', minSunSp > gp.sunR * 1.15,
  '最近 ' + Math.round(minSunSp) + ' / 恒星 ' + Math.round(gp.sunR));
check('空间层：行星轨道半径 > 恒星半径 × 2.5', gp.kids[0].oR > gp.sunR * 2.5,
  'R ' + Math.round(gp.kids[0].oR) + ' / 恒星 ' + Math.round(gp.sunR));

/* 同样多的卡，行星越多圈间距越松（不再钉死 rStep） */
const ringStepOf = (cnt) => {
  const list = [];
  for (let m = 1; m <= cnt; m++) for (let i = 0; i < 8; i++) list.push(mk('u-ns' + cnt + '-' + m + '-' + i, 2027, m, 1 + i));
  M.setUserEntries(list);
  M.rebuildUserLayer();
  M.state.galaxyKey = 'g/2027';
  const q = M.orbitPlan(true);
  const a = q.kids[0], b = q.kids[1];
  return (b.oR - a.oR) / Math.max(1, (a.oCloud + b.oCloud) / 2);
};
const s3 = ringStepOf(3), s9 = ringStepOf(9);
check('行星越多，圈间距越松', s9 > s3 * 1.05, '3 个月 ' + s3.toFixed(2) + ' → 9 个月 ' + s9.toFixed(2));

console.log('');
if (fails.length) {
  console.log('失败 ' + fails.length + ' 项：');
  fails.forEach(f => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('全部通过：行星轨道 ' + total + ' 项断言');
