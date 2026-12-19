/* == 18-replay.js == 时间轴回放（流逝/倒流 × 逐条/穿越）（原 app.js:3451-3719）
   职责：replayList / replayPaint / replayGo / startReplay / stopReplay / replayCruiseInit|Tick / replaySetDir|Mode / replayStep / replayTick / entryZ
   依赖：17（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 11.9 时间轴回放 ----------------
   把所有内容按时间排成一条队，镜头一条条看过去：停在一条上时自动聚焦它所在的月，
   过一会儿自己往前走。这跟"手动逛"不冲突 —— 回放只是替你按下"下一条"。
   节奏用 update(dt) 累加，而不是 setInterval：暂停/变速不用清定时器，测试也好跑。 */
const replay = {
  on: false,
  list: [],        // 排好序的条目（按天，跨月跨年连续）
  i: 0,
  playing: true,
  dwell: 2600,     // 每条停留多少毫秒
  acc: 0,
  speed: 1,
  dir: 1,          // +1 = 时间流逝（旧→新）；-1 = 时间倒流（新→旧）
  mode: 'step',    // 'step' 逐条停留；'cruise' 穿越（恒定速度沿中轴走）
  fitDist: 0,      // 穿越整趟用的镜头距离（开局定死，跨月也不变，见 replayCruiseTick）
  z: 0,            // 穿越模式当前所在的轴位置
  zMin: 0,
  zMax: 0
};

/* 穿越速度：中轴上一站 260，这里 150px/s ≈ 一站 1.7 秒 */
const CRUISE_SPEED = 150;
/* 倍速档（面板 #rp-speed 与 + / - 键在这几档之间循环） */
const CRUISE_SPEEDS = [1, 2, 4, 8];

/* 一条记忆在纵深轴上的位置：月份站点 + 月内按日期在 ±半个带宽里排开，
   保证"越新的日期 z 越大"，穿越时是一条单调的线，不会来回跳。 */
function entryZ(en) {
  if (!en || !en.month) return 0;
  const list = en.month.entries || [];
  const n = list.length;
  const k = Math.max(0, list.indexOf(en));
  const band = (LAYOUT.depth.bandZ || 150) * 1.2;
  const t = n > 1 ? k / (n - 1) : 0.5;
  return en.month.stationZ + (t - 0.5) * band;
}

function replayList() {
  // world.entries 已经是全库条目；按 y/m/d/idx 排一次，保证跨年连续
  return world.entries.slice().sort((a, b) =>
    (a.y - b.y) || (a.m - b.m) || (a.d - b.d) || (a.idx - b.idx));
}

function replayPaint() {
  const btn = $('replaybtn');
  if (btn) btn.classList.toggle('on', replay.on);
  const panel = $('replay');
  if (panel) panel.classList.toggle('on', replay.on);
  const bar = $('rp-bar');
  if (bar) {
    // 穿越模式按轴位置算进度（不是按第几条），这样进度条跟镜头一起匀速走
    let pct;
    if (replay.mode === 'cruise' && replay.on) {
      const span = Math.max(1, replay.zMax - replay.zMin);
      const done = replay.dir > 0 ? (replay.z - replay.zMin) : (replay.zMax - replay.z);
      pct = clamp(done / span, 0, 1) * 100;
    } else {
      pct = replay.list.length ? (replay.i + 1) / replay.list.length * 100 : 0;
    }
    bar.style.width = pct.toFixed(2) + '%';
  }
  const txt = $('rp-text');
  if (txt) {
    // 穿越模式镜头一直在走，光给序号看不出"现在飘到谁家门口了"，补一句日期+标题
    const en = replay.on && replay.mode === 'cruise' ? replay.list[replay.i] : null;
    const tail = en ? ` · ${en.m}月${en.d}日 ${en.title || ''}` : '';
    txt.textContent = `${replay.list.length ? replay.i + 1 : 0} / ${replay.list.length}` + tail;
  }
  const play = $('rp-play');
  if (play) play.textContent = replay.playing ? '❚❚' : '▶';
  const dir = $('rp-dir');
  if (dir) dir.textContent = replay.dir > 0 ? '流逝 ▸' : '◂ 倒流';
  const mode = $('rp-mode');
  if (mode) mode.textContent = replay.mode === 'cruise' ? '穿越' : '逐条';
  const sp = $('rp-speed');
  if (sp) sp.textContent = replay.speed + '×';
}

/* 倍速：穿越时是"推进多快"（150px/s × 档），逐条时是"每条停多久"（dwell ÷ 档）。
   只在这一组档位里循环，免得手滑滑到 50× 什么都看不清。 */
function replaySetSpeed(v) {
  replay.speed = CRUISE_SPEEDS.indexOf(v) >= 0 ? v : CRUISE_SPEEDS[0];
  replayPaint();
  toast('回放速度 ' + replay.speed + '×' +
    (replay.mode === 'cruise' ? ' · 穿越 ' + Math.round(CRUISE_SPEED * replay.speed) + 'px/s' : ''));
  return replay.speed;
}
function replaySpeedCycle(step) {
  let k = CRUISE_SPEEDS.indexOf(replay.speed);
  if (k < 0) k = 0;
  const n = CRUISE_SPEEDS.length;
  return replaySetSpeed(CRUISE_SPEEDS[((k + (step || 1)) % n + n) % n]);
}

/* 跳到第 i 条：这条属于哪个月就先聚焦那个月，再打开详情 */
function replayGo(i) {
  if (!replay.list.length) return false;
  const n = replay.list.length;
  replay.i = clamp(i, 0, n - 1);
  replay.acc = 0;
  const en = replay.list[replay.i];
  if (!en || !en.month) return false;
  state.month = en.month;
  state.year = en.y;
  state.level = 'entry';
  if (state.scene === 'depth') focusStation(en.month);
  else {
    // 回廊里把镜头对到这一格的纵深位置，而不是永远停在月头
    focusMonth(en.month);
    const wk = weeksOfMonth(en.month).find(w => w.entries.indexOf(en) >= 0);
    if (wk) jumpWeek(en.month, wk, true);
  }
  openEntry(en);
  replayPaint();
  return true;
}

function startReplay(fromIndex) {
  const list = replayList();
  if (!list.length) { toast('还没有内容可以回放 · 按 N 记下第一条'); return false; }
  replay.on = true;
  replay.list = list;
  replay.playing = true;
  replay.acc = 0;
  const at = state.entry ? list.indexOf(state.entry) : -1;
  const start = fromIndex !== undefined ? fromIndex : (at >= 0 ? at : 0);
  if (replay.mode === 'cruise') {
    replayCruiseInit(start);
    toast(`穿越回放 · ${list.length} 条 · 沿中轴匀速走 ${replay.speed}× · 空格暂停 · T 换方向 · M 换回逐条 · +/− 调速`);
  } else {
    replayGo(start);
    toast(`时间轴回放 · ${list.length} 条 · 空格暂停 · ←/→ 上一条下一条 · Esc 退出`);
  }
  return true;
}

function stopReplay(quiet) {
  if (!replay.on) return false;
  replay.on = false;
  replay.playing = false;
  replay.acc = 0;
  replayPaint();
  if (!quiet) toast('回放结束 · 停在当前这条');
  return true;
}

/* 穿越模式：不"停一下再走"，而是镜头以恒定速度沿中轴前进/后退，
   内容像路牌一样从身边掠过。所以这里要自己算 z、自己挑最近的那条。 */
function replayShowQuiet(en) {
  if (!en || !en.month) return false;
  state.month = en.month;
  state.year = en.y;
  state.level = 'entry';
  state.entry = en;
  showDetail(en);
  renderCrumb();
  markTimeline();
  return true;
}

function replayCruiseInit(fromIndex) {
  if (!replay.list.length) return false;
  // 穿越只能沿纵深轴走 —— 不在纵深视图就先切过去
  if (state.scene !== 'depth') setScene('depth', true);
  const list = replay.list;
  replay.i = clamp(fromIndex === undefined ? 0 : fromIndex, 0, list.length - 1);
  const zs = list.map(entryZ);
  replay.zMin = Math.min.apply(null, zs) - 160;
  replay.zMax = Math.max.apply(null, zs) + 160;
  replay.z = entryZ(list[replay.i]);
  cam.wantT = { x: 0, y: 0, z: replay.z };
  cam.t.x = 0; cam.t.y = 0; cam.t.z = replay.z;
  cam.wantYaw = 0; cam.wantPitch = 0.06;
  /* 镜头距离在这一趟穿越里就定死（出发那个月的"整团装进视口"距离）。
     每个月壳半径不同，跟着月份重算的话，一跨月镜头就猛地推近/拉远 —— 就是"一顿一冲"。 */
  replay.fitDist = depthFitDist(state.month);
  cam.wantDist = replay.fitDist;
  replay.acc = 0;
  replayShowQuiet(list[replay.i]);
  replayPaint();
  return true;
}

function replayCruiseTick(dt) {
  const list = replay.list;
  if (!list.length) return;
  replay.z += replay.dir * CRUISE_SPEED * replay.speed * dt;
  let hitEdge = false;
  if (replay.dir > 0 && replay.z >= replay.zMax) { replay.z = replay.zMax; hitEdge = true; }
  if (replay.dir < 0 && replay.z <= replay.zMin) { replay.z = replay.zMin; hitEdge = true; }
  cam.wantT.z = replay.z;
  cam.t.z = replay.z;                        // 位置直接跟上，速度才是恒定的
  /* 方向/俯仰锁死，但**距离一个字都不写**：写一次就会被 13-input.js 的 lerp
     拉成一次推拉，跨月时壳半径一变就成了肉眼可见的冲刺。匀速就是匀速。 */
  cam.wantYaw = 0; cam.wantPitch = 0.06;
  // 找离镜头最近的那条
  let best = replay.i, bd = Infinity;
  for (let i = 0; i < list.length; i++) {
    const d = Math.abs(entryZ(list[i]) - replay.z);
    if (d < bd) { bd = d; best = i; }
  }
  if (best !== replay.i) {
    replay.i = best;
    const en = list[best];
    // 只在跨月时换详情：一个月里几十张照片逐张贴上去的话，详情面板疯闪、
    // 镜头还要跟着重新对焦 —— 那就是"选中的白框四处飞窜"的来源。
    if (en && en.month !== state.month) replayShowQuiet(en);
    else replayPaint();
  } else replayPaint();
  if (hitEdge) {
    replay.playing = false;
    replayPaint();
    toast(replay.dir > 0 ? '穿越到时间尽头了' : '倒流到最老的一条了');
  }
}

/* 换方向：时间流逝（旧→新）/ 时间倒流（新→旧） */
function replaySetDir(dir) {
  replay.dir = dir > 0 ? 1 : -1;
  replay.acc = 0;
  if (replay.on && replay.mode === 'cruise') {
    // 从当前位置继续往反方向走：只需把进度条那边的方向换掉，z 继续累加
    if (!replay.fitDist) { replay.fitDist = depthFitDist(state.month); cam.wantDist = replay.fitDist; }
    replayPaint();
  } else if (replay.on) {
    replayPaint();
  }
  toast(replay.dir > 0 ? '时间流逝 · 从旧往新放' : '时间倒流 · 从新往旧放');
  return replay.dir;
}

/* 换模式：逐条停留 / 穿越 */
function replaySetMode(mode) {
  replay.mode = mode === 'cruise' ? 'cruise' : 'step';
  replay.acc = 0;
  if (replay.on) {
    if (replay.mode === 'cruise') replayCruiseInit(replay.i);
    else {
      if (state.scene === 'depth') { /* 留在纵深也能逐条，回廊更直观 */ }
      replayGo(replay.i);
    }
  }
  toast(replay.mode === 'cruise' ? '穿越模式 · 恒定速度沿中轴走' : '逐条模式 · 每条停一下');
  return replay.mode;
}

function replayTogglePlay() {
  if (!replay.on) return startReplay();
  replay.playing = !replay.playing;
  replay.acc = 0;
  replayPaint();
  toast(replay.playing ? '继续回放' : '暂停');
  return true;
}

function replayStep(dir) {
  if (!replay.on) return false;
  if (replay.mode === 'cruise') {
    const next = clamp(replay.i + dir, 0, replay.list.length - 1);
    if (next === replay.i) { toast(dir > 0 ? '已经是最后一条了' : '已经是第一条了'); return true; }
    replay.playing = false;
    replay.i = next;
    replay.z = entryZ(replay.list[next]);
    cam.wantT.z = replay.z; cam.t.z = replay.z;
    replayShowQuiet(replay.list[next]);
    replayPaint();
    return true;
  }
  const next = replay.i + dir;
  if (next < 0) { toast('已经是第一条了'); return true; }
  if (next >= replay.list.length) {
    stopReplay(true); toast('回放到了最后一条 · 再按一次从头开始');
    return true;
  }
  // 手动翻的时候停住，别自己又跑起来
  replay.playing = false;
  replayGo(next);
  return true;
}

/* 每帧推一下：播完了就停在最后一条，不循环（回看这件事该由人决定） */
function replayTick(dt) {
  if (!replay.on || !replay.playing) return;
  if (replay.mode === 'cruise') { replayCruiseTick(dt); return; }
  replay.acc += dt * 1000 * replay.speed;
  if (replay.acc < replay.dwell) return;
  const next = replay.i + replay.dir;
  if (next < 0 || next >= replay.list.length) {
    replay.playing = false;
    replay.acc = 0;
    replayPaint();
    toast(replay.dir > 0 ? '回放到了最后一条 · 空格从头再看' : '已经回到第一条了');
    return;
  }
  replayGo(next);
}

