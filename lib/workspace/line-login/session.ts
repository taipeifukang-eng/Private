// 由伺服器代為登入／登出指定帳號（Supabase 一次性憑證只在伺服器內使用，不傳到瀏覽器）。
import { createClient } from "@supabase/supabase-js";
import { ONE_SHOT_CLIENT_OPTIONS } from "../auth-public";
import { adminClient, sessionClient, WorkspaceError } from "../server";
import { isBanActive } from "../user-management-rules";
import { LINE_ERROR_TEXT } from "./rules";

export type LineSessionCode = "not_found" | "disabled" | "busy" | "failed";

export class LineSessionError extends WorkspaceError {
  constructor(public code: LineSessionCode) {
    super(
      code === "busy" ? 429 : code === "disabled" ? 403 : code === "not_found" ? 404 : 503,
      code === "failed" ? "登入服務暫時無法使用，請稍後再試" : LINE_ERROR_TEXT[code],
    );
  }
}

const isRateLimited = (error: { status?: number } | null | undefined) => error?.status === 429;

/** 確認帳號存在且未停用，回傳 auth 上的 Email（直接用不存在的 Email 產生 magiclink 會誤建帳號）。 */
async function activeEmail(admin: ReturnType<typeof adminClient>, userId: string): Promise<string> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error) {
    if (isRateLimited(error)) throw new LineSessionError("busy");
    throw new LineSessionError((error as { status?: number }).status === 404 ? "not_found" : "failed");
  }
  const user = data?.user;
  if (!user || user.id !== userId) throw new LineSessionError("not_found");
  if (isBanActive((user as { banned_until?: string }).banned_until)) throw new LineSessionError("disabled");
  if (!user.email) throw new LineSessionError("failed");
  return user.email;
}

/**
 * 產生一次性憑證並用指定的 client 兌換。
 * 同一帳號同時有別的登入時，前一張憑證會被作廢，因此失敗時重試一次。
 */
async function redeem(client: ReturnType<typeof sessionClient>, userId: string) {
  const admin = adminClient();
  const email = await activeEmail(admin, userId);
  for (let attempt = 0; attempt < 2; attempt++) {
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (isRateLimited(link.error)) throw new LineSessionError("busy");
    if (link.error) continue;
    const properties = link.data?.properties;
    if (link.data?.user?.id !== userId || !properties?.hashed_token) throw new LineSessionError("failed");
    const { data, error } = await client.auth.verifyOtp({
      token_hash: properties.hashed_token,
      type: properties.verification_type as "magiclink",
    });
    if (isRateLimited(error)) throw new LineSessionError("busy");
    if (error) continue;
    if (data?.user?.id !== userId) {
      await client.auth.signOut({ scope: "local" });
      throw new LineSessionError("failed");
    }
    return { id: userId, email };
  }
  throw new LineSessionError("failed");
}

/** 以指定帳號登入目前的瀏覽器（寫入既有的登入 cookie）。失敗丟 LineSessionError。 */
export async function signInAsUser(userId: string, client = sessionClient()): Promise<{ id: string; email: string }> {
  return redeem(client, userId);
}

/** 登出指定帳號的所有裝置。停用中的帳號無法兌換憑證，要在停用之前呼叫。失敗丟 LineSessionError。 */
export async function signOutEverywhere(userId: string): Promise<void> {
  const oneShot = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    ONE_SHOT_CLIENT_OPTIONS,
  ) as unknown as ReturnType<typeof sessionClient>;
  await redeem(oneShot, userId);
  const { error } = await oneShot.auth.signOut({ scope: "global" });
  if (error) throw new LineSessionError(isRateLimited(error) ? "busy" : "failed");
}
