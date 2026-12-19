/* == 03-media.js == 照片文件 → 缩略图 + EXIF 拍摄时间（原 app.js:232-391）
   职责：fileToImage / shrinkImage / ingestFiles / parseExifDate / readTiffDate / fileShotDate / parseExifMeta（相机·镜头·GPS）/ exifOfShot / fileShotMeta
   依赖：02（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 1.6 图片：读文件 → 压成缩略图 ---------------- */
const IMG_MAX = 560;        // 长边上限（px）：详情/查看模式要放大看，所以留 560
const IMG_QUALITY = 0.72;
const IMG_TINY = 128;       // 远景卡片档：解码后的像素只有 560 版的 1/19
const imgCache = new Map(); // en.id → HTMLImageElement

function fileToImage(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('图片解码失败'));
      im.src = fr.result;
    };
    fr.onerror = () => reject(new Error('读取文件失败'));
    fr.readAsDataURL(file);
  });
}

/* 等比缩到长边 ≤ max，压成 JPEG dataURL；顺带记下缩略图尺寸（算 cover 裁剪用） */
function shrinkImage(im, max, q) {
  const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
  const s = Math.min(1, max / Math.max(iw, ih));
  const cw = Math.max(1, Math.round(iw * s)), ch = Math.max(1, Math.round(ih * s));
  const cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  cv.getContext('2d').drawImage(im, 0, 0, cw, ch);
  return { url: cv.toDataURL('image/jpeg', q), w: cw, h: ch };
}

/* 远景档：128px 一份。失败就当没有，调用方退回 560 版 */
async function tinyOf(im) {
  try { return await shrinkToBlob(im, IMG_TINY); } catch (e) { return null; }
}

/* 一批文件 → 预览（坏图跳过，不打断整批）；原图 file 留着，保存时才落进 IndexedDB */
function ingestFiles(files) {
  const list = Array.prototype.slice.call(files || []).filter(f => /^image\//.test(f.type || ''));
  return list.reduce((p, f) => p.then(async acc => {
    try {
      const im = await fileToImage(f);
      acc.push(Object.assign({ file: f }, shrinkImage(im, IMG_MAX, IMG_QUALITY)));
    } catch (e) { /* 跳过这张 */ }
    return acc;
  }), Promise.resolve([]));
}

/* ---------------- 1.4 读拍摄时间（EXIF DateTimeOriginal） ----------------
   批量导入要"按图片创建时间归类"，网页里唯一可靠的时间就是 JPEG 的 EXIF。
   这里只做最小解析：找 APP1 的 "Exif\0\0" → TIFF 头 → IFD0 的 0x0132(DateTime)
   或 ExifIFD 的 0x9003(DateTimeOriginal)。读不出来就退回文件的 lastModified。 */
function exifBaseOf(u8) {
  if (!u8 || u8.length < 4 || u8[0] !== 0xFF || u8[1] !== 0xD8) return -1;
  let i = 2;
  while (i + 4 <= u8.length) {
    if (u8[i] !== 0xFF) { i++; continue; }
    const marker = u8[i + 1];
    if (marker === 0xFF) { i++; continue; }
    if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
    if (marker === 0xDA || marker === 0xD9) break;            // 到图像数据了，后面没有 EXIF
    const len = (u8[i + 2] << 8) | u8[i + 3];
    if (marker === 0xE1 && len >= 8 &&
      u8[i + 4] === 0x45 && u8[i + 5] === 0x78 && u8[i + 6] === 0x69 &&
      u8[i + 7] === 0x66 && u8[i + 8] === 0x00 && u8[i + 9] === 0x00) {
      return i + 10;                                          // "Exif\0\0" 之后就是 TIFF 头
    }
    i += 2 + len;
  }
  return -1;
}
function parseExifDate(u8) {
  const base = exifBaseOf(u8);
  return base < 0 ? null : readTiffDate(u8, base);
}

function readTiffDate(u8, base) {
  if (base + 8 > u8.length) return null;
  const le = u8[base] === 0x49 && u8[base + 1] === 0x49;
  const be = u8[base] === 0x4D && u8[base + 1] === 0x4D;
  if (!le && !be) return null;
  const rd16 = o => le ? (u8[o] | (u8[o + 1] << 8)) : ((u8[o] << 8) | u8[o + 1]);
  const rd32 = o => le
    ? (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0
    : ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
  if (rd16(base + 2) !== 42) return null;
  const parse = s => {
    const m = /^(\d{4})[:\-\/](\d{2})[:\-\/](\d{2})/.exec(s || '');
    return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
  };
  const readStr = (off, cnt) => {
    if (off + cnt > u8.length) return '';
    let s = '';
    for (let k = 0; k < cnt; k++) { const c = u8[off + k]; if (!c) break; s += String.fromCharCode(c); }
    return s;
  };
  const walk = (ifdOff, want) => {
    if (ifdOff + 2 > u8.length) return null;
    const n = rd16(ifdOff);
    for (let k = 0; k < n; k++) {
      const e = ifdOff + 2 + k * 12;
      if (e + 12 > u8.length) break;
      if (rd16(e) === want) {
        const type = rd16(e + 2), count = rd32(e + 4);
        if (type === 2) {                       // ASCII
          const off = count <= 4 ? e + 8 : base + rd32(e + 8);
          return parse(readStr(off, count));
        }
        return null;
      }
    }
    return null;
  };
  const ifd0 = base + rd32(base + 4);
  // IFD0 里找 ExifIFD 指针 0x8769
  let exifPtr = null;
  if (ifd0 + 2 <= u8.length) {
    const n = rd16(ifd0);
    for (let k = 0; k < n; k++) {
      const e = ifd0 + 2 + k * 12;
      if (e + 12 > u8.length) break;
      if (rd16(e) === 0x8769) { exifPtr = base + rd32(e + 8); break; }
    }
  }
  if (exifPtr) {
    const dto = walk(exifPtr, 0x9003);          // DateTimeOriginal 优先
    if (dto) return dto;
  }
  return walk(ifd0, 0x0132);                    // 退而求其次：DateTime
}

/* EXIF 里除了时间，还有「用什么拍的」和「在哪拍的」。同一个 TIFF 头里三样都读。
   器材：IFD0 的 Make 0x010F / Model 0x0110，ExifIFD 的 LensModel 0xA434。
   坐标：IFD0 的 0x8825 指向 GPS IFD —— 0x0001 纬度参考(N/S)、0x0002 纬度（度/分/秒 三个 RATIONAL），
   0x0003/0x0004 是经度同理(E/W)。读不到的一律留空，不猜、不补默认值。 */
function parseExifMeta(u8) {
  const out = {};
  const base = exifBaseOf(u8);
  if (base < 0 || base + 8 > u8.length) return out;
  const le = u8[base] === 0x49 && u8[base + 1] === 0x49;
  if (!le && !(u8[base] === 0x4D && u8[base + 1] === 0x4D)) return out;
  const rd16 = o => le ? (u8[o] | (u8[o + 1] << 8)) : ((u8[o] << 8) | u8[o + 1]);
  const rd32 = o => le
    ? (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0
    : ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
  if (rd16(base + 2) !== 42) return out;
  const ascii = (e, count) => {
    const off = count <= 4 ? e + 8 : base + rd32(e + 8);
    if (off + count > u8.length) return '';
    let s = '';
    for (let k = 0; k < count; k++) { const c = u8[off + k]; if (!c) break; s += String.fromCharCode(c); }
    /* 有些机器会在字符串尾巴上留控制字符（甚至整段是垃圾字节）：清掉再判空，别把垃圾当器材名 */
    return s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  };
  /* 三个 RATIONAL 折成十进制度：30/1 度 + 16/1 分 + 2880/100 秒 */
  const coord = (e) => {
    if (rd16(e + 2) !== 5 || rd32(e + 4) < 3) return null;
    const off = base + rd32(e + 8);
    const mul = [1, 1 / 60, 1 / 3600];
    let v = 0;
    for (let k = 0; k < 3; k++) {
      const o = off + k * 8;
      if (o + 8 > u8.length) return null;
      const num = rd32(o), den = rd32(o + 4);
      if (!den) return null;
      v += (num / den) * mul[k];
    }
    return isFinite(v) ? v : null;
  };
  const walkIfd = (ifdOff, on) => {
    if (ifdOff + 2 > u8.length) return;
    const n = rd16(ifdOff);
    for (let k = 0; k < n; k++) {
      const e = ifdOff + 2 + k * 12;
      if (e + 12 > u8.length) break;
      on(rd16(e), e, rd16(e + 2), rd32(e + 4));
    }
  };
  const ifd0 = base + rd32(base + 4);
  let exifPtr = 0, gpsPtr = 0;
  walkIfd(ifd0, (tag, e) => {
    if (tag === 0x010F) out.make = ascii(e, rd32(e + 4));
    else if (tag === 0x0110) out.model = ascii(e, rd32(e + 4));
    else if (tag === 0x8769) exifPtr = base + rd32(e + 8);
    else if (tag === 0x8825) gpsPtr = base + rd32(e + 8);
  });
  if (exifPtr) {
    walkIfd(exifPtr, (tag, e) => {
      if (tag === 0xA434) out.lens = ascii(e, rd32(e + 4));
    });
  }
  if (gpsPtr) {
    let lat = null, lon = null, latRef = 'N', lonRef = 'E';
    walkIfd(gpsPtr, (tag, e, type, cnt) => {
      if (tag === 0x0001) latRef = ascii(e, cnt);
      else if (tag === 0x0002) lat = coord(e);
      else if (tag === 0x0003) lonRef = ascii(e, cnt);
      else if (tag === 0x0004) lon = coord(e);
    });
    if (lat !== null && lon !== null) {
      out.lat = latRef === 'S' ? -lat : lat;
      out.lon = lonRef === 'W' ? -lon : lon;
    }
  }
  /* 空的键直接删掉：调用方拿 Object.keys 判有没有，留个 '' 会让人以为读到了东西 */
  ['make', 'model', 'lens'].forEach(k => {
    const v = String(out[k] || '').trim();
    if (v) out[k] = v; else delete out[k];
  });
  return out;
}

/* 压成一条能长期存进 entry.json 的 exif：只留相机、镜头、坐标，别把整包塞进去 */
function exifOfShot(s) {
  if (!s) return null;
  const o = {};
  const cam = String(s.model || s.make || '').trim();
  if (cam) o.camera = cam.slice(0, 60);
  if (s.lens && String(s.lens).trim()) o.lens = String(s.lens).trim().slice(0, 60);
  if (typeof s.lat === 'number' && typeof s.lon === 'number' &&
    isFinite(s.lat) && isFinite(s.lon) && Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180) {
    o.lat = Math.round(s.lat * 1e6) / 1e6;
    o.lon = Math.round(s.lon * 1e6) / 1e6;
  }
  return Object.keys(o).length ? o : null;
}

/* 拍摄日期 + 器材 + 坐标：字节只读一次，三个解析器共用（12MB 的图读两遍就是白等） */
async function fileShotMeta(file) {
  let u8 = null;
  try { u8 = await fileBytes(file); } catch (e) { u8 = null; }
  const meta = u8 ? parseExifMeta(u8) : {};
  const d = u8 ? parseExifDate(u8) : null;
  if (d && d.y >= 1900) return Object.assign({ y: d.y, m: d.m, d: d.d }, meta);
  let t = null;
  if (file && file.lastModified) t = new Date(file.lastModified);
  if (!t || isNaN(t.getTime())) t = new Date();
  return Object.assign({ y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() }, meta);
}

/* 读文件的字节（FileReader 优先，拿不到就用 blob.arrayBuffer） */
function fileBytes(file) {
  return new Promise((resolve, reject) => {
    try {
      if (file && typeof file.arrayBuffer === 'function') {
        file.arrayBuffer().then(b => resolve(new Uint8Array(b)), reject);
        return;
      }
      const fr = new FileReader();
      fr.onload = () => resolve(new Uint8Array(fr.result));
      fr.onerror = reject;
      fr.readAsArrayBuffer(file);
    } catch (e) { reject(e); }
  });
}

/* 一张图片的"拍摄日期"：EXIF 优先，否则文件时间，再不行就当今天 */
async function fileShotDate(file) {
  try {
    const u8 = await fileBytes(file);
    const d = parseExifDate(u8);
    if (d && d.y >= 1900) return d;
  } catch (e) { /* 读不出就用文件时间 */ }
  let t = null;
  if (file && file.lastModified) t = new Date(file.lastModified);
  if (!t || isNaN(t.getTime())) t = new Date();
  return { y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() };
}

/* 卡片上的真图：没解码完就先用占位，解码完下一帧自然换上。
   为什么要有队列：一进某个月，draw() 会给该月每张卡都调一次这里。
   老写法是当场 new Image()，浏览器于是并发解码几百张 → 首屏白屏好几秒。
   现在只登记"这张要图"，由 imgPump() 按离镜头远近一张一张放行，最多 6 张在飞。 */
const IMG_MAX_INFLIGHT = 6;
const IMG_TIMEOUT = 4000;           // 坏图/超大图解码不落地时的兜底：4 秒就把名额还回去
/* 已解码图片的像素预算（naturalWidth × naturalHeight 累加）。超了就回收"最久没被画到"的一批。
   为什么按像素而不是按张数：560×420 的缩略图是 0.235MP，128px 的远景档只有 0.048MP，
   同样是 500 张，内存差 5 倍。96MP ≈ 384MB（RGBA 每像素 4 字节），够用：
   远景一屏 500 张 tiny 约 6MP、贴脸十来张 560px 约 3MP、换档时两档并存的还留了十几倍余量。
   1.5.2 之前写的是 380e6 —— 500 条相册合计 114MP，永远到不了线，这套回收等于不存在
   （基准里 imagePixels 一直 114MP、reclaimed 0，整个相册的 560px 缩略图常驻）。
   清掉的图下一帧要画时会重新入队解码，所以只在新图解码落地时批量收，不要每帧都扫。 */
const IMG_CACHE_PX = 96e6;          // 约 96MP / 384MB
const IMG_PRUNE_EVERY = 24;         // 每解完这么多张才检查一次预算
let imgBlobs = 0;                   // 已解码图片占的像素总量（供 F3 角标看）
let imgDone = 0;                    // 累计解码落地张数（计数用）
let imgReclaimed = 0;               // 累计被回收张数
let imgInflight = 0;
const imgNeed = [];                 // 待加载的 en.id（先进先出，排序在 pump 里做）
const imgNeedZ = new Map();         // en.id → 屏幕 z（越小越近，越优先）

