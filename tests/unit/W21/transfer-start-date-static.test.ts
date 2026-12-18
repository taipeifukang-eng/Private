import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// W21 靜態檢查（補丁 167：調店帶到職日等欄位）：不連資料庫，只檢查 SQL 檔內容、DEV 遷移與正式區檔案一致、md5 與檔頭／verify 標示相符。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const M9 = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'm9-sql');
const read = (p: string) => fs.readFileSync(p, 'utf8').replace(/\r/g, '');
const prod = (name: string) => read(path.join(M9, name));
const dev = (name: string) => read(path.join(ROOT, 'supabase', 'workspace-dev', name));

const MAIN = prod('167_transfer_start_date_backfill.sql');
const DEV_MIG = dev('20261218100000_transfer_start_date.sql');
const DEV_RB = dev('20261218100000_transfer_start_date.rollback.sql');
const DATA = prod('167b_transfer_start_date_backfill_data.sql');
const DATA_RB = prod('167b_transfer_start_date_backfill_data.rollback.sql');
const DATA_VERIFY = prod('167b_transfer_start_date_backfill_data.verify.sql');
const RB = prod('167_transfer_start_date_backfill.rollback.sql');
const VERIFY = prod('167_transfer_start_date_backfill.verify.sql');
const PRE = prod('167_transfer_start_date_backfill.precheck.readonly.sql');

/** 取出 CREATE OR REPLACE FUNCTION name(...) ... $function$ 本文（含）到下一個 $function$（含），回傳整段與本文。 */
function fnBlock(sql: string, name: string): { whole: string; body: string } {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  if (start < 0) throw new Error(`找不到函式 ${name}`);
  const open = sql.indexOf('$function$', start);
  const close = sql.indexOf('$function$', open + 10);
  return { whole: sql.slice(start, close + '$function$'.length), body: sql.slice(open + '$function$'.length, close) };
}
const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const OLD_AUTO = '39c44835e54fb9a33ac9db58602906b9';
const OLD_CONF = '126542bf046e14d68471f43eacaeaa54';
const WRITE_WORDS = /\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|TRUNCATE|CREATE\s+(TABLE|OR\s+REPLACE|INDEX)|ALTER\s+|DROP\s+|GRANT\s|REVOKE\s)/i;

describe('167：正式區函式檔', () => {
  const auto = fnBlock(MAIN, 'auto_handle_employee_movement');
  const conf = fnBlock(MAIN, 'workspace_transfer_confirm');

  it('檔頭、守衛與 verify 的 md5 標示與函式本文實際 md5 相符', () => {
    expect(MAIN).toContain(md5(auto.body));
    expect(MAIN).toContain(md5(conf.body));
    expect(VERIFY).toContain(md5(auto.body));
    expect(VERIFY).toContain(md5(conf.body));
    expect(RB).toContain(md5(auto.body));
    expect(RB).toContain(md5(conf.body));
    // 舊版（2026-12-18 正式區現行）的 md5 同時出現在守衛、還原與備份檢查
    for (const f of [MAIN, RB, VERIFY, PRE]) {
      expect(f).toContain(OLD_AUTO);
      expect(f).toContain(OLD_CONF);
    }
  });

  it('store_transfer 分支：新列帶 start_date／birthday／user_id／newbie_level／last_promotion_date；已有列只補空值', () => {
    const b = auto.body;
    const transfer = b.slice(b.indexOf("WHEN 'store_transfer' THEN"), b.indexOf("WHEN 'leave_without_pay' THEN"));
    expect(transfer).toContain('start_date, birthday, user_id, newbie_level, last_promotion_date');
    expect(transfer).toContain('v_sd, v_bd, v_uid, v_nl, v_lp');
    for (const col of ['start_date', 'birthday', 'user_id', 'newbie_level', 'last_promotion_date']) {
      expect(transfer).toContain(`${col} = COALESCE(${col}, `);
    }
    // 到職日：非空最小值，其次入職異動最早日
    expect(transfer).toContain('min(start_date)');
    expect(transfer).toMatch(/movement_type = 'onboarding'[\s\S]*store_id IS NOT NULL/);
    // user_id 不可重複給兩個員編的在職列
    expect(transfer).toMatch(/o\.user_id = u\.user_id AND o\.is_active = true AND o\.employee_code <> NEW\.employee_code/);
  });

  it('onboarding 分支（U1）：已存在列只補空值、不再寫死「新人／full_time／異動日」；FKPT 新建為兼職', () => {
    const b = auto.body;
    const onb = b.slice(b.indexOf("WHEN 'onboarding' THEN"), b.indexOf("WHEN 'promotion' THEN"));
    expect(onb).toContain('start_date = COALESCE(start_date, NEW.movement_date)');
    expect(onb).toContain("employment_type = COALESCE(employment_type, 'full_time')");
    expect(onb).not.toMatch(/position = '新人'/);
    expect(onb).not.toMatch(/start_date = NEW\.movement_date/);
    expect(onb).toContain("NEW.employee_code LIKE 'FKPT%'");
    expect(onb).toContain("'part_time'");
  });

  it('其他分支原樣保留：留停到離職與預設分支的本文與正式區 2026-12-18 現行版逐字相同（md5 比對；升職分支由補丁 168 改，不在此鎖定）', () => {
    const body = auto.body;
    const tail = body.slice(body.indexOf("WHEN 'leave_without_pay' THEN"));
    expect(body).toContain("WHEN 'promotion' THEN");
    expect(md5(tail)).toBe('a56f9b9b315b0d24e5da386bc44c343d');
  });

  it('workspace_transfer_confirm：寫完異動後重新查新店列，已有只補空欄位，沒有才 INSERT；新店原本有列時不洗掉既有值', () => {
    const b = conf.body;
    expect(b).toContain('target2 store_employees%rowtype');
    const insertHist = b.indexOf('INSERT INTO employee_movement_history');
    const requery = b.indexOf('SELECT * INTO target2 FROM store_employees');
    expect(insertHist).toBeGreaterThan(0);
    expect(requery).toBeGreaterThan(insertHist);
    expect(b).toContain('start_date=coalesce(start_date,v_sd)');
    expect(b).toContain('birthday=coalesce(birthday,source.birthday)');
    expect(b).toContain('user_id=coalesce(user_id,source.user_id)');
    expect(b).toContain('newbie_level=coalesce(newbie_level,source.newbie_level)');
    expect(b).toContain('last_promotion_date=coalesce(last_promotion_date,source.last_promotion_date)');
    expect(b).toContain('birthday=coalesce(source.birthday,target.birthday)');
    // 其餘流程（權限、鎖表、版本檢查）沒有被動到
    expect(b).toContain("p.code='employee.store_transfer.confirm'");
    expect(b).toContain('LOCK TABLE store_employees,employee_movement_history,monthly_staff_status,store_transfer_requests IN SHARE ROW EXCLUSIVE MODE');
    expect(b).toContain('WORKSPACE_STALE');
  });

  it('守衛、備份表與 RLS', () => {
    expect(MAIN).toContain('_m9_backup_167_fn');
    expect(MAIN).toContain('ENABLE ROW LEVEL SECURITY');
    expect(MAIN).toMatch(/REVOKE ALL ON public\._m9_backup_167_fn FROM PUBLIC, anon, authenticated/);
    expect(MAIN).toContain('前置檢查失敗');
    expect(MAIN).toContain('BEGIN;');
    expect(MAIN.trimEnd().endsWith('COMMIT;')).toBe(true);
    // 本補丁不處理觸發器
    expect(MAIN).not.toMatch(/(CREATE|DROP)\s+TRIGGER/i);
  });

  it('precheck 與 verify 只有 SELECT（沒有寫入或 DDL）', () => {
    for (const f of [PRE, VERIFY, DATA_VERIFY]) {
      const noComments = f.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
      expect(noComments).not.toMatch(WRITE_WORDS);
    }
  });

  it('rollback 取自備份表並檢查還原後 md5', () => {
    expect(RB).toContain('_m9_backup_167_fn');
    expect(RB).toContain('EXECUTE d;');
    expect(RB).toContain('還原後 md5 不是舊版');
  });
});

describe('167：DEV 遷移與正式區檔案一致', () => {
  it('auto_handle_employee_movement 整支與正式區 167 逐字相同', () => {
    expect(fnBlock(DEV_MIG, 'auto_handle_employee_movement').whole).toBe(fnBlock(MAIN, 'auto_handle_employee_movement').whole);
  });
  it('workspace_transfer_confirm 除權限檢查區塊外與正式區 167 逐字相同（DEV 權限語意不同）', () => {
    const p = fnBlock(MAIN, 'workspace_transfer_confirm').body;
    const d = fnBlock(DEV_MIG, 'workspace_transfer_confirm').body;
    const afterPerm = (s: string) => s.slice(s.indexOf(' -- Same ordering as employee and promotion transactions'));
    const beforePerm = (s: string) => s.slice(0, s.indexOf(' -- 權限：') >= 0 ? s.indexOf(' -- 權限：') : s.indexOf(" SELECT role='admin'"));
    expect(afterPerm(d)).toBe(afterPerm(p));
    expect(beforePerm(d)).toBe(beforePerm(p));
    expect(p).toContain('正式區 has_permission 語意');
    expect(d).not.toContain('正式區 has_permission 語意');
  });
  it('DEV 遷移建立兩個與正式區同名的觸發器；rollback 刪除並換回 167 之前的 DEV 版', () => {
    for (const t of ['trg_auto_handle_employee_movement', 'trigger_auto_handle_movement']) {
      expect(DEV_MIG).toMatch(new RegExp(`CREATE TRIGGER ${t} AFTER INSERT ON public\\.employee_movement_history FOR EACH ROW EXECUTE FUNCTION public\\.auto_handle_employee_movement\\(\\)`));
      expect(DEV_RB).toContain(`DROP TRIGGER IF EXISTS ${t}`);
    }
    expect(DEV_RB).toContain('DROP FUNCTION IF EXISTS public.auto_handle_employee_movement()');
    expect(DEV_RB).not.toContain('target2');
    expect(DEV_RB).toContain('CREATE OR REPLACE FUNCTION public.workspace_transfer_confirm');
  });
});

describe('167b：補回資料腳本', () => {
  it('有備份表、RLS、人數與來源守衛，只補空值', () => {
    expect(DATA).toContain('v_expected integer := 46;');
    expect(DATA).toContain('CREATE TABLE public._m9_backup_167_employee AS');
    expect(DATA).toContain('ENABLE ROW LEVEL SECURITY');
    expect(DATA).toMatch(/REVOKE ALL ON public\._m9_backup_167_employee FROM PUBLIC, anon, authenticated/);
    expect(DATA).toContain('RAISE EXCEPTION');
    expect(DATA).toContain('候選人數');
    expect(DATA).toContain('互相矛盾');
    expect(DATA).toContain('GET DIAGNOSTICS v_upd = ROW_COUNT;');
    for (const col of ['start_date', 'birthday', 'newbie_level', 'user_id']) expect(DATA).toContain(`${col} = COALESCE(e.${col}, `);
    expect(DATA).not.toContain('last_promotion_date =');
    expect(DATA).toContain("e.is_active AND e.start_date IS NULL AND e.staff_type = 'store'");
    // user_id 只在沒有其他在職列使用同一個 user_id 才補
    expect(DATA).toMatch(/NOT EXISTS \(SELECT 1 FROM public\.store_employees x WHERE x\.user_id = o\.user_id AND x\.is_active AND x\.employee_code <> e\.employee_code\)/);
    // 候選之間不可有不同員編要補同一個 user_id
    expect(DATA).toContain('HAVING count(DISTINCT code) > 1');
    expect(DATA).toContain('需要先套用補丁 167');
  });
  it('rollback 以備份表為鍵，只還原仍等於補入值的欄位並刪除備份表', () => {
    expect(DATA_RB).toContain('applied_start_date');
    expect(DATA_RB).toMatch(/e\.start_date = b\.applied_start_date THEN NULL/);
    expect(DATA_RB).toContain('DROP TABLE public._m9_backup_167_employee');
  });
  it('套用前需要使用者同意的警語寫在檔頭', () => {
    expect(DATA.split('\n')[1]).toContain('未經使用者在當次對話明確同意不得套用正式區');
  });
});
