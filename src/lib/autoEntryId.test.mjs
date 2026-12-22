/** 零依賴測試：node src/lib/autoEntryId.test.mjs —— 兩台裝置各自自動補薪資時不能變兩筆 */
import assert from 'node:assert';
import { autoEntryId, canAutoFillMonth } from './salarySchedule.js';
import { mergeLifeExpenses } from './syncMerge.js';
let failed = 0;
const test = (name, fn) => { try { fn(); console.log('  ✅ ' + name); } catch (e) { failed++; console.log('  ❌ ' + name + ' → ' + e.message); } };
test('同一個月在兩台裝置產生相同 id，合併後只有一筆', () => {
  const row = () => ({ id: autoEntryId('salary', '2027-01', []), amount: 1 });
  assert.equal(mergeLifeExpenses([row()], [row()]).length, 1);
});
test('不同月份 id 不同', () => assert.notEqual(autoEntryId('salary', '2027-01', []), autoEntryId('salary', '2027-02', [])));
const deleted = [autoEntryId('salary', '2027-01', [])];
test('使用者刪過這個月的 → 不再自動補', () => assert.equal(autoEntryId('salary', '2027-01', deleted), null));
test('刪過但使用者剛重新儲存薪資設定 → 補，用隨機 id（固定 id 會被刪除紀錄擋掉）', () => {
  assert.equal(autoEntryId('salary', '2027-01', deleted, { force: true, randomId: () => 'rand' }), 'rand');
});
test('自動補記只到本月：過去與本月可以，未來月份（含跨年）不行', () => {
  assert.equal(canAutoFillMonth('2026-11', '2026-12'), true);
  assert.equal(canAutoFillMonth('2026-12', '2026-12'), true);
  assert.equal(canAutoFillMonth('2027-01', '2026-12'), false);
  assert.equal(canAutoFillMonth('2030-08', '2026-12'), false);
});
if (failed) process.exit(1);
console.log('全部通過 ✅');
