// G06 設備主檔 API。整併第二批起設施（管理分類 07）也是設備卡，舊的設施 API 只回 410。
// Q5：只有店長身分（沒有設備／設施查看或管理權限）時只看基本欄位，由伺服端挑欄位（資料庫端就不取敏感欄位）。
// Q8：報廢／退役後總務可「恢復使用並重新啟用 QR」，token 不變。Q10：有未結案單禁止刪除並顯示張數；編輯不能改所屬門市，另有「更正所屬門市」。
// 編輯只更新有改的欄位（specs 合併，修正舊版整包清空「購買來源供應商」「保固申請方式」）；保固以台北時間到期日當天結束才過期。
// 所有寫入以使用者登入身分執行（RLS 與資料庫函式判斷權限）；多步驟寫入在資料庫函式內全成或全不變。
import { NextRequest } from "next/server";
import { validateDeletionReason as equipmentReason, validateEquipmentPayload } from "../../general-affairs/equipment/validation";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import {
  ASSET_TABLE, ASSET_TYPE, basicSelect, diffAssetPatch, LABEL_REPRINT_MESSAGE, OPEN_TRANSFER_BLOCKED_STATUS, openTransferBlockMessage, pickAssetFields, RESTORE_REQUIRED_MESSAGE, STORE_ID_EDIT_MESSAGE, TERMINAL_STATUS,
  warrantyInput, warrantyRanges, warrantyState, WARRANTY_FILTERS, type AssetKind, type AssetLevel, type WarrantyFilter,
} from "./asset-fields";
import { normalizeMovePreview } from "./asset-move";
import { dropCostFromPatch, mergeCostRows, stripAssetCost } from "./asset-cost-rules";
import { SCRAP_MESSAGES } from "./scrap-rules";
import { isUuid, orIlike, pagingMeta, parsePaging } from "./rules";
import { SIGNED_URL_SECONDS } from "./upload-rules";
import { GaError, body, dbError, must, respond, rpc, validated, type Context } from "./server";
import { hasGaCenterSwitch } from "./members";
import { attachLifeDue, lifeDueIds } from "./due-board";
import { LIFE_DUE_FILTERS, type LifeDueFilter } from "./due-board-rules";

const BUCKET = "general-affairs-attachments";
// 商品主檔與財產編號（2026-12-04）：品號、財產編號、列帳／列管、放置處、安裝於。
// 第一期 A 組：購入／取得金額三欄（purchase_amount、acquisition_amount_gross、acquisition_amount_net）不在任何一般查詢欄位內；資料庫也對 authenticated 鎖了這三欄。
// 有 general_affairs.asset_cost.view 的人，另由 ga_ws_equipment_cost 取值再合併（attachCost）。
const PROPERTY = "part_id,property_type,property_no,legacy_property_no,asset_class_code,useful_life_years,registration_status,use_department_id,inventory_location_id,custodian_employee_id,installed_in_equipment_id";
const QR = "qr_token,qr_token_issued_at,qr_token_revoked_at";
const ONBOARDING = "onboarding_status,onboarding_review_note,onboarding_reviewed_at,onboarding_reviewed_by,onboarding_requires_primary_photo,onboarding_requires_label_photo";
const FULL_SELECT: Record<AssetKind, string> = {
  equipment: `id,store_id,name,asset_code,barcode,brand,model,serial_number,status,criticality,area,location_detail,purpose,installed_at,purchased_at,activated_at,specs,tags,notes,has_warranty,warranty_end_date,image_path,created_at,updated_at,${PROPERTY},${ONBOARDING},${QR}`,
};
const BASIC_SELECT: Record<AssetKind, string> = {
  equipment: basicSelect("equipment"),
};
const CODE_COLUMN: Record<AssetKind, string> = { equipment: "asset_code" };
/** 詳情、新增、編輯回傳整列（與舊版相同）；清單用明確欄位。 */
const SORT_COLUMNS: Record<AssetKind, Set<string>> = {
  equipment: new Set(["name", "asset_code", "status", "updated_at", "created_at", "warranty_end_date"]),
};
const ATTENTION_STATUS: Record<AssetKind, string[]> = {
  equipment: ["TEMPORARILY_STOPPED", "RETIRED", "SCRAPPED"],
};
const PERMS: Record<AssetKind, { view: string; manage: string }> = {
  equipment: { view: GA.equipmentView, manage: GA.equipmentManage },
};
const NOUN: Record<AssetKind, string> = { equipment: "設備" };

/** 設施舊 API 停用說明（整併第二批）。 */
export const FACILITY_RETIRED_MESSAGE = "設施已併入設備清冊（管理分類 07 設施），請改用設備清冊與期初建檔";

export type AssetAccess = { level: AssetLevel; manage: boolean; storeIds: string[] | null; facilityOnly?: boolean; /** 有 general_affairs.asset_cost.view（只有完整層級可能為 true） */ cost: boolean };

/** 取得登入者對這類資產的存取層級。有查看或管理權限看全部欄位；只有店長名單身分看自己門市的基本欄位；其餘 403。 */
export async function assetAccess(ctx: Context, kind: AssetKind): Promise<AssetAccess> {
  const manage = dbCan(ctx.permissions, PERMS[kind].manage);
  const cost = dbCan(ctx.permissions, GA.assetCostView);
  if (manage || dbCan(ctx.permissions, PERMS[kind].view)) return { level: "full", manage, storeIds: null, cost };
  // D11：設施查看／管理只能看、改 07 設施卡（範圍由資料庫列級權限限制；非 07 卡讀不到、改不了）。刪除、恢復、更正門市仍要設備管理權限。
  if (kind === "equipment" && dbCan(ctx.permissions, GA.facilityView, GA.facilityManage)) return { level: "full", manage: dbCan(ctx.permissions, GA.facilityManage), storeIds: null, facilityOnly: true, cost };
  if (!hasGaCenterSwitch(ctx)) throw new GaError(403, `沒有${NOUN[kind]}查看權限`);
  const mine = ((await must(adminClient().from("store_managers").select("store_id").eq("user_id", ctx.user.id))) as any[]) || [];
  const storeIds = Array.from(new Set(mine.map((r) => r.store_id as string)));
  if (!storeIds.length) throw new GaError(403, `沒有${NOUN[kind]}查看權限`);
  return { level: "basic", manage: false, storeIds, cost: false };
}

function requireManage(ctx: Context, kind: AssetKind) {
  if (!dbCan(ctx.permissions, PERMS[kind].manage)) throw new GaError(403, `沒有${NOUN[kind]}管理權限`);
}

function requireUuid(value: unknown, label: string) {
  if (!isUuid(value)) throw new GaError(400, `${label} 格式錯誤`);
  return value as string;
}

export function equipmentApi(ctx: Context, request: NextRequest, rest: string[]) {
  return assetApi(ctx, request, rest, "equipment");
}
export async function facilitiesApi(_ctx: Context, _request: NextRequest, _rest: string[]): Promise<Response> {
  throw new GaError(410, FACILITY_RETIRED_MESSAGE, { code: "FACILITY_RETIRED" });
}

async function assetApi(ctx: Context, request: NextRequest, rest: string[], kind: AssetKind) {
  const m = request.method;
  const [id, action] = rest;
  if (m === "GET" && !id) return list(ctx, kind, new URL(request.url));
  if (m === "POST" && !id) return create(ctx, kind, request);
  if (id && !action) {
    if (m === "GET") return one(ctx, kind, id);
    if (m === "PATCH") return update(ctx, kind, request, id);
    if (m === "DELETE") return remove(ctx, kind, request, id);
  }
  if (id && action === "open-orders" && m === "GET") return openOrders(ctx, kind, id);
  if (id && action === "correct-store" && m === "POST") return correctStore(ctx, kind, request, id);
  if (id && action === "restore" && m === "POST") return restore(ctx, kind, request, id);
  if (id && action === "events" && m === "GET") return events(ctx, kind, id);
  // 商品主檔與財產編號：改判斷、選資產分類碼、安裝於、財產事件（只有設備；權限由資料庫函式再判斷一次）
  if (id && action === "judgement" && m === "POST") return changeJudgement(ctx, request, id);
  if (id && action === "asset-class" && m === "POST") return setAssetClass(ctx, request, id);
  if (id && action === "install" && m === "POST") return installEquipment(ctx, request, id);
  if (id && action === "property-events" && m === "GET") return propertyEvents(ctx, id);
  throw new GaError(404, "找不到這個功能");
}

// ---------------------------------------------------------------------------------------- 財產判斷、分類碼、安裝於
const PROPERTY_TYPES_INPUT = ["LEDGER", "CONTROL", "NONE"];

async function changeJudgement(ctx: Context, request: NextRequest, rawId: string) {
  requireUuid(rawId, "設備 id");
  if (!dbCan(ctx.permissions, GA.propertyManage)) throw new GaError(403, "沒有財產管理權限（改列帳／列管判斷需要「期初建檔、建檔確認、改判斷」權限）");
  const b = await body(request);
  const type = String(b.new_type ?? "").trim().toUpperCase();
  if (!PROPERTY_TYPES_INPUT.includes(type)) throw new GaError(400, "判斷結果只能是列帳、列管或不編號");
  const reason = String(b.reason ?? "").trim();
  if (!reason) throw new GaError(400, "請填寫改判斷原因");
  if (reason.length > 200) throw new GaError(400, "改判斷原因不可超過 200 字");
  const r = await rpc(ctx, "ga_ws_property_change_judgement", {
    p_equipment_id: rawId, p_new_type: type, p_reason: reason, p_regenerate: b.regenerate === true,
    p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null,
  });
  return respond({ data: r.data });
}

async function setAssetClass(ctx: Context, request: NextRequest, rawId: string) {
  requireUuid(rawId, "設備 id");
  if (!dbCan(ctx.permissions, GA.propertyManage)) throw new GaError(403, "沒有財產管理權限");
  const b = await body(request);
  const code = String(b.asset_class_code ?? "").trim();
  if (!/^[0-9]{2}$/.test(code)) throw new GaError(400, "請選擇資產分類碼");
  const r = await rpc(ctx, "ga_ws_equipment_set_asset_class", { p_equipment_id: rawId, p_class: code, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
  return respond({ data: r.data });
}

async function installEquipment(ctx: Context, request: NextRequest, rawId: string) {
  requireUuid(rawId, "設備 id");
  requireManage(ctx, "equipment");
  const b = await body(request);
  const hostRaw = b.installed_in === null || b.installed_in === undefined || b.installed_in === "" ? null : String(b.installed_in);
  if (hostRaw !== null) requireUuid(hostRaw, "主機設備 id");
  const note = String(b.note ?? "").trim();
  if (note.length > 200) throw new GaError(400, "備註不可超過 200 字");
  const r = await rpc(ctx, "ga_ws_equipment_install", { p_equipment_id: rawId, p_installed_in: hostRaw, p_note: note || null });
  return respond({ data: r.data });
}

/** 這台設備的財產事件（判斷改動、編號產生與作廢、換裝、建檔確認）與目前安裝在它身上的零件。 */
async function propertyEvents(ctx: Context, rawId: string) {
  const access = await assetAccess(ctx, "equipment");
  if (access.level !== "full") throw new GaError(403, "沒有設備查看權限");
  requireUuid(rawId, "設備 id");
  await loadOne(ctx, "equipment", rawId, access);
  const admin: any = adminClient();
  const [events, installed] = await Promise.all([
    must(admin.from("ga_property_events").select("id,event_type,from_value,to_value,voided_property_no,new_property_no,reason,actor_name,created_at").eq("equipment_id", rawId).order("created_at", { ascending: false }).limit(100)),
    must(admin.from("ga_equipment").select("id,name,asset_code,property_no").eq("installed_in_equipment_id", rawId).is("deleted_at", null).limit(50)),
  ]);
  return respond({ data: events || [], installed_here: installed || [] });
}

// ---------------------------------------------------------------------------------------- 關聯資料與縮圖
/** 門市與品類（設備卡的品類來自品號：part -> 品類）。基本層級也要看到品類名稱。 */
async function relations(kind: AssetKind, rows: any[], level: AssetLevel) {
  if (!rows.length) return;
  const admin: any = adminClient();
  const storeIds = Array.from(new Set(rows.map((r) => r.store_id).filter(Boolean)));
  const partIds = Array.from(new Set(rows.map((r) => r.part_id).filter(Boolean)));
  const [stores, parts] = await Promise.all([
    storeIds.length ? must(admin.from("stores").select("id,store_code,store_name,short_name").in("id", storeIds)) : [],
    partIds.length ? must(admin.from("ga_parts").select("id,item_category_id").in("id", partIds)) : [],
  ]);
  const catIds = Array.from(new Set(((parts as any[]) || []).map((p) => p.item_category_id).filter(Boolean)));
  const cats = catIds.length ? await must(admin.from("ga_item_categories").select("id,code,name,mgmt_code").in("id", catIds)) : [];
  const byId = (list: any) => new Map(((list as any[]) || []).map((r) => [r.id, r]));
  const s = byId(stores), p = byId(parts), c = byId(cats);
  for (const r of rows) {
    r.store = s.get(r.store_id) || null;
    r.item_category = c.get(p.get(r.part_id)?.item_category_id) || null;
    r.is_facility = r.item_category?.mgmt_code === "07";
  }
  if (kind === "equipment" && level === "full") await propertyRelations(rows);
}

/** 設備的品號、資產分類、保管人與放置處（即時算）、安裝於。保管人檢視只開給服務端，這裡補進每一列。 */
async function propertyRelations(rows: any[]) {
  const admin: any = adminClient();
  const ids = rows.map((r) => r.id);
  const partIds = Array.from(new Set(rows.map((r) => r.part_id).filter(Boolean)));
  const hostIds = Array.from(new Set(rows.map((r) => r.installed_in_equipment_id).filter(Boolean)));
  const [custody, parts, classes, hosts] = await Promise.all([
    must(admin.from("ga_equipment_custody_v").select("equipment_id,holder_kind,use_department_name,location_name,custodian_kind,custodian_name").in("equipment_id", ids)),
    partIds.length ? must(admin.from("ga_parts").select("id,name,part_code,legacy_part_code,brand,model").in("id", partIds)) : [],
    must(admin.from("ga_asset_classes").select("code,name")),
    hostIds.length ? must(admin.from("ga_equipment").select("id,name,asset_code").in("id", hostIds)) : [],
  ]);
  const by = (list: any, key: string) => new Map(((list as any[]) || []).map((x) => [x[key], x]));
  const cu = by(custody, "equipment_id"), pa = by(parts, "id"), cl = by(classes, "code"), ho = by(hosts, "id");
  for (const r of rows) {
    r.custody = cu.get(r.id) || null;
    r.part = pa.get(r.part_id) || null;
    r.asset_class = r.asset_class_code ? cl.get(r.asset_class_code) || null : null;
    r.installed_in = r.installed_in_equipment_id ? ho.get(r.installed_in_equipment_id) || null : null;
  }
}

/** 主圖縮圖：每次重簽（Q3 沿用）。已通過列表範圍檢查的資產才會到這裡。 */
async function thumbnails(kind: AssetKind, rows: any[]) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return;
  const admin: any = adminClient();
  const res = await admin
    .from("ga_resource_attachments")
    .select("resource_id,storage_path,content_type,is_primary,purpose,uploaded_at")
    .eq("resource_type", ASSET_TYPE[kind]).in("resource_id", ids).eq("purpose", "PRIMARY_IMAGE").is("deleted_at", null)
    .like("content_type", "image/%").order("is_primary", { ascending: false }).order("uploaded_at", { ascending: false });
  if (res.error) return;
  const first = new Map<string, string>();
  for (const a of res.data || []) if (!first.has(a.resource_id)) first.set(a.resource_id, a.storage_path);
  const paths = Array.from(new Set(first.values()));
  const signed = new Map<string, string>();
  if (paths.length) {
    const s = await admin.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS.list);
    (s.data || []).forEach((item: any, i: number) => item?.signedUrl && signed.set(paths[i], item.signedUrl));
  }
  for (const r of rows) r.thumbnail_url = signed.get(first.get(r.id) || "") || null;
}

/** 保固頁用：這一頁資產的保固文件（發票、單據、圖片、PDF），簽名網址每次重簽（Q3）。已通過列表範圍檢查的資產才會到這裡。 */
async function warrantyDocuments(kind: AssetKind, rows: any[]) {
  const ids = rows.map((r) => r.id);
  for (const r of rows) r.warranty_documents = [];
  if (!ids.length) return;
  const admin: any = adminClient();
  const res = await admin
    .from("ga_resource_attachments")
    .select("id,resource_id,storage_path,file_name,content_type,uploaded_at")
    .eq("resource_type", ASSET_TYPE[kind]).in("resource_id", ids).eq("purpose", "WARRANTY_DOCUMENT").is("deleted_at", null)
    .order("uploaded_at", { ascending: false });
  if (res.error) return;
  const paths = Array.from(new Set<string>((res.data || []).map((a: any) => a.storage_path)));
  const signed = new Map<string, string>();
  if (paths.length) {
    const s = await admin.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS.list);
    (s.data || []).forEach((item: any, i: number) => item?.signedUrl && signed.set(paths[i], item.signedUrl));
  }
  const byAsset = new Map<string, any[]>();
  for (const a of res.data || []) byAsset.set(a.resource_id, [...(byAsset.get(a.resource_id) || []), { id: a.id, file_name: a.file_name, content_type: a.content_type, signed_url: signed.get(a.storage_path) || null }]);
  for (const r of rows) r.warranty_documents = byAsset.get(r.id) || [];
}

// ---------------------------------------------------------------------------------------- 清單
type Filters = {
  search: string; storeId: string; itemCategoryId: string; mgmtCode: string; status: string; onboarding: string; warranty: WarrantyFilter | ""; area: string;
  /** 第二批 E 組：年限到期篩選（只給設備查看／管理）；篩選條件在 due-board-rules.ts。 */
  lifeDue: LifeDueFilter | "";
};

function parseFilters(p: URLSearchParams): Filters {
  const storeId = (p.get("storeId") || "").trim();
  const warranty = (p.get("warranty") || "").trim();
  // 品類篩選：categoryId（舊參數名）與 itemCategoryId 都收；管理分類 mgmtCode（例如 07 設施）。
  const itemCategoryId = (p.get("itemCategoryId") || p.get("categoryId") || "").trim();
  const mgmtCode = (p.get("mgmtCode") || "").trim();
  if (storeId && !isUuid(storeId)) throw new GaError(400, "門市 id 格式錯誤");
  if (itemCategoryId && !isUuid(itemCategoryId)) throw new GaError(400, "品類 id 格式錯誤");
  if (mgmtCode && !/^[0-9]{2}$/.test(mgmtCode)) throw new GaError(400, "管理分類格式錯誤");
  if (warranty && !(WARRANTY_FILTERS as readonly string[]).includes(warranty)) throw new GaError(400, "保固篩選條件錯誤");
  const lifeDue = (p.get("lifeDue") || "").trim();
  if (lifeDue && !(LIFE_DUE_FILTERS as readonly string[]).includes(lifeDue)) throw new GaError(400, "年限篩選條件錯誤");
  return {
    search: (p.get("search") || "").trim(), storeId, itemCategoryId, mgmtCode, status: (p.get("status") || "").trim(), warranty: warranty as WarrantyFilter | "",
    onboarding: (p.get("onboardingStatus") || "").trim(), area: (p.get("area") || "").trim(), lifeDue: lifeDue as LifeDueFilter | "",
  };
}

/** 依品類或管理分類篩選時，內連接品號與品類（D24：不加冗餘欄位）。 */
const joinsPart = (f: Filters) => !!(f.itemCategoryId || f.mgmtCode);
const PART_JOIN = "ga_parts!inner(item_category_id,ga_item_categories!inner(mgmt_code))";
const withJoin = (select: string, f: Filters) => (joinsPart(f) ? `${select},${PART_JOIN}` : select);

/** 保固條件：以台北今天為基準。 */
function applyWarranty(q: any, _kind: AssetKind, f: WarrantyFilter, range: { today: string; expiringEnd: string }) {
  if (f === "none") return q.eq("has_warranty", false);
  q = q.eq("has_warranty", true);
  if (f === "missing") return q.is("warranty_end_date", null);
  if (f === "expired") return q.lt("warranty_end_date", range.today);
  if (f === "expiring") return q.gte("warranty_end_date", range.today).lte("warranty_end_date", range.expiringEnd);
  return q.gt("warranty_end_date", range.expiringEnd);
}

function applyFilters(q: any, kind: AssetKind, level: AssetLevel, access: AssetAccess, f: Filters, range: { today: string; expiringEnd: string }) {
  q = q.is("deleted_at", null);
  if (access.storeIds) q = q.in("store_id", access.storeIds);
  if (f.search) {
    // 基本層級只能用名稱與編號搜尋，避免用序號、品牌型號探測看不到的欄位。
    const cols = level === "basic" ? ["name", CODE_COLUMN[kind]] : ["name", "asset_code", "barcode", "brand", "model", "serial_number", "property_no", "legacy_property_no"];
    q = q.or(orIlike(cols, f.search));
  }
  if (f.storeId) q = q.eq("store_id", f.storeId);
  if (f.itemCategoryId) q = q.eq("ga_parts.item_category_id", f.itemCategoryId);
  if (f.mgmtCode) q = q.eq("ga_parts.ga_item_categories.mgmt_code", f.mgmtCode);
  if (f.status) q = q.eq("status", f.status);
  if (f.onboarding) q = q.eq("onboarding_status", f.onboarding);
  if (f.area) q = q.eq("area", f.area);
  if (f.warranty) q = applyWarranty(q, kind, f.warranty, range);
  return q;
}

async function list(ctx: Context, kind: AssetKind, url: URL) {
  const access = await assetAccess(ctx, kind);
  const { page, pageSize, from, to } = parsePaging(url.searchParams);
  const f = parseFilters(url.searchParams);
  if (access.facilityOnly) f.mgmtCode = "07"; // D11：只有設施權限的人一律只列 07 設施卡（改用服務端身分查詢，範圍由這裡限定）
  const sortBy = SORT_COLUMNS[kind].has(url.searchParams.get("sortBy") || "") ? url.searchParams.get("sortBy")! : "updated_at";
  const ascending = (url.searchParams.get("sortDir") || url.searchParams.get("sortOrder")) === "asc";
  const range = warrantyRanges();
  // 店長（基本層級）沒有品類主檔的讀取權，依品類／管理分類篩選要內連接品號與品類；改用服務端身分查詢。
  // 範圍仍由 applyFilters 的 store_id 限制在他自己的門市，且只選基本欄位，不會多給資料。
  const client: any = (access.level === "basic" && access.storeIds && joinsPart(f)) || access.facilityOnly ? adminClient() : ctx.auth;
  if (f.lifeDue) return listByLifeDue(ctx, kind, access, f, client, range, page, pageSize);
  const select = withJoin(access.level === "full" ? FULL_SELECT[kind] : BASIC_SELECT[kind], f);
  const res = await applyFilters(client.from(ASSET_TABLE[kind]).select(select, { count: "exact" }), kind, access.level, access, f, range)
    .order(sortBy, { ascending }).order("id").range(from, to);
  if (res.error) throw dbError(res.error);
  const rows = ((res.data || []) as any[]).map(({ ga_parts: _join, ...r }) => ({ ...r }));
  await Promise.all([relations(kind, rows, access.level), thumbnails(kind, rows), attachCost(ctx, access, rows), access.level === "full" && url.searchParams.get("withWarrantyDocs") === "1" ? warrantyDocuments(kind, rows) : Promise.resolve()]);

  // 統計卡（符合目前篩選的精確筆數，不是只算這一頁）
  const count = async (extra?: (q: any) => any) => {
    let q = applyFilters(client.from(ASSET_TABLE[kind]).select(withJoin("id", f), { count: "exact", head: true }), kind, access.level, access, f, range);
    if (extra) q = extra(q);
    const r = await q;
    if (r.error) throw dbError(r.error);
    return r.count || 0;
  };
  const hasKey = "has_warranty.eq.true";
  const endKey = "warranty_end_date";
  const [attention, warrantyAttention] = await Promise.all([
    count((q) => q.in("status", ATTENTION_STATUS[kind])),
    count((q) => q.or(`and(${hasKey},${endKey}.is.null),and(${hasKey},${endKey}.lte.${range.expiringEnd})`)),
  ]);
  const total = res.count || 0;
  const data = rows.map((r) => pickAssetFields(kind, r, access.level, new Date(), access.cost));
  if (access.level === "full") await attachLifeDue(ctx, data); // 第二批 E 組：年限到期日唯讀欄
  // 保固頁的統計卡：目前篩選（不含保固條件）下各保固狀態的精確筆數。
  let warrantyBuckets: Record<string, number> | undefined;
  if (url.searchParams.get("warrantyStats") === "1") {
    const base = { ...f, warranty: "" as const };
    const counts = await Promise.all(WARRANTY_FILTERS.map(async (w) => {
      const r = await applyWarranty(applyFilters(client.from(ASSET_TABLE[kind]).select(withJoin("id", base), { count: "exact", head: true }), kind, access.level, access, base, range), kind, w, range);
      if (r.error) throw dbError(r.error);
      return [w, r.count || 0] as const;
    }));
    warrantyBuckets = Object.fromEntries(counts);
  }
  return respond({
    data,
    meta: pagingMeta(page, pageSize, total),
    total,
    stats: { total, attention, warrantyAttention, ...(warrantyBuckets ? { warrantyBuckets } : {}) },
    permissions: { manage: access.manage, level: access.level, seeFull: access.level === "full", seeCost: access.cost, facilityOnly: access.facilityOnly === true },
  });
}

/**
 * 第二批 E 組：年限到期篩選。名單由資料庫函式 ga_ws_due_equipment_ids 取得（已依年限到期日由近到遠，上限 5000），
 * 再分批（每批 300，避免網址過長）與其他篩選條件交集；結果維持年限到期日由近到遠的順序，分頁在名單上切。統計卡只算符合條件的這些設備。
 */
async function listByLifeDue(ctx: Context, kind: AssetKind, access: AssetAccess, f: Filters, client: any, range: { today: string; expiringEnd: string }, page: number, pageSize: number) {
  if (access.level !== "full") throw new GaError(403, "沒有查看設備年限的權限");
  const ids = await lifeDueIds(ctx, f.lifeDue as LifeDueFilter, f.storeId);
  const matched = new Map<string, any>();
  for (let i = 0; i < ids.length; i += 300) {
    const chunk = ids.slice(i, i + 300);
    const r = await applyFilters(client.from(ASSET_TABLE[kind]).select(withJoin("id,status,has_warranty,warranty_end_date", f)), kind, access.level, access, f, range).in("id", chunk);
    if (r.error) throw dbError(r.error);
    for (const row of (r.data || []) as any[]) matched.set(row.id, row);
  }
  const ordered = ids.filter((id) => matched.has(id));
  const total = ordered.length;
  const pageIds = ordered.slice((page - 1) * pageSize, page * pageSize);
  let rows: any[] = [];
  if (pageIds.length) {
    const res = await client.from(ASSET_TABLE[kind]).select(FULL_SELECT[kind]).in("id", pageIds);
    if (res.error) throw dbError(res.error);
    const byId = new Map<string, any>(((res.data || []) as any[]).map((r) => [r.id, r]));
    rows = pageIds.map((id) => byId.get(id)).filter(Boolean);
  }
  await Promise.all([relations(kind, rows, access.level), thumbnails(kind, rows), attachCost(ctx, access, rows)]);
  const data = rows.map((r) => pickAssetFields(kind, r, access.level, new Date(), access.cost));
  await attachLifeDue(ctx, data);
  const all = Array.from(matched.values());
  const attention = all.filter((r) => ATTENTION_STATUS[kind].includes(r.status)).length;
  const warrantyAttention = all.filter((r) => r.has_warranty === true && (!r.warranty_end_date || r.warranty_end_date <= range.expiringEnd)).length;
  return respond({
    data,
    meta: pagingMeta(page, pageSize, total),
    total,
    stats: { total, attention, warrantyAttention },
    permissions: { manage: access.manage, level: access.level, seeFull: true, seeCost: access.cost, facilityOnly: access.facilityOnly === true },
  });
}

// ---------------------------------------------------------------------------------------- 詳情
/** 金額欄位：有權限者從資料庫取值函式讀出再合併；沒有權限的人這幾個鍵根本不存在。rows 必須是已通過範圍檢查的資產。 */
async function attachCost(ctx: Context, access: Pick<AssetAccess, "cost" | "level">, rows: any[]) {
  if (!access.cost || access.level !== "full" || !rows.length) return;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const r = await rpc(ctx, "ga_ws_equipment_cost", { p_ids: chunk.map((x) => x.id) });
    mergeCostRows(chunk, r.data);
  }
}

async function loadOne(ctx: Context, kind: AssetKind, id: string, access: AssetAccess) {
  requireUuid(id, `${NOUN[kind]} id`);
  // 先用使用者身分確認這張卡「看得到」（列級權限＋店長門市範圍），完整層級再以服務端身分讀整列（資料庫對一般登入身分鎖了金額欄，不能用 select *）並拿掉金額欄。
  let q = (ctx.auth as any).from(ASSET_TABLE[kind]).select(access.level === "full" ? "id" : BASIC_SELECT[kind]).eq("id", id).is("deleted_at", null);
  if (access.storeIds) q = q.in("store_id", access.storeIds);
  const row = (await must(q.maybeSingle())) as any;
  if (!row) throw new GaError(404, `找不到${NOUN[kind]}`);
  if (access.level !== "full") return { ...row };
  const full = (await must((adminClient() as any).from(ASSET_TABLE[kind]).select("*").eq("id", id).is("deleted_at", null).maybeSingle())) as any;
  if (!full) throw new GaError(404, `找不到${NOUN[kind]}`);
  const out = stripAssetCost(full);
  await attachCost(ctx, access, [out]);
  return out;
}

async function warnings(ctx: Context, kind: AssetKind, row: Record<string, any>) {
  const out: { code: string; message: string; duplicate_count?: number }[] = [];
  const client: any = ctx.auth;
  if (kind === "equipment") {
    if (row.has_warranty === true && !row.warranty_end_date) out.push({ code: "WARRANTY_INCOMPLETE", message: "此設備標記為有保固，但尚未填寫保固到期日。" });
    if (row.brand && row.model && row.serial_number) {
      const r = await client.from("ga_equipment").select("id", { count: "exact", head: true }).eq("brand", row.brand).eq("model", row.model).eq("serial_number", row.serial_number).is("deleted_at", null).neq("id", row.id);
      if (!r.error && (r.count || 0) > 0) out.push({ code: "POSSIBLE_DUPLICATE_SERIAL", message: "同品牌、型號、序號已有其他未刪除設備，請確認是否重複建檔。", duplicate_count: r.count });
    }
  }
  return out;
}

async function one(ctx: Context, kind: AssetKind, rawId: string) {
  const access = await assetAccess(ctx, kind);
  const row = await loadOne(ctx, kind, rawId, access);
  await Promise.all([relations(kind, [row], access.level), thumbnails(kind, [row])]);
  // 進行中的設備轉移單（讀不到就當沒有：設備轉移單表有自己的讀取範圍）
  const t = await (ctx.auth as any).from("ga_asset_transfers").select("id,transfer_no,status,from_store_id,to_store_id,from_kind,to_kind,open_request_count,requested_at")
    .eq("asset_type", ASSET_TYPE[kind]).eq("asset_id", row.id).in("status", ["PENDING_HANDOVER", "PENDING_RECEIVE"]).maybeSingle();
  row.open_transfer = t.error ? null : t.data || null;
  return respond({
    data: pickAssetFields(kind, row, access.level, new Date(), access.cost),
    warnings: access.level === "full" ? await warnings(ctx, kind, row) : [],
    permissions: { manage: access.manage, level: access.level, seeFull: access.level === "full", seeCost: access.cost },
  });
}

// ---------------------------------------------------------------------------------------- 新增
const reasonOf = (_kind: AssetKind, value: unknown) => validated(() => equipmentReason(value));

export const EQUIPMENT_CREATE_CLOSED = "新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號";
async function create(ctx: Context, kind: AssetKind, _request: NextRequest): Promise<Response> {
  requireManage(ctx, kind);
  // 整併第一批 A1：設備不再能從這裡單筆新增，一律走期初建檔（才會有品號、設備卡號與財產編號）。設施（07）也一樣。
  throw new GaError(400, EQUIPMENT_CREATE_CLOSED, { code: "USE_PROPERTY_OPENING" });
}

// ---------------------------------------------------------------------------------------- 編輯
async function update(ctx: Context, kind: AssetKind, request: NextRequest, rawId: string) {
  if (!dbCan(ctx.permissions, GA.facilityManage)) requireManage(ctx, kind); // 設施管理可改 07 卡（資料庫列級權限限制範圍）
  requireUuid(rawId, `${NOUN[kind]} id`);
  const b = await body(request);
  if (Object.prototype.hasOwnProperty.call(b, "store_id")) throw new GaError(400, STORE_ID_EDIT_MESSAGE, { code: "STORE_NOT_EDITABLE" });
  const expected = typeof b.expected_updated_at === "string" ? b.expected_updated_at : "";
  if (!expected) throw new GaError(400, "缺少 expected_updated_at（請先載入資料再儲存）");
  const { expected_updated_at: _drop, ...fields } = b;
  // 第一期 A 組：沒有 general_affairs.asset_cost.view 的人送來的金額欄一律丟掉（畫面本來就沒有這個輸入框，也不能靠直接呼叫 API 改金額）。
  const cost = dbCan(ctx.permissions, GA.assetCostView);
  const normalized = dropCostFromPatch(validated(() => validateEquipmentPayload(fields, { partial: true })) as Record<string, any>, cost);
  // 保固：舊版整包送 specs: {} 會清空供應商與保固申請方式；改為只送有改的欄位，specs 合併。
  // 整列回傳（與舊版相同）；金額欄只在有權限時才有（loadOne 內處理），所以不能對 ga_equipment 用 select *。
  const loadAccess: AssetAccess = { level: "full", manage: true, storeIds: null, cost };
  const current = (await loadOne(ctx, kind, rawId, loadAccess)) as any;
  delete normalized.onboarding_status; // 貼標進度只能由貼標流程（上傳照片、總務複核）改，不能從編輯畫面直接改
  if (kind === "equipment" && normalized.has_warranty === false) normalized.warranty_end_date = null;
  if (kind === "equipment" && normalized.has_warranty === undefined && normalized.warranty_end_date && current.has_warranty !== true) {
    throw new GaError(400, "無保固時不可填寫保固到期日");
  }
  const terminal = TERMINAL_STATUS[kind];
  if (current.status === terminal && normalized.status && normalized.status !== terminal) throw new GaError(400, RESTORE_REQUIRED_MESSAGE, { code: "USE_RESTORE" });
  const changed = diffAssetPatch(current, normalized);
  // B9：有進行中的設備轉移單（待交出、待收到）時不能改成報廢／退役，要先取消設備轉移單（資料庫觸發器同規則，這裡先擋以回傳白話訊息）。
  if (changed.status && changed.status !== current.status && OPEN_TRANSFER_BLOCKED_STATUS[kind].includes(String(changed.status))) {
    const open = (await must((adminClient() as any).from("ga_asset_transfers").select("transfer_no").eq("asset_type", ASSET_TYPE[kind]).eq("asset_id", rawId)
      .in("status", ["PENDING_HANDOVER", "PENDING_RECEIVE"]).limit(1))) as any[];
    if (open?.length) throw new GaError(409, openTransferBlockMessage(kind, String(changed.status), open[0].transfer_no), { code: "OPEN_TRANSFER", transfer_no: open[0].transfer_no });
  }
  // ga-s2 F4：設備不能直接改成報廢，要開設備報廢單（資料庫守門觸發器同規則）；本來就是報廢、只改其他欄位不受影響。
  if (kind === "equipment" && changed.status === "SCRAPPED" && current.status !== "SCRAPPED") throw new GaError(400, SCRAP_MESSAGES.useScrapOrder, { code: "USE_SCRAP_ORDER" });
  if (changed.status === terminal) changed.qr_token_revoked_at = new Date().toISOString();
  const codeKey = CODE_COLUMN[kind];
  const codeChanged = codeKey in changed && !!current[codeKey];
  if (!Object.keys(changed).length) {
    if (current.updated_at !== expected) throw new GaError(409, `這個${NOUN[kind]}已被其他人修改，請重新載入後再儲存`, { code: "STALE" });
    await relations(kind, [current], "full");
    return respond({ data: pickAssetFields(kind, current, "full", new Date(), cost), warnings: await warnings(ctx, kind, current), changedFields: [] });
  }
  if (kind === "equipment") changed.updated_by = ctx.user.id;
  const updated = (await must((ctx.auth as any).from(ASSET_TABLE[kind]).update(changed).eq("id", rawId).eq("updated_at", expected).is("deleted_at", null).select("id").maybeSingle())) as any;
  if (!updated) throw new GaError(409, `這個${NOUN[kind]}已被其他人修改，請重新載入後再儲存`, { code: "STALE" });
  const row = (await loadOne(ctx, kind, rawId, loadAccess)) as any;
  await relations(kind, [row], "full");
  const w = await warnings(ctx, kind, row);
  if (codeChanged) w.push({ code: "LABEL_REPRINT", message: LABEL_REPRINT_MESSAGE });
  return respond({ data: pickAssetFields(kind, row, "full", new Date(), cost), warnings: w, changedFields: Object.keys(changed).filter((k) => !["updated_by", "qr_token_revoked_at"].includes(k)) });
}

// ---------------------------------------------------------------------------------------- 刪除、更正、恢復、未結案單
async function openOrders(ctx: Context, kind: AssetKind, rawId: string) {
  requireUuid(rawId, `${NOUN[kind]} id`);
  const r = await rpc(ctx, "ga_ws_asset_open_orders", { p_type: ASSET_TYPE[kind], p_id: rawId });
  // 第 4 批 G27：換店時哪些單會一起搬、哪些留下、哪些舊式工單要人工處理（發起轉移與更正所屬門市的確認視窗用）。
  const preview = await rpc(ctx, "ga_ws_asset_move_preview", { p_type: ASSET_TYPE[kind], p_id: rawId });
  return respond({ data: { ...r.data, ...normalizeMovePreview(preview.data) } });
}

async function remove(ctx: Context, kind: AssetKind, request: NextRequest, rawId: string) {
  requireManage(ctx, kind);
  requireUuid(rawId, `${NOUN[kind]} id`);
  const b = await body(request);
  const reason = reasonOf(kind, b.reason ?? b.deletion_reason);
  let r;
  try {
    r = await rpc(ctx, "ga_ws_delete_asset", { p_type: ASSET_TYPE[kind], p_id: rawId, p_reason: reason, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
  } catch (error) {
    // ga-s2 F4：不能再「改為報廢」，訊息改成指向設備報廢單（資料庫函式文字不改）。
    if (kind === "equipment" && error instanceof GaError && error.extra?.code === "OPEN_ORDERS") {
      throw new GaError(error.status, String(error.message).replace("（可改為「報廢」）", "（要淘汰請改開設備報廢單）"), error.extra);
    }
    throw error;
  }
  return respond({ data: r.data });
}

async function correctStore(ctx: Context, kind: AssetKind, request: NextRequest, rawId: string) {
  requireManage(ctx, kind);
  requireUuid(rawId, `${NOUN[kind]} id`);
  const b = await body(request);
  const to = requireUuid(b.to_store_id, "新門市 id");
  const r = await rpc(ctx, "ga_ws_correct_asset_store", {
    p_type: ASSET_TYPE[kind], p_id: rawId, p_to_store_id: to, p_reason: String(b.reason ?? ""), p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null,
  });
  return respond({ data: r.data });
}

async function restore(ctx: Context, kind: AssetKind, request: NextRequest, rawId: string) {
  requireManage(ctx, kind);
  requireUuid(rawId, `${NOUN[kind]} id`);
  const b = await body(request);
  const r = await rpc(ctx, "ga_ws_restore_asset", { p_type: ASSET_TYPE[kind], p_id: rawId, p_reason: String(b.reason ?? ""), p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
  return respond({ data: r.data });
}

async function events(ctx: Context, kind: AssetKind, rawId: string) {
  await assetAccess(ctx, kind); // 沒有查看權限也不是名單店長：403（異動紀錄本身另由資料庫列級權限限制範圍）
  requireUuid(rawId, `${NOUN[kind]} id`);
  const res = await (ctx.auth as any).from("ga_asset_events").select("*").eq("asset_type", ASSET_TYPE[kind]).eq("asset_id", rawId).order("created_at", { ascending: false }).order("id").limit(200);
  if (res.error) throw dbError(res.error);
  const rows = (res.data || []) as any[];
  const ids = Array.from(new Set(rows.flatMap((r) => [r.from_store_id, r.to_store_id]).filter(Boolean)));
  const stores = ids.length ? (((await must((adminClient() as any).from("stores").select("id,store_code,store_name,short_name").in("id", ids))) as any[]) || []) : [];
  const name = new Map(stores.map((s) => [s.id, `${s.store_code} ${s.short_name || s.store_name}`]));
  // 第 4 批 G27：換店事件（轉移完成、更正所屬門市）標上這次一起搬走的單數；看不到搬單明細的人（只是店長身分）略過，不影響異動紀錄本身。
  const movedByEvent = new Map<string, { moved: number; unlinked: number }>();
  const moved = await (ctx.auth as any).rpc("ga_ws_asset_moved_list", { p_type: ASSET_TYPE[kind], p_asset_id: rawId, p_transfer_id: null });
  if (!moved.error && moved.data?.ok === true) {
    for (const m of (moved.data.data || []) as any[]) {
      if (!m.asset_event_id) continue;
      const cur = movedByEvent.get(m.asset_event_id) || { moved: 0, unlinked: 0 };
      if (m.kind === "REQUEST") cur.moved += 1;
      if (m.kind === "UNLINKED_WORK_ORDER") cur.unlinked += 1;
      movedByEvent.set(m.asset_event_id, cur);
    }
  }
  return respond({
    data: rows.map((r) => ({
      ...r, from_store_name: name.get(r.from_store_id) || null, to_store_name: name.get(r.to_store_id) || null,
      moved_request_count: movedByEvent.get(r.id)?.moved ?? 0, unlinked_work_order_count: movedByEvent.get(r.id)?.unlinked ?? 0,
    })),
  });
}

export { warrantyInput, warrantyState };
