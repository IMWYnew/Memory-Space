/* == 51-orbitdraw.js == 星系绘制：恒星 / 轨道 / 行星 / 卡片 / 面包屑 / 深度条
   职责：drawOrbitScene / drawOrbitSun / orbitRings / drawOrbitChild / drawOrbitCrumb / drawOrbitDepth / orbitItemZ
   依赖：49（orbitPlan/orbitPlanetPos/orbitTransform/orbitSpin*）11（drawCard）08（project/cam）09（occludeCull）04（imgPump）
   ========================================================================== */
/* 为什么和 49 分开：49 是"摆在哪"（几何 + 相机，要能被断言精确验证），
   这里是"长什么样"（渐变、字、角标，全都是眼睛的事）。1.13.0 加三层嵌套后
   两者各自都到了 300 行上下，再合在一起就过 420 的上限了。 */

function orbitItemZ(it) { return typeof it.z === 'number' ? it.z : 0; }

/* 轨道线：每颗行星一个水平圆，抬高各不相同 —— 连起来就是一条螺旋盘。
   当前这一层加亮：不然十几条淡线里根本找不着"我在哪"。 */
function orbitRings(plan) {
  const O = ORBIT;
  if (!plan.kids.length) return;
  const spin = orbitSpinNow();
  ctx.save();
  plan.kids.forEach(k => {
    ctx.strokeStyle = k.kids && k.kids.length ? 'rgba(150,205,255,0.20)' : 'rgba(120,165,235,0.11)';
    ctx.lineWidth = k.kids && k.kids.length ? 1.4 : 1;
    ctx.beginPath();
    let on = false;
    for (let i = 0; i <= O.ringSeg; i++) {
      const a = (k.oA || 0) + spin + (i / O.ringSeg) * TAU;
      const p = project({ x: Math.cos(a) * k.oR, y: k.oY, z: Math.sin(a) * k.oR });
      if (!p) { on = false; continue; }
      if (on) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); on = true; }
    }
    ctx.stroke();
  });
  ctx.restore();
}

/* 恒星 = 当前这一层本身。点它 = 回上一层（这条最要紧：无限下钻必须有退路） */
function drawOrbitSun(plan, c) {
  const plan2 = plan;
  const sr = Math.max(4, plan2.sunR * c.f);
  const glow = ctx.createRadialGradient(c.x, c.y, sr * 0.2, c.x, c.y, sr * 7.5);
  glow.addColorStop(0, 'rgba(255,232,170,0.40)');
  glow.addColorStop(0.16, 'rgba(255,196,110,0.17)');
  glow.addColorStop(0.44, 'rgba(150,170,255,0.07)');
  glow.addColorStop(1, 'rgba(90,120,220,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(c.x, c.y, sr * 7.5, 0, TAU);
  ctx.fill();
  const core = ctx.createRadialGradient(c.x - sr * 0.2, c.y - sr * 0.24, sr * 0.1, c.x, c.y, sr);
  core.addColorStop(0, 'rgba(255,252,236,0.98)');
  core.addColorStop(0.55, 'rgba(255,214,132,0.95)');
  core.addColorStop(1, 'rgba(240,160,70,0.72)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(c.x, c.y, sr, 0, TAU);
  ctx.fill();
  /* 恒星的命中区：有上一级才可点（点在根上不该有反应） */
  if (plan2.parent) hits.push({ x: c.x, y: c.y, r: Math.max(18, sr * 1.15), kind: 'galaxyup', ref: plan2.parent });
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(255,228,180,0.86)';
  ctx.font = '500 ' + clamp(sr * 0.62, 11, 18).toFixed(1) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText(plan2.label || '—', c.x, c.y - sr - 6);
  if (plan2.parent) {
    ctx.fillStyle = 'rgba(196,214,240,0.42)';
    ctx.font = '10px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('点这里回「' + (plan2.parent.label || '上一级') + '」', c.x, c.y - sr - 22);
  }
  ctx.restore();
}

/* 一颗行星：径向渐变的球 + 一圈淡光晕 + 名字（带下级数 / 张数）。
   有下级的行星画一圈内环 —— 告诉人"里面还有东西"，不然点进去像踩空。 */
function drawOrbitChild(k, P, p, plan) {
  const r = Math.max(3, k.oPlanetR * p.f);
  const halo = ctx.createRadialGradient(p.x, p.y, r * 0.9, p.x, p.y, r * 2.4);
  halo.addColorStop(0, orbitHSL(k.oHue, 70, 62, 0.20));
  halo.addColorStop(1, orbitHSL(k.oHue, 70, 62, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * 2.4, 0, TAU);
  ctx.fill();
  const g = ctx.createRadialGradient(p.x - r * 0.34, p.y - r * 0.36, r * 0.12, p.x, p.y, r);
  g.addColorStop(0, orbitHSL(k.oHue, 68, 76, 0.98));
  g.addColorStop(0.62, orbitHSL(k.oHue, 62, 54, 0.92));
  g.addColorStop(1, orbitHSL(k.oHue, 58, 34, 0.85));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.fill();
  const hasKids = k.kids && k.kids.length;
  if (hasKids && r > 6) {
    ctx.strokeStyle = orbitHSL(k.oHue, 80, 78, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r + 3.5, 0, TAU);
    ctx.stroke();
  }
  if (r > 7) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(214,230,250,0.72)';
    ctx.font = '500 ' + clamp(r * 0.86, 10, 15).toFixed(1) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(k.label + (k.n ? ' · ' + k.n : ''), p.x, p.y + r + (hasKids ? 8 : 3));
    if (k.sub) {
      ctx.fillStyle = 'rgba(176,198,228,0.42)';
      ctx.font = '10px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(k.sub, p.x, p.y + r + (hasKids ? 21 : 16));
    }
    ctx.restore();
  }
  hits.push({ x: p.x, y: p.y, r: Math.max(14, r * 1.25), kind: 'galaxy', ref: k });
}

/* 面包屑：左上角一排小胶囊，任意一级都可点（无限下钻的第二条退路） */
function drawOrbitCrumb(plan) {
  const list = plan.crumb || [];
  if (!list.length) return;
  ctx.save();
  ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let x = 18;
  const y = 24;
  list.forEach((it, i) => {
    const t = it.label || it.key;
    const w = ctx.measureText(t).width + 16;
    const cur = i === list.length - 1;
    ctx.fillStyle = cur ? 'rgba(150,205,255,0.20)' : 'rgba(140,170,215,0.09)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y - 9, w, 18, 9); else ctx.rect(x, y - 9, w, 18);
    ctx.fill();
    ctx.fillStyle = cur ? 'rgba(226,240,255,0.92)' : 'rgba(196,214,240,0.62)';
    ctx.fillText(t, x + 8, y + 0.5);
    if (!cur) hits.push({ x: x + w / 2, y, r: Math.max(12, w / 2), kind: 'galaxycrumb', ref: it.key });
    x += w + 6;
    if (i < list.length - 1) {
      ctx.fillStyle = 'rgba(176,198,228,0.34)';
      ctx.fillText('›', x - 4, y + 0.5);
      x += 8;
    }
  });
  ctx.restore();
}

/* 右下角深度条：几层亮几格 —— 一眼知道自己在第几层，也是"还能再往下"的提示 */
function drawOrbitDepth(plan) {
  const d = (plan.crumb || []).length;
  if (!d) return;
  const n = GAL.maxDepth + 1;
  const x0 = W - 24, y = H - 34;
  ctx.save();
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = i < d ? 'rgba(150,205,255,0.75)' : 'rgba(150,180,220,0.16)';
    ctx.beginPath();
    ctx.arc(x0 - i * 9, y, i === d - 1 ? 3.4 : 2.2, 0, TAU);
    ctx.fill();
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(176,198,228,0.46)';
  ctx.font = '10px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText('第 ' + d + ' 层 · ' + (GAL_KIND_NAME[plan.kind] || plan.kind), x0, y - 8);
  ctx.restore();
}

function drawOrbitScene() {
  const plan = orbitPlan();
  orbitSpinTick();
  const O = ORBIT;
  drawOrbitCrumb(plan);

  const c = project({ x: 0, y: plan.yMid, z: 0 });
  if (c) drawOrbitSun(plan, c);
  orbitRings(plan);

  const items = [], node = {};
  /* 取舍：判据用**整盘**焦距比而不是逐卡的 p.f —— 俯视时盘近侧的点离镜头很近，
     逐卡判会变成"近侧冒卡、远侧没有"，看着像画错了 */
  const focalNow = cam.focal || ((H * 0.5) / Math.tan(21 * Math.PI / 180));
  const fGate = focalNow / Math.max(1, cam.dist);
  const pushCards = (ch) => {
    if (!ch || !ch.entries || !ch.entries.length) return;
    for (const en of ch.entries) {
      const tr = orbitTransform(en, ch, plan);
      const p = project(tr);
      if (!p) continue;
      if (tr.w * fGate < O.cardMinPx) continue;      // 远景只留行星
      node[en.id] = { tr, p };
      items.push({ z: p.z, tr, p, en, fn: () => drawCard(en, tr, p) });
    }
  };
  plan.kids.forEach(k => {
    const P = orbitPlanetPos(k, plan);
    const sp = project(P);
    if (sp) items.push({ z: sp.z, fn: () => drawOrbitChild(k, P, sp, plan) });
    /* 有下级的行星不画卡（卡在它自己的盘里，画在这里就是重影） */
    if (!k.kids || !k.kids.length) pushCards(k);
  });
  pushCards(plan.self);

  items.sort((a, b) => orbitItemZ(b) - orbitItemZ(a));
  if (typeof drawBrainLinks === 'function') drawBrainLinks(node);
  const skip = occludeCull(items);
  diagCull = 0;
  for (let i = 0; i < items.length; i++) { if (!skip[i]) items[i].fn(); else diagCull++; }
  imgPump();
  drawOrbitDepth(plan);

  /* 空节点：别让人对着一圈空轨道发呆 */
  if (!plan.kids.length && !plan.total) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(232,240,255,0.82)';
    ctx.font = '500 ' + clamp(W * 0.016, 13, 19).toFixed(1) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText((plan.label || '这里') + '还没有记忆', W * 0.5, H * 0.5 + 46);
    ctx.fillStyle = 'rgba(176,194,224,0.62)';
    ctx.font = '400 ' + clamp(W * 0.0105, 11, 13.5).toFixed(1) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('Esc 退一层 · V 回到螺旋', W * 0.5, H * 0.5 + 72);
    ctx.restore();
  }

  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(176,198,228,0.52)';
  ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillText((plan.label || '—') + ' · ' + plan.kids.length + ' 颗下级 · ' + plan.total + ' 张 · 盘半径 ' +
    Math.round(plan.outer) + ' · [ ] 换同级 · Esc 退一层', 18, H - 14);
  ctx.restore();
}
