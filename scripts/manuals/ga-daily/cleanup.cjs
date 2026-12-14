'use strict';
// 總務日常作業手冊：只清自己的示範資料（名稱／備註／標題以 GAP1M- 開頭、門市代碼 GAP1M01、帳號 gap1m-test-、角色 gap1m_）。
// 不用任何全域清除；只連 DEV（經環境守衛＋supabase CLI 連結專案核對）。
// 用法：node scripts/manuals/ga-daily/cleanup.cjs
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..', '..', '..');
const { assertDevEnvironment } = require(path.join(root, 'tests', 'support', 'env-guard.cjs'));
const { createClient } = require(path.join(root, 'node_modules', '@supabase', 'supabase-js'));

const MARK = 'GAP1M-';
const LIKE = `${MARK}%`;
const EMAIL_PREFIX = 'gap1m-test-';
const ROLE_PREFIX = 'gap1m_';
const STORE_CODE = 'GAP1M01';

function dev() {
  const { env } = assertDevEnvironment({ root });
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
  if (!ref.startsWith('mjpd')) throw new Error('連線目標不是 DEV，停止');
  if (fs.readFileSync(path.join(root, 'supabase/.temp/project-ref'), 'utf8').trim() !== ref) throw new Error('supabase CLI 連結的專案不是 DEV，停止');
  return env;
}
function runSql(sql) {
  const file = path.join(os.tmpdir(), `gapm-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`);
  fs.writeFileSync(file, sql);
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `supabase db query --linked --file '${file}'`], { cwd: root, encoding: 'utf8' });
    if (r.status) throw new Error(`執行 SQL 失敗：${(r.stderr || r.stdout || '').slice(0, 800)}`);
    return r.stdout;
  } finally { try { fs.unlinkSync(file); } catch { /* ignore */ } }
}

// 與 ga_dev_cleanup_gap1e／f／g 相同的順序，標記改成 GAP1M-。暫停的觸發器在同一交易內恢復。
const SQL = `
BEGIN;
SET LOCAL lock_timeout = '8s';
CREATE TEMP TABLE _m_vendor ON COMMIT DROP AS SELECT id FROM public.ga_vendors WHERE name LIKE '${LIKE}';
CREATE TEMP TABLE _m_eq ON COMMIT DROP AS SELECT id FROM public.ga_equipment WHERE name LIKE '${LIKE}'
  OR source_purchase_order_id IN (SELECT id FROM public.ga_purchase_orders WHERE notes LIKE '${LIKE}')
  OR store_id IN (SELECT id FROM public.stores WHERE store_code = '${STORE_CODE}');
CREATE TEMP TABLE _m_wo ON COMMIT DROP AS SELECT id FROM public.maintenance_requests WHERE title LIKE '${LIKE}' OR store_id IN (SELECT id FROM public.stores WHERE store_code = '${STORE_CODE}');
CREATE TEMP TABLE _m_po ON COMMIT DROP AS SELECT DISTINCT o.id FROM public.ga_purchase_orders o
  WHERE o.notes LIKE '${LIKE}' OR o.vendor_name_snapshot LIKE '${LIKE}' OR o.vendor_id IN (SELECT id FROM _m_vendor)
     OR EXISTS (SELECT 1 FROM public.ga_purchase_order_items i WHERE i.po_id = o.id AND i.item_name LIKE '${LIKE}');
CREATE TEMP TABLE _m_pr ON COMMIT DROP AS SELECT DISTINCT r.id FROM public.ga_payment_requests r
  WHERE r.notes LIKE '${LIKE}' OR r.vendor_id IN (SELECT id FROM _m_vendor)
     OR EXISTS (SELECT 1 FROM public.ga_payment_request_wo_lines l WHERE l.pr_id = r.id AND l.wo_id IN (SELECT id FROM _m_wo));
-- 到期提醒的處理紀錄與備註（只增不改，暫停觸發器）
ALTER TABLE public.ga_due_reminder_notes DISABLE TRIGGER trg_ga_due_notes_append_only;
ALTER TABLE public.ga_due_reminder_events DISABLE TRIGGER trg_ga_due_events_append_only;
DELETE FROM public.ga_due_reminder_notes WHERE ref_id IN (SELECT id FROM _m_vendor UNION ALL SELECT id FROM _m_eq);
DELETE FROM public.ga_due_reminder_events WHERE ref_id IN (SELECT id FROM _m_vendor UNION ALL SELECT id FROM _m_eq);
ALTER TABLE public.ga_due_reminder_notes ENABLE TRIGGER trg_ga_due_notes_append_only;
ALTER TABLE public.ga_due_reminder_events ENABLE TRIGGER trg_ga_due_events_append_only;
DELETE FROM public.ga_due_reminder_states WHERE ref_id IN (SELECT id FROM _m_vendor UNION ALL SELECT id FROM _m_eq);
-- 請款單（含工單明細與採購明細）、工單費用
ALTER TABLE public.ga_payment_request_events DISABLE TRIGGER trg_ga_payment_request_events_immutable;
ALTER TABLE public.ga_payment_request_wo_lines DISABLE TRIGGER trg_ga_pay_wo_lines_guard;
ALTER TABLE public.ga_work_order_cost_events DISABLE TRIGGER trg_ga_work_order_cost_events_immutable;
ALTER TABLE public.ga_work_order_fees DISABLE TRIGGER trg_ga_work_order_fees_lock;
ALTER TABLE public.ga_payment_request_lines DISABLE TRIGGER USER;
DELETE FROM public.ga_payment_request_events WHERE pr_id IN (SELECT id FROM _m_pr);
DELETE FROM public.ga_payment_request_wo_lines WHERE pr_id IN (SELECT id FROM _m_pr) OR wo_id IN (SELECT id FROM _m_wo);
DELETE FROM public.ga_payment_request_lines WHERE pr_id IN (SELECT id FROM _m_pr);
ALTER TABLE public.ga_payment_requests DISABLE TRIGGER USER;
DELETE FROM public.ga_payment_requests WHERE id IN (SELECT id FROM _m_pr);
ALTER TABLE public.ga_payment_requests ENABLE TRIGGER USER;
DELETE FROM public.ga_work_order_cost_events WHERE wo_id IN (SELECT id FROM _m_wo);
DELETE FROM public.ga_work_order_fees WHERE wo_id IN (SELECT id FROM _m_wo) OR vendor_id IN (SELECT id FROM _m_vendor);
DELETE FROM public.maintenance_requests WHERE id IN (SELECT id FROM _m_wo);
ALTER TABLE public.ga_payment_request_lines ENABLE TRIGGER USER;
ALTER TABLE public.ga_work_order_fees ENABLE TRIGGER trg_ga_work_order_fees_lock;
ALTER TABLE public.ga_work_order_cost_events ENABLE TRIGGER trg_ga_work_order_cost_events_immutable;
ALTER TABLE public.ga_payment_request_wo_lines ENABLE TRIGGER trg_ga_pay_wo_lines_guard;
ALTER TABLE public.ga_payment_request_events ENABLE TRIGGER trg_ga_payment_request_events_immutable;
DELETE FROM public.ga_buyer_company_stores WHERE buyer_company_id IN (SELECT id FROM public.ga_buyer_companies WHERE name LIKE '${LIKE}') OR store_id IN (SELECT id FROM public.stores WHERE store_code = '${STORE_CODE}');
DELETE FROM public.ga_buyer_companies WHERE name LIKE '${LIKE}';
DELETE FROM public.ga_service_requests WHERE title LIKE '${LIKE}' OR store_id IN (SELECT id FROM public.stores WHERE store_code = '${STORE_CODE}');
-- 設備卡與採購單
DELETE FROM public.ga_resource_attachments WHERE resource_id IN (SELECT id FROM _m_eq);
ALTER TABLE public.ga_property_events DISABLE TRIGGER trg_ga_property_events_immutable;
DELETE FROM public.ga_property_events WHERE equipment_id IN (SELECT id FROM _m_eq);
ALTER TABLE public.ga_property_events ENABLE TRIGGER trg_ga_property_events_immutable;
DELETE FROM public.ga_equipment_serial_events WHERE equipment_id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_asset_events WHERE asset_id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_asset_transfers WHERE asset_id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_equipment_scrap_orders WHERE equipment_id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_card_issue_items WHERE equipment_id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_handover_items WHERE equipment_id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_stocktake_items WHERE equipment_id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_equipment WHERE id IN (SELECT id FROM _m_eq);
DELETE FROM public.ga_purchase_receipt_items WHERE receipt_id IN (SELECT id FROM public.ga_purchase_receipts WHERE po_id IN (SELECT id FROM _m_po));
DELETE FROM public.ga_purchase_receipts WHERE po_id IN (SELECT id FROM _m_po);
ALTER TABLE public.ga_purchase_order_events DISABLE TRIGGER trg_ga_po_events_immutable;
DELETE FROM public.ga_purchase_orders WHERE id IN (SELECT id FROM _m_po);
ALTER TABLE public.ga_purchase_order_events ENABLE TRIGGER trg_ga_po_events_immutable;
DELETE FROM public.ga_vendors v WHERE v.name LIKE '${LIKE}' AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders o WHERE o.vendor_id = v.id)
  AND NOT EXISTS (SELECT 1 FROM public.ga_payment_requests r WHERE r.vendor_id = v.id) AND NOT EXISTS (SELECT 1 FROM public.maintenance_requests m WHERE m.vendor_id = v.id);
DELETE FROM public.ga_parts p WHERE p.name LIKE '${LIKE}' AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_order_items i WHERE i.part_id = p.id) AND NOT EXISTS (SELECT 1 FROM public.ga_equipment e WHERE e.part_id = p.id);
DELETE FROM public.organization_units WHERE code = 'GAP1MDEPT';
DELETE FROM public.ga_inventory_locations l WHERE l.name LIKE '${LIKE}' AND NOT EXISTS (SELECT 1 FROM public.ga_purchase_orders o WHERE o.receiving_location_id = l.id);
COMMIT;
SELECT
  (SELECT count(*) FROM public.ga_vendors WHERE name LIKE '${LIKE}') AS vendors,
  (SELECT count(*) FROM public.ga_equipment WHERE name LIKE '${LIKE}') AS equipment,
  (SELECT count(*) FROM public.ga_parts WHERE name LIKE '${LIKE}') AS parts,
  (SELECT count(*) FROM public.maintenance_requests WHERE title LIKE '${LIKE}') AS work_orders,
  (SELECT count(*) FROM public.ga_service_requests WHERE title LIKE '${LIKE}') AS requests,
  (SELECT count(*) FROM public.ga_purchase_orders WHERE notes LIKE '${LIKE}') AS purchase_orders,
  (SELECT count(*) FROM public.ga_inventory_locations WHERE name LIKE '${LIKE}') AS locations;
`;

async function cleanup() {
  const env = dev();
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const log = [];
  // 先確認 SQL 範圍：只有自己的門市、廠商、品號才會被碰到
  const out = runSql(SQL);
  log.push(`SQL 清除完成 ${(out.match(/"rows":[\s\S]*?\]/) || [''])[0].replace(/\s+/g, ' ')}`);
  // 帳號、角色、名單身分
  const { data: profs } = await db.from('profiles').select('id').like('email', `${EMAIL_PREFIX}%@example.test`);
  const uids = (profs || []).map((p) => p.id);
  if (uids.length) {
    await db.from('store_managers').delete().in('user_id', uids);
    await db.from('user_roles').delete().in('user_id', uids);
  }
  const roles = (await db.from('roles').select('id').like('code', `${ROLE_PREFIX}%`)).data || [];
  for (const r of roles) {
    await db.from('role_permissions').delete().eq('role_id', r.id);
    const d = await db.from('roles').delete().eq('id', r.id);
    if (d.error) log.push(`roles: ${d.error.message}`);
  }
  for (let page = 1; ; page += 1) {
    const r = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) { log.push(`listUsers: ${r.error.message}`); break; }
    for (const u of r.data.users || []) if (u.email && u.email.startsWith(EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
      const d = await db.auth.admin.deleteUser(u.id);
      if (d.error) log.push(`deleteUser: ${d.error.message}`);
    }
    if ((r.data.users || []).length < 200) break;
  }
  // 示範門市（有任何關聯資料刪不掉就回報，不強刪）
  const del = await db.from('stores').delete().eq('store_code', STORE_CODE);
  if (del.error) log.push(`stores ${STORE_CODE}：${del.error.message}`);
  try { fs.rmSync(path.join(root, '.tmp-check', 'ga-daily-accounts.json'), { force: true }); fs.rmSync(path.join(root, '.tmp-check', 'ga-daily-state.json'), { force: true }); } catch { /* ignore */ }
  return log;
}

module.exports = { cleanup, runSql, dev, MARK, EMAIL_PREFIX, ROLE_PREFIX, STORE_CODE };
if (require.main === module) cleanup().then((l) => { console.log(l.join('\n')); process.exit(l.some((x) => /失敗|：/.test(x) && !/完成/.test(x)) ? 1 : 0); }).catch((e) => { console.error(e.message); process.exit(1); });
