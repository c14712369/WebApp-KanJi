/**
 * 本機儲存空間滿了（iOS 約 5MB）時，setItem 會丟例外，讓記帳動作整個中斷。
 * 這裡先清掉可以重抓的匯率／股價快取再試一次；還是不行就通知一次、回傳 false，
 * 呼叫端照樣更新畫面上的資料，雲端仍然傳得上去。
 */
const CACHE_PREFIXES = ['fx_cache_', 'fx_twd_'];

export function createSafeSet(storage, onFull = () => {}) {
  let warned = false;
  return (key, value) => {
    try { storage.setItem(key, value); return true; } catch { /* 往下清快取 */ }
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    keys.filter(k => k && CACHE_PREFIXES.some(p => k.startsWith(p))).forEach(k => storage.removeItem(k));
    try { storage.setItem(key, value); return true; } catch (e) {
      console.error('本機儲存空間不足:', key, e?.name || e);
      if (!warned) { warned = true; onFull(); }
      return false;
    }
  };
}
