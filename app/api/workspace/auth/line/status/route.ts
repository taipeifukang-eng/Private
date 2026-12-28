import { lineLoginConfig } from "@/lib/workspace/line-login/config";
import { respond } from "@/lib/workspace/server";
import { evaluateGate } from "@/lib/workspace/site-gate";

// 登入頁用來決定要不要顯示「使用 LINE 登入」；未開啟時只回 false，不碰資料庫。
export const dynamic = "force-dynamic";
export async function GET() {
  return respond({ enabled: Boolean(lineLoginConfig()) && evaluateGate(process.env).open });
}
