// LINE 登入的純規則（Next 端、Vue 工作台與 Vitest 共用）。此檔不得 import 任何模組。

/** 沒有 Email 的帳號使用的內部代號網域（.invalid 保證寄不到任何地方）。 */
export const INTERNAL_EMAIL_DOMAIN = "line-only.fk.invalid";
export const INVITE_DAYS = 3;
export const MAX_CODE_ATTEMPTS = 5;

export function isInternalEmail(email: unknown): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith(`@${INTERNAL_EMAIL_DOMAIN}`);
}
/** 給畫面顯示的 Email：內部代號與空值一律回空字串。 */
export function displayEmail(email: string | null | undefined): string {
  return !email || isInternalEmail(email) ? "" : email;
}
/** 姓名遮罩：王小明 → 王○明、王明 → 王○、歐陽小明 → 歐○○明。 */
export function maskName(name: string | null | undefined): string {
  const chars = Array.from(String(name ?? "").trim());
  if (chars.length <= 1) return chars.join("");
  if (chars.length === 2) return `${chars[0]}○`;
  return `${chars[0]}${"○".repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

export type LineStatus = "none" | "invited" | "expired" | "bound";
/**
 * boundAt：line_login_accounts.bound_at（沒綁定給 null）。
 * inviteExpiresAt：尚未使用、尚未作廢的那筆邀請的 expires_at（沒有給 null）。
 */
export function lineStatusOf(
  facts: { boundAt?: string | null; inviteExpiresAt?: string | null },
  now: number = Date.now(),
): LineStatus {
  if (facts.boundAt) return "bound";
  if (!facts.inviteExpiresAt) return "none";
  return Date.parse(facts.inviteExpiresAt) > now ? "invited" : "expired";
}

export const LINE_ERROR_TEXT: Record<string, string> = {
  invite_invalid: "這個綁定連結無法使用（可能已經用過或已作廢），請聯絡管理員重新取得。",
  invite_expired: "這個綁定連結已經過期，請聯絡管理員重新取得。",
  invite_locked: "員工編號輸入錯誤太多次，這個綁定連結已作廢，請聯絡管理員重新取得。",
  already_bound: "這個帳號已經綁定 LINE。若要更換，請聯絡管理員先解除綁定。",
  line_taken: "這個 LINE 已經綁定其他帳號，請聯絡管理員。",
  admin_target: "系統管理員的帳號不能用連結綁定，請先用密碼登入後再綁定自己的 LINE。",
  no_employee_code: "這個帳號沒有員工編號，請先補上員工編號再發送邀請。",
  duplicate_employee_code: "有其他帳號使用相同的員工編號，請先修正後再發送邀請。",
  disabled: "這個帳號已停用，請聯絡管理員。",
  code_mismatch: "員工編號不符，請再確認一次。",
  ticket_invalid: "綁定步驟已逾時或失效，請重新開啟綁定連結。",
  state_invalid: "登入步驟已失效，請在同一個瀏覽器重新按一次。",
  not_found: "找不到這個帳號，請聯絡管理員。",
  not_bound: "這個 LINE 尚未綁定任何帳號，請聯絡管理員取得綁定連結。",
  cancelled: "您已取消 LINE 授權。",
  line_failed: "LINE 登入沒有完成，請稍後再試一次。",
  busy: "登入人數較多，請稍後再試",
};

/** 手機或平板不帶 prompt=login（否則 LINE 自動登入會失效）；判斷不出來當成電腦。 */
export function isMobileUserAgent(userAgent: string | null | undefined): boolean {
  return /Android|iPhone|iPad|iPod/i.test(String(userAgent ?? ""));
}
