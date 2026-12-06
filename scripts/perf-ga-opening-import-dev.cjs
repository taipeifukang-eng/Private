// 期初建檔匯入（ga_ws_property_opening_import）速度實測，只連 DEV，不留任何資料。
// 做法：在一個交易內，替某個既有 DEV 帳號臨時掛「財產管理」權限，改用 authenticated 角色＋該帳號的 JWT claims 呼叫函式（等同使用者身分路徑），
//   以 DO 區塊包住一次呼叫（statement_timeout 對整個 DO 生效），量測耗時後，用 RAISE EXCEPTION 把結果帶出並整個交易撤回（所以不會留下臨時角色、設備、批次）。
// 用法：node scripts/perf-ga-opening-import-dev.cjs [--rows=2000] [--qty=1] [--names=unique|same|mixed] [--timeout=0|8s] [--modes=dry,commit] [--uncap] [--prof] [--fingerprint] [--mixed-legacy]
//   --timeout=8s    套用使用者身分的語句逾時（DEV 的 authenticated 角色是 8 秒）；--timeout=0 不限時，量出實際需要多久。
//   --names=unique  每列都是新品號（最壞情況，品類輪流用 8 個）；same 全部同名同規格共用一個品號；mixed 每 10 列共用一個品號。
//   --uncap         把 DEV 目前的函式（若還是舊版）複製成不限 300 的版本來量「改前」耗時（交易內建立、撤回）。
//   --prof          把新版函式複製成帶計時標記的版本，列出各段累計毫秒（只在 commit 模式有結果）。
//   --fingerprint   寫入後（commit 模式）算出設備、品號、批次、事件與序號表的指紋，用來比對新舊版本寫入結果是否一致。
//   門市／庫存位置／使用單位混合放置（約 70%／15%／15%，沒有位置或單位資料時全用門市）。
// 環境守衛：只解析 .env.development.local（不讀 .env.local），並確認 supabase CLI 連結的專案是 DEV（ref 以 mjpd 開頭）。
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = path.resolve(__dirname, "..");
const { assertDevEnvironment, applyDevEnv } = require("../tests/support/env-guard.cjs");
const { env } = assertDevEnvironment({ root });
applyDevEnv(env);
const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
if (!ref.startsWith("mjpd")) throw Error("連線目標不是 DEV（ref 不是 mjpd 開頭），停止");
if (fs.readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim() !== ref) throw Error("supabase CLI 連結的專案不是 DEV，停止");

const args = process.argv.slice(2);
const val = (f, d) => { const a = args.find((x) => x.startsWith(f + "=")); return a ? a.slice(f.length + 1) : d; };
const ROWS = Number(val("--rows", "2000"));
const QTY = Number(val("--qty", "1"));
const NAMES = val("--names", "unique");
const TIMEOUT = val("--timeout", "0");
const UNCAP = args.includes("--uncap");
const PROF = args.includes("--prof");
const FINGERPRINT = args.includes("--fingerprint");
const MIXLEG = args.includes("--mixed-legacy"); // 每 10 列改填「還沒有品類的舊品號」（需補品類，寫入時走 4a），其餘仍是新品號：混合檔最壞情況
const BAD = args.includes("--bad"); // 改用一組刻意寫錯的列（逐項錯誤訊息），比對新舊版本回報的錯誤是否相同
const MODES = val("--modes", "dry,commit").split(",");
const FN = UNCAP ? "ga_ws_property_opening_import_perfcopy" : PROF ? "ga_ws_property_opening_import_perfprof" : "ga_ws_property_opening_import";
if (!/^(0|\d+(ms|s))$/.test(TIMEOUT)) throw Error("--timeout 格式錯誤");
if (!["unique", "same", "mixed"].includes(NAMES)) throw Error("--names 只能是 unique／same／mixed");

const nameExpr = NAMES === "unique" ? "'PERF-OPEN-' || g" : NAMES === "same" ? "'PERF-OPEN-SAME'" : "'PERF-OPEN-' || (g / 10)";
const run = (mode) => `
DO $$
DECLARE t0 timestamptz; j jsonb; rws jsonb; v_stores text[]; v_loc text; v_dept text; v_cats text[];
BEGIN
  SELECT stores, loc, dept, cats INTO v_stores, v_loc, v_dept, v_cats FROM perf_ref;
  SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('row_no', g + 1, 'item_category_code', v_cats[1 + g % array_length(v_cats, 1)], 'asset_class_code', '71', 'name', ${nameExpr}, 'spec', 'PERF 規格', 'brand', 'PERF', 'model', 'P1',
    'acquired_at', (date '2025-01-01' + (g % 120))::text, 'amount_gross', CASE WHEN g % 4 = 0 THEN 25000 ELSE 90000 END, 'amount_net', 20000, 'quantity', ${QTY}, 'equipment_category_code', 'IC01',
    'store_code', CASE WHEN NOT ((g % 20 BETWEEN 14 AND 16 AND v_loc IS NOT NULL) OR (g % 20 >= 17 AND v_dept IS NOT NULL)) THEN v_stores[1 + g % array_length(v_stores, 1)] END,
    'location', CASE WHEN g % 20 BETWEEN 14 AND 16 AND v_loc IS NOT NULL THEN v_loc END,
    'department', CASE WHEN g % 20 >= 17 AND v_dept IS NOT NULL THEN v_dept END,
    'part_code', CASE WHEN ${MIXLEG ? "true" : "false"} AND g % 10 = 0 THEN 'PERFLEG' || g END,
    'legacy_property_no', CASE WHEN ${QTY} = 1 AND g % 5 = 0 THEN 'PERF-LEG-' || g END)))
    INTO rws FROM generate_series(1, ${ROWS}) g;
  IF ${BAD ? "true" : "false"} THEN
    WITH base(n, patch) AS (VALUES
      (1, '{}'::jsonb), (2, '{"name":""}'), (3, '{"quantity":"0"}'), (4, '{"quantity":"abc"}'), (5, '{"quantity":"3","serial_number":"S1"}'),
      (6, '{"acquired_at":"2026-02-30"}'), (7, '{"acquired_at":""}'), (8, '{"amount_gross":"-5"}'), (9, '{"amount_gross":"100","amount_net":"200"}'), (10, '{"useful_life_years":"100"}'),
      (11, '{"item_category_code":"ZZZZ"}'), (12, '{"item_category_code":"","part_code":"NOPE999"}'), (13, '{"department":"x"}'), (14, '{"store_code":"NOSTORE"}'),
      (15, '{"store_code":"","department":"NODEPT"}'), (16, '{"store_code":"","location":"NOLOC"}'), (17, '{"equipment_category_code":"NOEQ"}'), (18, '{"status":"WEIRD"}'),
      (19, '{"asset_class_code":"99"}'), (20, '{"legacy_property_no":"PERF-LEGDUP"}'), (21, '{"legacy_property_no":"PERF-LEGDUP"}'), (22, '{"quantity":"2","legacy_property_no":"PERF-L2"}'),
      (23, '{"store_code":"","department":"","location":""}'), (24, '{"item_category_code":"BAGS","amount_gross":"1000"}'), (25, '{"equipment_category_code":""}'),
      (26, '{"part_category_code":"NOPCAT"}'), (27, '{"quantity":"1","amount_gross":"90000","asset_class_code":""}'), (28, '{"quantity":"5"}'), (29, '{"custodian":"NOBODY","store_code":"","department":"__DEPT__"}'))
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('row_no', b.n + 1, 'item_category_code', v_cats[1], 'asset_class_code', '71', 'name', 'PERF-OPEN-BAD-' || b.n, 'brand', 'PERF', 'model', 'P1', 'acquired_at', '2025-03-04', 'amount_gross', 90000, 'amount_net', 20000, 'quantity', 1,
      'equipment_category_code', 'IC01', 'store_code', v_stores[1]) || replace(b.patch::text, '__DEPT__', COALESCE(v_dept, 'x'))::jsonb) ORDER BY b.n) INTO rws FROM base b;
  END IF;
  t0 := clock_timestamp();
  j := ${FN}(rws, 'perf.xlsx', 'perf-' || md5(random()::text), ${mode === "dry"});
  INSERT INTO perf_out VALUES ('${mode}', round(extract(epoch FROM clock_timestamp() - t0) * 1000), left(jsonb_build_object('raw', left(j::text, 200), 'committed', j#>'{data,committed}', 'eq', j#>'{data,equipment_count}', 'errors', jsonb_array_length(COALESCE(j#>'{data,errors}', '[]')), 'err0', j#>'{data,errors,0}', 'ok', j->'ok', 'error', j->'error')::text, 400));
  IF ${BAD ? "true" : "false"} THEN INSERT INTO perf_out VALUES ('${mode}-errors', 0, left(COALESCE(j#>>'{data,errors}', ''), 8000)); INSERT INTO perf_out VALUES ('${mode}-rowsjson', 0, left(COALESCE(j#>>'{data,rows}', ''), 8000)); END IF;
  INSERT INTO perf_out VALUES ('${mode}-rows-md5', 0, md5(COALESCE(j#>>'{data,rows}', '') || COALESCE(j#>>'{data,errors}', '')));
END $$;`;

// 改前：把 DEV 檔裡的原版（20261204120000）函式複製成不限 300 的版本
function uncapSql() {
  const t = fs.readFileSync(path.join(root, "supabase/workspace-dev/20261204120000_ga_property_register.sql"), "utf8").replace(/\r/g, "");
  const a = t.indexOf("CREATE OR REPLACE FUNCTION public.ga_ws_property_opening_import(");
  const b = t.indexOf("$fn$;", a) + 5;
  const fn = t.slice(a, b).replace("ga_ws_property_opening_import(", "ga_ws_property_opening_import_perfcopy(").replace(/> 300/g, "> 100000").replace("THEN '欄位值不在允許的範圍（金額、狀態、放置處等）'", "THEN 'DBG:' || SQLERRM");
  return fn + "\nGRANT EXECUTE ON FUNCTION public.ga_ws_property_opening_import_perfcopy(jsonb, text, text, boolean) TO PUBLIC;\n";
}

// 各段計時：在每個頂層語句前插入累計毫秒標記
function profSql() {
  const t = fs.readFileSync(path.join(root, "supabase/workspace-dev/20261205130000_ga_opening_import_2000.sql"), "utf8").replace(/\r/g, "");
  const a = t.indexOf("CREATE OR REPLACE FUNCTION public.ga_ws_property_opening_import(");
  const b = t.indexOf("$fn$;", a) + 5;
  const fn = t.slice(a, b).replace("ga_ws_property_opening_import(", "ga_ws_property_opening_import_perfprof(").replace("DECLARE\n", "DECLARE\n  v_t0 timestamptz := clock_timestamp();\n");
  const out = [];
  let prev = null;
  let last = "";
  let armed = false;
  const stmtStart = /^( {4}| {8})(UPDATE|INSERT|CREATE|SELECT|PERFORM|DELETE|FOR |IF |DROP)/;
  for (const line of fn.split("\n")) {
    const endsStmt = /;\s*$/.test(last) || /^\s*(BEGIN|EXCEPTION)/.test(last) || /LOOP\s*$/.test(last);
    if (line.includes("外層")) armed = true;
    if (armed && endsStmt && stmtStart.test(line)) {
      if (prev) out.push("    INSERT INTO perf_out VALUES ('" + prev.replace(/'/g, "").slice(0, 60) + "', round(extract(epoch FROM clock_timestamp() - v_t0) * 1000), 'mark');");
      prev = line.trim();
    }
    out.push(line);
    if (line.trim() && !/^\s*--/.test(line)) last = line;
  }
  return out.join("\n") + "\nGRANT EXECUTE ON FUNCTION public.ga_ws_property_opening_import_perfprof(jsonb, text, text, boolean) TO PUBLIC;\n";
}

// 寫入結果指紋（只含本實測資料，名稱 PERF-OPEN- 開頭）
const fingerprintSql = `
INSERT INTO perf_out VALUES ('fp-equipment', (SELECT count(*) FROM ga_equipment WHERE name LIKE 'PERF-OPEN-%'),
  (SELECT md5(COALESCE(string_agg(concat_ws('|', e.asset_code, e.name, e.brand, e.model, e.status, e.purchased_at, e.purchase_amount, e.acquisition_amount_gross, e.acquisition_amount_net, e.useful_life_years, e.asset_class_code,
      e.legacy_property_no, e.property_type, e.property_no, e.property_serial, e.property_sub, e.registration_status, e.onboarding_status, e.store_id, e.use_department_id, e.inventory_location_id, e.custodian_employee_id,
      e.category_id, p.part_code, e.specs->>'spec_text'), E'\\n' ORDER BY e.asset_code), '')) FROM ga_equipment e LEFT JOIN ga_parts p ON p.id = e.part_id WHERE e.name LIKE 'PERF-OPEN-%'));
INSERT INTO perf_out VALUES ('fp-parts', (SELECT count(*) FROM ga_parts WHERE name LIKE 'PERF-OPEN-%'),
  (SELECT md5(COALESCE(string_agg(concat_ws('|', part_code, name, brand, model, specification, category_id, item_category_id, base_unit, legacy_part_code), E'\\n' ORDER BY part_code), '')) FROM ga_parts WHERE name LIKE 'PERF-OPEN-%'));
INSERT INTO perf_out VALUES ('fp-batches', (SELECT count(*) FROM ga_property_batches b WHERE b.id IN (SELECT property_batch_id FROM ga_equipment WHERE name LIKE 'PERF-OPEN-%')),
  (SELECT md5(COALESCE(string_agg(concat_ws('|', property_type, asset_class_code, property_serial, batch_qty, sub_used, batch_key_type), E'\\n' ORDER BY property_type, asset_class_code, property_serial), '')) FROM ga_property_batches WHERE id IN (SELECT property_batch_id FROM ga_equipment WHERE name LIKE 'PERF-OPEN-%')));
INSERT INTO perf_out VALUES ('fp-events', (SELECT count(*) FROM ga_property_events WHERE equipment_id IN (SELECT id FROM ga_equipment WHERE name LIKE 'PERF-OPEN-%')),
  (SELECT md5(COALESCE(string_agg(concat_ws('|', event_type, from_value, to_value, new_property_no, reason, payload - 'batch_key'), E'\\n' ORDER BY new_property_no), '')) FROM ga_property_events WHERE equipment_id IN (SELECT id FROM ga_equipment WHERE name LIKE 'PERF-OPEN-%')));
INSERT INTO perf_out VALUES ('fp-seq', 0,
  (SELECT md5((SELECT COALESCE(string_agg(concat_ws('|', level2_category_code, purchase_date, last_value), ',' ORDER BY level2_category_code, purchase_date), '') FROM ga_asset_code_sequences)
     || (SELECT COALESCE(string_agg(concat_ws('|', property_type, asset_class_code, last_value), ',' ORDER BY property_type, asset_class_code), '') FROM ga_property_serials)
     || (SELECT COALESCE(string_agg(concat_ws('|', item_category_id, last_value), ',' ORDER BY item_category_id), '') FROM ga_item_part_seq))));
`;

const sql = `BEGIN;
SET LOCAL statement_timeout = 0;
CREATE TEMP TABLE perf_out (label text, ms numeric, note text);
GRANT ALL ON perf_out TO PUBLIC;
CREATE TEMP TABLE perf_ref AS SELECT
  (SELECT array_agg(store_code) FROM (SELECT store_code FROM stores WHERE is_active ORDER BY store_code LIMIT 10) s) AS stores,
  (SELECT code FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active AND code IS NOT NULL ORDER BY code LIMIT 1) AS loc,
  (SELECT array_agg(code) FROM (SELECT code FROM ga_item_categories WHERE is_active AND mgmt_code IN ('01', '02', '06') ORDER BY code LIMIT 8) c) AS cats,
  (SELECT code FROM organization_units WHERE status = 'active' AND code IS NOT NULL ORDER BY code LIMIT 1) AS dept;
GRANT ALL ON perf_ref TO PUBLIC;
DO $$
DECLARE v_uid uuid; v_role uuid; v_perm uuid;
BEGIN
  SELECT id INTO v_uid FROM profiles ORDER BY created_at LIMIT 1;
  SELECT id INTO v_perm FROM permissions WHERE code = 'general_affairs.property.manage';
  INSERT INTO roles (code, name, description, is_active, is_system) VALUES ('m7m8_test_perfopen_role', 'PERF 期初建檔臨時角色', '速度實測（交易內撤回）', true, false) RETURNING id INTO v_role;
  INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES (v_role, v_perm, true);
  INSERT INTO user_roles (user_id, role_id, is_active) VALUES (v_uid, v_role, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
END $$;
${MIXLEG ? `INSERT INTO ga_parts (category_id, name, part_code, base_unit) SELECT (SELECT id FROM ga_part_categories WHERE deleted_at IS NULL AND is_active ORDER BY created_at LIMIT 1), 'PERF-LEGACY-' || g, 'PERFLEG' || g, '台' FROM generate_series(1, ${ROWS}) g WHERE g % 10 = 0;
` : ""}${UNCAP ? uncapSql() : PROF ? profSql() : ""}SET LOCAL ROLE authenticated;
SET LOCAL statement_timeout = '${TIMEOUT}';
${MODES.map(run).join("\n")}
RESET ROLE;
${FINGERPRINT ? fingerprintSql : ""}
DO $$ BEGIN RAISE EXCEPTION 'PERFRESULT %', (SELECT jsonb_agg(to_jsonb(p)) FROM perf_out p); END $$;
`;

const f = path.join(os.tmpdir(), `perf-open-${process.pid}-${Date.now()}.sql`);
fs.writeFileSync(f, sql);
try {
  const t = Date.now();
  const r = spawnSync("supabase", ["db", "query", "--linked", "-o", "json", "--file", f], { cwd: root, encoding: "utf8", shell: true, timeout: 580000, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  let msg = "";
  try { msg = JSON.parse(out.slice(out.indexOf('{"message"'), out.lastIndexOf("}") + 1)).message; } catch {}
  const m = /PERFRESULT (.*)\nCONTEXT/s.exec(msg);
  console.log(`rows=${ROWS} qty=${QTY} names=${NAMES} timeout=${TIMEOUT} uncap=${UNCAP}（含 CLI 往返共 ${((Date.now() - t) / 1000).toFixed(1)} 秒）`);
  if (m) for (const x of JSON.parse(m[1])) console.log(`${x.label}: ${x.ms} ms  ${x.note ?? ""}`);
  else console.log(msg || out.slice(0, 1500));
} finally {
  try { fs.unlinkSync(f); } catch {}
}
