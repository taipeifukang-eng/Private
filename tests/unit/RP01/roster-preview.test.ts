import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ROSTER_PREVIEW_BATCH_SIZE,
  ROSTER_PREVIEW_MAX_STORES,
  advanceRun,
  isRetriableBatchError,
  assembleRun,
  failedStoreIds,
  mergeBatches,
  newRun,
  seedRowsForBatch,
  splitBatches,
  validateSeed,
  type BatchPayload,
  type BatchRequest,
  type StoreRef,
  buildDiffsByStore,
  buildStoreDiff,
  hqRosterForMonth,
  previewMonths,
  reminderCount,
  summarizeStores,
} from '../../../lib/workspace/roster-preview';

// 員工管理「名單預覽」單元層（docs/vue-workspace/parity-plan/roster-preview-spec.md）：
// 可預覽月份、每店差異與造成的異動、總部簡易規則、每店彙總；API 權限與畫面入口用原始碼檢查。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('previewMonths', () => {
  it('取各門市最新月份的眾數，回 L+1、L+2，L+2 要連鎖', () => {
    const r = previewMonths(['2026-12', '2026-12', '2026-11'], '2026-12-17');
    expect(r.base).toBe('2026-12');
    expect(r.months.map((m) => m.month)).toEqual(['2027-01', '2027-02']);
    expect(r.months.map((m) => m.chain)).toEqual([false, true]);
  });
  it('同票取較晚的月份', () => {
    expect(previewMonths(['2026-11', '2026-12'], '2026-12-17').base).toBe('2026-12');
    expect(previewMonths(['2026-12', '2026-11', '2026-11', '2026-12'], '2026-12-17').base).toBe('2026-12');
  });
  it('跨年：L=2026-12 → 2027-01、2027-02；L=2027-11 → 2027-12、2028-01', () => {
    expect(previewMonths(['2027-11'], '2027-11-30').months.map((m) => m.month)).toEqual(['2027-12', '2028-01']);
  });
  it('是否已到次月 1 號可初始化（台北日期字串比對）', () => {
    const before = previewMonths(['2026-12'], '2027-01-31');
    expect(before.months.map((m) => m.can_init)).toEqual([false, false]);
    const on = previewMonths(['2026-12'], '2027-02-01'); // 2027-01 的名單要到 2027-02-01 才能建
    expect(on.months.map((m) => m.can_init)).toEqual([true, false]);
    const later = previewMonths(['2026-12'], '2027-03-01');
    expect(later.months.map((m) => m.can_init)).toEqual([true, true]);
  });
  it('沒有資料或格式不對時回空', () => {
    expect(previewMonths([], '2026-12-17')).toEqual({ base: null, months: [] });
    expect(previewMonths(['bad', '2026-13'], '2026-12-17').months).toEqual([]);
  });
});

const S1 = 's1';
const S2 = 's2';
const row = (code: string, extra: Record<string, any> = {}) => ({ employee_code: code, employee_name: 'N' + code, store_id: S1, position: '藥師', monthly_status: 'full_month', ...extra });
const mv = (code: string, type: string, date: string, extra: Record<string, any> = {}) => ({ id: `${code}-${type}-${date}`, employee_code: code, movement_type: type, movement_date: date, store_id: S1, created_at: date + 'T00:00:00Z', ...extra });

describe('buildStoreDiff', () => {
  const opts = { month: '2027-01', storeId: S1 };
  it('新增、移除、狀態變更、職位變更、沒變化，並依員編（大小寫、空白）比對', () => {
    const prev = [row('A01'), row('A02'), row('A03', { position: '店員' }), row('A04')];
    const cur = [row(' a01 '), row('A03', { position: '副店長' }), row('A04', { monthly_status: 'leave_of_absence' }), row('A05')];
    const out = buildStoreDiff(prev, cur, [], opts);
    const by = Object.fromEntries(out.map((r) => [r.employee_code, r]));
    expect(by.A01.changes).toEqual(['none']);
    expect(by.A02.changes).toEqual(['removed']);
    expect(by.A02.removed).toBe(true);
    expect(by.A03.changes).toEqual(['position']);
    expect(by.A04.changes).toEqual(['status']);
    expect(by.A05.changes).toEqual(['added']);
    expect(out[out.length - 1].employee_code).toBe('A02'); // 被移除的排最後
  });
  it('同一人可同時狀態與職位變更', () => {
    const out = buildStoreDiff([row('A1')], [row('A1', { position: '店長', monthly_status: 'promoted' })], [], opts);
    expect(out[0].changes).toEqual(['status', 'position']);
  });
  it('造成的異動：新增→新進／調入本店／復職；找不到寫沿用規則', () => {
    const cur = [row('B1'), row('B2'), row('B3'), row('B4')];
    const moves = [mv('B1', 'onboarding', '2027-01-05'), mv('B2', 'store_transfer', '2027-01-03', { store_id: S1 }), mv('B3', 'return_to_work', '2027-01-10')];
    const by = Object.fromEntries(buildStoreDiff([], cur, moves, opts).map((r) => [r.employee_code, r]));
    expect(by.B1.cause_text).toBe('新進 2027-01-05');
    expect(by.B2.cause_text).toBe('調入本店 2027-01-03');
    expect(by.B3.cause_text).toBe('復職 2027-01-10');
    expect(by.B4.cause_text).toBe('沿用規則');
    expect(by.B4.causes[0].rule).toBe(true);
  });
  it('造成的異動：移除→離職／留停／調出，窗口是上月 1 號到本月月底', () => {
    const prev = [row('C1'), row('C2'), row('C3'), row('C4')];
    const moves = [
      mv('C1', 'resignation', '2026-12-31'),
      mv('C2', 'leave_without_pay', '2026-12-01'),
      mv('C3', 'store_transfer', '2027-01-15', { store_id: S2 }),
      mv('C4', 'resignation', '2026-11-30'), // 超出窗口
    ];
    const by = Object.fromEntries(buildStoreDiff(prev, [], moves, opts).map((r) => [r.employee_code, r]));
    expect(by.C1.cause_text).toBe('離職 2026-12-31');
    expect(by.C2.cause_text).toBe('留停 2026-12-01');
    expect(by.C3.cause_text).toBe('調出 2027-01-15');
    expect(by.C4.cause_text).toBe('沿用規則');
  });
  it('造成的異動：職位→升遷；狀態→當月異動優先', () => {
    const prev = [row('D1'), row('D2')];
    const cur = [row('D1', { position: '店長' }), row('D2', { monthly_status: 'resigned' })];
    const moves = [
      mv('D1', 'promotion', '2027-01-01'),
      mv('D2', 'leave_without_pay', '2026-12-10'),
      mv('D2', 'resignation', '2027-01-20'),
    ];
    const by = Object.fromEntries(buildStoreDiff(prev, cur, moves, opts).map((r) => [r.employee_code, r]));
    expect(by.D1.cause_text).toBe('升遷 2027-01-01');
    expect(by.D2.cause_text).toBe('離職 2027-01-20');
  });
  it('搬遷來源門市：上月比對對象改用來源門市', () => {
    const prev = [row('E1', { store_id: 'old' }), row('E2', { store_id: 'old' }), row('E9', { store_id: S1 })];
    const cur = [row('E1'), row('E3')];
    const out = buildStoreDiff(prev, cur, [], { month: '2027-01', storeId: S1, sourceStoreId: 'old' });
    const by = Object.fromEntries(out.map((r) => [r.employee_code, r]));
    expect(by.E1.changes).toEqual(['none']);
    expect(by.E2.changes).toEqual(['removed']);
    expect(by.E3.changes).toEqual(['added']);
    expect(by.E9).toBeUndefined();
  });
  it('只取該店的本月名單，不混入別家', () => {
    const out = buildStoreDiff([], [row('F1'), row('F2', { store_id: S2 })], [], opts);
    expect(out.map((r) => r.employee_code)).toEqual(['F1']);
  });
});

describe('summarizeStores', () => {
  it('每店預覽人數與各類差異、提醒數', () => {
    const data = {
      month: '2027-01',
      prev_rows: [row('A1'), row('A2'), row('A3')],
      rows: [row('A1'), row('A3', { position: '店長' }), row('A4')],
      movements: [],
    };
    const init = [
      { store_id: S1, store_code: '0001', store_name: '一店', class: 'create', reminders: { pending_transfers: [{}, {}], on_leave: [{}] }, missing: [{}], manual: [] },
      { store_id: S2, store_code: '0002', store_name: '二店', class: 'error', error: 'x', reminders: {}, missing: [], manual: [] },
    ];
    const diffs = buildDiffsByStore(data, init);
    const [a, b] = summarizeStores(init, diffs);
    expect(a).toMatchObject({ store_code: '0001', class_label: '新建', count: 3, added: 1, removed: 1, status_changed: 0, position_changed: 1, reminders: 4 });
    expect(b).toMatchObject({ class_label: '錯誤', count: 0, error: 'x' });
    expect(reminderCount({ reminders: { a: [1], b: 'x' }, missing: [1, 2], manual: [1] })).toBe(4);
  });
});

describe('hqRosterForMonth', () => {
  const HQ = 'hq0000';
  const M = '2027-01';
  const master = (code: string, extra: Record<string, any> = {}) => ({ employee_code: code, employee_name: 'H' + code, current_position: '專員', staff_type: 'hq', store_id: HQ, start_date: '2020-01-01', is_active: true, department: '資訊部', ...extra });
  const hmv = (code: string, type: string, date: string, extra: Record<string, any> = {}) => mv(code, type, date, { store_id: HQ, ...extra });
  const run = (masters: any[], moves: any[], month = M) => hqRosterForMonth(masters, moves, month, HQ, '總部');
  const one = (rows: any[], code: string) => rows.find((r) => r.employee_code === code);

  it('沒有異動：主檔總部且到職日早於 1 號就整月在職，部門職位取主檔目前值', () => {
    const rows = run([master('H1')], []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ employee_code: 'H1', department: '資訊部', position: '專員', monthly_status: 'full_month', event_date: null });
  });
  it('主檔到職日在 1 號之後或已停用且沒有異動：不列', () => {
    expect(run([master('H1', { start_date: '2027-01-10' })], [])).toHaveLength(0);
    expect(run([master('H2', { is_active: false })], [])).toHaveLength(0);
  });
  it('到職日空白視為月初就在', () => {
    expect(run([master('H1', { start_date: null })], [])).toHaveLength(1);
  });
  it('當月新進到總部：列，狀態為到職，事件日期取異動日', () => {
    const rows = run([master('H1', { start_date: '2027-01-10' })], [hmv('H1', 'onboarding', '2027-01-10')]);
    expect(one(rows, 'H1')).toMatchObject({ monthly_status: 'new_hire', event_date: '2027-01-10' });
  });
  it('當月調入總部（主檔可能還是門市）：列，狀態為調入', () => {
    const m = master('H1', { staff_type: 'store', store_id: S1 });
    const rows = run([m], [mv('H1', 'onboarding', '2026-01-01'), hmv('H1', 'store_transfer', '2027-01-12')]);
    expect(one(rows, 'H1')).toMatchObject({ monthly_status: 'transferred_in', event_date: '2027-01-12' });
  });
  it('當月調出總部：列，狀態為調出；之後月份不再列', () => {
    const moves = [hmv('H1', 'onboarding', '2020-01-01'), mv('H1', 'store_transfer', '2027-01-20', { store_id: S1 })];
    expect(one(run([master('H1')], moves), 'H1')).toMatchObject({ monthly_status: 'transferred_out', event_date: '2027-01-20' });
    expect(run([master('H1')], moves, '2027-02')).toHaveLength(0);
  });
  it('當月離職：列，下個月不列', () => {
    const moves = [hmv('H1', 'resignation', '2027-01-15')];
    expect(one(run([master('H1')], moves), 'H1')).toMatchObject({ monthly_status: 'resigned', event_date: '2027-01-15' });
    expect(run([master('H1')], moves, '2027-02')).toHaveLength(0);
  });
  it('2 號以後留停：當月列為留停；之後月份不列', () => {
    const moves = [hmv('H1', 'leave_without_pay', '2027-01-02')];
    expect(one(run([master('H1')], moves), 'H1')).toMatchObject({ monthly_status: 'leave_of_absence', event_date: '2027-01-02' });
    expect(run([master('H1')], moves, '2027-02')).toHaveLength(0);
  });
  it('1 號留停視為月初不在：當月不列', () => {
    expect(run([master('H1')], [hmv('H1', 'leave_without_pay', '2027-01-01')])).toHaveLength(0);
  });
  it('留停後復職：復職當月列為留停復職，之後整月在職', () => {
    const moves = [hmv('H1', 'leave_without_pay', '2026-11-10'), hmv('H1', 'return_to_work', '2027-01-08')];
    expect(run([master('H1')], moves, '2026-12')).toHaveLength(0);
    expect(one(run([master('H1')], moves), 'H1')).toMatchObject({ monthly_status: 'leave_return', event_date: '2027-01-08' });
    expect(one(run([master('H1')], moves, '2027-02'), 'H1')).toMatchObject({ monthly_status: 'full_month' });
  });
  it('復職到門市（不是 0000）視為離開總部', () => {
    const moves = [hmv('H1', 'leave_without_pay', '2026-11-10'), mv('H1', 'return_to_work', '2027-01-08', { store_id: S1 })];
    expect(run([master('H1')], moves)).toHaveLength(0);
  });
  it('同日多筆依建立時間與 id 排序，取最後一筆', () => {
    const moves = [
      hmv('H1', 'leave_without_pay', '2027-01-05', { created_at: '2027-01-05T01:00:00Z', id: 'a' }),
      hmv('H1', 'return_to_work', '2027-01-05', { created_at: '2027-01-05T02:00:00Z', id: 'b' }),
    ];
    expect(one(run([master('H1')], moves), 'H1')).toMatchObject({ monthly_status: 'leave_return' });
  });
  it('異動晚於月底的不影響本月', () => {
    expect(one(run([master('H1')], [hmv('H1', 'resignation', '2027-02-03')]), 'H1')).toMatchObject({ monthly_status: 'full_month' });
  });
  it('主檔已是總部、當月才調入或新進且沒有更早的事件：月初不在，上月不列、差異是新增', () => {
    const masters = [master('H1', { start_date: '2020-01-01' }), master('H2', { start_date: null })];
    const moves = [hmv('H1', 'store_transfer', '2027-01-15', { old_value: '某門市' }), hmv('H2', 'onboarding', '2027-01-10')];
    expect(run(masters, moves, '2026-12')).toHaveLength(0);
    const rows = run(masters, moves);
    const prev = run(masters, moves, '2026-12');
    const by = Object.fromEntries(buildStoreDiff(prev, rows, moves, { month: M, storeId: HQ }).map((r) => [r.employee_code, r]));
    expect(by.H1.changes).toEqual(['added']);
    expect(by.H1.monthly_status).toBe('transferred_in');
    expect(by.H2.changes).toEqual(['added']);
    expect(by.H2.cause_text).toBe('新進 2027-01-10');
  });
  it('總部名單接 buildStoreDiff：上月到本月的差異與來源', () => {
    const masters = [master('H1'), master('H2'), master('H3', { staff_type: 'store', store_id: S1 })];
    const moves = [hmv('H2', 'resignation', '2027-01-15'), hmv('H3', 'store_transfer', '2027-01-10')];
    const rows = run(masters, moves);
    const prev = run(masters, moves, '2026-12');
    const by = Object.fromEntries(buildStoreDiff(prev, rows, moves, { month: M, storeId: HQ }).map((r) => [r.employee_code, r]));
    expect(by.H1.changes).toEqual(['none']);
    expect(by.H2.changes).toEqual(['status']);
    expect(by.H2.cause_text).toBe('離職 2027-01-15');
    expect(by.H3.changes).toEqual(['added']);
    expect(by.H3.cause_text).toBe('調入本店 2027-01-10');
  });
});

describe('API 與畫面入口（原始碼檢查）', () => {
  const route = read('app/api/workspace/roster-preview/route.ts');
  it('權限只認管理員或 employees.roster_preview，其餘 403', () => {
    expect(route).toContain('ctx.isAdmin || ctx.has("employees.roster_preview")');
    expect(route.match(/new WorkspaceError\(403, "沒有名單預覽的權限"\)/g)).toHaveLength(2);
  });
  it('POST 檢查來源、maxDuration 120、忙碌回 409；門市只走分批 run_batch（不再呼叫整批的 163 函式），種子列只用在連鎖的第二個月', () => {
    expect(route).toContain('checkOrigin(request)');
    expect(route).toContain('export const maxDuration = 120');
    expect(route).toContain('WORKSPACE_BUSY');
    expect(route).toContain('workspace_roster_preview_batch');
    expect(route).not.toContain('workspace_roster_preview_month');
    expect(route).toContain('"run_batch"');
    expect(route).toContain('ROSTER_PREVIEW_MAX_STORES');
    expect(route).toContain('const isL2 = month === addMonths(L, 2)');
    expect(route).toContain('兩個月模式的第二個月必須帶種子列');
    expect(route).toContain('validateSeed');
    expect(route).toContain('body.full_rows === true && !isL1');
    // run_batch 不重跑 loadBase（只在總部那條路徑用）
    expect(route.slice(route.indexOf('// run_batch：'))).not.toContain('loadBase(');
  });
  it('員工管理頁掛名單預覽分頁，Monthly 預覽結果有看名單明細連結', () => {
    const emp = read('vue-workspace/src/pages/Employees.vue');
    expect(emp).toContain('data-testid="view-tab-preview"');
    expect(emp).toContain("api('roster-preview')");
    expect(read('vue-workspace/src/pages/Monthly.vue')).toContain('view: "preview", month');
  });
});

describe('審查後修正', () => {
  const HQ = 'hq0000';
  const master = { employee_code: 'Z1', employee_name: 'Z', current_position: '專員', staff_type: 'hq', store_id: HQ, start_date: '2020-01-01', is_active: false, department: '財務部' };
  it('總部：主檔已停用但當月有離職事件，月初視為在總部，當月列為離職', () => {
    const rows = hqRosterForMonth([master], [mv('Z1', 'resignation', '2027-01-15', { store_id: HQ })], '2027-01', HQ, '總部');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ monthly_status: 'resigned', event_date: '2027-01-15' });
  });
  it('總部：主檔已停用且完全沒有事件才排除', () => {
    expect(hqRosterForMonth([master], [], '2027-01', HQ, '總部')).toHaveLength(0);
  });
  it('初始化失敗的門市不算差異（不會整家被當成移除）', () => {
    const data = { month: '2027-01', prev_rows: [row('A1'), row('A2')], rows: [], movements: [] };
    const init = [{ store_id: S1, store_code: '1', store_name: 'x', class: 'error', error: 'boom', reminders: {}, missing: [], manual: [] }];
    const diffs = buildDiffsByStore(data, init);
    expect(diffs[S1]).toEqual([]);
    expect(summarizeStores(init, diffs)[0]).toMatchObject({ removed: 0, count: 0, error: 'boom' });
  });
  it('造成的異動：事件門市是本店的優先，沒有再退回別店的', () => {
    const cur = [row('G1'), row('G2')];
    const moves = [
      mv('G1', 'onboarding', '2027-01-02', { store_id: S2 }),
      mv('G1', 'return_to_work', '2027-01-03', { store_id: S2 }),
      mv('G1', 'onboarding', '2026-12-20', { store_id: S1 }),
      mv('G2', 'onboarding', '2027-01-09', { store_id: S2 }),
    ];
    const by = Object.fromEntries(buildStoreDiff([], cur, moves, { month: '2027-01', storeId: S1 }).map((r) => [r.employee_code, r]));
    expect(by.G1.cause_text).toBe('新進 2026-12-20');
    expect(by.G2.cause_text).toBe('新進 2027-01-09');
  });
});

describe('總部名單的調店用詞', () => {
  it('hq=true 時調入、調出 0000 寫「調入總部」「調出總部」；門市維持「調入本店」「調出」', () => {
    const HQ = 'hq-0000';
    const prev = [row('T2', { store_id: HQ })];
    const cur = [row('T1', { store_id: HQ })];
    const moves = [mv('T1', 'store_transfer', '2027-01-12', { store_id: HQ }), mv('T2', 'store_transfer', '2027-01-15', { store_id: S1 })];
    const hq = Object.fromEntries(buildStoreDiff(prev, cur, moves, { month: '2027-01', storeId: HQ, hq: true }).map((r) => [r.employee_code, r]));
    expect(hq.T1.cause_text).toBe('調入總部 2027-01-12');
    expect(hq.T2.cause_text).toBe('調出總部 2027-01-15');
    const st = Object.fromEntries(buildStoreDiff(prev, cur, moves, { month: '2027-01', storeId: HQ }).map((r) => [r.employee_code, r]));
    expect(st.T1.cause_text).toBe('調入本店 2027-01-12');
    expect(st.T2.cause_text).toBe('調出 2027-01-15');
  });
});


// ---------------------------------------------------------------- 分批執行
const ref = (n: number): StoreRef => ({ id: `s${n}`, store_code: `S${String(n).padStart(2, '0')}`, store_name: `門市${n}` });
const refs = (n: number) => Array.from({ length: n }, (_, i) => ref(i + 1));

describe('splitBatches', () => {
  it('依傳入順序切批，最後一批可以較少', () => {
    const out = splitBatches(refs(19), 8);
    expect(out.map((b) => b.length)).toEqual([8, 8, 3]);
    expect(out.flat().map((s) => s.id)).toEqual(refs(19).map((s) => s.id));
  });
  it('預設批次大小不超過資料庫上限；61 家切 8 批；空清單回空', () => {
    expect(ROSTER_PREVIEW_BATCH_SIZE).toBeLessThanOrEqual(ROSTER_PREVIEW_MAX_STORES);
    expect(ROSTER_PREVIEW_BATCH_SIZE).toBe(6);
    expect(splitBatches(refs(61))).toHaveLength(Math.ceil(61 / ROSTER_PREVIEW_BATCH_SIZE));
    expect(splitBatches([])).toEqual([]);
  });
  it('要求的批次大小超過上限時壓到上限、小於 1 時當 1', () => {
    expect(splitBatches(refs(30), 99)[0]).toHaveLength(ROSTER_PREVIEW_MAX_STORES);
    expect(splitBatches(refs(3), 0)).toHaveLength(3);
  });
});

describe('seedRowsForBatch（兩個月模式第二階段的種子列）', () => {
  const l1 = [
    row('A1', { store_id: 's1' }), row('A2', { store_id: 's1' }),
    row('B1', { store_id: 's2' }),
    row('C1', { store_id: 's3' }), // 無關
    row('D1', { store_id: 's4' }), // s2 的搬遷來源
    row('X1', { store_id: 's1' }), row('X1', { store_id: 's5' }), // 本批有列、別店也有（跨店支援）
    row('Y1', { store_id: 's5' }), row('Y1', { store_id: 's6' }), // 別批別店都有：兩家以上門市有列的人
    row(' a1 ', { store_id: 's7' }), // 員編重疊（大小寫、空白）
  ];
  it('帶這批門市、來源門市、員編重疊的列，以及上月在兩家以上門市有列的人的所有列', () => {
    const seed = seedRowsForBatch(l1, ['s1', 's2'], { s2: 's4' });
    const key = (r: any) => `${r.store_id}:${String(r.employee_code).trim()}`;
    expect(seed.map(key).sort()).toEqual(['s1:A1', 's1:A2', 's1:X1', 's2:B1', 's4:D1', 's5:X1', 's5:Y1', 's6:Y1', 's7:a1'].sort());
  });
  it('跟這批無關、也只在一家門市有列的人不帶', () => {
    const seed = seedRowsForBatch(l1, ['s3'], {});
    expect(seed.map((r: any) => r.employee_code.trim())).toContain('C1');
    expect(seed.map((r: any) => r.employee_code.trim())).not.toContain('B1');
    expect(seed.map((r: any) => r.employee_code.trim())).not.toContain('D1');
  });
  it('沒有上月列時回空', () => {
    expect(seedRowsForBatch([], ['s1'], {})).toEqual([]);
  });
});

describe('validateSeed', () => {
  const ok = { year_month: '2027-01', store_id: '11111111-1111-4111-8111-111111111111', employee_code: 'A1' };
  it('只接受上個月、uuid 門市、有員編的列', () => {
    expect(validateSeed([ok], '2027-02')).toBeNull();
    expect(validateSeed(null, '2027-02')).toBeNull();
    expect(validateSeed([{ ...ok, year_month: '2027-02' }], '2027-02')).toBe('種子列月份不正確');
    expect(validateSeed([{ ...ok, store_id: 'x' }], '2027-02')).toBe('種子列門市不正確');
    expect(validateSeed([{ ...ok, employee_code: ' ' }], '2027-02')).toBe('種子列員編不正確');
    expect(validateSeed('abc', '2027-02')).toBe('種子列格式不正確');
    expect(validateSeed([1], '2027-02')).toBe('種子列格式不正確');
  });
  it('跨年：2027-01 的上個月是 2026-12', () => {
    expect(validateSeed([{ ...ok, year_month: '2026-12' }], '2027-01')).toBeNull();
  });
});

// 造一批結果：stores 是這批的 init 結果，rowsOf 是這批本月名單（員編 → 狀態）
const payload = (
  ids: number[],
  rowsOf: Record<number, Record<string, any>[]>,
  o: { pre?: [string, string][]; xs?: Record<string, number>; reminders?: Record<number, any>; klass?: Record<number, string> } = {},
): BatchPayload => {
  const initStores = ids.map((n) => ({ ...ref(n), store_id: `s${n}`, class: o.klass?.[n] || 'create', reminders: o.reminders?.[n] || { dual_conflict: [] }, missing: [], manual: [] }));
  const rows = ids.flatMap((n) => (rowsOf[n] || []).map((r) => row(r.employee_code, { store_id: `s${n}`, ...r })));
  return {
    month: '2027-01', prev_month: '2026-12', generated_at: '2027-01-01T00:00:00.000Z',
    init: { stores: initStores }, rows, diffs: buildDiffsByStore({ month: '2027-01', rows, prev_rows: [], movements: [] }, initStores),
    pre_existing: o.pre || [], xs_prev: o.xs || {}, stores: [],
  };
};
const dual = (merged: ReturnType<typeof mergeBatches>, n: number) => (merged.init_stores.find((s) => s.store_id === `s${n}`).reminders.dual_conflict as any[]).map((x) => `${x.code}:${x.note}`).sort();
const CABAN = '同月在多家門市有列（卡班）';

describe('mergeBatches：跨批「同月在多家門市有列」提醒補算（做到與整批一致）', () => {
  it('同一個人在不同批的兩家門市都有新建列：代號較後的那家補上卡班提醒，較前的不補（整批時先處理的店看不到後面）', () => {
    const merged = mergeBatches({ order: refs(2), batches: [payload([1], { 1: [{ employee_code: 'E1' }] }), payload([2], { 2: [{ employee_code: 'E1' }] })] });
    expect(dual(merged, 1)).toEqual([]);
    expect(dual(merged, 2)).toEqual([`E1:${CABAN}`]);
    expect(merged.summary.find((s) => s.store_id === 's2')!.reminders).toBe(1);
    expect(merged.summary.find((s) => s.store_id === 's1')!.reminders).toBe(0);
  });
  it('三家分三批：第二家補一次、第三家也補（算入前面所有新建的店）', () => {
    const merged = mergeBatches({ order: refs(3), batches: [1, 2, 3].map((n) => payload([n], { [n]: [{ employee_code: 'E1' }] })) });
    expect(dual(merged, 1)).toEqual([]);
    expect(dual(merged, 2)).toEqual([`E1:${CABAN}`]);
    expect(dual(merged, 3)).toEqual([`E1:${CABAN}`]);
  });
  it('同一批裡的店由資料庫自己處理，不重複補（原提醒保持不變）', () => {
    const own = { dual_conflict: [{ code: 'E1', name: 'NE1', note: CABAN }] };
    const merged = mergeBatches({ order: refs(2), batches: [payload([1, 2], { 1: [{ employee_code: 'E1' }], 2: [{ employee_code: 'E1' }] }, { reminders: { 2: own } })] });
    expect(dual(merged, 1)).toEqual([]);
    expect(dual(merged, 2)).toEqual([`E1:${CABAN}`]);
  });
  it('「原本就有」的列資料庫已經算過，不再補（pre_existing）', () => {
    const merged = mergeBatches({
      order: refs(2),
      batches: [payload([1], { 1: [{ employee_code: 'E1' }] }, { pre: [['s1', 'E1']] }), payload([2], { 2: [{ employee_code: 'E1' }] })],
    });
    expect(dual(merged, 2)).toEqual([]); // 第二批的資料庫看得到第一家原本就有的列，已經會自己提醒；這裡的測資沒帶那筆，代表不由前端補
  });
  it('批次先後不同（後面的店先做完）：仍依門市代號順序，只有代號較後的那家補提醒', () => {
    const merged = mergeBatches({ order: refs(2), batches: [payload([2], { 2: [{ employee_code: 'E1' }] }), payload([1], { 1: [{ employee_code: 'E1' }] })] });
    expect(dual(merged, 1)).toEqual([]);
    expect(dual(merged, 2)).toEqual([`E1:${CABAN}`]);
  });
  it('結果與批次先後無關：重試時失敗的門市較晚補跑，仍依門市代號順序補算', () => {
    const a = payload([1], { 1: [{ employee_code: 'E1' }] });
    const b = payload([2], { 2: [{ employee_code: 'E1' }] });
    const m1 = mergeBatches({ order: refs(2), batches: [a, b] });
    const m2 = mergeBatches({ order: refs(2), batches: [b, a] });
    expect(m1.init_stores).toEqual(m2.init_stores);
  });
  it('提醒說明：雙店長、上月兩店跨店支援天數相同、其餘卡班；原本已有的同員編提醒被換成正確說明（不重複）', () => {
    const rows1 = [{ employee_code: 'E1' }, { employee_code: 'E2' }, { employee_code: 'E3' }];
    const rows2 = [{ employee_code: 'E1', monthly_status: 'dual_store_manager', is_dual_position: true }, { employee_code: 'E2' }, { employee_code: 'E3' }];
    const merged = mergeBatches({
      order: refs(2),
      batches: [
        payload([1], { 1: rows1 }),
        payload([2], { 2: rows2 }, { xs: { E2: 2 }, reminders: { 2: { dual_conflict: [{ code: 'E1', name: 'NE1', note: '標示雙職' }] } } }),
      ],
    });
    expect(dual(merged, 2)).toEqual([`E1:擔任雙店長`, `E2:跨店支援兩店天數相同，請總部確認主店`, `E3:${CABAN}`]);
  });
  it('不改到輸入的結果（純函式）', () => {
    const a = payload([1], { 1: [{ employee_code: 'E1' }] });
    const b = payload([2], { 2: [{ employee_code: 'E1' }] });
    const before = JSON.stringify([a, b]);
    mergeBatches({ order: refs(2), batches: [a, b] });
    expect(JSON.stringify([a, b])).toBe(before);
  });
});

describe('mergeBatches：失敗的批次', () => {
  it('失敗門市標成 failed、帶錯誤訊息、沒有差異，不算移除；成功的批次照常', () => {
    const a = payload([1], { 1: [{ employee_code: 'E1' }] });
    const merged = mergeBatches({ order: refs(3), batches: [a], failed: [{ store_ids: ['s2', 's3'], error: '這一批門市計算逾時' }] });
    expect(merged.init_stores.map((s) => s.class)).toEqual(['create', 'failed', 'failed']);
    expect(merged.diffs.s2).toEqual([]);
    expect(merged.failed_store_ids).toEqual(['s2', 's3']);
    const f = merged.summary.find((s) => s.store_id === 's2')!;
    expect(f).toMatchObject({ class: 'failed', class_label: '失敗', count: 0, removed: 0, added: 0, error: '這一批門市計算逾時' });
  });
  it('初始化回 class=error 的門市不算差異（不是全員移除），也不參與跨批補算', () => {
    const prev = [row('P1', { store_id: 's1' }), row('P2', { store_id: 's1' })];
    const initStores = [{ ...ref(1), store_id: 's1', class: 'error', error: 'boom', reminders: {}, missing: [], manual: [] }];
    const b: BatchPayload = { ...payload([1], {}), init: { stores: initStores }, diffs: buildDiffsByStore({ month: '2027-01', rows: [], prev_rows: prev, movements: [] }, initStores) };
    const merged = mergeBatches({ order: refs(1), batches: [b] });
    expect(merged.diffs.s1).toEqual([]);
    expect(merged.summary[0]).toMatchObject({ class: 'error', removed: 0, error: 'boom' });
  });
});

describe('advanceRun：分批流程', () => {
  /** 假 API：記錄呼叫順序與同時進行數；可指定哪些呼叫要失敗（依門市代號）。 */
  function fakeApi(opts: { failOn?: (req: BatchRequest, n: number) => string | null; all?: StoreRef[] } = {}) {
    const calls: BatchRequest[] = [];
    let inflight = 0;
    let maxInflight = 0;
    const call = async (req: BatchRequest): Promise<BatchPayload> => {
      calls.push(req);
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 1));
      inflight--;
      const err = opts.failOn?.(req, calls.length);
      if (err) throw new Error(err);
      const ids = req.stores.map((id) => Number(id.slice(1)));
      const p = payload(ids, Object.fromEntries(ids.map((n) => [n, [{ employee_code: `E${n}` }]])));
      p.month = req.month;
      p.stores = ids.map((n) => ({ id: `s${n}`, store_code: ref(n).store_code, store_name: ref(n).store_name, source_store_id: n === 2 ? 's9' : null }));
      if (req.full_rows) p.full_rows = ids.map((n) => row(`E${n}`, { store_id: `s${n}`, year_month: req.month }));
      return p;
    };
    return { call, calls, maxInflight: () => maxInflight };
  }
  const all = refs(20);

  it('單月模式：依序一批一批做（不並行），進度第 n／N 批並列出門市代碼，最後合併成完整總表', async () => {
    const api = fakeApi();
    const seen: any[] = [];
    const st = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all }), { call: api.call, onProgress: (p) => seen.push(p), batchSize: 8 });
    expect(st.phase).toBe('done');
    expect(api.calls.map((c) => c.stores.length)).toEqual([8, 8, 4]);
    expect(api.calls.every((c) => c.month === '2027-01' && !c.seed && !c.full_rows)).toBe(true);
    expect(api.maxInflight()).toBe(1);
    expect(seen.map((p) => `${p.batch}/${p.total}`)).toEqual(['1/3', '2/3', '3/3']);
    expect(seen[0]).toMatchObject({ phase: 1, phases: 1, month: '2027-01', codes: ['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08'] });
    const res = assembleRun(st)!;
    expect(res.summary).toHaveLength(20);
    expect(res.complete).toBe(true);
    expect(res.failed_store_ids).toEqual([]);
  });

  it('只選一家門市：只送一批、一家', async () => {
    const api = fakeApi();
    const st = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: [all[4]] }), { call: api.call });
    expect(api.calls).toEqual([{ month: '2027-01', base: '2026-12', stores: ['s5'] }]);
    expect(assembleRun(st)!.summary).toHaveLength(1);
  });

  it('兩個月模式：第一階段用上個月做完「全部門市」並要完整列；第二階段只做選取門市，每批帶種子列', async () => {
    const api = fakeApi();
    const seen: any[] = [];
    const sel = [all[2], all[3]];
    const st = await advanceRun(newRun({ month: '2027-02', chain: true, all, selected: sel }), { call: api.call, onProgress: (p) => seen.push(p), batchSize: 8 });
    expect(st.phase).toBe('done');
    const stage1 = api.calls.filter((c) => c.month === '2027-01');
    const stage2 = api.calls.filter((c) => c.month === '2027-02');
    expect(stage1.map((c) => c.stores.length)).toEqual([8, 8, 4]);
    expect(stage1.every((c) => c.full_rows === true && !c.seed)).toBe(true);
    expect(stage2).toHaveLength(1);
    expect(stage2[0].stores).toEqual(['s3', 's4']);
    expect(api.calls.indexOf(stage2[0])).toBe(3); // 第一階段全部做完才開始第二階段
    expect(stage2[0].full_rows).toBeUndefined();
    const seed = stage2[0].seed!;
    expect(seed.map((r: any) => r.store_id).sort()).toEqual(['s3', 's4']);
    expect(seen.map((p) => `${p.phase}/${p.phases}:${p.month}:${p.batch}/${p.total}`)).toEqual(['1/2:2027-01:1/3', '1/2:2027-01:2/3', '1/2:2027-01:3/3', '2/2:2027-02:1/1']);
    expect(assembleRun(st)!.chained).toBe(true);
  });

  it('兩個月模式的種子列包含搬遷來源門市（來源資訊來自第一階段各批回傳的 stores）', async () => {
    const api = fakeApi();
    const sel = [all[1]]; // s2 的來源是 s9（假 API 這樣回）
    await advanceRun(newRun({ month: '2027-02', chain: true, all, selected: sel }), { call: api.call, batchSize: 8 });
    const stage2 = api.calls.find((c) => c.month === '2027-02')!;
    expect(stage2.seed!.map((r: any) => r.store_id).sort()).toEqual(['s2', 's9']);
  });

  it('某批失敗：那幾家標成失敗、其他批完成；重試只補失敗的門市，已成功的批次不重做', async () => {
    let failOnce = true;
    const api = fakeApi({ failOn: (req) => (failOnce && req.stores.includes('s9') ? ((failOnce = false), '找不到指定的門市') : null) });
    const first = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all }), { call: api.call, batchSize: 8 });
    expect(first.phase).toBe('main');
    expect(failedStoreIds(first)).toEqual(['s9', 's10', 's11', 's12', 's13', 's14', 's15', 's16']);
    const partial = assembleRun(first)!;
    expect(partial.complete).toBe(false);
    expect(partial.summary.filter((s) => s.class === 'failed')).toHaveLength(8);
    expect(partial.summary.filter((s) => s.class === 'failed').every((s) => s.removed === 0 && s.count === 0 && s.error?.includes('找不到指定的門市'))).toBe(true);
    api.calls.length = 0;
    const second = await advanceRun(first, { call: api.call, batchSize: 8 });
    expect(api.calls.map((c) => c.stores)).toEqual([['s9', 's10', 's11', 's12'], ['s13', 's14', 's15', 's16']]); // 只重做失敗那批，且從一半的批次大小開始送
    expect(second.phase).toBe('done');
    expect(failedStoreIds(second)).toEqual([]);
    const done = assembleRun(second)!;
    expect(done.summary.every((s) => s.class === 'create')).toBe(true);
    expect(done.summary).toHaveLength(20);
  });

  it('兩個月模式第一階段有批次失敗：停在第一階段、不開始第二階段、沒有總表；重試成功後才繼續', async () => {
    let fail = true;
    const api = fakeApi({ failOn: (req) => (fail && req.month === '2027-01' && req.stores.includes('s9') ? '服務錯誤' : null) });
    const first = await advanceRun(newRun({ month: '2027-02', chain: true, all, selected: [all[0]] }), { call: api.call, batchSize: 8 });
    expect(first.phase).toBe('stage1');
    expect(api.calls.some((c) => c.month === '2027-02')).toBe(false);
    expect(assembleRun(first)).toBeNull();
    expect(failedStoreIds(first)).toHaveLength(8);
    fail = false;
    api.calls.length = 0;
    const second = await advanceRun(first, { call: api.call, batchSize: 8 });
    expect(api.calls[0]).toMatchObject({ month: '2027-01', full_rows: true });
    expect(api.calls[0].stores).toHaveLength(4); // 只補失敗那批，從一半的批次大小開始
    expect(api.calls.filter((c) => c.month === '2027-01')).toHaveLength(2);
    expect(second.phase).toBe('done');
    expect(assembleRun(second)!.summary).toHaveLength(1);
  });

  it('兩個月模式第二階段某批失敗：該批門市標失敗，重試時種子列重新帶', async () => {
    let fail = true;
    const api = fakeApi({ failOn: (req) => (fail && req.month === '2027-02' ? '找不到指定的門市' : null) });
    const first = await advanceRun(newRun({ month: '2027-02', chain: true, all, selected: [all[0], all[1]] }), { call: api.call, batchSize: 8 });
    expect(first.phase).toBe('main');
    expect(assembleRun(first)!.summary.map((s) => s.class)).toEqual(['failed', 'failed']);
    fail = false;
    api.calls.length = 0;
    const second = await advanceRun(first, { call: api.call, batchSize: 8 });
    expect(api.calls).toHaveLength(1); // 第一階段已完整，不重做
    expect(api.calls[0].seed?.length).toBeGreaterThan(0);
    expect(second.phase).toBe('done');
  });

  it('shouldStop 為真時在批次之間停下', async () => {
    const api = fakeApi();
    let n = 0;
    const st = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all }), { call: api.call, batchSize: 8, shouldStop: () => n++ >= 1 });
    expect(api.calls).toHaveLength(1);
    expect(st.phase).toBe('main');
  });
});

describe('advanceRun：自動拆批、第一階段單店錯誤', () => {
  const all = refs(20);
  const mk = (failIf: (req: BatchRequest) => string | null, extra?: (p: BatchPayload, req: BatchRequest) => void) => {
    const calls: BatchRequest[] = [];
    const call = async (req: BatchRequest): Promise<BatchPayload> => {
      calls.push(req);
      const err = failIf(req);
      if (err) throw new Error(err);
      const ids = req.stores.map((id) => Number(id.slice(1)));
      const p = payload(ids, Object.fromEntries(ids.map((n) => [n, [{ employee_code: `E${n}` }]])));
      p.month = req.month;
      p.stores = ids.map((n) => ({ id: `s${n}`, store_code: ref(n).store_code, store_name: ref(n).store_name, source_store_id: null }));
      if (req.full_rows) p.full_rows = ids.map((n) => row(`E${n}`, { store_id: `s${n}`, year_month: req.month }));
      extra?.(p, req);
      return p;
    };
    return { calls, call };
  };

  it('逾時的批次對半拆開各送一次；拆到 1 家還失敗才標失敗，其他家照常完成', async () => {
    const api = mk((req) => (req.stores.includes('s3') ? '這一批門市計算逾時，請按「重試失敗的門市」' : null));
    const seen: string[][] = [];
    const st = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all.slice(0, 6) }), { call: api.call, batchSize: 6, onProgress: (p) => seen.push(p.codes) });
    expect(api.calls.map((c) => c.stores.length)).toEqual([6, 3, 2, 1, 3]); // 6 → 3+3；前 3 → 2+1（s3 單獨失敗）；後 3 成功
    expect(failedStoreIds(st)).toEqual(['s3']);
    const res = assembleRun(st)!;
    expect(res.summary.map((x) => x.class)).toEqual(['create', 'create', 'failed', 'create', 'create', 'create']);
  });
  it('不是逾時類的錯誤（例如找不到門市）不拆批，整批標失敗', async () => {
    const api = mk(() => '找不到指定的門市');
    const st = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all.slice(0, 6) }), { call: api.call, batchSize: 6 });
    expect(api.calls).toHaveLength(1);
    expect(failedStoreIds(st)).toHaveLength(6);
  });
  it('資源不足、503 狀態碼也算可拆批；單店批次失敗不拆', async () => {
    const e503: any = new Error('x');
    e503.status = 503;
    expect(isRetriableBatchError(e503)).toBe(true);
    expect(isRetriableBatchError(new Error('資料庫暫時資源不足（鎖空間）'))).toBe(true);
    expect(isRetriableBatchError(new Error('月份格式不正確'))).toBe(false);
    const api = mk(() => '逾時');
    const st = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: [all[0]] }), { call: api.call });
    expect(api.calls).toHaveLength(1);
    expect(failedStoreIds(st)).toEqual(['s1']);
  });
  it('重試失敗的門市從一半的批次大小開始送', async () => {
    let fail = true;
    const api = mk((req) => (fail && req.stores.length === 1 ? '找不到指定的門市' : null));
    const first = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all.slice(0, 6) }), { call: api.call, batchSize: 6 });
    // 6 家一批、非逾時類錯誤不拆 → 這裡讓整批通過、改測單店失敗後重試
    expect(first.phase).toBe('done');
    fail = false;
    const st = newRun({ month: '2027-01', chain: false, all, selected: all.slice(0, 6) });
    const bad = mk(() => '找不到指定的門市');
    const failed = await advanceRun(st, { call: bad.call, batchSize: 6 });
    api.calls.length = 0;
    await advanceRun(failed, { call: api.call, batchSize: 6 });
    expect(api.calls.map((c) => c.stores.length)).toEqual([3, 3]);
  });
  it('每一批的請求都帶基準月 base：單月＝month 的上一個月，兩個月＝month 往前兩個月（第一階段也是）', async () => {
    const a = mk(() => null);
    await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: [all[0]] }), { call: a.call });
    expect(a.calls.map((c) => c.base)).toEqual(['2026-12']);
    const b = mk(() => null);
    await advanceRun(newRun({ month: '2027-02', chain: true, all: all.slice(0, 2), selected: [all[0]] }), { call: b.call });
    expect(b.calls.map((c) => `${c.month}:${c.base}`)).toEqual(['2027-01:2026-12', '2027-02:2026-12']);
  });
  it('第一階段有門市回 class=error：放進第一階段失敗清單、停在第一階段，不帶空的上月進第二階段；重試成功後才繼續', async () => {
    let bad = true;
    const api = mk(
      () => null,
      (p, req) => {
        if (bad && req.month === '2027-01' && req.stores.includes('s2')) p.init.stores = p.init.stores.map((s: any) => (s.store_id === 's2' ? { ...s, class: 'error', error: 'boom' } : s));
      },
    );
    const first = await advanceRun(newRun({ month: '2027-02', chain: true, all: all.slice(0, 4), selected: [all[0]] }), { call: api.call, batchSize: 6 });
    expect(first.phase).toBe('stage1');
    expect(first.stage1_failed).toEqual([{ store_ids: ['s2'], error: '初始化錯誤：boom' }]);
    expect(api.calls.some((c) => c.month === '2027-02')).toBe(false);
    expect(assembleRun(first)).toBeNull();
    bad = false;
    api.calls.length = 0;
    const second = await advanceRun(first, { call: api.call, batchSize: 6 });
    expect(api.calls[0]).toMatchObject({ month: '2027-01', stores: ['s2'] }); // 只重做出錯那家
    expect(second.phase).toBe('done');
    expect(second.stage1_failed).toEqual([]);
  });
  it('停下（shouldStop）時保留這一輪新發生的失敗，不丟掉', async () => {
    const api = mk((req) => (req.stores.includes('s1') ? '找不到指定的門市' : null));
    let n = 0;
    const st = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all.slice(0, 12) }), { call: api.call, batchSize: 6, shouldStop: () => n++ >= 1 });
    expect(api.calls).toHaveLength(1);
    expect(failedStoreIds(st)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
  });
});

describe('validateSeed：重複列', () => {
  it('同一家門市同一員編（不分大小寫、空白）重複就拒絕；不同門市同員編可以', () => {
    const a = { year_month: '2027-01', store_id: '11111111-1111-4111-8111-111111111111', employee_code: 'A1' };
    const b = { ...a, store_id: '22222222-2222-4222-8222-222222222222' };
    expect(validateSeed([a, b], '2027-02')).toBeNull();
    expect(validateSeed([a, { ...a, employee_code: ' a1 ' }], '2027-02')).toBe('種子列有同一家門市同一員編的重複列');
  });
});
