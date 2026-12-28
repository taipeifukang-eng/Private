// 使用者管理的 LINE 操作：發綁定連結、解除綁定、登出所有裝置、停用／恢復登入、本人綁定、操作紀錄。
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { USER_MANAGEMENT_NAV_PERMISSION_CODES } from "@/lib/permissions/rbac-management";
import { ONE_SHOT_CLIENT_OPTIONS } from "@/lib/workspace/auth-public";
import {
  checked,
  checkOrigin,
  context,
  failed,
  requireCapability,
  respond,
  uuid,
  WorkspaceError,
  type Context,
} from "@/lib/workspace/server";
import { employeeRowsOf, isResigned } from "@/lib/workspace/line-login/admin";
import { lineLoginConfig, type LineLoginConfig } from "@/lib/workspace/line-login/config";
import { randomToken, sha256Hex } from "@/lib/workspace/line-login/crypto";
import { beginLineAuth, LineRejected, lineRpc, notEnabled, onBaseHost } from "@/lib/workspace/line-login/flow";
import { INVITE_DAYS, isInternalEmail, LINE_ERROR_TEXT } from "@/lib/workspace/line-login/rules";
import { signOutEverywhere } from "@/lib/workspace/line-login/session";
import { isBanActive } from "@/lib/workspace/user-management-rules";

export const dynamic = "force-dynamic";

async function access() {
  const ctx = await context();
  requireCapability(ctx, [...USER_MANAGEMENT_NAV_PERMISSION_CODES]);
  return ctx;
}
/** 與「重置密碼」相同：發綁定連結、解除綁定等同可取得別人的帳號。 */
async function requireLineAdmin(ctx: Context) {
  const actor = checked(await ctx.admin.from("profiles").select("role").eq("id", ctx.user.id).maybeSingle()) as any;
  if (actor?.role !== "admin") throw new WorkspaceError(403, "只有管理員可以操作 LINE 登入設定");
}
function userId(value: unknown): string {
  if (!uuid(value)) throw new WorkspaceError(400, "使用者 ID 格式錯誤");
  return value;
}
async function authUser(ctx: Context, id: string) {
  const { data, error } = await ctx.admin.auth.admin.getUserById(id);
  if (error && (error as { status?: number }).status !== 404)
    throw new WorkspaceError(503, "資料讀取或寫入失敗，請稍後重試");
  if (!data?.user) throw new WorkspaceError(404, LINE_ERROR_TEXT.not_found);
  return data.user as typeof data.user & { banned_until?: string };
}
async function rpc(name: string, args: Record<string, unknown>) {
  const result = await lineRpc<any>(name, args);
  if (!result?.ok) throw new LineRejected(result?.code || "not_found", result?.code === "not_found" ? 404 : 400);
  return result;
}
/** 主要動作已完成，紀錄或登出失敗只回警告。 */
async function attempt(job: () => Promise<unknown>, warning: string, warnings: string[]) {
  try {
    await job();
  } catch {
    warnings.push(warning);
  }
}
const done = (message: string, warnings: string[]) =>
  respond({ success: true, message, ...(warnings.length ? { warning: warnings.join("；") } : {}) });

async function invite(ctx: Context, config: LineLoginConfig, target: string) {
  const user = await authUser(ctx, target);
  if (isBanActive(user.banned_until)) throw new LineRejected("disabled");
  const [profileResult, assignmentResult] = await Promise.all([
    ctx.admin.from("profiles").select("role,full_name,employee_code").eq("id", target).maybeSingle(),
    ctx.admin.from("user_roles").select("expires_at").eq("user_id", target).eq("is_active", true),
  ]);
  const profile = checked(profileResult) as any;
  if (!profile) throw new LineRejected("not_found", 404);
  if (isResigned(await employeeRowsOf(ctx.admin, profile.employee_code)))
    throw new WorkspaceError(400, "這位員工已離職，不能發送綁定連結");
  const hasRole = ((checked(assignmentResult) || []) as any[]).some(
    (r) => !r.expires_at || Date.parse(r.expires_at) > Date.now(),
  );
  if (!hasRole && profile.role !== "admin")
    throw new WorkspaceError(400, "這個帳號還沒有任何角色，請先指派角色再發送綁定連結");
  const token = randomToken();
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  await rpc("line_login_create_invite", {
    p_actor: ctx.user.id,
    p_user_id: target,
    p_token_hash: sha256Hex(token),
    p_expires_at: expiresAt,
  });
  // 權杖只放在網址的 # 之後，不會送到伺服器紀錄；只在建立當下回傳這一次
  return respond({ url: `${config.baseUrl}/workspace/index.html#/line-invite/${token}`, expiresAt, name: profile.full_name || "" });
}

/**
 * 只用 LINE 的帳號不該有可用的密碼（本人可能在已登入的瀏覽器自己設過），
 * 收回登入時換成不回傳、不記錄的隨機值。
 */
async function scrubPassword(ctx: Context, target: string) {
  const { error } = await ctx.admin.auth.admin.updateUserById(target, { password: `${randomToken()}aA1!` });
  if (error) throw new WorkspaceError(503, "清除密碼失敗，請稍後再試");
}

async function unbind(ctx: Context, target: string) {
  const user = await authUser(ctx, target);
  const result = await rpc("line_login_unbind", { p_actor: ctx.user.id, p_user_id: target, p_reason: "admin_unbind" });
  const warnings: string[] = [];
  if (isInternalEmail(user.email))
    await attempt(
      () => scrubPassword(ctx, target),
      "已解除綁定，但清除這個帳號的密碼失敗，請到「帳號管理」按「登出所有裝置」再清一次",
      warnings,
    );
  // 停用中的帳號在停用時已登出，也無法兌換憑證
  if (!isBanActive(user.banned_until))
    await attempt(
      () => signOutEverywhere(target),
      "已解除綁定，但登出該使用者失敗，請稍後到「帳號管理」按「登出所有裝置」",
      warnings,
    );
  const message = result.unbound ? "已解除 LINE 綁定" : "這個帳號原本沒有綁定 LINE，已作廢未使用的綁定連結";
  return done(target === ctx.user.id ? `${message}，您的所有裝置需要重新登入` : message, warnings);
}

/** 解除綁定或恢復登入時登出失敗，可以單獨再做一次；不動綁定與邀請。 */
async function signout(ctx: Context, target: string) {
  const user = await authUser(ctx, target);
  if (isBanActive(user.banned_until)) throw new WorkspaceError(400, "帳號已停用登入，請恢復登入時一併清除舊登入");
  if (isInternalEmail(user.email)) await scrubPassword(ctx, target);
  await signOutEverywhere(target);
  const warnings: string[] = [];
  await attempt(
    () => rpc("line_login_log", { p_event: "signed_out", p_actor: ctx.user.id, p_target: target, p_detail: null }),
    "已登出，但操作紀錄沒有寫入成功",
    warnings,
  );
  return done(target === ctx.user.id ? "已登出您的所有裝置，請重新登入" : "已登出所有裝置", warnings);
}

async function disable(ctx: Context, target: string) {
  if (target === ctx.user.id) throw new WorkspaceError(400, "不能停用目前登入中的帳號");
  const user = await authUser(ctx, target);
  const warnings: string[] = [];
  // 停用後就無法代為登出，所以要先登出
  if (!isBanActive(user.banned_until))
    await attempt(() => signOutEverywhere(target), "帳號已停用，但登出既有裝置失敗；恢復登入時會再登出一次", warnings);
  const { error } = await ctx.admin.auth.admin.updateUserById(target, { ban_duration: "876000h" } as any);
  if (error) throw new WorkspaceError(503, "停用失敗，請稍後再試");
  await attempt(
    () => rpc("line_login_revoke_invites", { p_actor: ctx.user.id, p_user_id: target, p_reason: "disabled" }),
    "帳號已停用，但未使用的綁定連結沒有作廢成功",
    warnings,
  );
  await attempt(
    () => rpc("line_login_log", { p_event: "disabled", p_actor: ctx.user.id, p_target: target, p_detail: null }),
    "帳號已停用，但操作紀錄沒有寫入成功",
    warnings,
  );
  return done("已停用登入", warnings);
}

async function enable(ctx: Context, target: string) {
  await authUser(ctx, target);
  const { error } = await ctx.admin.auth.admin.updateUserById(target, { ban_duration: "none" } as any);
  if (error) throw new WorkspaceError(503, "恢復登入失敗，請稍後再試");
  const warnings: string[] = [];
  // 立刻登出一次，避免停用前的舊登入復活
  await attempt(
    () => signOutEverywhere(target),
    "已恢復登入，但清除停用前的舊登入失敗，請到「帳號管理」按「登出所有裝置」",
    warnings,
  );
  await attempt(
    () => rpc("line_login_log", { p_event: "enabled", p_actor: ctx.user.id, p_target: target, p_detail: null }),
    "已恢復登入，但操作紀錄沒有寫入成功",
    warnings,
  );
  return done("已恢復登入", warnings);
}

/** 管理員等級的本人綁定：先確認目前密碼，再前往 LINE 授權。 */
async function selfStart(request: NextRequest, ctx: Context, config: LineLoginConfig, password: unknown) {
  if (!ctx.isAdmin) throw new WorkspaceError(403, "只有管理員等級的帳號需要在這裡綁定自己的 LINE");
  // 主機不同時 callback 收不到 cookie，請前端換到正式網址再操作
  if (!onBaseHost(config, request.headers)) return respond({ switchOrigin: config.baseUrl });
  if (typeof password !== "string" || !password || password.length > 128)
    throw new WorkspaceError(400, "請輸入目前的密碼");
  const bound = checked(
    await ctx.admin.from("line_login_accounts").select("user_id").eq("user_id", ctx.user.id).maybeSingle(),
  );
  if (bound) throw new LineRejected("already_bound");
  const oneShot = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    ONE_SHOT_CLIENT_OPTIONS,
  );
  const { error } = await oneShot.auth.signInWithPassword({ email: ctx.user.email!, password });
  if (error) {
    if (error.status === 429) throw new WorkspaceError(429, LINE_ERROR_TEXT.busy);
    throw new WorkspaceError(400, "密碼不正確");
  }
  // 只登出剛才驗證用的那一次登入，不影響目前的畫面
  await oneShot.auth.signOut({ scope: "local" });
  const url = await beginLineAuth({
    config,
    purpose: "self",
    userId: ctx.user.id,
    userAgent: request.headers.get("user-agent"),
  });
  return respond({ url });
}

export async function GET(request: NextRequest) {
  try {
    if (!lineLoginConfig()) return notEnabled();
    const ctx = await access();
    await requireLineAdmin(ctx);
    const target = userId(request.nextUrl.searchParams.get("events"));
    const events = (checked(
      await ctx.admin
        .from("line_login_events")
        .select("id,event,actor_id,target_label,detail,created_at")
        .eq("target_user_id", target)
        .order("created_at", { ascending: false })
        .limit(50),
    ) || []) as any[];
    const actorIds = Array.from(new Set(events.map((e) => e.actor_id).filter(Boolean)));
    const actors = actorIds.length
      ? ((checked(await ctx.admin.from("profiles").select("id,full_name").in("id", actorIds)) || []) as any[])
      : [];
    const names = new Map(actors.map((a) => [a.id, a.full_name]));
    return respond({ events: events.map((e) => ({ ...e, actor_name: names.get(e.actor_id) || null })) });
  } catch (e) {
    return failed(e);
  }
}

export async function POST(request: NextRequest) {
  try {
    const config = lineLoginConfig();
    if (!config) return notEnabled();
    checkOrigin(request);
    const ctx = await access(),
      body = await request.json().catch(() => ({}));
    // 本人綁定只動自己的帳號，管理員等級角色即可；其他操作要舊式身分為管理員
    if (body.action === "self-start") return await selfStart(request, ctx, config, body.password);
    await requireLineAdmin(ctx);
    if (body.action === "invite") return await invite(ctx, config, userId(body.id));
    if (body.action === "unbind") return await unbind(ctx, userId(body.id));
    if (body.action === "signout") return await signout(ctx, userId(body.id));
    if (body.action === "disable") return await disable(ctx, userId(body.id));
    if (body.action === "enable") return await enable(ctx, userId(body.id));
    throw new WorkspaceError(400, "未知操作");
  } catch (e) {
    // 與公開的 start 路由相同：業務上的拒絕一併回代碼
    if (e instanceof LineRejected) return respond({ error: e.message, code: e.code }, e.status);
    return failed(e);
  }
}
