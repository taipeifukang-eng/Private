// 財產目錄、建檔確認 API（規格第 5 節）。掛在 /api/workspace/general-affairs/property/ 下：
//   GET  filters                  篩選與編輯用參考資料（財產查看或管理）
//   GET  catalog                  財產目錄（唯讀、篩選、分頁）；GET catalog/export 匯出用整批資料（上限 5000）
//   GET  items/:id                單件詳細與財產事件紀錄
//   GET  confirm                  建檔確認清單（只列草稿 DRAFT）
//   PATCH confirm/items/:id       修改草稿設備的建檔欄位
//   POST confirm/confirm          勾選確認（DRAFT -> CONFIRMED，一次 1～500 件）
//   POST confirm/judgement        改列帳／列管判斷（原因必填；可勾選重新產生財產編號，舊號作廢）
//   opening/*                     期初建檔（見 property-import.ts）
// 目錄讀資料用 service_role（總部／倉庫設備 store_id 為空，列級權限只開給設備查看者），所以權限在這裡以資料庫語意（無管理員後備）把關：
// 目錄＝財產查看或財產管理（會計只要財產查看就能看，不需要其他總務權限）；建檔確認與期初建檔＝財產管理。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { maskCatalogCost } from "./asset-cost-rules";
import {
  buildRegisterPatch, CATALOG_EXPORT_LIMIT, CATALOG_PAGE_SIZE, parseCatalogFilters, placeText, useUnitText,
  type CatalogFilters, type CatalogRow, type HolderKind,
} from "./property-register-rules";
import { loadReference, openingApi, requirePropertyManage } from "./property-import";
import type { PropertyType } from "./property-rules";
import { isUuid, orIlike, pagingMeta } from "./rules";
import { body, GaError, must, respond, rpc, validated, type Context } from "./server";

export async function propertyApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [head, sub, id] = rest;
  const m = request.method;
  if (head === "opening") return openingApi(ctx, request, rest.slice(1));
  if (head === "filters" && m === "GET") return filters(ctx);
  if (head === "catalog" && !sub && m === "GET") return catalog(ctx, new URL(request.url));
  if (head === "catalog" && sub === "export" && m === "GET") return catalogExport(ctx, new URL(request.url));
  if (head === "items" && sub && !id && m === "GET") return itemDetail(ctx, sub);
  if (head === "employees" && m === "GET") return employeeSearch(ctx, new URL(request.url));
  if (head === "confirm") {
    if (!sub && m === "GET") return confirmList(ctx, new URL(request.url));
    if (sub === "items" && id && m === "PATCH") return updateDraft(ctx, request, id);
    if (sub === "confirm" && m === "POST") return confirmMany(ctx, request);
    if (sub === "judgement" && m === "POST") return changeJudgement(ctx, request);
  }
  throw new GaError(404, "找不到這個功能");
}

/** 第一期 A 組：有「看設備與財產購入／取得金額」才給金額（資料庫語意，沒有管理員後備）。 */
const canSeeCost = (ctx: Context) => dbCan(ctx.permissions, GA.assetCostView);

function requireView(ctx: Context) {
  if (!dbCan(ctx.permissions, GA.propertyView, GA.propertyManage)) throw new GaError(403, "沒有查看財產目錄的權限");
}

async function filters(ctx: Context) {
  requireView(ctx);
  const ref = await loadReference();
  return respond({
    stores: ref.stores, departments: ref.departments, locations: ref.locations, assetClasses: ref.assetClasses, mgmtCategories: ref.mgmtCategories,
    itemCategories: ref.itemCategories.map((c: any) => ({ id: c.id, code: c.code, name: c.name, mgmt_code: c.mgmt_code })),
    canManage: dbCan(ctx.permissions, GA.propertyManage),
  });
}

const EQUIPMENT_COLUMNS = "id,asset_code,name,brand,model,serial_number,specs,status,purchased_at,acquisition_amount_gross,acquisition_amount_net,useful_life_years,property_type,property_no,legacy_property_no,asset_class_code,registration_status,store_id,use_department_id,inventory_location_id,onboarding_status,area,location_detail,notes,updated_at,part_id";

/** 組目錄查詢。需要依管理分類／品類篩選時，改用 !inner 內連接料件與品類。 */
export async function buildQuery(admin: any, f: CatalogFilters, extra: { registration?: "DRAFT"; importBatchId?: string; needsNo?: boolean }, withCount: boolean): Promise<{ query: any }> {
  const joinPart = !!(f.mgmtCode || f.itemCategoryId);
  const embed = joinPart
    ? "ga_parts!inner(part_code,legacy_part_code,specification,ga_item_categories!inner(code,name,mgmt_code))"
    : "ga_parts(part_code,legacy_part_code,specification,ga_item_categories(code,name,mgmt_code))";
  let q = admin.from("ga_equipment").select(`${EQUIPMENT_COLUMNS},${embed}`, withCount ? { count: "exact" } : undefined).is("deleted_at", null);
  if (f.type === "TAGGED") q = q.in("property_type", ["LEDGER", "CONTROL"]);
  else if (f.type !== "ALL") q = q.eq("property_type", f.type);
  if (f.assetClass) q = q.eq("asset_class_code", f.assetClass);
  if (f.mgmtCode) q = q.eq("ga_parts.ga_item_categories.mgmt_code", f.mgmtCode);
  if (f.itemCategoryId) q = q.eq("ga_parts.item_category_id", f.itemCategoryId);
  if (f.storeId) q = q.eq("store_id", f.storeId);
  if (f.departmentId) q = q.eq("use_department_id", f.departmentId);
  if (f.locationId) q = q.eq("inventory_location_id", f.locationId);
  if (f.holder === "STORE") q = q.not("store_id", "is", null);
  else if (f.holder === "DEPARTMENT") q = q.is("store_id", null).not("use_department_id", "is", null);
  else if (f.holder === "WAREHOUSE") q = q.is("store_id", null).is("use_department_id", null);
  if (f.status) q = q.eq("status", f.status);
  if (f.onboarding) q = q.eq("onboarding_status", f.onboarding);
  const registration = extra.registration || f.registration;
  if (registration) q = q.eq("registration_status", registration);
  if (extra.importBatchId) q = q.eq("specs->>property_import_batch_id", extra.importBatchId);
  if (extra.needsNo) q = q.neq("property_type", "NONE").is("property_no", null);
  if (f.q) {
    const cols = ["name", "asset_code", "property_no", "legacy_property_no", "serial_number", "model"];
    let or = orIlike(cols, f.q);
    if (f.q.length >= 3) {
      const safe = f.q.replace(/[%,()"\\]/g, "");
      if (safe) {
        const parts = ((await must(admin.from("ga_parts").select("id").or(`part_code.ilike."%${safe}%",legacy_part_code.ilike."%${safe}%"`).limit(200))) as any[]) || [];
        if (parts.length) or += `,part_id.in.(${parts.map((p) => p.id).join(",")})`;
      }
    }
    if (or) q = q.or(or);
  }
  // 包成物件回傳：查詢建構器本身是 thenable，直接從 async 函式回傳會被自動執行。
  return { query: q.order("property_no", { ascending: true, nullsFirst: false }).order("asset_code", { ascending: true, nullsFirst: false }).order("id") };
}

/** 把設備列補上保管人、使用單位、位置、資產分類名稱，轉成目錄列。 */
export async function toCatalogRows(admin: any, rows: any[], canSeeCost = false): Promise<CatalogRow[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id as string);
  const custody = new Map<string, any>();
  for (let i = 0; i < ids.length; i += 100) {
    const part = ((await must(admin.from("ga_equipment_custody_v").select("equipment_id,holder_kind,use_department_name,location_name,custodian_name").in("equipment_id", ids.slice(i, i + 100)))) as any[]) || [];
    for (const c of part) custody.set(c.equipment_id, c);
  }
  const storeIds = Array.from(new Set(rows.map((r) => r.store_id).filter(Boolean)));
  const stores = new Map<string, string>();
  for (let i = 0; i < storeIds.length; i += 100) {
    const part = ((await must(admin.from("stores").select("id,store_code,store_name,short_name").in("id", storeIds.slice(i, i + 100)))) as any[]) || [];
    for (const s of part) stores.set(s.id, `${s.store_code} ${s.short_name || s.store_name}`);
  }
  const classes = new Map<string, string>((((await must(admin.from("ga_asset_classes").select("code,name"))) as any[]) || []).map((c) => [c.code, c.name]));
  // 第一期 A 組：沒有 general_affairs.asset_cost.view 的人，含稅／未稅金額鍵根本不送出（maskCatalogCost）。
  return rows.map((r) => {
    const c = custody.get(r.id);
    const kind = (c?.holder_kind || (r.store_id ? "STORE" : r.use_department_id ? "DEPARTMENT" : "WAREHOUSE")) as HolderKind;
    const part = r.ga_parts || null;
    const cat = part?.ga_item_categories || null;
    const row = {
      id: r.id,
      assetCode: r.asset_code ?? null,
      propertyNo: r.property_no ?? null,
      propertyType: (r.property_type || "NONE") as PropertyType,
      partCode: part?.part_code ?? null,
      legacyPartCode: part?.legacy_part_code ?? null,
      itemCategoryName: cat ? `${cat.code} ${cat.name}` : null,
      mgmtCode: cat?.mgmt_code ?? null,
      name: r.name,
      spec: (r.specs && typeof r.specs === "object" ? (r.specs as any).spec_text : null) || part?.specification || null,
      brand: r.brand ?? null,
      model: r.model ?? null,
      serialNumber: r.serial_number ?? null,
      acquiredAt: r.purchased_at ?? null,
      grossAmount: r.acquisition_amount_gross === null || r.acquisition_amount_gross === undefined ? null : Number(r.acquisition_amount_gross),
      netAmount: r.acquisition_amount_net === null || r.acquisition_amount_net === undefined ? null : Number(r.acquisition_amount_net),
      usefulLifeYears: r.useful_life_years === null || r.useful_life_years === undefined ? null : Number(r.useful_life_years),
      assetClassCode: r.asset_class_code ?? null,
      assetClassName: r.asset_class_code ? classes.get(r.asset_class_code) ?? null : null,
      holderKind: kind,
      useUnit: useUnitText(kind, r.store_id ? stores.get(r.store_id) : null, c?.use_department_name),
      custodian: c?.custodian_name || "",
      location: placeText(kind, c?.location_name, r.location_detail, r.area),
      locationDetail: r.location_detail ?? null,
      status: r.status,
      registrationStatus: r.registration_status,
      onboardingStatus: r.onboarding_status ?? null,
      legacyPropertyNo: r.legacy_property_no ?? null,
      notes: r.notes ?? null,
      updatedAt: r.updated_at,
    } satisfies CatalogRow;
    return maskCatalogCost(row, canSeeCost);
  });
}

async function catalog(ctx: Context, url: URL) {
  requireView(ctx);
  const f = parseCatalogFilters(url.searchParams);
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page") || 1)) || 1);
  const from = (page - 1) * CATALOG_PAGE_SIZE;
  const admin: any = adminClient();
  const { query } = await buildQuery(admin, f, {}, true);
  const res = await query.range(from, from + CATALOG_PAGE_SIZE - 1);
  if (res.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  const rows = await toCatalogRows(admin, (res.data as any[]) || [], canSeeCost(ctx));
  return respond({ rows, ...pagingMeta(page, CATALOG_PAGE_SIZE, res.count || 0), filters: f, seeCost: canSeeCost(ctx) });
}

async function catalogExport(ctx: Context, url: URL) {
  requireView(ctx);
  const f = parseCatalogFilters(url.searchParams);
  const admin: any = adminClient();
  const out: CatalogRow[] = [];
  let total = 0;
  for (let from = 0; from < CATALOG_EXPORT_LIMIT; from += 1000) {
    const { query } = await buildQuery(admin, f, {}, from === 0);
    const res = await query.range(from, Math.min(from + 999, CATALOG_EXPORT_LIMIT - 1));
    if (res.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
    if (from === 0) total = res.count || 0;
    const page = (res.data as any[]) || [];
    out.push(...(await toCatalogRows(admin, page, canSeeCost(ctx))));
    if (page.length < 1000) break;
  }
  return respond({ rows: out, total, truncated: total > out.length, limit: CATALOG_EXPORT_LIMIT, seeCost: canSeeCost(ctx) });
}

async function itemDetail(ctx: Context, id: string) {
  requireView(ctx);
  if (!isUuid(id)) throw new GaError(400, "設備 id 格式錯誤");
  const admin: any = adminClient();
  const { query } = await buildQuery(admin, parseCatalogFilters(new URLSearchParams("type=ALL")), {}, false);
  const found = ((await must(query.eq("id", id).limit(1))) as any[]) || [];
  if (!found.length) throw new GaError(404, "找不到這件設備");
  const [row] = await toCatalogRows(admin, found, canSeeCost(ctx));
  const events = ((await must(admin.from("ga_property_events").select("id,event_type,from_value,to_value,voided_property_no,new_property_no,reason,actor_name,created_at").eq("equipment_id", id).order("created_at", { ascending: false }).limit(50))) as any[]) || [];
  return respond({ item: row, events, seeCost: canSeeCost(ctx) });
}

async function confirmList(ctx: Context, url: URL) {
  requirePropertyManage(ctx);
  const f = parseCatalogFilters(url.searchParams, "ALL");
  const batch = (url.searchParams.get("importBatchId") || "").trim();
  const needsNo = url.searchParams.get("needsNo") === "1";
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page") || 1)) || 1);
  const from = (page - 1) * CATALOG_PAGE_SIZE;
  const admin: any = adminClient();
  const { query } = await buildQuery(admin, f, { registration: "DRAFT", importBatchId: isUuid(batch) ? batch : undefined, needsNo }, true);
  const res = await query.range(from, from + CATALOG_PAGE_SIZE - 1);
  if (res.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  const rows = await toCatalogRows(admin, (res.data as any[]) || [], canSeeCost(ctx));
  // 全部草稿的總數與「需要編號卻沒有編號」的件數（不受篩選影響，顯示在頁首）
  const [all, missing] = await Promise.all([
    admin.from("ga_equipment").select("id", { count: "exact", head: true }).is("deleted_at", null).eq("registration_status", "DRAFT"),
    admin.from("ga_equipment").select("id", { count: "exact", head: true }).is("deleted_at", null).eq("registration_status", "DRAFT").neq("property_type", "NONE").is("property_no", null),
  ]);
  return respond({ rows, ...pagingMeta(page, CATALOG_PAGE_SIZE, res.count || 0), draftTotal: all.count || 0, missingNoTotal: missing.count || 0, seeCost: canSeeCost(ctx) });
}

async function updateDraft(ctx: Context, request: NextRequest, id: string) {
  requirePropertyManage(ctx);
  if (!isUuid(id)) throw new GaError(400, "設備 id 格式錯誤");
  const b = await body(request);
  const patch = validated(() => buildRegisterPatch((b.patch && typeof b.patch === "object" ? b.patch : {}) as Record<string, unknown>));
  // 沒有金額權限的人不能改取得金額（畫面沒有這兩格；直接呼叫 API 送來的金額丟掉，不改）。
  if (!canSeeCost(ctx)) { delete (patch as Record<string, unknown>).acquisition_amount_gross; delete (patch as Record<string, unknown>).acquisition_amount_net; }
  const expected = typeof b.expectedUpdatedAt === "string" && b.expectedUpdatedAt ? b.expectedUpdatedAt : null;
  const r = await rpc(ctx, "ga_ws_property_register_update", { p_equipment_id: id, p_patch: patch, p_expected_updated_at: expected });
  return respond({ data: r.data });
}

async function confirmMany(ctx: Context, request: NextRequest) {
  requirePropertyManage(ctx);
  const b = await body(request);
  const ids = Array.isArray(b.ids) ? Array.from(new Set(b.ids.map(String))) : [];
  if (!ids.length || ids.length > 500) throw new GaError(400, "一次請選 1 到 500 件");
  if (ids.some((i) => !isUuid(i))) throw new GaError(400, "設備 id 格式錯誤");
  const r = await rpc(ctx, "ga_ws_registration_confirm", { p_ids: ids });
  return respond({ data: r.data });
}

async function changeJudgement(ctx: Context, request: NextRequest) {
  requirePropertyManage(ctx);
  const b = await body(request);
  const id = String(b.id || "");
  if (!isUuid(id)) throw new GaError(400, "設備 id 格式錯誤");
  const type = String(b.newType || "");
  if (!["LEDGER", "CONTROL", "NONE"].includes(type)) throw new GaError(400, "判斷結果只能是列帳、列管或不編號");
  const reason = String(b.reason || "").trim();
  if (!reason) throw new GaError(400, "請填寫改判斷原因");
  const expected = typeof b.expectedUpdatedAt === "string" && b.expectedUpdatedAt ? b.expectedUpdatedAt : null;
  const r = await rpc(ctx, "ga_ws_property_change_judgement", { p_equipment_id: id, p_new_type: type, p_reason: reason, p_regenerate: b.regenerate === true, p_expected_updated_at: expected });
  return respond({ data: r.data });
}

/** 建檔確認編輯保管人用：依員工編號或姓名搜尋在職員工（最多 20 筆）。 */
async function employeeSearch(ctx: Context, url: URL) {
  requirePropertyManage(ctx);
  const q = (url.searchParams.get("q") || "").trim();
  if (q.length < 1) return respond({ rows: [] });
  const admin: any = adminClient();
  const rows = ((await must(admin.from("store_employees").select("id,employee_code,employee_name,current_position,store_id").or(orIlike(["employee_name", "employee_code"], q)).eq("is_active", true).order("employee_name").limit(20))) as any[]) || [];
  return respond({ rows: rows.map((r) => ({ id: r.id, code: r.employee_code, name: r.employee_name, position: r.current_position })) });
}
