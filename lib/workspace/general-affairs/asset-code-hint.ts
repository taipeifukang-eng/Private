// F5 設備分類「能不能產生資產編號」提醒（純函式，前端與 vitest 共用，無相依）。
// 對應資料庫 ga_equipment_level2_category_code（supabase/migrations/20260730002830_generate_equipment_asset_code_sequence.sql）：
// 分類必須在第二層或更下層，且「第二層祖先」的代碼要符合 ^[A-Z]{2}[0-9]{2}$（比對前先去空白轉大寫），
// 分類與祖先路徑必須啟用且未刪除。到貨建立設備（DIRECT_ASSET）時才會因此失敗（ASSET_CODE_UNAVAILABLE）。
// 這裡只提醒、不擋儲存。

export const LEVEL2_CODE_PATTERN = /^[A-Z]{2}[0-9]{2}$/;

/** 分類路徑上的一個節點。 */
export type CategoryChainNode = { name?: string | null; code: string | null | undefined; is_active?: boolean | null };

export type AssetCodeHint = { kind: "top-level" | "bad-level2-code" | "inactive-path"; message: string };

export const normalizeLevel2Code = (code: unknown) => String(code ?? "").trim().toUpperCase();
export const isValidLevel2Code = (code: unknown) => LEVEL2_CODE_PATTERN.test(normalizeLevel2Code(code));

export const ASSET_CODE_HINT_MESSAGES = {
  topLevel: "這是最上層分類，到貨時無法產生資產編號。請改選第二層分類（例如「列印設備 > 印表機」）。",
  inactivePath: "這個分類或它的上層分類已停用，到貨時無法產生資產編號。請改選啟用中的分類，或先到設備分類啟用它。",
  badLevel2Code: (code: string) => `這個分類的第二層代碼「${code}」不是 4 碼（例如 PR01），到貨時無法產生資產編號，請先到設備分類修正代碼。`,
  newLevel2Code: (code: string) => `第二層分類的代碼「${code}」不是 4 碼（2 個英文字母加 2 位數字，例如 PR01），之後這個分類底下的設備到貨時無法產生資產編號。仍可儲存，建議先改成正確格式。`,
} as const;

/**
 * 依分類路徑判斷是否無法產生資產編號。chain 由「所選分類」排到「最上層」（第一個是所選分類，最後一個是最上層）。
 * 沒有問題回 null。判斷順序同資料庫：先看路徑啟用，再看層級，最後看第二層代碼。
 */
export function assetCodeHint(chain: CategoryChainNode[] | null | undefined): AssetCodeHint | null {
  if (!chain || !chain.length) return null;
  if (chain.some((n) => n.is_active === false)) return { kind: "inactive-path", message: ASSET_CODE_HINT_MESSAGES.inactivePath };
  if (chain.length < 2) return { kind: "top-level", message: ASSET_CODE_HINT_MESSAGES.topLevel };
  const level2 = chain[chain.length - 2];
  if (!isValidLevel2Code(level2.code)) return { kind: "bad-level2-code", message: ASSET_CODE_HINT_MESSAGES.badLevel2Code(String(level2.code ?? "").trim()) };
  return null;
}

/** 新增或編輯「第二層設備分類」時，代碼不符 4 碼格式的提醒；格式正確或還沒填回 null。 */
export function newLevel2CodeHint(code: unknown): string | null {
  const raw = String(code ?? "").trim();
  if (!raw || isValidLevel2Code(raw)) return null;
  return ASSET_CODE_HINT_MESSAGES.newLevel2Code(raw);
}
