/**
 * 零依賴測試：node src/lib/mergeAppData.test.mjs
 * 整份帳本的合併（本機＋雲端＋上次同步的 base）。
 */
import assert from 'node:assert';
import { mergeAppData, toSyncBase } from './mergeAppData.js';

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✅ ' + name); }
  catch (e) { failed++; console.log('  ❌ ' + name + ' → ' + e.message); }
};
const clone = v => structuredClone(v);
const book = () => ({
  items: [{ id: 'i1', name: 'Netflix', amount: 390 }],
  categories: [{ id: 'cat_ent', name: '娛樂' }],
  lifeExpenses: [{ id: 'm1', type: 'expense', amount: 100, date: '2026-12-01', categoryId: 'x', note: '舊' }],
  deletedImportIds: [], merchantRules: { a: 'x' }, trips: [], tripExcludeMerchants: {}, tripRulesV2At: 1, projects: [],
  settings: { theme: 'light', estimatedIncome: '0', wealthParams: null, defaultSalary: { amount: 54000, day: 5 }, dailyExpenses: [], appIdentity: null },
});
const run = (edit = {}) => {
  const base = book(), local = book(), cloud = book();
  edit.local?.(local); edit.cloud?.(cloud);
  return mergeAppData({ base: toSyncBase(base), local, cloud });
};

console.log('\n[有 base]');
test('本機改了固定支出與旅程、GAS 同時寫入刷卡 → 三樣都在', () => {
  const out = run({
    local: l => { l.items[0].amount = 490; l.trips.push({ id: 'tr1', name: '東京' }); },
    cloud: c => { c.lifeExpenses.push({ id: 'live_1', type: 'expense', amount: 55, date: '2026-12-02' }); },
  });
  assert.equal(out.items[0].amount, 490);
  assert.equal(out.trips.length, 1);
  assert.ok(out.lifeExpenses.some(e => e.id === 'live_1'));
});
test('別台改了備註（較晚）→ 用別台的，本機另外記的那筆也在', () => {
  const out = run({
    local: l => l.lifeExpenses.push({ id: 'm2', type: 'expense', amount: 5, date: '2026-12-02' }),
    cloud: c => Object.assign(c.lifeExpenses[0], { note: '新', _editedAt: 9 }),
  });
  assert.equal(out.lifeExpenses.find(e => e.id === 'm1').note, '新');
  assert.ok(out.lifeExpenses.some(e => e.id === 'm2'));
});
test('別台清除預設薪資 → 這台也清掉', () => assert.deepEqual(run({ cloud: c => { c.settings.defaultSalary = { cleared: true }; } }).settings.defaultSalary, { cleared: true }));
test('舊版 App 把雲端的預設薪資蓋成空的 → 不當成清除，補回去', () => {
  assert.equal(run({ cloud: c => { c.settings.defaultSalary = null; } }).settings.defaultSalary.amount, 54000);
});
test('雲端改了商家規則、本機沒動 → 用雲端的（以前本機永遠蓋回）', () => assert.deepEqual(run({ cloud: c => { c.merchantRules.a = 'y'; } }).merchantRules, { a: 'y' }));
test('刪除紀錄取聯集，兩邊刪的都不會復活', () => {
  const out = run({ local: l => { l.lifeExpenses = []; l.deletedImportIds = ['m1']; } });
  assert.deepEqual(out.lifeExpenses, []);
  assert.deepEqual(out.deletedImportIds, ['m1']);
});
test('雲端有這版不認識的欄位 → 留著（最外層與 settings）', () => {
  const out = run({ cloud: c => { c.future = [1]; c.settings.next = 'v'; }, local: l => { l.items[0].amount = 1; } });
  assert.deepEqual(out.future, [1]);
  assert.equal(out.settings.next, 'v');
});
test('雲端明細整份不見 → 本機的匯入列不跟著消失', () => {
  const imported = [1, 2, 3].map(i => ({ id: 'gmail_' + i, amount: i, date: '2026-12-01' }));
  const out = run({ local: l => l.lifeExpenses.push(...clone(imported)), cloud: c => { c.lifeExpenses = []; } });
  assert.equal(out.lifeExpenses.length, 4);
});
test('自訂圖示不存進 base，但只有一邊改時仍認得出來', () => {
  const icon = 'data:image/png;base64,' + 'A'.repeat(5000), icon2 = 'data:image/png;base64,' + 'B'.repeat(5000);
  const b = book(); b.settings.appIdentity = { themeColor: '#111', customIcon: icon };
  const base = toSyncBase(b);
  assert.ok(JSON.stringify(base).length < 3000);
  const local = clone(b), cloud = clone(b); cloud.settings.appIdentity.customIcon = icon2;
  assert.equal(mergeAppData({ base, local, cloud }).settings.appIdentity.customIcon, icon2);
});
test('base 不含明細（省本機空間）', () => assert.equal(toSyncBase(book()).lifeExpenses, undefined));
test('合併兩次結果一樣（不會一直重複上傳）', () => {
  const base = toSyncBase(book()), local = book(), cloud = book();
  local.lifeExpenses.push({ id: 'm9', amount: 1, date: '2026-12-09' }); cloud.lifeExpenses.unshift({ id: 'live_9', amount: 2, date: '2026-12-09' });
  const once = mergeAppData({ base, local, cloud });
  assert.deepEqual(mergeAppData({ base: toSyncBase(once), local: once, cloud: once }), once);
});

console.log('\n[沒有 base：第一次用新版，或新裝置]');
test('新裝置（本機空的）→ 整份用雲端，預設薪資不會被清掉，刪過的預設分類不復活', () => {
  const local = { ...book(), items: [], lifeExpenses: [], categories: [{ id: 'cat_old', name: '預設' }], settings: { ...book().settings, defaultSalary: null } };
  const out = mergeAppData({ base: null, local, cloud: book(), preferLocal: true });
  assert.deepEqual(out.settings.defaultSalary, { amount: 54000, day: 5 });
  assert.deepEqual(out.categories, [{ id: 'cat_ent', name: '娛樂' }]);
  assert.equal(out.items.length, 1);
});
test('手機有預設薪資、雲端已被清空 → 補回雲端', () => {
  const cloud = book(); cloud.settings.defaultSalary = null;
  assert.equal(mergeAppData({ base: null, local: book(), cloud, preferLocal: false }).settings.defaultSalary.amount, 54000);
});
test('兩邊各有獨有的固定支出 → 都留，不靜默刪除', () => {
  const local = book(), cloud = book(); local.items.push({ id: 'l' }); cloud.items.push({ id: 'c' });
  assert.deepEqual(mergeAppData({ base: null, local, cloud, preferLocal: false }).items.map(i => i.id).sort(), ['c', 'i1', 'l']);
});
test('商家規則衝突 → 依優先方，不再永遠本機贏', () => {
  const local = book(), cloud = book(); cloud.merchantRules = { a: 'new', b: 'y' }; local.merchantRules = { a: 'x', c: 'z' };
  assert.deepEqual(mergeAppData({ base: null, local, cloud, preferLocal: false }).merchantRules, { a: 'new', b: 'y', c: 'z' });
});
test('雲端還沒有資料 → 用本機', () => assert.deepEqual(mergeAppData({ base: null, local: book(), cloud: null }), book()));

console.log(`\n通過 ${passed} / 失敗 ${failed}`);
if (failed > 0) process.exit(1);
console.log('全部通過 ✅');
