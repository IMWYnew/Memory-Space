'use strict';
/* 脑链空间 · 本地小服务
   作用有三：
   1. 把 prototype/ 用 http:// 提供出去（比 file:// 稳，浏览器也不会拦 IndexedDB / fetch）
   2. 给页面一个能落盘的接口：/api/save 把一条记忆写成 data/年/月/日/<id>/entry.json + 原图
   3. 启动时把 data/ 里已有的记忆读回页面：/api/list

   用法：node tools/serve.js   （Windows 直接双击 启动.bat）
   不启动它也能用：页面会退回"仅浏览器本地"模式。 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = process.env.MEM_DATA ? path.resolve(process.env.MEM_DATA) : path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 7788);

/* entry.json 的 schema 版本：和客户端 02-store.js 的 REC_SCHEMA 对齐。
   客户端认得出更旧的 v（recUpgrade 迁移），所以这里只需写当前值。 */
const SCHEMA_V = 2;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  /* 视频：P4 起原片也落进 data/，没有这几行浏览器会当二进制下载 */
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mkv': 'video/x-matroska',
  /* 音频备忘（33-audio.js）：原片落在 media/ 下，靠这张表决定 Content-Type */
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
  '.amr': 'audio/amr'
};

const pad2 = n => String(n).padStart(2, '0');
/* 目录名要能安全落在磁盘上：中文留着（好认），斜杠冒号之类换成下划线 */
const safeSeg = s => (String(s).replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'entry');

/* ---------------- 多层记忆空间 ----------------
   main 就是 data/ 本身（老数据零迁移），其它空间落在 data/<id>/。
   id 只许「小写字母开头」：媒体路径靠首段区分「年」和「空间」——
   /api/media/2026/… 是主线，/api/media/alpha/2026/… 才是 alpha 空间。 */
const SPACE_RE = /^[a-z][a-z0-9_-]{0,31}$/;
function spaceId(s) {
  const v = String(s == null ? '' : s).trim().toLowerCase();
  if (!v || v === 'main') return 'main';
  if (!SPACE_RE.test(v)) throw new Error('空间名不合法');
  return v;
}
function spaceRoot(space) {
  const sp = spaceId(space);
  return sp === 'main' ? DATA : path.join(DATA, sp);
}
/* 媒体 URL 前缀：主线不带空间段（老 URL 一个字都不变） */
function mediaPrefix(space) {
  const sp = spaceId(space);
  return '/api/media' + (sp === 'main' ? '' : '/' + sp);
}

function dayDir(y, m, d, space) {
  return path.join(spaceRoot(space), String(y), pad2(m), pad2(d));
}
function entryDir(rec, space) {
  return path.join(dayDir(rec.y, rec.m, rec.d, space), safeSeg(rec.id));
}

/* data:image/jpeg;base64,xxxx → {buf, mime, ext} */
function decodePhoto(p) {
  const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec((p && p.dataUrl) || '');
  if (!m) return null;
  const mime = p.mime || m[1] || 'image/jpeg';
  const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
  const ext = mime === 'image/png' ? '.png'
    : mime === 'image/webp' ? '.webp'
      : mime === 'image/gif' ? '.gif'
        : mime === 'image/svg+xml' ? '.svg'
          : '.jpg';
  return { buf, mime, ext, name: p.name || '', w: p.w | 0, h: p.h | 0 };
}

/* 写一条记忆：一天一个文件夹，一条记忆在当天下面再占一个文件夹（同名重写） */
function writeEntry(rec, photos, space) {
  /* photos === null 表示「只改元数据」（批量打标签这类）：图片文件与 entry.json 里的 imgs 一律沿用，
     一个字节都不动。空数组仍是老意思「按这次给的图重写」，别把两者混起来。 */
  const metaOnly = photos === null;
  photos = [].concat(photos || []);
  const dir = entryDir(rec, space);
  fs.mkdirSync(dir, { recursive: true });
  /* 旧图只删本服务命名过的 01.jpg/02.png…：不堆图；但 photos 为空也不误删已落盘的原图 */
  const imgs = [];
  if (metaOnly) {
    try {
      const old = JSON.parse(fs.readFileSync(path.join(dir, 'entry.json'), 'utf8'));
      if (old && Array.isArray(old.imgs)) for (const im of old.imgs) imgs.push(im);
    } catch (e) {}
  } else {
    /* 旧图只删本服务命名过的 01.jpg/02.png…：不堆图 */
    const keep = new Set();
    photos.map(decodePhoto).filter(d => d && d.buf && d.buf.length).forEach((d, i) => keep.add(pad2(i + 1) + d.ext));
    const ours = /^\d{2,}\.(jpg|png|webp|gif|svg)$/i;
    for (const name of fs.readdirSync(dir)) {
      if (name === 'entry.json') continue;
      if (ours.test(name) && !keep.has(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
    photos.forEach(p => {
      const d = decodePhoto(p);
      if (!d || !d.buf || !d.buf.length) return;
      const file = pad2(imgs.length + 1) + d.ext;
      fs.writeFileSync(path.join(dir, file), d.buf);
      imgs.push({ file, mime: d.mime, w: d.w, h: d.h, name: d.name });
    });
  }

  /* 视频原片已经由 /api/media-put 写进同目录的 media/ 子目录，这里只记元数据 */
  const videos = [].concat(rec.videos || [])
    .filter(v => v && v.mid && v.file)
    .map(v => ({
      mid: String(v.mid),
      file: path.basename(String(v.file)),
      poster: v.poster ? String(v.poster) : '',
      posterFile: v.posterFile ? path.basename(String(v.posterFile)) : '',
      w: v.w | 0, h: v.h | 0, dur: Number(v.dur) || 0,
      mime: v.mime || 'video/mp4', name: v.name || ''
    }));
  /* 音频备忘：一条卡最多一段音频，原片 + 波形封面都在同目录的 media/ 下 */
  const audios = [].concat(rec.audios || []).filter(a => a && a.mid && a.file).slice(0, 1).map(a => ({
    mid: String(a.mid),
    file: path.basename(String(a.file)),
    poster: a.poster ? String(a.poster) : '',
    posterFile: a.posterFile ? path.basename(String(a.posterFile)) : '',
    w: a.w | 0, h: a.h | 0, dur: Number(a.dur) || 0,
    mime: a.mime || 'audio/mpeg', name: a.name || '',
    /* 波形峰值一起存：换机器读回来卡片不用再解码整段就能画 */
    peaks: Array.isArray(a.peaks) ? a.peaks.slice(0, 400).map(v => Math.round((+v || 0) * 1000) / 1000) : []
  }));
  const meta = {
    v: SCHEMA_V,
    id: rec.id,
    y: rec.y, m: rec.m, d: rec.d,
    type: rec.type || 'diary',
    title: rec.title || '',
    body: rec.body || '',
    tags: Array.isArray(rec.tags) ? rec.tags.slice(0, 12).map(t => String(t)) : [],
    at: rec.at || Date.now(),
    imgs,
    videos,
    audios,
    /* 器材与坐标：客户端 /api/save 一直带着，早先这里没接住，diskImport 读回来就是空的 */
    exif: cleanExif(rec.exif)
  };
  fs.writeFileSync(path.join(dir, 'entry.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  return { dir, space: spaceId(space), rel: path.relative(ROOT, dir).split(path.sep).join('/'), meta };
}

/* 只留能长期存的几个键，别让前端塞进来的任意对象落在 entry.json 里 */
function cleanExif(x) {
  if (!x || typeof x !== 'object') return null;
  const out = {};
  const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, n);
  const cam = str(x.camera, 64), lens = str(x.lens, 64);
  if (cam) out.camera = cam;
  if (lens) out.lens = lens;
  const lat = Number(x.lat), lon = Number(x.lon);
  if (isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    out.lat = Math.round(lat * 1e6) / 1e6;
    out.lon = Math.round(lon * 1e6) / 1e6;
  }
  return Object.keys(out).length ? out : null;
}

/* ---------------- 数据体检（只读） ----------------
   把三边对不上账的地方列出来，一个字都不删：
   - orphanDirs：有条目文件夹却没有 entry.json（多半是写到一半断电 / 手动搬过）
   - badJson：entry.json 坏了
   - missing：entry.json 里记了文件，磁盘上没有（图 / 视频 / 海报 / 波形）
   - unreferenced：磁盘上有文件，entry.json 里没记（删图删到一半、手滑拖进去）
   - stray：data/ 根下不是四位年份的目录或散落文件
   条目是唯一不可再生的东西，所以这里只报不做决定。 */
const AUDIT_CAP = 400;
function auditSpace(space) {
  const root = spaceRoot(space);
  const out = {
    ok: true, space: spaceId(space), root: path.relative(ROOT, root).split(path.sep).join('/') || '.',
    entries: 0, files: 0, bytes: 0, capped: false,
    orphanDirs: [], badJson: [], missing: [], unreferenced: [], stray: [],
    spaceDirs: []
  };
  const put = (arr, v) => { if (arr.length < AUDIT_CAP) arr.push(v); else out.capped = true; };
  if (!fs.existsSync(root)) return out;
  const subs = p => {
    try { return fs.readdirSync(p, { withFileTypes: true }); } catch (e) { return []; }
  };
  const dirsIn = p => subs(p).filter(d => d.isDirectory()).map(d => d.name).sort();
  /* 递归收集相对路径，同时累计体积 */
  const walk = (p, rel, acc) => {
    for (const d of subs(p)) {
      const r = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) walk(path.join(p, d.name), r, acc);
      else {
        acc.push(r);
        try { out.files++; out.bytes += fs.statSync(path.join(p, d.name)).size; } catch (e) { /* 读不到就不算 */ }
      }
    }
    return acc;
  };
  /* 根下的异物：目录里没有年份子目录的才算（data/<空间>/ 也是目录，别把别的记忆空间当垃圾）；
     文件只看媒体类扩展名（data/说明.txt 这种随项目走的说明文件不算） */
  const MEDIA_EXT = /\.(jpe?g|png|gif|webp|bmp|heic|mp4|m4v|webm|mov|ogv|mkv|mp3|m4a|aac|ogg|wav|flac)$/i;
  const looksLikeSpace = name => {
    const p = path.join(root, name);
    try { return fs.readdirSync(p).some(x => /^\d{4}$/.test(x)); } catch (e) { return false; }
  };
  for (const d of subs(root)) {
    /* 不把「自己」算进去：查某个空间时，那个空间自己的根就是 root */
    if (d.isDirectory()) {
      if (/^\d{4}$/.test(d.name)) continue;
      if (looksLikeSpace(d.name)) { put(out.spaceDirs, d.name); continue; }
      put(out.stray, d.name);
    } else if (MEDIA_EXT.test(d.name)) {
      put(out.stray, d.name);
    }
  }
  for (const y of dirsIn(root).filter(s2 => /^\d{4}$/.test(s2))) {
    for (const m of dirsIn(path.join(root, y))) {
      for (const d of dirsIn(path.join(root, y, m))) {
        const dayP = path.join(root, y, m, d);
        for (const e of dirsIn(dayP)) {
          const dir = path.join(dayP, e);
          const rel = [y, m, d, e].join('/');
          const f = path.join(dir, 'entry.json');
          const files = walk(dir, rel, []);
          if (!fs.existsSync(f)) {
            put(out.orphanDirs, rel);
            files.forEach(x => put(out.unreferenced, x));
            continue;
          }
          let meta;
          try { meta = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (err) {
            put(out.badJson, rel);
            continue;
          }
          out.entries++;
          /* entry.json 记着的文件名：图直接放条目目录，视频 / 音频 / 海报在 media/ 下 */
          const want = new Set();
          const add = v => { if (v) want.add(path.basename(String(v))); };
          for (const im of (meta.imgs || [])) add(im && im.file);
          for (const v of (meta.videos || [])) { add(v && v.file); add(v && v.posterFile); }
          for (const a of (meta.audios || [])) { add(a && a.file); add(a && a.posterFile); }
          for (const w of want) {
            const top = path.join(dir, w), inMedia = path.join(dir, 'media', w);
            if (!fs.existsSync(top) && !fs.existsSync(inMedia)) put(out.missing, rel + ' → ' + w);
          }
          for (const x of files) {
            const name = x.slice(x.lastIndexOf('/') + 1);
            if (name === 'entry.json') continue;
            if (!want.has(name)) put(out.unreferenced, x);
          }
        }
      }
    }
  }
  return out;
}

/* 扫 data/ 下 年→月→日→条目 四层，读回所有 entry.json */
/* 老条目：entry.json 里的 audios 空了，可 media/ 下的曲子还在 —— 按磁盘接回来。
   只影响这一次读出来的结果，不改磁盘上的 entry.json（GET 不写盘）。
   下次在界面里编辑这张卡、保存一次，audios 就会正经写回去。
   症状来源：1.5.5 之前某条路径先 diskPush 后 auUpload，entry.json 就没记上曲子，
   卡片上只剩一张波形图、点开也没有播放条。 */
const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|wav|flac|weba|webm|mp4a)$/i;
const PIC_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i;
function healAudio(dir, rel, mp) {
  const mdir = path.join(dir, 'media');
  let files = [];
  try {
    files = fs.readdirSync(mdir).filter(f => {
      try { return fs.statSync(path.join(mdir, f)).isFile(); } catch (e) { return false; }
    });
  } catch (e) { return null; }
  const snd = files.find(f => AUDIO_EXT.test(f));
  if (!snd) return null;
  const pic = files.find(f => PIC_EXT.test(f)) || '';
  return {
    mid: snd.replace(/\.[^.]+$/, ''), file: snd,
    poster: pic ? pic.replace(/\.[^.]+$/, '') : '', posterFile: pic,
    w: 0, h: 0, dur: 0, mime: MIME[snd.replace(/^.*\./, '').toLowerCase()] || 'audio/mpeg',
    name: snd, peaks: [],
    url: mp + '/' + rel + '/media/' + encodeURIComponent(snd),
    posterURL: pic ? mp + '/' + rel + '/media/' + encodeURIComponent(pic) : ''
  };
}

function listEntries(space) {
  const out = [];
  const root = spaceRoot(space);
  const mp = mediaPrefix(space);
  if (!fs.existsSync(root)) return out;
  const readDirs = p => {
    try {
      return fs.readdirSync(p, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    } catch (e) { return []; }
  };
  for (const y of readDirs(root)) {
    if (!/^\d{4}$/.test(y)) continue;
    for (const m of readDirs(path.join(root, y))) {
      for (const d of readDirs(path.join(root, y, m))) {
        const dayP = path.join(root, y, m, d);
        for (const e of readDirs(dayP)) {
          const dir = path.join(dayP, e);
          const f = path.join(dir, 'entry.json');
          if (!fs.existsSync(f)) continue;
          let meta;
          try { meta = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (err) { continue; }
          const rel = path.relative(root, dir).split(path.sep).join('/');
          out.push({
            id: meta.id || (y + m + d + '-' + e),
            y: meta.y | 0 || Number(y), m: meta.m | 0 || Number(m), d: meta.d | 0 || Number(d),
            type: meta.type || 'diary',
            title: meta.title || '', body: meta.body || '',
            tags: Array.isArray(meta.tags) ? meta.tags : [],
            at: meta.at || 0,
            dir: rel,
            exif: meta.exif || null,
            photos: (meta.imgs || []).map(im => ({
              url: mp + '/' + rel + '/' + encodeURIComponent(im.file),
              mime: im.mime || 'image/jpeg',
              w: im.w | 0, h: im.h | 0, name: im.name || ''
            })),
            /* 视频：原片和海报帧都在 条目/media/ 下，url 直接能播 */
            videos: (meta.videos || []).filter(v => v && v.file).map(v => ({
              mid: v.mid || '',
              file: v.file,
              poster: v.poster || '',
              posterFile: v.posterFile || '',
              w: v.w | 0, h: v.h | 0, dur: Number(v.dur) || 0,
              mime: v.mime || 'video/mp4', name: v.name || '',
              url: mp + '/' + rel + '/media/' + encodeURIComponent(v.file),
              posterURL: v.posterFile
                ? mp + '/' + rel + '/media/' + encodeURIComponent(v.posterFile) : ''
            })),
            /* 音频：一条卡最多一段（第一条） */
            audio: (meta.audios || []).filter(a => a && a.file).slice(0, 1).map(a => ({
              mid: a.mid || '',
              file: a.file,
              poster: a.poster || '',
              posterFile: a.posterFile || '',
              w: a.w | 0, h: a.h | 0, dur: Number(a.dur) || 0,
              mime: a.mime || 'audio/mpeg', name: a.name || '',
              peaks: Array.isArray(a.peaks) ? a.peaks : [],
              url: mp + '/' + rel + '/media/' + encodeURIComponent(a.file),
              posterURL: a.posterFile
                ? mp + '/' + rel + '/media/' + encodeURIComponent(a.posterFile) : ''
            }))[0] || healAudio(dir, rel, mp) || null
          });
        }
      }
    }
  }
  return out;
}

/* 删一条：按 id 找到它的文件夹删掉；找不到就按 id 当文件夹名试一次 */
function removeEntry(id, space) {
  const root = spaceRoot(space);
  const hit = listEntries(space).find(e => e.id === id);
  if (!hit) return false;
  fs.rmSync(path.join(root, hit.dir), { recursive: true, force: true });
  return true;
}

/* 删掉一整个空间目录。main 永远不许删（它是整份老数据）。 */
function dropSpace(space) {
  const sp = spaceId(space);
  if (sp === 'main') throw new Error('主线空间不能删除');
  const dir = spaceRoot(sp);
  const had = fs.existsSync(dir);
  if (had) fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, space: sp, removed: had };
}

function send(res, code, body, type) {
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(Buffer.isBuffer(body) ? body : String(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const buf = [];
    req.on('data', c => {
      size += c.length;
      if (size > 80 * 1024 * 1024) { reject(new Error('请求太大（>80MB）')); req.destroy(); return; }
      buf.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(buf).toString('utf8')));
    req.on('error', reject);
  });
}

/* 静态文件：一律按页面所在目录 prototype/ 解析（页面用相对路径引 style.css / app.js，
   浏览器会来要 /app.js、/style.css）。
   历史 bug：按服务根 ROOT 拼接时 / 返回 200，但 /app.js、/style.css 真实是 404，
   双击 启动.bat 打开的页面只剩 HTML —— 一片白、控制台两个 404。
   所以这里不拼 ROOT，只拼 PAGE_DIR；解析后必须仍在 PAGE_DIR 内，否则 404。 */
const PAGE_DIR = path.join(ROOT, 'prototype');

function isInside(parent, file) {
  const rel = path.relative(parent, file);
  if (file === parent) return false;
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

const CT = 'text/plain; charset=utf-8';

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname || '/'); } catch (e) { return send(res, 400, 'bad path', CT); }
  rel = rel.replace(/\\/g, '/');
  // 空段（//）与 . 段直接丢掉，免得 Windows 上 path.relative 返回空串被当成越界
  const segs = rel.split('/').filter(s => s && s !== '.');
  if (segs.some(s => s === '..')) return send(res, 404, 'not found: ' + rel, CT);
  rel = segs.join('/');
  if (rel === '') rel = 'index.html';
  // 兼容写成 /prototype/index.html 的老书签
  if (rel.indexOf('prototype/') === 0) rel = rel.slice('prototype/'.length);
  const file = path.resolve(PAGE_DIR, rel);
  if (!isInside(PAGE_DIR, file)) return send(res, 404, 'not found: ' + rel, CT);
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'not found: ' + rel, CT);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    streamFile(file).pipe(res);
  });
}

/* ---------------- 5. 数据搬迁：整包 zip（store 模式，不压缩，原片直接流出去） ---------------- */
const ZIP_CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function zipCrcOf(buf, seed) {
  let v = seed;
  for (let i = 0; i < buf.length; i++) v = ZIP_CRC[(v ^ buf[i]) & 0xFF] ^ (v >>> 8);
  return v;
}
/* 先在流上算一遍 CRC 与大小（zip 的中央目录要求先知道），再第二遍把字节灌进响应 */
function zipScanFile(abs) {
  return new Promise((resolve, reject) => {
    let crc = -1, size = 0;
    const rs = fs.createReadStream(abs);
    rs.on('data', b => { size += b.length; crc = zipCrcOf(b, crc); });
    rs.on('error', reject);
    rs.on('end', () => resolve({ crc: (crc ^ -1) >>> 0, size }));
  });
}
function zipPipe(abs, res) {
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(abs);
    rs.on('error', reject);
    rs.on('end', resolve);
    rs.pipe(res, { end: false });
  });
}
function zipDosTime(d) {
  const t = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) | 0);
  const dt = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { t: t & 0xFFFF, dt: dt & 0xFFFF };
}
function zipListFiles(root) {
  const out = [];
  (function walk(dir, base) {
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const d of list) {
      if (d.name.charAt(0) === '.') continue;
      const abs = path.join(dir, d.name);
      const rel = base ? base + '/' + d.name : d.name;
      if (d.isDirectory()) { walk(abs, rel); continue; }
      if (!d.isFile()) continue;
      let st = null;
      try { st = fs.statSync(abs); } catch (e) { continue; }
      out.push({ rel, abs, size: st.size });
    }
  })(root, '');
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}
function bundleReadme(sp, n) {
  const target = sp === 'main' ? 'data/' : 'data/' + sp + '/';
  return [
    '脑链空间 · 数据搬迁说明',
    '',
    '这是「' + sp + '」空间的整包：' + n + ' 个文件，图片 / 视频 / 音频原片都在里面。',
    '',
    '怎么用：',
    '1. 把 zip 拷到新机器（连同项目文件夹一起）。',
    '2. 解压到项目的 ' + target + ' 下，保持 年/月/日/id/ 的层级。',
    '3. 双击 启动.bat，在左上角空间下拉里切到这个空间就行——缩略图会自己重新生成。',
    '',
    '注意：',
    '- 主线空间解压到 data/，其它空间解压到 data/<空间名>/。',
    '- 浏览器里的缩略图不用搬，页面会从 media/ 重新生成。',
    ''
  ].join('\r\n');
}
async function sendBundle(res, space) {
  const sp = spaceId(space);
  const files = zipListFiles(spaceRoot(sp));
  const stamp = new Date().toISOString().slice(0, 10);
  const readme = Buffer.from(bundleReadme(sp, files.length), 'utf8');
  const items = [{ rel: '搬迁说明.txt', buf: readme }].concat(files);
  for (const it of items) {
    if (it.buf) { it.crc = (zipCrcOf(it.buf, -1) ^ -1) >>> 0; it.size = it.buf.length; }
    else { const r = await zipScanFile(it.abs); it.crc = r.crc; it.size = r.size; }
  }
  const fname = 'naolian-' + sp + '-' + stamp + '.zip';
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="' + fname + '"; filename*=UTF-8\'\'%E8%84%91%E9%93%BE%E7%A9%BA%E9%97%B4-' + sp + '-' + stamp + '.zip',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  const { t, dt } = zipDosTime(new Date());
  const central = [];
  let offset = 0;
  for (const it of items) {
    const nm = Buffer.from(it.rel, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(t, 10); lh.writeUInt16LE(dt, 12);
    lh.writeUInt32LE(it.crc, 14); lh.writeUInt32LE(it.size, 18); lh.writeUInt32LE(it.size, 22);
    lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(0, 28);
    res.write(lh); res.write(nm);
    if (it.buf) res.write(it.buf); else await zipPipe(it.abs, res);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(0, 10); cd.writeUInt16LE(t, 12); cd.writeUInt16LE(dt, 14);
    cd.writeUInt32LE(it.crc, 16); cd.writeUInt32LE(it.size, 20); cd.writeUInt32LE(it.size, 24);
    cd.writeUInt16LE(nm.length, 28); cd.writeUInt16LE(0, 30); cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34); cd.writeUInt16LE(0, 36); cd.writeUInt32LE(0, 38); cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nm]));
    offset += 30 + nm.length + it.size;
  }
  const cdb = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(items.length, 8); eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(cdb.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  res.write(cdb); res.end(eocd);
}

function handler(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  // //app.js 这类「协议相对」写法：new URL 会给它换上主 机名、pathname 只剩 /
  // （浏览器/客户端真会这么发），这里按原始 req.url 里的路径重算一遍
  // 双斜杠 //app.js：浏览器/客户端会把它当协议相对地址，服务端应照路径给文件而不是给首页
  const rawPath = String(req.url || '/').split(/[?#]/)[0];
  // 双斜杠 //app.js 或 //src/01-core.js：浏览器/客户端把它当协议相对地址，
  // new URL 会把第一段当主机名吃掉、pathname 只剩尾部 → 这里按原始路径交给静态处理
  if (/^\/{2,}/.test(rawPath)) return serveStatic(req, res, rawPath);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400'
    });
    return res.end();
  }

  if (p === '/api/ping') {
    return send(res, 200, JSON.stringify({
      ok: true, data: 'data', space: spaceId(u.searchParams.get('space')),
      count: listEntries(u.searchParams.get('space')).length
    }));
  }
  if (p === '/api/bundle-info') {
    const sp = spaceId(u.searchParams.get('space'));
    const files = zipListFiles(spaceRoot(sp));
    let bytes = 0; for (const f of files) bytes += f.size;
    return send(res, 200, JSON.stringify({
      ok: true, space: sp, files: files.length, bytes, entries: listEntries(sp).length
    }));
  }
  if (p === '/api/bundle') {
    sendBundle(res, u.searchParams.get('space')).catch(e => {
      try { res.destroy(); } catch (x) { /* 已经断了 */ }
    });
    return;
  }
  if (p === '/api/list') {
    return send(res, 200, JSON.stringify({
      ok: true, space: spaceId(u.searchParams.get('space')),
      entries: listEntries(u.searchParams.get('space'))
    }));
  }
  if (p === '/api/audit') {
    return send(res, 200, JSON.stringify(auditSpace(u.searchParams.get('space'))));
  }
  if (p === '/api/space-drop' && req.method === 'POST') {
    return readBody(req)
      .then(txt => send(res, 200, JSON.stringify(dropSpace(
        (JSON.parse(txt || '{}') || {}).space || u.searchParams.get('space')))))
      .catch(e => send(res, 400, JSON.stringify({ ok: false, err: String((e && e.message) || e) })));
  }
  if (p.startsWith('/api/media/')) {
    // 媒体按「空间 + 空间内的相对路径」取。视频要能拖进度条 → 认 Range 回 206
    const rel0 = decodeURIComponent(p.slice('/api/media/'.length));
    /* 首段是四位数字 = 「年」→ 主线空间；否则首段是空间 id */
    const segs = rel0.split('/');
    const isMain = /^\d{4}$/.test(segs[0] || '');
    /* ../ 之类越界路径的首段既不是年份也不是合法空间名 —— 直接 403，
       别让它掉进 spaceId() 抛错变 500 */
    if (!isMain && !SPACE_RE.test(segs[0] || '')) {
      return send(res, 403, 'forbidden', 'text/plain; charset=utf-8');
    }
    const root = isMain ? DATA : spaceRoot(segs[0]);
    const rel = isMain ? rel0 : segs.slice(1).join('/');
    const file = resolveInsideData(rel, root);
    if (!file) return send(res, 403, 'forbidden', 'text/plain; charset=utf-8');
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, 'not found', 'text/plain; charset=utf-8');
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const range = parseRange(req.headers.range, st.size);
      if (range === false) {
        res.writeHead(416, {
          'Content-Range': 'bytes */' + st.size,
          'Access-Control-Allow-Origin': '*'
        });
        return res.end();
      }
      if (range) {
        res.writeHead(206, {
          'Content-Type': type,
          'Content-Length': range.end - range.start + 1,
          'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + st.size,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=31536000',
          'Access-Control-Allow-Origin': '*'
        });
        return fs.createReadStream(file, { start: range.start, end: range.end }).pipe(res);
      }
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': st.size,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=31536000',
        'Access-Control-Allow-Origin': '*'
      });
      streamFile(file).pipe(res);
    });
    return;
  }
  /* 视频原片：原始二进制流直接落到 data/<y>/<m>/<d>/<id>/media/
     走 JSON + base64 的话一段 200MB 的片子光编码就能把浏览器卡死，所以单开一条口子。 */
  if (p === '/api/media-put' && req.method === 'POST') {
    return putMedia(req, res, u).catch(e =>
      send(res, 400, JSON.stringify({ ok: false, err: String((e && e.message) || e) })));
  }
  if (p === '/api/save' && req.method === 'POST') {
    return readBody(req)
      .then(txt => {
        const body = JSON.parse(txt || '{}');
        const rec = body.entry || {};
        if (!rec.y || !rec.m || !rec.d) throw new Error('缺少日期');
        /* 两种请求体都认：{entry:{…photos}}（页面现在这么发）和 {entry, photos}（老格式） */
        /* ?meta=1：只改 entry.json（打标签 / 改标题），不带原图，也别去动 media/ */
        const metaOnly = u.searchParams.get('meta') === '1';
        const out = writeEntry(rec, metaOnly ? null : [].concat(rec.photos || [], body.photos || []), u.searchParams.get('space'));
        console.log('  ✎ 写入 ' + out.rel + '（' + (out.meta.imgs.length) + ' 张图）');
        send(res, 200, JSON.stringify({ ok: true, rel: out.rel, id: rec.id }));
      })
      .catch(e => send(res, 400, JSON.stringify({ ok: false, err: String(e.message || e) })));
  }
  if ((p === '/api/delete' || p === '/api/remove') && (req.method === 'POST' || req.method === 'DELETE')) {
    return readBody(req)
      .then(txt => {
        const id = (JSON.parse(txt || '{}') || {}).id || u.searchParams.get('id');
        const ok = removeEntry(id, u.searchParams.get('space'));
        send(res, 200, JSON.stringify({ ok }));
      })
      .catch(e => send(res, 400, JSON.stringify({ ok: false, err: String(e.message || e) })));
  }

  return serveStatic(req, res, p);
}

/* 入口：任何一次请求里的异常都收在这里，回 500，不让整进程退出 */
function serve(req, res) {
  try {
    return handler(req, res);
  } catch (e) {
    try { send(res, 500, JSON.stringify({ ok: false, err: String((e && e.message) || e) })); } catch (e2) { }
  }
}

function openBrowser(url) {
  if (process.env.MEM_NO_OPEN) return;
  const cmd = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"`
    : `xdg-open "${url}"`;
  try { require('child_process').exec(cmd, () => {}); } catch (e) { /* 打不开就算了 */ }
}

/* 本进程已经起过的服务（一个进程只缓存一份数据区状态，第二个监听不另起） */
/* 当前在听的服务（一个进程只该有一个监听：同端口起第二个会把第一个顶掉） */
let LIVE = null;

function start(port) {
  if (LIVE) return LIVE; // 同进程重复调用 = 拿回同一个实例（数据区状态只缓存一份）
  if (LIVE && LIVE.listening) return LIVE; // 同进程再调一次 = 拿回同一个实例
  const srv = http.createServer(serve); // 测试请用 start(port) 或 http.createServer(S.serve)；两者走同一份路由
  if (process.env.MEM_NO_OPEN && !process.env.MEM_QUIET) console.log('  （测试模式：不打开浏览器）');
  const p = port === undefined || port === null ? PORT : port;   // 0 是合法值：让系统分配（测试用）
  srv.listen(p, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + p + '/';
    console.log('\n  脑链空间 · 本地服务已启动');
    console.log('  ─────────────────────────────────');
    console.log('  页面   ' + url);
    console.log('  数据   ' + DATA + '  （年/月/日/条目/原图）');
    console.log('  已有   ' + listEntries().length + ' 条记忆在 data/ 里');
    console.log('  停止   Ctrl+C\n');
    openBrowser(url);
  });
  srv.on('close', () => { if (LIVE === srv) LIVE = null; });
  if (LIVE !== srv) LIVE = srv;
  srv.on('error', e => {
    if (e.code === 'EADDRINUSE' && require.main !== module) return; // 被测试/嵌入方调用时别把进程杀了
    if (e.code === 'EADDRINUSE') {
      console.error('端口 ' + p + ' 被占用：换个端口，例如 PORT=7799 node tools/serve.js');
    } else {
      console.error(e);
    }
    process.exit(1);
  });
  return srv;
}

/* 校验 data 下的相对路径：必须落在 DATA 内，不能借 ../ 或同名前缀目录（data2/）逃出去 */
function resolveInsideData(rel, base) {
  const root = base || DATA;
  const file = path.resolve(root, '.' + path.sep + String(rel).replace(/^[/\\]+/, ''));
  const back = path.relative(root, file);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  return file;
}

/* 解析 Range: bytes=start-end / start- / -suffix。null=不带 Range，false=无法满足 */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m) return null;
  let start, end;
  if (m[1] === '') {
    const tail = Number(m[2]);
    if (!tail) return false;
    start = Math.max(0, size - tail);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!isFinite(start) || !isFinite(end) || start < 0 || start > end || start >= size) return false;
  return { start, end };
}

/* 收一段视频/海报帧：按 entryDir 的规则找条目文件夹，写进它的 media/ 子目录 */
const MEDIA_MAX_BYTES = 400 * 1024 * 1024;
const MEDIA_EXT = /^(mp4|m4v|webm|mov|ogv|mkv|jpg|jpeg|png|webp|mp3|m4a|aac|wav|ogg|oga|opus|flac|weba|amr)$/;
function putMedia(req, res, u) {
  const y = Number(u.searchParams.get('y'));
  const m = Number(u.searchParams.get('m'));
  const d = Number(u.searchParams.get('d'));
  const id = u.searchParams.get('id') || '';
  const mid = String(u.searchParams.get('mid') || '').replace(/[^A-Za-z0-9_-]/g, '');
  const ext = String(u.searchParams.get('ext') || 'mp4').replace(/^\./, '').toLowerCase();
  if (!y || !m || !d || !id) throw new Error('缺少日期或条目 id');
  if (!mid || !MEDIA_EXT.test(ext)) throw new Error('媒体名或扩展名不对');
  const sp = spaceId(u.searchParams.get('space'));
  const dir = path.join(entryDir({ y, m, d, id }, sp), 'media');
  fs.mkdirSync(dir, { recursive: true });
  const file = mid + '.' + ext;
  const out = path.join(dir, file);
  return new Promise((resolve, reject) => {
    let size = 0, dead = false;
    const ws = fs.createWriteStream(out);
    const fail = e => {
      if (dead) return;
      dead = true;
      try { ws.destroy(); } catch (e2) { }
      fs.rmSync(out, { force: true });
      reject(e);
    };
    ws.on('error', fail);
    ws.on('finish', () => {
      if (dead) return;
      const relDir = path.relative(spaceRoot(sp), dir).split(path.sep).join('/');
      send(res, 200, JSON.stringify({
        ok: true, file, space: sp,
        rel: relDir,
        /* 完整地址直接给出来：非主线空间要带空间段，客户端别自己拼 */
        url: mediaPrefix(sp) + '/' + relDir + '/' + encodeURIComponent(file),
        bytes: size
      }));
      resolve(true);
    });
    req.on('data', c => {
      size += c.length;
      if (size > MEDIA_MAX_BYTES) { try { req.destroy(); } catch (e) { } fail(new Error('文件太大（>400MB）')); }
    });
    req.on('error', fail);
    req.pipe(ws);
  });
}

/* 流式发文件：读失败只断流，不给进程抛未捕获 error */
function streamFile(file) {
  const rs = fs.createReadStream(file);
  rs.on('error', () => rs.destroy());
  return rs;
}

module.exports = {
  writeEntry, serve, listEntries, removeEntry, dayDir, entryDir, safeSeg, isInside, serveStatic,
  handler, start, putMedia, parseRange, spaceId, spaceRoot, dropSpace, mediaPrefix,
  auditSpace, cleanExif,
  DATA, ROOT, PAGE_DIR
};

if (require.main === module) start();