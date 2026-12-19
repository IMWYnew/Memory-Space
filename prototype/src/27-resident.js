/* == 27-resident.js == 常驻空间：把条目与 blob 留在内存里，切走不卸载、切回秒开
   职责：spacePinned|Pin|PinBtn|CachedCount / spaceResidentHas|Mem|List / spaceCacheSave|Restore|Drop / spaceResidentLeaving
   依赖：01（spaceEntriesKey）/ 26（spaceList / spaceMenuRender / spaceStopMotion / spaceDropLive / spaceCountOf）
   ========================================================================== */
/* ---------------- 常驻空间（R1） ----------------
   默认每个空间都是"卸掉一份再装一份"：切走时 revoke 掉全部 blob，切回来从 IndexedDB + data/ 重新读。
   打开常驻开关后，切走时不再 revoke，而是把这一份内存状态打包进 spaceResident：
     { entries, urlCache, urlMissAt, imgCache, imgNeed, imgNeedZ }
   切回来时原样装回 → 不读库、不读盘、不盖进度条，卡片与图片立刻就在。

   两个必须记住的点：
   1) **打包不许 revoke**。revoke 了 blob 地址就废了，装回来是一片灰。
   2) 四个缓存都是 `const Map/[]`（03-media / 05-idb 里声明），所以"装回"只能是 clear + 重新塞，
      不能整体替换引用 —— 别处还握着同一个 Map。
   常驻是有代价的：图片解码后的缩略图与视频原片都会一直占着内存，所以默认关、上限 4 个。 */

const SPACE_RESIDENT_MAX = 4;
const spaceResident = new Map();      // id → { at, entries, url, miss, img, need, needZ }

/* ---------- 1. 开关与状态 ---------- */
function spacePinned(id) {
  const sp = spaceById(id);
  return !!(sp && sp.pin);
}
function spaceResidentHas(id) { return spaceResident.has(id); }
function spaceResidentList() { return Array.from(spaceResident.keys()); }
function spaceResidentMem(id) {
  const c = spaceResident.get(id);
  return (c ? c.entries.length : spaceCountOf(id)) + ' 条记忆';
}
/* 26-space.js 数条数时先问这里：常驻空间的内存快照可能比 localStorage 新 */
function spaceCachedCount(id) {
  const c = spaceResident.get(id);
  return c ? c.entries.length : -1;
}

function spacePin(id, on) {
  const sp = spaceById(id);
  if (!sp) return false;
  const list = spaceList().map(x => ({
    id: x.id, name: x.name, color: x.color, at: x.at, pin: x.id === id ? !!on : !!x.pin
  }));
  const n = list.filter(x => x.pin).length;
  if (on && n > SPACE_RESIDENT_MAX) {
    toast('最多同时常驻 ' + SPACE_RESIDENT_MAX + ' 个空间，先把别的关掉');
    return false;
  }
  spaceSaveList(list);
  if (!on) spaceCacheDrop(id);
  spaceMenuRender();
  if (on) {
    toast('「' + sp.name + '」常驻：切走时不再卸载，切回来秒开 · 会一直占内存（' + spaceResidentMem(id) + '）');
  } else {
    toast('「' + sp.name + '」取消常驻：切走时会把它的图片和视频放掉');
  }
  return true;
}

/* 下拉里那一枚小开关（由 26-space.js 的 spaceMenuRender 调用） */
function spacePinBtn(sp) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'sm-pin' + (sp.pin ? ' on' : '');
  b.textContent = sp.pin ? '常驻 ●' : '常驻 ○';
  b.title = sp.pin
    ? '已常驻：切走时不卸载，切回来不用重新读（图片和视频会一直占内存）'
    : '打开后切走不卸载、切回来秒开（会一直占内存）';
  b.addEventListener('click', ev => {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    spacePin(sp.id, !sp.pin);
  });
  return b;
}

/* ---------- 2. 打包 / 装回 / 丢掉 ---------- */
function spaceCacheSave(id) {
  if (!id) return false;
  spaceResident.delete(id);
  spaceResident.set(id, {
    at: Date.now(),
    entries: userEntries.slice(),
    url: new Map(urlCache),
    miss: new Map(typeof urlMissAt !== 'undefined' ? urlMissAt : []),
    img: new Map(imgCache),
    need: imgNeed.slice(),
    needZ: new Map(imgNeedZ)
  });
  /* 上限之外先丢最老的常驻快照（当前空间不算），丢的时候才 revoke 它那些 blob */
  while (spaceResident.size > SPACE_RESIDENT_MAX) {
    const victim = Array.from(spaceResident.keys()).filter(k => k !== id && k !== spaceActiveId)[0];
    if (!victim) break;
    spaceCacheDrop(victim);
  }
  return true;
}

function spaceCacheRestore(id) {
  const c = spaceResident.get(id);
  if (!c) return false;
  spaceResident.delete(id);            // 装回身上就不再留一份，离开时重新打包
  userEntries = c.entries.slice();
  urlCache.clear(); c.url.forEach((v, k) => urlCache.set(k, v));
  if (typeof urlMissAt !== 'undefined' && urlMissAt.clear) {
    urlMissAt.clear(); c.miss.forEach((v, k) => urlMissAt.set(k, v));
  }
  imgCache.clear(); c.img.forEach((v, k) => imgCache.set(k, v));
  if (typeof imgBlobs !== 'undefined') imgBlobs = 0;   // 装回来的是快照，像素总量交给下一次 imgPrune 重算
  if (typeof imgNeed !== 'undefined') { imgNeed.length = 0; for (const x of c.need) imgNeed.push(x); }
  if (typeof imgNeedZ !== 'undefined') { imgNeedZ.clear(); c.needZ.forEach((v, k) => imgNeedZ.set(k, v)); }
  return true;
}

function spaceCacheDrop(id) {
  const c = spaceResident.get(id);
  if (!c) return false;
  try {
    const rv = (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') ? URL.revokeObjectURL : null;
    if (rv) c.url.forEach(u => { if (typeof u === 'string' && u.indexOf('blob:') === 0) rv(u); });
  } catch (e) { /* 隐私模式 */ }
  spaceResident.delete(id);
  return true;
}

/* 离开一个空间：常驻就打包带走（**不 revoke**），不常驻返回 false 交给 spaceUnload() 卸干净 */
function spaceResidentLeaving(id) {
  if (!id || !spacePinned(id)) return false;
  spaceStopMotion();
  spaceCacheSave(id);
  spaceDropLive(false);                // 清全局但保住 blob
  return true;
}