/* == 28-diag.js == 诊断角标（F3）：把"跑得快不快、内存里堆了多少"变成截图里的一行行数字
   职责：diagOn / diagToggle / diagFrame / diagRender / diagStats / diagSkipDraw / wireDiag
   依赖：01（$ + clamp）/ 04（imgCache / imgNeed / imgInflight）/ 05（urlCache）/ 24（vplayActive）/ 27（spaceResident）
   ========================================================================== */
/* ---------------- 诊断角标 ----------------
   为什么要有它：本机沙箱跑不了 headless 浏览器，画面与性能问题只能靠用户双击 启动.bat 之后截图看。
   把下面这些数字常驻在右上/右下角，一张截图就能判断"卡"到底卡在绘制、在解码，还是内存已经堆满：
     fps    帧率（EMA 平滑，比瞬时值稳）
     draw   单帧 draw() 耗时中位（最近 60 帧）—— 超过 16.7ms 就必然掉帧
     img    图片队列还欠几张 / 正在解码几张（04-imgcache 的 imgNeed / imgInflight）
     url    blob 地址条数（05-idb 的 urlCache：卡片缩略图 + 查看模式原图各占一条）
     dec    已解码的图（imgCache：每一张都是一个 Image，最吃内存的那一项）
     keep   常驻快照数（27-resident 的 spaceResident，每个都握着整套 blob 地址）
     vid    正在同时播放的视频段数（24-vplay 的 vplayActive）
     px     已解码图片占的像素（04-imgcache 的 imgBlobs / 预算 IMG_CACHE_PX）
     rec    累计回收：先被 revoke 的 blob 地址条数，后被丢掉的解码图片张数
     iv     相邻两帧的间隔中位 / 折成 Hz。**fps 卡在某一档时先看它**：
            iv 16.7ms 就是我们画慢，iv 33.3ms 就是 rAF 本来只被喂 30Hz
     空转   同上，但那一小段**完全不画**（跳 24 帧 draw，采 rAF 间隔）。
            空转也是 30Hz ⇒ 显示器/合成器的问题，优化代码没用。
   **Shift+F3 才开空转探针，默认关**：那 24 帧不画 draw()，在 120Hz 下就是一次 ~200ms 的
   画面冻结，每 1.8 秒来一次 —— 用户会报成「固定间隔卡一下」（1.5.1 改）。平时别开。
   F3 开关，状态记在 localStorage（mem.diag / mem.diagProbe），刷新后还记得上次开没开。 */

const DIAG_KEY = 'mem.diag';
const DIAG_PROBE_KEY = 'mem.diagProbe';
let diagOn = false;
const DIAG_FRAME_BUDGET = 1000 / 60;
const DIAG_WINDOW = 60;
const DIAG_PROBE_N = 24;  // 空转探针采几帧（30Hz 下约 0.8 秒，60Hz 下约 0.4 秒）
const diagIvs = [];       // 最近 60 帧的间隔（ms）
let diagProbeOn = false;  // 这一帧要不要跳过 draw()
let diagProbeIvs = [];    // 空转时采到的间隔
let diagProbeCool = 0;    // 空转结束后冷却多少帧再来一次
let diagProbeEnable = false;   // 空转探针开关（Shift+F3）：默认关，开了每 1.8 秒冻结 200ms
const diagSamples = [];   // 最近 60 帧的 update / draw / 整帧耗时
let diagOverBudget = 0;   // 最近 60 帧中整帧超过 60Hz 预算的帧数
let diagFps = 0;          // 平滑后的帧率
let diagFrames = 0;       // 自打开角标以来画了多少帧（用来"每 N 帧才刷一次文本"）
let diagAt = 0;           // 上一帧的时间戳

function diagStored() {
  try { return localStorage.getItem(DIAG_KEY) === '1'; } catch (e) { return false; }
}
function diagStore(v) {
  try { localStorage.setItem(DIAG_KEY, v ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
}

function diagMedianOf(key) {
  if (!diagSamples.length) return 0;
  const a = diagSamples.map(x => x[key]).sort((x, y) => x - y);
  const h = a.length >> 1;
  return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
}

function diagMedianOf2(a) {
  if (!a.length) return 0;
  const b = a.slice().sort((x, y) => x - y);
  const h = b.length >> 1;
  return b.length % 2 ? b[h] : (b[h - 1] + b[h]) / 2;
}
function diagHzOf(a) {
  const ms = diagMedianOf2(a);
  return ms > 0 ? Math.round(1000 / ms) : 0;
}

let diagCull = 0;   // 本帧被遮挡/出屏剔掉没画的卡数（09-draw 的 occludeCull 记账）
function diagStats() {
  let blobs = 0, urls = 0, decoded = 0, keep = 0, vids = 0, need = 0, inflight = 0;
  if (typeof urlCache !== 'undefined' && urlCache.forEach) {
    urlCache.forEach(v => { urls++; if (v) blobs++; });
  }
  if (typeof imgCache !== 'undefined' && imgCache.size) decoded = imgCache.size;
  if (typeof imgNeed !== 'undefined' && imgNeed.length) need = imgNeed.length;
  if (typeof imgInflight === 'number') inflight = imgInflight;
  if (typeof spaceResident !== 'undefined' && spaceResident.size) keep = spaceResident.size;
  if (typeof vplayActive === 'function') vids = vplayActive() || 0;
  const px = (typeof imgBlobs === 'number') ? imgBlobs : 0;
  const pxMax = (typeof IMG_CACHE_PX === 'number') ? IMG_CACHE_PX : 0;
  const evUrls = (typeof urlEvicted === 'number') ? urlEvicted : 0;
  const evImgs = (typeof imgReclaimed === 'number') ? imgReclaimed : 0;
  return {
    fps: diagIvs.length ? diagHzOf(diagIvs) : Math.round(diagFps),   // 用 iv 中位折算，跟 iv 行自洽
    updateMs: Math.round(diagMedianOf('update') * 10) / 10,
    drawMs: Math.round(diagMedianOf('draw') * 10) / 10,
    frameMs: Math.round(diagMedianOf('frame') * 10) / 10,
    overBudget: diagOverBudget,
    frameBudgetMs: Math.round(DIAG_FRAME_BUDGET * 10) / 10,
    need, inflight,
    urls, blobs, decoded, keep, vids,
    px, pxMax, evUrls, evImgs,
    ivMs: Math.round(diagMedianOf2(diagIvs) * 10) / 10,
    hz: diagHzOf(diagIvs),
    probeHz: diagProbeIvs.length >= 8 ? diagHzOf(diagProbeIvs) : 0,
    probeOn: diagProbeEnable,
    lite: (typeof drawLite === 'number') ? drawLite : 0,
    liteLabel: (typeof DRAW_LITE_LABEL !== 'undefined') ? DRAW_LITE_LABEL[drawLite] : '',
    cull: diagCull,
    dprCap: (typeof dprCapOf === 'function') ? dprCapOf() : 2,
    canvasMP: (typeof W === 'number' && typeof dpr === 'number') ? Math.round((W * dpr * H * dpr) / 1e5) / 10 : 0
  };
}

function diagRender() {
  const el = (typeof $ === 'function') ? $('diag') : null;
  if (!el) return '';
  const s = diagStats();
  const lines = [
    'fps  ' + s.fps,
    'upd  ' + s.updateMs + 'ms',
    'draw ' + s.drawMs + 'ms',
    'frame ' + s.frameMs + 'ms',
    'iv   ' + s.ivMs.toFixed(1) + 'ms→' + s.hz + 'Hz · 空转 ' + (diagProbeEnable ? (s.probeHz || '采集中') : '关') + (diagProbeEnable ? 'Hz' : ''),
    'over ' + s.overBudget + '/' + DIAG_WINDOW + ' >' + s.frameBudgetMs + 'ms',
    'img  ' + s.need + ' 欠 / ' + s.inflight + ' 中',
    'url  ' + s.blobs + ' 个（共 ' + s.urls + ' 条）',
    'dec  ' + s.decoded + ' 张',
    'keep ' + s.keep + ' 个常驻',
    'vid  ' + s.vids + ' 段',
    'px   ' + (s.px / 1e6).toFixed(1) + '/' + (s.pxMax / 1e6).toFixed(0) + 'MP',
    'gpu  ' + s.canvasMP.toFixed(1) + 'MP @' + s.dprCap + '× · ' + s.liteLabel,
    'rec  url ' + s.evUrls + ' · img ' + s.evImgs,
    'err  ' + ((typeof runErrText === 'function' && runErrText()) || '—')
  ];
  el.textContent = lines.join('\n');
  return el.textContent;
}

/* 主循环在 draw() 之前问一次：这一帧要不要跳过绘制。
   目的：把「rAF 本身只有 30Hz」与「栅格化/合成吃了 27ms」分开 —— 两者在 fps/draw/over
   三行上的表现完全一样，只有空转一次才能分辨。只在 F3 打开时生效。 */
function diagSkipDraw() {
  if (!diagOn || !diagProbeEnable) { diagProbeOn = false; diagProbeCool = 0; return false; }
  if (diagProbeOn) return true;
  if (diagProbeCool > 0) { diagProbeCool--; return false; }
  diagProbeOn = true;
  diagProbeIvs = [];
  return true;
}

/* 空转探针单独立一个开关：它会真的把画面冻一下，不能跟角标绑在一起。 */
function diagProbeToggle(force) {
  diagProbeEnable = (force === undefined) ? !diagProbeEnable : !!force;
  diagProbeIvs = []; diagProbeOn = false; diagProbeCool = 0;
  try { localStorage.setItem(DIAG_PROBE_KEY, diagProbeEnable ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
  return diagProbeEnable;
}

function diagToggle(force) {
  diagOn = (force === undefined) ? !diagOn : !!force;
  const el = (typeof $ === 'function') ? $('diag') : null;
  if (el) el.hidden = !diagOn;
  diagStore(diagOn);
  diagProbeOn = false;
  diagProbeCool = 0;
  diagSamples.length = 0;
  diagIvs.length = 0;
  if (diagOn) { diagFrames = 0; diagRender(); }
  return diagOn;
}

/* 主循环每帧调一次；任一计时传 -1 表示该项这一帧没量 */
function diagFrame(now, updateMs, drawMs, frameMs) {
  const dt = diagAt ? now - diagAt : 0;
  diagAt = now;
  /* 空转探针那 24 帧不画 draw()，间隔小得多。把它们算进 fps 就会看到
     "稳定 34fps，但每隔几秒忽然冲到 100~140 再飞速掉回来" —— 那是探针的副作用，
     不是真的跑过 100fps。所以探针帧只进 probeIvs，不进 fps/iv。 */
  if (dt > 0 && dt < 1000 && !diagProbeOn) {
    const inst = 1000 / dt;
    diagFps = diagFps ? diagFps * 0.9 + inst * 0.1 : inst;
    diagIvs.push(dt);
    if (diagIvs.length > DIAG_WINDOW) diagIvs.shift();
  }
  /* 空转帧：draw() 被跳过了，这一帧的 draw/frame 耗时是假的，别塞进中位数 */
  if (diagProbeOn) {
    if (dt > 0 && dt < 1000) diagProbeIvs.push(dt);
    if (diagProbeIvs.length >= DIAG_PROBE_N) { diagProbeOn = false; diagProbeCool = 200; }
    diagFrames++;
    if (diagOn && (diagFrames & 7) === 0) diagRender();
    return diagOn;
  }
  if ([updateMs, drawMs, frameMs].every(ms => typeof ms === 'number' && ms >= 0)) {
    const sample = { update: updateMs, draw: drawMs, frame: frameMs };
    diagSamples.push(sample);
    if (frameMs > DIAG_FRAME_BUDGET) diagOverBudget++;
    if (diagSamples.length > DIAG_WINDOW) {
      const old = diagSamples.shift();
      if (old.frame > DIAG_FRAME_BUDGET) diagOverBudget--;
    }
  }
  diagFrames++;
  /* 每 8 帧刷一次文本：textContent 也会花时间，量测本身别把量测对象拖慢 */
  if (diagOn && (diagFrames & 7) === 0) diagRender();
  return diagOn;
}

/* 启动接线：把上次的开关状态装回来 */
function wireDiag() {
  diagOn = diagStored();
  try { diagProbeEnable = localStorage.getItem(DIAG_PROBE_KEY) === '1'; } catch (e) { diagProbeEnable = false; }
  const el = (typeof $ === 'function') ? $('diag') : null;
  if (el) el.hidden = !diagOn;
  if (diagOn) diagRender();
}
wireDiag();
