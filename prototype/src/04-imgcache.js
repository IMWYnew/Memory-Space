/* == 04-imgcache.js == 卡片图片的解码闸（并发 6、超时 4s）（原 app.js:392-450）
   职责：cardImage / imgPump / drawCover
   依赖：03（全局共享作用域，加载顺序由 index.html 的 <script> 顺序决定）
   ========================================================================== */
/* 多远开始用 128px 档：跟着模糊的起点走，画面本来就糊了，分辨率差看不出来 */
function tinyZOf() {
  const b = state.blurCfg;
  return (b && isFinite(b.start) && b.start > 0) ? b.start : 1400;
}

function cardImage(en, z, wpx) {
  /* 视频卡没有 images：退回海报帧（视频卡片的第一帧），照样走同一条解码闸 */
  const far = typeof z === 'number' && z > tinyZOf();
  /* 按「屏上像素宽」也换一次档：卡片只有一百多像素宽时，560px 的 thumb 缩下来
     每帧都要 Skia 做一次 4~5 倍降采样（377 张就是 377 次），换成 128px 的 tiny 几乎 1:1。
     这跟 z 判的两条路不冲突：任一成立就吃小图；两档之间的切换仍走下面的 slot.next 无损换档。 */
  const small = typeof wpx === 'number' && wpx > 0 && wpx < PHOTO_TINY_W;
  const url = entryImageURL(en, (far || small) ? 'tiny' : 'thumb') || vidPosterURL(en);
  if (!url) return null;
  let slot = imgCache.get(en.id);
  /* 换档（thumb ↔ tiny）不再作废已经解好的图 —— 这是"个别卡片频繁闪"的主犯：
     早先这里写的是 if (!slot || slot.url !== url) slot = { url, im: null, ... }，
     于是 p.z 跨过阈值那一刻，图被扔掉、状态重置 idle、本帧返回 null，卡片先空一帧，
     下一帧才重新排队解码。快速缩放时 z 在阈值附近来回穿越，就是图反复消失又出现。
     现在：当前这档继续画（哪怕分辨率不对，反正远景本来就小），新档丢到 slot.next
     后台加载，解完再原子换上。中途没有任何一帧是没有图的。 */
  if (!slot) {
    slot = { url, im: null, state: 'idle', at: Date.now() };   // idle → queued → loading → ready/error
    imgCache.set(en.id, slot);
  } else if (slot.url === url && slot.next) {
    /* 镜头回到当前档：撤销不再需要的后台档。若它已经在途，完成回调会因引用不匹配而丢弃。 */
    slot.next = null;
    imgNeedZ.delete(en.id);
  } else if (slot.url !== url && (!slot.next || slot.next.url !== url)) {
    slot.next = { url, im: null, state: 'idle', at: Date.now() };   // 换档：另一档排在后面，不动当前的
  }
  slot.at = Date.now();                        // 还在被画 = 还在用，LRU 回收别动它
  const im = slot.im;
  if (im && im.complete && im.naturalWidth) {
    bumpNext(en, slot);                        // 有图可画：顺手把另一档的解码优先级压低
    return im;
  }
  /* 当前档还没有图：这一帧先把已经解好的另一档顶上，绝不空着 */
  const nx = slot.next;
  if (nx && nx.im && nx.im.complete && nx.im.naturalWidth) return nx.im;
  queueSlot(en, slot, z);
  return null;
}

/* 把一档排进解码队列（当前档 slot，或换档中的 slot.next） */
function queueSlot(en, s, z) {
  if (s.state === 'idle') {
    s.state = 'queued';
    imgNeed.push(en.id);
    imgNeedZ.set(en.id, typeof z === 'number' ? z : 1e9);
  } else if (s.state === 'queued' && typeof z === 'number') {
    const old = imgNeedZ.get(en.id);
    if (old === undefined || z < old) imgNeedZ.set(en.id, z);   // 镜头动了就更新优先级
  }
}

/* 当前档已经有图了，就轮到后台那档慢慢解；它排到队列尾，不跟屏上这档抢并发名额 */
function bumpNext(en, slot) {
  const nx = slot.next;
  if (!nx || nx.state !== 'idle') return;
  nx.state = 'queued';
  nx.lazy = true;
  imgNeed.push(en.id);
  imgNeedZ.set(en.id, 1e12);      // 优先级最高数值 = 最靠后
}

/* 空出一个名额就立刻补一张，不用等下一帧 —— 一张解码完马上开始下一张 */
function imgPump() {
  if (!imgNeed.length || imgInflight >= IMG_MAX_INFLIGHT) return;
  imgNeed.sort((a, b) => (imgNeedZ.get(a) ?? 1e9) - (imgNeedZ.get(b) ?? 1e9));
  while (imgInflight < IMG_MAX_INFLIGHT && imgNeed.length) {
    const id = imgNeed.shift();
    imgNeedZ.delete(id);
    const slot = imgCache.get(id);
    if (!slot || slot.loading) continue;   // 同一条目一次只解一张，避免两档争并发
    /* 一次只解一档：当前档没图就先解它（屏上这张卡正等着显示）；
       当前档已经有图了，才轮到换档时排进来的 slot.next（后台慢慢补）。 */
    let s = null, isNext = false;
    if (slot.state === 'queued' && !slot.im) s = slot;
    else if (slot.next && slot.next.state === 'queued' && !slot.next.im) { s = slot.next; isNext = true; }
    if (!s) continue;                        // 已经被别的路径加载过 / 没活了
    const im = new Image();
    s.im = im;
    s.state = 'loading';
    slot.loading = s;
    imgInflight++;
    let settled = false;
    const timer = setTimeout(() => settle(true), IMG_TIMEOUT);
    const settle = (timedOut) => {
      if (settled) return;                    // onload 和超时可能都来，只认第一次
      settled = true;
      clearTimeout(timer);
      imgInflight = Math.max(0, imgInflight - 1);
      if (slot.loading === s) slot.loading = null;
      s.state = (!timedOut && im.naturalWidth) ? 'ready' : 'error';
      if (s.state === 'error') {
        if (isNext) {
          if (slot.next === s) slot.next = null;    // 换档的那份坏了，保留当前图
        } else if (slot.next && slot.next.im && slot.next.im.complete && slot.next.im.naturalWidth) {
          slot.url = slot.next.url;                 // 当前档坏了但后台档已可用，直接提升
          slot.im = slot.next.im;
          slot.state = 'ready';
          slot.next = null;
        } else if (!slot.next && imgCache.get(id) === slot) {
          imgCache.delete(id);                      // 两档都没有可用图，按旧逻辑允许重试
        }
      } else {
        imgDone++;
        /* 换档的那份解好了：原子顶上，当前档就此换成它。
           旧的那张交给 GC —— 画布上这一帧已经用完了。 */
        if (isNext && slot.next === s) {
          slot.url = s.url;
          slot.im = s.im;
          slot.state = 'ready';
          slot.next = null;
        }
      }
      /* 在途档结束后若当前需求已换成另一档，再排最新档；始终限制同一 id 的在途解码数为一。 */
      if (imgCache.get(id) === slot && slot.next && slot.next.state === 'queued' && !slot.next.im) {
        imgNeed.push(id);
        imgNeedZ.set(id, 1e12);
      }
      if (imgDone % IMG_PRUNE_EVERY === 0) imgPrune();   // 攒够几十张再收一次预算
      imgPump();
    };
    im.onload = () => settle(false);
    im.onerror = () => settle(false);
    im.src = s.url;
  }
}

/* 像素预算回收：算出总量，超了就按"最久没被画到"的顺序丢，直到回到预算内。
   为什么不丢 queued/loading：那几个还在队列里，丢了队列就断了；也不丢 error（本来就没有）。 */
function imgPxOf(slot) {
  const im = slot && slot.im;
  const w = (im && (im.naturalWidth || im.width)) || 0;
  const h = (im && (im.naturalHeight || im.height)) || 0;
  let px = (w && h) ? (w * h) : 0;
  const nx = slot && slot.next && slot.next.im;   // 换档时后台那份也算进预算
  if (nx) px += (nx.naturalWidth || 0) * (nx.naturalHeight || 0);
  return px;
}
function imgPrune() {
  if (imgCache.size <= 8) return 0;
  let total = 0;
  imgCache.forEach(slot => { total += imgPxOf(slot); });
  imgBlobs = total;
  if (total <= IMG_CACHE_PX) return 0;
  const idle = [];
  imgCache.forEach((slot, id) => {
    if (!slot || slot.state !== 'ready') return;
    idle.push([id, slot.at || 0]);
  });
  idle.sort((a, b) => a[1] - b[1]);          // 最久没被画到的先走
  let n = 0;
  for (let i = 0; i < idle.length && total > IMG_CACHE_PX; i++) {
    const slot = imgCache.get(idle[i][0]);
    if (!slot) continue;
    /* 回收时先丢换档中的后台那份（画面上用不到），实在不够才丢正在画的那张 */
    if (slot.next && slot.next.im) {
      const nb = (slot.next.im.naturalWidth || 0) * (slot.next.im.naturalHeight || 0);
      slot.next = null;
      total -= nb;
      imgReclaimed++;
      if (total <= IMG_CACHE_PX) { n++; break; }
    }
    /* 扣减量必须按"去掉 next 之后还剩多少"算：早先这里是 total -= idle[i][1]（含 next 的全量），
       丢了两档的那张图就被多减一次，imgBlobs 越跑越小，预算看起来永远没超。 */
    imgCache.delete(idle[i][0]);
    total -= imgPxOf(slot);
    imgReclaimed++;
    n++;
  }
  imgBlobs = total;
  return n;
}

/* 等比铺满（object-fit: cover） */
function drawCover(g, im, x, y, w, h) {
  const iw = im.naturalWidth, ih = im.naturalHeight;
  const s = Math.max(w / iw, h / ih);
  const sw = w / s, sh = h / s;
  g.drawImage(im, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
}

