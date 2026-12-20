import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { S_REASON_LABELS } from '../../../lib/workspace/employee-health';

// 補丁 171：健檢 E／F 假警報修正＋S 加 resign。正式區 SQL 與 DEV 遷移一致、md5 守衛／verify／預檢一致、rollback 成對、前端 F「去處理」導到人員異動紀錄。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r/g, '');
const exists = (p: string) => fs.existsSync(path.join(ROOT, p));
const M9 = 'docs/vue-workspace/parity-plan/m9-sql/171_employee_health_e_f';
const DEV = 'supabase/workspace-dev/20261220100000_employee_health_e_f';
const M166 = '011937e8dfa259c9025ac776fe42c21b';
const fnOf = (sql: string) => {
  const i = sql.indexOf('CREATE OR REPLACE FUNCTION public.workspace_employee_health(');
  expect(i).toBeGreaterThan(-1);
  const k = sql.indexOf('REVOKE ALL ON FUNCTION', i);
  return sql.slice(i, k).trimEnd();
};
// 函式的 prosrc = 兩個 $$ 之間的原文（PostgreSQL 保留 $$ 後的換行）
const prosrc = (fn: string) => fn.slice(fn.indexOf('AS $$') + 5, fn.lastIndexOf('$$;'));
const md5 = (s: string) => crypto.createHash('md5').update(s).digest('hex');

describe('檔案成對', () => {
  it('正式區 4 檔＋DEV 遷移與 rollback＋套用腳本都存在', () => {
    for (const s of ['.sql', '.rollback.sql', '.precheck.readonly.sql', '.verify.sql']) expect(exists(M9 + s), s).toBe(true);
    expect(exists(DEV + '.sql')).toBe(true);
    expect(exists(DEV + '.rollback.sql')).toBe(true);
    expect(exists('scripts/apply-workspace-employee-health-e-f-dev.cjs')).toBe(true);
  });
});

describe('函式本文與 md5', () => {
  const prod = read(M9 + '.sql');
  const dev = read(DEV + '.sql');
  const NEW = md5(prosrc(fnOf(prod)));
  it('正式區與 DEV 的健檢函式逐字相同', () => expect(fnOf(dev)).toBe(fnOf(prod)));
  it('守衛、verify、預檢都用同一個新 md5，且與函式本文計算結果相同（改了本文要同步改這三處）', () => {
    expect(NEW).not.toBe(M166);
    expect(prod).toContain(`'${M166}','${NEW}'`);
    expect(read(M9 + '.verify.sql')).toContain(NEW);
    expect(read(M9 + '.precheck.readonly.sql')).toContain(NEW);
  });
  it('守衛：只認 166 版或 171 版；只備份 166 版；備份表 RLS 並不開放；只授權 service_role；不動資料', () => {
    expect(prod).toContain('_m9_backup_171_fn');
    expect(prod).toMatch(/IF h_health='011937e8dfa259c9025ac776fe42c21b' THEN INSERT INTO public\._m9_backup_171_fn/);
    expect(prod).toMatch(/REVOKE ALL ON public\._m9_backup_171_fn FROM PUBLIC, anon, authenticated/);
    expect(prod).toMatch(/GRANT EXECUTE ON FUNCTION public\.workspace_employee_health\(text\) TO service_role/);
    expect(prod).not.toMatch(/GRANT EXECUTE[^;]*TO (anon|authenticated|PUBLIC)/i);
    expect(prod).not.toMatch(/^\s*(EXEC|CALL)\s/im);
    expect(fnOf(prod)).not.toMatch(/\b(INSERT INTO|UPDATE |DELETE FROM)\b/);
    expect(prod.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
  });
});

describe('E／F／S 規則內容', () => {
  const fn = fnOf(read(M9 + '.sql'));
  it('E：排除離職異動落在名單月份內或之後、主檔離職且最後異動日在名單月份內或之後', () => {
    expect(fn).toContain("h.movement_type='resignation' AND h.movement_date>=v_first");
    expect(fn).toContain("me.last_movement_date>=v_first AND (me.employment_status='resigned' OR me.last_movement_type='resignation')");
  });
  it('F：排除已確認、生效日在 D 之後的調店（異動與調店申請兩種來源）', () => {
    expect(fn).toContain("h.movement_type='store_transfer' AND h.store_id=m.store_id AND h.movement_date>v_d");
    expect(fn).toContain("t.status='confirmed' AND t.to_store_id=m.store_id AND t.effective_date>v_d");
  });
  it('S：新增 resign 原因碼（離職日在該月內且名單 monthly_status 不是 resigned）', () => {
    expect(fn).toContain("sx.status_date>=v_first AND sx.status_date<=v_last AND r.rms IS DISTINCT FROM 'resigned'");
    expect(fn).toContain("CASE WHEN y.c_resign THEN 'resign' END");
    expect(S_REASON_LABELS.resign).toBeTruthy();
  });
});

describe('rollback 與 verify', () => {
  const rb = read(M9 + '.rollback.sql');
  it('rollback：從備份還原、檢查 md5、刪備份表；DEV rollback 同結構', () => {
    for (const t of [rb, read(DEV + '.rollback.sql')]) {
      expect(t).toContain('_m9_backup_171_fn');
      expect(t).toMatch(/DROP TABLE IF EXISTS public\._m9_backup_171_fn/);
      expect(t).toContain('prosrc_md5');
    }
  });
  it('verify：檢查新 md5、其餘三支仍是 166 版、備份 md5 = 166 版、只讀', () => {
    const vf = read(M9 + '.verify.sql');
    expect(vf).toContain(M166);
    for (const h of ['2b20986b1051d819328be1927880259a', '9b1b76927b64a06fcc0078f7080b0d85', 'eca5e3e7fe6722849c420daf900a83e7']) expect(vf).toContain(h);
    expect(vf).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i);
    expect(read(M9 + '.precheck.readonly.sql')).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|EXEC)\b/i);
  });
});

describe('前端：F「去處理」導到人員異動紀錄', () => {
  const vue = read('vue-workspace/src/components/EmployeeHealth.vue');
  const handle = vue.slice(vue.indexOf('function goHandle'), vue.indexOf('// ---- 不再提醒'));
  it('F 分支開 movement-history 並說明員編，不走開編輯員工視窗', () => {
    const f = handle.slice(handle.indexOf('r.item === "F"'));
    const branch = f.slice(0, f.indexOf('return;'));
    expect(branch).toContain('work.open("movement-history")');
    expect(branch).not.toContain('emit("edit"');
    expect(branch).toContain('r.employee_code');
  });
  it('F 分支在 emit("edit") 之前（其他項目仍開編輯員工）', () => {
    expect(handle.indexOf('r.item === "F"')).toBeLessThan(handle.indexOf('emit("edit"'));
  });
});
