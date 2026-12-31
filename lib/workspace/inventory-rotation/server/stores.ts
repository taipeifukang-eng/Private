// 盤點輪盤：單一門市的進度、待盤品項、儲位圖，以及列入設定與重新開始一輪。
import { checked, respond, uuid, WorkspaceError, type Context } from "@/lib/workspace/server";
import { parseLocationKey, parseRestartBody, parseScopeBody } from "../api-rules";
import type { RotationCaps, RotationStoreMap, RotationStoreProgress } from "../types";
import { all, need, readJson, readRpc, rpc } from "./common";

const notFound = () => new WorkspaceError(404, "找不到這間門市");

async function storeOf(ctx: Context, id: string) {
  if (!uuid(id)) throw notFound();
  const [store, setting] = await Promise.all([
    ctx.admin.from("stores").select("id,store_code,store_name,short_name").eq("id", id).maybeSingle(),
    ctx.admin.from("inventory_rotation_store_settings").select("in_scope").eq("store_id", id).maybeSingle(),
  ]);
  const s = checked(store) as any;
  if (!s) throw notFound();
  return { id: s.id as string, code: s.store_code as string, name: (s.short_name || s.store_name) as string, inScope: !!(checked(setting) as any)?.in_scope };
}

/** GET /stores/:id/progress｜items｜map：plan、import、manage 看得到全部列入輪盤的門市（主管另可看未列入的）。 */
export async function getStore(ctx: Context, caps: RotationCaps, id: string, what: string, url: URL) {
  need(caps.plan || caps.import || caps.manage);
  if (what !== "progress" && what !== "items" && what !== "map") throw new WorkspaceError(404, "找不到此操作");
  const store = await storeOf(ctx, id);
  if (!store.inScope && !caps.manage) throw new WorkspaceError(404, "這間門市沒有列入輪盤");
  if (what === "progress") {
    const progress = await readRpc(ctx, "store_progress", { p_store_id: id });
    return respond({ store, ...progress } as RotationStoreProgress);
  }
  if (what === "items") {
    const key = parseLocationKey(url.searchParams.get("key"));
    return respond({ key, items: await readRpc(ctx, "location_items", { p_store_id: id, p_key: key }) });
  }
  const [maps, links] = await Promise.all([
    all(() => ctx.admin.from("inventory_rotation_maps").select("title,map_year,source,data").eq("store_id", id).order("page_no")),
    all(() => ctx.admin.from("inventory_rotation_location_links").select("location_key,cell_code,matched,total").eq("store_id", id).order("location_key")),
  ]);
  const out: RotationStoreMap = {
    pages: maps.map((m) => ({ ...m.data, title: m.title, mapYear: m.map_year, source: m.source })),
    links: links.map((l) => ({ key: l.location_key, cell: l.cell_code, matched: l.matched, total: l.total })),
  };
  return respond(out);
}

/** PUT /stores/:id/scope、POST /stores/:id/restart（kpi_manage）。 */
export async function writeStore(ctx: Context, caps: RotationCaps, id: string, key: string, request: Request) {
  if (key !== "PUT scope" && key !== "POST restart") throw new WorkspaceError(404, "找不到此操作");
  need(caps.manage);
  if (!uuid(id)) throw notFound();
  const raw = await readJson(request);
  if (key === "PUT scope") {
    const b = parseScopeBody(raw);
    return respond({ success: true, ...(await rpc(ctx, "scope_save", { p_store_id: id, p_in_scope: b.inScope, p_note: b.note, p_version: b.version })) });
  }
  const b = parseRestartBody(raw);
  return respond({ success: true, ...(await rpc(ctx, "restart_cycle", { p_store_id: id, p_cycle_id: b.cycleId, p_note: b.note })) });
}
