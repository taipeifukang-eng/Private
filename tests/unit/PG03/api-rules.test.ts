import { describe, expect, it } from 'vitest';
import {
  blankUnknownEndDates, isOwnUpload, isUploadPath, parseAdjustBody, parseContractBody, parseEndBody, missingRefundChoices, parseImportOptions, parsePatchBody, parseRateBody,
  rpcError, sniffFile,
} from '@/lib/workspace/pharmacist-guarantee/api-rules';
import { workspaceNavigation } from '@/lib/workspace/navigation';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ok = { approver: '甲', approved_on: '2026-01-05', reason: '原因' };

describe('請求驗證', () => {
  it('合約：員編轉大寫、年限、日期、破例三項齊全', () => {
    expect(parseContractBody({ employee_code: ' zt1 ', term_years: 2, sign_date: '2026-02-01' })).toMatchObject({ employee_code: 'ZT1', store_id: null, exception: null });
    for (const over of [{ term_years: 3 }, { sign_date: '2026-02-30' }, { sign_date: '' }, { employee_code: '' }, { store_id: 'x' }, { exception: { approver: '甲' } }])
      expect(() => parseContractBody({ employee_code: 'A', term_years: 2, sign_date: '2026-02-01', ...over })).toThrow();
  });
  it('終止：改約要新約與同意、期滿要通知日、離職不可帶新約、免退只限離職違約', () => {
    const next = { term_years: 1, sign_date: '2026-03-01' };
    expect(parseEndBody({ type: 'converted', endDate: '2026-03-01', approval: ok, newContract: next }).newContract).toMatchObject({ term_years: 1 });
    for (const b of [
      { type: 'converted', endDate: '2026-03-01', approval: ok }, { type: 'converted', endDate: '2026-03-01', newContract: next }, { type: 'expired', endDate: '2026-03-31' },
      { type: 'resigned', endDate: '2026-03-31', newContract: next }, { type: 'expired', endDate: '2026-03-31', noticeDate: '2026-01-01', waive: ok }, { type: 'void', endDate: '2026-03-31' },
    ]) expect(() => parseEndBody(b)).toThrow();
  });
  it('補發扣回正負號、修改合約只收三欄、金額表檢查', () => {
    const adj = { version: 1, contract_id: ID, pay_month: '2026-02', target_month: '2026-01', amount: -100, kind: 'clawback', reason: 'r' };
    expect(parseAdjustBody(adj).adjust).not.toHaveProperty('id');
    for (const over of [{ amount: 100 }, { amount: 0 }, { amount: -1.5 }, { kind: 'makeup' }, { reason: ' ' }]) expect(() => parseAdjustBody({ ...adj, ...over })).toThrow();
    expect(parsePatchBody({ version: 1, note: '', monthly_amount: 1 }).patch).toEqual({ note: '' });
    expect(() => parsePatchBody({ version: 1, monthly_amount: 1 })).toThrow('沒有要修改');
    expect(() => parseRateBody({ version: 1, effective_from: '2030-01-01', regions: [{ key: 'a', name: '甲', counties: ['不存在市'], y1: 1, y2: 2 }] })).toThrow('不是有效的縣市');
  });
  it('匯入選項：免退要同意、員編轉大寫', () => {
    expect(parseImportOptions('{"through":"2026-11","decisions":{"a1":{"refund_status":"collected"}}}')).toEqual({ through: '2026-11', decisions: { A1: { refund_status: 'collected' } } });
    expect(parseImportOptions(null)).toEqual({ decisions: {} });
    for (const raw of ['x', '{"decisions":{"a":{"refund_status":"waived"}}}', '{"decisions":{"a":{"end_date":"2026-13-01"}}}']) expect(() => parseImportOptions(raw)).toThrow();
  });
  it('離職日沒填的決定留空；舊表已知或使用者填了的保留', () => {
    const result: any = {
      contracts: [{ id: 'a', end_date: '2026-10-31' }, { id: 'b', end_date: '2026-09-30' }, { id: 'c', end_date: '2026-11-05' }],
      decisions: [
        { contract_id: 'a', employee_code: 'A', end_date: '2026-10-31', end_date_known: false },
        { contract_id: 'b', employee_code: 'B', end_date: '2026-09-30', end_date_known: true },
        { contract_id: 'c', employee_code: 'C', end_date: '2026-11-05', end_date_known: false },
      ],
    };
    blankUnknownEndDates(result, { C: { end_date: '2026-11-05' } });
    expect(result.contracts.map((c: any) => c.end_date)).toEqual([null, '2026-09-30', '2026-11-05']);
    expect(result.decisions[0].end_date).toBe('');
  });
});

describe('檔案與錯誤', () => {
  it('上傳路徑只認 uploads/<使用者>/<uuid>.<副檔名>', () => {
    expect(isOwnUpload(`uploads/${ID}/${OTHER}.pdf`, ID)).toBe(true);
    expect(isOwnUpload(`uploads/${OTHER}/${ID}.pdf`, ID)).toBe(false);
    for (const p of [`uploads/${ID}/../${OTHER}.pdf`, `uploads/${ID}/${OTHER}.exe`, `uploads/${ID}/a.pdf`, `${ID}/${OTHER}.pdf`, `uploads/${ID}/x/${OTHER}.pdf`, `uploads/${ID}/${OTHER}.pdf.png`, ''])
      expect(isUploadPath(p), p).toBe(false);
  });
  it('依檔頭判斷型別', () => {
    const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(sniffFile(bytes('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffFile(bytes('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
    expect(sniffFile(bytes('\0\0\0\x18ftypheic'))).toBe('image/heic');
    expect(sniffFile(bytes('<html><script>'))).toBeNull();
  });
  it('資料庫錯誤轉 HTTP', () => {
    expect(rpcError('WORKSPACE_CONFLICT').status).toBe(409);
    expect(rpcError('WORKSPACE_LOCKED: 不可作廢')).toMatchObject({ status: 409, message: '不可作廢' });
    expect(rpcError('WORKSPACE_INVALID: 缺少通知日')).toMatchObject({ status: 400, message: '缺少通知日' });
    expect(rpcError('boom').status).toBe(503);
  });
});

describe('導覽入口', () => {
  const hrefs = (codes: string[], features: Parameters<typeof workspaceNavigation>[1]) =>
    workspaceNavigation({ has: (...c: string[]) => c.some((x) => codes.includes(x)), roleCodes: new Set() } as any, features)
      .flatMap((g) => g.items).filter((i) => i.href === '/admin/pharmacist-management');
  const fallback = new Set(['pharmacists']);
  it('只有保證金權限看得到；切回舊版時不顯示；原藥師權限照舊', () => {
    expect(hrefs([], {})).toHaveLength(0);
    expect(hrefs([], { pharmacistGuarantee: true })[0]).toMatchObject({ kind: 'pharmacists' });
    expect(hrefs([], { pharmacistGuarantee: true, fallbackKinds: fallback })).toHaveLength(0);
    expect(hrefs(['pharmacist.management.view'], { fallbackKinds: fallback })[0]).toMatchObject({ fallback: true, kind: undefined });
  });
});

describe('匯入寫入前：退款狀態一定要由使用者選', () => {
  const result = { decisions: [
    { employee_code: 'A1', employee_name: '甲', refund_amount: 5000 },
    { employee_code: 'A2', employee_name: '乙', refund_amount: 30000 },
    { employee_code: 'A3', employee_name: '丙', refund_amount: 0 },
  ] } as any;
  it('列出還沒選的人；沒有退款金額的不用選', () => {
    expect(missingRefundChoices(result, {})).toEqual(['A1 甲', 'A2 乙']);
    expect(missingRefundChoices(result, { A1: { refund_status: 'pending' }, A2: { end_date: '2026-11-05' } })).toEqual(['A2 乙']);
    expect(missingRefundChoices(result, { A1: { refund_status: 'collected' }, A2: { refund_status: 'pending' } })).toEqual([]);
  });
});
