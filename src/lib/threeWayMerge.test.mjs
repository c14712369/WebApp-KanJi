/**
 * 零依賴測試：node src/lib/threeWayMerge.test.mjs
 * 三方合併：base＝上次同步成功時的內容，拿它分辨「誰改過」。
 */
import assert from 'node:assert';
import { deepEqual, merge3, merge2, mergeCollection } from './threeWayMerge.js';

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✅ ' + name); }
  catch (e) { failed++; console.log('  ❌ ' + name + ' → ' + e.message); }
};
const ids = arr => arr.map(x => x.id);

console.log('\n[deepEqual]');
test('欄位順序不同視為相同（雲端 jsonb 會重排）', () => assert.equal(deepEqual({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }), true));
test('undefined 欄位等於沒有這個欄位', () => assert.equal(deepEqual({ a: 1, b: undefined }, { a: 1 }), true));
test('陣列順序不同視為不同', () => assert.equal(deepEqual([1, 2], [2, 1]), false));
test('null 跟空物件不同', () => assert.equal(deepEqual(null, {}), false));

console.log('\n[merge3]');
test('只有本機改 → 用本機', () => assert.equal(merge3(1, 2, 1), 2));
test('只有雲端改 → 用雲端', () => assert.equal(merge3(1, 1, 3), 3));
test('兩邊都改同一個值 → 用本機', () => assert.equal(merge3(1, 2, 3), 2));
test('同一筆兩邊改不同欄位 → 都保留', () => {
  const out = merge3([{ id: 'i1', name: 'N', amount: 390 }], [{ id: 'i1', name: 'N', amount: 490 }], [{ id: 'i1', name: 'Netflix', amount: 390 }]);
  assert.deepEqual(out, [{ id: 'i1', name: 'Netflix', amount: 490 }]);
});
test('兩邊各新增一筆 → 都在', () => assert.deepEqual(ids(merge3([{ id: 'a' }], [{ id: 'a' }, { id: 'l' }], [{ id: 'a' }, { id: 'c' }])).sort(), ['a', 'c', 'l']));
test('本機刪掉、雲端沒動 → 刪掉', () => assert.deepEqual(ids(merge3([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }], [{ id: 'a' }, { id: 'b' }, { id: 'c' }])), ['a', 'c']));
test('雲端刪掉、本機沒動 → 刪掉', () => assert.deepEqual(ids(merge3([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }, { id: 'b' }, { id: 'l' }], [{ id: 'a' }])), ['a', 'l']));
test('一邊刪、另一邊剛改過 → 保留改過的', () => {
  assert.deepEqual(merge3([{ id: 'a', v: 1 }], [], [{ id: 'a', v: 2 }, { id: 'z' }]), [{ id: 'a', v: 2 }, { id: 'z' }]);
});
test('本機重新排序、雲端新增 → 照本機順序，新的接後面', () => {
  assert.deepEqual(ids(merge3([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'a' }], [{ id: 'a' }, { id: 'b' }, { id: 'c' }])), ['b', 'a', 'c']);
});
test('雲端重新排序、本機新增 → 照雲端順序，新的接後面', () => {
  assert.deepEqual(ids(merge3([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }, { id: 'b' }, { id: 'l' }], [{ id: 'b' }, { id: 'a' }])), ['b', 'a', 'l']);
});
test('物件沒有 id → 逐欄合併，刪掉的欄位也算修改', () => {
  assert.deepEqual(merge3({ x: 1, y: 1, z: 1 }, { x: 2, y: 1 }, { x: 1, y: 3, z: 1 }), { x: 2, y: 3 });
});

console.log('\n[merge2：沒有 base 的第一次]');
test('同 id 依優先方，兩邊獨有的都留', () => {
  const l = [{ id: 'a', v: 'L' }, { id: 'l' }], c = [{ id: 'a', v: 'C' }, { id: 'c' }];
  assert.deepEqual(merge2(l, c, true), [{ id: 'a', v: 'L' }, { id: 'l' }, { id: 'c' }]);
  assert.deepEqual(merge2(l, c, false), [{ id: 'a', v: 'C' }, { id: 'c' }, { id: 'l' }]);
});
test('一邊是空的 → 用有資料的那邊，不管誰優先', () => {
  assert.deepEqual(merge2(null, { amount: 5 }, true), { amount: 5 });
  assert.deepEqual(merge2({ amount: 5 }, null, false), { amount: 5 });
  assert.equal(merge2('0', '50000', true), '50000');
});

console.log('\n[mergeCollection：異常大量消失的保護]');
const rows = n => Array.from({ length: n }, (_, i) => ({ id: 'r' + i }));
test('本機整份不見（資料毀損）→ 不當成刪除，並回報', () => {
  const logs = [];
  assert.equal(mergeCollection(rows(6), [], rows(6), { log: m => logs.push(m) }).length, 6);
  assert.equal(logs.length, 1);
});
test('雲端整份不見（舊版 App 蓋掉）→ 本機的留著', () => assert.equal(mergeCollection(rows(6), rows(6), []).length, 6));
test('正常刪一兩筆 → 照刪', () => assert.equal(mergeCollection(rows(6), rows(4), rows(6)).length, 4));
test('只有一筆也刪得掉', () => assert.equal(mergeCollection(rows(1), [], rows(1)).length, 0));
test('不改動傳入的資料', () => {
  const b = rows(6), l = [], c = rows(6); const snap = JSON.stringify([b, l, c]);
  mergeCollection(b, l, c); assert.equal(JSON.stringify([b, l, c]), snap);
});

console.log(`\n通過 ${passed} / 失敗 ${failed}`);
if (failed > 0) process.exit(1);
console.log('全部通過 ✅');
