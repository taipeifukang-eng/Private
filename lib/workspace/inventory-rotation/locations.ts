// 儲位代碼、品號正規化與排除規則。
// locationKey 規則與每日同步工具 tools/inventory-rotation-sync/locations.py 相同，共用測試案例
// tests/fixtures/inventory-rotation-locations.json；改這裡要一起改另一邊。

export const EXCLUDED_PREFIXES: readonly string[] = ["01", "97", "98", "99"];

const DATE_PATTERNS = [
  /^\d{2,4}[./-]\d{1,2}[./-]\d{1,4}$/, // 三段式
  /^\d{2,3}[./-]\d{1,2}$/, // 兩段式，第一段 2～3 碼
  /^20[23]\d[./-](0?[1-9]|1[0-2])$/, // 西元年-月
  /^\d{5,}$/, // 純數字 5 位以上（效期、誤植條碼）
];

/** 回傳儲位代碼；空字串代表未設儲位。 */
export function locationKey(raw: unknown): string {
  const s = String(raw ?? "").normalize("NFKC").replace(/\s+/g, "").toUpperCase();
  if (!s || DATE_PATTERNS.some((p) => p.test(s))) return "";
  return s.match(/^\d{4}(?!\d)/)?.[0] ?? s.slice(0, 20);
}

/** 純數字品號補滿 8 碼（Excel 讀成 3001608 或 3001608.0 也一樣）。 */
export function normalizeProductCode(raw: unknown): string {
  const s = String(raw ?? "").trim();
  return /^\d+(\.0+)?$/.test(s) ? s.replace(/\.0+$/, "").padStart(8, "0") : s;
}

export const isExcludedCode = (code: string) => EXCLUDED_PREFIXES.includes(code.slice(0, 2));
