// 固定支出金額計算（純函式，零依賴）：每月等值、某月扣多少、一年扣多少。
// 日期一律用 YYYY-MM-DD 字串比較：new Date('YYYY-MM-DD') 是 UTC，台灣會變成早上 8 點，月底開始的會漏算當月。

// 每隔幾個月扣一次款
const MONTH_STEP = { monthly: 1, bimonthly: 2, quarterly: 3, 'half-yearly': 6, yearly: 12 };
const toYm = (year, month) => `${year}-${String(month).padStart(2, '0')}`;

// 項目在該月是否有效（開始月到結束月，含頭尾）
function isActiveInMonth(item, ym) {
  if (item.startDate && item.startDate.slice(0, 7) > ym) return false;
  return !(item.endDate && item.endDate.slice(0, 7) < ym);
}

// 該月是否輪到扣款：從開始月份起每 N 個月一次；當期扣款日已超過結束日就不扣
function isChargeMonth(item, year, month) {
  const step = MONTH_STEP[item.cycle];
  if (!step || !item.startDate) return false;
  const [startYear, startMonth] = item.startDate.split('-').map(Number);
  const since = (year - startYear) * 12 + (month - startMonth);
  if (since < 0 || since % step !== 0) return false;
  return !(item.endDate && getBillingDateForMonth(item, year, month) > item.endDate.slice(0, 10));
}

export function toMonthlyAmount(item) {
  const base = Number(item.originalAmount || item.amount) || 0;
  const rate  = Number(item.exchangeRate) || 1;
  const twd   = base * rate;
  switch (item.cycle) {
    case 'daily':       return twd * (365 / 12);
    case 'weekly':      return twd * (52 / 12);
    case 'monthly':     return twd;
    case 'bimonthly':   return twd / 2;
    case 'quarterly':   return twd / 3;
    case 'half-yearly': return twd / 6;
    case 'yearly':      return twd / 12;
    case 'fixed':       return 0;
    default:            return twd;
  }
}

// 計算某月 (ym = "YYYY-MM") 應計入生活費結餘的固定支出總額。
// 僅納入：付款方式為「現金」、週期為每月、且該月落在項目有效期間內的項目。
// 信用卡項目會透過 Gmail 記帳自動匯入明細（已含在生活支出），故不在此重複計入。
export function getFixedLifeMonthly(items, ym) {
  if (!ym || !Array.isArray(items)) return 0;
  return items.reduce((sum, item) => {
    if (item.paymentMethod !== 'cash' || item.cycle !== 'monthly') return sum;
    if (!isActiveInMonth(item, ym)) return sum;
    return sum + toMonthlyAmount(item);
  }, 0);
}

export function getBillingDateForMonth(item, year, month) {
  if (!item.startDate) return null;
  const startDay = parseInt(item.startDate.split('-')[2], 10);
  const lastDay  = new Date(year, month, 0).getDate();
  const day      = Math.min(startDay, lastDay);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function calculateExpenseForMonth(item, year, month) {
  const ym = toYm(year, month);
  if (!isActiveInMonth(item, ym)) return 0;

  const base = Number(item.amount) || 0;
  const daysInMonth = new Date(year, month, 0).getDate();

  switch (item.cycle) {
    case 'monthly':     return base;
    case 'yearly':      return base / 12;
    case 'fixed':       return item.startDate?.startsWith(ym) ? base : 0;
    case 'bimonthly':
    case 'quarterly':
    case 'half-yearly': return isChargeMonth(item, year, month) ? base : 0;
    case 'daily':       return base * daysInMonth;
    case 'weekly':      return base * (daysInMonth / 7);
    default:            return base;
  }
}

export function calculateExpenseForYear(item, year) {
  const amount = Number(item.amount) || 0;
  if (item.cycle === 'fixed') return item.startDate?.startsWith(`${year}-`) ? amount : 0;
  let total = 0;
  for (let month = 1; month <= 12; month++) {
    if (isChargeMonth(item, year, month)) total += amount;
  }
  return total;
}
