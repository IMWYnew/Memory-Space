/* == 17-editor.js == 记一笔 / 导入照片 / 保存 / 删除（原 app.js:3224-3450）
   职责：normalizeDraft / draftFrom / syncType / renderThumbs / openComposer / addImages / thumbURLOf / materializeImages / persistEntries / saveDraft / deleteEntry
   依赖：16（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 11.8 记一笔 / 导入照片 ----------------
   四个入口：顶栏「＋ 记一笔」、N 键、把照片直接拖进窗口、详情面板的「编辑」。
   存 localStorage；附件先压成 560px JPEG 再存 —— 不压的话 5MB 配额一张原图就满。 */
const draft = { open: false, editId: null, type: 'diary', date: '', title: '', body: '', tags: [], images: [], videos: [], audio: null };

const dateStr = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

/* 纯函数：草稿 → 待存记录（或一句错误）。测试直接调它，不用碰 DOM。 */
function normalizeDraft(d) {
  d = d || {};
  const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d.date || '').trim());
  if (!mt) return { ok: false, err: '先选个日期' };
  const y = +mt[1], m = +mt[2], day = +mt[3];
  if (m < 1 || m > 12 || day < 1 || day > 31) return { ok: false, err: '日期不合法' };
  if (y > NOW.y || (y === NOW.y && m > NOW.m)) return { ok: false, err: '还没到的月份，先记不了' };
  if (y < 1990) return { ok: false, err: '日期太早了（1990 年以后）' };

  const body = String(d.body || '').trim();
  const tags = normTags(d.tags);
  const imgs = Array.isArray(d.images) ? d.images.filter(x => x && (x.url || x.mid)) : [];
  const type = ['photo', 'video', 'audio', 'diary', 'event', 'note'].includes(d.type)
    ? d.type : (imgs.length ? 'photo' : 'diary');
  let title = String(d.title || '').trim().slice(0, 40);
  if (!title) {
    const first = body.split('\n')[0].trim();
    title = first
      ? (first.length > 18 ? first.slice(0, 18) + '…' : first)
      : (imgs.length ? '一张照片' : '');
  }
  if (!title && !body && !imgs.length) return { ok: false, err: '写点什么，或者拖一张照片进来' };
  if (!title) title = '无标题';

  return {
    ok: true,
    rec: {
      id: 'u' + y + pad2(m) + pad2(day) + '-' + Date.now().toString(36),
      y, m, d: day, type, title, body, tags,
      imgs,
      img: imgs[0] ? imgs[0].url : null,
      imgW: imgs[0] ? imgs[0].w : 4,
      imgH: imgs[0] ? imgs[0].h : 3,
      at: Date.now()
    }
  };
}

function draftFrom(en) {
  return {
    editId: en.user ? en.id : null,
    type: en.type,
    date: dateStr(en.y, en.m, en.d),
    title: en.title, body: en.body,
    tags: (en.tags || []).join(' '),
    images: (en.images || []).slice(),
    videos: (en.videos || []).slice(),     // 视频不在表单里，但编辑面板要把它显示出来
    audio: en.audio ? Object.assign({}, en.audio) : null,
    links: Array.isArray(en.links) ? en.links.slice() : []
  };
}

function updateWhere() {
  const iso = ($('c-date') && $('c-date').value) || draft.date || '';
  const mt = /^(\d{4})-(\d{2})/.exec(iso);
  const el = $('c-where');
  if (el) el.textContent = mt ? `${+mt[1]}年${+mt[2]}月` : '…';
}
function syncType() {
  document.querySelectorAll('#c-type button').forEach(b => b.classList.toggle('on', b.dataset.type === draft.type));
}
function renderThumbs() {
  const box = $('c-thumbs');
  if (!box) return;
  const imgs = draft.images.map((im, i) => {
    const u = thumbURLOf(im);
    return `<div class="c-th">` +
      (u ? `<img src="${u}" alt="">` : `<span class="c-th-wait">…</span>`) +
      `<b data-i="${i}" title="移除">×</b></div>`;
  }).join('');
  /* 视频单独一排：以前编辑视频卡时这一块是空的，看起来像"卡片里没有视频" */
  const vids = (draft.videos || []).map((v, i) => {
    const u = (v.poster && mediaURL(v.poster, 'thumb')) || v.posterURL || null;
    const tag = v.dur ? mmss(v.dur) : '视频';
    const meta = [v.w && v.h ? v.w + '×' + v.h : '', v.name || ''].filter(Boolean).join(' · ');
    return `<div class="c-th c-tv" title="${meta || '视频'}">` +
      (u ? `<img src="${u}" alt="">` : `<span class="c-th-wait">▶</span>`) +
      `<i class="c-tv-tag">▶ ${tag}</i>` +
      `<b data-v="${i}" title="移除这段视频（保存后连原片一起清掉）">×</b></div>`;
  }).join('');
  /* 音频：一张波形封面 + ♪ 时长；点了 × 只是从草稿里摘掉，保存时才真删原片 */
  let aud = '';
  if (draft.audio) {
    const a = draft.audio;
    const u = (a.poster && mediaURL(a.poster, 'thumb')) || a.posterURL || null;
    const tag = auLabel(a.dur) || '音频';
    aud = `<div class="c-th c-ta" title="${(a.name || '音频')}">` +
      (u ? `<img src="${u}" alt="">` : `<span class="c-th-wait">♪</span>`) +
      `<i class="c-ta-tag">♪ ${tag}</i>` +
      `<b data-a="0" title="移除这段音频（保存后连原片一起清掉）">×</b></div>`;
  }
  box.innerHTML = imgs + vids + aud;
}
function note(msg, bad) {
  const el = $('c-note');
  if (!el) return;
  el.innerHTML = msg ? `<span>${msg}</span>` : '<a id="c-export">导出备份（含原图）</a><a id="c-import">导入备份</a>';
  el.classList.toggle('bad', !!bad);
}

function openComposer(src) {
  if (src && src.id) {                       // 编辑已有条目
    const d = draftFrom(src);
    draft.editId = d.editId; draft.type = d.type; draft.date = d.date;
    draft.title = d.title; draft.body = d.body; draft.tags = d.tags || [];
    draft.images = d.images;
    draft.videos = d.videos || [];
    draft.audio = d.audio || null;
    if (!d.editId) { toast('演示条目不能改 · 自己新建一条吧'); return false; }
  } else {                                    // 新建
    draft.editId = null;
    draft.type = 'diary';
    draft.date = (src && src.date) || dateStr(NOW.y, NOW.m, NOW.d);
    draft.title = ''; draft.body = ''; draft.tags = [];
    draft.images = (src && src.images) ? src.images.slice() : [];
    draft.videos = [];
    draft.audio = null;
  }
  draft.open = true;
  $('c-mode').textContent = draft.editId ? '改一条' : '记一笔';
  $('c-date').value = draft.date;
  $('c-title').value = draft.title;
  $('c-body').value = draft.body;
  if ($('c-tags')) $('c-tags').value = (draft.tags || []).join(' ');
  syncType(); renderThumbs(); updateWhere(); note('');
  $('composer').classList.add('on');
  hideDetail();
  const t = $('c-title');
  if (t && t.focus) setTimeout(() => { try { t.focus(); } catch (e) {} }, 60);
  return true;
}

function closeComposer() {
  if (!draft.open) return false;
  draft.open = false; draft.images = []; draft.videos = []; draft.audio = null; draft.editId = null;
  $('composer').classList.remove('on');
  note('');
  return true;
}

function addImages(files) {
  return ingestFiles(files).then(list => {
    if (!list.length) { toast('没读到可用的图片'); return 0; }
    draft.images = draft.images.concat(list).slice(0, 6);
    if (!draft.title && !draft.body && draft.type === 'diary') draft.type = 'photo';
    renderThumbs(); syncType();
    toast(`加入 ${list.length} 张照片 · 原图保存，查看模式不再糊`);
    return list.length;
  });
}

/* 缩略图地址：新建的图是 data URL 预览；编辑已有条目时从 IndexedDB 取小图 */
function thumbURLOf(im) {
  if (!im) return '';
  if (im.url) return im.url;
  if (im.mid) return mediaURL(im.mid, 'thumb') || '';
  return '';
}

/* 草稿里的图 → 可存的图：有原图文件就把原图写进 IndexedDB（不再压到 560） */
async function materializeImages(imgs) {
  const out = [];
  for (const im of imgs || []) {
    if (!im) continue;
    if (im.mid) { out.push({ mid: im.mid, w: im.w, h: im.h, tw: im.tw, th: im.th }); continue; }
    if (im.file && DB.ok) {
      try { out.push(await pushMedia(im.file)); continue; } catch (e) { /* 退回缩略图 */ }
    }
    if (im.url) out.push({ url: im.url, w: im.w, h: im.h });
  }
  return out;
}

/* 条目落库：IDB 可用就逐条 put，否则退回 localStorage */
async function persistEntries() {
  if (DB.ok) {
    try {
      for (const rec of userEntries) await storePutEntry(rec);
      return true;
    } catch (e) { return saveUserEntries(userEntries); }
  }
  return saveUserEntries(userEntries);
}

async function saveDraft() {
  const res = normalizeDraft({
    date: ($('c-date') && $('c-date').value) || draft.date,
    type: draft.type,
    title: ($('c-title') && $('c-title').value) || '',
    body: ($('c-body') && $('c-body').value) || '',
    tags: ($('c-tags') && $('c-tags').value) || '',
    images: draft.images
  });
  if (!res.ok) { note(res.err, true); return null; }

  const rec = res.rec;
  rec.imgs = await materializeImages(rec.imgs);
  rec.img = (rec.imgs[0] && rec.imgs[0].url) || null;   // 只有 mid 的图交给 entryImageURL 现取
  rec.imgW = (rec.imgs[0] && rec.imgs[0].w) || 4;
  rec.imgH = (rec.imgs[0] && rec.imgs[0].h) || 3;

  const prev = userEntries.slice();
  /* 音频：草稿里挂着就跟着走（新建时刚录/刚选的，编辑时从旧条目继承的） */
  const wasAudio = (() => {
    const was0 = draft.editId ? userEntries.find(x => x.id === draft.editId) : null;
    return (was0 && was0.audio) || null;
  })();
  if (draft.audio) {
    rec.audio = draft.audio;
    if (!rec.type || rec.type === 'diary') rec.type = 'audio';
    /* 波形封面同时当这张卡的图：卡片、详情、查看模式都不用再特判音频 */
    if (rec.audio.poster && !rec.imgs.some(im => im && im.mid === rec.audio.poster)) {
      rec.imgs = [{ mid: rec.audio.poster, w: rec.audio.w || 4, h: rec.audio.h || 3 }].concat(rec.imgs);
      rec.imgW = rec.audio.w || 4; rec.imgH = rec.audio.h || 3;
      rec.img = rec.imgs[0].url || null;
    }
  } else if (wasAudio) {
    delAudioMedia({ audio: wasAudio });   // 草稿里摘掉了：保存时连原片一起清
    rec.cover = null;
  }
  if (draft.editId) {
    rec.id = draft.editId;
    /* 编辑一条视频卡：rec 是 normalizeDraft 从表单重建的，视频不在表单里 ——
       所以视频这一段始终从草稿（draft.videos，打开时从旧条目继承）搬过来。
       在面板里按了「×」的那几段，保存时连原片一起清掉。 */
    const was = userEntries.find(x => x.id === draft.editId);
    /* 表单里没有连线位：从旧条目继承，否则改个标题就把线全断了 */
    if (was && Array.isArray(was.links) && was.links.length) rec.links = was.links.slice();
    const keepVids = Array.isArray(draft.videos) ? draft.videos.slice() : [];
    if (keepVids.length) {
      rec.videos = keepVids;
      rec.cover = (was && was.cover) || { kind: 'video' };
    } else if (was && Array.isArray(was.videos) && was.videos.length) {
      rec.cover = null;                       // 视频删光了，别再让卡片以为自己是视频卡
    }
    if (was && Array.isArray(was.videos)) {
      for (const v of was.videos) {
        if (!v || keepVids.some(k => k.mid === v.mid)) continue;
        try { await storeDelMedia(v.mid); } catch (e) { /* 已经删过了 */ }
        if (v.poster) { try { await storeDelMedia(v.poster); } catch (e) { /* ignore */ } }
        urlCache.delete(v.mid + ':orig');
        if (v.poster) urlCache.delete(v.poster + ':thumb');
      }
    }
    const i = userEntries.findIndex(x => x.id === draft.editId);
    if (i >= 0) userEntries[i] = rec; else userEntries.push(rec);
  } else {
    userEntries.push(rec);
  }
  if (!(await persistEntries())) {
    userEntries = prev;
    note('本地存储满了（约 5MB）：删掉几张照片，或先「导出备份」再清理', true);
    return null;
  }

  rebuildUserLayer();
  updateStats(); buildTimeline(); markTimeline();
  closeComposer();

  const mo = world.months.find(x => x.y === rec.y && x.m === rec.m);
  const en = mo ? mo.entries.find(e => e.id === rec.id) : null;
  if (mo) {
    if (state.scene === 'depth') focusStation(mo);
    else { focusMonth(mo); state.level = 'month'; }
  }
  if (en) openEntry(en);

  if (rec.audio) { try { await auUpload(rec); } catch (e) { /* 没本地服务就只留浏览器里 */ } }
  const rel = await diskPush(rec);      // 磁盘模式：顺手写进 data/年/月/日/条目/
  toast(`记进 ${rec.y}年${rec.m}月 · 该月 ${mo ? mo.count : 0} 条` + (rel ? ` · 已写入 ${rel}` : ''));
  return rec;
}

function deleteEntry(en) {
  /* 空间里只剩本地记录：不在存储里的（不是 user）就不归这里管 */
  if (!en || !en.user) return false;
  /* 回收站：只打标记 —— 条目、图片、视频、data/ 里的目录一律留着，
     还原时原样回来；只有回收站里点「彻底删除」才真清（trashPurge）。 */
  const _recDel = userEntries.find(r => r && r.id === en.id);
  if (!_recDel) return false;
  trashMark(_recDel, 'detail');
  saveUserEntries(userEntries);
  rebuildUserLayer();
  state.entry = null; hideDetail();                       // 骨架可能已重建，旧引用一律作废
  if (state.month && world.months.indexOf(state.month) < 0) {
    state.level = 'all'; state.year = null; state.month = null;   // 这个月被删空了，退回总览
  }
  updateStats(); buildTimeline(); markTimeline();
  toast('已移入记忆回收站（可以还原）');
  return true;
}

/* ---------- 新建面板的接线 ----------
   放这里而不是 20-import.js：那边要留在 420 行以内；而且这些回调里用到的
   closeComposer / saveDraft / updateWhere / addImages / syncType / renderThumbs
   全是本文件定义的（exportBackup / importBackup 只在点击时才用，那时 20 已经加载完）。 */
$('c-close').addEventListener('click', () => closeComposer());
$('c-cancel').addEventListener('click', () => closeComposer());
$('c-save').addEventListener('click', () => saveDraft());
$('c-pick').addEventListener('click', () => {
  const f = $('c-file');
  if (f && f.click) f.click();
});
$('c-file').addEventListener('change', e => {
  const files = e.target && e.target.files;
  if (files && files.length) addImages(files);
  if (e.target) e.target.value = '';
});
$('c-date').addEventListener('change', updateWhere);
$('c-date').addEventListener('input', updateWhere);
$('c-type').addEventListener('click', e => {
  const t = e.target && e.target.dataset && e.target.dataset.type;
  if (!t) return;
  draft.type = t;
  syncType();
});
$('c-thumbs').addEventListener('click', e => {
  const t = e.target;
  const v = t && t.dataset && t.dataset.v;
  if (v !== undefined && v !== null) {
    draft.videos.splice(+v, 1);          // 先只是从草稿里摘掉，保存时才真删媒体
    renderThumbs();
    if (draft.videos.length) note('还剩 ' + draft.videos.length + ' 段视频');
    else note('视频会在保存后连原片一起清掉');
    return;
  }
  const a = t && t.dataset && t.dataset.a;
  if (a !== undefined && a !== null) {
    draft.audio = null;                  // 先只是从草稿里摘掉，保存时才真删原片
    renderThumbs();
    note('音频会在保存后连原片一起清掉');
    return;
  }
  const i = t && t.dataset && t.dataset.i;
  if (i === undefined || i === null) return;
  draft.images.splice(+i, 1);
  renderThumbs();
});
$('c-note').addEventListener('click', e => {
  const id = e.target && e.target.id;
  if (id === 'c-export') exportBackup();
  if (id === 'c-import') { const b = $('c-backup'); if (b && b.click) b.click(); }
});
$('c-backup').addEventListener('change', e => {
  const f = e.target && e.target.files && e.target.files[0];
  if (f) importBackup(f);
  if (e.target) e.target.value = '';
});
