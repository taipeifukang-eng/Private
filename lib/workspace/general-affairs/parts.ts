// G03 料件主檔 API。
// Q5：只有店長身分（沒有料件查看／管理權限）時，料件看不到內部備註。
// Q6（選 b）：補編輯、停用、刪除。刪除須填原因，且無庫存、無未結單；有庫存或有過庫存交易後單位欄位鎖定；
//   新增遇到「品牌＋型號＋規格」相同的既有料件時，先回傳既有料件，使用者確認後（confirm_duplicate）才建立。
import { NextRequest } from "next/server";
import { validateDeletionReason, validatePartPayload } from "../../general-affairs/parts/validation";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { dposKey, isNewPartCode, partCreateCategoryError, partWarrantyError, warrantyDbMessage, type DposDuplicate } from "./item-master-rules";
import { compatGet, compatPut, labelImageClear, labelImageSet, labelNoteSet } from "./part-compat";
import { partLabelImages } from "./label-hints";
import {
  changedUnitFields, duplicateKey, FILTERS_BOOL, isUuid, orIlike, pagingMeta, parsePaging,
  partColumns, PART_SORT_COLUMNS, stripNotes, UNIT_LOCK_MESSAGE, partDeleteBlockText,
} from "./rules";
import { GaError, body, dbError, must, respond, rpc, validated, type Context } from "./server";

/** 品類勾「保固必填」但品號沒填保固月數時，資料庫觸發器會擋；轉成 422 與代碼，與修改單位欄位的路徑（ga_ws_update_part_guarded）一致。 */
function warrantyInvalid(e: unknown): never {
  const msg = e instanceof GaError ? warrantyDbMessage(e.message) : null;
  if (e instanceof GaError && (msg || /保固月數/.test(e.message))) throw new GaError(422, msg || e.message, { code: "WARRANTY_REQUIRED" });
  throw e;
}

/** 依品類檢查保固必填（儲存前先擋，回 422 WARRANTY_REQUIRED；資料庫觸發器是最後防線）。 */
async function assertWarranty(itemCategoryId: unknown, months: unknown) {
  const id = String(itemCategoryId ?? "").trim();
  if (!isUuid(id)) return;
  const cat = (await must((adminClient() as any).from("ga_item_categories").select("requires_warranty").eq("id", id).maybeSingle())) as any;
  const err = partWarrantyError(cat?.requires_warranty === true, months === undefined ? null : (months as number | null));
  if (err) throw new GaError(422, err, { code: "WARRANTY_REQUIRED" });
}

async function catalogAccess(ctx: Context) {
  const privileged = dbCan(ctx.permissions, GA.partView, GA.partManage);
  if (privileged) return { canSeeNotes: true, manage: dbCan(ctx.permissions, GA.partManage) };
  // 店長（含代理店長）：舊版 canAccessPartCatalog；改為看不到內部備註（Q5）。
  const { data } = await (ctx.auth as any).rpc("current_user_is_store_manager");
  if (data === true) return { canSeeNotes: false, manage: false };
  throw new GaError(403, "沒有料件查看權限");
}

export async function partsApi(ctx: Context, request: NextRequest, rest: string[]) {
  const method = request.method;
  const [id, action] = rest;
  if (method === "GET" && !id) return list(ctx, new URL(request.url));
  // 第一期 B 組：DPOS 貨號重複提示（只提示、不擋存）
  if (method === "GET" && id === "dpos-dup" && !action) return dposDup(ctx, new URL(request.url));
  if (method === "GET" && id && !action) return one(ctx, id);
  if (method === "GET" && id && action === "usage") return usage(ctx, id);
  // 適用料件（相容性）與貼標位置說明、範例圖（第二批：放在品號）
  if (id && !isUuid(id) && ["compat", "label-hint", "label-image"].includes(action || "")) throw new GaError(400, "料件 id 格式錯誤");
  if (method === "GET" && id && action === "compat") return compatGet(ctx, id);
  if (method === "PUT" && id && action === "compat") return compatPut(ctx, request, id);
  if (method === "PUT" && id && action === "label-hint") return labelNoteSet(ctx, request, id);
  if (method === "POST" && id && action === "label-image") return labelImageSet(ctx, request, id);
  if (method === "DELETE" && id && action === "label-image") return labelImageClear(ctx, id);
  if (method === "POST" && !id) return create(ctx, request);
  if (method === "POST" && id && action === "assign-category") return assignCategory(ctx, request, id);
  if (method === "PATCH" && id && !action) return update(ctx, request, id);
  if (method === "DELETE" && id && !action) return remove(ctx, request, id);
  throw new GaError(404, "找不到這個功能");
}

async function list(ctx: Context, url: URL) {
  const access = await catalogAccess(ctx);
  const { page, pageSize, from, to } = parsePaging(url.searchParams);
  const sortBy = PART_SORT_COLUMNS.has(url.searchParams.get("sortBy") || "") ? url.searchParams.get("sortBy")! : "updated_at";
  const ascending = url.searchParams.get("sortOrder") === "asc";
  let query = (ctx.auth as any).from("ga_parts").select(partColumns(access.canSeeNotes), { count: "exact" }).is("deleted_at", null);
  const search = (url.searchParams.get("search") || "").trim();
  if (search) query = query.or(orIlike(["name", "part_code", "dpos_code", "legacy_part_code", "barcode", "brand", "model", "specification"], search));
  // 缺 DPOS 篩選：讓總務慢慢補貨號（DPOS 選填）
  if (url.searchParams.get("missingDpos") === "1" || url.searchParams.get("missingDpos") === "true") query = query.is("dpos_code", null);
  // 總務整併 A3：料件列表改用品類／管理分類篩選。
  const itemCategoryId = url.searchParams.get("itemCategoryId") || "";
  const mgmtCode = (url.searchParams.get("mgmtCode") || "").trim();
  if (itemCategoryId) {
    if (!isUuid(itemCategoryId)) throw new GaError(400, "品類 id 格式錯誤");
    query = query.eq("item_category_id", itemCategoryId);
  } else if (mgmtCode) {
    if (!/^[0-9]{2}$/.test(mgmtCode)) throw new GaError(400, "管理分類碼格式錯誤");
    const cats = (await must((adminClient() as any).from("ga_item_categories").select("id").eq("mgmt_code", mgmtCode))) as any[];
    const ids = (cats || []).map((c) => c.id);
    query = ids.length ? query.in("item_category_id", ids) : query.eq("item_category_id", "00000000-0000-0000-0000-000000000000");
  }
  const brand = (url.searchParams.get("brand") || "").trim();
  if (brand) query = query.ilike("brand", brand.replace(/[%_]/g, "\\$&"));
  const active = FILTERS_BOOL(url.searchParams.get("isActive"));
  if (active !== null) query = query.eq("is_active", active);
  const res = await query.order(sortBy, { ascending }).order("id").range(from, to);
  if (res.error) throw dbError(res.error);
  await attachItemCategories((res.data || []) as any[]);
  return respond({
    data: res.data || [],
    meta: pagingMeta(page, pageSize, res.count || 0),
    permissions: { manage: access.manage, seeNotes: access.canSeeNotes },
  });
}

/** 同一個 DPOS 貨號已被哪些品號使用（不分大小寫、排除自己與已刪除者；最多 10 筆）。沒有貨號回空陣列。重複只提示、仍可儲存。 */
async function dposDuplicatesOf(ctx: Context, dpos: unknown, excludeId?: string): Promise<DposDuplicate[]> {
  if (!dposKey(dpos)) return [];
  const r = await rpc(ctx, "ga_ws_part_dpos_dup", { p_dpos: String(dpos), p_exclude_part: excludeId && isUuid(excludeId) ? excludeId : null });
  return ((r.data as DposDuplicate[]) || []);
}

async function dposDup(ctx: Context, url: URL) {
  if (!dbCan(ctx.permissions, GA.partView, GA.partManage, GA.itemMasterView, GA.itemMasterManage)) throw new GaError(403, "沒有料件查看權限");
  const exclude = (url.searchParams.get("exclude") || "").trim();
  if (exclude && !isUuid(exclude)) throw new GaError(400, "料件 id 格式錯誤");
  const dpos = (url.searchParams.get("dpos") || "").trim().slice(0, 120);
  return respond({ data: await dposDuplicatesOf(ctx, dpos, exclude || undefined) });
}

async function duplicatesOf(ctx: Context, part: Record<string, any>, excludeId?: string) {
  const key = duplicateKey(part);
  if (!key) return [];
  let q = (ctx.auth as any)
    .from("ga_parts")
    .select("id,name,part_code,brand,model,specification,base_unit,is_active")
    .eq("brand", key.brand)
    .eq("model", key.model)
    .eq("specification", key.specification)
    .is("deleted_at", null)
    .limit(5);
  if (excludeId) q = q.neq("id", excludeId);
  return ((await must(q)) as any[]) || [];
}

async function one(ctx: Context, rawId: string) {
  const access = await catalogAccess(ctx);
  if (!isUuid(rawId)) throw new GaError(400, "料件 id 格式錯誤");
  const row = (await must((ctx.auth as any).from("ga_parts").select(partColumns(access.canSeeNotes)).eq("id", rawId).is("deleted_at", null).maybeSingle())) as any;
  if (!row) throw new GaError(404, "找不到料件");
  const warnings = access.manage ? await duplicatesOf(ctx, row, row.id) : [];
  await attachItemCategories([row]);
  row.label_image = (await partLabelImages([row.id])).get(row.id) ?? null;
  const dposDuplicates = access.manage ? await dposDuplicatesOf(ctx, row.dpos_code, row.id) : [];
  return respond({ data: stripNotes(row, access.canSeeNotes), duplicates: warnings, dpos_duplicates: dposDuplicates, permissions: { manage: access.manage, seeNotes: access.canSeeNotes } });
}

async function usage(ctx: Context, rawId: string) {
  if (!dbCan(ctx.permissions, GA.partView, GA.partManage)) throw new GaError(403, "沒有料件查看權限");
  if (!isUuid(rawId)) throw new GaError(400, "料件 id 格式錯誤");
  const r = await rpc(ctx, "ga_ws_part_usage", { p_part_id: rawId });
  return respond({ data: r.data, deleteBlock: partDeleteBlockText(r.data) });
}


/** 商品主檔：料件列帶上品類（管理分類碼、英文碼、名稱）。品類表依權限控管讀取，所以由服務端補，不用巢狀查詢。 */
async function attachItemCategories(rows: any[]) {
  const ids = Array.from(new Set(rows.map((r) => r?.item_category_id).filter(Boolean)));
  for (const r of rows) r.item_category = null;
  if (!ids.length) return;
  const cats = (await must((adminClient() as any).from("ga_item_categories").select("id,mgmt_code,code,name,is_active,requires_brand,requires_model,requires_serial_number,requires_warranty").in("id", ids))) as any[];
  const byId = new Map((cats || []).map((c) => [c.id, c]));
  for (const r of rows) r.item_category = byId.get(r.item_category_id) || null;
}

/** 新增料件時選了品類：品類必須存在且啟用（品號才取得到）。 */
async function usableItemCategory(raw: unknown) {
  const id = String(raw ?? "").trim();
  if (!isUuid(id)) throw new GaError(400, "品類 id 格式錯誤");
  const cat = (await must((adminClient() as any).from("ga_item_categories").select("id,code,name,is_active").eq("id", id).maybeSingle())) as any;
  if (!cat) throw new GaError(400, "找不到這個品類");
  if (!cat.is_active) throw new GaError(400, `品類「${cat.name}」已停用，不能用來產生品號`);
  return cat as { id: string; code: string; name: string };
}

const NEW_CODE_MESSAGE = "新格式品號（例如 01MONI001）由系統依品類自動產生，不能手動輸入；請用「指定品類並改成新品號」";

async function create(ctx: Context, request: NextRequest) {
  if (!dbCan(ctx.permissions, GA.partManage)) throw new GaError(403, "沒有料件管理權限");
  const b = await body(request);
  // 總務整併 A3：品類必選、品號由系統產生；不再接受手打代碼，也不要求舊「料件分類」。
  const categoryError = partCreateCategoryError(b);
  if (categoryError) throw new GaError(400, categoryError);
  const rawCategory = b.item_category_id;
  const payload = validated(() => validatePartPayload(b)) as Record<string, any>;
  await usableItemCategory(rawCategory);
  await assertWarranty(rawCategory, payload.default_warranty_months);
  delete payload.part_code; // 品號由資料庫依品類取號
  const duplicates = await duplicatesOf(ctx, payload);
  if (duplicates.length && b.confirm_duplicate !== true) {
    throw new GaError(409, "已有品牌、型號與規格相同的料件，請確認是否仍要新增", { code: "DUPLICATE", duplicates });
  }
  let row = (await must((ctx.auth as any).from("ga_parts").insert(payload).select("*").single()).catch(warrantyInvalid)) as any;
  try {
    await rpc(ctx, "ga_ws_assign_part_code", { p_part_id: row.id, p_item_category_id: String(rawCategory).trim() });
  } catch (e) {
    // 取號失敗（極少見：剛好被停用或流水用完）時，把剛建立、還沒被任何地方用到的料件移除，避免留下沒有品號的半成品。
    await (adminClient() as any).from("ga_parts").delete().eq("id", row.id);
    throw e;
  }
  row = await must((ctx.auth as any).from("ga_parts").select("*").eq("id", row.id).single());
  await attachItemCategories([row]);
  return respond({ data: row, duplicates, dpos_duplicates: await dposDuplicatesOf(ctx, row.dpos_code, row.id) }, 201);
}

/** 既有料件指定品類並改成新品號（舊代碼保存在 legacy_part_code；已經有新品號的料件不能再改品類）。 */
async function assignCategory(ctx: Context, request: NextRequest, rawId: string) {
  if (!dbCan(ctx.permissions, GA.partManage, GA.itemMasterManage)) throw new GaError(403, "沒有料件管理權限");
  if (!isUuid(rawId)) throw new GaError(400, "料件 id 格式錯誤");
  const b = await body(request);
  const cat = await usableItemCategory(b.item_category_id);
  const cur = (await must((ctx.auth as any).from("ga_parts").select("default_warranty_months").eq("id", rawId).is("deleted_at", null).maybeSingle())) as any;
  if (!cur) throw new GaError(404, "找不到料件");
  await assertWarranty(cat.id, cur.default_warranty_months);
  const r = await rpc(ctx, "ga_ws_assign_part_code", { p_part_id: rawId, p_item_category_id: cat.id }).catch(warrantyInvalid);
  const row = r.data?.part ? { ...r.data.part } : null;
  if (row) await attachItemCategories([row]);
  return respond({ data: row, part_code: r.data?.part_code });
}

async function update(ctx: Context, request: NextRequest, rawId: string) {
  if (!dbCan(ctx.permissions, GA.partManage)) throw new GaError(403, "沒有料件管理權限");
  if (!isUuid(rawId)) throw new GaError(400, "料件 id 格式錯誤");
  const b = await body(request);
  const patch = validated(() => validatePartPayload(b, { partial: true })) as Record<string, any>;
  const current = (await must((ctx.auth as any).from("ga_parts").select("*").eq("id", rawId).is("deleted_at", null).maybeSingle())) as any;
  if (!current) throw new GaError(404, "找不到料件");
  // 品號（新格式）由系統產生後不能修改；舊代碼仍可編輯，但不能手動打成新格式。
  if ("part_code" in patch) {
    if (isNewPartCode(current.part_code) && patch.part_code !== current.part_code) throw new GaError(400, "品號由系統產生，不能修改");
    if (!isNewPartCode(current.part_code) && isNewPartCode(patch.part_code)) throw new GaError(400, NEW_CODE_MESSAGE);
  }
  // 保固必填：品類勾必填時，改後的保固月數不能是空的（沒帶就看現有值）。
  if ("default_warranty_months" in patch) await assertWarranty(current.item_category_id, patch.default_warranty_months);
  const unitChanges = changedUnitFields(current, patch);
  if (unitChanges.length) {
    // 單位欄位：鎖列、檢查庫存與交易、更新在同一個資料庫交易內完成（不可拆成兩步）。
    let r;
    try {
      r = await rpc(ctx, "ga_ws_update_part_guarded", { p_part_id: rawId, p_patch: patch, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
    } catch (e) {
      if (e instanceof GaError && e.extra?.code === "UNIT_LOCKED") throw new GaError(409, UNIT_LOCK_MESSAGE, { ...e.extra, fields: unitChanges });
      throw e;
    }
    return respond({ data: r.data, duplicates: await duplicatesOf(ctx, r.data, rawId), dpos_duplicates: await dposDuplicatesOf(ctx, r.data?.dpos_code, rawId) });
  }
  let query = (ctx.auth as any).from("ga_parts").update(patch).eq("id", rawId).is("deleted_at", null);
  if (typeof b.expected_updated_at === "string") query = query.eq("updated_at", b.expected_updated_at);
  const row = (await must(query.select("*").maybeSingle()).catch(warrantyInvalid)) as any;
  if (!row) throw new GaError(409, "這個料件已被其他人修改，請重新載入後再儲存", { code: "STALE" });
  return respond({ data: row, duplicates: await duplicatesOf(ctx, row, rawId), dpos_duplicates: await dposDuplicatesOf(ctx, row.dpos_code, rawId) });
}

async function remove(ctx: Context, request: NextRequest, rawId: string) {
  if (!dbCan(ctx.permissions, GA.partManage)) throw new GaError(403, "沒有料件管理權限");
  if (!isUuid(rawId)) throw new GaError(400, "料件 id 格式錯誤");
  const b = await body(request);
  const reason = validated(() => validateDeletionReason(b.deletion_reason));
  const r = await rpc(ctx, "ga_ws_delete_part", { p_part_id: rawId, p_reason: reason });
  return respond({ data: r.data });
}
