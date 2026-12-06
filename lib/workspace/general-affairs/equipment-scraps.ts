// ga-s2 F4 設備報廢單 API（/api/workspace/general-affairs/equipment-scraps/**）。
// 流程：總務建立並送出 → 主管確認（設備立即報廢、QR 作廢）→ 門市店長（或總務代報）附照片回報已處理 → 結案；駁回回草稿、確認前可撤回。
// 讀取：用使用者自己的身分查（RLS 決定看得到哪些）；寫入：全部走資料庫函式 ga_ws_scrap_*（同一交易寫事件）；照片先傳儲存空間，函式失敗就移除剛傳的檔案。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { isUuid, orIlike, pagingMeta, parsePaging } from "./rules";
import { DISPOSAL_METHOD_LABEL, SCRAP_MESSAGES, SCRAP_PHOTO_MAX, SCRAP_STATUSES, SCRAP_TRANSITIONS, scrapAbilities, validateActionNote, validateDisposalPayload, validateScrapPayload, type ScrapWho } from "./scrap-rules";
import { checkFile, checkTotalSize, fileExtension, isImageType, SIGNED_URL_SECONDS } from "./upload-rules";
import { GaError, body, dbError, must, respond, rpc, type Context } from "./server";
import { hasGaCenterSwitch } from "./members";

const BUCKET = "general-affairs-attachments";
const SELECT =
  "id,scrap_no,equipment_id,equipment_name,equipment_code,store_id,place_label,source_type,source_id,status,reason,disposal_method,replacement_equipment_id,request_id,created_by,created_by_name,submitted_by,submitted_at,approved_by_name,approved_at,approved_note,last_reject_by_name,last_reject_at,last_reject_reason,disposed_by_name,disposed_at,disposed_note,disposed_by_proxy,closed_at,canceled_by_name,canceled_at,canceled_reason,created_at,updated_at";
type Row = Record<string, any> & { status: string; store_id: string | null };

export async function equipmentScrapsApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [id, action, sub] = rest;
  const m = request.method;
  if (!id && m === "GET") return list(ctx, new URL(request.url));
  if (!id && m === "POST") return create(ctx, request);
  if (id === "candidates" && !action && m === "GET") return candidates(ctx, new URL(request.url));
  if (id === "replacement-options" && !action && m === "GET") return replacementOptions(ctx, new URL(request.url));
  if (id === "request-options" && !action && m === "GET") return requestOptions(ctx, new URL(request.url));
  if (id && !action && m === "GET") return one(ctx, id);
  if (id && !action && m === "PATCH") return update(ctx, request, id);
  if (id && action === "photos" && !sub && m === "POST") return addPhotos(ctx, request, id);
  if (id && action === "photos" && sub && m === "DELETE") return removePhoto(ctx, id, sub);
  if (id && action === "actions" && m === "POST") return act(ctx, request, id);
  if (id && action === "dispose" && m === "POST") return dispose(ctx, request, id);
  throw new GaError(404, "找不到這個功能");
}

const canManage = (ctx: Context) => dbCan(ctx.permissions, GA.equipmentManage);
const canApprove = (ctx: Context) => dbCan(ctx.permissions, GA.scrapApprove);

/** 登入者所在的所有門市（store_managers 任何身分，與上線貼標的店長判定一致）。 */
async function memberStoreIds(ctx: Context): Promise<string[]> {
  if (!hasGaCenterSwitch(ctx)) return [];
  const rows = ((await must((adminClient() as any).from("store_managers").select("store_id").eq("user_id", ctx.user.id))) as any[]) || [];
  return Array.from(new Set(rows.map((r) => r.store_id as string)));
}

async function readScope(ctx: Context) {
  const mine = await memberStoreIds(ctx);
  if (!mine.length && !dbCan(ctx.permissions, GA.equipmentView, GA.equipmentManage, GA.scrapApprove)) throw new GaError(403, "沒有設備報廢單的查看權限");
  return mine;
}

function whoFor(ctx: Context, mine: string[], order: Row): ScrapWho {
  return { userId: ctx.user.id, manage: canManage(ctx), approve: canApprove(ctx), storeMember: !!order.store_id && mine.includes(order.store_id) };
}

async function decorate(ctx: Context, rows: Row[], mine: string[]) {
  const ids = Array.from(new Set(rows.map((r) => r.store_id).filter(Boolean)));
  const stores = ids.length ? (((await must((adminClient() as any).from("stores").select("id,store_code,store_name,short_name").in("id", ids))) as any[]) || []) : [];
  const name = new Map(stores.map((s) => [s.id, `${s.store_code} ${s.short_name || s.store_name}`]));
  // 總部與倉庫設備沒有門市（store_id 為空）：畫面上的「門市」欄改顯示建單當時的放置處文字（place_label）。
  return rows.map((r) => ({ ...r, store_name: name.get(r.store_id) || r.place_label || null, disposal_method_label: (DISPOSAL_METHOD_LABEL as Record<string, string>)[r.disposal_method] || r.disposal_method, ...scrapAbilities(r, whoFor(ctx, mine, r)) }));
}

async function list(ctx: Context, url: URL) {
  const p = url.searchParams;
  const mine = await readScope(ctx);
  const { page, pageSize, from, to } = parsePaging(p, { pageSize: 20, max: 100 });
  const view = (p.get("view") || "all").trim();
  if (!["all", "pending", "todo", "closed", "mine"].includes(view)) throw new GaError(400, "檢視參數錯誤");
  const statuses = (p.get("status") || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (statuses.some((s) => !(SCRAP_STATUSES as readonly string[]).includes(s))) throw new GaError(400, "狀態參數錯誤");
  const storeId = (p.get("storeId") || "").trim();
  if (storeId && !isUuid(storeId)) throw new GaError(400, "門市 id 格式錯誤");
  const equipmentId = (p.get("equipmentId") || "").trim();
  if (equipmentId && !isUuid(equipmentId)) throw new GaError(400, "設備 id 格式錯誤");
  const onlyMine = p.get("mine") === "1";
  const q = (p.get("q") || "").trim();
  const build = (head = false) => {
    let query = (ctx.auth as any).from("ga_equipment_scrap_orders").select(SELECT, head ? { count: "exact", head: true } : { count: "exact" });
    if (view === "pending") query = query.eq("status", "PENDING_APPROVAL");
    else if (view === "todo") query = query.eq("status", "WAITING_DISPOSAL");
    else if (view === "closed") query = query.in("status", ["CLOSED", "CANCELED"]);
    else if (view === "mine") query = query.eq("created_by", ctx.user.id);
    if (onlyMine) query = mine.length ? query.in("store_id", mine) : query.eq("id", "00000000-0000-0000-0000-000000000000");
    if (statuses.length) query = query.in("status", statuses);
    if (storeId) query = query.eq("store_id", storeId);
    if (equipmentId) query = query.eq("equipment_id", equipmentId);
    if (q) query = query.or(orIlike(["scrap_no", "equipment_name", "equipment_code"], q));
    return query;
  };
  const res = await build().order("created_at", { ascending: false }).order("id").range(from, to);
  if (res.error) throw dbError(res.error);
  const count = async (status: string) => {
    const c = await (ctx.auth as any).from("ga_equipment_scrap_orders").select("id", { count: "exact", head: true }).eq("status", status);
    return c.error ? 0 : c.count || 0;
  };
  const [pendingCount, todoCount] = await Promise.all([count("PENDING_APPROVAL"), count("WAITING_DISPOSAL")]);
  const total = res.count || 0;
  return respond({
    data: await decorate(ctx, res.data || [], mine),
    total,
    meta: pagingMeta(page, pageSize, total),
    pendingCount,
    todoCount,
    permissions: { create: canManage(ctx), approve: canApprove(ctx), isStoreMember: mine.length > 0 },
  });
}

async function signed(paths: string[]) {
  const map = new Map<string, string>();
  if (paths.length) {
    const s = await (adminClient() as any).storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS.list);
    (s.data || []).forEach((item: any, i: number) => item?.signedUrl && map.set(paths[i], item.signedUrl));
  }
  return map;
}

async function one(ctx: Context, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "報廢單 id 格式錯誤");
  const mine = await readScope(ctx);
  const t = (await must((ctx.auth as any).from("ga_equipment_scrap_orders").select(SELECT).eq("id", rawId).maybeSingle())) as Row | null;
  if (!t) throw new GaError(404, "找不到報廢單，或不是您可以查看的報廢單");
  const [row] = await decorate(ctx, [t], mine);
  const events = ((await must((ctx.auth as any).from("ga_equipment_scrap_events").select("id,event_type,from_status,to_status,actor_name,note,metadata,created_at").eq("order_id", rawId).order("created_at").order("id"))) as Row[]) || [];
  const photos = ((await must((ctx.auth as any).from("ga_equipment_scrap_photos").select("id,step,storage_path,file_name,content_type,uploaded_at").eq("order_id", rawId).order("uploaded_at"))) as Row[]) || [];
  const urls = await signed(photos.map((x) => x.storage_path));
  const admin = adminClient() as any;
  // 取代設備與相關需求單可能指向其他門市：只給設備檢視／管理／報廢確認權限者看；只靠門市名單身分讀到單的店長不帶出。
  const wide = canManage(ctx) || canApprove(ctx) || dbCan(ctx.permissions, GA.equipmentView);
  const [eqRes, replRes, reqRes] = await Promise.all([
    admin.from("ga_equipment").select("id,name,asset_code,status,qr_token_revoked_at").eq("id", t.equipment_id).maybeSingle(),
    wide && t.replacement_equipment_id ? admin.from("ga_equipment").select("id,name,asset_code").eq("id", t.replacement_equipment_id).maybeSingle() : Promise.resolve({ data: null }),
    wide && t.request_id ? admin.from("ga_service_requests").select("id,title").eq("id", t.request_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  // 沒有任何門市名單成員的門市（例如總部）：只能由總務代報，畫面據此說明。總部與倉庫設備沒有門市，一律由總務回報。
  const mgr = t.store_id ? await admin.from("store_managers").select("id", { count: "exact", head: true }).eq("store_id", t.store_id) : { count: 0 };
  // 來源是盤點（盤虧自動建的草稿）：帶出盤點計畫號與名稱，畫面顯示來源並可連到盤點計畫（連結只給有盤點檢視權限者）
  let source: { type: string; plan_id: string; plan_no: string; plan_name: string; can_open: boolean } | null = null;
  if (t.source_type === "STOCKTAKE" && isUuid(t.source_id)) {
    const pl = (await must(admin.from("ga_stocktake_plans").select("id,plan_no,name").eq("id", t.source_id).maybeSingle())) as Row | null;
    if (pl) source = { type: "STOCKTAKE", plan_id: pl.id, plan_no: pl.plan_no, plan_name: pl.name, can_open: dbCan(ctx.permissions, GA.stocktakeView) || dbCan(ctx.permissions, GA.stocktakeManage) || dbCan(ctx.permissions, GA.stocktakeApprove) };
  }
  return respond({
    data: {
      ...row,
      source,
      equipment: eqRes.data || null,
      replacement: replRes.data || null,
      request: reqRes.data || null,
      store_has_managers: (mgr.count || 0) > 0,
      events,
      photos: photos.map((x) => ({ id: x.id, step: x.step, file_name: x.file_name, content_type: x.content_type, url: urls.get(x.storage_path) || null })),
    },
  });
}

async function candidates(ctx: Context, url: URL) {
  if (!canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
  const sid = (url.searchParams.get("storeId") || "").trim();
  if (sid && !isUuid(sid)) throw new GaError(400, "門市 id 格式錯誤");
  const r = await rpc(ctx, "ga_ws_scrap_candidates", { p_q: (url.searchParams.get("q") || "").trim() || null, p_store_id: sid || null, p_limit: Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20)) });
  return respond({ data: r.data });
}

/** 取代它的新設備：任一門市的未刪除設備（選填欄位的下拉用）。 */
async function replacementOptions(ctx: Context, url: URL) {
  if (!canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
  const q = (url.searchParams.get("q") || "").trim();
  let query = (adminClient() as any).from("ga_equipment").select("id,name,asset_code,store_id,status").is("deleted_at", null).neq("status", "SCRAPPED").order("created_at", { ascending: false }).limit(20);
  if (q) query = query.or(orIlike(["name", "asset_code"], q));
  return respond({ data: (await must(query)) || [] });
}

/** 相關需求單（選填）：用標題搜尋最近的需求單。 */
async function requestOptions(ctx: Context, url: URL) {
  if (!canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
  const q = (url.searchParams.get("q") || "").trim();
  let query = (adminClient() as any).from("ga_service_requests").select("id,title,store_id,main_status,created_at").is("deleted_at", null).order("created_at", { ascending: false }).limit(20);
  if (q) query = query.or(orIlike(["title"], q));
  return respond({ data: (await must(query)) || [] });
}

async function create(ctx: Context, request: NextRequest) {
  if (!canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
  const b = await body(request);
  const v = validateScrapPayload(b, { requireEquipment: true });
  if (!v.ok) throw new GaError(400, v.message);
  const r = await rpc(ctx, "ga_ws_scrap_save", { p_id: null, p_payload: v.value, p_expected_updated_at: null });
  return respond({ data: r.data }, 201);
}

async function update(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "報廢單 id 格式錯誤");
  if (!canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
  const b = await body(request);
  const v = validateScrapPayload(b, { requireEquipment: false });
  if (!v.ok) throw new GaError(400, v.message);
  const r = await rpc(ctx, "ga_ws_scrap_save", { p_id: rawId, p_payload: v.value, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
  return respond({ data: r.data });
}

type Uploaded = { path: string; file_name: string; content_type: string; size_bytes: number };

async function readForm(request: NextRequest): Promise<{ note: string | null; expected: string | null; files: File[] }> {
  const type = request.headers.get("content-type") || "";
  if (!type.includes("multipart/form-data")) {
    const b = await body(request);
    return { note: typeof b.note === "string" ? b.note : null, expected: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null, files: [] };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new GaError(400, "上傳內容格式錯誤，或檔案太大（合計上限 4.25MB）");
  }
  const note = form.get("note");
  const expected = form.get("expected_updated_at");
  const files = form.getAll("files").filter((f): f is File => !!f && typeof f === "object" && "arrayBuffer" in f);
  return { note: typeof note === "string" ? note : null, expected: typeof expected === "string" && expected ? expected : null, files };
}

function checkFiles(files: File[]) {
  if (files.length > SCRAP_PHOTO_MAX) throw new GaError(400, `照片最多 ${SCRAP_PHOTO_MAX} 張`);
  for (const f of files) {
    if (!isImageType(f.type)) throw new GaError(400, `${f.name}：這裡只收圖片（JPEG、PNG、WebP、HEIC）`);
    const c = checkFile({ name: f.name, type: f.type, size: f.size });
    if (!c.ok) throw new GaError(400, c.message);
  }
  if (files.length) {
    const total = checkTotalSize(files.map((f) => f.size));
    if (!total.ok) throw new GaError(400, total.message);
  }
}

async function upload(files: File[], prefix: string): Promise<Uploaded[]> {
  const admin = adminClient() as any;
  const done: Uploaded[] = [];
  try {
    for (const f of files) {
      const path = `${prefix}${Date.now()}-${crypto.randomUUID()}.${fileExtension(f.name, f.type)}`;
      const up = await admin.storage.from(BUCKET).upload(path, await f.arrayBuffer(), { contentType: f.type, upsert: false });
      if (up.error) throw new GaError(503, "照片上傳失敗，請稍後重試");
      done.push({ path, file_name: f.name.trim().slice(0, 200) || "photo", content_type: f.type, size_bytes: f.size });
    }
  } catch (e) {
    if (done.length) await admin.storage.from(BUCKET).remove(done.map((u) => u.path)).catch(() => undefined);
    throw e;
  }
  return done;
}

async function loadOrder(ctx: Context, rawId: string) {
  const t = (await must((ctx.auth as any).from("ga_equipment_scrap_orders").select("id,status,store_id,created_by,submitted_by,updated_at").eq("id", rawId).maybeSingle())) as Row | null;
  if (!t) throw new GaError(404, "找不到報廢單，或不是您可以處理的報廢單");
  return t;
}

async function addPhotos(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "報廢單 id 格式錯誤");
  if (!canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
  const { files } = await readForm(request);
  if (!files.length) throw new GaError(400, "請選擇照片");
  checkFiles(files);
  const t = await loadOrder(ctx, rawId);
  if (t.status !== "DRAFT") throw new GaError(409, "只有草稿可以增減照片，請重新載入", { code: "STALE" });
  const uploaded = await upload(files, `equipment-scraps/${rawId}/propose/`);
  try {
    const r = await rpc(ctx, "ga_ws_scrap_add_photos", { p_id: rawId, p_photos: uploaded });
    return respond({ data: r.data }, 201);
  } catch (e) {
    await (adminClient() as any).storage.from(BUCKET).remove(uploaded.map((u) => u.path)).catch(() => undefined);
    throw e;
  }
}

async function removePhoto(ctx: Context, rawId: string, photoId: string) {
  if (!isUuid(rawId) || !isUuid(photoId)) throw new GaError(400, "id 格式錯誤");
  if (!canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
  const r = await rpc(ctx, "ga_ws_scrap_remove_photo", { p_photo_id: photoId });
  const path = r.data?.removed_path;
  if (typeof path === "string" && path) await (adminClient() as any).storage.from(BUCKET).remove([path]).catch(() => undefined);
  return respond({ data: { id: rawId, removed: photoId } });
}

async function act(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "報廢單 id 格式錯誤");
  const b = await body(request);
  const action = String(b.action || "");
  if (!["submit", "cancel", "approve", "reject"].includes(action)) throw new GaError(400, "動作錯誤");
  const t = await loadOrder(ctx, rawId);
  const mine = await memberStoreIds(ctx);
  const ab = scrapAbilities(t, whoFor(ctx, mine, t));
  const can = { submit: ab.canSubmit, cancel: ab.canCancel, approve: ab.canApprove, reject: ab.canReject }[action as "submit" | "cancel" | "approve" | "reject"];
  if (!can) {
    if ((action === "approve" || action === "reject") && !canApprove(ctx)) throw new GaError(403, "沒有設備報廢確認權限");
    if ((action === "submit" || action === "cancel") && !canManage(ctx)) throw new GaError(403, "沒有設備管理權限");
    if (ab.problem) throw new GaError(403, ab.problem, { code: "SELF_APPROVAL" });
    throw new GaError(409, SCRAP_MESSAGES.stale, { code: "STALE" });
  }
  if (!(SCRAP_TRANSITIONS[action].from as string[]).includes(t.status)) throw new GaError(409, SCRAP_MESSAGES.stale, { code: "STALE" });
  const problem = validateActionNote(action, t.status, b.note);
  if (problem) throw new GaError(400, problem);
  const r = await rpc(ctx, "ga_ws_scrap_action", {
    p_id: rawId, p_action: action, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null, p_note: typeof b.note === "string" ? b.note : null, p_photos: null,
  });
  return respond({ data: r.data });
}

async function dispose(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "報廢單 id 格式錯誤");
  const { note, expected, files } = await readForm(request);
  const v = validateDisposalPayload(files.length, note);
  if (!v.ok) throw new GaError(400, v.message);
  checkFiles(files);
  const t = await loadOrder(ctx, rawId);
  const mine = await memberStoreIds(ctx);
  const ab = scrapAbilities(t, whoFor(ctx, mine, t));
  if (!ab.canDispose) {
    if (t.status !== "WAITING_DISPOSAL") throw new GaError(409, "這張單目前不是「待門市處理」，請重新載入", { code: "STALE" });
    throw new GaError(403, SCRAP_MESSAGES.reportScope);
  }
  const uploaded = await upload(files, `equipment-scraps/${rawId}/disposal/`);
  try {
    const r = await rpc(ctx, "ga_ws_scrap_action", { p_id: rawId, p_action: "report_disposal", p_expected_updated_at: expected, p_note: v.note, p_photos: uploaded });
    return respond({ data: r.data });
  } catch (e) {
    // 函式失敗（資料都沒寫入）：移除剛傳的檔案，沒有任何紀錄指向它們。
    await (adminClient() as any).storage.from(BUCKET).remove(uploaded.map((u) => u.path)).catch(() => undefined);
    throw e;
  }
}
