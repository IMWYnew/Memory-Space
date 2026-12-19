/* == 43-cardsprite.js == 卡片底 / 边框的位图缓存
   职责：cardBodySprite / cardEdgeSprite / cardSprClear
   依赖：01（rr / hsl）、08（dpr）、09（q8）
   ========================================================================== */
/* 卡底与边框以前是「每帧 × 每卡」各画一次：一次圆角路径 + 一次全卡渐变填充 + 一次 1px 描边。
   实测（377 卡 / 2× 精度）关掉边框 36fps→72fps、关掉卡底 36fps→48fps —— 这两项就是掉帧的大头。
   而同一 (色相, 尺寸) 的卡底/边框长得完全一样，所以按 q8 量化后烤成位图，之后每卡只剩
   一次 drawImage。套路与 08-camera.js 的 glow() 一致（同一张离屏 canvas 反复用）。

   为什么不干脆全烤：选中 / 悬停 / 多选这三类卡的边框颜色与线宽是逐帧变的（含呼吸动画），
   而屏幕上同时最多也就几张 —— 它们继续走矢量路径，热路径上剩下的全是"安静"的卡。 */
const CARD_SPR_PX = 12e6;      // 位图总量预算（12MP ≈ 48MB 显存/内存）
const CARD_SPR_MAX = 96;       // 条数上限：色相 × 尺寸档，屏幕上同时出现不了这么多
const CARD_SPR_PAD = 2;        // 四周留白：1px 描边的外半侧要放得下，别被位图边缘切掉
const CARD_SPR_MIN = 12;       // 比这更小的卡画位图不比画路径便宜，直接走矢量
const cardSprCache = new Map();

/* 位图按物理像素烤：主画布已经被 (dpr,0,0,dpr) 缩放过，位图也用同样的倍率才不糊。
   超过 2× 不再加码 —— 卡片本来就不大，再高只是白烧显存。 */
function cardSprScale() {
  const s = (typeof dpr === 'number' && dpr > 0) ? dpr : 1;
  return s > 2 ? 2 : s;
}

function cardSprPx() {
  let n = 0;
  cardSprCache.forEach(sp => { n += sp.px; });
  return n;
}

function cardSprStore(key, spr) {
  if (cardSprCache.size >= CARD_SPR_MAX) cardSprCache.delete(cardSprCache.keys().next().value);
  cardSprCache.set(key, spr);
  while (cardSprPx() > CARD_SPR_PX && cardSprCache.size > 1) {
    cardSprCache.delete(cardSprCache.keys().next().value);   // 插入序即 LRU：从最老的开始丢
  }
}

function cardSprClear() {
  cardSprCache.clear();
  photoSprCache.clear();
  photoSprPixels = 0;
}

/* 造一张 (w+2PAD) × (h+2PAD) 的离屏画布，坐标系原点挪到卡片中心，scale 已按 dpr 设好 */
function cardSprCanvas(w, h) {
  const ss = cardSprScale();
  const cw = w + CARD_SPR_PAD * 2, ch = h + CARD_SPR_PAD * 2;
  const pw = Math.max(2, Math.round(cw * ss)), ph = Math.max(2, Math.round(ch * ss));
  if (pw * ph > 4.2e6) return null;                 // 贴脸的巨卡：单张就吃掉半个预算，退回矢量
  const cv = document.createElement('canvas');
  cv.width = pw; cv.height = ph;
  const g = cv.getContext('2d');
  if (!g || !g.scale) return null;
  g.scale(ss, ss);
  g.translate(cw / 2, ch / 2);                      // 之后一律用「卡片中心」为原点画
  return { cv, g, px: pw * ph, box: [cw, ch] };
}

/* 卡底：竖向三段渐变（上亮下暗），可选叠一条 1px 深色硬边（对应原来 !cast 时才画的那条） */
function cardBodySprite(hue, w, h, rad, edge) {
  if (!(w >= CARD_SPR_MIN) || !(h > 0)) return null;
  const key = 'b' + (edge ? 'e' : '') + '|' + hue + '|' + q8(w) + '|' + q8(h);
  const hit = cardSprCache.get(key);
  if (hit) { cardSprCache.delete(key); cardSprCache.set(key, hit); return hit; }   // 命中挪到队尾
  const spr = cardSprCanvas(q8(w), q8(h));
  if (!spr) return null;
  const g = spr.g, qw = q8(w), qh = q8(h);
  rr(g, -qw / 2, -qh / 2, qw, qh, Math.min(4, qw * 0.07));
  if (edge) {
    g.strokeStyle = 'rgba(0,0,0,.34)';
    g.lineWidth = 2;
    g.stroke();
  }
  const gg = g.createLinearGradient(0, -qh / 2, 0, qh / 2);
  gg.addColorStop(0, hsl(hue, 48, 26, 1));
  gg.addColorStop(0.55, hsl(hue, 52, 17, 1));
  gg.addColorStop(1, hsl(hue, 58, 10, 1));
  g.fillStyle = gg;
  g.fill();
  cardSprStore(key, spr);
  return spr;
}

/* 边框：只有一圈 1px 圆角框（内部全透明），颜色是"安静态"的 hsl(hue,80,70,.32)。
   画的时候整体 globalAlpha = a，就等价于原来的 .32 * a。 */
function cardEdgeSprite(hue, w, h, rad) {
  if (!(w >= CARD_SPR_MIN) || !(h > 0)) return null;
  const key = 'e|' + hue + '|' + q8(w) + '|' + q8(h);
  const hit = cardSprCache.get(key);
  if (hit) { cardSprCache.delete(key); cardSprCache.set(key, hit); return hit; }
  const spr = cardSprCanvas(q8(w), q8(h));
  if (!spr) return null;
  const g = spr.g, qw = q8(w), qh = q8(h);
  rr(g, -qw / 2, -qh / 2, qw, qh, Math.min(4, qw * 0.07));
  g.strokeStyle = hsl(hue, 80, 70, 0.32);
  g.lineWidth = 1;
  g.stroke();
  cardSprStore(key, spr);
  return spr;
}

/* 小图预绘制铺满裁切和暗角，镜头缩放时复用同一源分辨率的位图。 */
const PHOTO_SPR_PX = 12e6;
const PHOTO_SPR_MAX = 512;
const photoSprCache = new Map();
let photoSprPixels = 0;

function photoSprite(im, w, h) {
  if (!im || !(im.naturalWidth > 0) || !(im.naturalHeight > 0)
      || !(w > 0) || !(h > 0) || im.naturalWidth > 160) return null;
  const ratio = w / h;
  const hit = photoSprCache.get(im);
  if (hit && Math.abs(hit.ratio - ratio) < 1e-6) {
    photoSprCache.delete(im);
    photoSprCache.set(im, hit);
    return hit.cv;
  }
  const pw = im.naturalWidth;
  const ph = Math.max(1, Math.round(pw / ratio));
  if (pw * ph > PHOTO_SPR_PX) return null;
  const cv = document.createElement('canvas');
  cv.width = pw; cv.height = ph;
  const g = cv.getContext('2d');
  if (!g) return null;
  g.imageSmoothingQuality = 'high';
  drawCover(g, im, 0, 0, pw, ph);
  const shade = g.createLinearGradient(0, ph * 0.38, 0, ph);
  shade.addColorStop(0, 'rgba(4,7,16,0)');
  shade.addColorStop(1, 'rgba(4,7,16,0.66)');
  g.fillStyle = shade;
  g.fillRect(0, 0, pw, ph);
  if (hit) {
    photoSprPixels -= hit.px;
    photoSprCache.delete(im);
  }
  const px = pw * ph;
  photoSprCache.set(im, { cv, ratio, px });
  photoSprPixels += px;
  while (photoSprPixels > PHOTO_SPR_PX || photoSprCache.size > PHOTO_SPR_MAX) {
    const oldest = photoSprCache.keys().next().value;
    photoSprPixels -= photoSprCache.get(oldest).px;
    photoSprCache.delete(oldest);
  }
  return cv;
}
