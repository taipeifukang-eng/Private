import { describe, expect, it } from 'vitest';
import {
  DISPOSAL_METHODS, DISPOSAL_METHOD_LABEL, SCRAP_MESSAGES, SCRAP_PHOTO_MAX, SCRAP_STATUSES, SCRAP_STATUS_LABEL, SCRAP_TRANSITIONS,
  scrapAbilities, scrapApproverBlock, validateActionNote, validateDisposalPayload, validateScrapPayload, type ScrapWho,
} from '../../../lib/workspace/general-affairs/scrap-rules';

// ga-s2 F4 設備報廢單純規則：狀態流轉、確認人限制（提出人／最後送出的人，管理員不繞過）、各角色在各狀態能做的事、欄位與照片檢查。
const U = { creator: '11111111-1111-4111-8111-111111111111', submitter: '22222222-2222-4222-8222-222222222222', boss: '33333333-3333-4333-8333-333333333333', mgr: '44444444-4444-4444-8444-444444444444' };
const EQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const who = (over: Partial<ScrapWho> = {}): ScrapWho => ({ userId: U.boss, manage: false, approve: false, storeMember: false, ...over });
const order = (status: string, over: Record<string, unknown> = {}) => ({ status, created_by: U.creator, submitted_by: U.submitter, store_id: 's1', ...over });

describe('F4 狀態與字典', () => {
  it('五個狀態都有中文名稱，處置方式五種都有中文名稱', () => {
    for (const s of SCRAP_STATUSES) expect(SCRAP_STATUS_LABEL[s], s).toBeTruthy();
    expect(DISPOSAL_METHODS).toEqual(['DISCARD', 'RECYCLE', 'SELL', 'DONATE', 'RETURN_VENDOR']);
    expect(DISPOSAL_METHOD_LABEL).toEqual({ DISCARD: '丟棄', RECYCLE: '回收', SELL: '變賣', DONATE: '捐贈', RETURN_VENDOR: '退回廠商' });
  });
  it('流轉表：送出 DRAFT→待確認、確認→待門市處理、駁回→草稿、回報→結案、撤回只能從草稿或待確認', () => {
    expect(SCRAP_TRANSITIONS.submit).toEqual({ from: ['DRAFT'], to: 'PENDING_APPROVAL' });
    expect(SCRAP_TRANSITIONS.approve).toEqual({ from: ['PENDING_APPROVAL'], to: 'WAITING_DISPOSAL' });
    expect(SCRAP_TRANSITIONS.reject).toEqual({ from: ['PENDING_APPROVAL'], to: 'DRAFT' });
    expect(SCRAP_TRANSITIONS.report_disposal).toEqual({ from: ['WAITING_DISPOSAL'], to: 'CLOSED' });
    expect(SCRAP_TRANSITIONS.cancel).toEqual({ from: ['DRAFT', 'PENDING_APPROVAL'], to: 'CANCELED' });
  });
  it('設備確認後的「待門市處理」不能撤回（設備已報廢）', () => {
    expect(SCRAP_TRANSITIONS.cancel.from).not.toContain('WAITING_DISPOSAL');
  });
});

describe('F4 scrapApproverBlock：提出人與最後送出的人不能自己確認', () => {
  it('建單人被擋、最後送出的人被擋、第三人可以', () => {
    expect(scrapApproverBlock(order('PENDING_APPROVAL'), U.creator)).toBe(SCRAP_MESSAGES.selfApproval);
    expect(scrapApproverBlock(order('PENDING_APPROVAL'), U.submitter)).toBe(SCRAP_MESSAGES.selfApproval);
    expect(scrapApproverBlock(order('PENDING_APPROVAL'), U.boss)).toBeNull();
  });
  it('白話訊息說得出為什麼', () => {
    expect(SCRAP_MESSAGES.selfApproval).toContain('不能自己確認');
    expect(SCRAP_MESSAGES.selfApproval).toContain('設備報廢確認');
  });
  it('沒有 userId 時不誤判', () => {
    expect(scrapApproverBlock({ created_by: null, submitted_by: null }, '')).toBeNull();
  });
});

describe('F4 scrapAbilities：每種人在每個狀態能做什麼', () => {
  const ga = who({ userId: U.creator, manage: true });
  const approver = who({ approve: true });
  const store = who({ storeMember: true });
  it('總務（設備管理）：草稿可改可送可撤，待確認可撤，其餘狀態都不能；沒有確認與回報（非該門市時仍可代報）', () => {
    const draft = scrapAbilities(order('DRAFT'), ga);
    expect(draft).toMatchObject({ canEdit: true, canSubmit: true, canCancel: true, canApprove: false, canReject: false, canDispose: false });
    const pend = scrapAbilities(order('PENDING_APPROVAL'), ga);
    expect(pend).toMatchObject({ canEdit: false, canSubmit: false, canCancel: true, canApprove: false });
    const wait = scrapAbilities(order('WAITING_DISPOSAL'), ga);
    expect(wait).toMatchObject({ canCancel: false, canEdit: false, canDispose: true }); // 總務代報
    for (const s of ['CLOSED', 'CANCELED']) expect(Object.values(scrapAbilities(order(s), ga)).filter((v) => v === true), s).toEqual([]);
  });
  it('主管（只有報廢確認）：只在待確認能確認與駁回，不能提出、修改、撤回、回報', () => {
    const pend = scrapAbilities(order('PENDING_APPROVAL'), approver);
    expect(pend).toMatchObject({ canApprove: true, canReject: true, canEdit: false, canSubmit: false, canCancel: false, canDispose: false, problem: null });
    for (const s of ['DRAFT', 'WAITING_DISPOSAL', 'CLOSED', 'CANCELED']) {
      const a = scrapAbilities(order(s), approver);
      expect(a.canApprove, s).toBe(false);
      expect(a.canReject, s).toBe(false);
    }
  });
  it('主管就是提出人或最後送出的人：不能確認也不能駁回，並有白話說明；管理員身分不繞過（旗標只看權限）', () => {
    for (const id of [U.creator, U.submitter]) {
      const a = scrapAbilities(order('PENDING_APPROVAL'), who({ userId: id, approve: true, manage: true }));
      expect(a).toMatchObject({ canApprove: false, canReject: false, problem: SCRAP_MESSAGES.selfApproval });
    }
  });
  it('店長（門市名單成員）：只在待門市處理能回報；不能提出、修改、撤回、確認', () => {
    expect(scrapAbilities(order('WAITING_DISPOSAL'), store)).toMatchObject({ canDispose: true, canEdit: false, canCancel: false, canApprove: false });
    for (const s of ['DRAFT', 'PENDING_APPROVAL', 'CLOSED', 'CANCELED']) expect(scrapAbilities(order(s), store).canDispose, s).toBe(false);
  });
  it('什麼權限都沒有的人什麼都不能做', () => {
    for (const s of SCRAP_STATUSES) expect(Object.entries(scrapAbilities(order(s), who())).filter(([k, v]) => k !== 'problem' && v === true), s).toEqual([]);
  });
});

describe('F4 validateScrapPayload', () => {
  const base = { equipment_id: EQ, reason: ' 老舊無法維修 ', disposal_method: 'DISCARD' };
  it('必填：原因、處置方式、（建立時）設備；原因會去頭尾空白', () => {
    const ok = validateScrapPayload(base, { requireEquipment: true });
    expect(ok).toMatchObject({ ok: true });
    if (ok.ok) expect(ok.value).toMatchObject({ reason: '老舊無法維修', disposal_method: 'DISCARD', equipment_id: EQ, replacement_equipment_id: null, request_id: null });
    expect(validateScrapPayload({ ...base, reason: '   ' }, { requireEquipment: true })).toEqual({ ok: false, message: '請填寫報廢原因' });
    expect(validateScrapPayload({ ...base, disposal_method: '' }, { requireEquipment: true })).toEqual({ ok: false, message: '請選擇處置方式' });
    expect(validateScrapPayload({ ...base, disposal_method: 'BURN' }, { requireEquipment: true })).toEqual({ ok: false, message: '請選擇處置方式' });
    expect(validateScrapPayload({ ...base, equipment_id: '' }, { requireEquipment: true })).toEqual({ ok: false, message: '請選擇要報廢的設備' });
    expect(validateScrapPayload({ ...base, equipment_id: '' }, { requireEquipment: false })).toMatchObject({ ok: true });
  });
  it('五種處置方式都接受', () => {
    for (const m of DISPOSAL_METHODS) expect(validateScrapPayload({ ...base, disposal_method: m }, { requireEquipment: true }), m).toMatchObject({ ok: true });
  });
  it('原因上限 500 字（含邊界）、id 格式、取代設備不可同一台', () => {
    expect(validateScrapPayload({ ...base, reason: 'x'.repeat(500) }, { requireEquipment: true })).toMatchObject({ ok: true });
    expect(validateScrapPayload({ ...base, reason: 'x'.repeat(501) }, { requireEquipment: true })).toMatchObject({ ok: false });
    expect(validateScrapPayload({ ...base, equipment_id: 'nope' }, { requireEquipment: true })).toMatchObject({ ok: false });
    expect(validateScrapPayload({ ...base, replacement_equipment_id: EQ }, { requireEquipment: true })).toEqual({ ok: false, message: '取代的新設備不可以是同一台' });
    expect(validateScrapPayload({ ...base, replacement_equipment_id: 'bad' }, { requireEquipment: true })).toMatchObject({ ok: false });
    expect(validateScrapPayload({ ...base, request_id: 'bad' }, { requireEquipment: true })).toMatchObject({ ok: false });
    expect(validateScrapPayload({ ...base, replacement_equipment_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', request_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }, { requireEquipment: true })).toMatchObject({ ok: true });
  });
});

describe('F4 validateDisposalPayload：處理回報必附照片', () => {
  it('0 張被擋（白話）、1 到 3 張可以、4 張被擋', () => {
    expect(validateDisposalPayload(0, '')).toEqual({ ok: false, message: SCRAP_MESSAGES.needPhoto });
    expect(SCRAP_MESSAGES.needPhoto).toContain('1 張');
    for (const n of [1, 2, SCRAP_PHOTO_MAX]) expect(validateDisposalPayload(n, ' 備註 '), String(n)).toEqual({ ok: true, note: '備註' });
    expect(validateDisposalPayload(SCRAP_PHOTO_MAX + 1, '')).toMatchObject({ ok: false });
    expect(validateDisposalPayload(1, '')).toEqual({ ok: true, note: null });
    expect(validateDisposalPayload(1, 'x'.repeat(501))).toMatchObject({ ok: false });
  });
});

describe('F4 validateActionNote：駁回與撤回已送出的單必須填原因', () => {
  it('駁回必填；撤回草稿不用、撤回待確認要；確認與送出不用', () => {
    expect(validateActionNote('reject', 'PENDING_APPROVAL', '')).toBe(SCRAP_MESSAGES.rejectReason);
    expect(validateActionNote('reject', 'PENDING_APPROVAL', '  ')).toBe(SCRAP_MESSAGES.rejectReason);
    expect(validateActionNote('reject', 'PENDING_APPROVAL', '請補資料')).toBeNull();
    expect(validateActionNote('cancel', 'DRAFT', '')).toBeNull();
    expect(validateActionNote('cancel', 'PENDING_APPROVAL', '')).toBe(SCRAP_MESSAGES.cancelReason);
    expect(validateActionNote('cancel', 'PENDING_APPROVAL', '誤開')).toBeNull();
    expect(validateActionNote('approve', 'PENDING_APPROVAL', '')).toBeNull();
    expect(validateActionNote('submit', 'DRAFT', undefined)).toBeNull();
    expect(validateActionNote('approve', 'PENDING_APPROVAL', 'x'.repeat(501))).toMatchObject(expect.stringContaining('500'));
  });
});
