// 期初建檔 API（規格第 5 節第 1 點）：GET reference／template，POST check／commit（Excel）與 single（單筆新增，可 dryRun 預覽）。
// 流程同設備匯入：下載範本 -> 上傳（伺服端用 xlsx 解析，限 2MB、300 列）-> 逐列預檢 -> 確認後整批寫入（全成或全不變）。
// 預檢與寫入都呼叫 ga_ws_property_opening_import（同一段資料庫程式，預檢會真的嘗試寫入再撤回，所以所有資料庫規則都在預檢回報）；commit 會重新讀檔並重新檢查。
// 權限：財產管理（property.manage，資料庫語意，沒有管理員後備）。
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { ImportFileError, MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, OPENING_COLUMNS, OPENING_SHEET_NAME, mapOpeningRows, mapSingleOpening, parseOpeningWorkbook, type OpeningMapped } from "./property-import-columns";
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
  const [stores, eq, items, locations, departments, classes, mgmt] = await Promise.all([
    must(admin.from("stores").select("id,store_code,store_name,short_name").eq("is_active", true).order("store_code").limit(2000)),
    must(admin.from("ga_equipment_categories").select("code,name").is("deleted_at", null).eq("is_active", true).order("code").limit(3000)),
    must(admin.from("ga_item_categories").select("id,code,name,mgmt_code,default_asset_class_code,default_useful_life_years,is_info_storage,label_spec").eq("is_active", true).order("mgmt_code").order("code").limit(500)),
    must(admin.from("ga_inventory_locations").select("id,code,name,location_type").is("deleted_at", null).eq("is_active", true).order("name").limit(2000)),
    must(admin.from("organization_units").select("id,code,name,type").eq("status", "active").order("sort_order").limit(2000)),
    must(admin.from("ga_asset_classes").select("code,name").eq("is_active", true).order("code").limit(50)),
    must(admin.from("ga_item_mgmt_categories").select("code,name").order("code").limit(20)),
  ]);
  return {
    stores: (stores as any[]) || [],
    equipmentCategories: (eq as any[]) || [],
    itemCategories: (items as any[]) || [],
    locations: (locations as any[]) || [],
    departments: (departments as any[]) || [],
    assetClasses: ((classes as any[]) || []).length ? (classes as any[]) : ASSET_CLASSES,
    mgmtCategories: (mgmt as any[]) || [],
  };
}

async function reference() {
  const ref = await loadReference();
  return respond({
    ...ref,
    columns: OPENING_COLUMNS.map((c) => ({ key: c.key, header: c.header, required: !!c.required, hint: c.hint })),
    limits: { maxRows: MAX_IMPORT_ROWS, maxBytes: MAX_IMPORT_BYTES },
  });
}

async function template() {
  const ref = await loadReference();
  const wb = XLSX.utils.book_new();
  // 第一個工作表就是上傳時讀取的資料表：只有表頭；代碼、編號、序號欄預先設成文字格式，避免 Excel 把 001 變成 1。
  const sheet: XLSX.WorkSheet = {};
  OPENING_COLUMNS.forEach((c, i) => {
    sheet[XLSX.utils.encode_cell({ r: 0, c: i })] = { t: "s", v: c.header };
    if (c.text) for (let r = 1; r <= MAX_IMPORT_ROWS; r++) sheet[XLSX.utils.encode_cell({ r, c: i })] = { t: "s", v: "", z: "@" };
  });
  sheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: MAX_IMPORT_ROWS, c: OPENING_COLUMNS.length - 1 } });
  sheet["!cols"] = OPENING_COLUMNS.map((c) => ({ wch: Math.max(10, c.header.length * 2 + 2) }));
  XLSX.utils.book_append_sheet(wb, sheet, OPENING_SHEET_NAME);
  const guide: string[][] = [["欄位", "是否必填", "說明"], ...OPENING_COLUMNS.map((c) => [c.header, c.required ? "必填" : "選填", c.hint]),
    [], ["注意"],
    [`1. 只讀取第一個工作表「${OPENING_SHEET_NAME}」，第一列是欄位標題，第二列起填資料；單次最多 ${MAX_IMPORT_ROWS} 列。`],
    ["2. 任何一列有錯，整批都不會匯入；先在畫面上看預檢結果、改好再上傳。"],
    ["3. 「品號」與「品類代碼」至少填一個；「門市代碼」「使用單位」「庫存位置」三選一。"],
    ["4. 匯入後設備是「草稿」，到「建檔確認」檢查沒問題再勾選確認；確認後就鎖定，只能走異動流程修改。"],
    ["5. 含稅金額用來判斷列帳、列管（單件含稅 80,000 以上且耐用 2 年以上列帳；20,000 以上列管；資訊儲存設備至少列管；其餘不編財產編號）。"]];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(guide), "填寫說明");
  const codes: string[][] = [
    ["品類代碼", "品類名稱", "管理分類", "預設資產分類碼", "預設耐用年數", "資訊儲存", "標籤規格"],
    ...ref.itemCategories.map((c: any) => [c.code, c.name, c.mgmt_code, c.default_asset_class_code || "", c.default_useful_life_years ?? "", c.is_info_storage ? "是" : "", c.label_spec]),
    [], ["資產分類碼", "名稱"], ...ref.assetClasses.map((c: any) => [c.code, c.name]),
    [], ["門市代碼", "門市名稱"], ...ref.stores.map((s: any) => [s.store_code, s.short_name || s.store_name]),
    [], ["使用單位代碼", "使用單位名稱"], ...ref.departments.map((d: any) => [d.code, d.name]),
    [], ["庫存位置代碼", "庫存位置名稱"], ...ref.locations.map((l: any) => [l.code || "", l.name]),
    [], ["設備分類代碼", "設備分類名稱"], ...ref.equipmentCategories.map((c: any) => [c.code, c.name]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(codes), "代碼對照");
  const buffer: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": XLSX_TYPE,
      "Content-Disposition": "attachment; filename=property-opening-template.xlsx; filename*=UTF-8''%E6%9C%9F%E5%88%9D%E5%BB%BA%E6%AA%94%E5%8C%AF%E5%85%A5%E7%AF%84%E6%9C%AC.xlsx",
      "Cache-Control": "no-store",
    },
  });
}

async function readUpload(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new GaError(400, "上傳內容格式錯誤，或檔案太大（上限 2MB）");
  }
  const file = form.get("file");
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) throw new GaError(400, "請選擇要匯入的 Excel 檔");
  const f = file as File;
  if (!/\.xlsx$/i.test(f.name)) throw new GaError(400, "只收 Excel（.xlsx）檔，請使用下載的範本");
  if (f.size <= 0) throw new GaError(400, "檔案是空的");
  if (f.size > MAX_IMPORT_BYTES) throw new GaError(400, "檔案太大，上限 2MB");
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

async function execute(ctx: Context, mapped: OpeningMapped[], name: string, key: string, dryRun: boolean, todoId?: string) {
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
    return respond({ dryRun, committed: true, alreadyImported: true, batchId: db.batch_id ?? null, fileName: name, canCommit: false, summary: { total: db.total ?? 0, okCount: db.total ?? 0, errorCount: 0, equipmentCount: db.equipment_count ?? 0 }, rows: [], ...(todoLink ? { todoLink } : {}) });
  }
  const merged = mergeOpeningResult(mapped, db);
  const todoLink = todoId && !dryRun && db.committed ? await linkCardTodo(ctx, todoId, db.batch_id ?? null) : undefined;
  return respond({
    dryRun, committed: !!db.committed, alreadyImported: false, batchId: db.batch_id ?? null, fileName: name,
    canCommit: dryRun && merged.summary.errorCount === 0 && merged.summary.total > 0, summary: merged.summary, rows: merged.rows,
    ...(todoLink ? { todoLink } : {}),
  });
}

async function runFile(ctx: Context, request: NextRequest, dryRun: boolean) {
  const { form, name, buffer } = await readUpload(request);
  const key = String(form.get("idempotencyKey") || "").trim();
  // 寫入一定要有識別碼；預檢可帶可不帶（帶了就會順便告知「這個檔案已匯入過」）
  if ((!dryRun || key) && !KEY_RE.test(key)) throw new GaError(400, "缺少或錯誤的防重複識別碼");
  let mapped: OpeningMapped[];
  try {
    mapped = mapOpeningRows(parseOpeningWorkbook(buffer));
  } catch (e) {
    if (e instanceof ImportFileError) throw new GaError(400, e.message);
    throw e;
  }
  return execute(ctx, mapped, name, key, dryRun);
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
