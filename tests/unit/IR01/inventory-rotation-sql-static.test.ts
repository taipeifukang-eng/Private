import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 補丁 176、177（盤點輪盤 1A）靜態檢查：檔案成對、正式區與 DEV 本文一致、RLS／REVOKE／GRANT service_role、正式區不授權任何角色、README 與 sweeper 登記。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r/g, '');
const exists = (p: string) => fs.existsSync(path.join(ROOT, p));
const M9 = 'docs/vue-workspace/parity-plan/m9-sql/';
const DEV = 'supabase/workspace-dev/';
const P176 = M9 + '176_inventory_rotation_permissions';
const P177 = M9 + '177_inventory_rotation_core';
const D176 = DEV + '20261228100000_inventory_rotation_permissions';
const D177 = DEV + '20261228110000_inventory_rotation_core';
const CODES = ['inventory.rotation.plan', 'inventory.rotation.kpi_own', 'inventory.rotation.kpi_manage'];
const TABLES = ['members', 'store_assignments', 'targets', 'support_days', 'sessions', 'day_notes', 'events'].map((t) => `inventory_rotation_${t}`);
const RPCS = ['member_save', 'assign_stores', 'target_save', 'support_save', 'support_decide', 'session_create', 'session_change', 'day_note_save'].map((f) => `workspace_inv_rotation_${f}`);
const HELPERS = ['has', 'can', 'today', 'event', 'need_self', 'check_assignment', 'check_support'].map((f) => `workspace_inv_rotation_${f}`);
const code = (sql: string) => sql.slice(sql.indexOf('BEGIN;'));
const noComments = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

describe('檔案成對', () => {
  it('正式區 4 檔×2、DEV 遷移與 rollback、套用腳本都存在', () => {
    for (const p of [P176, P177]) for (const s of ['.sql', '.rollback.sql', '.precheck.readonly.sql', '.verify.sql']) expect(exists(p + s), p + s).toBe(true);
    for (const d of [D176, D177]) for (const s of ['.sql', '.rollback.sql']) expect(exists(d + s), d + s).toBe(true);
    expect(exists('scripts/apply-workspace-inventory-rotation-dev.cjs')).toBe(true);
  });
  it('預檢與驗證檔是唯讀（只有 SELECT）', () => {
    for (const f of [P176, P177].flatMap((p) => [p + '.precheck.readonly.sql', p + '.verify.sql'])) {
      const sql = noComments(read(f)).replace(/'[^']*'/g, "''");
      expect(sql, f).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b/i);
      expect(sql, f).toMatch(/\bSELECT\b/i);
    }
  });
  it('套用腳本只連 DEV', () => {
    const s = read('scripts/apply-workspace-inventory-rotation-dev.cjs');
    expect(s).toContain('env-guard.cjs');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('project-ref');
  });
});

describe('補丁 176 權限碼', () => {
  const prod = read(P176 + '.sql');
  const dev = read(D176 + '.sql');
  it('三個權限碼；權限碼段落正式區與 DEV 逐字相同', () => {
    const block = (s: string) => s.slice(s.indexOf('INSERT INTO public.permissions'), s.indexOf('description = EXCLUDED.description;'));
    for (const c of CODES) expect(block(prod)).toContain(`'${c}'`);
    expect(block(prod)).toBe(block(dev));
  });
  it('正式區不授權任何角色、不建角色', () => {
    expect(prod).not.toMatch(/INSERT INTO public\.role(s|_permissions)\b/i);
    expect(prod).not.toMatch(/user_roles/i);
  });
  it('DEV 版只授權給兩個測試角色', () => {
    expect(dev).toContain('vue_workspace_invrot_member');
    expect(dev).toContain('vue_workspace_invrot_manager');
    expect(dev).not.toMatch(/code\s*=\s*'admin'/);
  });
  it('rollback 兩份都先刪授權再刪權限碼', () => {
    for (const f of [P176, D176]) {
      const sql = read(f + '.rollback.sql');
      expect(sql.indexOf('DELETE FROM public.role_permissions')).toBeGreaterThan(-1);
      expect(sql.indexOf('DELETE FROM public.role_permissions')).toBeLessThan(sql.lastIndexOf('DELETE FROM public.permissions'));
    }
  });
});

describe('補丁 177 資料表與函式', () => {
  const prod = read(P177 + '.sql');
  const dev = read(D177 + '.sql');
  it('正式區本文與 DEV 遷移逐字相同（檔頭註解除外）', () => {
    expect(code(prod)).toBe(code(dev));
  });
  it('7 張表：建立、RLS 開、REVOKE 一般角色、GRANT service_role、沒有 policy', () => {
    for (const t of TABLES) {
      expect(prod, t).toContain(`CREATE TABLE IF NOT EXISTS public.${t}`);
      expect(prod, t).toContain(`'${t}'`);
    }
    expect(prod).toContain('ENABLE ROW LEVEL SECURITY');
    expect(prod).toContain('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated');
    expect(prod).toContain('GRANT ALL ON public.%I TO service_role');
    expect(prod).not.toMatch(/CREATE POLICY/i);
  });
  it('函式固定 search_path；寫入函式 SECURITY DEFINER 且第一參數 p_actor；只 GRANT service_role', () => {
    for (const fn of [...RPCS, ...HELPERS]) {
      const i = prod.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
      expect(i, fn).toBeGreaterThan(-1);
      expect(prod.slice(i, i + 500), fn).toContain("SET search_path TO 'public', 'pg_temp'");
    }
    for (const fn of RPCS) {
      const i = prod.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(p_actor uuid`);
      expect(i, fn).toBeGreaterThan(-1);
      expect(prod.slice(i, i + 500), fn).toContain('SECURITY DEFINER');
    }
    expect(prod).toContain("EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated'");
    expect(prod).not.toMatch(/GRANT (EXECUTE|ALL)[^;]*TO (anon|authenticated|PUBLIC)/i);
  });
  it('每支寫入函式都寫 events；錯誤碼齊全', () => {
    for (const fn of RPCS) {
      const i = prod.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
      expect(prod.slice(i, prod.indexOf('$function$;', i)), fn).toContain('workspace_inv_rotation_event(');
    }
    for (const e of ['forbidden|', 'not_found|', 'version_conflict|', 'duplicate|', 'invalid|']) expect(prod).toContain(`'${e}`);
  });
  it('唯一限制與並行保護', () => {
    expect(prod).toMatch(/sessions_store_day_uq[^;]+\(store_id, plan_date\) WHERE status IN \('planned', 'counted'\)/);
    expect(prod).toMatch(/sessions_order_uq[^;]+\(store_id, order_no\) WHERE order_no IS NOT NULL AND status <> 'cancelled'/);
    expect((prod.match(/pg_advisory_xact_lock/g) || []).length).toBeGreaterThanOrEqual(3);
    expect(prod).toContain("DATE '2027-01-01'");
    expect(prod).toContain("AT TIME ZONE 'Asia/Taipei'");
  });
  it('不改既有物件；rollback 兩份相同並刪 7 張表與全部函式', () => {
    expect(prod).not.toMatch(/ALTER TABLE public\.(?!%I)(?!inventory_rotation)/);
    expect(prod).not.toMatch(/DROP (TABLE|FUNCTION)/i);
    const rb = read(P177 + '.rollback.sql');
    expect(rb).toBe(read(D177 + '.rollback.sql'));
    for (const t of TABLES) expect(rb).toContain(`DROP TABLE IF EXISTS public.${t};`);
    for (const fn of [...RPCS, ...HELPERS]) expect(rb, fn).toContain(`DROP FUNCTION IF EXISTS public.${fn}(`);
    expect((rb.match(/DROP FUNCTION IF EXISTS/g) || []).length).toBe(15);
    expect(rb).not.toMatch(/CASCADE/);
  });
  it('verify 涵蓋全部表與函式', () => {
    const v = read(P177 + '.verify.sql');
    for (const t of TABLES) expect(v).toContain(`'${t}'`);
    for (const fn of [...RPCS, ...HELPERS]) expect(v, fn).toContain(`'${fn}(`);
  });
  it('檔頭註解寫了 8 支寫入函式的參數格式', () => {
    for (const fn of RPCS) expect(dev.split('BEGIN;')[0], fn).toContain(fn);
  });
});

describe('登記', () => {
  it('README 登記 176、177：DEV 已套用、未套用正式區', () => {
    const readme = read(M9 + 'README.md');
    const i = readme.indexOf('## 176、177：盤點輪盤');
    expect(i).toBeGreaterThan(-1);
    const section = readme.slice(i);
    expect(section.split('\n')[0]).toContain('DEV 已套用');
    expect(section.split('\n')[0]).toContain('未套用正式區');
    for (const f of ['176_inventory_rotation_permissions', '177_inventory_rotation_core']) expect(section).toContain(f);
  });
  it('sweeper 登記測試標記', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const st = require(path.join(ROOT, 'tests/support/sweep-targets.cjs'));
    for (const t of ['sessions', 'support_days', 'day_notes']) expect(st.MARKER_TARGETS.some((x: any) => x.table === `inventory_rotation_${t}` && x.pattern === 'ZTT-IR%'), t).toBe(true);
  });
});
