import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// W22 靜態檢查（補丁 168：升職更新主檔時點改為最後初始化月份月底）：不連資料庫，只檢查 SQL 檔內容、DEV 遷移與正式區檔案一致、
// md5 標示與函式本文相符，以及 API／畫面文字。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const M9 = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'm9-sql');
const read = (p: string) => fs.readFileSync(p, 'utf8').replace(/\r/g, '');
const prod = (name: string) => read(path.join(M9, name));
const dev = (name: string) => read(path.join(ROOT, 'supabase', 'workspace-dev', name));
const app = (rel: string) => read(path.join(ROOT, rel));

const MAIN = prod('168_master_position_cutoff.sql');
const RB = prod('168_master_position_cutoff.rollback.sql');
const VERIFY = prod('168_master_position_cutoff.verify.sql');
const PRE = prod('168_master_position_cutoff.precheck.readonly.sql');
const DATA = prod('168b_master_position_cutoff_backfill.sql');
const DATA_RB = prod('168b_master_position_cutoff_backfill.rollback.sql');
const DATA_VERIFY = prod('168b_master_position_cutoff_backfill.verify.sql');
const DEV_MIG = dev('20261218110000_master_position_cutoff.sql');
const DEV_RB = dev('20261218110000_master_position_cutoff.rollback.sql');
const S167 = prod('167_transfer_start_date_backfill.sql');

function fnBlock(sql: string, name: string): { whole: string; body: string } {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  if (start < 0) throw new Error(`找不到函式 ${name}`);
  const open = sql.indexOf('$function$', start);
  const close = sql.indexOf('$function$', open + 10);
  return { whole: sql.slice(start, close + '$function$'.length), body: sql.slice(open + '$function$'.length, close) };
}
const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const stripSql = (s: string) => s.replace(/--[^\n]*/g, '').replace(/'(?:[^']|'')*'/g, "''");
const WRITE_WORDS = /\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|TRUNCATE|CREATE\s+(TABLE|OR\s+REPLACE|INDEX)|ALTER\s+|DROP\s+|GRANT\s|REVOKE\s)/i;
const NEW_FNS = ['workspace_last_initialized_month', 'workspace_master_position_cutoff', 'workspace_employee_master_position_sync', 'workspace_employee_master_position_candidates', 'workspace_employee_master_position_sync_all'];
const SHARED_FNS = [...NEW_FNS, 'auto_handle_employee_movement', 'workspace_apply_due_promotions', 'workspace_roster_init_month', 'workspace_movement_delete'];
const OLD = { auto: '0881497951b27535771aee98f50cd7b2', sync: '92fffda520ee333ec7043d5e5f9d9ef2', due: 'cb74a5923d6e566c5651e7f151bec358', init: '24696fce644e3fac6b30f421343aab78', del: '90039e3dd616f19973ebd2d9c70a96a1', psave: 'e28ee33069e7ed8a2829ca2cd569adc8' };

describe('168：函式本文與標示', () => {
  it('正式區檔與 DEV 遷移的共用函式本文逐字相同（promotion_save 例外：DEV 本來就已呼叫 sync）', () => {
    for (const fn of SHARED_FNS) expect(md5(fnBlock(MAIN, fn).body), fn).toBe(md5(fnBlock(DEV_MIG, fn).body));
    expect(() => fnBlock(DEV_MIG, 'workspace_promotion_save')).toThrow();
  });

  it('守衛、verify 與檔頭標示的 md5 等於函式本文實際 md5；舊版 md5 同時出現在守衛、備份檢查與 precheck', () => {
    const pairs: Array<[string, string]> = [
      ['auto_handle_employee_movement', 'auto'], ['workspace_employee_master_position_sync', 'sync'], ['workspace_apply_due_promotions', 'due'],
      ['workspace_roster_init_month', 'init'], ['workspace_movement_delete', 'del'], ['workspace_promotion_save', 'psave'],
    ];
    for (const [fn, key] of pairs) {
      const m = md5(fnBlock(MAIN, fn).body);
      expect(MAIN, fn).toContain(m);
      expect(VERIFY, fn).toContain(m);
      for (const f of [MAIN, VERIFY, PRE]) expect(f, `${fn} 舊版`).toContain((OLD as Record<string, string>)[key]);
    }
    for (const fn of ['workspace_last_initialized_month', 'workspace_master_position_cutoff', 'workspace_employee_master_position_candidates', 'workspace_employee_master_position_sync_all']) {
      expect(VERIFY, fn).toContain(md5(fnBlock(MAIN, fn).body));
    }
  });

  it('新函式：只給 service_role，其他角色收回；全部 SECURITY DEFINER 且 search_path 固定', () => {
    for (const fn of NEW_FNS) {
      const { whole } = fnBlock(MAIN, fn);
      expect(whole, fn).toContain('SECURITY DEFINER');
      expect(whole, fn).toContain("SET search_path TO 'public', 'pg_temp'");
    }
    for (const f of [MAIN, DEV_MIG]) {
      expect(f).toContain('REVOKE ALL ON FUNCTION public.workspace_last_initialized_month() FROM PUBLIC, anon, authenticated;');
      expect(f).toContain('GRANT EXECUTE ON FUNCTION public.workspace_master_position_cutoff() TO service_role;');
      expect(f).toContain('REVOKE ALL ON FUNCTION public.workspace_employee_master_position_sync_all() FROM PUBLIC, anon, authenticated;');
    }
  });
});

describe('168：M 的定義（使用者決定 U2：所有營業門市都建了才算）', () => {
  const last = fnBlock(MAIN, 'workspace_last_initialized_month').body;
  const cutoff = fnBlock(MAIN, 'workspace_master_position_cutoff').body;
  it('M＝台北本月以前最大的 m，且上月有名單的每家營業門市本月也有名單', () => {
    expect(last).toContain("to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM')");
    expect(last).toContain('s.year_month <=');
    expect(last).toContain('st.is_active AND st.store_code<>\'0000\'');
    expect(last).toContain("interval '1 month'");
    expect(last).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM monthly_staff_status p JOIN stores st/);
    expect(last).toMatch(/AND NOT EXISTS \(SELECT 1 FROM monthly_staff_status c WHERE c\.store_id=p\.store_id AND c\.year_month=x\.m\)/);
    expect(last).toContain('max(x.m)');
  });
  it('D＝M 月底；沒有名單月份時為 NULL', () => {
    expect(cutoff).toContain("interval '1 month - 1 day'");
    expect(cutoff).toContain('WHERE m IS NOT NULL');
    expect(cutoff).toContain('workspace_last_initialized_month()');
  });
  it('precheck 內嵌的 M 規則與函式一致，且列出 168b 候選與逐筆清單', () => {
    expect(PRE).toContain("st.is_active AND st.store_code <> '0000'");
    expect(PRE).toContain('revert_future_promotion');
    expect(PRE).toContain('acting_to_position');
    expect(PRE).toContain('promotion_date_differs');
    expect(PRE).toContain("cron.job");
    expect(PRE.match(/^SELECT |^WITH /gm)!.length).toBeGreaterThanOrEqual(11);
    expect(stripSql(PRE)).not.toMatch(WRITE_WORDS);
  });
});

describe('168：sync、candidates、sync_all', () => {
  const sync = fnBlock(MAIN, 'workspace_employee_master_position_sync').body;
  const cand = fnBlock(MAIN, 'workspace_employee_master_position_candidates').body;
  const all = fnBlock(MAIN, 'workspace_employee_master_position_sync_all').body;
  it('sync 以 D 為基準（不再用今天）；D 為 NULL 直接不動；兼職列不處理', () => {
    expect(sync).toContain('d:=workspace_master_position_cutoff();');
    expect(sync).toContain('IF p_code IS NULL OR d IS NULL THEN RETURN false; END IF;');
    expect(sync).toContain('workspace_effective_promotion(p_code,d)');
    expect(sync).not.toContain("now() AT TIME ZONE");
    expect((sync.match(/coalesce\(employment_type,'full_time'\)<>'part_time'/g) || []).length).toBe(2);
  });
  it('sync 退回分支：D 之後最早一筆升職、主檔職位等於它的新職位才退回；舊職位為空或代理店長不動；清空升職日、階段保留', () => {
    expect(sync).toContain('h.movement_date>d');
    expect(sync).toContain('ORDER BY h.movement_date,h.created_at,h.id LIMIT 1');
    expect(sync).toContain("IN('','代理店長')");
    expect(sync).toContain('last_promotion_date=NULL,updated_at=now()');
    expect(sync).not.toContain('newbie_level=NULL');
    expect(sync).toContain('current_position IS NOT DISTINCT FROM fut.new_value');
  });
  it('sync 有 ≤D 升職時會把「代理店長」覆蓋成有效職位（沿用同一筆有效升職）；新人／行政才帶階段', () => {
    expect(sync).toContain("newbie_level=CASE WHEN r.pos IN('新人','行政') THEN coalesce(r.lvl,newbie_level) END");
    expect(sync).toContain("OR newbie_level IS DISTINCT FROM CASE WHEN r.pos IN('新人','行政') THEN coalesce(r.lvl,newbie_level) END");
    expect(sync).toContain('position=r.pos,current_position=r.pos,last_promotion_date=r.eff_date');
  });
  it('candidates 三個條件（a 升職日不同、c 代理店長、b 提前寫入要退回），不處理兼職、不寫入', () => {
    expect(cand).toContain('e.last_promotion_date IS DISTINCT FROM r.eff_date');
    expect(cand).toContain("='代理店長'");
    expect(cand).toContain('e.current_position IS NOT DISTINCT FROM fut.new_value');
    expect(cand).toContain("<>'part_time'");
    expect(cand).toContain('IF d IS NULL THEN RETURN; END IF;');
    expect(cand).not.toMatch(/\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM)\b/);
  });
  it('sync_all 只處理 candidates，回傳更新的員編數', () => {
    expect(all).toContain('FROM workspace_employee_master_position_candidates()');
    expect(all).toContain('IF workspace_employee_master_position_sync(c) THEN n:=n+1; END IF;');
  });
});

describe('168：舊觸發器、重複觸發器', () => {
  const auto = fnBlock(MAIN, 'auto_handle_employee_movement').body;
  const auto167 = fnBlock(S167, 'auto_handle_employee_movement').body;
  const slice = (b: string, from: string, to: string) => b.slice(b.indexOf(from), b.indexOf(to));
  it('升職分支改呼叫 sync；不再整批覆蓋名冊、不寫 last_movement_*、沒有執行權限時略過', () => {
    const promo = slice(auto, "WHEN 'promotion' THEN", "WHEN 'store_transfer' THEN").replace(/--[^\n]*/g, '');
    expect(promo).toContain('PERFORM workspace_employee_master_position_sync(NEW.employee_code);');
    expect(promo).toContain('EXCEPTION WHEN insufficient_privilege');
    expect(promo).not.toContain('monthly_staff_status');
    expect(promo).not.toContain('last_movement');
    expect(promo).not.toMatch(/UPDATE\s+store_employees/);
  });
  it('其餘分支與 167 版逐字相同（只改升職分支）', () => {
    expect(auto.slice(0, auto.indexOf("WHEN 'promotion' THEN"))).toBe(auto167.slice(0, auto167.indexOf("WHEN 'promotion' THEN")));
    expect(auto.slice(auto.indexOf("WHEN 'store_transfer' THEN"))).toBe(auto167.slice(auto167.indexOf("WHEN 'store_transfer' THEN")));
  });
  it('刪除重複觸發器 trigger_auto_handle_movement，保留 trg_auto_handle_employee_movement；函式不停用', () => {
    for (const f of [MAIN, DEV_MIG]) {
      expect(f).toContain('DROP TRIGGER IF EXISTS trigger_auto_handle_movement ON public.employee_movement_history;');
      expect(f).not.toMatch(/DROP TRIGGER[^;]*trg_auto_handle_employee_movement/);
      expect(f).not.toMatch(/DROP FUNCTION[^;]*auto_handle_employee_movement/);
      expect(f).not.toMatch(/DISABLE TRIGGER/i);
    }
  });
});

describe('168：其他函式的修改點', () => {
  it('apply_due_promotions：最前面（early return 之前）先 sync_all；mastersUpdated 含它的人數', () => {
    const b = fnBlock(MAIN, 'workspace_apply_due_promotions').body;
    expect(b.indexOf('msync:=workspace_employee_master_position_sync_all();')).toBeGreaterThan(0);
    expect(b.indexOf('msync:=workspace_employee_master_position_sync_all();')).toBeLessThan(b.indexOf("RETURN jsonb_build_object('processed',0"));
    expect(b).toContain("'mastersUpdated',master_count+msync");
    expect(b).toContain('p_as_of 不再決定主檔');
  });
  it('roster_init_month：非預覽才同步、在寫 monthly_init_runs 與組 summary 之前、失敗只記警告；summary 含 master_position_sync', () => {
    const b = fnBlock(MAIN, 'workspace_roster_init_month').body;
    const at = b.indexOf('msync:=workspace_employee_master_position_sync_all();');
    expect(at).toBeGreaterThan(0);
    expect(b.lastIndexOf('IF NOT p_dry_run THEN', at)).toBeGreaterThan(0);
    expect(at).toBeLessThan(b.indexOf(" r:=jsonb_build_object('mode','init'"));
    expect(at).toBeLessThan(b.indexOf('INSERT INTO monthly_init_runs'));
    expect(b).toContain("warn:=warn||to_jsonb('主檔職位同步失敗：'||SQLERRM)");
    expect(b).toContain("'master_position_sync',msync");
  });
  it('movement_delete：兩處「今天」改為 D', () => {
    const b = fnBlock(MAIN, 'workspace_movement_delete').body;
    expect(b).toContain('cutoff date:=workspace_master_position_cutoff();');
    expect(b).toContain('workspace_effective_promotion(m.employee_code,cutoff)');
    expect(b).toContain('m.movement_date<=cutoff THEN');
    expect(b).not.toMatch(/\btoday\b/);
  });
  it('movement_delete：主檔退回原職位不再清空階段；名冊退回清空是正式區原有行為，保留', () => {
    const b = fnBlock(MAIN, 'workspace_movement_delete').body;
    expect(b).toContain('last_promotion_date=NULL,updated_at=now()\n    WHERE employee_code=m.employee_code AND current_position');
    expect(b).toContain('UPDATE monthly_staff_status s SET position=m.old_value,newbie_level=NULL');
    expect((b.match(/newbie_level=NULL/g) || []).length).toBe(1);
  });
  it('正式區 promotion_save：結尾改呼叫 sync，移除「生效日 ≤ 今天」直接寫主檔', () => {
    const b = fnBlock(MAIN, 'workspace_promotion_save').body;
    expect(b).toContain('PERFORM workspace_employee_master_position_sync(code);');
    expect(b).not.toContain('start_date<=today');
    expect(b).not.toMatch(/UPDATE store_employees SET position=position_row/);
    expect(b).toContain('desired AS'); // 名冊重算段維持
  });
});

describe('168：守衛、備份、還原', () => {
  it('主檔：前置守衛檢查 6 支函式 md5（舊版或本版），備份定義到 _m9_backup_168_fn，結構是單一交易', () => {
    expect(MAIN).toContain("BEGIN;\nSET LOCAL lock_timeout = '10s';");
    expect(MAIN.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(MAIN).toContain('_m9_backup_168_fn');
    expect(MAIN).toContain('ENABLE ROW LEVEL SECURITY');
    expect(MAIN).toContain('前置檢查失敗');
    expect(MAIN).toContain('需先套補丁 167');
    expect((MAIN.match(/RAISE EXCEPTION/g) || []).length).toBeGreaterThanOrEqual(8);
    expect(MAIN).toContain('ON CONFLICT (name) DO NOTHING');
  });
  it('還原：從備份表還原 6 支函式並核對 md5、重建被刪觸發器、刪新函式；166 已套用時中止', () => {
    expect(RB).toContain('_m9_backup_168_fn');
    expect(RB).toContain('CREATE TRIGGER trigger_auto_handle_movement AFTER INSERT ON public.employee_movement_history');
    for (const fn of NEW_FNS.filter((x) => x !== 'workspace_employee_master_position_sync')) expect(RB).toContain(`DROP FUNCTION IF EXISTS public.${fn}()`);
    expect(RB).toContain('補丁 166 已套用');
    expect(RB).toContain('DROP TABLE public._m9_backup_168_fn');
  });
  it('DEV 還原：換回 DEV 套用前版本、auto 換回 167 版、重建觸發器、刪新函式', () => {
    expect(DEV_RB).toContain('CREATE TRIGGER trigger_auto_handle_movement');
    expect(md5(fnBlock(DEV_RB, 'auto_handle_employee_movement').body)).toBe(md5(fnBlock(S167, 'auto_handle_employee_movement').body));
    for (const fn of NEW_FNS.filter((x) => x !== 'workspace_employee_master_position_sync')) expect(DEV_RB).toContain(`DROP FUNCTION IF EXISTS public.${fn}()`);
  });
  it('verify 與 precheck 唯讀；verify 不再寫死「16 項」之類的數字', () => {
    expect(stripSql(VERIFY)).not.toMatch(WRITE_WORDS);
    expect(stripSql(DATA_VERIFY)).not.toMatch(WRITE_WORDS);
  });
});

describe('168 開關與邊界（審查修正）', () => {
  it('sync_all 有開關：正式區 168 預設關閉，168b 備份後才打開並在還原時關閉；DEV 預設打開', () => {
    expect(fnBlock(MAIN, 'workspace_employee_master_position_sync_all').body).toContain("f.key='master_position_sync_all'");
    expect(MAIN).toMatch(/VALUES \('master_position_sync_all', false,/);
    expect(DEV_MIG).toMatch(/VALUES \('master_position_sync_all', true,/);
    expect(DATA).toMatch(/INSERT INTO public\._m9_flags[\s\S]*true[\s\S]*CREATE TABLE public\._m9_backup_168_employee AS/);
    expect(DATA.indexOf('_m9_flags')).toBeLessThan(DATA.indexOf('sync_all()'));
    expect(DATA_RB).toContain('enabled = false');
  });
  it('sync 與 candidates 只看在職主檔列；M 不要求主檔已無在職員工的門市', () => {
    const sync = fnBlock(MAIN, 'workspace_employee_master_position_sync').body;
    expect(sync.match(/AND is_active AND coalesce\(employment_type/g)?.length).toBe(2);
    expect(fnBlock(MAIN, 'workspace_employee_master_position_candidates').body.match(/e\.is_active/g)?.length).toBeGreaterThanOrEqual(2);
    expect(fnBlock(MAIN, 'workspace_last_initialized_month').body).toContain('se.is_active');
  });
  it('回滾的 md5 檢查用完整簽名', () => {
    expect(RB).toContain("to_regprocedure('public.' || n");
    expect(RB).not.toContain('p.proname = n');
  });
});

describe('168b：回補（寫入，需使用者同意）', () => {
  it('守衛：D 不可為 NULL、候選人數必須等於 v_expected、回補後不可再有候選、更新數不可超過預期', () => {
    expect(DATA).toContain('v_expected integer := 50');
    expect(DATA).toContain('workspace_master_position_cutoff() IS NULL');
    expect(DATA).toContain('v_cnt <> v_expected');
    expect(DATA).toContain('v_left <> 0');
    expect(DATA).toContain('v_changed > v_expected');
    expect(DATA).toContain('需要先套用補丁 168');
    expect(DATA).toContain('已套用過（備份表存在），略過');
  });
  it('備份表含回補後值、RLS 開啟且只給 service_role；只呼叫 sync_all，不自己重寫職位規則', () => {
    expect(DATA).toContain('CREATE TABLE public._m9_backup_168_employee AS');
    expect(DATA).toContain('after_current_position');
    expect(DATA).toContain('ALTER TABLE public._m9_backup_168_employee ENABLE ROW LEVEL SECURITY');
    expect(DATA).toContain('REVOKE ALL ON public._m9_backup_168_employee FROM PUBLIC, anon, authenticated');
    expect(DATA).toContain('public.workspace_employee_master_position_sync_all()');
    expect(DATA).not.toMatch(/UPDATE\s+public\.store_employees/);
    expect(DATA.trimEnd().endsWith('COMMIT;')).toBe(true);
  });
  it('還原：只還原目前值仍等於回補寫入值的列，不覆蓋之後人工修改', () => {
    expect(DATA_RB).toContain('IS NOT DISTINCT FROM (b.after_position, b.after_current_position, b.after_last_promotion_date, b.after_newbie_level)');
    expect(DATA_RB).toContain('SET position = b.position, current_position = b.current_position, last_promotion_date = b.last_promotion_date, newbie_level = b.newbie_level');
  });
});

describe('168：API 與畫面文字', () => {
  it('初始化 API：成功後呼叫 sync_all（冪等），失敗只記錄；回應帶 master_position_sync；預覽與重算不呼叫', () => {
    const r = app('app/api/workspace/monthly/route.ts');
    expect(r).toContain('workspace_employee_master_position_sync_all');
    expect(r).toContain('async function syncMasterPositions');
    expect(r).toContain('master_position_sync: masterSync');
    expect(r).toContain('body.action === "init_all_run" ? await syncMasterPositions(ctx) : null');
    expect(r.indexOf('if (res.error) throw initAllError(res.error, INIT_ACTION_NAMES[body.action]);\n      // 補丁 168')).toBeGreaterThan(0);
  });
  it('Monthly.vue 顯示「主檔職位同步：N 人」（SQL 內那次加 API 補做那次）', () => {
    const v = app('vue-workspace/src/pages/Monthly.vue');
    expect(v).toContain('主檔職位同步：{{ masterSyncCount }} 人');
    expect(v).toContain('summary?.master_position_sync');
    expect(v).toContain('r.master_position_sync');
  });
  it('StorePromotions.vue：說明文字改為初始化後才更新主檔；登錄代理店長時提示只記代理身分', () => {
    const v = app('vue-workspace/src/pages/StorePromotions.vue');
    expect(v).toContain('升職生效後，要等該月名單初始化才會更新員工主檔');
    expect(v).not.toContain('未來職位會在生效日自動更新員工主檔');
    expect(v).toContain('代理店長只記代理身分，不會改職位。');
    const route = app('app/api/workspace/store-promotions/route.ts');
    expect(route).toContain("positions:[...POSITION_OPTIONS,'代理店長']");
  });
});
