// 到期提醒看板 API（/api/workspace/general-affairs/due-board/**）。規則本體在 due-board-rules.ts；讀寫全部走資料庫函式 ga_ws_due_*（內部驗權與可見範圍，用登入者自己的身分）。
//   GET  due-board            看板列表（來源、頁籤、門市、關鍵字、處理狀態；伺服端分頁）
//   GET  due-board/summary    各來源待處理與處理中的筆數
//   GET  due-board/notes      一筆提醒的備註與處理紀錄
//   GET  due-board/unset      未設年限（資料不全）清單
//   GET  due-board/roster     到期清冊（?format=xlsx 下載 Excel，?format=csv 下載 CSV，預設回 JSON）；不含任何取得金額
//   POST due-board/status     批次標處理狀態（總務；店長 403）
//   POST due-board/note       加備註（總務或該門市店長）
//   POST due-board/life-defaults  批次填品類預設耐用年數（商品主檔管理；預設只填空值）
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { isUuid, parsePaging } from "./rules";
import {
  DUE_SOURCES, ROSTER_HEADERS, ROSTER_SHEET, UNSET_HEADERS, UNSET_SHEET, isIsoDate, parseDueFilters, parseRosterFilters, rosterCsv, rosterFileName, rosterSheetRows,
  unsetSheetRows, validateLifeDefaults, validateNotePayload, validateStatusPayload,
} from "./due-board-rules";
import { GaError, body, respond, rpc, validated, type Context } from "./server";

export async function dueBoardApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [a, b] = rest;
  const m = request.method;
  const url = new URL(request.url);
  if (!a && m === "GET") return board(ctx, url);
  if (b) throw new GaError(404, "找不到這個功能");
  if (a === "summary" && m === "GET") return respond({ data: (await rpc(ctx, "ga_ws_due_summary", {})).data });
  if (a === "notes" && m === "GET") return notes(ctx, url);
  if (a === "unset" && m === "GET") return unset(ctx, url);
  if (a === "warranty-unset" && m === "GET") return warrantyUnset(ctx, url);
  if (a === "roster" && m === "GET") return roster(ctx, url);
  if (a === "status" && m === "POST") return setStatus(ctx, request);
  if (a === "note" && m === "POST") return addNote(ctx, request);
  if (a === "life-defaults" && m === "POST") return lifeDefaults(ctx, request);
  throw new GaError(a ? 404 : 405, a ? "找不到這個功能" : "不支援的操作");
}

const paging = (page: number, pageSize: number, total: number) => ({ page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) });

async function board(ctx: Context, url: URL) {
  const f = validated(() => parseDueFilters(url.searchParams));
  const { page, pageSize } = parsePaging(url.searchParams);
  const r = await rpc(ctx, "ga_ws_due_board", {
    p_filters: { source: f.source || null, tab: f.tab, status: f.status, store_id: f.storeId || null, q: f.q || null },
    p_page: page, p_page_size: pageSize,
  });
  return respond({
    data: r.data.rows, total: r.data.total, meta: paging(page, pageSize, r.data.total), counts: r.data.counts, sources: r.data.sources,
    canManage: r.data.can_manage, canExport: r.data.can_export, unsetLifeCount: r.data.unset_life_count, unsetWarrantyCount: r.data.unset_warranty_count ?? 0, today: r.data.today,
  });
}

async function notes(ctx: Context, url: URL) {
  const source = (url.searchParams.get("source") || "").trim();
  const ref = (url.searchParams.get("ref") || "").trim();
  const due = (url.searchParams.get("due") || "").trim();
  if (!(DUE_SOURCES as readonly string[]).includes(source) || !isUuid(ref) || !isIsoDate(due)) throw new GaError(400, "項目格式不正確");
  const r = await rpc(ctx, "ga_ws_due_notes", { p_source: source, p_ref_id: ref, p_due_date: due });
  return respond({ data: r.data });
}

async function unset(ctx: Context, url: URL) {
  const { page, pageSize } = parsePaging(url.searchParams);
  const storeId = (url.searchParams.get("storeId") || "").trim();
  const reason = (url.searchParams.get("reason") || "").trim();
  if (storeId && !isUuid(storeId)) throw new GaError(400, "門市格式不正確");
  const r = await rpc(ctx, "ga_ws_due_unset", { p_filters: { store_id: storeId || null, reason: reason || null }, p_page: page, p_page_size: pageSize });
  return respond({ data: r.data.rows, total: r.data.total, counts: r.data.counts, meta: paging(page, pageSize, r.data.total) });
}

/** 保固日未填附表：有保固但沒填保固到期日的設備（不進看板，改列在這裡）。 */
async function warrantyUnset(ctx: Context, url: URL) {
  const { page, pageSize } = parsePaging(url.searchParams);
  const storeId = (url.searchParams.get("storeId") || "").trim();
  if (storeId && !isUuid(storeId)) throw new GaError(400, "門市格式不正確");
  const r = await rpc(ctx, "ga_ws_due_warranty_unset", { p_filters: { store_id: storeId || null }, p_page: page, p_page_size: pageSize });
  return respond({ data: r.data.rows, total: r.data.total, counts: r.data.counts, meta: paging(page, pageSize, r.data.total) });
}

/** 批次標處理狀態：先驗證請求內容，再交給資料庫函式（逐筆各自成敗，回報略過原因）。 */
async function setStatus(ctx: Context, request: NextRequest) {
  const raw = await body(request);
  const p = validated(() => validateStatusPayload(raw));
  const r = await rpc(ctx, "ga_ws_due_set_status", { p_items: p.items, p_status: p.status, p_reason: p.reason, p_note: p.note });
  return respond({ data: r.data });
}

/** 加備註：總務或該門市店長（資料庫函式判斷）。 */
async function addNote(ctx: Context, request: NextRequest) {
  const raw = await body(request);
  const p = validated(() => validateNotePayload(raw));
  const r = await rpc(ctx, "ga_ws_due_note_add", { p_source: p.source, p_ref_id: p.ref_id, p_due_date: p.due_date, p_note: p.note });
  return respond({ data: r.data });
}

/** 批次填品類預設耐用年數：預設只填空值；overwrite 為 true 才覆蓋已有值（資料庫會留紀錄）。 */
async function lifeDefaults(ctx: Context, request: NextRequest) {
  const raw = await body(request);
  const p = validated(() => validateLifeDefaults(raw));
  const r = await rpc(ctx, "ga_ws_due_life_defaults_set", { p_items: p.items, p_overwrite: p.overwrite });
  return respond({ data: r.data });
}

/** 清冊：預設回 JSON；format=xlsx 下載 Excel（到期清冊＋未設年限兩個工作表），format=csv 下載 CSV。欄位固定、不含任何金額。 */
async function roster(ctx: Context, url: URL) {
  const f = validated(() => parseRosterFilters(url.searchParams));
  const format = (url.searchParams.get("format") || "").trim();
  if (format && format !== "xlsx" && format !== "csv" && format !== "json") throw new GaError(400, "不支援的匯出格式");
  const r = await rpc(ctx, "ga_ws_due_roster", { p_filters: { from: f.from || null, to: f.to || null, store_id: f.storeId || null, status: f.status } });
  const rows = r.data.rows as Record<string, any>[];
  const unsetRows = r.data.unset as Record<string, any>[];
  if (format === "xlsx") {
    const wb = XLSX.utils.book_new();
    const main = XLSX.utils.aoa_to_sheet([[...ROSTER_HEADERS], ...rosterSheetRows(rows, false)]);
    main["!cols"] = [18, 14, 28, 14, 18, 12, 24, 12, 10, 12, 10, 10, 10].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, main, ROSTER_SHEET);
    const un = XLSX.utils.aoa_to_sheet([[...UNSET_HEADERS], ...unsetSheetRows(unsetRows, false)]);
    un["!cols"] = [28, 18, 18, 14, 12, 10, 14].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, un, UNSET_SHEET);
    const buffer: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const fileName = rosterFileName();
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename=due-roster.xlsx; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Cache-Control": "no-store",
        "X-Export-Rows": String(rows.length),
      },
    });
  }
  if (format === "csv") {
    return new Response(rosterCsv(rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename=due-roster.csv; filename*=UTF-8''${encodeURIComponent(rosterFileName().replace(/\.xlsx$/, ".csv"))}`,
        "Cache-Control": "no-store",
        "X-Export-Rows": String(rows.length),
      },
    });
  }
  return respond({ data: rows, unset: unsetRows, range: { from: r.data.from, to: r.data.to }, today: r.data.today });
}

// ---------------------------------------------------------------- 設備清單（assets.ts 呼叫）：年限到期日唯讀欄與「年限到期」篩選
/** 符合年限條件的設備 id（已依年限到期日由近到遠；上限 5000，超過回 400「範圍太大，請先選門市」）。 */
export async function lifeDueIds(ctx: Context, range: string, storeId?: string): Promise<string[]> {
  const r = await rpc(ctx, "ga_ws_due_equipment_ids", { p_range: range, p_store_id: storeId || null });
  return r.data as string[];
}

/** 把年限到期日欄位（life_due_date、life_days_left、life_state）併進清單列。讀不到就留空，不影響設備清單本身。 */
export async function attachLifeDue(ctx: Context, rows: Record<string, any>[]) {
  if (!rows.length) return;
  try {
    const r = await rpc(ctx, "ga_ws_due_life_for", { p_ids: rows.map((x) => x.id) });
    const byId = new Map<string, any>((r.data as any[]).map((x) => [x.id, x]));
    for (const row of rows) {
      const x = byId.get(row.id);
      row.life_due_date = x?.life_due_date ?? null;
      row.life_days_left = x?.days_left ?? null;
      row.life_state = x?.life_state ?? null;
      row.life_years = x?.life_years ?? null;
    }
  } catch {
    for (const row of rows) { row.life_due_date = null; row.life_days_left = null; row.life_state = null; row.life_years = null; }
  }
}
