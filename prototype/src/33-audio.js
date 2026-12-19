/* == 33-audio.js == 音频备忘：解码取波形 / 封面 / 入库存盘 / 传磁盘（原 app.js 之后新增）
   职责：isAudioFile / auExtOf / auLabel / auPeaks / auCanvas / auDecode / pushAudio / auCoverOf / auSrcOf / auPosterURL / delAudioMedia / auUpload
   依赖：03-media（IMG_MAX）、05-idb（storePutMedia / urlCache）、06-disk（diskMediaPut）、16-settings（toast）
   ============================================================ */

const AU_RE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba|webm|amr|3gp)$/i;
const AU_MIME = /^audio\//;
/* 一段音频超过这个就不收：浏览器配额与解码都扛不住（和视频同一个思路） */
const AU_MAX_BYTES = 80 * 1024 * 1024;
/* 波形封面画多宽（也是落库的 JPEG 尺寸，560 长边跟缩略图一致） */
const AU_WAVE_W = 560;
const AU_WAVE_H = 315;

function isAudioFile(f) {
  return !!f && (AU_MIME.test(f.type || '') || AU_RE.test(f.name || ''));
}

/* mime → 落盘扩展名：音频的 mime 五花八门，落盘只留白名单里的 */
function auExtOf(mime, name) {
  const m = String(mime || '').toLowerCase();
  if (/ogg/.test(m)) return 'ogg';
  if (/opus/.test(m)) return 'opus';
  if (/wav/.test(m)) return 'wav';
  if (/flac/.test(m)) return 'flac';
  if (/aac/.test(m)) return 'aac';
  if (/mp4|m4a/.test(m)) return 'm4a';
  if (/webm/.test(m)) return 'webm';
  if (/mpeg|mp3/.test(m)) return 'mp3';
  const hit = /\.([a-z0-9]{2,5})$/i.exec(String(name || ''));
  return hit ? hit[1].toLowerCase() : 'mp3';
}

/* 秒 → "1:23"；没有时长就返回空串（卡片上不印 ♪ 0:00） */
function auLabel(dur) {
  const d = Number(dur);
  if (!isFinite(d) || d <= 0) return '';
  return mmss(d);
}

/* 从解码后的 AudioBuffer 里抽 n 个峰值（0~1，已归一化）——
   纯函数，不碰 DOM，smoke 里可以直接喂一个假 buffer 验。 */
function auPeaks(buf, n) {
  const N = Math.max(8, Math.min(2000, (n | 0) || 240));
  const out = new Float32Array(N);
  if (!buf) return out;
  const len = buf.length | 0;
  if (!len) return out;
  const chs = Math.max(1, Math.min(8, buf.numberOfChannels | 0 || 1));
  let peak = 0;
  for (let c = 0; c < chs; c++) {
    let data = null;
    try { data = buf.getChannelData(c); } catch (e) { data = null; }
    if (!data || !data.length) continue;
    const step = len / N;
    for (let i = 0; i < N; i++) {
      const s = Math.floor(i * step);
      const e = Math.min(len, Math.max(s + 1, Math.floor((i + 1) * step)));
      let mx = 0;
      for (let k = s; k < e; k++) {
        const v = data[k] < 0 ? -data[k] : data[k];
        if (v > mx) mx = v;
      }
      if (mx > out[i]) out[i] = mx;
      if (mx > peak) peak = mx;
    }
  }
  if (peak > 0) for (let i = 0; i < N; i++) out[i] = out[i] / peak;
  return out;
}

/* 没有波形（解码失败 / 还没读完）时的占位：一段细密的假波形，别让封面是空白 */
function auFakePeaks(seed) {
  const N = 160;
  const out = new Float32Array(N);
  let x = (seed | 0) || 1;
  for (let i = 0; i < N; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    const r = (x / 0x7fffffff);
    const env = Math.sin((i / N) * Math.PI);        /* 两头收窄，看着像一段话 */
    out[i] = Math.max(0.06, r * env * 0.9);
  }
  return out;
}

/* 波形封面：深色底 + 居中镜像波形 + 右下角时长 + 中间一个 ♪ */
function auCanvas(peaks, dur, label) {
  try {
    const cv = document.createElement('canvas');
    cv.width = AU_WAVE_W;
    cv.height = AU_WAVE_H;
    const g = cv.getContext('2d');
    if (!g) return null;
    const W = cv.width, H = cv.height;
    const bg = g.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0a1020');
    bg.addColorStop(1, '#141a2e');
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    const pk = peaks && peaks.length ? peaks : auFakePeaks(7);
    const n = pk.length;
    const mid = H * 0.52;
    const amp = H * 0.29;
    const bw = Math.max(1, Math.floor(W / n));
    const gap = bw > 2 ? 1 : 0;
    const grad = g.createLinearGradient(0, mid - amp, 0, mid + amp);
    grad.addColorStop(0, 'rgba(168,214,255,.95)');
    grad.addColorStop(0.5, 'rgba(126,176,255,.98)');
    grad.addColorStop(1, 'rgba(196,178,255,.9)');
    g.fillStyle = grad;
    for (let i = 0; i < n; i++) {
      const h = Math.max(2, pk[i] * amp);
      const x = (i / n) * W;
      g.fillRect(x, mid - h, Math.max(1, bw - gap), h * 2);
    }
    g.fillStyle = 'rgba(10,16,32,.55)';
    g.beginPath();
    g.arc(W - 26, 26, 17, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#cfe4ff';
    g.font = '600 18px system-ui,sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('♪', W - 26, 27);
    const lab = auLabel(dur);
    if (lab) {
      g.textAlign = 'right';
      g.textBaseline = 'alphabetic';
      g.fillStyle = 'rgba(226,238,255,.92)';
      g.font = '600 20px ui-monospace,Consolas,monospace';
      g.fillText(lab, W - 16, H - 16);
    }
    const ttl = String(label || '').trim().slice(0, 24);
    if (ttl) {
      g.textAlign = 'left';
      g.fillStyle = 'rgba(200,216,240,.8)';
      g.font = '400 16px system-ui,sans-serif';
      g.fillText(ttl, 16, H - 16);
    }
    return cv;
  } catch (e) {
    return null;
  }
}

/* 真的解码一遍：失败就返回 null（浏览器不支持这个编码），调用方退回假波形 */
function auDecode(file) {
  return new Promise(resolve => {
    let AC = null;
    try { AC = window.AudioContext || window.webkitAudioContext; } catch (e) { AC = null; }
    if (!AC || typeof file.arrayBuffer !== 'function') { resolve(null); return; }
    let ac = null;
    try { ac = new AC(); } catch (e) { resolve(null); return; }
    const done = v => {
      try { if (ac && ac.close) ac.close(); } catch (e) { /* ignore */ }
      resolve(v);
    };
    try {
      file.arrayBuffer().then(ab => {
        const copy = ab.slice(0);
        ac.decodeAudioData(copy, buf => {
          if (!buf) { done(null); return; }
          done({ peaks: auPeaks(buf, AU_WAVE_W / 2), dur: Number(buf.duration) || 0 });
        }, () => done(null));
      }, () => done(null));
    } catch (e) { done(null); }
  });
}

/* 后台补算真波形（不挡着用户）：
   解码整段 → 重画封面 → 覆盖 media 表里的 poster → 换掉 urlCache 里的旧地址 →
   把 peaks / dur 写回还活着的条目，并落一次 entry.json。失败就保持占位波形。 */
async function auRefine(mid, posterMid, file, label) {
  let got = null;
  try { got = await auDecode(file); } catch (e) { got = null; }
  if (!got) return null;
  const cv = auCanvas(got.peaks, got.dur, label);
  let blob = null;
  if (cv && cv.toBlob) {
    try { blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82)); } catch (e) { blob = null; }
  }
  if (blob && posterMid) {
    try {
      await storePutMedia({
        id: posterMid, kind: 'poster', blob: blob, thumb: blob,
        w: cv.width, h: cv.height, tw: cv.width, th: cv.height,
        mime: 'image/jpeg', name: '', at: Date.now()
      });
      /* 旧地址先撤掉再塞新的：卡片下一帧就会用新封面重画 */
      const old1 = urlCache.get(posterMid + ':thumb');
      const old2 = urlCache.get(posterMid + ':orig');
      urlCache.delete(posterMid + ':thumb');
      urlCache.delete(posterMid + ':orig');
      try { if (old1) URL.revokeObjectURL(old1); } catch (e) { /* ignore */ }
      try { if (old2) URL.revokeObjectURL(old2); } catch (e) { /* ignore */ }
      urlCache.set(posterMid + ':thumb', URL.createObjectURL(blob));
      urlCache.set(posterMid + ':orig', URL.createObjectURL(blob));
    } catch (e) { /* 封面存不进去就只更新 peaks */ }
  }
  const hit = (world.entries || []).filter(e => e.audio && (e.audio.mid === mid || (posterMid && e.audio.poster === posterMid)))[0];
  if (hit) {
    hit.audio.peaks = got.peaks;
    hit.audio.dur = got.dur;
    hit.audio.refining = false;
    imgCache.delete(hit.id);        /* 丢掉占位封面的图，逼它下一帧重取 */
    try { if (typeof persistEntries === 'function') persistEntries(); } catch (e) { /* ignore */ }
    try { if (typeof refreshOpenImages === 'function') refreshOpenImages(); } catch (e) { /* ignore */ }
  }
  return got;
}

/* 音频落库：原片 + 波形封面都进 media 表（封面单独一个 mid，卡片直接拿它当图） */
async function pushAudio(file) {
  if (!file) throw new Error('没有文件');
  if (!isAudioFile(file)) throw new Error('不是音频');
  if (file.size > AU_MAX_BYTES) throw new Error('音频太大');
  const mid = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  /* 这里不再 await 整段解码 —— 一小时的 mp3 解一次要好几秒，人就在那儿干等。
     先拿文件大小编一条形状还行的占位波形把卡片做出来，真波形交给 auRefine() 后台补。 */
  const dur = 0;
  const peaks = auFakePeaks(file.size || 1);
  const cv = auCanvas(peaks, dur, (file.name || '').replace(/\.[^.]+$/, ''));
  let posterBlob = null;
  if (cv && cv.toBlob) {
    try { posterBlob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82)); } catch (e) { posterBlob = null; }
  }
  let posterMid = null;
  if (posterBlob) {
    posterMid = mid + 'p';
    try {
      await storePutMedia({
        id: posterMid, kind: 'poster', blob: posterBlob, thumb: posterBlob,
        w: cv.width, h: cv.height, tw: cv.width, th: cv.height,
        mime: 'image/jpeg', name: '', at: Date.now()
      });
      urlCache.set(posterMid + ':thumb', URL.createObjectURL(posterBlob));
      urlCache.set(posterMid + ':orig', URL.createObjectURL(posterBlob));
    } catch (e) { posterMid = null; }
  }
  let stored = mid;
  try {
    await storePutMedia({
      id: mid, kind: 'audio', blob: file, thumb: posterBlob,
      w: 0, h: 0, dur: dur, mime: file.type || 'audio/mpeg', name: file.name || '', at: Date.now()
    });
    urlCache.set(mid + ':orig', URL.createObjectURL(file));
  } catch (e) { stored = null; }
  const live = stored ? null : (() => { try { return URL.createObjectURL(file); } catch (e) { return null; } })();
  /* 后台补真波形：解完就把封面换掉、把 peaks 写回活着的条目，卡片下一帧就是真波形 */
  const label = (file.name || '').replace(/\.[^.]+$/, '');
  try { auRefine(mid, posterMid, file, label).catch(() => {}); } catch (e) { /* 后台失败不影响这张卡 */ }
  return {
    mid: stored, poster: posterMid, dur: dur, peaks: peaks, refining: true,
    mime: file.type || 'audio/mpeg', name: file.name || '',
    w: AU_WAVE_W, h: AU_WAVE_H,
    url: live || undefined,
    posterURL: posterMid ? undefined : (posterBlob ? URL.createObjectURL(posterBlob) : undefined)
  };
}

function auCoverOf(en) { return (en && en.audio) || null; }

/* 原片地址：IndexedDB 的 blob 优先，其次磁盘 url，最后是临时 blob */
function auSrcOf(audio) {
  if (!audio) return null;
  if (audio.mid) { const u = mediaURL(audio.mid, 'orig'); if (u) return u; }
  return audio.url || null;
}

/* 波形封面地址：同一条路（磁盘上的 posterURL 兜底） */
function auPosterURL(en) {
  const a = auCoverOf(en);
  if (!a) return null;
  if (a.poster) { const u = mediaURL(a.poster, 'thumb'); if (u) return u; }
  return a.posterURL || null;
}

/* 删卡 / 摘掉音频时把原片和封面一起清掉 */
function delAudioMedia(en) {
  const a = auCoverOf(en);
  if (!a) return false;
  if (a.mid) {
    storeDelMedia(a.mid).catch(() => {});
    urlCache.delete(a.mid + ':orig');
    urlCache.delete(a.mid + ':thumb');
  }
  if (a.poster) {
    storeDelMedia(a.poster).catch(() => {});
    urlCache.delete(a.poster + ':thumb');
    urlCache.delete(a.poster + ':orig');
  }
  return true;
}

/* 把音频原片 + 波形封面搬到 data/ 下；先上传再 diskPush，entry.json 里记的 file 才一定存在 */
async function auUpload(rec) {
  const a = rec && rec.audio;
  if (!a || typeof DISK === 'undefined' || !DISK.on) return 0;
  if (a.file && a.url) return 1;
  let blob = null;
  try { const m = a.mid ? await storeGetMedia(a.mid) : null; blob = (m && m.blob) || a.blob || null; } catch (e) { blob = null; }
  if (!blob) return 0;
  const ext = auExtOf(a.mime, a.name);
  const r = await diskMediaPut(rec, a.mid || ('a' + hashSeed(String(rec.id) + (a.name || ''))), blob, ext);
  if (!r) return 0;
  a.file = r.file;
  a.url = r.url || ('/api/media/' + r.rel + '/' + r.file);
  if (a.poster) {
    let pm = null;
    try { pm = await storeGetMedia(a.poster); } catch (e) { pm = null; }
    const pb = pm && (pm.thumb || pm.blob);
    if (pb) {
      const rp = await diskMediaPut(rec, a.poster, pb, 'jpg');
      if (rp) { a.posterFile = rp.file; a.posterURL = rp.url || ('/api/media/' + rp.rel + '/' + rp.file); }
    }
  }
  return 1;
}
