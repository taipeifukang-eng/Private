import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 補丁 169、170（各督導損益表）靜態檢查：檔案成對、正式區與 DEV 本文一致、RLS／REVOKE／GRANT service_role、正式區不授權任何角色、README 登記、sweeper 登記。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r/g, '');
const exists = (p: string) => fs.existsSync(path.join(ROOT, p));
const M9 = 'docs/vue-workspace/parity-plan/m9-sql/';
const DEV = 'supabase/workspace-dev/';
const P169 = M9 + '169_supervisor_pnl_permissions';
const P170 = M9 + '170_supervisor_pnl_tables';
const D169 = DEV + '20261219100000_supervisor_pnl_permissions';
const D170 = DEV + '20261219110000_supervisor_pnl_tables';
const TABLES = ['supervisor_pnl_years', 'supervisor_pnl_template', 'supervisor_pnl_store_months', 'supervisor_pnl_uploads', 'supervisor_pnl_locks', 'supervisor_pnl_store_aliases'];
const RPCS = [
  'workspace_supervisor_pnl_import_hq(uuid,integer,jsonb,jsonb)', 'workspace_supervisor_pnl_import_sup(uuid,integer,text,jsonb,jsonb)', 'workspace_supervisor_pnl_save(uuid,integer,integer,jsonb)',
  'workspace_supervisor_pnl_template(uuid,integer,integer,jsonb)', 'workspace_supervisor_pnl_lock(uuid,integer,integer,jsonb)', 'workspace_supervisor_pnl_unlock(uuid,integer,text)', 'workspace_supervisor_pnl_alias(uuid,text,uuid)',
];
/** 去掉檔頭註解（到第一個 BEGIN; 之前），只比較可執行本文。 */
const code = (sql: string) => sql.slice(sql.indexOf('BEGIN;'));

describe('檔案成對', () => {
  it('正式區 4 檔×2＋DEV 遷移與 rollback＋套用腳本都存在', () => {
    for (const p of [P169, P170]) for (const s of ['.sql', '.rollback.sql', '.precheck.readonly.sql', '.verify.sql']) expect(exists(p + s), p + s).toBe(true);
    for (const d of [D169, D170]) for (const s of ['.sql', '.rollback.sql']) expect(exists(d + s), d + s).toBe(true);
    expect(exists('scripts/apply-workspace-supervisor-pnl-dev.cjs')).toBe(true);
  });
  it('預檢與驗證檔是唯讀（只有 SELECT）', () => {
    for (const f of [P169 + '.precheck.readonly.sql', P169 + '.verify.sql', P170 + '.precheck.readonly.sql', P170 + '.verify.sql']) {
      const sql = read(f).split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').replace(/'[^']*'/g, "''");
      expect(sql, f).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b/i);
      expect(sql, f).toMatch(/\bSELECT\b/i);
    }
  });
});

describe('補丁 169 權限碼', () => {
  const prod = read(P169 + '.sql');
  const dev = read(D169 + '.sql');
  it('建立兩個權限碼', () => {
    for (const sql of [prod, dev]) {
      expect(sql).toContain("'organization.supervisor_pnl.view'");
      expect(sql).toContain("'organization.supervisor_pnl.manage'");
    }
  });
  it('正式區不授權任何角色、不建角色', () => {
    expect(prod).not.toMatch(/INSERT INTO public\.role_permissions/i);
    expect(prod).not.toMatch(/INSERT INTO public\.roles/i);
    expect(prod).not.toMatch(/user_roles/i);
  });
  it('DEV 版只授權給 DEV 測試角色，不授權 admin 或既有角色', () => {
    expect(dev).toContain('vue_workspace_sppnl_manage');
    expect(dev).toContain('vue_workspace_sppnl_view');
    expect(dev).not.toMatch(/code\s*=\s*'admin'/);
  });
  it('rollback 先刪授權再刪權限碼', () => {
    for (const f of [P169, D169]) {
      const sql = read(f + '.rollback.sql');
      expect(sql.indexOf('DELETE FROM public.role_permissions')).toBeGreaterThan(-1);
      expect(sql.indexOf('DELETE FROM public.role_permissions')).toBeLessThan(sql.lastIndexOf('DELETE FROM public.permissions'));
    }
  });
});

describe('補丁 170 資料表與函式', () => {
  const prod = read(P170 + '.sql');
  const dev = read(D170 + '.sql');
  it('正式區本文與 DEV 遷移逐字相同（檔頭註解除外）', () => {
    expect(code(prod)).toBe(code(dev));
  });
  it('6 張表都建立、RLS 開、REVOKE 一般角色、GRANT service_role；沒有任何 policy', () => {
    for (const t of TABLES) expect(prod, t).toContain(`CREATE TABLE IF NOT EXISTS public.${t}`);
    for (const t of TABLES) expect(prod, t).toContain(`'${t}'`);
    expect(prod).toContain('ENABLE ROW LEVEL SECURITY');
    expect(prod).toContain('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated');
    expect(prod).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role');
    expect(prod).not.toMatch(/CREATE POLICY/i);
  });
  it('7 支寫入函式都是 SECURITY DEFINER、固定 search_path、REVOKE 一般角色、只 GRANT service_role', () => {
    for (const sig of RPCS) expect(prod, sig).toContain(`'${sig}'`);
    for (const fn of RPCS.map((s) => s.split('(')[0])) {
      const i = prod.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
      expect(i, fn).toBeGreaterThan(-1);
      const head = prod.slice(i, i + 400);
      expect(head, fn).toContain('SECURITY DEFINER');
      expect(head, fn).toContain("SET search_path TO 'public', 'pg_temp'");
    }
    expect(prod).toContain('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated');
    expect(prod).toContain('GRANT EXECUTE ON FUNCTION public.%s TO service_role');
    expect(prod).not.toMatch(/GRANT EXECUTE[^;]*TO (anon|authenticated|PUBLIC)/i);
  });
  it('樂觀鎖與例外：三種錯誤碼、版本比對、鎖定檢查；寫入函式第一參數是 p_actor', () => {
    for (const e of ['WORKSPACE_LOCKED', 'WORKSPACE_CONFLICT', 'WORKSPACE_INVALID']) expect(prod).toContain(e);
    expect(prod).toContain('p_expected <> v_ver');
    expect(prod).toContain('for update');
    for (const fn of RPCS.map((s) => s.split('(')[0])) expect(prod, fn).toContain(`public.${fn}(p_actor uuid`);
  });
  it('集合式寫入：沒有逐列迴圈（FOR ... LOOP 只出現在權限與表迴圈的 DO 區塊）', () => {
    const fnBodies = prod.split('CREATE OR REPLACE FUNCTION').slice(1).join('');
    expect(fnBodies).not.toMatch(/\bfor\s+\w+\s+in\s+select\b/i);
    expect(fnBodies).toContain('jsonb_to_recordset');
  });
  it('千鎂別名種子：short_name 兩種寫法都試、查不到不插、有衝突不覆蓋', () => {
    expect(prod).toContain("'千鎂'");
    expect(prod).toContain("short_name IN ('芊美', '芊美店')");
    expect(prod).toMatch(/INSERT INTO public\.supervisor_pnl_store_aliases \(alias, store_id\)\s+SELECT '千鎂', s\.id FROM public\.stores s/);
    expect(prod).toContain('ON CONFLICT (alias) DO NOTHING');
  });
  it('只新增、不改既有物件；rollback 兩份相同並刪 6 張表與 9 支函式', () => {
    expect(prod).not.toMatch(/ALTER TABLE public\.(?!%I)(?!supervisor_pnl)/);
    expect(prod).not.toMatch(/DROP (TABLE|FUNCTION)/i);
    const rb = read(P170 + '.rollback.sql');
    expect(rb).toBe(read(D170 + '.rollback.sql'));
    for (const t of TABLES) expect(rb).toContain(`DROP TABLE IF EXISTS public.${t};`);
    expect((rb.match(/DROP FUNCTION IF EXISTS/g) || []).length).toBe(9);
  });
  it('verify 涵蓋全部表與函式', () => {
    const v = read(P170 + '.verify.sql');
    for (const t of TABLES) expect(v).toContain(`'${t}'`);
    for (const sig of RPCS) expect(v).toContain(sig);
  });
  it('檔頭註解寫了 7 支函式的參數格式', () => {
    for (const fn of RPCS.map((s) => s.split('(')[0])) expect(dev.split('BEGIN;')[0], fn).toContain(fn);
    expect(dev.split('BEGIN;')[0]).toContain('p_rows');
    expect(dev.split('BEGIN;')[0]).toContain('p_ops');
  });
});

describe('登記', () => {
  it('README 登記 169、170：DEV 已套用、已套用正式區', () => {
    const readme = read(M9 + 'README.md');
    const i = readme.indexOf('## 169、170：各督導損益表');
    expect(i).toBeGreaterThan(-1);
    const section = readme.slice(i);
    expect(section.split('\n')[0]).toContain('DEV 已套用');
    expect(section.split('\n')[0]).toContain('已套用正式區');
    for (const f of ['169_supervisor_pnl_permissions', '170_supervisor_pnl_tables', 'supervisor_pnl_permissions', 'supervisor_pnl_tables']) expect(section).toContain(f);
  });
  it('sweeper 登記：上傳檔名與別名標記（年度資料由測試自行依保留年份 2099 清除）', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const st = require(path.join(ROOT, 'tests/support/sweep-targets.cjs'));
    for (const table of ['supervisor_pnl_uploads', 'supervisor_pnl_store_aliases']) expect(st.MARKER_TARGETS.some((t: any) => t.table === table && String(t.pattern).startsWith('ZTT-SP'))).toBe(true);
  });
});
