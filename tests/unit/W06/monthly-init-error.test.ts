import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { monthlyInitFailure, monthlyInitWarningText, monthlyStoreErrorText, type MonthlyInitAction } from '@/lib/workspace/monthly-init-error';

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../..', file), 'utf8');
const run = (code: string, message: string, action: MonthlyInitAction = '執行初始化') => monthlyInitFailure({ code, message }, action);
const NOT_WRITTEN = '這次沒有寫入任何資料';
const UNSURE = '無法確定資料是否已寫入';

describe('每月名單初始化：失敗原因', () => {
  it('保留四個 WORKSPACE_* 的狀態碼與文字', () => {
    expect(run('P0001', 'WORKSPACE_TOO_EARLY')).toEqual({ status: 409, message: '這個月份的名單要到次月 1 號（台北時間）之後才能建立' });
    expect(run('P0001', 'WORKSPACE_BUSY')).toEqual({ status: 409, message: '這個月份已有人正在執行全門市初始化或重算，請稍後再試' });
    expect(run('P0001', 'WORKSPACE_INVALID')).toEqual({ status: 400, message: '月份格式不正確' });
    expect(run('P0001', 'WORKSPACE_NOT_FOUND')).toEqual({ status: 404, message: '找不到指定的門市' });
  });

  it('超時：說明原因、沒有寫入、通知管理員，不寫死秒數', () => {
    const r = run('57014', 'canceling statement due to statement timeout');
    expect(r.status).toBe(503);
    expect(r.message).toBe('執行初始化失敗：資料量大，超過資料庫時間上限被中斷。這次沒有寫入任何資料。重試通常仍會失敗，請通知系統管理員放寬時間上限（代碼 57014）');
    expect(r.message).not.toMatch(/\d+\s*秒/);
  });

  it('鎖定、資源、權限、函式不存在、資料限制、未知代碼', () => {
    for (const code of ['55P03', '40P01']) expect(run(code, 'x').message).toContain('其他人同時在修改名單');
    expect(run('55P03', 'x').status).toBe(409);
    expect(run('53200', 'out of shared memory').message).toContain('資料庫資源不足');
    expect(run('42501', 'permission denied for table a').message).toContain('權限不足');
    for (const code of ['PGRST202', '42883']) expect(run(code, 'x').message).toContain('資料庫尚未更新');
    expect(run('23505', 'duplicate key value violates unique constraint "uk"').message).toContain('constraint "uk"');
    const unknown = run('22P02', 'a'.repeat(500));
    expect(unknown.message).toContain(`${'a'.repeat(200)}…`);
    expect(unknown.message).not.toContain('a'.repeat(201));
    expect(unknown.message).toContain('代碼 22P02');
    for (const code of ['55P03', '53200', '42501', '42883', '23505', '22P02']) expect(run(code, 'x').message).toContain(NOT_WRITTEN);
  });

  it('連線中斷或沒有代碼的未知錯誤不可宣稱沒有寫入；預覽一律不寫入', () => {
    const cases = [
      { code: '', message: 'TypeError: fetch failed' },
      { code: '', message: 'AbortError: This operation was aborted' },
      { code: '08006', message: 'connection failure' },
      { code: '', message: '<html>502 Bad Gateway</html>' },
      { message: null },
      null,
      undefined,
    ];
    for (const error of cases) {
      const r = monthlyInitFailure(error, '全門市依異動重算');
      expect(r.status).toBe(503);
      expect(r.message).toContain(UNSURE);
      expect(r.message).not.toContain(NOT_WRITTEN);
      expect(r.message).toContain('歷史紀錄');
      expect(monthlyInitFailure(error, '預覽初始化').message).toContain('預覽不會寫入資料');
    }
  });

  it('路由三個呼叫點都帶完整錯誤與動作名稱', () => {
    const route = read('app/api/workspace/monthly/route.ts');
    expect(route).toContain('monthlyInitFailure(error, action)');
    expect(route).toContain('initAllError(res.error, INIT_ACTION_NAMES[body.action])');
    expect(route).toContain('initAllError(res.error, "單店初始化")');
    expect(route).not.toContain('initAllError(res.error.message)');
    expect(route).not.toContain('全門市初始化失敗，請稍後重試');
  });

  it('畫面自己的逾時與網路錯誤不宣稱沒有寫入', () => {
    const vue = read('vue-workspace/src/pages/Monthly.vue');
    expect(vue).toContain('e instanceof ApiError && (e.status === 0 || (e.status >= 500 && !(e.data as any)?.error)) ? initNoResponseText(action, signal.aborted, e.status)');
    expect(vue).toContain('無法確定資料是否已寫入');
  });

  it('補丁 186 與 DEV 遷移相同，只放寬兩支函式，且短於網站等待時間', () => {
    const base = 'docs/vue-workspace/parity-plan/m9-sql/186_monthly_init_timeout';
    const dev = 'supabase/workspace-dev/20270101100000_monthly_init_timeout';
    const patch = read(`${base}.sql`);
    expect(read(`${dev}.sql`)).toBe(patch);
    expect(read(`${dev}.rollback.sql`)).toBe(read(`${base}.rollback.sql`));
    const statements = patch.replace(/--.*$/gm, '');
    expect(statements.match(/ALTER FUNCTION public\.workspace_roster_(init_month|recompute_month_all)\([^)]*\) SET statement_timeout = '110s';/g)).toHaveLength(2);
    expect(statements).not.toMatch(/CREATE|DROP|GRANT|REVOKE|search_path|INSERT|UPDATE|DELETE/);
    expect(statements).toContain("NOTIFY pgrst, 'reload schema';");
    const route = read('app/api/workspace/monthly/route.ts');
    expect(Number(route.match(/export const maxDuration = (\d+)/)?.[1])).toBeGreaterThan(110);
    expect(read(`${base}.rollback.sql`).match(/RESET statement_timeout;/g)).toHaveLength(2);
    for (const suffix of ['precheck.readonly', 'verify']) expect(read(`${base}.${suffix}.sql`)).toContain('workspace_roster_recompute_month_all');
  });
});

describe('資料庫連線類代碼', () => {
  it('PGRST000～003 結果不明，執行時不可宣稱沒有寫入', () => {
    for (const code of ['PGRST000', 'PGRST001', 'PGRST002', 'PGRST003']) {
      const { message } = monthlyInitFailure({ code, message: 'connection error' }, '執行初始化');
      expect(message).toContain('無法確定資料是否已寫入');
      expect(message).not.toContain('這次沒有寫入任何資料');
    }
  });
});

describe('逐店錯誤訊息轉白話', () => {
  const init = { mode: 'init' as const };

  it('資源不足：說明其他門市已建好、再執行一次只補失敗的，原始訊息附在括號', () => {
    const text = monthlyStoreErrorText('out of shared memory', init);
    expect(text).toContain('資料庫資源不足');
    expect(text).toContain('成功的門市已建好，再執行一次初始化只會補失敗的門市');
    expect(text.endsWith('（原始訊息：out of shared memory）')).toBe(true);
  });

  it('預覽不叫使用者補建；重算另有說法', () => {
    expect(monthlyStoreErrorText('out of shared memory', { mode: 'init', dryRun: true })).toContain('預覽沒有寫入任何資料');
    expect(monthlyStoreErrorText('deadlock detected', { mode: 'recompute' })).toContain('再執行一次重算');
  });

  it('常見訊息都有中文原因與下一步，沒有訊息就留空', () => {
    const cases: Array<[string, string]> = [
      ['canceling statement due to lock timeout', '同時在修改'],
      ['canceling statement due to statement timeout', '時間上限'],
      ['WORKSPACE_NOT_INITIALIZED', '尚未初始化'],
      ['WORKSPACE_INVALID', '不符合規則'],
      ['duplicate key value violates unique constraint "uk"', '重複的資料'],
      ['new row violates check constraint "c"', '限制'],
      ['permission denied for table x', '權限不足'],
      ['relation "x" does not exist', '資料庫尚未更新'],
      ['something else', '未預期的錯誤'],
    ];
    for (const [raw, expected] of cases) {
      const text = monthlyStoreErrorText(raw, init);
      expect(text).toContain(expected);
      expect(text).toContain(`（原始訊息：${raw}）`);
    }
    for (const empty of ['', null, undefined]) expect(monthlyStoreErrorText(empty, init)).toBe('');
    expect(monthlyStoreErrorText('a'.repeat(500), init)).not.toContain('a'.repeat(201));
  });

  it('警告保留中文前段，後段轉白話', () => {
    const text = monthlyInitWarningText('主檔職位同步失敗：out of shared memory');
    expect(text.startsWith('主檔職位同步失敗：資料庫資源不足。')).toBe(true);
    expect(text).toContain('（原始訊息：out of shared memory）');
    expect(monthlyInitWarningText('其他提醒')).toBe('其他提醒');
  });

  it('升遷前置失敗：不能說名單不受影響，要改用重算', () => {
    const text = monthlyInitWarningText('升遷生效前置處理失敗：lock timeout');
    expect(text).toContain('職位可能是舊的');
    expect(text).toContain('全門市依異動重算');
    expect(text).not.toContain('名單本身不受影響');
  });

  it('初始化結果區塊與歷史紀錄都經過轉換，不直接顯示原始訊息', () => {
    const vue = read('vue-workspace/src/pages/Monthly.vue');
    expect(vue).toContain('monthlyStoreErrorText(st.error, { mode: "init", dryRun })');
    expect(vue).toContain('monthlyStoreErrorText(st.error, { mode: "recompute", dryRun: initResult.dry_run })');
    expect(vue).toContain('monthlyStoreErrorText(st.error, { mode: "recompute" })');
    expect(vue).toContain('monthlyInitWarningText(w)');
    expect(vue).not.toContain('{{ st.error }}');
  });
});

describe('補丁 188 的暫存表重用', () => {
  const sql = read('docs/vue-workspace/parity-plan/m9-sql/188_roster_init_gate.sql');

  it('五張暫存表都是 IF NOT EXISTS 後清空，不再每次 DROP', () => {
    for (const name of ['wi_cand', 'wr_seg', 'wr_mark', 'wr_tin', 'wr_off']) {
      expect(sql).toContain(`CREATE TEMP TABLE IF NOT EXISTS ${name}`);
      expect(sql).not.toContain(`DROP TABLE IF EXISTS pg_temp.${name}`);
    }
    expect(sql).toContain('TRUNCATE pg_temp.wi_cand;');
    expect(sql).toContain('TRUNCATE pg_temp.wr_seg,pg_temp.wr_mark,pg_temp.wr_tin,pg_temp.wr_off;');
  });
});
