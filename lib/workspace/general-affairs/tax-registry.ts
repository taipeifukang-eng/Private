// 廠商統編官方查核（伺服端 API）：GET /api/workspace/general-affairs/tax-registry/{ban}。查詢核心在 tax-registry-lookup.ts。
import { NextRequest } from "next/server";
import { lookupTaxRegistry, resetTaxRegistryState as resetLookupState } from "./tax-registry-lookup";
import { cleanBan } from "./tax-registry-rules";
import { vendorAbilities } from "./vendor-rules";
import { utilityBillAbilities } from "./utility-bill-rules";
import { GaError, respond, type Context } from "./server";

export * from "./tax-registry-lookup";

/** 測試用：清空快取、斷路器與節流計數。 */
export function resetTaxRegistryState() {
  resetLookupState();
  rate.clear();
}

// ---------------------------------------------------------------- API：GET /tax-registry/{ban}
/** 簡單節流：每個 key（使用者或使用者＋功能）每分鐘最多 limit 次（預設 30；記憶體，伺服器實例各自計算）。 */
const RATE_LIMIT = 30;
const rate = new Map<string, number[]>();
export function throttle(userId: string, opts: { now?: number; limit?: number } = {}) {
  const now = opts.now ?? Date.now();
  const list = (rate.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= (opts.limit ?? RATE_LIMIT)) throw new GaError(429, "查核太頻繁，請稍候一分鐘再試");
  list.push(now);
  rate.set(userId, list);
  if (rate.size > 2000) Array.from(rate.entries()).forEach(([k, v]) => { if (!v.some((t) => now - t < 60_000)) rate.delete(k); });
}

/** 誰可以即時查統編：廠商管理（新增、編輯廠商）、請款管理（買受人公司設定）或水電話網費管理（閉店門市帳單的歇業提醒，P1D）。 */
export const canUseTaxRegistry = (ctx: Context) => vendorAbilities(ctx.permissions).canManage || ctx.has("general_affairs.purchase_payment.manage") || utilityBillAbilities(ctx.permissions).canManage;

export async function taxRegistryApi(ctx: Context, request: NextRequest, rest: string[]) {
  if (request.method !== "GET") throw new GaError(405, "不支援的操作");
  if (!canUseTaxRegistry(ctx)) throw new GaError(403, "沒有查詢統一編號的權限（需要廠商管理、請款管理或水電話網費管理權限）");
  const [ban, extra] = rest;
  if (extra || !ban || !/^[0-9]{8}$/.test(cleanBan(ban))) throw new GaError(400, "統一編號要是 8 碼數字");
  throttle(ctx.user.id);
  const data = await lookupTaxRegistry(ban);
  return respond({ data, checksum_ok: data.status !== "CHECKSUM_INVALID" });
}
