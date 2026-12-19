'use strict';
/* 地点轴（1.8.0）：坐标聚类 → 站 → 路线 → 导航。
   用 tools/load.js 起一个独立实例（自己的 window / world / cam），就为了不跟 smoke 抢状态 ——
   smoke 里好几个异步块共用一个沙箱，塞进去必然撞车。
   用法：node tools/test-geo.js（退出码 0 = 全通过） */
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

/* 三处地点：上海两张（同一格）、北京一张、杭州一张；再塞一条没坐标的日记 */
const mk = (id, y, m, d, lat, lon) => ({
  id, y, m, d, type: 'photo', title: id,
  exif: (lat === null ? null : { lat, lon, camera: 'X', lens: '' })
});
M.setUserEntries([
  mk('u-geo-sh1', 2026, 3, 2, 31.2304, 121.4737),
  mk('u-geo-sh2', 2026, 3, 3, 31.2306, 121.4740),
  mk('u-geo-bj', 2026, 5, 9, 39.9042, 116.4074),
  mk('u-geo-hz', 2026, 5, 20, 30.2741, 120.1551),
  mk('u-geo-nocoord', 2026, 6, 1, null, null)
]);
M.rebuildUserLayer();

const p = M.geoPlan(true);
check('同一街区的两张照片并成一站，总共 3 站', p.stations.length === 3,
  JSON.stringify(p.stations.map(s => s.n)));
check('没坐标的记一条 miss，不算进站里（也不计入 total 的站数）', p.miss === 1 && p.total === 5,
  p.miss + '/' + p.total);
check('站按第一次到访先后编号，上海的站排第一', p.stations[0].no === 1 && p.stations[0].n === 2
  && p.stations.every((s, i) => s.no === i + 1), p.stations.map(s => s.no + ':' + s.first).join(' '));
check('最新的站在 z=0，越早越深（z 越负）',
  Math.abs(p.stations[2].z) < 1e-6 && p.stations[0].z < p.stations[2].z,
  p.stations.map(s => s.z).join(','));
check('纬度铺在 y 上：北京比上海"高"；经度铺在 x 上：北京在上海左边',
  p.stations[1].y > p.stations[0].y && p.stations[1].x < p.stations[0].x,
  JSON.stringify([p.stations[0].x.toFixed(0), p.stations[1].x.toFixed(0),
    p.stations[0].y.toFixed(0), p.stations[1].y.toFixed(0)]));
check('整条路线铺开不超过 plate 的 ±10%（最大的那一维别顶出屏幕）',
  p.stations.every(s => Math.abs(s.x) <= M.geoAxisCfg().plate * 1.1
    && Math.abs(s.y) <= M.geoAxisCfg().plate * 1.1), 'plate=' + M.geoAxisCfg().plate);
check('站心坐标是这一团里各点的平均（不是随手取第一张）',
  Math.abs(p.stations[0].lat - (31.2304 + 31.2306) / 2) < 1e-6, String(p.stations[0].lat));
check('每站都带一个人类可读的坐标串', /^\d+\.\d{2}°[NS] \d+\.\d{2}°[EW]$/.test(p.stations[0].coord),
  p.stations[0].coord);

/* 同一站里的两张：落在站心附近、不重合、尺寸与倾角都正常 */
const gr = p.stations[0];
const t1 = M.geoTransform(gr.entries[0], gr), t2 = M.geoTransform(gr.entries[1], gr);
check('同站的卡片围着站心散开，两张不重合',
  Math.abs(t1.x - t2.x) + Math.abs(t1.y - t2.y) > 1,
  t1.x.toFixed(1) + ',' + t1.y.toFixed(1) + ' / ' + t2.x.toFixed(1) + ',' + t2.y.toFixed(1));
check('卡片离站心不超过这一团的半径（不会飘到隔壁站去）',
  Math.hypot(t1.x - gr.x, t1.y - gr.y) <= M.geoRadiusOf(gr).R * 1.05,
  Math.hypot(t1.x - gr.x, t1.y - gr.y).toFixed(1) + ' ≤ ' + M.geoRadiusOf(gr).R.toFixed(1));
check('卡片带尺寸与倾角（画得出来，不是 0 宽的片）',
  t1.w > 20 && t1.h > 10 && Math.abs(t1.rot) <= M.geoAxisCfg().tiltMax + 1e-9,
  t1.w.toFixed(1) + 'x' + t1.h.toFixed(1));
check('同一个 seed 每次算出来一模一样（画面不会抖，也点得中）', (() => {
  const a = M.geoTransform(gr.entries[0], gr), b = M.geoTransform(gr.entries[0], gr);
  return a.x === b.x && a.y === b.y && a.w === b.w;
})());

/* 导航 */
M.setScene('geo', true);
check('setScene("geo") 真的切过去了', M.state.scene === 'geo', M.state.scene);
check('切到地点轴会自动把整条路线装进视口（不用先手动缩放）',
  M.cam.wantDist > 0 && M.cam.wantDist <= M.geoAxisCfg().camMax, String(M.cam.wantDist));

M.geoFocus(gr, true);
check('点站能飞到那一站：相机目标落在站心（z 略偏外）',
  Math.abs(M.cam.wantT.z - (gr.z + 70)) < 1e-6 && Math.abs(M.cam.wantT.x - gr.x) < 1e-6,
  M.cam.wantT.z.toFixed(1));
check('对焦某站时距离按这一团的大小算（张数多就退远点）',
  M.cam.wantDist >= M.geoAxisCfg().camMin && M.cam.wantDist <= M.geoAxisCfg().camMax,
  String(M.cam.wantDist));

const z0 = M.cam.wantT.z;
M.geoWheel(120, false);
check('滚轮往后滚 = 沿路线往回（z 变大），停在最新一站附近，不越界',
  M.cam.wantT.z > z0 && M.cam.wantT.z <= Math.max.apply(null, p.stations.map(s => s.z)) + 500,
  z0.toFixed(1) + ' → ' + M.cam.wantT.z.toFixed(1));
const d0 = M.cam.wantDist, z1 = M.cam.wantT.z;
M.geoWheel(200, true);
check('Shift+滚轮只改距离、不动路线位置',
  M.cam.wantDist > d0 && Math.abs(M.cam.wantT.z - z1) < 1e-6,
  M.cam.wantT.z.toFixed(1) + ' · ' + d0.toFixed(0) + '→' + M.cam.wantDist.toFixed(0));

/* 纵深排序要能真的画出来：跑一帧 geo 场景不抛异常 */
let drew = null;
try { M.pump(3); } catch (e) { drew = (e && e.message) || String(e); }
check('地点轴能画一帧（不抛异常）', drew === null, drew || 'ok');

/* 一条带坐标的都没有：别崩，给一个能用的兜底镜头 */
M.setUserEntries([mk('u-geo-only', 2026, 6, 1, null, null)]);
M.rebuildUserLayer();
M.geoFrame();
const empty = M.geoPlan(true);
check('没有带坐标的记忆时：0 站，geoFrame 不炸且给兜底距离',
  empty.stations.length === 0 && M.cam.wantDist > 0, String(M.cam.wantDist));
check('geoStats 把"有坐标 / 没坐标"分开报（面板上就靠这两数字）', (() => {
  const st = M.geoStats();
  return st.stations === 0 && st.withCoord === 0 && st.miss === 1 && st.total === 1;
})(), JSON.stringify(M.geoStats()));

/* 坐标异常的脏数据：越界、NaN、字符串，一律不进站 */
M.setUserEntries([
  mk('u-geo-bad1', 2026, 6, 2, 95, 10),
  mk('u-geo-bad2', 2026, 6, 3, NaN, 10),
  mk('u-geo-bad3', 2026, 6, 4, null, null),
  { id: 'u-geo-bad4', y: 2026, m: 6, d: 5, type: 'photo', exif: { lat: '31.2', lon: '121.4' } }
]);
M.rebuildUserLayer();
const bad = M.geoPlan(true);
check('脏坐标（越界 / NaN / 字符串 / 没有 exif）一条都不进站', bad.stations.length === 0 && bad.miss === 4,
  JSON.stringify({ s: bad.stations.length, miss: bad.miss }));

console.log(fails.length ? ('\n失败 ' + fails.length + ' 项:\n  ' + fails.join('\n  ')) : '\n全部通过');
process.exit(fails.length ? 1 : 0);
