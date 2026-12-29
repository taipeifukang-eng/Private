import { describe, expect, it } from 'vitest';
import XLSX from 'xlsx';
import { decodeComment, parseGuaranteeWorkbook, type ImportOptions } from '@/lib/workspace/pharmacist-guarantee/import-parse';
import { contractSummary, endPreview, monthDraft, pendingItems } from '@/lib/workspace/pharmacist-guarantee/calc';
import type { CalcInput, MovementRow, RateRow, StoreRow } from '@/lib/workspace/pharmacist-guarantee/types';

// 假員編假姓名的樣本，版面與舊表相同：A 部門、B 員編、C 姓名、D 到職日、E 期間、F 離職日、G 起 2025-05 逐月。
const RATES: RateRow[] = [{ id: 'r1', effective_from: '2025-05-01', renewal_use_new: false, regions: [
  { key: 'north', name: '北', counties: ['台北市'], y1: 5000, y2: 7000 }, { key: 'south', name: '南', counties: ['高雄市'], y1: 2000, y2: 4000 },
] }];
const STORES: StoreRow[] = [
  { id: 'tp', store_code: '0901', store_name: '甲北', address: '臺北市' },
  { id: 'ks', store_code: '0902', store_name: '乙南', address: '高雄市' },
  { id: 'hq', store_code: '0000', store_name: '總部', address: '' },
];
const MONTHS = Array.from({ length: 44 }, (_, i) => {
  const n = 2025 * 12 + 4 + i;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
});
const serial = (date: string) => Date.parse(date) / 86400_000 + 25569;
type Cells = Record<string, number | string>;
/** 從 from 到 to 填同一金額 */
const span = (from: string, to: string, v: number): Cells => Object.fromEntries(MONTHS.filter((m) => m >= from && m <= to).map((m) => [m, v]));
const row = (dept: string, code: string, period: string, cells: Cells, leave?: string) =>
  [dept, code, `假名${code}`, serial('2024-01-01'), period, leave ? serial(leave) : '', ...MONTHS.map((m) => cells[m] ?? '')];
const header = [
  ['員工資訊', '', '', '', '', '', ...MONTHS.map((m, i) => (i === 0 || m.endsWith('-01') ? `${m.slice(0, 4)}年` : ''))],
  ['部門', '員工工號', '姓名', '到職日', '起始簽約紀錄', '離職日', ...MONTHS.map((m) => `${Number(m.slice(5))}月`)],
];
const latin1 = (s: string) => Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join('');

function workbook() {
  const sheet = (rows: unknown[][]) => XLSX.utils.aoa_to_sheet([...header, ...rows]);
  const one = sheet([
    row('901甲北', 'ZA001', '202505-202604', { ...span('2025-05', '2026-10', 5000), ...span('2026-11', '2027-04', 0) }),
    row('901甲北', 'ZA002', '202505-202604', { ...span('2025-05', '2026-11', 5000), '2026-12': 'END' }),
    row('901甲北', 'ZA003', '202512-202611', { ...span('2025-12', '2026-11', 5000), '2026-12': 'END' }),
    row('902乙南', 'ZA004', '202606-202705', span('2026-06', '2027-05', 2000)),
  ]);
  one.A1.c = [{ a: 'x', t: latin1('2025/7/31離職，保證金已歸還') }];
  const two = sheet([
    row('0000', 'ZB005', '202505-202704', { ...span('2025-05', '2027-04', 7000), '2026-01': 14000, '2026-02': 0 }),
    row('0000', 'ZB006', '202505-202704', { ...span('2025-05', '2027-04', 7000), '2026-01': 0, '2026-02': 14000 }),
    row('902乙南', 'ZB007', '202505-202704', { ...span('2025-05', '2026-05', 7000), ...span('2026-06', '2027-02', 0), '2027-03': 1000, '2027-04': 4000 }),
    row('901甲北', 'ZB008', '202512-202711', { ...span('2026-01', '2027-11', 7000), '2026-01': 9000 }),
    row('901甲北', 'ZB009', '202605-202804', span('2026-04', '2028-03', 7000)),
    row('901甲北', 'ZB010', '202604-202803', { ...span('2026-04', '2028-03', 7000), '2026-04': 5000, '2026-05': 9000 }),
    row('902乙南', 'ZB011', '202611-202810', { ...span('2027-01', '2028-10', 4000), '2026-11': 0, '2026-12': 8000 }),
    row('901甲北', 'ZA002', '202612-202811', span('2026-12', '2028-11', 7000)),
    row('901甲北', 'ZA003', '202612-202811', span('2026-12', '2028-11', 7000)),
  ]);
  const refunds = XLSX.utils.aoa_to_sheet([
    ['追款確認清單'], ['員工工號', '姓名', '部門', '到職日', '離職日', '應退還簽約金額', '返還確認'],
    ['ZC012', '假名', '901甲北', '', serial('2025-07-31'), 5000, '7/22已確認'],
    ['ZC013', '假名', '901甲北', '', serial('2025-11-28'), 15000, '11/21已確認'],
    ['ZC014', '假名', '902乙南', '', serial('2026-03-15'), 9999, '2/5已確認'],
  ]);
  const changes = sheet([
    row('901甲北', 'ZC012', '兩年(202505-202704)', { '2025-05': 5000, '2025-06': 'END' }, '2025-07-31'),
    row('901甲北', 'ZC013', '一年(202508-202608)', { ...span('2025-08', '2025-10', 5000), '2025-11': 'END' }, '2025-11-28'),
    row('902乙南', 'ZC014', '兩年(202510-202709)', { ...span('2025-10', '2025-12', 4000), '2026-01': 'END' }, '2026-03-15'),
    row('901甲北', 'ZB008', '一年(202505-202604)', { ...span('2025-05', '2025-12', 5000), '2026-01': '改約' }),
    row('901甲北', 'ZB009', '一年(202508-202607)', { ...span('2025-08', '2026-04', 5000), '2026-05': 'END' }),
    row('901甲北', 'ZC015', '一年(202505-202604)', { ...span('2025-05', '2026-04', 5000), '2026-05': 'END' }),
    row('901甲北', 'ZC016', '一年(202608-202707)', { '2026-08': 5000 }, '2026-09-30'),
  ]);
  return { SheetNames: ['1年', '2年', '解約紀錄', '離職轉約異動清單'], Sheets: { '1年': one, '2年': two, 解約紀錄: refunds, 離職轉約異動清單: changes } };
}

let n = 0;
const options: ImportOptions = { today: '2026-12-28', stores: STORES, rates: RATES, newId: () => `id${++n}` };
const result = parseGuaranteeWorkbook(workbook(), options);
const input: CalcInput = { contracts: result.contracts, rates: RATES, lines: result.lines, adjustments: result.adjustments, movements: [], stores: STORES, today: '2026-12-28', runs: result.runs, refunds: result.refunds, imported_through: result.through };
const of = (code: string) => result.contracts.filter((c) => c.employee_code === code);
const lineOf = (code: string, month: string) => result.lines.filter((l) => l.employee_code === code && l.month === month).map((l) => [l.base, l.adjust, l.amount]);
const draft = (month: string, code: string) => monthDraft(input, month).lines.filter((l) => l.employee_code === code).reduce((s, l) => s + l.amount, 0);
const refundOf = (code: string) => result.refunds.find((r) => of(code).some((c) => c.id === r.contract_id));

describe('舊表匯入', () => {
  it('through、月份、門市與區域', () => {
    expect(result.through).toBe('2026-11');
    expect(result.runs[0]).toMatchObject({ month: '2025-05', source: 'import' });
    expect(result.runs.at(-1)?.month).toBe('2026-11');
    expect(of('ZB005')[0]).toMatchObject({ store_id: 'hq', region_key: 'north', origin: 'import', sign_date: null });
    expect(of('ZA004')[0]).toMatchObject({ store_id: 'ks', region_key: 'south', monthly_amount: 2000 });
    expect(result.lines.every((l) => l.month <= '2026-11' && l.amount === l.base + l.adjust)).toBe(true);
  });
  it('重複發放、漏發次月補', () => {
    expect([lineOf('ZB005', '2026-01'), lineOf('ZB005', '2026-02')]).toEqual([[[7000, 7000, 14000]], [[7000, -7000, 0]]]);
    expect([lineOf('ZB006', '2026-01'), lineOf('ZB006', '2026-02')]).toEqual([[[7000, -7000, 0]], [[7000, 7000, 14000]]]);
    expect([lineOf('ZB010', '2026-04'), lineOf('ZB010', '2026-05')]).toEqual([[[7000, -2000, 5000]], [[7000, 2000, 9000]]]);
  });
  it('改約：舊表上個月的金額歸新約', () => {
    const [old, next] = of('ZB008');
    expect(old).toMatchObject({ end_type: 'converted', last_month: '2025-11' });
    expect(next.previous_contract_id).toBe(old.id);
    expect(lineOf('ZB008', '2025-12')).toEqual([[7000, -2000, 5000]]);
    expect(lineOf('ZB008', '2026-01')).toEqual([[7000, 2000, 9000]]);
    expect(next.monthly_amount * next.term_years * 12).toBe(168000);
  });
  it('填錯格往後移一格，差異列出原因', () => {
    expect(of('ZB009')[0]).toMatchObject({ end_type: 'converted', last_month: '2026-04' });
    expect(lineOf('ZB009', '2026-04')).toEqual([[5000, 0, 5000]]);
    expect(draft('2028-04', 'ZB009')).toBe(7000);
    expect(result.differences.find((d) => d.employee_code === 'ZB009' && d.month === '2026-04')).toMatchObject({ excel: 12000, system: 5000 });
  });
  it('續約後歸零 → 需要使用者填離職日，退款待確認', () => {
    expect(of('ZA001')[0]).toMatchObject({ end_type: 'resigned', last_month: '2026-10' });
    expect(refundOf('ZA001')).toMatchObject({ status: 'pending', amount: 30000, term_no: 2 });
    // 兩筆需要使用者決定：填離職日（ZA001）、只決定退款狀態（ZC016，離職日舊表已有）
    expect(result.decisions).toMatchObject([{ employee_code: 'ZA001', resolved: false, end_date_known: false }, { employee_code: 'ZC016', resolved: false, end_date_known: true, end_date: '2026-09-30' }]);
    const got = parseGuaranteeWorkbook(workbook(), { ...options, decisions: { ZC016: { refund_status: 'collected' } } });
    expect(got.decisions.find((d) => d.employee_code === 'ZC016')).toMatchObject({ resolved: true, refund_status: 'collected', refund_amount: 5000 });
    // 使用者選過狀態的退款，備註不再寫「請確認」
    expect(got.refunds.map((r) => r.note)).toContain('匯入時由使用者確認');
    expect(got.refunds.find((r) => r.contract_id === got.decisions.find((d) => d.employee_code === 'ZC016')!.contract_id)).toMatchObject({ status: 'collected', amount: 5000, collected_on: null });
    const decided = parseGuaranteeWorkbook(workbook(), { ...options, decisions: { ZA001: { end_date: '2026-11-05', refund_status: 'collected' } } });
    expect(decided.decisions[0]).toMatchObject({ resolved: true, end_date: '2026-11-05', refund_status: 'collected' });
    // 備註：只有選過退款狀態才寫「由使用者確認」；只填離職日不算
    const noteOf = (r: typeof got, code: string) => r.refunds.find((x) => x.contract_id === r.decisions.find((d) => d.employee_code === code)!.contract_id)!.note;
    expect(noteOf(result, 'ZA001')).toBe('匯入時推定，請確認');
    expect(noteOf(result, 'ZC016')).toBe('匯入時推定，請確認');
    expect(noteOf(decided, 'ZA001')).toBe('匯入時由使用者確認');
    expect(noteOf(parseGuaranteeWorkbook(workbook(), { ...options, decisions: { ZA001: { end_date: '2026-11-05' } } }), 'ZA001')).toBe('匯入時推定，請確認');
  });
  it('調區覆寫：總額、南區月額 4,000', () => {
    const c = of('ZB007')[0];
    expect(c).toMatchObject({ region_key: 'south', monthly_amount: 4000, end_type: null });
    expect(c.schedule_override).toMatchObject({ '2026-06': 0, '2027-02': 0, '2027-03': 1000, '2027-04': 4000 });
    const total = result.lines.filter((l) => l.contract_id === c.id).reduce((s, l) => s + l.amount, 0) + draft('2027-03', 'ZB007') + draft('2027-04', 'ZB007') + draft('2026-12', 'ZB007');
    expect(total).toBe(96000);
    expect(draft('2027-05', 'ZB007')).toBe(4000);
  });
  it('待補的漏發變成下月補發', () => {
    expect(lineOf('ZB011', '2026-11')).toEqual([[4000, -4000, 0]]);
    expect(result.adjustments).toMatchObject([{ employee_code: 'ZB011', pay_month: '2026-12', target_month: '2026-11', amount: 4000, applied: false }]);
    expect(draft('2026-12', 'ZB011')).toBe(8000);
  });
  it('續約中改兩年＝converted；做滿才改＝expired', () => {
    expect(of('ZA002')[0]).toMatchObject({ end_type: 'converted', last_month: '2026-11' });
    expect(of('ZA003')[0]).toMatchObject({ end_type: 'expired', last_month: '2026-11' });
    expect(of('ZC015')[0]).toMatchObject({ end_type: 'expired', last_month: '2026-04' });
    expect(refundOf('ZC015')).toBeUndefined();
  });
  it('解約紀錄：已歸還、確認日、金額不符警告、期間多一個月照一年認定', () => {
    expect(refundOf('ZC012')).toMatchObject({ status: 'collected', confirmed_on: '2025-07-22', collected_on: null, amount: 5000 });
    expect(refundOf('ZC013')).toMatchObject({ amount: 15000, confirmed_on: '2025-11-21' });
    expect(of('ZC013')[0]).toMatchObject({ term_years: 1, end_type: 'resigned', last_month: '2025-10' });
    expect(refundOf('ZC014')).toMatchObject({ amount: 9999, confirmed_on: '2026-02-05' });
    expect(result.warnings.some((w) => w.employee_code === 'ZC014' && w.message.includes('不符'))).toBe(true);
    expect(endPreview(input, of('ZC013')[0].id, { type: 'resigned', endDate: '2025-11-28' }).refund_amount).toBe(15000);
  });
  it('離職但解約紀錄沒有 → 待確認並警告', () => {
    expect(refundOf('ZC016')).toMatchObject({ status: 'pending', amount: 5000 });
    expect(result.warnings.some((w) => w.employee_code === 'ZC016' && w.message.includes('沒有這筆'))).toBe(true);
  });
  it('12 月草稿與到期月、Excel 對系統、查無員編、缺工作表', () => {
    const december = monthDraft(input, '2026-12');
    const sheetTotal = result.months.find((m) => m.month === '2026-12')!;
    expect(december.total).toBe(sheetTotal.excel_total);
    expect(december.people).toBe(sheetTotal.excel_people);
    expect(contractSummary(input, of('ZA004')[0]).due_month).toBe('2027-05');
    const r = parseGuaranteeWorkbook(workbook(), { ...options, employeeCodes: ['za001'] });
    expect(r.unknown_employees.map((e) => e.employee_code)).not.toContain('ZA001');
    expect(r.unknown_employees.length).toBeGreaterThan(5);
    expect(() => parseGuaranteeWorkbook({ SheetNames: [], Sheets: {} }, options)).toThrow('缺少工作表');
  });
  it('註解 latin1 轉回中文，正常文字不動', () => {
    expect(decodeComment(latin1('不續約'))).toBe('不續約');
    expect(decodeComment('不續約')).toBe('不續約');
  });
});

describe('重複發放剛好跨在已發放月與次月', () => {
  const build = (cells: Cells) => {
    const wb = workbook();
    wb.Sheets['1年'] = XLSX.utils.aoa_to_sheet([...header, row('901甲北', 'ZD018', '202505-202604', cells)]);
    return parseGuaranteeWorkbook(wb, { ...options, through: '2025-10' });
  };
  const draftOf = (r: ReturnType<typeof build>) =>
    monthDraft({ ...input, contracts: r.contracts, lines: r.lines, adjustments: r.adjustments, refunds: r.refunds, runs: r.runs, imported_through: r.through }, '2025-11')
      .lines.filter((l) => l.employee_code === 'ZD018').map((l) => [l.base, l.adjust, l.amount]);
  it('次月草稿扣回，不再重複發', () => {
    const r = build({ ...span('2025-05', '2026-04', 5000), '2025-10': 10000, '2025-11': 0 });
    expect(r.adjustments.filter((a) => a.employee_code === 'ZD018')).toMatchObject([{ kind: 'clawback', amount: -5000, pay_month: '2025-11', target_month: '2025-10' }]);
    expect(draftOf(r)).toEqual([[5000, -5000, 0]]);
    expect(r.differences.filter((d) => d.employee_code === 'ZD018' && d.month === '2025-11')).toEqual([]);
  });
  it('第一期有逐月覆寫時，也不會重複扣成負數', () => {
    const r = build({ ...span('2025-05', '2026-04', 5000), '2025-07': 3000, '2025-10': 10000, '2025-11': 0, '2026-02': 1000 });
    expect(draftOf(r)).toEqual([[5000, -5000, 0]]);
  });
});

// ---- 部門→門市、藥師門市改用系統目前門市 ----
const DEPT_STORES: StoreRow[] = [
  ...STORES,
  { id: 'tp2', store_code: '0903', store_name: '丙北', address: '臺北市' },
  { id: 's21', store_code: '0021', store_name: '富康新店店', short_name: '新店店', address: '臺北市' },
  { id: 's10', store_code: '0010', store_name: '別家店', short_name: '別家', address: '高雄市' },
  { id: 's11', store_code: '0011', store_name: '小港店', short_name: '小港', address: '高雄市' },
  { id: 's29', store_code: '0029B', store_name: '丁丁店', short_name: '丁丁', address: '臺北市' },
  { id: 's15', store_code: '0015', store_name: '戊戊店', short_name: '戊戊', address: '臺北市' },
  { id: 's15b', store_code: '0015B', store_name: '己己店', short_name: '己己', address: '臺北市' },
];
const open2 = (dept: string, code: string) => row(dept, code, '202505-202704', span('2025-05', '2027-04', 7000));
function bookOf(two: unknown[][], changes: unknown[][] = []) {
  const wb = workbook();
  wb.Sheets['1年'] = XLSX.utils.aoa_to_sheet([...header]);
  wb.Sheets['2年'] = XLSX.utils.aoa_to_sheet([...header, ...two]);
  wb.Sheets['解約紀錄'] = XLSX.utils.aoa_to_sheet([['追款確認清單'], ['員工工號']]);
  wb.Sheets['離職轉約異動清單'] = XLSX.utils.aoa_to_sheet([...header, ...changes]);
  return wb;
}
const parse = (two: unknown[][], over: Partial<ImportOptions> = {}, changes: unknown[][] = []) =>
  parseGuaranteeWorkbook(bookOf(two, changes), { ...options, stores: DEPT_STORES, ...over });
const at = (employee_code: string, store_id: string | null, is_active = true) => ({ employee_code, store_id, is_active });

describe('部門對應門市', () => {
  const got = parse([open2('021新店', 'ZE001'), open2('010小港', 'ZE002'), open2('029舊名', 'ZE003'), open2('015舊名', 'ZE004'), open2('029B舊名', 'ZE005')]);
  const c = (code: string) => got.contracts.find((x) => x.employee_code === code)!;
  const warned = (code: string) => got.warnings.filter((w) => w.employee_code === code).map((w) => w.message).join('；');
  it('名稱含「店」字：021新店 → 0021 新店店', () => {
    expect(c('ZE001')).toMatchObject({ store_id: 's21', store_code: '0021', region_key: 'north' });
    expect(warned('ZE001')).not.toContain('依代號');
  });
  it('名稱優先於代號：010小港 → 0011', () => {
    expect(c('ZE002')).toMatchObject({ store_id: 's11', region_key: 'south' });
    expect(warned('ZE002')).not.toContain('依代號');
  });
  it('名稱對不到才用代號對唯一一家，並警告', () => {
    expect(c('ZE003').store_id).toBe('s29');
    expect(c('ZE005').store_id).toBe('s29');
    expect(warned('ZE003')).toContain('部門名稱與系統不同，依代號對到 0029B 丁丁，請核對');
  });
  it('代號對到多家就不猜', () => {
    expect(c('ZE004').store_id).toBeNull();
    expect(warned('ZE004')).toContain('對不到系統門市');
  });
});

describe('藥師門市改用系統目前門市', () => {
  const storeOf = (r: ReturnType<typeof parse>, code: string) => r.contracts.filter((c) => c.employee_code === code).map((c) => c.store_id);

  it('進行中合約改用目前門市；區域、月額、已發明細維持 Excel；列入預覽名單', () => {
    const r = parse([open2('901甲北', 'ZF001')], { assignments: [at('zf001', 'ks')] });
    expect(r.contracts[0]).toMatchObject({ store_id: 'ks', store_code: '0902', store_name: '乙南', region_key: 'north', monthly_amount: 7000 });
    expect(r.lines.every((l) => l.store_id === 'tp' && l.store_code === '0901')).toBe(true);
    expect(r.store_changes).toEqual([{ employee_code: 'ZF001', employee_name: '假名ZF001', excel_dept: '901甲北', system_store: '0902 乙南' }]);
  });
  it('目前門市與 Excel 相同不列名單', () => {
    expect(parse([open2('901甲北', 'ZF001')], { assignments: [at('ZF001', 'tp')] }).store_changes).toEqual([]);
  });
  it('沒有門市、沒有在職列 → 保留 Excel；多家在職 → 保留並警告；同店兩列照用', () => {
    const r = parse(
      [open2('901甲北', 'ZF002'), open2('901甲北', 'ZF003'), open2('901甲北', 'ZF004'), open2('901甲北', 'ZF005'), open2('901甲北', 'ZF006')],
      { assignments: [at('ZF002', null), at('ZF003', 'ks', false), at('ZF004', 'ks'), at('ZF004', 'tp2'), at('ZF005', 'ks'), at('ZF005', 'ks'), at('ZF005', null)] },
    );
    expect(['ZF002', 'ZF003', 'ZF004', 'ZF005', 'ZF006'].map((e) => storeOf(r, e)[0])).toEqual(['tp', 'tp', 'tp', 'ks', 'tp']);
    expect(r.warnings.filter((w) => w.message.includes('多間門市')).map((w) => w.employee_code)).toEqual(['ZF004']);
    expect(r.store_changes.map((x) => x.employee_code)).toEqual(['ZF005']);
  });
  it('已結束的舊約保留 Excel，接續的新約用目前門市；界線後才期滿的約也套用', () => {
    const r = parse(
      [row('901甲北', 'ZF007', '202612-202811', span('2026-12', '2028-11', 7000))],
      { assignments: [at('ZF007', 'ks'), at('ZF008', 'ks'), at('ZF009', 'ks')] },
      [
        row('901甲北', 'ZF007', '一年(202512-202611)', { ...span('2025-12', '2026-11', 5000), '2026-12': 'END' }),
        row('901甲北', 'ZF008', '一年(202505-202604)', { ...span('2025-05', '2026-04', 5000), '2026-05': 'END' }),
        row('901甲北', 'ZF009', '一年(202601-202612)', { ...span('2026-01', '2026-12', 5000), '2027-01': 'END' }),
      ],
    );
    expect(storeOf(r, 'ZF007')).toEqual(['tp', 'ks']);
    expect(storeOf(r, 'ZF008')).toEqual(['tp']);
    expect(r.contracts.find((c) => c.employee_code === 'ZF009')).toMatchObject({ end_type: 'expired', last_month: '2026-12', store_id: 'ks' });
    expect(r.store_changes.map((x) => x.employee_code).sort()).toEqual(['ZF007', 'ZF009']);
  });
  it('Excel 部門對不到但有目前門市：不再說門市會留空', () => {
    const r = parse([open2('015舊名', 'ZF010')], { assignments: [at('ZF010', 'tp')] });
    expect(r.contracts[0]).toMatchObject({ store_id: 'tp', region_key: 'north' });
    expect(r.warnings.map((w) => w.message).join()).not.toContain('留空');
  });

  const move = (employee_code: string, date: string, to: string): MovementRow => ({
    id: `m-${employee_code}`, employee_code, movement_type: 'store_transfer', movement_date: date, store_id: to, old_value: '甲北', new_value: DEPT_STORES.find((s) => s.id === to)!.store_name,
  });
  const calcInput = (r: ReturnType<typeof parse>, movements: MovementRow[]): CalcInput =>
    ({ contracts: r.contracts, rates: RATES, lines: r.lines, adjustments: r.adjustments, refunds: r.refunds, runs: r.runs, movements, stores: DEPT_STORES, today: '2026-12-28', imported_through: r.through });
  const lineAt = (input: CalcInput, month: string, code: string) => monthDraft(input, month).lines.find((l) => l.employee_code === code)!;

  it('界線次月才調到別區：名單門市正確、跨區照常判定', () => {
    const input = calcInput(parse([open2('901甲北', 'ZF011')], { assignments: [at('ZF011', 'ks')] }), [move('ZF011', '2026-12-10', 'ks')]);
    expect(lineAt(input, '2026-12', 'ZF011')).toMatchObject({ store_id: 'ks', amount: 7000 });
    expect(pendingItems(input, '2026-12').filter((p) => p.type === 'cross_region')).toMatchObject([{ blocking: true, month: '2026-12' }]);
    expect(lineAt(input, '2027-01', 'ZF011').amount).toBe(0);
  });
  it('界線次月才調到同區：不誤判跨區', () => {
    const input = calcInput(parse([open2('901甲北', 'ZF012')], { assignments: [at('ZF012', 'tp2')] }), [move('ZF012', '2026-12-10', 'tp2')]);
    expect(lineAt(input, '2026-12', 'ZF012')).toMatchObject({ store_id: 'tp2', amount: 7000 });
    expect(lineAt(input, '2027-01', 'ZF012').amount).toBe(7000);
    expect(pendingItems(input, '2027-01')).toEqual([]);
  });
  it('界線前已調到別區：仍列 import_cross_region 提示、照發', () => {
    const input = calcInput(parse([open2('901甲北', 'ZF013')], { assignments: [at('ZF013', 'ks')] }), [move('ZF013', '2026-03-10', 'ks')]);
    expect(pendingItems(input, '2026-12').map((p) => [p.type, p.blocking])).toEqual([['import_cross_region', false]]);
    expect(lineAt(input, '2026-12', 'ZF013')).toMatchObject({ store_id: 'ks', amount: 7000 });
  });
});

// ---- 匯入界線之後才調店：合約存調店前的門市，之後各月由 calc 依異動換 ----
describe('界線之後有調店的人', () => {
  const nameOf = (id: string) => DEPT_STORES.find((s) => s.id === id)!.store_name;
  const transfer = (employee_code: string, date: string, from: string, to: string): MovementRow => ({
    id: `${employee_code}-${date}`, employee_code, movement_type: 'store_transfer', movement_date: date, store_id: to,
    old_value: nameOf(from), new_value: nameOf(to),
  });
  const run = (code: string, current: string | null, movements: MovementRow[], dept = '901甲北', over: Partial<ImportOptions> = {}) =>
    parse([open2(dept, code)], { assignments: [at(code, current)], movements, ...over });
  const months = ['2026-12', '2027-01', '2027-02'];
  /** 每月 [門市, 金額] 與跨區待處理月份 */
  const view = (r: ReturnType<typeof parse>, movements: MovementRow[], code: string) => {
    const input: CalcInput = { contracts: r.contracts, rates: RATES, lines: r.lines, adjustments: r.adjustments, refunds: r.refunds, runs: r.runs, movements, stores: DEPT_STORES, today: '2026-12-28', imported_through: r.through };
    return {
      months: months.map((m) => monthDraft(input, m).lines.filter((l) => l.employee_code === code).map((l) => [l.store_id, l.amount])[0]),
      cross: pendingItems(input, '2027-02').filter((p) => p.type === 'cross_region').map((p) => p.month),
    };
  };

  it('2026-12-01 調店（同區）', () => {
    const moves = [transfer('ZG001', '2026-12-01', 'tp', 'tp2')];
    const r = run('ZG001', 'tp2', moves);
    expect(r.contracts[0]).toMatchObject({ store_id: 'tp', store_code: '0901', region_key: 'north', monthly_amount: 7000 });
    expect(view(r, moves, 'ZG001')).toEqual({ months: [['tp2', 7000], ['tp2', 7000], ['tp2', 7000]], cross: [] });
    expect(r.store_changes).toEqual([]);
  });
  it('2026-12-15 調到別區：調動當月照發、次月暫停', () => {
    const moves = [transfer('ZG002', '2026-12-15', 'tp', 'ks')];
    const r = run('ZG002', 'ks', moves);
    expect(r.contracts[0]).toMatchObject({ store_id: 'tp', region_key: 'north' });
    expect(view(r, moves, 'ZG002')).toEqual({ months: [['ks', 7000], ['ks', 0], ['ks', 0]], cross: ['2026-12'] });
  });
  it('2027-01-05 調店：12 月仍是原門市', () => {
    const moves = [transfer('ZG003', '2027-01-05', 'tp', 'tp2')];
    const r = run('ZG003', 'tp2', moves);
    expect(view(r, moves, 'ZG003')).toEqual({ months: [['tp', 7000], ['tp2', 7000], ['tp2', 7000]], cross: [] });
    const cross = [transfer('ZG004', '2027-01-05', 'tp', 'ks')];
    expect(view(run('ZG004', 'ks', cross), cross, 'ZG004')).toEqual({ months: [['tp', 7000], ['ks', 7000], ['ks', 0]], cross: ['2027-01'] });
  });
  it('兩次調店：存第一次的原門市；名單加註之後的調店', () => {
    const moves = [transfer('ZG005', '2027-02-03', 'tp2', 'ks'), transfer('ZG005', '2027-01-05', 's29', 'tp2')];
    const r = run('ZG005', 'ks', moves);
    expect(r.contracts[0]).toMatchObject({ store_id: 's29', region_key: 'north' });
    expect(view(r, moves, 'ZG005').months).toEqual([['s29', 7000], ['tp2', 7000], ['ks', 7000]]);
    expect(r.store_changes).toEqual([{ employee_code: 'ZG005', employee_name: '假名ZG005', excel_dept: '901甲北', system_store: '0029B 丁丁（2027-01-05 調到 丙北、2027-02-03 調到 乙南）' }]);
  });
  it('總部人員調到門市：之前的月份仍在總部', () => {
    const moves = [transfer('ZG006', '2027-01-05', 'hq', 'tp')];
    const r = run('ZG006', 'tp', moves, '0000');
    expect(r.contracts[0]).toMatchObject({ store_id: 'hq', store_code: '0000', region_key: 'north' });
    expect(view(r, moves, 'ZG006')).toEqual({ months: [['hq', 7000], ['tp', 7000], ['tp', 7000]], cross: [] });
  });
  it('原門市名稱對不到或同名多家：用界線以前最後一筆調店；再沒有就保留 Excel 並警告', () => {
    const later = (code: string, old: string): MovementRow => ({ ...transfer(code, '2027-01-05', 'tp', 'tp2'), old_value: old });
    const earlier = [transfer('ZG007', '2025-08-01', 'tp', 's29'), transfer('ZG007', '2026-11-30', 's29', 'tp2')];
    expect(run('ZG007', 'ks', [...earlier, later('ZG007', '已改名的店')]).contracts[0].store_id).toBe('tp2');
    const none = run('ZG008', 'ks', [later('ZG008', '已改名的店')]);
    expect(none.contracts[0].store_id).toBe('tp');
    expect(none.warnings.map((w) => w.message).join()).toContain('2027-01-05 有調店，但查不到調店前的門市');
    expect(none.store_changes).toEqual([]);
    const twins = [...DEPT_STORES, { id: 'dup', store_code: '0904', store_name: '甲北', address: '臺北市' }];
    expect(run('ZG009', 'ks', [later('ZG009', '甲北')], '901甲北', { stores: twins }).warnings.map((w) => w.message).join()).toContain('查不到調店前的門市');
  });
  it('已結束的舊約不受之後的調店影響', () => {
    const r = parse([], { movements: [transfer('ZG010', '2027-01-05', 'ks', 'tp2')] }, [
      row('901甲北', 'ZG010', '一年(202505-202604)', { ...span('2025-05', '2026-04', 5000), '2026-05': 'END' }),
    ]);
    expect(r.contracts[0].store_id).toBe('tp');
    expect(r.warnings.map((w) => w.message).join()).not.toContain('調店前');
  });
});
