import { safeRedirectPath } from "@/lib/workspace/auth-public";
import { lineLoginConfig } from "@/lib/workspace/line-login/config";
import { isToken } from "@/lib/workspace/line-login/crypto";
import { beginLineAuth, LineRejected, notEnabled, onBaseHost } from "@/lib/workspace/line-login/flow";
import { checkOrigin, failed, respond, WorkspaceError } from "@/lib/workspace/server";

// 開始 LINE 授權（登入或綁定邀請）。本人綁定由使用者管理 API 建立，不走這裡。
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const config = lineLoginConfig();
  if (!config) return notEnabled();
  try {
    checkOrigin(request);
    const body = await request.json().catch(() => ({}));
    const purpose = body?.purpose;
    if (purpose !== "login" && purpose !== "invite") throw new WorkspaceError(400, "不支援的操作");
    // cookie 綁主機：不在正式網址上時，請前端換過去再按一次。
    if (!onBaseHost(config, request.headers)) return respond({ switchOrigin: config.baseUrl });
    if (purpose === "invite" && !isToken(body.token)) throw new LineRejected("invite_invalid");
    const url = await beginLineAuth({
      config,
      purpose,
      userAgent: request.headers.get("user-agent"),
      inviteToken: purpose === "invite" ? body.token : null,
      redirectPath: safeRedirectPath(body?.redirect),
    });
    return respond({ url });
  } catch (error) {
    if (error instanceof LineRejected) return respond({ error: error.message, code: error.code }, error.status);
    return failed(error);
  }
}
