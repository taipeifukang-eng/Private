// F3 型號貼標位置說明（老闆 2026-11-28 問卷 ga-journey-s2）：純函式，前後端與 vitest 共用，無相依。
// 說明文字最多 200 字（以 Unicode 字元計，全形與半形都算 1 個）；前後空白（含全形空白）去掉；空字串視為清除。

export const LABEL_NOTE_MAX = 200;
export const LABEL_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

export const LABEL_HINT_MESSAGES = {
  tooLong: `貼標位置說明最多 ${LABEL_NOTE_MAX} 字`,
  notImage: "貼標位置範例圖只收圖片（JPEG、PNG、WebP、HEIC）",
  noFile: "請選擇要上傳的範例圖",
  noPermission: "沒有設備型號管理權限，不能編輯貼標位置說明與範例圖",
} as const;

const countChars = (v: string) => Array.from(v).length;

/** 檢查並整理說明文字：回傳去頭尾空白後的字串，空字串回 null（＝清除）；超過 200 字丟白話錯誤。 */
export function validateLabelNote(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/^[\s　]+|[\s　]+$/g, "");
  if (!text) return null;
  if (countChars(text) > LABEL_NOTE_MAX) throw new Error(LABEL_HINT_MESSAGES.tooLong);
  return text;
}

export type LabelHint = { note: string | null; image: { url: string | null; file_name: string } | null };
/** 沒有說明也沒有圖就不顯示整塊。 */
export const hasLabelHint = (h: LabelHint | null | undefined): h is LabelHint => !!h && (!!h.note || !!h.image);
