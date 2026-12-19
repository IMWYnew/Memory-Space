/* == 32-dropdir.js == 把整个文件夹拖进窗口（原 app.js:— 之后新增）
   职责：dirNaturalCmp / dirSortFiles / dirWalk / dirFilesFromDrop
   依赖：01-core.js（无）、25-boot.js 在 drop 时调用（本文件在 25 之后加载，调用点用 typeof 守卫）
   ========================================================================== */
/* 拖进来一整个文件夹时，浏览器给的不是 File，而是 FileSystemEntry 树。
   要把树读成扁平的文件列表，才能交给 quickImport 一条条建卡。
   - 系统垃圾文件（.DS_Store / Thumbs.db / __MACOSX）直接跳过
   - 一次最多收 DIR_MAX_FILES 个，别让用户误拖一个几万张的目录把页面拖死 */
const DIR_SKIP = /^(__macosx|\.ds_store|thumbs\.db|desktop\.ini|\.git|\.idea|node_modules|\.trash)$/i;
const DIR_MAX_FILES = 3000;

/* 自然序：IMG_2 要排在 IMG_10 前面，按字符码点比会反过来 */
function dirNaturalCmp(a, b) {
  const re = /(\d+)|(\D+)/g;
  const ax = String(a).toLowerCase().match(re) || [];
  const bx = String(b).toLowerCase().match(re) || [];
  for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
    const x = ax[i], y = bx[i];
    if (x === y) continue;
    const nx = /^\d/.test(x), ny = /^\d/.test(y);
    if (nx && ny) {
      const d = (+x) - (+y);
      if (d) return d;
      continue;
    }
    return x < y ? -1 : 1;
  }
  return ax.length - bx.length;
}

/* 按「相对路径整体」排序：先目录后文件名，同一目录里按自然序。
   _rel 是 dirWalk 贴上去的（File 对象是可扩展的）。 */
function dirSortFiles(files) {
  const list = Array.prototype.slice.call(files || []);
  list.sort((a, b) => dirNaturalCmp(a && (a._rel || a.name) || '', b && (b._rel || b.name) || ''));
  return list;
}

function dirEntryToFile(entry) {
  return new Promise(resolve => {
    try { entry.file(f => resolve(f || null), () => resolve(null)); }
    catch (e) { resolve(null); }
  });
}

function dirReadChildren(reader) {
  return new Promise(resolve => {
    const all = [];
    const step = () => {
      try {
        reader.readEntries(batch => {
          if (!batch || !batch.length) { resolve(all); return; }
          Array.prototype.push.apply(all, batch);
          step();                       // readEntries 一次只给一小批，得反复读到底
        }, () => resolve(all));
      } catch (e) { resolve(all); }
    };
    step();
  });
}

/* 深度遍历一棵 entry 树，把文件按相对路径收集起来 */
async function dirWalk(entry, prefix, out, depth) {
  if (!entry || out.length >= DIR_MAX_FILES) return out;
  const name = String(entry.name || '');
  if (name && DIR_SKIP.test(name)) return out;
  const rel = prefix ? (prefix + '/' + name) : name;
  if (entry.isFile) {
    const f = await dirEntryToFile(entry);
    if (f) {
      try { f._rel = rel; } catch (e) { /* 冻结的 File 就只能靠文件名排序了 */ }
      out.push(f);
    }
    return out;
  }
  if (entry.isDirectory && (depth || 0) < 8) {
    const reader = entry.createReader && entry.createReader();
    if (!reader) return out;
    const kids = await dirReadChildren(reader);
    for (const k of kids) await dirWalk(k, rel, out, (depth || 0) + 1);
  }
  return out;
}

/* 拖进来的东西 → { files: [...], fromDir: bool }
   支持：
   - 拖文件夹（webkitGetAsEntry / getAsEntry）→ 递归成文件列表，按路径自然序
   - 拖一堆文件 → 退回 dataTransfer.files（顺序是系统给的，也照样排一遍）
   老浏览器 / 只在 Safari 下有效的分支：拿不到 entry 就当普通文件处理。 */
async function dirFilesFromDrop(dt) {
  const plain = Array.prototype.slice.call((dt && dt.files) || []);
  if (!dt || !dt.items || !dt.items.length) return { files: dirSortFiles(plain), fromDir: false };
  const entries = [];
  for (let i = 0; i < dt.items.length; i++) {
    const it = dt.items[i];
    if (!it || (it.kind && it.kind !== 'file')) continue;
    const get = it.webkitGetAsEntry || it.getAsEntry;
    if (!get) continue;
    try {
      const en = get.call(it);
      if (en) entries.push(en);
    } catch (e) { /* 拿不到就当普通文件 */ }
  }
  if (!entries.length) return { files: dirSortFiles(plain), fromDir: false };
  const out = [];
  let fromDir = false;
  for (const en of entries) {
    if (en.isDirectory) fromDir = true;
    await dirWalk(en, '', out, 0);
  }
  if (!out.length) return { files: dirSortFiles(plain), fromDir: fromDir };
  return { files: dirSortFiles(out), fromDir: fromDir };
}