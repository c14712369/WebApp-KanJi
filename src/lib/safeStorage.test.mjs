/** 零依賴測試：node src/lib/safeStorage.test.mjs —— 本機空間滿了也不能讓記帳中斷 */
import assert from 'node:assert';
import { createSafeSet } from './safeStorage.js';

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✅ ' + name); }
  catch (e) { failed++; console.log('  ❌ ' + name + ' → ' + e.message); }
};
function fakeStorage(limit, init = {}) {
  const m = new Map(Object.entries(init));
  const size = () => [...m].reduce((s, [k, v]) => s + k.length + v.length, 0);
  return { m, get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => m.get(k) ?? null, removeItem: k => m.delete(k),
    setItem(k, v) { const old = m.get(k); m.set(k, String(v)); if (size() > limit) { old === undefined ? m.delete(k) : m.set(k, old); throw new Error('QuotaExceededError'); } } };
}
console.log('\n[createSafeSet]');
test('空間夠 → 直接寫入', () => { const s = fakeStorage(100); assert.equal(createSafeSet(s)('a', '1'), true); assert.equal(s.getItem('a'), '1'); });
test('空間滿 → 先清匯率／股價快取再寫，帳本資料不動', () => {
  const s = fakeStorage(120, { 'fx_cache_x': 'z'.repeat(60), 'fx_twd_JPY_latest': 'z'.repeat(10), book: '1' });
  assert.equal(createSafeSet(s)('a', 'y'.repeat(80)), true);
  assert.equal(s.getItem('fx_cache_x'), null); assert.equal(s.getItem('book'), '1');
});
test('清完還是不夠 → 回傳 false、通知一次、不丟例外、舊值還在', () => {
  let n = 0; const s = fakeStorage(20, { a: 'old' }); const set = createSafeSet(s, () => n++);
  assert.equal(set('a', 'y'.repeat(80)), false); set('a', 'y'.repeat(80));
  assert.equal(n, 1); assert.equal(s.getItem('a'), 'old');
});
console.log(`\n通過 ${passed} / 失敗 ${failed}`);
if (failed > 0) process.exit(1);
console.log('全部通過 ✅');
