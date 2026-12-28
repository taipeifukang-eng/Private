// 與 LINE Login v2.1 的呼叫（只在伺服器使用）。錯誤訊息不帶授權碼、token 或 Channel Secret。
// 參數依 https://developers.line.biz/en/reference/line-login/
import type { LineEndpoints, LineLoginConfig } from "./config";
import { pkceChallenge } from "./crypto";

export const LINE_TIMEOUT_MS = 10_000;

export type LineProfile = { userId: string; displayName: string; pictureUrl: string | null };

export function buildAuthorizeUrl(input: {
  config: LineLoginConfig;
  endpoints: LineEndpoints;
  state: string;
  nonce: string;
  codeVerifier: string;
  mobile: boolean;
}): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: input.config.channelId,
    redirect_uri: input.config.redirectUri,
    scope: "profile openid",
    state: input.state,
    nonce: input.nonce,
    code_challenge: pkceChallenge(input.codeVerifier),
    code_challenge_method: "S256",
  });
  // 電腦是門市共用的，一定要重新確認身分；手機帶了會停用 LINE 自動登入，所以不帶。
  if (!input.mobile) params.set("prompt", "login consent");
  // URLSearchParams 把空白編成 +；LINE 文件要求 %20（字面的 + 已是 %2B，不受影響）
  return `${input.endpoints.authorize}?${params.toString().replace(/\+/g, "%20")}`;
}

async function call(step: string, url: string, init: RequestInit): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(LINE_TIMEOUT_MS) });
  } catch {
    throw new Error(`LINE ${step}連線失敗`);
  }
  if (!response.ok) throw new Error(`LINE ${step}失敗（${response.status}）`);
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object") throw new Error(`LINE ${step}回應格式不正確`);
  return body;
}
const form = (values: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(values).toString(),
});

export async function exchangeCode(input: {
  config: LineLoginConfig;
  endpoints: LineEndpoints;
  code: string;
  codeVerifier: string;
}): Promise<{ accessToken: string; idToken: string }> {
  const body = await call("換取憑證", input.endpoints.token, form({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.config.redirectUri,
    client_id: input.config.channelId,
    client_secret: input.config.channelSecret,
    code_verifier: input.codeVerifier,
  }));
  if (typeof body.access_token !== "string" || typeof body.id_token !== "string")
    throw new Error("LINE 換取憑證回應格式不正確");
  return { accessToken: body.access_token, idToken: body.id_token };
}

export async function fetchProfile(endpoints: LineEndpoints, accessToken: string): Promise<LineProfile> {
  const body = await call("取得個人資料", endpoints.profile, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (typeof body.userId !== "string" || !body.userId) throw new Error("LINE 取得個人資料回應格式不正確");
  return {
    userId: body.userId,
    displayName: typeof body.displayName === "string" ? body.displayName : "",
    pictureUrl: typeof body.pictureUrl === "string" ? body.pictureUrl : null,
  };
}

/** 交給 LINE 驗證 id_token（簽章、效期、Channel、nonce），回傳 sub。 */
export async function verifyIdToken(input: {
  config: LineLoginConfig;
  endpoints: LineEndpoints;
  idToken: string;
  nonce: string;
}): Promise<string> {
  const body = await call("驗證身分", input.endpoints.verify, form({
    id_token: input.idToken,
    client_id: input.config.channelId,
    nonce: input.nonce,
  }));
  if (typeof body.sub !== "string" || !body.sub || body.nonce !== input.nonce) throw new Error("LINE 驗證身分失敗");
  return body.sub;
}

/** 授權碼 → 已驗證的 LINE 身分。 */
export async function resolveLineIdentity(input: {
  config: LineLoginConfig;
  endpoints: LineEndpoints;
  code: string;
  codeVerifier: string;
  nonce: string;
}): Promise<LineProfile> {
  const tokens = await exchangeCode(input);
  const sub = await verifyIdToken({ ...input, idToken: tokens.idToken });
  const profile = await fetchProfile(input.endpoints, tokens.accessToken);
  if (profile.userId !== sub) throw new Error("LINE 身分不一致");
  return profile;
}
