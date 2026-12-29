import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PG_ADMIN, PG_CONFIRM, PG_EDIT, PG_VIEW, pharmacistGuaranteeCaps } from '../../../lib/workspace/pharmacist-guarantee/access';

// 補丁 178、179（藥師服務保證金）靜態檢查：檔案成對、正式區與 DEV 本文一致、RLS／只授權 service_role、正式區不授權任何角色、README 登記；權限判斷。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r/g, '');
const M9 = 'docs/vue-workspace/parity-plan/m9-sql/';
const DEV = 'supabase/workspace-dev/';
const P178 = M9 + '178_pharmacist_guarantee_permissions';
const P179 = M9 + '179_pharmacist_guarantee_core';
const D178 = DEV + '20261228130000_pharmacist_guarantee_permissions';
const D179 = DEV + '20261228140000_pharmacist_guarantee_core';
const CODES = [PG_VIEW, PG_EDIT, PG_CONFIRM, PG_ADMIN];
const TABLES = ['state', 'rates', 'contracts', 'runs', 'lines', 'adjustments', 'refunds', 'events'].map((t) => `pharmacist_guarantee_${t}`);
const RPCS = ['rate_save', 'rate_delete', 'contract_create', 'contract_update', 'contract_end', 'contract_reopen', 'contract_void', 'adjust_save', 'adjust_delete',
  'month_confirm', 'month_unlock', 'refund_step', 'import'].map((f) => `workspace_pg_${f}`);
const body = (sql: string) => sql.slice(sql.indexOf('\nBEGIN;'));

describe('檔案', () => {
  it('正式區 4 檔×2、DEV 遷移與 rollback、套用腳本都存在', () => {
    const files = [P178, P179].flatMap((p) => ['.sql', '.rollback.sql', '.precheck.readonly.sql', '.verify.sql'].map((s) => p + s))
      .concat([D178, D179].flatMap((p) => [p + '.sql', p + '.rollback.sql']), 'scripts/apply-workspace-pharmacist-guarantee-dev.cjs');
    for (const f of files) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
  });
  it('預檢與驗證檔唯讀且只有一個查詢', () => {
    for (const f of [P178, P179].flatMap((p) => [p + '.precheck.readonly.sql', p + '.verify.sql'])) {
      const sql = read(f).split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').replace(/'[^']*'/g, "''");
      expect(sql, f).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b(?!,)/i);
      expect(sql.split(';').filter((s) => s.trim()), f).toHaveLength(1);
    }
  });
});

describe('178 權限碼', () => {
  const prod = read(P178 + '.sql');
  const dev = read(D178 + '.sql');
  it('四個權限碼；正式區不建角色、不授權', () => {
    for (const code of CODES) for (const sql of [prod, dev]) expect(sql).toContain(`'${code}'`);
    expect(prod).not.toMatch(/INSERT INTO public\.(roles|role_permissions|user_roles)/i);
  });
  it('權限碼段落 DEV 與正式區逐字相同；DEV 只多四個測試角色', () => {
    const shared = body(prod).replace(/\nCOMMIT;\n$/, '');
    expect(body(dev).startsWith(shared)).toBe(true);
    for (const r of ['view', 'edit', 'confirm', 'admin']) expect(dev).toContain(`vue_workspace_pg_${r}`);
    expect(dev).not.toMatch(/code\s*=\s*'admin'/);
  });
});

describe('179 資料表與函式', () => {
  const prod = read(P179 + '.sql');
  it('正式區與 DEV 本文逐字相同；rollback 相同', () => {
    expect(body(prod)).toBe(body(read(D179 + '.sql')));
    expect(read(P179 + '.rollback.sql')).toBe(read(D179 + '.rollback.sql'));
  });
  it('8 張表：RLS、收回一般角色、只給 service_role、沒有 policy', () => {
    for (const t of TABLES) {
      expect(prod).toContain(`CREATE TABLE IF NOT EXISTS public.${t}`);
      expect(prod).toContain(`'${t}'`);
    }
    expect(prod).toContain('ENABLE ROW LEVEL SECURITY');
    expect(prod).toContain('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated');
    expect(prod).not.toMatch(/CREATE POLICY/i);
    expect(prod).not.toMatch(/GRANT [^;]*TO (anon|authenticated|PUBLIC)/i);
    expect(prod).not.toMatch(/REFERENCES (auth\.|public\.profiles)/i);
  });
  it('13 支寫入函式：SECURITY DEFINER、固定 search_path、先鎖版本、寫稽核、參數說明在檔頭', () => {
    const header = prod.slice(0, prod.indexOf('\nBEGIN;'));
    for (const fn of RPCS) {
      const i = prod.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(p_actor uuid, p_expected_version integer`);
      expect(i, fn).toBeGreaterThan(-1);
      const text = prod.slice(i, prod.indexOf('$function$;', i) > 0 ? prod.indexOf('$function$;', i) : prod.indexOf('end $function$;', i));
      expect(text, fn).toContain('SECURITY DEFINER');
      expect(text, fn).toContain("SET search_path TO 'public', 'pg_temp'");
      expect(text, fn).toContain('workspace_pg_lock(p_actor, p_expected_version)');
      expect(text, fn).toContain('workspace_pg_commit(');
      expect(header, fn).toContain(`${fn}(p_actor, p_expected_version`);
    }
    expect(prod).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(prod).toContain('for update');
    for (const e of ['WORKSPACE_CONFLICT', 'WORKSPACE_LOCKED', 'WORKSPACE_INVALID']) expect(prod).toContain(e);
  });
  it('種子金額表與私有儲存桶；verify 涵蓋全部表與函式', () => {
    expect(prod).toContain("DATE '2025-05-01'");
    expect(prod).toContain("'pharmacist-guarantee-files', false, 10485760");
    const v = read(P179 + '.verify.sql');
    for (const t of TABLES) expect(v).toContain(`('${t}')`);
    for (const fn of RPCS) expect(v).toContain(`('${fn}(`);
  });
  it('README 登記 178、179：DEV 已套用、未套用正式區', () => {
    const readme = read(M9 + 'README.md');
    const section = readme.slice(readme.indexOf('## 178、179'));
    expect(section.split('\n')[0]).toContain('DEV 已套用');
    expect(section.split('\n')[0]).toContain('未套用正式區');
  });
});

describe('權限判斷', () => {
  const caps = (...codes: string[]) => pharmacistGuaranteeCaps(new Set(codes));
  it('沒有碼什麼都不能；edit／confirm／admin 含 view 但互不包含', () => {
    expect(caps()).toEqual({ view: false, edit: false, confirm: false, admin: false });
    expect(caps(PG_VIEW)).toEqual({ view: true, edit: false, confirm: false, admin: false });
    expect(caps(PG_EDIT)).toEqual({ view: true, edit: true, confirm: false, admin: false });
    expect(caps(PG_CONFIRM)).toEqual({ view: true, edit: false, confirm: true, admin: false });
    expect(caps(PG_ADMIN)).toEqual({ view: true, edit: false, confirm: false, admin: true });
  });
});

describe('含個資的舊 Excel', () => {
  it('不進版控、不上傳部署', () => {
    for (const f of ['.gitignore', '.vercelignore']) expect(read(f).split('\n'), f).toContain('藥師服務年限保證金*.xlsx');
  });
});
