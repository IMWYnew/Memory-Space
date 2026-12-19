/* == 42-topmenu.js == 顶栏「更多」下拉 + 快捷键汇总面板（原 app.js:4345-4345）
   职责：把批量导入 / 多选 / 回收站 / 数据迁移 / 网络视图 / 往年今日 / 快捷键汇总收进顶栏一个下拉；点按钮开合、点菜单项或点空白处 / Esc 收起；「⌨ 快捷键汇总」或按 ? 弹出全部按键表
   依赖：01-core.js 的 $；各按钮仍由自己的模块按 id 绑事件（这里只决定它们挂在哪、什么时候可见）
   ============================================================ */

/* 菜单现在是开着还是关着。用 hidden 为主（浏览器与 mock 都认），display 兜底 */
function moreMenuOpen() {
  const m = typeof $ === 'function' ? $('moremenu') : null;
  if (!m) return false;
  if ('hidden' in m) return !m.hidden;
  return m.style.display === 'block';
}

/* force === true 强制开、false 强制关、不传就翻转 */
function moreMenuToggle(force) {
  const m = typeof $ === 'function' ? $('moremenu') : null;
  const b = typeof $ === 'function' ? $('morebtn') : null;
  if (!m) return false;
  const on = typeof force === 'boolean' ? force : !moreMenuOpen();
  if ('hidden' in m) m.hidden = !on;
  else m.style.display = on ? 'block' : 'none';
  if (m.classList) m.classList.toggle('on', on);
  if (b && b.classList) b.classList.toggle('on', on);
  return on;
}

/* 点到的元素是不是「按钮或菜单自己人」：往上找 6 层比对 id。
   不用 contains()/closest()——mock DOM 里没有这两个方法 */
function moreMenuHit(el) {
  let n = el, k = 0;
  while (n && k < 6) {
    if (n.id === 'morebtn' || n.id === 'moremenu') return true;
    n = n.parentNode;
    k++;
  }
  return false;
}

/* 点菜单里的某一项：先让它自己的 click 跑完（有的要弹选文件框 / 开面板），再收起菜单。
   顺序反了会把 hidden 加到 #quick-file 的祖先上，选文件框就弹不出来了 */
function moreMenuPicked(ev) {
  let n = ev && ev.target, k = 0;
  while (n && k < 6) {
    if (n.tagName === 'BUTTON') {
      setTimeout(function () { moreMenuToggle(false); }, 0);
      return;
    }
    n = n.parentNode;
    k++;
  }
}

/* ---------------- 快捷键汇总 ---------------- */

/* 这一张表就是全部键位，改键位时改它 + 各模块里的实现，别只改一处 */
const KEY_HELP = [
  ['视角 · 移动', [
    [['滚轮'], '前后纵深：螺旋 / 球体里拉近拉远，纵深里沿时间轴往里走'],
    [['Shift', '滚轮'], '只在纵深视图里拉远拉近，不推进时间'],
    [['左键拖动'], '平移视角（在空地上按住拖）'],
    [['右键拖动'], '旋转视角'],
    [['↑', 'W'], '纵深视图里往前走一站'],
    [['↓', 'S'], '往后退一站'],
    [['点年 / 季 / 月'], '飞到那一段时间（网络视图里跳节点）']
  ]],
  ['场景 · 视图', [
    [['V'], '切换呈现形态：螺旋 ⇄ 纵深 ⇄ 地点轴 ⇄ 主题轨道 ⇄ 记忆球体 ⇄ 行星轨道 ⇄ 螺旋'],
    [['Q'], '记忆球体：全部记忆贴在一个透明球壳上，自转 / 拖拽旋转 / 滚轮推进'],
    [['[', ']'], '星系视图：同层兄弟之间走（年层换年、月层换月），走到根就换年'],
    [['Esc'], '星系视图：退一层（行星 → 上一层星系的恒星，点恒星也行）'],
    [['Y'], '地点轴：带 GPS 的照片按地点聚成站，连成一条走过的路线'],
    [['Z'], '主题轨道：一个标签一条轨，卡片按时间挂在轨道上'],
    [['1', '2', '3'], '回廊 / 堆叠 / 散落（纵深视图的三种排布）'],
    [['R'], '把当前视角左右转 90°'],
    [['G'], '打开 / 收起「⚙ 纵深参数」（球壳半径、卡片大小、模糊）'],
    [['F'], '打开 / 收起「⚙ 球体参数」（时间绕几圈、每块多大、卡片尺寸、自转、背面透明度）'],
    [['B'], '网络视图：年 → 季 → 月 连成的脑图'],
    [['H'], '往年今日：同月同日的历史记忆'],
    [['F3'], '诊断角标：单帧耗时 / 图片队列 / 缓存条数'],
    [['Shift', 'F3'], '空转探针：量 rAF 真实节拍（会每 1.8 秒冻结 200ms，量完记得关）'],
    [['F4'], '绘制降级阶梯：全开 / 关阴影 / 关照片 / 关文字 / 照片免裁剪 / 低重采样 / 免暗角 / 关卡底 / 关边框（用来逐块定位掉帧）']
  ]],
  ['记忆 · 编辑', [
    [['N'], '记一笔（新建面板）'],
    [['I'], '批量导入照片'],
    [['X'], '多选：点卡片勾选，再一起删 / 一起打标签（批量块里的「🏷 打标签」）'],
    [['L'], '连线模式：点两张卡连一条光丝'],
    [['Shift', 'Delete'], '打开 / 收起记忆回收站'],
    [['Shift', 'R'], '重新读回：画面空白或一直卡在「正在把记忆读回来…」时按一下'],
    [['/  Ctrl+K'], '全局搜索：标题 / 正文 / 标签'],
    [['O'], '随机漫游（开合）']
  ]],
  ['回放', [
    [['P'], '开始 / 停止回放'],
    [['空格'], '暂停 / 继续'],
    [['T'], '换回放方向：顺着时间 / 倒着走'],
    [['M'], '换回放模式：逐条停留 / 连续穿越'],
    [['+', '−'], '回放速度 1× / 2× / 4× / 8×（穿越时就是推进速度；面板上那个「1×」按钮同样能点）'],
    [['←', '→'], '手动上一条 / 下一条']
  ]],
  ['详情 · 查看', [
    [['←', '→'], '翻这一条的其它照片'],
    [['[', ']'], '换视频倍速'],
    [['空格'], '播放 / 暂停视频'],
    [['Esc'], '层层退：查看 → 新建 → 多选 → 回收站 → 返回上一层']
  ]],
  ['空间 · 数据', [
    [['Shift', '1…9'], '秒切前九个记忆空间'],
    [['Shift', 'P'], '数据迁移：整包导出 / 导入 zip'],
    [['?'], '这张快捷键表'],
    [['菜单项'], '批量导入 / 多选 / 删掉整月 / 回收站 / 数据迁移 / 网络视图 / 往年今日 都在顶栏「☰ 更多」里']
  ]]
];

function keyHelpHTML() {
  const out = [];
  for (let i = 0; i < KEY_HELP.length; i++) {
    const sec = KEY_HELP[i];
    out.push('<div class="kh-sec">' + sec[0] + '</div>');
    const rows = sec[1];
    for (let j = 0; j < rows.length; j++) {
      const keys = rows[j][0], desc = rows[j][1], chip = [];
      for (let k = 0; k < keys.length; k++) chip.push('<kbd>' + keys[k] + '</kbd>');
      out.push('<div class="kh-row"><span class="kh-k">' + chip.join('') +
        '</span><span class="kh-t">' + desc + '</span></div>');
    }
  }
  return out.join('');
}

function keyHelpOpen() {
  const p = typeof $ === 'function' ? $('keyhelp') : null;
  return !!(p && 'hidden' in p && !p.hidden);
}

/* force === true 强制开、false 强制关、不传就翻转 */
function keyHelpToggle(force) {
  const p = typeof $ === 'function' ? $('keyhelp') : null;
  if (!p) return false;
  const on = typeof force === 'boolean' ? force : !keyHelpOpen();
  const body = typeof $ === 'function' ? $('keyhelp-body') : null;
  if (on && body && !body.__built && 'innerHTML' in body) {
    body.innerHTML = keyHelpHTML();     /* 只生成一次，后面开关只是显隐 */
    body.__built = true;
  }
  if ('hidden' in p) p.hidden = !on;
  else p.style.display = on ? 'flex' : 'none';
  if (on) moreMenuToggle(false);
  return on;
}

function keyHelpWire() {
  const btn = typeof $ === 'function' ? $('keyhelpbtn') : null;
  const x = typeof $ === 'function' ? $('keyhelp-x') : null;
  const p = typeof $ === 'function' ? $('keyhelp') : null;
  if (btn && btn.addEventListener) {
    btn.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      keyHelpToggle(true);
    });
  }
  if (x && x.addEventListener) x.addEventListener('click', function () { keyHelpToggle(false); });
  /* 点面板外的暗色背景关掉；点盒子里面不动 */
  if (p && p.addEventListener) {
    p.addEventListener('pointerdown', function (ev) {
      const box = p.firstChild && p.firstChild.id ? p.firstChild : null;
      if (ev && ev.target && box && ev.target !== box && box.contains && box.contains(ev.target)) return;
      if (ev && ev.target === p) keyHelpToggle(false);
    });
  }
  if (typeof document === 'undefined' || !document.addEventListener) return;
  document.addEventListener('keydown', function (ev) {
    if (!ev || !ev.key) return;
    const t = ev.target;
    const typing = !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable));
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      if (keyHelpOpen()) { keyHelpToggle(false); return; }
      return;
    }
    if (typing) return;
    if (ev.key === '?' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      keyHelpToggle();
      if (ev.preventDefault) ev.preventDefault();
    }
  });
}

function moreMenuWire() {
  const b = typeof $ === 'function' ? $('morebtn') : null;
  const m = typeof $ === 'function' ? $('moremenu') : null;
  if (b && b.addEventListener) {
    b.addEventListener('click', function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      moreMenuToggle();
    });
  }
  if (m && m.addEventListener) m.addEventListener('click', moreMenuPicked);
  const rb = typeof $ === 'function' ? $('reloadbtn') : null;
  if (rb && rb.addEventListener) rb.addEventListener('click', function () {
    if (typeof bootReload === 'function') bootReload();
  });
  if (typeof document === 'undefined' || !document.addEventListener) return;
  /* 捕获阶段判外部点击：顶栏是 pointer-events:none 的浮层，冒泡阶段可能收不到 */
  document.addEventListener('pointerdown', function (ev) {
    if (moreMenuOpen() && !moreMenuHit(ev && ev.target)) moreMenuToggle(false);
  }, true);
  document.addEventListener('keydown', function (ev) {
    if (!ev) return;
    if ((ev.key === 'Escape' || ev.key === 'Esc') && moreMenuOpen()) moreMenuToggle(false);
  });
}

try { moreMenuWire(); } catch (e) {}
try { keyHelpWire(); } catch (e) {}

/* 顶栏「⏱ 性能基准」：另开一个隔离页（perf.html，沙箱 iframe + 纯内存 I/O），
   用 500 条合成记忆量帧率，绝不碰真实数据 */
try {
  (function perfBenchWire() {
    const b = typeof $ === 'function' ? $('perfbtn') : null;
    if (!b || !b.addEventListener) return;
    b.addEventListener('click', function () {
      try { window.open('perf.html', '_blank', 'noopener'); } catch (e) {}
    });
  })();
} catch (e) {}
