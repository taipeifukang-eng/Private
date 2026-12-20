// 員工主檔健檢：項目代碼、名稱與共用小工具（API 與前端、單元測試共用，不連資料庫）。
// 顯示順序（補丁 166）：S「名單與異動不一致」放在 N 之後。
export const HEALTH_ITEMS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "N", "S", "J", "K", "M", "Q", "O", "R"];
/** 可批次更新主檔的項目：H 職位（依異動或依名單）、I 正兼職、N 藥師身分。S 只給「去處理」，不提供一鍵修正。 */
export const FIX_ITEMS = ["H", "I", "N"];
export const HEALTH_ITEM_LABELS: Record<string, string> = {
  A: "名單有員編但沒主檔",
  B: "異動有員編但沒主檔",
  C: "同員編多筆在職主檔",
  D: "在職主檔但名單沒有",
  E: "名單有但主檔已離職或停用",
  F: "主檔門市與異動不同",
  G: "姓名不同",
  H: "職位與異動不一致",
  I: "正兼職不同",
  N: "藥師身分不同",
  S: "名單與異動不一致",
  J: "門市人員主檔沒有門市",
  K: "狀態矛盾",
  M: "狀態與異動不一致",
  Q: "到職日缺漏或與異動不同",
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
  not_latest_month: "這不是最新已初始化月份，不能更新",
  not_fixable: "這一筆沒有可依據的異動，請到員工管理處理",
  expected_changed: "異動資料在你檢視後有變動，請重新整理",
  sync_no_effect: "同步後職位仍不符（主檔不是提前寫入的值），請檢查升職異動",
};

/** H 的應有職位來源（data.source）白話，匯出 Excel 的「依據」欄使用。 */
export const POS_SOURCE_LABELS: Record<string, string> = {
  promotion: "升職異動",
  revert: "尚未初始化的升職",
  part_time: "名單職稱",
  roster_history: "名單歷史",
  none: "無",
};
/** S 類原因碼白話。 */
export const S_REASON_LABELS: Record<string, string> = {
  pos: "職位",
  acting: "代理店長",
  store: "門市",
  start: "到職日",
  gone: "已離職仍在名單",
  resign: "離職但名單狀態不是離職",
};
type HealthRow = { item: string; fixable?: boolean; data?: Record<string, any> | null };
/** 「依異動更新主檔」的列：H 且來源是升職異動或尚未初始化的升職（呼叫補丁 168 的同步函式）。 */
export const isMovementFix = (r: HealthRow) => r.item === "H" && ["promotion", "revert"].includes(String(r.data?.source || ""));
/** 「依名單更新主檔」的列：I、N，以及 H 的兼職職稱／主檔寫成代理店長且依名單最近的非代理職位。 */
export const isRosterFix = (r: HealthRow) => FIX_ITEMS.includes(r.item) && !isMovementFix(r);
/** H／I／N 不能更新時，給使用者看的原因文字（可更新時回空字串）。 */
export function fixHint(r: HealthRow & { data?: Record<string, any> | null }, latest: boolean): string {
  if (!FIX_ITEMS.includes(r.item) || r.fixable) return "";
  if (!latest) return "目前選的不是最新月份，只供查看，不能更新。";
  const src = String(r.data?.source || "");
  if (r.item === "H" && src === "roster_history" && r.data?.old === "代理店長" && r.data?.roster_status && r.data.roster_status !== "confirmed") return "名單未確認，只列出、不提供更新。";
  if (r.item === "H" && ["roster_history", "none"].includes(src)) return "沒有異動可推算，請補登異動或到員工管理處理。";
  if (r.item === "H" && src === "revert") return "主檔職位不是這筆未生效升職寫入的值，請到員工管理確認。";
  return "名單未確認，只列出、不提供更新。";
}
/** H 依異動更新時，確認視窗的來源小字。 */
export function movementSourceText(d: Record<string, any> | null | undefined): string {
  if (!d) return "";
  if (d.source === "promotion") return `來源：${d.exp_pos_date || ""} 升職，基準日 ${d.cutoff_date || ""}`;
  if (d.source === "revert") return `來源：${d.exp_pos_date || ""} 升職尚未初始化，維持舊職位`;
  return "";
}
/** 匯出 Excel「依據」欄：H 列顯示來源白話，其他項目留空。 */
export const basisText = (r: HealthRow) => (r.item === "H" ? POS_SOURCE_LABELS[String(r.data?.source || "none")] || "" : "");
/** 判斷基準提示列文字。 */
export const basisBanner = (d: { cutoff_date?: string | null; default_month?: string | null }) =>
  d.cutoff_date ? `判斷基準：職位以 ${d.cutoff_date} 為準（最後初始化月份 ${d.default_month}），門市、狀態、到職日以今天為準。` : "判斷基準：目前沒有已初始化的月份，職位不比對；門市、狀態、到職日以今天為準。";
