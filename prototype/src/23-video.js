/* == 23-video.js == 视频当封面：读元数据、抓海报帧、原片进 IndexedDB（原 app.js:—）
   职责：isVideoFile / mmss / videoDims / grabPoster / vidLoad / pushVideo / vidCoverOf / vidPosterURL
   依赖：03 的 IMG_MAX、05 的 storePutMedia / urlCache（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
const VID_RE = /\.(mp4|m4v|webm|mov|ogv|mkv)$/i;
const VID_MIME = /^video\//;
/* 一段视频超过这个就不收：浏览器配额撑不住，解码也会卡（设置里没有开关，先写死） */
const VID_MAX_BYTES = 200 * 1024 * 1024;
/* 海报帧取第几秒：短片取 10%，长片最多 0.3 秒，避开一开头的黑场 */
const VID_SEEK = 0.3;
/* 读一段视频最多等这么久（编码不支持时 <video> 只会一直不吭声） */
const VID_TIMEOUT = 12000;

function isVideoFile(f) {
  return !!f && (VID_MIME.test(f.type || '') || VID_RE.test(f.name || ''));
}

/* 秒 → "0:07" / "1:15"：卡片角标和放大视图都用它 */
function mmss(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return Math.floor(s / 60) + ':' + pad2(s % 60);
}

/* <video> 说出自己的尺寸和时长才算真的读到了；读不出（编码不支持）就返回 null */
function videoDims(el) {
  if (!el) return null;
  const w = el.videoWidth | 0, h = el.videoHeight | 0, dur = Number(el.duration);
  if (!w || !h || !isFinite(dur) || dur <= 0) return null;
  return { w, h, dur };
}

/* 把当前帧画到一张 IMG_MAX 长边的 canvas 上：后面 toBlob 成 jpeg 当海报 */
function grabPoster(el) {
  const m = videoDims(el);
  if (!m) return null;
  try {
    const cv = document.createElement('canvas');
    const s = Math.min(1, IMG_MAX / Math.max(m.w, m.h));
    cv.width = Math.max(1, Math.round(m.w * s));
    cv.height = Math.max(1, Math.round(m.h * s));
    const g = cv.getContext('2d');
    if (!g) return null;
    g.drawImage(el, 0, 0, cv.width, cv.height);
    return { canvas: cv, w: cv.width, h: cv.height };
  } catch (e) {
    return null;                      // 有的编码能播但 drawImage 抛 SecurityError
  }
}

/* 挂一个临时 <video>，等元数据 + seek 到海报帧；结束一定 revoke blob URL */
function vidLoad(file) {
  return new Promise(resolve => {
    const el = document.createElement('video');
    el.muted = true;
    el.playsInline = true;
    el.preload = 'metadata';
    const url = URL.createObjectURL(file);
    let done = false;
    const fin = ok => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ el, url, ok });
    };
    const timer = setTimeout(() => fin(false), VID_TIMEOUT);
    el.onerror = () => fin(false);
    el.onloadeddata = () => {
      const m = videoDims(el);
      if (!m) return fin(false);
      try { el.currentTime = Math.min(VID_SEEK, m.dur * 0.1); } catch (e) { fin(true); }
    };
    /* 有的容器 seek 不生效（不触发 seeked）：loadeddata 之后再兜一次底 */
    el.onseeked = () => fin(true);
    el.onloadedmetadata = () => setTimeout(() => fin(!!videoDims(el)), 800);
    el.src = url;
  });
}

/* 视频落库：原片 + 海报帧都进 media 表（海报单独一个 id，卡片直接拿它当缩略图） */
async function pushVideo(file) {
  if (!file) throw new Error('没有文件');
  if (isVideoFile(file) === false) throw new Error('不是视频');
  if (file.size > VID_MAX_BYTES) throw new Error('视频太大');
  const got = await vidLoad(file);
  const m = videoDims(got.el);
  const post = m ? grabPoster(got.el) : null;
  try { URL.revokeObjectURL(got.url); } catch (e) { /* 哑然 */ }
  got.el = null;
  if (!got.ok || !m) throw new Error('读不出来');

  const mid = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  let posterMid = null, posterBlob = null;
  if (post) {
    try {
      posterBlob = await new Promise(r => post.canvas.toBlob(r, 'image/jpeg', 0.82));
    } catch (e) { posterBlob = null; }
  }
  if (posterBlob) {
    posterMid = mid + 'p';
    await storePutMedia({
      id: posterMid, kind: 'poster', blob: posterBlob, thumb: posterBlob,
      w: post.w, h: post.h, tw: post.w, th: post.h,
      mime: 'image/jpeg', name: '', at: Date.now()
    });
    urlCache.set(posterMid + ':thumb', URL.createObjectURL(posterBlob));
    urlCache.set(posterMid + ':orig', URL.createObjectURL(posterBlob));
  }
  await storePutMedia({
    id: mid, kind: 'video', blob: file, thumb: posterBlob,
    w: m.w, h: m.h, dur: m.dur,
    mime: file.type || 'video/mp4', name: file.name || '', at: Date.now()
  });
  urlCache.set(mid + ':orig', URL.createObjectURL(file));
  return {
    mid: mid, poster: posterMid, w: m.w, h: m.h, dur: m.dur,
    mime: file.type || 'video/mp4', name: file.name || ''
  };
}

/* 卡片封面是哪个视频（P1 只认第一段；以后要换封面再扩展 cover） */
function vidCoverOf(en) {
  return (en && Array.isArray(en.videos) && en.videos[0]) || null;
}

/* 删卡时把视频原片和海报帧一起清掉：一段 100MB 的原片留在库里就是永久占位 */
function delVideoMedia(en) {
  const vs = (en && Array.isArray(en.videos)) ? en.videos : [];
  for (const v of vs) {
    if (v.poster) {
      storeDelMedia(v.poster).catch(() => {});
      urlCache.delete(v.poster + ':thumb');
      urlCache.delete(v.poster + ':orig');
    }
    if (v.mid) {
      storeDelMedia(v.mid).catch(() => {});
      urlCache.delete(v.mid + ':orig');
      urlCache.delete(v.mid + ':thumb');
    }
  }
}

/* 卡片没真图时后退到海报帧：先当缩略图查，查不到自然返回 null，下一帧再试。
   浏览器里的 IndexedDB 被清过（换机器、清站点数据）时，退回磁盘上那份海报帧。 */
function vidPosterURL(en) {
  const v = vidCoverOf(en);
  if (!v) return null;
  return (v.poster && mediaURL(v.poster, 'thumb')) || v.posterURL || null;
}

/* 原片的地址：IndexedDB 里的 blob 优先（本地、快），没有就用磁盘上的 url（P4 落过盘） */
function vidSrcOf(meta) {
  if (!meta) return null;
  return mediaURL(meta.mid, 'orig') || meta.url || null;
}

/* 把这条记忆里的视频原片 + 海报帧都搬到 data/ 下；返回真的上传成功的段数。
   先上传再 diskPush，这样 entry.json 里记的 file 一定是磁盘上真有的。 */
async function vidUpload(rec) {
  if (!rec || !rec.videos || !rec.videos.length) return 0;
  if (typeof DISK === 'undefined' || !DISK.on) return 0;
  let n = 0;
  for (const v of rec.videos) {
    if (!v || !v.mid) continue;
    if (v.file && v.url) { n++; continue; }
    let m = null;
    try { m = await storeGetMedia(v.mid); } catch (e) { m = null; }
    if (!m || !m.blob) continue;
    const ext = ((v.mime || m.blob.type || 'video/mp4').split('/')[1] || 'mp4').replace('quicktime', 'mov');
    const r = await diskMediaPut(rec, v.mid, m.blob, ext);
    if (!r) continue;
    v.file = r.file;
    /* 服务端直接给了完整地址：主线是 /api/media/2026/…，别的空间是 /api/media/<id>/2026/… */
    v.url = r.url || ('/api/media/' + r.rel + '/' + r.file);
    /* 海报帧也落一份：不清浏览器数据、换台机器也还有封面 */
    if (v.poster) {
      let pm = null;
      try { pm = await storeGetMedia(v.poster); } catch (e) { pm = null; }
      const pb = pm && (pm.thumb || pm.blob);
      if (pb) {
        const rp = await diskMediaPut(rec, v.poster, pb, 'jpg');
        if (rp) { v.posterFile = rp.file; v.posterURL = rp.url || ('/api/media/' + rp.rel + '/' + rp.file); }
      }
    }
    n++;
  }
  return n;
}
/* ================= 12.5 放大视图里的播放器（P2） =================
   卡片上只有一张海报帧；点卡片右下角的▶或详情面板的画面进来，这里才真解码原片。
   倍速五档，选过的记在 localStorage('mem.playRate')，下次打开还是那个速度。
   短片（≤12s）循环，长片放完就停住——不然一段 3 分钟的片子会一直从头再来。 */
const VID_RATES = [0.5, 0.75, 1, 1.5, 2, 2.5];
const VID_RATE_KEY = 'mem.playRate';
const VID_LOOP_SEC = 12;
/* 放大视图里那个 <video>：一个就够（同一时间只放一条），换条目时换 src */
const vidView = { el: null, box: null, mid: '', en: null };

function vidRate() {
  let r = 1;
  try { r = parseFloat(localStorage.getItem(VID_RATE_KEY) || '1'); } catch (e) { r = 1; }
  return VID_RATES.indexOf(r) >= 0 ? r : 1;
}
function vidRateLabel(r) { return (r || 1).toFixed(1) + '×'; }
/* 倍速变了：写进 localStorage + 立刻作用到正在放的这个元素 + 刷新下面那排胶囊 */
function vidSetRate(r) {
  const v = VID_RATES.indexOf(r) >= 0 ? r : 1;
  try { localStorage.setItem(VID_RATE_KEY, String(v)); } catch (e) { /* 隐私模式 */ }
  const el = vidView.el;
  if (el) { try { el.playbackRate = v; } catch (e) { /* 还没加载 */ } }
  vidRateChips();
  return v;
}
function vidCycleRate(dir) {
  const i = VID_RATES.indexOf(vidRate());
  const n = VID_RATES.length;
  return vidSetRate(VID_RATES[((i + (dir || 1)) % n + n) % n]);
}
/* 底部那排 0.5× 1.0× …：只在看视频时出现 */
function vidRateChips() {
  const box = $('v-rate');
  if (!box) return;
  const on = !!(viewer.open && viewer.en && viewer.en.video);
  box.hidden = !on;
  box.style.display = on ? 'flex' : 'none';
  if (!on) return;
  const cur = vidRate();
  const html = VID_RATES.map(r =>
    `<b class="v-rate${r === cur ? ' on' : ''}" data-r="${r}">${vidRateLabel(r)}</b>`).join('');
  if (box.innerHTML !== html) box.innerHTML = html;
}
/* 惰性造元素：第一次看视频才创建，之后复用（换 src 比重建便宜） */
function vidViewEnsure() {
  if (vidView.el) return vidView.el;
  const box = $('viewer');
  if (!box || typeof document.createElement !== 'function') return null;
  const v = document.createElement('video');
  v.id = 'v-video';
  v.setAttribute('playsinline', '');
  v.setAttribute('preload', 'auto');
  v.controls = false;
  /* 视频放进一个壳里，拖动/缩放只作用于壳。
     直接把 transform 写在 <video> 上时，Windows 的硬件叠加层会把画面留在原地 ——
     现象就是"拖的是视频层底下的黑底，画面自己不动"。套一层普通 div 就跟着走了。 */
  const wrap = document.createElement('div');
  wrap.id = 'v-vwrap';
  if (wrap.appendChild) wrap.appendChild(v);
  if (box.appendChild) box.appendChild(wrap);
  vidView.box = wrap;
  vidView.el = v;
  return v;
}
/* 打开某条视频：换 src、按倍速播、按短片/长片决定 loop */
function vidViewSync(en) {
  const v = vidViewEnsure();
  const meta = en && en.video;
  if (!v || !meta) return null;
  const wb = vidView.box;
  if (wb) { wb.hidden = false; wb.style.display = 'block'; }
  v.hidden = false;
  v.style.display = 'block';
  if (vidView.mid !== meta.mid || v.src === '' || v.src === undefined) {
    vidView.mid = meta.mid;
    vidView.en = en;
    const url = vidSrcOf(meta);
    if (url) {
      try { v.src = url; } catch (e) { /* 老浏览器 */ }
      try { v.playbackRate = vidRate(); } catch (e) { /* 忽略 */ }
      v.loop = (meta.dur || 0) <= VID_LOOP_SEC;
      try {
        const p = v.play ? v.play() : null;
        if (p && p.catch) p.catch(() => {});        // 自动播放被拦：等用户点一下
      } catch (e) { /* 没 play() 的环境（测试替身） */ }
    } else {
      /* 原片还没从 IndexedDB 读出来：先留着海报帧，下一帧再看 */
      mediaURL(meta.mid, 'orig');
    }
  } else {
    vidView.en = en;
  }
  return v;
}
/* 关掉放大视图：暂停 + 把 src 清掉（不清会一直在后台解码占内存） */
function vidViewClose() {
  const v = vidView.el;
  vidView.mid = '';
  vidView.en = null;
  if (!v) return false;
  try { if (v.pause) v.pause(); } catch (e) { /* 忽略 */ }
  v.hidden = true;
  v.style.display = 'none';
  const wb = vidView.box;
  if (wb) { wb.hidden = true; wb.style.display = 'none'; }
  try { v.removeAttribute('src'); if (v.load) v.load(); } catch (e) { /* 忽略 */ }
  return true;
}
/* 点画面 / 空格：播放 ⇄ 暂停 */
function vidViewToggle() {
  const v = vidView.el;
  if (!v || v.hidden) return false;
  try {
    if (v.paused) { const p = v.play ? v.play() : null; if (p && p.catch) p.catch(() => {}); return true; }
    if (v.pause) v.pause();
    return false;
  } catch (e) { return false; }
}
/* 下载原片（放大视图右上角的 ⤓ 对视频也管用） */
function downloadVideo(en) {
  const meta = en && en.video;
  if (!meta) return Promise.resolve(false);
  return storeGetMedia(meta.mid).then(m => {
    if (!m || !m.blob) { toast('这条视频的原片没找到'); return false; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(m.blob);
    const base = zipSafe(en.date || `${en.y}${pad2(en.m)}${pad2(en.d)}`) + '-' + zipSafe((en.title || '视频').slice(0, 20));
    const ext = (meta.mime || m.blob.type || 'video/mp4').split('/')[1] || 'mp4';
    a.download = base + '.' + (ext === 'quicktime' ? 'mov' : ext);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('已下载原片');
    return true;
  }).catch(() => { toast('这条视频的原片没找到'); return false; });
}
/* 那排倍速胶囊的点击 */
(function wireVidRate() {
  const box = $('v-rate');
  if (!box || !box.addEventListener) return;
  box.addEventListener('click', e => {
    let t = e.target;
    while (t && !(t.dataset && t.dataset.r !== undefined)) t = t.parentNode;
    if (!t || !t.dataset || t.dataset.r === undefined) return;
    e.stopPropagation();
    vidSetRate(parseFloat(t.dataset.r));
    if (viewer.en && viewer.en.video) viewerRender();
  });
})();
