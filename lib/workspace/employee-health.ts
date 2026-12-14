// 員工主檔健檢：項目代碼、名稱與共用小工具（API 與前端、單元測試共用，不連資料庫）。
export const HEALTH_ITEMS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "N", "J", "K", "M", "Q", "O", "R"];
/** 可由名單批次更新主檔的項目：H 職位、I 正兼職、N 藥師身分。 */
export const FIX_ITEMS = ["H", "I", "N"];
export const HEALTH_ITEM_LABELS: Record<string, string> = {
  A: "名單有員編但沒主檔",
  B: "異動有員編但沒主檔",
  C: "同員編多筆在職主檔",
  D: "在職主檔但名單沒有",
  E: "名單有但主檔已離職或停用",
  F: "主檔門市和名單門市不同",
  G: "姓名不同",
  H: "職位不同",
  I: "正兼職不同",
  N: "藥師身分不同",
  J: "門市人員主檔沒有門市",
  K: "狀態矛盾",
  M: "最後異動是離職，主檔仍在職",
  Q: "在職沒有到職日",
  O: "員編格式異常",
  R: "停用門市上的在職主檔",
};
export const validMonth = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
/** 不再提醒的原因：去頭尾空白、必填、最多 500 字；不合格回空字串。 */
export function cleanReason(v: unknown): string {
  if (typeof v !== "string") return "";
  const t = v.trim();
  return t.length > 0 && t.length <= 500 ? t : "";
}
/** 姓名比對：回傳兩個名字逐字不同的位置（長度不同時，多出的字也算不同）。 */
export function nameDiff(a: string, b: string): { index: number; a: string; b: string }[] {
  const x = Array.from(a || ""), y = Array.from(b || "");
  const out: { index: number; a: string; b: string }[] = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push({ index: i, a: x[i] ?? "", b: y[i] ?? "" });
  return out;
}
/** 批次更新結果的跳過原因白話。 */
export const FIX_SKIP_LABELS: Record<string, string> = {
  invalid_item: "資料不完整",
  master_missing: "找不到主檔",
  roster_missing: "找不到名單列",
  mismatch: "主檔與名單對不上",
  out_of_scope: "總部人員或 0000 門市，不在範圍",
  master_inactive: "主檔已不是在職",
  not_confirmed: "名單尚未確認",
  roster_changed: "名單的值已經改變",
  master_changed: "主檔的值已經被改過，沒有覆蓋",
  already_same: "主檔與名單已經一致",
  empty_value: "名單的值是空的",
};
