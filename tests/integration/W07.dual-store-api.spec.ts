import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs } from '../support/auth';
import { submitMovements } from '../support/w06-fixtures';
import {
  adminDb, assignmentsOf, dc, dualHistory, purgeDual, registerW06, seedDualEmployee, ztStores, type ZtStore,
} from '../support/w07-dual-fixtures';

// 雙店長 API（app/api/workspace/dual-store）整合測試：權限、輸入驗證、擔任／取消／同日改組／作廢、目前狀態、
// 異動歷史（類型、is_dual、latest 排除雙店長、X9）、[id] PATCH／DELETE 對雙店長列 409、X5 批次與調店確認擋下。
// 員編只用 FKF7xxxx（流水 4～10、13、14，與 W07 DB 測試同範圍、不同檔案序列執行）、日期 2099、測試門市 ZT01～ZT05，測後清除。
const c = { a: dc(4), b: dc(5), c: dc(6), d: dc(7), e: dc(8), f: dc(9), g: dc(10) };
const all = () => Object.values(c);
const nameOf = (code: string) => `DL ${code.slice(-4)}`;

test.describe('W07 雙店長 API', () => {
  test.describe.configure({ mode: 'serial' });
  let admin: APIRequestContext;
  let denied: APIRequestContext;
  let z: Awaited<ReturnType<typeof ztStores>>;
  let zs: string[];
  const reset = () => purgeDual(all(), zs);
  const s = (st: ZtStore, role: 'manager' | 'acting_manager' = 'manager') => ({ store_id: st.id, role });
  const assign = (code: string, date: string, stores: { store_id: string; role: string }[], notes = '') => ({ action: 'assign', employee_code: code, employee_name: nameOf(code), effective_date: date, stores, notes });
  const end = (code: string, date: string, keep: string, notes = '') => ({ action: 'end', employee_code: code, employee_name: nameOf(code), effective_date: date, keep_store_id: keep, notes });
  const post = (ops: unknown[], requestId: string = randomUUID(), who = admin) => who.post('/api/workspace/dual-store', { data: { requestId, ops } });
  const status = async (code: string) => (await (await admin.get('/api/workspace/dual-store', { params: { code } })).json());
  const history = async (code: string) => (await (await admin.get('/api/workspace/employee-movements', { params: { size: '100' } })).json()).rows.filter((r: any) => r.employee_code === code);

  test.beforeAll(async () => {
    z = await ztStores();
    zs = Object.values(z).map((x) => x.id);
    await reset();
    admin = await apiAs('admin');
    denied = await apiAs('store_manager');
  });
  test.afterAll(async () => {
    await registerW06(all()).catch(() => undefined);
    await reset().catch(() => undefined);
    await admin?.dispose();
    await denied?.dispose();
  });
  test.beforeEach(async () => {
    await reset();
  });

  test('權限：沒有批次異動權限者查詢與寫入都是 403；未提供員編 400', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    const g = await denied.get('/api/workspace/dual-store', { params: { code: c.a } });
    expect(g.status(), await g.text()).toBe(403);
    const p = await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])], randomUUID(), denied);
    expect(p.status(), await p.text()).toBe(403);
    expect((await denied.post('/api/workspace/dual-store', { data: { action: 'void', historyId: randomUUID() } })).status()).toBe(403);
    expect((await admin.get('/api/workspace/dual-store')).status()).toBe(400);
    expect((await admin.get('/api/workspace/dual-store', { params: { code: 'bad code!' } })).status()).toBe(400);
    expect((await admin.get('/api/workspace/dual-store', { params: { code: 'FKF79999' } })).status()).toBe(404);
    expect(await assignmentsOf(c.a)).toHaveLength(0);
  });

  test('輸入驗證：只有 1 間門市、缺識別碼、缺留任門市、不同員工、門市不存在都不會寫入', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    await seedDualEmployee(c.b, z.ZT01);
    const one = await post([assign(c.a, '2099-08-10', [s(z.ZT01)])]);
    expect(one.status()).toBe(400);
    expect((await one.json()).error).toContain('至少要選 2 間');
    expect((await admin.post('/api/workspace/dual-store', { data: { ops: [assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])] } })).status()).toBe(400);
    expect((await post([end(c.a, '2099-09-01', '')])).status()).toBe(400);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)]), assign(c.b, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(400);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), { store_id: randomUUID(), role: 'manager' }])])).status()).toBe(403);
    expect((await admin.post('/api/workspace/dual-store', { data: { action: 'void', historyId: 'x' } })).status()).toBe(400);
    expect((await admin.post('/api/workspace/dual-store', { data: { action: 'void', historyId: randomUUID() } })).status()).toBe(404);
    expect(await assignmentsOf(c.a)).toHaveLength(0);
    expect(await assignmentsOf(c.b)).toHaveLength(0);
  });

  test('擔任：成功寫入、查詢目前狀態；重送同一請求不重複；進行中再擔任回 409 提示先取消', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await status(c.a)).active).toBeNull();
    const req = randomUUID();
    const r = await post([assign(c.a, '2099-08-10', [s(z.ZT01, 'manager'), s(z.ZT02, 'acting_manager')], 'API 測試')], req);
    expect(r.status(), await r.text()).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ success: true, created: 1 });
    expect(body.ops[0]).toMatchObject({ action: 'assign', employee_code: c.a, effective_date: '2099-08-10' });
    // 重送：同請求同內容回原結果、不重複寫
    const again = await post([assign(c.a, '2099-08-10', [s(z.ZT01, 'manager'), s(z.ZT02, 'acting_manager')], 'API 測試')], req);
    expect(again.status()).toBe(200);
    expect(await assignmentsOf(c.a)).toHaveLength(1);
    // 同請求不同內容
    const reused = await post([assign(c.a, '2099-08-11', [s(z.ZT01), s(z.ZT02)])], req);
    expect(reused.status()).toBe(409);
    // 目前狀態
    const st = await status(c.a);
    expect(st.active).toMatchObject({ start_date: '2099-08-10', notes: 'API 測試' });
    expect(st.active.stores.map((x: any) => [x.store_code, x.role]).sort()).toEqual([[z.ZT01.code, 'manager'], [z.ZT02.code, 'acting_manager']].sort());
    expect(st.latest_action).toMatchObject({ action: 'assign' });
    expect(st.latest_action.history_ids).toHaveLength(2);
    // 已有進行中的一段
    const overlap = await post([assign(c.a, '2099-08-20', [s(z.ZT01), s(z.ZT03)])]);
    expect(overlap.status()).toBe(409);
    expect((await overlap.json()).error).toContain('取消雙店長');
  });

  test('取消與同日改組：取消後只剩留任門市；A＋B 改 A＋C 同一次送出', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([end(c.a, '2099-09-01', z.ZT01.id)])).status()).toBe(409); // 沒有進行中的一段
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    expect((await post([end(c.a, '2099-09-01', z.ZT03.id)])).status()).toBe(409); // 留任門市不在該段
    expect((await post([end(c.a, '2099-08-01', z.ZT01.id)])).status()).toBe(409); // 取消日早於起始日
    const ended = await post([end(c.a, '2099-09-01', z.ZT01.id, '只留甲店')]);
    expect(ended.status(), await ended.text()).toBe(200);
    let st = await status(c.a);
    expect(st.active).toBeNull();
    expect(st.last_end_date).toBe('2099-09-01');
    expect(st.latest_action).toMatchObject({ action: 'end' });
    // 同日改組：先取消（留 A）再擔任（A＋C）
    await seedDualEmployee(c.b, z.ZT01);
    const regroup = await post([end(c.b, '2099-09-01', z.ZT01.id), assign(c.b, '2099-09-01', [s(z.ZT01), s(z.ZT03)])]);
    expect(regroup.status(), 'b 沒有進行中的一段，整批應失敗').toBe(409);
    expect(await assignmentsOf(c.b)).toHaveLength(0);
    expect((await post([assign(c.b, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    const ok = await post([end(c.b, '2099-09-01', z.ZT01.id), assign(c.b, '2099-09-01', [s(z.ZT01), s(z.ZT03)])]);
    expect(ok.status(), await ok.text()).toBe(200);
    expect((await ok.json()).created).toBe(2);
    st = await status(c.b);
    expect(st.active.stores.map((x: any) => x.store_code).sort()).toEqual([z.ZT01.code, z.ZT03.code].sort());
    expect(await assignmentsOf(c.b)).toHaveLength(2);
  });

  test('異動歷史：含雙店長類型與中文標籤、is_dual；雙店長不算最新一筆（X9）；可用類型篩選', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01, 'manager'), s(z.ZT02, 'acting_manager')])])).status()).toBe(200);
    const list = await (await admin.get('/api/workspace/employee-movements', { params: { size: '100' } })).json();
    expect(list.types.map((t: any) => t.value)).toEqual(expect.arrayContaining(['dual_store_assign', 'dual_store_end', 'onboarding']));
    const rows = list.rows.filter((r: any) => r.employee_code === c.a);
    const duals = rows.filter((r: any) => r.is_dual);
    expect(duals).toHaveLength(2);
    for (const d of duals) {
      expect(d).toMatchObject({ movement_type: 'dual_store_assign', type_label: '擔任雙店長', is_latest: false });
      expect(d.dual_assignment_id).toBeTruthy();
    }
    expect(duals.map((d: any) => d.new_value).sort()).toEqual(['代理店長', '店長']);
    // 最新一筆仍是入職（雙店長不算）
    const onboarding = rows.find((r: any) => r.movement_type === 'onboarding');
    expect(onboarding).toMatchObject({ is_dual: false, is_latest: true });
    // 取消後也一樣
    expect((await post([end(c.a, '2099-09-01', z.ZT01.id)])).status()).toBe(200);
    const after = await history(c.a);
    expect(after.filter((r: any) => r.movement_type === 'dual_store_end').every((r: any) => r.type_label === '取消雙店長' && r.is_latest === false)).toBe(true);
    expect(after.find((r: any) => r.movement_type === 'onboarding').is_latest).toBe(true);
    const filtered = await (await admin.get('/api/workspace/employee-movements', { params: { type: 'dual_store_end', size: '100' } })).json();
    expect(filtered.rows.length).toBeGreaterThan(0);
    expect(filtered.rows.every((r: any) => r.movement_type === 'dual_store_end')).toBe(true);
    expect((await admin.get('/api/workspace/employee-movements', { params: { type: 'nonsense' } })).status()).toBe(400);
  });

  test('[id] 路由：雙店長列不能修改或刪除（409，請改用作廢）；同員其他異動照常可修改（X9）', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    const rows = await history(c.a);
    const dual = rows.find((r: any) => r.is_dual), onboarding = rows.find((r: any) => r.movement_type === 'onboarding');
    const patch = await admin.patch(`/api/workspace/employee-movements/${dual.id}`, { data: { notes: '想改' } });
    expect(patch.status()).toBe(409);
    expect((await patch.json()).error).toContain('作廢');
    const del = await admin.delete(`/api/workspace/employee-movements/${dual.id}`);
    expect(del.status()).toBe(409);
    expect((await del.json()).error).toContain('作廢');
    expect((await dualHistory(c.a))).toHaveLength(2);
    // 雙店長異動比入職晚，但不阻擋入職的修改
    const ok = await admin.patch(`/api/workspace/employee-movements/${onboarding.id}`, { data: { notes: '入職備註改過' } });
    expect(ok.status(), await ok.text()).toBe(200);
  });

  test('作廢（X4）：只能作廢最新一筆；作廢取消回到進行中，作廢擔任後清掉', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    const assignIds = (await status(c.a)).latest_action.history_ids as string[];
    expect((await post([end(c.a, '2099-09-01', z.ZT01.id)])).status()).toBe(200);
    const endIds = (await status(c.a)).latest_action.history_ids as string[];
    const voidReq = (id: string, reason?: string) => admin.post('/api/workspace/dual-store', { data: { action: 'void', historyId: id, reason } });
    // 不是最新一筆
    const notLatest = await voidReq(assignIds[0]);
    expect(notLatest.status()).toBe(409);
    expect((await notLatest.json()).error).toContain('最新一筆');
    // 非雙店長列
    const onboardingId = (await history(c.a)).find((r: any) => r.movement_type === 'onboarding').id;
    expect((await voidReq(onboardingId)).status()).toBe(404);
    // 作廢取消
    const v1 = await voidReq(endIds[0], '登記錯誤');
    expect(v1.status(), await v1.text()).toBe(200);
    expect(await v1.json()).toMatchObject({ success: true, action: 'end', employee_code: c.a });
    let st = await status(c.a);
    expect(st.active).not.toBeNull();
    expect(st.last_end_date).toBeNull();
    // 作廢擔任
    const v2 = await voidReq(assignIds[1]);
    expect(v2.status(), await v2.text()).toBe(200);
    st = await status(c.a);
    expect(st.active).toBeNull();
    expect(st.latest_action).toBeNull();
    expect(await dualHistory(c.a)).toHaveLength(0);
    const seg = await assignmentsOf(c.a);
    expect(seg).toHaveLength(1);
    expect(seg[0].voided_at).not.toBeNull();
    // 作廢後可重新擔任
    expect((await post([assign(c.a, '2099-08-15', [s(z.ZT01), s(z.ZT03)])])).status()).toBe(200);
  });

  test('作廢要看得到該次登記涉及的所有門市：只管單店的人作廢跨店登記回 403，資料不變', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    const ids = (await status(c.a)).latest_action.history_ids as string[];
    const db = adminDb();
    const prof = await db.from('profiles').select('id').eq('email', 'vue-workspace-promotion-batch-only@example.test').single();
    expect(prof.error?.message ?? null).toBeNull();
    const uid = prof.data!.id as string;
    // 暫時只讓這個人看得到 ZT01（測完移除）
    const ins = await db.from('store_managers').insert({ user_id: uid, store_id: z.ZT01.id, role_type: 'supervisor', is_primary: true }).select('id').single();
    expect(ins.error?.message ?? null).toBeNull();
    const single = await apiAs('promotion_batch_only');
    try {
      const r = await single.post('/api/workspace/dual-store', { data: { action: 'void', historyId: ids[0] } });
      expect(r.status(), await r.text()).toBe(403);
      const seg = await assignmentsOf(c.a);
      expect(seg.filter((x: any) => !x.voided_at)).toHaveLength(1);
      expect(await dualHistory(c.a)).toHaveLength(2);
    } finally {
      await db.from('store_managers').delete().eq('id', ins.data!.id);
      await single.dispose();
    }
  });

  test('X5 批次異動：雙店長期間的離職、留停、調店在查核就報錯並提示先取消；其他異動與取消後不受影響；儲存也擋', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    const base = { employee_code: c.a, employee_name: nameOf(c.a) };
    for (const [type, extra] of [
      ['resignation', { store_id: z.ZT01.id }], ['leave_without_pay', { store_id: z.ZT01.id }], ['store_transfer', { from_store_id: z.ZT01.id, to_store_id: z.ZT04.id }],
    ] as const) {
      const r = await submitMovements(admin, [{ ...base, movement_type: type, effective_date: '2099-08-20', ...extra }]);
      expect(r.ok, type).toBe(false);
      expect(r.stage).toBe('validate');
      expect(JSON.stringify(r.body.errors)).toContain('請先登記取消雙店長');
    }
    // 雙店長開始之前的日期不受影響（生效日當天起算）
    const before = await admin.post('/api/workspace/movement-validation', { data: { rows: [{ ...base, store_id: z.ZT01.id, movement_type: 'resignation', effective_date: '2099-08-09' }].map((r) => ({ birthday: '', position: '', newbie_level: '', notes: '', from_store_id: '', to_store_id: '', onboarding_is_pharmacist: false, ...r })) } });
    expect((await before.json()).valid).toBe(true);
    // 直接儲存（不經查核）也擋
    const direct = await admin.post('/api/workspace/movement-submit', { data: { requestId: randomUUID(), version: 'a'.repeat(32), rows: [{ ...base, store_id: z.ZT01.id, movement_type: 'resignation', effective_date: '2099-08-20', birthday: '', position: '', newbie_level: '', notes: '', from_store_id: '', to_store_id: '', onboarding_is_pharmacist: false }] } });
    expect(direct.status(), await direct.text()).toBe(409);
    expect((await direct.json()).error).toContain('請先登記取消雙店長');
    expect(await (await adminDb().from('employee_movement_history').select('id').eq('employee_code', c.a).eq('movement_type', 'resignation')).data).toHaveLength(0);
    // 取消雙店長（2099-09-01 起不算）後，同一天之後的離職可通過查核
    expect((await post([end(c.a, '2099-09-01', z.ZT01.id)])).status()).toBe(200);
    const okAfter = await admin.post('/api/workspace/movement-validation', { data: { rows: [{ ...base, store_id: z.ZT01.id, movement_type: 'resignation', effective_date: '2099-09-01', birthday: '', position: '', newbie_level: '', notes: '', from_store_id: '', to_store_id: '', onboarding_is_pharmacist: false }] } });
    expect((await okAfter.json()).valid).toBe(true);
  });

  test('X5 舊版批次異動（/api/employee-movements/batch）：雙店長期間的離職、留停、調店回 409 並提示先取消，資料不寫入', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    const base = { employee_code: c.a, employee_name: nameOf(c.a), effective_date: '2099-08-20' };
    for (const [type, extra] of [
      ['resignation', { store_id: z.ZT01.id }], ['leave_without_pay', { store_id: z.ZT01.id }], ['store_transfer', { from_store_id: z.ZT01.id, to_store_id: z.ZT04.id }],
    ] as const) {
      const r = await admin.post('/api/employee-movements/batch', { data: { movements: [{ ...base, movement_type: type, ...extra }] } });
      expect(r.status(), type + ' ' + (await r.text())).toBe(409);
      expect((await r.json()).error).toContain('請先登記取消雙店長');
    }
    const rows = await adminDb().from('employee_movement_history').select('id').eq('employee_code', c.a).in('movement_type', ['resignation', 'leave_without_pay', 'store_transfer']);
    expect(rows.data).toHaveLength(0);
  });

  test('X5 調店申請確認（Vue 版）：雙店長期間確認被擋 409；取消後可確認', async () => {
    await seedDualEmployee(c.a, z.ZT01);
    expect((await post([assign(c.a, '2099-08-10', [s(z.ZT01), s(z.ZT02)])])).status()).toBe(200);
    const created = await admin.post('/api/workspace/transfers/create', { data: { requestId: randomUUID(), data: { employee_code: c.a, employee_name: nameOf(c.a), from_store_id: z.ZT01.id, to_store_id: z.ZT04.id, notes: '' } } });
    expect(created.status(), await created.text()).toBe(200);
    const id = (await created.json()).id as string;
    const confirm = async (date: string) => {
      const pv = await admin.post('/api/workspace/transfers/preview', { data: { id, effective_date: date } });
      expect(pv.status(), await pv.text()).toBe(200);
      return admin.post('/api/workspace/transfers/confirm', { data: { id, effective_date: date, version: (await pv.json()).version } });
    };
    const blocked = await confirm('2099-08-20');
    expect(blocked.status(), await blocked.text()).toBe(409);
    expect((await blocked.json()).error).toContain('請先登記取消雙店長');
    const req = await adminDb().from('store_transfer_requests').select('status').eq('id', id).single();
    expect(req.data?.status).toBe('pending');
    // 先取消雙店長（留甲店），取消日之後調店可確認
    expect((await post([end(c.a, '2099-09-01', z.ZT01.id)])).status()).toBe(200);
    const ok = await confirm('2099-09-10');
    expect(ok.status(), await ok.text()).toBe(200);
  });
});
