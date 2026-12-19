/* == 05-idb.js == 原图存 IndexedDB + mediaURL 重试（原 app.js:451-627）
   职责：idbOpen / idbReq / blobToImage / shrinkToBlob / mediaURL / imageURLOf / entryImageURL / refreshOpenImages / pushMedia / storePhoto
   依赖：04（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 1.7 原图：IndexedDB 存原图，缩略图只用于画卡片 ----------------
   以前把图压到 560 就存起来，查看模式一放大就糊。现在：
   · 原图（Blob）进 IndexedDB 的 media 表，卡片永远只画 560 的缩略图
   · 查看模式 / 详情照片位要「原图」，从 IDB 里取出来转 blob URL，取到之前先显示缩略图
   · IndexedDB 不可用（个别浏览器的 file://）时自动退回旧办法：只存缩略图         */

/* 库名随空间走：main 用老库 memchain，其它用 memchain.<id>（见 01-core 的 spaceDbName） */
/* 2：多了 'hash'（内容哈希 → mid）这张表（1.7.0 做内容去重的产物，1.7.1 起不再写入；
   表留着是因为**已经升到 2 的库不能用 version 1 再打开**（VersionError），降版本会让整个相册打不开）。
   以后要加表就继续 +1，open 时 onupgradeneeded 只补缺的表，
   老库升级上来原来的 entries / media 一张不丢。 */
const DB_VER = 2;
const DB = { ok: false, db: null };
let memMode = 'ls';                 // 'idb' | 'ls'
/* 首屏读回状态：读回期间空态画「正在读回…」而不是「这里还是空的」，
   并把进度写进 bootNote —— 让人看着卡片一张张亮起来，而不是对着黑屏猜 */
let booting = true;
let bootNote = '';
/* done/all 数「图片」，edone/eall 数「条目」。进度条按条目走 —— 屏幕上看到的是一张张卡片，
   按图片数会跟眼睛对不上（前面几条可能各带一堆图，后面几十条一张都没有）。 */
const bootImgs = { done: 0, all: 0, edone: 0, eall: 0 };
/* 读回链路最近一次错误。以前它只落在控制台里 —— 用户看到的永远是「正在读回来」，
   我们看到的永远是"一切正常"。现在它会被画到画布上，截图就能带走。 */
let bootErr = '';
function msgOf(e) {
  if (!e) return '未知错误';
  if (typeof e === 'string') return e;
  return (e && e.message) || String(e);
}
/* 给可能永不落地的 await 装一道闸：超时当失败，让 booting 一定能收尾。
   典型场景：某个标签页占着 IDB 版本回滚、fetch 半连接、Image 解码永不 finish。 */
function withTimeout(p, ms, tag) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error((tag || '操作') + '超时（' + ms + 'ms）'));
    }, ms);
    Promise.resolve(p).then(v => {
      if (settled) return;
      settled = true; clearTimeout(timer); resolve(v);
    }, e => {
      if (settled) return;
      settled = true; clearTimeout(timer); reject(e);
    });
  });
}
/* 兜住没人 catch 的异常（含后面模块顶层抛错）：
   至少把 booting 放掉，让人还能记东西 —— 页面绝不能因为一次读回失败就变只读。 */
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('error', ev => {
    bootErr = msgOf(ev && (ev.message || ev.error));
    booting = false;
  });
  window.addEventListener('unhandledrejection', ev => {
    bootErr = 'Promise 未处理：' + msgOf(ev && ev.reason);
    booting = false;
  });
}
const urlCache = new Map();         // mid:kind → blob URL（null = 正在取）
const imgCache2 = imgCache;         // 卡片缩略图缓存（保持原名给外部用）

let idbPromise = null;
function idbOpen() {
  if (typeof indexedDB === 'undefined' || !indexedDB) return Promise.resolve(false);  // 环境里压根没有
  if (DB.ok && DB.db) return Promise.resolve(true);      // 已经开过，别重复 open
  if (idbPromise) {                                       // 并发调用共用同一次 open
    return idbPromise.then(v => { if (v && DB.db) DB.ok = true; return v; });
  }
  idbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) { resolve(false); return; }
    let req;
    // open() 自己就抛（隐私模式、配额耗尽）：这是意外，交给 bootStore 的 catch 红字说明，
    // 不要静悄悄降级成「只有浏览器本地」——那会让用户以为只是不支持
    try { req = indexedDB.open(spaceDbName(spaceActiveId), DB_VER); }
    catch (e) { idbPromise = null; reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'id' });
      /* 内容去重表：id 就是内容摘要（"字节数-sha256"），mid 指向 media 里那份原图 */
      if (!db.objectStoreNames.contains('hash')) db.createObjectStore('hash', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      DB.db = req.result; DB.ok = true; memMode = 'idb';
      /* 别的标签页要开新版本时会先请我们让路；不让路就是 onblocked，那边会静默降级成
         「只有浏览器本地」，照片全退回 data URL。收到通知就关连接，让升级照常进行。 */
      DB.db.onversionchange = () => {
        try { DB.db.close(); } catch (e) { /* 已经关了 */ }
        DB.ok = false; DB.db = null; idbPromise = null; memMode = 'ls';
        if (typeof toast === 'function') toast('这个空间的数据库被另一页升级了，请刷新本页');
      };
      resolve(true);
    };
    req.onerror = () => { idbPromise = null; resolve(false); };
    req.onblocked = () => { idbPromise = null; resolve(false); };
  });
}
/* 只给冒烟测试用：清掉上次 open 的结论，好重测「没有库 / 打不开 / 打开抛错」几条路 */
function idbReset() {
  /* 切空间时前一个库必须真的关掉：不关的话它一直占着连接，删库/换库都容易被阻塞 */
  try { if (DB.db) DB.db.close(); } catch (e) { /* 已经关了 */ }
  idbPromise = null; DB.ok = false; DB.db = null; memMode = 'ls';
}

function idbReq(store, mode, make) {
  return new Promise((resolve, reject) => {
    /* 基准页只读不写：合成负载只活在内存里，退出即消失（见 perf-guard.js） */
    if (window.__perfMode && mode === 'readwrite') { resolve(true); return; }
    if (!DB.ok) { reject(new Error('IndexedDB 不可用')); return; }
    let t;
    try { t = DB.db.transaction(store, mode); } catch (e) { reject(e); return; }
    let r;
    try { r = make(t.objectStore(store)); } catch (e) { reject(e); return; }
    if (r && typeof r === 'object' && 'onsuccess' in r) {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('IndexedDB 请求失败'));
    } else {
      t.oncomplete = () => resolve(true);
      t.onerror = () => reject(t.error || new Error('IndexedDB 事务失败'));
    }
  });
}
const storeAllEntries = () => idbReq('entries', 'readonly', s => s.getAll());
const storePutEntry = rec => idbReq('entries', 'readwrite', s => s.put(rec));
const storeDelEntry = id => idbReq('entries', 'readwrite', s => s.delete(id));
const storePutMedia = m => idbReq('media', 'readwrite', s => s.put(m));
const storeGetMedia = id => idbReq('media', 'readonly', s => s.get(id));
const storeDelMedia = id => idbReq('media', 'readwrite', s => s.delete(id));
const storePutHash = row => idbReq('hash', 'readwrite', s => s.put(row));
const storeGetHash = id => idbReq('hash', 'readonly', s => s.get(id));
const storeDelHash = id => idbReq('hash', 'readwrite', s => s.delete(id));

function dataURLToBlob(url) {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(url || '');
  if (!m) return null;
  const mime = m[1] || 'image/jpeg';
  if (m[2]) {
    const bin = atob(m[3]);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type: mime });
  }
  return new Blob([decodeURIComponent(m[3])], { type: mime });
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error('读取失败'));
    fr.readAsDataURL(blob);
  });
}

function blobToImage(blob) {
  return new Promise((resolve, reject) => {
    const u = URL.createObjectURL(blob);
    const im = new Image();
    im.onload = () => { resolve(im); };
    im.onerror = () => { URL.revokeObjectURL(u); reject(new Error('解码失败')); };
    im.src = u;
  });
}

/* 等比缩到长边 ≤ max，返回 Blob（原图仍留着，这只是给卡片用的小图） */
function shrinkToBlob(im, max) {
  const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
  const s = Math.min(1, max / Math.max(iw, ih));
  const cw = Math.max(1, Math.round(iw * s)), ch = Math.max(1, Math.round(ih * s));
  const cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  cv.getContext('2d').drawImage(im, 0, 0, cw, ch);
  return new Promise(resolve => {
    if (cv.toBlob) cv.toBlob(b => resolve({ blob: b, w: cw, h: ch }), 'image/jpeg', IMG_QUALITY);
    else resolve({ blob: dataURLToBlob(cv.toDataURL('image/jpeg', IMG_QUALITY)), w: cw, h: ch });
  });
}

/* 取某个 mid 的可用 URL：thumb 用于卡片，orig 用于查看模式。
   取不到（还没解码完）就先返回 null，下一帧再问 —— 画布是每帧重绘的，不用回调。 */
const urlMissAt = new Map();       // mid:kind → 上次查库落空的时间（限速重试，别每帧都砸 IDB）
/* blob 地址是有上限的：一个空间几百条记忆 × 缩略图+原图，不设上限光地址表就能吃掉几百兆。
   Map 的插入序就是 LRU 序：命中一次就挪到队尾，超限就从队头 revoke。

   上限不能写死成 240：一个空间 377 条记忆时，光"每张卡的缩略图"就要 377 个地址，
   固定 240 等于永远有一百多张在外面排队 —— 每帧 urlTrim 都 revoke 一个马上又要画的
   地址，下一帧再读库 + createObjectURL 重建，重建完还得重新解码。F3 里
   「rec url」涨到二十几万、帧率掉到 25 却「over 0/60」就是这么来的：JS 绘制本身没超时，
   时间全花在 revoke/重建/解压这些不记在 draw 里的活上。
   现在按空间规模留位置：全部卡片的缩略图 + 远景档 + 余量。 */
const URL_CACHE_MIN = 240;         // 下限（空空间按 240 起，和旧行为一致）
function urlCacheCap() {
  const n = (typeof userEntries !== 'undefined' && userEntries && userEntries.length) ? userEntries.length : 0;
  return Math.max(URL_CACHE_MIN, n * 2 + 128);   // ×2 = thumb + tiny 两档
}
let urlEvicted = 0;                // 累计 revoke 条数（F3 角标看它涨不涨）

/* 这个地址还被谁攥着？攥着的绝不能 revoke：
   ①常驻快照（27-resident 打包进去的 urlCache/imgCache 里的同一个字符串）；
   ②正在播或暂停待续的视频段（24-vplay 的 slot.el.src）；
   ③查看模式里正显示的那张图（#v-img 的 background）。 */
function urlPinned(u) {
  if (!u || typeof u !== 'string') return true;
  if (u.indexOf('blob:') !== 0) return true;         // data: 之类的不是我们造的，别碰
  if (typeof spaceResident !== 'undefined' && spaceResident && spaceResident.forEach) {
    let hit = false;
    spaceResident.forEach(c => {
      if (hit || !c || !c.url || !c.url.forEach) return;
      c.url.forEach(v => { if (v === u) hit = true; });
    });
    if (hit) return true;
  }
  if (typeof vplay !== 'undefined' && vplay && vplay.slots) {
    for (const s of vplay.slots) { if (s && s.mid && s.el && s.el.src === u) return true; }
  }
  const im = (typeof $ === 'function') ? $('v-img') : null;
  if (im && im.style && String(im.style.backgroundImage || '').indexOf(u) >= 0) return true;
  return false;
}

/* 命中即续命：挪到队尾 */
function urlTouch(k) {
  if (!urlCache.has(k)) return undefined;
  const u = urlCache.get(k);
  urlCache.delete(k);
  urlCache.set(k, u);
  return u;
}

/* 超限就回收队头（被攥着的跳过）。
   先收 `:orig`：卡片只吃 thumb/tiny，原图是查看模式才要的，一条原图的内存顶几十张缩略图，
   而它往往在启动补图时被顺手造出来、之后一直没被用过。一轮收不够再按 LRU 收别的。 */
function urlTrim() {
  const cap = urlCacheCap();
  if (urlCache.size <= cap) return 0;
  let n = 0;
  const keys = Array.from(urlCache.keys());
  for (let pass = 0; pass < 2 && urlCache.size > cap; pass++) {
    for (let i = 0; i < keys.length && urlCache.size > cap; i++) {
      const k = keys[i];
      if (!urlCache.has(k)) continue;
      const isOrig = k.slice(-5) === ':orig';
      if (pass === 0 ? !isOrig : isOrig) continue;     // 第一轮只收原图，第二轮只收别的
      const u = urlCache.get(k);
      if (u && urlPinned(u)) continue;
      urlCache.delete(k);
      urlMissAt.delete(k);
      if (u && typeof u === 'string' && u.indexOf('blob:') === 0) {
        try { URL.revokeObjectURL(u); urlEvicted++; } catch (e) { /* 忽略 */ }
      }
      n++;
    }
  }
  return n;
}
function mediaURL(mid, kind) {
  const k = mid + ':' + (kind || 'thumb');
  if (urlCache.has(k)) return urlTouch(k);          // 命中挪到队尾，算"刚用过"
  const missAt = urlMissAt.get(k) || 0;
  if (missAt && Date.now() - missAt < 800) return null;   // 刚查过还没有：等一会儿再问
  urlCache.set(k, null);
  storeGetMedia(mid).then(m => {
    /* 库里还没有这份媒体（比如磁盘导入的阶段②还没把它写进去）：把 null 撤掉，
       过 800ms 允许重试。老写法在这里 return，缓存里留下永久的 null → 图片再也不出现。 */
    /* tiny 档：新记录有自己的 128px；老记录退回 thumb，并且把同一个地址也记到 thumb 键上，
       免得同一张图解码两遍 */
    const blob = m ? ((kind === 'orig' ? m.blob : (kind === 'tiny' ? (m.tiny || m.thumb) : m.thumb)) || m.blob || m.thumb) : null;
    if (!blob) {
      urlCache.delete(k);
      urlMissAt.set(k, Date.now());
      return;
    }
    urlMissAt.delete(k);
    let u = null;
    try { u = URL.createObjectURL(blob); } catch (e) { /* 忽略 */ }
    if (u) {
      urlCache.set(k, u);
      if (kind === 'tiny' && !(m && m.tiny)) { urlCache.set(mid + ':thumb', u); urlMissAt.delete(mid + ':thumb'); }
    }
    urlTrim();                                     // 新地址进来顺手收一次
    refreshOpenImages();
  }).catch(() => { urlCache.delete(k); urlMissAt.set(k, Date.now()); });
  return null;
}

/* 一条记忆该显示的图：优先索引 IDB 里的（thumb/orig），退回旧 data URL */
/* 取第 i 张图的地址：mid 优先（原图/缩略图各一份缓存），没有就退回 data URL */
function imageURLOf(en, i, kind) {
  const im = en && en.images && en.images[i || 0];
  if (im && im.mid) {
    const u = mediaURL(im.mid, kind || 'thumb');
    if (u) return u;
  }
  return (im && im.url) || ((i || 0) === 0 && en && en.img) || null;
}
function entryImageURL(en, kind) { return imageURLOf(en, 0, kind); }

/* 原图到手了就换掉正在显示的那张（详情面板 / 查看模式） */
function refreshOpenImages() {
  if (viewer.open && viewer.en && viewer.en.video) {     // 视频放的是元素，不是背景图
    const v = vidViewSync(viewer.en);                    // 原片刚读出来：正好这时候挂上
    if (v) applyViewer();
    return;
  }
  if (viewer.open && viewer.en) {
    const u = entryImageURL(viewer.en, 'orig');
    const im = $('v-img');
    if (u && im) { im.style.background = `#06080f url("${u}") center/contain no-repeat`; viewer.imgURL = u; }
  }
  if (state.entry) {
    const u = entryImageURL(state.entry, 'orig');
    const ph = $('d-photo');
    if (u && ph && $('detail') && $('detail').classList && $('detail').classList.contains('on')) {
      ph.style.background = `#06080f url("${u}") center/cover no-repeat`;
    }
  }
}

/* ---------------- 存照片 ----------------
   一张照片 = 'media' 表一行（原图 + 缩略图 + tiny 档），mid 是新造的。
   不做内容去重：用户要的是「重复就重复」，省掉算摘要与查表这一趟，行为也最笨最可预期。
   'hash' 空表仍然留在库里（见 DB_VER 的注释），只是没人写它。 */
async function storePhoto(blob, opt) {
  const o = opt || {};
  const mid = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  await storePutMedia({
    id: mid, blob, thumb: o.thumb || null, tiny: o.tiny || null,
    w: o.w || 0, h: o.h || 0, tw: o.tw || 0, th: o.th || 0,
    mime: o.mime || (blob && blob.type) || 'image/jpeg', name: o.name || '', at: Date.now()
  });
  return { mid, w: o.w || 0, h: o.h || 0, tw: o.tw || 0, th: o.th || 0 };
}

/* 把 File 变成 {mid, w, h, tw, th}，原图 + 缩略图都落进 IDB（重复的照片直接复用旧 mid） */
async function pushMedia(file) {
  const im = await fileToImage(file);
  const orig = file instanceof Blob ? file : dataURLToBlob(im.src);
  const thumb = await shrinkToBlob(im, IMG_MAX);
  const tiny = await tinyOf(im);
  const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
  const got = await storePhoto(orig, {
    thumb: thumb.blob, tiny: tiny && tiny.blob, w, h, tw: thumb.w, th: thumb.h,
    mime: (orig && orig.type) || 'image/jpeg', name: (file && file.name) || ''
  });
  const mid = got.mid;
  if (!urlCache.get(mid + ':thumb')) urlCache.set(mid + ':thumb', URL.createObjectURL(thumb.blob));
  urlCache.set(mid + ':orig', URL.createObjectURL(orig));
  if (tiny && tiny.blob) urlCache.set(mid + ':tiny', URL.createObjectURL(tiny.blob));
  urlTrim();          // 一次导入几十张时别把原图地址一直攒着（超限先收 :orig）
  return { mid, w, h, tw: thumb.w, th: thumb.h };
}

