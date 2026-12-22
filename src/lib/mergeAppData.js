/**
 * 整份帳本的合併（純函式）：本機＋雲端＋上次同步的 base → 兩邊都該變成的樣子。
 *
 * - 生活費明細、刪除紀錄、旅程例外商家：各有自己的規則（syncMerge.js／tripMerchants.js），不需要 base。
 * - 其他（固定支出、分類、旅程、資產、設定…）：三方合併。以前是整包覆蓋，
 *   本機還沒上傳的修改只要遇到 GAS 先寫入一筆刷卡就會被洗掉。
 */
import { mergeLifeExpenses, mergeDeletedIds, purgePreAprilManualExpenses } from './syncMerge.js';
import { mergeTripExcludes } from './tripMerchants.js';
import { merge2, merge3, mergeCollection } from './threeWayMerge.js';

const OWN_RULES = ['lifeExpenses', 'deletedImportIds', 'tripExcludeMerchants', 'tripRulesV2At'];
const EMPTY_CHECK = ['items', 'lifeExpenses', 'trips', 'projects', 'wealthHoldings', 'wealthBankAccounts'];
// 舊版 App 不會還原這幾項，一上傳就把雲端的蓋成空的 → 雲端是空的不代表使用者清除
// （新版清除預設薪資會存 { cleared: true }，分得出來）
const OLD_APP_BLANKS = ['defaultSalary', 'dailyExpenses', 'appIdentity'];
const rowsOf = v => (Array.isArray(v) ? v : []);

/** 自訂圖示是幾百 KB 的圖片字串，base 只存指紋，夠用來判斷有沒有改過 */
function fingerprint(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `#${s.length}-${(h >>> 0).toString(36)}`;
}
function maskIcon(settings) {
  const icon = settings?.appIdentity?.customIcon;
  if (!icon || icon[0] === '#') return settings;
  return { ...settings, appIdentity: { ...settings.appIdentity, customIcon: fingerprint(icon) } };
}
function unmaskIcon(settings, ...sources) {
  const mark = settings?.appIdentity?.customIcon;
  if (!mark || mark[0] !== '#') return settings;
  const icon = sources.map(s => s?.appIdentity?.customIcon).find(i => i && fingerprint(i) === mark) || null;
  return { ...settings, appIdentity: { ...settings.appIdentity, customIcon: icon } };
}

/** 同步成功後要記住的 base：有自己規則的欄位（含佔空間最多的明細）不用存 */
export function toSyncBase(data) {
  const base = { ...data };
  OWN_RULES.forEach(k => delete base[k]);
  if (base.settings) base.settings = maskIcon(base.settings);
  return base;
}

/**
 * @param {Object|null} base   上次同步成功的內容（toSyncBase 的結果）；null＝第一次
 * @param {Object} local       本機整份
 * @param {Object|null} cloud  雲端整份；null＝雲端沒有這個使用者
 * @param {boolean} preferLocal 沒有 base 又兩邊衝突時用誰
 * @param {boolean} trustLocal  本機資料確認是好的，大量刪除也照做（見 mergeCollection）
 */
export function mergeAppData({ base, local, cloud, preferLocal = false, trustLocal = false, log = () => {} }) {
  if (!cloud) return local;

  const deletedImportIds = mergeDeletedIds(local.deletedImportIds, cloud.deletedImportIds);
  // 雲端明細整份不見（不是少幾筆）→ 沒有可以當準的對象，匯入列也以本機為準
  const cloudLife = rowsOf(cloud.lifeExpenses).length ? cloud.lifeExpenses : rowsOf(local.lifeExpenses);
  const own = {
    deletedImportIds,
    lifeExpenses: purgePreAprilManualExpenses(mergeLifeExpenses(local.lifeExpenses, cloudLife, deletedImportIds)),
    tripExcludeMerchants: mergeTripExcludes(local.tripExcludeMerchants, cloud.tripExcludeMerchants),
    tripRulesV2At: Math.max(local.tripRulesV2At || 0, cloud.tripRulesV2At || 0),
  };

  // 兩邊都沒有的欄位不要憑空補空值，否則會多寫一次雲端
  Object.keys(own).forEach(k => { if (local[k] === undefined && cloud[k] === undefined) delete own[k]; });

  // 新裝置：本機一筆資料都沒有，只有預設分類與空設定 → 全部用雲端，預設值不要混進去
  const freshDevice = !base && EMPTY_CHECK.every(k => !rowsOf(local[k]).length);

  const mergeField = (name, l, c, b) => {
    if (l === undefined) return c;                    // 這版不認識的欄位：雲端的留著
    if (c === undefined) return l;
    if (freshDevice) return c === null ? l : c;
    if (!base) return merge2(l, c, preferLocal);
    return Array.isArray(l) && Array.isArray(c) ? mergeCollection(b, l, c, { name, trustLocal, log }) : merge3(b, l, c);
  };

  const out = {};
  for (const k of new Set([...Object.keys(cloud), ...Object.keys(local)])) {
    if (OWN_RULES.includes(k) || k === 'settings') continue;
    const v = mergeField(k, local[k], cloud[k], base?.[k]);
    if (v !== undefined) out[k] = v;
  }

  const ls = maskIcon(local.settings) || {}, cs = maskIcon(cloud.settings) || {};
  const settings = {};
  for (const k of new Set([...Object.keys(cs), ...Object.keys(ls)])) {
    const b = base?.settings?.[k];
    const blankByOldApp = OLD_APP_BLANKS.includes(k) && (cs[k] === null || (Array.isArray(cs[k]) && !cs[k].length));
    const v = mergeField(k, ls[k], blankByOldApp && b != null ? b : cs[k], b);
    if (v !== undefined) settings[k] = v;
  }
  return { ...out, ...own, settings: unmaskIcon(settings, local.settings, cloud.settings) };
}
