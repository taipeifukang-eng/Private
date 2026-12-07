// Q28 設備轉移單 API（/api/workspace/general-affairs/transfers/**）。設施＝管理分類 07 的設備卡，同一套單據，目的地只能是門市（D10）。
// 平常換店一律走設備轉移單：總務發起 → 轉出門市店長確認交出 → 轉入門市店長確認收到（可附照片），收到才正式換店；QR token 沿用不重發。
// 解讀 (g)：確認交出／收到只認 store_managers.role_type = 'store_manager' 的人；第 4 批 G27（D20、D21）取代原解讀 (h)：確認收到時，同一交易內把這項資產「維修類未結案」需求單與其工單一起轉到新門市（添購等其他類型不搬、舊式工單只列清單）。
// 讀取：用使用者自己的身分查（RLS 決定看得到哪些）；寫入：全部走資料庫函式（多步驟在同一交易，全成或全不變）；照片先傳儲存空間，函式失敗就移除剛傳的檔案。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { isUuid, orIlike, pagingMeta, parsePaging } from "./rules";
import { checkFile, checkTotalSize, fileExtension, isImageType, SIGNED_URL_SECONDS } from "./upload-rules";
import { GaError, body, dbError, must, respond, rpc, type Context } from "./server";
import { hasGaCenterSwitch } from "./members";
import { parseTransferTarget, transferAbilities, transferTodoFilter, type TransferLike } from "./transfer-rules";

const BUCKET = "general-affairs-attachments";
export const TRANSFER_STATUSES = ["PENDING_HANDOVER", "PENDING_RECEIVE", "COMPLETED", "CANCELLED"] as const;
export const TRANSFER_PHOTO_MAX = 3;
const SELECT =
  "id,transfer_no,asset_type,asset_id,asset_name,asset_code,from_store_id,to_store_id,from_kind,to_kind,from_department_id,to_department_id,from_location_id,to_location_id,to_custodian_id,from_place,to_place,status,reason,note,open_request_count,requested_by_name,requested_at,handover_by_name,handover_at,handover_note,received_by_name,received_at,receive_note,cancelled_by_name,cancelled_at,cancel_reason,created_at,updated_at";

export async function transfersApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [id, action] = rest;
  const m = request.method;
  if (id === "targets" && m === "GET") return targets(ctx, action, new URL(request.url));
  if (!id && m === "GET") return list(ctx, new URL(request.url));
  if (!id && m === "POST") return create(ctx, request);
  if (id && !action && m === "GET") return one(ctx, id);
  if (id && action === "handover" && m === "POST") return step(ctx, request, id, "HANDOVER");
  if (id && action === "receive" && m === "POST") return step(ctx, request, id, "RECEIVE");
  if (id && action === "cancel" && m === "POST") return cancel(ctx, request, id);
  throw new GaError(404, "找不到這個功能");
}

const canManage = (ctx: Context, _assetType?: string) => dbCan(ctx.permissions, GA.equipmentManage);

/** 這些設備卡裡，哪些是設施（品號屬管理分類 07）。D10 與 D11 都要用。 */
export async function facilityCardIds(ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const uniq = Array.from(new Set(ids.filter(Boolean)));
  for (let i = 0; i < uniq.length; i += 100) {
    const rows = ((await must((adminClient() as any).from("ga_equipment").select("id,ga_parts(ga_item_categories(mgmt_code))").in("id", uniq.slice(i, i + 100)))) as any[]) || [];
    for (const r of rows) if (r.ga_parts?.ga_item_categories?.mgmt_code === "07") out.add(r.id);
  }
  return out;
}

/** 登入者「店長」身分的門市（role_type = store_manager）；督導與區經理不算（解讀 (g)）。 */
export async function managerStoreIds(ctx: Context): Promise<string[]> {
  if (!hasGaCenterSwitch(ctx)) return [];
  const rows = ((await must((adminClient() as any).from("store_managers").select("store_id").eq("user_id", ctx.user.id).eq("role_type", "store_manager"))) as any[]) || [];
  return Array.from(new Set(rows.map((r) => r.store_id as string)));
}

type Row = Record<string, any>;
/** 每張單的「我能做什麼」：前端按鈕顯示與 API 預檢共用同一套規則（transfer-rules.ts；最終仍由資料庫函式判斷）。門市端認店長，總部或倉庫端認有管理權限的總務。 */
function abilities(ctx: Context, t: Row, mine: string[], facilityIds: Set<string>) {
  // 設施管理權限只能管 07 設施卡；設備管理權限管全部。
  const manage = canManage(ctx) || (dbCan(ctx.permissions, GA.facilityManage) && facilityIds.has(t.asset_id));
  return transferAbilities(t as TransferLike, { mine, manage });
}

async function decorate(ctx: Context, rows: Row[], mine: string[]) {
  const ids = Array.from(new Set(rows.flatMap((r) => [r.from_store_id, r.to_store_id]).filter(Boolean)));
  const stores = ids.length ? (((await must((adminClient() as any).from("stores").select("id,store_code,store_name,short_name").in("id", ids))) as any[]) || []) : [];
  const name = new Map(stores.map((s) => [s.id, `${s.store_code} ${s.short_name || s.store_name}`]));
  const facilityIds = !canManage(ctx) && dbCan(ctx.permissions, GA.facilityManage) ? await facilityCardIds(rows.map((r) => r.asset_id)) : new Set<string>();
  return rows.map((r) => ({ ...r, from_store_name: name.get(r.from_store_id) || null, to_store_name: name.get(r.to_store_id) || null, ...abilities(ctx, r, mine, facilityIds) }));
}

/** 讀取範圍：設備查看或管理（含設施），或設備轉移單上的店長身分；其餘 403（資料庫列級權限本來就看不到，這裡改成明確回應）。 */
async function readScope(ctx: Context) {
  const mine = await managerStoreIds(ctx);
  if (!mine.length && !dbCan(ctx.permissions, GA.equipmentView, GA.equipmentManage, GA.facilityView, GA.facilityManage)) throw new GaError(403, "沒有設備轉移單的查看權限");
  return mine;
}

async function list(ctx: Context, url: URL) {
  const p = url.searchParams;
  const mine = await readScope(ctx);
  const mineOnly = p.get("mine") === "1";
  const { page, pageSize, from, to } = parsePaging(p, { pageSize: 20, max: 100 });
  const statuses = (p.get("status") || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (statuses.some((s) => !(TRANSFER_STATUSES as readonly string[]).includes(s))) throw new GaError(400, "狀態參數錯誤");
  const type = (p.get("assetType") || "").trim().toUpperCase();
  if (type && type !== "EQUIPMENT") throw new GaError(400, "資產類型錯誤");
  const storeId = (p.get("storeId") || "").trim();
  if (storeId && !isUuid(storeId)) throw new GaError(400, "門市 id 格式錯誤");
  const q = (p.get("q") || "").trim();

  const manageEq = canManage(ctx, "EQUIPMENT");
  const todo = transferTodoFilter(mine, manageEq);
  const build = (head = false) => {
    let query = (ctx.auth as any).from("ga_asset_transfers").select(SELECT, head ? { count: "exact", head: true } : { count: "exact" });
    if (mineOnly) query = todo ? query.or(todo) : query.eq("id", "00000000-0000-0000-0000-000000000000");
    if (statuses.length) query = query.in("status", statuses);
    if (type) query = query.eq("asset_type", type);
    if (storeId) query = query.or(`from_store_id.eq.${storeId},to_store_id.eq.${storeId}`);
    if (q) query = query.or(orIlike(["transfer_no", "asset_name", "asset_code"], q));
    return query;
  };
  const res = await build().order("requested_at", { ascending: false }).order("id").range(from, to);
  if (res.error) throw dbError(res.error);
  // 「待我處理」張數：不受目前篩選影響，給手機分頁角標用。
  let todoCount = 0;
  if (todo) {
    const c = await (ctx.auth as any).from("ga_asset_transfers").select("id", { count: "exact", head: true }).or(todo);
    todoCount = c.error ? 0 : c.count || 0;
  }
  const total = res.count || 0;
  return respond({
    data: await decorate(ctx, res.data || [], mine),
    total,
    meta: pagingMeta(page, pageSize, total),
    todoCount,
    permissions: { create: dbCan(ctx.permissions, GA.equipmentManage, GA.facilityManage), createEquipment: dbCan(ctx.permissions, GA.equipmentManage), createFacility: dbCan(ctx.permissions, GA.facilityManage), isStoreManager: mine.length > 0, canHandleHq: manageEq },
  });
}

async function one(ctx: Context, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "設備轉移單 id 格式錯誤");
  const mine = await readScope(ctx);
  const t = (await must((ctx.auth as any).from("ga_asset_transfers").select(SELECT).eq("id", rawId).maybeSingle())) as Row | null;
  if (!t) throw new GaError(404, "找不到設備轉移單，或不是您可以查看的設備轉移單");
  const [row] = await decorate(ctx, [t], mine);
  const events = (await must((ctx.auth as any).from("ga_asset_events").select("id,event_type,reason,note,open_request_count,actor_name,created_at,from_store_id,to_store_id,from_place,to_place").eq("transfer_id", rawId).order("created_at").order("id"))) as Row[];
  const photos = ((await must((ctx.auth as any).from("ga_asset_transfer_photos").select("id,step,storage_path,file_name,content_type,uploaded_at").eq("transfer_id", rawId).order("uploaded_at"))) as Row[]) || [];
  // 簽名網址每次重簽（Q3）；只有通過上面 RLS 讀取的設備轉移單才會走到這裡。
  const paths = photos.map((x) => x.storage_path);
  const signed = new Map<string, string>();
  if (paths.length) {
    const s = await (adminClient() as any).storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS.list);
    (s.data || []).forEach((item: any, i: number) => item?.signedUrl && signed.set(paths[i], item.signedUrl));
  }
  // 第 4 批 G27：搬走了哪些單（D21：設備轉移單可點開看）；沒有權限看明細時當作沒有，不讓整張詳情失敗。
  const movedRes = await (ctx.auth as any).rpc("ga_ws_asset_moved_list", { p_transfer_id: rawId, p_type: null, p_asset_id: null });
  const moved = !movedRes.error && movedRes.data?.ok === true ? ((movedRes.data.data || []) as any[]) : [];
  return respond({
    data: { ...row, moved, events: events || [], photos: photos.map((x) => ({ id: x.id, step: x.step, file_name: x.file_name, content_type: x.content_type, url: signed.get(x.storage_path) || null })) },
  });
}

async function create(ctx: Context, request: NextRequest) {
  const b = await body(request);
  const type = String(b.assetType || "").trim().toUpperCase();
  if (type !== "EQUIPMENT") throw new GaError(400, "資產類型錯誤");
  if (!isUuid(b.assetId)) throw new GaError(400, "缺少或錯誤的資產 id");
  // 設施（07）卡：設備管理或設施管理都可發起；一般設備卡只有設備管理。D10：設施的目的地只能是門市。
  const isFacility = (await facilityCardIds([b.assetId])).has(b.assetId);
  const allowed = canManage(ctx) || (isFacility && dbCan(ctx.permissions, GA.facilityManage));
  if (!allowed) throw new GaError(403, isFacility ? "沒有設施管理權限" : "沒有設備管理權限");
  // 轉入地點：門市、總部使用單位（可帶保管員工）或倉庫（庫存位置）；沒指定類型時，有 toStoreId 就是門市（舊版呼叫方式）。
  const target = parseTransferTarget(b, isFacility);
  if (!target.ok) throw new GaError(400, target.message);
  const r = await rpc(ctx, "ga_ws_transfer_create", { p_type: type, p_asset_id: b.assetId, p_reason: String(b.reason ?? ""), p_note: typeof b.note === "string" ? b.note : null, ...target.value });
  return respond({ data: r.data }, 201);
}

async function readFiles(request: NextRequest): Promise<{ note: string | null; files: File[] }> {
  const type = request.headers.get("content-type") || "";
  if (!type.includes("multipart/form-data")) {
    const b = await body(request);
    return { note: typeof b.note === "string" ? b.note : null, files: [] };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new GaError(400, "上傳內容格式錯誤，或檔案太大（合計上限 4.25MB）");
  }
  const note = form.get("note");
  const files = form.getAll("files").filter((f): f is File => !!f && typeof f === "object" && "arrayBuffer" in f);
  return { note: typeof note === "string" ? note : null, files };
}

async function step(ctx: Context, request: NextRequest, rawId: string, which: "HANDOVER" | "RECEIVE") {
  if (!isUuid(rawId)) throw new GaError(400, "設備轉移單 id 格式錯誤");
  const { note, files } = await readFiles(request);
  if (files.length > TRANSFER_PHOTO_MAX) throw new GaError(400, `照片最多 ${TRANSFER_PHOTO_MAX} 張`);
  for (const f of files) {
    if (!isImageType(f.type)) throw new GaError(400, `${f.name}：這裡只收圖片（JPEG、PNG、WebP、HEIC）`);
    const c = checkFile({ name: f.name, type: f.type, size: f.size });
    if (!c.ok) throw new GaError(400, c.message);
  }
  if (files.length) {
    const total = checkTotalSize(files.map((f) => f.size));
    if (!total.ok) throw new GaError(400, total.message);
  }
  // 預檢：先確認看得到這張單，且是對的店長與對的步驟，避免替沒資格的人把檔案傳進儲存空間（最終仍由資料庫函式判斷）。
  const t = (await must((ctx.auth as any).from("ga_asset_transfers").select("id,status,from_store_id,to_store_id,from_kind,to_kind,asset_type").eq("id", rawId).maybeSingle())) as Row | null;
  if (!t) throw new GaError(404, "找不到設備轉移單，或不是您可以處理的設備轉移單");
  const mine = await managerStoreIds(ctx);
  // 門市端認該店店長；總部或倉庫端認有管理權限的總務（與資料庫函式同規則；不論單目前狀態，先擋掉沒資格的人）。
  const side = which === "HANDOVER" ? { kind: t.from_kind, store: t.from_store_id } : { kind: t.to_kind, store: t.to_store_id };
  const isStoreSide = side.kind === "STORE" || !side.kind;
  if (isStoreSide ? !mine.includes(side.store) : !(canManage(ctx) || dbCan(ctx.permissions, GA.facilityManage))) {
    const word = which === "HANDOVER" ? "交出" : "收到";
    throw new GaError(403, isStoreSide ? `只有${which === "HANDOVER" ? "轉出" : "轉入"}門市的店長可以確認${word}` : `${which === "HANDOVER" ? "轉出" : "轉入"}端是總部或倉庫，只有有設備（含設施）管理權限的總務可以確認${word}`);
  }

  const admin = adminClient() as any;
  const prefix = `asset-transfers/${rawId}/${which.toLowerCase()}/`;
  const uploaded: { path: string; file_name: string; content_type: string; size_bytes: number }[] = [];
  try {
    for (const f of files) {
      const path = `${prefix}${Date.now()}-${crypto.randomUUID()}.${fileExtension(f.name, f.type)}`;
      const up = await admin.storage.from(BUCKET).upload(path, await f.arrayBuffer(), { contentType: f.type, upsert: false });
      if (up.error) throw new GaError(503, "照片上傳失敗，請稍後重試");
      uploaded.push({ path, file_name: f.name.trim().slice(0, 200) || "photo", content_type: f.type, size_bytes: f.size });
    }
    const r = await rpc(ctx, which === "HANDOVER" ? "ga_ws_transfer_confirm_handover" : "ga_ws_transfer_confirm_receive", {
      p_transfer_id: rawId, p_note: note, p_photos: uploaded.length ? uploaded : null,
    });
    return respond({ data: r.data });
  } catch (error) {
    // 函式失敗（資料都沒寫入）：移除剛傳的檔案，沒有任何紀錄指向它們。
    if (uploaded.length) await admin.storage.from(BUCKET).remove(uploaded.map((u) => u.path)).catch(() => undefined);
    throw error;
  }
}

async function cancel(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "設備轉移單 id 格式錯誤");
  const b = await body(request);
  // 預檢權限（資料庫函式仍會判斷）：只有設備管理（設施卡也可設施管理）權限可取消。
  if (!dbCan(ctx.permissions, GA.equipmentManage, GA.facilityManage)) throw new GaError(403, "沒有取消設備轉移單的權限");
  const r = await rpc(ctx, "ga_ws_transfer_cancel", { p_transfer_id: rawId, p_reason: String(b.reason ?? "") });
  return respond({ data: r.data });
}

/** 轉入地點選單：GET transfers/targets → 啟用中的總部使用單位與庫存位置；GET transfers/targets/employees?q= → 搜尋在職員工（保管人）。只給有設備管理權限的總務。 */
async function targets(ctx: Context, sub: string | undefined, url: URL) {
  if (!canManage(ctx, "EQUIPMENT")) throw new GaError(403, "沒有設備管理權限");
  const admin = adminClient() as any;
  if (sub === "employees") {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) return respond({ data: [] });
    const rows = ((await must(admin.from("store_employees").select("id,employee_code,employee_name,current_position").or(orIlike(["employee_name", "employee_code"], q)).eq("is_active", true).order("employee_name").limit(20))) as any[]) || [];
    return respond({ data: rows.map((r) => ({ id: r.id, code: r.employee_code, name: r.employee_name, position: r.current_position })) });
  }
  if (sub) throw new GaError(404, "找不到這個功能");
  const [departments, locations] = await Promise.all([
    must(admin.from("organization_units").select("id,code,name,type").eq("status", "active").order("sort_order").order("name").limit(2000)),
    must(admin.from("ga_inventory_locations").select("id,code,name,location_type").is("deleted_at", null).eq("is_active", true).order("name").limit(2000)),
  ]);
  return respond({ departments: (departments as any[]) || [], locations: (locations as any[]) || [] });
}
