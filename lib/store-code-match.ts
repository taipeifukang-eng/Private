// 匯入檔的門市代號比對：先完全相符，再忽略數字後面的英文，中間有橫線也算（POS 的 0009B 與系統的 0009、0000-D 與總部 0000 視為同一間）。

export interface StoreCodeRow {
  id: string;
  store_code: string | null;
  is_active?: boolean | null;
}

export type StoreCodeMatch = { storeId: string } | { storeId: null; candidates: string[] };

const normalize = (value: unknown) => String(value ?? '').trim().toUpperCase().replace(/\s+/g, '');

/** 0009B、0009-B、0009、9、9.0 → "9"；不是「數字＋英文」的代號回傳 null，只能完全相符。 */
function numericKey(code: string): string | null {
  const match = code.match(/^(\d+)(?:\.0+)?(?:-?[A-Z]+)?$/);
  return match ? String(Number(match[1])) : null;
}

export function createStoreCodeMatcher(stores: StoreCodeRow[]) {
  const exact = new Map<string, string>();
  const byNumber = new Map<string, StoreCodeRow[]>();
  for (const store of stores) {
    const code = normalize(store.store_code);
    if (!code) continue;
    exact.set(code, store.id);
    const key = numericKey(code);
    if (key !== null) byNumber.set(key, [...(byNumber.get(key) || []), store]);
  }

  return (value: unknown): StoreCodeMatch => {
    const code = normalize(value);
    const key = numericKey(code);
    // Excel 會把 0009 讀成 9，補回四碼後再試一次完全相符。
    const padded = /^\d+(\.0+)?$/.test(code) ? String(Number(code)).padStart(4, '0') : code;
    const exactId = exact.get(code) ?? exact.get(padded);
    if (exactId) return { storeId: exactId };

    const all = key === null ? [] : byNumber.get(key) || [];
    const active = all.filter((store) => store.is_active !== false);
    const candidates = active.length > 0 ? active : all;
    if (candidates.length === 1) return { storeId: candidates[0].id };
    return { storeId: null, candidates: candidates.map((store) => normalize(store.store_code)).sort() };
  };
}
