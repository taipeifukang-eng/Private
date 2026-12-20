import { checked, checkOrigin, context, failed, respond, uuid, WorkspaceError } from "@/lib/workspace/server";
import { HEALTH_ITEMS, FIX_ITEMS, cleanReason, validMonth } from "@/lib/workspace/employee-health";
export const dynamic = "force-dynamic";
// 員工主檔健檢：權限 employees.health_check（管理員亦可）；資料庫函式只開給 service role，權限在這裡檢查，沒有權限一律 403。
const canCheck = (ctx: any) => !!(ctx.isAdmin || ctx.has("employees.health_check"));
function healthError(message: string | undefined) {
  const text = String(message || "");
  if (text.includes("WORKSPACE_INVALID")) return new WorkspaceError(400, "月份或項目格式不正確");
  console.error("[workspace/employee-health] rpc failed:", text);
  return new WorkspaceError(503, "員工主檔健檢暫時無法使用，請稍後重試");
}
async function loadHealth(ctx: any, month: string | null) {
  const res = await ctx.admin.rpc("workspace_employee_health", { p_month: month });
  if (res.error) throw healthError(res.error.message);
  return res.data as any;
}
export async function GET(request: Request) {
  try {
    const ctx = await context({ profile: false });
    if (!canCheck(ctx)) throw new WorkspaceError(403, "沒有員工主檔健檢的權限");
    const url = new URL(request.url);
    const raw = url.searchParams.get("month");
    if (raw && !validMonth(raw)) throw new WorkspaceError(400, "月份格式不正確");
    const data = await loadHealth(ctx, raw || null);
    if (url.searchParams.get("summary") === "1")
      return respond({ month: data.month, total_open: data.total_open, counts: data.counts });
    return respond(data);
  } catch (e) {
    return failed(e);
  }
}
export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const ctx = await context({ profile: false });
    if (!canCheck(ctx)) throw new WorkspaceError(403, "沒有員工主檔健檢的權限");
    let body: any;
    try {
      body = await request.json();
    } catch {
      throw new WorkspaceError(400, "資料格式不正確");
    }
    const action = body?.action;
    if (action === "ack" || action === "unack") {
      const item = String(body.item || "");
      const code = String(body.employee_code || "").trim().toUpperCase();
      const storeId = body.store_id == null || body.store_id === "" ? null : body.store_id;
      if (!HEALTH_ITEMS.includes(item) || !code || (storeId !== null && !uuid(storeId))) throw new WorkspaceError(400, "項目、員編或門市格式不正確");
      const find = () => {
        const q = ctx.admin.from("employee_health_acks").select("id").eq("item", item).eq("employee_code", code);
        return storeId === null ? q.is("store_id", null) : q.eq("store_id", storeId);
      };
      if (action === "unack") {
        const rows = (checked(await find()) || []) as any[];
        for (const r of rows) checked(await ctx.admin.from("employee_health_acks").delete().eq("id", r.id));
        console.info("[workspace/employee-health] unack", { by: ctx.user.id, item, employee_code: code, store_id: storeId, removed: rows.length });
        return respond({ success: true, removed: rows.length });
      }
      const reason = cleanReason(body.reason);
      if (!reason) throw new WorkspaceError(400, "請填寫不再提醒的原因（最多 500 字）");
      if (body.month && !validMonth(body.month)) throw new WorkspaceError(400, "月份格式不正確");
      const month = body.month || null;
      // 指紋以伺服器即時比對的結果為準，不信任前端傳來的值；項目已不存在（例如剛被處理掉）就不能標記。
      const data = await loadHealth(ctx, month);
      const row = (data.items as any[]).find((x) => x.item === item && x.employee_code === code && (x.store_id ?? null) === storeId);
      if (!row) throw new WorkspaceError(409, "這個項目已經不存在或內容已變更，請重新整理後再試");
      const existing = (checked(await find()) || []) as any[];
      const payload = { fingerprint: row.fingerprint, reason, created_by: ctx.user.id, created_at: new Date().toISOString() };
      if (existing.length) checked(await ctx.admin.from("employee_health_acks").update(payload).eq("id", existing[0].id));
      else {
        const ins = await ctx.admin.from("employee_health_acks").insert({ item, employee_code: code, store_id: storeId, ...payload });
        if (ins.error) {
          // 同時標記同一筆時，後到的會撞到唯一索引（23505）：重查後改成更新，不當成失敗。
          if ((ins.error as any).code !== "23505") checked(ins);
          const again = (checked(await find()) || []) as any[];
          if (!again.length) checked(ins);
          checked(await ctx.admin.from("employee_health_acks").update(payload).eq("id", again[0].id));
        }
      }
      return respond({ success: true });
    }
    if (action === "fix") {
      if (!validMonth(body.month)) throw new WorkspaceError(400, "月份格式不正確");
      const items = body.items;
      if (!Array.isArray(items) || !items.length || items.length > 500) throw new WorkspaceError(400, "請勾選要更新的項目（一次最多 500 筆）");
      const clean = items.map((x: any) => ({
        item: String(x?.item || ""),
        employee_code: String(x?.employee_code || "").trim().toUpperCase(),
        master_id: x?.master_id,
        roster_id: x?.roster_id == null || x.roster_id === "" ? null : x.roster_id,
        old: x?.old == null ? null : String(x.old),
        new: x?.new == null ? null : String(x.new),
      }));
      // 補丁 166：roster_id 改為選填（H 依異動更新不需要名單列）；有值必須是 uuid，I、N 仍必填。
      if (clean.some((x: any) => !FIX_ITEMS.includes(x.item) || !x.employee_code || !uuid(x.master_id) || (x.roster_id !== null && !uuid(x.roster_id)) || (x.item !== "H" && x.roster_id === null) || x.new === null))
        throw new WorkspaceError(400, "只能批次更新職位、正兼職與藥師身分，且資料要完整");
      const res = await ctx.admin.rpc("workspace_employee_health_fix", { p_actor: ctx.user.id, p_month: body.month, p_items: clean });
      if (res.error) throw healthError(res.error.message);
      return respond({ success: true, result: res.data });
    }
    throw new WorkspaceError(400, "不支援的操作");
  } catch (e) {
    return failed(e);
  }
}
