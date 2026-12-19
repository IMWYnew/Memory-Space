/* == 38-md.js == 日记正文的 Markdown 轻渲染（纯文本安全，不引第三方库）
   职责：mdLite(src) 输出粗体 / 斜体 / 删除线 / 行内代码 / 链接 / 列表 / 引用 / 分隔线 / 代码块；先转义再拼标签
   依赖：无（15-hud.js 的 showDetail 运行时调用，那时本文件已加载）
   ============================================================ */

/* 把 & < > " ' 换成实体：所有正文先过这一道，后面的标签才是我们自己拼的 */
function mdEsc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* 行内：输入必须是**已经整体转义过**的文本，这里只会追加标签，不会引入新字符 */
function mdInline(esc) {
  let s = esc;
  /* 行内代码先藏起来，避免里面的星号被当成强调 */
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (m, a) => {
    codes.push(a);
    return '\u0000C' + (codes.length - 1) + '\u0000';
  });
  /* [文字](地址)：地址必须是安全的绝对/站内地址 */
  s = s.replace(/\[([^\]\n]{1,80})\]\(([^)\s]{1,300})\)/g, (m, txt, url) => {
    if (!/^(https?:\/\/|mailto:|#|\/)/i.test(url)) return m;         // javascript: 之类一律不认
    if (/["'<>]/.test(url)) return m;
    return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + txt + '</a>';
  });
  s = s.replace(/\*\*([^*\n]{1,200})\*\*/g, '<b>$1</b>');
  s = s.replace(/(^|[\s（(【「])\*([^*\s][^*\n]{0,199})\*/g, '$1<i>$2</i>');
  s = s.replace(/~~([^~\n]{1,200})~~/g, '<s>$1</s>');
  s = s.replace(/\u0000C(\d+)\u0000/g, (m, i) => '<code>' + (codes[+i] || '') + '</code>');
  return s;
}

/* 正文 → HTML。空正文返回 ''（详情面板会自己退到「没有正文」的占位） */
function mdLite(src) {
  const raw = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
  if (!raw.trim()) return '';
  const lines = raw.split('\n');
  const out = [];
  let para = [];                     // 正在攒的段落
  let list = null;                   // { tag:'ul'|'ol', items:[] }
  let quote = [];                    // 引用块
  let fence = null;                  // 代码块 { lang, body:[] }

  const flushPara = () => {
    if (!para.length) return;
    out.push('<p>' + para.map(mdInline).join('<br>') + '</p>');
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    out.push('<' + list.tag + '>' + list.items.map(t => '<li>' + t + '</li>').join('') + '</' + list.tag + '>');
    list = null;
  };
  const flushQuote = () => {
    if (!quote.length) return;
    out.push('<blockquote>' + quote.map(mdInline).join('<br>') + '</blockquote>');
    quote = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const ln of lines) {
    /* 代码块：``` 起止，里面一律不解析 */
    if (fence) {
      if (/^\s*```/.test(ln)) { out.push('<pre><code>' + fence.body.join('\n') + '</code></pre>'); fence = null; }
      else fence.body.push(mdEsc(ln));
      continue;
    }
    const mFence = /^\s*```(\w*)\s*$/.exec(ln);
    if (mFence) { flushAll(); fence = { lang: mFence[1] || '', body: [] }; continue; }

    if (!ln.trim()) { flushAll(); continue; }

    const mH = /^(#{1,4})\s+(.+)$/.exec(ln);
    if (mH) { flushAll(); const n = Math.min(4, mH[1].length) + 2; out.push('<h' + n + '>' + mdInline(mdEsc(mH[2])) + '</h' + n + '>'); continue; }

    if (/^\s*([-*_])\1{2,}\s*$/.test(ln)) { flushAll(); out.push('<hr>'); continue; }

    const mU = /^\s*[-*+]\s+(.+)$/.exec(ln);
    if (mU) {
      flushPara(); flushQuote();
      if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
      list.items.push(mdInline(mdEsc(mU[1])));
      continue;
    }
    const mO = /^\s*\d{1,3}[.)]\s+(.+)$/.exec(ln);
    if (mO) {
      flushPara(); flushQuote();
      if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; }
      list.items.push(mdInline(mdEsc(mO[1])));
      continue;
    }
    const mQ = /^\s*>\s?(.*)$/.exec(ln);
    if (mQ) { flushPara(); flushList(); quote.push(mdEsc(mQ[1])); continue; }

    /* 普通行：接在段落后面，段内换行保留成 <br> */
    flushList(); flushQuote();
    para.push(mdEsc(ln));
  }
  if (fence) out.push('<pre><code>' + fence.body.join('\n') + '</code></pre>');   // 没闭合也照样显示
  flushAll();
  return out.join('');
}
