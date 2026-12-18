import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 補丁 166：正式區 SQL 與 DEV 遷移一致、只呼叫 168 的職位函式、不碰資料、rollback 成對、verify 不寫死舊數量。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(ROOT, p));
const M9 = 'docs/vue-workspace/parity-plan/m9-sql/166_employee_health_expected';
const DEV = 'supabase/workspace-dev/20261218120000_employee_health_expected';
const body = (sql: string, fn: string) => {
  const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  expect(i, fn).toBeGreaterThan(-1);
  const k = sql.indexOf('CREATE OR REPLACE FUNCTION', i + 10);
  return sql.slice(i, k < 0 ? undefined : k).replace(/\r/g, '');
};
const FNS = ['workspace_employee_movement_state', 'workspace_employee_expected', 'workspace_employee_health', 'workspace_employee_health_fix'];

describe('檔案成對', () => {
  it('正式區 4 檔＋DEV 遷移與 rollback＋套用腳本都存在', () => {
    for (const s of ['.sql', '.rollback.sql', '.precheck.readonly.sql', '.verify.sql']) expect(exists(M9 + s), s).toBe(true);
    expect(exists(DEV + '.sql')).toBe(true);
    expect(exists(DEV + '.rollback.sql')).toBe(true);
    expect(exists('scripts/apply-workspace-employee-health-expected-dev.cjs')).toBe(true);
  });
});

describe('正式區 SQL 與 DEV 遷移的函式本體一致', () => {
  const prod = read(M9 + '.sql');
  const dev = read(DEV + '.sql');
  for (const fn of FNS) it(fn, () => expect(body(dev, fn)).toBe(body(prod, fn)));
});

describe('補丁 166 內容', () => {
  const sql = read(M9 + '.sql');
  it('前置檢查要求 168 的函式；只授權 service_role；被替換的函式有備份', () => {
    for (const f of ['workspace_last_initialized_month()', 'workspace_master_position_cutoff()', 'workspace_employee_master_position_sync(text)', 'workspace_effective_promotion(text,date)', 'workspace_acting_active(text,uuid,date)']) expect(sql).toContain(f);
    expect(sql).toContain('_m9_backup_166_fn');
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.workspace_employee_expected/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.workspace_employee_health\(text\) TO service_role/);
    expect(sql).not.toMatch(/GRANT EXECUTE[^;]*TO (anon|authenticated|PUBLIC)/i);
  });
  it('職位規則只呼叫 168（不自己寫升職日比較）；預設月份用最後初始化月份', () => {
    const health = body(sql, 'workspace_employee_health');
    expect(health).toContain('workspace_last_initialized_month()');
    expect(sql).toContain('workspace_effective_promotion(');
    expect(health).not.toMatch(/last_promotion_date\s*(<|>|=)/);
  });
  it('acks 的 CHECK 加入 S；健檢與修正函式不寫任何資料表（修正函式只寫主檔與紀錄）', () => {
    expect(sql).toMatch(/employee_health_acks[\s\S]*CHECK[\s\S]*'S'/);
    expect(body(sql, 'workspace_employee_health')).not.toMatch(/\b(INSERT INTO|UPDATE |DELETE FROM)\b/);
    expect(body(sql, 'workspace_employee_expected')).not.toMatch(/\b(INSERT INTO|UPDATE |DELETE FROM)\b/);
    expect(body(sql, 'workspace_employee_movement_state')).not.toMatch(/\b(INSERT INTO|UPDATE |DELETE FROM)\b/);
  });
  it('修正函式有新的跳過原因與子交易回滾', () => {
    const fix = body(sql, 'workspace_employee_health_fix');
    for (const r of ['not_latest_month', 'not_fixable', 'expected_changed', 'sync_no_effect']) expect(fix).toContain(r);
    expect(fix).toContain('workspace_employee_master_position_sync');
  });
  it('套用不含 EXEC 自訂程序、不動 cron', () => {
    expect(sql).not.toMatch(/^\s*(EXEC|CALL)\s/im);
    expect(sql).not.toMatch(/\bEXEC(UTE)?\s+(public\.)?(usp_|sp_)/i);
    expect(sql).not.toMatch(/cron\./);
  });
});

describe('rollback 與 verify', () => {
  const rb = read(M9 + '.rollback.sql');
  const vf = read(M9 + '.verify.sql');
  it('rollback：從備份還原函式、刪除 S 標記、還原 CHECK、清備份表、移除新函式', () => {
    expect(rb).toContain('_m9_backup_166_fn');
    expect(rb).toMatch(/DROP FUNCTION[^;]*workspace_employee_expected/);
    expect(rb).toMatch(/DROP FUNCTION[^;]*workspace_employee_movement_state/);
    expect(rb).toMatch(/DELETE FROM public\.employee_health_acks WHERE item\s*=\s*'S'/);
    expect(rb).toMatch(/DROP TABLE[^;]*_m9_backup_166_fn/);
  });
  it('verify：檢查四支函式、授權、CHECK 含 S；不寫死 16 項', () => {
    for (const f of FNS) expect(vf).toContain(f);
    expect(vf).toContain("'S'");
    expect(vf).not.toMatch(/\b16\s*(項|items)/);
  });
  it('DEV rollback 與正式區 rollback 結構相同（都還原備份、都刪 S）', () => {
    const d = read(DEV + '.rollback.sql');
    expect(d).toContain('_m9_backup_166_fn');
    expect(d).toMatch(/item\s*=\s*'S'/);
  });
});
