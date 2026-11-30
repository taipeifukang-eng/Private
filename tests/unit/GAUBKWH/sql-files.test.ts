import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// ga-ub-autofill-kwh：SQL 檔靜態檢查。正式區草稿與 DEV 實測檔內容相同（只差註解）；四支既有函式完整新版、rollback 還原原版、新函式唯讀且不給匿名、verify 只有 SELECT。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEV = path.join(ROOT, 'supabase', 'workspace-dev', '20261130120000_ga_ub_autofill_kwh');
const PROD_DIR = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'ga-utility-journey-sql');
const PROD = path.join(PROD_DIR, '05-ga-ub-autofill-kwh');
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
const WRITE = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|DO|CALL|EXECUTE)\b/i;
const fnBody = (sql: string, name: string) => {
  const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(i, `找不到函式 ${name}`).toBeGreaterThanOrEqual(0);
  const j = sql.indexOf('$function$;', sql.indexOf('$function$', sql.indexOf('AS $function$', i) + 5));
  return sql.slice(i, j + 11);
};
const CHANGED = ['ga_ws_ub_save', 'ga_ws_ub_payees', 'ga_ws_ub_report', 'ga_ws_ub_year_matrix'];

describe('ga-ub-autofill-kwh SQL', () => {
  it('正式區 .sql 與 .rollback.sql 和 DEV 檔內容相同（只差註解）', () => {
    expect(code(read(`${PROD}.sql`))).toBe(code(read(`${DEV}.sql`)));
    expect(code(read(`${PROD}.rollback.sql`))).toBe(code(read(`${DEV}.rollback.sql`)));
  });
  it('檔案齊全，README 有 05 的白話段落，不改 supabase/migrations', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, path.join(PROD_DIR, 'README.md'), path.join(ROOT, 'scripts', 'apply-workspace-ga-ub-autofill-kwh-dev.cjs')]) expect(fs.existsSync(f), f).toBe(true);
    const readme = read(path.join(PROD_DIR, 'README.md'));
    const sec = readme.slice(readme.indexOf('## 05 水電帳單電費度數'));
    expect(sec.length).toBeGreaterThan(200);
    for (const h of ['### 先決條件', '### 套用順序', '### 撤回', '### 設計判斷']) expect(sec).toContain(h);
    expect(fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).some((f) => /autofill_kwh/.test(f))).toBe(false);
  });
  it('不新增資料表、欄位、權限碼，不授權角色', () => {
    const sql = code(read(`${DEV}.sql`));
    expect(sql).not.toMatch(/role_permissions|INSERT INTO public.permissions|CREATE TABLE|ADD COLUMN/i);
  });
  it('只改這四支既有函式加一支新函式；每支既有函式在 rollback 都有原版', () => {
    const dev = read(`${DEV}.sql`);
    const rb = read(`${DEV}.rollback.sql`);
    const created = (dev.match(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g) || []).map((x) => x.replace(/CREATE OR REPLACE FUNCTION public\.|\(/g, ''));
    expect(created.slice().sort()).toEqual([...CHANGED, 'ga_ws_ub_autofill'].sort());
    for (const n of CHANGED) expect(rb).toContain(`CREATE OR REPLACE FUNCTION public.${n}(`);
    expect(rb).toContain('DROP FUNCTION IF EXISTS public.ga_ws_ub_autofill(jsonb, uuid);');
    expect(rb).not.toContain('KWH_REQUIRED');
    expect(fnBody(rb, 'ga_ws_ub_payees')).not.toContain('tax_id');
    expect(fnBody(rb, 'ga_ws_ub_report')).not.toContain('electricity_kwh');
    expect(fnBody(rb, 'ga_ws_ub_year_matrix')).not.toContain('electricity_kwh');
  });
  it('儲存：電費度數必填；沒有鎖定豁免、也沒有 KWH_MISSING 提醒；原有規則沒被拿掉', () => {
    const save = fnBody(read(`${DEV}.sql`), 'ga_ws_ub_save');
    expect(save).toContain("v_type = 'ELECTRICITY' AND v_kwh IS NULL");
    expect(save).toContain("'KWH_REQUIRED'");
    expect(save).not.toContain('KWH_MISSING');
    expect(save).not.toContain("q.status IN ('SUBMITTED', 'PAID')");
    for (const k of ['DUPLICATE_BILL', 'PAID_CHANGE_CONFIRM_REQUIRED', 'STALE', 'IDENT_REQUIRED', 'PERIOD_REQUIRED', 'ga_ub_anomaly', 'GAUP-BEGIN', 'payee_vendor_id']) expect(save).toContain(k);
  });
  it('payees 多 tax_id 且仍只限合作中的公用事業廠商、需檢視權限', () => {
    const f = fnBody(read(`${DEV}.sql`), 'ga_ws_ub_payees');
    expect(f).toContain("'tax_id', nullif(btrim(v.tax_id), '')");
    expect(f).toContain("v.status = 'active'");
    expect(f).toContain('v_cat = ANY (v.service_category_ids)');
    expect(f).toContain('public.ga_ub_can_view(v_uid)');
    expect(f).not.toMatch(/billing_title|billing_address|payment_terms|accounting_notes/);
  });
  it('報表與年度逐月：只加總電費度數、算出電費筆數與未填筆數；原有欄位仍在', () => {
    const sql = read(`${DEV}.sql`);
    for (const n of ['ga_ws_ub_report', 'ga_ws_ub_year_matrix']) {
      const b = fnBody(sql, n);
      expect(b).toContain("sum(electricity_kwh) FILTER (WHERE expense_type = 'ELECTRICITY')");
      expect(b).toContain("count(*) FILTER (WHERE expense_type = 'ELECTRICITY' AND electricity_kwh IS NULL)");
      for (const k of ["'electricity_kwh'", "'electricity_bill_count'", "'electricity_kwh_missing'", "'bill_count'", "'INTERNET'", 'b.deleted_at IS NULL']) expect(b).toContain(k);
    }
  });
  it('自動帶入函式：唯讀、SECURITY DEFINER、固定 search_path、檢查登入與檢視權限、只看未刪除與同類型、不給匿名', () => {
    const sql = read(`${DEV}.sql`);
    const b = fnBody(sql, 'ga_ws_ub_autofill');
    expect(b).toMatch(/STABLE SECURITY DEFINER/);
    expect(b).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(b).toContain('public.ga_ub_can_view(v_uid)');
    expect(b).toContain('AUTH_REQUIRED');
    expect(b).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
    expect(b).toContain('d.deleted_at IS NULL AND d.expense_type = v_type');
    expect(b).toContain('ORDER BY d.billing_month DESC, d.created_at DESC');
    expect(b).toContain("v.status = 'active' AND v_cat IS NOT NULL AND v_cat = ANY (v.service_category_ids)");
    expect(b).toContain('LIMIT 50');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.ga_ws_ub_autofill(jsonb, uuid) FROM PUBLIC, anon;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.ga_ws_ub_autofill(jsonb, uuid) TO authenticated;');
  });
  it('verify 只有 SELECT，沒有寫入', () => {
    const sql = code(read(`${PROD}.verify.sql`));
    expect(sql).toMatch(/^SELECT/);
    expect(sql.replace(/'[^']*'/g, "''")).not.toMatch(WRITE);
  });
  it('檔案用 LF、不含 NUL', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, path.join(PROD_DIR, 'README.md')]) {
      const raw = fs.readFileSync(f, 'utf8');
      expect(raw.includes('\r'), f).toBe(false);
      expect(raw.includes('\u0000'), f).toBe(false);
    }
  });
});
