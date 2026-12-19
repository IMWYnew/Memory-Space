/* == 44-perfbench.js == 可重复的本机渲染基准负载
   职责：按可切换的负载档合成记忆（照片 / 视频 / 排布 / 张数），固定视图并记录 F3 滚动统计
   依赖：25（window.__mem）/ 02（内存条目重建）/ 24（视频播放池）
   ========================================================================== */
(function () {
  'use strict';
  const M = window.__mem;
  if (!M || !window.location || !/[?&]perf=1(?:&|$)/.test(window.location.search)) return;

  const VIDEO_COUNT = 15;
  const WARM_MS = 15000;
  const WARM_MAX_MS = 40000;
  const RUN_MS = 60000;
  const PANEL_ID = 'perf-bench-panel';
  /* 默认档＝真实相册的样子：560px 缩略图、回廊排布、500 条、15 段视频。
     160px 的小图 + 散落会把大部分卡挡掉，量出来的 6ms 不是真实代价（踩过）。 */
  const CFG = { entries: 500, photoW: 560, view: 'corridor', videos: VIDEO_COUNT, path: 'push', near: 0.1 };
  let running = false;
  let starting = false;
  let elapsed = 0;        // 只累计「真的在画」的时间：切到别的标签页不计
  let prevTs = 0;
  let sampleAt = 0;
  let samples = [];
  let videoUrl = '';
  let hasVideo = false;
  let hiddenMs = 0;
  let cameraHome = null;
  let reassertTimer = 0;

  function tween(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

  function fixtureImage(index, w) {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = Math.round(w * 0.75);
    const g = cv.getContext('2d'), hue = (index * 47) % 360;
    g.fillStyle = 'hsl(' + hue + ',52%,30%)';
    g.fillRect(0, 0, cv.width, cv.height);
    for (let k = 0; k < 5; k++) {
      g.fillStyle = 'hsla(' + ((hue + k * 61) % 360) + ',78%,' + (46 + k * 7) + '%,.85)';
      g.beginPath();
      g.arc((index * 37 + k * 83) % cv.width, (index * 19 + k * 47) % cv.height, 12 + (index + k * 9) % 46, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = 'rgba(0,0,0,.34)'; g.fillRect(0, cv.height - 54, cv.width, 54);
    g.fillStyle = 'rgba(255,255,255,.94)'; g.font = 'bold ' + Math.round(w / 14) + 'px system-ui,sans-serif';
    g.fillText('BENCH ' + String(index + 1).padStart(4, '0'), 14, cv.height - 18);
    return cv.toDataURL('image/jpeg', 0.82);
  }

  async function makeEntries() {
    const n = CFG.entries, w = CFG.photoW;
    const out = [];
    for (let i = 0; i < n; i++) {
      if (i % 24 === 0) { status('生成合成照片 ' + i + ' / ' + n + '（' + w + 'px）…'); await tween(0); }
      const isVideo = CFG.videos > 0 && i >= n - Math.min(CFG.videos, n);
      const id = 'perf-bench-' + String(i + 1).padStart(4, '0');
      const url = fixtureImage(i, w);
      const rec = {
        id, type: isVideo ? 'video' : 'photo',
        title: (isVideo ? '视频样本 ' : '照片样本 ') + String(i + 1).padStart(4, '0'),
        body: '合成性能基准数据，不会写入记忆空间。第 ' + (i + 1) + ' 条。',
        y: 2025, m: 6, d: 1 + (i % 28), tags: ['性能基准'],
        seed: M.hashSeed(id)
      };
      if (isVideo) {
        const mid = id + '-media';
        rec.videos = [{ mid, posterURL: url, dur: 4, w: w, h: Math.round(w * 0.75), mime: 'video/webm', name: id + '.webm' }];
      } else {
        rec.imgs = [{ url, w, h: Math.round(w * 0.75) }];
      }
      out.push(rec);
    }
    return out;
  }

  function makeVideoFixture() {
    return new Promise(resolve => {
      const count = Math.min(CFG.videos, CFG.entries);
      if (!count) { resolve(false); return; }
      if (!HTMLCanvasElement.prototype.captureStream || typeof MediaRecorder === 'undefined') { resolve(false); return; }
      try {
        const cv = document.createElement('canvas');
        cv.width = 320;
        cv.height = 240;
        const stream = cv.captureStream(12);
        const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
          .find(type => MediaRecorder.isTypeSupported(type));
        const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        const chunks = [];
        recorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
        recorder.onerror = () => { stream.getTracks().forEach(track => track.stop()); resolve(false); };
        recorder.onstop = () => {
          stream.getTracks().forEach(track => track.stop());
          if (!chunks.length) { resolve(false); return; }
          if (videoUrl) URL.revokeObjectURL(videoUrl);
          videoUrl = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType || 'video/webm' }));
          for (let i = 0; i < count; i++) {
            M.urlCache.set('perf-bench-' + String(CFG.entries - count + i + 1).padStart(4, '0') + '-media:orig', videoUrl);
          }
          resolve(true);
        };
        recorder.start(100);
        let frame = 0;
        const timer = setInterval(() => {
          const g = cv.getContext('2d');
          g.fillStyle = 'hsl(' + ((frame * 17) % 360) + ',65%,42%)';
          g.fillRect(0, 0, cv.width, cv.height);
          g.fillStyle = '#fff';
          g.beginPath();
          g.arc(30 + (frame * 7) % 240, 120, 34, 0, Math.PI * 2);
          g.fill();
          frame++;
        }, 80);
        setTimeout(() => { clearInterval(timer); recorder.stop(); }, 2400);
      } catch (error) {
        resolve(false);
      }
    });
  }

  function benchMonth() {
    const world = M.world;
    const months = (world && world.months) || [];
    return months.find(month => month.y === 2025 && month.m === 6) || months[months.length - 1] || null;
  }

  function loadFixture(list) {
    M.setUserEntries(list);
    M.rebuildUserLayer();
    M.state.scene = 'depth';
    M.state.entry = null;
    M.state.level = 'month';
    if (typeof M.setView === 'function') M.setView(CFG.view); else M.state.view = CFG.view;
    const mon = benchMonth();
    if (!mon) return false;
    M.state.month = mon;
    M.state.year = mon.y;
    M.focusStation(mon, true);
    M.syncSceneButtons();
    cameraHome = {
      x: M.cam.wantT.x, y: M.cam.wantT.y, z: M.cam.wantT.z,
      yaw: M.cam.wantYaw, pitch: M.cam.wantPitch, dist: M.cam.wantDist
    };
    return true;
  }

  function panel() {
    const box = document.createElement('section');
    box.id = PANEL_ID;
    box.style.cssText = 'position:fixed;z-index:99999;left:16px;top:16px;width:min(410px,calc(100vw - 32px));max-height:84vh;overflow:auto;padding:14px;background:rgba(12,18,32,.96);color:#eef3ff;border:1px solid #7890b8;border-radius:10px;box-shadow:0 8px 32px #0008;font:13px/1.5 system-ui,sans-serif;pointer-events:auto';
    const opt = (v, t, cur) => '<option value="' + v + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + t + '</option>';
    box.innerHTML =
      '<strong>性能基准 · 合成负载</strong>' +
      '<p id="perf-bench-status">选好负载档，点开始：先合成记忆，再预热，最后自动采 60 秒。</p>' +
      '<p style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
      '<label>照片 ' + '<select id="pb-w">' + opt(160, '160px 缩略', CFG.photoW) + opt(560, '560px 缩略', CFG.photoW) + '</select></label>' +
      '<label>排布 <select id="pb-view">' + opt('corridor', '回廊', CFG.view) + opt('pile', '堆叠', CFG.view) + opt('scatter', '散落', CFG.view) + '</select></label>' +
      '<label>条数 <select id="pb-n">' + opt(200, '200', CFG.entries) + opt(500, '500', CFG.entries) + opt(1000, '1000', CFG.entries) + '</select></label>' +
      '<label>视频 <select id="pb-v">' + opt(0, '0', CFG.videos) + opt(15, '15', CFG.videos) + '</select></label>' +
      '<label>轨迹 <select id="pb-path">' + opt('push', '推近 / 拉远', CFG.path) + opt('orbit', '原地环绕', CFG.path) + opt('hold', '静站贴脸', CFG.path) + '</select></label>' +
      '<label>近距 <select id="pb-near">' + opt('0.34', '3×（卡 ~135px）', CFG.near) + opt('0.18', '5.5×（卡 ~250px）', CFG.near) + opt('0.1', '10×（卡 ~460px）', CFG.near) + '</select></label>' +
      '</p>' +
      '<p><button id="perf-bench-start">开始基准</button> <button id="perf-bench-exit">恢复原空间</button></p>' +
      '<p id="perf-bench-result-label"></p>' +
      '<textarea id="perf-bench-result" rows="10" readonly style="display:none;width:100%;box-sizing:border-box;background:#0a1020;color:#dbe8ff"></textarea>' +
      '<button id="perf-bench-copy" style="display:none">复制报告</button>';
    document.body.appendChild(box);
    box.querySelector('#perf-bench-exit').onclick = quit;
    box.querySelector('#perf-bench-start').onclick = start;
    box.querySelector('#perf-bench-copy').onclick = async () => {
      const area = box.querySelector('#perf-bench-result');
      try { await navigator.clipboard.writeText(area.value); status('报告已复制。'); }
      catch (error) { area.focus(); area.select(); status('报告已选中，请手动复制。'); }
    };
    box.querySelector('#pb-w').onchange = e => { CFG.photoW = +e.target.value; };
    box.querySelector('#pb-view').onchange = e => { CFG.view = e.target.value; };
    box.querySelector('#pb-n').onchange = e => { CFG.entries = +e.target.value; };
    box.querySelector('#pb-v').onchange = e => { CFG.videos = +e.target.value; };
    box.querySelector('#pb-path').onchange = e => { CFG.path = e.target.value; };
    box.querySelector('#pb-near').onchange = e => { CFG.near = +e.target.value; };
    return box;
  }

  const ui = panel();
  function status(text) { ui.querySelector('#perf-bench-status').textContent = text; }

  function quit() {
    running = false;
    starting = false;
    if (reassertTimer) { clearInterval(reassertTimer); reassertTimer = 0; }
    if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = ''; }
    /* 直接回干净页面：合成负载只在内存里，刷新即恢复你自己的记忆空间 */
    location.replace('index.html');
  }

  /* 固定轨迹，两种：
     orbit —— 原地左右摇 + 拉远拉近 ±20%，卡片始终很小（只能量「张数」）。
     push  —— 把镜头从「整团装进视口」一路推到「贴脸看最近几格」再退回来，60 秒走完
              fit(15s) → push-in(15s) → near(15s) → pull-out(15s)。
              真实相册里 27fps 的那一幕（近处卡屏上几百像素宽），只有这一段量得到。 */
  const PHASE_SEC = 15;
  function applyCameraPath(ms) {
    if (!cameraHome) return 'setup';
    const s = ms / 1000;
    const far = cameraHome.dist, near = far * CFG.near, drift = cameraHome.dist * 0.06;
    /* 静站贴脸：一旦不动，occludeCull 的「移动暂停」才会过期 —— 用来量「剔除到底能省多少」 */
    if (CFG.path === 'hold') { M.cam.wantT = { x: cameraHome.x, y: cameraHome.y, z: cameraHome.z }; M.cam.wantYaw = cameraHome.yaw; M.cam.wantPitch = cameraHome.pitch; M.cam.wantDist = near; return 'hold'; }
    if (CFG.path !== 'push') {
      const phase = s % 20, moving = phase >= 5 && phase < 15, zooming = phase >= 15;
      const amp = cameraHome.dist * 0.18;
      M.cam.wantYaw = cameraHome.yaw + (moving ? Math.sin(s * 0.55) * 0.18 : 0);
      M.cam.wantPitch = cameraHome.pitch + (moving ? Math.sin(s * 0.37) * 0.08 : 0);
      M.cam.wantT = { x: cameraHome.x + (moving ? Math.sin(s * 0.31) * amp : 0),
        y: cameraHome.y + (moving ? Math.cos(s * 0.29) * amp * 0.6 : 0), z: cameraHome.z };
      M.cam.wantDist = cameraHome.dist * (zooming ? 1 + Math.sin(s * 0.8) * 0.2 : 1);
      return moving ? 'move' : (zooming ? 'zoom' : 'steady');
    }
    const p = s % 60, idx = Math.min(3, Math.floor(p / PHASE_SEC));
    const k = (p - idx * PHASE_SEC) / PHASE_SEC;
    const ease = t => t * t * (3 - 2 * t);
    let dist, label;
    if (idx === 0) { dist = far; label = 'fit'; }
    else if (idx === 1) { dist = far + (near - far) * ease(k); label = 'push-in'; }
    else if (idx === 2) { dist = near; label = 'near'; }
    else { dist = near + (far - near) * ease(k); label = 'pull-out'; }
    /* 越近漂得越小：贴脸时横移一点就够让视差和遮挡剔除动起来 */
    const close = 1 - (dist - near) / Math.max(1, far - near);
    const amp = drift * (1.35 - close * 0.75);
    M.cam.wantT = { x: cameraHome.x + Math.sin(s * 0.7) * amp,
      y: cameraHome.y + Math.cos(s * 0.53) * amp * 0.6, z: cameraHome.z };
    M.cam.wantYaw = cameraHome.yaw + Math.sin(s * 0.31) * 0.05;
    M.cam.wantPitch = cameraHome.pitch;
    M.cam.wantDist = dist;
    return label;
  }

  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] * 10) / 10;
  }

  function minOf(values) { return values.length ? Math.min.apply(null, values) : 0; }

  /* 卡片在屏幕上有多少像素宽（几何均值）：这才是「贵不贵」的真变量。
     同一个 500 张，卡宽 60px 和卡宽 400px 是两件完全不同的事。 */
  function cardPxNow() {
    const arr = M.hits;
    if (!arr || !arr.length) return 0;
    const w = [];
    for (let i = 0; i < arr.length; i++) {
      const h = arr[i];
      if (h && h.kind === 'entry' && h.area > 0) w.push(Math.sqrt(h.area));
    }
    if (!w.length) return 0;
    w.sort((a, b) => a - b);
    return Math.round(w[w.length >> 1] * 10) / 10;
  }

  /* 糊到画布上的像素量 = Σ卡面积 × dpr²：iv 跟着它走，draw 不跟（卡宽 47→460px 是 90 倍差） */
  function rasterMPNow() {
    const arr = M.hits || [], dpr = Math.min(window.devicePixelRatio || 1, M.diagStats().dprCap || 2);
    let area = 0;
    for (let i = 0; i < arr.length; i++) { const h = arr[i]; if (h && h.kind === 'entry' && h.area > 0) area += h.area; }
    return Math.round(area * dpr * dpr / 1e5) / 10;
  }

  function phaseSummary() {
    const order = [], bag = new Map();
    samples.forEach(row => {
      if (!bag.has(row.phase)) { bag.set(row.phase, []); order.push(row.phase); }
      bag.get(row.phase).push(row);
    });
    const out = {};
    order.forEach(ph => {
      const rows = bag.get(ph), pick = k => rows.map(r => r[k]).filter(Number.isFinite);
      out[ph] = {
        seconds: rows.length,
        fpsP50: percentile(pick('fps'), .5), fpsMin: minOf(pick('fps')),
        drawP50: percentile(pick('drawMs'), .5), drawP95: percentile(pick('drawMs'), .95),
        ivP95: percentile(pick('ivMs'), .95),
        hitsP50: percentile(pick('hits'), .5), cardPxP50: percentile(pick('cardPx'), .5),
        rasterMPP50: percentile(pick('rasterMP'), .5), culledP50: percentile(pick('culled'), .5)
      };
    });
    return out;
  }

  function finish() {
    running = false;
    const nums = key => samples.map(row => row[key]).filter(Number.isFinite);
    const report = {
      app: '脑链空间', kind: 'Canvas2D 基准', date: new Date().toISOString(),
      browser: navigator.userAgent, viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 },
      config: { entries: CFG.entries, photoW: CFG.photoW, view: CFG.view, videoCards: CFG.videos, path: CFG.path, near: CFG.near, dpr: devicePixelRatio || 1 },
      workload: {
        entries: CFG.entries, photos: CFG.entries - Math.min(CFG.videos, CFG.entries), videoCards: CFG.videos,
        videoFixture: hasVideo ? 'MediaRecorder WebM' : 'poster only', year: 2025, month: 6
      },
      durationSeconds: Math.round(elapsed / 1000),
      hiddenSeconds: Math.round(hiddenMs / 1000),
      samples: samples.length,
      summary: {
        drawMs: { p50: percentile(nums('drawMs'), .5), p95: percentile(nums('drawMs'), .95) },
        frameMs: { p50: percentile(nums('frameMs'), .5), p95: percentile(nums('frameMs'), .95) },
        ivMs: { p50: percentile(nums('ivMs'), .5), p95: percentile(nums('ivMs'), .95) },
        fps: { p50: percentile(nums('fps'), .5), min: minOf(nums('fps')) },
        hits: { p50: percentile(nums('hits'), .5), max: nums('hits').length ? Math.max.apply(null, nums('hits')) : 0 }, culled: { p50: percentile(nums('culled'), .5), max: nums('culled').length ? Math.max.apply(null, nums('culled')) : 0 },
        rasterMP: { p50: percentile(nums('rasterMP'), .5), max: nums('rasterMP').length ? Math.max.apply(null, nums('rasterMP')) : 0 }, cardPx: { p50: percentile(nums('cardPx'), .5), max: nums('cardPx').length ? Math.max.apply(null, nums('cardPx')) : 0 },
        movingSeconds: samples.filter(r => r.phase === 'move').length, zoomingSeconds: samples.filter(r => r.phase === 'zoom').length, steadySeconds: samples.filter(r => r.phase === 'steady').length,
        /* 分段统计：推近到贴脸那 15 秒，才是真机 27fps 那一幕的对照数 */
        phaseStats: phaseSummary(),
        drawLiteModes: Array.from(new Set(samples.map(row => row.lite)))
      },
      samples
    };
    const text = JSON.stringify(report, null, 2);
    ui.querySelector('#perf-bench-result').value = text;
    ui.querySelector('#perf-bench-result').style.display = 'block';
    ui.querySelector('#perf-bench-copy').style.display = 'inline-block';
    ui.querySelector('#perf-bench-result-label').textContent = '采集完成 · ' + samples.length + ' 个每秒样本';
    status('采集完成（实际在画 ' + Math.round(elapsed / 1000) + ' 秒）。报告可复制存进项目的性能记录。');
    M.perfBench.report = report;
    return report;
  }

  function collect(now) {
    if (!running) return;
    if (document.hidden) {               // 切走了：不计时间，回来接着跑
      prevTs = 0;
      requestAnimationFrame(collect);
      return;
    }
    if (!prevTs) prevTs = now;
    const dt = Math.min(200, now - prevTs);   // 卡顿/切回只按 200ms 计，不把墙钟缺口算进轨迹
    prevTs = now;
    elapsed += dt;
    const phase = applyCameraPath(elapsed);
    if (elapsed - sampleAt >= 1000) {
      sampleAt = elapsed;
      const d = M.diagStats();
      samples.push({
        second: Math.round(elapsed / 1000), phase,
        hits: (M.hits && M.hits.length) || 0, culled: d.cull || 0, cardPx: cardPxNow(), dist: Math.round(M.cam.dist), rasterMP: rasterMPNow(),
        fps: d.fps, updateMs: d.updateMs, drawMs: d.drawMs, frameMs: d.frameMs,
        ivMs: d.ivMs, overBudget: d.overBudget, need: d.need, inflight: d.inflight,
        urls: d.urls, decoded: d.decoded, videosPlaying: d.vids, imagePixels: d.px,
        canvasMP: d.canvasMP, dprCap: d.dprCap, lite: d.lite, liteLabel: d.liteLabel
      });
      status('采集中 ' + Math.round(elapsed / 1000) + ' / ' + Math.round(RUN_MS / 1000) + ' 秒 · ' + phase);
      if (elapsed >= RUN_MS) { finish(); return; }
    }
    requestAnimationFrame(collect);
  }

  /* 出错就把话说明白并留在面板上：基准页最怕「点了没反应」，不给原因就查不出来 */
  function fail(where, error) {
    const text = '✗ ' + where + '出错：' + ((error && (error.message || error.reason)) || error);
    const area = ui.querySelector('#perf-bench-result');
    console.error('[perf]', where, error); status(text);
    if (area) { area.style.display = 'block'; area.value = text + '\n' + ((error && error.stack) || ''); }
    starting = false; running = false; ui.querySelector('#perf-bench-start').disabled = false;
  }

  async function start() {
    if (running || starting) return;
    starting = true;
    ui.querySelector('#perf-bench-start').disabled = true;
    prevTs = 0; elapsed = 0; sampleAt = 0; hiddenMs = 0; samples = [];
    let list;
    try {
      status('正在生成 ' + Math.min(CFG.videos, CFG.entries) + ' 段视频样本…');
      /* 录屏夹具必须带超时：某些机器/沙箱里 MediaRecorder 既不 onstop 也不 onerror，
         没有兜底就永远卡在这一步，用户看到的就是「点了开始，什么都没生成」 */
      hasVideo = await Promise.race([makeVideoFixture(), tween(9000).then(() => false)]);
      status('正在合成 ' + CFG.entries + ' 条记忆（' + CFG.photoW + 'px 照片）…');
      list = await makeEntries();
    } catch (error) { fail('合成负载', error); return; }
    try {
      if (!loadFixture(list)) { fail('装载世界', new Error('世界还没建好（月份的站点没找到），请刷新后重试')); return; }
    } catch (error) { fail('装载世界', error); return; }
    reassertTimer = setInterval(() => {
      if (!starting && !running) { clearInterval(reassertTimer); reassertTimer = 0; return; }
      try { if (M.getUserEntries().length !== CFG.entries) loadFixture(list); } catch (error) { /* 下一拍再试 */ }
    }, 500);
    try {
      M.vplayCfg.on = CFG.videos > 0;
      M.vplayCfg.max = Math.max(2, Math.min(64, CFG.videos));
      M.vplayCfg.near = false;
      M.vplayCfg.loopSec = 12;
      M.vplaySyncLabels();
      M.diagToggle(true);
    } catch (error) { fail('设置视频/诊断', error); return; }
    /* 预热：等图片队列真的排空，别让前几秒量到的是解码而不是绘制 */
    const warmFrom = performance.now();
    for (;;) {
      const q = M.imgQueue ? M.imgQueue() : { need: 0, inflight: 0 };
      const spent = performance.now() - warmFrom;
      const cards = (M.hits && M.hits.length) || 0, all = M.getUserEntries().length;
      status('预热 ' + Math.round(spent / 1000) + ' 秒 · 世界 ' + all + ' 条 · 屏上 ' + cards + ' 张卡 · 待解码 ' + q.need + ' / 在途 ' + q.inflight + (hasVideo ? '' : ' · 无 MediaRecorder，视频卡只显示海报'));
      if ((spent >= WARM_MS && q.need + q.inflight === 0) || spent >= WARM_MAX_MS) break;
      await tween(400);
    }
    if (reassertTimer) { clearInterval(reassertTimer); reassertTimer = 0; }
    applyCameraPath(0);
    starting = false; running = true; prevTs = 0; elapsed = 0;
    status('开始采集 60 秒，相机按固定轨迹移动；期间请不要切走标签页（切走会暂停计时）。');
    requestAnimationFrame(collect);
  }

  M.perfBench = {
    total: () => CFG.entries, videos: () => CFG.videos, cfg: CFG,
    warmMs: WARM_MS, runMs: RUN_MS, start, stop: quit, samples: () => samples,
    results: () => ui.querySelector('#perf-bench-result').value,
    reset: () => { samples = []; ui.querySelector('#perf-bench-result').value = ''; }, report: null
  };
  status('默认档＝真实相册的样子（560px 缩略 / 回廊 / 500 条 / 15 视频）。');
})();
