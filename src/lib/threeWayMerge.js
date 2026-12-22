/**
 * 三方合併（純函式，零依賴，可單元測試）。
 *
 * base＝上次同步成功時的內容。本機跟 base 一樣 → 這台沒改，用雲端；雲端跟 base 一樣 → 別人沒改，用本機；
 * 兩邊都改 → 有 id 的清單逐筆、物件逐欄往下合併，到最小單位還是衝突才以本機為準。
 * 刪除也由 base 推得（base 有、這邊沒有＝這邊刪的），不需要另外記刪除紀錄。
 */

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isRows = v => Array.isArray(v) && v.every(x => isObj(x) && x.id != null);

/** 內容相等：不看欄位順序（雲端 jsonb 會重排），undefined 視為沒有這個欄位 */
export function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => deepEqual(a[k], b[k]));
}

const byId = rows => new Map(rows.map(r => [r.id, r]));

function mergeRows(base, local, cloud) {
  const b = byId(base), l = byId(local), c = byId(cloud);
  // 順序：本機重排過就照本機，否則照雲端；另一邊多出來的接在後面
  const common = base.filter(r => l.has(r.id)).map(r => r.id);
  const localOrder = local.filter(r => b.has(r.id)).map(r => r.id);
  const reordered = common.some((id, i) => id !== localOrder[i]);
  const order = new Set((reordered ? [...local, ...cloud] : [...cloud, ...local]).map(r => r.id));
  const out = [];
  for (const id of order) {
    const [bv, lv, cv] = [b.get(id), l.get(id), c.get(id)];
    if (lv && cv) out.push(merge3(bv, lv, cv));
    else {
      const left = lv || cv;
      // 一邊沒有：base 有而且另一邊沒再改過 → 是被刪掉的；否則是新增的，或刪除撞上修改（保留修改）
      if (!(bv && deepEqual(bv, left))) out.push(left);
    }
  }
  return out;
}

export function merge3(base, local, cloud) {
  if (deepEqual(local, cloud)) return local;
  if (deepEqual(local, base)) return cloud;
  if (deepEqual(cloud, base)) return local;
  if (isRows(local) && isRows(cloud)) return mergeRows(isRows(base) ? base : [], local, cloud);
  if (isObj(local) && isObj(cloud)) {
    const b = isObj(base) ? base : {};
    const out = {};
    for (const k of new Set([...Object.keys(cloud), ...Object.keys(local)])) {
      const v = merge3(b[k], local[k], cloud[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return local;
}

const isBlank = v => v == null || v === '' || v === 0 || v === '0'
  || (Array.isArray(v) ? v.length === 0 : isObj(v) && Object.keys(v).length === 0);

/** 沒有 base 時分不出「新增」與「刪除」：兩邊獨有的都留，同一筆才依 preferLocal 選；空的一律讓給有資料的 */
export function merge2(local, cloud, preferLocal) {
  if (deepEqual(local, cloud)) return local;
  if (isBlank(local)) return isBlank(cloud) && preferLocal && local !== undefined ? local : cloud;
  if (isBlank(cloud)) return local;
  if (isRows(local) && isRows(cloud)) {
    const [first, second] = preferLocal ? [local, cloud] : [cloud, local];
    const seen = new Set(first.map(r => r.id));
    return [...first, ...second.filter(r => !seen.has(r.id))];
  }
  if (isObj(local) && isObj(cloud)) {
    const out = {};
    for (const k of new Set([...Object.keys(cloud), ...Object.keys(local)])) {
      const v = merge2(local[k], cloud[k], preferLocal);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return preferLocal ? local : cloud;
}

/**
 * 整份清單的三方合併，外加量級保護：某一邊一次少掉 3 筆以上且超過 base 的一半，
 * 多半是資料毀損或舊版 App 整份蓋掉，不是使用者刪的 → 不採信那邊的刪除。
 * trustLocal：已確認本機資料是好的（這次開 App 同步成功過），本機的刪除一律照做。
 */
export function mergeCollection(base, local, cloud, { name = '清單', trustLocal = false, log = () => {} } = {}) {
  const b = isRows(base) ? base : [];
  const restoreIfMassLoss = (rows, side) => {
    if (!isRows(rows)) return rows;
    const have = new Set(rows.map(r => r.id));
    const gone = b.filter(r => !have.has(r.id));
    if (gone.length < 3 || gone.length <= b.length / 2) return rows;
    log(`[同步] ${name}：${side}一次少了 ${gone.length}/${b.length} 筆，視為異常，不當成刪除`);
    return [...rows, ...gone];
  };
  return merge3(b, trustLocal ? local : restoreIfMassLoss(local, '本機'), restoreIfMassLoss(cloud, '雲端'));
}
