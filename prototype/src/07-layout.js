/* == 07-layout.js == 螺旋几何常量与包围盒（原 app.js:837-942）
   职责：LAYOUT（含 corridor.colGap / camMax）/ layout
   依赖：01（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 2. 布局：螺旋 ---------------- */
const GEO = { R: 250, YH: 158 };

/* 三种形态的布局参数完全分开：改一个不会串到另一个 */
const LAYOUT = {
  /* 胶片格回廊：严格等距、等尺寸、左右交替挂 —— 一格一格向纵深推进 */
  corridor: {
    pitch: 150,    // 相邻两格的纵向间距（一格）
    rail: 104,     // 卡片挂在左右轨道上的半宽
    edge: 174,     // 齿孔线离中线的距离（在卡片外侧）
    w: 126, h: 88, // 帧尺寸，全格统一（≈3:2 胶片格）
    yLift: 26,     // 整体抬高，别压在轴线上
    tilt: 0.05,    // 朝走廊中心的轻微偏转
    camBack: 470,  // 相机停在第一格之前的距离
    colGap: 144,   // 三列以上时，左右相邻两格的横向间距（= 卡宽 + 18）
    camMin: 560,
    /* 1900 是"推不到尽头"的直接原因：60 张单列需要 span/2+camBack = 4895。
       多列之后最长的一种是 5 列 × 50 行（250 张），需要 4145 —— 留到 5200。 */
    camMax: 5200
  },
  /* 聚集堆叠：向轴心收拢成一摞，轻微错位 */
  pile: {
    dist: 255,
    spreadU: 5.5, spreadV: 2.2, drop: 4.6, lift: 1.2,
    w: 60, h: 42, rot: 0.012
  },
  /* 空间散落：球云 + 纵深叠放 —— 只有这里允许随机 */
  /* 空间散落：把 n 张卡铺满一个"球壳"（不是平躺的圆盘）。
     圆盘在一个近乎水平的视角下会被压成一条带子 —— 卡片就挤成一团了。
     球壳用黄金角螺旋，方位均匀，不会有两张卡叠在同一处。 */
  scatter: {
    dist: 820,
    radMin: 120, radMax: 300, ySquash: 0.72,
    wMin: 44, wMax: 76, hRatio: 0.66, rotMax: 0.42,
    spiral: 2.399963229728653, jitter: 0.5
  },
  /* 纵深碎片：一条中轴 = 时间线，镜头沿 -z 往里走，越深越早（D7=A）。
     月份是唯一的边界：同一月的碎片围着自己那站的环散开，跨月的自然被站的间距分开。 */
  depth: {
    stationGap: 260,     // 相邻两站（月）沿轴的间距
    bandZ: 150,          // 同一月内碎片的前后抖动（≤ 半格，别串到隔壁站）
    radMin: 70, radMax: 340,
    ySpread: 130,
    wMin: 48, wMax: 92,
    tiltMax: 0.35,
    ringR: 330,          // 站点光环半径（跟着实际壳半径缩放，见 depthGeometry）
    focusDist: 620,      // 聚焦某月时的镜头距离（兜底值，正常由 depthFitDist 算）
    countRef: 14,        // 参考张数：一团的半径按 sqrt(张数/这个数) 放大
    countMin: 0.9, countMax: 3.2,
    fitPad: 0.88,        // 自动适应视口时留的边距（1 = 顶到边）
    spiral: 2.399963229728653,   // 黄金角：相邻两张天然错开
    aspectY: 0.94,       // 竖向半径 = 横向 × clamp(H/W) × 这个系数
    camMin: 200, camMax: 3200,
    nearWin: 1400, farWin: 3300   // 只画镜头前方这一段，更远的交给雾化
  }
};

function layout() {
  const gmax = world.gmax || 0;
  if (!world.months.length) {
    world.stations = [];
    world.axis = { head: null, tail: null, z0: 0, z1: 0 };
    return;
  }
  world.months.forEach(mo => {
    const g = mo.gAbs;
    const th = g * (TAU / 12) + 0.42;
    mo.g = g;
    mo.theta = th;
    mo.pos = { x: Math.cos(th) * GEO.R, y: (g - gmax) / 12 * GEO.YH, z: Math.sin(th) * GEO.R };
    mo.u = { x: Math.cos(th), y: 0, z: Math.sin(th) };   // 径向朝外
    mo.v = { x: -Math.sin(th), y: 0, z: Math.cos(th) };  // 时间切线方向
  });

  /* 纵深视图的站点：以"当前月"为 z=0，往 -z 每一站 260 —— 越深越早。
     未来月（还没到的月份）落在镜头前面 +z，纵深里不画。 */
  const D = LAYOUT.depth;
  const nowG = (NOW.y - world.y0) * 12 + (NOW.m - 1);   // g 是"第几个月"（从最早那年的 1 月起算）
  world.months.forEach(mo => { mo.stationZ = -(nowG - mo.g) * D.stationGap; });
  world.stations = world.months
    .filter(mo => !mo.future)
    .sort((a, b) => b.g - a.g);
  world.stations.forEach((mo, i) => { mo.stationNo = i + 1; });
  world.axis = {
    head: world.stations[0] || null,                           // 最新一站（z = 0）
    tail: world.stations[world.stations.length - 1] || null,   // 最老一站（z 最深，越深越早）
    z0: 0, z1: world.stations.length ? world.stations[world.stations.length - 1].stationZ : 0
  };

  world.years.forEach(yr => {
    const gMid = (yr.y - world.y0) * 12 + 5.5;
    yr.pos = { x: 0, y: (gMid - gmax) / 12 * GEO.YH, z: 0 };
    yr.quarters.forEach(qt => {
      const gm = (yr.y - world.y0) * 12 + (qt.q - 1) * 3 + 1.5;
      const th = gm * (TAU / 12) + 0.42;
      qt.theta = th;
      qt.pos = {
        x: Math.cos(th) * (GEO.R + 38),
        y: (gm - gmax) / 12 * GEO.YH,
        z: Math.sin(th) * (GEO.R + 38)
      };
    });
  });
}
layout();

