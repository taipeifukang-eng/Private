import { lineLoginConfig } from "@/lib/workspace/line-login/config";
import { sha256Hex } from "@/lib/workspace/line-login/crypto";
import {
  BROWSER_COOKIE,
  clearTicketCookie,
  lineCookie,
  lineRpc,
  notEnabled,
  TICKET_COOKIE,
} from "@/lib/workspace/line-login/flow";
import { LINE_ERROR_TEXT, maskName } from "@/lib/workspace/line-login/rules";
import { signInAsUser } from "@/lib/workspace/line-login/session";
import { WORKSPACE_ENTRY } from "@/lib/workspace/public-routes";
import { checkOrigin, failed, respond, WorkspaceError } from "@/lib/workspace/server";

// 綁定待完成：LINE 已確認身分，等本人輸入員工編號。憑 httpOnly cookie，前端拿不到權杖。
export const dynamic = "force-dynamic";

/** 這些結果代表這次綁定不能再繼續。 */
const TERMINAL = ["ticket_invalid", "invite_invalid", "invite_expired", "invite_locked", "already_bound", "line_taken", "admin_target", "disabled"];

function rejected(code: string, remaining?: number) {
  const base = LINE_ERROR_TEXT[code] || "綁定沒有完成，請重新開啟綁定連結。";
  const error = code === "code_mismatch" && remaining !== undefined ? `員工編號不符，還可以試 ${remaining} 次。` : base;
  const status = code === "line_taken" || code === "already_bound" ? 409 : 400;
  return respond({ error, code, ...(remaining !== undefined ? { remaining } : {}) }, status);
}
function ticketArgs() {
  const ticket = lineCookie(TICKET_COOKIE);
  const browser = lineCookie(BROWSER_COOKIE);
  return ticket && browser ? { p_ticket_hash: sha256Hex(ticket), p_browser_hash: sha256Hex(browser) } : null;
}

export async function GET() {
  if (!lineLoginConfig()) return notEnabled();
  try {
    const args = ticketArgs();
    if (!args) return rejected("ticket_invalid");
    const info = await lineRpc<any>("line_login_ticket_info", args);
    if (!info?.ok) return rejected(info?.code || "ticket_invalid");
    return respond({
      lineName: info.line_display_name ?? "",
      linePicture: info.line_picture_url ?? null,
      name: maskName(info.full_name),
      remaining: info.remaining,
    });
  } catch (error) {
    return failed(error);
  }
}

export async function POST(request: Request) {
  const config = lineLoginConfig();
  if (!config) return notEnabled();
  try {
    checkOrigin(request);
    const body = await request.json().catch(() => ({}));
    const employeeCode = typeof body?.employeeCode === "string" ? body.employeeCode.trim().toUpperCase() : "";
    // 空白或過長不送資料庫，避免誤扣次數。
    if (!employeeCode || employeeCode.length > 50) throw new WorkspaceError(400, "請輸入員工編號");
    const args = ticketArgs();
    if (!args) return rejected("ticket_invalid");
    const bound = await lineRpc<any>("line_login_bind_by_ticket", { ...args, p_employee_code: employeeCode });
    if (!bound?.ok) {
      const code = bound?.code || "ticket_invalid";
      if (TERMINAL.includes(code)) clearTicketCookie(config);
      return rejected(code, typeof bound?.remaining === "number" ? bound.remaining : undefined);
    }
    clearTicketCookie(config);
    let loggedIn = true;
    try {
      await signInAsUser(bound.user_id);
    } catch {
      // 綁定已完成；請對方改按「使用 LINE 登入」。
      loggedIn = false;
    }
    return respond({ success: true, loggedIn, redirect: WORKSPACE_ENTRY });
  } catch (error) {
    return failed(error);
  }
}
