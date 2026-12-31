// 盤點輪盤：匯入盤點明細表（預覽、確認、查看）。伺服器每次都重新解析檔案，不信任前端的數字。
import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import { checked, respond, uuid, WorkspaceError, type Context } from "@/lib/workspace/server";
import { parseImportFields, parseImportVoidBody, RotationHttpError } from "../api-rules";
import { taipeiToday } from "../dates";
import { parseImportSheet } from "../import-parse";
import { isExcludedCode } from "../locations";
import type { RotationCaps, RotationImportPreview, RotationImportResult, RotationImportSummary, RotationImportVersion } from "../types";
import { all, allIn, need, profilesByIds, readJson, rpc } from "./common";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const notFound = () => new WorkspaceError(404, "找不到這個場次");

/** 讀場次：非主管只能碰自己的。 */
async function sessionOf(ctx: Context, caps: RotationCaps, id: string) {
  if (!uuid(id)) throw notFound();
  const row = checked(
    await ctx.admin.from("inventory_rotation_sessions").select("id,store_id,user_id,plan_date,status,cycle_id,row_version").eq("id", id).maybeSingle(),
  ) as any;
  if (!row) throw notFound();
  need(caps.manage || row.user_id === ctx.user.id, "只能看自己場次的匯入資料");
  return row;
}

async function readUpload(request: Request) {
  const tooBig = () => new RotationHttpError(400, "檔案超過 5 MB");
  if (Number(request.headers.get("content-length") || 0) > MAX_FILE_BYTES + 100_000) throw tooBig();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new RotationHttpError(400, "請選擇要匯入的檔案");
  }
  const file = form.get("file") as File | null;
  if (!file || typeof file === "string") throw new RotationHttpError(400, "請選擇要匯入的檔案");
  if (!/\.xlsx?$/i.test(file.name)) throw new RotationHttpError(400, "只接受 .xlsx 或 .xls 檔案");
  if (file.size > MAX_FILE_BYTES) throw tooBig();
  const buffer = Buffer.from(await file.arrayBuffer());
  let sheet: XLSX.WorkSheet | undefined;
  try {
    const book = XLSX.read(buffer, { type: "buffer" });
    sheet = book.Sheets[book.SheetNames[0]];
  } catch {
    sheet = undefined;
  }
  if (!sheet) throw new RotationHttpError(400, "檔案無法讀取，請確認是 Excel 檔");
  return {
    fileName: file.name.slice(0, 200),
    sha256: createHash("sha256").update(buffer).digest("hex"),
    parsed: parseImportSheet(sheet),
    fields: Object.fromEntries(Array.from(form.entries()).filter(([, v]) => typeof v === "string")),
  };
}

/** 能不能匯入（資料庫也會再擋一次），以及門市、單號、檔案是否和別場衝突。 */
async function checkImport(ctx: Context, caps: RotationCaps, row: any, upload: Awaited<ReturnType<typeof readUpload>>) {
  if (row.status !== "planned" && row.status !== "counted") throw new RotationHttpError(400, "這個場次不能匯入");
  const today = taipeiToday();
  if (row.plan_date > today) throw new RotationHttpError(400, "還沒到排定日期，不能匯入");
  if (row.status === "counted" && !caps.manage) {
    const first = checked(
      await ctx.admin.from("inventory_rotation_imports").select("imported_at").eq("session_id", row.id).order("imported_at").limit(1),
    ) as any[];
    if (first.length && Date.parse(today) - Date.parse(taipeiToday(new Date(first[0].imported_at))) > 7 * 86_400_000) {
      throw new WorkspaceError(403, "第一次匯入超過 7 天，請主管重新匯入");
    }
  }
  const store = checked(await ctx.admin.from("stores").select("store_code").eq("id", row.store_id).single()) as any;
  const { storeCode, orderNo } = upload.parsed;
  if (storeCode !== String(store.store_code).toUpperCase()) {
    throw new RotationHttpError(400, `檔案的門市是 ${storeCode}，和這個場次的門市 ${store.store_code} 不同`);
  }
  const sameFile = checked(
    await ctx.admin.from("inventory_rotation_imports").select("id").eq("file_sha256", upload.sha256).neq("session_id", row.id).eq("is_current", true).limit(1),
  ) as any[];
  if (sameFile.length) throw new RotationHttpError(409, "這個檔案已經匯入到別的場次");
  if (orderNo) {
    const used = checked(
      await ctx.admin.from("inventory_rotation_sessions").select("id").eq("store_id", row.store_id).eq("order_no", orderNo)
        .neq("id", row.id).neq("status", "cancelled").limit(1),
    ) as any[];
    if (used.length) throw new RotationHttpError(409, "這間門市的這個盤點單號已經用在別的場次");
  }
}

/** 本輪中，日期比這場早的場次已經盤過的品號。 */
async function countedBefore(ctx: Context, row: any) {
  let cycleId: string | null = row.cycle_id;
  if (!cycleId) {
    const cycles = await all(() => ctx.admin.from("inventory_rotation_cycles").select("id,started_on").eq("store_id", row.store_id).order("cycle_no"));
    cycleId = ([...cycles].reverse().find((c) => c.started_on <= row.plan_date) ?? cycles[0])?.id ?? null;
  }
  if (!cycleId) return new Set<string>();
  const earlier = await all(() =>
    ctx.admin.from("inventory_rotation_sessions").select("id").eq("cycle_id", cycleId).eq("status", "counted").lt("plan_date", row.plan_date).order("id"));
  if (!earlier.length) return new Set<string>();
  const imports = await allIn(earlier.map((s) => s.id), (part) =>
    ctx.admin.from("inventory_rotation_imports").select("id").eq("is_current", true).eq("kind", "initial").in("session_id", part).order("id"));
  const items = await allIn(imports.map((i) => i.id), (part) =>
    ctx.admin.from("inventory_rotation_import_items").select("product_code").eq("excluded", false).in("import_id", part).order("import_id").order("product_code"));
  return new Set<string>(items.map((i) => i.product_code));
}

/** POST /sessions/:id/import/preview：只讀不寫。 */
export async function previewImport(ctx: Context, caps: RotationCaps, id: string, request: Request) {
  need(caps.import, "您沒有匯入盤點明細表的權限");
  const row = await sessionOf(ctx, caps, id);
  const upload = await readUpload(request);
  await checkImport(ctx, caps, row, upload);
  const { items, ...parsed } = upload.parsed;
  const [before, versions] = await Promise.all([
    countedBefore(ctx, row),
    ctx.admin.from("inventory_rotation_imports").select("version_no").eq("session_id", id).eq("kind", "initial").order("version_no", { ascending: false }).limit(1),
  ]);
  const locations = new Map<string, { key: string; count: number; diffCount: number }>();
  let newCount = 0;
  for (const item of items) {
    if (isExcludedCode(item.code)) continue;
    if (!before.has(item.code)) newCount += 1;
    const loc = locations.get(item.locationKey) ?? { key: item.locationKey, count: 0, diffCount: 0 };
    loc.count += 1;
    if (item.diffQty !== 0) loc.diffCount += 1;
    locations.set(item.locationKey, loc);
  }
  const out: RotationImportPreview = {
    ...parsed,
    sha256: upload.sha256,
    version: row.row_version,
    nextImportVersion: ((checked(versions) as any[])[0]?.version_no ?? 0) + 1,
    fileName: upload.fileName,
    newCount,
    locations: Array.from(locations.values()).sort((a, b) => a.key.localeCompare(b.key)),
  };
  return respond(out);
}

/** POST /sessions/:id/import：同一個檔案加上預覽回的 sha256、version 與起訖時間。 */
export async function commitImport(ctx: Context, caps: RotationCaps, id: string, request: Request) {
  need(caps.import, "您沒有匯入盤點明細表的權限");
  const row = await sessionOf(ctx, caps, id);
  const upload = await readUpload(request);
  const fields = parseImportFields(upload.fields);
  if (fields.sha256 !== upload.sha256) throw new RotationHttpError(409, "這個檔案和預覽的不是同一個，請重新預覽");
  if (fields.version !== row.row_version) throw new RotationHttpError(409, "資料已被別人更新，請重新整理");
  await checkImport(ctx, caps, row, upload);
  const { parsed } = upload;
  const data = await rpc(ctx, "import_save", {
    p_session_id: id,
    p_version: fields.version,
    p_meta: {
      fileName: upload.fileName, fileSha256: upload.sha256, orderNo: parsed.orderNo, settled: parsed.settled,
      startedAt: fields.startedAt, endedAt: fields.endedAt,
    },
    p_items: parsed.items,
  });
  const out: RotationImportResult = { success: true, ...data, warnings: parsed.warnings };
  return respond(out);
}

/** POST /sessions/:id/import/void（kpi_manage）：匯錯場次時作廢，場次回到排定中。 */
export async function voidImport(ctx: Context, caps: RotationCaps, id: string, request: Request) {
  need(caps.manage, "只有盤點輪盤主管可以作廢匯入");
  if (!uuid(id)) throw notFound();
  const b = parseImportVoidBody(await readJson(request));
  return respond({ success: true, ...(await rpc(ctx, "import_void", { p_session_id: id, p_version: b.version, p_reason: b.reason })) });
}

/** GET /sessions/:id/import：非主管只能看自己的場次。 */
export async function getImport(ctx: Context, caps: RotationCaps, id: string) {
  need(caps.plan || caps.import || caps.manage);
  const row = await sessionOf(ctx, caps, id);
  const rows = await all(() =>
    ctx.admin.from("inventory_rotation_imports").select("*").eq("session_id", id).eq("kind", "initial").order("version_no", { ascending: false }));
  const names = await profilesByIds(ctx, rows.map((r) => r.imported_by).filter(Boolean));
  const versions: RotationImportVersion[] = rows.map((r) => ({
    importId: r.id, version: r.version_no, isCurrent: r.is_current, fileName: r.file_name, orderNo: r.order_no, settled: r.settled,
    rowCount: r.row_count, itemCount: r.item_count, diffCount: r.diff_count, netAmount: Number(r.net_amount),
    grossAmount: Number(r.gross_amount), stockAmount: Number(r.stock_amount), importedAt: r.imported_at,
    importedByName: names.get(r.imported_by)?.name ?? null,
  }));
  const current = versions.find((v) => v.isCurrent) ?? null;
  const items = current
    ? await all(() =>
        ctx.admin.from("inventory_rotation_import_items")
          .select("product_code,product_name,unit,location_key,diff_qty,diff_cost,diff_member_amount,stock_qty")
          .eq("import_id", current.importId).eq("excluded", false).or("diff_qty.neq.0,diff_cost.neq.0").order("product_code"))
    : [];
  const out: RotationImportSummary = {
    session: { id, version: row.row_version, status: row.status },
    current,
    diffs: items
      .map((i) => ({
        code: i.product_code, name: i.product_name, unit: i.unit, locationKey: i.location_key, diffQty: Number(i.diff_qty),
        diffCost: Number(i.diff_cost), diffMemberAmount: Number(i.diff_member_amount), stockQty: Number(i.stock_qty),
      }))
      .sort((a, b) => Math.abs(b.diffCost) - Math.abs(a.diffCost) || a.code.localeCompare(b.code)),
    versions,
  };
  return respond(out);
}
