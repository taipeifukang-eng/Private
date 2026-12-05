import { describe, expect, it } from 'vitest';
import {
  parseTransferTarget, placementAfterTransfer, transferAbilities, transferPlaceText, transferSideLabel, transferStatusLabel, transferTodoFilter,
} from '@/lib/workspace/general-affairs/transfer-rules';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const D1 = '33333333-3333-4333-8333-333333333333';
const E1 = '44444444-4444-4444-8444-444444444444';
const L1 = '55555555-5555-4555-8555-555555555555';

describe('轉入地點檢查 parseTransferTarget', () => {
  it('沒指定類型時，有門市就是轉到門市（舊版呼叫方式）', () => {
    const r = parseTransferTarget({ toStoreId: S1 }, 'EQUIPMENT');
    expect(r).toEqual({ ok: true, value: { p_to_kind: 'STORE', p_to_store_id: S1, p_to_department_id: null, p_to_custodian_id: null, p_to_location_id: null } });
  });
  it('轉到門市要選門市、格式要對', () => {
    expect(parseTransferTarget({ toKind: 'STORE' }, 'EQUIPMENT')).toEqual({ ok: false, message: '請選擇轉入門市' });
    expect(parseTransferTarget({ toKind: 'STORE', toStoreId: 'abc' }, 'EQUIPMENT')).toEqual({ ok: false, message: '轉入門市格式錯誤' });
  });
  it('轉到總部要選使用單位，保管員工可以不填', () => {
    expect(parseTransferTarget({ toKind: 'DEPARTMENT' }, 'EQUIPMENT')).toEqual({ ok: false, message: '請選擇轉入的總部使用單位' });
    const r = parseTransferTarget({ toKind: 'DEPARTMENT', toDepartmentId: D1 }, 'EQUIPMENT');
    expect(r).toEqual({ ok: true, value: { p_to_kind: 'DEPARTMENT', p_to_store_id: null, p_to_department_id: D1, p_to_custodian_id: null, p_to_location_id: null } });
    const r2 = parseTransferTarget({ toKind: 'DEPARTMENT', toDepartmentId: D1, toCustodianId: E1 }, 'EQUIPMENT');
    expect(r2.ok && r2.value.p_to_custodian_id).toBe(E1);
    expect(parseTransferTarget({ toKind: 'DEPARTMENT', toDepartmentId: D1, toCustodianId: 'x' }, 'EQUIPMENT')).toEqual({ ok: false, message: '保管人格式錯誤' });
  });
  it('轉到倉庫要選庫存位置', () => {
    expect(parseTransferTarget({ toKind: 'WAREHOUSE' }, 'EQUIPMENT')).toEqual({ ok: false, message: '請選擇轉入的庫存位置' });
    const r = parseTransferTarget({ toKind: 'WAREHOUSE', toLocationId: L1, toStoreId: S1, toDepartmentId: D1 }, 'EQUIPMENT');
    expect(r).toEqual({ ok: true, value: { p_to_kind: 'WAREHOUSE', p_to_store_id: null, p_to_department_id: null, p_to_custodian_id: null, p_to_location_id: L1 } });
  });
  it('設施只能轉到門市；類型不認得就擋', () => {
    expect(parseTransferTarget({ toKind: 'DEPARTMENT', toDepartmentId: D1 }, 'FACILITY')).toEqual({ ok: false, message: '設施只能轉到門市' });
    expect(parseTransferTarget({ toKind: 'WAREHOUSE', toLocationId: L1 }, 'FACILITY')).toEqual({ ok: false, message: '設施只能轉到門市' });
    expect(parseTransferTarget({ toKind: 'STORE', toStoreId: S1 }, 'FACILITY').ok).toBe(true);
    expect(parseTransferTarget({ toKind: 'MOON', toStoreId: S1 }, 'EQUIPMENT')).toEqual({ ok: false, message: '轉入地點類型錯誤' });
  });
});

describe('完成轉移後設備欄位（對應 ga_equipment_placement_check）', () => {
  const t = (b: Record<string, unknown>) => {
    const r = parseTransferTarget(b, 'EQUIPMENT');
    if (!r.ok) throw new Error(r.message);
    return placementAfterTransfer(r.value);
  };
  const satisfiesCheck = (p: ReturnType<typeof placementAfterTransfer>) =>
    (p.store_id !== null && p.use_department_id === null && p.inventory_location_id === null && p.custodian_employee_id === null) ||
    (p.store_id === null && (p.use_department_id !== null || p.inventory_location_id !== null));
  it('轉到門市：只剩 store_id，使用單位、庫存位置、保管人清空', () => {
    expect(t({ toStoreId: S2 })).toEqual({ store_id: S2, use_department_id: null, inventory_location_id: null, custodian_employee_id: null });
  });
  it('轉到總部：使用單位＋保管員工（可空），沒有門市與庫存位置', () => {
    expect(t({ toKind: 'DEPARTMENT', toDepartmentId: D1, toCustodianId: E1 })).toEqual({ store_id: null, use_department_id: D1, inventory_location_id: null, custodian_employee_id: E1 });
    expect(t({ toKind: 'DEPARTMENT', toDepartmentId: D1 }).custodian_employee_id).toBeNull();
  });
  it('轉到倉庫：只有庫存位置，沒有保管人', () => {
    expect(t({ toKind: 'WAREHOUSE', toLocationId: L1 })).toEqual({ store_id: null, use_department_id: null, inventory_location_id: L1, custodian_employee_id: null });
  });
  it('三種結果都滿足放置處限制', () => {
    for (const b of [{ toStoreId: S1 }, { toKind: 'DEPARTMENT', toDepartmentId: D1 }, { toKind: 'DEPARTMENT', toDepartmentId: D1, toCustodianId: E1 }, { toKind: 'WAREHOUSE', toLocationId: L1 }]) expect(satisfiesCheck(t(b))).toBe(true);
  });
});

describe('誰能確認哪一端 transferAbilities', () => {
  const store = (status: string) => ({ status, from_kind: 'STORE', to_kind: 'STORE', from_store_id: S1, to_store_id: S2 });
  it('門市對門市：只認各自那一店的店長，總務只能取消', () => {
    expect(transferAbilities(store('PENDING_HANDOVER'), { mine: [S1], manage: false })).toEqual({ canHandover: true, canReceive: false, canCancel: false });
    expect(transferAbilities(store('PENDING_HANDOVER'), { mine: [S2], manage: false }).canHandover).toBe(false);
    expect(transferAbilities(store('PENDING_RECEIVE'), { mine: [S2], manage: false }).canReceive).toBe(true);
    expect(transferAbilities(store('PENDING_RECEIVE'), { mine: [S1], manage: false }).canReceive).toBe(false);
    expect(transferAbilities(store('PENDING_HANDOVER'), { mine: [], manage: true })).toEqual({ canHandover: false, canReceive: false, canCancel: true });
  });
  it('舊資料沒有 kind 欄位時當作門市', () => {
    expect(transferAbilities({ status: 'PENDING_HANDOVER', from_store_id: S1, to_store_id: S2 }, { mine: [S1], manage: false }).canHandover).toBe(true);
  });
  it('總部或倉庫端：有設備管理權限的總務才能確認，店長不行', () => {
    const toHq = { status: 'PENDING_RECEIVE', from_kind: 'STORE', to_kind: 'DEPARTMENT', from_store_id: S1, to_store_id: null };
    expect(transferAbilities(toHq, { mine: [S1, S2], manage: false }).canReceive).toBe(false);
    expect(transferAbilities(toHq, { mine: [], manage: true }).canReceive).toBe(true);
    const fromHq = { status: 'PENDING_HANDOVER', from_kind: 'WAREHOUSE', to_kind: 'STORE', from_store_id: null, to_store_id: S2 };
    expect(transferAbilities(fromHq, { mine: [S2], manage: false }).canHandover).toBe(false);
    expect(transferAbilities(fromHq, { mine: [], manage: true }).canHandover).toBe(true);
  });
  it('門市端的 id 是空的時不會因為 mine 裡有空字串就放行', () => {
    expect(transferAbilities({ status: 'PENDING_RECEIVE', from_kind: 'STORE', to_kind: 'STORE', from_store_id: S1, to_store_id: null }, { mine: [''], manage: false }).canReceive).toBe(false);
  });
  it('已完成或已取消的單沒有任何動作', () => {
    expect(transferAbilities(store('COMPLETED'), { mine: [S1, S2], manage: true })).toEqual({ canHandover: false, canReceive: false, canCancel: false });
    expect(transferAbilities(store('CANCELLED'), { mine: [S1, S2], manage: true })).toEqual({ canHandover: false, canReceive: false, canCancel: false });
  });
});

describe('待我處理的查詢條件 transferTodoFilter', () => {
  it('沒有任何身分回 null', () => expect(transferTodoFilter([], false)).toBeNull());
  it('只有店長：只看自己門市那一端', () => {
    const f = transferTodoFilter([S1], false)!;
    expect(f).toContain(`from_store_id.in.(${S1})`);
    expect(f).toContain(`to_store_id.in.(${S1})`);
    expect(f).not.toContain('neq.STORE');
  });
  it('有管理權限的總務：另外看總部與倉庫那一端', () => {
    const f = transferTodoFilter([], true)!;
    expect(f).toContain('and(status.eq.PENDING_HANDOVER,from_kind.neq.STORE)');
    expect(f).toContain('and(status.eq.PENDING_RECEIVE,to_kind.neq.STORE)');
    expect(f).not.toContain('store_id.in');
  });
  it('兩種身分都有就合併', () => {
    const f = transferTodoFilter([S1, S2], true)!;
    expect(f).toContain(`in.(${S1},${S2})`);
    expect(f).toContain('neq.STORE');
  });
});

describe('畫面文字', () => {
  it('狀態文字：門市端說門市，總部或倉庫端說總務', () => {
    expect(transferStatusLabel('PENDING_HANDOVER', 'STORE', 'DEPARTMENT')).toBe('等轉出門市確認交出');
    expect(transferStatusLabel('PENDING_HANDOVER', 'DEPARTMENT', 'STORE')).toBe('等總務確認交出');
    expect(transferStatusLabel('PENDING_RECEIVE', 'DEPARTMENT', 'STORE')).toBe('等轉入門市確認收到');
    expect(transferStatusLabel('PENDING_RECEIVE', 'STORE', 'WAREHOUSE')).toBe('等總務確認收到');
    expect(transferStatusLabel('PENDING_RECEIVE')).toBe('等轉入門市確認收到');
    expect(transferStatusLabel('COMPLETED')).toBe('已完成');
    expect(transferStatusLabel('CANCELLED')).toBe('已取消');
  });
  it('端點名稱與轉出轉入文字', () => {
    expect(transferSideLabel('STORE')).toBe('門市');
    expect(transferSideLabel('WAREHOUSE')).toBe('總務');
    expect(transferSideLabel(undefined)).toBe('門市');
    expect(transferPlaceText('總部 資訊部', '0001 A 店')).toBe('總部 資訊部');
    expect(transferPlaceText(null, '0001 A 店')).toBe('0001 A 店');
    expect(transferPlaceText(null, null)).toBe('—');
  });
});
