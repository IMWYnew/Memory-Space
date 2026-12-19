'use strict';
/* 坐标体检（1.9.0）：判「照片里的 GPS 到底在不在」，用来定位是传输丢了、还是本程序没读到。
   完全独立的解析（不 require 任何项目代码），所以它说的话能当证据用。

   用法：
     node tools/exif-check.js "D:\照片文件夹"        只看这个目录（不进子目录）
     node tools/exif-check.js "D:\照片" --deep       连子目录一起扫
     node tools/exif-check.js "data" --json         机器可读（给脚本用）

   输出四列：文件 · 格式 · 器材 · 坐标。坐标那列有值就说明**字节里有 GPS**。
   末尾给一句结论：
     · 全都「没有坐标」→ 传输/导出那一步把 EXIF 洗掉了（工具的锅，不是本程序的锅）
     · 有的有、有的没有 → 那几张是截图 / 微信另存 / 云盘二次压缩，本来就没有
     · 有坐标但「地点轴」里也没站 → 本程序没读到，得看 03-media.js 的 parseExifMeta
*/
const fs = require('fs');
const path = require('path');

const EXT = new Set(['.jpg', '.jpeg', '.jpe', '.heic', '.heif', '.tif', '.tiff', '.png', '.webp']);

/* ---------- TIFF / IFD（EXIF 的本体） ---------- */
function tiffMeta(buf, base) {
  /* base：TIFF 头在 buf 里的偏移（JPEG 是 APP1 里 "Exif\0\0" 之后，HEIC 是 exif 项里） */
  if (!buf || base + 8 > buf.length) return null;
  const bom = buf.readUInt16BE(base);
  if (bom !== 0x4949 && bom !== 0x4D4D) return null;
  const le = bom === 0x4949;
  const u16 = o => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = o => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const out = { camera: '', lens: '', lat: null, lon: null };
  const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  function readIfd(off, want) {
    if (off <= 0 || base + off + 2 > buf.length) return null;
    const n = u16(base + off);
    if (n > 512) return null;
    const found = {};
    for (let i = 0; i < n; i++) {
      const e = base + off + 2 + i * 12;
      if (e + 12 > buf.length) break;
      const tag = u16(e), type = u16(e + 2), cnt = u32(e + 4);
      const size = (TYPE_SIZE[type] || 1) * cnt;
      const vo = size <= 4 ? e + 8 : base + u32(e + 8);
      if (vo + Math.min(size, 64) > buf.length) continue;
      if (want && !want[tag]) continue;
      if (type === 2) {                       // ASCII
        let s = '';
        for (let k = 0; k < Math.min(size, 96); k++) s += String.fromCharCode(buf[vo + k]);
        found[tag] = s.replace(/[^\x20-\x7E\u4e00-\u9fa5]+/g, ' ').trim();
      } else if (type === 5 && cnt >= 1) {    // RATIONAL
        const v = [];
        for (let k = 0; k < cnt; k++) {
          const d = (le ? buf.readUInt32LE(vo + k * 8 + 4) : buf.readUInt32BE(vo + k * 8 + 4));
          const num = (le ? buf.readUInt32LE(vo + k * 8) : buf.readUInt32BE(vo + k * 8));
          v.push(d ? num / d : 0);
        }
        found[tag] = v;
      } else if (type === 4 || type === 3) {
        found[tag] = type === 3 ? u16(vo) : u32(vo);
      }
    }
    return found;
  }
  const ifd0 = readIfd(u32(base + 4));
  if (!ifd0) return null;
  out.camera = [ifd0[0x010F], ifd0[0x0110]].filter(Boolean).join(' ').trim();
  const exifPtr = ifd0[0x8769];
  if (exifPtr) {
    const ex = readIfd(exifPtr, { 0xA434: 1 });
    if (ex && ex[0xA434]) out.lens = ex[0xA434];
  }
  const gpsPtr = ifd0[0x8825];
  if (gpsPtr) {
    const g = readIfd(gpsPtr);
    if (g) {
      const dms = v => (Array.isArray(v) && v.length >= 3) ? (v[0] + v[1] / 60 + v[2] / 3600) : null;
      let lat = dms(g[0x0002]), lon = dms(g[0x0004]);
      if (lat != null) out.lat = /^S/i.test(g[0x0001] || '') ? -lat : lat;
      if (lon != null) out.lon = /^W/i.test(g[0x0003] || '') ? -lon : lon;
    }
  }
  return out;
}

/* ---------- JPEG：扫 APP1 ---------- */
function jpegMeta(buf) {
  if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let i = 2;
  while (i + 4 < buf.length) {
    if (buf[i] !== 0xFF) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    if (m === 0xD9 || m === 0xDA) break;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    if (m === 0xE1 && buf.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      return tiffMeta(buf, i + 10);
    }
    i += 2 + len;
  }
  return { camera: '', lens: '', lat: null, lon: null, note: '没有 APP1（可能是导出时被重编码）' };
}

/* ---------- HEIC / HEIF：找 meta.iinf + meta.iloc 里的 Exif 项 ---------- */
function boxes(buf, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let head = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(p + 8)); head = 16; }
    if (size === 0) size = end - p;
    if (size < head || p + size > end) break;
    out.push({ type, start: p, body: p + head, end: p + size });
    p += size;
  }
  return out;
}

function heicMeta(buf) {
  const top = boxes(buf, 0, buf.length);
  const ftyp = top.find(b => b.type === 'ftyp');
  const brand = ftyp ? buf.toString('latin1', ftyp.body, ftyp.body + 4) : '';
  if (!/heic|heix|hevc|hevx|mif1|msf1/.test(brand)) return null;
  const meta = top.find(b => b.type === 'meta');
  if (!meta) return { camera: '', lens: '', lat: null, lon: null, note: '没有 meta 盒' };
  const inner = boxes(buf, meta.body + 4, meta.end);   // meta 是 full box，跳 4 字节 version/flags
  const iinf = inner.find(b => b.type === 'iinf');
  const iloc = inner.find(b => b.type === 'iloc');

  /* iinf：item_ID → item_type（找 'Exif' 那一项） */
  const exifItems = [];
  if (iinf) {
    let p = iinf.body;
    const ver = buf[p];
    p += 4 + (ver === 0 ? 2 : 4);
    for (const b of boxes(buf, p, iinf.end)) {
      if (b.type !== 'infe') continue;
      let q = b.body;
      const v = buf[q]; q += 4;
      let id;
      if (v >= 3) { id = buf.readUInt32BE(q); q += 4; } else { id = buf.readUInt16BE(q); q += 2; }
      q += 2;                                    // protection_index
      const t = buf.toString('latin1', q, q + 4);
      if (t === 'Exif') exifItems.push(id);
    }
  }

  /* iloc：item_ID → 第一段 extent 的绝对偏移/长度 */
  if (!iloc || !exifItems.length) return { camera: '', lens: '', lat: null, lon: null, note: 'HEIC 里没找到 Exif 项' };
  let p = iloc.body;
  const ver = buf[p]; p += 4;
  const s1 = buf[p], s2 = buf[p + 1];
  const offSize = s1 >> 4, lenSize = s1 & 15, baseSize = s2 >> 4;
  p += 2;
  const count = ver < 2 ? buf.readUInt16BE(p) : buf.readUInt32BE(p);
  p += ver < 2 ? 2 : 4;
  const rd = (n) => {
    if (!n) return 0;
    let v = 0;
    for (let k = 0; k < n; k++) v = v * 256 + buf[p + k];
    p += n;
    return v;
  };
  let target = null;
  for (let i = 0; i < count && p < iloc.end; i++) {
    const id = ver < 2 ? buf.readUInt16BE(p) : buf.readUInt32BE(p);
    p += ver < 2 ? 2 : 4;
    p += 2;                                      // construction_method / data_reference_index
    const baseOff = rd(baseSize);
    p += 2;                                      // extent_count
    const off = rd(offSize);
    rd(lenSize);
    if (exifItems.indexOf(id) >= 0 && target === null) target = baseOff + off;
  }
  if (target === null) return { camera: '', lens: '', lat: null, lon: null, note: 'Exif 项没有位置信息' };
  /* Exif 项开头：4 字节 exif_tiff_header_offset，然后可能是 "Exif\0\0" + TIFF */
  let q = target + 4;
  if (buf.toString('latin1', q, q + 6) === 'Exif\0\0') q += 6;
  const m = tiffMeta(buf, q);
  if (!m) return { camera: '', lens: '', lat: null, lon: null, note: 'Exif 项里的 TIFF 读不动' };
  m.note = 'HEIC';
  return m;
}

function pngMeta(buf) {   // PNG 的 EXIF 在 eXIf 块里（少见，但屏幕截图/修图软件常写）
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    if (type === 'eXIf') return tiffMeta(buf, p + 8);
    if (type === 'IEND') break;
    p += 12 + len;
  }
  return { camera: '', lens: '', lat: null, lon: null, note: 'PNG 没有 eXIf' };
}

/* ---------- 走目录 ---------- */
function walk(dir, deep) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (deep) stack.push(p); continue; }
      if (EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
    }
  }
  return out.sort();
}

const args = process.argv.slice(2);
const target = args.find(a => !a.startsWith('--')) || '.';
const deep = args.indexOf('--deep') >= 0;
const asJson = args.indexOf('--json') >= 0;

if (!fs.existsSync(target)) {
  console.error('找不到路径：' + target);
  process.exit(2);
}

const files = walk(fs.statSync(target).isDirectory() ? target : path.dirname(target), deep);
const rows = [];
for (const f of files) {
  const buf = fs.readFileSync(f);
  const ext = path.extname(f).toLowerCase();
  let m = null, kind = ext.replace('.', '').toUpperCase();
  try {
    if (ext === '.png') m = pngMeta(buf);
    else if (ext === '.heic' || ext === '.heif') m = heicMeta(buf);
    else if (ext === '.webp') { kind = 'WEBP'; m = { camera: '', lens: '', lat: null, lon: null, note: 'WEBP 不解析' }; }
    else m = jpegMeta(buf) || tiffMeta(buf, 0);
  } catch (e) {
    m = { camera: '', lens: '', lat: null, lon: null, note: '解析出错：' + ((e && e.message) || e) };
  }
  if (!m) m = { camera: '', lens: '', lat: null, lon: null, note: '不是认识的图像' };
  const hasGps = typeof m.lat === 'number' && typeof m.lon === 'number';
  rows.push({
    file: path.relative(process.cwd(), f), kind,
    camera: m.camera || '', lens: m.lens || '',
    gps: hasGps ? (Math.abs(m.lat).toFixed(4) + (m.lat >= 0 ? 'N ' : 'S ') + Math.abs(m.lon).toFixed(4) + (m.lon >= 0 ? 'E' : 'W')) : '',
    note: m.note || ''
  });
}

if (asJson) {
  console.log(JSON.stringify(rows, null, 2));
  process.exit(0);
}

const pad = (s, n) => {
  s = String(s == null ? '' : s);
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 255 ? 2 : 1;   // 中文占两格
  return s + ' '.repeat(Math.max(0, n - w));
};
console.log(pad('文件', 40) + pad('格式', 6) + pad('器材', 26) + pad('坐标', 24) + '备注');
console.log('-'.repeat(110));
for (const r of rows) {
  console.log(pad(r.file, 40) + pad(r.kind, 6) + pad((r.camera + ' ' + r.lens).trim(), 26)
    + pad(r.gps || '—', 24) + r.note);
}
const withGps = rows.filter(r => r.gps).length;
console.log('-'.repeat(110));
console.log(`共 ${rows.length} 个文件，其中 ${withGps} 个带 GPS 坐标。`);
if (!rows.length) console.log('这个目录里没有可识别的图片（支持 jpg/jpeg/heic/heif/tif/png/webp）。');
else if (!withGps) console.log('→ 一个坐标都没有：EXIF 是在「传输 / 导出」那一步丢的，不是本程序没读。\n  见 README 的「照片坐标为什么不见了」一节（iPhone 的两个开关）。');
else if (withGps < rows.length) console.log('→ 只有一部分带坐标：没有的那批大概是截图 / 微信另存 / 云盘二次压缩，本来就不带 GPS。');
else console.log('→ 全都有坐标。要是「地点轴」里还是没站，那是本程序没读到，看 03-media.js 的 parseExifMeta。');
