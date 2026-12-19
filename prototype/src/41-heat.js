/* == 41-heat.js == 年视图日历热力图
   职责：heatCounts / heatLevel / heatDaysIn / drawYearHeat
   依赖：01（clamp）/ 08（ctx / W / H / state）/ 12（draw() 里调用 drawYearHeat）/ 全世界的 world / worldRev；共享全局作用域
   ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== ==== */

/* 一张年历：12 行（月）× 31 列（日），每格一个记忆数量。
   点进某一年（state.year 是数字）才出现，挂在画布左下角 —— 不跟相机走，
   所以无论视角怎么转，它都在同一个地方，像一张压在桌面上的台历。 */
const HEAT = {
  rev: -1, y: null,
  days: null,           // Int16Array(12*31)，下标 = 月*31 + 日
  total: 0, on: 0       // 总条数 / 有记忆的天数
};

const HEAT_STEP = 8.5;  // 格子边长 + 间隙
const HEAT_LAB = 26;    // 左侧月份标签宽度

/* 这一年每个格子有几条。缓存键 = worldRev + 年份：世界一变就重算 */
function heatCounts(y) {
  const rev = typeof worldRev === 'number' ? worldRev : 0;
  if (HEAT.rev === rev && HEAT.y === y && HEAT.days) return HEAT;
  const days = new Int16Array(12 * 31);
  let total = 0, on = 0;
  for (const mo of world.months) {
    if (mo.y !== y) continue;
    for (const en of mo.entries) {
      const mi = clamp(Math.round(en.m) - 1, 0, 11);
      const di = clamp(Math.round(en.d) - 1, 0, 30);
      const k = mi * 31 + di;
      if (!days[k]) on++;
      if (days[k] < 32000) days[k] += 1;
      total += 1;
    }
  }
  HEAT.rev = rev; HEAT.y = y; HEAT.days = days; HEAT.total = total; HEAT.on = on;
  return HEAT;
}

/* 0 空 / 1 一条 / 2 两条 / 3 三五条 / 4 更多 —— 越密越暖 */
function heatLevel(n) { return n <= 0 ? 0 : n === 1 ? 1 : n === 2 ? 2 : n <= 4 ? 3 : 4; }

/* 这个月有几天（闰年也跟着对） */
function heatDaysIn(y, m1) { return new Date(y, m1, 0).getDate(); }

function drawYearHeat() {
  if (state.scene !== 'spiral') return;
  const y = state.year;
  if (typeof y !== 'number') return;

  const S = heatCounts(y);
  const w = HEAT_LAB + 31 * HEAT_STEP + 14;
  const h = 32 + 12 * HEAT_STEP + 12;
  const x0 = 20;
  const y0 = H - h - 20;
  if (y0 < 52 || W < w + 40) return;          // 窗口太小就别挤了

  // 底板
  gRound(ctx, x0, y0, w, h, 10);
  ctx.fillStyle = 'rgba(10,16,28,.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.10)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 标题
  ctx.font = '600 11px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,.74)';
  ctx.fillText(String(y) + ' 年 · ' + S.total + ' 条 / ' + S.on + ' 天', x0 + 12, y0 + 17);

  // 月份标签
  ctx.font = '500 9px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,.34)';
  const gy = y0 + 28;
  for (let m = 1; m <= 12; m++) {
    ctx.fillText(String(m), x0 + 10, gy + (m - 1) * HEAT_STEP + HEAT_STEP / 2);
  }

  // 格子
  const gx = x0 + HEAT_LAB;
  const now = new Date();
  const isThisYear = now.getFullYear() === y;
  const tm = now.getMonth(), td = now.getDate();
  for (let m = 1; m <= 12; m++) {
    const last = heatDaysIn(y, m);
    for (let d = 1; d <= last; d++) {
      const n = S.days[(m - 1) * 31 + (d - 1)];
      const lv = heatLevel(n);
      const cx = gx + (d - 1) * HEAT_STEP;
      const cy = gy + (m - 1) * HEAT_STEP;
      ctx.beginPath();
      ctx.rect(cx + 0.5, cy + 0.5, HEAT_STEP - 2, HEAT_STEP - 2);
      if (!lv) {
        ctx.fillStyle = 'rgba(255,255,255,.055)';
      } else {
        const al = 0.24 + 0.16 * lv;
        ctx.fillStyle = 'hsl(28, 92%, ' + (62 + lv * 4) + '%, ' + al.toFixed(3) + ')';
      }
      ctx.fill();
      if (isThisYear && m - 1 === tm && d === td) {
        ctx.strokeStyle = 'rgba(255,255,255,.85)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }
}

/* 面板尺寸（测试与将来的拾取共用；别在绘制里各写一份魔数） */
function heatPanelSize() {
  return { w: HEAT_LAB + 31 * HEAT_STEP + 14, h: 32 + 12 * HEAT_STEP + 12 };
}
