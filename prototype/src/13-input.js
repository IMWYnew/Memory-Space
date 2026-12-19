/* == 13-input.js == 指针/键盘/滚轮 + 命中测试 + 相机更新（原 app.js:2196-2486）
   职责：update / pickAt / wheelStep / snapCam / frameAll
   依赖：12（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 8. 相机更新 ---------------- */
let lastInput = performance.now();
let dragging = null;
let pressHit = null;

function update(dt) {
  const k = 1 - Math.exp(-dt * 9);
  cam.yaw += shortAngle(cam.wantYaw - cam.yaw) * k;
  cam.pitch = lerp(cam.pitch, cam.wantPitch, k);
  cam.dist = lerp(cam.dist, cam.wantDist, k);
  cam.t.x = lerp(cam.t.x, cam.wantT.x, k);
  cam.t.y = lerp(cam.t.y, cam.wantT.y, k);
  cam.t.z = lerp(cam.t.z, cam.wantT.z, k);

  // 静置自动漫游（纵深视图里镜头沿轴走，不再自己转）
  if (!dragging && state.scene === 'spiral' && performance.now() - lastInput > 7000) {
    cam.wantYaw += dt * 0.022;
  }
  replayTick(dt);
  camSanitize();     // 每帧一道闸：NaN 漏进来会让画面永久空白且拖动无反应（08-camera.js）
  updateBasis();
}

/* ---------------- 9. 交互 ---------------- */
const pointer = { x: 0, y: 0 };

function pickAt(x, y) {
  let best = null;
  let bestScore = 1e9;
  const rank = { image: 0, entry: 1, week: 1, month: 2, station: 2, quarter: 3, year: 4 };
  for (let idx = 0; idx < hits.length; idx++) {
    const h = hits[idx];
    const d = Math.hypot(x - h.x, y - h.y);
    const rr2 = Math.max(13, h.r * 1.3);
    if (d > rr2) continue;
    // 越晚画上去的越在上一层：同距离时优先它（堆叠置顶靠这条命中）
    const score = d / rr2 + rank[h.kind] * 0.004 - idx * 1e-5;
    if (score < bestScore) { bestScore = score; best = h; }
  }
  return best;
}

cv.addEventListener('contextmenu', e => e.preventDefault());

cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId);
  lastInput = performance.now();
  // 0 左键 · 1 中键 · 2 右键
  let orbit;
  if (e.button === 2) orbit = true;                                  // 右键长按 = 旋转
  else if (e.button === 1) orbit = false;                            // 中键 = 平移
  else if (e.button === 0) orbit = state.leftRotate && !e.shiftKey;   // 合并模式：左键旋转，Shift+左键 平移
  else return;
  dragging = orbit
    ? { mode: 'orbit', x: e.clientX, y: e.clientY, moved: 0 }
    : { mode: 'pan', x: e.clientX, y: e.clientY, moved: 0, sx: e.clientX, sy: e.clientY };
  /* 记下按下那一击落在什么上面：松手算不算"点击"要看它 */
  pressHit = pickAt(e.clientX, e.clientY);
  cv.classList.add('grabbing');
});

cv.addEventListener('pointermove', e => {
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  if (dragging) {
    const dx = e.clientX - dragging.x;
    const dy = e.clientY - dragging.y;
    dragging.moved += Math.abs(dx) + Math.abs(dy);
    if (dragging.mode === 'pan') {
      const wpp = cam.dist / cam.focal;  // 每像素多少世界单位
      cam.wantT.x += (-cam.right.x * dx + cam.up.x * dy) * wpp;
      cam.wantT.y += (-cam.right.y * dx + cam.up.y * dy) * wpp;
      cam.wantT.z += (-cam.right.z * dx + cam.up.z * dy) * wpp;
    } else {
      cam.wantYaw -= dx * 0.005;
      cam.wantPitch = clamp(cam.wantPitch + dy * 0.004, -1.15, 1.35);
    }
    dragging.x = e.clientX;
    dragging.y = e.clientY;
    lastInput = performance.now();
    /* 拖视角时清掉悬停：指针下是什么随时会变，不能挂着上一张卡的高亮 */
    if (state.hover) { state.hover = null; cv.classList.remove('pointing'); }
    return;
  }
  // 悬停检测
  const h = pickAt(e.clientX, e.clientY);
  if (h) {
    state.hover = { kind: h.kind, ref: h.ref };
    cv.classList.add('pointing');
  } else {
    state.hover = null;
    cv.classList.remove('pointing');
  }
});

cv.addEventListener('pointerup', e => {
  if (!dragging) return;
  const moved = dragging.moved;
  const hit = pressHit;
  dragging = null;
  pressHit = null;
  cv.classList.remove('grabbing');
  /* 只有"按下和松手落在同一个东西上"才算点击。以前这里直接用松手坐标重新命中，
     于是在空地上按住左键拖视角、松手时恰好有卡片滑到指针底下，就会被当成点击打开
     —— 这就是"选中框乱跳"的根因 */
  if (moved < 7 && hit) {
    const h = pickAt(e.clientX, e.clientY);
    if (h && h.kind === hit.kind && h.ref === hit.ref) {
      /* 星系：行星 = 进去、恒星 = 退一层、面包屑 = 跳到任意一级 */
      if (state.scene === 'orbit' && /^galaxy/.test(h.kind)) { if (typeof orbitPick === 'function') orbitPick(h); return; }
      if (h.kind === 'month') { if (state.scene === 'graph' && typeof graphToMonth === 'function') graphToMonth(h.ref); else focusMonth(h.ref); }
      else if (h.kind === 'station') focusStation(h.ref);
      else if (h.kind === 'geostation' && typeof geoFocus === 'function') geoFocus(h.ref);
      else if (h.kind === 'railtrack' && typeof themeFocus === 'function') themeFocus(h.ref);
      else if (h.kind === 'quarter') focusQuarter(h.ref);
      else if (h.kind === 'year') { if (state.scene === 'graph' && typeof graphToYear === 'function') graphToYear(h.ref); else focusYear(h.ref); }
      else if (h.kind === 'entry') {
        if (state.multi.on) multiToggle(h.ref);
        else if (linkMode.on && typeof brainLinkPick === 'function') brainLinkPick(h.ref);
        else openEntry(h.ref);
      } else if (h.kind === 'week') jumpWeek(h.ref, h.week);
      else if (h.kind === 'image') openViewer(h.ref);
      return;
    }
  }
  /* 松手后把悬停对齐到指针真正所在的地方 */
  const h2 = pickAt(e.clientX, e.clientY);
  state.hover = h2 ? { kind: h2.kind, ref: h2.ref } : null;
  cv.classList.toggle('pointing', !!h2);
});

/* 滚轮统一成"往前滚 = 拉近"：螺旋里缩镜头距离，纵深里沿轴往深处走（越深越早） */
function wheelStep(deltaY, shiftKey) {
  lastInput = performance.now();
  /* 地点轴：往前滚 = 沿路线走向下一站（跟纵深一个手感），Shift 只拉远拉近 */
  if (state.scene === 'sphere' && typeof sphereWheel === 'function') return sphereWheel(deltaY, shiftKey);
  if (state.scene === 'orbit' && typeof orbitWheel === 'function') return orbitWheel(deltaY, shiftKey);
  if (state.scene === 'theme' && typeof themeWheel === 'function') return themeWheel(deltaY, shiftKey);
  if (state.scene === 'geo' && typeof geoWheel === 'function') return geoWheel(deltaY, shiftKey);
  if (state.scene === 'depth') {
    const D = LAYOUT.depth;
    if (shiftKey) {                       // Shift+滚轮：只拉远拉近，不推进
      cam.wantDist = clamp(cam.wantDist * Math.exp(deltaY * 0.0012), D.camMin, D.camMax);
      return 'dist';
    }
    const head = world.axis.head || world.stations[0];
    const tail = world.axis.tail || world.stations[world.stations.length - 1];
    if (!head || !tail) return 'none';
    const want = cam.wantT.z + deltaY * 0.55;   // deltaY<0 = 往前滚 = 往 -z 走 = 深入 = 拉近
    const lo = tail.stationZ - 900, hi = head.stationZ + 700;
    const next = clamp(want, lo, hi);
    if (Math.abs(next - cam.wantT.z) < 1e-9) return 'edge';   // 到头了
    cam.wantT.z = next;
    syncDepthMonth();
    return 'axis';
  }
  cam.wantDist = clamp(cam.wantDist * Math.exp(deltaY * 0.0012), 80, 4600);
  return 'dist';
}

cv.addEventListener('wheel', e => {
  e.preventDefault();
  if (state.scene === 'graph') return;      // 网络视图的缩放由 39-graph.js 自己接管
  wheelStep(e.deltaY, e.shiftKey);
}, { passive: false });

window.addEventListener('keydown', e => {
  // 正在输入框里打字：除了 Esc，其它键都不该被快捷键抢走
  const tgt = e.target;
  const typing = !!(tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable));
  if (e.key === 'Escape') {
    if (typeof brainLinkCancel === 'function' && brainLinkCancel()) { toast('已退出连线模式'); return; }
    if (closeViewer()) return;
    if (closeComposer()) return;
    if (exitMulti()) return;
    /* 星系里 Esc = 退一层（无限下钻必须有退路，别让人困在第 4 层） */
    if (state.scene === 'orbit' && typeof orbitUp === 'function' && orbitUp()) return;
    if (typeof trashPanelOpen === 'function' && trashPanelOpen()) { trashPanelToggle(false); return; }   // 29 在本文件之后加载
    // 数据体检面板（45-audit 在本文件之后加载，typeof 守卫）
    if (typeof auditIsOpen === 'function' && auditIsOpen()) { auditClose(); return; }
    if (typing) { if (tgt.blur) tgt.blur(); return; }
    if (stopReplay(true)) { toast('回放结束'); return; }
    goBack(); return;
  }
  if (typing) return;
  /* 星系：[ / ] 在本层兄弟之间走；退到根（空间层）没有兄弟就换年 —— 别让它在根上变死键 */
  if (state.scene === 'orbit' && (e.key === '[' || e.key === ']')) {
    const dir = e.key === ']' ? 1 : -1;
    if (typeof orbitSiblingStep === 'function' && orbitSiblingStep(dir)) { e.preventDefault(); return; }
    if (typeof orbitYearStep === 'function' && orbitYearStep(dir)) { e.preventDefault(); return; }
  }
  if (e.key === 'F3') {   // 诊断角标：帧率 / 单帧绘制耗时 / 图片队列 / 缓存条数
    /* Shift+F3 是另一个开关：空转探针。它要求"这一段完全不画"才能量出 rAF 的真实节拍，
       代价是 24 帧不画 —— 120Hz 下每次冻结 200ms，周期 1.8 秒，看起来就是「固定间隔卡一下」。
       所以默认关，量完记得再按一次。 */
    if (e.shiftKey) {
      toast(diagProbeToggle() ? '\u7a7a\u8f6c\u63a2\u9488\uff1a\u5f00\uff08\u6bcf 1.8 \u79d2\u51bb\u7ed3\u4e00\u4e0b\uff0cShift+F3 \u5173\uff09' : '\u7a7a\u8f6c\u63a2\u9488\uff1a\u5173');
      e.preventDefault();
      return;
    }
    toast(diagToggle() ? '\u8bca\u65ad\u89d2\u6807\uff1a\u5f00\uff08F3 \u5173\uff09' : '\u8bca\u65ad\u89d2\u6807\uff1a\u5173');
    e.preventDefault();
    return;
  }
  /* F4：绘制降级阶梯。空转 143Hz 而实画 29Hz，说明 29ms 全在 Skia 栅格化里，
     而它在 JS 返回之后才发生、draw 计时看不见 —— 只能分别关掉三块钱比帧率。 */
  if (e.key === 'F4') {
    drawLite = (drawLite + 1) % DRAW_LITE_LABEL.length;
    applyLiteCtx();
    toast('绘制降级 ' + drawLite + '：' + DRAW_LITE_LABEL[drawLite] + '（F4 继续）');
    e.preventDefault();
    return;
  }
  // Shift+Delete：开关回收站（删掉的东西先放这里，不真删）
  if (e.shiftKey && (e.key === 'Delete' || e.key === 'Backspace')) {
    const on = trashPanelToggle();
    toast(on ? '记忆回收站：' + trashCount() + ' 条（可还原 / 彻底遗忘）' : '记忆回收站已收起');
    e.preventDefault();
    return;
  }
  // 查看模式里听的是音频：空格播放/暂停，←/→ 跳 5 秒，[ ] 换倍速
  if (viewer.open && viewer.en && viewer.en.audio && (e.key === ' ' || e.key === 'Spacebar')) {
    auViewToggle();
    e.preventDefault();
    return;
  }
  if (viewer.open && viewer.en && viewer.en.audio && (e.key === '[' || e.key === ']')) {
    vidCycleRate(e.key === ']' ? 1 : -1);
    auViewApplyRate();
    toast('播放速度 ' + vidRateLabel(vidRate()));
    e.preventDefault();
    return;
  }
  if (viewer.open && viewer.en && viewer.en.audio && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    auViewSeek(e.key === 'ArrowRight' ? 5 : -5);
    e.preventDefault();
    return;
  }
  // 查看模式里看的是视频：空格播放/暂停，[ ] 换倍速（不是翻页）
  if (viewer.open && viewer.en && viewer.en.video && (e.key === ' ' || e.key === 'Spacebar')) {
    vidViewToggle();
    e.preventDefault();
    return;
  }
  if (viewer.open && viewer.en && viewer.en.video && (e.key === '[' || e.key === ']')) {
    vidCycleRate(e.key === ']' ? 1 : -1);
    viewerRender();
    e.preventDefault();
    return;
  }
  // 查看模式里 ←/→（或 [ ]）翻这一条里的其它照片，不要跳去下一条内容
  if (viewer.open && ['ArrowRight', 'ArrowLeft', '[', ']'].indexOf(e.key) >= 0) {
    viewerNext((e.key === 'ArrowRight' || e.key === ']') ? 1 : -1);
    e.preventDefault();
    return;
  }
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    if (replay.on) { replayStep(e.key === 'ArrowRight' ? 1 : -1); e.preventDefault(); return; }
    if (state.entry && state.month) {
      const list = state.month.entries;
      let i = list.indexOf(state.entry);
      i = (i + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length;
      openEntry(list[i]);
    }
  }
  if (e.key === 'v' || e.key === 'V') { toggleScene(); e.preventDefault(); }
  if (e.key === 'z' || e.key === 'Z') {    // 主题轨道（tag 的 T 已被回放占用，中文拼音取 Z）
    if (typeof themeFrame !== 'function') return;
    setScene(state.scene === 'theme' ? 'spiral' : 'theme');
    e.preventDefault();
    return;
  }
  if (e.key === 'q' || e.key === 'Q') {    // 记忆球体（"球"取拼音 Q）
    setScene(state.scene === 'sphere' ? 'spiral' : 'sphere'); e.preventDefault(); return;
  }
  if (e.key === 'y' || e.key === 'Y') {    // 地点轴
    if (typeof geoFrame !== 'function') return;
    setScene(state.scene === 'geo' ? 'spiral' : 'geo');
    e.preventDefault();
  }
  if (e.key === 'n' || e.key === 'N') { openComposer(); e.preventDefault(); }
  if (e.key === '1' || e.key === '2' || e.key === '3') {
    if (state.scene === 'depth') toast('纵深视图里没有三种展开形态 · 按 V 回螺旋记忆');
    else setView(e.key === '1' ? 'corridor' : e.key === '2' ? 'pile' : 'scatter');
  }
  if (e.key === 'r' || e.key === 'R') { toggleLeftRotate(); e.preventDefault(); }
  // P 开关回放；回放中空格暂停、←/→ 上一条下一条
  if (e.key === 'p' || e.key === 'P') {
    if (replay.on) stopReplay(); else startReplay();
    e.preventDefault();
  }
  // T 换方向（流逝 / 倒流），M 换模式（逐条 / 穿越）
  if (e.key === 't' || e.key === 'T') { replaySetDir(-replay.dir); e.preventDefault(); }
  if (e.key === 'm' || e.key === 'M') { replaySetMode(replay.mode === 'cruise' ? 'step' : 'cruise'); e.preventDefault(); }
  if (e.key === '+' || e.key === '=') { replaySpeedCycle(1); e.preventDefault(); }
  if (e.key === '-' || e.key === '_') { replaySpeedCycle(-1); e.preventDefault(); }
  if (e.key === 'l' || e.key === 'L') { brainLinkToggleMode(); e.preventDefault(); }
  // I 批量导入（按拍摄时间归月）
  if (e.key === 'i' || e.key === 'I') { const q = $('quick-file'); if (q && q.click) q.click(); e.preventDefault(); }
  if (replay.on && e.key === ' ') { replayTogglePlay(); e.preventDefault(); return; }
  // 回廊里：↑/W 前进一格，↓/S 后退一格
  if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
    if (walkStep(1)) e.preventDefault();
  }
  if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
    if (walkStep(-1)) e.preventDefault();
  }
  // . , 按"周"跳：段头牌子点一下也行
  if (e.key === 'g' || e.key === 'G') { depthPaneToggle(); e.preventDefault(); }
  if (e.key === 'f' || e.key === 'F') {    // 球体参数（F = "flock"？不，就是它没被占）
    if (state.scene !== 'sphere') { toast('先按 Q 进记忆球体，再调球体参数'); } else { spherePaneToggle(); }
    e.preventDefault();
  }
  if (e.key === '>' || e.key === '.') { if (walkWeek(1)) e.preventDefault(); }
  if (e.key === '<' || e.key === ',') { if (walkWeek(-1)) e.preventDefault(); }
});

/* ---------------- 10. 导航 ---------------- */
function snapCam() {
  cam.yaw = cam.wantYaw;
  cam.pitch = cam.wantPitch;
  cam.dist = cam.wantDist;
  cam.t.x = cam.wantT.x; cam.t.y = cam.wantT.y; cam.t.z = cam.wantT.z;
  updateBasis();
}

function frameAll() {
  if (state.scene === 'depth') { frameAxis(); return; }
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  if (!world.months.length) {                 // 空空间：给个默认机位，别对空数组取 min/max
    cam.wantT = { x: 0, y: 0, z: 0 };
    cam.wantDist = 1310; cam.wantPitch = 0.12; cam.wantYaw = 1.0;
    renderCrumb(); markTimeline();
    return;
  }
  const ys = world.months.map(m => m.pos.y);
  const y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  cam.wantT = { x: 0, y: (y0 + y1) / 2 - 22, z: 0 };
  cam.wantDist = 1310;
  cam.wantPitch = 0.12;
  cam.wantYaw = 1.0;
  renderCrumb(); markTimeline();
}

function focusYear(yr) {
  /* 行星轨道：一年就是一个星系，换年 = 换盘（轨道半径按月份数重排） */
  if (state.scene === 'orbit' && typeof orbitFocusYear === 'function') return orbitFocusYear(yr);
  if (state.scene === 'depth') {
    // 纵深里选年 = 镜头退到那一年的中间站
    const mons = world.stations.filter(m => m.y === yr.y);
    const mid = mons[Math.floor(mons.length / 2)] || mons[0];
    state.level = 'year'; state.year = yr.y; state.month = null; state.entry = null;
    hideDetail();
    if (mid) {
      cam.wantT = { x: 0, y: 0, z: mid.stationZ + 40 };
      cam.wantYaw = 0;
      cam.wantPitch = 0.08;
      cam.wantDist = 1320;
    }
    renderCrumb(); markTimeline();
    return;
  }
  state.level = 'year'; state.year = yr.y; state.month = null; state.entry = null;
  hideDetail();
  cam.wantT = { x: 0, y: yr.pos.y, z: 0 };
  cam.wantDist = 720;
  cam.wantPitch = 0.10;
  cam.wantYaw = 1.0;
  renderCrumb(); markTimeline();
}

function focusQuarter(qt) {
  state.level = 'year'; state.year = qt.y; state.month = null; state.entry = null;
  hideDetail();
  const gm = qt.yi * 12 + (qt.q - 1) * 3 + 1.5;
  cam.wantT = { x: qt.pos.x * 0.45, y: qt.pos.y, z: qt.pos.z * 0.45 };
  cam.wantDist = 420;
  cam.wantPitch = 0.08;
  cam.wantYaw = Math.PI / 2 - qt.theta + 0.25;
  renderCrumb(); markTimeline();
}

function focusMonth(mo, instant) {
  /* 行星轨道：镜头推到那颗行星外侧，卫星卡片就在眼前 */
  if (state.scene === 'orbit' && typeof orbitFocusMonth === 'function') return orbitFocusMonth(mo, instant);
  state.level = 'month';
  state.month = mo;
  state.year = mo.y;
  state.entry = null;
  hideDetail();
  const P = mo.pos;
  if (state.view === 'corridor') {
    // 站在胶片起点、朝纵深看：两条轨道向灭点收拢，一格一格往里退
    const C = LAYOUT.corridor;
    const n = mo.entries.length;
    const cols = corridorCols(n), rows = corridorRows(n, cols);
    cam.wantT = { x: P.x, y: P.y + C.yLift - 8, z: P.z };
    cam.wantYaw = Math.PI - mo.theta;        // 视线沿 +v，正对胶片纵深
    cam.wantPitch = 0.055;
    // 多列之后整片卡片横向也变宽了：只按"排数算纵深"会有一半照片留在画面外，
    // corridorFitDist 把横向张角和纵深长度一起算，才能一进屋就看见全部。
    cam.wantDist = corridorFitDist(n);
    state.walkAt = Math.ceil(rows / 2);      // walkAt = 排号，不是格号
  } else {
    cam.wantT = { x: P.x + mo.u.x * 20, y: P.y, z: P.z + mo.u.z * 20 };
    cam.wantYaw = Math.PI / 2 - mo.theta;
    cam.wantPitch = state.view === 'pile' ? 0.12 : 0.06;
    cam.wantDist = state.view === 'pile' ? LAYOUT.pile.dist : LAYOUT.scatter.dist;
  }
  if (instant) snapCam();
  renderCrumb(); markTimeline();
}
