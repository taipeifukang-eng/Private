import { describe, expect, it } from 'vitest';
import {
  canTransitionHandover, custodyAbilities, handoverAbilities, handoverPartyOf, handoverSignPath, handoverSignUrl, holdingAbilities, pendingCheckCount,
  statusAfterSign, validateChecks, validateCustodySign, validateHandoverCreate, validateSignature, HANDOVER_STATUSES,
} from '@/lib/workspace/general-affairs/handover-rules';

const OUT = '11111111-1111-4111-8111-111111111111';
const IN = '22222222-2222-4222-8222-222222222222';
const GA = '33333333-3333-4333-8333-333333333333';
const STORE = '44444444-4444-4444-8444-444444444444';
const SIG = 'data:image/png;base64,iVBORw0KGgo=';
const order = (o: Partial<{ status: string; out_signed_at: string | null; in_signed_at: string | null }> = {}) => ({ status: 'PENDING_SIGN', out_user_id: OUT, in_user_id: IN, out_signed_at: null, in_signed_at: null, ...o });

describe('店長交接單：狀態流轉', () => {
  it('建單後待簽收，簽完待結案，結案或取消就不能再動', () => {
    expect(canTransitionHandover('PENDING_SIGN', 'WAITING_CLOSE')).toBe(true);
    expect(canTransitionHandover('PENDING_SIGN', 'CANCELED')).toBe(true);
    expect(canTransitionHandover('WAITING_CLOSE', 'CLOSED')).toBe(true);
    expect(canTransitionHandover('WAITING_CLOSE', 'CANCELED')).toBe(true);
  });
  it('不能跳關或回頭', () => {
    expect(canTransitionHandover('PENDING_SIGN', 'CLOSED')).toBe(false);
    expect(canTransitionHandover('WAITING_CLOSE', 'PENDING_SIGN')).toBe(false);
    for (const s of ['CLOSED', 'CANCELED'] as const) for (const t of HANDOVER_STATUSES) expect(canTransitionHandover(s, t)).toBe(false);
  });
  it('一方簽完仍待簽收，雙方簽完才進待總務結案', () => {
    expect(statusAfterSign(order(), 'OUT')).toBe('PENDING_SIGN');
    expect(statusAfterSign(order({ in_signed_at: 'x' }), 'OUT')).toBe('WAITING_CLOSE');
    expect(statusAfterSign(order({ out_signed_at: 'x' }), 'IN')).toBe('WAITING_CLOSE');
    expect(statusAfterSign(order({ out_signed_at: 'x' }), 'OUT')).toBe('PENDING_SIGN');
  });
});

describe('店長交接單：誰能簽哪一欄', () => {
  it('身分只看單上登記的兩位店長', () => {
    expect(handoverPartyOf(order(), OUT)).toBe('OUT');
    expect(handoverPartyOf(order(), IN)).toBe('IN');
    expect(handoverPartyOf(order(), GA)).toBeNull();
    expect(handoverPartyOf(order(), '')).toBeNull();
  });
  it('交出店長只能簽交出那一欄，接收店長只能簽接收那一欄', () => {
    const out = handoverAbilities(order(), { userId: OUT, manage: false, sign: true });
    const inn = handoverAbilities(order(), { userId: IN, manage: false, sign: true });
    expect(out).toMatchObject({ party: 'OUT', canCheck: true, canSign: true, canView: true, canClose: false, canCancel: false });
    expect(inn).toMatchObject({ party: 'IN', canCheck: true, canSign: true });
  });
  it('總務（管理權限）即使有簽收權限，只要不是單上的店長就不能簽、不能點收', () => {
    const ga = handoverAbilities(order(), { userId: GA, manage: true, sign: true });
    expect(ga.party).toBeNull();
    expect(ga.canSign).toBe(false);
    expect(ga.canCheck).toBe(false);
    expect(ga.canView).toBe(true);
    expect(ga.signProblem).toContain('只有這張交接單上');
  });
  it('不是單上的店長也不是總務，看不到這張單', () => {
    expect(handoverAbilities(order(), { userId: GA, manage: false, sign: true }).canView).toBe(false);
  });
  it('單上店長沒有簽收權限就不能簽，並說明原因', () => {
    const r = handoverAbilities(order(), { userId: OUT, manage: false, sign: false });
    expect(r.canSign).toBe(false);
    expect(r.signProblem).toContain('權限');
  });
  it('簽過就不能再簽，也不能再改點收；另一方不受影響', () => {
    const o = order({ out_signed_at: '2026-12-04T00:00:00Z' });
    const out = handoverAbilities(o, { userId: OUT, manage: false, sign: true });
    expect(out.canSign).toBe(false);
    expect(out.canCheck).toBe(false);
    expect(out.signProblem).toContain('已經簽過');
    expect(handoverAbilities(o, { userId: IN, manage: false, sign: true }).canSign).toBe(true);
  });
  it('待結案、已結案、已取消的單店長都不能簽', () => {
    for (const status of ['WAITING_CLOSE', 'CLOSED', 'CANCELED']) {
      expect(handoverAbilities(order({ status }), { userId: IN, manage: false, sign: true }).canSign, status).toBe(false);
    }
  });
  it('結案只有總務、雙方都簽完、待結案時可以', () => {
    const both = order({ status: 'WAITING_CLOSE', out_signed_at: 'a', in_signed_at: 'b' });
    expect(handoverAbilities(both, { userId: GA, manage: true, sign: false }).canClose).toBe(true);
    expect(handoverAbilities(both, { userId: OUT, manage: false, sign: true }).canClose).toBe(false);
    expect(handoverAbilities(order({ status: 'WAITING_CLOSE', out_signed_at: 'a' }), { userId: GA, manage: true, sign: false }).canClose).toBe(false);
    expect(handoverAbilities(order(), { userId: GA, manage: true, sign: false }).canClose).toBe(false);
  });
  it('取消只有總務，且只有進行中的單', () => {
    expect(handoverAbilities(order(), { userId: GA, manage: true, sign: false }).canCancel).toBe(true);
    expect(handoverAbilities(order({ status: 'WAITING_CLOSE' }), { userId: GA, manage: true, sign: false }).canCancel).toBe(true);
    expect(handoverAbilities(order({ status: 'CLOSED' }), { userId: GA, manage: true, sign: false }).canCancel).toBe(false);
    expect(handoverAbilities(order(), { userId: OUT, manage: false, sign: true }).canCancel).toBe(false);
  });
});

const A_ID = '11111111-1111-4111-8111-111111111111';
const B_ID = '22222222-2222-4222-8222-222222222222';
describe('店長交接單：點收與簽名輸入檢查', () => {
  it('有差異必須寫說明，無誤不留說明', () => {
    expect(validateChecks([{ item_id: A_ID, status: 'DIFF' }])).toEqual({ ok: false, message: '有差異的項目請寫明差異原因' });
    expect(validateChecks([{ item_id: A_ID, status: 'DIFF', note: '  ' }]).ok).toBe(false);
    const r = validateChecks([{ item_id: A_ID, status: 'OK', note: '多餘' }, { item_id: B_ID, status: 'DIFF', note: ' 螢幕破裂 ' }]);
    expect(r).toEqual({ ok: true, value: [{ item_id: A_ID, status: 'OK', note: null }, { item_id: B_ID, status: 'DIFF', note: '螢幕破裂' }] });
  });
  it('點收項目 id 必須是 UUID，亂字串回白話錯誤而不是資料庫錯誤', () => {
    expect(validateChecks([{ item_id: 'abc', status: 'OK' }])).toEqual({ ok: false, message: '點收內容格式錯誤' });
    expect(validateChecks([{ item_id: "1' or 1=1", status: 'OK' }]).ok).toBe(false);
    expect(validateChecks([{ item_id: A_ID, status: 'OK' }]).ok).toBe(true);
  });
  it('狀態只能是無誤或有差異；內容格式與長度', () => {
    expect(validateChecks([{ item_id: A_ID, status: 'PENDING' }]).ok).toBe(false);
    expect(validateChecks([]).ok).toBe(false);
    expect(validateChecks('x').ok).toBe(false);
    expect(validateChecks([{ item_id: A_ID, status: 'DIFF', note: 'x'.repeat(301) }]).ok).toBe(false);
  });
  it('簽名前自己那一欄沒點收的項數', () => {
    const items = [{ id: '1', out_status: 'OK', in_status: 'PENDING' }, { id: '2', out_status: 'PENDING', in_status: 'PENDING' }];
    expect(pendingCheckCount(items, 'OUT')).toBe(1);
    expect(pendingCheckCount(items, 'IN')).toBe(2);
  });
  it('簽名圖只收圖片 data URL', () => {
    expect(validateSignature(SIG)).toBeNull();
    expect(validateSignature('')).toBe('請先簽名');
    expect(validateSignature(undefined)).toBe('請先簽名');
    expect(validateSignature('https://example.com/a.png')).not.toBeNull();
    expect(validateSignature('data:text/html;base64,AAAA')).not.toBeNull();
    expect(validateSignature('data:image/png;base64,' + 'A'.repeat(1_500_000))).not.toBeNull();
  });
  it('建單：門市與兩位店長必填、不能同一人', () => {
    expect(validateHandoverCreate({ store_id: STORE, out_user_id: OUT, in_user_id: IN, note: ' 備註 ' })).toEqual({ ok: true, value: { store_id: STORE, out_user_id: OUT, in_user_id: IN, note: '備註' } });
    expect(validateHandoverCreate({ store_id: STORE, out_user_id: OUT, in_user_id: OUT }).ok).toBe(false);
    expect(validateHandoverCreate({ store_id: 'x', out_user_id: OUT, in_user_id: IN }).ok).toBe(false);
    expect(validateHandoverCreate({ store_id: STORE, out_user_id: OUT, in_user_id: IN, note: 'x'.repeat(501) }).ok).toBe(false);
  });
});

describe('店長交接單：QR 網址', () => {
  it('開新版工作台的手機簽收頁（hash 路由）', () => {
    expect(handoverSignPath(STORE)).toBe(`/workspace/index.html#/open/ga-handover-sign/${STORE}`);
    expect(handoverSignUrl(STORE, { NEXT_PUBLIC_SITE_URL: 'https://example.com/' })).toBe(`https://example.com/workspace/index.html#/open/ga-handover-sign/${STORE}`);
  });
  it('沒設網域就丟錯，不退回瀏覽器網址', () => {
    expect(() => handoverSignUrl(STORE, {})).toThrow();
  });
});

describe('人員設備交接單：狀態與按鈕', () => {
  it('進行中且未簽：可編輯、可簽名、可取消，不能結案', () => {
    const a = custodyAbilities({ status: 'OPEN', signed_at: null, receiver_employee_id: null }, { manage: true });
    expect(a).toMatchObject({ canEdit: true, canSign: true, canClose: false, canCancel: true, closeOutcome: 'HOLDING' });
    expect(a.closeProblem).toContain('簽名');
  });
  it('已簽名才能結案；有接手人結案轉保管人，沒有轉暫管', () => {
    const withReceiver = custodyAbilities({ status: 'OPEN', signed_at: 'x', receiver_employee_id: 'r' }, { manage: true });
    expect(withReceiver).toMatchObject({ canClose: true, canSign: false, closeOutcome: 'TRANSFER', closeProblem: null });
    expect(custodyAbilities({ status: 'OPEN', signed_at: 'x' }, { manage: true }).closeOutcome).toBe('HOLDING');
  });
  it('已結案或取消的單全部不能動；沒有管理權限也不能動', () => {
    for (const status of ['CLOSED', 'CANCELED']) {
      expect(custodyAbilities({ status, signed_at: 'x' }, { manage: true })).toMatchObject({ canEdit: false, canSign: false, canClose: false, canCancel: false });
    }
    expect(custodyAbilities({ status: 'OPEN', signed_at: 'x' }, { manage: false })).toMatchObject({ canEdit: false, canSign: false, canClose: false, canCancel: false });
  });
  it('簽名：電子要有簽名圖，紙本不用', () => {
    expect(validateCustodySign('ELECTRONIC', SIG)).toEqual({ ok: true, method: 'ELECTRONIC', signature: SIG });
    expect(validateCustodySign('ELECTRONIC', '').ok).toBe(false);
    expect(validateCustodySign('PAPER', null)).toEqual({ ok: true, method: 'PAPER', signature: null });
    expect(validateCustodySign('FAX', SIG).ok).toBe(false);
  });
});

describe('總務暫管清單', () => {
  it('只有暫管中且有管理權限才能整份轉給新人', () => {
    expect(holdingAbilities({ status: 'HOLDING' }, { manage: true }).canTransfer).toBe(true);
    expect(holdingAbilities({ status: 'TRANSFERRED' }, { manage: true }).canTransfer).toBe(false);
    expect(holdingAbilities({ status: 'HOLDING' }, { manage: false }).canTransfer).toBe(false);
  });
});
