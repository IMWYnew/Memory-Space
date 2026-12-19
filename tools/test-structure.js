'use strict';
/* 结构守卫：模块化之后最容易坏的东西，用静态检查一口气盯住——
   1) prototype/src/ 里只有 NN-中文名.js，编号从 01 起连续、不重号
   2) index.html 的 <script> 顺序 == 目录里的文件名顺序（浏览器按这个顺序加载）
   3) 每个模块都有开头 4 行 banner（说明职责与依赖），单文件不超过 300 行
   4) 每个模块的花括号/圆括号/方括号都闭合（切分切歪了会立刻露出来）
   5) 不要再出现单片 prototype/app.js（拆分后它必须不存在）
   用法：node tools/test-structure.js
*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'prototype', 'src');
const PAGE = path.join(ROOT, 'prototype');
const NAME_RE = /^\d\d-[a-z0-9-]+\.js$/;
const MAX_LINES = 420;   // 约 4k token 上限：再大，单次「只读相关模块」就省不下东西了

let pass = 0;
const fails = [];
function check(name, cond, info) {
  if (cond) { pass++; console.log('  ✓ ' + name + (info ? ' · ' + info : '')); }
  else { fails.push(name); console.log('  ✗ ' + name + (info ? ' · ' + info : '')); }
}

/* ---------- 1. 文件清单 ---------- */
const files = fs.readdirSync(SRC).filter(f => fs.statSync(path.join(SRC, f)).isFile()).sort();
const bad = files.filter(f => !NAME_RE.test(f));
check('结构：src 下只有 NN-name.js 形式的模块', bad.length === 0, bad.join(',') || files.length + ' 个');

const nums = files.map(f => parseInt(f.slice(0, 2), 10));
const want = files.map((_, i) => i + 1);
check('结构：编号从 01 起连续无断号', nums.join(',') === want.join(','),
  files.length ? '01…' + files[files.length - 1].slice(0, 2) : '空');

check('结构：模块数量在合理范围（10~60）', files.length >= 10 && files.length <= 60, String(files.length));

/* ---------- 2. index.html 的 script 顺序 ---------- */
const html = fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8');
const listed = [];
const re = /<script\s+src="([^"]+)"\s*>\s*<\/script>/g;
let m;
while ((m = re.exec(html))) listed.push(m[1]);
const relListed = listed.filter(s => s.indexOf('src/') === 0).map(s => s.slice(4));
check('结构：index.html 用 <script src="src/NN-*.js"> 逐个引入（不是打包成一份）',
  relListed.length === files.length, relListed.length + ' / ' + files.length);
check('结构：index.html 的加载顺序与目录顺序一致', relListed.join(',') === files.join(','),
  relListed.length === files.length ? '' : '数量不符');
check('结构：页面不再引用单片 app.js', listed.indexOf('src/app.js') < 0 && listed.indexOf('app.js') < 0,
  listed.length + ' 个 script');

/* ---------- 3. 每个模块的 banner 与行数 ---------- */
let noBanner = [];
let tooLong = [];
for (const f of files) {
  const text = fs.readFileSync(path.join(SRC, f), 'utf8');
  const lines = text.split('\n');
  const head = lines.slice(0, 5).join('\n');
  const okBanner = lines[0].indexOf('/* == ' + f + ' == ') === 0 &&
    lines[1].indexOf('   职责：') === 0 &&
    lines[2].indexOf('   依赖：') === 0 &&
    lines[3].replace(/[=\s*\/]/g, '') === '';
  if (!okBanner) noBanner.push(f);
  if (lines.length > MAX_LINES) tooLong.push(f + '(' + lines.length + ')');
  if (!head) noBanner.push(f);
}
check('结构：每个模块开头都有 4 行 banner（职责 / 依赖）', noBanner.length === 0, noBanner.join(',') || '');
check('结构：单文件不超过 ' + MAX_LINES + ' 行', tooLong.length === 0, tooLong.join(',') || '');

/* ---------- 4. 括号闭合（跳过字符串/模板/注释/正则） ---------- */
function balance(src) {
  const stack = [];
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const closers = { ')': '(', ']': '[', '}': '{' };
  let i = 0, line = 1, lineStart = 0;
  let prevSignificant = '';
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '\n') { line++; lineStart = i + 1; i++; continue; }
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') { line++; lineStart = i + 1; } i++; } i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        if (src[i] === '\n') { line++; lineStart = i + 1; }
        i++;
      }
      prevSignificant = 'a';
      continue;
    }
    if (c === '/' && (prevSignificant === '' || '(,=:[!&|?{};+-*%<>~^'.indexOf(prevSignificant) >= 0 || prevSignificant === 'return')) {
      // 正则字面量：粗略扫到未转义的 /
      i++;
      let cls = false;
      while (i < n) {
        const ch = src[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '[') cls = true;
        else if (ch === ']') cls = false;
        else if (ch === '/' && !cls) { i++; break; }
        else if (ch === '\n') break;
        i++;
      }
      prevSignificant = 'a';
      continue;
    }
    if (pairs[c]) { stack.push({ c: c, line: line }); prevSignificant = c; i++; continue; }
    if (closers[c]) {
      const top = stack.pop();
      if (!top || top.c !== closers[c]) {
        return { ok: false, why: '第 ' + line + ' 行多出 ' + c + (top ? '（未闭合的 ' + top.c + ' 在第 ' + top.line + ' 行）' : '') };
      }
      prevSignificant = c; i++; continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    prevSignificant = c;
    i++;
  }
  if (stack.length) return { ok: false, why: '第 ' + stack[stack.length - 1].line + ' 行的 ' + stack[stack.length - 1].c + ' 没闭合' };
  return { ok: true };
}

let unbal = [];
for (const f of files) {
  const r = balance(fs.readFileSync(path.join(SRC, f), 'utf8'));
  if (!r.ok) unbal.push(f + ': ' + r.why);
}
check('结构：' + files.length + ' 个模块括号都闭合', unbal.length === 0, unbal.join(' | ') || '');

/* ---------- 5. 不再有单片 app.js ---------- */
check('结构：prototype/app.js 已不存在（拆分完成）', !fs.existsSync(path.join(PAGE, 'app.js')));
check('结构：prototype/style.css 仍在', fs.existsSync(path.join(PAGE, 'style.css')));

/* ---------- 6. 顶栏按钮的 CSS 与文案 ---------- */
/* 顶栏整条是 pointer-events:none：里面任何一个可点的按钮都必须自己声明
   pointer-events:auto，否则点击直接穿到 canvas —— 多选按钮就踩过（点了没反应，只能按 X） */
{
  const css = fs.readFileSync(path.join(PAGE, 'style.css'), 'utf8');
  const topbar = css.slice(css.indexOf('#topbar'), css.indexOf('.brand'));
  check('结构：顶栏整条是 pointer-events:none（子元素要自己打开）',
    /pointer-events\s*:\s*none/.test(topbar), topbar.slice(0, 40).replace(/\s+/g, ' '));
  /* 顶栏允许紧凑排布：不能再用 space-between 把每个控件摊到整条上（用户反馈太散），
     靠 #spacewrap 的 margin-left:auto 把「品牌之外的一簇」整体推到右边 */
  const topbarPlain = topbar.replace(/\/\*[\s\S]*?\*\//g, '');
  check('结构：顶栏不是 space-between（控件靠右挤成一簇）',
    /justify-content\s*:\s*flex-start/.test(topbarPlain) && !/space-between/.test(topbarPlain),
    topbarPlain.slice(0, 60).replace(/\s+/g, ' '));
  check('结构：#scene-switch 用 margin-right:auto 把右侧那簇整体靠右（品牌那簇留在最左）',
  /#scene-switch\{[^}]*margin-right\s*:\s*auto/.test(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  && !/#spacewrap\{[^}]*margin-left\s*:\s*auto/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')));

  /* 「☰ 更多」要挨着连线按钮（用户明确要求），并且在统计 / 版本号之前 */
  const iLink = html.indexOf('id="linkbtn"'), iMore = html.indexOf('id="morewrap"');
  check('结构：#morewrap 排在 #linkbtn 之后（「更多」挨着连线模式）',
    iLink > 0 && iMore > iLink && (html.indexOf('id="stats"') < 0 || iMore < html.indexOf('id="stats"')));

  check('结构：快捷键汇总面板在页面里（#keyhelp / #keyhelp-body / #keyhelpbtn）',
    /id="keyhelp"/.test(html) && /id="keyhelp-body"/.test(html) && /id="keyhelpbtn"/.test(html));

  /* display:flex 会盖掉 hidden 属性，必须显式补一条 [hidden]{display:none} */
  /* 两个参数面板都必须是 body 下的兄弟：任何一个嵌进另一个，
   父面板 display:none 一关，子面板点开也看不见 —— 现象就是"按钮点了没反应" */
(function panesSibling() {
  const html = fs.readFileSync(path.join(ROOT, 'prototype/index.html'), 'utf8');
  function blockEnd(startTag) {
    const i = html.indexOf(startTag);
    if (i < 0) return -1;
    let depth = 0, p = i;
    while (p < html.length) {
      const o = html.indexOf('<div', p), c = html.indexOf('</div>', p);
      if (c < 0) return -1;
      if (o >= 0 && o < c) { depth++; p = o + 4; } else { depth--; p = c + 6; if (depth === 0) return p; }
    }
    return -1;
  }
  const dEnd = blockEnd('<div id="dpane"');
  const sStart = html.indexOf('<div id="spane"');
  check('结构：#spane 是 #dpane 的兄弟（不在它里面）', dEnd > 0 && sStart > dEnd,
    'dpane 结束于 ' + dEnd + ' / spane 起于 ' + sStart);
  const sEnd = blockEnd('<div id="spane"');
  check('结构：#spane 自己也正常闭合（在 #replay 之前）', sEnd > 0 && html.indexOf('<div id="replay"') > sEnd);
})();

check('结构：#keyhelp 的 hidden 真能隐藏（display:flex 会盖掉 hidden）',
    /#keyhelp\[hidden\]\s*\{\s*display\s*:\s*none/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')));

  const needAuto = ['newbtn', 'importbtn', 'multibtn', 'trashbtn', 'linkbtn', 'graphbtn', 'todaybtn', 'morebtn', 'moremenu'];
  /* 规则头可能是一串选择器（`#multibtn, #trashbtn {`），所以先拆成一条条规则、
     再按选择器整体匹配：写死 `#id\\s*{` 会在选择器列表里失配，误报成"没写 auto" */
  /* 注释也要先剥掉：CSS 注释会被 [^{}]+ 吸进选择器文本里，害得匹配不上 */
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let rm;
  while ((rm = ruleRe.exec(plain))) rules.push({ sel: rm[1], body: rm[2] });
  const noAuto = needAuto.filter(id => {
    const hit = rules.filter(r => r.sel.split(',').some(x => x.trim() === '#' + id));
    if (!hit.length) return true;
    return !hit.some(r => /pointer-events\s*:\s*auto/.test(r.body));
  });
  check('结构：顶栏的可点按钮都显式写了 pointer-events:auto',
    noAuto.length === 0, noAuto.join(',') || 'newbtn/importbtn/multibtn/trashbtn');
  const page = fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8');
  check('结构：「取消选中」不叫「清空」（避免读成删除）',
    /<button id="mb-none"[^>]*>取消选中<\/button>/.test(page));
}
check('结构：index.html 里 <script> 数量等于模块数（没有漏引用的孤儿模块）',
  listed.filter(s => s.indexOf('src/') === 0).length === files.length, String(listed.length));

const idxV = fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8');
check('结构：文件选择器收视频（accept 里有 video/*）',
  /<input id="quick-file"[^>]*accept="image\/\*,video\/\*"/.test(idxV));
check('结构：视频模块排在启动模块之前（先有 pushVideo 才轮到 boot）',
  idxV.indexOf('src/23-video.js') > -1
  && idxV.indexOf('src/23-video.js') < idxV.indexOf('src/24-vplay.js')
  && idxV.indexOf('src/24-vplay.js') < idxV.indexOf('src/25-boot.js'));
/* P4：视频原片落 data/ 了 —— 导入时必须先 vidUpload 再 diskPush，
   而且原片绝不能走 base64 塞进 /api/save 的 JSON（200MB 的片子会当场卡死） */
const importSrc = fs.readFileSync(path.join(PAGE, 'src/20-import.js'), 'utf8');
check('结构：视频导入先 vidUpload 再 diskPush，原片不走 base64 JSON',
  /await vidUpload\(rec\)/.test(importSrc)
  && /vrecs[\s\S]{0,600}?diskPush\(rec\)/.test(importSrc)
  && !/videos[\s\S]{0,120}?dataUrl/.test(importSrc));
check('结构：编辑视频卡时 saveDraft 沿用草稿里的 videos（表单里没有视频，不沿用就会被洗掉）',
  /const keepVids = Array\.isArray\(draft\.videos\)[\s\S]{0,120}?rec\.videos = keepVids/
    .test(fs.readFileSync(path.join(PAGE, 'src/17-editor.js'), 'utf8'))
  && /videos: \(en\.videos \|\| \[\]\)\.slice\(\)/
    .test(fs.readFileSync(path.join(PAGE, 'src/17-editor.js'), 'utf8')));
check('结构：#vp-relong 开关在面板里，且默认关（relong: false）',
  /id="vp-relong"/.test(fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8'))
  && /relong:\s*false/.test(fs.readFileSync(path.join(PAGE, 'src/24-vplay.js'), 'utf8')));

/* ---------- 视频：类型 / 角标 / 拖放路由（用户 2026-11-29 报的三处） ---------- */
const srcCore = fs.readFileSync(path.join(PAGE, 'src/01-core.js'), 'utf8');
const srcCards = fs.readFileSync(path.join(PAGE, 'src/11-cards.js'), 'utf8');
const srcBoot = fs.readFileSync(path.join(PAGE, 'src/25-boot.js'), 'utf8');
check('结构：TYPE 里有 video 分类（详情/卡片才不会把它写成「图片」）',
  /video:\s*\{\s*label:\s*'视频'/.test(srcCore));
check('结构：视频角标在很小的卡上也画（阈值 ≤ 24px，不再是 56）',
  /if \(vid && w > (\d|1\d|2[0-4])\)/.test(srcCards));
check('结构：拖进窗口的视频走 quickImport（不走只认图片的 addImages）',
  /isVideoFile\(f\)[\s\S]{0,400}?quickImport\(vids/.test(srcBoot)
  && !/addImages\(files\)/.test(srcBoot));

/* ---------- P3：动态卡片（视窗里的视频封面自己播） ---------- */
const p3Vp = fs.readFileSync(path.join(PAGE, 'src/24-vplay.js'), 'utf8');
const p3Html = fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8');
const p3Cards = fs.readFileSync(path.join(PAGE, 'src/11-cards.js'), 'utf8');
const p3Boot = fs.readFileSync(path.join(PAGE, 'src/25-boot.js'), 'utf8');
check('结构：动态卡片面板五项都在（开关 / 同时播放 2–64 / 只在近处 / 循环阈值 / 长片播前）',
  /id="vp-on"/.test(p3Html) && /id="vp-near"/.test(p3Html)
  && /<input id="vp-max" type="range" min="2" max="64"/.test(p3Html)
  && /id="vp-loop"/.test(p3Html) && /id="vp-hold"/.test(p3Html));
check('结构：设置键是 mem.dynCards，元素池硬顶 24 个 video 元素',
  /VPLAY_KEY = 'mem\.dynCards'/.test(p3Vp) && /VPLAY_POOL_CAP = 24/.test(p3Vp));
check('结构：卡片先问动态卡片要当前帧，没有再画海报帧',
  /vplayFrameOf\(en\)/.test(p3Cards) && /vplayCover\(ctx, vframe/.test(p3Cards));
check('结构：命中项带上 z 与面积（挑"该播谁"就靠这两样）',
  /z: p\.z, area: w \* h/.test(p3Cards));
check('结构：主循环每帧喂节拍与掉帧监测（draw 之后，hits 才是这一帧的）',
  /const frameStart = performance\.now\(\);[\s\S]*const updateMs = drawStart - frameStart;[\s\S]*const drawMs = drawEnd - drawStart;[\s\S]*vplayTick\(now\);[\s\S]*const frameMs = performance\.now\(\) - frameStart;[\s\S]*diagFrame\(now, updateMs, drawMs, frameMs\);/.test(p3Boot));

/* ---------- P2：放大视图里真播放 + 倍速（播放器在 23-video.js 的 vidView*） ---------- */
const p2Html = fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8');
check('结构：查看模式里有 <video id="v-video"> 和倍速条 #v-rate',
  /<video id="v-video"/.test(p2Html) && /<div id="v-rate"/.test(p2Html));
const p2Css = fs.readFileSync(path.join(PAGE, 'style.css'), 'utf8');
check('结构：视频壳与倍速条的样式都在（一个在画面层、一个贴底）',
  /#v-vwrap\s*\{/.test(p2Css) && /#v-video\s*\{/.test(p2Css) && /#v-rate\s*\{/.test(p2Css));
const p2Vid = fs.readFileSync(path.join(PAGE, 'src/23-video.js'), 'utf8');
check('结构：六档倍速只写一遍（VID_RATES 是唯一来源，胶囊和 [ ] 都从它来）',
  /VID_RATES\s*=\s*\[0\.5,\s*0\.75,\s*1,\s*1\.5,\s*2,\s*2\.5\]/.test(p2Vid));

check('结构：视频装进壳里，transform 只打在壳上（直接写 <video> 上在硬件叠加层下不跟手）',
  /vidView\.box/.test(p2Vid) && /id = 'v-vwrap'/.test(p2Vid)
  && /\$\('v-vwrap'\)/.test(fs.readFileSync(path.join(PAGE, 'src/15-hud.js'), 'utf8')));
const p2Input = fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8');
check('结构：看视频时按空格是播放/暂停（不是翻页）',
  /viewer\.en\.video[\s\S]{0,120}?vidViewToggle\(\)/.test(p2Input));

/* ---------- 多层记忆空间：胶囊 / 下拉 / 遮罩 / 顺序 / 备份带空间 ---------- */
const htmlSpace = fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8');
const cssSpace = fs.readFileSync(path.join(PAGE, 'style.css'), 'utf8');
check('空间：顶栏有胶囊与下拉（#spacebtn / #spacemenu / #space-list）',
  /id="spacebtn"/.test(htmlSpace) && /id="spacemenu"/.test(htmlSpace) && /id="space-list"/.test(htmlSpace));
check('空间：切空间不再盖遮罩，走和开屏一样的读回进度（#spaceveil 必须没有残骸）',
  !/spaceveil/.test(htmlSpace) && !/spaceveil/.test(cssSpace)
  && /await bootStore\(\)/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8'))
  && !/spaceSaving/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8')));
check('常驻：下拉里给每个空间画了开关（spaceMenuRender 调 spacePinBtn）',
  /spacePinBtn\(sp\)/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8'))
  && /function spacePinBtn/.test(fs.readFileSync(path.join(PAGE, 'src/27-resident.js'), 'utf8')));
check('常驻：打包快照时绝不能 revoke（revoke 了装回来就是一片灰）',
  (() => {
    const rv = fs.readFileSync(path.join(PAGE, 'src/27-resident.js'), 'utf8');
    const body = rv.slice(rv.indexOf('function spaceCacheSave'), rv.indexOf('function spaceCacheRestore'));
    return /spaceResident\.set\(/.test(body) && !/revokeObjectURL/.test(body);
  })());
check('常驻：切空间走 resident 分支，且 27 -> 28-diag -> … -> 50-galaxy -> 51-orbitdraw 是末尾',
  /spaceResidentLeaving\(leaving\)/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8'))
  && /spaceCacheRestore\(want\)/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8'))
  && htmlSpace.indexOf('src/27-resident.js') > htmlSpace.indexOf('src/26-space.js')
  && /src\/27-resident\.js"><\/script>\s*<script src="src\/28-diag\.js">/.test(htmlSpace)
  && /src\/28-diag\.js"><\/script>\s*<script src="src\/29-trash\.js">/.test(htmlSpace)
  && /src\/29-trash\.js"><\/script>\s*<script src="src\/30-search\.js">/.test(htmlSpace)
  && /src\/30-search\.js"><\/script>\s*<script src="src\/31-roam\.js">/.test(htmlSpace)
  && /src\/31-roam\.js"><\/script>\s*<script src="src\/32-dropdir\.js">/.test(htmlSpace)
  && /src\/32-dropdir\.js"><\/script>\s*<script src="src\/33-audio\.js">/.test(htmlSpace)
  && /src\/33-audio\.js"><\/script>\s*<script src="src\/34-migrate\.js">/.test(htmlSpace)
  && /src\/34-migrate\.js"><\/script>\s*<script src="src\/35-audioui\.js">/.test(htmlSpace)
  && /src\/35-audioui\.js"><\/script>\s*<script src="src\/36-cardmarks\.js">/.test(htmlSpace)
  && /src\/36-cardmarks\.js"><\/script>\s*<script src="src\/37-brainlink\.js">/.test(htmlSpace)
  && /src\/37-brainlink\.js"><\/script>\s*<script src="src\/38-md\.js">/.test(htmlSpace)
  && /src\/38-md\.js"><\/script>\s*<script src="src\/39-graph\.js">/.test(htmlSpace)
  && /src\/39-graph\.js"><\/script>\s*<script src="src\/40-today\.js">/.test(htmlSpace)
  && /src\/40-today\.js"><\/script>\s*<script src="src\/41-heat\.js">/.test(htmlSpace)
  && /src\/41-heat\.js"><\/script>\s*<script src="src\/42-topmenu\.js">/.test(htmlSpace)
  && /src\/42-topmenu\.js"><\/script>\s*<script src="src\/43-cardsprite\.js">/.test(htmlSpace)
  && /src\/43-cardsprite\.js"><\/script>\s*<script src="src\/44-perfbench\.js">/.test(htmlSpace)
  && /src\/44-perfbench\.js"><\/script>\s*<script src="src\/45-audit\.js">/.test(htmlSpace)
  && /src\/45-audit\.js"><\/script>\s*<script src="src\/46-geoaxis\.js">/.test(htmlSpace)
  && /src\/46-geoaxis\.js"><\/script>\s*<script src="src\/47-themerail\.js">/.test(htmlSpace)
  && /src\/47-themerail\.js"><\/script>\s*<script src="src\/48-sphere\.js">/.test(htmlSpace)
  && /src\/48-sphere\.js"><\/script>\s*<script src="src\/49-orbit\.js">/.test(htmlSpace)
  && /src\/49-orbit\.js"><\/script>\s*<script src="src\/50-galaxy\.js">/.test(htmlSpace)
  && /src\/50-galaxy\.js"><\/script>\s*<script src="src\/51-orbitdraw\.js">/.test(htmlSpace)
  && /src\/51-orbitdraw\.js"><\/script>\s*<\/body>/.test(htmlSpace)   // 51 是最后一个：再往后只能是 body 结束
  // 回收站：顶栏按钮 + 面板 + Shift+Delete 热键；删除只打标记，不再真删
  && /id="trashbtn"/.test(htmlSpace) && /id="trash"/.test(htmlSpace)
  && /id="trash-list"/.test(htmlSpace)
  && /记忆回收站/.test(htmlSpace) && /彻底遗忘/.test(htmlSpace)
  && /Shift\+Delete/.test(fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8'))
  && /function trashMark/.test(fs.readFileSync(path.join(PAGE, 'src/02-store.js'), 'utf8'))
  && /trashMark\(/.test(fs.readFileSync(path.join(PAGE, 'src/17-editor.js'), 'utf8'))
  && !/storeDelEntry\(/.test(fs.readFileSync(path.join(PAGE, 'src/17-editor.js'), 'utf8')));
check('空间：26-space.js 排在 25-boot.js 之后（顺序即依赖，测试按这个顺序执行）',
  idxV.indexOf('src/25-boot.js') > -1 && idxV.indexOf('src/25-boot.js') < idxV.indexOf('src/26-space.js'));

check('行星轨道：按钮 + 分派 + 滚轮 + 换年四处都接上了',
  /data-scene="orbit"/.test(htmlSpace)
  && /orbit: 1/.test(fs.readFileSync(path.join(PAGE, 'src/14-nav.js'), 'utf8'))
  && /drawOrbitScene/.test(fs.readFileSync(path.join(PAGE, 'src/12-depth.js'), 'utf8'))
  && /orbitWheel/.test(fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8'))
  && /orbitFocusYear/.test(fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8'))
  && /orbitFocusMonth/.test(fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8'))
  /* 49 在 25 之后加载：__mem 里必须延迟取值，直接写函数名就是 TDZ */
  && /orbitPlan: f => orbitPlan\(f\)/.test(fs.readFileSync(path.join(PAGE, 'src/25-boot.js'), 'utf8')));
check('空间：顶栏是 pointer-events:none，胶囊必须自己打开点击',
  /#spacewrap\{[\s\S]{0,200}?pointer-events:auto/.test(cssSpace)
  || /#spacebtn\{[\s\S]{0,400}?pointer-events:auto/.test(cssSpace));
check('空间：main 不许删（spaceDrop 里写死）',
  /id === 'main'[\s\S]{0,160}?不能删/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8')));
check('空间：备份包记下所属空间（导回时才知道从哪来）',
  /space:\s*spaceActiveId,\s*spaceName:\s*spaceActiveName\(\)/.test(
    fs.readFileSync(path.join(PAGE, 'src/20-import.js'), 'utf8')));
check('空间：切空间要清 blob URL（几百兆视频不清就一直是几百兆）',
  /revokeObjectURL/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8'))
  && /urlCache\.clear\(\)/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8')));

/* ---------- 连线入口（顶栏按钮 / L 键 / 详情 chip / 光丝） ---------- */
const hudSrc = fs.readFileSync(path.join(PAGE, 'src/15-hud.js'), 'utf8');
const blSrc = fs.readFileSync(path.join(PAGE, 'src/37-brainlink.js'), 'utf8');
const inSrc = fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8');
check('连线：顶栏有 #linkbtn，且它自己打开了 pointer-events',
  /id="linkbtn"/.test(htmlSpace) && /#linkbtn[\s\S]{0,120}?pointer-events:\s*auto/.test(cssSpace));
check('连线：L 键进模式、Esc 退模式',
  /e\.key === 'l' \|\| e\.key === 'L'/.test(inSrc) && /brainLinkToggleMode\(\)/.test(inSrc)
  && /brainLinkCancel\(\)/.test(inSrc));
check('连线：详情 chip 真的会亮（.d-links 默认 display:none，只写 hidden 是看不见的）',
  /function brainLinkPaint/.test(blSrc) && /box\.classList\.add\('on'\)/.test(blSrc));
check('连线：纵深里画光丝、详情正文走 Markdown',
  /drawBrainLinks\(node\)/.test(fs.readFileSync(path.join(PAGE, 'src/12-depth.js'), 'utf8'))
  && /mdLite/.test(hudSrc));

/* ---------- 性能基准（perf.html + 44-perfbench） ---------- */
const benchSrc = fs.readFileSync(path.join(PAGE, 'src/44-perfbench.js'), 'utf8');
const guardSrc = fs.readFileSync(path.join(PAGE, 'perf-guard.js'), 'utf8');
const perfHtml = fs.existsSync(path.join(PAGE, 'perf.html')) ? fs.readFileSync(path.join(PAGE, 'perf.html'), 'utf8') : '';
check('基准：perf.html 只是跳板，真的基准跑在同页的 index.html?perf=1（沙箱 iframe 会抛 SecurityError）',
  !/sandbox="allow-scripts"/.test(perfHtml) && /location\.replace\('index\.html\?perf=1'\)/.test(perfHtml));
check('基准：perf-guard.js 在 <head> 里、先于所有模块脚本（先把只读开关打上再跑模块）',
  htmlSpace.indexOf('<script src="perf-guard.js"></script>') > -1
  && htmlSpace.indexOf('<script src="perf-guard.js"></script>') < htmlSpace.indexOf('</head>')
  && htmlSpace.indexOf('<script src="perf-guard.js"></script>') < htmlSpace.indexOf('<script src="src/01-core.js">'));
check('基准：只读开关是 __perfMode，不再伪造 localStorage/indexedDB（伪造会抛 SecurityError 把存储链路带崩）',
  /window\.__perfMode = true/.test(guardSrc)
  && !/fakeStorage|fakeDb|window\.indexedDB = /.test(guardSrc));
check('基准：三条落盘路径真的被 __perfMode 拦住（localStorage / IndexedDB / /api）',
  /if \(window\.__perfMode\) return true/.test(fs.readFileSync(path.join(PAGE, 'src/02-store.js'), 'utf8'))
  && /window\.__perfMode && mode === 'readwrite'/.test(fs.readFileSync(path.join(PAGE, 'src/05-idb.js'), 'utf8'))
  && (fs.readFileSync(path.join(PAGE, 'src/06-disk.js'), 'utf8').match(/if \(window\.__perfMode\) return/g) || []).length >= 3);
check('基准：合成/装载/预热每步都有 try-catch + 面板报错（不许点了没反应）',
  /function fail\(where, error\)/.test(benchSrc) && /fail\('合成负载'/.test(benchSrc) && /fail\('装载世界'/.test(benchSrc));
check('基准：录屏夹具带超时兜底（MediaRecorder 不回调时不至于永远卡住）',
  /Promise\.race\(\[makeVideoFixture\(\), tween\(9000\)/.test(benchSrc));
check('基准：档位下拉的默认值与 CFG 一致（否则面板显示 160px/0 段视频，实际却按 560/15 跑）',
  (benchSrc.match(/opt\([^)]*CFG\.photoW\)/g) || []).length === 2
  && (benchSrc.match(/opt\([^)]*CFG\.videos\)/g) || []).length === 2
  && (benchSrc.match(/opt\([^)]*CFG\.path\)/g) || []).length === 3);
check('基准：44 只在 ?perf=1 时生效，且没有残留的输入监听',
  /perf=1/.test(benchSrc) && !/listenInput/.test(benchSrc) && !/lastInputAt/.test(benchSrc));
check('基准：合成数据只在 loadFixture 里装载（模块加载时不改世界）',
  /function loadFixture\([^)]*\)[\s\S]*?setUserEntries/.test(benchSrc)
  && (benchSrc.match(/setUserEntries/g) || []).length === 1);
check('基准：相机轨迹可选（推近 / 环绕），推近档走 fit → push-in → near → pull-out',
  /function applyCameraPath/.test(benchSrc) && /const PHASE_SEC = 15/.test(benchSrc)
  && /'push-in'/.test(benchSrc) && /'pull-out'/.test(benchSrc) && /M\.cam\.wantDist = dist/.test(benchSrc));
check('基准：报告记卡片的屏上像素宽与分段统计（同一批卡，60px 与 400px 是两件事）',
  /function cardPxNow/.test(benchSrc) && /cardPx: cardPxNow\(\)/.test(benchSrc)
  && /function phaseSummary/.test(benchSrc) && /phaseStats: phaseSummary\(\)/.test(benchSrc));
check('基准：近距档可选（3×/5.5×/10×），推近深度读 CFG.near 而不是写死 0.34',
  /id="pb-near"/.test(benchSrc) && /CFG\.near = \+e\.target\.value/.test(benchSrc)
  && /near = far \* CFG\.near/.test(benchSrc) && !/far \* 0\.34/.test(benchSrc));
check('基准：报告记「糊到画布上的像素量」（Σ卡面积×dpr²，iv 跟它走、draw 不跟）',
  /function rasterMPNow/.test(benchSrc) && /rasterMP: rasterMPNow\(\)/.test(benchSrc)
  && /rasterMPP50: percentile\(pick\('rasterMP'\)/.test(benchSrc));
check('基准：报告含 p50/p95 与三个相位的秒数（基线可比）',
  /percentile\(nums\('drawMs'\), \.95\)/.test(benchSrc) && /steadySeconds/.test(benchSrc));
check('基准：报告记本帧被剔掉的卡数 culled（区分「画了多少」与「该画多少」）',
  /culled: d\.cull \|\| 0/.test(benchSrc) && /culledP50/.test(benchSrc));
check('1.5.0：漂移不再整帧暂停剔除，只有瞬移才暂停（贴脸 24fps 的根因）',
  /moving = dp > 0\.01 \|\| da > 0\.00001 \|\| dd > 0\.0001;/.test(fs.readFileSync(path.join(PAGE, 'src/09-draw.js'), 'utf8'))
  && /dp > 40 \|\| da > 0\.02 \|\| dd > 0\.06/.test(fs.readFileSync(path.join(PAGE, 'src/09-draw.js'), 'utf8')));
check('1.5.3：图片像素预算降到 96MP（380MP 时 500 条相册 114MP，回收永不触发）',
  /const IMG_CACHE_PX = 96e6;/.test(fs.readFileSync(path.join(PAGE, 'src/03-media.js'), 'utf8')));
check('1.5.3：切空间 / 装回常驻快照时把解码像素读数归零（否则 F3 的 px 停在旧值）',
  /imgBlobs = 0/.test(fs.readFileSync(path.join(PAGE, 'src/26-space.js'), 'utf8'))
  && /imgBlobs = 0/.test(fs.readFileSync(path.join(PAGE, 'src/27-resident.js'), 'utf8')));
check('EXIF：entry.json 落盘 / 读回 / 挂到 en 上 / 详情显示 四处都接住',
  /exif: rec\.exif \|\| null,/.test(fs.readFileSync(path.join(PAGE, 'src/02-store.js'), 'utf8'))
  && /exif: rec\.exif \|\| null,/.test(fs.readFileSync(path.join(PAGE, 'src/06-disk.js'), 'utf8'))
  && /exif: \(old && old\.exif\) \|\| e\.exif \|\| null/.test(fs.readFileSync(path.join(PAGE, 'src/06-disk.js'), 'utf8'))
  && /ex\.lat\.toFixed\(5\)/.test(fs.readFileSync(path.join(PAGE, 'src/15-hud.js'), 'utf8')));
check('回放穿越：全文件只允许一处「出发时定死镜头距离」，Tick 里不许再碰 wantDist',
  (fs.readFileSync(path.join(PAGE, 'src/18-replay.js'), 'utf8').match(/cam\.wantDist = depthFitDist/mg) || []).length === 0
  && /replay\.fitDist = depthFitDist\(state\.month\);\r?\n  cam\.wantDist = replay\.fitDist;/.test(fs.readFileSync(path.join(PAGE, 'src/18-replay.js'), 'utf8')));
check('回放倍速：按钮在 HTML 里、点击在 16、按键在 13、档位在 18',
  /id="rp-speed"/.test(fs.readFileSync(path.join(PAGE, 'index.html'), 'utf8'))
  && /rp-speed'\)\.addEventListener/.test(fs.readFileSync(path.join(PAGE, 'src/16-settings.js'), 'utf8'))
  && /replaySpeedCycle\(1\)/.test(fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8'))
  && /const CRUISE_SPEEDS = \[1, 2, 4, 8\];/.test(fs.readFileSync(path.join(PAGE, 'src/18-replay.js'), 'utf8')));
check('数据体检：只读面板 + 顶栏入口 + 服务端 /api/audit 三件齐',
  /<div id="audit" hidden>/.test(htmlSpace) && /id="auditbtn"/.test(htmlSpace)
  && /id="audit-copy"/.test(htmlSpace) && /id="audit-body"/.test(htmlSpace)
  && /p === '\/api\/audit'/.test(fs.readFileSync(path.join(ROOT, 'tools/serve.js'), 'utf8'))
  && /function auditSpace/.test(fs.readFileSync(path.join(ROOT, 'tools/serve.js'), 'utf8'))
  && /async function diskAudit/.test(fs.readFileSync(path.join(PAGE, 'src/06-disk.js'), 'utf8')));
check('数据体检：45-audit 里的函数只被 25 以箭头延迟引用（45 在 25 之后加载，直接写名字会 TDZ）',
  /auditOpen: \(\) => auditOpen\(\)/.test(fs.readFileSync(path.join(PAGE, 'src/25-boot.js'), 'utf8')));
check('exif：服务端 writeEntry 必须接住客户端带的 exif（早先丢掉了，刷新后器材与坐标全空）',
  /exif: cleanExif\(rec\.exif\)/.test(fs.readFileSync(path.join(ROOT, 'tools/serve.js'), 'utf8'))
  && /exif: meta\.exif \|\| null,/.test(fs.readFileSync(path.join(ROOT, 'tools/serve.js'), 'utf8')));
const idbSrc = fs.readFileSync(path.join(PAGE, 'src/05-idb.js'), 'utf8');
const impSrc = fs.readFileSync(path.join(PAGE, 'src/20-import.js'), 'utf8');
check('1.7.1：库版本仍是 2、hash 空表仍在（降版本会让已升级的相册 VersionError 打不开）',
  /const DB_VER = 2;/.test(idbSrc) && /createObjectStore\('hash'/.test(idbSrc));
check('1.7.1：存照片只剩 storePhoto 一个入口，去重那套已摘掉',
  /async function storePhoto/.test(idbSrc) && !/imgDigest|dupFind|dupBind|mediaOnce/.test(idbSrc)
  && !/imgDigest|dupFind|dupTail/.test(impSrc));
check('1.7.1：pushMedia / 备份还原都只走 storePhoto',
  /await storePhoto\(orig/.test(idbSrc) && /await storePhoto\(blob/.test(impSrc));
check('1.7.1：升级被别的标签页挡着时会让路（onversionchange 关连接）',
  /\.onversionchange = /.test(idbSrc));
check('基准：退出时 revoke 视频 blob（不留几百兆内存）',
  /URL\.revokeObjectURL\(videoUrl\)/.test(benchSrc));
check('基准：顶栏「更多」里有入口，且真的会打开 perf.html',
  /id="perfbtn"/.test(htmlSpace)
  && /perfBenchWire/.test(fs.readFileSync(path.join(PAGE, 'src/42-topmenu.js'), 'utf8'))
  && /window\.open\('perf\.html'/.test(fs.readFileSync(path.join(PAGE, 'src/42-topmenu.js'), 'utf8')));

/* ---------- 1.12.3 「空白但 data/ 已连接」这一类故障的守卫 ----------
   症状：卡片一张没有、缩放拖动全无反应、切视图看不出变化，要多刷几次才恢复。
   两个成因各有一条断言盯着：主循环被异常掐死、相机 NaN 之后永久空白。 */
const bootSrc2 = fs.readFileSync(path.join(PAGE, 'src/25-boot.js'), 'utf8');
const camSrc2 = fs.readFileSync(path.join(PAGE, 'src/08-camera.js'), 'utf8');
const inSrc2 = fs.readFileSync(path.join(PAGE, 'src/13-input.js'), 'utf8');
const coreSrc2 = fs.readFileSync(path.join(PAGE, 'src/01-core.js'), 'utf8');
const setSrc2 = fs.readFileSync(path.join(PAGE, 'src/16-settings.js'), 'utf8');

check('1.12.3：主循环里 update/draw 各有 try，且 rAF 重排在 try 之外（一次抛错不能停摆）',
  /try \{ update\(dt\); \} catch \(e\)/.test(bootSrc2)
  && /\} catch \(e\) \{ fail\(e\); \}/.test(bootSrc2)
  && /requestAnimationFrame\(loop\);\s*\/\/ 无论上面发生什么/.test(bootSrc2));
check('1.12.3：相机有 NaN 闸，且 update() 每帧都过一遍',
  /function camSanitize\(\)/.test(camSrc2) && /function camSanitize\(\)/.test(bootSrc2) === false
  && /camSanitize\(\);/.test(inSrc2)
  && /camSanitize\(\);\s*\/\/[^\n]*\n\s*updateBasis\(\);/.test(inSrc2));
check('1.12.3：运行期错误有记录出口（window.onerror / unhandledrejection）',
  /function runErrNote/.test(coreSrc2) && /addEventListener\('unhandledrejection'/.test(coreSrc2)
  && /function runErrText/.test(coreSrc2));
check('1.12.3：F3 角标会显示最近一条运行期错误',
  /'err  ' \+ \(\(typeof runErrText/.test(fs.readFileSync(path.join(PAGE, 'src/28-diag.js'), 'utf8')));
check('1.12.3：空态画面上也能看到运行错误（"空"与"坏了"要能分辨）',
  /运行出错：/.test(fs.readFileSync(path.join(PAGE, 'src/12-depth.js'), 'utf8')));
check('1.12.3：读回版本冲突不再直接丢掉快照（改成错开重读，最多 3 次）',
  /bootTries < 3/.test(setSrc2) && /setTimeout\(\(\) => \{ bootStore\(\); \}, 260\)/.test(setSrc2)
  && !/if \(worldRev !== rev0\) \{ bootNote = ''; return; \}/.test(setSrc2));
check('1.12.3：顶栏「更多」里有「重新读回」，Shift+R 也在快捷键表里',
  /id="reloadbtn"/.test(htmlSpace)
  && /bootReload/.test(fs.readFileSync(path.join(PAGE, 'src/42-topmenu.js'), 'utf8'))
  && /\['Shift', 'R'\]/.test(fs.readFileSync(path.join(PAGE, 'src/42-topmenu.js'), 'utf8')));

/* ---------- 汇总 ---------- */
console.log('');
if (fails.length) {
  console.log('失败 ' + fails.length + ' 项：');
  fails.forEach(f => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('全部通过。' + pass + ' 项');
