/* == 50-galaxy.js == 星系结构树：空间 → 年 → 月 → 周 → 日 → 组（按张数自动决定进不进层）
   职责：GAL / galCache / galaxyNode / galaxyRoot / galaxyLatest / galaxyParent / galaxyCrumb / galaxyDrill / galBins / galLabel / galaxyValidate
   依赖：01（world/state）02（world.years 结构）49（ORBIT.cOne 等几何常量）
   ========================================================================== */
/* 为什么要有这一层（1.13.0）
   49 只能画"一年 → 12 个月"，而用户要的是**无限星系**：根是空间、子星是年，
   年系里行星是月，月系里行星是周，周系里行星是天，天系里还有组。
   一张卡永远属于某一条链（空间/年/月/周/日/组），点进去就是换一个"恒星"。
   于是这条链必须是数据，不是布局 —— 布局（49）只负责把"当前节点的子节点"摆成盘。

   两个刻意的规则（别改错，改了就是几千张卡糊成一屏）：
   1) **日历层永远存在**：空间→年、年→月 一定分箱，哪怕总共只有 3 张卡。
      "一个年只有两个月"也要看得见两个月 —— 这是日历盘的心智模型。
      只有**月→周、周→日、日→组** 才看张数：`n ≤ C_NODE(24)` 就到此为止，直接挂卡。
      所以"3 月只有 6 张"点进去就是 6 张卡，没有周这一层。
   2) **一档分箱太碎就换一档**：一个 31 天的月按日分成 31 个行星，标签全糊在一起；
      所以先试粗的那一档（周），只有当周也分不动（每箱还 > 24）才继续往细走。

   键：`g` = 空间根、`g/2026` = 年、`g/2026/03` = 月、`g/2026/03/w2` = 月内第 2 周、
   `g/2026/03/w2/d14` = 那一周的第 14 日、`g/2026/03/w2/d14/g2` = 那天的第 2 组。
   键就是面包屑，也是"我在第几层"的唯一真源。 */
const GAL = {
  C_ONE: 16,        // 一层球壳放得下的卡（49 的 orbitShellNeed 也用这个数算多壳）
  C_NODE: 24,       // 一个节点直接挂卡的上限；超过就得往下钻
  C_RING: 16,       // 一圈行星的上限（再多标签就撞了）
  C_GROUP: 24,      // 组这一档每箱的卡数
  maxDepth: 5
};
const GAL_KIND_NAME = { space: '空间', year: '年', month: '月', week: '周', day: '日', hour: '时', group: '组' };
/* 每一档"下一个更细的档"；日往下只有时间，没有时间就按顺序均分 */
const GAL_NEXT = { space: ['year'], year: ['month'], month: ['week'], week: ['day'], day: ['hour', 'group'], hour: [], group: [] };

const galCache = { rev: -1, map: null };
const GAL_MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function galCacheEnsure() {
  if (galCache.rev !== worldRev || !galCache.map) { galCache.rev = worldRev; galCache.map = new Map(); }
  return galCache.map;
}

/* 'g/2026/03/w2/d14' → ['g','2026','03','w2','d14'] */
function galSegs(key) { return String(key || 'g').split('/').filter(Boolean); }
function galKindOf(key) {
  const n = galSegs(key).length;
  return ['space', 'year', 'month', 'week', 'day', 'group'][Math.min(5, n - 1)] || 'space';
}

/* 日期拆解：en.date 是 '2026.03.02'（02-store 拼的点分格式），也认短横线 */
function galDateOf(en) {
  const m = /^(\d{4})[-.](\d{1,2})[-.](\d{1,2})/.exec(String((en && en.date) || ''));
  if (!m) return null;
  return { y: +m[1], m: +m[2], d: +m[3] };
}
/* 有没有"点"（时分）。现在表单只存日期，所以多数条目没有 —— 那时日这一档用"组" */
function galHourOf(en) {
  const t = (en && (en.time || en.hh)) || '';
  const m = /^(\d{1,2})[:：]/.exec(String(t));
  return m ? clamp(+m[1], 0, 23) : null;
}

/* 周一为首的第几周（0 起）。跨月的周会切在月边，标签写成"3/1–3/7"就一眼看懂 */
function galWeekOf(y, m, d) {
  const mon0 = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  return Math.floor((mon0 + d - 1) / 7);
}
function galWeekRange(y, m, w) {
  const mon0 = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const a = 1 + w * 7 - mon0, b = a + 6;
  const last = GAL_MONTH_DAYS[m - 1] + ((m === 2 && (y % 4 === 0 && y % 100 !== 0 || y % 400 === 0)) ? 1 : 0);
  return [Math.max(1, a), Math.min(last, b)];
}
function galDOW(y, m, d) { return '日一二三四五六'[new Date(y, m - 1, d).getDay()]; }

function galEntriesOfYear(y) {
  const yr = (world.years || []).find(x => x.y === y);
  if (!yr) return [];
  const out = [];
  (yr.months || []).forEach(mo => { (mo.entries || []).forEach(en => out.push(en)); });
  return out;
}
function galEntriesOfMonth(y, m) {
  const yr = (world.years || []).find(x => x.y === y);
  const mo = yr && (yr.months || []).find(x => x.m === m);
  return mo ? (mo.entries || []).slice() : [];
}

/* 把一批条目按某一档分箱（只在"要不要往下钻"和建子节点时用） */
function galBins(entries, kind, ctx) {
  const map = new Map(), out = [];
  entries.forEach((en, i) => {
    const dt = galDateOf(en) || ctx || { y: 0, m: 0, d: 0 };
    let k = null, label = '', sub = '';
    if (kind === 'year') { k = dt.y; label = dt.y + ' 年'; }
    else if (kind === 'month') { k = dt.y * 100 + dt.m; label = dt.m + ' 月'; }
    else if (kind === 'week') {
      const w = galWeekOf(dt.y, dt.m, dt.d);
      k = dt.y * 10000 + dt.m * 100 + w;
      const rg = galWeekRange(dt.y, dt.m, w);
      label = '第 ' + (w + 1) + ' 周'; sub = dt.m + '/' + rg[0] + '–' + dt.m + '/' + rg[1];
    } else if (kind === 'day') {
      k = dt.y * 10000 + dt.m * 100 + dt.d;
      label = dt.m + '/' + dt.d; sub = '周' + galDOW(dt.y, dt.m, dt.d);
    } else if (kind === 'hour') {
      const h = galHourOf(en);
      if (h == null) return;
      k = dt.y * 10000 + dt.m * 100 + dt.d + h / 100;
      label = h + ' 时';
    } else if (kind === 'group') {
      const per = Math.max(1, Math.ceil(entries.length / Math.ceil(entries.length / GAL.C_GROUP)));
      k = Math.floor(i / per);
      label = '第 ' + (k + 1) + ' 组';
    }
    if (k == null) return;
    let b = map.get(k);
    if (!b) { b = { k, label, sub, entries: [], n: 0, first: dt }; map.set(k, b); out.push(b); }
    b.entries.push(en); b.n++;
  });
  out.sort((a, b) => (a.k > b.k ? 1 : a.k < b.k ? -1 : 0));
  return out;
}

/* 这一档分得动吗：行星数不能超过一圈、每箱也不能还得再钻 */
function galFits(bins) {
  if (!bins.length || bins.length > GAL.C_RING) return false;
  const mx = bins.reduce((s, b) => Math.max(s, b.n), 0);
  return mx <= GAL.C_NODE;
}

/* 当前节点该往下钻到哪一档；null = 到底了（直接挂卡） */
function galaxyDrill(kind, entries, ctx) {
  const n = entries.length;
  const next = GAL_NEXT[kind] || [];
  if (!next.length) return null;
  /* 日历层永远分（见文件头规则 1）：年/月不按张数偷懒 */
  if (kind === 'space' || kind === 'year') {
    for (const k of next) { const bins = galBins(entries, k, ctx); if (bins.length >= 1) return k; }
    return null;
  }
  if (n <= GAL.C_NODE) return null;
  for (const k of next) {
    const bins = galBins(entries, k, ctx);
    if (!bins.length) continue;
    if (galFits(bins)) return k;
  }
  /* 都不合适（比如一天 300 张又没时间）：退到最细的那一档，靠"组"兜底 */
  return next[next.length - 1];
}

/* 造一个节点：entries 是这个节点**全子树**的条目（子节点只是再切一遍同一批） */
function galMakeNode(key) {
  const segs = galSegs(key);
  const kind = galKindOf(key);
  const y = segs[1] ? +segs[1] : null;
  const m = /^m(\d+)$/.test(segs[2] || '') ? +segs[2].slice(1) : null;
  const w = segs[3] && /^w(\d+)$/.test(segs[3]) ? +segs[3].slice(1) : null;
  const d = segs[4] && /^d(\d+)$/.test(segs[4]) ? +segs[4].slice(1) : null;
  let entries = [], label = '', sub = '';
  if (kind === 'space') {
    const ys = (world.years || []).slice().sort((a, b) => a.y - b.y);
    ys.forEach(yr => galEntriesOfYear(yr.y).forEach(en => entries.push(en)));
    label = (typeof spaceActiveName === 'function' ? spaceActiveName() : '记忆空间');
    sub = (world.years || []).length + ' 年';
  } else if (kind === 'year') {
    entries = galEntriesOfYear(y);
    label = y + ' 年'; sub = (world.years || []).find(x => x.y === y) ? '' : '空';
  } else if (kind === 'month') {
    entries = galEntriesOfMonth(y, m);
    label = m + ' 月';
  } else if (kind === 'week') {
    const mo = galEntriesOfMonth(y, m);
    entries = mo.filter(en => { const dt = galDateOf(en); return dt && galWeekOf(dt.y, dt.m, dt.d) === w; });
    const rg = galWeekRange(y, m, w);
    label = '第 ' + (w + 1) + ' 周'; sub = m + '/' + rg[0] + '–' + m + '/' + rg[1];
  } else if (kind === 'day') {
    const mo = galEntriesOfMonth(y, m);
    entries = mo.filter(en => { const dt = galDateOf(en); return dt && dt.d === d; });
    label = m + '/' + d; sub = '周' + galDOW(y, m, d);
  } else if (kind === 'group') {
    const dayKey = segs.slice(0, 5).join('/');
    const dayNode = galaxyNode(dayKey);
    const gi = +(segs[5] || 'g0').slice(1) || 0;
    const per = Math.max(1, Math.ceil(dayNode.entries.length / Math.ceil(dayNode.entries.length / GAL.C_GROUP)));
    entries = dayNode.entries.slice(gi * per, (gi + 1) * per);
    label = '第 ' + (gi + 1) + ' 组';
  }
  const nd = {
    key, kind, label, sub, y, m, w, d, n: entries.length, entries,
    kids: [], parent: kind === 'space' ? null : (segs.length > 2 ? segs.slice(0, -1).join('/') : 'g'),
    depth: Math.max(0, segs.length - 1)
  };
  const drill = galaxyDrill(kind, entries, kind === 'month' ? { y, m, d: 1 } : null);
  if (drill) {
    const bins = galBins(entries, drill, kind === 'month' ? { y, m, d: 1 } : null);
    /* 子节点先做成"轻桩"：带 entries（渲染和间距都要用）、但不预先往下钻，
       点进去时 galaxyNode(key) 会把它换成完整节点（stub 标记见 galaxyNode） */
    const map = galCacheEnsure();
    nd.kids = bins.map(b => {
      const kk = galBinKey(key, kind, drill, b, y, m);
      if (!kk) return null;
      const st = {
        key: kk, kind: drill, label: b.label, sub: b.sub, n: b.n,
        m: b.first.m, y: b.first.y, d: b.first.d, entries: b.entries,
        kids: [], parent: key, stub: true, depth: nd.depth + 1
      };
      if (!map.has(kk)) map.set(kk, st);
      return st;
    }).filter(Boolean);
    nd.kids.forEach(k => { k.parent = key; });
    /* 只有一颗子星、而它自己也已经装得下（≤ C_NODE）—— 那就别多这一层，
       直接在当前层挂卡（用户要的"少的直接看卡"）。
       但若那颗子星自己还装不下（比如一个月 40 张全挤在同一天），这一层必须留着，
       否则那些卡就全糊在月这一层（挤成一团的老毛病）。 */
    if (nd.kids.length === 1 && nd.kids[0].n <= GAL.C_NODE && kind !== 'space' && kind !== 'year') nd.kids = [];
  }
  return nd;
}

/* 分箱 → 子节点键。日历层用可读的 m03 / w2 / d14 / g1，组用序号 */
function galBinKey(key, kind, drill, b, y, m) {
  if (drill === 'year') return 'g/' + b.k;
  if (drill === 'month') return 'g/' + y + '/m' + (b.k % 100);
  if (drill === 'week') return key + '/w' + (b.k % 100);
  if (drill === 'day') return key + '/d' + (b.k % 100);
  if (drill === 'group') return key + '/g' + b.k;
  return null;
}

function galaxyRoot() { return galaxyNode('g'); }
function galaxyNode(key) {
  if (!key) return galaxyRoot();
  const map = galCacheEnsure();
  const hit = map.get(key);
  if (hit && !hit.stub) return hit;
  const nd = galMakeNode(key);
  /* 键里的"年"已经不在 world 里（换了空间 / 删光了）：同样退到最新一年 */
  if (nd.kind === 'year' && !(world.years || []).some(y => y.y === nd.y)) {
    const latest = galaxyLatest();
    if (latest && latest.key !== key) { map.set(key, latest); return latest; }
  }
  /* 键里的年月已经不在 world 里（换了空间 / 删光了）：退到最新一年，
     不然用户会停在一个"什么也没有"的空星系里，还以为是坏了 */
  if (!nd.n && !nd.kids.length && nd.kind !== 'space' && nd.kind !== 'year') {
    const latest = galaxyLatest();
    if (latest && latest.key !== key) { map.set(key, latest); return latest; }
  }
  map.set(key, nd);
  return nd;
}
function galaxyLatest() {
  const ys = (world.years || []).slice().sort((a, b) => a.y - b.y);
  if (!ys.length) return galaxyRoot();
  return galaxyNode('g/' + ys[ys.length - 1].y);
}
function galaxyParent(key) {
  const segs = galSegs(key);
  if (segs.length <= 1) return null;
  return galaxyNode(segs.slice(0, -1).join('/'));
}
/* 面包屑：从空间到当前层，每段都带可点的键 */
function galaxyCrumb(key) {
  const segs = galSegs(key || 'g'), out = [];
  for (let i = 1; i <= segs.length; i++) {
    const k = segs.slice(0, i).join('/');
    const nd = galaxyNode(k);
    out.push({ key: k, kind: galKindOf(k), label: nd ? nd.label : k });
  }
  return out;
}
/* 同级前后换一个（[ ] 用）：只在当前节点的兄弟之间走，不改变深度 */
function galaxySiblings(key) {
  const p = galaxyParent(key);
  return p ? p.kids : [];
}
function galaxyValidate(key) {
  if (!key) return null;
  const nd = galaxyNode(key);
  return nd && nd.key === key ? key : (nd ? nd.key : null);
}
