import { lineLoginConfig } from "@/lib/workspace/line-login/config";
import { isToken, sha256Hex } from "@/lib/workspace/line-login/crypto";
import { notEnabled } from "@/lib/workspace/line-login/flow";
import { LINE_ERROR_TEXT, maskName, MAX_CODE_ATTEMPTS } from "@/lib/workspace/line-login/rules";
import { adminClient, checked, checkOrigin, failed, respond } from "@/lib/workspace/server";

// 綁定連結落地頁：只回遮罩後的姓名與到期時間。用 POST 讓權杖不進網址紀錄。
export const dynamic = "force-dynamic";
const invalid = (code: string) => respond({ valid: false, code, message: LINE_ERROR_TEXT[code] });

export async function POST(request: Request) {
  if (!lineLoginConfig()) return notEnabled();
  try {
    checkOrigin(request);
    const body = await request.json().catch(() => ({}));
    if (!isToken(body?.token)) return invalid("invite_invalid");
    const admin = adminClient();
    const invite: any = checked(
      await admin
        .from("line_login_invites")
        .select("user_id,expires_at,used_at,revoked_at,failed_attempts")
        .eq("token_hash", sha256Hex(body.token))
        .maybeSingle(),
    );
    if (!invite) return invalid("invite_invalid");
    if (invite.failed_attempts >= MAX_CODE_ATTEMPTS) return invalid("invite_locked");
    if (invite.used_at || invite.revoked_at) return invalid("invite_invalid");
    if (Date.parse(invite.expires_at) <= Date.now()) return invalid("invite_expired");
    const [account, profile] = await Promise.all([
      admin.from("line_login_accounts").select("user_id").eq("user_id", invite.user_id).maybeSingle(),
      admin.from("profiles").select("full_name").eq("id", invite.user_id).maybeSingle(),
    ]);
    if (checked(account)) return invalid("already_bound");
    return respond({
      valid: true,
      name: maskName((checked(profile) as any)?.full_name),
      expiresAt: invite.expires_at,
    });
  } catch (error) {
    return failed(error);
  }
}
