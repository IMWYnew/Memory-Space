/* == 15-hud.js == 面包屑 / 迷你时间轴 / 详情面板 / 图片查看模式（原 app.js:2694-3009）
   职责：renderCrumb / buildTimeline / markTimeline / showDetail / hideDetail / viewer*(openViewer/closeViewer/viewerStep…), syncDepthMonth 在这一段
   依赖：14（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 11. HUD ---------------- */
const $ = id => document.getElementById(id);
const introEl = $('intro');

function renderCrumb() {
  const parts = [];
  parts.push('<a data-act="all">全部记忆</a>');
  if (state.year) {
    parts.push('<span class="sep">/</span><a data-act="year">' + state.year + '</a>');
  }
  if (state.month) {
    if (state.scene === 'spiral') {
      parts.push('<span class="sep">/</span><a data-act="quarter">Q' + state.month.q + '</a>');
    } else {
      parts.push('<span class="sep">/</span><a data-act="axis">纵深</a>');
    }
    parts.push('<span class="sep">/</span><b>' + state.month.m + '月</b>');
    parts.push('<span class="sep">·</span><span>' + state.month.count + ' 条</span>');
  }
  $('crumb').innerHTML = parts.join('');
}

$('crumb').addEventListener('click', e => {
  const a = e.target.closest('a');
  if (!a) return;
  const act = a.dataset.act;
  if (act === 'all') frameAll();
  if (act === 'year' && state.year) focusYear(world.years.find(y => y.y === state.year));
  if (act === 'quarter' && state.month) {
    const qt = world.years.find(y => y.y === state.month.y).quarters[state.month.q - 1];
    focusQuarter(qt);
  }
  if (act === 'axis' && state.month) focusStation(state.month);
});

function buildTimeline() {
  const list = $('tl-list');
  let html = '<li class="all" data-year="all"><i></i>全部</li>';
  world.years.slice().reverse().forEach(yr => {
    html += `<li data-year="${yr.y}"><i style="color:hsl(${hueOf(yr.y)},85%,72%)"></i>${yr.y}<em>${yr.count}</em></li>`;
  });
  list.innerHTML = html;
  list.onclick = e => {                       // 用 onclick：重建年份列表时不会越绑越多
    const li = e.target.closest('li');
    if (!li) return;
    if (li.dataset.year === 'all') frameAll();
    else focusYear(world.years.find(y => y.y === Number(li.dataset.year)));
  };
}
buildTimeline();

function markTimeline() {
  document.querySelectorAll('#tl-list li').forEach(li => {
    const v = li.dataset.year;
    li.classList.toggle('on', v !== 'all' && Number(v) === state.year);
  });
}

/* 标签是用户随手写的文本，拼进 innerHTML 前要把引号/尖括号转掉，否则一个 \" 就把属性断开了 */
function hudEsc(v) {
  return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showDetail(en) {
  const d = $('detail');
  const t = (en.video ? TYPE.video : TYPE[en.type]) || TYPE.photo;
  $('d-tag').textContent = t.label;
  $('d-tag').style.color = hsl(t.hue, 85, 68);
  $('d-title').textContent = en.title;
  const wk = weeksOfMonth(en.month).find(w => w.entries.indexOf(en) >= 0);
  /* EXIF 器材与坐标（有就接在日期后面；一张卡片只占一行，别为它单开一块） */
  let metaLine = `${en.date} · ${en.m}月${wk ? ' · ' + wk.label : ''} · Q${en.month.q} · ${en.y}年`;
  const ex = en.exif;
  if (ex) {
    if (ex.camera) metaLine += ' · ' + ex.camera + (ex.lens ? ' ' + ex.lens : '');
    if (typeof ex.lat === 'number' && typeof ex.lon === 'number') {
      metaLine += ' · ' + ex.lat.toFixed(5) + ', ' + ex.lon.toFixed(5);
    }
  }
  $('d-meta').textContent = metaLine;
  const tg = $('d-tags');
  if (tg) {
    const list = (en.tags || []).map(t => String(t));
    tg.innerHTML = list.map(t => '<button class="d-chip" data-tag="' + hudEsc(t) + '">#' + hudEsc(t) + '</button>').join('');
    tg.classList.toggle('on', list.length > 0);
  }
  const ph = $('d-photo');
  /* 视频卡没有 images：底图用海报帧（卡片上已经解码过，这里基本是缓存命中） */
  const video = (en.videos && en.videos[0]) || null;
  const src = entryImageURL(en, 'orig')
    || (video && video.poster ? mediaURL(video.poster, 'orig') : null);
  const nImg = (en.images && en.images.length) || (src ? 1 : 0);
  ph.style.background = src
    ? `#06080f url("${src}") center/cover no-repeat`
    : `linear-gradient(155deg, hsl(${en.hue},55%,34%), hsl(${en.hue + 26},60%,14%) 62%, hsl(${en.hue - 18},45%,9%))`;
  ph.innerHTML = '<span class="cap">' +
    (video ? `视频 ${mmss(video.dur)} · ${video.w}×${video.h} · 播放与倍速在下一版`
         : src ? (nImg > 1 ? `${nImg} 张照片 · 点击放大` : '点击放大')
         : (en.type === 'photo' ? '演示图片位 · 点击放大' : '内容预览 · 点击放大')) +
    '</span>';
  /* 正文支持极简 Markdown（38-md.js 在本文件之后加载，typeof 守卫） */
  if (typeof mdLite === 'function' && en.body) $('d-body').innerHTML = mdLite(en.body);
  else $('d-body').textContent = en.body || '';
  /* 音频备忘：详情里挂一个播放条；没有音频就把条收起来 */
  if (typeof auPlayerLoad === 'function') auPlayerLoad(en);
  // 多图时列一排小图，每张右上角都能单独下原图
  const album = $('d-album');
  if (album) {
    const imgs = en.images || [];
    if (imgs.length > 1) {
      album.innerHTML = imgs.map((im, i) => {
        const u = thumbURLOf(im) || '';
        return `<button class="d-th" data-i="${i}" title="下载第 ${i + 1} 张原图"><i style="background-image:url('${u}')"></i><b>⤓</b></button>`;
      }).join('');
      album.classList.add('on');
    } else {
      album.innerHTML = '';
      album.classList.remove('on');
    }
  }
  const list = en.month.entries;
  $('d-idx').textContent = (list.indexOf(en) + 1) + ' / ' + list.length;
  d.classList.add('on');
  if (typeof brainLinkPaint === 'function') brainLinkPaint();
}
function hideDetail() {
  $('detail').classList.remove('on');
  if (typeof auPlayerStop === 'function') auPlayerStop();
}

/* ---------------- 11.5 图片查看模式 ----------------
   点卡片右下角的图 / 点详情面板的图 → 图片浮到屏幕中央，背景透明（3D 场景还看得见）。
   滚轮改缩放；左键拖动被弹簧追着走（拖起来像在推一张软卡片，松手会轻微荡回去）；
   越界不是硬卡住，而是逐渐"拖不动"，松手弹回；点图片以外的地方退出。 */
const viewer = {
  open: false, s: 1, x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0,
  en: null, i: 0, drag: null, raf: 0, minS: 0.6, maxS: 4.5,
  press: null, moved: 0                    // 按下点 + 累计位移：判断"点一下"还是"拖了一把"
};

/* 这条内容有几张图（老数据可能只有一张 img） */
function viewerCount(en) {
  const e = en || viewer.en;
  if (!e) return 0;
  if (e.video) return 1;                   // 视频一段算"这一张"：没有左右切换 ---------------
  const n = (e.images && e.images.length) || 0;
  return n || (imageURLOf(e, 0, 'orig') ? 1 : 0);
}
function viewerBaseSize() {
  const v = viewer.en && viewer.en.video;
  const ar = v && v.w && v.h ? v.w / v.h : 0;
  if (ar) {                                          /* 视频按自己的画幅摆，不再套 4:3 的黑边 */
    const bw = Math.min(W * 0.62, H * 0.84 * ar);
    return { bw, bh: bw / ar };
  }
  const bw = Math.min(W * 0.54, H * 0.84 * 1.3333);
  return { bw, bh: bw * 0.75 };                      // 4:3 画面
}
/* 能拖多远：拖到图片只剩 28% 还在画面里为止（再往外靠皮筋顶着） */
function viewerLimits() {
  const b = viewerBaseSize();
  const hw = b.bw * viewer.s, hh = b.bh * viewer.s;
  return {
    lw: Math.max(40, (W + hw) / 2 - hw * 0.28),
    lh: Math.max(40, (H + hh) / 2 - hh * 0.28)
  };
}
/* 皮筋：越界之后每像素只跟 35%，而且不封死——拖不动的手感来自这里 */
function rubber(v, lim) {
  const a = Math.abs(v);
  if (a <= lim) return v;
  return Math.sign(v) * (lim + (a - lim) * 0.35);
}
function applyViewer() {
  const img = $('v-img');
  const tf = `translate(-50%,-50%) translate(${viewer.x.toFixed(1)}px,${viewer.y.toFixed(1)}px) scale(${viewer.s.toFixed(3)})`;
  if (img) img.style.transform = tf;
  /* 视频和图片是同一层上的两块：缩放/拖动必须一起动，不然播放时一拖就错位。
     动作打在包着 <video> 的壳上（直接写 <video> 的 transform 在硬件叠加层下不跟手） */
  const vv = $('v-vwrap');
  if (vv) vv.style.transform = tf;
}
/* 弹簧：目标点(tx,ty)领先实际位置，实际位置追着它跑；阻尼略小 → 松手会晃一下 */
function viewerStep() {
  if (!viewer.open) { viewer.raf = 0; return; }
  const K = 0.16, C = 0.78;
  viewer.vx = (viewer.vx + (viewer.tx - viewer.x) * K) * C;
  viewer.vy = (viewer.vy + (viewer.ty - viewer.y) * K) * C;
  viewer.x += viewer.vx;
  viewer.y += viewer.vy;
  applyViewer();
  const busy = viewer.drag ||
    Math.abs(viewer.x - viewer.tx) > 0.25 || Math.abs(viewer.y - viewer.ty) > 0.25 ||
    Math.abs(viewer.vx) > 0.06 || Math.abs(viewer.vy) > 0.06;
  if (busy) {
    viewer.raf = requestAnimationFrame(viewerStep);
  } else {
    viewer.x = viewer.tx; viewer.y = viewer.ty;
    viewer.vx = 0; viewer.vy = 0;
    applyViewer();
    viewer.raf = 0;
  }
}
function viewerKick() {
  if (viewer.open && !viewer.raf) viewer.raf = requestAnimationFrame(viewerStep);
}
/* 把"第 i 张"画到屏幕上：背景图 + 左下角标题 + 右上角计数 + 底部缩略图条 */
function viewerRender() {
  const en = viewer.en;
  if (!en) return;
  const n = viewerCount(en);
  viewer.i = n ? ((viewer.i % n) + n) % n : 0;
  /* 视频走另一条路：真解码原片，画在 #v-video 里（和 #v-img 同一套 transform） */
  const isVid = !!(en.video);
  const isAud = !!(en.audio);      /* 音频备忘：波形图当封面，点画面播放/暂停 */
  const src = isVid ? null : imageURLOf(en, viewer.i, 'orig');
  const b = viewerBaseSize();
  const img = $('v-img');
  if (img) {
    img.style.width = b.bw + 'px';
    img.style.height = b.bh + 'px';
    img.style.background = isVid
      ? '#06080f'
      : src
      ? `#06080f url("${src}") center/contain no-repeat`
      : `radial-gradient(120% 92% at 26% 14%, hsl(${en.hue},62%,48%), hsl(${en.hue + 24},58%,22%) 58%, hsl(${en.hue - 16},46%,10%))`;
    img.innerHTML = `<span class="v-cap">${en.date} · ${en.title}` +
      (isVid
        ? ` · 视频 ${mmss(en.video.dur)} · ${vidRateLabel(vidRate())} · 点画面播放/暂停 · [ ] 变速`
        : isAud
        ? ` · 音频 ${auLabel(en.audio.dur) || mmss(0)} · 点画面播放/暂停 · ← → 跳 5 秒 · [ ] 变速`
        : n > 1 ? ` · 第 ${viewer.i + 1} / ${n} 张` : src ? '' : ' · 演示图片位') + `</span>`;
  }
  if (isVid) {
    const v = vidViewSync(en);
    const wb = $('v-vwrap');
    if (wb) { wb.style.width = b.bw + 'px'; wb.style.height = b.bh + 'px'; }
    if (v) { v.style.width = '100%'; v.style.height = '100%'; }
  } else {
    vidViewClose();
  }
  /* 音频走第三條路：声音在 <audio> 里，画面还是那张波形图 */
  if (isAud) { if (typeof auViewSync === 'function') auViewSync(en); }
  else if (typeof auViewClose === 'function') auViewClose();
  vidRateChips();
  const vh = $('v-hud');
  if (vh) vh.classList.toggle('vid', isVid || isAud);   // 底部提示条：看视频/听音频才写"空格 [ ]" 
  const cnt = $('v-count');
  if (cnt) { cnt.textContent = n > 1 ? `${viewer.i + 1} / ${n}` : ''; cnt.classList.toggle('on', n > 1); }
  const multi = n > 1 && !isVid;          // 一段视频没有"下一张"
  ['v-prev', 'v-next'].forEach(id => {
    const b2 = $(id);
    if (b2) { b2.classList.toggle('on', multi); b2.disabled = !multi; }
  });
  const strip = $('v-strip');
  if (strip) {
    if (multi) {
      strip.innerHTML = (en.images || []).map((im, i) =>
        `<b class="v-th${i === viewer.i ? ' on' : ''}" data-i="${i}" title="看第 ${i + 1} 张">` +
        `<i style="background-image:url('${thumbURLOf(im) || ''}')"></i></b>`).join('');
      strip.classList.add('on');
    } else {
      strip.innerHTML = '';
      strip.classList.remove('on');
    }
  }
}
/* 切到第 i 张：换图 + 归位（别让上一张的放大和偏移带过来） */
function viewerSetIndex(i) {
  const en = viewer.en;
  if (!en) return 0;
  const n = viewerCount(en);
  if (!n) return 0;
  viewer.i = ((i % n) + n) % n;
  viewer.s = 1;
  viewer.x = viewer.y = viewer.vx = viewer.vy = viewer.tx = viewer.ty = 0;
  viewer.drag = null;
  viewerRender();
  applyViewer();
  viewerKick();
  return viewer.i;
}
function viewerNext(d) { return viewerSetIndex(viewer.i + (d || 1)); }

function openViewer(en, at) {
  if (!en) return false;
  viewer.open = true; viewer.en = en; viewer.i = at || 0; viewer.s = 1;
  const hints = $('hints');                              // 底部键位提示：查看模式里换成 #v-hud 那一行
  if (hints) hints.style.display = 'none';
  viewer.x = viewer.y = viewer.vx = viewer.vy = viewer.tx = viewer.ty = 0;
  viewer.drag = null;
  viewerRender();
  const v = $('viewer');
  if (v) v.classList.add('on');
  applyViewer();
  viewerKick();
  return true;
}
function closeViewer() {
  if (!viewer.open) return false;
  viewer.open = false; viewer.drag = null; viewer.en = null;
  viewer.press = null; viewer.moved = 0;
  vidViewClose(); vidRateChips();
  if (typeof auViewClose === 'function') auViewClose();
  if (viewer.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(viewer.raf);
  viewer.raf = 0;
  const v = $('viewer');
  if (v) v.classList.remove('on');
  const hints = $('hints');
  if (hints) hints.style.display = '';
  const img = $('v-img');
  if (img) img.classList.remove('grabbing');
  return true;
}
function viewerZoom(factor) {
  if (!viewer.open) return viewer.s;
  viewer.s = clamp(viewer.s * factor, viewer.minS, viewer.maxS);
  const L = viewerLimits();
  viewer.tx = clamp(viewer.tx, -L.lw, L.lw);
  viewer.ty = clamp(viewer.ty, -L.lh, L.lh);
  viewerKick();
  return viewer.s;
}
/* 拖动 = 移动"目标点"，实际位置由弹簧追（所以拖起来有惯性/回弹） */
function viewerPanBy(dx, dy) {
  if (!viewer.open) return { x: viewer.tx, y: viewer.ty };
  const L = viewerLimits();
  viewer.tx = rubber(viewer.tx + dx, L.lw);
  viewer.ty = rubber(viewer.ty + dy, L.lh);
  viewerKick();
  return { x: viewer.tx, y: viewer.ty };
}

/* 命中判定要能往上找：倍速胶囊是 <b class="v-rate">，它自己没有 id */
function inBox(t, id) {
  let n = t;
  for (let k = 0; n && k < 8; k++) {
    if (n.id === id) return true;
    n = n.parentNode;
  }
  return false;
}
$('d-photo').addEventListener('click', () => { if (state.entry) openViewer(state.entry); });
$('v-close').addEventListener('click', e => { e.stopPropagation(); closeViewer(); });
$('viewer').addEventListener('wheel', e => {
  if (!viewer.open) return;
  e.preventDefault();
  viewerZoom(Math.exp(-e.deltaY * 0.0016));
}, { passive: false });
$('viewer').addEventListener('pointerdown', e => {
  if (!viewer.open || e.button !== 0) return;
  const t = e.target;
  // 工具按钮（下载 / 关闭 / 切换）不算"点图片外"，别把查看模式关了
  if (t && ['v-save', 'v-close', 'v-prev', 'v-next', 'v-count'].indexOf(t.id) >= 0) return;
  // 倍速胶囊（<b class="v-rate"> 自己没有 id，得往上找）与底部缩略图条同理
  if (inBox(t, 'v-rate') || inBox(t, 'v-strip')) return;
  if (t && t.className && String(t.className).split(' ').indexOf('v-th') >= 0) return;
  // 画面本体：图片块、它的标题、以及压在上面的 <video>（漏了 v-video，点视频就成了"点图片外"→退出）
  const onImg = !!t && (inBox(t, 'v-img') || inBox(t, 'v-video')
    || (t.className && String(t.className).indexOf('v-cap') >= 0));
  if (!onImg) { closeViewer(); return; }          // 点图片以外 = 退出
  viewer.drag = { x: e.clientX, y: e.clientY };
  viewer.press = { x: e.clientX, y: e.clientY };
  viewer.moved = 0;
  const img = $('v-img');
  if (img) img.classList.add('grabbing');
  viewerKick();
});
window.addEventListener('pointermove', e => {
  if (!viewer.drag || !viewer.open) return;
  const dx = e.clientX - viewer.drag.x, dy = e.clientY - viewer.drag.y;
  viewer.drag.x = e.clientX; viewer.drag.y = e.clientY;
  viewer.moved += Math.abs(dx) + Math.abs(dy);
  viewerPanBy(dx, dy);
});
window.addEventListener('pointerup', () => {
  if (!viewer.drag) return;
  const L = viewerLimits();
  viewer.tx = clamp(viewer.tx, -L.lw, L.lw);      // 松手 → 目标点收回界内，弹簧荡回去
  viewer.ty = clamp(viewer.ty, -L.lh, L.lh);
  viewer.drag = null;
  const img = $('v-img');
  if (img) img.classList.remove('grabbing');
  /* 视频：几乎没动 = 当成"点一下"，播放 ⇄ 暂停（拖了就别误触） */
  if (viewer.en && viewer.en.video && viewer.moved < 6) vidViewToggle();
  /* 音频同理：点一下波形图 = 播放 ⇄ 暂停（拖了就不算点） */
  else if (viewer.en && viewer.en.audio && viewer.moved < 6 && typeof auViewToggle === 'function') auViewToggle();
  viewer.press = null; viewer.moved = 0;
  viewerKick();
});

$('d-close').addEventListener('click', () => { state.entry = null; state.level = 'month'; hideDetail(); renderCrumb(); });
$('d-prev').addEventListener('click', () => {
  if (!state.entry) return;
  const list = state.entry.month.entries;
  const i = (list.indexOf(state.entry) - 1 + list.length) % list.length;
  openEntry(list[i]);
});
$('d-next').addEventListener('click', () => {
  if (!state.entry) return;
  const list = state.entry.month.entries;
  const i = (list.indexOf(state.entry) + 1) % list.length;
  openEntry(list[i]);
});

document.querySelectorAll('#modes button').forEach(btn => {
  btn.addEventListener('click', () => setView(btn.dataset.mode));
});

// 左键旋转开关：按钮 + R 键；刷新后保留上一次的选择
