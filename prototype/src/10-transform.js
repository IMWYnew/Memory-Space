/* == 10-transform.js == 条目位姿 + 周分段 + 景深模糊（原 app.js:1334-1457）
   职责：weekStartOf / weeksOfMonth / entryTransform / blurPxOf
   依赖：07（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 周：月下面的那一层 ----------------
   一天一个节点太难找东西，所以月展开后按"周"分段落，周里直接就是内容。
   周一律从周一起算（ISO），跨月的周按真实日期区间标注 —— 11/30 和 12/01 同一条周，
   标成 11/30–12/06，一眼能看出它跨月。 */
function weekStartOf(y, m, d) {
  const dt = new Date(y, m - 1, d);
  const wd = (dt.getDay() + 6) % 7;          // 周一 = 0，周日 = 6
  return new Date(y, m - 1, d - wd);
}

function weeksOfMonth(mo) {
  if (mo.weeks) return mo.weeks;
  const out = [];
  const byKey = new Map();
  mo.entries.forEach((en, i) => {
    const st = weekStartOf(en.y, en.m, en.d);
    const key = st.getTime();
    let wk = byKey.get(key);
    if (!wk) {
      wk = { key, start: st, i0: i, i1: i, entries: [] };
      byKey.set(key, wk);
      out.push(wk);
    }
    wk.i1 = i;
    wk.entries.push(en);
  });
  out.sort((a, b) => a.key - b.key);
  out.forEach((wk, k) => {
    const s = wk.start;
    const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6);
    wk.no = k + 1;
    wk.from = s;
    wk.to = e;
    wk.label = `第 ${k + 1} 周 · ${pad2(s.getMonth() + 1)}/${pad2(s.getDate())}–${pad2(e.getMonth() + 1)}/${pad2(e.getDate())}`;
    wk.entries.forEach(en => { en.weekNo = wk.no; en.weekLabel = wk.label; en.weekCount = wk.entries.length; });
  });
  mo.weeks = out;
  return out;
}

function entryTransform(en, i, total, mode, mo) {
  const P = mo.pos, u = mo.u, v = mo.v;
  const rnd = mulberry32(en.seed);

  /* ① 胶片格回廊：位置/尺寸/朝向全部由格序号决定，不允许任何随机。
        一格一格等距推进，左右交替挂，像一条竖起来的胶片 */
  if (mode === 'corridor') {
    const C = LAYOUT.corridor;
    const cols = corridorCols(total);
    /* 两列以内沿用老观感：左右交替挂在轨道上，一格一格往里走 */
    if (cols <= 2) {
      const k = i - (total - 1) / 2;        // 以月节点为中线，向两侧对称展开
      const side = i % 2 === 0 ? -1 : 1;    // 左右交替：正对镜头时不会互相遮挡
      const along = k * C.pitch;
      return {
        x: P.x + v.x * along + u.x * (side * C.rail),
        y: P.y + C.yLift,
        z: P.z + v.z * along + u.z * (side * C.rail),
        w: C.w, h: C.h,
        rot: -side * C.tilt,                // 微微朝向走廊中心，像挂在两侧的展框
        frame: i + 1,
        side
      };
    }
    /* 三列以上：横排几列、纵深按行推进。行号决定"往里第几排"，列号只决定左右位置 */
    const rows = corridorRows(total, cols);
    const row = Math.floor(i / cols), col = i % cols;
    const k = row - (rows - 1) / 2;
    const lat = (col - (cols - 1) / 2) * C.colGap;
    const along = k * C.pitch;
    return {
      x: P.x + v.x * along + u.x * lat,
      y: P.y + C.yLift,
      z: P.z + v.z * along + u.z * lat,
      w: C.w, h: C.h,
      rot: -clamp(lat / Math.max(1, C.colGap), -1, 1) * C.tilt * 0.5,
      frame: i + 1,
      side: lat <= 0 ? -1 : 1,
      row, col, cols, rows
    };
  }

  /* ② 聚集堆叠：向轴心收拢成一摞，轻微错位 */
  if (mode === 'pile') {
    const L = LAYOUT.pile;
    const k = i - (total - 1) / 2;
    return {
      x: P.x + u.x * (k * L.spreadU) + v.x * (k * L.spreadV),
      y: P.y + k * -L.drop + Math.abs(k) * L.lift,
      z: P.z + u.z * (k * L.spreadU) + v.z * (k * L.spreadV),
      w: L.w, h: L.h,
      rot: k * L.rot
    };
  }

  /* ③ 空间散落：只有这里允许随机 —— 球壳分布 + 纵深叠放 + 各自乱转
       关键：位置按"第几张"均匀分摊到球面上（黄金角螺旋），不是各自乱掷。
       各自乱掷在张数少时必然扎堆；均摊才能占满整个体积。 */
  const S = LAYOUT.scatter;
  const nn = Math.max(total, 1);
  const t = (i + 0.5) / nn;                          // 0..1：沿球面从南极走到北极
  const cosT = 1 - 2 * t;                            // 均匀分布的是 cosT，不是角度
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  const ang = i * S.spiral + (rnd() - 0.5) * S.jitter;   // 黄金角：相邻两张天然分开
  const rad = S.radMin + (S.radMax - S.radMin) * Math.sqrt(0.25 + 0.75 * rnd());   // 半径仍随机，但不出壳
  const w = S.wMin + rnd() * (S.wMax - S.wMin);
  return {
    x: P.x + Math.cos(ang) * sinT * rad,
    y: P.y + cosT * rad * S.ySquash,
    z: P.z + Math.sin(ang) * sinT * rad,
    w, h: w * (S.hRatio + (rnd() - 0.5) * 0.12),
    rot: (rnd() - 0.5) * S.rotMax
  };
}

/* 远景渐模糊：远处的卡片不该和近处的抢注意力，也省得几十张缩略图同时"锐"成一锅针。
   三段可调：从多远开始糊（start）、糊到最浓要过渡多长（span）、最浓几像素（max）。 */
function blurPxOf(z) {
  const b = state.blurCfg;
  if (!b || !b.on) return 0;
  const t = clamp((z - b.start) / Math.max(1, b.span), 0, 1);
  return t * b.max;
}

