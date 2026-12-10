'use strict';
/**
 * DEV 專用：總務盤點上線手冊的「示範資料」。只連 DEV（ref 開頭 mjpd），可重複執行。
 *
 * 用法：
 *   node scripts/seed-ga-stocktake-demo-dev.cjs               建立示範底稿（門市、使用單位、倉庫位置、員工、帳號與角色）；可重複執行
 *   node scripts/seed-ga-stocktake-demo-dev.cjs --rollback    一鍵清除（設備、品號、批次、事件、盤點、交接、暫管、報廢草稿、補建卡待辦、帳號、角色、門市…）
 *   node scripts/seed-ga-stocktake-demo-dev.cjs --verify      只查核：列出各類示範資料剩幾筆，並與「建立前快照」比對全部資料表筆數
 *   node scripts/seed-ga-stocktake-demo-dev.cjs --list-accounts  列出示範帳號（密碼在 .tmp-check/ga-demo-accounts.json，不進版控）
 *
 * 設備、品號、期初建檔批次、盤點計畫、交接單等「流程資料」不在這支腳本建立：
 * 手冊截圖腳本（scripts/manuals/ga-stocktake/shoot.cjs）會用示範資料填好版 Excel 在畫面上實際匯入、確認、盤點、交接，
 * 這支腳本負責先備好環境與事後清乾淨。
 *
 * 辨識標記（清除與查核都靠它，顯示名稱保持自然）：
 *   門市代碼 DEMO1（示範中山店）、使用單位代碼 DEMO-*、庫存位置代碼 DEMOWH、員工編號 DEMO00x、
 *   帳號 ga-demo-*@example.test、角色代碼 ga_demo_*、設備備註開頭 [示範]、期初建檔批次檔名含「示範資料」、盤點／交接單備註開頭 [示範]。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createClient } = require('@supabase/supabase-js');
const { assertDevEnvironment } = require('../tests/support/env-guard.cjs');
const flow = require('./ga-demo-flow-dev.cjs');

const root = path.resolve(__dirname, '..');
const CRED_FILE = path.join(root, '.tmp-check', 'ga-demo-accounts.json');
const SNAP_FILE = path.join(root, '.tmp-check', 'ga-demo-snapshot.json');
const MARK = '[示範]';
const STORE = { store_code: 'DEMO1', store_name: '示範中山店', short_name: '中山店', address: '台北市中山區示範路 100 號', is_active: true };
// 第二店：只給手冊示範「設施轉到另一家門市」「設備轉移單」用
const STORE2 = { store_code: 'DEMO2', store_name: '示範大安店', short_name: '大安店', address: '台北市大安區示範路 200 號', is_active: true };
const ORGS = [
  { code: 'DEMO-ADM', name: '行政部', type: 'department', sort_order: 9001 },
  { code: 'DEMO-FIN', name: '財務部', type: 'department', sort_order: 9002 },
  { code: 'DEMO-IT', name: '資訊部', type: 'department', sort_order: 9003 },
];
const LOCATION = { code: 'DEMOWH', name: '示範總部倉庫', location_type: 'CENTRAL_WAREHOUSE', description: `${MARK} 手冊示範用` };
const EMPLOYEES = [
  { employee_code: 'DEMO001', employee_name: '王建國', position: '行政專員' },
  { employee_code: 'DEMO002', employee_name: '李美玲', position: '財務專員' },
  { employee_code: 'DEMO003', employee_name: '陳柏宏', position: '資訊工程師' },
];
const PERSONAS = [
  {
    key: 'ga', email: 'ga-demo-ga@example.test', fullName: '示範總務', jobTitle: '總務專員', department: '總務部',
    role: { code: 'ga_demo_ga_staff', name: '總務人員（示範）' },
    perms: [
      'general_affairs.service_center.access', 'general_affairs.item_master.view', 'general_affairs.item_master.manage',
      'general_affairs.property.manage', 'general_affairs.property.view', 'general_affairs.stocktake.manage', 'general_affairs.stocktake.view',
      'general_affairs.handover.manage', 'general_affairs.equipment.view', 'general_affairs.equipment.manage',
      // 第二批（採購入庫即建卡、需求單選卡出庫、設備轉移單、設施）
      'general_affairs.part.view', 'general_affairs.part.manage', 'general_affairs.purchase_review.manage', 'general_affairs.purchase_review.view',
      'general_affairs.inventory_transaction.manage', 'general_affairs.inventory_location.manage', 'general_affairs.vendor.view',
      'general_affairs.request.manage', 'general_affairs.request.view_all', 'general_affairs.part_fulfillment.manage', 'general_affairs.part_fulfillment.view',
      'general_affairs.facility.view', 'general_affairs.facility.manage',
    ],
  },
  {
    key: 'sm', email: 'ga-demo-sm@example.test', fullName: '示範店長', jobTitle: '店長', department: null, manages: true,
    role: { code: 'ga_demo_store_manager', name: '店長（示範）' },
    perms: ['general_affairs.service_center.access', 'general_affairs.stocktake.count', 'general_affairs.handover.sign'],
  },
  {
    key: 'sm2', email: 'ga-demo-sm2@example.test', fullName: '示範新店長', jobTitle: '店長', department: null,
    role: { code: 'ga_demo_store_manager', name: '店長（示範）' },
    perms: ['general_affairs.service_center.access', 'general_affairs.stocktake.count', 'general_affairs.handover.sign'],
  },
];

PERSONAS.push(
  {
    key: 'smb', email: 'ga-demo-smb@example.test', fullName: '示範大安店長', jobTitle: '店長', department: null, manages: 'DEMO2',
    role: { code: 'ga_demo_store_manager', name: '店長（示範）' },
    perms: ['general_affairs.service_center.access', 'general_affairs.stocktake.count', 'general_affairs.handover.sign'],
  },
  {
    key: 'buyer', email: 'ga-demo-buyer@example.test', fullName: '示範採購', jobTitle: '採購專員', department: '總務部',
    role: { code: 'ga_demo_buyer', name: '採購人員（示範）' },
    perms: [
      'general_affairs.service_center.access', 'general_affairs.purchase_review.manage', 'general_affairs.purchase_review.view', 'general_affairs.inventory_transaction.manage',
      'general_affairs.part.view', 'general_affairs.part.manage', 'general_affairs.part_fulfillment.manage', 'general_affairs.part_fulfillment.view',
      'general_affairs.request.manage', 'general_affairs.request.view_all', 'general_affairs.vendor.view', 'general_affairs.equipment.view', 'general_affairs.equipment.manage',
    ],
  },
  {
    key: 'boss', email: 'ga-demo-boss@example.test', fullName: '示範總務主管', jobTitle: '總務主管', department: '總務部',
    role: { code: 'ga_demo_boss', name: '總務主管（示範）' },
    perms: ['general_affairs.service_center.access', 'general_affairs.purchase_order.approve', 'general_affairs.purchase_review.view'],
  },
);

const args = new Set(process.argv.slice(2));
const ok = (r, what) => { if (r.error) throw new Error(`${what} 失敗：${r.error.code || ''} ${r.error.message}`); return r.data; };

function devGuard() {
  const { env } = assertDevEnvironment({ root });
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
  if (!ref.startsWith('mjpd')) throw new Error('連線目標不是 DEV（ref 不是 mjpd 開頭），停止');
  const linked = fs.readFileSync(path.join(root, 'supabase/.temp/project-ref'), 'utf8').trim();
  if (linked !== ref) throw new Error('supabase CLI 連結的專案不是 DEV，停止');
  return env;
}
/** 以 supabase CLI 執行一段 SQL（postgres 身分，用於需要暫停不可改刪觸發器的清除）；回傳 rows。 */
function runSql(sql) {
  const f = path.join(os.tmpdir(), `ga-demo-${process.pid}-${Date.now()}.sql`);
  fs.writeFileSync(f, sql);
  try {
    const r = spawnSync('supabase', ['db', 'query', '--linked', '-o', 'json', '--file', f], { cwd: root, encoding: 'utf8', shell: true, timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
    const out = r.stdout || '';
    if (r.status) throw new Error(`SQL 執行失敗：${(r.stderr || out).slice(0, 1200)}`);
    const i = out.indexOf('{');
    return i < 0 ? [] : JSON.parse(out.slice(i)).rows || [];
  } finally { try { fs.unlinkSync(f); } catch { /* ignore */ } }
}

// 示範資料範圍的 SQL 片段（清除與查核共用）
const SCOPE = `
  v_store uuid[] := ARRAY(SELECT id FROM stores WHERE store_code IN ('DEMO1', 'DEMO2'));
  v_org uuid[] := ARRAY(SELECT id FROM organization_units WHERE code LIKE 'DEMO-%');
  v_loc uuid[] := ARRAY(SELECT id FROM ga_inventory_locations WHERE code = 'DEMOWH');
  v_emp uuid[] := ARRAY(SELECT id FROM store_employees WHERE employee_code LIKE 'DEMO0%');
  v_users uuid[] := ARRAY(SELECT id FROM auth.users WHERE email LIKE 'ga-demo-%@example.test');
  v_eq uuid[];
  v_plans uuid[];
  v_ho uuid[];
  v_ch uuid[];
  v_hold uuid[];
  v_scrap uuid[];
  v_parts uuid[];
  v_pb uuid[];${flow.SCOPE_DECL}`;
const EQ_SCOPE = `
  v_eq := ARRAY(SELECT id FROM ga_equipment e WHERE e.store_id = ANY (v_store) OR e.use_department_id = ANY (v_org) OR e.inventory_location_id = ANY (v_loc)
                  OR e.custodian_employee_id = ANY (v_emp) OR e.notes LIKE '[示範]%');
  v_plans := ARRAY(SELECT id FROM ga_stocktake_plans p WHERE p.note LIKE '[示範]%' OR p.name LIKE '%示範%'
                      OR p.id IN (SELECT plan_id FROM ga_stocktake_units WHERE store_id = ANY (v_store) OR department_id = ANY (v_org) OR location_id = ANY (v_loc)));
  v_ho := ARRAY(SELECT id FROM ga_handover_orders WHERE store_id = ANY (v_store) OR note LIKE '[示範]%');
  v_ch := ARRAY(SELECT id FROM ga_custody_handovers WHERE employee_id = ANY (v_emp) OR receiver_employee_id = ANY (v_emp) OR note LIKE '[示範]%');
  v_hold := ARRAY(SELECT id FROM ga_custody_holdings WHERE source_handover_id = ANY (v_ch) OR origin_employee_id = ANY (v_emp));
  v_scrap := ARRAY(SELECT id FROM ga_equipment_scrap_orders WHERE equipment_id = ANY (v_eq) OR store_id = ANY (v_store));
  v_parts := ARRAY(SELECT DISTINCT part_id FROM ga_equipment WHERE id = ANY (v_eq) AND part_id IS NOT NULL);
  v_pb := ARRAY(SELECT DISTINCT property_batch_id FROM ga_equipment WHERE id = ANY (v_eq) AND property_batch_id IS NOT NULL);${flow.SCOPE_COMPUTE}`;

function snapshotAt() {
  try { return JSON.parse(fs.readFileSync(SNAP_FILE, 'utf8')).at; } catch { return new Date(Date.now() - 86400000).toISOString(); }
}

function rollbackSql() {
  return `DO $demo$
DECLARE${SCOPE}
  v_n integer;
BEGIN
${EQ_SCOPE}
  -- 盤點、交接、暫管、報廢（先於設備；計畫刪除時盤點項目、事件、補建卡待辦、單位一併 CASCADE）
  DELETE FROM ga_stocktake_plans WHERE id = ANY (v_plans);
  DELETE FROM ga_handover_events WHERE order_id = ANY (v_ho) OR order_id = ANY (v_ch) OR order_id = ANY (v_hold);
  DELETE FROM ga_custody_holding_items WHERE holding_id = ANY (v_hold) OR equipment_id = ANY (v_eq);
  DELETE FROM ga_custody_holdings WHERE id = ANY (v_hold);
  DELETE FROM ga_custody_handover_items WHERE order_id = ANY (v_ch) OR equipment_id = ANY (v_eq);
  DELETE FROM ga_custody_handovers WHERE id = ANY (v_ch);
  DELETE FROM ga_handover_items WHERE order_id = ANY (v_ho) OR equipment_id = ANY (v_eq);
  DELETE FROM ga_handover_orders WHERE id = ANY (v_ho);
  DELETE FROM ga_equipment_scrap_photos WHERE order_id = ANY (v_scrap);
  DELETE FROM ga_equipment_scrap_orders WHERE id = ANY (v_scrap);
  DELETE FROM ga_custody_events WHERE equipment_id = ANY (v_eq);
  DELETE FROM ga_service_requests WHERE equipment_id = ANY (v_eq);
  -- 財產事件表有不可改刪觸發器：暫停 → 刪 → 立刻恢復（同一個交易，只動示範設備的事件）
  ALTER TABLE ga_property_events DISABLE TRIGGER trg_ga_property_events_immutable;
  DELETE FROM ga_property_events WHERE equipment_id = ANY (v_eq);
  ALTER TABLE ga_property_events ENABLE TRIGGER trg_ga_property_events_immutable;
  UPDATE ga_equipment SET installed_in_equipment_id = NULL WHERE installed_in_equipment_id = ANY (v_eq);
  DELETE FROM ga_resource_attachments WHERE resource_id = ANY (v_eq);
${flow.RB_PRE}
  DELETE FROM ga_equipment WHERE id = ANY (v_eq);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE 'equipment deleted: %', v_n;${flow.RB_POST}
  DELETE FROM ga_property_batches WHERE id = ANY (v_pb) AND NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.property_batch_id = ga_property_batches.id);
  DELETE FROM ga_property_import_batches WHERE file_name LIKE '%示範資料%' OR created_by_name LIKE '示範%';
  -- 期初建檔自動建立的品號（只刪沒有任何參照者；有其他單據參照的會被外鍵擋下而略過）
  DELETE FROM ga_parts p WHERE p.id = ANY (v_parts)
     AND NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.part_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM ga_purchase_order_items i WHERE i.part_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM ga_inventory_balances b WHERE b.part_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM ga_inventory_transactions t WHERE t.part_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM ga_stocktake_items si WHERE si.part_id = p.id);
  -- 編號流水表：示範匯入會替新的「分類＋日期」「財產類別＋資產分類」「品類」開出流水列；設備與品號清掉後，沒有任何設備／品號使用的流水列一併清掉
  -- （取號函式都是「流水表與現有最大號取大者」，刪掉沒有使用者的列不會造成重號）
  IF to_regclass('public.ga_asset_code_sequences') IS NOT NULL THEN
  DELETE FROM ga_asset_code_sequences q WHERE q.resource_type = 'EQUIPMENT' AND q.created_at >= '${snapshotAt()}'::timestamptz
     AND NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE left(e.asset_code, 12) = q.level2_category_code || to_char(q.purchase_date, 'YYYYMMDD'));
  END IF;
  -- 財產流水：別人測試留下的財產批次（ga_property_batches）仍占著流水號，不能整列刪掉重來；沒有任何批次與設備用的才刪，其餘校正回「現有最大號」
  DELETE FROM ga_property_serials ps WHERE NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.property_type = ps.property_type AND e.asset_class_code = ps.asset_class_code)
     AND NOT EXISTS (SELECT 1 FROM ga_property_batches b WHERE b.property_type = ps.property_type AND b.asset_class_code = ps.asset_class_code);
  UPDATE ga_property_serials ps SET last_value = COALESCE((SELECT max(b.property_serial) FROM ga_property_batches b WHERE b.property_type = ps.property_type AND b.asset_class_code = ps.asset_class_code), 0)
   WHERE ps.last_value > COALESCE((SELECT max(b.property_serial) FROM ga_property_batches b WHERE b.property_type = ps.property_type AND b.asset_class_code = ps.asset_class_code), 0)
     AND NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.property_type = ps.property_type AND e.asset_class_code = ps.asset_class_code AND e.property_serial IS NOT NULL AND e.property_serial > COALESCE((SELECT max(b.property_serial) FROM ga_property_batches b WHERE b.property_type = ps.property_type AND b.asset_class_code = ps.asset_class_code), 0));
  DELETE FROM ga_item_part_seq sq WHERE NOT EXISTS (SELECT 1 FROM ga_parts p WHERE p.item_category_id = sq.item_category_id);
  -- 人與組織
  DELETE FROM store_managers WHERE store_id = ANY (v_store) OR user_id = ANY (v_users);
  DELETE FROM store_employees WHERE id = ANY (v_emp);
  DELETE FROM ga_inventory_locations WHERE id = ANY (v_loc);
  DELETE FROM organization_units WHERE id = ANY (v_org);
  DELETE FROM stores WHERE id = ANY (v_store);
END
$demo$;`;
}

function verifySql() {
  return `DO $demo$
DECLARE${SCOPE}
  r jsonb;
BEGIN
${EQ_SCOPE}
  r := jsonb_build_object(
    '門市(DEMO1)', cardinality(v_store), '使用單位(DEMO-*)', cardinality(v_org), '庫存位置(DEMOWH)', cardinality(v_loc), '示範員工(DEMO0*)', cardinality(v_emp),
    '示範帳號(ga-demo-*)', cardinality(v_users),
    '設備', cardinality(v_eq),${flow.VERIFY_EXTRA}
    '財產事件', (SELECT count(*) FROM ga_property_events WHERE equipment_id = ANY (v_eq)),
    '保管事件', (SELECT count(*) FROM ga_custody_events WHERE equipment_id = ANY (v_eq)),
    '品號(示範設備用)', cardinality(v_parts), '財產批次', cardinality(v_pb),
    '期初建檔批次', (SELECT count(*) FROM ga_property_import_batches WHERE file_name LIKE '%示範資料%' OR created_by_name LIKE '示範%'),
    '盤點計畫', cardinality(v_plans),
    '盤點項目', (SELECT count(*) FROM ga_stocktake_items WHERE plan_id = ANY (v_plans) OR equipment_id = ANY (v_eq)),
    '補建卡待辦', (SELECT count(*) FROM ga_stocktake_card_todos WHERE plan_id = ANY (v_plans) OR equipment_id = ANY (v_eq)),
    '店長交接單', cardinality(v_ho), '人員設備交接單', cardinality(v_ch), '總務暫管清單', cardinality(v_hold),
    '交接事件', (SELECT count(*) FROM ga_handover_events WHERE order_id = ANY (v_ho) OR order_id = ANY (v_ch) OR order_id = ANY (v_hold)),
    '報廢單', cardinality(v_scrap),
    '角色(ga_demo_*，不含人資示範角色)', (SELECT count(*) FROM roles WHERE code LIKE 'ga_demo_%' AND code <> 'ga_demo_hr_manager'),
    '人資示範角色(ga_demo_hr_manager)', (SELECT count(*) FROM roles WHERE code = 'ga_demo_hr_manager'),
    '角色成員', (SELECT count(*) FROM user_roles WHERE user_id = ANY (v_users)),
    '店長綁定', (SELECT count(*) FROM store_managers WHERE store_id = ANY (v_store) OR user_id = ANY (v_users))
  );
  RAISE EXCEPTION 'DEMO_VERIFY %', r::text;
END
$demo$;`;
}

function counts() {
  const rows = runSql(`select jsonb_object_agg(t.table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint) as c
    from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE'`);
  const c = rows[0].c;
  const u = runSql('select count(*)::int as n from auth.users');
  c['auth.users'] = u[0].n;
  return c;
}

async function verify(withDiff) {
  let rows = [];
  const f = path.join(os.tmpdir(), `ga-demo-v-${process.pid}.sql`);
  fs.writeFileSync(f, verifySql());
  const r = spawnSync('supabase', ['db', 'query', '--linked', '-o', 'json', '--file', f], { cwd: root, encoding: 'utf8', shell: true, timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  try { fs.unlinkSync(f); } catch { /* ignore */ }
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  const at = text.indexOf('DEMO_VERIFY ');
  if (at < 0) throw new Error(`查核失敗：${text.slice(0, 800)}`);
  const tail = text.slice(at + 12);
  const end = tail.indexOf('}') + 1;
  const res = JSON.parse(tail.slice(0, end).replace(/\\"/g, '"'));
  rows = Object.entries(res);
  let bad = 0;
  console.log('--- 示範資料查核（應全為 0；人資示範角色另由 seed-ga-demo-hr-role-dev.cjs 管）---');
  for (const [k, v] of rows) {
    const flag = Number(v) === 0 ? '' : '  <-- 殘留';
    if (flag && !k.startsWith('人資示範角色')) bad += 1;
    console.log(`${k}: ${v}${flag}`);
  }
  if (withDiff && fs.existsSync(SNAP_FILE)) {
    const snap = JSON.parse(fs.readFileSync(SNAP_FILE, 'utf8')).counts;
    const now = counts();
    const diffs = Object.keys({ ...snap, ...now }).filter((k) => snap[k] !== now[k]).map((k) => `${k}: 建立前 ${snap[k]} → 現在 ${now[k]}`);
    console.log(`--- 全部資料表筆數與建立前快照（${fs.statSync(SNAP_FILE).mtime.toISOString()}）比對 ---`);
    console.log(diffs.length ? diffs.join('\n') : '全部資料表筆數與快照一致');
  }
  return bad;
}

async function ensurePersona(db, p, ids) {
  const roleRow = ok(await db.from('roles').select('id,description').eq('code', p.role.code).maybeSingle(), `查角色 ${p.role.code}`);
  let roleId = roleRow?.id;
  if (!roleId) roleId = ok(await db.from('roles').insert({ code: p.role.code, name: p.role.name, description: `${MARK} 總務盤點手冊示範角色，只存在 DEV`, is_active: true, is_system: false }).select('id').single(), '建角色').id;
  const perms = ok(await db.from('permissions').select('id,code').in('code', p.perms), '讀權限碼');
  const missing = p.perms.filter((c) => !perms.some((x) => x.code === c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);
  ok(await db.from('role_permissions').delete().eq('role_id', roleId), '重設角色權限');
  ok(await db.from('role_permissions').insert(perms.map((x) => ({ role_id: roleId, permission_id: x.id, is_allowed: true }))), '寫角色權限');
  const users = (await db.auth.admin.listUsers({ page: 1, perPage: 1000 })).data?.users || [];
  let u = users.find((x) => x.email === p.email);
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  if (!u) {
    const c = await db.auth.admin.createUser({ email: p.email, password, email_confirm: true, user_metadata: { full_name: p.fullName } });
    if (c.error) throw new Error(`建立帳號失敗：${c.error.message}`);
    u = c.data.user;
  } else {
    const c = await db.auth.admin.updateUserById(u.id, { password });
    if (c.error) throw new Error(`重設密碼失敗：${c.error.message}`);
  }
  ok(await db.from('profiles').update({ role: 'member', job_title: p.jobTitle, department: p.department, full_name: p.fullName }).eq('id', u.id), '更新 profile');
  ok(await db.from('user_roles').delete().eq('user_id', u.id), '重設帳號角色');
  ok(await db.from('user_roles').insert({ user_id: u.id, role_id: roleId, is_active: true }), '綁角色');
  if (p.manages) {
    ok(await db.from('store_managers').delete().eq('user_id', u.id), '重設店長綁定');
    ok(await db.from('store_managers').insert({ user_id: u.id, store_id: p.manages === 'DEMO2' ? ids.store2Id : ids.storeId, role_type: 'store_manager', is_primary: true }), '綁店長');
  }
  return { key: p.key, email: p.email, password, id: u.id, name: p.fullName };
}

async function seed(env) {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  // 撞名防護：ga_demo_* 角色若已存在，必須是本腳本建立的（描述含標記）
  for (const code of new Set(PERSONAS.map((p) => p.role.code))) {
    const ex = ok(await db.from('roles').select('id,description').eq('code', code).maybeSingle(), '查角色');
    if (ex && !String(ex.description || '').includes(MARK)) throw new Error(`DEV 已有角色 ${code} 但不是本腳本建立的，停止（不覆蓋）`);
  }
  if (!fs.existsSync(SNAP_FILE)) {
    fs.mkdirSync(path.dirname(SNAP_FILE), { recursive: true });
    fs.writeFileSync(SNAP_FILE, JSON.stringify({ at: new Date().toISOString(), counts: counts() }));
    console.log(`已記錄建立前的全部資料表筆數快照：${SNAP_FILE}`);
  }
  let store = ok(await db.from('stores').select('id').eq('store_code', STORE.store_code).maybeSingle(), '查門市');
  if (!store) store = ok(await db.from('stores').insert(STORE).select('id').single(), '建門市');
  let store2 = ok(await db.from('stores').select('id').eq('store_code', STORE2.store_code).maybeSingle(), '查第二門市');
  if (!store2) store2 = ok(await db.from('stores').insert(STORE2).select('id').single(), '建第二門市');
  for (const o of ORGS) {
    const ex = ok(await db.from('organization_units').select('id').eq('code', o.code).maybeSingle(), '查組織');
    if (!ex) ok(await db.from('organization_units').insert({ ...o, status: 'active' }), `建組織 ${o.code}`);
  }
  const loc = ok(await db.from('ga_inventory_locations').select('id').eq('code', LOCATION.code).maybeSingle(), '查庫存位置');
  if (!loc) ok(await db.from('ga_inventory_locations').insert({ ...LOCATION, is_active: true }), '建庫存位置');
  for (const e of EMPLOYEES) {
    const ex = ok(await db.from('store_employees').select('id').eq('employee_code', e.employee_code).maybeSingle(), '查員工');
    if (!ex) ok(await db.from('store_employees').insert({ ...e, store_id: null, employment_type: 'full_time', is_active: true, start_date: '2023-04-01' }), `建員工 ${e.employee_code}`);
  }
  const accounts = {};
  for (const p of PERSONAS) accounts[p.key] = await ensurePersona(db, p, { storeId: store.id, store2Id: store2.id });
  // 人資主管示範角色與帳號：沿用既有腳本
  const hr = spawnSync(process.execPath, [path.join(__dirname, 'seed-ga-demo-hr-role-dev.cjs'), '--with-account'], { cwd: root, encoding: 'utf8' });
  if (hr.status) throw new Error(`人資示範角色建立失敗：${hr.stderr || hr.stdout}`);
  const hrCred = JSON.parse(fs.readFileSync(path.join(root, '.tmp-check', 'ga-demo-hr-account.json'), 'utf8'));
  accounts.hr = { key: 'hr', email: hrCred.email, password: hrCred.password, name: '示範人資主管' };
  if (args.has('--flow')) {
    const locRow = ok(await db.from('ga_inventory_locations').select('id').eq('code', LOCATION.code).single(), '讀庫存位置');
    await flow.seedFlow({ env, db, storeId: store.id, loc: locRow, accounts });
  }
  fs.writeFileSync(CRED_FILE, JSON.stringify({ note: 'DEV 示範帳號；用 --rollback 清除', storeCode: STORE.store_code, accounts }, null, 2));
  console.log(`示範底稿已就緒：門市 ${STORE.store_name}、使用單位 ${ORGS.map((o) => o.name).join('／')}、庫存位置 ${LOCATION.name}、員工 ${EMPLOYEES.map((e) => e.employee_name).join('／')}`);
  console.log(`示範帳號：${Object.values(accounts).map((a) => `${a.name}(${a.email})`).join('、')}；密碼在 .tmp-check/ga-demo-accounts.json`);
}

async function rollback(env) {
  runSql(rollbackSql());
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const users = (await db.auth.admin.listUsers({ page: 1, perPage: 1000 })).data?.users || [];
  for (const u of users.filter((x) => /^ga-demo-.*@example\.test$/.test(x.email || '') && x.email !== 'ga-demo-hr@example.test')) {
    ok(await db.from('user_roles').delete().eq('user_id', u.id), '刪 user_roles');
    const d = await db.auth.admin.deleteUser(u.id);
    if (d.error) throw new Error(`刪帳號 ${u.email} 失敗：${d.error.message}`);
  }
  for (const code of new Set(PERSONAS.map((p) => p.role.code))) {
    const r = ok(await db.from('roles').select('id,description').eq('code', code).maybeSingle(), '查角色');
    if (r && String(r.description || '').includes(MARK)) {
      ok(await db.from('user_roles').delete().eq('role_id', r.id), '刪角色成員');
      ok(await db.from('role_permissions').delete().eq('role_id', r.id), '刪角色權限');
      ok(await db.from('roles').delete().eq('id', r.id), '刪角色');
    }
  }
  const hr = spawnSync(process.execPath, [path.join(__dirname, 'seed-ga-demo-hr-role-dev.cjs'), '--rollback'], { cwd: root, encoding: 'utf8' });
  if (hr.status) throw new Error(`人資示範角色清除失敗：${hr.stderr || hr.stdout}`);
  try { fs.rmSync(CRED_FILE, { force: true }); } catch { /* ignore */ }
  console.log('已執行清除（設備、品號、批次、事件、盤點、交接、暫管、報廢、帳號、角色、門市、員工、使用單位、倉庫位置、人資示範角色）');
}

(async () => {
  const env = devGuard();
  if (args.has('--verify')) { const bad = await verify(true); process.exit(bad ? 2 : 0); }
  if (args.has('--list-accounts')) { console.log(fs.existsSync(CRED_FILE) ? JSON.stringify(JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')).accounts && Object.values(JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')).accounts).map((a) => `${a.name} ${a.email}`), null, 1) : '尚未建立'); return; }
  if (args.has('--rollback')) { await rollback(env); const bad = await verify(true); process.exit(bad ? 2 : 0); }
  await seed(env);
})().catch((e) => { console.error(e.message); process.exit(1); });
