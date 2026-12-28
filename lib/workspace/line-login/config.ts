// LINE 登入設定（只在伺服器使用）。任何必要值缺少都視為未開啟。
import { DEV_REF, deploymentOf, urlRefOf } from "../site-gate";

type Env = Record<string, string | undefined>;

export const CALLBACK_PATH = "/api/workspace/auth/line/callback";

export type LineLoginConfig = {
  channelId: string;
  channelSecret: string;
  /** 本站對外網址（無結尾斜線）。 */
  baseUrl: string;
  redirectUri: string;
};

let warned = false;
export function lineLoginConfig(env: Env = process.env): LineLoginConfig | null {
  if (env.LINE_LOGIN_ENABLED !== "true") return null;
  const channelId = (env.LINE_LOGIN_CHANNEL_ID || "").trim();
  const channelSecret = (env.LINE_LOGIN_CHANNEL_SECRET || "").trim();
  const baseUrl = (env.LINE_LOGIN_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!channelId || !channelSecret || !/^https?:\/\/[^/\s?#@]+$/i.test(baseUrl)) {
    if (!warned) console.warn("LINE 登入設定不完整");
    warned = true;
    return null;
  }
  return { channelId, channelSecret, baseUrl, redirectUri: `${baseUrl}${CALLBACK_PATH}` };
}

/** 模擬 LINE 只在本機、連 DEV 資料庫、且網址是 localhost/127.0.0.1 時採用；其他情況一律用真正的 LINE。 */
function mockBase(env: Env): string | null {
  if (!env.LINE_LOGIN_MOCK_BASE || deploymentOf(env) !== "local" || urlRefOf(env) !== DEV_REF) return null;
  try {
    const url = new URL(env.LINE_LOGIN_MOCK_BASE);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return local && /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

export type LineEndpoints = { authorize: string; token: string; verify: string; profile: string };
export function lineEndpoints(env: Env = process.env): LineEndpoints {
  const mock = mockBase(env);
  const api = mock || "https://api.line.me";
  return {
    authorize: `${mock || "https://access.line.me"}/oauth2/v2.1/authorize`,
    token: `${api}/oauth2/v2.1/token`,
    verify: `${api}/oauth2/v2.1/verify`,
    profile: `${api}/v2/profile`,
  };
}
