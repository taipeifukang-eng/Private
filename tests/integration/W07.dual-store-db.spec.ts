import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { insertHistory } from '../support/w06-fixtures';
import {
  DUAL_TYPES, adminDb, adminUserId, assignOp, assignmentStores, assignmentsOf, dc, dualActiveOn, dualHistory, dualRole, dualSave, dualSaveOk, dualState, dualStatus, dualVoid, dualVoidOk,
  endOp, purgeDual, registerW06, seedDualEmployee, ztStores, type ZtStore,
} from '../support/w07-dual-fixtures';

// 雙店長人員異動（補丁 143）資料庫整合測試：兩張表與歷史列、擔任／取消驗證與錯誤碼、重送冪等、輔助函式（state／role／active_on／status）、
// 作廢最新一筆（X4）、異動編輯刪除不被雙店長列阻擋（X9）。名單效果（recompute 的雙店長整合）由第二階段 rosterdb 驗證，本檔只確認呼叫 recompute 成功並回傳結果。
// 員編只用 FKF7xxxx（流水 4～10、13、14）、保留月份 2099-xx、測試門市 ZT01～ZT05，測後清除。

const c = { a: dc(4), b: dc(5), c: dc(6), d: dc(7), e: dc(8), f: dc(9), g: dc(10), h: dc(13), i: dc(14) };
const all = () => Object.values(c);
const errOf = (r: { error: { message: string; details?: string } | null }) => r.error?.message ?? '';

test.describe('W07 雙店長異動（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let z: Awaited<ReturnType<typeof ztStores>>;
  let zs: string[];
  const reset = () => purgeDual(all(), zs);
  const s = (st: ZtStore, role: 'manager' | 'acting_manager' = 'manager') => ({ store_id: st.id, role });
  const seed = (code: string, st: ZtStore = z.ZT01) => seedDualEmployee(code, st);

  test.beforeAll(async () => {
    z = await ztStores();
    zs = Object.values(z).map((x) => x.id);
    await reset();
  });
  test.afterAll(async () => {
    await registerW06(all()).catch(() => undefined);
    await reset().catch(() => undefined);
  });
  test.beforeEach(async () => {
    await reset();
  });

  test('擔任：寫入一段、各店明細與每店一筆歷史列（含店長／代理店長）；輔助函式依月份回傳狀態與角色', async () => {
    await seed(c.a);
    const out = await dualSaveOk([assignOp({ code: c.a, date: '2099-08-10', stores: [s(z.ZT01, 'manager'), s(z.ZT02, 'acting_manager')], notes: '測試擔任' })]);
    expect(out.created).toBe(1);
    expect(out.ops[0]).toMatchObject({ action: 'assign', employee_code: c.a, effective_date: '2099-08-10' });
    expect(out.ops[0].history_ids).toHaveLength(2);
    expect(out.ops[0].roster).toMatchObject({ updated: expect.any(Number), created: expect.any(Number) });

    const segs = await assignmentsOf(c.a);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ employee_name: `DL ${c.a.slice(-4)}`, start_date: '2099-08-10', end_date: null, keep_store_id: null, notes: '測試擔任', voided_at: null });
    const st = await assignmentStores(segs[0].id);
    expect(st.find((x) => x.store_id === z.ZT01.id)?.role).toBe('manager');
    expect(st.find((x) => x.store_id === z.ZT02.id)?.role).toBe('acting_manager');

    const hist = await dualHistory(c.a);
    expect(hist).toHaveLength(2);
    for (const h of hist) expect(h).toMatchObject({ movement_type: 'dual_store_assign', movement_date: '2099-08-10', dual_assignment_id: segs[0].id, old_value: null, notes: '測試擔任' });
    expect(hist.find((h) => h.store_id === z.ZT01.id)?.new_value).toBe('店長');
    expect(hist.find((h) => h.store_id === z.ZT02.id)?.new_value).toBe('代理店長');

    // 生效月之前無關；生效月起每個月、兩家店都 active；未列入的門市無關
    expect(await dualState(c.a, z.ZT01.id, '2099-07')).toBeNull();
    for (const ym of ['2099-08', '2099-09', '2100-01']) {
      expect(await dualState(c.a, z.ZT01.id, ym)).toBe('active');
      expect(await dualState(c.a, z.ZT02.id, ym)).toBe('active');
    }
    expect(await dualState(c.a, z.ZT03.id, '2099-08')).toBeNull();
    expect(await dualRole(c.a, z.ZT01.id, '2099-09')).toBe('manager');
    expect(await dualRole(c.a, z.ZT02.id, '2099-09')).toBe('acting_manager');
    expect(await dualRole(c.a, z.ZT03.id, '2099-09')).toBeNull();
    // 其他員編不受影響
    expect(await dualState(c.b, z.ZT01.id, '2099-08')).toBeNull();

    // 某日是否在雙店長期間（X5）：生效日當天起算
    expect(await dualActiveOn(c.a, '2099-08-09')).toBe(false);
    expect(await dualActiveOn(c.a, '2099-08-10')).toBe(true);
    expect(await dualActiveOn(c.a, '2150-01-01')).toBe(true);

    const status = await dualStatus(c.a);
    expect(status.active).toMatchObject({ assignment_id: segs[0].id, start_date: '2099-08-10' });
    expect((status.active.stores as any[]).map((x) => x.role).sort()).toEqual(['acting_manager', 'manager']);
    expect(status.last_end_date).toBeNull();
    expect(status.latest_action).toMatchObject({ action: 'assign', assignment_id: segs[0].id, date: '2099-08-10' });
    expect(status.latest_action.history_ids).toHaveLength(2);
  });

  test('取消：取消月仍算雙店長，次月起留任店 ended_keep、其他店 ended_drop；取消日當天起不再算雙店長期間；歷史列每店一筆', async () => {
    await seed(c.a);
    await dualSaveOk([assignOp({ code: c.a, date: '2099-07-05', stores: [s(z.ZT01), s(z.ZT02, 'acting_manager'), s(z.ZT03)] })]);
    const out = await dualSaveOk([endOp({ code: c.a, date: '2099-08-15', keep: z.ZT02.id, notes: '測試取消' })]);
    expect(out.ops[0]).toMatchObject({ action: 'end', effective_date: '2099-08-15' });
    expect(out.ops[0].history_ids).toHaveLength(3);

    const seg = (await assignmentsOf(c.a))[0];
    expect(seg).toMatchObject({ end_date: '2099-08-15', keep_store_id: z.ZT02.id, end_notes: '測試取消' });
    const ends = (await dualHistory(c.a)).filter((h) => h.movement_type === 'dual_store_end');
    expect(ends).toHaveLength(3);
    for (const h of ends) expect(h).toMatchObject({ movement_date: '2099-08-15', dual_assignment_id: seg.id, notes: '測試取消' });
    expect(ends.find((h) => h.store_id === z.ZT02.id)).toMatchObject({ old_value: '代理店長', new_value: '留任' });
    expect(ends.find((h) => h.store_id === z.ZT01.id)).toMatchObject({ old_value: '店長', new_value: '不再兼任' });
    expect(ends.find((h) => h.store_id === z.ZT03.id)).toMatchObject({ old_value: '店長', new_value: '不再兼任' });

    // 取消當月三家都還是 active；次月起留任店 ended_keep、其他 ended_drop
    for (const st of [z.ZT01, z.ZT02, z.ZT03]) expect(await dualState(c.a, st.id, '2099-08')).toBe('active');
    expect(await dualState(c.a, z.ZT02.id, '2099-09')).toBe('ended_keep');
    expect(await dualState(c.a, z.ZT01.id, '2099-09')).toBe('ended_drop');
    expect(await dualState(c.a, z.ZT03.id, '2099-09')).toBe('ended_drop');
    expect(await dualRole(c.a, z.ZT02.id, '2099-09')).toBe('acting_manager');
    // 取消日當天起不再算期間（取消後同日可登記調店）
    expect(await dualActiveOn(c.a, '2099-08-14')).toBe(true);
    expect(await dualActiveOn(c.a, '2099-08-15')).toBe(false);
    const status = await dualStatus(c.a);
    expect(status.active).toBeNull();
    expect(status.last_end_date).toBe('2099-08-15');
    expect(status.latest_action).toMatchObject({ action: 'end', assignment_id: seg.id });
  });

  test('擔任驗證：門市不足 2 間、重複門市、角色不合法、不存在的門市、姓名與主檔不符、員編不存在、日期不合法，全部擋下且不留資料', async () => {
    await seed(c.a);
    const base = { code: c.a, date: '2099-08-10' };
    const cases: [string, unknown, string][] = [
      ['只有 1 間', [assignOp({ ...base, stores: [s(z.ZT01)] })], 'WORKSPACE_DUAL_STORES'],
      ['同一間重複兩次（同角色去重後剩 1 間）', [assignOp({ ...base, stores: [s(z.ZT01), s(z.ZT01)] })], 'WORKSPACE_DUAL_STORES'],
      ['同一間兩種角色', [assignOp({ ...base, stores: [s(z.ZT01, 'manager'), s(z.ZT01, 'acting_manager'), s(z.ZT02)] })], 'WORKSPACE_INVALID'],
      ['角色不合法', [assignOp({ ...base, stores: [s(z.ZT01), { store_id: z.ZT02.id, role: 'boss' as never }] })], 'WORKSPACE_INVALID'],
      ['門市編號格式錯誤', [assignOp({ ...base, stores: [s(z.ZT01), { store_id: 'abc', role: 'manager' }] })], 'WORKSPACE_INVALID'],
      ['門市不存在', [assignOp({ ...base, stores: [s(z.ZT01), { store_id: randomUUID(), role: 'manager' }] })], 'WORKSPACE_STORE_CHANGED'],
      ['姓名與主檔不符', [assignOp({ ...base, name: '不是他', stores: [s(z.ZT01), s(z.ZT02)] })], 'WORKSPACE_EMPLOYEE_CHANGED'],
      ['員編不存在', [assignOp({ code: dc(14), date: '2099-08-10', stores: [s(z.ZT01), s(z.ZT02)] })], 'WORKSPACE_EMPLOYEE'],
      ['日期格式錯誤', [{ ...assignOp({ ...base, stores: [s(z.ZT01), s(z.ZT02)] }), effective_date: '2099/08/10' }], 'WORKSPACE_INVALID'],
      ['日期不存在（2 月 31 日）', [{ ...assignOp({ ...base, stores: [s(z.ZT01), s(z.ZT02)] }), effective_date: '2099-02-31' }], 'WORKSPACE_INVALID'],
      ['日期早於 1912', [{ ...assignOp({ ...base, stores: [s(z.ZT01), s(z.ZT02)] }), effective_date: '1911-12-31' }], 'WORKSPACE_INVALID'],
      ['動作不合法', [{ ...assignOp({ ...base, stores: [s(z.ZT01), s(z.ZT02)] }), action: 'noop' }], 'WORKSPACE_INVALID'],
      ['不是陣列', { action: 'assign' }, 'WORKSPACE_INVALID'],
      ['空陣列', [], 'WORKSPACE_INVALID'],
    ];
    for (const [label, ops, code] of cases) {
      const r = await dualSave(ops);
      expect(errOf(r), label).toContain(code);
    }
    // 操作者不存在
    expect(errOf(await dualSave([assignOp({ ...base, stores: [s(z.ZT01), s(z.ZT02)] })], { actor: randomUUID() }))).toContain('WORKSPACE_FORBIDDEN');
    expect(errOf(await dualSave([assignOp({ ...base, stores: [s(z.ZT01), s(z.ZT02)] })], { actor: null }))).toContain('WORKSPACE_INVALID');
    expect(await assignmentsOf(c.a)).toHaveLength(0);
    expect(await dualHistory(c.a)).toHaveLength(0);
  });

  test('擔任：已有進行中的一段就擋（OVERLAP，資料庫唯一索引也擋）；取消後再擔任不得早於上一段取消日（同日可）', async () => {
    await seed(c.a);
    await dualSaveOk([assignOp({ code: c.a, date: '2099-07-01', stores: [s(z.ZT01), s(z.ZT02)] })]);
    const again = await dualSave([assignOp({ code: c.a, date: '2099-08-01', stores: [s(z.ZT01), s(z.ZT03)] })]);
    expect(errOf(again)).toContain('WORKSPACE_DUAL_OVERLAP');
    expect(again.error?.details ?? '').toContain('op=1');
    // 唯一索引：繞過函式直接再塞一段進行中，資料庫要擋
    const direct = await adminDb().from('employee_dual_store_assignments').insert({ employee_code: c.a, employee_name: 'x', start_date: '2099-08-01', created_by: adminUserId() });
    expect(direct.error?.message ?? '').toMatch(/uq_dual_assignment_active|duplicate key/);

    await dualSaveOk([endOp({ code: c.a, date: '2099-08-20', keep: z.ZT01.id })]);
    const early = await dualSave([assignOp({ code: c.a, date: '2099-08-19', stores: [s(z.ZT01), s(z.ZT03)] })]);
    expect(errOf(early)).toContain('WORKSPACE_DUAL_DATE');
    await dualSaveOk([assignOp({ code: c.a, date: '2099-08-20', stores: [s(z.ZT01), s(z.ZT03)] })]); // 同日可
    expect(await assignmentsOf(c.a)).toHaveLength(2);
  });

  test('取消驗證：沒有進行中的一段、留任門市不在該段內或格式錯、取消日早於起始日，全部擋下', async () => {
    await seed(c.a);
    expect(errOf(await dualSave([endOp({ code: c.a, date: '2099-08-10', keep: z.ZT01.id })]))).toContain('WORKSPACE_DUAL_NOT_ACTIVE');
    await dualSaveOk([assignOp({ code: c.a, date: '2099-08-10', stores: [s(z.ZT01), s(z.ZT02)] })]);
    expect(errOf(await dualSave([endOp({ code: c.a, date: '2099-08-20', keep: z.ZT03.id })]))).toContain('WORKSPACE_DUAL_KEEP_INVALID');
    expect(errOf(await dualSave([{ ...endOp({ code: c.a, date: '2099-08-20', keep: z.ZT01.id }), keep_store_id: 'abc' }]))).toContain('WORKSPACE_DUAL_KEEP_INVALID');
    expect(errOf(await dualSave([{ ...endOp({ code: c.a, date: '2099-08-20', keep: z.ZT01.id }), keep_store_id: undefined }]))).toContain('WORKSPACE_DUAL_KEEP_INVALID');
    expect(errOf(await dualSave([endOp({ code: c.a, date: '2099-08-09', keep: z.ZT01.id })]))).toContain('WORKSPACE_DUAL_DATE');
    expect(errOf(await dualSave([endOp({ code: c.a, date: '2099-08-20', keep: z.ZT01.id, name: '不是他' })]))).toContain('WORKSPACE_EMPLOYEE_CHANGED');
    // 起始日當天取消可以（同日取消）
    await dualSaveOk([endOp({ code: c.a, date: '2099-08-10', keep: z.ZT01.id })]);
    expect((await assignmentsOf(c.a))[0]).toMatchObject({ start_date: '2099-08-10', end_date: '2099-08-10' });
  });

  test('同日改組：取消（留 A）＋擔任（A＋C）在同一個呼叫；取消月 B 仍算、A 取新角色；次月 B 不列、C 起算；失敗的後一個動作會讓前一個一起還原', async () => {
    await seed(c.a);
    await dualSaveOk([assignOp({ code: c.a, date: '2099-07-01', stores: [s(z.ZT01, 'manager'), s(z.ZT02, 'manager')] })]);
    // 後一個動作失敗（只有 1 間）→ 前一個取消也要還原
    const bad = await dualSave([endOp({ code: c.a, date: '2099-08-12', keep: z.ZT01.id }), assignOp({ code: c.a, date: '2099-08-12', stores: [s(z.ZT01)] })]);
    expect(errOf(bad)).toContain('WORKSPACE_DUAL_STORES');
    expect(bad.error?.details ?? '').toContain('op=2');
    expect((await assignmentsOf(c.a))[0].end_date).toBeNull();
    expect((await dualHistory(c.a)).filter((h) => h.movement_type === 'dual_store_end')).toHaveLength(0);

    const out = await dualSaveOk([endOp({ code: c.a, date: '2099-08-12', keep: z.ZT01.id }), assignOp({ code: c.a, date: '2099-08-12', stores: [s(z.ZT01, 'acting_manager'), s(z.ZT03, 'manager')] })]);
    expect(out.created).toBe(2);
    const segs = await assignmentsOf(c.a);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toMatchObject({ end_date: '2099-08-12', keep_store_id: z.ZT01.id });
    expect(segs[1]).toMatchObject({ start_date: '2099-08-12', end_date: null });
    // 取消月：A 取新段角色（代理店長）、B 仍 active、C active
    expect(await dualState(c.a, z.ZT01.id, '2099-08')).toBe('active');
    expect(await dualRole(c.a, z.ZT01.id, '2099-08')).toBe('acting_manager');
    expect(await dualState(c.a, z.ZT02.id, '2099-08')).toBe('active');
    expect(await dualState(c.a, z.ZT03.id, '2099-08')).toBe('active');
    // 次月：A active（新段）、B ended_drop、C active
    expect(await dualState(c.a, z.ZT01.id, '2099-09')).toBe('active');
    expect(await dualState(c.a, z.ZT02.id, '2099-09')).toBe('ended_drop');
    expect(await dualState(c.a, z.ZT03.id, '2099-09')).toBe('active');
    // 取消日當天是新段的期間（舊段已結束、新段起算）
    expect(await dualActiveOn(c.a, '2099-08-12')).toBe(true);
    // 歷史列：同日 2 筆取消＋2 筆擔任（共 4 筆新增）
    const hist = (await dualHistory(c.a)).filter((h) => h.movement_date === '2099-08-12');
    expect(hist.filter((h) => h.movement_type === 'dual_store_end')).toHaveLength(2);
    expect(hist.filter((h) => h.movement_type === 'dual_store_assign')).toHaveLength(2);
    // 最新一筆是新擔任
    expect((await dualStatus(c.a)).latest_action).toMatchObject({ action: 'assign', assignment_id: segs[1].id });
  });

  test('重送冪等：同請求同內容回傳同一份結果、不重複寫入；同請求不同內容擋下（REQUEST_REUSED）；不同請求重送同一擔任被 OVERLAP 擋', async () => {
    await seed(c.a);
    const ops = [assignOp({ code: c.a, date: '2099-08-10', stores: [s(z.ZT01), s(z.ZT02)] })];
    const request = randomUUID();
    const first = await dualSaveOk(ops, { request });
    const second = await dualSaveOk(ops, { request });
    expect(second).toEqual(first);
    expect(await assignmentsOf(c.a)).toHaveLength(1);
    expect(await dualHistory(c.a)).toHaveLength(2);
    const reused = await dualSave([assignOp({ code: c.a, date: '2099-08-11', stores: [s(z.ZT01), s(z.ZT02)] })], { request });
    expect(errOf(reused)).toContain('WORKSPACE_REQUEST_REUSED');
    expect(errOf(await dualSave(ops))).toContain('WORKSPACE_DUAL_OVERLAP');
  });

  test('作廢（X4）：只能作廢該員最新一筆雙店長異動；作廢擔任＝刪歷史列、段標記作廢、可重新擔任；作廢取消＝回到進行中', async () => {
    await seed(c.a);
    const a1 = await dualSaveOk([assignOp({ code: c.a, date: '2099-07-01', stores: [s(z.ZT01), s(z.ZT02)] })]);
    const e1 = await dualSaveOk([endOp({ code: c.a, date: '2099-08-10', keep: z.ZT01.id })]);
    // 擔任不是最新一筆（取消在後）→ 擋
    const notLatest = await dualVoid(a1.ops[0].history_ids[0]);
    expect(errOf(notLatest)).toContain('WORKSPACE_NOT_LATEST');
    expect(await assignmentsOf(c.a)).toHaveLength(1);

    // 作廢取消：任一店的取消歷史列都可帶入，兩筆一起處理
    const v1 = await dualVoidOk(e1.ops[0].history_ids[1], '登記錯誤：留任店選錯');
    expect(v1).toMatchObject({ action: 'end', assignment_id: a1.ops[0].assignment_id, effective_date: '2099-08-10', deleted: 2, fromMonth: '2099-08' });
    expect(v1.roster).toMatchObject({ updated: expect.any(Number) });
    let seg = (await assignmentsOf(c.a))[0];
    expect(seg).toMatchObject({ end_date: null, keep_store_id: null, ended_by: null, voided_at: null });
    expect((await dualHistory(c.a)).map((h) => h.movement_type)).toEqual(['dual_store_assign', 'dual_store_assign']);
    expect(await dualState(c.a, z.ZT02.id, '2099-09')).toBe('active');
    expect(await dualActiveOn(c.a, '2099-09-01')).toBe(true);

    // 作廢擔任（現在是最新一筆）
    const v2 = await dualVoidOk(a1.ops[0].history_ids[0]);
    expect(v2).toMatchObject({ action: 'assign', deleted: 2, fromMonth: '2099-07' });
    seg = (await assignmentsOf(c.a))[0];
    expect(seg.voided_at).toBeTruthy();
    expect(seg.voided_by).toBe(adminUserId());
    expect(await dualHistory(c.a)).toHaveLength(0);
    for (const st of [z.ZT01, z.ZT02]) expect(await dualState(c.a, st.id, '2099-08')).toBeNull();
    expect(await dualActiveOn(c.a, '2099-08-01')).toBe(false);
    expect((await dualStatus(c.a)).active).toBeNull();
    // 同一個歷史列不能再作廢（已不存在）
    expect(errOf(await dualVoid(a1.ops[0].history_ids[0]))).toContain('WORKSPACE_NOT_FOUND');
    // 作廢後可重新擔任（唯一索引排除作廢段；上一段取消日檢查也不算作廢段）
    await dualSaveOk([assignOp({ code: c.a, date: '2099-06-20', stores: [s(z.ZT01), s(z.ZT03)] })]);
    expect((await assignmentsOf(c.a)).filter((x) => !x.voided_at)).toHaveLength(1);
  });

  test('作廢：同日改組要先作廢新擔任、才能作廢舊的取消；原因寫入；不是雙店長的歷史列、不存在的 id、不存在的操作者都擋下', async () => {
    await seed(c.a);
    await dualSaveOk([assignOp({ code: c.a, date: '2099-07-01', stores: [s(z.ZT01), s(z.ZT02)] })]);
    const re = await dualSaveOk([endOp({ code: c.a, date: '2099-08-12', keep: z.ZT01.id }), assignOp({ code: c.a, date: '2099-08-12', stores: [s(z.ZT01), s(z.ZT03)] })]);
    const [endId, assignId] = [re.ops[0].history_ids[0], re.ops[1].history_ids[0]];
    expect(errOf(await dualVoid(endId))).toContain('WORKSPACE_NOT_LATEST');
    await dualVoidOk(assignId, '改組登記錯誤');
    const voided = (await assignmentsOf(c.a)).find((x) => x.voided_at);
    expect(voided?.void_reason).toBe('改組登記錯誤');
    await dualVoidOk(endId);
    expect((await assignmentsOf(c.a)).filter((x) => !x.voided_at)[0]).toMatchObject({ end_date: null });

    const real = await insertHistory({ code: c.a, name: `DL ${c.a.slice(-4)}`, store: z.ZT01.id, type: 'pass_probation', date: '2099-07-15' });
    expect(errOf(await dualVoid(real))).toContain('WORKSPACE_INVALID');
    expect(errOf(await dualVoid(randomUUID()))).toContain('WORKSPACE_NOT_FOUND');
    expect(errOf(await dualVoid(endId, { actor: randomUUID() } as never))).toBeDefined();
    const noActor = await adminDb().rpc('workspace_dual_store_void', { p_actor: randomUUID(), p_history_id: assignId, p_reason: null });
    expect(noActor.error?.message ?? '').toContain('WORKSPACE_FORBIDDEN');
    const longReason = await dualVoid(assignId, { reason: 'x'.repeat(501) });
    expect(errOf(longReason)).toMatch(/WORKSPACE_(INVALID|NOT_FOUND)/);
  });

  test('X9：雙店長歷史列不算最新一筆——同員先前的異動仍可編輯與刪除；雙店長列本身不可直接改刪；沒有雙店長列時非最新一筆照舊擋', async () => {
    await seed(c.a);
    const real = await insertHistory({ code: c.a, name: `DL ${c.a.slice(-4)}`, store: z.ZT01.id, type: 'pass_probation', date: '2099-07-01' });
    // 對照：沒有雙店長時，入職（較早）不是最新一筆，刪除會被擋
    const onb = (await adminDb().from('employee_movement_history').select('id').eq('employee_code', c.a).eq('movement_type', 'onboarding').single()).data.id as string;
    const blocked = await adminDb().rpc('workspace_movement_delete', { p_actor: adminUserId(), p_id: onb });
    expect(blocked.error?.message ?? '').toContain('WORKSPACE_NOT_LATEST');
    // 擔任雙店長（日期在 pass_probation 之後）
    const out = await dualSaveOk([assignOp({ code: c.a, date: '2099-08-10', stores: [s(z.ZT01), s(z.ZT02)] })]);
    const dualId = out.ops[0].history_ids[0];
    // 雙店長列不阻擋：修改 pass_probation 備註成功
    const upd = await adminDb().rpc('workspace_movement_update', { p_actor: adminUserId(), p_id: real, p_fields: { notes: '雙店長後修改' } });
    expect(upd.error?.message ?? '').toBe('');
    expect((await adminDb().from('employee_movement_history').select('notes').eq('id', real).single()).data.notes).toBe('雙店長後修改');
    // 雙店長列直接改／刪被擋
    const updDual = await adminDb().rpc('workspace_movement_update', { p_actor: adminUserId(), p_id: dualId, p_fields: { notes: 'x' } });
    expect(updDual.error?.message ?? '').toContain('WORKSPACE_DUAL_MOVEMENT');
    const delDual = await adminDb().rpc('workspace_movement_delete', { p_actor: adminUserId(), p_id: dualId });
    expect(delDual.error?.message ?? '').toContain('WORKSPACE_DUAL_MOVEMENT');
    expect(await dualHistory(c.a)).toHaveLength(2);
    // 雙店長之後，入職仍因 pass_probation 更晚而不是最新一筆（真實異動的規則不變）
    const stillBlocked = await adminDb().rpc('workspace_movement_delete', { p_actor: adminUserId(), p_id: onb });
    expect(stillBlocked.error?.message ?? '').toContain('WORKSPACE_NOT_LATEST');
    // 刪除 pass_probation（真實異動中最新一筆）成功，儘管其後還有雙店長歷史列
    const del = await adminDb().rpc('workspace_movement_delete', { p_actor: adminUserId(), p_id: real });
    expect(del.error?.message ?? '').toBe('');
    expect((await adminDb().from('employee_movement_history').select('id').eq('id', real)).data).toHaveLength(0);
    expect(await dualHistory(c.a)).toHaveLength(2);
  });

  test('異動類型約束：雙店長兩個類型可寫入，其他未知類型仍被擋；兩張新表對 anon／一般登入者沒有權限', async () => {
    await seed(c.a);
    for (const t of DUAL_TYPES) {
      const r = await adminDb().from('employee_movement_history').insert({ employee_code: c.a, employee_name: `DL ${c.a.slice(-4)}`, store_id: z.ZT01.id, movement_type: t, movement_date: '2099-08-01', created_by: adminUserId() });
      expect(r.error?.message ?? '', t).toBe('');
    }
    const bad = await adminDb().from('employee_movement_history').insert({ employee_code: c.a, employee_name: 'x', store_id: z.ZT01.id, movement_type: 'dual_store_other', movement_date: '2099-08-01', created_by: adminUserId() });
    expect(bad.error?.message ?? '').toContain('valid_movement_type');
    // 權限：anon 角色不可直接執行或讀取
    const { createClient } = await import('@supabase/supabase-js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { assertDevEnvironment } = require('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
    const { env } = assertDevEnvironment({ root: process.cwd() });
    const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const read = await anon.from('employee_dual_store_assignments').select('id').limit(1);
    expect(read.error).toBeTruthy();
    const fn = await anon.rpc('workspace_dual_state', { p_code: c.a, p_store: z.ZT01.id, p_ym: '2099-08' });
    expect(fn.error).toBeTruthy();
    const sv = await anon.rpc('workspace_dual_store_save', { p_actor: adminUserId(), p_request: randomUUID(), p_ops: [] });
    expect(sv.error).toBeTruthy();
  });
});
