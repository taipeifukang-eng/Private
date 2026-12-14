import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 總務第二批 F 組（補丁 124）SQL 檔靜態檢查：檔案成對、正式區檔與 DEV 檔本體一致、事件類型約束沒被動（現有 13 種）、日期只用 ga_po_today、
// 首頁函式與額度函式不替換、新表不給 anon／authenticated、內部函式全部撤銷執行權限、還原檔與主檔對稱、不連正式區。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r/g, '');
const DEV = 'supabase/workspace-dev/20261209110000_ga_p1f_work_order_cost';
const CLEAN = 'supabase/workspace-dev/20261209110500_ga_p1f_dev_cleanup';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/124_ga_p1f_work_order_cost';
const SCRIPT = 'scripts/apply-workspace-ga-p1f-work-order-cost-dev.cjs';
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const dev = read(`${DEV}.sql`);
const rb = read(`${DEV}.rollback.sql`);
const prod = read(`${PROD}.sql`);
const verify = read(`${PROD}.verify.sql`);
const devCode = code(dev);

const functionNames = (sql: string) => [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map((m) => m[1]);
const EVENT_TYPES = ['create', 'update', 'submit', 'send_finance', 'return', 'resubmit', 'mark_paid', 'void', 'note', 'refresh_bank', 'set_dimensions', 'prepay_refund', 'cancel_auto_pay'];
const REPLACED = [
  'ga_wo_row', 'ga_ws_wo_list', 'ga_ws_wo_get', 'ga_ws_wo_create_legacy', 'ga_ws_req_create', 'ga_ws_req_accept', 'ga_ws_asset_maintenance_history', 'ga_ws_pay_request_update',
  'ga_ws_pay_request_action', 'ga_ws_pay_request_list', 'ga_pay_request_json', 'ga_p1c_apply_dims', 'ga_p1c_check_dimensions', 'ga_p1c_snapshot_labels', 'ga_p1c_stash_dims',
  'ga_p1c_req_unit_labels', 'ga_p1c_req_category_names', 'ga_p1c_dim_filter_ok', 'ga_pay_lines_source_guard',
];
const RPC = ['ga_ws_wo_fee_list', 'ga_ws_wo_fee_save', 'ga_ws_wo_fee_delete', 'ga_ws_wo_cost_set', 'ga_ws_wo_cost_backfill', 'ga_ws_wo_schedule_set', 'ga_ws_wo_claimable_list', 'ga_ws_wo_payment_preview', 'ga_ws_wo_payment_create', 'ga_ws_pay_wo_update'];

describe('GAP1F 補丁 124 SQL 檔', () => {
  it('檔案齊全、無 NUL；套用腳本有環境守衛與 rollback 開關、含 DEV 清理函式', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${CLEAN}.sql`, `${CLEAN}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`]) {
      const raw = fs.readFileSync(path.join(root, f), 'utf8');
      expect(raw.length, f).toBeGreaterThan(50);
      expect(raw.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
    const s = read(SCRIPT);
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('--rollback');
    expect(s).toContain('20261209110000_ga_p1f_work_order_cost');
    expect(s).toContain('20261209110500_ga_p1f_dev_cleanup');
  });

  it('正式區檔與 DEV 檔本體一致（只差檔頭）；還原檔本體一致', () => {
    const tail = (s: string) => s.slice(s.indexOf('BEGIN;'));
    expect(tail(prod)).toBe(tail(dev));
    expect(tail(read(`${PROD}.rollback.sql`))).toBe(tail(rb));
    expect(prod.startsWith('-- 正式區補丁 124')).toBe(true);
    expect(prod).toContain('只寫、尚未套用');
    expect(dev.includes('\nBEGIN;\n') && dev.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(rb.trimEnd().endsWith('COMMIT;')).toBe(true);
  });

  it('不連正式區、不動不該動的東西：事件類型約束、首頁摘要函式、額度函式、狀態轉換函式都沒有被替換', () => {
    expect(devCode).not.toMatch(/ga_payment_request_events_type_check/);
    for (const name of ['ga_hm_counts', 'ga_ws_home_summary', 'ga_pay_po_claimed', 'ga_pay_po_received', 'ga_ws_wo_transition']) {
      expect(devCode, name).not.toMatch(new RegExp(`FUNCTION public\\.${name}\\(`));
      expect(devCode, name).not.toMatch(new RegExp(`proname\\s*=\\s*'${name}'`));
    }
    expect(dev).not.toMatch(/m9-prod|\.env\.m9/);
    // 事件類型現有 13 種：本檔沒有改約束，verify 與 precheck 逐一檢查它們還在
    for (const e of EVENT_TYPES) expect(verify, e).toContain(`'${e}'`);
    expect(read('docs/vue-workspace/parity-plan/m9-sql/99-106_precheck.readonly.sql')).toContain('==== 124（F 組');
  });

  it('日期一律台北（ga_po_today）、不用 now()::date 或 current_date；金額是整數新台幣', () => {
    expect(devCode).not.toMatch(/now\(\)::date|current_date|CURRENT_DATE/);
    expect(devCode).toContain('ga_po_today()');
    expect(devCode).toMatch(/amount_total numeric\(14,0\)/);
    expect(devCode).toMatch(/amount_untaxed numeric\(14,0\)/);
    expect(devCode).toMatch(/CONSTRAINT ga_work_order_fees_total_check CHECK \(amount_total = amount_untaxed \+ tax_amount\)/);
    expect(devCode).toMatch(/amount_total numeric\(14,0\) NOT NULL CHECK \(amount_total > 0\)/);
  });

  it('權限：新碼兩個、補給只限 admin 與持有 work_order.manage／purchase_payment.manage 的角色、只用 has_permission（正式區語意：不查 roles.is_active）', () => {
    expect(devCode).toContain("'general_affairs.work_order_cost.view'");
    expect(devCode).toContain("'general_affairs.work_order_cost.manage'");
    expect(devCode).toMatch(/r\.code = 'admin'[\s\S]*?general_affairs\.work_order\.manage[\s\S]*?general_affairs\.purchase_payment\.manage/);
    const side = /FUNCTION public\.ga_wo_cost_side\(p_uid uuid\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/.exec(dev)![1];
    expect(side).toContain('has_permission(p_uid');
    expect(side).not.toMatch(/is_active|profiles|role = 'admin'/);
    // 金額權限獨立於 ga_wo_ga_side（該函式只代表總務端能看內部內容）
    expect(side).not.toContain('ga_wo_ga_side');
    const row = /FUNCTION public\.ga_wo_row\(p_id uuid, p_ga boolean\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/.exec(dev)![1];
    expect(row).toContain('ga_wo_cost_side(auth.uid())');
    expect(row).toMatch(/CASE WHEN p_ga AND public\.ga_wo_cost_side\(auth\.uid\(\)\) THEN jsonb_build_object\('vendor_id'/);
    // 廠商鍵不再出現在總務端那一段
    const gaPart = /CASE WHEN p_ga THEN jsonb_build_object\(([^)]*)\)/.exec(row)![1];
    expect(gaPart).not.toContain('vendor_id');
    // 沒有金額權限的總務端只拿到「是否已指派廠商」的布林，不送廠商編號與名稱
    expect(row).toMatch(/CASE WHEN p_ga THEN jsonb_build_object\('has_vendor', m\.vendor_id IS NOT NULL\)/);
    expect(devCode).not.toContain('FUNCTION public.ga_wo_fee_claimed(');
    expect(devCode).toContain('DROP FUNCTION IF EXISTS public.ga_wo_fee_claimed(uuid);');
  });

  it('新表：RLS 開啟、撤銷 anon／authenticated 全部權限；四張表；事件表有只增不改觸發器；請款明細有部分唯一索引', () => {
    for (const t of ['ga_work_order_cost_heads', 'ga_work_order_fees', 'ga_work_order_cost_events', 'ga_payment_request_wo_lines']) {
      expect(devCode, t).toContain(`'${t}'`);
      expect(devCode, t).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${t}`));
    }
    expect(devCode).toContain('ENABLE ROW LEVEL SECURITY');
    expect(devCode).toMatch(/REVOKE ALL ON TABLE public\.%I FROM PUBLIC, anon, authenticated/);
    expect(devCode).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS ga_payment_request_wo_lines_active_uidx ON public\.ga_payment_request_wo_lines \(fee_id\) WHERE active/);
    expect(devCode).toMatch(/BEFORE UPDATE OR DELETE ON public\.ga_work_order_cost_events/);
    expect(devCode).toMatch(/BEFORE TRUNCATE ON public\.ga_work_order_cost_events/);
    expect(devCode).toMatch(/ga_payment_requests_source_check CHECK \(source = ANY \(ARRAY\['PURCHASE'::text, 'UTILITY'::text, 'WORK_ORDER'::text\]\)\)/);
  });

  it('內部函式全部撤銷 anon／authenticated 執行權限，只有對外 RPC 給 authenticated', () => {
    const grant = /DO \$gr\$([\s\S]*?)END \$gr\$/.exec(dev)![1];
    for (const r of RPC) expect(grant, r).toContain(`'${r}'`);
    for (const n of ['ga_wo_cost_json', 'ga_wo_cost_state', 'ga_wo_pay_light', 'ga_wo_cost_log', 'ga_wo_fee_save_core', 'ga_pay_wo_apply_fees', 'ga_wo_cost_side', 'ga_wo_claimable_rows']) expect(grant, n).toContain(`'${n}'`);
    expect(grant).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(grant).toContain('TO service_role');
    // 本檔建立的每個函式，不是在 RPC 清單就是在內部清單（沒有漏撤銷的）
    const created = new Set(functionNames(dev).filter((n) => !REPLACED.includes(n)));
    const listed = new Set([...grant.matchAll(/'(ga_[a-z0-9_]+)'/g)].map((m) => m[1]));
    for (const n of created) expect(listed.has(n), `${n} 沒有被撤銷／授權`).toBe(true);
  });

  it('被替換的 19 個函式：先備份（鍵 ga_p1f:）、整函式替換者有 md5 守衛、局部修改者找不到預期字串就中止、都帶 GAP1F 標記', () => {
    for (const n of REPLACED) expect(dev, n).toContain(`'${n}'`);
    expect([...dev.matchAll(/\('(ga_[a-z0-9_]+)', 'public\.[^']+', '([0-9a-f]{32})'\)/g)]).toHaveLength(19);
    expect(devCode).toContain("'ga_p1f:' || r.nm");
    expect(devCode).toContain('ON CONFLICT (name) DO NOTHING');
    // 19 個函式一律守衛（不再限定其中 11 個），md5 先去掉 CR 再算
    expect(devCode).toMatch(/md5\(replace\(v_def, E'\\r', ''\)\) <> r\.expected_md5/);
    expect(devCode).not.toMatch(/AND r\.nm IN \(/);
    // 局部字串替換：每一組都走「替換前後必須不同」的輔助函式，找不到預期字串就中止
    expect(devCode).toContain('CREATE OR REPLACE FUNCTION pg_temp.ga_p1f_rep(');
    expect(devCode).toMatch(/IF v = p_src THEN\s+RAISE EXCEPTION/);
    expect(devCode).not.toMatch(/v_new := replace\(/);
    for (const [n, count] of [['ga_ws_req_create', 4], ['ga_ws_req_accept', 3], ['ga_ws_wo_create_legacy', 4], ['ga_ws_asset_maintenance_history', 7], ['ga_ws_pay_request_update', 1], ['ga_ws_pay_request_action', 1], ['ga_ws_pay_request_list', 1], ['ga_pay_request_json', 1]] as const) {
      expect(devCode.split(`, '${n}');`).length - 1, `${n} 每一組替換都要走輔助函式`).toBe(count);
    }
    for (const n of ['ga_wo_row', 'ga_ws_wo_list', 'ga_ws_wo_get', 'ga_p1c_check_dimensions', 'ga_p1c_apply_dims', 'ga_pay_lines_source_guard']) {
      expect(new RegExp(`FUNCTION public\\.${n}\\([\\s\\S]*?GAP1F`).test(dev), `${n} 應帶 GAP1F 標記`).toBe(true);
    }
  });

  it('金額相關規則寫在資料庫：保固內預設 0、超報價必填原因、舊工單鎖定、同廠商才合併、送簽金額快照比對、作廢才釋放', () => {
    expect(devCode).toContain("'WARRANTY_FREE'");
    expect(devCode).toContain("'OVER_QUOTE_REASON_REQUIRED'");
    expect(devCode).toContain("'WO_LEGACY_LOCKED'");
    expect(devCode).toContain("'FEE_VENDOR_MISMATCH'");
    expect(devCode).toContain("'FEE_CHANGED'");
    expect(devCode).toContain("'FEE_CLAIMED'");
    expect(devCode).toContain("'FEE_LOCKED'");
    expect(devCode).toContain("'URGENT_REASON_REQUIRED'");
    expect(devCode).toContain("'PRIORITY_FORBIDDEN'");
    // 鎖定的狀態：待送簽、已送財會、已付款；退回補件與草稿不鎖
    expect(devCode).toMatch(/q\.status IN \('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID'\)/);
    // 只有作廢釋放（trigger 只在 VOID 把 active 改 false）
    const sync = /FUNCTION public\.ga_pay_wo_sync\(\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/.exec(dev)![1];
    expect(sync).toContain("NEW.status = 'VOID'");
    expect(sync).not.toContain('RETURNED');
    // 舊工單：套用當下已完成者鎖定、離開已完成就清除旗標
    expect(devCode).toMatch(/UPDATE public\.maintenance_requests SET cost_claim_locked = true WHERE status = 'COMPLETED'/);
    // 舊工單鎖定只在第一次套用（費用頭表尚不存在）時執行，重跑不會把新完成的工單鎖掉
    expect(devCode).toMatch(/IF to_regclass\('public\.ga_work_order_cost_heads'\) IS NULL THEN[\s\S]*?cost_claim_locked = true WHERE status = 'COMPLETED'[\s\S]*?END IF;/);
    expect(devCode.indexOf("to_regclass('public.ga_work_order_cost_heads') IS NULL")).toBeLessThan(devCode.indexOf('CREATE TABLE IF NOT EXISTS public.ga_work_order_cost_heads'));
    expect(devCode).toMatch(/IF OLD\.status = 'COMPLETED' AND NEW\.status IS DISTINCT FROM 'COMPLETED' THEN NEW\.cost_claim_locked := false/);
  });

  it('還原檔與主檔對稱：每個新函式、表、觸發器、欄位、權限都有對應的移除；先檢查有沒有工單請款單', () => {
    for (const n of functionNames(dev).filter((x) => !REPLACED.includes(x))) expect(rb, `還原檔沒有移除函式 ${n}`).toMatch(new RegExp(`DROP FUNCTION IF EXISTS public\\.${n}\\(`));
    for (const t of ['ga_work_order_cost_heads', 'ga_work_order_fees', 'ga_work_order_cost_events', 'ga_payment_request_wo_lines']) expect(rb, t).toContain(`DROP TABLE IF EXISTS public.${t}`);
    for (const tg of [...dev.matchAll(/CREATE TRIGGER (\w+)/g)].map((m) => m[1])) expect(rb, tg).toContain(`DROP TRIGGER IF EXISTS ${tg}`);
    for (const c of ['expected_done_date', 'urgent_reason', 'priority_changed_by', 'priority_changed_at', 'cost_claim_locked']) expect(rb, c).toContain(`DROP COLUMN IF EXISTS ${c}`);
    expect(rb).toContain("DELETE FROM public.permissions WHERE code IN ('general_affairs.work_order_cost.view', 'general_affairs.work_order_cost.manage')");
    expect(rb).toContain("source = 'WORK_ORDER'");
    expect(rb).toContain("name LIKE 'ga_p1f:%'");
    expect(rb).toMatch(/source = ANY \(ARRAY\['PURCHASE'::text, 'UTILITY'::text\]\)/);
  });

  it('清理函式只能清 GAP1F- 標記的資料、不授權給登入者', () => {
    const clean = read(`${CLEAN}.sql`);
    expect(clean).toContain("left(p_marker, 6) <> 'GAP1F-'");
    expect(clean).toContain('REVOKE ALL ON FUNCTION public.ga_dev_cleanup_gap1f(text) FROM PUBLIC, anon, authenticated');
    expect(clean).toContain('ENABLE TRIGGER trg_ga_work_order_fees_lock');
    expect(read(`${CLEAN}.rollback.sql`)).toContain('DROP FUNCTION IF EXISTS public.ga_dev_cleanup_gap1f');
  });

  it('verify：每列一個檢查、ok 欄、列數與文件一致（28 列檢查＋4 列資訊）', () => {
    const checks = [...verify.matchAll(/(?:^|\n)(?:SELECT|UNION ALL SELECT) '(\d+) /g)];
    expect(checks).toHaveLength(28);
    expect(verify).toContain('共 28 列檢查');
    expect(verify.match(/UNION ALL SELECT '資訊：/g)).toHaveLength(4);
    expect(read('docs/vue-workspace/parity-plan/m9-sql/README.md')).toContain('verify 共 28 列檢查＋4 列資訊');
    expect(code(verify)).not.toMatch(/^\s*(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/m);
  });
});
