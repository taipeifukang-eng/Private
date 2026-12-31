import { describe, expect, it } from 'vitest';
import {
  EXPORT_HEADER, buildAdjustment, buildEndRequest, buildImportOptions, decisionForms, missingRefundStatus, emptyApproval, emptyEndForm,
  emptyFilter, exportAoa, exportBlockReason, filterContracts, monthHeading, pendingActions, pharmacistPageMode,
  refundActions, subTabs, byFranchise, lineSummary, type AdjustForm,
} from '@/vue-workspace/src/lib/pharmacist-guarantee-view';

const caps = (over = {}) => ({ view: true, edit: false, confirm: false, admin: false, ...over });
const ok = { approver: '王經理', approved_on: '2026-12-01', reason: '測試原因' };

describe('匯出欄位與順序', () => {
  it('標題完全等於規格', () => {
    expect(EXPORT_HEADER).toEqual(['門市代號', '月份', '員編', '姓名', '藥師服務年限保證金', '備註']);
  });
  it('代號與員編是文字（保留前導零）、金額是數字、金額 0 不列、不加總計列', () => {
    const aoa = exportAoa([
      { store_code: '0007', month: '2026-12', employee_code: '00123', employee_name: '測試甲', amount: 7000, note: '' },
      { store_code: '0008', month: '2026-12', employee_code: 'T2', employee_name: '測試乙', amount: 0, note: '留停' },
    ]);
    expect(aoa).toEqual([EXPORT_HEADER, ['0007', '2026-12', '00123', '測試甲', 7000, '']]);
  });
  it('只有已確認月份可匯出，否則說明原因', () => {
    expect(exportBlockReason({ state: 'confirmed', month: '2026-11' })).toBe('');
    expect(exportBlockReason({ state: 'draft', month: '2026-12' })).toContain('先確認 2026-12');
    expect(exportBlockReason({ state: 'future', month: '2027-01' })).not.toBe('');
  });
});

describe('頁面模式與分頁', () => {
  it('只有保證金權限：不顯示原藥師分頁', () => {
    expect(pharmacistPageMode({ pharmacistGuarantee: true, pharmacistManagement: false })).toEqual({ original: false, guarantee: true });
    expect(pharmacistPageMode({ pharmacists: true })).toEqual({ original: true, guarantee: false });
  });
  it('匯入分頁只有 admin 且沒有資料時出現；待處理帶數量', () => {
    expect(subTabs(caps(), true, 0).map((t) => t.key)).not.toContain('import');
    expect(subTabs(caps({ admin: true }), false, 0).map((t) => t.key)).not.toContain('import');
    expect(subTabs(caps({ admin: true }), true, 3).map((t) => t.key)).toContain('import');
    expect(subTabs(caps(), false, 3).find((t) => t.key === 'pending')?.badge).toBe(3);
  });
  it('加盟店藥師分頁排在合約後面，只有檢視權限也看得到', () => {
    const keys = subTabs(caps(), false, 0).map((t) => t.key);
    expect(keys.slice(0, 3)).toEqual(['month', 'contracts', 'franchise']);
  });
  it('直營與加盟分開計算，相加＝全部；金額 0 或負數不算人數', () => {
    const list = [
      { employee_code: 'ZZ1', amount: 7000 }, { employee_code: 'zz1', amount: 1000 }, { employee_code: 'FK0123', amount: 0 },
      { employee_code: 'fkf1 ', amount: 5000 }, { employee_code: 'FKF2', amount: -100 },
    ];
    expect(lineSummary(byFranchise(list, false))).toEqual({ people: 1, total: 8000 });
    expect(lineSummary(byFranchise(list, true))).toEqual({ people: 1, total: 4900 });
    expect(lineSummary(list)).toEqual({ people: 2, total: 12900 });
  });
  it('標題含發放日，12 月在 1/15 發', () => {
    expect(monthHeading('2026-12')).toBe('12 月份（1/15 發放）');
  });
});

describe('終止表單', () => {
  const c = { due_month: '2027-04' };
  it('改約：經理同意必填，簽約日帶入新約', () => {
    const f = { ...emptyEndForm(), type: 'converted' as const, endDate: '2026-12-10' };
    expect(buildEndRequest(f, c).problem).toContain('改約同意');
    const r = buildEndRequest({ ...f, approval: ok }, c).request;
    expect(r).toMatchObject({ type: 'converted', endDate: '2026-12-10', approval: ok, newContract: { term_years: 2, sign_date: '2026-12-10' } });
  });
  it('期滿：通知日不晚於前一個月底不用同意；逾期必填；終止日是到期月月底', () => {
    const f = { ...emptyEndForm(), type: 'expired' as const, noticeDate: '2027-03-31' };
    expect(buildEndRequest(f, c).request).toEqual({ type: 'expired', endDate: '2027-04-30', noticeDate: '2027-03-31' });
    expect(buildEndRequest({ ...f, noticeDate: '2027-04-01' }, c).problem).toContain('逾期通知同意');
  });
  it('免退要填同意資料；離職不建新約', () => {
    const f = { ...emptyEndForm(), type: 'resigned' as const, endDate: '2026-12-01', waive: true };
    expect(buildEndRequest(f, c).problem).toContain('免退');
    const r = buildEndRequest({ ...f, waiveApproval: ok }, c).request!;
    expect(r.waive).toEqual(ok);
    expect(r.newContract).toBeUndefined();
  });
});

describe('補發扣回、退款、待處理、篩選、匯入', () => {
  const adj: AdjustForm = { id: '', contract_id: 'c', kind: 'clawback', pay_month: '2026-12', target_month: '2026-11', amount: 100, reason: '原因' };
  it('扣回送負數；服務月份晚於併入月份擋下', () => {
    expect(buildAdjustment(adj, 3).body).toMatchObject({ version: 3, amount: -100 });
    expect(buildAdjustment({ ...adj, kind: 'makeup' }, 3).body?.amount).toBe(100);
    expect(buildAdjustment({ ...adj, target_month: '2027-01' }, 3).problem).toContain('不可晚於');
  });
  it('退款狀態流轉與資料庫允許的一致', () => {
    expect(refundActions('pending').map((a) => a.to)).toEqual(['confirmed', 'waived']);
    expect(refundActions('confirmed').map((a) => a.to)).toEqual(['collected', 'pending']);
    expect(refundActions('collected').map((a) => a.to)).toEqual(['confirmed']);
    expect(refundActions('waived').map((a) => a.to)).toEqual(['pending']);
  });
  it('跨區二選一只給有 edit 權限的人', () => {
    const p = { type: 'cross_region' as const, blocking: true, contract_id: 'c', employee_code: 'T', employee_name: '甲', month: '2026-12', message: '' };
    expect(pendingActions(p, caps({ edit: true })).map((a) => a.key)).toEqual(['converted', 'breach', 'view']);
    expect(pendingActions(p, caps()).map((a) => a.key)).toEqual(['view']);
    // 已登錄期滿的約要先撤銷終止；調回提示與舊資料跨區只給查看
    for (const q of [{ ...p, needs_reopen: true }, { ...p, type: 'cross_returned' as const }, { ...p, type: 'import_cross_region' as const }])
      expect(pendingActions(q, caps({ edit: true })).map((a) => a.key)).toEqual(['view']);
  });
  it('合約篩選：到期月不含已結束', () => {
    const base = { employee_code: 'T1', employee_name: '甲', status: 'active', term_years: 2, region_key: 'north', due_month: '2027-04' };
    const list = [base, { ...base, employee_code: 'T2', status: 'ended' }] as any;
    expect(filterContracts(list, { ...emptyFilter(), due: '2027-04' }).map((x) => x.employee_code)).toEqual(['T1']);
    expect(filterContracts(list, { ...emptyFilter(), search: 't2' })).toHaveLength(1);
  });
  it('合約排序：未結束在前、員編自然排序、同員編起算月新的在前；篩選後相同', () => {
    const row = (employee_code: string, status: string, start_month: string) => ({ employee_code, employee_name: '甲', status, start_month, term_years: 2, region_key: 'north', due_month: '2027-04' });
    const list = [row('ZZ0002', 'ended', '2025-05'), row('ZZ171', 'active', '2025-05'), row('ZZ52', 'ended', '2025-05'), row('ZZ52', 'paused', '2025-05'), row('ZZ52', 'active', '2026-05'), row('ZZ9', 'upcoming', '2027-01')] as any;
    const keys = (rows: any[]) => rows.map((c) => `${c.employee_code} ${c.status} ${c.start_month}`);
    expect(keys(filterContracts(list, emptyFilter()))).toEqual([
      'ZZ9 upcoming 2027-01', 'ZZ52 active 2026-05', 'ZZ52 paused 2025-05', 'ZZ171 active 2025-05', 'ZZ0002 ended 2025-05', 'ZZ52 ended 2025-05',
    ]);
    expect(keys(filterContracts(list, { ...emptyFilter(), search: 'zz52' }))).toEqual(['ZZ52 active 2026-05', 'ZZ52 paused 2025-05', 'ZZ52 ended 2025-05']);
    expect(list[0].employee_code).toBe('ZZ0002'); // 不改動原陣列
  });
  it('匯入決定：離職日可留空；免退要同意資料', () => {
    const forms = decisionForms({ decisions: [{ employee_code: 'T1', employee_name: '甲', end_date: '', refund_status: 'pending', refund_amount: 5000 }] as any });
    // 退款狀態沒有預設值，要使用者自己選；沒選不送出
    expect(forms.T1.refund_status).toBe('');
    expect(buildImportOptions('', forms)).toEqual({ options: { decisions: {} }, problem: '' });
    const decisions = [{ employee_code: 'T1', employee_name: '甲', refund_amount: 5000 }] as any;
    expect(missingRefundStatus(decisions, forms)).toEqual(['T1 甲']);
    forms.T1.refund_status = 'pending';
    expect(missingRefundStatus(decisions, forms)).toEqual([]);
    expect(buildImportOptions('', forms)).toEqual({ options: { decisions: { T1: { refund_status: 'pending' } } }, problem: '' });
    const waived = { T1: { end_date: '', refund_status: 'waived', waiver: emptyApproval() } };
    expect(buildImportOptions('2026-11', waived).problem).toContain('T1');
  });
});
