/* == 47-themerail.js == 主题轨道：一个标签一条轨，卡片挂在轨道上排成时间的纵深
   职责：themePlan / themeTrackOf / railTimeOf / themeTransform / themeFitDist / themeFocus / themeFrame / themeWheel / drawThemeScene / themeStats
   依赖：07（LAYOUT）08（project/fogAlpha）09（occludeCull）11（drawCard）02（worldRev）01（normTags）
   ========================================================================== */
/* 主题轨道（1.9.0）
   月份是时间的骨架，标签是"内容"的骨架：一个标签就是一条轨道，卡片挂在轨道上往深处排
   —— 前面是最新的，越深越早（跟纵深、地点轴同一个直觉，切换空间时眼睛不用重新学）。
   轨道并排，按"挂了几张"从多到少从中间往两边排；最热闹的主题永远在你正前方。
   时间轴是全局的：所有轨道共用同一条 z 刻度，所以横着一眼就能看出"那个月我在想什么"。 */

const THEMERAIL = {
  gapMax: 460,        // 相邻两条轨道的间距上限（轨道多了会自动收窄）
  gapMin: 150,
  spanX: 4200,        // 整排轨道的总宽上限（按这个反算间距，避免几十条轨道摊到天边）
  railLen: 2300,      // 一条轨道从"现在"铺到"最老"的长度（z 从 0 到 -railLen）
  frontPad: 90,       // 轨道前端留出的空档（标题牌站在这儿）
  bandX: 84,          // 卡片在轨道左右两侧的错落半宽
  bandY: 104,         // 上下错落半高
  bandZ: 26,          // 前后抖动（要比 railLen 小一个量级，别把时间顺序搅乱）
  wMin: 46, wMax: 86,
  tiltMax: 0.22,
  maxTracks: 40,      // 轨道条数上限（再多屏幕上也读不出来）
  labelMax: 16,       // 超过这个数就只给前几条印名字，其余靠悬停
  camMin: 260, camMax: 3200
};

const themeCache = { rev: -1, plan: { tracks: [], untagged: 0, total: 0, minDay: 0, maxDay: 0 } };

/* '2026.03.02'（02-store.js 的 date 是点分）或 '2026-03-02' → 天序号；
   认不出来就给 null（脏日期不算进时间轴，卡片照样挂在轨道上，只是没有纵向位置） */
function railTimeOf(en) {
  const s = en && en.date ? String(en.date).slice(0, 10) : '';
  const m = /^(\d{4})[-.](\d{1,2})[-.](\d{1,2})$/.exec(s);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (!isFinite(t)) return null;
  return Math.floor(t / 86400000);
}

function themePlan(force) {
  if (!force && themeCache.rev === worldRev) return themeCache.plan;
  const list = (world && world.entries) || [];
  const bucket = new Map();
  let total = 0, untagged = 0;
  let minDay = Infinity, maxDay = -Infinity;
  for (const en of list) {
    total++;
    const day = railTimeOf(en);
    if (day != null) { if (day < minDay) minDay = day; if (day > maxDay) maxDay = day; }
    const tags = normTags(en.tags);
    if (!tags.length) { untagged++; continue; }
    for (const tag of tags) {
      const key = tag.toLowerCase();
      let tr = bucket.get(key);
      if (!tr) { tr = { key, name: tag, entries: [], n: 0 }; bucket.set(key, tr); }
      tr.entries.push(en); tr.n++;
    }
  }
  if (!isFinite(minDay)) { minDay = 0; maxDay = 0; }
  const tracks = Array.from(bucket.values());
  /* 最热闹的排中间：先按张数降序，同数按名字，读起来才稳定（不会每次开都换位置） */
  tracks.sort((a, b) => (b.n - a.n) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const keep = tracks.slice(0, THEMERAIL.maxTracks);
  const n = keep.length;
  const gap = n > 1
    ? clamp(Math.min(THEMERAIL.gapMax, THEMERAIL.spanX / (n - 1)), THEMERAIL.gapMin, THEMERAIL.gapMax)
    : THEMERAIL.gapMax;
  const span = (minDay === maxDay) ? 1 : (maxDay - minDay);
  keep.forEach((tr, i) => {
    tr.no = i + 1;
    tr.x = (i - (n - 1) / 2) * gap;
    tr.gap = gap;
    tr.hue = (i * 47 + 202) % 360;              // 每条轨道一个稳定的色相
    tr.count = tr.n;
    tr.entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    tr.entries.forEach((en, k) => { en.railIdx = k; });
  });
  const plan = { tracks: keep, untagged, total, minDay, maxDay, span, n };
  themeCache.rev = worldRev; themeCache.plan = plan;
  return plan;
}

/* 日期 → 轨道上的 z：最新的在 0，最老的沉到 -railLen（所有轨道共用这一把尺子） */
function themeZOf(plan, day) {
  if (day == null) return -THEMERAIL.railLen * 0.5;      // 没有日期的挂中间，不假装它有顺序
  const t = (day - plan.minDay) / Math.max(1, plan.span);
  return -THEMERAIL.railLen * (1 - clamp(t, 0, 1));
}

function themeTransform(en, tr, plan) {
  const rnd = mulberry32(((en.seed || 1) ^ 0x27d4eb2f) >>> 0);
  const side = (rnd() < 0.5 ? -1 : 1);
  const w = THEMERAIL.wMin + rnd() * (THEMERAIL.wMax - THEMERAIL.wMin);
  return {
    x: tr.x + side * (0.32 + rnd() * 0.68) * THEMERAIL.bandX,
    y: (rnd() * 2 - 1) * THEMERAIL.bandY,
    z: themeZOf(plan, railTimeOf(en)) + (rnd() * 2 - 1) * THEMERAIL.bandZ,
    w, h: w * 0.7,
    rot: (rnd() * 2 - 1) * THEMERAIL.tiltMax,
    quiet: true
  };
}

/* 一条轨道的半宽（卡片最多挂多远）——对焦时按这个算距离 */
function themeTrackSpan(tr) {
  return { x: THEMERAIL.bandX + THEMERAIL.wMax * 0.6, z: THEMERAIL.railLen / 2 };
}

function themeFitDist(tr) {
  const s = themeTrackSpan(tr);
  const focal = cam.focal || ((H * 0.5) / Math.tan(21 * Math.PI / 180));
  const dW = s.x * 2 * focal / Math.max(1, W * 0.5);
  const dH = (THEMERAIL.bandY * 2 + THEMERAIL.wMax) * focal / Math.max(1, H * 0.5);
  return clamp(Math.max(dW, dH) * 1.5, THEMERAIL.camMin, THEMERAIL.camMax);
}

function themeFocus(tr, instant) {
  if (!tr) return false;
  if (state.scene !== 'theme') setScene('theme', true);
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  cam.wantT = { x: tr.x, y: 0, z: -THEMERAIL.railLen * 0.32 };
  cam.wantYaw = 0;
  cam.wantPitch = 0.05;
  cam.wantDist = themeFitDist(tr);
  if (instant) snapCam();
  renderCrumb(); markTimeline();
  toast(`🏷 ${tr.name} · ${tr.n} 张` + (tr.entries.length ? ` · ${tr.entries[0].date || ''} → ${tr.entries[tr.entries.length - 1].date || ''}` : ''));
  return true;
}

function themeFrame() {
  const plan = themePlan();
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  if (!plan.tracks.length) {
    cam.wantT = { x: 0, y: 0, z: 0 }; cam.wantDist = 900;
    renderCrumb(); markTimeline();
    return;
  }
  const xr = Math.max.apply(null, plan.tracks.map(t => Math.abs(t.x))) + THEMERAIL.bandX;
  cam.wantT = { x: 0, y: 0, z: -THEMERAIL.railLen * 0.42 };
  cam.wantYaw = 0;
  cam.wantPitch = 0.06;
  cam.wantDist = clamp(Math.max(xr * 2.3, THEMERAIL.railLen * 1.25, 700), THEMERAIL.camMin, THEMERAIL.camMax);
  renderCrumb(); markTimeline();
}

/* 滚轮：沿轨道往前走（往前滚 = 往更早的时间走），Shift 只拉远拉近 */
function themeWheel(deltaY, shiftKey) {
  const plan = themePlan();
  if (!plan.tracks.length) return 'none';
  if (shiftKey) {
    cam.wantDist = clamp(cam.wantDist * Math.exp(deltaY * 0.0012), THEMERAIL.camMin, THEMERAIL.camMax);
    return 'dist';
  }
  const lo = -THEMERAIL.railLen - 260, hi = THEMERAIL.frontPad + 420;
  const next = clamp(cam.wantT.z + deltaY * 0.9, lo, hi);
  if (Math.abs(next - cam.wantT.z) < 1e-9) return 'edge';
  cam.wantT.z = next;
  cam.wantT.y = 0;
  return 'rail';
}

/* 诊断/测试用的一句读数 */
function themeStats() {
  const p = themePlan();
  const tagged = p.total - p.untagged;
  return { tracks: p.tracks.length, tagged, untagged: p.untagged, total: p.total, top: p.tracks.length ? p.tracks[0].name : '' };
}

/* ---------------- 绘制 ---------------- */
function drawThemeScene() {
  const plan = themePlan();
  const now = performance.now();
  const D = THEMERAIL;
  if (!plan.tracks.length) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(200,214,238,0.72)';
    ctx.font = '14px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('还没有标签：在详情里给记忆打上 #标签，主题轨道才有轨道可铺', W / 2, H * 0.46);
    ctx.restore();
    return;
  }

  /* 1) 轨道：一条发光的细线从"现在"铺到"最老"，前端一块标题牌 */
  const wide = plan.tracks.length <= D.labelMax;
  for (const tr of plan.tracks) {
    const a = project({ x: tr.x, y: 0, z: D.frontPad });
    const b = project({ x: tr.x, y: 0, z: -D.railLen });
    if (!a || !b) continue;
    const fg = fogAlpha((a.z + b.z) / 2);
    const hov = state.hover && state.hover.kind === 'railtrack' && state.hover.ref === tr;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    grad.addColorStop(0, `hsla(${tr.hue},78%,72%,${(hov ? 0.62 : 0.32) * fg})`);
    grad.addColorStop(1, `hsla(${tr.hue},78%,72%,0.02)`);
    ctx.strokeStyle = grad;
    ctx.lineWidth = hov ? 2.4 : 1.5;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    /* 线上的小刻度 = 每个月一站，密度就是"这个主题什么时候热" */
    ctx.strokeStyle = `hsla(${tr.hue},60%,80%,${0.16 * fg})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const tick = 12;
    for (let i = 0; i <= tick; i++) {
      const z = D.frontPad - (D.railLen + D.frontPad) * (i / tick);
      const p = project({ x: tr.x, y: 0, z });
      if (!p) continue;
      const dir = Math.sin(now * 0.0002 + i) * 0.5;
      ctx.moveTo(p.x - 5 - dir, p.y);
      ctx.lineTo(p.x + 5 + dir, p.y);
    }
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();

    /* 标题牌：轨道名 + 张数（悬停时加一条下划线，读得出来是能点的） */
    const t = project({ x: tr.x, y: 0, z: D.frontPad });
    if (t) {
      const tf = fogAlpha(t.z);
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = `hsla(${tr.hue},72%,78%,${(hov ? 0.98 : 0.78) * tf})`;
      ctx.font = '600 12px "PingFang SC","Microsoft YaHei",sans-serif';
      if (wide || hov) ctx.fillText(`#${tr.name}`, t.x, t.y - 14);
      ctx.fillStyle = `rgba(196,212,236,${0.5 * tf})`;
      ctx.font = '10px ui-monospace,Menlo,Consolas,monospace';
      if (wide || hov) ctx.fillText(`${tr.n} 张`, t.x, t.y + 2);
      if (hov) {
        ctx.strokeStyle = `hsla(${tr.hue},80%,80%,0.7)`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(t.x - 26, t.y + 12);
        ctx.lineTo(t.x + 26, t.y + 12);
        ctx.stroke();
      }
      ctx.restore();
      hits.push({ x: t.x, y: t.y, r: 34, kind: 'railtrack', ref: tr });
    }
  }

  /* 2) 卡片：同一张卡可能出现在多条轨道上（它本来就有好几个标签），这是有意的 */
  const items = [];
  const node = {};
  for (const tr of plan.tracks) {
    for (const en of tr.entries) {
      const xf = themeTransform(en, tr, plan);
      const p = project(xf);
      if (!p) continue;
      node[en.id + '@' + tr.key] = { tr: xf, p };   // 连线光丝按"卡×轨道"记，别互相覆盖
      items.push({ z: p.z, en, tr: xf, p, fn: () => drawCard(en, xf, p) });
    }
  }
  items.sort((a, b) => b.z - a.z);
  if (typeof drawBrainLinks === 'function') drawBrainLinks(node);
  const skip = occludeCull(items);
  diagCull = 0;
  for (let i = 0; i < items.length; i++) if (!skip[i]) items[i].fn(); else diagCull++;
  imgPump();

  /* 3) 没打标签的那些、以及被上限挡掉的轨道，说一句 */
  if (plan.untagged > 0) {
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(176,198,228,0.52)';
    ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(`${plan.untagged} 条记忆没有标签（详情里写 #主题 就能挂上轨道）`, 18, H - 14);
    ctx.restore();
  }
}

/* 顶栏「🏷 主题轨道」：开了就进去，已经在里面就退回螺旋（跟 T 键一个行为） */
try {
  (function railBtnWire() {
    const b = typeof $ === 'function' ? $('railbtn') : null;
    if (!b || !b.addEventListener) return;
    b.addEventListener('click', function () {
      setScene(state.scene === 'theme' ? 'spiral' : 'theme');
    });
  })();
} catch (e) {}
