/* == 19-backup.js == store-only zip 备份包（零依赖）（原 app.js:3720-3878）
   职责：crc32 / buildZip / parseZip / imageBytes
   依赖：18（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* ---------------- 12.1 备份包：store-only zip（不压缩，零依赖） ----------------
   为什么不用 JSON：原图塞进 JSON 会变 base64，体积涨 33%，而且导出再导入就掉画质。
   这里手写一个"只存放"的 zip —— 每个文件都是 STORE（method 0），不压缩。
   好处：原图字节原样进原图字节出，不经过 base64，任何解压工具都能打开翻。
   zip 结构（只用到最基础的部分）：
     [本地头 + 数据] × N  →  [中央目录 × N]  →  [EOCD]
   CRC32 是必需的（校验不过的包会被解压器判坏），所以带一张查表。 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(u8) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
const utf8 = str => new TextEncoder().encode(str);

/* 按顺序拼字节：比反复 a = a.concat(b) 快，也不会爆栈 */
function buildZip(files) {
  /* files: [{ name, data: Uint8Array }] */
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

  const u16 = v => [v & 0xFF, (v >>> 8) & 0xFF];
  const u32 = v => [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];

  files.forEach(f => {
    const nameBytes = utf8(f.name);
    const crc = crc32(f.data);
    const hdr = [
      0x50, 0x4B, 0x03, 0x04,        // 本地文件头签名
      ...u16(20),                     // 版本 2.0
      ...u16(0x0800),                 // 通用标志：文件名 UTF-8
      ...u16(0),                      // 压缩方法 0 = STORE
      ...u16(dosTime), ...u16(dosDate),
      ...u32(crc),
      ...u32(f.data.length),          // 压缩后大小
      ...u32(f.data.length),          // 原始大小
      ...u16(nameBytes.length),
      ...u16(0)                       // 扩展字段长度
    ];
    const localOff = offset;
    chunks.push(new Uint8Array(hdr), nameBytes, f.data);
    offset += hdr.length + nameBytes.length + f.data.length;

    central.push({
      nameBytes, crc, size: f.data.length, localOff
    });
  });

  const cdStart = offset;
  central.forEach(c => {
    const rec = [
      0x50, 0x4B, 0x01, 0x02,        // 中央目录头签名
      ...u16(20), ...u16(20),
      ...u16(0x0800),
      ...u16(0),
      ...u16(dosTime), ...u16(dosDate),
      ...u32(c.crc),
      ...u32(c.size), ...u32(c.size),
      ...u16(c.nameBytes.length),
      ...u16(0), ...u16(0),          // 扩展字段 / 注释
      ...u16(0),                    // 起始磁盘
      ...u16(0),                    // 内部属性
      ...u32(0),                    // 外部属性
      ...u32(c.localOff)
    ];
    chunks.push(new Uint8Array(rec), c.nameBytes);
    offset += rec.length + c.nameBytes.length;
  });

  const eocd = [
    0x50, 0x4B, 0x05, 0x06,
    ...u16(0), ...u16(0),
    ...u16(central.length), ...u16(central.length),
    ...u32(offset - cdStart),       // 中央目录大小
    ...u32(cdStart),                // 中央目录起点
    ...u16(0)                       // 注释长度
  ];
  chunks.push(new Uint8Array(eocd));

  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/* 读 store-only zip：只认 method 0（自己导出的就是这个），别的直接跳过并记账 */
function parseZip(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const files = [];
  let skipped = 0;
  for (let i = 0; i < u8.length - 4; i++) {
    if (!(u8[i] === 0x50 && u8[i + 1] === 0x4B && u8[i + 2] === 0x03 && u8[i + 3] === 0x04)) continue;
    const flags = dv.getUint16(i + 6, true);
    const method = dv.getUint16(i + 8, true);
    const csize = dv.getUint32(i + 18, true);
    const nlen = dv.getUint16(i + 26, true);
    const elen = dv.getUint16(i + 28, true);
    if (method !== 0 || nlen === 0 || nlen > 512) { skipped++; i += 3; continue; }
    const nameStart = i + 30 + elen;
    const dataStart = nameStart + nlen;
    if (dataStart + csize > u8.length) { skipped++; i += 3; continue; }
    // 导出时置了 0x0800（UTF-8 文件名）；带这个标志就按 UTF-8 解，否则退回单字节
    let name;
    if (flags & 0x0800) name = new TextDecoder().decode(u8.slice(nameStart, nameStart + nlen));
    else { name = ''; for (let k = 0; k < nlen; k++) name += String.fromCharCode(u8[nameStart + k]); }
    files.push({ name, data: u8.slice(dataStart, dataStart + csize) });
    i = dataStart + csize - 1;
  }
  return { files, skipped };
}

/* 文件名里不能出现的字符换掉（zip 里用 / 分层，跟 data/ 目录结构一致） */
const zipSafe = s => String(s || '').replace(/[\\:*?"<>|]/g, '_').replace(/^\.+/, '').slice(0, 60) || 'untitled';

/* 一张图的二进制：优先 IDB 原图，退回 data URL 解出来的字节 */
async function imageBytes(en, i = 0) {
  const im = en && en.images && en.images[i];
  if (im && im.mid) {
    try {
      const m = await storeGetMedia(im.mid);
      if (m && m.blob) {
        const buf = await m.blob.arrayBuffer();
        return { bytes: new Uint8Array(buf), mime: m.mime || m.blob.type || 'image/jpeg', name: m.name || '' };
      }
    } catch (e) { /* 落到 data URL 分支 */ }
  }
  const url = (im && im.url) || (i === 0 && en && en.img) || null;
  if (url) {
    const blob = dataURLToBlob(url);
    if (blob) {
      try {
        const buf = await blob.arrayBuffer();
        return { bytes: new Uint8Array(buf), mime: blob.type || 'image/jpeg', name: '' };
      } catch (e) { /* ignore */ }
    }
  }
  return null;
}

const extOfMime = mime => (/png/i.test(mime) ? 'png'
  : /webp/i.test(mime) ? 'webp'
  : /gif/i.test(mime) ? 'gif'
  : /heic/i.test(mime) ? 'heic'
  : 'jpg');

