import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 第一期 C 組 SQL 檔檢查：DEV 遷移、還原檔、正式區補丁 121 三件組與 README、precheck 版本清單、apply 腳本；
// 重點：被替換函式帶 md5 守衛與 GAP1C 標記、六狀態轉換表、轉換順序（先換觸發器與函式、再放寬、轉換、收緊）、額度函式不動、檔案 LF。
const ROOT = path.resolve(__dirname, '../../..');
const DEV = path.join(ROOT, 'supabase/workspace-dev/20261208120000_ga_p1c_payment_six_status');
const DEV_CLEAN = path.join(ROOT, 'supabase/workspace-dev/20261208120500_ga_p1c_dev_cleanup');
const PROD_DIR = path.join(ROOT, 'docs/vue-workspace/parity-plan/m9-sql');
const PROD = path.join(PROD_DIR, '121_ga_p1c_payment_six_status');
const read = (f: string) => fs.readFileSync(f, 'utf8');

describe('GAP1C SQL 檔', () => {
  const dev = read(`${DEV}.sql`);
  const prod = read(`${PROD}.sql`);
  it('檔案齊全：DEV 遷移與還原、正式區補丁三件組、apply 腳本、DEV 專用清除函式', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, `${DEV_CLEAN}.sql`, `${DEV_CLEAN}.rollback.sql`, path.join(ROOT, 'scripts/apply-workspace-ga-p1c-payment-six-status-dev.cjs')]) {
      expect(fs.existsSync(f), f).toBe(true);
    }
  });
  it('檔案保持 LF、沒有 NUL', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, `${DEV_CLEAN}.sql`]) {
      const raw = read(f);
      expect(raw.includes('\r'), f).toBe(false);
      expect(raw.includes('\0'), f).toBe(false);
    }
  });
  it('正式區補丁與 DEV 遷移的 SQL 本體相同（只有檔頭說明不同）', () => {
    const body = (s: string) => s.slice(s.indexOf('BEGIN;'));
    expect(body(prod)).toBe(body(dev));
  });
  it('交易包起來、鎖逾時、前置守衛', () => {
    expect(dev).toContain('BEGIN;');
    expect(dev.trim().endsWith('COMMIT;')).toBe(true);
    expect(dev).toContain("SET LOCAL lock_timeout = '10s'");
    expect(dev).toContain('Missing prerequisite');
  });
  it('md5 守衛：被替換的函式必須是前一版或本版（含 GAP1C 標記）；40 個函式都在清單內', () => {
    expect(dev).toContain("position('GAP1C' IN v_src) = 0");
    const guardRows = dev.match(/\('[a-z_0-9]+\([^)]*\)', '[0-9a-f]{32}'\)/g) ?? [];
    expect(new Set(guardRows).size).toBe(40);
    for (const name of ['ga_ws_pay_request_action', 'ga_pay_request_guard', 'ga_pay_ub_sync', 'ga_pay_ub_bill_lock_check', 'ga_pay_request_lines_guard', 'ga_pay_apply_lines', 'ga_pay_ub_apply_bills',
      'ga_ws_pay_request_list', 'ga_apply_due_payment_requests', 'ga_ib1_prepay_sync', 'ga_ws_home_summary', 'ga_hm_counts']) {
      expect(guardRows.some((r) => r.startsWith(`('${name}(`)), name).toBe(true);
    }
    // 額度與有效請款累計函式不修改
    expect(guardRows.some((r) => r.includes('ga_pay_po_claimed'))).toBe(false);
    expect(dev).not.toContain('CREATE OR REPLACE FUNCTION public.ga_pay_po_claimed');
    expect(dev).not.toContain('CREATE OR REPLACE FUNCTION public.ga_pay_po_received');
  });
  it('前一版函式與觸發器備份在 ga_m7m8_function_backups（鍵 ga_p1c:）', () => {
    expect(dev).toContain("'ga_p1c:' || t.sig");
    expect(dev).toContain("'ga_p1c:trigger:' || tg.tgname");
    expect(dev).toContain('ON CONFLICT (name) DO NOTHING');
  });
  it('轉換順序：先放寬（刪舊檢查）→ 替換函式與觸發器 → 轉換 → 收緊（加新檢查）', () => {
    const iDrop = dev.indexOf('DROP CONSTRAINT IF EXISTS ga_payment_requests_status_check');
    const iFn = dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_pay_request_guard()');
    const iTrg = dev.indexOf('CREATE TRIGGER trg_ga_pay_ub_submit_check');
    const iConv = dev.indexOf("UPDATE public.ga_payment_requests SET status = 'PENDING_SIGN', pending_sign_at = COALESCE(submitted_at, created_at) WHERE status = 'SUBMITTED'");
    const iAdd = dev.indexOf('ADD CONSTRAINT ga_payment_requests_status_check');
    expect(iDrop).toBeGreaterThan(0);
    expect(iFn).toBeGreaterThan(iDrop);
    expect(iTrg).toBeGreaterThan(iFn);
    expect(iConv).toBeGreaterThan(iTrg);
    expect(iAdd).toBeGreaterThan(iConv);
    expect(dev).toContain("set_config('ga.pr_status_migrate', 'on', true)");
    expect(dev).toContain('DISABLE TRIGGER USER');
    expect(dev).toContain('ENABLE TRIGGER USER');
  });
  it('轉換前後筆數、金額、已標已繳帳單數相等才放行', () => {
    expect(dev).toContain('(a_cnt, a_sum, a_paid) IS DISTINCT FROM (v_cnt, v_sum, v_paid)');
    expect(dev).toContain('paid_by_pr_id IS NOT NULL');
  });
  it('六狀態檢查與事件類型檢查', () => {
    expect(dev).toContain("CHECK (status = ANY (ARRAY['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID']))");
    expect(dev).toContain("'send_finance'");
    expect(dev).toContain("'resubmit'");
    expect(dev).toContain("'set_dimensions'");
  });
  it('守衛函式的轉換表（不可跳步）', () => {
    const g = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_pay_request_guard()'), dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_pay_request_lines_guard()'));
    for (const pair of ["('DRAFT', 'PENDING_SIGN')", "('DRAFT', 'VOID')", "('PENDING_SIGN', 'SENT_TO_FINANCE')", "('PENDING_SIGN', 'RETURNED')", "('PENDING_SIGN', 'VOID')",
      "('SENT_TO_FINANCE', 'PAID')", "('SENT_TO_FINANCE', 'RETURNED')", "('SENT_TO_FINANCE', 'VOID')", "('RETURNED', 'PENDING_SIGN')", "('RETURNED', 'VOID')", "('PAID', 'VOID')"]) {
      expect(g, pair).toContain(pair);
    }
    // 不能有的跳步
    for (const pair of ["('DRAFT', 'SENT_TO_FINANCE')", "('DRAFT', 'PAID')", "('PENDING_SIGN', 'PAID')", "('RETURNED', 'SENT_TO_FINANCE')", "('RETURNED', 'PAID')", "('PAID', 'RETURNED')"]) expect(g, pair).not.toContain(`${pair},`);
    expect(g).toContain('ga_p1c_check_dimensions');
  });
  it('水電帳單同步：進入待送簽才標已繳；退回補件與作廢只回復 paid_by_pr_id 是這張請款單的；觸發器 WHEN 條件改新狀態', () => {
    const s = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_pay_ub_sync()'), dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_pay_request_action'));
    expect(s).toContain("OLD.status IN ('DRAFT', 'RETURNED') AND NEW.status = 'PENDING_SIGN'");
    expect(s).toContain("NEW.status IN ('RETURNED', 'VOID')");
    expect(s).toContain('b.paid_by_pr_id = NEW.id');
    expect(s).toContain("WHERE id = ANY (v_ids) AND paid_by_pr_id = NEW.id");
    expect(s).toContain("current_setting('ga.pr_status_migrate', true)");
    expect(dev).toContain("WHEN (old.status IN ('DRAFT', 'RETURNED') AND new.status = 'PENDING_SIGN' AND new.source = 'UTILITY')");
  });
  it('帳單鎖定狀態改為待送簽、已送財會、已付款；沒有殘留舊的 SUBMITTED 字面值（轉換語句與備註除外）', () => {
    expect(dev).toContain("q.status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID')");
    const withoutAllowed = dev.split('\n').filter((l) => !/^--|WHERE status = 'SUBMITTED'|status = 'SUBMITTED'\)|IF EXISTS \(SELECT 1 FROM public.ga_payment_requests WHERE status = 'SUBMITTED'|ELSE|NOT IN \('DRAFT', 'SUBMITTED'|pg_get_constraintdef|LIKE '%''SUBMITTED''%'/.test(l.trim())).join('\n');
    const left = withoutAllowed.match(/.*'SUBMITTED'.*/g) ?? [];
    expect(left.filter((l) => !/status = 'SUBMITTED'|'SUBMITTED',|, 'SUBMITTED'/.test(l)), left.join('\n')).toEqual([]);
  });
  it('動作函式：9 種動作、BAD_TRANSITION 附目前狀態與可做動作、退回補件原因必填、補完送回重跑送出前檢查', () => {
    const a = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_pay_request_action'));
    for (const m of ["'submit', 'send_finance', 'return', 'resubmit', 'mark_paid', 'void', 'note', 'refresh_bank', 'set_dimensions'", 'BAD_TRANSITION', 'RETURN_REASON_REQUIRED', 'allowed_actions',
      'ga_pay_check_live', 'ga_p1c_check_dimensions', 'ga_p1c_snapshot_labels', 'ga_p1c_apply_dims(q.id, p -> \'lines\', true)', "status = 'SENT_TO_FINANCE', sent_finance_at", "status = 'RETURNED', returned_at"]) {
      expect(a, m).toContain(m);
    }
    // 冪等鍵、樂觀鎖、權限等既有守衛保留
    for (const m of ['IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_CONFLICT', 'EXPECTED_REQUIRED', "'STALE'", 'ga_pay_can_manage']) expect(a, m).toContain(m);
  });
  it('自動付款只處理已送財會；取消自動付款改回已送財會', () => {
    expect(dev).toContain("WHERE status = 'SENT_TO_FINANCE' AND NOT auto_pay_off");
    expect(dev).toContain("SET status = 'SENT_TO_FINANCE', pay_method");
  });
  it('費用類別表與 RPC：9 筆系統預設、RLS、只走 RPC、系統預設不可刪、已使用不可刪', () => {
    for (const c of ["('RENT', '房租', 1, true)", "('WATER', '水費', 2, true)", "('ELECTRIC', '電費', 3, true)", "('GAS', '瓦斯', 4, true)", "('TELECOM', '電話網路', 5, true)", "('EQUIPMENT', '設備採購', 6, true)", "('REPAIR', '維修', 7, true)", "('SUPPLIES', '耗材', 8, true)", "('OTHER', '其他', 9, true)"]) expect(dev, c).toContain(c);
    expect(dev).toContain('ALTER TABLE public.ga_expense_categories ENABLE ROW LEVEL SECURITY');
    expect(dev).toContain('REVOKE ALL ON public.ga_expense_categories FROM PUBLIC, anon, authenticated');
    for (const e of ['CATEGORY_SYSTEM', 'CATEGORY_IN_USE', 'DUPLICATE_NAME', 'DIMENSION_REQUIRED', 'DIMENSION_LOCKED']) expect(dev, e).toContain(e);
    for (const fnName of ['ga_ws_pay_usage_units', 'ga_ws_expense_category_list', 'ga_ws_expense_category_save', 'ga_ws_expense_category_set_active', 'ga_ws_expense_category_delete']) expect(dev, fnName).toContain(`FUNCTION public.${fnName}(`);
    // 兩張明細表都加欄位、保留 print_units 不動
    expect(dev).toContain('ALTER TABLE public.ga_payment_request_lines ADD COLUMN IF NOT EXISTS usage_unit_type text');
    expect(dev).toContain('ALTER TABLE public.ga_payment_request_bill_lines ADD COLUMN IF NOT EXISTS usage_unit_type text');
    expect(dev.split(/\n/).filter((l) => !l.startsWith('--') && l.includes('print_units'))).toEqual([]);
  });
  it('不新增權限碼、不授權給任何角色', () => {
    expect(dev).not.toMatch(/INSERT INTO public\.(permissions|role_permissions)/);
  });
  it('還原檔：狀態轉回舊四種、依備份還原函式與觸發器、移除新物件', () => {
    const r = read(`${DEV}.rollback.sql`);
    expect(r).toContain("SET status = 'SUBMITTED'");
    expect(r).toContain("WHERE status IN ('PENDING_SIGN', 'SENT_TO_FINANCE')");
    expect(r).toContain("SET status = 'DRAFT'");
    expect(r).toContain("name LIKE 'ga_p1c:%'");
    expect(r).toContain('DROP TABLE IF EXISTS public.ga_expense_categories');
    expect(r).toContain('DROP FUNCTION IF EXISTS public.ga_ws_expense_category_save(jsonb)');
    expect(r).toContain("CHECK (status = ANY (ARRAY['DRAFT', 'SUBMITTED', 'PAID', 'VOID']))");
    expect(r.trim().endsWith('COMMIT;')).toBe(true);
    expect(read(`${PROD}.rollback.sql`).slice(read(`${PROD}.rollback.sql`).indexOf('BEGIN;'))).toBe(r.slice(r.indexOf('BEGIN;')));
  });
  it('每個新建的函式都在還原檔被刪除（對稱）', () => {
    const r = read(`${DEV}.rollback.sql`);
    const created = [...dev.matchAll(/CREATE OR REPLACE FUNCTION public\.(ga_p1c_\w+|ga_ws_expense_category_\w+|ga_ws_pay_usage_units)\(/g)].map((m) => m[1]);
    expect(created.length).toBeGreaterThanOrEqual(17);
    for (const n of new Set(created)) expect(r, n).toContain(`DROP FUNCTION IF EXISTS public.${n}(`);
  });
  it('verify 檔每列一個檢查，列數與檔頭一致；README 與 precheck 版本清單已更新', () => {
    const v = read(`${PROD}.verify.sql`);
    const m = v.match(/共 (\d+) 列檢查/);
    expect(m).toBeTruthy();
    const checks = (v.match(/^(SELECT|UNION ALL SELECT) '/gm) ?? []).filter((l) => true).length;
    const info = (v.match(/'【資訊】/g) ?? []).length;
    expect(checks - info).toBe(Number(m![1]));
    expect(read(path.join(PROD_DIR, 'README.md'))).toContain('## 第一期第一批 121（C 組');
    const pre = read(path.join(PROD_DIR, '99-106_precheck.readonly.sql'));
    expect(pre).toContain('==== 121（第一期 C 組');
    expect(pre).toContain("'121 ga_ws_pay_request_action'");
  });
  it('DEV 專用清除函式只清 GAP1C- 標記、不進正式區', () => {
    const c = read(`${DEV_CLEAN}.sql`);
    expect(c).toContain("left(p_marker, 6) <> 'GAP1C-'");
    expect(c).toContain('GRANT EXECUTE ON FUNCTION public.ga_dev_cleanup_gap1c(text) TO service_role');
    expect(prod).not.toContain('ga_dev_cleanup_gap1c');
  });
});

describe('殘留 SUBMITTED 檢查（程式碼收斂）', () => {
  // 第一期規格 1.2：C 組以外的程式碼不得寫請款狀態字串字面值；請款相關程式只准在 legacyStatus（舊→新對應）出現 SUBMITTED。
  const dirs = [path.join(ROOT, 'lib/workspace/general-affairs'), path.join(ROOT, 'vue-workspace/src')];
  const skip = /scrap|stocktake|Stocktake|Scrap|handover|custody|Custody|Handover|request-rules|requests\.ts|equipment-scrap/;
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' || e.name === 'dist' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  it('請款相關程式沒有 SUBMITTED 字面值（只有舊→新對應函式）', () => {
    const hits: string[] = [];
    for (const d of dirs) for (const f of walk(d)) {
      if (!/\.(ts|vue)$/.test(f) || skip.test(path.basename(f))) continue;
      const lines = read(f).split(/\r?\n/);
      lines.forEach((l, i) => { if (/['"]SUBMITTED['"]/.test(l)) hits.push(`${path.relative(ROOT, f)}:${i + 1}:${l.trim().slice(0, 80)}`); });
    }
    expect(hits.filter((h) => !h.includes('payment-request-rules.ts') ), hits.join('\n')).toEqual([]);
  });
});
