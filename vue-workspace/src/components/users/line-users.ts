// 使用者管理的 LINE 相關畫面規則：狀態文字、各項帳號操作可不可以做（不可做時要說明原因）。
// 這裡只控制畫面；真正的檢查一律在伺服器端。
import type { LineStatus } from "../../../../lib/workspace/line-login/rules";

export type LineInfo = {
  status: LineStatus;
  display_name?: string | null;
  picture_url?: string | null;
  bound_at?: string | null;
  last_login_at?: string | null;
  invite_expires_at?: string | null;
};

export const LINE_STATUS_TEXT: Record<LineStatus, string> = {
  none: "未邀請",
  invited: "已邀請",
  expired: "邀請已過期",
  bound: "已綁定",
};

export const lineStatus = (user: any): LineStatus => user?.line?.status || "none";

export const day = (value: unknown) =>
  value ? new Date(String(value)).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei" }) : "—";
export const dateTime = (value: unknown) =>
  value ? new Date(String(value)).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false }) : "—";

const NEED_ADMIN = "只有管理員可以操作";
const hasActiveRole = (user: any) =>
  (user.rbac_roles || []).some((r: any) => r.assignment_active === true && !r.is_expired);

/** 不能發 LINE 綁定邀請的原因；可以發時回空字串。 */
export function inviteBlocked(user: any, caps: Record<string, boolean>): string {
  if (!caps.line) return NEED_ADMIN;
  if (user.has_auth === false) return "沒有登入帳號";
  if (lineStatus(user) === "bound") return "已經綁定，要換 LINE 請先解除綁定";
  if (user.is_disabled) return "帳號已停用登入";
  if (user.is_resigned) return "此人已離職";
  if (user.is_admin_level) return "管理員帳號不能用邀請連結，要本人用密碼登入後按「綁定我的 LINE」";
  if (!user.employee_code) return "沒有員工編號";
  if (!hasActiveRole(user)) return "尚未指派角色";
  return "";
}

export function unbindBlocked(user: any, caps: Record<string, boolean>): string {
  if (!caps.line) return NEED_ADMIN;
  return lineStatus(user) === "bound" ? "" : "尚未綁定 LINE";
}

export function signoutBlocked(user: any, caps: Record<string, boolean>): string {
  if (!caps.line) return NEED_ADMIN;
  if (user.has_auth === false) return "沒有登入帳號";
  return user.is_disabled ? "帳號已停用登入" : "";
}

export function disableBlocked(user: any, caps: Record<string, boolean>, currentUser: string): string {
  if (!caps.line) return NEED_ADMIN;
  if (user.has_auth === false) return "沒有登入帳號";
  if (!user.is_disabled && user.id === currentUser) return "不能停用自己目前登入的帳號";
  return "";
}
