// 總務整併第二批 M7：DEV 清空「沒有品號」的設備、料件、設施與其連帶資料（計畫 ga-consolidation-batch2-plan.md 第 5.3 節；使用者定稿 D19）。
// 白話：清掉舊流程留下的測試資料，之後用新規則（品號＋品類碼卡號）重建示範資料。**只連 DEV**，預設只模擬（--dry-run：整筆回滾，只列出「會刪幾筆」）。
//
// 用法：
//   node scripts/reset-ga-nopart-dev.cjs               預設 --dry-run：模擬、不改任何資料，列出每一步會刪的筆數，並把前後快照寫到 .tmp-check/ga-reset-snapshot.json
//   node scripts/reset-ga-nopart-dev.cjs --apply --yes 真的刪（全部在同一個交易；任何一步出錯或受保護資料筆數有變，整筆回滾）
//   node scripts/reset-ga-nopart-dev.cjs --verify      唯讀驗證：範圍內資料都是 0、劇本倉庫已移除、標準「總部中央倉」存在、受保護資料與快照相同
// 這支只在「M1～M6（補丁 112～117）都完成、地基測試通過、各組單元測試過」之後才能執行，且要在 M8（刪舊表）之前；**實際執行（--apply）要主迴圈核准**。
//
// 清空範圍（part_id 為空，或其品號 part_code 為空）：
//   設備卡；沒有品號編碼的品號（料件）；舊設施（ga_facilities 全部）；型號範本與範例圖（設備與設施）；舊卡號流水；財產編號殘留（批次、匯入批次、流水，前提是剩下的設備都沒有財產編號）；
//   連帶：盤點項目與待辦、交接與暫管、報廢單、轉移單與事件、選卡出庫單、採購鏈（採購單、驗收、配發、調整；只處理範圍內的採購單）、需求單（連工單、處理單、採購評估）、庫存（餘額、交易、位置設定、庫存調撥明細）、附件紀錄（只刪設備、設施、品號、範圍內需求單與驗收單的附件）。
// 一定保留（D19）：商品主檔（ga_item_*）、系統設定（ga_workflow_settings 與其事件）、廠商（含 test、ZTJ-MOMO、ZTK-MOMO；ZTU-* 水電廠商絕不動）、買受人、水電帳單與其附件（UTILITY_BILL）、
//   請款單與發票（含 PURCHASE_INVOICE 附件）、員工匯款帳號、服務類別與區域、資產分類、舊三種分類（系統種子，隨 M8 才刪）、備份與紀錄表。受保護資料前後筆數在交易內比對，不同就整筆回滾。
// 遇到下列情況會「停下來問」（回報 GARESET_STOP，不刪任何東西）：範圍內的採購單連到請款單、預付款、發票驗收；範圍內的採購單還有範圍外的品項；範圍外的設備還引用舊型號；刪不掉的劇本倉庫還被引用。
// 不可改刪的事件表（庫存交易、報廢事件、採購單事件、財產事件、異動事件、交接事件、暫管事件）只在同一交易內暫停觸發器、刪完立刻恢復。
// 附件檔案本身（Storage）不會被刪，被刪掉的附件紀錄路徑會寫進快照（storage_paths），要清檔案請另外處理。
// 可重跑：第二次執行每一步都是 0。
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const { assertDevEnvironment, applyDevEnv } = require("../tests/support/env-guard.cjs");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const verify = args.includes("--verify");
const explicitDry = args.includes("--dry-run");
if ((apply && verify) || (apply && explicitDry) || (verify && explicitDry)) throw Error("--apply、--verify、--dry-run 只能擇一");
if (apply && !args.includes("--yes")) throw Error("--apply 要再加 --yes 才會真的刪除（DEV 資料，無法還原）");
const mode = apply ? "apply" : verify ? "verify" : "dry-run";
// 使用者 2026-12-07 授權（只限 DEV）：範圍內採購單連到請款單時，可用 --include-payments-for=PO-...,PO-... 指定「連請款一起刪」的採購單；
// 只刪這些採購單範圍內的請款單（含明細、事件）、預付款、發票驗收連結；其他請款單、水電帳單一律不動。刪之前的備份在 backups/ 的 JSON。
const inclArg = args.find((a) => a.startsWith("--include-payments-for="));
const inclPos = inclArg ? inclArg.split("=")[1].split(",").map((x) => x.trim()).filter(Boolean) : [];
for (const p of inclPos) if (!/^PO-\d{8}-\d{3}$/.test(p)) throw Error("--include-payments-for 的採購單號格式不對：" + p);
const poArray = "ARRAY[" + inclPos.map((p) => "'" + p + "'").join(", ") + "]::text[]";
// 使用者 2026-12-09 授權（只限 DEV）：--include-script-residue 把「劇本倉庫（ZTJ-HQ-WH、ZTK-HQ-WH）底下的新模型殘料」也納入清空：
// 收貨倉是劇本倉庫的採購單（連驗收、配發、事件、請款一併處理，請款仍須列在 --include-payments-for）、這些採購單產生的設備卡、掛在劇本倉庫的設備卡，
// 以及劇本倉庫的庫存餘額、位置料件、庫存交易。品號（商品主檔）本身不刪。
const resid = args.includes("--include-script-residue");
const RES = resid ? "true" : "false";
// --skip-script-warehouse-if-referenced：劇本倉庫清完後仍被引用時，不停下、改成「保留劇本倉庫（與引用它的資料）、其餘照刪」；用在殘料還不在授權範圍、要先清其他舊資料的時候。
const skipWh = args.includes("--skip-script-warehouse-if-referenced");
// 備份檔名帶時間戳與採購單清單雜湊，重跑不會覆寫舊備份。
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const poHash = require("crypto").createHash("sha1").update(inclPos.slice().sort().join(",") + (resid ? "|residue" : "")).digest("hex").slice(0, 8);
const backupDir = path.join(root, "docs/vue-workspace/parity-plan/m9-sql/backups");
const backupFile = path.join(backupDir, `${stamp}_dev_ga_b2_reset_payments_${poHash}.backup.json`);
const fullBackupFile = path.join(backupDir, `${stamp}_dev_ga_b2_reset_full_${poHash}.backup.json`);

// 環境守衛只解析 .env.development.local（不讀 .env.local），並確認 supabase CLI 連結的專案是 DEV。
const { env } = assertDevEnvironment({ root });
applyDevEnv(env);
const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
if (!ref.startsWith("mjpd")) throw Error("連線目標不是 DEV（ref 不是 mjpd 開頭），停止");
if (fs.readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim() !== ref) throw Error("supabase CLI 連結的專案不是 DEV，停止");

const snapDir = path.join(root, ".tmp-check");
const snapFile = path.join(snapDir, "ga-reset-snapshot.json");

// 受保護資料（前後筆數必須相同）。表不存在就略過。
const PROTECTED = [
  "ga_item_mgmt_categories", "ga_item_categories", "ga_item_part_seq", "ga_workflow_settings", "ga_workflow_setting_events",
  "ga_vendors", "ga_vendor_bank_changes", "ga_buyer_companies", "ga_buyer_company_events", "ga_buyer_company_stores", "ga_buyer_company_store_events",
  "ga_utility_bills", "ga_utility_bills_buyer_backfill_bak", "ga_payment_requests", "ga_payment_request_lines", "ga_payment_request_events", "ga_payment_request_bill_lines",
  "ga_payment_prepay_ledger", "ga_purchase_invoices", "ga_purchase_invoice_receipts", "ga_employee_payout_accounts", "ga_employee_payout_account_events",
  "ga_service_categories", "ga_service_regions", "ga_asset_classes", "ga_equipment_categories", "ga_part_categories", "ga_facility_categories",
  "ga_inventory_transfer_settings", "ga_m7m8_function_backups", "ga_m7m8_b6_apply_log", "profiles", "ga_ub_scan_tokens",
];
const protectedArray = "ARRAY[" + PROTECTED.map((t) => `'${t}'`).join(", ") + "]";

function runSql(sql, fileName) {
  fs.mkdirSync(snapDir, { recursive: true });
  const f = path.join(snapDir, fileName);
  fs.writeFileSync(f, sql, "utf8");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file "${f}"`], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return `${r.stdout || ""}\n${r.stderr || ""}`;
}
// 結果有兩種帶出方式：成功時是最後一個 SELECT 的 rows；失敗或模擬時藏在例外訊息 {"message":"... GARESET_RESULT:{...}"}。
function parseOut(out, marker) {
  const start = out.indexOf('{"message":');
  if (start >= 0) {
    const lineEnd = out.indexOf("\n", start);
    try {
      const msg = JSON.parse(lineEnd > 0 ? out.slice(start, lineEnd) : out.slice(start)).message || "";
      const i = msg.indexOf(marker);
      if (i >= 0) {
        let body = msg.slice(i + marker.length);
        const c = body.indexOf("\nCONTEXT");
        if (c >= 0) body = body.slice(0, c);
        return { kind: marker === "GARESET_STOP:" ? "stop" : "result", text: body.trim() };
      }
      return { kind: "error", text: msg };
    } catch (e) {
      return { kind: "error", text: out.slice(start, start + 2000) };
    }
  }
  const s = out.indexOf("{");
  const e = out.lastIndexOf("}");
  if (s >= 0 && e > s) {
    try { return { kind: "rows", rows: JSON.parse(out.slice(s, e + 1)).rows }; } catch (err) { /* fall through */ }
  }
  return { kind: "error", text: out.slice(0, 2000) };
}

// 與刪除步驟相同的子範圍（備份在刪除前執行，那時 v_so／v_tr／v_bal 還沒算，所以直接寫子查詢）
const SCRAP_SCOPE = "SELECT so.id FROM public.ga_equipment_scrap_orders so WHERE so.equipment_id = ANY(v_eq) OR so.replacement_equipment_id = ANY(v_eq) OR so.request_id = ANY(v_req)";
const TRANSFER_SCOPE = "SELECT t.id FROM public.ga_asset_transfers t WHERE t.asset_id = ANY(v_eq) OR t.asset_type <> 'EQUIPMENT'";
const CIS_SCOPE = "SELECT ci.id FROM public.ga_card_issues ci WHERE ci.request_id = ANY(v_req) OR NOT EXISTS (SELECT 1 FROM public.ga_card_issue_items y WHERE y.issue_id = ci.id AND NOT (y.equipment_id = ANY(v_eq) OR y.part_id = ANY(v_parts)))";
const BAL_SCOPE = `SELECT b.id FROM public.ga_inventory_balances b WHERE b.part_id = ANY(v_parts) OR (${RES} AND b.location_id = ANY(v_wh))`;

// 完整備份清單：[表, 範圍條件]（條件用交易內的範圍變數；備份只讀）。
const BK = [
  ["ga_equipment", "x.id = ANY(v_eq)"], ["ga_parts", "x.id = ANY(v_parts)"],
  ["ga_purchase_orders", "x.id = ANY(v_po)"], ["ga_purchase_order_items", "x.po_id = ANY(v_po)"], ["ga_purchase_order_events", "x.po_id = ANY(v_po)"],
  ["ga_purchase_receipts", "x.po_id = ANY(v_po)"], ["ga_purchase_receipt_items", "x.receipt_id = ANY(v_rc)"],
  ["ga_stock_dispatches", "x.po_item_id IN (SELECT id FROM public.ga_purchase_order_items WHERE po_id = ANY(v_po))"],
  ["ga_service_requests", "x.id = ANY(v_req)"], ["maintenance_requests", "x.id = ANY(v_wo)"],
  ["ga_inventory_balances", `x.part_id = ANY(v_parts) OR (${resid ? "true" : "false"} AND x.location_id = ANY(v_wh))`],
  ["ga_inventory_location_parts", `x.part_id = ANY(v_parts) OR (${resid ? "true" : "false"} AND x.location_id = ANY(v_wh))`],
  ["ga_inventory_transactions", `x.part_id = ANY(v_parts) OR (${resid ? "true" : "false"} AND x.location_id = ANY(v_wh))`],
  ["ga_card_issues", `x.id IN (${CIS_SCOPE})`], ["ga_card_issue_items", `x.equipment_id = ANY(v_eq) OR x.part_id = ANY(v_parts) OR x.issue_id IN (${CIS_SCOPE})`],
  ["ga_asset_events", `x.asset_id = ANY(v_eq) OR x.transfer_id IN (${TRANSFER_SCOPE})`], ["ga_asset_transfers", `x.id IN (${TRANSFER_SCOPE})`], ["ga_property_events", "x.equipment_id = ANY(v_eq)"],
  ["ga_resource_attachments", "(x.resource_type = 'EQUIPMENT' AND x.resource_id = ANY(v_eq)) OR (x.resource_type = 'PURCHASE_RECEIPT' AND x.resource_id = ANY(v_rc))"],
  ["ga_facilities", "true"], ["ga_inventory_locations", "x.id = ANY(v_wh)"],
  // 盤點、交接、暫管、報廢（與步驟 1 的刪除範圍相同）
  ["ga_stocktake_card_todos", "x.equipment_id = ANY(v_eq)"], ["ga_stocktake_events", "x.equipment_id = ANY(v_eq)"],
  ["ga_stocktake_items", "x.equipment_id = ANY(v_eq) OR x.part_id = ANY(v_parts)"],
  ["ga_handover_items", "x.equipment_id = ANY(v_eq)"], ["ga_custody_handover_items", "x.equipment_id = ANY(v_eq)"],
  ["ga_custody_holding_items", "x.equipment_id = ANY(v_eq)"], ["ga_custody_events", "x.equipment_id = ANY(v_eq)"],
  ["ga_equipment_scrap_orders", `x.id IN (${SCRAP_SCOPE})`], ["ga_equipment_scrap_photos", `x.order_id IN (${SCRAP_SCOPE})`],
  ["ga_equipment_scrap_events", `x.order_id IN (${SCRAP_SCOPE})`],
  // 設備轉移單（刪除範圍含非設備的舊設施轉移單）
  ["ga_asset_transfer_moved_requests", `x.transfer_id IN (${TRANSFER_SCOPE}) OR x.request_id = ANY(v_req) OR x.asset_id = ANY(v_eq)`],
  ["ga_asset_transfer_photos", `x.transfer_id IN (${TRANSFER_SCOPE})`],
  // 庫存暫扣、調撥、品號附屬
  ["ga_inventory_holding_events", `x.balance_id IN (${BAL_SCOPE})`], ["ga_inventory_holding_allocations", `x.balance_id IN (${BAL_SCOPE})`],
  ["ga_inventory_transfer_items", "x.part_id = ANY(v_parts)"],
  ["ga_inventory_transfer_events", "x.transfer_id IN (SELECT i.transfer_id FROM public.ga_inventory_transfer_items i WHERE i.part_id = ANY(v_parts))"],
  ["ga_inventory_transfers", "x.id IN (SELECT i.transfer_id FROM public.ga_inventory_transfer_items i WHERE i.part_id = ANY(v_parts))"],
  ["ga_part_label_images", "x.part_id = ANY(v_parts)"],
  ["ga_part_target_compatibilities", "x.part_id = ANY(v_parts) OR x.target_id = ANY(v_parts)"],
  // 整張清空的流水與財產編號殘留（全部備份）
  ["ga_facility_templates", "true"], ["ga_card_no_seq", "true"], ["ga_property_batches", "true"], ["ga_property_import_batches", "true"], ["ga_property_serials", "true"],
];
// 舊表：118（M8）會刪掉，表存在才備份（用動態 SQL，否則 M8 之後整支備份會因表不存在而失敗）
const BK_LEGACY = ["ga_equipment_templates", "ga_equipment_template_label_images", "ga_asset_code_sequences"];

// ---------------------------------------------------------------- 清空本體（交易內的 DO 區塊）
function step(key, sql) {
  return `  ${sql};\n  GET DIAGNOSTICS n = ROW_COUNT; v_res := v_res || jsonb_build_object('${key}', n);`;
}
function immutableDelete(key, table, trigger, sql) {
  return `  ALTER TABLE public.${table} DISABLE TRIGGER ${trigger};\n${step(key, sql)}\n  ALTER TABLE public.${table} ENABLE TRIGGER ${trigger};`;
}
function buildReset(isApply, expectedPrIds) {
  const expectedPrArray = expectedPrIds.length ? "ARRAY[" + expectedPrIds.map((x) => { if (!/^[0-9a-f-]{36}$/.test(x)) throw Error("bad uuid"); return "'" + x + "'::uuid"; }).join(", ") + "] " : "'{}'::uuid[]";
  return buildResetSql(isApply, expectedPrArray);
}
function buildResetSql(isApply, expectedPrArray) {
  return `-- 由 scripts/reset-ga-nopart-dev.cjs 產生（${isApply ? "--apply：真的刪除並提交" : "--dry-run：最後一定回滾"}）；只連 DEV。
BEGIN;
SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '300s';
DO $reset$
DECLARE
  v_apply boolean := ${isApply ? "true" : "false"};
  v_parts uuid[]; v_eq uuid[]; v_po uuid[]; v_rc uuid[]; v_req uuid[]; v_wo uuid[]; v_so uuid[]; v_po_res uuid[]; v_tr uuid[]; v_cis uuid[]; v_bal uuid[]; v_wh uuid[];
  v_backup jsonb; v_bk_t text; v_bk_rows jsonb; v_res jsonb := '{}'::jsonb; v_before jsonb; v_after jsonb; v_scope jsonb;
  v_paths jsonb := '[]'::jsonb; v_n_pay integer; v_incl uuid[]; v_rc_incl uuid[]; v_pr uuid[]; v_pr_expected uuid[] := ${expectedPrArray}; v_pay jsonb := '{}'::jsonb; v_expected jsonb; v_n_mixed integer; v_n_ref integer;
  n integer;
BEGIN
  -- 前置：要先套用 112～117
  IF to_regprocedure('public.ga_next_card_no(uuid,date)') IS NULL OR to_regclass('public.ga_card_issues') IS NULL OR to_regclass('public.ga_card_no_seq') IS NULL THEN
    RAISE EXCEPTION 'GARESET_STOP:需要先套用補丁 112～117（新卡號流水、選卡出庫單不存在）';
  END IF;
  IF to_regprocedure('public.ga_ws_save_template(text,uuid,jsonb,uuid[],timestamp with time zone,text)') IS NULL THEN
    RAISE EXCEPTION 'GARESET_STOP:範本 RPC 不存在，資料庫狀態不是預期（要在 M8 之前執行）';
  END IF;

  -- 受保護資料的清空前筆數
  SELECT jsonb_object_agg(t, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', t), false, true, '')))[1]::text::int) INTO v_before
    FROM unnest(${protectedArray}) t WHERE to_regclass('public.' || t) IS NOT NULL;
  v_before := v_before || jsonb_build_object('attachments_UTILITY_BILL', (SELECT count(*) FROM ga_resource_attachments WHERE resource_type = 'UTILITY_BILL'),
                                             'attachments_PURCHASE_INVOICE', (SELECT count(*) FROM ga_resource_attachments WHERE resource_type = 'PURCHASE_INVOICE'));

  -- ===== 範圍
  SELECT COALESCE(array_agg(id), '{}') INTO v_parts FROM ga_parts WHERE part_code IS NULL;
  -- 劇本倉庫殘料（--include-script-residue）：收貨倉是劇本倉庫的採購單、劇本倉庫上的設備卡
  SELECT COALESCE(array_agg(id), '{}') INTO v_wh FROM ga_inventory_locations WHERE code IN ('ZTJ-HQ-WH', 'ZTK-HQ-WH');
  SELECT COALESCE(array_agg(id), '{}') INTO v_po_res FROM ga_purchase_orders WHERE ${resid ? "true" : "false"} AND receiving_location_id = ANY(v_wh);
  SELECT COALESCE(array_agg(id), '{}') INTO v_eq FROM ga_equipment WHERE part_id IS NULL OR part_id = ANY(v_parts)
     OR (${resid ? "true" : "false"} AND (inventory_location_id = ANY(v_wh) OR source_purchase_order_id = ANY(v_po_res)));
  SELECT COALESCE(array_agg(DISTINCT s.po), '{}') INTO v_po FROM (
      SELECT i.po_id AS po FROM ga_purchase_order_items i WHERE i.part_id IS NULL OR i.part_id = ANY(v_parts)
      UNION SELECT e.source_purchase_order_id FROM ga_equipment e WHERE e.id = ANY(v_eq) AND e.source_purchase_order_id IS NOT NULL
      UNION SELECT x FROM unnest(v_po_res) x) s;
  SELECT COALESCE(array_agg(id), '{}') INTO v_rc FROM ga_purchase_receipts WHERE po_id = ANY(v_po);
  SELECT COALESCE(array_agg(DISTINCT r), '{}') INTO v_req FROM (
      SELECT id AS r FROM ga_service_requests WHERE equipment_id = ANY(v_eq) OR part_id = ANY(v_parts)
      UNION SELECT request_id FROM ga_purchase_order_items WHERE po_id = ANY(v_po) AND request_id IS NOT NULL
      UNION SELECT source_request_id FROM ga_purchase_orders WHERE id = ANY(v_po) AND source_request_id IS NOT NULL) s;
  SELECT COALESCE(array_agg(id), '{}') INTO v_wo FROM maintenance_requests WHERE ga_service_request_id = ANY(v_req);
  v_scope := jsonb_build_object('parts', cardinality(v_parts), 'equipment', cardinality(v_eq), 'purchase_orders', cardinality(v_po), 'receipts', cardinality(v_rc),
                                'service_requests', cardinality(v_req), 'work_orders', cardinality(v_wo), 'residue_purchase_orders', cardinality(v_po_res), 'script_warehouses', cardinality(v_wh));

  -- ===== 停下來問的情況（不刪任何東西）
  SELECT COALESCE(array_agg(id), '{}') INTO v_incl FROM ga_purchase_orders WHERE po_no = ANY(${poArray});
  IF EXISTS (SELECT 1 FROM unnest(v_incl) x WHERE NOT (x = ANY(v_po))) THEN
    RAISE EXCEPTION 'GARESET_STOP:--include-payments-for 指定的採購單有不在清空範圍內的，未刪任何資料';
  END IF;
  SELECT COALESCE(array_agg(id), '{}') INTO v_rc_incl FROM ga_purchase_receipts WHERE po_id = ANY(v_incl);
  -- 範圍內但沒被指定「連請款一起刪」的採購單，只要連到請款／預付款／發票驗收就停下來問
  SELECT (SELECT count(*) FROM ga_payment_request_lines WHERE (po_id = ANY(v_po) AND NOT (po_id = ANY(v_incl))) OR (receipt_id = ANY(v_rc) AND NOT (receipt_id = ANY(v_rc_incl))))
       + (SELECT count(*) FROM ga_payment_requests WHERE prepay_po_id = ANY(v_po) AND NOT (prepay_po_id = ANY(v_incl)))
       + (SELECT count(*) FROM ga_payment_prepay_ledger WHERE (po_id = ANY(v_po) AND NOT (po_id = ANY(v_incl))) OR (receipt_id = ANY(v_rc) AND NOT (receipt_id = ANY(v_rc_incl))))
       + (SELECT count(*) FROM ga_purchase_invoice_receipts WHERE receipt_id = ANY(v_rc) AND NOT (receipt_id = ANY(v_rc_incl))) INTO v_n_pay;
  IF v_n_pay > 0 THEN
    RAISE EXCEPTION 'GARESET_STOP:範圍內還有未列入 --include-payments-for 的採購單連到請款單／預付款／發票驗收共 % 筆（請款單 %），未刪任何資料', v_n_pay,
      (SELECT COALESCE(jsonb_agg(DISTINCT pr.pr_no), '[]'::jsonb) FROM ga_payment_request_lines l JOIN ga_payment_requests pr ON pr.id = l.pr_id WHERE (l.po_id = ANY(v_po) AND NOT (l.po_id = ANY(v_incl))) OR (l.receipt_id = ANY(v_rc) AND NOT (l.receipt_id = ANY(v_rc_incl))));
  END IF;
  -- 指定要刪的請款單：只能完全落在指定採購單範圍內，否則停下
  SELECT COALESCE(array_agg(DISTINCT p), '{}') INTO v_pr FROM (
      SELECT l.pr_id AS p FROM ga_payment_request_lines l WHERE l.po_id = ANY(v_incl) OR l.receipt_id = ANY(v_rc_incl)
      UNION SELECT id FROM ga_payment_requests WHERE prepay_po_id = ANY(v_incl)
      UNION SELECT prepay_pr_id FROM ga_payment_prepay_ledger WHERE po_id = ANY(v_incl) OR receipt_id = ANY(v_rc_incl)) s;
  IF cardinality(v_pr) > 0 THEN
    SELECT (SELECT count(*) FROM ga_payment_request_lines WHERE pr_id = ANY(v_pr) AND NOT (po_id = ANY(v_incl)))
         + (SELECT count(*) FROM ga_payment_requests WHERE id = ANY(v_pr) AND prepay_po_id IS NOT NULL AND NOT (prepay_po_id = ANY(v_incl)))
         + (SELECT count(*) FROM ga_payment_prepay_ledger WHERE prepay_pr_id = ANY(v_pr) AND NOT (po_id = ANY(v_incl)))
         + (SELECT count(*) FROM ga_payment_request_bill_lines WHERE pr_id = ANY(v_pr))
         + (SELECT count(*) FROM ga_utility_bills WHERE paid_by_pr_id = ANY(v_pr)) INTO v_n_pay;
    IF v_n_pay > 0 THEN RAISE EXCEPTION 'GARESET_STOP:指定要刪的請款單還連到範圍外的採購單、水電帳單或水電明細共 % 筆，未刪任何資料', v_n_pay; END IF;
  END IF;
  IF v_pr_expected IS DISTINCT FROM ARRAY(SELECT x FROM unnest(v_pr) x ORDER BY x) THEN
    RAISE EXCEPTION 'GARESET_STOP:要刪的請款單與備份檔不一致（備份 % 張、現在 % 張），請重新備份', cardinality(v_pr_expected), cardinality(v_pr);
  END IF;
  SELECT count(*) INTO v_n_mixed FROM ga_purchase_order_items i WHERE i.po_id = ANY(v_po) AND i.part_id IS NOT NULL AND NOT (i.part_id = ANY(v_parts)) AND NOT (i.po_id = ANY(v_po_res));
  IF v_n_mixed > 0 THEN
    RAISE EXCEPTION 'GARESET_STOP:範圍內的採購單還有 % 個範圍外（有品號編碼）的品項，整張刪除會誤傷，未刪任何資料', v_n_mixed;
  END IF;
  IF to_regclass('public.ga_equipment_templates') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM ga_equipment WHERE NOT (id = ANY($1)) AND template_id IS NOT NULL' INTO v_n_ref USING v_eq;
    IF v_n_ref > 0 THEN RAISE EXCEPTION 'GARESET_STOP:範圍外還有 % 張設備卡引用舊型號範本，未刪任何資料', v_n_ref; END IF;
  END IF;

  -- ===== 0. 完整備份（模擬時帶回給腳本寫成 JSON 檔；--apply 前腳本一定先跑一次模擬並存檔）
  v_backup := jsonb_build_object(
${BK.map(([t, w]) => `    '${t}', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM public.${t} x WHERE ${w})`).join(",\n")});
  FOREACH v_bk_t IN ARRAY ARRAY[${BK_LEGACY.map((t) => `'${t}'`).join(", ")}] LOOP
    IF to_regclass('public.' || v_bk_t) IS NOT NULL THEN
      EXECUTE format('SELECT COALESCE(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM public.%I x', v_bk_t) INTO v_bk_rows;
      v_backup := v_backup || jsonb_build_object(v_bk_t, v_bk_rows);
    END IF;
  END LOOP;

  -- ===== 1. 盤點、交接、暫管、報廢
${step("stocktake_card_todos", "DELETE FROM ga_stocktake_card_todos WHERE equipment_id = ANY(v_eq)")}
${step("stocktake_events", "DELETE FROM ga_stocktake_events WHERE equipment_id = ANY(v_eq)")}
${step("stocktake_items", "DELETE FROM ga_stocktake_items WHERE equipment_id = ANY(v_eq) OR part_id = ANY(v_parts)")}
${step("handover_items", "DELETE FROM ga_handover_items WHERE equipment_id = ANY(v_eq)")}
${step("custody_handover_items", "DELETE FROM ga_custody_handover_items WHERE equipment_id = ANY(v_eq)")}
${step("custody_holding_items", "DELETE FROM ga_custody_holding_items WHERE equipment_id = ANY(v_eq)")}
${immutableDelete("custody_events", "ga_custody_events", "trg_ga_custody_events_immutable", "DELETE FROM ga_custody_events WHERE equipment_id = ANY(v_eq)")}
  SELECT COALESCE(array_agg(id), '{}') INTO v_so FROM ga_equipment_scrap_orders WHERE equipment_id = ANY(v_eq) OR replacement_equipment_id = ANY(v_eq) OR request_id = ANY(v_req);
${step("scrap_photos", "DELETE FROM ga_equipment_scrap_photos WHERE order_id = ANY(v_so)")}
${immutableDelete("scrap_events", "ga_equipment_scrap_events", "trg_ga_scrap_events_immutable", "DELETE FROM ga_equipment_scrap_events WHERE order_id = ANY(v_so)")}
${step("scrap_orders", "DELETE FROM ga_equipment_scrap_orders WHERE id = ANY(v_so)")}

  -- ===== 2. 轉移與事件（不可改刪的事件表暫停觸發器）
  SELECT COALESCE(array_agg(id), '{}') INTO v_tr FROM ga_asset_transfers WHERE asset_id = ANY(v_eq) OR asset_type <> 'EQUIPMENT';
${step("transfer_moved_requests", "DELETE FROM ga_asset_transfer_moved_requests WHERE transfer_id = ANY(v_tr) OR request_id = ANY(v_req) OR asset_id = ANY(v_eq)")}
${step("transfer_photos", "DELETE FROM ga_asset_transfer_photos WHERE transfer_id = ANY(v_tr)")}
${immutableDelete("asset_events", "ga_asset_events", "trg_ga_asset_events_immutable", "DELETE FROM ga_asset_events WHERE asset_id = ANY(v_eq) OR transfer_id = ANY(v_tr)")}
${step("asset_transfers", "DELETE FROM ga_asset_transfers WHERE id = ANY(v_tr)")}
${immutableDelete("property_events", "ga_property_events", "trg_ga_property_events_immutable", "DELETE FROM ga_property_events WHERE equipment_id = ANY(v_eq)")}

  -- ===== 3. 選卡出庫單、附件紀錄（只刪設備、設施、品號、範圍內需求單與驗收單的附件；水電帳單與發票附件不碰）
${step("card_issue_items", "DELETE FROM ga_card_issue_items WHERE equipment_id = ANY(v_eq) OR part_id = ANY(v_parts)")}
  SELECT COALESCE(array_agg(id), '{}') INTO v_cis FROM ga_card_issues WHERE request_id = ANY(v_req) OR NOT EXISTS (SELECT 1 FROM ga_card_issue_items x WHERE x.issue_id = ga_card_issues.id);
${step("card_issue_items_of_issues", "DELETE FROM ga_card_issue_items WHERE issue_id = ANY(v_cis)")}
${step("card_issues", "DELETE FROM ga_card_issues WHERE id = ANY(v_cis)")}
  WITH d AS (
    DELETE FROM ga_resource_attachments a
     WHERE (a.resource_type = 'EQUIPMENT' AND a.resource_id = ANY(v_eq))
        OR a.resource_type = 'FACILITY'
        OR (a.resource_type = 'PART' AND a.resource_id = ANY(v_parts))
        OR (a.resource_type = 'SERVICE_REQUEST' AND a.resource_id = ANY(v_req))
        OR (a.resource_type = 'SERVICE_REQUEST_COMMENT' AND a.resource_id IN (SELECT c.id FROM ga_service_request_comments c WHERE c.request_id = ANY(v_req)))
        OR (a.resource_type = 'PURCHASE_RECEIPT' AND a.resource_id = ANY(v_rc))
        OR (a.resource_type = 'MAINTENANCE_REQUEST' AND a.resource_id = ANY(v_wo))
        OR (a.resource_type = 'MAINTENANCE_UPDATE' AND a.resource_id IN (SELECT u.id FROM maintenance_updates u WHERE u.request_id = ANY(v_wo)))
    RETURNING a.storage_bucket, a.storage_path)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('bucket', storage_bucket, 'path', storage_path)), '[]'::jsonb), count(*)::integer INTO v_paths, n FROM d;
  v_res := v_res || jsonb_build_object('attachments', n);

  -- ===== 3b. 指定採購單範圍內的請款（含明細、事件）、預付款、發票驗收連結（使用者 2026-12-07 授權，只限 DEV；已先備份成 JSON）
  IF cardinality(v_pr) > 0 THEN
    v_pay := jsonb_build_object('payment_requests', cardinality(v_pr),
      'payment_request_lines', (SELECT count(*) FROM ga_payment_request_lines WHERE pr_id = ANY(v_pr)),
      'payment_request_events', (SELECT count(*) FROM ga_payment_request_events WHERE pr_id = ANY(v_pr)),
      'payment_prepay_ledger', (SELECT count(*) FROM ga_payment_prepay_ledger WHERE prepay_pr_id = ANY(v_pr) OR po_id = ANY(v_incl) OR receipt_id = ANY(v_rc_incl)),
      'purchase_invoice_receipts', (SELECT count(*) FROM ga_purchase_invoice_receipts WHERE receipt_id = ANY(v_rc_incl)));
  END IF;
${step("payment_prepay_ledger", "DELETE FROM ga_payment_prepay_ledger WHERE prepay_pr_id = ANY(v_pr) OR po_id = ANY(v_incl) OR receipt_id = ANY(v_rc_incl)")}
${step("purchase_invoice_receipts", "DELETE FROM ga_purchase_invoice_receipts WHERE receipt_id = ANY(v_rc_incl)")}
${immutableDelete("payment_request_events", "ga_payment_request_events", "trg_ga_payment_request_events_immutable", "DELETE FROM ga_payment_request_events WHERE pr_id = ANY(v_pr)")}
${immutableDelete("payment_request_lines", "ga_payment_request_lines", "trg_ga_payment_request_lines_guard", "DELETE FROM ga_payment_request_lines WHERE pr_id = ANY(v_pr)")}
${step("payment_requests", "DELETE FROM ga_payment_requests WHERE id = ANY(v_pr)")}

  -- ===== 4. 採購鏈（只處理範圍內的採購單；驗收、配發、調整、事件隨採購單連帶刪除）
${immutableDelete("purchase_orders", "ga_purchase_order_events", "trg_ga_po_events_immutable", "DELETE FROM ga_purchase_orders WHERE id = ANY(v_po)")}

  -- ===== 5. 需求單（連工單、處理單、採購評估；工單先刪）
${step("work_orders", "DELETE FROM maintenance_requests WHERE id = ANY(v_wo)")}
${step("service_requests", "DELETE FROM ga_service_requests WHERE id = ANY(v_req)")}

  -- ===== 6. 設備卡與舊設施（先把「裝在別台上」的指向清掉）
${step("equipment_unlink_installed", "UPDATE ga_equipment SET installed_in_equipment_id = NULL WHERE installed_in_equipment_id = ANY(v_eq) AND NOT (id = ANY(v_eq))")}
${step("equipment", "DELETE FROM ga_equipment WHERE id = ANY(v_eq)")}
${step("facilities", "DELETE FROM ga_facilities")}

  -- ===== 7. 庫存（餘額先刪，再位置設定、庫存調撥明細，最後不可改刪的交易）
  SELECT COALESCE(array_agg(id), '{}') INTO v_bal FROM ga_inventory_balances WHERE part_id = ANY(v_parts) OR (${resid ? "true" : "false"} AND location_id = ANY(v_wh));
${step("holding_events", "DELETE FROM ga_inventory_holding_events WHERE balance_id = ANY(v_bal)")}
${step("holding_allocations", "DELETE FROM ga_inventory_holding_allocations WHERE balance_id = ANY(v_bal)")}
${step("inventory_balances", "DELETE FROM ga_inventory_balances WHERE id = ANY(v_bal)")}
${step("inventory_location_parts", `DELETE FROM ga_inventory_location_parts WHERE part_id = ANY(v_parts) OR (${RES} AND location_id = ANY(v_wh))`)}
  SELECT COALESCE(array_agg(DISTINCT transfer_id), '{}') INTO v_tr FROM ga_inventory_transfer_items WHERE part_id = ANY(v_parts);
${step("inventory_transfer_items", "DELETE FROM ga_inventory_transfer_items WHERE part_id = ANY(v_parts)")}
${step("inventory_transfer_events", "DELETE FROM ga_inventory_transfer_events WHERE transfer_id = ANY(v_tr) AND NOT EXISTS (SELECT 1 FROM ga_inventory_transfer_items i WHERE i.transfer_id = ga_inventory_transfer_events.transfer_id)")}
${step("inventory_transfers", "DELETE FROM ga_inventory_transfers t WHERE t.id = ANY(v_tr) AND NOT EXISTS (SELECT 1 FROM ga_inventory_transfer_items i WHERE i.transfer_id = t.id)")}
${immutableDelete("inventory_transactions", "ga_inventory_transactions", "trg_ga_inventory_transactions_immutable", `DELETE FROM ga_inventory_transactions WHERE part_id = ANY(v_parts) OR (${RES} AND location_id = ANY(v_wh))`)}

  -- ===== 8. 料件、型號範本、舊卡號流水
${step("part_label_images", "DELETE FROM ga_part_label_images WHERE part_id = ANY(v_parts)")}
${step("part_target_compatibilities", "DELETE FROM ga_part_target_compatibilities WHERE part_id = ANY(v_parts) OR target_id = ANY(v_parts)")}
${step("parts", "DELETE FROM ga_parts WHERE id = ANY(v_parts)")}
  IF to_regclass('public.ga_equipment_template_label_images') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ga_equipment_template_label_images'; GET DIAGNOSTICS n = ROW_COUNT; v_res := v_res || jsonb_build_object('equipment_template_label_images', n);
    EXECUTE 'DELETE FROM public.ga_equipment_templates'; GET DIAGNOSTICS n = ROW_COUNT; v_res := v_res || jsonb_build_object('equipment_templates', n);
  END IF;
${step("facility_templates", "DELETE FROM ga_facility_templates")}
  IF to_regclass('public.ga_asset_code_sequences') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.ga_asset_code_sequences'; GET DIAGNOSTICS n = ROW_COUNT; v_res := v_res || jsonb_build_object('asset_code_sequences', n);
  END IF;
${step("card_no_seq", "DELETE FROM ga_card_no_seq s USING ga_item_categories ic WHERE ic.id = s.item_category_id AND NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.asset_code LIKE ic.code || to_char(s.acquired_on, 'YYYYMMDD') || '%')")}

  -- ===== 9. 財產編號殘留（前提：剩下的設備都沒有財產編號，否則略過，避免重複編號）
  IF NOT EXISTS (SELECT 1 FROM ga_equipment WHERE property_batch_id IS NOT NULL OR NULLIF(btrim(COALESCE(to_jsonb(ga_equipment) ->> 'property_no', '')), '') IS NOT NULL) THEN
${step("property_batches", "DELETE FROM ga_property_batches")}
${step("property_import_batches", "DELETE FROM ga_property_import_batches")}
${step("property_serials", "DELETE FROM ga_property_serials")}
  ELSE
    v_res := v_res || jsonb_build_object('property_residue_skipped', true);
  END IF;

  -- ===== 10. 劇本倉庫（ZTJ-HQ-WH、ZTK-HQ-WH）：沒被引用才刪，並重建一個標準「總部中央倉」
  SELECT COALESCE(array_agg(id), '{}') INTO v_wh FROM ga_inventory_locations WHERE code IN ('ZTJ-HQ-WH', 'ZTK-HQ-WH');
  SELECT (SELECT count(*) FROM ga_equipment WHERE inventory_location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_inventory_balances WHERE location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_inventory_location_parts WHERE location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_inventory_transactions WHERE location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_purchase_orders WHERE receiving_location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_purchase_receipt_items WHERE location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_stock_dispatches WHERE source_location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_inventory_transfers WHERE source_location_id = ANY(v_wh) OR destination_location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_asset_transfers WHERE from_location_id = ANY(v_wh) OR to_location_id = ANY(v_wh))
       + (SELECT count(*) FROM ga_card_issue_items WHERE from_location_id = ANY(v_wh)) INTO v_n_ref;
  IF v_n_ref > 0 AND ${skipWh ? "false" : "true"} THEN RAISE EXCEPTION 'GARESET_STOP:劇本倉庫（ZTJ-HQ-WH／ZTK-HQ-WH）清完後還被 % 筆資料引用，未提交任何變更', v_n_ref; END IF;
  IF v_n_ref > 0 THEN
    v_res := v_res || jsonb_build_object('script_warehouses_kept_refs', v_n_ref);
  ELSE
${step("script_warehouses", "DELETE FROM ga_inventory_locations WHERE id = ANY(v_wh)")}
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE location_type = 'CENTRAL_WAREHOUSE' AND deleted_at IS NULL AND is_active) THEN
    INSERT INTO ga_inventory_locations (code, name, location_type, store_id, description, is_active, allow_negative_stock, is_default)
    VALUES ('HQ-WH', '總部中央倉', 'CENTRAL_WAREHOUSE', NULL, 'DEV 清空後重建的標準總部中央倉', true, false, NOT EXISTS (SELECT 1 FROM ga_inventory_locations WHERE is_default AND deleted_at IS NULL));
    v_res := v_res || jsonb_build_object('standard_warehouse_created', 1);
  ELSE
    v_res := v_res || jsonb_build_object('standard_warehouse_created', 0);
  END IF;

  -- ===== 受保護資料前後比對：任何一張不同就整筆回滾
  SELECT jsonb_object_agg(t, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', t), false, true, '')))[1]::text::int) INTO v_after
    FROM unnest(${protectedArray}) t WHERE to_regclass('public.' || t) IS NOT NULL;
  v_after := v_after || jsonb_build_object('attachments_UTILITY_BILL', (SELECT count(*) FROM ga_resource_attachments WHERE resource_type = 'UTILITY_BILL'),
                                           'attachments_PURCHASE_INVOICE', (SELECT count(*) FROM ga_resource_attachments WHERE resource_type = 'PURCHASE_INVOICE'));
  -- 指定連請款一起刪時，請款相關表的「預期筆數」要扣掉刪掉的筆數
  v_expected := v_before;
  IF v_pay <> '{}'::jsonb THEN
    v_expected := jsonb_set(v_expected, '{ga_payment_requests}', to_jsonb((v_before->>'ga_payment_requests')::int - (v_pay->>'payment_requests')::int));
    v_expected := jsonb_set(v_expected, '{ga_payment_request_lines}', to_jsonb((v_before->>'ga_payment_request_lines')::int - (v_pay->>'payment_request_lines')::int));
    v_expected := jsonb_set(v_expected, '{ga_payment_request_events}', to_jsonb((v_before->>'ga_payment_request_events')::int - (v_pay->>'payment_request_events')::int));
    v_expected := jsonb_set(v_expected, '{ga_payment_prepay_ledger}', to_jsonb((v_before->>'ga_payment_prepay_ledger')::int - (v_pay->>'payment_prepay_ledger')::int));
    v_expected := jsonb_set(v_expected, '{ga_purchase_invoice_receipts}', to_jsonb((v_before->>'ga_purchase_invoice_receipts')::int - (v_pay->>'purchase_invoice_receipts')::int));
  END IF;
  IF v_expected IS DISTINCT FROM v_after THEN
    RAISE EXCEPTION 'GARESET_STOP:受保護資料的筆數在清空前後不同（已整筆回滾）。預期：% 後：%', v_expected, v_after;
  END IF;

  v_res := jsonb_build_object('mode', CASE WHEN v_apply THEN 'apply' ELSE 'dry-run' END, 'scope', v_scope, 'deleted', v_res, 'protected', v_before, 'payments_deleted', v_pay, 'storage_paths', v_paths);
  IF v_apply THEN
    PERFORM set_config('ga_reset.result', v_res::text, false);
  ELSE
    v_res := v_res || jsonb_build_object('backup', v_backup);
    RAISE EXCEPTION 'GARESET_RESULT:%', v_res;
  END IF;
END $reset$;
${isApply ? "COMMIT;\nSELECT current_setting('ga_reset.result') AS d;" : "ROLLBACK;"}
`;
}

// ---------------------------------------------------------------- 唯讀驗證
function buildVerify() {
  return `-- 唯讀驗證 DEV 清空結果（只有 SELECT）
SELECT jsonb_build_object(
  'nopart_equipment', (SELECT count(*) FROM ga_equipment e WHERE e.part_id IS NULL OR e.part_id IN (SELECT id FROM ga_parts WHERE part_code IS NULL)),
  'nopart_parts', (SELECT count(*) FROM ga_parts WHERE part_code IS NULL),
  'facilities', (SELECT count(*) FROM ga_facilities),
  'facility_templates', (SELECT count(*) FROM ga_facility_templates),
  'equipment_templates', CASE WHEN to_regclass('public.ga_equipment_templates') IS NULL THEN 0 ELSE (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_equipment_templates', false, true, '')))[1]::text::int END,
  'asset_code_sequences', CASE WHEN to_regclass('public.ga_asset_code_sequences') IS NULL THEN 0 ELSE (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.ga_asset_code_sequences', false, true, '')))[1]::text::int END,
  'script_warehouses', (SELECT count(*) FROM ga_inventory_locations WHERE code IN ('ZTJ-HQ-WH', 'ZTK-HQ-WH')),
  'standard_warehouse', (SELECT count(*) FROM ga_inventory_locations WHERE location_type = 'CENTRAL_WAREHOUSE' AND deleted_at IS NULL AND is_active),
  'orphan_attachments_equipment', (SELECT count(*) FROM ga_resource_attachments a WHERE a.resource_type = 'EQUIPMENT' AND NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.id = a.resource_id)),
  'protected', (SELECT jsonb_object_agg(t, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', t), false, true, '')))[1]::text::int) FROM unnest(${protectedArray}) t WHERE to_regclass('public.' || t) IS NOT NULL),
  'attachments_UTILITY_BILL', (SELECT count(*) FROM ga_resource_attachments WHERE resource_type = 'UTILITY_BILL'),
  'attachments_PURCHASE_INVOICE', (SELECT count(*) FROM ga_resource_attachments WHERE resource_type = 'PURCHASE_INVOICE')
) AS d;
`;
}

function printDeleted(res) {
  console.log("範圍：" + JSON.stringify(res.scope));
  const rows = Object.entries(res.deleted);
  const total = rows.reduce((s, [, v]) => s + (typeof v === "number" ? v : 0), 0);
  for (const [k, v] of rows) console.log(`  ${String(k).padEnd(34)} ${v}`);
  if (res.payments_deleted && Object.keys(res.payments_deleted).length) console.log("連請款一起刪的筆數（已含在上面）：" + JSON.stringify(res.payments_deleted));
  console.log(`合計 ${total} 筆；附件紀錄路徑 ${res.storage_paths.length} 筆（寫在快照 storage_paths）`);
}
function saveSnapshot(extra) {
  fs.mkdirSync(snapDir, { recursive: true });
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(snapFile, "utf8")); } catch (e) { /* new file */ }
  fs.writeFileSync(snapFile, JSON.stringify({ ...cur, ...extra }, null, 1), "utf8");
}

if (mode === "verify") {
  const r = parseOut(runSql(buildVerify(), "ga-reset-verify.sql"), "GARESET_RESULT:");
  if (r.kind !== "rows") { console.error("驗證失敗：" + (r.text || JSON.stringify(r))); process.exit(2); }
  const d = r.rows[0].d;
  let snap = {};
  try { snap = JSON.parse(fs.readFileSync(snapFile, "utf8")); } catch (e) { /* no snapshot */ }
  const before = snap.apply && snap.apply.protected ? snap.apply.protected : snap.dryRun && snap.dryRun.protected ? snap.dryRun.protected : null;
  const checks = [
    ["沒有「沒品號」的設備卡", d.nopart_equipment === 0],
    ["沒有沒品號編碼的料件", d.nopart_parts === 0],
    ["舊設施表沒有資料", d.facilities === 0 && d.facility_templates === 0],
    ["型號範本與舊卡號流水是 0", d.equipment_templates === 0 && d.asset_code_sequences === 0],
    ["劇本倉庫已移除", d.script_warehouses === 0],
    ["有標準的總部中央倉", d.standard_warehouse >= 1],
    ["沒有孤兒的設備附件紀錄", d.orphan_attachments_equipment === 0],
  ];
  if (before) {
    const same = Object.keys(before).every((k) => (k.startsWith("attachments_") ? before[k] === d[k] : before[k] === d.protected[k]));
    checks.push(["受保護資料與清空前快照筆數相同", same]);
  } else {
    console.log("（沒有找到 .tmp-check/ga-reset-snapshot.json 的清空前快照，略過受保護資料比對）");
  }
  let bad = 0;
  for (const [name, ok] of checks) { console.log(`${ok ? "OK  " : "FAIL"} ${name}`); if (!ok) bad++; }
  console.log(`\n共 ${checks.length} 項，失敗 ${bad} 項`);
  process.exit(bad ? 1 : 0);
}

// ---------------------------------------------------------------- 請款備份（唯讀；--include-payments-for 才會做）
function buildPaymentBackup() {
  return `-- 唯讀：備份「指定採購單範圍內」的請款相關資料列
WITH po AS (SELECT id FROM ga_purchase_orders WHERE po_no = ANY(${poArray})),
rc AS (SELECT id FROM ga_purchase_receipts WHERE po_id IN (SELECT id FROM po)),
pr AS (
  SELECT l.pr_id AS id FROM ga_payment_request_lines l WHERE l.po_id IN (SELECT id FROM po) OR l.receipt_id IN (SELECT id FROM rc)
  UNION SELECT id FROM ga_payment_requests WHERE prepay_po_id IN (SELECT id FROM po)
  UNION SELECT prepay_pr_id FROM ga_payment_prepay_ledger WHERE po_id IN (SELECT id FROM po) OR receipt_id IN (SELECT id FROM rc))
SELECT jsonb_build_object(
  'pr_ids', (SELECT COALESCE(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM pr),
  'purchase_orders_info', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'po_no', p.po_no, 'status', p.status)), '[]'::jsonb) FROM ga_purchase_orders p WHERE p.id IN (SELECT id FROM po)),
  'ga_payment_requests', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ga_payment_requests x WHERE x.id IN (SELECT id FROM pr)),
  'ga_payment_request_lines', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ga_payment_request_lines x WHERE x.pr_id IN (SELECT id FROM pr)),
  'ga_payment_request_events', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ga_payment_request_events x WHERE x.pr_id IN (SELECT id FROM pr)),
  'ga_payment_prepay_ledger', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ga_payment_prepay_ledger x WHERE x.prepay_pr_id IN (SELECT id FROM pr) OR x.po_id IN (SELECT id FROM po) OR x.receipt_id IN (SELECT id FROM rc)),
  'ga_purchase_invoice_receipts', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ga_purchase_invoice_receipts x WHERE x.receipt_id IN (SELECT id FROM rc)),
  'ga_purchase_invoices_referenced（發票本體不刪，只備份供對照）', (SELECT COALESCE(jsonb_agg(to_jsonb(i)), '[]'::jsonb) FROM ga_purchase_invoices i WHERE i.id IN (SELECT invoice_id FROM ga_purchase_invoice_receipts WHERE receipt_id IN (SELECT id FROM rc)) OR i.id IN (SELECT invoice_id FROM ga_payment_request_lines WHERE pr_id IN (SELECT id FROM pr) AND invoice_id IS NOT NULL))
) AS d;
`;
}
let expectedPrIds = [];
if (inclPos.length && mode !== "verify") {
  const b = parseOut(runSql(buildPaymentBackup(), "ga-reset-payment-backup.sql"), "GARESET_NONE:");
  if (b.kind !== "rows") { console.error("請款備份查詢失敗：" + (b.text || JSON.stringify(b)).slice(0, 1500)); process.exit(2); }
  const d = b.rows[0].d;
  expectedPrIds = [...d.pr_ids].sort();
  const found = d.purchase_orders_info.map((p) => p.po_no);
  const missing = inclPos.filter((p) => !found.includes(p));
  if (missing.length) console.log("注意：指定的採購單目前 DEV 查無（可能已被清掉），略過：" + missing.join("、"));
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.writeFileSync(backupFile, JSON.stringify({ backed_up_at: new Date().toISOString(), note: "DEV 專用：M7 清空前，指定採購單範圍內的請款相關資料列完整備份（" + inclPos.join("、") + "）", ...d }, null, 1), "utf8");
  console.log("請款備份已寫入 " + backupFile + "；請款單 " + expectedPrIds.length + " 張，" + ["ga_payment_request_lines", "ga_payment_request_events", "ga_payment_prepay_ledger", "ga_purchase_invoice_receipts"].map((k) => k.replace("ga_", "") + " " + d[k].length).join("、"));
}
console.log(`模式：${mode}${mode === "dry-run" ? "（不會改任何資料）" : "（真的刪除 DEV 資料）"}`);
// 完整備份：先跑一次模擬（整筆回滾）把「範圍內所有會被刪的資料列」帶回來寫成 JSON；apply 一定先備份成功才刪。
function writeFullBackup() {
  const dry = runSql(buildReset(false, expectedPrIds), "ga-reset-backup-dry-run.sql");
  const st = parseOut(dry, "GARESET_STOP:");
  if (st.kind === "stop") { console.error("停下來了（沒有刪任何資料）：" + st.text); process.exit(3); }
  const r0 = parseOut(dry, "GARESET_RESULT:");
  if (r0.kind !== "result") { console.error("備份用模擬失敗：" + (r0.text || JSON.stringify(r0)).slice(0, 2000)); process.exit(2); }
  const res0 = JSON.parse(r0.text);
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(fullBackupFile, JSON.stringify({ backed_up_at: new Date().toISOString(), note: "DEV 專用：M7 清空前的完整備份（範圍內所有會被刪的資料列）", scope: res0.scope, rows: res0.backup, storage_note: "附件檔案本身（Storage）不在備份內" }, null, 1), "utf8");
  console.log("完整備份已寫入 " + fullBackupFile + "：" + Object.entries(res0.backup).filter(([, v]) => v.length).map(([k, v]) => k + " " + v.length).join("、"));
  return res0;
}
if (apply) writeFullBackup();
const out = runSql(buildReset(apply, expectedPrIds), apply ? "ga-reset-apply.sql" : "ga-reset-dry-run.sql");
const stop = parseOut(out, "GARESET_STOP:");
if (stop.kind === "stop") {
  console.error("停下來了（沒有刪任何資料）：" + stop.text);
  saveSnapshot({ lastStop: { at: new Date().toISOString(), mode, text: stop.text } });
  process.exit(3);
}
if (apply) {
  const r = parseOut(out, "GARESET_RESULT:");
  if (r.kind !== "rows") { console.error("執行失敗（交易已回滾）：" + (r.text || JSON.stringify(r)).slice(0, 2000)); process.exit(2); }
  const res = JSON.parse(r.rows[0].d);
  printDeleted(res);
  saveSnapshot({ apply: { at: new Date().toISOString(), ...res } });
  console.log("已提交。接著請跑 --verify，並再跑一次 --dry-run 確認每一步都是 0。快照：" + snapFile);
} else {
  const r = parseOut(out, "GARESET_RESULT:");
  if (r.kind !== "result") { console.error("模擬失敗：" + (r.text || JSON.stringify(r)).slice(0, 2000)); process.exit(2); }
  const res = JSON.parse(r.text);
  delete res.backup;
  printDeleted(res);
  saveSnapshot({ dryRun: { at: new Date().toISOString(), ...res } });
  console.log("以上是模擬結果（整筆已回滾，資料沒有任何變動）。確定要刪再加 --apply --yes。快照：" + snapFile);
}
