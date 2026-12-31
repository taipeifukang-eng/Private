'use strict';
/**
 * sweeper 的標記掃描目標。後續工作項（T01 之後）可在此追加。
 * action:
 *   delete  命中即刪除（僅限單次 fixture 才會使用的標記）
 *   report  只回報孤兒數，不刪除（長駐資料或需要連帶清 auth 的資料）
 * pattern 使用 SQL LIKE；runId 格式 T<yyyymmdd>-xxxx，員編為 ZT + runId，所以前綴為 ZTT。
 */
const MARKER_TARGETS = [
  { table: 'store_transfer_requests', column: 'employee_code', pattern: 'ZTT%', action: 'delete' },
  { table: 'profiles', column: 'employee_code', pattern: 'ZTT%', action: 'report' },
  // M0：關係會員 e2e 建立的申請資料（姓名帶 ZT + runId 前綴）。
  { table: 'relationship_members', column: 'member_name', pattern: 'ZTT%', action: 'delete' },
  // CV01：活動查看權限測試。活動名稱 CVP-<runId>-KEY（子表 ON DELETE CASCADE）；帳號由 fixture 自行清除，這裡只回報孤兒。
  { table: 'campaigns', column: 'name', pattern: 'CVP-T%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'cvp-test-%', action: 'report' },
  // I01：巡店（新增巡店強制定位）測試資料。巡店備註帶 ZT + runId 標記（子表 ON DELETE CASCADE）。
  { table: 'inspection_masters', column: 'supervisor_notes', pattern: 'ZTT%', action: 'delete' },
  // M3（W07/W09/P03）：任務範本標題「[自動測試]M3 <runId> …」。assignments 沒有 cascade，所以 sweeper 先刪 logs、協作者、指派再刪範本（cascade: task-template）。
  { table: 'templates', column: 'title', pattern: '[自動測試]M3 T%', action: 'delete', cascade: 'task-template' },
  // M3：刪除任務與模板的稽核紀錄（測試範本標題同上）。
  { table: 'workspace_task_delete_audit', column: 'template_title', pattern: '[自動測試]M3 T%', action: 'delete' },
  // M5（W19/P05 活動排程、列表、特殊日期）：活動名稱與特殊日期說明帶「[自動測試]M5 <runId>」（子表 ON DELETE CASCADE）。帳號由 fixture 自行清除，這裡只回報孤兒。
  { table: 'campaigns', column: 'name', pattern: '[自動測試]M5 T%', action: 'delete' },
  { table: 'event_dates', column: 'description', pattern: '[自動測試]M5 T%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'm5p-test-%', action: 'report' },
  // M5 W21（組織與部門）：組織單位代碼 M5W21-<RUNID>-…（fixture 自行依標記清除；有成員與職掌參照，這裡只回報孤兒）。
  { table: 'organization_units', column: 'code', pattern: 'M5W21-T%', action: 'report' },
  // W05 員工類別（門市／總部）：測試單位代碼 STT-<runId>-…（測試自行清除；員工的 org_unit_id 為 ON DELETE SET NULL，這裡只回報孤兒）。
  { table: 'organization_units', column: 'code', pattern: 'STT-T%', action: 'report' },
];

// M5 W23／W24（年度行事曆）：標題與假日來源名稱帶「[自動測試]M5W23 」。公司行事有異動紀錄（event_id restrict），sweeper 先刪紀錄再刪行事。
// 個人行程刪除時分享紀錄 cascade。測試站的 mock 假日預覽來源名稱固定帶此標記（lib/workspace/calendar-mock.ts 啟用時才會）。
// Google 同步連結只有保留年度 2099 的假日（holiday:2099-…）與連線列（mock 帳號）屬於測試；公司行事的連結由測試依事件 id 自行刪除。
// 員工主檔測試列（離職對象搜尋）員編 ZTTW23…。
const CALENDAR_MARKER = '[自動測試]M5W23 %';
MARKER_TARGETS.push(
  { table: 'organization_calendar_events', column: 'title', pattern: CALENDAR_MARKER, action: 'delete', cascade: 'calendar-event' },
  { table: 'organization_personal_calendar_events', column: 'title', pattern: CALENDAR_MARKER, action: 'delete' },
  { table: 'organization_calendar_holiday_imports', column: 'source_name', pattern: CALENDAR_MARKER, action: 'delete' },
  { table: 'organization_calendar_google_event_links', column: 'source_key', pattern: 'holiday:2099-%', action: 'delete' },
  { table: 'organization_calendar_google_connections', column: 'google_account_email', pattern: 'mock-google@example.test', action: 'delete' },
  { table: 'store_employees', column: 'employee_code', pattern: 'ZTTW23%', action: 'delete' },
);

// M7/M8 第 1 批（G01-G05 總務資產主檔）：總務資料名稱帶「[自動測試]M7M8 <runId>」、分類與架型代碼帶 M7M8T<runId> 前綴。
// 總務表有軟刪除與多個關聯表，一律只回報孤兒（測試的 teardown 依標記自行清除；殘留時由人確認後處理）。帳號 m7m8-test-* 由 fixture 自行清除。
const M7M8_MARKER = '[自動測試]M7M8 T%';
MARKER_TARGETS.push(
  { table: 'ga_parts', column: 'name', pattern: M7M8_MARKER, action: 'report' },
  { table: 'ga_equipment', column: 'name', pattern: M7M8_MARKER, action: 'report' },
  { table: 'ga_inventory_locations', column: 'name', pattern: M7M8_MARKER, action: 'report' },
  { table: 'ga_service_requests', column: 'title', pattern: M7M8_MARKER, action: 'report' },
  // 第二批整併：三種舊分類與範本表已退役。測試自建品類（seedItemCategory）名稱帶標記，卡號流水、出庫單、貼標範例圖由 cleanupM7M8 清除，這裡只回報孤兒。
  { table: 'ga_item_categories', column: 'name', pattern: M7M8_MARKER, action: 'report' },
  { table: 'profiles', column: 'email', pattern: 'm7m8-test-%', action: 'report' },
  // 第 2 批：轉移單、異動紀錄（資產名稱快照帶標記）、匯入批次（檔名帶標記）。異動紀錄不可被一般身分刪除，清除一律由 service role 的 fixture 處理。
  { table: 'maintenance_requests', column: 'title', pattern: M7M8_MARKER, action: 'report' },
  { table: 'ga_asset_transfers', column: 'asset_name', pattern: M7M8_MARKER, action: 'report' },
  { table: 'ga_asset_events', column: 'asset_name', pattern: M7M8_MARKER, action: 'report' },
  { table: 'ga_asset_import_batches', column: 'file_name', pattern: M7M8_MARKER, action: 'report' },
  // 第 4 批（G25 採購單）：採購單備註、測試供應商名稱帶標記；測試用臨時角色 m7m8_test_*。採購單事件有不可改刪觸發器，清除只走 DEV 專用函式 ga_dev_cleanup_m7m8_purchasing，這裡只回報孤兒。
  { table: 'ga_purchase_orders', column: 'notes', pattern: M7M8_MARKER, action: 'report' },
  { table: 'ga_vendors', column: 'name', pattern: M7M8_MARKER, action: 'report' },
  { table: 'roles', column: 'code', pattern: 'm7m8_test_%', action: 'report' },
  // 第 6 批（G20 至 G24）：廠商名稱與服務分類、區域代碼帶 QA-GA6- 標記；清除走 cleanupM7M8，這裡只回報孤兒。
  { table: 'ga_vendors', column: 'name', pattern: 'QA-GA6-%', action: 'report' },
  { table: 'ga_service_categories', column: 'code', pattern: 'QA-GA6-%', action: 'report' },
  { table: 'ga_service_regions', column: 'code', pattern: 'QA-GA6-%', action: 'report' },
  { table: 'ga_utility_bills', column: 'provider_name', pattern: 'QA-GA6-%', action: 'report' },
  // 第 4.5 批（G45）：測試廠商名稱帶 QA-GA45- 標記；請款單、發票與附件走 DEV 專用函式 ga_dev_cleanup_m7m8_b45（請款事件有不可改刪觸發器），這裡只回報孤兒。
  { table: 'ga_vendors', column: 'name', pattern: 'QA-GA45-%', action: 'report' },
  // G46 水電話費請款：測試繳費單位（廠商）名稱與測試帳單供應商名稱帶 QA-GAUP- 標記；請款單、明細、事件走 DEV 專用函式 ga_dev_cleanup_ga_utility_payment（事件有不可改刪觸發器），這裡只回報孤兒。
  { table: 'ga_vendors', column: 'name', pattern: 'QA-GAUP-%', action: 'report' },
  { table: 'ga_utility_bills', column: 'provider_name', pattern: 'QA-GAUP-%', action: 'report' },
);

// SP01 各督導損益表：上傳檔名與別名帶 ZTT-SP 標記，這裡只回報孤兒。年度主表（連帶範本與每店每月）與鎖定紀錄只有年份 2099 的列屬測試，由 SP01 測試前後自行依年份 2099 清除（見 tests/support/sp-fixtures.ts 的 spPurge）。
MARKER_TARGETS.push(
  { table: 'supervisor_pnl_uploads', column: 'file_name', pattern: 'ZTT-SP%', action: 'report' },
  { table: 'supervisor_pnl_store_aliases', column: 'alias', pattern: 'ZTT-SP%', action: 'report' },
);

// M6 第 1 批（P07 關係會員）：銷售明細匯入批次檔名 m6p07-<runId>-…（明細 ON DELETE CASCADE）；測試帳號 m6-test-*、臨時角色 m6_test_* 由 fixture 自行清除，這裡只回報孤兒。
MARKER_TARGETS.push(
  { table: 'relationship_sales_imports', column: 'file_name', pattern: 'm6p07-%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'm6-test-%', action: 'report' },
  { table: 'roles', column: 'code', pattern: 'm6_test_%', action: 'report' },
);

// M6 第 2 批（W27/W28 商品主檔）：測試商品編號 ZT2038-<runId>-…（只刪自己的；操作紀錄以同一編號前綴作後備）。
MARKER_TARGETS.push(
  { table: 'products_master_operation_logs', column: 'product_code', pattern: 'ZT2038-T%', action: 'delete' },
  { table: 'products_master', column: 'product_code', pattern: 'ZT2038-T%', action: 'delete' },
);

// M6 第 2 批（W29 缺貨回報）：測試缺貨商品編號 ZT2038-<runId>-…（回報、回覆、歷程；只刪自己的）。
MARKER_TARGETS.push(
  { table: 'stockout_product_response_history', column: 'product_code', pattern: 'ZT2038-T%', action: 'delete' },
  { table: 'stockout_reports', column: 'product_code', pattern: 'ZT2038-T%', action: 'delete' },
  { table: 'stockout_product_responses', column: 'product_code', pattern: 'ZT2038-T%', action: 'delete' },
);

// M6 W25（2026-11-22 盤點權限問卷）：測試匯入的盤點結果批次檔名 m6w25perm-<runId>-…（明細 ON DELETE CASCADE）；只刪自己的。
MARKER_TARGETS.push(
  { table: 'inventory_result_batches', column: 'source_file_name', pattern: 'm6w25perm-%', action: 'delete' },
);

// 全門市一鍵初始化（2026-12-11）：測試用 2099-xx 月份的執行紀錄（只有測試呼叫 p_now 注入才會產生），命中即刪。
// 劇本用的真實月份紀錄由測試自己整月清除（tests/support/w06-bulk-init-fixtures.ts 的 purgeWholeMonths）。
MARKER_TARGETS.push(
  { table: 'monthly_init_runs', column: 'year_month', pattern: '2099-%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'mbi-test-%', action: 'report' },
  { table: 'roles', column: 'code', pattern: 'mbi_test_%', action: 'report' },
);

// 員工主檔健檢（2026-12-13）：測試員編 FKF5####（格式正確）與 ZHBAD###（故意格式異常）；標記與批次更新紀錄、主檔、異動命中即刪，
// 名單列用保留月份 2099-xx（劇本用的真實月份由測試自己整月清除，見 tests/support/eh-fixtures.ts 的 purgeRealMonth）。帳號 ehc-test-* 與角色 ehc_test_* 由 fixture 自行清除，這裡只回報孤兒。
MARKER_TARGETS.push(
  { table: 'employee_health_acks', column: 'employee_code', pattern: 'FKF5%', action: 'delete' },
  { table: 'employee_health_acks', column: 'employee_code', pattern: 'ZHBAD%', action: 'delete' },
  { table: 'employee_health_fix_log', column: 'employee_code', pattern: 'FKF5%', action: 'delete' },
  { table: 'employee_movement_history', column: 'employee_code', pattern: 'FKF5%', action: 'delete' },
  // 補丁 166 起健檢的修正只能在最新已初始化月份做，測試名單可能落在真實月份：依測試員編刪除（不分月份）。雙店任職要在異動之後刪。
  { table: 'employee_dual_store_assignments', column: 'employee_code', pattern: 'FKF5%', action: 'delete' },
  { table: 'monthly_staff_status', column: 'employee_code', pattern: 'FKF5%', action: 'delete' },
  { table: 'store_employees', column: 'employee_code', pattern: 'FKF5%', action: 'delete' },
  { table: 'store_employees', column: 'employee_code', pattern: 'ZHBAD%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'ehc-test-%', action: 'report' },
  { table: 'roles', column: 'code', pattern: 'ehc_test_%', action: 'report' },
);

// IR01 盤點輪盤：測試場次備註、支援日備註、未達原因帶 ZTT-IR 標記，命中即刪（場次 moved_to 自我參照為 SET NULL）。
// 盤點人員與責任門市沒有文字欄位，由測試依自己用的帳號清除（見 tests/integration/IR01.inventory-rotation-db.spec.ts 的 purge）。
MARKER_TARGETS.push(
  { table: 'inventory_rotation_sessions', column: 'note', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'inventory_rotation_support_days', column: 'note', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'inventory_rotation_day_notes', column: 'reason', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'irdb-test-%', action: 'report' },
  { table: 'profiles', column: 'email', pattern: 'irapi-test-%', action: 'report' },
  { table: 'profiles', column: 'email', pattern: 'irj-test-%', action: 'report' },
);
// IR04 盤點輪盤匯入：匯入檔名、測試庫存品名、儲位圖標題、輪次與列入設定備註帶 ZTT-IR（匯入明細隨匯入紀錄 CASCADE）。
MARKER_TARGETS.push(
  { table: 'inventory_rotation_imports', column: 'file_name', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'inventory_rotation_stock', column: 'product_name', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'inventory_rotation_maps', column: 'title', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'inventory_rotation_cycles', column: 'note', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'inventory_rotation_store_settings', column: 'note', pattern: 'ZTT-IR%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'irimp-test-%', action: 'report' },
);
// WP 主管工作安排：測試工作圈名稱 WP測試<代碼>…（成員、專案、工作、紀錄 ON DELETE CASCADE）；帳號 wp-test-* 與角色 wp_test_* 由 fixture 自行清除，這裡只回報孤兒。內建「高階主管」不受影響。
MARKER_TARGETS.push(
  { table: 'work_planner_circles', column: 'name', pattern: 'WP測試%', action: 'delete' },
  { table: 'profiles', column: 'email', pattern: 'wp-test-%', action: 'report' },
  { table: 'roles', column: 'code', pattern: 'wp_test_%', action: 'report' },
);

/** 保留月份 2099-xx：測試門市的列屬單次 fixture，會被自動清除；非測試門市的列一律不動並中止（2026-11-02 裁定）。*/
const RESERVED_MONTH_TABLES = [
  'monthly_store_summary',
  'monthly_staff_status',
  'support_staff_bonus',
  'talent_cultivation_bonus',
  'spring_festival_bonus',
  'meal_allowance_records',
  // 名單未初始化月份先填的交通費暫存（補丁 164）：保留月份 2099-xx、測試門市。
  'monthly_transport_pending',
  // P01：員工購物 POS 匯入（銷售月份 2099-xx，門市只用 ZT/VW）與藥師月份名冊快照。
  'employee_purchase_sales',
  'pharmacist_monthly_snapshot',
  // W06：需重新確認清單與近期因異動自動調整紀錄（保留月份 2099-xx、測試門市）。
  'monthly_staff_recheck',
  'monthly_staff_adjustment_log',
  // 處方箋連動（每月人員狀態接業績管理處方箋）：測試用 2099-xx 月份，與 monthly_store_summary 同一個測試月份可一起清除。
  // 該表無 id 欄，只走保留月份（與 2038 保留年份並存，兩者互不影響）；非測試門市的列照舊整體中止。
  'monthly_prescription_reports',
];
const RESERVED_MONTH_PATTERN = '2099-%';

/**
 * 保留年份（W03）：績效資料的保留年度為 2038。
 *  - store_performance.year = 2038、monthly_prescription_reports / monthly_bonus_records 的 year_month 為 2038-xx：
 *    測試門市的列屬單次 fixture，sweeper 會清除；出現非測試門市的列則整體中止（與 2099 相同規則）。
 *  - 注意：「2038」本身仍是長駐基準年度，不得出現在 created.json 的 values（evaluateEntry 會拒絕）；
 *    清除一律走這裡的「保留年份」機制，不走登錄表。
 */
const RESERVED_PERFORMANCE_YEAR = 2038;
const RESERVED_YEAR_TABLES = [
  { table: 'store_performance', column: 'year', op: 'eq', value: RESERVED_PERFORMANCE_YEAR },
  { table: 'monthly_prescription_reports', column: 'year_month', op: 'like', value: `${RESERVED_PERFORMANCE_YEAR}-%` },
  { table: 'monthly_bonus_records', column: 'year_month', op: 'like', value: `${RESERVED_PERFORMANCE_YEAR}-%` },
];

/**
 * 測試門市專屬設定表：沒有年份欄位。測試門市（ZT/VW）的列一律視為測試殘留並清除（還原為系統預設閾值）；
 * 非測試門市的真實設定完全不碰，也不算 foreign。
 */
const TEST_STORE_SETTING_TABLES = [{ table: 'store_performance_thresholds' }, { table: 'prescription_store_aliases' }];

/** 長駐基準資料：任何情況都不得被 sweeper 刪除。 */
const BASELINE_VALUES = ['VW001', 'VW002', 'ZT01', 'ZT02', 'ZT03', 'ZT04', 'ZT05'];

/** 測試門市代碼（stores.store_code）；等同長駐基準門市。 */
const TEST_STORE_CODES = BASELINE_VALUES.slice();

/**
 * created.json 登錄項目允許刪除的「表 → 欄位」白名單（D05/D15：只限單次 fixture）。
 * profiles、roles、role_permissions、user_roles 等永遠不在此列，不得由 service role 依登錄刪除。
 * registry.record 與 sweeper.evaluateEntry 共同檢查。
 */
const DELETABLE_TABLES = {
  store_transfer_requests: ['id', 'employee_code'],
  relationship_members: ['id'],
  monthly_store_summary: ['id'],
  monthly_staff_status: ['id'],
  support_staff_bonus: ['id'],
  talent_cultivation_bonus: ['id'],
  spring_festival_bonus: ['id'],
  meal_allowance_records: ['id'],
  // W03：績效（2038 年）。monthly_prescription_reports 沒有 id 欄，只由保留年份機制清除。
  store_performance: ['id'],
  store_performance_thresholds: ['id'],
  monthly_bonus_records: ['id'],
  // P01：員購匯入批次與藥師月份關帳沒有 store_id，只能依登錄的 id 清除；銷售明細與月份名冊另有保留月份機制後備。
  employee_purchase_sales: ['id'],
  employee_purchase_import_batches: ['id'],
  pharmacist_monthly_snapshot: ['id'],
  pharmacist_snapshot_locks: ['year_month'],
  // CV01：活動（子表 cascade）與門市任命 fixture，只依 registry 登錄的 id 清除。
  campaigns: ['id'],
  // I01：巡店主表（子表 cascade），只依 registry 登錄的 id 清除。
  inspection_masters: ['id'],
  store_managers: ['id'],
  // W05：員工主檔（測試員編範圍 FK8xxx／FKF8xxxx／FKPT9xx）與「需重新確認」清單，只依 registry 登錄的 id 清除。
  store_employees: ['id'],
  monthly_staff_recheck: ['id'],
  // W06：異動歷史、近期因異動自動調整紀錄（測試員編範圍 FK7xxx／FKF7xxxx／FKPT8xx），只依 registry 登錄的 id 清除。
  employee_movement_history: ['id'],
  monthly_staff_adjustment_log: ['id'],
};

function isDeletableTarget(table, column) {
  return Object.prototype.hasOwnProperty.call(DELETABLE_TABLES, table) && DELETABLE_TABLES[table].includes(column);
}

module.exports = { RESERVED_PERFORMANCE_YEAR, RESERVED_YEAR_TABLES, TEST_STORE_SETTING_TABLES, DELETABLE_TABLES, isDeletableTarget, TEST_STORE_CODES, MARKER_TARGETS, RESERVED_MONTH_TABLES, RESERVED_MONTH_PATTERN, BASELINE_VALUES };
