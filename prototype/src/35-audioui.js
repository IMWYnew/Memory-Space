/* == 35-audioui.js == 音频备忘的界面：录音键 / 详情页播放条 / 接线（原 33-audio.js 尾段）
   职责：auRec / auRecSupported / auRecInfo / auRecStart / auRecStop / auRecToggle / auPlayer* / wireAudio
   依赖：33-audio（auLabel / auCanvas / pushAudio / auSrcOf）、17-editor（draft / renderThumbs / syncType）、16-settings（toast）
   ============================================================ */

/* ---------------- 录音（麦克风） ----------------
   点「● 录音」开始，再点一次结束；录出来的东西走 pushAudio 存进草稿。
   浏览器不给权限 / 没有 MediaRecorder 时如实说一声，不假装在录。 */
const auRec = { on: false, mr: null, stream: null, chunks: [], t0: 0, timer: null };

function auRecSupported() {
  return !!(typeof MediaRecorder !== 'undefined' && navigator && navigator.mediaDevices &&
    navigator.mediaDevices.getUserMedia);
}

function auRecInfo(text, bad) {
  const el = $('c-recinfo');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('bad', !!bad);
}

function auRecCleanup() {
  if (auRec.timer) { clearInterval(auRec.timer); auRec.timer = null; }
  try { if (auRec.stream) auRec.stream.getTracks().forEach(t => t.stop()); } catch (e) { /* ignore */ }
  auRec.stream = null;
  auRec.mr = null;
  auRec.on = false;
  const b = $('c-rec');
  if (b) b.classList.remove('on');
}

async function auRecStart() {
  if (auRec.on) return false;
  if (!auRecSupported()) { auRecInfo('这个浏览器不能录音（没有麦克风接口）', true); return false; }
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    auRecInfo('没拿到麦克风权限：' + ((e && e.message) || e), true);
    return false;
  }
  auRec.stream = stream;
  auRec.chunks = [];
  auRec.t0 = Date.now();
  let mr = null;
  try {
    mr = new MediaRecorder(stream);
  } catch (e) {
    auRecCleanup();
    auRecInfo('这个浏览器录不了音（MediaRecorder 起不来）', true);
    return false;
  }
  auRec.mr = mr;
  auRec.on = true;
  const b = $('c-rec');
  if (b) b.classList.add('on');
  mr.ondataavailable = ev => { if (ev && ev.data && ev.data.size) auRec.chunks.push(ev.data); };
  mr.onstop = async () => {
    const ms = Date.now() - auRec.t0;
    const chunks = auRec.chunks.slice();
    const mime = (mr && mr.mimeType) || 'audio/webm';
    auRecCleanup();
    auRecInfo('');
    if (!chunks.length) { auRecInfo('什么都没录到', true); return; }
    const blob = new Blob(chunks, { type: mime });
    const name = '录音-' + auLabel(ms / 1000).replace(':', '分') + '秒.webm';
    let file = null;
    try { file = new File([blob], name, { type: mime }); }
    catch (e) { file = blob; file.name = name; }
    auRecInfo('正在生成波形…');
    try {
      const a = await pushAudio(file);
      draft.audio = a;
      draft.type = 'audio';
      renderThumbs(); syncType();
      auRecInfo('录好了 · ' + (auLabel(a.dur) || (ms / 1000).toFixed(0) + ' 秒'));
    } catch (e) {
      auRecInfo('录音保存失败：' + ((e && e.message) || e), true);
    }
  };
  try { mr.start(); } catch (e) {
    auRecCleanup();
    auRecInfo('开始录音失败：' + ((e && e.message) || e), true);
    return false;
  }
  auRec.timer = setInterval(() => {
    const sec = (Date.now() - auRec.t0) / 1000;
    auRecInfo('● 录音中 ' + Math.floor(sec) + ' 秒（再点一次结束）');
  }, 250);
  auRecInfo('● 录音中 0 秒（再点一次结束）');
  return true;
}

function auRecStop() {
  if (!auRec.on || !auRec.mr) return false;
  try { auRec.mr.stop(); } catch (e) { auRecCleanup(); }
  return true;
}

function auRecToggle() {
  return auRec.on ? auRecStop() : auRecStart();
}

/* ---------------- 详情页的播放条 ----------------
   用一个共享的 <audio>：同一时间只放一条，换条目就换 src。
   卡片上的波形只是封面，真正的解码在这里发生。 */
const auPlayer = { el: null, id: '' };

function auPlayerEl() {
  if (auPlayer.el) return auPlayer.el;
  const el = $('au-el');
  if (!el) return null;
  auPlayer.el = el;
  el.addEventListener('ended', () => {
    const b = $('au-play');
    if (b) b.textContent = '▶';
  });
  return el;
}

function auPlayerLoad(en) {
  const el = auPlayerEl();
  const a = auCoverOf(en);
  const box = $('d-audio');
  const play = $('au-play');
  if (!el || !box) return false;
  if (!a) {
    box.hidden = true;
    auPlayerStop();
    return false;
  }
  box.hidden = false;
  const src = auSrcOf(a) || '';
  if (auPlayer.id !== (a.mid || src)) {
    auPlayer.id = a.mid || src;
    try { el.src = src; } catch (e) { /* ignore */ }
    el.load && el.load();
  }
  const durEl = $('au-dur');
  if (durEl) durEl.textContent = auLabel(a.dur) || '';
  return true;
}

function auPlayerStop() {
  const el = auPlayer.el || $('au-el');
  if (el && el.pause) { try { el.pause(); } catch (e) {} }
  const b = $('au-play');
  if (b) b.textContent = '▶';
}

function auPlayerToggle() {
  const el = auPlayerEl();
  if (!el) return false;
  if (el.paused) {
    const p = el.play && el.play();
    if (p && p.catch) p.catch(() => {});
    const b = $('au-play');
    if (b) b.textContent = '⏸';
    return true;
  }
  try { el.pause(); } catch (e) {}
  const b = $('au-play');
  if (b) b.textContent = '▶';
  return false;
}

/* ---------------- 查看模式里的播放 ----------------
   卡片点开之后，那张波形图就是唱片：点画面播放/暂停，←→ 跳 5 秒，[ ] 变速。
   进度条是独立的一层（#v-aprog），不塞进 #v-img —— 它会跟着缩放，读数就糊了。
   1.6.1 之前查看模式里对音频完全没有动作，所以"只有波形图、按什么都不响"。 */
const auView = { el: null, mid: '', en: null };

function auViewEl() {
  if (auView.el) return auView.el;
  const el = $('v-audio');
  if (!el) return null;
  auView.el = el;
  ['timeupdate', 'play', 'pause', 'ended', 'loadedmetadata', 'seeked'].forEach(t => {
    if (el.addEventListener) el.addEventListener(t, auViewPaint);
  });
  return el;
}

/* 把「放到哪了」写回进度条；没有元数据时退回 entry 里记的时长 */
function auViewPaint() {
  const el = auView.el;
  const a = (auView.en && auView.en.audio) || null;
  const dur = Number(el && el.duration) > 0 ? Number(el.duration) : ((a && Number(a.dur)) || 0);
  const t = Number(el && el.currentTime) || 0;
  const bar = $('v-aprog-bar');
  if (bar && bar.style) bar.style.width = dur > 0 ? Math.max(0, Math.min(100, (t / dur) * 100)).toFixed(2) + '%' : '0%';
  const lab = $('v-aprog-t');
  if (lab) lab.textContent = dur > 0 ? (auLabel(t) + ' / ' + auLabel(dur)) : (auLabel(t) || '0:00');
  return { t: t, dur: dur };
}

/* 打开/切换条目时调：挂地址 + 自动播；不是音频就把进度条收起来 */
function auViewSync(en) {
  const a = (en && en.audio) || null;
  const el = auViewEl();
  const box = $('v-aprog');
  if (!a || !el) {
    if (box) { box.hidden = true; box.classList.remove('on'); }
    return null;
  }
  auView.en = en;
  if (box) { box.hidden = false; box.classList.add('on'); }
  const key = a.mid || a.url || '';
  if (auView.mid !== key) {
    auView.mid = key;
    const src = auSrcOf(a) || '';
    if (src) {
      try { el.src = src; } catch (e) { /* 老浏览器 */ }
      auViewApplyRate();
      try {
        const p = el.play ? el.play() : null;
        if (p && p.catch) p.catch(() => {});        // 自动播放被拦：等用户点一下画面
      } catch (e) { /* 测试替身没有 play() */ }
    } else if (a.mid) {
      mediaURL(a.mid, 'orig');                      // 原片还没读出来：下一帧再试
    }
  }
  auViewPaint();
  return el;
}

function auViewApplyRate() {
  const el = auViewEl();
  const r = (typeof vidRate === 'function') ? vidRate() : 1;   // 和视频共用「播放速度」这个偏好
  if (el) { try { el.playbackRate = r; } catch (e) { /* 忽略 */ } }
  return r;
}

function auViewToggle() {
  const el = auViewEl();
  if (!el) return false;
  if (el.paused) {
    auViewApplyRate();
    try {
      const p = el.play && el.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* 忽略 */ }
    return true;
  }
  try { el.pause(); } catch (e) { /* 忽略 */ }
  return false;
}

/* 跳 ±秒：到头就停在头，别把 currentTime 写成负数（Chrome 会抛） */
function auViewSeek(d) {
  const el = auViewEl();
  if (!el) return 0;
  const a = (auView.en && auView.en.audio) || null;
  const dur = Number(el.duration) > 0 ? Number(el.duration) : ((a && Number(a.dur)) || 0);
  const want = (Number(el.currentTime) || 0) + (Number(d) || 0);
  const t = Math.max(0, dur > 0 ? Math.min(dur, want) : want);
  try { el.currentTime = t; } catch (e) { /* 忽略 */ }
  auViewPaint();
  return t;
}

function auViewPlaying() { const el = auViewEl(); return !!(el && !el.paused); }

/* 关掉查看模式：暂停 + 清地址（不清会一直在后台解码） */
function auViewClose() {
  const el = auView.el;
  auView.mid = '';
  auView.en = null;
  const box = $('v-aprog');
  if (box) { box.hidden = true; box.classList.remove('on'); }
  if (!el) return false;
  try { if (el.pause) el.pause(); } catch (e) { /* 忽略 */ }
  try {
    if (el.removeAttribute) el.removeAttribute('src');
    if (el.load) el.load();
  } catch (e) { /* 忽略 */ }
  return true;
}

/* ---------------- 接线 ---------------- */
(function wireAudio() {
  const play = $('au-play');
  if (play && play.addEventListener) play.addEventListener('click', () => auPlayerToggle());
  const el = $('au-el');
  if (el && el.addEventListener) {
    el.addEventListener('timeupdate', () => {
      const t = $('au-time');
      if (t) t.textContent = auLabel(el.currentTime) || '0:00';
      const bar = $('au-pos');
      if (bar) {
        const d = Number(el.duration) || 0;
        bar.style.width = d > 0 ? Math.min(100, (el.currentTime / d) * 100) + '%' : '0%';
      }
    });
    el.addEventListener('play', () => { const b = $('au-play'); if (b) b.textContent = '⏸'; });
    el.addEventListener('pause', () => { const b = $('au-play'); if (b) b.textContent = '▶'; });
  }
  const rec = $('c-rec');
  if (rec && rec.addEventListener) rec.addEventListener('click', () => { auRecToggle(); });
  const afile = $('c-afile');
  if (afile && afile.addEventListener) {
    afile.addEventListener('change', async e => {
      const f = e.target && e.target.files && e.target.files[0];
      if (e.target) e.target.value = '';
      if (!f) return;
      if (!isAudioFile(f)) { auRecInfo('这个文件不是音频', true); return; }
      auRecInfo('正在读音频…');
      try {
        draft.audio = await pushAudio(f);
        draft.type = 'audio';
        renderThumbs(); syncType();
        auRecInfo('加好了 · ' + (auLabel(draft.audio.dur) || f.name));
      } catch (err) { auRecInfo('读不出来：' + ((err && err.message) || err), true); }
    });
  }
  const openPick = () => { const f = $('c-afile'); if (f && f.click) f.click(); };
  ['c-apick', 'c-apick2'].forEach(id => {
    const b = $(id);
    if (b && b.addEventListener) b.addEventListener('click', openPick);
  });
})();