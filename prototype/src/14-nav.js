/* == 14-nav.js == 聚焦导航 / 场景切换 / 打开条目 / 视图切换（原 app.js:2487-2693）
   职责：focusYear|Quarter|Month|Station / depthStep / frameAxis / setScene / toggleScene / walkStep / toggleLeftRotate / openEntry / goBack / setView
   依赖：13（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 10.5 纵深视图的导航 ----------------
   镜头沿轴站在某个月的前面：近端是这一站，深处是更早的月份。 */
function focusStation(mo, instant) {
  if (!mo) return;
  state.level = 'axis';
  state.month = mo;
  state.year = mo.y;
  state.entry = null;
  hideDetail();
  cam.wantT = { x: 0, y: 0, z: mo.stationZ + 40 };
  cam.wantYaw = 0;              // 正对 -z：往里看
  cam.wantPitch = 0.06;
  cam.wantDist = depthFitDist(mo);      // 自动装进视口
  if (instant) snapCam();
  renderCrumb(); markTimeline();
}

/* 沿中轴推进：↑ / W = 往里走一站（更早），↓ / S = 往外退一站。
   只在纵深视图里生效（螺旋里走的是胶片格，见 walkStep）。
   镜头目标 z 被夹在「最新一站偏外」到「最老一站偏里」之间；走到头再按就原地停住，返回 false。 */
function depthStep(dir) {
  if (state.scene !== 'depth') return false;
  const G = LAYOUT.depth.stationGap;

  const head = world.axis && world.axis.head ? world.axis.head : world.stations[0];
  const tail = world.axis && world.axis.tail ? world.axis.tail : world.stations[world.stations.length - 1];
  if (!head || !tail) return false;
  const lo = tail.stationZ - 40, hi = head.stationZ + 40;
  const z0 = cam.wantT.z;
  const z1 = clamp(z0 - dir * G, lo, hi);
  if (Math.abs(z1 - z0) < 1e-6) return false;
  cam.wantT.z = z1;
  cam.wantT.x = 0;
  cam.wantT.y = 0;
  cam.wantYaw = 0;
  if (cam.wantDist < LAYOUT.depth.camMin) cam.wantDist = depthFitDist(state.month);
  syncDepthMonth();
  lastInput = performance.now();
  const mo = state.month;
  toast((mo ? (mo.y + '年' + mo.m + '月 · ') : '') + '沿轴' + (dir > 0 ? '往里（更早）' : '往外（更近）'));
  return true;
}

function frameAxis() {
  const head = world.stations[0];
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  cam.wantT = { x: 0, y: 0, z: (head ? head.stationZ : 0) - 900 };
  cam.wantYaw = 0;
  cam.wantPitch = 0.10;
  cam.wantDist = 1680;
  renderCrumb(); markTimeline();
}

/* 沿轴走的时候，面包屑跟着最近的站点换 —— 不用点也能知道走到哪年了 */
function syncDepthMonth() {
  let best = null, bd = 1e9;
  for (const mo of world.stations) {
    const d = Math.abs(mo.stationZ - cam.wantT.z);
    if (d < bd) { bd = d; best = mo; }
  }
  if (best && best !== state.month) {
    state.month = best;
    state.year = best.y;
    state.level = 'axis';
    state.entry = null;
    hideDetail();
    renderCrumb(); markTimeline();
  }
  return best;
}

function setScene(s, quiet) {
  const OK = { spiral: 1, depth: 1, graph: 1, geo: 1, theme: 1, sphere: 1, orbit: 1 };   // 七种空间形态：螺旋 / 纵深 / 网络 / 地点轴 / 主题轨道 / 记忆球体 / 行星轨道
  if (!OK[s]) s = 'spiral';
  if (state.scene === s) { syncSceneButtons(); return state.scene; }
  state.scene = s;
  state.sceneAt = performance.now();      // 碎片从这里开始"炸开"
  state.entry = null;
  hideDetail();
  syncSceneButtons();
  try { localStorage.setItem('mem.scene', s); } catch (e) {}

  if (s === 'depth') {
    const mo = state.month || world.stations[0];
    focusStation(mo);
    if (!quiet) toast('纵深碎片 · 沿中轴往里走，越深越早');
  } else if (s === 'geo') {
    if (typeof geoFrame === 'function') geoFrame();
    if (!quiet) toast('地点轴 · 带 GPS 的照片按地点聚成站，连成走过的路线（V 回螺旋）');
  } else if (s === 'theme') {
    if (typeof themeFrame === 'function') themeFrame();
    if (!quiet) toast('主题轨道 · 一个标签一条轨，卡片按时间挂在轨道上（V 转回螺旋）');
  } else if (s === 'sphere') {
    if (typeof sphereFrame === 'function') sphereFrame();
    if (!quiet) toast('记忆球体 · 全部记忆贴在球壳上，拖拽旋转、滚轮推进（Q 回螺旋）');
  } else if (s === 'orbit') {
    /* 行星轨道：一年一个太阳系，镜头退到盘外上方看整年（4 键直接跳过来） */
    if (typeof orbitFrame === 'function') orbitFrame();
    if (!quiet) toast('行星轨道 · 恒星是年份，行星是月份，卫星是卡片；点太阳换一年（[ ] 换年，V 转回螺旋）');
  } else if (s === 'graph') {
    /* 网络视图自己算布局与镜头，这里只把顶栏按钮点亮 */
    if (typeof graphSyncBtn === 'function') graphSyncBtn();
    if (!quiet) toast('网络视图 · 年 / 季 / 月 连成一张脑图（B 或 V 返回）');
  } else {
    if (state.month) focusMonth(state.month);
    else frameAll();
    if (!quiet) toast('螺旋记忆 · 按年 / 季 / 月盘旋成一圈');
  }
  return state.scene;
}

/* 左上角两段式按钮跟着 state.scene 走：aria-pressed 也一起同步，读屏和测试都看得到 */
function syncSceneButtons() {
  /* 地点轴也算「纵深类」：左上角那枚按钮点亮纵深，别让两个都不亮 */
  const on = state.scene === 'graph' ? 'graph'
    : (state.scene === 'sphere' || state.scene === 'orbit') ? state.scene
    : (state.scene === 'depth' || state.scene === 'geo' || state.scene === 'theme') ? 'depth' : 'spiral';
  document.querySelectorAll('#scene-switch button').forEach(b => {
    const hit = b.dataset.scene === on;
    b.classList.toggle('on', hit);
    if (b.setAttribute) b.setAttribute('aria-pressed', hit ? 'true' : 'false');
  });
  /* 纵深视图里没有"回廊 / 堆叠 / 散落"这回事：把这一排按钮收起来，别让人点了没反应 */
  /* 「⚙ 纵深参数」只在纵深视图里出现：螺旋视图里没有这团碎片可调 */
  const dcfg = $('depthcfg');
  if (dcfg) {
    const hide = state.scene !== 'depth';
    if (dcfg.style) dcfg.style.display = hide ? 'none' : '';
    if (dcfg.setAttribute) dcfg.setAttribute('aria-hidden', hide ? 'true' : 'false');
    if (hide && $('dpane') && $('dpane').classList && $('dpane').classList.contains('on')) depthPaneToggle(false);
  }
  /* 「⚙ 球体参数」只在球体视图里出现：别的视图里没有球面可调 */
  const scfg = $('spherecfg');
  if (scfg) {
    const hide2 = state.scene !== 'sphere';
    if (scfg.style) scfg.style.display = hide2 ? 'none' : '';
    if (scfg.setAttribute) scfg.setAttribute('aria-hidden', hide2 ? 'true' : 'false');
    if (hide2 && $('spane') && $('spane').classList && $('spane').classList.contains('on')) spherePaneToggle(false);
  }
  /* 切到纵深、并且已经站在某个月上时，顺手把整团装进视口 */
  if (state.scene === 'depth' && state.month && cam.wantDist < LAYOUT.depth.camMin) cam.wantDist = depthFitDist(state.month);
  const modes = $('modes');
  if (modes) {
    const hidden = state.scene !== 'spiral';   // 「回廊 / 堆叠 / 散落」只在螺旋视图里有意义
    if (modes.style) { modes.style.display = hidden ? 'none' : ''; modes.style.pointerEvents = hidden ? 'none' : ''; }
    if (modes.setAttribute) modes.setAttribute('aria-hidden', hidden ? 'true' : 'false');
  }
  if (typeof graphSyncBtn === 'function') graphSyncBtn();
  if (typeof todaySyncBtn === 'function') todaySyncBtn();
  return on;
}

function toggleScene() {
  /* 地点轴在这个环里也占一格，V 键才转得回来 */
  if (state.scene === 'depth') return setScene('geo');
  if (state.scene === 'geo') return setScene('theme');
  if (state.scene === 'theme') return setScene('sphere');
  if (state.scene === 'sphere') return setScene('orbit');
  if (state.scene === 'orbit') return setScene('spiral');
  return setScene('depth');
}

/* 回廊：沿胶片前进/后退一格（镜头真的往前走一格，像在走廊里迈步） */
function walkStep(dir) {
  const mo = state.month;
  // 纵深里"走" = 镜头沿中轴挪一站；聚焦 / 面包屑不跟着跳（那个留给 focusStation），导航轴本身不限制范围
  if (state.scene === 'depth') return depthStep(dir);   // 到头了就走不动，别掉进回廊分支
  if (!mo || state.view !== 'corridor' || !mo.entries.length) return false;
  const C = LAYOUT.corridor, v = mo.v, P = mo.pos;
  const n = mo.entries.length;
  const cols = corridorCols(n), rows = corridorRows(n, cols);
  const half = (rows - 1) / 2;
  const cur = (cam.wantT.x - P.x) * v.x + (cam.wantT.z - P.z) * v.z;
  const next = clamp(cur + dir * C.pitch, -(half + 1) * C.pitch, (half + 1) * C.pitch);
  cam.wantT.x = P.x + v.x * next;
  cam.wantT.z = P.z + v.z * next;
  cam.wantT.y = P.y + C.yLift - 8;
  state.walkAt = clamp(Math.round(next / C.pitch + (rows - 1) / 2) + 1, 1, rows);
  // walkAt 是排号：一排 = cols 张卡，toast 里给出这一排的实际格号区间
  const i0 = (state.walkAt - 1) * cols, i1 = Math.min(n, state.walkAt * cols);
  const wk = weeksOfMonth(mo).find(w => !(i1 - 1 < w.i0 || i0 > w.i1));
  toast(`第 ${state.walkAt} / ${rows} 排 · 第 ${i0 + 1}–${i1} 格` + (wk ? ` · 第 ${wk.no} 周` : ''));
  lastInput = performance.now();
  return true;
}

/* 左/右键合并：把"右键长按旋转"搬到左键长按（部分浏览器右键会抢手势，触控板也没有右键） */
function toggleLeftRotate(force, quiet) {
  state.leftRotate = typeof force === 'boolean' ? force : !state.leftRotate;
  const btn = $('rotbtn');
  if (btn) {
    btn.classList.toggle('on', state.leftRotate);
    btn.setAttribute('aria-pressed', String(state.leftRotate));
    btn.textContent = state.leftRotate ? '左键旋转 开' : '左键旋转 关';
  }
  try { localStorage.setItem('mem.leftRotate', state.leftRotate ? '1' : '0'); } catch (e) {}
  if (!quiet) {
    toast(state.leftRotate
      ? '左键长按 = 旋转 · Shift+左键 / 中键 = 平移'
      : '左键长按 = 平移 · 右键长按 = 旋转');
  }
  return state.leftRotate;
}

function openEntry(en) {
  state.entry = en;
  state.level = 'entry';
  if (en.month !== state.month) {
    state.month = en.month;
    state.year = en.month.y;
    if (state.scene === 'depth') focusStation(en.month);
    /* 球体里打开一张卡不切回螺旋：镜头只靠到那一簇上，球还在 */
    else if (state.scene === 'sphere' && typeof sphereFocusMonth === 'function') sphereFocusMonth(en.month);
    else focusMonth(en.month);
    state.entry = en;
  }
  showDetail(en);
  renderCrumb(); markTimeline();
}

function goBack() {
  if (state.entry) {
    state.entry = null; state.level = 'month'; hideDetail(); renderCrumb();
    return;
  }
  if (state.month) {
    if (state.scene === 'depth') { frameAxis(); return; }
    focusYear(world.years.find(y => y.y === state.month.y));
    return;
  }
  frameAll();
}

function setView(v) {
  if (state.view === v) return;
  state.view = v;
  document.querySelectorAll('#modes button').forEach(b => {
    b.classList.toggle('on', b.dataset.mode === v);
  });
  if (state.month) focusMonth(state.month);
  toast(v === 'corridor' ? '回廊 · 胶片格，一格一格往里走'
    : v === 'pile' ? '堆叠 · 聚集成一叠'
    : '散落 · 凌乱相叠，纵深里翻找');
}
