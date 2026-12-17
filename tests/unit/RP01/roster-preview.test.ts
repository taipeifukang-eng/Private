import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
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
  it('POST 檢查來源、maxDuration 120、忙碌回 409、連鎖只用在第二個月', () => {
    expect(route).toContain('checkOrigin(request)');
    expect(route).toContain('export const maxDuration = 120');
    expect(route).toContain('WORKSPACE_BUSY');
    expect(route).toContain('p_chain: target.chain');
    expect(route).toContain('workspace_roster_preview_month');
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
