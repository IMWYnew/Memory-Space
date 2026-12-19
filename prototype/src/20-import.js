/* == 20-import.js == 快速批量导入 + 导出/下载/导入备份的接线（原 app.js:3879-4237）
   职责：quickImport / packEntry / exportBackup / exportEntry / downloadImage / importBackup
   依赖：19（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 11.10 快速批量导入 ----------------
   挑一批照片 → 读 EXIF 拍摄时间 → 同一天的合成一张卡 → 自动归到对应年月。
   不用一条条填日期；想只挑某几张细讲，还是走「记一笔」。 */

async function quickImport(files, opt) {
  const all = Array.prototype.slice.call(files || []);
  const list = all.filter(f => /^image\//.test(f.type || '') || /\.(jpe?g|png|webp|gif|heic)$/i.test(f.name || ''));
  /* 视频走另一条路：一段一张卡，封面是抓出来的海报帧（P1 支持 mp4/webm/mov） */
  const vids = all.filter(isVideoFile);
  /* 音频走第三条路：一个音频一张卡，封面是波形（见 33-audio.js） */
  const auds = all.filter(isAudioFile);
  if (!list.length && !vids.length && !auds.length) { toast('没有挑到图片、视频或音频'); return 0; }
  // 指定日期优先；没有就按每张照片的拍摄时间各归各月
  const fixed = impParseDay((opt && opt.date) || '') || impFixedDay();
  const vHead = (vids.length ? ` · 视频 ${vids.length} 段` : '') +
    (auds.length ? ` · 音频 ${auds.length} 条` : '');
  toast(fixed
    ? `正在导入 ${list.length} 张照片${vHead} → ${fixed.y}年${fixed.m}月${fixed.d}日…`
    : `正在读 ${list.length} 张照片的拍摄时间${vHead}…`);
  const shots = [];                  // 每张照片一条：拍摄时间 + 560 缩略图
  let bad = 0;
  for (const f of list) {
    try {
      let y, m, dd, exif = null;
      if (fixed) {                     // 指定日期：整批都落到这一天，连 EXIF 都不读
        y = fixed.y; m = fixed.m; dd = fixed.d;
      } else {
        const shot = await fileShotMeta(f);
        exif = exifOfShot(shot); y = clamp(shot.y, 1990, NOW.y + 1);   // 器材 · 坐标；日期夹到合理范围
        m = clamp(shot.m, 1, 12); dd = clamp(shot.d, 1, 31);
        // 别把内容记到"还没到"的月份上
        if (y > NOW.y) { y = NOW.y; m = NOW.m; dd = NOW.d; }
        else if (y === NOW.y && (m > NOW.m || (m === NOW.m && dd > NOW.d))) { m = NOW.m; dd = NOW.d; }
      }
      const im = await fileToImage(f);
      const t = shrinkImage(im, IMG_MAX, IMG_QUALITY);
      shots.push({ y, m, d: dd, file: f, url: t.url, w: t.w, h: t.h, name: f.name || '', exif });
    } catch (e) { bad++; }
  }
  if (!shots.length && !vids.length) { toast('这些图片都读不出来'); return 0; }

  // 一张照片 = 一张卡：卡片就是"一个瞬间"，几张贴在一起反而看不出是哪张
  const recs = [];
  const dayNo = new Map();           // 'y-m-d' → 当天第几张（同一天多张时用它编号）
  shots.forEach((s, k) => {
    const dk = `${s.y}-${s.m}-${s.d}`;
    const nth = (dayNo.get(dk) || 0) + 1;
    dayNo.set(dk, nth);
    const stamp = Date.now().toString(36) + k.toString(36) + Math.random().toString(36).slice(2, 6);
    const base = (s.name || '').replace(/\.[^.]+$/, '').trim();
    recs.push({
      id: 'q' + s.y + pad2(s.m) + pad2(s.d) + '-' + stamp,
      y: s.y, m: s.m, d: s.d, type: 'photo',
      title: base || `${s.m}月${s.d}日 · 照片 ${nth}`,
      body: '', imgs: [{ file: s.file, url: s.url, w: s.w, h: s.h, name: s.name }],
      img: s.url, imgW: s.w || 4, imgH: s.h || 3, at: Date.now(), exif: s.exif || null
    });
  });
  // 先落原图（跟 saveDraft 一个顺序），再写条目
  const finalRecs = [];
  for (const rec of recs) {
    try {
      const imgs = await materializeImages(rec.imgs);
      rec.imgs = imgs;
      rec.img = (imgs[0] && imgs[0].url) || null;
    } catch (e) { /* 保留缩略图 */ }
    finalRecs.push(rec);
  }
  userEntries = userEntries.concat(finalRecs);
  const ok = await persistEntries();
  if (!ok) toast('本地存储满了，先导出备份再清理');
  rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
  for (const rec of finalRecs) { try { await diskPush(rec); } catch (e) { /* 没服务就算了 */ } }
  /* 视频：读元数据 + 抓海报帧（要解码，慢，所以一条条来并报进度） */
  const vrecs = [];
  for (let i = 0; i < vids.length; i++) {
    const f = vids[i];
    toast(`正在读视频 ${i + 1}/${vids.length}…`);
    let day = fixed;
    if (!day) {
      const when = new Date(f.lastModified || Date.now());
      day = { y: when.getFullYear(), m: when.getMonth() + 1, d: when.getDate() };
    }
    /* 视频占的那一天也算进「归到 N 天」，别让提示语看起来什么都没落 */
    const dk = day.y + '-' + day.m + '-' + day.d;
    if (!dayNo.has(dk)) dayNo.set(dk, 1);
    try {
      const v = await pushVideo(f);
      const stamp = Date.now().toString(36) + i.toString(36) + Math.random().toString(36).slice(2, 6);
      const rec = {
        id: 'q' + day.y + pad2(day.m) + pad2(day.d) + '-' + stamp,
        y: day.y, m: day.m, d: day.d, type: 'video',
        title: (f.name || '').replace(/\.[^.]+$/, '').trim() || `${day.m}月${day.d}日 · 视频`,
        body: '', imgs: [], videos: [v], cover: { kind: 'video' }, at: Date.now()
      };
      /* P4：原片 + 海报帧先落到 data/，再让 diskPush 记元数据（没服务就只留浏览器里） */
      try { await vidUpload(rec); } catch (e) { /* 没有本地服务：照旧只存 IndexedDB */ }
      vrecs.push(rec);
    } catch (e) { bad++; }
  }
  if (vrecs.length) {
    userEntries = userEntries.concat(vrecs);
    if (!(await persistEntries())) toast('本地存储满了，先导出备份再清理');
    rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
    /* 原片已经上传过了（vidUpload），这里把元数据写进 entry.json */
    for (const rec of vrecs) { try { await diskPush(rec); } catch (e) { /* 没服务就算了 */ } }
  }
  /* 音频：解码取波形（慢，同样一条条来），封面直接当卡片图 */
  const arecs = [];
  for (let i = 0; i < auds.length; i++) {
    const f = auds[i];
    toast(`正在读音频 ${i + 1}/${auds.length}…`);
    let day = fixed;
    if (!day) {
      const when = new Date(f.lastModified || Date.now());
      day = { y: when.getFullYear(), m: when.getMonth() + 1, d: when.getDate() };
    }
    const dk = day.y + '-' + day.m + '-' + day.d;
    if (!dayNo.has(dk)) dayNo.set(dk, 1);
    try {
      const a = await pushAudio(f);
      const stamp = Date.now().toString(36) + i.toString(36) + Math.random().toString(36).slice(2, 6);
      const rec = {
        id: 'q' + day.y + pad2(day.m) + pad2(day.d) + '-' + stamp,
        y: day.y, m: day.m, d: day.d, type: 'audio',
        title: (f.name || '').replace(/\.[^.]+$/, '').trim() || `${day.m}月${day.d}日 · 音频`,
        body: '',
        imgs: a.poster ? [{ mid: a.poster, w: a.w || 4, h: a.h || 3 }] : [],
        img: null, imgW: a.w || 4, imgH: a.h || 3,
        audio: a, cover: { kind: 'audio' }, at: Date.now()
      };
      try { await auUpload(rec); } catch (e) { /* 没本地服务：只留浏览器里 */ }
      arecs.push(rec);
    } catch (e) { bad++; }
  }
  if (arecs.length) {
    userEntries = userEntries.concat(arecs);
    if (!(await persistEntries())) toast('本地存储满了，先导出备份再清理');
    rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
    for (const rec of arecs) { try { await diskPush(rec); } catch (e) { /* 没服务就算了 */ } }
  }
  const days = dayNo.size;
  const where = fixed ? `全部归到 ${fixed.y}年${fixed.m}月${fixed.d}日` : `归到 ${days} 天`;
  const vNote = (vrecs.length ? ` · 视频 ${vrecs.length} 段` : '') +
    (arecs.length ? ` · 音频 ${arecs.length} 条` : '');
  toast(`导入 ${finalRecs.length + vrecs.length + arecs.length} 张卡${vNote} · ${where}${bad ? ` · ${bad} 个读不出` : ''}`);
  return finalRecs.length + vrecs.length + arecs.length;
}

/* 把一条记忆打成 zip 里的若干文件：原图（有几张打几张）+ entry.json。
   单卡导出与整包导出都走这一处，保证两条路打出来的包一模一样。 */
async function packEntry(rec) {
  const rec2 = JSON.parse(JSON.stringify(rec));
  const dir = `${zipSafe(rec.y)}/${pad2(rec.m)}/${pad2(rec.d)}/${zipSafe(rec.id)}`;
  const files = [];
  let nImg = 0, nMiss = 0;
  // 新数据有 imgs 数组；老数据可能只有一张 img（data URL）
  const imgs = (Array.isArray(rec2.imgs) && rec2.imgs.length)
    ? rec2.imgs.slice()
    : (rec2.img ? [{ url: rec2.img, w: rec2.imgW, h: rec2.imgH }] : []);
  const kept = [];
  for (let i = 0; i < imgs.length; i++) {
    const got = await imageBytes({ images: imgs, img: i === 0 ? rec2.img : null }, i);
    if (!got) { nMiss++; continue; }
    const fn = pad2(i + 1) + '.' + extOfMime(got.mime);
    files.push({ name: `${dir}/${fn}`, data: got.bytes });
    kept.push({
      file: fn, mime: got.mime,
      w: (imgs[i] && imgs[i].w) || 0, h: (imgs[i] && imgs[i].h) || 0,
      name: got.name || (imgs[i] && imgs[i].name) || ''
    });
    nImg++;
  }
  rec2.imgs = kept;
  // 清单里不留本机的 blob: / data: 地址 —— 换台机器就是悬空引用
  rec2.img = null;
  files.push({ name: `${dir}/entry.json`, data: utf8(JSON.stringify(rec2, null, 1)) });
  return { files, rec2, nImg, nMiss };
}

/* 导出：整包 zip —— entries.json（清单）+ 每条的 <年>/<月>/<日>/<id>/entry.json 与原图 */
async function exportBackup() {
  try {
    const files = [];
    let nImg = 0, nMiss = 0;
    const manifest = [];

    for (const rec of userEntries) {
      const p = await packEntry(rec);
      for (const f of p.files) files.push(f);
      nImg += p.nImg; nMiss += p.nMiss;
      manifest.push(p.rec2);
    }

    files.unshift({
      name: 'entries.json',
      data: utf8(JSON.stringify({
        v: 2, app: '脑链空间', at: Date.now(), count: manifest.length, withImages: nImg,
        space: spaceActiveId, spaceName: spaceActiveName(),
        entries: manifest
      }, null, 1))
    });
    files.push({
      name: '读取说明.txt',
      data: utf8([
        '脑链空间 · 备份包',
        '',
        `导出时间：${dateStr(NOW.y, NOW.m, NOW.d)}`,
        `条目数：${userEntries.length}`,
        `所属空间：${spaceActiveName()}`,
        '',
        '这份备份属于上面写的那个记忆空间。导回时会进入你当前站在的计忆空间，',
        '想分开存的话，先在顶栏新建一个空间再导入。',
        `随包原图：${nImg} 张${nMiss ? `（${nMiss} 张原图取不到，未打包，只有文字）` : ''}`,
        '',
        '目录结构与项目里的 data/ 完全一致：年/月/日/<id>/entry.json + 01.jpg',
        'entries.json 是整包清单；每条的 entry.json 单独也能读。',
        '原图是原始字节（未压缩、未转 base64），解压出来直接就是原文件。',
        '把整包丢回「记一笔 → 导入备份」即可还原（原图会重新写回浏览器本地库）。',
        ''
      ].join('\n'))
    });

    const zip = buildZip(files);
    const blob = new Blob([zip], { type: 'application/zip' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `脑链空间-备份-${dateStr(NOW.y, NOW.m, NOW.d)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
    toast(`已导出 ${userEntries.length} 条 · 原图 ${nImg} 张（zip 未压缩）${nMiss ? ` · ${nMiss} 张缺图` : ''}`);
  } catch (e) {
    toast('导出失败：' + ((e && e.message) || e));
  }
}

/* 导出「这一条」：只把这一张卡打成小 zip，丢回「导入备份」也能还原。
   想单独拿图的话还有 downloadImage（直接下原图字节，不用解压）。 */
async function exportEntry(en) {
  if (!en) return false;
  const rec = userEntries.find(r => r.id === en.id) || {
    id: en.id, y: en.y, m: en.m, d: en.d, type: en.type, title: en.title, body: en.body,
    imgs: (en.images || []).map(im => ({ mid: im.mid, url: im.url, w: im.w, h: im.h, name: im.name })),
    img: en.img || null, at: Date.now()
  };
  try {
    const p = await packEntry(rec);
    const files = [{
      name: 'entries.json',
      data: utf8(JSON.stringify({ v: 2, app: '脑链空间', at: Date.now(), count: 1, withImages: p.nImg, entries: [p.rec2] }, null, 1))
    }].concat(p.files).concat([{
      name: '读取说明.txt',
      data: utf8(['脑链空间 · 单条备份', '',
        `这一条：${rec.y}年${rec.m}月${rec.d}日 · ${rec.title || ''}`,
        `随包原图：${p.nImg} 张${p.nMiss ? `（${p.nMiss} 张取不到）` : ''}`, '',
        '把它丢回「记一笔 → 导入备份」，或者直接看下面的原图。'].join('\\n'))
    }]);
    const zip = buildZip(files);
    const blob = new Blob([zip], { type: 'application/zip' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `脑链空间-${rec.y}${pad2(rec.m)}${pad2(rec.d)}-${zipSafe(rec.title || '记忆')}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
    toast(`已导出这一条 · 原图 ${p.nImg} 张${p.nMiss ? ` · ${p.nMiss} 张缺图` : ''}`);
    return true;
  } catch (e) {
    toast('导出失败：' + ((e && e.message) || e));
    return false;
  }
}

/* 下载卡里的某一张原图（原字节，不压缩、不转 base64） */
async function downloadImage(en, i = 0) {
  if (!en) return false;
  const got = await imageBytes(en, i);
  if (!got) { toast('这条没有可下载的原图'); return false; }
  const blob = new Blob([got.bytes], { type: got.mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const n = (en.images && en.images.length) || 1;
  const base = zipSafe(en.date || `${en.y}${pad2(en.m)}${pad2(en.d)}`) + '-' + zipSafe((en.title || '图片').slice(0, 20));
  a.download = base + (n > 1 ? '-' + (i + 1) : '') + '.' + extOfMime(got.mime);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`已下载原图${n > 1 ? ` 第 ${i + 1} 张` : ''}`);
  return true;
}

/* 导入：zip 走解包 + 原图回写 IDB；老的单文件 JSON 也继续认（向后兼容） */
function importBackup(file) {
  const isZip = /\.zip$/i.test(file.name || '') || file.type === 'application/zip';
  if (!isZip) {
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const obj = JSON.parse(fr.result);
        const list = Array.isArray(obj) ? obj : ((obj && obj.entries) || []);
        const clean = list.filter(r => r && r.id && r.y && r.m && r.d);
        if (!clean.length) { toast('这个备份里没有可用的记录'); return; }
        userEntries = clean.map(recUpgrade).filter(Boolean);
        if (!saveUserEntries(userEntries)) toast('导入成功，但本地存不下这么多');
        rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
        toast(`导入 ${clean.length} 条 到「${spaceActiveName()}」（这份是旧版 JSON，不含原图）`);
      } catch (e) { toast('备份文件读不出来'); }
    };
    fr.readAsText(file);
    return;
  }

  const fr = new FileReader();
  fr.onload = async () => {
    try {
      const { files } = parseZip(new Uint8Array(fr.result));
      const byName = new Map(files.map(f => [f.name, f]));
      const man = byName.get('entries.json');
      if (!man) { toast('这个 zip 里没有 entries.json，不像是脑链空间的备份'); return; }
      const obj = JSON.parse(new TextDecoder().decode(man.data));
      const list = (Array.isArray(obj) ? obj : obj.entries) || [];
      const clean = list.filter(r => r && r.id && r.y && r.m && r.d);
      if (!clean.length) { toast('这个备份里没有可用的记录'); return; }

      let nImg = 0;
      for (const rec of clean) {
        const imgs = Array.isArray(rec.imgs) ? rec.imgs : [];
        const dir = `${zipSafe(rec.y)}/${pad2(rec.m)}/${pad2(rec.d)}/${zipSafe(rec.id)}`;
        for (let i = 0; i < imgs.length; i++) {
          const spec = imgs[i];
          const rel = spec.file ? `${dir}/${spec.file}` : null;
          const f = rel && byName.get(rel);
          if (!f) continue;
          const blob = new Blob([f.data], { type: spec.mime || 'image/jpeg' });
          let mid = null, tw = 0, th = 0, tinyBlob = null;
          if (DB.ok) {
            let thumb = null;
            try {
              const im = await blobToImage(blob);
              const t = await shrinkToBlob(im, IMG_MAX); thumb = t.blob; tw = t.w; th = t.h;
              const ty = await tinyOf(im); if (ty) tinyBlob = ty.blob;
            } catch (e) { /* 解不开就只存原图，卡片会退回离线渐变 */ }
            try {
              const got = await storePhoto(blob, { thumb, tiny: tinyBlob, w: spec.w || 0, h: spec.h || 0, tw, th, mime: spec.mime || 'image/jpeg', name: spec.name || '' });
              mid = got.mid; tw = got.tw; th = got.th;
            } catch (e) { mid = null; }
          }
          if (mid) { imgs[i] = { mid, w: spec.w, h: spec.h, tw, th, name: spec.name || '' }; nImg++; }
          else {
            try { imgs[i] = { url: await blobToDataURL(blob), w: spec.w, h: spec.h, name: spec.name || '' }; }
            catch (e) { imgs.splice(i, 1); i--; }
          }
        }
        rec.imgs = imgs;
        rec.img = imgs[0] ? (imgs[0].url || null) : null;
      }

      userEntries = clean.map(recUpgrade).filter(Boolean);
      if (!saveUserEntries(userEntries)) toast('导入成功，但本地存不下这么多');
      rebuildUserLayer(); updateStats(); buildTimeline(); markTimeline();
      toast(`导入 ${clean.length} 条 到「${spaceActiveName()}」· 原图 ${nImg} 张已写回本地`);
    } catch (e) {
      toast('备份包读不出来：' + ((e && e.message) || e));
    }
  };
  fr.readAsArrayBuffer(file);
}

/* ---- 面板接线 ---- */
$('newbtn').addEventListener('click', () => openComposer());
$('storechip').addEventListener('click', () => {
  toast('正在探测本地 data/ 服务…');
  diskPing().then(on => {
    updateStoreChip();
    toast(on ? `连上了：${DISK.base}（已有 ${DISK.count} 条）`
             : '没连上本地服务。在项目目录运行 启动.bat（或 node tools/serve.js）后点我再试');
  });
});
$('d-edit').addEventListener('click', () => { if (state.entry) openComposer(state.entry); });
$('d-del').addEventListener('click', () => { if (state.entry) deleteEntry(state.entry); });
$('d-export').addEventListener('click', () => { if (state.entry) exportEntry(state.entry); });
$('d-img').addEventListener('click', () => { if (state.entry) downloadImage(state.entry, 0); });
$('d-album').addEventListener('click', e => {
  // 点右下角 ⤓ = 只下这一张原图；点缩略图本身 = 打开查看模式并停在这张
  let t = e.target;
  while (t && t !== e.currentTarget && !(t.dataset && t.dataset.i !== undefined)) t = t.parentNode;
  const i = t && t.dataset && t.dataset.i;
  if (i === undefined || i === null || !state.entry) return;
  const hitDown = e.target && e.target.tagName && String(e.target.tagName).toLowerCase() === 'b';
  if (hitDown) downloadImage(state.entry, +i);
  else openViewer(state.entry, +i);
});
$('v-save').addEventListener('click', e => {
  e.stopPropagation();
  if (!viewer.en) return;
  if (viewer.en.video) { downloadVideo(viewer.en); return; }   // 视频下原片，不是海报帧
  downloadImage(viewer.en, viewer.i);
});
$('v-prev').addEventListener('click', e => { e.stopPropagation(); viewerNext(-1); });
$('v-next').addEventListener('click', e => { e.stopPropagation(); viewerNext(1); });
$('v-strip').addEventListener('click', e => {
  let t = e.target;
  while (t && t.dataset && t.dataset.i === undefined) t = t.parentNode;
  if (t && t.dataset && t.dataset.i !== undefined) viewerSetIndex(+t.dataset.i);
});
$('rp-dir').addEventListener('click', () => replaySetDir(-replay.dir));
$('rp-mode').addEventListener('click', () => replaySetMode(replay.mode === 'cruise' ? 'step' : 'cruise'));
$('importbtn').addEventListener('click', () => { const q = $('quick-file'); if (q && q.click) q.click(); });
$('c-quick').addEventListener('click', () => { const q = $('quick-file'); if (q && q.click) q.click(); });
$('quick-file').addEventListener('change', e => {
  const fs = e.target && e.target.files;
  if (fs && fs.length) quickImport(fs, impMode.fixed ? { date: impMode.date } : null);
  if (e.target) e.target.value = '';
});
