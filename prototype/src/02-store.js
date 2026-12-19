/* == 02-store.js == 本地条目：读回、挂到月份、骨架反推（原 app.js:117-231）
   职责：loadUserEntries / saveUserEntries / attachEntry / recount / syncSkeleton / rebuildUserLayer / syncEntryImages
   依赖：01（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* 记录的 schema 版本（entry.json 的 v、localStorage 的 v、备份包里的 v 都按这个理解）。
   加字段就加在这里 —— 读本地 / 读磁盘 / 导备份三条路都过一遍 recUpgrade，
   不要在每个读取点各写一份「缺什么补什么」，那是 1.6.1 之前 attachEntry 漏掉
   rec.audio、整类音频卡全废的来路。 */
const REC_SCHEMA = 2;
const REC_TYPES = ['photo', 'video', 'audio', 'diary', 'event', 'note'];

function recUpgrade(rec) {
  if (!rec || typeof rec !== 'object' || !rec.id) return null;
  const out = rec;
  const v = Number(rec.v) || 1;
  if (!Array.isArray(out.imgs)) out.imgs = [];
  if (!Array.isArray(out.videos)) out.videos = [];
  if (!Array.isArray(out.audios)) out.audios = [];
  /* v1：只存过 rec.audio 这一个对象；v2：audios[] + audio 两份都对得上 */
  if (!out.audio && out.audios[0]) out.audio = out.audios[0];
  if (out.audio && !out.audios.length) out.audios = [out.audio];
  if (REC_TYPES.indexOf(out.type) < 0) {
    out.type = out.audio ? 'audio' : out.videos.length ? 'video' : out.imgs.length ? 'photo' : 'diary';
  }
  if (!Array.isArray(out.tags)) out.tags = normTags(out.tags);
  if (!out.at) out.at = 0;
  if (v < REC_SCHEMA) out.v = REC_SCHEMA;
  return out;
}

function loadUserEntries() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.map(recUpgrade).filter(Boolean) : [];
  } catch (e) { storageOk = false; return []; }
}
function saveUserEntries(list) {
  if (window.__perfMode) return true;   // 基准页不落盘（合成负载会假装存过）
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
    return true;
  } catch (e) { return false; }   // 多半是配额满了
}
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 1e9;
}

/* 把一条记录挂进它所属的月份（不重算汇总，留给 recount） */
function attachEntry(rec) {
  const mo = world.months.find(x => x.y === rec.y && x.m === rec.m);
  if (!mo) return null;
  const imgs = Array.isArray(rec.imgs) ? rec.imgs.filter(x => x && (x.url || x.mid)) : [];
  const en = {
    id: rec.id, type: rec.type || 'diary',
    title: rec.title || '', body: rec.body || '',
    tags: normTags(rec.tags),
    y: rec.y, m: rec.m, d: rec.d,
    date: `${rec.y}.${pad2(rec.m)}.${pad2(rec.d)}`,
    seed: rec.seed || hashSeed(rec.id),
    hue: hueOf(rec.y),
    month: mo, idx: 0,
    exif: rec.exif || null,
    img: rec.img || (imgs[0] && (imgs[0].url || null)) || null,
    imgW: rec.imgW || (imgs[0] && imgs[0].w) || 4,
    imgH: rec.imgH || (imgs[0] && imgs[0].h) || 3,
    images: imgs,
    /* 视频卡：images 为空，封面靠 en.videos[0].poster（见 23-video.js 的 vidPosterURL） */
    videos: Array.isArray(rec.videos) ? rec.videos.filter(v => v && v.mid) : [],
    /* 音频备忘：一条卡最多一段。1.6.1 之前这里漏了这个字段 —— 卡片画不出波形、
       ♪ 角标不出现、详情里没有播放条、查看模式点了也不响，全是因为 en.audio 一直是 null。
       磁盘导入的条目带的是 rec.audio（06-disk 的 mergeAudio），备份里可能是 audios[0]，两种都认。 */
    audio: (rec.audio && (rec.audio.mid || rec.audio.url)) ? rec.audio
      : (Array.isArray(rec.audios) && rec.audios[0] ? rec.audios[0] : null),
    /* 连线：37-brainlink.js 在本文件之后加载，链接规范化函数用 typeof 守卫 */
    links: (typeof linkNorm === 'function' ? linkNorm(rec.links, rec.id) : (Array.isArray(rec.links) ? rec.links.slice() : [])),
    user: true
  };
  en.video = en.videos[0] || null;
  mo.entries.push(en);
  mo.future = false;
  return en;
}

/* 排序 + 重算 idx + 重算月/季/年计数（任何增删改之后都要走一遍） */
function recount() {
  world.months.forEach(mo => {
    mo.entries.sort((a, b) => (a.d - b.d) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    mo.entries.forEach((en, i) => { en.idx = i; });
    mo.count = mo.entries.length;
    delete mo.pileOrder;            // 位次缓存作废，下次进堆叠按新条目重排
    delete mo.pileAnim;
    delete mo.weeks;                // 周分段缓存同样作废，下次展开按新条目重分
  });
  world.years.forEach(yr => {
    yr.count = 0;
    yr.quarters.forEach(q => { q.count = 0; });
    yr.months.forEach(mo => {
      yr.count += mo.count;
      const qt = yr.quarters.find(x => x.q === mo.q);   // 季度节点可能因为没数据而缺席
      if (qt) qt.count += mo.count;
    });
  });
  world.entries = world.months.reduce((arr, mo) => arr.concat(mo.entries), []);
  monthPeak = 0;                    // 亮度基准跟着内容量变
  return world.entries.length;
}

/* 骨架跟着数据走：本地数据的"年-月"集合一变，就重建骨架 + 重跑布局。
   集合没变时不动 world —— 否则加一条内容就会把镜头和选中状态全抖掉。 */
let worldKey = '';
/* world 被重建过几次：读回是 await 出来的，万一这期间用户已经新建/删过条目，
   那次读回就是过期快照，拿它覆盖会把刚做的事抹掉（切空间的空库尤其明显）。 */
let worldRev = 0;
function skeletonKey(list) {
  const s = new Set();
  (list || []).forEach(r => { if (r && r.y && r.m) s.add(+r.y * 100 + +r.m); });
  return Array.from(s).sort((a, b) => a - b).join(',');
}
function syncSkeleton() {
  const k = skeletonKey(userEntries);
  if (k === worldKey) return false;          // 一开始 worldKey/数据都是空的，不用重建
  worldKey = k;
  world = buildWorld(userEntries);
  layout();
  // 旧骨架里的月份/年份引用全部作废：退回总览，别留悬空引用
  state.level = 'all'; state.year = null; state.month = null; state.entry = null;
  hideDetail();
  return true;
}

/* 用户层整体重建：先把上次挂上去的摘掉，再按存储重新挂 —— 增删改都走这条路，不会挂重 */
function rebuildUserLayer() {
  worldRev += 1;
  const rebuilt = syncSkeleton();          // 年月集合变了就先重建骨架
  if (!rebuilt) world.months.forEach(mo => { mo.entries = []; });   // 骨架没变：只把条目摘干净重挂
  userEntries.forEach(r => { if (!trashOf(r)) attachEntry(r); });
  const n = recount();
  if (rebuilt) { updateStats(); buildTimeline(); markTimeline(); renderCrumb(); }
  return n;
}

/* 磁盘导入是"先挂无图卡片、再逐张补图"，补完的图写在 rec.imgs 上；但 attachEntry 建 en 时
   已经把 rec.imgs 过滤成一份新数组挂到 en.images 上了。所以补完必须把这份接回去，
   否则卡片和详情都查不到 mid —— 偏偏增删一条记忆会整体 rebuild，于是"删一下图就出来了"。 */
function syncEntryImages(rec) {
  if (!rec || !rec.id) return null;
  const imgs = Array.isArray(rec.imgs) ? rec.imgs.filter(x => x && (x.url || x.mid)) : [];
  const en = world.entries.find(x => x.id === rec.id);
  if (!en) return null;
  en.images = imgs;
  if (imgs[0]) {
    if (imgs[0].url) en.img = imgs[0].url;
    if (imgs[0].w) { en.imgW = imgs[0].w; en.imgH = imgs[0].h; }
  }
  const slot = imgCache.get(en.id);          // 占位/失败过的缓存作废，下一帧按新 URL 重排
  if (slot && slot.state !== 'ready') imgCache.delete(en.id);
  else if (slot) slot.next = null;           // 换档中的后台那份按旧图算的，一并丢掉
  return en;
}

/* ---------------- 回收站 ---------------- */
/* 删卡只打标记，条目、图片、视频都还留在原处 —— 这样「还原」不用重读磁盘，
   而「彻底删除」才真的动 IndexedDB 与 data/。别处读 userEntries 时统一用 trashOf 过滤。 */
function trashOf(rec) { return !!(rec && rec.dead && rec.dead.at); }
function liveEntries() { return userEntries.filter(r => r && r.id && !trashOf(r)); }
function trashEntries() {
  return userEntries.filter(r => r && r.id && trashOf(r))
    .sort((a, b) => (b.dead.at || 0) - (a.dead.at || 0));
}
function trashCount() { return trashEntries().length; }
/* 只打标记，不落盘 —— 落不落盘、怎么落由调用方决定 */
function trashMark(rec, why) {
  if (!rec) return false;
  rec.dead = { at: Date.now(), why: why || '' };
  return true;
}
/* 还原：去掉标记，卡片自己会回到原来的年 / 季 / 月里 */
async function trashRestore(id) {
  const rec = userEntries.find(r => r && r.id === id);
  if (!rec || !trashOf(rec)) return false;
  delete rec.dead;
  if (DB.ok) { try { await storePutEntry(rec); } catch (e) {} }
  saveUserEntries(userEntries);
  rebuildUserLayer();
  updateStats(); buildTimeline(); markTimeline();
  return true;
}
/* 彻底删除：这一步才真的抹掉条目与媒体（图片 blobs、视频、data/ 里的目录） */
async function trashPurge(id) {
  const i = userEntries.findIndex(r => r && r.id === id);
  if (i < 0 || !trashOf(userEntries[i])) return false;
  const rec = userEntries[i];
  const imgs = Array.isArray(rec.imgs) ? rec.imgs.slice() : [];
  userEntries.splice(i, 1);
  saveUserEntries(userEntries);
  if (DB.ok) {
    try { await storeDelEntry(rec.id); } catch (e) {}
    for (const im of imgs) if (im && im.mid) { try { await storeDelMedia(im.mid); } catch (e) {} }
    try { delVideoMedia(rec); } catch (e) {}
  }
  try { diskDelete(rec.id); } catch (e) {}
  rebuildUserLayer();
  updateStats(); buildTimeline(); markTimeline();
  return true;
}
/* 清空回收站：先摘数组再逐条真删 —— 中间被打断也不会留下「看不见又删不掉」的半截状态 */
async function trashEmpty() {
  const gone = trashEntries();
  if (!gone.length) return 0;
  userEntries = userEntries.filter(r => !trashOf(r));
  saveUserEntries(userEntries);
  if (DB.ok) {
    for (const rec of gone) {
      try { await storeDelEntry(rec.id); } catch (e) {}
      for (const im of rec.imgs || []) if (im && im.mid) { try { await storeDelMedia(im.mid); } catch (e) {} }
      try { delVideoMedia(rec); } catch (e) {}
    }
  }
  for (const rec of gone) { try { diskDelete(rec.id); } catch (e) {} }
  rebuildUserLayer();
  updateStats(); buildTimeline(); markTimeline();
  return gone.length;
}

