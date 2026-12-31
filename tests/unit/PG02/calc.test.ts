import { describe, expect, it } from 'vitest';
import {
  buildContext, computeTerms, contractSchedule, contractSummary, countyOf, defaultImportThrough, endPreview, exportRows,
  monthDraft, newContractError, noticeDeadline, onLeave, payDate, pendingItems, quoteContract, rateAt, regionOfStore,
  startMonthFor, stopOf, taiwanToday, validateRegions, addMonths, netPaid, stopDateErrors, isFranchisePharmacist,
} from '@/lib/workspace/pharmacist-guarantee/calc';
import type {
  AdjustmentRow, CalcInput, ContractRow, LineRow, MovementRow, RateRow, StoreRow,
} from '@/lib/workspace/pharmacist-guarantee/types';

const NORTH = { key: 'north', name: '北北基桃竹', counties: ['台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣'], y1: 5000, y2: 7000 };
const SOUTH = { key: 'south', name: '台南高雄屏東', counties: ['台南市', '高雄市', '屏東縣'], y1: 2000, y2: 4000 };
const RATE: RateRow = { id: 'r1', effective_from: '2025-05-01', renewal_use_new: false, regions: [NORTH, SOUTH] };
const newRate = (effective_from: string, on: boolean, y1 = 6000): RateRow => ({ id: effective_from, effective_from, renewal_use_new: on, regions: [{ ...NORTH, y1, y2: y1 + 2000 }, SOUTH] });
const store = (id: string, store_code: string, address: string, store_name = id): StoreRow => ({ id, store_code, store_name, address });
const STORES = [store('tp', '0001', '臺北市中山區1號'), store('ntp', '0002', '新北市板橋區2號'), store('ks', '0003', '高雄市鳳山區3號'), store('tc', '0004', '台中市西區4號'), store('hq', '0000', ''), store('na', '0005', '')];

const contract = (over: Partial<ContractRow> = {}): ContractRow => ({
  id: 'c1', employee_code: 'ZZ001', employee_name: '測試甲', store_id: 'tp', store_code: '0001', store_name: 'tp', region_key: 'north',
  term_years: 1, sign_date: '2026-01-01', start_month: '2026-01', monthly_amount: 5000, rate_id: 'r1', origin: 'new', previous_contract_id: null,
  exception: null, approval: null, schedule_override: null, file_path: null, note: null, end_type: null, last_month: null, end_date: null, end_info: null,
  ...over,
});
const move = (movement_type: string, movement_date: string, over: Partial<MovementRow> = {}): MovementRow => ({ employee_code: 'ZZ001', movement_type, movement_date, store_id: 'tp', ...over });
const input = (over: Partial<CalcInput> = {}): CalcInput => ({ contracts: [contract()], rates: [RATE], lines: [], adjustments: [], movements: [], stores: STORES, today: '2026-06-10', ...over });
const line = (month: string, over: Partial<LineRow> = {}): LineRow => ({
  month, contract_id: 'c1', employee_code: 'ZZ001', employee_name: '測試甲', store_id: 'tp', store_code: '0001', store_name: 'tp',
  base: 5000, adjust: 0, amount: 5000, status: 'pay', term_no: 1, auto_renewed: false, note: null, ...over,
});
const months = (from: string, to: string) => {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
};
const paid = (from: string, to: string) => months(from, to).map((m) => line(m));
const adj = (over: Partial<AdjustmentRow>): AdjustmentRow => ({ id: 'a1', contract_id: 'c1', employee_code: 'ZZ001', pay_month: '2026-05', target_month: '2026-04', amount: 1000, kind: 'makeup', reason: '漏發', applied: false, ...over });
const terms = (i: CalcInput, until: string) => computeTerms(buildContext(i), i.contracts[0], until);
const amountAt = (i: CalcInput, month: string) => monthDraft(i, month).lines.find((l) => l.contract_id === 'c1')?.amount;

describe('縣市與簽約試算', () => {
  it('臺台相同、總部算北區、其他縣市或沒地址不能簽', () => {
    expect(countyOf('臺北市中山區')).toBe('台北市');
    expect(countyOf('高雄市台南路')).toBe('高雄市');
    expect(countyOf(null)).toBeNull();
    expect(regionOfStore(STORES[4], RATE).region_key).toBe('north');
    expect(regionOfStore(STORES[3], RATE)).toMatchObject({ county: '台中市', region_key: null });
    expect(regionOfStore(STORES[5], RATE).reason).toContain('認不出縣市');
  });
  it('1 號當月起算、其他日次月、破例當月、跨年', () => {
    expect(startMonthFor('2026-03-01')).toBe('2026-03');
    expect(startMonthFor('2026-03-02')).toBe('2026-04');
    expect(startMonthFor('2026-12-15')).toBe('2027-01');
    expect(startMonthFor('2026-12-15', true)).toBe('2026-12');
  });
  it('四種金額、期滿與總額', () => {
    const q = (s: StoreRow, termYears: 1 | 2) => quoteContract({ signDate: '2026-05-01', termYears, store: s, rates: [RATE] });
    expect([q(STORES[0], 2).monthly_amount, q(STORES[0], 1).monthly_amount, q(STORES[2], 2).monthly_amount, q(STORES[2], 1).monthly_amount]).toEqual([7000, 5000, 4000, 2000]);
    expect(q(STORES[0], 2)).toMatchObject({ ok: true, start_month: '2026-05', end_month: '2028-04', total: 168000, rate_id: 'r1' });
    expect(q(STORES[3], 2)).toMatchObject({ ok: false, monthly_amount: 0 });
  });
  it('破例缺欄位擋下；簽約取簽約日當下版本', () => {
    const base = { signDate: '2026-05-20', termYears: 1 as const, store: STORES[0], rates: [RATE, newRate('2026-06-01', false)] };
    expect(quoteContract({ ...base, exception: { approver: '王' } }).ok).toBe(false);
    expect(quoteContract({ ...base, exception: { approver: '王', approved_on: '2026-05-19', reason: '約定' } })).toMatchObject({ ok: true, start_month: '2026-05', monthly_amount: 5000 });
    expect(rateAt(base.rates, '2026-06-01')?.id).toBe('2026-06-01');
  });
  it('金額表檢查、通知期限、日期工具', () => {
    expect(validateRegions([NORTH, SOUTH])).toBeNull();
    expect(validateRegions([NORTH, { ...SOUTH, counties: ['臺北市'] }])).toContain('重複');
    expect(validateRegions([{ ...NORTH, y1: 0 }])).toContain('正整數');
    expect(noticeDeadline('2027-04')).toBe('2027-03-31');
    expect(noticeDeadline('2028-03')).toBe('2028-02-29');
    expect(payDate('2026-12')).toBe('2027-01-15');
    expect(taiwanToday(new Date('2026-12-31T16:30:00Z'))).toBe('2027-01-01');
    expect(defaultImportThrough('2026-12-28')).toBe('2026-11');
    expect(defaultImportThrough('2026-12-15')).toBe('2026-10');
    expect(defaultImportThrough('2027-01-10')).toBe('2026-11');
  });
});

describe('期別與自動續約', () => {
  it('自動續約多期、跨年', () => {
    const t = terms(input(), '2029-02');
    expect(t.map((x) => [x.start_month, x.end_month, x.auto_renewed])).toEqual([
      ['2026-01', '2026-12', false], ['2027-01', '2027-12', true], ['2028-01', '2028-12', true], ['2029-01', '2029-12', true],
    ]);
    const d = monthDraft(input({ today: '2027-02-01' }), '2027-01');
    expect(d.renewed).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({ term_no: 2, term_month_no: 1, amount: 5000 });
  });
  it('續約金額表版本：開關開才換、在（上期起, 新期起] 取最新', () => {
    const amounts = (rates: RateRow[]) => terms(input({ rates }), '2028-06').map((t) => t.monthly_amount);
    expect(amounts([RATE, newRate('2026-06-01', true)])).toEqual([5000, 6000, 6000]);
    expect(amounts([RATE, newRate('2026-06-01', false)])).toEqual([5000, 5000, 5000]);
    expect(amounts([RATE, newRate('2027-01-01', true)])).toEqual([5000, 6000, 6000]);
    expect(amounts([RATE, newRate('2027-02-01', true)])).toEqual([5000, 5000, 6000]);
    expect(amounts([RATE, newRate('2026-03-01', true), newRate('2026-09-01', false, 9000)])).toEqual([5000, 5000, 5000]);
  });
  it('schedule_override 只作用第一期', () => {
    const i = input({ contracts: [contract({ schedule_override: { '2026-03': 0, '2026-04': 1000, '2027-03': 1 } })] });
    expect([amountAt(i, '2026-03'), amountAt(i, '2026-04'), amountAt(i, '2026-05'), amountAt(i, '2027-03')]).toEqual([0, 1000, 5000, 5000]);
    expect(monthDraft(i, '2026-03').people).toBe(0);
  });
});

describe('留停順延', () => {
  const leave = (a: string, b?: string) => [move('leave_without_pay', a), ...(b ? [move('return_to_work', b)] : [])];
  it('跨月：任一天留停整月不發，復職日算上班', () => {
    const moves = leave('2026-03-31', '2026-05-01');
    expect([onLeave(moves, '2026-02'), onLeave(moves, '2026-03'), onLeave(moves, '2026-04'), onLeave(moves, '2026-05')]).toEqual([false, true, true, false]);
    expect(onLeave(leave('2026-03-01', '2026-03-01'), '2026-03')).toBe(false);
    const i = input({ movements: moves });
    expect(monthDraft(i, '2026-03').lines[0]).toMatchObject({ status: 'paused', amount: 0 });
    expect(terms(i, '2026-12')[0].end_month).toBe('2027-02');
  });
  it('跨期末順延，下一期往後接；順延後又留停', () => {
    const i = input({ movements: [...leave('2026-12-10', '2027-02-02'), ...leave('2027-04-01', '2027-04-15')] });
    const t = terms(i, '2028-01');
    // 第一期少 12 月 → 順延到 2027-03（1、2 月也停）；第二期少 4 月
    expect([t[0].end_month, t[1].start_month, t[1].end_month]).toEqual(['2027-03', '2027-04', '2028-04']);
    expect(t[0].paused_months).toEqual(['2026-12', '2027-01', '2027-02']);
  });
  it('未復職：當月停發，期滿月預計往後延', () => {
    const i = input({ movements: leave('2026-05-02') });
    expect(amountAt(i, '2026-06')).toBe(0);
    const s = contractSummary(i, i.contracts[0]);
    expect(s.due_month > '2026-12').toBe(true);
    expect(computeTerms(buildContext(i), i.contracts[0], '2027-06')[0].end_month).toBe('2028-02');
  });
  it('留停扣回視為留停並順延；已確認月份以快照為準', () => {
    const i = input({ lines: paid('2026-01', '2026-04'), adjustments: [adj({ kind: 'leave_clawback', amount: -5000, target_month: '2026-02', pay_month: '2026-05' })] });
    expect(terms(i, '2026-12')[0].end_month).toBe('2027-01');
    expect(monthDraft(i, '2026-05').lines[0]).toMatchObject({ base: 5000, adjust: -5000, amount: 0 });
    const late = input({ lines: paid('2026-01', '2026-04'), movements: leave('2026-02-01', '2026-03-01') });
    expect(terms(late, '2026-12')[0].end_month).toBe('2026-12');
    expect(monthDraft(late, '2026-02').lines[0].amount).toBe(5000);
    expect(pendingItems(late).filter((p) => p.type === 'mismatch')).toMatchObject([{ month: '2026-02', blocking: false }]);
  });
});

describe('離職與退款', () => {
  const run = (date: string, lastLine = '2026-04') => input({ lines: paid('2026-01', lastLine), movements: [move('resignation', date)], today: '2027-03-10' });
  const preview = (i: CalcInput, endDate: string) => endPreview(i, 'c1', { type: 'resigned', endDate });
  it('登錄就停發該期未確認月份，退款＝本期已確認', () => {
    const i = run('2026-09-30');
    expect(monthDraft(i, '2026-05').lines).toHaveLength(0);
    expect(preview(i, '2026-09-30')).toMatchObject({ completed: false, refund_amount: 20000, last_month: '2026-04', term_no: 1 });
    expect(pendingItems(i)).toMatchObject([{ type: 'resigned', blocking: false, refund_amount: 20000 }]);
  });
  it('離職日等於期滿日做滿不退不續約；早一天要退', () => {
    const eq = run('2026-12-31');
    expect(preview(eq, '2026-12-31')).toMatchObject({ completed: true, refund_amount: 0, last_month: '2026-12' });
    expect(amountAt(eq, '2026-12')).toBe(5000);
    expect(monthDraft(eq, '2027-01').lines).toHaveLength(0);
    const early = run('2026-12-30');
    expect(preview(early, '2026-12-30')).toMatchObject({ completed: false, refund_amount: 20000 });
    expect(monthDraft(early, '2026-05').lines).toHaveLength(0);
  });
  it('續約期內離職只退續約期', () => {
    const i = input({ lines: paid('2026-01', '2027-02').map((l) => (l.month > '2026-12' ? { ...l, term_no: 2 } : l)), movements: [move('resignation', '2027-05-01')], today: '2027-04-10' });
    expect(preview(i, '2027-05-01')).toMatchObject({ term_no: 2, refund_amount: 10000 });
  });
  it('先登錄未來離職：先前做滿的期照發，離職那期停；取消自動恢復', () => {
    const i = run('2027-06-30');
    expect(amountAt(i, '2026-12')).toBe(5000);
    expect(monthDraft(i, '2027-01').lines).toHaveLength(0);
    expect(amountAt({ ...i, movements: [] }, '2027-01')).toBe(5000);
  });
  it('簽約前的離職（再入職）不影響；簽約後離職再入職要重簽', () => {
    expect(stopOf(buildContext(input({ movements: [move('resignation', '2025-10-01')] })), contract())).toBeNull();
    const i = input({ movements: [move('resignation', '2026-03-15'), move('onboarding', '2026-05-01')] });
    expect(amountAt(i, '2026-06')).toBeUndefined();
  });
  it('補發扣回併入退款；跨期補發歸到對應服務月份', () => {
    const adjustments = [adj({ pay_month: '2027-01', target_month: '2026-12', amount: 1000, applied: true }), adj({ id: 'a2', pay_month: '2026-03', target_month: '2026-02', amount: -500, kind: 'clawback', applied: true })];
    const lines = paid('2026-01', '2027-02').map((l) => (l.month === '2027-01' ? { ...l, adjust: 1000, amount: 6000 } : l.month === '2026-03' ? { ...l, adjust: -500, amount: 4500 } : l));
    const i = input({ lines, adjustments });
    expect(preview(i, '2027-06-01').refund_amount).toBe(10000);
    expect(preview(i, '2026-12-01').refund_amount).toBe(60000 - 500 + 1000);
  });
  it('已離職仍可補發（makeup_only），負數擋確認', () => {
    const ended = contract({ end_type: 'resigned', last_month: '2026-04', end_date: '2026-05-10' });
    const i = input({ contracts: [ended], lines: paid('2026-01', '2026-04'), adjustments: [adj({})] });
    expect(monthDraft(i, '2026-05').lines[0]).toMatchObject({ status: 'makeup_only', base: 0, amount: 1000 });
    expect(monthDraft(i, '2026-06').lines).toHaveLength(0);
    const minus = input({ contracts: [ended], lines: paid('2026-01', '2026-04'), adjustments: [adj({ amount: -1000, kind: 'clawback' })] });
    expect(monthDraft(minus, '2026-05').blockers.join()).toContain('負數');
  });
});

describe('調店', () => {
  const transfer = (store_id: string, date = '2026-03-10') => input({ movements: [move('store_transfer', date, { store_id })] });
  it('同區與調總部不影響，門市快照換新店', () => {
    for (const [id, code] of [['ntp', '0002'], ['hq', '0000']]) {
      const i = transfer(id);
      expect(monthDraft(i, '2026-03').lines[0]).toMatchObject({ amount: 5000, store_code: code, hold: false });
      expect(monthDraft(i, '2026-02').lines[0].store_code).toBe('0001');
      expect(pendingItems(i, '2026-03')).toEqual([]);
    }
  });
  it('跨區或認不出區：調動當月照舊約發但仍擋確認，次月起暫不發', () => {
    for (const id of ['ks', 'tc']) {
      // 月中與當月 1 號調動都算調動當月
      for (const date of ['2026-03-10', '2026-03-01', '2026-03-31']) {
        const i = transfer(id, date);
        expect(monthDraft(i, '2026-02').lines[0]).toMatchObject({ amount: 5000, note: null });
        expect(monthDraft(i, '2026-03').lines[0]).toMatchObject({ amount: 5000, hold: false, note: '調動當月照舊約發' });
        expect(monthDraft(i, '2026-04').lines[0]).toMatchObject({ amount: 0, hold: true, note: '跨區調動未處理，暫不發放' });
        expect(monthDraft(i, '2026-05').lines[0]).toMatchObject({ amount: 0, hold: true });
        expect(pendingItems(i, '2026-03')).toMatchObject([{ type: 'cross_region', blocking: true, month: '2026-03' }]);
        expect(pendingItems(i, '2026-03')[0].message).toContain('當月照舊約發，次月起暫不發放');
        expect(monthDraft({ ...i, lines: paid('2026-01', '2026-02') }, '2026-03').can_confirm).toBe(false);
      }
    }
  });
  it('調動當月事後才登錄（當月已確認）：待處理從次月起，不說當月照舊約發', () => {
    const i = { ...transfer('ks'), lines: paid('2026-01', '2026-03') };
    expect(monthDraft(i, '2026-04').lines[0]).toMatchObject({ amount: 0, hold: true });
    const p = pendingItems(i, '2026-04');
    expect(p).toMatchObject([{ type: 'cross_region', blocking: true, month: '2026-04' }]);
    expect(p[0].message).not.toContain('照舊約發');
  });
  it('公司改約：1 號起算當月只發新約；次月起算當月發舊約、次月發新約', () => {
    const rows = (i: CalcInput, month: string) => monthDraft(i, month).lines.map((l) => [l.contract_id, l.amount]);
    const convert = (lastMonth: string, signDate: string, startMonth: string) => ({
      ...transfer('ks', '2026-03-01'),
      contracts: [
        contract({ end_type: 'converted', last_month: lastMonth, end_date: signDate }),
        contract({ id: 'c2', start_month: startMonth, sign_date: signDate, region_key: 'south', store_id: 'ks', store_code: '0003', monthly_amount: 2000, origin: 'renegotiated', previous_contract_id: 'c1' }),
      ],
    });
    const first = convert('2026-02', '2026-03-01', '2026-03');
    expect(rows(first, '2026-03')).toEqual([['c2', 2000]]);
    expect(pendingItems(first, '2026-03')).toEqual([]);
    const mid = convert('2026-03', '2026-03-10', '2026-04');
    expect(rows(mid, '2026-03')).toEqual([['c1', 5000]]);
    expect(monthDraft(mid, '2026-03').lines[0].note).toBe('調動當月照舊約發');
    expect(rows(mid, '2026-04')).toEqual([['c2', 2000]]);
    expect(pendingItems(mid, '2026-04')).toEqual([]);
  });
  it('拖到更晚才簽改約：調動次月到新約起算前不發，備註不再寫「未處理」', () => {
    const i = { ...transfer('ks'), contracts: [contract({ end_type: 'converted', last_month: '2026-05', end_date: '2026-05-10' })] };
    expect(monthDraft(i, '2026-03').lines[0]).toMatchObject({ amount: 5000, note: '調動當月照舊約發' });
    for (const m of ['2026-04', '2026-05']) expect(monthDraft(i, m).lines[0]).toMatchObject({ amount: 0, note: '已調到合約區以外，本月不發' });
    expect(monthDraft(i, '2026-06').lines).toEqual([]);
    expect(pendingItems(i, '2026-05')).toEqual([]);
  });
  it('違約終止：調動當月不發，退本期已發', () => {
    const i = { ...transfer('ks'), contracts: [contract({ end_type: 'breach', last_month: '2026-02', end_date: '2026-03-20' })], lines: paid('2026-01', '2026-02') };
    expect(monthDraft(i, '2026-03').lines).toEqual([]);
    expect(endPreview({ ...i, contracts: [contract()] }, 'c1', { type: 'breach', endDate: '2026-03-20' })).toMatchObject({ refund_amount: 10000, last_month: '2026-02' });
  });
  it('同月調回不算；次月才調回，次月照發', () => {
    const same = input({ movements: [move('store_transfer', '2026-03-05', { store_id: 'ks' }), move('store_transfer', '2026-03-25', { store_id: 'tp' })] });
    for (const m of ['2026-03', '2026-04']) expect(monthDraft(same, m).lines[0]).toMatchObject({ amount: 5000, hold: false, note: null });
    expect(pendingItems(same, '2026-04')).toEqual([]);
    const later = input({ movements: [move('store_transfer', '2026-03-05', { store_id: 'ks' }), move('store_transfer', '2026-04-25', { store_id: 'tp' })] });
    expect(monthDraft(later, '2026-03').lines[0]).toMatchObject({ amount: 5000, note: '調動當月照舊約發' });
    expect(monthDraft(later, '2026-04').lines[0]).toMatchObject({ amount: 5000, hold: false, note: null });
    expect(pendingItems(later, '2026-04')).toMatchObject([{ type: 'cross_returned', blocking: false, month: '2026-03' }]);
  });
  it('留停優先於調動當月照發', () => {
    const i = input({ movements: [move('store_transfer', '2026-03-10', { store_id: 'ks' }), move('leave_without_pay', '2026-03-15'), move('return_to_work', '2026-04-01')] });
    expect(monthDraft(i, '2026-03').lines[0]).toMatchObject({ status: 'paused', amount: 0, hold: false, note: '留停不發，期滿順延' });
    expect(monthDraft(i, '2026-04').lines[0]).toMatchObject({ status: 'pay', amount: 0, hold: true });
  });
  it('匯入界線後第一個月調動：當月照發、次月起暫停', () => {
    const c = contract({ origin: 'import', sign_date: null });
    const i = input({ contracts: [c], lines: paid('2026-01', '2026-04'), imported_through: '2026-04', movements: [move('store_transfer', '2026-05-01', { store_id: 'ks' })] });
    expect(monthDraft(i, '2026-05').lines[0]).toMatchObject({ amount: 5000, hold: false, note: '調動當月照舊約發' });
    expect(monthDraft(i, '2026-06').lines[0]).toMatchObject({ amount: 0, hold: true });
  });
  it('沒有 store_id 的調店用門市名稱對', () => {
    const i = input({ movements: [move('store_transfer', '2026-03-01', { store_id: null, new_value: 'ks' })] });
    expect(monthDraft(i, '2026-03').lines[0]).toMatchObject({ store_code: '0003', amount: 5000, hold: false });
    expect(monthDraft(i, '2026-04').lines[0]).toMatchObject({ store_code: '0003', hold: true });
  });
});

describe('跨區調動的後續情況', () => {
  const to = (date: string, store_id = 'ks') => move('store_transfer', date, { store_id });
  const expired = (over: Partial<ContractRow> = {}) =>
    contract({ end_type: 'expired', last_month: '2026-12', end_date: '2026-12-31', end_info: { notice_date: '2026-02-01', term_no: 1 }, ...over });
  const successor = contract({ id: 'c2', start_month: '2027-01', sign_date: '2026-02-01', term_years: 2, monthly_amount: 7000, origin: 'term_change', previous_contract_id: 'c1' });

  it('已登錄期滿但未到期又跨區：擋下並要求先撤銷終止', () => {
    for (const contracts of [[expired()], [expired(), successor]]) {
      const i = input({ contracts, lines: paid('2026-01', '2026-02'), movements: [to('2026-03-10')] });
      const d = monthDraft(i, '2026-03');
      expect(d.lines[0]).toMatchObject({ amount: 5000, note: '調動當月照舊約發' });
      expect(d.can_confirm).toBe(false);
      const p = pendingItems(i, '2026-03');
      expect(p).toMatchObject([{ type: 'cross_region', blocking: true, month: '2026-03', needs_reopen: true }]);
      expect(p[0].message).toContain('撤銷終止');
      expect(p[0].message).toContain('作廢');
      expect(monthDraft(i, '2026-04').lines[0]).toMatchObject({ amount: 0, hold: true, note: '跨區調動未處理，暫不發放' });
    }
  });
  it('調動當月就是最後服務月：不擋，當月照舊約發', () => {
    const i = input({ contracts: [expired()], lines: paid('2026-01', '2026-11'), movements: [to('2026-12-10')], today: '2027-01-05' });
    expect(pendingItems(i, '2026-12')).toEqual([]);
    expect(monthDraft(i, '2026-12')).toMatchObject({ can_confirm: true, total: 5000 });
  });
  it('次月或更晚已調回：不擋，只列一筆提示，整月在外的月份不發、不終止', () => {
    const i = input({ lines: paid('2026-01', '2026-02'), movements: [to('2026-03-10'), to('2026-06-15', 'tp')], today: '2026-09-10' });
    expect([3, 4, 5, 6, 7].map((m) => amountAt(i, `2026-0${m}`))).toEqual([5000, 0, 0, 5000, 5000]);
    expect(monthDraft(i, '2026-04').lines[0]).toMatchObject({ base: 0, hold: true, note: '當月整月在合約區以外，不發' });
    for (const until of ['2026-03', '2026-05', '2026-08']) {
      const p = pendingItems(i, until);
      expect(p).toMatchObject([{ type: 'cross_returned', blocking: false, month: '2026-03' }]);
      expect(p[0].message).toContain('已調回');
      expect(p[0].message).toContain('整月在外的月份不發');
    }
    expect(monthDraft(i, '2026-03').can_confirm).toBe(true);
    expect(monthDraft({ ...i, lines: paid('2026-01', '2026-03') }, '2026-04').can_confirm).toBe(true);
    expect(i.contracts[0].end_type).toBeNull();
  });
  it('調回後又調出且尚未調回：仍然阻擋', () => {
    const i = input({ movements: [to('2026-03-10'), to('2026-05-15', 'tp'), to('2026-07-01')], today: '2026-09-10' });
    expect(pendingItems(i, '2026-08')).toMatchObject([{ type: 'cross_returned', blocking: false, month: '2026-03' }, { type: 'cross_region', blocking: true, month: '2026-07' }]);
    expect(monthDraft(i, '2026-08').lines[0]).toMatchObject({ amount: 0, note: '跨區調動未處理，暫不發放' });
  });
  it('已登錄期滿的約調回後同樣只提示', () => {
    const i = input({ contracts: [expired()], movements: [to('2026-03-10'), to('2026-05-02', 'tp')] });
    expect(pendingItems(i, '2026-04')).toMatchObject([{ type: 'cross_returned', blocking: false }]);
  });
  it('匯入界線以前就跨區：只提示、不停發', () => {
    const c = contract({ origin: 'import', sign_date: null });
    const base = { contracts: [c], lines: paid('2026-01', '2026-04'), imported_through: '2026-04' };
    const i = input({ ...base, movements: [to('2026-02-10')] });
    expect(monthDraft(i, '2026-05')).toMatchObject({ can_confirm: true, total: 5000 });
    const p = pendingItems(i, '2026-05');
    expect(p).toMatchObject([{ type: 'import_cross_region', blocking: false, month: '2026-02' }]);
    expect(p[0].message).toContain('2026-02-10');
    // 簽約前、同區、之後已調回的不提示
    for (const movements of [[to('2025-12-20')], [to('2026-02-10', 'ntp')], [to('2026-02-10'), to('2026-03-10', 'tp')], [to('2026-02-10'), to('2026-06-01', 'tp')]]) {
      expect(pendingItems(input({ ...base, movements }), '2026-05').filter((x) => x.type === 'import_cross_region')).toEqual([]);
    }
  });
  it('已確認月份事後才登錄跨區：列不一致提示，調動當月不算，有扣回就不列', () => {
    const late = { lines: paid('2026-01', '2026-05'), movements: [to('2026-03-10')] };
    const mismatch = (i: CalcInput) => pendingItems(i).filter((p) => p.type === 'mismatch');
    const i = input(late);
    expect(mismatch(i).map((p) => [p.month, p.blocking])).toEqual([['2026-04', false], ['2026-05', false]]);
    expect(mismatch(i)[0].message).toContain('合約區以外');
    expect(mismatch(input({ ...late, adjustments: [adj({ kind: 'clawback', amount: -5000, target_month: '2026-04', pay_month: '2026-06' })] })).map((p) => p.month)).toEqual(['2026-05']);
    // 改約結束的舊約也要查
    const converted = contract({ end_type: 'converted', last_month: '2026-05', end_date: '2026-05-31' });
    expect(mismatch(input({ ...late, contracts: [converted] })).map((p) => p.month)).toEqual(['2026-04', '2026-05']);
    // 違約終止的退款已含本期已發，不重複提示
    const breach = contract({ end_type: 'breach', last_month: '2026-05', end_date: '2026-05-31' });
    expect(mismatch(input({ ...late, contracts: [breach] }))).toEqual([]);
    // 匯入月份不查
    expect(mismatch(input({ ...late, contracts: [contract({ origin: 'import', sign_date: null })], imported_through: '2026-05' }))).toEqual([]);
  });
  it('調動當月留停：訊息寫當月留停不發', () => {
    const i = input({ movements: [to('2026-03-10'), move('leave_without_pay', '2026-03-15'), move('return_to_work', '2026-04-01')] });
    const p = pendingItems(i, '2026-03');
    expect(p[0].message).toContain('當月留停不發');
    expect(p[0].message).not.toContain('照舊約發');
  });
});

describe('改約、確認順序、匯入合約', () => {
  const old = contract({ end_type: 'converted', last_month: '2026-04', end_date: '2026-04-30' });
  const next = contract({ id: 'c2', start_month: '2026-05', sign_date: '2026-04-20', term_years: 2, monthly_amount: 7000, origin: 'term_change', previous_contract_id: 'c1' });
  it('改約：舊約到前一月、新約整期重算、舊約已發不退', () => {
    const i = input({ contracts: [old, next], lines: paid('2026-01', '2026-03') });
    expect(monthDraft(i, '2026-04').lines.map((l) => l.amount)).toEqual([5000]);
    expect(monthDraft(i, '2026-05').lines.map((l) => [l.contract_id, l.amount])).toEqual([['c2', 7000]]);
    expect(endPreview(i, 'c1', { type: 'converted', endDate: '2026-04-30', newStartMonth: '2026-05' })).toMatchObject({ refund_amount: 0, last_month: '2026-04' });
    expect(pendingItems(i, '2026-05')).toEqual([]);
    expect(newContractError([old], 'zz001', '2026-04')).toContain('晚於');
    expect(newContractError([old], 'ZZ001', '2026-05')).toBeNull();
    expect(newContractError([contract()], 'ZZ001', '2027-05')).toContain('進行中');
  });
  it('起訖重疊列為矛盾並擋確認', () => {
    const i = input({ contracts: [old, { ...next, start_month: '2026-04' }] });
    expect(pendingItems(i, '2026-04').some((p) => p.type === 'conflict' && p.blocking)).toBe(true);
  });
  it('作廢不列；只能依序確認且月份要結束', () => {
    expect(monthDraft(input({ contracts: [contract({ end_type: 'void' })] }), '2026-02').lines).toEqual([]);
    const i = input({ lines: paid('2026-01', '2026-02') });
    expect(monthDraft(i, '2026-03')).toMatchObject({ can_confirm: true, state: 'draft', people: 1, total: 5000 });
    expect(monthDraft(i, '2026-04').blockers[0]).toContain('2026-03');
    expect(monthDraft(i, '2026-06')).toMatchObject({ state: 'future', can_confirm: false });
    expect(monthDraft(i, '2026-02')).toMatchObject({ state: 'confirmed', can_confirm: false });
  });
  it('匯入合約只看匯入月之後的異動，之前的離職列提示', () => {
    const c = contract({ origin: 'import', sign_date: null });
    const i = input({ contracts: [c], lines: paid('2026-01', '2026-04'), imported_through: '2026-04', movements: [move('leave_without_pay', '2026-02-01'), move('return_to_work', '2026-03-01'), move('resignation', '2026-03-20'), move('store_transfer', '2026-02-01', { store_id: 'ks' })] });
    expect(monthDraft(i, '2026-05').lines[0]).toMatchObject({ amount: 5000, store_code: '0001' });
    expect(terms(i, '2026-12')[0].end_month).toBe('2026-12');
    expect(pendingItems(i)).toMatchObject([{ type: 'import_resigned', blocking: false }, { type: 'import_cross_region', blocking: false }]);
  });
  it('時間軸、匯出欄位（金額 0 不列）', () => {
    const i = input({ lines: [...paid('2026-01', '2026-02'), line('2026-03', { status: 'paused', base: 0, amount: 0 })] });
    const s = contractSchedule(i, i.contracts[0]);
    expect(s).toHaveLength(13);
    expect(s[12]).toMatchObject({ month: '2027-01', confirmed: false });
    expect(contractSummary(i, i.contracts[0])).toMatchObject({ due_month: '2027-01', paid_total: 10000, term_month_no: 3 });
    expect(exportRows(i.lines, '2026-03')).toEqual([]);
    expect(exportRows(i.lines, '2026-02')).toEqual([{ store_code: '0001', month: '2026-02', employee_code: 'ZZ001', employee_name: '測試甲', amount: 5000, note: '' }]);
  });
});

describe('加盟店藥師（員編 FKF 開頭）', () => {
  it('不分大小寫、去頭尾空白；FK0123 不誤判', () => {
    for (const c of ['FKF001', 'fkf001', ' Fkf9 ']) expect(isFranchisePharmacist(c)).toBe(true);
    for (const c of ['FK0123', 'ZZFKF1', 'F KF1', '', null, undefined]) expect(isFranchisePharmacist(c)).toBe(false);
  });
  it('匯出不含加盟店藥師，名單草稿的全月人數與總額仍包含', () => {
    const lines = [line('2026-02'), line('2026-02', { contract_id: 'c2', employee_code: ' fkf001 ' }), line('2026-02', { contract_id: 'c3', employee_code: 'FK0123' })];
    expect(exportRows(lines, '2026-02').map((r) => r.employee_code)).toEqual(['FK0123', 'ZZ001']);
    const i = input({ contracts: [contract(), contract({ id: 'c2', employee_code: 'FKF001' })], today: '2026-02-05' });
    expect(monthDraft(i, '2026-01')).toMatchObject({ people: 2, total: 10000 });
  });
});

describe('大量資料', () => {
  it('超過 1000 列明細仍正確', () => {
    const contracts = Array.from({ length: 100 }, (_, n) => contract({ id: `k${n}`, employee_code: `ZZ${100 + n}` }));
    const lines = contracts.flatMap((c) => paid('2026-01', '2026-12').map((l) => ({ ...l, contract_id: c.id, employee_code: c.employee_code })));
    expect(lines.length).toBeGreaterThan(1000);
    const i = input({ contracts, lines, today: '2027-02-05' });
    expect(monthDraft(i, '2027-01')).toMatchObject({ people: 100, total: 500000, can_confirm: true });
    expect(endPreview(i, 'k99', { type: 'resigned', endDate: '2026-12-30' }).refund_amount).toBe(60000);
  });
});

describe('期滿結束後才登錄的留停（規則 9）', () => {
  const expired = (over: Partial<ContractRow> = {}) =>
    contract({ start_month: '2026-05', sign_date: '2026-05-01', end_type: 'expired', last_month: '2027-04', end_date: '2027-04-30', end_info: { notice_date: '2027-03-01', term_no: 1 }, ...over });
  const successor = contract({ id: 'c2', start_month: '2027-05', sign_date: '2027-03-01', term_years: 2, monthly_amount: 7000, origin: 'term_change', previous_contract_id: 'c1' });
  const leave = [move('leave_without_pay', '2027-04-10'), move('return_to_work', '2027-04-21')];
  const rows = (i: CalcInput, month: string) => monthDraft(i, month).lines.map((l) => [l.contract_id, l.status, l.amount]);
  const base = (over: Partial<CalcInput> = {}) => input({ contracts: [expired()], lines: paid('2026-05', '2027-03'), movements: leave, today: '2027-05-10', ...over });

  it('順延的月份照發，沒有 term_no 的舊紀錄也一樣', () => {
    for (const end_info of [{ notice_date: '2027-03-01', term_no: 1 }, { note: '匯入' }]) {
      const i = base({ contracts: [expired({ end_info })] });
      expect(rows(i, '2027-04')).toEqual([['c1', 'paused', 0]]);
      const after = { ...i, lines: [...i.lines, line('2027-04', { status: 'paused', base: 0, amount: 0 })] };
      expect(rows(after, '2027-05')).toEqual([['c1', 'pay', 5000]]);
      expect(rows(after, '2027-06')).toEqual([]);
      expect(contractSummary(after, after.contracts[0]).due_month).toBe('2027-05');
    }
  });
  it('改年限的新約起算月一併順延，不重疊', () => {
    const i = base({ contracts: [expired(), successor] });
    expect(rows(i, '2027-05')).toEqual([['c1', 'pay', 5000]]);
    expect(rows(i, '2027-06')).toEqual([['c2', 'pay', 7000]]);
    expect(pendingItems(i, '2027-05')).toEqual([]);
    expect(contractSummary(i, successor).term_start).toBe('2027-06');
    expect(contractSchedule(i, successor)[0].month).toBe('2027-06');
  });
  it('新約已有確認明細就以明細起算，不再移動', () => {
    const i = base({ contracts: [expired(), successor], movements: [], lines: [...paid('2026-05', '2027-04'), line('2027-05', { contract_id: 'c2', base: 7000, amount: 7000 })], adjustments: [adj({ kind: 'leave_clawback', amount: -5000, target_month: '2027-02', pay_month: '2027-06' })], today: '2027-07-10' });
    expect(contractSummary(i, successor).term_start).toBe('2027-05');
    // 順延到的 2027-05 已經確認而舊約沒有發 → 提示補發
    expect(pendingItems(i)).toMatchObject([{ type: 'mismatch', contract_id: 'c1', month: '2027-05', blocking: false }]);
  });
  it('長期未復職：舊約持續順延、新約不起算', () => {
    const i = base({ contracts: [expired(), successor], movements: [leave[0]], today: '2027-08-01' });
    expect(rows(i, '2027-07')).toEqual([['c1', 'paused', 0]]);
  });
  it('再簽新約不可和順延後的舊期重疊', () => {
    const i = base();
    const ctx = buildContext(i);
    expect(newContractError(i.contracts, 'ZZ001', '2027-05', undefined, ctx)).toContain('2027-05');
    expect(newContractError(i.contracts, 'ZZ001', '2027-06', undefined, ctx)).toBeNull();
  });
  it('順延期間離職（本期未做滿）要列提示', () => {
    const i = base({ movements: [...leave, move('resignation', '2027-05-10')] });
    expect(pendingItems(i).map((p) => [p.type, p.message.includes('撤銷終止')])).toContainEqual(['mismatch', true]);
  });
});

describe('終止日檢查', () => {
  const c = contract({ start_month: '2026-05', sign_date: '2026-05-01' });
  const moves = [move('resignation', '2026-08-31'), move('onboarding', '2027-01-01'), move('resignation', '2027-07-15')];
  const errors = (type: 'resigned' | 'breach', date: string, movements: MovementRow[] = moves) =>
    stopDateErrors(buildContext(input({ contracts: [c], movements, today: '2027-08-01' })), c, type, date).join();
  it('離職結案只認簽約日起第一筆離職紀錄', () => {
    expect(errors('resigned', '2027-07-15')).toContain('2026-08-31');
    expect(errors('resigned', '2026-08-31')).toBe('');
    expect(errors('resigned', '2026-08-31', [])).toContain('請先登錄離職');
  });
  it('違約日不可早於簽約日、不可是未來、不可晚於離職日', () => {
    expect(errors('breach', '2025-12-31', [])).toContain('不可早於');
    expect(errors('breach', '2027-08-02', [])).toContain('未來');
    expect(errors('breach', '2026-09-01')).toContain('不可晚於');
    expect(errors('breach', '2026-08-31')).toBe('');
  });
});

describe('某服務月份的實發淨額（留停扣回上限）', () => {
  const net = (lines: LineRow[], adjustments: AdjustmentRow[], month: string) => netPaid(buildContext(input({ lines, adjustments })), contract(), month);
  it('併入他月扣回或補發不影響該月可扣金額', () => {
    const clawed = [line('2026-05'), line('2026-06', { adjust: -5000, amount: 0 })];
    const claw = [adj({ kind: 'clawback', amount: -5000, pay_month: '2026-06', target_month: '2026-05', applied: true })];
    expect([net(clawed, claw, '2026-06'), net(clawed, claw, '2026-05')]).toEqual([5000, 0]);
    const made = [line('2026-06', { adjust: 4000, amount: 9000 })];
    expect(net(made, [adj({ amount: 4000, pay_month: '2026-06', target_month: '2026-05', applied: true })], '2026-06')).toBe(5000);
    expect(net(made, [], '2026-07')).toBeNull();
  });
});
