/** 零依賴測試：node src/lib/fixedCost.test.mjs —— 固定支出算在哪個月、一年扣幾次 */
import assert from 'node:assert';
import { calculateExpenseForMonth, calculateExpenseForYear, getFixedLifeMonthly } from './fixedCost.js';
let failed = 0;
const test = (name, fn) => { try { fn(); console.log('  ✅ ' + name); } catch (e) { failed++; console.log('  ❌ ' + name + ' → ' + e.message); } };
const item = (cycle, startDate, o = {}) => ({ cycle, startDate, amount: 100, ...o });
const months = (it, y) => Array.from({ length: 12 }, (_, i) => i + 1).filter(m => calculateExpenseForMonth(it, y, m) > 0);

test('季繳從開始月份起算：2 月開始 → 2、5、8、11 月', () => assert.deepEqual(months(item('quarterly', '2026-02-10'), 2027), [2, 5, 8, 11]));
test('半年繳跨年：12 月開始 → 隔年 6、12 月', () => assert.deepEqual(months(item('half-yearly', '2025-12-16'), 2026), [6, 12]));
test('兩個月一次：2 月開始 → 雙數月', () => assert.deepEqual(months(item('bimonthly', '2026-02-01'), 2026), [2, 4, 6, 8, 10, 12]));
test('1 月開始的季繳維持 1、4、7、10 月', () => assert.deepEqual(months(item('quarterly', '2026-01-05'), 2026), [1, 4, 7, 10]));
test('月底最後一天開始的，當月就要算', () => {
  assert.equal(calculateExpenseForMonth(item('monthly', '2026-10-31'), 2026, 10), 100);
  assert.equal(getFixedLifeMonthly([item('monthly', '2026-10-31', { paymentMethod: 'cash' })], '2026-10'), 100);
});
test('31 號開始的月繳，一整年算 12 次（不會跳過 2 月）', () => assert.equal(calculateExpenseForYear(item('monthly', '2026-01-31'), 2026), 1200));
test('每年 2/29 開始的，平年照算一次', () => assert.equal(calculateExpenseForYear(item('yearly', '2024-02-29'), 2026), 100));
test('結束日早於當期扣款日 → 那期不算；按月加總與按年一致', () => {
  const it = item('half-yearly', '2025-12-16', { endDate: '2026-12-10' });
  assert.deepEqual(months(it, 2026), [6]);
  assert.equal(calculateExpenseForYear(it, 2026), 100);
});
test('開始前、結束後的月份都是 0', () => {
  const it = item('monthly', '2026-03-15', { endDate: '2026-05-20' });
  assert.deepEqual(months(it, 2026), [3, 4, 5]);
});
test('原有規則不變：年繳按月攤提、一次性只算當月', () => {
  assert.equal(calculateExpenseForMonth(item('yearly', '2026-01-01', { amount: 1200 }), 2026, 5), 100);
  assert.deepEqual(months(item('fixed', '2026-05-09'), 2026), [5]);
  assert.equal(calculateExpenseForYear(item('fixed', '2026-05-09'), 2026), 100);
});
if (failed) process.exit(1);
console.log('全部通過 ✅');
