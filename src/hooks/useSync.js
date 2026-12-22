import { useEffect, useRef, useCallback } from 'react';
import { supabase } from '../lib/supabaseClient';
import { useAppStore, isLocalSaveHealthy } from '../store/appStore';
import { createSyncEngine } from '../lib/syncEngine';
import {
  SALARY_DEFAULT_KEY, DAILY_EXP_KEY, APP_IDENTITY_KEY, SYNC_BASE_KEY, LAST_SYNC_OK_KEY, LEDGER_OWNER_KEY,
} from '../lib/constants';

// 每次連線最多等這麼久；超過就算逾時，App 照常用本機資料，設定頁可按「重試」
const REQUEST_TIMEOUT_MS = 15000;
const DEBOUNCE_MS = 1500;

const readJson = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};

/** 本機整份帳本（跟雲端 app_data 同一個形狀） */
function exportState(store) {
  return {
    items:                store.items,
    categories:           store.categories,
    lifeExpenses:         store.lifeExpenses,
    deletedImportIds:     store.deletedImportIds,
    lifeCategories:       store.lifeCategories,
    lifeIncomeCategories: store.lifeIncomeCategories,
    lifeBudgets:          store.lifeBudgets,
    merchantRules:        store.merchantRules,
    trips:                store.trips,
    tripExcludeMerchants: store.tripExcludeMerchants,
    tripRulesV2At:        store.tripRulesV2At,
    projects:             store.projects,
    projectExpenses:      store.projectExpenses,
    projectCategories:    store.projectCategories,
    wealthHoldings:       store.wealthHoldings,
    wealthBankAccounts:   store.wealthBankAccounts,
    settings: {
      estimatedIncome: store.estimatedIncome,
      wealthParams:    store.wealthParams,
      defaultSalary:   readJson(SALARY_DEFAULT_KEY, null),
      dailyExpenses:   readJson(DAILY_EXP_KEY, []),
      appIdentity:     readJson(APP_IDENTITY_KEY, null),
      theme:           store.theme,
    },
  };
}

/** 帶逾時的 Supabase 請求；失敗一律丟例外，絕不回傳空資料當成「雲端沒東西」 */
async function request(build) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const { data, error } = await build(ctrl.signal);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return data;
  } catch (e) {
    if (ctrl.signal.aborted) e.userMessage = '連線逾時，稍後會再試';
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function createEngineFor(userId) {
  return createSyncEngine({
    read: () => request(signal => supabase
      .from('user_backups').select('app_data, updated_at').eq('user_id', userId)
      .abortSignal(signal).maybeSingle()),

    // 只在雲端還是剛讀到的那一版時才寫得進去；回傳 false＝被 GAS 或別台搶先，要重讀重合併
    write: async (appData, prevUpdatedAt) => {
      const row = { app_data: appData, updated_at: new Date().toISOString() };
      if (prevUpdatedAt === null) {
        try {
          await request(signal => supabase.from('user_backups').insert({ user_id: userId, ...row }).abortSignal(signal));
          return true;
        } catch (e) {
          if (e.code === '23505') return false;   // 別台剛建立
          throw e;
        }
      }
      const updated = await request(signal => supabase
        .from('user_backups').update(row).eq('user_id', userId).eq('updated_at', prevUpdatedAt)
        .select('updated_at').abortSignal(signal));
      return updated.length > 0;
    },

    getLocal:    () => exportState(useAppStore.getState()),
    applyMerged: data => useAppStore.getState().loadFromCloud(data),

    loadBase: () => {
      const saved = readJson(SYNC_BASE_KEY, null);
      return saved?.userId === userId ? saved.data : null;
    },
    saveBase: data => {
      // 本機帳本沒存成功時不能留 base：重開後舊帳本配新 base，會被誤認成「剛改回舊的」
      if (!isLocalSaveHealthy()) { localStorage.removeItem(SYNC_BASE_KEY); return; }
      try { localStorage.setItem(SYNC_BASE_KEY, JSON.stringify({ userId, data })); }
      catch { localStorage.removeItem(SYNC_BASE_KEY); }
    },

    // 還沒有 base（剛升級）時：同步過、而且本機較晚改，衝突才用本機
    preferLocal: row => !!localStorage.getItem(LAST_SYNC_OK_KEY)
      && Number(localStorage.getItem('last_local_update') || 0) > new Date(row?.updated_at || 0).getTime(),

    onStatus: (state, message) => useAppStore.getState().setSyncStatus(state, message),
  });
}

export function useSync() {
  const lastLocalUpdate = useAppStore(s => s.lastLocalUpdate);
  const syncRequest     = useAppStore(s => s.syncRequest);
  const engineRef = useRef(null);   // { userId, engine }
  const syncTimer = useRef(null);

  // foreground：開 App、切回前景、按「立即同步」時顯示同步中；背景自動上傳不顯示
  const syncNow = useCallback(async ({ foreground = false } = {}) => {
    clearTimeout(syncTimer.current);
    syncTimer.current = null;
    const { currentUser, setBootstrapping, setIsSyncing, setSyncStatus } = useAppStore.getState();
    if (!currentUser) return;
    if (!navigator.onLine) {
      // 離線開 App：別讓開場遮罩一直擋著，連上網路時 online 事件會再同步一次
      setBootstrapping(false);
      setSyncStatus('offline');
      return;
    }
    // 本機是另一個帳號的帳本：合併會把兩個人的帳混在一起，也不自動清掉，先停下來
    const owner = localStorage.getItem(LEDGER_OWNER_KEY);
    const { items, lifeExpenses } = useAppStore.getState();
    if (owner && owner !== currentUser.id && (items.length || lifeExpenses.length)) {
      setBootstrapping(false);
      setSyncStatus('error', '這台存的是另一個帳號的帳本，已暫停同步');
      return;
    }
    if (engineRef.current?.userId !== currentUser.id) {
      engineRef.current?.engine.stop();
      engineRef.current = { userId: currentUser.id, engine: createEngineFor(currentUser.id) };
    }
    if (foreground) setIsSyncing(true);
    try {
      const { ok } = await engineRef.current.engine.sync();
      if (ok) {
        localStorage.setItem(LEDGER_OWNER_KEY, currentUser.id);
        useAppStore.getState().migrateTripRules();   // 有移轉到資料會蓋時間戳，自動再同步
      }
    } finally {
      if (foreground) setIsSyncing(false);
      setBootstrapping(false);
    }
  }, []);

  // 本機有修改（時間戳變動）→ 停手 1.5 秒後同步
  useEffect(() => {
    if (!(lastLocalUpdate > 0)) return;
    clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(syncNow, DEBOUNCE_MS);
  }, [lastLocalUpdate, syncNow]);

  // 設定頁「立即同步／重試」
  useEffect(() => {
    if (syncRequest > 0) syncNow({ foreground: true });
  }, [syncRequest, syncNow]);

  // ── auth listener ──────────────────────────────────────────────────────
  useEffect(() => {
    const { setCurrentUser, setBootstrapping } = useAppStore.getState();
    const foregroundSync = () => syncNow({ foreground: true });
    const setUser = user => {
      setCurrentUser(user);
      if (!user && engineRef.current) { engineRef.current.engine.stop(); engineRef.current = null; }
    };

    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user || null);
      if (session?.user) foregroundSync();
      else { setBootstrapping(false); useAppStore.getState().setLedgerReady(); }
    }).catch(() => setBootstrapping(false));

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // 離線開 App 時登入狀態可能晚點才恢復，不一定是 SIGNED_IN
      const appeared = !!session?.user && !useAppStore.getState().currentUser;
      setUser(session?.user || null);
      if (event === 'SIGNED_IN' || appeared) foregroundSync();
    });

    window.addEventListener('online', foregroundSync);

    // PWA 從背景切回前景 → 同步一次，剛用 Apple Pay 記的即時帳才看得到（最多每 30 秒一次）
    let lastVisibleSync = 0;
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (syncTimer.current) syncNow();   // 剛記完就切走：不等 1.5 秒，馬上上傳
        return;
      }
      // 上次沒成功（例如切走時上傳被系統中斷）就不等冷卻，馬上重試
      const failed = ['error', 'offline'].includes(useAppStore.getState().syncStatus.state);
      if (!failed && Date.now() - lastVisibleSync < 30000) return;
      lastVisibleSync = Date.now();
      foregroundSync();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      subscription.unsubscribe();
      window.removeEventListener('online', foregroundSync);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [syncNow]);
}
