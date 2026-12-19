'use strict';
/* 磁盘落盘的冒烟测试：不联网、不起端口，直接调 serve.js 里的写入/扫描函数，
   在临时目录里跑一遍"年/月/日/条目"的真实落盘。 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memchain-'));
process.env.MEM_DATA = tmp;
const disk = require('./serve.js');
const srcMod = require('./load-src');
const srcs = () => srcMod.listSources();          // 21 个模块，顺序=加载顺序

const fails = [];
const oks = [];
function check(name, cond, info) {
  (cond ? oks : fails).push(name + (info ? ' · ' + info : ''));
}

/* 一张 1×1 的假 JPEG（够验证"字节原样写盘"） */
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const dataUrl = 'data:image/jpeg;base64,' + jpeg.toString('base64');

const rec = {
  id: 'u20261124-test',
  y: 2026, m: 11, d: 24,
  type: 'photo',
  title: '窗台上的橘子',
  body: '下午四点，光很好',
  at: Date.parse('2026-11-24T16:00:00+08:00'),
  imgs: []
};

const w1 = disk.writeEntry(rec, [
  { dataUrl, mime: 'image/jpeg', name: 'orange.jpg', w: 3024, h: 4032 }
]);

/* 1.6.2：entry.json 的 schema 版本由服务端 SCHEMA_V 写死，客户端读回时再按 REC_SCHEMA 迁移 */
const meta0 = JSON.parse(fs.readFileSync(path.join(tmp, '2026', '11', '24', 'u20261124-test', 'entry.json'), 'utf8'));
check('落盘：entry.json 带 v=2（要跟 02-store.js 的 REC_SCHEMA 一致，否则迁移白写）',
  meta0.v === 2, 'v=' + meta0.v);

const dayP = path.join(tmp, '2026', '11', '24');
check('落盘：年/月/日 三级目录自动建出来',
  fs.existsSync(dayP), path.relative(tmp, dayP).split(path.sep).join('/'));
check('落盘：日期目录下是该条记忆自己的文件夹',
  fs.existsSync(path.join(dayP, 'u20261124-test')) && fs.statSync(w1.dir).isDirectory(),
  path.basename(w1.dir));

const jf = path.join(w1.dir, 'entry.json');
const meta = JSON.parse(fs.readFileSync(jf, 'utf8'));
check('落盘：entry.json 记下日期/标题/正文',
  meta.y === 2026 && meta.m === 11 && meta.d === 24 && meta.title === '窗台上的橘子' && meta.body === '下午四点，光很好');
check('落盘：图片按 01.jpg 编号，尺寸一并记下',
  meta.imgs.length === 1 && meta.imgs[0].file === '01.jpg' && meta.imgs[0].w === 3024 && meta.imgs[0].h === 4032,
  meta.imgs[0].file + ' ' + meta.imgs[0].w + '×' + meta.imgs[0].h);
check('落盘：图片按原始字节写盘（没二次压缩）',
  fs.readFileSync(path.join(w1.dir, '01.jpg')).equals(jpeg), jpeg.length + ' 字节');

const list = disk.listEntries();
check('读回：扫到 1 条记忆', list.length === 1, list.length + ' 条');
check('读回：字段还原', list[0].title === '窗台上的橘子' && list[0].y === 2026 && list[0].m === 11 && list[0].d === 24);
check('读回：给出可取图的地址', /\/api\/media\/2026\/11\/24\/u20261124-test\/01\.jpg$/.test(list[0].photos[0].url),
  list[0].photos[0].url);

/* 同一条再存一次（编辑）：旧目录被替换，图片不会重复堆 */
const w2 = disk.writeEntry(Object.assign({}, rec, { title: '窗台上的橘子（改）' }), [{ dataUrl, mime: 'image/jpeg' }]);
const files = fs.readdirSync(w2.dir).sort();
check('重写：同 id 重存只留一份（不重复堆图）', files.join(',') === '01.jpg,entry.json', files.join(','));
check('重写：内容被更新', disk.listEntries()[0].title === '窗台上的橘子（改）');

/* 只改元数据（批量打标签走的就是这条路）：photos === null ⇒ 图片一个字节都不动 */
const w4 = disk.writeEntry(Object.assign({}, rec, { title: '窗台上的橘子（加标签）', tags: ['旅行', '窗边'] }), null);
const meta2 = JSON.parse(fs.readFileSync(path.join(w4.dir, 'entry.json'), 'utf8'));
check('元数据模式：photos=null 时原图还在、imgs 照旧记着 01.jpg',
  fs.existsSync(path.join(w4.dir, '01.jpg')) && meta2.imgs.length === 1 && meta2.imgs[0].file === '01.jpg',
  'imgs=' + JSON.stringify(meta2.imgs) + ' 目录=' + fs.readdirSync(w4.dir).join(','));
check('元数据模式：tags 写进去了，原图字节没被重写',
  (meta2.tags || []).join(',') === '旅行,窗边' && fs.readFileSync(path.join(w4.dir, '01.jpg')).equals(jpeg));
check('元数据模式：只改这一条，日期目录下没多出条目',
  fs.readdirSync(path.join(w1.dir, '..')).length === 1, fs.readdirSync(path.join(w1.dir, '..')).join(','));

/* 空图 / 坏 dataURL 不应崩 */
const w3 = disk.writeEntry({ id: 'u20261124-nophoto', y: 2026, m: 11, d: 24, type: 'diary', title: '没图', body: '' }, []);
check('无图：照样写 entry.json', fs.existsSync(path.join(w3.dir, 'entry.json')) && disk.listEntries().length === 2);
disk.writeEntry({ id: 'u-bad', y: 2026, m: 11, d: 24, type: 'diary', title: 'x' }, [{ dataUrl: 'not-a-data-url' }]);
check('坏图：跳过而不是抛异常', fs.readdirSync(path.join(dayP, 'u-bad')).join(',') === 'entry.json');

/* 跨月：另一天的目录互不影响 */
disk.writeEntry({ id: 'u20251201-a', y: 2025, m: 12, d: 1, type: 'diary', title: '去年今天' }, []);
check('分月：2025-12-01 落在自己的目录',
  fs.existsSync(path.join(tmp, '2025', '12', '01', 'u20251201-a', 'entry.json')) && disk.listEntries().length === 4,
  disk.listEntries().length + ' 条');

/* 删除 */
check('删除：按 id 找到并删掉', disk.removeEntry('u20251201-a') === true && disk.listEntries().length === 3);
check('删除：不存在的 id 返回 false', disk.removeEntry('u-not-exist') === false);

/* 目录名安全 */
check('目录名：斜杠/冒号被替换', disk.safeSeg('a/b:c') === 'a_b_c', disk.safeSeg('a/b:c'));

/* ---- 静态页面：/ 与它用相对路径引的 app.js / style.css 都必须取得到 ----
   （曾经的 bug：按服务根拼静态文件，/ 返回 200 但 /app.js、/style.css 是 404，
   双击 启动.bat 打开的页面一片白。这里把"页面能跑起来"固定成回归。） */
/* ---- 左下角工具区：三个控件的定位必须互不重叠 ----
   （曾经的 bug：#replaybtn 与 #modes 都是 position:fixed;left:20px;bottom:52px，
   回放按钮正好盖住「回廊 / 堆叠」，界面上只剩「散落」。现在统一收进 #dock。） */
{
  const html = fs.readFileSync(path.join(disk.PAGE_DIR, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(disk.PAGE_DIR, 'style.css'), 'utf8');

  const dockBlock = html.slice(html.indexOf('<div id="dock">'), html.indexOf('</div>', html.indexOf('<div id="dock-row">')));
  check('左下角：存在 #dock 容器', html.includes('<div id="dock">'));
  check('左下角：#modes / #replaybtn / #rotbtn 都挂在 #dock 里',
    ['id="modes"', 'id="replaybtn"', 'id="rotbtn"'].every(t => dockBlock.includes(t)),
    dockBlock.replace(/\s+/g, ' ').slice(0, 90));

  // 从 style.css 里抠出某条选择器的声明块
  const ruleOf = sel => {
    const i = css.indexOf(sel + '{');
    return i < 0 ? '' : css.slice(i, css.indexOf('}', i));
  };
  const fixed = els => {
    const bad = els.filter(e => /position:\s*fixed/.test(ruleOf('#' + e)));
    return bad.length ? bad.join('/') : '';
  };
  check('左下角：三个控件不再各自 position:fixed（否则会叠在同一格）',
    fixed(['modes', 'replaybtn', 'rotbtn']) === '', fixed(['modes', 'replaybtn', 'rotbtn']));
  check('左下角：#dock 自己 fixed 并用纵向 flex 排两行',
    /position:\s*fixed/.test(ruleOf('#dock')) && /flex-direction:\s*column/.test(ruleOf('#dock')));
  check('左下角：#modes 里三种卡片形态都在（回廊 / 堆叠 / 散落）',
    ['corridor', 'pile', 'scatter'].every(m => html.includes('data-mode="' + m + '"')));
}

(async () => {
  const http = require('http');
  const pageDir = path.join(disk.ROOT, 'prototype');
  const readLocal = f => fs.readFileSync(path.join(pageDir, f));

  // 走和 启动.bat 完全一样的入口：start(port) —— 不许测试另起一套路由
  process.env.MEM_NO_OPEN = '1';
  const srv = disk.start(7801);
  await new Promise((r, j) => { srv.once('listening', r); srv.once('error', j); });
  const port = srv.address().port;

  const get = p => new Promise(r => {
    // 原样把 p 当请求行发出去（p 就是浏览器会发的那一串）。
    // 注意：写成 new URL('http://127.0.0.1:PORT' + p) 会把 //app.js 解析成协议相对地址
    // （→ host=app.js、pathname=/），测的根本不是 //app.js，这条用例就永久假绿。
    http.get({ host: '127.0.0.1', port, path: p }, x => {
      const chunks = [];
      x.on('data', c => chunks.push(c));
      x.on('end', () => r({ code: x.statusCode, type: (x.headers['content-type'] || '').split(';')[0], body: Buffer.concat(chunks) }));
    }).on('error', e => r({ code: 0, type: '', body: Buffer.alloc(0), err: e.message }));
  });

  const root = await get('/');
  check('静态：/ 直接给出页面（text/html，与磁盘上的 index.html 字节一致）',
    root.code === 200 && root.type === 'text/html' && root.body.equals(readLocal('index.html')),
    root.code + ' ' + root.type + ' ' + root.body.length + 'B');

  // 页面真正引用的两个相对路径：从 index.html 里读出来，别写死
  const html = root.body.toString('utf8');
  const need = [].concat(...['src', 'href'].map(a => [...html.matchAll(new RegExp(a + '="([^"]+)"', 'g'))].map(m => m[1])))
    .filter(u => !/^(https?:|data:|#)/.test(u));
  // 页面引用 = style.css + perf-guard.js（基准隔离）+ src/NN-*.js（先后顺序由 test-structure.js 守）
  const wantRel = ['style.css', 'perf-guard.js'].concat(srcs().map(f => 'src/' + f)).sort();
  /* P4：视频原片走二进制流的 /api/media-put，写进条目目录的 media/ 子目录；
     /api/media 要认 Range（视频播放器拖进度条靠它） */
  const send = (method, p, buf, headers) => new Promise(r => {
    const q = http.request({ host: '127.0.0.1', port, path: p, method, headers: headers || {} }, x => {
      const chunks = [];
      x.on('data', c => chunks.push(c));
      x.on('end', () => r({ code: x.statusCode, headers: x.headers, body: Buffer.concat(chunks) }));
    });
    q.on('error', e => r({ code: 0, headers: {}, body: Buffer.alloc(0), err: e.message }));
    if (buf) q.write(buf);
    q.end();
  });
  {
    const body = Buffer.from('0123456789abcdef', 'utf8');
    const r = await send('POST', '/api/media-put?y=2026&m=11&d=29&id=mediacase&mid=vm1&ext=mp4', body);
    check('静态：POST /api/media-put 收字节并落进 条目/media/ 子目录',
      r.code === 200 && /"file":"vm1\.mp4"/.test(r.body.toString())
      && fs.existsSync(path.join(disk.DATA, '2026', '11', '29', 'mediacase', 'media', 'vm1.mp4')),
      r.code + ' ' + r.body.toString().slice(0, 80));
    const g = await send('GET', '/api/media/2026/11/29/mediacase/media/vm1.mp4', null, { Range: 'bytes=4-7' });
    check('静态：/api/media 认 Range → 206 + 恰好 4 字节 + Content-Range',
      g.code === 206 && g.body.length === 4 && g.body.toString() === '4567'
      && /bytes 4-7\/16/.test(String(g.headers['content-range'] || '')),
      g.code + ' ' + g.body.toString() + ' ' + String(g.headers['content-range'] || ''));
    const bad = await send('GET', '/api/media/2026/11/29/mediacase/media/vm1.mp4', null, { Range: 'bytes=99-120' });
    check('静态：Range 越界回 416（播放器不会拿到半截假数据）', bad.code === 416, bad.code + '');
    await send('POST', '/api/save', Buffer.from(JSON.stringify({
      entry: { id: 'mediacase', y: 2026, m: 11, d: 29, type: 'video', title: '视频卡', at: 1 },
      photos: []
    })));
    const saved = await send('POST', '/api/save', Buffer.from(JSON.stringify({
      entry: {
        id: 'mediacase', y: 2026, m: 11, d: 29, type: 'video', title: '视频卡', at: 1,
        videos: [{ mid: 'vm1', file: 'vm1.mp4', poster: 'vp1', posterFile: 'vp1.jpg', w: 1920, h: 1080, dur: 7.4, mime: 'video/mp4', name: 'a.mp4' }]
      },
      photos: []
    })));
    const mp = path.join(disk.DATA, '2026', '11', '29', 'mediacase');
    const meta = JSON.parse(fs.readFileSync(path.join(mp, 'entry.json'), 'utf8'));
    check('静态：entry.json 记下 videos（mid/file/poster/dur），save 没清掉 media/ 里的原片',
      saved.code === 200 && Array.isArray(meta.videos) && meta.videos.length === 1
      && meta.videos[0].file === 'vm1.mp4' && meta.videos[0].dur === 7.4
      && fs.existsSync(path.join(mp, 'media', 'vm1.mp4')),
      JSON.stringify(meta.videos || null).slice(0, 90));
    const listed = disk.listEntries().find(e => e.id === 'mediacase') || {};
    check('静态：/api/list 把视频换成能直接播的 url + posterURL',
      !!(listed.videos && listed.videos[0]
        && listed.videos[0].url === '/api/media/2026/11/29/mediacase/media/vm1.mp4'
        && listed.videos[0].posterURL === '/api/media/2026/11/29/mediacase/media/vp1.jpg'),
      JSON.stringify(listed.videos || null).slice(0, 120));
  }
  /* 1.6.1：老条目 entry.json 里 audios 空了、磁盘上的曲子还在 —— 读出来要自动接回，
     否则那张卡只有一张波形图、点开没有播放条（真实数据里就有一条这样的）。 */
  {
    const old2 = path.join(disk.DATA, '2026', '11', '27', 'oldaudio');
    fs.mkdirSync(path.join(old2, 'media'), { recursive: true });
    fs.writeFileSync(path.join(old2, 'media', 'am9.mp3'), Buffer.from([0x49, 0x44, 0x33, 0, 0, 0]));
    fs.writeFileSync(path.join(old2, 'media', 'am9p.jpg'), Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
    fs.writeFileSync(path.join(old2, '01.jpg'), Buffer.from([0xFF, 0xD8, 0xFF, 0xD9]));
    fs.writeFileSync(path.join(old2, 'entry.json'), JSON.stringify({
      v: 2, id: 'oldaudio', y: 2026, m: 11, d: 27, type: 'audio', title: '老录音', body: '',
      imgs: [{ file: '01.jpg', mime: 'image/jpeg', w: 560, h: 315 }], videos: [], audios: []
    }));
    const got = disk.listEntries().find(e => e.id === 'oldaudio') || {};
    const au = got.audio || null;
    check('静态：entry.json 里 audios 空了，但 media/ 下有曲子 → 按磁盘接回来（能播、有波形封面）',
      !!(au && au.mid === 'am9' && au.file === 'am9.mp3'
        && au.url === '/api/media/2026/11/27/oldaudio/media/am9.mp3'
        && au.posterURL === '/api/media/2026/11/27/oldaudio/media/am9p.jpg'),
      JSON.stringify(au).slice(0, 140));
    const raw = JSON.parse(fs.readFileSync(path.join(old2, 'entry.json'), 'utf8'));
    check('静态：接回来只改「读出来的结果」，不偷偷改磁盘上的 entry.json（GET 不写盘）',
      Array.isArray(raw.audios) && raw.audios.length === 0, JSON.stringify(raw.audios));
    fs.rmSync(old2, { recursive: true, force: true });
  }
  check('静态：页面引用的相对路径就是 style.css + ' + srcs().length + ' 个 src/NN-*.js',
    need.sort().join(',') === wantRel.join(','), need.slice(0, 4).join(',') + ' …');

  let srcBad = '';
  for (const f of srcs()) {
    const r = await get('/src/' + f);
    if (!(r.code === 200 && r.type === 'text/javascript' && r.body.equals(readLocal('src/' + f)))) {
      srcBad = f + ' → ' + r.code + ' ' + r.type; break;
    }
  }
  check('静态：' + srcs().length + ' 个 src/NN-*.js 都 200 + text/javascript 且字节与磁盘一致',
    !srcBad, srcBad || '');
  const css = await get('/style.css');
  check('静态：/style.css 200 + text/css（字节与磁盘一致）',
    css.code === 200 && css.type === 'text/css' && css.body.equals(readLocal('style.css')),
    css.code + ' ' + css.type + ' ' + css.body.length + 'B');
  const alt = await get('/prototype/index.html');
  check('静态：/prototype/index.html 老地址也 200', alt.code === 200 && alt.body.equals(readLocal('index.html')));
  const guard = await get('/perf-guard.js');
  check('静态：/perf-guard.js 200 + text/javascript（基准页的隔离外壳要先能取到）',
    guard.code === 200 && /javascript/.test(guard.type) && guard.body.equals(readLocal('perf-guard.js')),
    guard.code + ' ' + guard.type);
  const perf = await get('/perf.html');
  check('静态：/perf.html 200 + text/html（跳板页，直接跳 index.html?perf=1）',
    perf.code === 200 && /text\/html/.test(perf.type) && /index\.html\?perf=1/.test(perf.body.toString('utf8')),
    perf.code + ' ' + perf.type);
  const miss = await get('/no-such-file.js');
  check('静态：不存在的文件是 404，不是拿 HTML 顶替',
    miss.code === 404 && !/text\/html/.test(miss.body.toString('utf8').slice(0, 9)) , miss.code + '');
  const trav = await get('/..%2f..%2fREADME.md');
  check('静态：../ 出页面目录返回 404', trav.code === 404, trav.code + '');
  const api = await get('/api/ping');
  check('静态：API 路由没被静态兜底抢走', api.code === 200 && /"ok"\s*:\s*true/.test(api.body.toString('utf8')));

  /* ---- 防回归：本轮 bug 是路径处理把正常文件误判成越界而 404
     （isInside 用路径相对化判越界，Windows 上 //、./x、query 后缀都会让它判错）。
     这里把"浏览器真会发出来的变体"逐个钉死，任何一种变 404 就是白屏回来了。 */
  const J0 = 'src/' + srcs()[0];   // 换成模块之后，拿第一个模块来测路径处理
  const variants = [
    '/' + J0 + '?v=2',        // 带缓存戳
    '/style.css?t=1',
    '/./' + J0,               // ./ 段
    '//' + J0,                // 多斜杠
    '/%2e/' + J0,             // 编码后的 ./
    '/assets/../' + J0,       // 段内 .. 但仍落在页面目录内 → 可以 200 或 404，但不能 500
    '/prototype/' + J0,       // 老地址形式
    '/prototype/./style.css'
  ];
  for (const v of variants) {
    const r = await get(v);
    const must200 = v !== '/assets/../' + J0;
    const f = v.indexOf(J0) >= 0 ? J0 : 'style.css';
    check('静态：' + v + (must200 ? ' 仍能拿到 ' + f : ' 不崩（200/404）'),
      (must200 ? r.code === 200 && r.body.equals(readLocal(f)) : r.code === 200 || r.code === 404),
      r.code + ' ' + r.type + ' ' + r.body.length + 'B');
  }

  // 直接锁住页面目录判定本身，避免以后改相对化实现又把它改坏
  const inside = file => disk.isInside(disk.PAGE_DIR, path.resolve(disk.PAGE_DIR, file));
  check('路径：页面目录内的文件判为"在目录内"', inside(J0) && inside('index.html'));
  check('路径：页面目录本身与上级文件判为"不在目录内"',
    !inside('.') && !inside('../README.md') && !inside('../tools/serve.js'));
  check('路径：prototype/ 下的页面文件都在（index.html / style.css / src 下 ' + srcs().length + ' 个模块）',
    ['index.html', 'style.css'].every(f => fs.existsSync(path.join(disk.PAGE_DIR, f))) &&
    srcs().every(f => fs.existsSync(path.join(disk.PAGE_DIR, 'src', f))));

  /* ---------- 数据搬迁：/api/bundle-info 与 /api/bundle（store 模式 zip） ---------- */

  const audDir = path.join(tmp, '2026', '11', '03', 'bk-audio');
  fs.mkdirSync(path.join(audDir, 'media'), { recursive: true });
  fs.writeFileSync(path.join(audDir, 'entry.json'), JSON.stringify({
    v: 2, id: 'bk-audio', y: 2026, m: 11, d: 3, type: 'audio', title: '散步', body: '风声',
    tags: ['散步', '傍晚'], at: 1, imgs: [], videos: [],
    audios: [{ mid: 'a1', file: 'a1.webm', poster: 'a1p', posterFile: 'a1p.png', w: 560, h: 315, dur: 65, mime: 'audio/webm', name: '散步.webm', peaks: [0.2, 0.8, 0.4] }]
  }), 'utf8');
  fs.writeFileSync(path.join(audDir, 'media', 'a1.webm'), Buffer.from('RIFFmockaudio'));
  fs.writeFileSync(path.join(audDir, 'media', 'a1p.png'), Buffer.from('PNGmock'));

  const binfo = JSON.parse((await get('/api/bundle-info?space=main')).body.toString());
  check('搬迁：bundle-info 数得出条目数与文件数',
    binfo.ok === true && binfo.entries >= 1 && binfo.files >= 3,
    'entries=' + binfo.entries + ' files=' + binfo.files);

  const bun = await get('/api/bundle?space=main');
  const zip = bun.body;
  check('搬迁：/api/bundle 回 application/zip（附件头由浏览器当下载处理）',
    bun.code === 200 && bun.type === 'application/zip', bun.code + ' ' + bun.type);
  check('搬迁：zip 本地头是 PK\\x03\\x04，末尾有中央目录结束记录',
    zip.slice(0, 4).toString('hex') === '504b0304'
    && zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) > 0);
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const zipN = eocd > 0 ? zip.readUInt16LE(eocd + 10) : -1;
  check('搬迁：条目数对得上（说明 + 文件）', zipN === binfo.files + 1, 'n=' + zipN);
  const zipText = zip.toString('utf8');
  check('搬迁：包里带说明与 media/ 原片路径',
    zipText.indexOf('搬迁说明.txt') >= 0 && zipText.indexOf('media/a1.webm') >= 0
    && zipText.indexOf('media/a1p.png') >= 0 && zipText.indexOf('entry.json') >= 0);
  check('搬迁：说明里点明解压到 data/（换机器照做就行）', /解压到项目的 data\//.test(zipText));

  const listAud = JSON.parse((await get('/api/list?space=main')).body.toString());
  const recAud = (listAud.entries || []).filter(e => e.id === 'bk-audio')[0] || {};
  check('搬迁：entry.json 里的 tags / audios / 波形峰值都能读回来（音频带 url / posterURL）',
    Array.isArray(recAud.tags) && recAud.tags.length === 2 && recAud.audio
    && recAud.audio.mid === 'a1' && /\/media\/a1\.webm$/.test(recAud.audio.url)
    && /\/media\/a1p\.png$/.test(recAud.audio.posterURL)
    && Array.isArray(recAud.audio.peaks) && recAud.audio.peaks.length === 3,
    JSON.stringify({ tags: recAud.tags, audio: !!recAud.audio }));

  try { fs.rmSync(audDir, { recursive: true, force: true }); } catch (e) { /* 清不掉不影响 */ }

  /* ---------- 数据体检：只读对账（不删任何东西，只把对不上的地方列出来） ---------- */
  {
    const D = disk.DATA;
    /* ①  orphan：有条目文件夹却没有 entry.json */
    const orph = path.join(D, '2026', '11', '25', 'nojson');
    fs.mkdirSync(orph, { recursive: true });
    fs.writeFileSync(path.join(orph, '01.jpg'), jpeg);
    /* ②  badJson：entry.json 坏了 */
    const bad = path.join(D, '2026', '11', '26', 'badjson');
    fs.mkdirSync(bad, { recursive: true });
    fs.writeFileSync(path.join(bad, 'entry.json'), '{ 这不是 json');
    /* ③  missing：记了图，磁盘上删掉了 */
    const wm = disk.writeEntry({ id: 'lostimg', y: 2026, m: 11, d: 27, type: 'photo', title: '丢了图', body: '', at: 1 },
      [{ dataUrl, mime: 'image/jpeg' }]);
    try { fs.rmSync(path.join(wm.dir, '01.jpg')); } catch (e) { /* 已经没了 */ }
    /* ④  unreferenced：条目目录里多出一个没人认领的文件 */
    fs.writeFileSync(path.join(wm.dir, 'note.txt'), 'help', 'utf8');
    /* ⑤  stray：data/ 根下不是四位年份的目录（但没有年份子目录，所以不是「另一个空间」） */
    fs.mkdirSync(path.join(D, 'tmp-junk'), { recursive: true });
    fs.writeFileSync(path.join(D, 'loose.jpg'), jpeg);
    /* ⑥  真正的另一个记忆空间：根下有年份目录 —— 不许被当成异物 */
    fs.mkdirSync(path.join(D, 'spacex', '2026', '11', '24', 'e1'), { recursive: true });
    fs.writeFileSync(path.join(D, 'spacex', '2026', '11', '24', 'e1', 'entry.json'), JSON.stringify({ v: 2, id: 'e1', y: 2026, m: 11, d: 24 }));
    /* ⑦  项目自带的说明文件：不是媒体，也不算异物 */
    fs.writeFileSync(path.join(D, '说明.txt'), '这是说明', 'utf8');

    const aud = disk.auditSpace('main');
    check('体检：有条目目录却没有 entry.json 会被列出来',
      aud.orphanDirs.indexOf('2026/11/25/nojson') >= 0, JSON.stringify(aud.orphanDirs.slice(0, 6)));
    check('体检：坏掉的 entry.json 单独归一类（不会当成孤儿，也不会炸掉整次扫描）',
      aud.badJson.indexOf('2026/11/26/badjson') >= 0);
    check('体检：entry.json 记了文件、磁盘上没有 → 报出「哪条 → 哪个文件」',
      aud.missing.some(x => /^2026\/11\/27\/lostimg → 01\.jpg$/.test(x)), JSON.stringify(aud.missing.slice(0, 4)));
    check('体检：磁盘上有、entry.json 没记账的文件列出来（连子目录一起）',
      aud.unreferenced.some(x => /2026\/11\/27\/lostimg\/note\.txt$/.test(x)));
    check('体检：data/ 根下的异物（非四位年份目录 / 散落文件）单独报',
      aud.stray.indexOf('tmp-junk') >= 0 && aud.stray.indexOf('loose.jpg') >= 0);
    check('体检：别的记忆空间（根下有年份目录）不算异物，单独记进 spaceDirs',
      aud.stray.indexOf('spacex') < 0 && aud.spaceDirs.indexOf('spacex') >= 0, JSON.stringify(aud.spaceDirs));
    check('体检：data/说明.txt 这种随项目走的说明文件不算异物',
      aud.stray.indexOf('说明.txt') < 0, JSON.stringify(aud.stray));
    check('体检：正常条目不会被误报（entry.json 自己的图不算「没记账」）',
      !aud.unreferenced.some(x => /2026\/11\/24\//.test(x)) && aud.entries > 0,
      'entries=' + aud.entries);

    /* 体检只读：跑十次，磁盘上的文件一个都不能少 */
    const before = aud.files;
    for (let i = 0; i < 10; i++) disk.auditSpace('main');
    check('体检：只读 —— 连扫十遍，文件数一个不少', disk.auditSpace('main').files === before, before + ' → ' + disk.auditSpace('main').files);

    const api = await get('/api/audit?space=main');
    const aj = JSON.parse(api.body.toString());
    check('体检：/api/audit 直接给出同一份结果',
      api.code === 200 && aj.ok === true && aj.orphanDirs.indexOf('2026/11/25/nojson') >= 0);

    /* exif：以前客户端带了、服务端丢掉了 —— 换机器 / 刷新后相机与坐标就没了 */
    const wex = disk.writeEntry({
      id: 'withmeta', y: 2026, m: 11, d: 28, type: 'photo', title: '带器材', body: '', at: 2,
      exif: { camera: 'X-T5\u0000', lens: 'XF23mm', lat: 30.27408512, lon: 120.15507098, junk: 'x'.repeat(200) }
    }, []);
    const jex = JSON.parse(fs.readFileSync(path.join(wex.dir, 'entry.json'), 'utf8'));
    check('exif：entry.json 记下相机 / 镜头 / 坐标（控制字符清掉、坐标收 6 位、别的键不许混进去）',
      jex.exif && jex.exif.camera === 'X-T5' && jex.exif.lens === 'XF23mm'
      && Math.abs(jex.exif.lat - 30.274085) < 1e-9 && Math.abs(jex.exif.lon - 120.155071) < 1e-9
      && !jex.exif.junk, JSON.stringify(jex.exif));
    check('exif：/api/list 把它带回来（diskImport 才补得上）',
      (disk.listEntries('main').filter(e => e.id === 'withmeta')[0] || {}).exif !== undefined);
    check('exif：坐标越界 / 空对象直接丢（不给自己造脏数据）',
      disk.cleanExif({ lat: 999, lon: 0 }) === null && disk.cleanExif(null) === null
      && disk.cleanExif({ camera: '  ' }) === null);

    /* 清掉这些故意造出来的账 */
    try { fs.rmSync(path.join(D, '2026', '11', '25'), { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.join(D, '2026', '11', '26'), { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.join(D, 'tmp-junk'), { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.join(D, 'loose.jpg'), { force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.join(D, 'spacex'), { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.join(D, '说明.txt'), { force: true }); } catch (e) { /* ignore */ }
  }

  /* ---------- 多层记忆空间：data/<空间>/ 三层隔离 ---------- */
  const recA = { id: 'alpha1', y: 2026, m: 11, d: 30, type: 'photo', title: '海', body: '', at: 1 };
  disk.writeEntry(recA, [], 'alpha');
  check('空间：写进 alpha 空间落在 data/alpha/2026/11/30/alpha1/',
    fs.existsSync(path.join(tmp, 'alpha', '2026', '11', '30', 'alpha1', 'entry.json')));
  const la = disk.listEntries('alpha');
  check('空间：/api/list?space=alpha 只看得到自己的条目，媒体前缀带空间段',
    la.length === 1 && la[0].id === 'alpha1'
    && disk.mediaPrefix('alpha') === '/api/media/alpha' && disk.mediaPrefix('main') === '/api/media');
  const lm = disk.listEntries('main');
  check('空间：主线看不到 alpha 空间的条目（两套目录互不串）', lm.every(e => e.id !== 'alpha1'));
  check('空间：主线空间不许删', (() => { try { disk.dropSpace('main'); return false; } catch (e) { return true; } })());
  check('空间：非法空间名直接拒（不能拿 ../ 当空间名）',
    (() => { try { disk.spaceId('../etc'); return false; } catch (e) { return true; } })());
  disk.dropSpace('alpha');
  check('空间：删空间 = 删 data/alpha 整棵树', !fs.existsSync(path.join(tmp, 'alpha')));

  await new Promise(r => srv.close(r));

  fs.rmSync(tmp, { recursive: true, force: true });

  console.log('\n通过 ' + oks.length + ' 项：');
oks.forEach(s => console.log('  ✓ ' + s));
  if (fails.length) {
    console.log('\n失败 ' + fails.length + ' 项：');
    fails.forEach(s => console.log('  ✗ ' + s));
    process.exit(1);
  }
  console.log('\n全部通过。');
})();