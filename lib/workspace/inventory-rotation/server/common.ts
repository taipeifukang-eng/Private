// 盤點輪盤 API 共用的伺服器端小工具。
import { checked, WorkspaceError, type Context } from "@/lib/workspace/server";
import { RotationHttpError, rpcError } from "../api-rules";

const PAGE = 500;

/** 分頁把查詢結果全部讀完。 */
export async function all(query: () => any) {
  const out: any[] = [];
  for (let start = 0; ; start += PAGE) {
    const rows = checked(await query().range(start, start + PAGE - 1)) as any[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
/** in() 條件分批（避免網址過長），每批各自分頁讀完。 */
export async function allIn(ids: string[], query: (part: string[]) => any) {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await all(() => query(ids.slice(i, i + 100)))));
  return out;
}
export async function readJson(request: Request) {
  try {
    return await request.json();
  } catch {
    throw new RotationHttpError(400, "資料格式不正確");
  }
}
export function need(allowed: boolean, message = "您沒有權限執行這個操作") {
  if (!allowed) throw new WorkspaceError(403, message);
}
export async function profilesByIds(ctx: Context, ids: string[]) {
  const map = new Map<string, { name: string; employeeCode: string | null }>();
  const list = Array.from(new Set(ids));
  for (let i = 0; i < list.length; i += 100) {
    const rows = (checked(await ctx.admin.from("profiles").select("id,full_name,employee_code").in("id", list.slice(i, i + 100))) || []) as any[];
    for (const p of rows) map.set(p.id, { name: p.full_name || "未提供姓名", employeeCode: p.employee_code ?? null });
  }
  return map;
}
/** 查詢用的資料庫函式（沒有 p_actor，權限由 API 先檢查）。 */
export async function readRpc(ctx: Context, name: string, args: Record<string, unknown> = {}) {
  const fn = `workspace_inv_rotation_${name}`;
  const res = await ctx.admin.rpc(fn, args);
  if (res.error) {
    const e = rpcError(res.error.message);
    if (e.status >= 500) console.error("[workspace/inventory-rotation] rpc failed:", fn, res.error.message);
    throw e;
  }
  return res.data as any;
}
/** 寫入用的資料庫函式。 */
export const rpc = async (ctx: Context, name: string, args: Record<string, unknown>) =>
  ((await readRpc(ctx, name, { p_actor: ctx.user.id, ...args })) || {}) as any;
