# 脑链空间 · 协作约定（给后续会话 / 给协作者）

> 这份文件是硬约束清单。**动手前先读它 + `docs/00-模块索引.md`**，然后只读你真正要改的那 1~2 个模块，
> 不要整文件通读 `prototype/src/*`。这样一次改动通常只需要几百行上下文。

## 一、不能破的四条底线

1. **零依赖、零构建**：只用浏览器原生 API；`tools/*.js` 只用 Node 自带模块。不许引 CDN、npm 包、TS/bundler。
2. **双击就能跑**：`启动.bat` → `tools/serve.js` 静态服务 + `file://` 也要能用。
   因此**禁止 ES module**（`import/export` 在 `file://` 下会被 CORS 拦）。所有代码是**经典 `<script>`**，
   按 `prototype/index.html` 里的顺序加载，共享同一个全局作用域。
3. **数据留在项目内**：记忆写 `data/<年>/<月>/<日>/<id>/`，图片进 IndexedDB。不许写到 C 盘或用户目录。
4. **没有网络请求**：除了本机 `127.0.0.1` 的 `/api/*`，不发任何请求。

## 二、代码结构（51 个模块，顺序即依赖）

```
prototype/src/01-core.js … 51-orbitdraw.js  ← 见 docs/00-模块索引.md 的职责表
prototype/index.html                          ← 51 行 <script src="src/NN-*.js">，顺序必须与文件名排序一致
prototype/style.css
```

**加/删/改名模块时**（`tools/test-structure.js` 会守着，跑不过就是没做全）：

- 文件名必须 `NN-小写-连字符.js`，编号从 `01` 起**连续**；
- 每个文件开头 4 行 banner：`/* == NN-name.js == 标题（原 app.js:起-止）` / `   职责：…` / `   依赖：…` / `   ====…==== */`；
- 单文件 **≤ 420 行**（约 4k token，超过就再切一刀）；
- 在 `index.html` 里按顺序补 `<script src="src/NN-name.js"></script>`；
- 顶层声明就是全局：**新函数要放在所有调用者之前**，避免 `const` 的 TDZ 报错。
- **51 个文件各自是独立编译单元**（浏览器逐个执行 `<script>`，只共享全局）：
  **顶层代码只能调用前面模块里已经定义的东西**，函数声明不会跨文件提升。
  踩过的坑：`01-core.js` 顶层写 `let userEntries = loadUserEntries();`，而 `loadUserEntries` 在
  `02-store.js` —— 真机报 `loadUserEntries is not defined`，随后所有模块报 `userEntries is not defined`，
  整页只读。测试现在**逐个文件执行**（`tools/load-src.js` 的 `runEach`），不要再拼接成一份跑。

**多层记忆空间的三条坑（26-space.js）**：

- **三层必须一起换**：条目键（`spaceEntriesKey`）、IndexedDB 库名（`spaceDbName`）、磁盘根（`serve.js` 的 `spaceRoot`）。
  少换一层就是"切过去了但还看见上一个空间的图"。
- **切空间前必须清 blob URL**：`urlCache` 里全是 `blob:` 地址，不清掉旧空间的视频/原图就一直躺着（几百兆）。
  `spaceUnload()` 负责 revoke + 清 `imgCache/imgNeed/imgNeedZ`，并停掉回放 / 查看模式 / 多选 / 视频池。
- **`25-boot.js` 在 `26-space.js` 之前执行**：`__mem` 里引用空间函数必须写成箭头延迟取值
  （`spaceList: () => spaceList()`），直接写函数名会 `ReferenceError`（踩过）。
- **main 永远不许删**：它压着老数据（`mem.entries.v1` / `memchain` / `data/` 根），`spaceDrop('main')` 直接拒。
- **`bootStore()` 必须重建 world，哪怕读回来是空的**：早先写成「`if (merged.length)` 才 `rebuildUserLayer()`」，
  切到空空间时上一个空间的卡片就留在屏幕上 —— 图片没了（blob 被 revoke），标题、日期还在，视频甚至还能顺着
  磁盘地址 `/api/media/...` 接着播。现在 `userEntries = merged; rebuildUserLayer();` 在判空之前无条件跑。
- **读回是 `await` 出来的，要用版本号守卫**：`02-store.js` 的 `worldRev` 在每次 `rebuildUserLayer()` 里 +1，
  `bootStore()` 开工时记 `rev0`、收工前 `if (worldRev !== rev0) return;`。否则首屏读回还没落地时用户新建/删除
  了一条，那次旧快照回来就把刚做的事抹掉（空库尤其明显：世界直接被清空，测试里表现为「年份不见了」）。
- **视频卡也要能编辑**：表单里没有视频位，`draft.videos` 必须由 `draftFrom(en)` 带出、`renderThumbs()` 要画
  `c-tv` 格子（海报帧 + `▶ 时长` + `×`）、`saveDraft()` 用 `keepVids` 沿用草稿里的 videos，被摘掉的段才真删媒体；
  `normalizeDraft()` 的类型白名单要含 `video`，否则编辑一张视频卡会把它洗成「日记」。

**常驻空间的三条坑（27-resident.js）**：

- **打包时绝不能 revoke**：`spaceCacheSave()` 只做快照，revoke 交给 `spaceCacheDrop()`。revoke 过的 blob 地址
  装回来是一片灰（现象："常驻开关打开后切回来全是空卡片"）。
- **四个缓存都是 `const`**：`05-idb.js` 的 `urlCache`/`urlMissAt`、`03-media.js` 的 `imgCache`/`imgNeed`/`imgNeedZ`
  都是模块级 `const`，装回只能 `clear()` + 重新塞（`imgNeed` 用 `length = 0` 再 push），**不能整体替换引用**——
  别处还握着同一个对象。
- **26 里引用 27 的符号必须用 `typeof` 守卫**：`26-space.js` 在 `27-resident.js` 之前加载，而它的
  `spaceBoot()` 在文件末尾就会画下拉（会走到 `spaceCountOf` → `spaceCachedCount`）。直接写名字会
  `ReferenceError`（`const` 的 TDZ，`typeof` 对**尚未声明**的全局返回 `undefined`，所以守卫要写
  `typeof spaceCachedCount === 'function'`）。同理 `25-boot.js` 的 `__mem` 里引用 27 的常量要写成
  `spaceResidentMax: () => SPACE_RESIDENT_MAX`。

## 三、改文件的两个坑（都踩过）

- **中文文件不要用内联 heredoc/sed 改**：写一个 `tools/_xxx.py`，用
  `io.open(path, encoding='utf-8', newline='')` 读写，每处替换前 `assert s.count(old) == 1`，
  跑完删掉脚本。直接内联会把引号吃掉或写出 BOM。
- **`tools/serve.js` 是 CRLF**：python 补丁里的替换串要写成 `\r\n`，并用 `newline=''` 原样写回。
- **顶栏是 `pointer-events:none`**：`#topbar` 整条不吃事件，里面的按钮（`#newbtn` / `#importbtn` /
  `#multibtn`）必须各自在 CSS 里写 `pointer-events:auto`，否则点击直接穿到 canvas ——「顶栏按钮点了没
  反应、只能用快捷键」就是这个原因。`test-structure.js` 现在会检查这几个按钮（顶栏也不许再写 `space-between`；左右分界靠 `#scene-switch{margin-right:auto}` 把右侧那簇推开，`#spacewrap` **不许**再写 `margin-left:auto`）（`#trashbtn` 是记忆回收站，漏写 auto 就点不开、只能 Shift+Delete）。
- **视频原片是二进制流写进 `data/` 的，不走 `/api/save`**：`/api/save` 只收 `entry.json` 的元数据（含 `videos[]` 的 `mid/file/poster/posterFile`），原始字节走 `POST /api/media-put?y=&m=&d=&id=&mid=&ext=`，落在`data/<年>/<月>/<日>/<id>/media/<mid>.<ext>`。顺序不能反：**先 `vidUpload(rec)` 再 `diskPush(rec)`**，否则 `entry.json` 里会记下磁盘上并不存在的文件。删卡（`deleteEntry` / `multiDoDelete`）删的是整个条目目录，`media/` 一起走，不用单独清。`diskImport` 用 `mergeVideos()` 合并：磁盘有就以磁盘为准（多出 `url`/`posterURL`），磁盘没有的（老数据只存过浏览器）原样保留。
- **别把视频塞进 base64 JSON**：一段 200MB 的片子光编码就能把页面卡死，`/api/save` 的 `readBody` 也卡在 80MB。
- **`/api/media` 必须认 `Range`**：否则 `<video>` 拖不了进度条（整个文件一次性读进来，长片会先黑半天）；越界要回 416 而不是 200。新加媒体类型时记得同时补 `MIME` 表（mp4/m4v/webm/mov/ogv/mkv）。
- **编辑视频卡不能把 `videos` 洗掉**：`saveDraft()` 的 `rec` 是用 `normalizeDraft()` 从表单重建的，表单里没有视频，所以必须从旧条目继承 `rec.videos` / `rec.cover`（否则改个标题，卡片就退回空图，`entry.json` 里的 `videos` 也一起没了）。
- **视频设置是 `mem.dynCards` 六项**：开自动播 / 同时播放 2–64 / 只在近处播 / 循环阈值 / 长片播前 N 秒 / 长片播完自动重播（`relong`，默认关）。`vplayLoopOf(dur)` 是「要不要整段循环」的唯一判断点。
- **`<video>` 的 transform 不跟手**：视频要包在 `<div id="v-vwrap">` 壳里，拖动/缩放/阴影都打在
  壳上（`applyViewer()` 只写 `#v-vwrap`）。直接把 `transform` 写在 `<video>` 上时，Windows 的硬件
  叠加层会把画面留在原地 —— 现象是"拖的是视频底下的黑底，画面自己不动"。另外 `viewerBaseSize()`
  会按 `en.video.w/h` 算画幅，别再套死 4:3（否则 16:9 的片子两侧一大片黑）。
- **查看模式里"点图片外就退出"的判定**（`15-hud.js` 的 pointerdown）：`#v-img` / `#v-video` /
  `.v-cap` 算画面，`#v-rate`（用 `inBox` 往上找，胶囊是 `<b>` 没有 id）、`#v-strip`、几个工具按钮
  都不算"外面"。加新的浮层控件时记得一并放过，否则点它就会把整个查看模式关掉。
- **smoke 的 mock `click()` 只认最后一个沙箱**：`el()` 每种事件只存一个 fn，`reload8()` / 对照沙箱
  跑过后元素上的 click 已经属于那份 state。要验「按钮真的点得动」，用 `spinSandbox()` 起一个自己的
  沙箱、对它的 `__mem` 断言；直接用主沙箱的 `M` 断言会永远是 false。
  `spinSandbox()` 现在把 `window` 上的监听按类型**攒成数组**（以前只存最后一个，键盘断言会打到别的沙箱
  的 handler 上），并从 `__mem.__win` 取出来用；它还给了一份真能存的内存 `localStorage`（倍速这类偏好
  要读回来才验得出）。

## 四、验证方式

```bash
node tools/test-all.js        # 一条命令跑全部 10 套（smoke / smoke-load / test-idb / test-disk / test-e2e / test-geo / test-theme / test-sphere / test-orbit / test-structure）
node tools/test-all.js --quiet  # 只看汇总
```

- **本机沙箱禁用 headless 浏览器**（mojo 管道被拒），所以没有截图回归。画面效果**必须请用户双击
  `启动.bat` 亲眼看**；布局手感改 `07-layout.js` 的 `GEO` / `LAYOUT`，改完务必跑一次 smoke。
- 改纯视觉/布局 → `smoke.js`；改存储/图片 → `test-idb.js`；改服务端或 `data/` → `test-disk.js` + `test-e2e.js`。
- **性能基线（唯一可比的数字来源）**：双击 `prototype/perf.html`（或顶栏「☰ 更多 → ⏱ 性能基准」）→
  选负载档（照片 160/560px · 排布 回廊/堆叠/散落 · 200/500/1000 条 · 0/15 段视频 · 轨迹 推近/环绕 · **近距 3×/5.5×/10×**），预热到图片队列排空、
  自动采 60 秒，产出含 p50/p95 与每秒 `hits`（真的画了多少张）的 JSON。
  **默认档必须贴近真实相册（560px / 回廊 / 500 条 / 推近）**：160px 小图 + 散落会被遮挡剔除掉大半，
  量出来的 6ms 是假基线（1.4.3 踩过；判据是 `hits` 远小于条数、`imagePixels` ≈ 条数 × 160×120）。
  **「推近」档才是关键**：`orbit` 只把整团装进视口，卡宽永远 ~60px；`push` 60 秒走完
  `fit(15s) → push-in(15s) → near(15s) → pull-out(15s)`，贴脸那 15 秒卡宽到几百像素，
  真机 27fps 那一幕只有这一段量得到。看 `phaseStats.near`，别看总表（1.4.4 报 120fps 就是这么来的）。
  **近距档才是决定性的变量**（1.4.7）：`near = far × CFG.near`，默认 `0.1`（约 10 倍，卡宽 ~460px）。
  卡宽 47px 时 500 张只要 1.7MP、120fps；卡宽 460px 时是 160MP、掉到二十几帧 —— 差 90 倍。
  报告里的 `rasterMP`（Σ卡面积×dpr²）就是这把尺子：**`draw` 一直是 6~8ms 不动，变的是 `iv`**，
  看到 `draw` 正常而 `iv` 25~30ms，别再翻 JS，那是 Skia 在栅格化这 160MP。
  **基准跑在同页**（`index.html?perf=1`），`perf.html` 只是个跳板。`perf-guard.js` 只打 `__perfMode`
  并把 `localStorage` 的三个写方法换成 no-op；三条落盘路径（`02-store.js` 的 `saveUserEntries`、
  `05-idb.js` 的 `idbReq` 写事务、`06-disk.js` 的 `diskPush/diskMediaPut/diskDelete`）各自判 `__perfMode` 返回。
  **别再回去套沙箱 iframe**：`sandbox="allow-scripts"` 下 `localStorage`/`indexedDB` 会抛 `SecurityError`，
  用 `window.indexedDB = ...` 硬覆盖在严格模式下又抛（属性只有 getter），01 之前那一步一崩，
  `02-store.js` 顶层的 `loadUserEntries()` 就把整条链路带下去 —— 症状是「点了开始，什么都不生成，视图全空」（1.4.5 踩过）。
  **改渲染路径前后各跑一次**，别凭手感说快了；面板上的 `世界 N 条 / 屏上 M 张卡` 就是「合成数据到底进没进去」的现场读数。
  报告里的 `culled` 与 `hits` 必须对照着看：`hits ≈ 条数` 且 `culled 0` ⇒ **一张都没剔**，那时量的是「全画」的代价（1.5.0 之前 `near` 段就是这样）；`hits` 掉到几十、`culled` 几百 ⇒ 剔除真的在干活。
  **1.5.0 实测（500 条 / 560px / 回廊 / push / 1912×948 / dpr 1）**：`near` 段 `hits` 10、`culled` 491、`draw` 0.6ms、`rasterMP` 1.3、**120fps** —— 一屏 1.8MP 装得下的就是十来张 340px 的卡，剔到 10 张是**正确**而非过火；1.4.7 同样负载是 `hits` 516 / `culled` 0 / 24fps（画了 122~137MP，93% 白画）。残余的 60fps 秒出现在 `hits` 250~440、`rasterMP` 3.0~3.3 且同屏 5~13 段视频在播时，属于视频池与栅格填充率，不再是卡片剔除。

## 五、排障入口（先看这里，再决定读哪个模块）

| 现象 | 先看 |
| --- | --- |
| 卡片没图 / 详情没图 / 刷新后图不显示 | `05-idb.js` 的 `mediaURL`、`02-store.js` 的 `syncEntryImages` |
| 首屏卡住、进度条不动、图片一张张慢慢出 | `06-disk.js` 的 `diskImport`、`04-imgcache.js` 的 `imgPump` |
| 一直卡在「正在把记忆读回来…」 | `16-settings.js` 的 `bootStore`（收尾在 `finally`）、`05-idb.js` 的 `withTimeout`/`bootErr` |
| 离远了移动时被挡住的卡「缺一块」/ 半透明的卡透出后面的卡 | `09-draw.js` 的 `occludeCull` + `08-camera.js` 的 `cardCoverOf`：卡片本体不透明度是 `fogAlpha(z) × (0.94 - clamp((z-300)/2400,0,.35))`（近 0.94 / 远 0.59），**一张半透明的卡挡不住后面的卡**，所以 `occGrid` 从布尔改成 `Float32Array` 累加浓度，叠够 1.0 才算盖住（两张 0.94 或三张 0.6）。这两处的公式必须一起改，否则剔除和画面各说各话。1.5.1 之前是布尔格，远景移动就会缺块 |
| 停稳后一片卡片消失 / 移动时全在、一停就没 | `09-draw.js` 的 `occludeCull`：**覆盖率必须按「格子中心点是否落在卡片自己的旋转矩形内」算**，不能用轴对齐外包盒（AABB）——转 45° 的卡包盒比本体大 41%，细长横卡会被整条当成「已盖住」而整片消失；**镜头漂移中照剔**（1.5.0：`moving` 时阈值收到 0.999/0.996），只有瞬移（聚焦某月/切月份/换空间：`dp>40 \|\| da>0.02 \|\| dd>0.06`）才 `OCC_MOVE_PAUSE_MS`（220ms）整帧暂停，`OCC_HOLD_FRAMES`=8 做迟滞。**旧代码是一移动就暂停**，基准的连续漂移让 220ms 静置永不满足，贴脸就每帧画 500 张卡 —— iv 41.7ms / 24fps 的根因。改这三个常量就要跑 `smoke.js` 里的旋转卡 / 对照组两条断言 |
| 详情里没有相机 / 坐标（导入手机、相机拍的照片应该都有） | `03-media.js` 的 `parseExifMeta`：IFD0 找 `Make`(0x010F) / `Model`(0x0110)，ExifIFD(0x8769) 找 `LensModel`(0xA434)，`0x8825` 指向的 GPS IFD 里 `0x0001` 纬度参考(N/S) + `0x0002` 纬度三个 RATIONAL（度/分/秒）+ `0x0003`/`0x0004` 经度；秒要按 `n/100` 折，南纬西经必须取负。**ASCII 读出来先清控制字符再 trim**，否则尾部的 `\x82` 会被当成器材名（踩过）。存盘用 `exifOfShot` 压成 `{camera, lens, lat, lon}`（坐标收 6 位），`diskPush`/`diskImport` 带 `exif` 字段，`attachEntry` 挂到 `en.exif`，`showDetail` 接在 `d-meta` 那一行。读不到就不要造空对象——`parseExifMeta` 会把空的键删掉 |
| 内存一直涨 / 相册翻了半天还不释内存 / F3 的 `px` 停在 380MP 附近不动 | `03-media.js` 的 `IMG_CACHE_PX`（**1.5.3 起 96MP ≈ 384MB**；1.5.2 之前 380MP，500 条相册合计 114MP 永远到不了线，回收一次都没跑过 —— 基准里 `imagePixels` 一直 114MP、`reclaimed` 0）+ `04-imgcache.js` 的 `imgPrune()`（按 `slot.at` LRU；**丢 `slot.next` 之后必须按 `imgPxOf(slot)` 扣减**，早先按含 next 的全量再扣一次，`imgBlobs` 越跑越小）。切空间 / 装回常驻快照时 `imgBlobs` 要归零（`26-space.js` / `27-resident.js`），否则 F3 的 `px` 停在旧值 |
| 文字一多就发涩 / `draw` 不高但每帧稳定烧几毫秒 | `01-core.js` 的 `mtw` / `fitText`：**每张卡每帧都要量标题**，500 张就是上千次 `measureText`（最贵的同步 Canvas 调用之一）。1.5.3 起带缓存，键里必须有 `g.font`（字号跟着卡宽算，混用会截错字）与量化到 4px 的 `maxW`（推拉时卡宽逐帧变，不量化等于每帧全 miss）。`11-cards.js` 的两个角标宽度也改走 `mtw` |
| 卡片挤成一团 / 推不到尽头 / 多列不对 | `09-draw.js` 的 `CORRIDOR_COL_*`、`11-cards.js` 的 `drawCard` |
| 视角手感（滚轮纵深、拖拽平移/旋转） | `08-camera.js`、`13-input.js` 的 `wheelStep`/`pickAt` |
| 纵深视图的球壳半径、卡片大小、模糊 | `12-depth.js` 的 `depthGeometry`、`16-settings.js` 的滑杆 |
| 回放乱飞 / 白框四处窜 | `18-replay.js` 的 `replayCruiseTick`、`11-cards.js` 的 `drawCard` |
| 「数据体检」说了什么 / data/ 里有没有孤儿目录 / 刷新后相机与坐标不见了 | `45-audit.js` 的 `auditOpen` `auditRender` + `tools/serve.js` 的 `auditSpace`（路由 `/api/audit`，只读，连扫十遍文件数不变）；`auditOpen` 会对 `spaceList()` 里每个空间各问一次，`auditRenderAll` 一块一个空间；`spaceDirs`（根下有年份目录的兄弟目录）与 `说明.txt` 这类非媒体文件**不算**异物。**exif 必须由服务端接住**：`writeEntry` 里 `exif: cleanExif(rec.exif)`、`listEntries` 里 `exif: meta.exif \|\| null` —— 1.5.5 之前客户端一直带着它，服务端丢掉了，于是刷新 / 换机器读回来器材与坐标全空（`test-disk.js` 有两条断言守着）。45 在 25 之后加载，`25-boot.js` 里引用它的符号必须是箭头延迟取值，直接写函数名会 TDZ |
| 穿越一顿一冲 / 跨月猛地推近再拉远 / 想加回放倍速 | `18-replay.js`：**`replayCruiseTick` 里一个字都不许写 `cam.wantDist`** —— 每个月壳半径不同，跟着 `state.month` 往 `wantDist` 里塞 `depthFitDist()`，`13-input.js` 的 `lerp(cam.dist, cam.wantDist)` 就会在每次跨月做一次推拉（"猛地向前一段再猛地退回"的根因）。距离只在 `replayCruiseInit` 定死一次到 `replay.fitDist`。倍速档 `CRUISE_SPEEDS = [1,2,4,8]` 由 `replaySetSpeed` / `replaySpeedCycle` 管，三个入口：面板 `#rp-speed`（点击在 `16-settings.js`）、`+`/`−` 键（`13-input.js`）、快捷键表 `42-topmenu.js` 的 `KEY_HELP` |
| 记忆球体一片空 / 卡片糊成一团 / 球不转 | `48-sphere.js`：**`12-depth.js` 的 `draw()` 里 sphere 必须和 theme 一起分派**（`typeof drawSphereScene` 守卫），漏了就一直画螺旋 —— `test-sphere.js` 的「卡片都登记了点击热区 · 0 个」抓这个。**球冠按面积分**：`sCap = fill·capK·√(张数/总数)`（球冠面积 ∝ 张数），**卡宽 = 2sin(sCap)·R ÷ 1.45√张数** —— 两条公式是一对，只改一条就是「大月挤成砖 / 小月空一圈」（1.12.0 的 `capK·√n` ＋ 死卡宽 52~104 就是这个症状，`test-sphere.js` 的「球冠面积与该月张数成正比」「卡宽自动适配块大小」两条守着）。参数面板 `#spane` / `#spherecfg` 六项存 `mem.sphereCfg.v1`，`sphereCfgSet` 会重算计划并重设 `cam.wantDist`；`25-boot.js` 里引用它的符号必须是箭头（25 在 48 之前执行，直接写名字是 TDZ） |
| 行星轨道 / 星系视图一片空 · 只有恒星没行星 · 卡片一直不出现 · 点行星不飞 · 进不去下一层 | `49-orbit.js`（摆在哪）+ `50-galaxy.js`（层级怎么算）+ `51-orbitdraw.js`（长什么样），1.13.0 起是三层：**① `12-depth.js` 的 `draw()` 必须把 orbit 也分派出去**（`typeof drawOrbitScene` 守卫），漏了就一直画螺旋 —— `test-orbit.js` 的「远景每月有行星可点」会报 0。**② 行星要有卡：这一层有数据，且 `tr.w*(cam.focal/cam.dist) ≥ ORBIT.cardMinPx`**（默认 40px，推近才浮现；想远景也看见就调小）—— 判据必须是**整盘**焦距比，用逐卡 `p.f` 会让俯视时只有近侧冒卡。**③ 层级是张数算出来的，不是写死的**：`n ≤ 24` 就到底、卡直接挂在这一层；再往上分要看「箱数 ≤ 16 且每箱 ≤ 24」，所以 31 张的月会多出"周"、一天 40 张会多出"组"。看不到期望的层，先 `galaxyNode(key).kids.map(k=>k.kind+k.n)` 看它怎么切的。**④ 挤成一团**：唯一旋钮是 `ORBIT.gapMin`（现 1.45，`orbitShellNeed` 按它反解壳半径）。采样带随机抖动，调到 1.1 附近实测就会掉到 0.86 卡宽 —— `test-orbit.js` 的「16/30 张同壳最近邻 ≥ 1.05 卡宽」守着这条。**⑤ 退不回去**：`Esc` → `orbitUp()`、点恒星 → `orbitPick({kind:"galaxyup"})`、面包屑每一段都可点、滚轮滚到尽头也进退；到根（`g`）再退返回 false（别写死循环）。**⑥ 整盘大小只看 `orbitFitDist`**：`dist = clamp(outer*fitK*focal/(H*0.5*0.9), camMin, camMax)`，`fitK` 越大退得越远；`outer` 由 `orbitPlan` 一圈圈外推得出。**⑦ 行星贴到恒星上 / 行星之间挤成一团**（1.13.1）：第一圈不再钉死在 `r0`，而是 `oR = max(r0+序, sunR×sunPad + 云×cloudIn + air)`（`sunPad` 1.35 / `cloudIn` 0.75 / `air` 46），圈间距 `(前云+本云)×stepK×nK`（`stepK` 0.36、`nK = 1+0.05×(行星数-2)`，上限 1.4）—— 行星越多越松。`test-orbit.js` 的「行星的卡让开恒星」「空间层：行星轨道半径 > 恒星半径 × 2.5」「行星越多，圈间距越松」三条守着。**别调 `hsl()`**：`01-core.js` 没有这个助手，49 自带 `orbitHSL` 出 `hsla()`。`25-boot.js` 里引用 49/50/51 的符号必须全写成箭头（25 在前执行，直接写名字是 TDZ）；`test-structure.js` 守着「49 → 50 → 51 是末尾」，再加模块要同时改那条断言与 `KEY_HELP` 的 V/Esc/[ ] 三行。 |
| 主题轨道一片空 / 轨道名怪 / 卡片都挤在中间 | `47-themerail.js`：**只有打了标签的记忆才上轨道**（`normTags` 只留前 6 个、每个截 12 字），没标签的记进 `untagged` 并在左下角提示。`en.date` 是 `02-store.js` 拼的**点分**格式 `2026.03.02`，`railTimeOf` 用 `/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})$/` 两种都认 —— 只认短横线会让所有卡片挤在 `-railLen/2`（1.9.0 第一版就是这样，`test-theme.js` 的「跨轨道可比」断言抓到的）。一张卡有多标签就在几条轨上各出现一次，是设计。场景环现在是 螺旋→纵深→地点轴→主题轨道→螺旋（`14-nav.js` 的 `toggleScene`，V 键转一圈），`12-depth.js` 的 theme 分支要排在 graph 之前 |
| 地点轴一片空 / 明明去过却没站 / 点站不飞 | `46-geoaxis.js`：**只有 `en.exif.lat/lon` 是数字才进站**（手机相机原片才有 GPS，截图没有）；`geoPlan()` 按 0.0045°（≈500m）聚类，`worldRev` 变了才重算。空的先看 `geoStats().withCoord`，再看 `tools/serve.js` 的 `cleanExif` 有没有把 exif 落到 `entry.json`。geo 也算「纵深类」：`14-nav.js` 的 `syncSceneButtons` 里要让纵深那枚按钮点亮，`toggleScene()` 的环是 螺旋→纵深→地点轴→螺旋（V 键转一圈）；`13-input.js` 的 `wheelStep` 里 geo 单独走 `geoWheel`（沿路线走 / Shift 只拉距离）；`12-depth.js` 的 `draw()` 里 geo 分支必须排在 graph 之前 |
| 多选批量删除（勾选、全选、取消选中、两段式确认、清库） | `22-multisel.js`；点击改道在 `13-input.js` 的 `pressHit` |
| 想一次删掉一整个月（或只删当前这一月） | `22-multisel.js` 的 `monthWipe()`：**目标只取 `state.month`**（总览上不猜），两段式 6 秒确认，`trashMark(rec,'month-wipe')` 软删（回收站能还原），清空后 `state.level='year'` 退回那一年 —— 别按 `world.months.indexOf` 判空，软删不会让年月集合变小，那个月会一直挂在骨架上 |
| 批量打标签（给一批卡片打上/去掉同一个标签） | `22-multisel.js` 的 `multiTagApply(raw, mode)`：名字过 `normTags`（只留 6 个、每个截 12 字），幂等，满 6 个的跳过并提示；落盘用 `06-disk.js` 的 `diskMeta(rec)` 走 `/api/save?meta=1` —— **别改成 `diskPush`**，那会把每条的原图读出来再 base64 传一遍。服务端 `serve.js` 的 `writeEntry(rec, photos=null)` 是「只改元数据」：不删图、`imgs` 从现有 `entry.json` 抄回来 |
| 删除后想找回来 / 记忆回收站里没有 / 彻底遗忘 | `29-trash.js` 的 `trashRender` `trashDoRestore` `trashDoPurge` `trashDoEmpty`；软删标记在 `02-store.js` 的 `trashOf` `trashMark`、`rebuildUserLayer` 会跳过带 `dead` 的条目 |
| 视频放不出来 / 倍速不对 / 拖一下画面就暂停 | `23-video.js` 的 `vidViewSync` `vidRate` `vidCycleRate`；点/拖判定在 `15-hud.js` 的 `viewer.moved < 6`；提示语在 `viewerRender` |
| 卡顿 / 掉帧 / 内存涨 / 图片队列堵住 | 按 **F3** 看诊断角标（`28-diag.js`）：`draw` 是单帧 draw() 中位耗时（>16ms 就掉帧），`iv` 是帧间隔中位 + 折成的 Hz，`img` 是待解码/在途，`url`/`blob` 是 `urlCache` 条数 |
| fps 卡在某个固定档（比如 29/30）但 `draw` 只有 6ms、`over 0/60` | 先看 `iv` 行：`iv 33.3ms→30Hz · 空转 30Hz` ⇒ **rAF 本来只被喂 30Hz**（显示器 30Hz、双屏镜像、省电），改代码没用；`空转 60Hz` 而 `iv` 33ms ⇒ 栅格/合成吃了 27ms，降「渲染精度」或关同时播的视频。空转探针在 `28-diag.js` 的 `diagSkipDraw`（`25-boot.js` 的 `loop` 里 `if (!skipDraw) draw();`），F3 打开时每 200 帧跳 24 帧 |
| 卡片底 / 边框为什么能用位图，什么时候不能 | `43-cardsprite.js` 的 `cardBodySprite` / `cardEdgeSprite`：位图按 **`dpr`** 烤（主画布已被 `(dpr,0,0,dpr)` 缩放过），所以 `setDprCap()` 里必须 `cardSprClear()`；**选中 / 悬停 / 多选**这三类的边框颜色与线宽逐帧在变（白框呼吸、暖橙勾选），必须留在矢量路径 —— 这条别改，改了白框就不呼吸了。位图有 `CARD_SPR_PX`（12MP）与 `CARD_SPR_MAX`（96 条）双上限 + LRU，`CARD_SPR_MIN`（12px）以下的小卡直接走矢量 |
| fps 上不去，想知道贵在哪一块 | **F4** 绘制降级阶梯（`01-core.js` 的 `drawLite` / `DRAW_LITE_LABEL`，门控在 `11-cards.js` 的 `drawCard` 与各处 `shadowBlur`）：0 全开 / 1 关阴影 / 2 关照片 / 3 关文字 / 4 照片免裁剪 / 5 低重采样 / 6 免暗角 / 7 关卡底。实测（377 卡 / 2× 精度）：27 → 29 → **59** → 28，所以**照片这一段就是全部代价**：每卡 `rr()+ctx.clip()` 让 Skia 开带蒙版的离屏层，几百张就是几百次离屏合成；`gpu` 行末尾直接印当前档位名。`PHOTO_CLIP_MIN = 150` 是小卡不为圆角裁剪的阈值；`PHOTO_TINY_W = 150` 是**按屏上宽度换小图档**的阈值（4/5 档各只值 7~8fps，剩下的大头是 `drawImage` 从 560px 缩到一百多像素，所以 `12-depth.js`/`11-cards.js` 传 `w` 进去让 `cardImage` 选 128px 的 tiny）。6/7 档是给「照片以外那 17ms」用的：6 档不压暗角（全卡覆盖的半透明渐变填充），7 档不填卡底（每卡一次圆角路径 + 全卡渐变填充），只留边框与文字 |
| **每隔 1.7~1.8 秒固定卡一下 / 画面冻一下** | **空转探针**（`28-diag.js` 的 `diagSkipDraw`）：它跳 24 帧不画 `draw()`，120Hz 下就是 200ms 冻结 + 200 帧冷却 ⇒ 周期 (24+200)/120 ≈ **1.87 秒**。1.5.1 起探针**默认关**，只有 **Shift+F3** 才开（`diagProbeToggle`，状态记 `mem.diagProbe`），角标里那行会显示 `空转 关`。要量 rAF 真实节拍再按一次，量完记得关 |
| F3 的 fps 忽然冲到 100~140 又飞速掉回 34，期间没操作 | 那是**空转探针**：`28-diag.js` 的 `diagSkipDraw` 每 200 帧跳 24 帧不画 draw()，那 24 帧的 `iv` 极小、`diagFps` 的 EMA(0.9/0.1) 被推高。1.3.9 起探针帧不再计入 `diagFps`/`diagIvs`，`fps` 行也改用 `iv` 中位折算，所以 `fps × iv ≈ 1000` 才对得上 |
| 屏幕 140Hz、`draw` 6ms、`over 0/60`，实画却只有 29fps（`iv 35ms`） | 这是 **Canvas2D 的栅格化**在 JS 返回之后才发生 —— `draw` 计时**看不见**它，别再去查 JS。按 **F4** 走降级阶梯：0 全开 / 1 关阴影（`drawShadowOn()`）/ 2 关照片（`drawLite === 2` 时 `photo` 设 null）/ 3 关文字（`drawLite !== 3` 那行）；哪一档 fps 跳起来，优化就做在那一块。开关在 `01-core.js` 的 `drawLite`，门控在 `11-cards.js` 的 `drawCard`（阴影/照片/文字三处）+ `09-draw.js` 与 `37-brainlink.js` 的 `shadowBlur` |
| 开屏进度条与屏幕上的卡片数不同步 / 最后几十张「瞬间」加载完 | `12-depth.js` 的 `drawBootProgress`（比例必须是 `bootImgs.eall` 条目数，图片数只当副标题）+ `06-disk.js` 的 `diskImport` 阶段②（`eall`/`edone` 在那里维护，`breathe()` 是 8ms 让一帧；纯命中的图不再 `storePutEntry`） |
| 帧率低但 `draw`/`frame` 都在 16ms 内、「rec url」一直涨 | `05-idb.js` 的 `urlCacheCap` / `urlTrim`：`urlCache` 上限**不能写死**（377 条记忆只要 240 个地址，就每帧 revoke 一个马上又要画的，下一帧重建 + 重新解码 —— 这些活不计入 draw，所以 F3 显示"没超时却只有 25fps"）。`06-disk.js` 的 `diskImport` 补图时**不要**给每张图提前造 `:orig` 地址（几百兆 blob 长驻）；查看模式会自己按需取。**`rec url` 不涨却仍然只有二十几帧，瓶颈就在合成层**：面板「渲染精度」`#dp-dpr` → `08-camera.js` 的 `setDprCap`（`dpr` 上限默认 2，降到 1 画布像素量砍四分之三），`28-diag.js` 的 `gpu` 行显示当前 `W*dpr × H*dpr`；再不行就查 `24-vplay.js` 同时在播的段数 |
| 拉远那段掉到 60fps（视频那一段） | `24-vplay.js` 的 `VPLAY_MIN_W`(130) / `VPLAY_KEEP_W`(100)：一屏十几段视频时，每帧要合成十几张视频帧上屏，这才是拉远后 `rasterMP` 只有 3 却掉到 60fps 的残余代价。卡宽不足 130px（已经在播的 100px）就不再进候选 → `vplayPauseSlot` 停掉解码器、卡片退回海报帧；远处四五十像素的卡上本来也看不出动态。挑谁播还看 `area/(1+z/1600)` |
| 视窗里的视频卡不自己播 / 掉帧 / 太耗电 | `24-vplay.js` 的 `vplayTick` `vplayPlan` `vplayFrameOf` `vplayWatch`；面板六项在 `index.html` 的 `#vp-*`，键是 `mem.dynCards`；卡片取帧在 `11-cards.js` 的 `vframe` 分支 |
| 视频落盘失败 / 换机器后视频放不出来 / 拖进度条卡住 | `06-disk.js` 的 `diskMediaPut` `mergeVideos`、`23-video.js` 的 `vidUpload` `vidSrcOf`、`tools/serve.js` 的 `putMedia` `parseRange`；磁盘地址是 `/api/media/<rel>/media/<file>` |
| 视频卡没封面 / 拖视频没反应 / 角标不对 | `23-video.js` 的 `pushVideo` `vidPosterURL`；卡片取图在 `04-imgcache.js` 的 `cardImage`（没真图才退回海报帧）；角标在 `11-cards.js` 的 `if (vid && w > 24)`；**拖进窗口的视频走 `25-boot.js` 的 drop 分支 → `quickImport(vids)`**（照片仍进新建面板，别再把视频塞给 `addImages`） |
| 切空间要等一两秒 / 常驻开关 / 切回来图片重新读 | `27-resident.js` 的 `spacePin` `spaceCacheSave` `spaceCacheRestore`；revoke 与清缓存在 `26-space.js` 的 `spaceDropLive` |
| 搜不到记忆 / 标签点了没反应 / 搜索结果排序不对 | `30-search.js` 的 `searchRun` `searchScore` `searchByTag`；标签规范化在 `01-core.js` 的 `normTags`（卡片只印前两个） |
| 音频卡只能看波形图、点了没声音 / 详情里没有播放条 / 卡片上连 ♪ 都没有 | `02-store.js` 的 `attachEntry`：**`rec.audio` 必须搬到 `en.audio`**（1.6.1 之前漏了这一个字段，波形/♪/播放条/查看模式全都因为 `en.audio === null` 一起失效）。查看模式里的播放在 `35-audioui.js` 的 `auViewSync` `auViewToggle` `auViewSeek`（`#v-audio` + `#v-aprog` 进度条，点画面＝播放⇄暂停）；老条目 `entry.json` 里 `audios` 空了但 `media/` 有曲子的，由 `tools/serve.js` 的 `healAudio` 在 `/api/list` 里接回来（只改读出来的结果，不写盘） |
| 同一张照片导两次占两份 / 数据库打不开 / 相册只剩标题 | `05-idb.js` 的 `storePhoto` **有意不去重**（1.7.1 按用户要求撤掉了 `mediaOnce`＋`hash` 查重：同一张照片导两次就是两条记忆，各存一份原图）。**`DB_VER=2` 与空的 `hash` 表必须留着** —— 降回 v1 会让已升级的库直接 `VersionError`，整个相册打不开。`DB.db.onversionchange` 在别的标签页要升级时自己关连接并 toast 提示刷新；没有它就会 `onblocked` → 静默退成 `memMode='ls'`（图退回 data URL，照片根本不进 IndexedDB，看着像「存了但没存」）。别在别处再写 `storePutMedia` 存用户照片（`06-disk.js` 的磁盘回填除外：它必须沿用 `entry.json` 里的 `mid`） |
| 老数据读回来少字段 / 加个字段要改好几个读取点 | `02-store.js` 的 `REC_SCHEMA` + `recUpgrade`：**补字段只写这一处**——`loadUserEntries`（localStorage）、`06-disk.js` 的 `diskImport`（磁盘）、`20-import.js` 的两处还原（JSON / zip 备份）都会过一遍，`tools/serve.js` 的 `SCHEMA_V` 只负责写 entry.json 的 `v`。别在每个读取点各写一份「缺什么补什么」：1.6.1 之前漏了 `attachEntry` 里的 `rec.audio`，整类音频卡（波形 / ♪ / 播放条）一起废 |
| 音频面板按钮点了没反应 / 「从电脑选音频文件」没接线 | `35-audioui.js` 的 `openPick`（`c-apick` 与 `c-apick2` 都走它）、`33-audio.js` 的 `pushAudio` |
| 加了音频要等好几秒 / 波形半天不出来 / 卡片是占位波形 | `33-audio.js` 的 `pushAudio`（**不要 await 整段解码**）与 `auRefine`（后台补真波形、覆盖 poster、回写 peaks）；卡片兜底画在 `11-cards.js`，波形函数 `drawWaveIn` 在 `36-cardmarks.js` |
| 找不到「连一条线」/ 连线模式怎么开 / 线不显示 | `37-brainlink.js` 的 `brainLinkToggleMode` `brainLinkSync`（顶栏 ⛓ `#linkbtn`、**`L` 键**、详情面板 `+ 连一条线` 三处入口）；线本身由 `12-depth.js` 收 `node` 后调 `drawBrainLinks(node)` |
| 卡片之间连不上线 / 纵深视图看不到光丝 / 正文不渲染 Markdown | `37-brainlink.js` 的 `brainLinkAdd` `drawBrainLinks` `brainLinkChips`、`38-md.js` 的 `mdLite`（`mdEsc` 必须在，否则整篇正文炸掉） |
| 顶栏按钮太多 / 找不到批量导入、多选、回收站、数据迁移 | `42-topmenu.js` 的 `moreMenuToggle` `moreMenuPicked` `moreMenuWire`（顶栏「⋯ 更多」，位置在 `#linkbtn` 之后；菜单项点击后**延后**收起，否则 `#quick-file` 弹不出选择框） |
| 快捷键表要改 / 加新键没进汇总面板 | `42-topmenu.js` 的 `KEY_HELP`（**改键位就改这张表**，面板由 `keyHelpHTML` 渲染）；显隐用 `hidden`，`#keyhelp[hidden]{display:none}` 不能删 |
| 界面上的版本号不对 / 发版忘了改 | `01-core.js` 的 `APP_VER`/`APP_BUILD`（HTML 里那枚胶囊只是首帧，`36-cardmarks.js` 的 `wireVer` 会用 `APP_VER` 覆盖） |
| 随机漫游不换条 / 暂停按不动 / 停不下来 | `31-roam.js` 的 `roamStep` `roamPause` `roamStop`（**停时必须 `clearTimeout`**，否则会一直换条）；键位 `O` 开合、空格暂停、`→` 下一条、`Esc`/`#rm-stop` 结束；停留时长 `roamDwellGet/roamDwellSet`（`mem.roamDwell`，默认 15 秒，设置面板 `#roam-dwell`） |
| 「data/ 已连接」但一张卡都没有、滚轮缩放和左键拖动全无反应、要多刷几次才恢复 | 两个成因，都有断言守着：① **主循环被异常掐死** —— `25-boot.js` 的 `loop` 里 update/draw 各自 try，`requestAnimationFrame(loop)` 在 try 之外**无条件**重排；② **相机 NaN** —— `cam.t.x` 一旦是 NaN，`project()` 全返回 null、`lerp` 还会把 NaN 传下去，画面永久空白且拖动无反应，`08-camera.js` 的 `camSanitize()`（`13-input.js` 的 `update()` 每帧调）用上一帧的安全机位整组回退。错误进 `01-core.js` 的 `runErrors`，F3 角标 `err` 行与空态文字都会显示；`Shift+R` / 顶栏「更多 → ↻ 重新读回」重跑 `bootStore()` |
| 读回完成后卡片还是空的、只在上次刷新后偶尔出现 | `16-settings.js` 的 `bootStore()`：`worldRev !== rev0`（读到一半世界被改）**不能直接 return** —— 那会让磁盘上那批条目再没人读，画面停在「data/ 已连接、一张卡都没有」。现在错开 260ms 重读，最多 3 次（`bootTries`），成功一次归零 |
| 想知道「换 WebGL / 改渲染」到底有没有变快 | 先跑基准，别凭手感：`prototype/perf.html`（顶栏「☰ 更多 → ⏱ 性能基准」）。负载在 `44-perfbench.js`（500 条 / 485 照片 / 15 视频 / 固定 2025-06 纵深 / 60 秒走完 fit→push-in→near→pull-out 的相机轨迹），只读开关在 `perf-guard.js`（`__perfMode` + localStorage 写空操作）与 02/05/06 三处判断；看 `phaseStats.near` 的 `fpsP50`/`drawP95`/`cardPxP50`/`rasterMPP50`（卡宽几百像素那一段才是真代价；`rasterMP` 与 `ivP95` 应当同步涨），总表只在 `cardPx.p50` 接近真机时才可比；`hits` 必须接近条数（否则是被遮挡剔除剃光了，换回廊档再跑）。 |
