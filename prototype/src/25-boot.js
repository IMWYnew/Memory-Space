/* == 25-boot.js == 拖照片进窗口 + loop() + 启动接线（原 app.js:4238-4345）
   职责：hasFiles / loop / 启动装配（boot()）
   依赖：20 / 21 / 22 / 23 / 24（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---- 把照片拖进窗口：任意位置都行，松手就进草稿 ---- */
function hasFiles(e) {
  const dt = e && e.dataTransfer;
  if (!dt) return false;
  const ty = dt.types;
  return !!(ty && (Array.prototype.indexOf.call(ty, 'Files') >= 0));
}
['dragenter', 'dragover'].forEach(t => window.addEventListener(t, e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('dropveil').classList.add('on');
}));
window.addEventListener('dragleave', e => {
  if (!e || (e.clientX === 0 && e.clientY === 0)) $('dropveil').classList.remove('on');
});
window.addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('dropveil').classList.remove('on');
  /* 拖进来的可能是一整个文件夹（32-dropdir.js 用 webkitGetAsEntry 递归读出来）；
     拿不到 entry（老浏览器）就退回 dataTransfer.files。两种都按路径自然序排一遍。 */
  let files = [];
  try {
    if (typeof dirFilesFromDrop === 'function') {
      const got = await dirFilesFromDrop(e.dataTransfer);
      files = (got && got.files) || [];
      if (got && got.fromDir && files.length) toast(`从文件夹里收到 ${files.length} 个文件（按目录文件名排好）`);
    }
  } catch (err) { files = []; }
  if (!files.length) files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
  /* 照片进新建面板慢慢填字；视频、音频一段一张卡直接进时间线 */
  const vids = files.filter(f => isVideoFile(f));
  const auds = files.filter(f => isAudioFile(f));
  const pics = files.filter(f => !isVideoFile(f) && !isAudioFile(f));
  if (pics.length) {
    if (!draft.open) openComposer({ date: dateStr(NOW.y, NOW.m, NOW.d) });
    addImages(pics);
  }
  if (vids.length || auds.length) quickImport(vids.concat(auds), { date: dateStr(NOW.y, NOW.m, NOW.d) });
});

/* ---------------- 12. 启动 ---------------- */
$('enter').addEventListener('click', () => {
  introEl.classList.add('off');
  frameAll();
  lastInput = performance.now();
});

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
if (SHOT) {
  introEl.classList.add('off');
  lastInput = performance.now() + 1e9; // 关闭自动漫游
  if (SHOT === 'month') {
    const mo = world.months.find(m => m.y === 2025 && m.m === 9) || world.months[0];
    focusMonth(mo, true);
  } else if (SHOT === 'pile' || SHOT === 'scatter') {
    state.view = SHOT;
    document.querySelectorAll('#modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === SHOT));
    const mo = world.months.find(m => m.y === 2025 && m.m === 9) || world.months[0];
    focusMonth(mo, true);
  } else if (SHOT === 'depth') {
    setScene('depth', true);
    const mo = world.months.find(m => m.y === 2026 && m.m === 11) || world.stations[0];
    focusStation(mo, true);
  } else if (SHOT === 'entry') {
    const mo = world.months.find(m => m.y === 2025 && m.m === 9) || world.months[0];
    focusMonth(mo, true);
    if (mo.entries.length) openEntry(mo.entries[0]);
  } else {
    frameAll();
    snapCam();
  }
}

updateBasis();
let last = performance.now();
function loop(now) {
  const frameStart = performance.now();
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  /* 整帧兜底：update() / draw() 里任何一次抛错都不能把 rAF 掐死。
     掐死的表现就是「一张卡都没有、缩放拖动全无反应，只能刷新」——而刷新能不能好，
     取决于那条坏数据什么时候读进来，于是时好时坏、要多刷几次。所以这里分段 try：
     某一帧画不出来就把错误记进 runErrors（F3 角标与空态都会显示），下一帧照常来。 */
  const fail = e => { if (typeof runErrNote === 'function') runErrNote(e); };
  try { update(dt); } catch (e) { fail(e); }
  const drawStart = performance.now();
  const updateMs = drawStart - frameStart;
  try {
    /* 诊断空转探针：F3 打开时每 200 帧跳过一次 draw()（采 24 帧 rAF 间隔）。
       只有跳过绘制，才能分辨"rAF 本来只被喂 30Hz"与"我们画得太重"。见 28-diag.js。 */
    const skipDraw = (typeof diagSkipDraw === 'function') && diagSkipDraw();
    if (!skipDraw) draw();
  } catch (e) { fail(e); }
  const drawEnd = performance.now();
  const drawMs = drawEnd - drawStart;
  try {
    vplayTick(now);          // draw() 刚把这一帧的 hits 填好，正好拿来挑"谁该播"
    vplayWatch(dt * 1000);   // 掉帧就自动减半（只降不升）
  } catch (e) { fail(e); }
  const frameMs = performance.now() - frameStart;
  try { diagFrame(now, updateMs, drawMs, frameMs); } catch (e) { /* 角标出错绝不拖累画面 */ }
  requestAnimationFrame(loop);     // 无论上面发生什么，下一帧一定来
}
requestAnimationFrame(loop);

// 便于调试/自动化验收
window.__mem = {
  // world 会在跨年重建时换新对象，所以给 getter 而不是快照
  get world() { return world; },
  state, cam, LAYOUT, GEO, hueOf, buildWorld, syncSkeleton, skeletonKey,
  yearWindow: () => world.years.map(y => y.y),
  drawEmptyHint, bootState: () => ({ booting, note: bootNote, imgs: bootImgs, err: bootErr }),
  bootStore, msgOf, withTimeout, bootErrGet: () => bootErr,
  imgQueue: () => ({ need: imgNeed.length, inflight: imgInflight }), IMG_MAX_INFLIGHT, IMG_TIMEOUT,
  dprCapOf, setDprCap,
  drawLiteOf: () => drawLite,
  setDrawLite: v => {
    drawLite = ((Number(v) || 0) % DRAW_LITE_LABEL.length + DRAW_LITE_LABEL.length) % DRAW_LITE_LABEL.length;
    applyLiteCtx();
  },
  focusMonth, focusYear, frameAll, openEntry, setView,
  entryTransform, corridorSpan, corridorCols, corridorRows, corridorFitDist,
  walkStep, toggleLeftRotate,
  monthGlow, pileFrontEntry, pileOrderOf, pileSyncOrder, pileLayoutIndex, pickAt, hits,
  weeksOfMonth, weekStartOf,
  depthGeometry, depthFitDist, depthCountScale, depthYRatio, depthTransform,
  depthCfgSet, depthPaneToggle, syncDepthLabels, DEPTH_CFG_RANGE, DEPTH_CFG_DEFAULT, DEPTH_CFG_KEY,
  blurPxOf, blurCfgSet, syncBlurLabels, BLUR_CFG_DEFAULT, BLUR_CFG_KEY, COLS_AT: CORRIDOR_COL_AT,
  viewer, openViewer, closeViewer, viewerZoom, viewerPanBy, viewerStep, rubber, viewerLimits,
  viewerBaseSize, applyViewer,
  viewerCount, viewerRender, viewerSetIndex, viewerNext, imageURLOf,
  setScene, toggleScene, focusStation, frameAxis, syncDepthMonth,
  /* 48-sphere.js 在本文件之后加载：全部写成箭头延迟取，直接写函数名会 TDZ */
  spherePlan: f => spherePlan(f), sphereTransform: (a, b, c) => sphereTransform(a, b, c),
  sphereFitDist: q => sphereFitDist(q), sphereFrame: () => sphereFrame(),
  sphereFocusMonth: mo => sphereFocusMonth(mo), sphereWheel: (d, s2) => sphereWheel(d, s2),
  sphereStats: () => sphereStats(), sphereSpinAt: () => sphereSpin,
  sphereCfg: () => sphereCfg, sphereCfgSet: (k, v) => sphereCfgSet(k, v),
  sphereCfgReset: () => sphereCfgReset(), sphereCfgLabels: () => sphereCfgLabels(),
  spherePaneToggle: f => spherePaneToggle(f),
  /* 49-orbit.js 同样在本文件之后加载：一律箭头延迟取值 */
  orbitPlan: f => orbitPlan(f), orbitTransform: (a, b, c) => orbitTransform(a, b, c),
  orbitPlanetPos: (a, b) => orbitPlanetPos(a, b), orbitFitDist: q => orbitFitDist(q),
  orbitFrame: () => orbitFrame(), orbitFocusYear: y => orbitFocusYear(y),
  orbitFocusMonth: (mo, ins) => orbitFocusMonth(mo, ins), orbitYearStep: d => orbitYearStep(d),
  orbitWheel: (d, s2) => orbitWheel(d, s2), orbitStats: () => orbitStats(),
  orbitYearOf: () => orbitYearOf(), ORBIT: () => ORBIT,
  /* 50-galaxy / 51-orbitdraw 在本文件之后加载：同样是箭头延迟取值 */
  orbitEnter: k => orbitEnter(k), orbitUp: () => orbitUp(), orbitPick: h => orbitPick(h),
  orbitSiblingStep: d => orbitSiblingStep(d), orbitKeyNow: () => orbitKeyNow(),
  orbitNode: () => orbitNode(), orbitShellNeed: (a, b, c, d) => orbitShellNeed(a, b, c, d),
  orbitShellsOf: n => orbitShellsOf(n), orbitCardPos: (a, b, c, d, e) => orbitCardPos(a, b, c, d, e),
  drawOrbitScene: () => drawOrbitScene(),
  galaxyNode: k => galaxyNode(k), galaxyRoot: () => galaxyRoot(), galaxyLatest: () => galaxyLatest(),
  galaxyCrumb: k => galaxyCrumb(k), galaxyDrill: (a, b, c) => galaxyDrill(a, b, c),
  galaxySiblings: k => galaxySiblings(k), galaxyParent: k => galaxyParent(k),
  galaxyValidate: k => galaxyValidate(k), galBins: (a, b, c) => galBins(a, b, c),
  GAL: () => GAL, GAL_KIND_NAME: () => GAL_KIND_NAME,
  depthTransform, depthStations, sceneMix, wheelStep, syncSceneButtons,
  replay, replayList, startReplay, stopReplay, replayGo, replayStep, replayTogglePlay, replayTick, replayPaint,
  replaySetSpeed, replaySpeedCycle, CRUISE_SPEED, CRUISE_SPEEDS,
  diskAudit,
  /* 45-audit.js 在本文件之后加载：直接写函数名会撞 TDZ（ReferenceError），一律延迟取 */
  auditOpen: () => auditOpen(), auditRender: r => auditRender(r), auditRenderAll: l => auditRenderAll(l),
  auditText: r => auditText(r), auditSec: (r, o) => auditSec(r, o),
  auditCopy: () => auditCopy(), auditClose: () => auditClose(), auditIsOpen: () => auditIsOpen(),
  entryZ, replayCruiseInit, replayCruiseTick, replayShowQuiet, replaySetDir, replaySetMode, CRUISE_SPEED,
  crc32, buildZip, parseZip, exportBackup, importBackup, imageBytes,
  packEntry, exportEntry, downloadImage,
  parseExifDate, readTiffDate, fileBytes, fileShotDate, quickImport,
  parseExifMeta, exifOfShot, fileShotMeta,
  impMode, impModeLoad, impModeSave, impModeSync, impModeSet, impParseDay, impFixedDay,
  IMP_MODE_KEY,
  // 视频当封面（P1）：元数据 / 海报帧 / 落库
  isVideoFile, mmss, videoDims, grabPoster, pushVideo, vidCoverOf, vidPosterURL, delVideoMedia,
  // 动态卡片（P3）：视窗里那几段视频自己播
  vplayCfg, VPLAY_DEFAULT, VPLAY_KEY, VPLAY_POOL_CAP, vplayLoad, vplaySave, vplaySet,
  vplaySyncLabels, vplayPoolSize, vplayCandidates, vplayPlan, vplayLoopOf, vplayFrameOf,
  VPLAY_MIN_W, VPLAY_KEEP_W,
  vplayCover, vplayTick, vplayWatch, vplayStopAll, vplayBlocked, vplayActive,
  VID_RATES, vidRate, vidSetRate, vidCycleRate, vidRateLabel, vidRateChips, vidViewSync, vidViewClose,
  vidSrcOf, vidUpload, diskMediaPut, mergeVideos, vplayLoopOf,
  vidViewToggle, downloadVideo,
  // 记忆的增删改 / 存储（纵深视图之外的另一半）
  normalizeDraft, attachEntry, recount, rebuildUserLayer, saveUserEntries, loadUserEntries,
  hashSeed, openComposer, closeComposer, saveDraft, deleteEntry, draft, cardImage, drawCover,
  IMG_TINY, tinyOf, tinyZOf, PHOTO_CLIP_MIN, PHOTO_TINY_W, state,
  multiCount, multiEnter, multiExit, exitMulti, multiToggle, multiLayerList, multiSetAll, multiClear,
  multiTagSuggest, multiTagToggle, multiTagApply, monthWipe, monthWipeTargets,
  multiDelete, multiDoDelete,
  // 原图与磁盘：IndexedDB 媒体表 + data/ 年/月/日 落盘
  DB, DISK, idbOpen, idbReset, storeAllEntries, storePutEntry, storeGetMedia, storePutMedia,
  storePhoto: (b, o) => storePhoto(b, o),
  /* 地点轴（46 在本文件之后加载：必须箭头延迟取值，直接写函数名会 TDZ） */
  geoPlan: f => geoPlan(f), geoStats: () => geoStats(), geoFocus: (g, i) => geoFocus(g, i),
  geoFrame: () => geoFrame(), geoWheel: (d, s) => geoWheel(d, s), geoAxisCfg: () => GEOAXIS,
  themePlan: f => themePlan(f), themeStats: () => themeStats(), themeFocus: (t, i) => themeFocus(t, i),
  themeFrame: () => themeFrame(), themeWheel: (d, s) => themeWheel(d, s), themeRailCfg: () => THEMERAIL,
  themeTransform: (en, t, p) => themeTransform(en, t, p), themeZOf: (p, d) => themeZOf(p, d),
  railTimeOf: e => railTimeOf(e),
  geoTransform: (en, g) => geoTransform(en, g), geoRadiusOf: g => geoRadiusOf(g),
  storeDelMedia: id => storeDelMedia(id), storePutHash: r => storePutHash(r), storeGetHash: h => storeGetHash(h),
  storeDelEntry, storeDelMedia, urlCache, urlMissAt, syncEntryImages,
  mediaURL, entryImageURL, thumbURLOf, materializeImages, persistEntries, pushMedia,
  diskPing, diskPush, diskImport, diskDelete, apiBase, updateStoreChip, migrateLegacy,
  dataURLToBlob, blobToDataURL, shrinkToBlob, refreshOpenImages, memMode: () => memMode,
  getUserEntries: () => userEntries,
  setUserEntries: list => { userEntries = list; },
  // 详情面板（视频/多图的断言要用）
  showDetail, hideDetail,
  // 新建面板的接线入口：顶栏按钮 / N 键都走它，测试也从这里开面板
  // 多层记忆空间（测试与调试的出口）
  // 注意：26-space.js 在本文件之后才执行，这里一律用箭头延迟取值，不能直接写函数名
  spaceActiveId: () => spaceActiveId, spaceActiveName: () => spaceActiveName(),
  spaceList: () => spaceList(), spaceCountOf: id => spaceCountOf(id),
  spaceNew: (n, e) => spaceNew(n, e), spaceRename: (i, n) => spaceRename(i, n),
  spaceDrop: id => spaceDrop(id), spaceSwitch: id => spaceSwitch(id), spaceEnsure: () => spaceEnsure(),
  // 常驻空间（27 在本文件之后加载，所以一律用箭头延迟取值）
  spacePinned: id => spacePinned(id), spacePin: (i, o) => spacePin(i, o),
  spaceResidentHas: id => spaceResidentHas(id), spaceResidentList: () => spaceResidentList(),
  spaceCacheSave: id => spaceCacheSave(id), spaceCacheRestore: id => spaceCacheRestore(id),
  spaceCacheDrop: id => spaceCacheDrop(id), spaceCachedCount: id => spaceCachedCount(id),
  spaceResidentMax: () => SPACE_RESIDENT_MAX,   // 常量在 27 里，只能延迟取
  spaceResident: () => spaceResident,           // 快照表本身（测试用；也是 27 里的 const）
  imgCache: () => imgCache,                     // 解码图片表（03-media 的 const，测试用）
  spaceEntriesKey: id => spaceEntriesKey(id), spaceDbName: id => spaceDbName(id),
  spaceWhereKey: id => spaceWhereKey(id),
  spaceWhereSave: id => spaceWhereSave(id), spaceWhereLoad: id => spaceWhereLoad(id),
  spaceWhereApply: q => spaceWhereApply(q),
  spaceChipRender: () => spaceChipRender(), spaceMenuRender: () => spaceMenuRender(),
  spaceMenuToggle: f => spaceMenuToggle(f),
  newbtn: $('newbtn'), saveBtn: $('c-save'), state, updateStats,
  // 28-diag 在本文件之后加载（TDZ），只能写成箭头延迟取值
  diagToggle: f => diagToggle(f),
  diagProbeToggle: f => diagProbeToggle(f),
  // 37/38 在本文件之后才执行（const 的 TDZ），一律箭头延迟取值
  brainLinkAdd: (a, b) => brainLinkAdd(a, b), brainLinkDel: (a, b) => brainLinkDel(a, b),
  brainLinkToggle: (a, b) => brainLinkToggle(a, b), linkCountOf: en => linkCountOf(en),
  linkPairs: () => linkPairs(), brainLinkPaint: () => brainLinkPaint(),
  drawBrainLinks: n => drawBrainLinks(n), brainLinkCancel: () => brainLinkCancel(),
  linkMode: () => linkMode, LINK_MAX: () => LINK_MAX, linkAura: () => linkAura,
  brainLinkToggleMode: () => brainLinkToggleMode(), brainLinkPick: en => brainLinkPick(en),
  mdLite: v => mdLite(v), mdInline: v => mdInline(v), mdEsc: v => mdEsc(v),
  graphToggle: () => graphToggle(), graphBuild: () => graphBuild(), graphFit: () => graphFit(),
  graphSyncBtn: () => graphSyncBtn(), GRAPH: () => GRAPH,
  todayToggle: () => todayToggle(), todayItems: () => todayItems(), todayGo: id => todayGo(id),
  todayRender: () => todayRender(), todaySyncBtn: () => todaySyncBtn(),
  heatCounts: y => heatCounts(y), heatLevel: n => heatLevel(n),
  heatDaysIn: (y, m) => heatDaysIn(y, m), heatPanelSize: () => heatPanelSize(),
    urlTouch: k => urlTouch(k), urlTrim: () => urlTrim(), urlPinned: u => urlPinned(u),
    urlCacheCap: () => urlCacheCap(),
    imgPrune: () => imgPrune(),
    lruStats: () => ({ urls: urlCache.size, max: urlCacheCap(), evicted: urlEvicted,
      px: imgBlobs, pxMax: IMG_CACHE_PX, reclaimed: imgReclaimed, decoded: imgCache.size }),
    diagStats: () => diagStats(),
  diagFrame: (t, u, d, f) => diagFrame(t, u, d, f), diagRender: () => diagRender(),
  // 29-trash 在本文件之后加载（TDZ），同样只能延迟取值
  trashToggle: f => trashPanelToggle(f), trashRender: () => trashRender(),
  trashRestore: id => trashDoRestore(id), trashPurge: id => trashDoPurge(id),
  trashEmpty: () => trashDoEmpty(), trashArmGet: () => trashArm,
  trashCount: () => trashCount(), trashOf: r => trashOf(r),
  trashMark: (r, why) => trashMark(r, why),
  // 30-search / 31-roam 在本文件之后加载（TDZ），一律箭头延迟取值
  normTags: v => normTags(v),
  /* 音频备忘（33-audio.js） */
  isAudioFile: f => isAudioFile(f), auLabel: d => auLabel(d),
  auPeaks: (b, n) => auPeaks(b, n), auCanvas: (pk, du, lb) => auCanvas(pk, du, lb),
  pushAudio: f => pushAudio(f), auUpload: r => auUpload(r),
  recUpgrade: r => recUpgrade(r), recSchema: () => REC_SCHEMA,
  auCoverOf: e => auCoverOf(e), auSrcOf: a => auSrcOf(a), auPosterURL: e => auPosterURL(e),
  /* 音频在查看模式里的播放（35-audioui 在本文件之后加载 → 箭头延迟取值，别写死） */
  auViewSync: e => auViewSync(e), auViewToggle: () => auViewToggle(), auViewSeek: d => auViewSeek(d),
  auViewClose: () => auViewClose(), auViewPlaying: () => auViewPlaying(),
  auViewMounted: () => (auView.mid || ''),
  auPlayerLoad: e => auPlayerLoad(e), auPlayerStop: () => auPlayerStop(), auPlayerToggle: () => auPlayerToggle(),
  /* 目录整拖（32-dropdir.js） */
  dirNaturalCmp: (a, b) => dirNaturalCmp(a, b), dirSortFiles: fs => dirSortFiles(fs),
  dirFilesFromDrop: dt => dirFilesFromDrop(dt),
  /* 数据搬迁（34-migrate.js） */
  migTargetOf: id => migTargetOf(id), migBytes: n => migBytes(n),
  migOpen: f => migOpen(f), migLoad: () => migLoad(), migStart: () => migStart(),
  migStateGet: () => migState,
  /* 36-cardmarks.js 在 25 之后加载：必须延迟取值，直接写函数名会 ReferenceError */
  drawWeekMarks: (...a) => drawWeekMarks(...a), jumpWeek: (...a) => jumpWeek(...a),
  walkWeek: (...a) => walkWeek(...a),
  searchParse: q => searchParse(q), searchScore: (r, p) => searchScore(r, p),
  searchRun: q => searchRun(q), searchTopTags: n => searchTopTags(n),
  searchOpen: f => searchOpen(f), searchOpenNow: () => searchOpenNow(),
  searchByTag: t => searchByTag(t), searchGoto: i => searchGoto(i),
  searchRowsGet: () => searchRows, searchSelGet: () => searchSel,
  roamGet: () => roam, roamStart: () => roamStart(), roamStop: q => roamStop(q),
  roamPause: f => roamPause(f), roamPick: () => roamPick(), roamStep: f => roamStep(f),
  roamWeight: n => roamWeight(n), roamSeenGet: () => roamSeenGet(),
  roamSeenCount: id => roamSeenCount(id), roamSeenReset: () => roamSeenReset(),
  roamMark: id => roamMark(id), roamCoverage: () => roamCoverage(), roamPrune: () => roamPrune(),
  roamFresh: p => roamFresh(p), roamWeighted: p => roamWeighted(p),
  ROAM_DWELL: () => ROAM_DWELL,
  roamDwellGet: () => roamDwellGet(), roamDwellSet: ms => roamDwellSet(ms),
  APP_VER: () => APP_VER, drawWaveIn: (c, x, y, w, h, pk, a) => drawWaveIn(c, x, y, w, h, pk, a),
  auRefine: (m, p, f, l) => auRefine(m, p, f, l), auPeaksFake: n => auFakePeaks(n),
};
