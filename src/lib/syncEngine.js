/**
 * 雲端同步流程（不碰 React 與 Supabase，由外面注入讀寫，可單元測試）。
 *
 * 拉跟推是同一件事：讀雲端 → 跟本機三方合併 → 本機有差就更新 → 雲端有差才寫回。
 * 寫回附帶條件「雲端還是我剛讀到的那版」；中間被 GAS 或別台寫過就重讀重合併，不會互相蓋掉。
 * 同步進行中又有新修改，會接著再跑一輪，不會漏傳。
 */
import { deepEqual } from './threeWayMerge.js';
import { mergeAppData, toSyncBase } from './mergeAppData.js';

const MAX_ATTEMPTS = 4;

export function createSyncEngine({
  read, write, getLocal, applyMerged, loadBase, saveBase,
  preferLocal = () => false, onStatus = () => {}, log = console.log,
}) {
  // base 只在啟動時讀一次，之後放記憶體：同一個瀏覽器開兩個分頁時，
  // 舊分頁若拿到新分頁存的 base，會把自己的舊資料誤認成「剛改的」而蓋回去
  let base = loadBase() || null;
  let running = null, again = false, stopped = false;
  // 這次開 App 同步成功過＝記憶體裡的帳本是好的，之後大量刪除就是使用者刪的，不是檔案毀損
  let localVerified = false;

  const remember = data => { base = toSyncBase(data); saveBase(base); };

  async function once() {
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      let row;
      try { row = await read(); } catch (e) { return fail('讀取雲端失敗', e); }
      if (stopped) return { ok: false };

      // 讀完到套用之間沒有 await，使用者的新修改不會夾在中間被蓋掉
      const local = getLocal();
      const cloud = row?.app_data || null;
      const merged = mergeAppData({ base, local, cloud, preferLocal: preferLocal(row), trustLocal: localVerified, log });
      if (!deepEqual(merged, local)) applyMerged(merged);
      // 本機已經吸收了這版雲端，base 要立刻跟上；等寫入成功才記的話，中途失敗或重試時
      // 會把剛從雲端拿到的內容誤認成「本機改的」，別台之後的修改與刪除就被蓋回來
      if (cloud) remember(cloud);
      if (cloud && deepEqual(merged, cloud)) { remember(merged); return done(false); }

      let written;
      try { written = await write(merged, row?.updated_at ?? null); } catch (e) { return fail('上傳到雲端失敗', e); }
      if (stopped) return { ok: false };
      if (written) { remember(merged); return done(true); }
      log(`[同步] 寫入前雲端已被更新，重新合併（第 ${i + 1} 次）`);
    }
    return fail('雲端正被其他裝置更新，稍後會再試');
  }

  function done(wrote) { localVerified = true; onStatus('ok'); return { ok: true, wrote }; }
  function fail(message, error) {
    if (error) console.error(`[同步] ${message}:`, error.message || error);
    if (!stopped) onStatus('error', error?.userMessage || message);
    return { ok: false };
  }

  return {
    sync() {
      if (running) { again = true; return running; }
      running = (async () => {
        let result;
        try {
          do { again = false; result = await once(); } while (again && result.ok && !stopped);
        } finally { running = null; }
        return result;
      })();
      return running;
    },
    stop() { stopped = true; },
  };
}
