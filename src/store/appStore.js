import { create } from 'zustand';
import {
  STORAGE_KEY, CAT_KEY, LIFE_EXP_KEY, LIFE_CAT_KEY, LIFE_INC_CAT_KEY,
  LIFE_BDG_KEY, PROJECTS_KEY, PROJECT_EXP_KEY, PROJECT_CAT_KEY,
  INCOME_KEY, WEALTH_PARAMS_KEY, WEALTH_HOLDINGS_KEY, WEALTH_BANKS_KEY,
  SALARY_DEFAULT_KEY, DAILY_EXP_KEY, APP_IDENTITY_KEY, PAYMENT_KEY, FIXED_SORT_KEY, THEME_KEY,
  MERCHANT_RULES_KEY, DELETED_IMPORT_KEY, TRIPS_KEY, TRIP_EXCLUDE_KEY, TRIP_RULES_V2_KEY, LAST_SYNC_OK_KEY,
  DEFAULT_CATS, DEFAULT_LIFE_CATS, DEFAULT_LIFE_INC_CATS,
  DEFAULT_PROJECT_CATS, DEFAULT_PAYMENT_METHODS,
} from '../lib/constants';
import { learnCategory } from '../lib/merchantRules';
import { setTripExclusion as setExclusionIn } from '../lib/tripMerchants';
import { withEdit } from '../lib/syncMerge';
import { localYm } from '../lib/nextCharge';
import { getTripContext } from '../lib/trips';
import {
  planTripMigration,
  TRIP_MIGRATION_SNAPSHOT,
  TRIP_MIGRATION_MAX,
} from '../lib/tripMigration';
import { showToast } from '../lib/utils';
import { createSafeSet } from '../lib/safeStorage';
import { deepEqual } from '../lib/threeWayMerge';

// ─── helpers ───────────────────────────────────────────────────────────────
const load  = (key, fallback) => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const safeSet = createSafeSet(localStorage, () =>
  setTimeout(() => showToast('這台裝置的儲存空間滿了，請保持連線讓資料存到雲端', 'error', { duration: 6000 }), 0));
// 記住哪些資料沒存進本機：存不進去時畫面照常更新，但同步的 base 不能跟著存（見 useSync）
const failedKeys = new Set();
const saveRaw = (key, str) => { if (safeSet(key, str)) failedKeys.delete(key); else failedKeys.add(key); };
const save  = (key, val) => saveRaw(key, JSON.stringify(val));
export const isLocalSaveHealthy = () => failedKeys.size === 0;

// 會跟雲端同步的欄位 → 本機儲存的 key
const SYNCED_FIELDS = {
  items: STORAGE_KEY, categories: CAT_KEY,
  lifeExpenses: LIFE_EXP_KEY, deletedImportIds: DELETED_IMPORT_KEY,
  lifeCategories: LIFE_CAT_KEY, lifeIncomeCategories: LIFE_INC_CAT_KEY,
  lifeBudgets: LIFE_BDG_KEY, merchantRules: MERCHANT_RULES_KEY,
  trips: TRIPS_KEY, tripExcludeMerchants: TRIP_EXCLUDE_KEY, tripRulesV2At: TRIP_RULES_V2_KEY,
  projects: PROJECTS_KEY, projectExpenses: PROJECT_EXP_KEY, projectCategories: PROJECT_CAT_KEY,
  wealthHoldings: WEALTH_HOLDINGS_KEY, wealthBankAccounts: WEALTH_BANKS_KEY,
};
const LOCAL_SETTINGS = { defaultSalary: SALARY_DEFAULT_KEY, dailyExpenses: DAILY_EXP_KEY, appIdentity: APP_IDENTITY_KEY };

// 同步偵測是否已有 Supabase 登入 session（key 形如 sb-<ref>-auth-token）。
// 用來決定初始是否顯示開場同步遮罩，避免未登入者也閃一下遮罩。
const hasStoredSupabaseSession = () => {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) return true;
    }
  } catch {}
  return false;
};

// ─── initial state from localStorage ──────────────────────────────────────
const initState = {
  // Sync
  lastLocalUpdate: parseInt(localStorage.getItem('last_local_update') || '0', 10),

  // Fixed expenses
  items:      load(STORAGE_KEY, []),
  categories: load(CAT_KEY, DEFAULT_CATS.map(c => ({ ...c }))),

  // Life expenses
  lifeExpenses:         load(LIFE_EXP_KEY,     []),
  lifeCategories:       load(LIFE_CAT_KEY,     DEFAULT_LIFE_CATS.map(c => ({ ...c }))),
  lifeIncomeCategories: load(LIFE_INC_CAT_KEY, DEFAULT_LIFE_INC_CATS.map(c => ({ ...c }))),
  lifeBudgets:          load(LIFE_BDG_KEY,     {}),
  merchantRules:        load(MERCHANT_RULES_KEY, {}),   // { merchantKey: categoryId }，GAS 匯入時套用
  deletedImportIds:     load(DELETED_IMPORT_KEY, []),   // 使用者刪掉的明細墓碑（手動＋匯入），避免同步/重新匯入讓它復活
  lifeCurrentMonth: localYm(),   // 用本地時間：toISOString 是 UTC，每月 1 號早上 8 點前會變成上個月

  // 旅程：{ id, name, startDate, endDate, currency }；明細用 tripId 或日期歸屬（見 lib/trips.js）
  trips:                load(TRIPS_KEY, []),
  tripExcludeMerchants: load(TRIP_EXCLUDE_KEY, {}),     // 旅程例外商家：{ key: { on, at, label } }
  tripRulesV2At:        load(TRIP_RULES_V2_KEY, 0),     // 旅程規則 v2 移轉完成時間戳（0 = 尚未移轉，多裝置共用）

  // Projects
  projects:           load(PROJECTS_KEY,    []),
  projectExpenses:    load(PROJECT_EXP_KEY, []),
  projectCategories:  load(PROJECT_CAT_KEY, DEFAULT_PROJECT_CATS.map(c => ({ ...c }))),

  // Payments
  paymentMethods: load(PAYMENT_KEY, DEFAULT_PAYMENT_METHODS),

  // Wealth
  wealthHoldings:     load(WEALTH_HOLDINGS_KEY, []),
  wealthBankAccounts: load(WEALTH_BANKS_KEY,    []),
  wealthParams:       load(WEALTH_PARAMS_KEY,   null),

  // Settings
  estimatedIncome: localStorage.getItem(INCOME_KEY) || '0',
  fixedSortMode:   localStorage.getItem(FIXED_SORT_KEY) || 'next',
  theme:           localStorage.getItem(THEME_KEY) || 'light',
  isPrivacyMode:   localStorage.getItem('privacy_mode') === 'true',

  // Auth
  currentUser: null,
  isSyncing:   false,
  // 開場：偵測登入 + 首次拉取雲端資料期間顯示全螢幕遮罩（SyncOverlay 最多顯示 2.5 秒）
  isBootstrapping: hasStoredSupabaseSession(),
  // 雲端同步結果：state 'idle' | 'ok' | 'error' | 'offline'；at＝上次成功時間（存本機，重開還看得到）
  syncStatus: { state: 'idle', at: Number(localStorage.getItem(LAST_SYNC_OK_KEY)) || null, message: '' },
  // 帳本可以放心自動補記了嗎：有登入的話，要這次開 App 跟雲端對過一次才算
  ledgerReady: !hasStoredSupabaseSession(),
  // 每 +1 一次就請 useSync 立刻跟雲端對一次（設定頁的「立即同步／重試」）
  syncRequest: 0,

  // UI
  activeTab: 'life',
  lifePendingCatId: null,
  // 底部導覽中間「＋」：要哪個分頁開新增視窗（'life' | 'fixed'），該分頁開完即清空
  pendingAdd: null,
};

// ─── store ─────────────────────────────────────────────────────────────────
export const useAppStore = create((set, get) => {
  const stamp = () => {
    const now = Date.now();
    saveRaw('last_local_update', now.toString());
    set({ lastLocalUpdate: now });
  };

  return {
    ...initState,

    // ── UI ──
    setActiveTab: (tab) => set({ activeTab: tab }),
    setLifePendingCatId: (id) => set({ lifePendingCatId: id }),
    setPendingAdd: (target) => set({ pendingAdd: target }),

    togglePrivacy: () => {
      const next = !get().isPrivacyMode;
      saveRaw('privacy_mode', String(next));
      set({ isPrivacyMode: next });
    },

    setTheme: (theme) => {
      saveRaw(THEME_KEY, theme);
      set({ theme });
      if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
    },

    // ── Fixed Expenses ──
    setItems: (items) => { save(STORAGE_KEY, items); stamp(); set({ items }); },
    addItem:  (item)  => { const next = [...get().items, item]; save(STORAGE_KEY, next); stamp(); set({ items: next }); },
    updateItem: (id, data) => {
      const next = get().items.map(i => i.id === id ? { ...i, ...data } : i);
      save(STORAGE_KEY, next); stamp(); set({ items: next });
    },
    deleteItem: (id) => {
      const next = get().items.filter(i => i.id !== id);
      save(STORAGE_KEY, next); stamp(); set({ items: next });
    },
    setCategories: (categories) => { save(CAT_KEY, categories); stamp(); set({ categories }); },
    setFixedSortMode: (mode) => { saveRaw(FIXED_SORT_KEY, mode); set({ fixedSortMode: mode }); },

    // ── Life Expenses ──
    setLifeExpenses: (lifeExpenses) => { save(LIFE_EXP_KEY, lifeExpenses); stamp(); set({ lifeExpenses }); },
    addLifeExpense:  (entry) => {
      const next = [...get().lifeExpenses, entry];
      save(LIFE_EXP_KEY, next); stamp(); set({ lifeExpenses: next });
    },
    updateLifeExpense: (id, data) => {
      // 每次編輯都蓋時間戳（手動列也蓋）：GAS 重新匯入保留使用者的版本，跨裝置合併時較晚的編輯優先
      const now = Date.now();
      const next = get().lifeExpenses.map(e => e.id === id ? withEdit(e, data, now) : e);
      save(LIFE_EXP_KEY, next); stamp(); set({ lifeExpenses: next });
    },
    // 多筆各自修改（旅程換算外幣用）：每筆依 id 改「目前」的資料，只存一次；不接受整份清單
    patchLifeExpenses: (patches) => {
      const byId = new Map((patches || []).map(p => [p.id, p.patch]));
      if (!byId.size) return;
      const now = Date.now();
      const next = get().lifeExpenses.map(e => byId.has(e.id) ? withEdit(e, byId.get(e.id), now) : e);
      save(LIFE_EXP_KEY, next); stamp(); set({ lifeExpenses: next });
    },
    deleteLifeExpense: (id) => {
      const removed = get().lifeExpenses.filter(e => e.id === id || e._linkedExpenseId === id).map(e => e.id);
      const next = get().lifeExpenses.filter(e => e.id !== id && e._linkedExpenseId !== id);
      // 每筆刪除都留墓碑：推送前與雲端合併時，手動列取聯集、匯入列以雲端為準，沒墓碑都會被救回
      const tomb = [...new Set([...get().deletedImportIds, id, ...removed])];
      save(DELETED_IMPORT_KEY, tomb); set({ deletedImportIds: tomb });
      save(LIFE_EXP_KEY, next); stamp(); set({ lifeExpenses: next });
    },
    setLifeCategories:       (c) => { save(LIFE_CAT_KEY,     c); stamp(); set({ lifeCategories: c }); },
    setLifeIncomeCategories: (c) => { save(LIFE_INC_CAT_KEY, c); stamp(); set({ lifeIncomeCategories: c }); },
    setLifeBudgets:          (b) => { save(LIFE_BDG_KEY,     b); stamp(); set({ lifeBudgets: b }); },
    setLifeCurrentMonth:     (m) => set({ lifeCurrentMonth: m }),

    /** 改匯入列分類並學習規則（同店其他「其他」一起改）；回傳一起改到的筆數 */
    learnLifeCategory: (id, catId) => {
      const { lifeExpenses, merchantRules, lifeCategories } = get();
      const other = (lifeCategories.find(c => c.name === '其他') || {}).id || 'lc_other';
      const { rows, rules, affected } = learnCategory(lifeExpenses, merchantRules, id, catId, other);
      save(LIFE_EXP_KEY, rows); save(MERCHANT_RULES_KEY, rules); stamp();
      set({ lifeExpenses: rows, merchantRules: rules });
      return affected;
    },

    // ── Trips（單筆新增／修改／刪除，不拿整份清單覆蓋；刪旅程不動明細，掛在上面的 tripId 會自動退回依日期歸屬）──
    addTrip:    (t) => { const next = [...get().trips, t]; save(TRIPS_KEY, next); stamp(); set({ trips: next }); },
    updateTrip: (id, data) => { const next = get().trips.map(t => t.id === id ? { ...t, ...data } : t); save(TRIPS_KEY, next); stamp(); set({ trips: next }); },
    removeTrip: (id) => {
      const next = get().trips.filter(t => t.id !== id);
      console.log(`[trips] 刪除旅程 ${id}，剩 ${next.length} 趟（明細不動）`);
      save(TRIPS_KEY, next); stamp(); set({ trips: next });
    },
    setTripExclusion: (name, on) => {
      const next = setExclusionIn(get().tripExcludeMerchants, name, on);
      if (next === get().tripExcludeMerchants) return;
      save(TRIP_EXCLUDE_KEY, next); stamp(); set({ tripExcludeMerchants: next });
    },
    /** 旅程規則改版一次性移轉：守住舊旅程總額（含快照、上限 200 筆、雲端共用完成標記）；回傳實際寫入筆數 */
    migrateTripRules: () => {
      if (get().tripRulesV2At) return 0;
      const { lifeExpenses, trips, tripExcludeMerchants } = get();
      // 拉完雲端還是沒有任何旅程 → 沒有舊旅程要守，直接標記完成；之後新建的旅程全照新規則
      // （2026-11-27：正式站的東京賞楓早已被舊版同步洗掉，若等到重建才移轉，會用舊規則把台幣帳單鎖進旅程）
      if (!trips?.length) {
        const now = Date.now();
        save(TRIP_RULES_V2_KEY, now); stamp(); set({ tripRulesV2At: now });
        console.log('[trips] 規則改版移轉：沒有任何旅程，直接標記完成');
        return 0;
      }
      const plan = planTripMigration(lifeExpenses, trips, getTripContext(lifeExpenses, tripExcludeMerchants));
      if (plan.length > TRIP_MIGRATION_MAX) {
        console.warn(`[trips] 規則改版移轉中止：${plan.length} 筆超過上限 ${TRIP_MIGRATION_MAX}`);
        showToast('旅程資料移轉筆數異常，已暫停，請回報', 'error');
        return 0;
      }
      if (plan.length > 0) {
        const ids = new Set(plan.map(p => p.id));
        const rows = lifeExpenses.filter(e => ids.has(e.id));
        localStorage.setItem(TRIP_MIGRATION_SNAPSHOT, JSON.stringify({ at: Date.now(), rows }));
        get().patchLifeExpenses(plan.map(p => ({ id: p.id, patch: { tripId: p.tripId } })));
        const counts = new Map();
        plan.forEach(p => counts.set(p.tripId, (counts.get(p.tripId) || 0) + 1));
        const summary = [...counts.entries()]
          .map(([tid, n]) => `${trips.find(t => t.id === tid)?.name || tid} ${n} 筆`)
          .join('、');
        console.log('[trips] 規則改版移轉：' + summary);
      }
      const now = Date.now();
      save(TRIP_RULES_V2_KEY, now);
      stamp();
      set({ tripRulesV2At: now });
      return plan.length;
    },

    // ── Projects ──
    setProjects:          (p) => { save(PROJECTS_KEY,    p); stamp(); set({ projects: p }); },
    setProjectExpenses:   (p) => { save(PROJECT_EXP_KEY, p); stamp(); set({ projectExpenses: p }); },
    setProjectCategories: (p) => { save(PROJECT_CAT_KEY, p); stamp(); set({ projectCategories: p }); },

    // ── Wealth ──
    setWealthHoldings:     (w) => { save(WEALTH_HOLDINGS_KEY, w); stamp(); set({ wealthHoldings: w }); },
    /** 更新股價：只改這幾檔的價格，不拿抓價前的整份持股去蓋（抓價要好幾秒，期間可能剛同步進新持股） */
    patchHoldingPrices: (prices) => {
      if (!Object.keys(prices).length) return;
      const lastUpdated = new Date().toISOString();
      const w = get().wealthHoldings.map(h => prices[h.id] == null ? h : { ...h, lastPrice: prices[h.id], lastUpdated });
      save(WEALTH_HOLDINGS_KEY, w); stamp(); set({ wealthHoldings: w });
    },
    setWealthBankAccounts: (w) => { save(WEALTH_BANKS_KEY,    w); stamp(); set({ wealthBankAccounts: w }); },
    setWealthParams:       (w) => { save(WEALTH_PARAMS_KEY,   w); stamp(); set({ wealthParams: w }); },

    // ── Settings ──
    setEstimatedIncome: (v) => { saveRaw(INCOME_KEY, v); stamp(); set({ estimatedIncome: v }); },
    /** 預設薪資、App 外觀只存本機儲存空間，但要蓋時間戳才會同步；config 傳 null＝清除（留下 cleared 記號，才跟「舊版 App 蓋成空的」分得開） */
    setDefaultSalary: (config) => { save(SALARY_DEFAULT_KEY, config || { cleared: true }); stamp(); },
    setAppIdentity:   (identity) => { save(APP_IDENTITY_KEY, identity); stamp(); },
    setPaymentMethods:  (p) => { save(PAYMENT_KEY, p); stamp(); set({ paymentMethods: p }); },

    // ── Auth ──
    setCurrentUser: (user) => set({ currentUser: user }),
    setIsSyncing:   (v)    => set({ isSyncing: v }),
    setBootstrapping: (v)  => set({ isBootstrapping: v }),
    setLedgerReady:   ()   => set({ ledgerReady: true }),
    setSyncStatus: (state, message = '') => {
      if (state === 'ok') {
        const at = Date.now();
        saveRaw(LAST_SYNC_OK_KEY, String(at));
        set({ syncStatus: { state, at, message: '' }, ledgerReady: true });
      } else {
        set({ syncStatus: { ...get().syncStatus, state, message } });
      }
    },
    requestSync: () => set({ syncRequest: get().syncRequest + 1 }),

    // ── 套用同步合併後（或雲端還原）的整份資料 ──
    // 不蓋時間戳：這不是使用者的修改，蓋了會讓每次拉取都多觸發一次上傳
    loadFromCloud: (data) => {
      const patch = {};
      for (const [field, key] of Object.entries(SYNCED_FIELDS)) {
        if (data[field] === undefined || deepEqual(data[field], get()[field])) continue;
        save(key, data[field]);
        patch[field] = data[field];
      }
      const st = data.settings || {};
      if (st.wealthParams && !deepEqual(st.wealthParams, get().wealthParams)) {
        save(WEALTH_PARAMS_KEY, st.wealthParams); patch.wealthParams = st.wealthParams;
      }
      if (st.estimatedIncome && st.estimatedIncome !== get().estimatedIncome) {
        saveRaw(INCOME_KEY, st.estimatedIncome); patch.estimatedIncome = st.estimatedIncome;
      }
      if (st.theme && st.theme !== get().theme) { saveRaw(THEME_KEY, st.theme); patch.theme = st.theme; }
      // 這三個只存在本機儲存空間；以前漏了還原，新裝置一同步就把雲端的蓋成空的
      for (const [field, key] of Object.entries(LOCAL_SETTINGS)) {
        if (st[field] === undefined) continue;
        if (st[field] === null) localStorage.removeItem(key);
        else save(key, st[field]);
      }
      if (Object.keys(patch).length) set(patch);
    },
  };
});
