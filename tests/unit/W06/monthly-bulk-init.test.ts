import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 全門市一鍵初始化單元層（monthly-bulk-init-spec.md 第 2、3、4、5 節）：
//   遷移／rollback／套用腳本成對且可重複執行、只動 DEV；API 的權限與動作分流；舊版與主檔備援不再建名單；畫面有區塊與店長提示；權限碼存在。
// 資料庫行為在 tests/integration/W06.monthly-bulk-init-db.spec.ts；API 與畫面劇本在 tests/e2e/W06.monthly-bulk-init.e2e.spec.ts。

const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(ROOT, p));
const DEV = 'supabase/workspace-dev/20261211100000_monthly_bulk_init';
const PERM = 'supabase/workspace-dev/20261211110000_monthly_init_all_permission';
const PROD_PERM = 'docs/vue-workspace/parity-plan/m9-sql/132_monthly_init_all_permission';

describe('遷移檔案成對、可重複執行、不誤碰正式區', () => {
  it('DEV 遷移、權限遷移都有 rollback，正式區權限補丁 132 有 rollback、verify 與唯讀預檢', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PERM}.sql`, `${PERM}.rollback.sql`, `${PROD_PERM}.sql`, `${PROD_PERM}.rollback.sql`, `${PROD_PERM}.verify.sql`, `${PROD_PERM}.precheck.readonly.sql`]) expect(exists(f), f).toBe(true);
  });
  it('DEV 遷移可重複執行：唯一索引、資料表、函式都用冪等寫法，且包在交易裡', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS monthly_staff_status_store_month_code_type_uk/);
    expect(sql).toMatch(/\(store_id,year_month,employee_code,employment_type\) WHERE employee_code IS NOT NULL/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.monthly_init_runs/);
    expect(sql).toMatch(/DROP POLICY IF EXISTS monthly_init_runs_read/);
    expect((sql.match(/CREATE OR REPLACE FUNCTION/g) || []).length).toBe(2);
    expect(sql.trim()).toMatch(/BEGIN;[\s\S]*COMMIT;$/);
  });
  it('正式區補丁 133：新鍵含 employment_type、先備份再刪謝秉睿重複列、函式本文與 DEV 逐字一致、rollback 還原', () => {
    const P = 'docs/vue-workspace/parity-plan/m9-sql/133_monthly_bulk_init';
    const prod = read(`${P}.sql`).replace(/\r/g, '');
    const dev = read(`${DEV}.sql`).replace(/\r/g, '');
    const fn = (t: string) => t.slice(t.indexOf('-- 2.3 全門市初始化'));
    expect(fn(prod)).toBe(fn(dev)); // 函式本文逐字一致
    for (const t of [prod, dev]) expect(t).toMatch(/monthly_staff_status_store_month_code_type_uk\s+ON public\.monthly_staff_status\(store_id,year_month,employee_code,employment_type\) WHERE employee_code IS NOT NULL/);
    // 順序：前置檢查 → 備份並刪重複列 → 建索引
    const iPre = prod.indexOf('END $pre$;'), iDel = prod.indexOf('DELETE FROM public.monthly_staff_status WHERE id=\'c57537d0-368e-40c5-8f4a-b5a765c7e587\''), iBak = prod.indexOf('CREATE TABLE public._m9_backup_133_dup AS'), iIdx = prod.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS');
    expect(iPre).toBeGreaterThan(0);
    expect(iBak).toBeGreaterThan(iPre);
    expect(iDel).toBeGreaterThan(iBak);
    expect(iIdx).toBeGreaterThan(iDel);
    expect(prod).toContain("to_jsonb(a)-'id'-'created_at'-'updated_at'");
    expect(prod).toMatch(/_m9_backup_133_dup, public\._m9_backup_133_dup_summary FROM anon, authenticated/);
    expect(prod).toContain("63fd1e83-76b2-45df-b69c-74a563eed06d");
    const rb = read(`${P}.rollback.sql`);
    expect(rb).toMatch(/DROP INDEX IF EXISTS public\.monthly_staff_status_store_month_code_type_uk;/);
    expect(rb).toMatch(/DROP INDEX IF EXISTS public\.monthly_staff_status_store_month_code_uk;/);
    expect(rb).toContain('INSERT INTO public.monthly_staff_status SELECT * FROM public._m9_backup_133_dup');
    expect(rb).toMatch(/DROP TABLE IF EXISTS public\._m9_backup_133_dup;/);
    const verify = read(`${P}.verify.sql`);
    expect(verify).toContain('employment_type');
    expect(verify).toContain("md5(replace(prosrc,chr(13),''))='c5136606c8d70e5ac584fc666e1b95ff'");
    expect(verify).not.toContain('093f2c5038659286b6a41f215895e579');
    expect(verify).toContain('4c36d5fa12beb4602b171562d1330fbe');
  });
  it('兩支函式是 SECURITY DEFINER 且只授權 service_role；紀錄表開 RLS，只有 init_all 權限讀得到', () => {
    const sql = read(`${DEV}.sql`);
    expect((sql.match(/SECURITY DEFINER SET search_path=public,pg_temp/g) || []).length).toBe(2);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.workspace_roster_init_month\(uuid,text,uuid,boolean,text,timestamptz\) FROM PUBLIC,anon,authenticated;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.workspace_roster_init_month\(uuid,text,uuid,boolean,text,timestamptz\) TO service_role;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.workspace_roster_recompute_month_all\(uuid,text,boolean\) TO service_role;/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/has_permission\(auth\.uid\(\),'monthly\.status\.init_all'\)/);
  });
  it('規格要求的防呆都在：次月 1 號時間檢查、同月同時只能一個人、逐店容錯、預覽回滾、排除 0000 與停用門市、ON CONFLICT DO NOTHING', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql).toContain("(p_now AT TIME ZONE 'Asia/Taipei')<unlock_at");
    expect(sql).toContain("RAISE EXCEPTION 'WORKSPACE_TOO_EARLY'");
    expect(sql).toContain("pg_try_advisory_xact_lock(hashtext('monthly_init:'||p_month))");
    expect(sql).toContain("RAISE EXCEPTION 'dry run rollback' USING ERRCODE='DR001'");
    expect(sql).toContain("is_active AND store_code<>'0000'");
    expect(sql).toContain('ON CONFLICT DO NOTHING');
    expect(sql).toMatch(/WHEN OTHERS THEN/);
    expect(sql).toMatch(/'roster_row'/);
  });
  it('升遷前置處理用真實今天，p_now 只給時間檢查（測試注入未來時間時不會提早生效）', () => {
    expect(read(`${DEV}.sql`)).toContain("workspace_apply_due_promotions((now() AT TIME ZONE 'Asia/Taipei')::date)");
  });
  it('rollback 還原函式、紀錄表與唯一索引；權限 rollback 刪權限碼', () => {
    const rb = read(`${DEV}.rollback.sql`);
    expect(rb).toMatch(/DROP FUNCTION IF EXISTS public\.workspace_roster_init_month/);
    expect(rb).toMatch(/DROP FUNCTION IF EXISTS public\.workspace_roster_recompute_month_all/);
    expect(rb).toMatch(/DROP TABLE IF EXISTS public\.monthly_init_runs/);
    expect(rb).toMatch(/DROP INDEX IF EXISTS public\.monthly_staff_status_store_month_code_type_uk/);
    expect(rb).toMatch(/DROP INDEX IF EXISTS public\.monthly_staff_status_store_month_code_uk;/);
    expect(read(`${PERM}.rollback.sql`)).toContain('monthly.status.init_all');
  });
  it('權限碼 monthly.status.init_all：DEV 只授權 admin；正式區補丁不授權任何角色且不碰 roles.is_active', () => {
    const dev = read(`${PERM}.sql`);
    expect(dev).toContain("r.code = 'admin'");
    const prod = read(`${PROD_PERM}.sql`);
    expect(prod).not.toMatch(/INSERT INTO public\.role_permissions/);
    expect(prod).toContain('monthly.status.init_all');
  });
  it('套用腳本守衛：DEV 環境守衛、ref 必須 mjpd 開頭、與 supabase CLI 連結專案比對，且沒有碰正式區環境檔', () => {
    const js = read('scripts/apply-workspace-monthly-bulk-init-dev.cjs');
    expect(js).toContain('assertDevEnvironment');
    expect(js).toContain('startsWith("mjpd")');
    expect(js).toContain('supabase/.temp/project-ref');
    expect(js).not.toContain('m9-prod');
    expect(js).toContain('--rollback');
  });
});

describe('API（app/api/workspace/monthly/route.ts）', () => {
  const route = read('app/api/workspace/monthly/route.ts');
  it('五個全門市動作都先過 init_all 權限（管理員或持有權限碼），沒有就 403', () => {
    expect(route).toContain('const INIT_ALL_ACTIONS = ["init_all_preview", "init_all_run", "recompute_all_preview", "recompute_all_run", "init_runs"];');
    expect(route).toContain('ctx.isAdmin || ctx.has("monthly.status.init_all")');
    const first = route.indexOf('if (INIT_ALL_ACTIONS.includes(body.action))');
    expect(first).toBeGreaterThan(0);
    expect(route.indexOf('throw new WorkspaceError(403, "沒有全門市初始化的權限")', first)).toBeGreaterThan(first);
    // 權限檢查在任何 rpc 之前
    expect(route.indexOf('rpc(rpc,', first)).toBeGreaterThan(route.indexOf('canInitAll(ctx)', first));
  });
  it('預覽與正式執行用同一支函式，只差 p_dry_run；重算走另一支', () => {
    expect(route).toContain('body.action.startsWith("init_all") ? "workspace_roster_init_month" : "workspace_roster_recompute_month_all"');
    expect(route).toContain('p_dry_run: body.action.endsWith("_preview")');
  });
  it('錯誤對照：太早 409、同時執行 409、月份格式 400、找不到門市 404', () => {
    // 對照表在 lib/workspace/monthly-init-error.ts（行為測試見 monthly-init-error.test.ts）
    const rules = read('lib/workspace/monthly-init-error.ts');
    expect(route).toContain('monthlyInitFailure(error, action)');
    expect(rules).toMatch(/WORKSPACE_TOO_EARLY[\s\S]{0,120}409/);
    expect(rules).toMatch(/WORKSPACE_BUSY[\s\S]{0,120}409/);
    expect(rules).toMatch(/WORKSPACE_INVALID[\s\S]{0,80}400/);
    expect(rules).toMatch(/WORKSPACE_NOT_FOUND[\s\S]{0,80}404/);
    expect(route).toContain('export const maxDuration = 120;');
  });
  it('單店初始化只留給管理員且走新函式；店長 403 並提示由總部統一初始化', () => {
    const i = route.indexOf('if (body.action === "initialize")');
    const block = route.slice(i, i + 700);
    expect(block).toContain('if (!ctx.isAdmin) throw new WorkspaceError(403, "每月名單改由總部統一初始化，請聯絡總部營業部：李玹瑩")');
    expect(block).toContain('"workspace_roster_init_month"');
    expect(block).toContain('p_store: body.store');
  });
  it('單店依異動重算仍保留（店長用），且仍只限草稿', () => {
    const i = route.indexOf('if (body.action === "recompute")');
    expect(i).toBeGreaterThan(0);
    expect(route.slice(i, i + 1400)).toContain('workspace_roster_apply_store_month');
    expect(route.slice(i, i + 1400)).toContain('此月份已送審或已確認，請先退回草稿再依異動重算');
  });
  it('GET 回傳 canInitAll 給畫面判斷要不要顯示區塊', () => {
    expect(route).toContain('canInitAll: canInitAll(ctx)');
  });
});

describe('舊版與主檔備援不再從主檔建名單', () => {
  it('initializeMonthlyStatus 在本月沒有資料時直接報錯，不再建名單', () => {
    const actions = read('app/store/actions.ts');
    expect(actions).toContain('每月名單改由總部統一初始化，請聯絡總部營業部：李玹瑩');
    const i = actions.indexOf('export async function initializeMonthlyStatus');
    expect(i).toBeGreaterThan(0);
    const body = actions.slice(i, i + 6000);
    expect(body).not.toMatch(/\.from\('store_employees'\)|\.from\("store_employees"\)/);
  });
});

describe('畫面（Monthly.vue）與權限常數', () => {
  const vue = read('vue-workspace/src/pages/Monthly.vue');
  it('有 init_all 權限才顯示全門市初始化區塊，含預覽、執行、全門市依異動重算與歷史紀錄', () => {
    expect(vue).toContain('v-if="canInitAll"');
    for (const id of ['monthly-init-all', 'init-all-preview', 'init-all-run', 'recompute-all-preview', 'recompute-all-run', 'init-runs']) expect(vue).toContain(`data-testid="${id}"`);
    expect(vue).toContain('尚無執行紀錄（預覽不會留下紀錄）。');
  });
  it('店長看到的是說明文字，不再有「初始化本月人員」按鈕；依異動重算保留', () => {
    expect(vue).toContain('每月名單由總部於次月 1 號統一建立。');
    expect(vue).not.toContain('初始化本月人員');
    expect(vue).toContain('data-testid="monthly-recompute"');
  });
  it('結果表的分類與提醒名稱齊全（六類提醒、五種分類）', () => {
    for (const label of ['新建名單', '補漏掉的人', '已送審或已確認，跳過', '需人工處理', '待處理調店', '雙店長或卡班', '同店同時有店長與代理店長', '藥師職位不一致', '手動加入的人', '留停中的人']) expect(vue).toContain(label);
  });
  it('權限碼常數與資料庫一致', () => {
    const modules = read('lib/workspace/modules.ts');
    expect(modules).toContain('code: "monthly.status.init_all"');
    expect(modules).toContain('action: "init_all"');
  });
});
