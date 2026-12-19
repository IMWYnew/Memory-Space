/* == 06-disk.js == data/ 磁盘副本 + 两阶段读回（原 app.js:628-836）
   职责：apiBase / diskPing / diskPush / diskDelete / diskImport / updateStoreChip / migrateLegacy
   依赖：05（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 1.8 磁盘文件夹：data/年/月/日/条目 ---------------- */
/* 浏览器不能自己往项目目录里写文件，所以由 tools/serve.js 提供一个本地接口：
   页面通过 http://127.0.0.1:7788 打开时同源；用 file:// 打开时也允许（服务端开了 CORS）。 */
const DISK = { on: false, base: '', dir: 'data', checked: false, count: 0 };

/* 当前空间的 api 查询串：main 返回空（请求跟以前一模一样），其它返回 "&space=<id>"
   或者 "?space=<id>" —— 拼在已有查询串后面时用 sep='&'。 */
function diskQ(sep) {
  const sp = typeof spaceActiveId === 'string' ? spaceActiveId : 'main';
  if (sp === 'main') return '';
  return (sep || '?') + 'space=' + encodeURIComponent(sp);
}

function apiBase() {
  try {
    if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) return '/api';
  } catch (e) { /* ignore */ }
  return 'http://127.0.0.1:7788/api';
}

async function diskPing() {
  if (typeof fetch !== 'function') return false;
  try {
    const r = await fetch(apiBase() + '/ping', { cache: 'no-store' });
    if (!r.ok) throw new Error('bad status');
    const j = await r.json();
    DISK.on = !!(j && j.ok);
    DISK.count = (j && j.count) || 0;
  } catch (e) {
    DISK.on = false;
  }
  DISK.checked = true;
  updateStoreChip();
  return DISK.on;
}

/* 数据体检：只读。把「有条目目录没 entry.json / 记了文件但磁盘没有 / 磁盘上有却没记账」
   三类对不上账的地方拿回来给人看；服务端一个字都不删。 */
/* space 省略＝当前空间；体检要逐个空间问，所以允许显式传 */
async function diskAudit(space) {
  if (!DISK.on) return null;
  const q = space && space !== 'main' ? '?space=' + encodeURIComponent(space) : (space === 'main' ? '' : diskQ());
  try {
    const r = await fetch(apiBase() + '/audit' + q, { cache: 'no-store' });
    if (!r.ok) throw new Error('bad status');
    return await r.json();
  } catch (e) {
    return null;
  }
}

/* 磁盘元数据 + 本地元数据合成一份：同一个 mid 以磁盘为准（多了 url/posterURL），
   磁盘里没有的（P1~P3 只存浏览器的那种）原样留着，别把它洗掉。 */
function mergeVideos(fromDisk, local) {
  const lv = Array.isArray(local) ? local : [];
  const dv = Array.isArray(fromDisk) ? fromDisk : [];
  if (!dv.length) return lv.slice();
  return dv.map(v => Object.assign({}, lv.find(x => x && x.mid === v.mid) || {}, v));
}

/* 音频元数据：磁盘上有就用磁盘的（带 url），没有就沿用浏览器里的 */
function mergeAudio(fromDisk, local) {
  if (!fromDisk) return local || null;
  return Object.assign({}, (local && local.mid === fromDisk.mid) ? local : {}, fromDisk);
}

/* entry.json 里都写什么：diskPush（连原图）与 diskMeta（只改元数据）共用这一份，别写两遍 */
function diskEntryOf(rec) {
  return {
    id: rec.id, y: rec.y, m: rec.m, d: rec.d, type: rec.type,
    title: rec.title, body: rec.body, at: rec.at,
    tags: Array.isArray(rec.tags) ? rec.tags.slice(0, 12) : [],
    exif: rec.exif || null,          // 相机 / 镜头 / 坐标（有才写，别给每条都塞个空对象）
    links: Array.isArray(rec.links) ? rec.links.slice(0, LINK_MAX) : [],
    /* 音频只有一条：原片与波形封面同在 media/ 下 */
    audios: rec.audio && rec.audio.mid && rec.audio.file ? [{
      mid: rec.audio.mid, file: rec.audio.file || '',
      poster: rec.audio.poster || '', posterFile: rec.audio.posterFile || '',
      dur: Number(rec.audio.dur) || 0, mime: rec.audio.mime || 'audio/mpeg',
      name: rec.audio.name || '', w: rec.audio.w | 0, h: rec.audio.h | 0,
      /* 波形峰值也一起落盘：换机器 / 换浏览器读回来，卡片不用再解码整段就能画出波形 */
      peaks: (rec.audio.peaks && rec.audio.peaks.length)
        ? Array.prototype.map.call(rec.audio.peaks, v => Math.round((+v || 0) * 1000) / 1000) : []
    }] : [],
    /* 原片早就上传好了（diskMediaPut），这里只带文件名这类元数据 */
    videos: (rec.videos || []).map(v => ({
      mid: v.mid, file: v.file || '', poster: v.poster || '',
      posterFile: v.posterFile || '', w: v.w | 0, h: v.h | 0,
      dur: Number(v.dur) || 0, mime: v.mime || 'video/mp4', name: v.name || ''
    })).filter(v => v.mid && v.file)
  };
}

async function diskPush(rec) {
  if (window.__perfMode) return null;   // 基准页不落盘
  if (!DISK.on) return null;
  try {
    const photos = [];
    for (const im of rec.imgs || []) {
      if (!im.mid) continue;
      const m = await storeGetMedia(im.mid);
      if (!m || !m.blob) continue;
      photos.push({ dataUrl: await blobToDataURL(m.blob), mime: m.mime, name: m.name, w: m.w, h: m.h });
    }
    const r = await fetch(apiBase() + '/save' + diskQ(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entry: diskEntryOf(rec),
        photos
      })
    });
    const j = await r.json();
    if (!j || !j.ok) throw new Error((j && j.err) || '写入失败');
    DISK.count = (DISK.count || 0) + 1;
    updateStoreChip();
    return j.rel;
  } catch (e) {
    DISK.on = false;
    updateStoreChip();
    toast('磁盘没写上（' + (e.message || e) + '）· 已存进浏览器本地', true);
    return null;
  }
}

/* 只改元数据（批量打标签 / 改标题这类）：不带 photos，走 ?meta=1。
   别图省事改成调 diskPush —— 它会把每条的原图都读出来再 base64 传一遍，批量打五十张能卡半分钟。 */
async function diskMeta(rec) {
  if (window.__perfMode) return null;   // 基准页不落盘
  if (!DISK.on) return null;
  try {
    const r = await fetch(apiBase() + '/save' + diskQ() + '&meta=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry: diskEntryOf(rec), photos: [] })
    });
    const j = await r.json();
    if (!j || !j.ok) throw new Error((j && j.err) || '写入失败');
    return j.rel;
  } catch (e) {
    DISK.on = false;
    updateStoreChip();
    toast('磁盘没写上（' + (e.message || e) + '）· 浏览器里的改动还在', true);
    return null;
  }
}

/* 把一段视频/海报帧的原始字节交给本地服务：走二进制流，不 base64（200MB 的片子也能进） */
async function diskMediaPut(rec, mid, blob, ext) {
  if (window.__perfMode) return null;   // 基准页不落盘
  if (!DISK.on || !blob) return null;
  try {
    const q = '?y=' + rec.y + '&m=' + rec.m + '&d=' + rec.d + '&id=' + encodeURIComponent(rec.id) +
      '&mid=' + encodeURIComponent(mid) + '&ext=' + encodeURIComponent(ext || 'mp4') + diskQ('&');
    const r = await fetch(apiBase() + '/media-put' + q, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: blob
    });
    const j = await r.json();
    if (!j || !j.ok) throw new Error((j && j.err) || '上传失败');
    return j;
  } catch (e) { return null; }
}

async function diskDelete(id) {
  if (window.__perfMode) return false;   // 基准页不落盘
  if (!DISK.on) return false;
  try {
    const r = await fetch(apiBase() + '/delete' + diskQ(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    const j = await r.json();
    return !!(j && j.ok);
  } catch (e) { return false; }
}

/* 把 data/ 里已有的记忆读回页面。
   分两阶段，因为老写法是「每张照片都 fetch + 整幅解码 + 重缩略，全部做完才刷新一次」——
   101 张要 8 秒，而这 8 秒里画面上一直是「这里还是空的」，看着像卡死。
   ① 只读 /list 的元数据，先把无图卡片全部挂出来（毫秒级，界面立刻有事发生）
   ② 再逐张补图：已有缩略图的直接跳过（第二次启动≈0 成本），每张之后让出一帧，
      补好的图下一帧就被 cardImage 自动接上（url 变了 → 重建 slot → 入队），
      所以这里**不需要**再 rebuildUserLayer。 */
async function diskImport(quiet) {
  if (!DISK.on) return 0;
  let list = [];
  try {
    const r = await fetch(apiBase() + '/list' + diskQ(), { cache: 'no-store' });
    const j = await r.json();
    list = (j && j.entries) || [];
  } catch (e) { return 0; }
  if (!list.length) return 0;

  /* ── ① 骨架先行：标题/日期/条数先上去 ── */
  const fresh = [];
  for (const e of list) {
    const old = userEntries.find(x => x.id === e.id);
    const rec = recUpgrade({
      v: e.v, id: e.id, y: e.y, m: e.m, d: e.d, type: e.type, title: e.title, body: e.body, at: e.at,
      dir: e.dir,
      imgs: (old && Array.isArray(old.imgs)) ? old.imgs.slice() : [],
      /* 视频：磁盘上有就用磁盘的（带 url，换机器也放得出来），磁盘没有就沿用浏览器里的 */
      videos: mergeVideos(e.videos, old && old.videos),
      audio: mergeAudio(e.audio, old && old.audio),
      tags: normTags((old && old.tags && old.tags.length) ? old.tags : (e.tags || [])),
      exif: (old && old.exif) || e.exif || null,
      cover: (old && old.cover) || (e.audio ? { kind: 'audio' } : null),
      links: (typeof linkNorm === 'function' ? linkNorm(e.links, e.id) : (Array.isArray(e.links) ? e.links : []))
    });
    rec.photos = (e.photos || []).slice();
    /* 回收站里的条目，磁盘上当然还有 —— 但别把它复活成卡片，补图也跳过 */
    if (old && trashOf(old)) continue;
    const i = userEntries.findIndex(x => x.id === rec.id);
    if (i >= 0) userEntries[i] = rec; else userEntries.push(rec);
    fresh.push(rec);
  }
  rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
  bootImgs.all = fresh.reduce((n, r) => n + r.photos.length, 0);
  bootImgs.done = 0;
  bootImgs.eall = fresh.length;
  bootImgs.edone = 0;
  bootNote = `已挂上 ${fresh.length} 条 · 图片 0/${bootImgs.all}`;
  /* 卡片已经挂出来了：从这一刻起用户就能看、能点、能记 —— 别让补图把首屏钉在「正在读回」 */
  booting = false;
  if (!quiet) toast(`从 data/ 读回 ${fresh.length} 条记忆`);

  /* ── ② 逐张补图 ──
     两条跟手感有关的规矩：
     ① 进度按「条目」报，不按图片。屏幕上是一张张卡片：前面几条可能各带一堆图、后面几十条
        一张都没有 —— 只报图片数就会出现「卡片还剩三十张没图，进度条已经满了」，
        这正是「进度条和卡片数不同步、最后几十张瞬间加载好」的来历。
     ② 纯命中的图（blob 地址已在 urlCache、库里也查得到）不 await、不让帧，一口气过完；
        只有真要从磁盘 fetch + 解码 + 压图的那几张才让帧。慢的从来不是这几百次命中。 */
  let breatheAt = performance.now();
  const breathe = async () => {
    if (performance.now() - breatheAt < 8) return;      // 还在一帧预算里，接着干
    breatheAt = performance.now();
    await new Promise(r => setTimeout(r, 0));
  };
  for (const rec of fresh) {
    const imgs = [];
    let stored = false;                  // 真往库里存了新图才需要回写 entry.json
    for (let k = 0; k < rec.photos.length; k++) {
      const ph = rec.photos[k];
      const have = rec.imgs[k];
      /* 优先沿用条目里已有的 mid：库里查不到媒体时重存到同一个 mid，免得一张图攒出两份 */
      const mid = (have && have.mid) || ('d' + hashSeed((rec.dir || '') + '/' + ph.url).toString(36));
      /* 内存里已经造过 URL：直接复用，最省 —— 也不让帧，几百张这类图一秒能过完 */
      if (have && have.mid && urlCache.get(have.mid + ':thumb')) {
        imgs.push(have); bootImgs.done++; continue;
      }
      /* IDB 里早有这份媒体（上次存过）：造 URL 就走，不用重新解码 */
      if (DB.ok && have && have.mid) {
        let got = null;
        try { got = await storeGetMedia(have.mid); } catch (err) { got = null; }
        if (got && got.thumb) {
          urlCache.set(have.mid + ':thumb', URL.createObjectURL(got.thumb));
          /* 原图地址不在这里造：377 条记忆全造一遍就是几百兆 blob 一直活着，
             而且卡片根本不用它。查看模式会自己 mediaURL(mid,'orig') 按需取。 */
          imgs.push(have); bootImgs.done++; continue;
        }
      }
      try {
        const rr = await fetch(ph.url);
        const blob = await rr.blob();
        const im = await blobToImage(blob);
        const thumb = await shrinkToBlob(im, IMG_MAX);
        const tiny = await tinyOf(im);
        if (DB.ok) {
          await storePutMedia({
            id: mid, blob, thumb: thumb.blob, tiny: tiny && tiny.blob, w: im.naturalWidth, h: im.naturalHeight,
            tw: thumb.w, th: thumb.h, mime: blob.type || 'image/jpeg', name: ph.name || '', at: Date.now()
          });
          urlCache.set(mid + ':thumb', URL.createObjectURL(thumb.blob));
          if (tiny && tiny.blob) urlCache.set(mid + ':tiny', URL.createObjectURL(tiny.blob));
          /* 同上：原图地址按需再取，别在首屏补图时给几百张图各留一份 */
        }
        imgs.push({ mid: DB.ok ? mid : null, w: im.naturalWidth, h: im.naturalHeight,
          tw: thumb.w, th: thumb.h, name: ph.name || '' });
        stored = true;
      } catch (err) {
        if (have) imgs.push(have);          // 单张失败不影响整条，保留旧的
      }
      bootImgs.done++;
      rec.imgs = imgs.slice();              // 立刻生效：下一帧卡片就有这张图
      syncEntryImages(rec);                 // 光换 rec.imgs 不够，已挂的 en.images 也要接回来
      bootNote = `条目 ${bootImgs.edone + 1}/${bootImgs.eall} · 图片 ${bootImgs.done}/${bootImgs.all}`;
      await breathe();                          // 真干了活才让帧，别攥死主线程
    }
    if (rec.photos.length) {              // 没照片的条目别用空数组把已有图洗掉
      rec.imgs = imgs.filter(x => x.mid || x.w || x.url);
      syncEntryImages(rec);
    }
    delete rec.photos;
    /* 图全在库里、条目一个字段都没变时不再回写：377 条记忆每次开屏就省掉 377 次 IDB 事务 */
    if (DB.ok && stored) { try { await storePutEntry(rec); } catch (err) { /* ignore */ } }
    bootImgs.edone++;
    bootNote = `条目 ${bootImgs.edone}/${bootImgs.eall} · 图片 ${bootImgs.done}/${bootImgs.all}`;
    await new Promise(r => setTimeout(r, 0));
  }
  bootNote = `已读回 ${fresh.length} 条 · 图片 ${bootImgs.done}/${bootImgs.all}`;
  updateStoreChip();
  return fresh.length;
}

function updateStoreChip() {
  const el = $('storechip');
  if (!el) return;
  const on = DISK.on;
  el.textContent = on ? '磁盘 data/ 已连接' : '仅浏览器本地';
  el.title = on
    ? '新的记忆会同时写进项目里的 data/年/月/日/条目/（原图不压缩）'
    : '浏览器不能直接写文件夹：运行 node tools/serve.js 后刷新，或用「导出备份」';
  el.classList.toggle('on', on);
}

/* 旧的 localStorage 数据（只有 560 缩略图）搬进 IndexedDB，原图已经找不回来了 */
async function migrateLegacy(list) {
  const out = [];
  for (const rec of list || []) {
    const imgs = [];
    for (const im of rec.imgs || []) {
      if (!im || !im.url) continue;
      const blob = dataURLToBlob(im.url);
      if (!blob || !DB.ok) { imgs.push(im); continue; }
      try {
        const fm = await blobToImage(blob);
        const thumb = await shrinkToBlob(fm, IMG_MAX);
        const tiny = await tinyOf(fm);
        const mid = 'l' + hashSeed(rec.id + im.url.slice(-24)).toString(36);
        await storePutMedia({
          id: mid, blob, thumb: thumb.blob, tiny: tiny && tiny.blob, w: fm.naturalWidth, h: fm.naturalHeight,
          tw: thumb.w, th: thumb.h, mime: blob.type, name: '', at: Date.now()
        });
        imgs.push({ mid, w: fm.naturalWidth, h: fm.naturalHeight, tw: thumb.w, th: thumb.h });
      } catch (e) { imgs.push(im); }
    }
    const next = Object.assign({}, rec, { imgs });
    if (DB.ok) { try { await storePutEntry(next); } catch (e) { /* ignore */ } }
    out.push(next);
  }
  if (DB.ok && out.length) {
    try { localStorage.setItem(STORE_KEY + '.bak', localStorage.getItem(STORE_KEY) || ''); } catch (e) {}
  }
  return out;
}

