import { describe, expect, it } from 'vitest';
import {
  LIST_HEADERS, buildSection, candidateMonths, exportRows, filterSections, hasLeft, listMonths, movementText, previewOutcome, relatedMovements, sectionTitle, sortRows, sortSections, startDates,
} from '../../../lib/workspace/store-roster-list';
import { advanceRun, hqRosterForMonth, newRun, type BatchPayload, type BatchRequest } from '../../../lib/workspace/roster-preview';

const store = { id: 's1', store_code: '0001', store_name: '富康一店', short_name: '一店' };
const mv = (code: string, type: string, date: string, o: Record<string, string> = {}) => ({ employee_code: code, movement_type: type, movement_date: date, store_id: 's1', ...o });

describe('月份', () => {
  it('已初始化只取基準月往回有資料的 12 個，預覽月份排最前', () => {
    const data = candidateMonths('2026-11');
    expect(data).toHaveLength(12);
    expect(data.at(-1)).toBe('2025-12');
    const out = listMonths([...data, '2027-01'], '2026-11', ['2026-12', '2027-01']);
    expect(out.slice(0, 2)).toEqual([{ month: '2027-01', initialized: false }, { month: '2026-12', initialized: false }]);
    expect(out.filter((m) => m.initialized)).toHaveLength(12);
    expect(out[2].month).toBe('2026-11');
    expect(out.at(-1)!.month).toBe('2025-12');
  });
});

describe('入職日期', () => {
  it('在職列優先，沒有在職列取最新一列', () => {
    const map = startDates([
      { employee_code: 'a1', start_date: '2010-01-01', is_active: false, created_at: '2026-05-01' },
      { employee_code: 'A1', start_date: '2019-03-02', is_active: true, created_at: '2020-01-01' },
      { employee_code: 'B1', start_date: '2001-01-01', is_active: false, created_at: '2001-01-01' },
      { employee_code: 'B1', start_date: '2015-01-01', is_active: false, created_at: '2015-01-01' },
      { employee_code: 'C1', start_date: null, is_active: true },
    ]);
    expect(Object.fromEntries(map)).toEqual({ A1: '2019-03-02', B1: '2015-01-01', C1: '' });
  });
});

describe('異動', () => {
  const moves = [
    mv('A', 'promotion', '2026-11-05', { old_value: '專員', new_value: '組長' }),
    mv('A', 'resignation', '2026-10-30'),
    mv('A', 'onboarding', '2026-11-01', { store_id: 'other' }),
    mv('A', 'store_transfer', '2026-11-15', { store_id: 's2', old_value: '富康一店', new_value: '富康二店' }),
    mv('B', 'resignation', '2026-11-20'),
  ];
  it('只取當月、此人、此店（含從本店調出）', () => {
    expect(relatedMovements(moves, 'a', store, '2026-11').map((m) => m.movement_type)).toEqual(['promotion', 'store_transfer']);
  });
  it('文字：類型中文、日期、職位變化、調入調出', () => {
    expect(movementText(moves[0], store)).toBe('升職 2026-11-05（專員 → 組長）');
    expect(movementText(moves[3], store)).toBe('調店 2026-11-15（調出至 富康二店）');
    expect(movementText(mv('A', 'store_transfer', '2026-11-02', { old_value: '富康二店' }), store)).toBe('調店 2026-11-02（調入，原 富康二店）');
    expect(movementText(moves[4], store)).toBe('離職 2026-11-20');
  });
  it('離職或調出才淡灰；調出後又調回不算', () => {
    expect(hasLeft('full_month', [moves[4]], store)).toBe(true);
    expect(hasLeft('full_month', [moves[3]], store)).toBe(true);
    expect(hasLeft('resigned', [], store)).toBe(true);
    expect(hasLeft('transferred_out', [], store)).toBe(true);
    expect(hasLeft('leave_of_absence', [mv('A', 'leave_without_pay', '2026-11-03')], store)).toBe(false);
    expect(hasLeft('full_month', [moves[3], mv('A', 'store_transfer', '2026-11-25', { old_value: '富康二店' })], store)).toBe(false);
  });
});

describe('排序、段落、搜尋、匯出', () => {
  const rows = [
    { employee_code: 'e1', employee_name: '甲', position: '新人', newbie_level: '一階新人', employment_type: 'part_time', store_id: 's1' },
    { employee_code: 'E2', employee_name: '乙', position: '店長', is_pharmacist: true, employment_type: 'full_time' },
    { employee_code: 'E4', employee_name: '丁', position: '專員' },
    { employee_code: 'E3', employee_name: '丙', position: '專員' },
    { employee_code: 'E5', employee_name: '戊', position: '兼職助理' },
    { employee_code: 'E6', employee_name: '己', position: '行政', newbie_level: '過階行政' },
  ];
  const section = buildSection(store, rows, { month: '2026-11', movements: [], starts: new Map([['E2', '2019-03-02']]) });
  const hq = buildSection({ id: 'h', store_code: '0000', store_name: '總部' }, [], { month: '2026-11', movements: [], starts: new Map(), hq: true, estimated: true });

  it('職位高到低、同職位依員編；欄位值', () => {
    expect(section.rows.map((r) => r.employee_code)).toEqual(['E2', 'E3', 'E4', 'E1', 'E6', 'E5']);
    expect(section.rows[0]).toMatchObject({ start_date: '2019-03-02', employment: '正職', pharmacist: '藥師', level: '', left: false });
    expect(section.rows[3]).toMatchObject({ employment: '兼職', pharmacist: '', level: '一階新人' });
    expect(sortRows([{ position: '新人', level: '未過階新人', employee_code: 'a' }, { position: '新人', level: '二階新人', employee_code: 'b' }]).map((r) => r.employee_code)).toEqual(['b', 'a']);
  });
  it('標題用簡稱，沒有簡稱用全名；總部最後', () => {
    expect(sectionTitle(section)).toBe('0001 一店（6 人）');
    expect(sectionTitle(hq)).toBe('0000 總部（0 人）');
    expect(sortSections([hq, section]).map((s) => s.store_code)).toEqual(['0001', '0000']);
    // 使用者決定：標題人數不含淡灰的當月離職、調出
    const withLeft = { ...section, rows: section.rows.map((r, i) => ({ ...r, left: i < 2 })) };
    expect(sectionTitle(withLeft)).toBe('0001 一店（4 人）');
    expect(sectionTitle(filterSections([withLeft], 'e3')[0])).toBe('0001 一店（4 人）');
  });
  it('搜尋只留下有符合人員的段落，人數仍是該店總數', () => {
    expect(filterSections([section, hq], '')).toHaveLength(2);
    const hit = filterSections([section, hq], ' e3 ');
    expect(hit).toHaveLength(1);
    expect(hit[0].rows.map((r) => r.employee_name)).toEqual(['丙']);
    expect(sectionTitle(hit[0])).toBe('0001 一店（6 人）');
    expect(filterSections([section, hq], '乙')[0].rows[0].employee_code).toBe('E2');
    expect(filterSections([section, hq], 'zzz')).toEqual([]);
  });
  it('匯出列：標題列、欄名、人員、段落間空列', () => {
    const { rows: out, titleRows } = exportRows(filterSections([section, hq], ''));
    expect(titleRows).toEqual([0, 9]);
    expect(out[0]).toEqual(['0001 一店（6 人）']);
    expect(out[1]).toEqual([...LIST_HEADERS]);
    expect(out[2].slice(0, 6)).toEqual(['E2', '乙', '店長', '2019-03-02', '正職', '藥師']);
    expect(out[8]).toEqual([]);
    expect(out[9]).toEqual(['0000 總部（0 人）（推算）']);
  });
});

describe('跨店登錄、門市改名、組織入職', () => {
  it('跟著人走的異動不論登錄在哪家店（含空門市）都列出；別店入職不列', () => {
    const moves = [mv('A', 'promotion', '2026-11-05', { new_value: '組長', store_id: '' }), mv('A', 'resignation', '2026-11-20', { store_id: 's2' }), mv('A', 'onboarding', '2026-11-01', { store_id: 's2' })];
    expect(relatedMovements(moves, 'A', store, '2026-11').map((m) => m.movement_type)).toEqual(['promotion', 'resignation']);
  });
  it('名單寫調出、店名比不到（改名）仍寫調出', () => {
    const moves = [mv('A', 'store_transfer', '2026-11-15', { store_id: 's2', old_value: '舊店名', new_value: '富康二店' })];
    const build = (monthly_status: string) => buildSection(store, [{ employee_code: 'A', monthly_status }], { month: '2026-11', movements: moves, starts: new Map() }).rows[0];
    expect(build('transferred_out')).toMatchObject({ movement_text: '調店 2026-11-15（調出至 富康二店）', left: true });
    expect(build('full_month')).toMatchObject({ movement_text: '', left: false });
  });
  it('經組織單位入職（store_id 空）：總部推算列得到，當月與次月都在，異動欄寫入職', () => {
    const masters = [{ employee_code: 'H1', staff_type: 'hq', store_id: null, start_date: '2026-11-10', is_active: true }];
    const moves = [{ employee_code: 'H1', movement_type: 'onboarding', movement_date: '2026-11-10', store_id: null, notes: '任職組織:D1 資訊部' }];
    const rows = hqRosterForMonth(masters, moves, '2026-11', 'h', '總部');
    expect(rows.map((r) => [r.employee_code, r.monthly_status])).toEqual([['H1', 'new_hire']]);
    expect(hqRosterForMonth(masters, moves, '2026-12', 'h', '總部')).toHaveLength(1);
    const section = buildSection({ id: 'h', store_code: '0000', store_name: '總部' }, rows, { month: '2026-11', movements: moves, starts: new Map(), hq: true });
    expect(section.rows[0].movement_text).toBe('入職 2026-11-10');
  });
});

describe('預覽結果與失敗門市', () => {
  const all = [{ id: 's1', store_code: '0001', store_name: '一' }, { id: 's2', store_code: '0002', store_name: '二' }];
  const payload = (req: BatchRequest, bad: string[]): BatchPayload => ({
    month: req.month, prev_month: '2026-12', generated_at: '2027-01-01T00:00:00Z', rows: [], pre_existing: [], xs_prev: {},
    init: { stores: req.stores.map((id) => ({ store_id: id, class: bad.includes(id) ? 'error' : 'create', error: bad.includes(id) ? 'SQL 錯誤' : undefined })) },
    diffs: Object.fromEntries(req.stores.map((id) => [id, bad.includes(id) ? [] : [{ employee_code: `E-${id}`, removed: false, changes: ['added'] } as any]])),
  });
  it('單店初始化錯誤算失敗、不出名單列；重試成功後消失', async () => {
    const first = await advanceRun(newRun({ month: '2027-01', chain: false, all, selected: all }), { call: async (r) => payload(r, ['s2']) });
    const out = previewOutcome(first);
    expect(out.failed).toEqual([{ id: 's2', code: '0002', error: '初始化錯誤：SQL 錯誤' }]);
    expect(out.rows!.map((r) => r.store_id)).toEqual(['s1']);
    const again = previewOutcome(await advanceRun(first, { call: async (r) => payload(r, []) }));
    expect(again.failed).toEqual([]);
    expect(again.rows!.map((r) => r.store_id).sort()).toEqual(['s1', 's2']);
  });
  it('兩個月模式第一階段失敗：rows 為 null，列出失敗門市', async () => {
    const st = await advanceRun(newRun({ month: '2027-02', chain: true, all, selected: all }), { call: async () => { throw new Error('服務錯誤'); } });
    const out = previewOutcome(st);
    expect(out.rows).toBeNull();
    expect(out.failed.map((f) => f.code)).toEqual(['0001', '0002']);
  });
});
