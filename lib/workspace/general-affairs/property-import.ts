// 期初建檔 API（規格第 5 節第 1 點）：GET reference／template，POST check／commit（Excel）與 single（單筆新增，可 dryRun 預覽）。
// 流程同設備匯入：下載範本 -> 上傳（伺服端用 xlsx 解析，限 4MB、2,000 列、全檔數量合計 2,000 件）-> 逐列預檢 -> 確認後整批寫入（全成或全不變）。
// 預檢與寫入都呼叫 ga_ws_property_opening_import（同一段資料庫程式，預檢會真的嘗試寫入再撤回，所以所有資料庫規則都在預檢回報）；commit 會重新讀檔並重新檢查。
// 權限：財產管理（property.manage，資料庫語意，沒有管理員後備）。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import {
  ImportFileError, MAX_OPENING_BYTES, MAX_OPENING_QUANTITY, MAX_OPENING_ROW_QUANTITY, MAX_OPENING_ROWS, OPENING_COLUMNS, OPENING_EXAMPLE_MARK, OPENING_SHEET_NAME,
  mapOpeningRows, mapSingleOpening, openingHeaderLabel, parseOpeningWorkbookDetailed, type OpeningMapped,
} from "./property-import-columns";
import { buildOpeningTemplate } from "./property-opening-template";
import { mergeOpeningResult, type OpeningDbResult } from "./property-register-rules";
import { isUuid } from "./rules";
import { ASSET_CLASSES } from "./property-rules";
import { body, GaError, must, respond, rpc, type Context } from "./server";

const KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function requirePropertyManage(ctx: Context) {
  if (!dbCan(ctx.permissions, GA.propertyManage)) throw new GaError(403, "沒有財產管理（期初建檔）權限");
}

export async function openingApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [head] = rest;
  const m = request.method;
  requirePropertyManage(ctx);
  if (head === "reference" && m === "GET") return reference();
  if (head === "template" && m === "GET") return template();
  if (head === "check" && m === "POST") return runFile(ctx, request, true);
  if (head === "commit" && m === "POST") return runFile(ctx, request, false);
  if (head === "single" && m === "POST") return runSingle(ctx, request);
  throw new GaError(404, "找不到這個功能");
}

/** 下拉選單與代碼對照用的參考資料（啟用中的）。同時給編輯建檔用的 id 版本（門市、單位、位置）。 */
export async function loadReference() {
  const admin: any = adminClient();
  const [stores, eq, items, locations, departments, classes, mgmt, partCats] = await Promise.all([
    must(admin.from("stores").select("id,store_code,store_name,short_name").eq("is_active", true).order("store_code").limit(2000)),
    must(admin.from("ga_equipment_categories").select("code,name").is("deleted_at", null).eq("is_active", true).order("code").limit(3000)),
    must(admin.from("ga_item_categories").select("id,code,name,mgmt_code,default_asset_class_code,default_useful_life_years,is_info_storage,label_spec").eq("is_active", true).order("mgmt_code").order("code").limit(500)),
    must(admin.from("ga_inventory_locations").select("id,code,name,location_type").is("deleted_at", null).eq("is_active", true).order("name").limit(2000)),
    must(admin.from("organization_units").select("id,code,name,type").eq("status", "active").order("sort_order").limit(2000)),
    must(admin.from("ga_asset_classes").select("code,name").eq("is_active", true).order("code").limit(50)),
    must(admin.from("ga_item_mgmt_categories").select("code,name").order("code").limit(20)),
    must(admin.from("ga_part_categories").select("code,name").is("deleted_at", null).eq("is_active", true).not("code", "is", null).order("code").limit(500)),
  ]);
  return {
    stores: (stores as any[]) || [],
    equipmentCategories: (eq as any[]) || [],
    itemCategories: (items as any[]) || [],
    locations: (locations as any[]) || [],
    departments: (departments as any[]) || [],
    assetClasses: ((classes as any[]) || []).length ? (classes as any[]) : ASSET_CLASSES,
    mgmtCategories: (mgmt as any[]) || [],
    partCategories: (partCats as any[]) || [],
  };
}

async function reference() {
  const ref = await loadReference();
  return respond({
    ...ref,
    columns: OPENING_COLUMNS.map((c) => ({ key: c.key, header: c.header, required: !!c.required, hint: c.hint })),
    limits: { maxRows: MAX_OPENING_ROWS, maxQuantity: MAX_OPENING_QUANTITY, maxRowQuantity: MAX_OPENING_ROW_QUANTITY, maxBytes: MAX_OPENING_BYTES, sheetName: OPENING_SHEET_NAME, exampleMark: OPENING_EXAMPLE_MARK, headers: OPENING_COLUMNS.map((c) => openingHeaderLabel(c)) },
  });
}

async function template() {
  // 第 1 頁「說明」、第 2 頁「填寫」（表頭標必填、凍結表頭、範例列、下拉選單）、第 3 頁「代碼對照」、隱藏的「清單」（下拉來源）。靜態檔期初建檔填寫範本.xlsx 用同一個函式產生。
  const buffer = buildOpeningTemplate(await loadReference());
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": XLSX_TYPE,
      "Content-Disposition": "attachment; filename=property-opening-template.xlsx; filename*=UTF-8''%E6%9C%9F%E5%88%9D%E5%BB%BA%E6%AA%94%E5%A1%AB%E5%AF%AB%E7%AF%84%E6%9C%AC.xlsx",
      "Cache-Control": "no-store",
    },
  });
}

async function readUpload(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new GaError(400, `上傳內容格式錯誤，或檔案太大（上限 ${MAX_OPENING_BYTES / 1024 / 1024}MB）`);
  }
  const file = form.get("file");
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) throw new GaError(400, "請選擇要匯入的 Excel 檔");
  const f = file as File;
  if (!/\.xlsx$/i.test(f.name)) throw new GaError(400, "只收 Excel（.xlsx）檔，請使用下載的範本");
  if (f.size <= 0) throw new GaError(400, "檔案是空的");
  if (f.size > MAX_OPENING_BYTES) throw new GaError(400, `檔案太大，上限 ${MAX_OPENING_BYTES / 1024 / 1024}MB`);
  return { form, name: f.name.slice(0, 200), buffer: Buffer.from(await f.arrayBuffer()) };
}

/** 盤點後續：單筆新增是從「補建卡待辦」開啟時，建好設備後把待辦結案並連結設備。失敗不影響設備已建立，回報原因讓畫面提示。 */
async function linkCardTodo(ctx: Context, todoId: string, batchId: string | null) {
  if (!batchId) return { linked: false, error: "找不到這次建立的設備，待辦未結案，請回盤點頁手動處理" };
  try {
    const eq = (await must((adminClient() as any).from("ga_equipment").select("id").eq("specs->>property_import_batch_id", batchId).is("deleted_at", null).order("created_at").order("id").limit(1))) as { id: string }[];
    if (!eq.length) return { linked: false, error: "找不到這次建立的設備，待辦未結案，請回盤點頁手動處理" };
    await rpc(ctx, "ga_ws_stocktake_card_todo_complete", { p_todo_id: todoId, p_equipment_id: eq[0].id });
    return { linked: true, equipmentId: eq[0].id };
  } catch (e) {
    return { linked: false, error: e instanceof GaError ? e.message : "待辦結案失敗，請回盤點頁手動處理" };
  }
}

async function execute(ctx: Context, mapped: OpeningMapped[], name: string, key: string, dryRun: boolean, todoId?: string, skippedExamples = 0) {
  const good = mapped.filter((r) => r.row);
  const formatErrors = mapped.length - good.length;
  let db: OpeningDbResult = { committed: false, errors: [], rows: [] };
  // 格式有錯時，寫入一律不執行；預檢仍把格式沒問題的列交給資料庫，讓使用者一次看到所有問題。
  if (good.length && (dryRun || !formatErrors)) {
    const r = await rpc(ctx, "ga_ws_property_opening_import", { p_rows: good.map((g) => g.row), p_file_name: name, p_idempotency_key: key || null, p_dry_run: dryRun });
    db = r.data as OpeningDbResult;
  }
  if (db.already_imported) {
    const todoLink = todoId && !dryRun ? await linkCardTodo(ctx, todoId, db.batch_id ?? null) : undefined;
    return respond({ dryRun, committed: true, alreadyImported: true, batchId: db.batch_id ?? null, fileName: name, canCommit: false, summary: { total: db.total ?? 0, okCount: db.total ?? 0, errorCount: 0, equipmentCount: db.equipment_count ?? 0, skippedExamples }, rows: [], ...(todoLink ? { todoLink } : {}) });
  }
  const merged = mergeOpeningResult(mapped, db);
  const todoLink = todoId && !dryRun && db.committed ? await linkCardTodo(ctx, todoId, db.batch_id ?? null) : undefined;
  return respond({
    dryRun, committed: !!db.committed, alreadyImported: false, batchId: db.batch_id ?? null, fileName: name,
    canCommit: dryRun && merged.summary.errorCount === 0 && merged.summary.total > 0, summary: { ...merged.summary, skippedExamples }, rows: merged.rows,
    ...(todoLink ? { todoLink } : {}),
  });
}

async function runFile(ctx: Context, request: NextRequest, dryRun: boolean) {
  const { form, name, buffer } = await readUpload(request);
  const key = String(form.get("idempotencyKey") || "").trim();
  // 寫入一定要有識別碼；預檢可帶可不帶（帶了就會順便告知「這個檔案已匯入過」）
  if ((!dryRun || key) && !KEY_RE.test(key)) throw new GaError(400, "缺少或錯誤的防重複識別碼");
  let mapped: OpeningMapped[];
  let skippedExamples = 0;
  try {
    const parsed = parseOpeningWorkbookDetailed(buffer);
    skippedExamples = parsed.skippedExamples;
    mapped = mapOpeningRows(parsed.rows);
  } catch (e) {
    if (e instanceof ImportFileError) throw new GaError(400, e.message);
    throw e;
  }
  return execute(ctx, mapped, name, key, dryRun, undefined, skippedExamples);
}

async function runSingle(ctx: Context, request: NextRequest) {
  const b = await body(request);
  const dryRun = b.dryRun === true;
  const key = String(b.idempotencyKey || "").trim();
  if (!dryRun && !KEY_RE.test(key)) throw new GaError(400, "缺少或錯誤的防重複識別碼");
  if (!b.row || typeof b.row !== "object") throw new GaError(400, "缺少設備資料");
  // 從盤點「補建卡待辦」開啟時帶來的待辦 id：建好設備後自動結案（選填）
  if (b.stocktakeTodoId !== undefined && b.stocktakeTodoId !== null && !isUuid(b.stocktakeTodoId)) throw new GaError(400, "補建卡待辦 id 格式錯誤");
  const mapped = mapSingleOpening(b.row as Record<string, unknown>);
  // 一筆待辦只對應一台設備：帶待辦時數量只能是 1，否則其餘設備不會連到任何待辦
  if (b.stocktakeTodoId && mapped.quantity !== 1) throw new GaError(400, "補建卡待辦一次只建一台設備，數量請填 1；要建多台請先改為一般新增");
  return execute(ctx, [mapped], "單筆新增", key, dryRun, typeof b.stocktakeTodoId === "string" ? b.stocktakeTodoId : undefined);
}
