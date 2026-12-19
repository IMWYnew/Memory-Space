/* == 21-impmode.js == 批量导入归到哪一天：按拍摄时间 / 指定日期（原 app.js:3879-4237 的一部分）
   职责：impMode 状态与持久化、'YYYY-MM-DD' 解析、两个模式按钮与日期框的接线
   依赖：01-core（NOW / dateStr / $）、17-editor（draft）；20-import.js 的 quickImport 运行时调它
   ========================================================================== */
/* 批量导入归到哪一天：两种方式，二选一。
     shot = 读每张照片的拍摄时间（EXIF / 文件修改时间），各归各月 —— 默认；
     fix  = 全部归到用户选的那一天，不看拍摄时间（扫老照片、按"今天整理"入库都用它）。
   选择存 localStorage，下次打开面板还是上次那个。 */
const IMP_MODE_KEY = 'mem.importMode';
const impMode = { fixed: false, date: '' };

function impModeLoad() {
  try {
    const raw = localStorage.getItem(IMP_MODE_KEY);
    if (!raw) return;
    const o = JSON.parse(raw);
    impMode.fixed = !!(o && o.fixed);
    if (o && /^\d{4}-\d{2}-\d{2}$/.test(String(o.date || ''))) impMode.date = o.date;
  } catch (e) { /* 存坏了就当没存过 */ }
}
function impModeSave() {
  try { localStorage.setItem(IMP_MODE_KEY, JSON.stringify({ fixed: impMode.fixed, date: impMode.date })); } catch (e) {}
}
/* 'YYYY-MM-DD' → {y,m,d}，不合法返回 null。指定日期这条路不看 EXIF。 */
function impParseDay(iso) {
  const mt = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  if (!mt) return null;
  const y = +mt[1], m = +mt[2], d = +mt[3];
  if (y < 1900 || y > NOW.y + 5 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y: y, m: m, d: d };
}
/* 眼下该用哪种：只有"指定日期"且日期合法，才返回 {y,m,d}；否则 null = 按拍摄时间 */
function impFixedDay() {
  return impMode.fixed ? impParseDay(impMode.date) : null;
}
/* 把选择同步到界面：两个按钮的高亮、日期框的显隐、⚡ 按钮上的字 */
function impModeSync() {
  const shot = $('c-imp-shot'), fix = $('c-imp-fix'), dt = $('c-imp-date'), q = $('c-quick');
  if (shot && shot.classList) shot.classList.toggle('on', !impMode.fixed);
  if (fix && fix.classList) fix.classList.toggle('on', impMode.fixed);
  if (dt) {
    dt.hidden = !impMode.fixed;
    if (impMode.fixed && !dt.value) dt.value = impMode.date || (draft && draft.date) || dateStr(NOW.y, NOW.m, NOW.d);
  }
  if (q) q.textContent = impMode.fixed ? '⚡ 批量导入到选定日期' : '⚡ 批量导入照片';
}
function impModeSet(fixed) {
  impMode.fixed = !!fixed;
  const dt = $('c-imp-date');
  if (impMode.fixed && dt) {
    if (!dt.value) dt.value = impMode.date || (draft && draft.date) || dateStr(NOW.y, NOW.m, NOW.d);
    if (dt.value) impMode.date = dt.value;
  }
  impModeSave();
  impModeSync();
}

/* 「按拍摄时间 / 指定日期」切换 + 日期框 */
$('c-imp-shot').addEventListener('click', () => impModeSet(false));
$('c-imp-fix').addEventListener('click', () => impModeSet(true));
$('c-imp-date').addEventListener('change', e => {
  impMode.date = (e.target && e.target.value) || '';
  impModeSave();
  impModeSync();
});
impModeLoad();
impModeSync();
