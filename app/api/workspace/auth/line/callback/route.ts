import { NextResponse } from "next/server";
import { safeRedirectPath } from "@/lib/workspace/auth-public";
import { lineEndpoints, lineLoginConfig, type LineLoginConfig } from "@/lib/workspace/line-login/config";
import { isToken, randomToken, sha256Hex } from "@/lib/workspace/line-login/crypto";
import {
  BROWSER_COOKIE,
  lineCookie,
  lineRpc,
  notEnabled,
  setLineCookie,
  TICKET_COOKIE,
} from "@/lib/workspace/line-login/flow";
import { resolveLineIdentity, type LineProfile } from "@/lib/workspace/line-login/line-client";
import { LineSessionError, signInAsUser } from "@/lib/workspace/line-login/session";
import { sessionClient } from "@/lib/workspace/server";
import { WORKSPACE_ENTRY } from "@/lib/workspace/public-routes";

// LINE 授權完成後的回呼。一律 303 轉到本站路徑，網址不留下 code、state。
export const dynamic = "force-dynamic";

function go(config: LineLoginConfig, path: string) {
  const response = NextResponse.redirect(`${config.baseUrl}${path}`, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
const result = (config: LineLoginConfig, code: string) => go(config, `${WORKSPACE_ENTRY}#/line-result?code=${code}`);

type State = {
  ok?: boolean;
  purpose: "login" | "invite" | "self";
  code_verifier: string;
  nonce: string;
  state_id: string;
  user_id: string | null;
  redirect_path: string | null;
};

export async function GET(request: Request) {
  const config = lineLoginConfig();
  if (!config) return notEnabled();
  try {
    const query = new URL(request.url).searchParams;
    const error = query.get("error");
    if (error) return result(config, error.toLowerCase() === "access_denied" ? "cancelled" : "line_failed");

    const code = query.get("code");
    const stateToken = query.get("state");
    const browser = lineCookie(BROWSER_COOKIE);
    if (!code || code.length > 512 || !isToken(stateToken) || !browser) return result(config, "state_invalid");
    const state = await lineRpc<State>("line_login_consume_state", {
      p_state_hash: sha256Hex(stateToken),
      p_browser_hash: sha256Hex(browser),
    });
    if (!state?.ok) return result(config, "state_invalid");

    let line: LineProfile;
    try {
      line = await resolveLineIdentity({
        config,
        endpoints: lineEndpoints(),
        code,
        codeVerifier: state.code_verifier,
        nonce: state.nonce,
      });
    } catch (failure) {
      // 只記步驟與狀態碼（line-client 的訊息不帶任何祕密）。
      console.warn("LINE 登入驗證失敗", failure instanceof Error ? failure.message : "");
      return result(config, "line_failed");
    }
    const profileArgs = {
      p_line_user_id: line.userId,
      p_display_name: line.displayName,
      p_picture_url: line.pictureUrl,
    };

    if (state.purpose === "invite") {
      const ticket = randomToken();
      const saved = await lineRpc<{ ok?: boolean; code?: string }>("line_login_set_ticket", {
        p_state_id: state.state_id,
        p_ticket_hash: sha256Hex(ticket),
        ...profileArgs,
      });
      if (!saved?.ok) return result(config, saved?.code || "ticket_invalid");
      setLineCookie(config, TICKET_COOKIE, ticket);
      return go(config, `${WORKSPACE_ENTRY}#/line-bind`);
    }

    if (state.purpose === "self") {
      const { data } = await sessionClient().auth.getUser();
      if (!state.user_id || data?.user?.id !== state.user_id) return result(config, "state_invalid");
      const bound = await lineRpc<{ ok?: boolean; code?: string }>("line_login_bind_self", {
        p_user_id: state.user_id,
        ...profileArgs,
      });
      return result(config, bound?.ok ? "self_bound" : bound?.code || "line_failed");
    }

    const found = await lineRpc<{ user_id?: string | null } | null>("line_login_lookup", {
      p_line_user_id: line.userId,
    });
    const userId = found?.user_id;
    if (!userId) return result(config, "not_bound");
    const client = sessionClient();
    try {
      await signInAsUser(userId, client);
    } catch (failure) {
      if (!(failure instanceof LineSessionError)) throw failure;
      const codes = { disabled: "disabled", not_found: "not_bound", busy: "busy", failed: "line_failed" };
      return result(config, codes[failure.code]);
    }
    // 紀錄失敗不影響已完成的登入。
    const touched = await lineRpc<{ ok?: boolean } | null>("line_login_touch", {
      p_user_id: userId,
      ...profileArgs,
    }).catch(() => {
      console.warn("LINE 登入紀錄寫入失敗");
      return null;
    });
    // 查到綁定之後、登入完成之前被解除綁定：全域登出可能早於這次登入，要自己撤銷。
    if (touched && !touched.ok) {
      await client.auth.signOut({ scope: "local" });
      return result(config, "not_bound");
    }
    return go(config, safeRedirectPath(state.redirect_path) || "/");
  } catch {
    console.warn("LINE 登入回呼處理失敗");
    return result(config, "line_failed");
  }
}
