/**
 * 零依賴測試：node src/lib/syncEngine.test.mjs
 * 同步流程：讀雲端 → 合併 → 有差異才寫回；寫回前雲端被別人改過就重來。
 */
import assert from 'node:assert';
import { createSyncEngine } from './syncEngine.js';

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✅ ' + name); }
  catch (e) { failed++; console.log('  ❌ ' + name + ' → ' + e.message); }
};
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
const life = id => ({ id, type: 'expense', amount: 1, date: '2026-12-01' });
const book = (over = {}) => ({ items: [{ id: 'i1', amount: 390 }], lifeExpenses: [life('m1')], trips: [], projects: [], deletedImportIds: [], merchantRules: {}, settings: {}, ...over });

/** 假雲端＋假裝置；寫入帶條件（updated_at 沒變才寫得進去），跟正式的一樣 */
function world(cloudData, localData) {
  const w = { row: cloudData ? { app_data: structuredClone(cloudData), updated_at: 't0' } : null, n: 0, reads: 0, writes: 0, local: structuredClone(localData), base: null, statuses: [] };
  w.gasWrite = fn => { fn(w.row.app_data); w.row.updated_at = 'g' + (++w.n); };
  w.remake = () => createSyncEngine({
    read: async () => { w.reads++; await tick(); const r = structuredClone(w.row); await w.afterRead?.(); return r; },
    write: async (data, prev) => {
      await w.beforeWrite?.(); await tick();
      if ((w.row?.updated_at ?? null) !== prev) return false;
      w.writes++; w.row = { app_data: structuredClone(data), updated_at: 'w' + (++w.n) }; return true;
    },
    getLocal: () => structuredClone(w.local), applyMerged: d => { w.local = structuredClone(d); },
    loadBase: () => w.base, saveBase: b => { w.base = b; }, onStatus: (s, m) => w.statuses.push([s, m]), log: () => {},
  });
  w.engine = w.remake();
  return w;
}

console.log('\n[syncEngine]');
await test('沒有任何差異 → 只讀不寫', async () => {
  const w = world(book(), book()); await w.engine.sync();
  assert.equal(w.writes, 0); assert.equal(w.statuses.at(-1)[0], 'ok');
});
await test('只有本機才有的手動列 → 會上傳', async () => {
  const w = world(book(), book({ lifeExpenses: [life('m1'), life('m2')] })); await w.engine.sync();
  assert.ok(w.row.app_data.lifeExpenses.some(e => e.id === 'm2'));
});
await test('推送途中又記一筆 → 那筆也會上傳', async () => {
  const w = world(book(), book()); await w.engine.sync();
  w.local.lifeExpenses.push(life('A')); const p = w.engine.sync(); await tick(8);
  w.local.lifeExpenses.push(life('B')); w.engine.sync(); await p;
  assert.ok(['A', 'B'].every(id => w.row.app_data.lifeExpenses.some(e => e.id === id)));
  assert.ok(['A', 'B'].every(id => w.local.lifeExpenses.some(e => e.id === id)));
});
await test('讀完到寫入之間 GAS 寫了一筆 → 重讀重合併，兩邊都在', async () => {
  const w = world(book(), book()); await w.engine.sync();
  w.local.items[0].amount = 490; let once = true;
  w.beforeWrite = () => { if (once) { once = false; w.gasWrite(d => d.lifeExpenses.push(life('live_1'))); } };
  await w.engine.sync();
  assert.equal(w.row.app_data.items[0].amount, 490);
  assert.ok(w.row.app_data.lifeExpenses.some(e => e.id === 'live_1'));
  assert.ok(w.local.lifeExpenses.some(e => e.id === 'live_1'));
});
await test('一直撞到別人寫入 → 停下來回報，不強制覆蓋', async () => {
  const w = world(book(), book()); await w.engine.sync();
  w.local.items[0].amount = 490; w.beforeWrite = () => w.gasWrite(() => {});
  const r = await w.engine.sync();
  assert.equal(r.ok, false); assert.equal(w.statuses.at(-1)[0], 'error'); assert.equal(w.writes, 0);
  assert.equal(w.local.items[0].amount, 490);
  w.beforeWrite = null; await w.engine.sync();
  assert.equal(w.row.app_data.items[0].amount, 490);
});
await test('重試期間別台又改了、又刪了 → 用最新的，刪掉的不復活', async () => {
  const w = world(book(), book()); await w.engine.sync();
  w.gasWrite(d => { d.items[0].amount = 200; d.items.push({ id: 'i2', amount: 1 }); });
  w.local.trips.push({ id: 'tr1' }); let once = true;
  w.beforeWrite = () => { if (once) { once = false; w.gasWrite(d => { d.items = [{ id: 'i1', amount: 300 }]; }); } };
  await w.engine.sync();
  assert.deepEqual(w.row.app_data.items, [{ id: 'i1', amount: 300 }]);
  assert.deepEqual(w.local.items, [{ id: 'i1', amount: 300 }]);
  assert.equal(w.row.app_data.trips.length, 1);
});
await test('上傳失敗後別台刪了一筆 → 下次同步不復活，本機的修改還在', async () => {
  const w = world(book(), book()); await w.engine.sync();
  w.gasWrite(d => d.items.push({ id: 'i2', amount: 1 })); w.local.trips.push({ id: 'tr1' });
  w.beforeWrite = () => { throw new Error('斷線'); }; await w.engine.sync(); w.beforeWrite = null;
  w.gasWrite(d => { d.items = d.items.filter(i => i.id !== 'i2'); }); await w.engine.sync();
  assert.deepEqual(w.row.app_data.items.map(i => i.id), ['i1']); assert.equal(w.row.app_data.trips.length, 1);
});
await test('同步過之後，使用者一次刪光多筆 → 真的刪掉', async () => {
  const many = { projectExpenses: [1, 2, 3, 4].map(n => ({ id: 'p' + n })) };
  const w = world(book(many), book(many)); await w.engine.sync();
  w.local.projectExpenses = []; await w.engine.sync();
  assert.equal(w.row.app_data.projectExpenses.length, 0); assert.equal(w.local.projectExpenses.length, 0);
});
await test('剛開 App 就發現本機整份不見（資料毀損）→ 從雲端補回', async () => {
  const many = { projectExpenses: [1, 2, 3, 4].map(n => ({ id: 'p' + n })) };
  const w = world(book(many), book({ projectExpenses: [] }));
  w.base = book(many); w.engine = w.remake(); await w.engine.sync();
  assert.equal(w.local.projectExpenses.length, 4);
});
await test('讀取失敗 → 不寫入、本機不動、base 不動', async () => {
  const w = world(book(), book({ items: [{ id: 'i1', amount: 490 }] })); w.afterRead = () => { throw new Error('斷線'); };
  const r = await w.engine.sync();
  assert.equal(r.ok, false); assert.equal(w.writes, 0); assert.equal(w.local.items[0].amount, 490); assert.equal(w.base, null);
});
await test('失敗之後還能再同步（不會卡住）', async () => {
  const w = world(book(), book({ items: [{ id: 'i1', amount: 490 }, { id: 'i2', amount: 1 }] })); w.afterRead = () => { throw new Error('斷線'); };
  await w.engine.sync(); w.afterRead = null; const r = await w.engine.sync();
  assert.equal(r.ok, true); assert.ok(w.row.app_data.items.some(i => i.id === 'i2'));
});
await test('雲端沒有這個使用者的列 → 建立', async () => {
  const w = world(null, book()); await w.engine.sync();
  assert.equal(w.row.app_data.items.length, 1);
});
await test('登出後，還在路上的同步不會再改本機或雲端', async () => {
  const w = world(book({ lifeExpenses: [life('m1'), life('cloud')] }), book({ lifeExpenses: [life('m1'), life('mine')] })); w.afterRead = () => w.engine.stop();
  await w.engine.sync();
  assert.equal(w.writes, 0); assert.ok(!w.local.lifeExpenses.some(e => e.id === 'cloud'));
});
await test('兩個分頁各自有 base：舊分頁不會把新分頁的修改蓋回', async () => {
  const w = world(book(), book()); await w.engine.sync();
  w.base = 'other-tab';                                    // 另一個分頁改寫了本機儲存的 base
  w.gasWrite(d => { d.items[0].amount = 999; }); await w.engine.sync();
  assert.equal(w.row.app_data.items[0].amount, 999); assert.equal(w.local.items[0].amount, 999);
});

console.log(`\n通過 ${passed} / 失敗 ${failed}`);
if (failed > 0) process.exit(1);
console.log('全部通過 ✅');
