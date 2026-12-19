'use strict';
/* 端到端测试：起一个真服务（与 启动.bat 同一个入口 start(port)），从 HTTP 面把
   保存 / 列表 / 取图 / 删除 各走一遍。只用 Node 自带的 http、fs、os、crypto，
   不装任何依赖；数据全落在系统临时目录，跑完删掉，不碰项目里的 data/。
   跑法：node tools/test-e2e.js   （任何目录下 node 绝对路径也行，脚本按自身位置找页面） */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memchain-e2e-'));
process.env.MEM_DATA = tmp;    // 必须在 require serve 之前设：serve.js 启动时读它
process.env.MEM_NO_OPEN = '1'; // 测试时不弹浏览器
process.env.MEM_QUIET = '1';   // 也不打印启动横幅，测试输出只留结果
const disk = require('./serve.js');
const quiet = fn => { const w = console.log; console.log = () => { }; try { return fn(); } finally { console.log = w; } };

const fails = [], oks = [];
const check = (name, ok, info) => { (ok ? oks : fails).push(name + (info !== undefined ? ' · ' + info : '')); };
const sha = b => crypto.createHash('sha1').update(b).digest('hex').slice(0, 12);

/* 一张真 JPEG 拼一段随机尾巴，模拟“相机原图”；不依赖任何磁盘样例图 */
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////' +
  '//////////////////////////////////////////////////////////////////2wBDAf//////////' +
  '//////////////////////////////////////////////////////////////8AAEQgAAQABAwEiAAIR' +
  'AQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAE' +
  'AQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdI' +
  'SUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4' +
  'ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/AP7+ooooA//Z', 'base64');
const photoA = Buffer.concat([JPEG, crypto.randomBytes(4096)]);
const photoB = Buffer.concat([JPEG, crypto.randomBytes(2048)]);
const dataUrl = (buf, mime) => 'data:' + mime + ';base64,' + buf.toString('base64');

const E1 = {
  id: 'u20261124-e2e-a', y: 2026, m: 11, d: 24, type: 'photo', title: '窗台上的橘子', body: '下午四点，光很好',
  photos: [
    { dataUrl: dataUrl(photoA, 'image/jpeg'), mime: 'image/jpeg', name: 'orange.jpg', w: 3024, h: 4032 },
    { dataUrl: dataUrl(photoB, 'image/png'), mime: 'image/png', name: 'peel.png', w: 800, h: 600 }
  ]
};
const E2 = { id: 'u20251201-e2e-b', y: 2025, m: 12, d: 1, type: 'diary', title: '去年今天', body: '冷', photos: [] };

const mkReq = port => (method, p, body, headers) => new Promise(r => {
  const h = Object.assign({}, headers || {});
  if (body != null) h['Content-Length'] = Buffer.byteLength(body);
  const q = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, x => {
    const chunks = [];
    x.on('data', c => chunks.push(c));
    x.on('end', () => {
      const b = Buffer.concat(chunks);
      let json = null; try { json = JSON.parse(b.toString('utf8')); } catch (e) { }
      r({ code: x.statusCode, type: ((x.headers['content-type'] || '').split(';')[0] || '').trim(), body: b, json });
    });
  });
  q.on('error', e => r({ code: -1, type: 'connection-reset', body: Buffer.alloc(0), json: null, err: e.message }));
  q.end(body == null ? undefined : body);
});

async function boot() {
  const srv = quiet(() => disk.start(0)); // 服务自己的启动日志在测试里不需要 // 端口 0：系统分配，反复起停不会撞端口
  await new Promise((r, j) => { srv.once('listening', r); srv.once('error', j); });
  const port = srv.address().port;
  return { srv, port, req: mkReq(port) };
}

(async () => {
  const s1 = await boot();
  const req = s1.req, postJSON = (p, o) => req('POST', p, JSON.stringify(o), { 'Content-Type': 'application/json' });
  const dirA = path.join(tmp, '2026', '11', '24', 'u20261124-e2e-a');
  const entryFile = path.join(dirA, 'entry.json');

  try {
    /* ---------- 0. 页面打开 ---------- */
    const page = await req('GET', '/');
    check('页面：/ 就是 index.html（字节一致）', page.code === 200 && page.type === 'text/html' &&
      page.body.equals(fs.readFileSync(path.join(ROOT, 'prototype', 'index.html'))), page.code + ' ' + page.body.length + 'B');
    const srcMod = require('./load-src');
    const first = 'src/' + srcMod.listSources()[0];
    const js = await req('GET', '/' + first);
    check('页面：模块文件取得到（' + first + '，相对路径不 404）', js.code === 200 && js.type === 'text/javascript', js.code + ' ' + js.type);

    /* ---------- 1. 保存 ---------- */
    const ping = await req('GET', '/api/ping');
    check('保存前：/api/ping 指认数据区', ping.code === 200 && ping.json && ping.json.ok === true, ping.body.toString('utf8'));

    const r1 = await postJSON('/api/save', { entry: E1 });   // 页面现在的发法：图就挂在 entry.photos 上
    check('保存：POST /api/save → 200 + ok', r1.code === 200 && r1.json && r1.json.ok === true, r1.body.toString('utf8'));
    check('保存：自动建 2026/11/24/<id>/ 目录', fs.existsSync(dirA), path.relative(tmp, dirA));
    const meta = fs.existsSync(entryFile) ? JSON.parse(fs.readFileSync(entryFile, 'utf8')) : {};
    check('保存：entry.json 字段齐全', meta.id === E1.id && meta.title === E1.title && meta.body === E1.body &&
      meta.y === 2026 && meta.m === 11 && meta.d === 24);
    check('保存：图片按 01/02 编号并记下宽高', Array.isArray(meta.imgs) &&
      meta.imgs.map(i => i.file).join(',') === '01.jpg,02.png' && meta.imgs[0].w === 3024 && meta.imgs[0].h === 4032,
      (meta.imgs || []).map(i => i.file).join(','));
    check('保存：原图按原始字节落盘（未重编码）',
      fs.existsSync(path.join(dirA, '01.jpg')) && sha(fs.readFileSync(path.join(dirA, '01.jpg'))) === sha(photoA) &&
      sha(fs.readFileSync(path.join(dirA, '02.png'))) === sha(photoB), sha(photoA) + '/' + sha(photoB));
    const r2 = await postJSON('/api/save', { entry: Object.assign({}, E1, { title: '窗台上的橘子（改）', body: '傍晚' }), photos: [] });
    check('保存：同 id 重存 = 更新，不堆图', r2.code === 200 &&
      fs.readdirSync(dirA).sort().join(',') === '01.jpg,02.png,entry.json' &&
      JSON.parse(fs.readFileSync(entryFile, 'utf8')).title === '窗台上的橘子（改）', fs.readdirSync(dirA).sort().join(','));
    const r3 = await postJSON('/api/save', { entry: E2, photos: [] });
    check('保存：跨月落到自己的目录', r3.code === 200 && fs.existsSync(path.join(tmp, '2025', '12', '01', E2.id, 'entry.json')));
    const bad1 = await postJSON('/api/save', { entry: { id: 'x' }, photos: [] });
    check('保存：缺日期 → 400，不落盘', bad1.code === 400 && !fs.existsSync(path.join(tmp, 'undefined')), bad1.code + '');
    const bad2 = await req('POST', '/api/save', '{坏 json');
    check('保存：坏 JSON → 400，服务不崩', bad2.code === 400, bad2.code + '');
    const bad3 = await postJSON('/api/save', { entry: { id: 'u-bad-photo', y: 2026, m: 11, d: 24 }, photos: [{ dataUrl: 'http://x/y.jpg' }] });
    const badDir = path.join(tmp, '2026', '11', '24', 'u-bad-photo');
    check('保存：坏图跳过，条目照样存下', bad3.code === 200 && fs.readdirSync(badDir).join(',') === 'entry.json');
    fs.rmSync(badDir, { recursive: true, force: true });

    /* ---------- 2. 列表 ---------- */
    const l1 = (await req('GET', '/api/list')).json;
    check('列表：扫到磁盘上的两条', l1 && l1.ok === true &&
      l1.entries.map(e => e.id).sort().join(',') === [E2.id, E1.id].sort().join(','), (l1.entries || []).map(e => e.id).join(','));
    const a = (l1.entries || []).find(e => e.id === E1.id) || {};
    check('列表：文本字段原样读回', a.title === '窗台上的橘子（改）' && a.body === '傍晚' && a.y === 2026 && a.m === 11 && a.d === 24);
    check('列表：每条带上图的尺寸与可取地址', Array.isArray(a.photos) && a.photos.length === 2 &&
      /^\/api\/media\//.test(a.photos[0].url || '') && a.photos[0].w === 3024 && a.photos[1].mime === 'image/png',
      a.photos && a.photos[0] && a.photos[0].url);
    const ping2 = (await req('GET', '/api/ping')).json;
    check('列表：/api/ping 计数与列表一致', ping2 && ping2.count === l1.entries.length, String(ping2 && ping2.count));
    await new Promise(r => s1.srv.close(r));
    await new Promise(r => setTimeout(r, 50)); // 等监听真正释放

    /* “重启”：新开一个服务实例，只看盘上的数据能不能重新读回来 */
    const s2 = await boot();
    const l2 = (await s2.req('GET', '/api/list')).json;
    check('列表：重启服务后仍读回同样的两条（数据在盘上）', l2 && l2.ok === true && l2.entries.length === 2 &&
      l2.entries.some(e => e.id === E1.id));
    await new Promise(r => s2.srv.close(r));
    await new Promise(r => setTimeout(r, 50));

    /* ---------- 3. 取图 / 删除（第三个实例） ---------- */
    const s3 = await boot();
    const rq = s3.req;
    const hit = l2.entries.find(e => e.id === E1.id);
    const urlA = hit.photos[0].url, urlB = hit.photos[1].url;
    const imgA = await rq('GET', urlA);
    check('取图：/api/media/… → 200 + image/jpeg', imgA.code === 200 && imgA.type === 'image/jpeg', imgA.code + ' ' + imgA.type);
    check('取图：字节与原图完全一致（不重编码、不截断）', imgA.body.length === photoA.length && sha(imgA.body) === sha(photoA),
      imgA.body.length + 'B ' + sha(imgA.body));
    const imgB = await rq('GET', urlB);
    check('取图：png 按 png 回（扩展名→MIME 正确）', imgB.code === 200 && imgB.type === 'image/png' && sha(imgB.body) === sha(photoB), imgB.type);
    const miss = await rq('GET', '/api/media/2026/11/24/u20261124-e2e-a/99.jpg');
    check('取图：不存在的图 → 404', miss.code === 404, miss.code + '');
    const trav = await rq('GET', '/api/media/..%2f..%2fREADME.md');
    check('取图：../ 想越出 data 目录 → 403', trav.code === 403, trav.code + '');

    const d1 = await rq('POST', '/api/delete', JSON.stringify({ id: E1.id }), { 'Content-Type': 'application/json' });
    check('删除：POST /api/delete → ok', d1.code === 200 && d1.json && d1.json.ok === true, d1.body.toString('utf8'));
    check('删除：文件夹连同原图一起没了', !fs.existsSync(dirA));
    const l3 = (await rq('GET', '/api/list')).json;
    check('删除：列表只剩 1 条且是被保留那条', l3.entries.length === 1 && l3.entries[0].id === E2.id, l3.entries.map(e => e.id).join(','));
    check('删除：被删条目的图再取 → 404', (await rq('GET', urlA)).code === 404);
    const d2 = await rq('POST', '/api/delete', JSON.stringify({ id: 'u-not-exist' }), { 'Content-Type': 'application/json' });
    check('删除：不存在的 id → ok:false 不报错', d2.code === 200 && d2.json && d2.json.ok === false, d2.body.toString('utf8'));
    const d3 = await rq('DELETE', '/api/delete', JSON.stringify({ id: E2.id }), { 'Content-Type': 'application/json' });
    check('删除：DELETE 方法也认，删空后列表 0 条', d3.code === 200 && d3.json.ok === true &&
      (await rq('GET', '/api/list')).json.entries.length === 0);
    await new Promise(r => s3.srv.close(r));
  } catch (e) {
    fails.push('测试自身异常 · ' + ((e && e.stack) || e));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true }); // 临时目录不留垃圾
  }

  console.log('\n通过 ' + oks.length + ' 项：');
  oks.forEach(s => console.log('  \u2713 ' + s));
  if (fails.length) {
    console.log('\n失败 ' + fails.length + ' 项：');
    fails.forEach(s => console.log('  \u2717 ' + s));
    process.exit(1);
  }
  console.log('\n全部通过。临时数据目录已清理。');
})();
