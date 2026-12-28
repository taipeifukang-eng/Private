// LINE 授權流程的伺服器共用部分：cookie、RPC、建立 state（公開 start 與本人綁定 self-start 共用）。
import { cookies } from "next/headers";
import { adminClient, checked, respond, WorkspaceError } from "../server";
import { lineEndpoints, type LineLoginConfig } from "./config";
import { isToken, randomToken, sha256Hex } from "./crypto";
import { buildAuthorizeUrl } from "./line-client";
import { isMobileUserAgent, LINE_ERROR_TEXT } from "./rules";

export const BROWSER_COOKIE = "fk-line-browser";
export const TICKET_COOKIE = "fk-line-ticket";
const COOKIE_PATH = "/api/workspace/auth/line";
const COOKIE_SECONDS = 600;

export function setLineCookie(config: LineLoginConfig, name: string, value: string, maxAge = COOKIE_SECONDS) {
  cookies().set(name, value, {
    httpOnly: true,
    sameSite: "lax",
    path: COOKIE_PATH,
    secure: config.baseUrl.startsWith("https:"),
    maxAge,
  });
}
export const clearTicketCookie = (config: LineLoginConfig) => setLineCookie(config, TICKET_COOKIE, "", 0);
export function lineCookie(name: string): string | null {
  const value = cookies().get(name)?.value;
  return isToken(value) ? value : null;
}

export async function lineRpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  return checked(await adminClient().rpc(name, args)) as T;
}

/** 未開啟時所有 LINE 路由（status 除外）都當作不存在。 */
export const notEnabled = () => respond({ error: "找不到此功能" }, 404);

export class LineRejected extends WorkspaceError {
  constructor(public code: string, status = 400) {
    super(status, LINE_ERROR_TEXT[code] || "操作沒有完成，請重新再試一次");
  }
}

/**
 * 建立一次性 state、設定瀏覽器 cookie，回傳 LINE 授權網址。
 * 呼叫端要先確認請求主機與 config.baseUrl 相同，否則 callback 收不到 cookie。
 */
export async function beginLineAuth(input: {
  config: LineLoginConfig;
  purpose: "login" | "invite" | "self";
  userAgent: string | null;
  inviteToken?: string | null;
  userId?: string | null;
  redirectPath?: string | null;
}): Promise<string> {
  // 同一瀏覽器沿用識別值，多個分頁才能同時進行；每次都重設效期。
  const browser = lineCookie(BROWSER_COOKIE) || randomToken();
  const state = randomToken();
  const nonce = randomToken();
  const codeVerifier = randomToken();
  const result = await lineRpc<{ ok?: boolean; code?: string }>("line_login_begin", {
    p_state_hash: sha256Hex(state),
    p_browser_hash: sha256Hex(browser),
    p_purpose: input.purpose,
    p_code_verifier: codeVerifier,
    p_nonce: nonce,
    p_invite_token_hash: input.inviteToken ? sha256Hex(input.inviteToken) : null,
    p_user_id: input.userId ?? null,
    p_redirect_path: input.redirectPath ?? null,
  });
  if (!result?.ok) throw new LineRejected(result?.code || "state_invalid");
  setLineCookie(input.config, BROWSER_COOKIE, browser);
  return buildAuthorizeUrl({
    config: input.config,
    endpoints: lineEndpoints(),
    state,
    nonce,
    codeVerifier,
    mobile: isMobileUserAgent(input.userAgent),
  });
}

/** 請求主機（含埠號）是否就是 BASE 主機。 */
export function onBaseHost(config: LineLoginConfig, headers: { get(name: string): string | null }): boolean {
  const host = (headers.get("x-forwarded-host") || headers.get("host") || "").split(",")[0].trim().toLowerCase();
  return host === new URL(config.baseUrl).host.toLowerCase();
}
