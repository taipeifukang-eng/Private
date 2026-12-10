import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  actor, adminDb, activeRow, createTempUnits, insertMaster, purgeStCodes, purgeTempUnits, realUnit, registerStCodes, rowsOf, rpc, stCode, stIds,
  type StIds, type TempUnits,
} from '../support/stype-fixtures';

// 員工管理「門市人員／總部人員」DEV 資料庫整合層（employee-staff-type-spec.md 第 2、6 節）：
//   觸發器 A（進／離 0000、只改其他欄位）、觸發器 B（組織入職備註）、新增總部員工、編輯類別、匯入檢查與儲存。
// 全部直接打 DEV 資料庫（service role），員編用 FKF8hh5x～、門市用 0000／ZT01／ZT02、單位用 STT-<runId>- 測試單位與 DEV 既有 GAP1G-DEPT；測後清除。
// 「rollback 後可以重套」由 tests/unit/W05/staff-type-migration.test.ts 檢查檔案成對與可重複執行寫法，實際演練見 scripts/apply-workspace-employee-staff-type-dev.cjs --rollback。

const C = { a: stCode(0), b: stCode(1), c: stCode(2), d: stCode(3), e: stCode(4), f: stCode(5), g: stCode(6), h: stCode(7), i: stCode(8), j: stCode(9) };
const all = () => Object.values(C);
const SINCE = new Date().toISOString();

test.describe('W05 門市／總部分類（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let st: StIds;
  let temp: TempUnits;
  let real: { id: string; code: string; name: string };

  test.beforeAll(async () => {
    st = await stIds();
    real = await realUnit();
    await purgeStCodes(all());
    await purgeTempUnits();
    temp = await createTempUnits();
  });
  test.afterAll(async () => {
    await registerStCodes(all()).catch(() => undefined);
    await purgeStCodes(all(), SINCE).catch(() => undefined);
    await purgeTempUnits().catch(() => undefined);
  });

  test('欄位與限制：staff_type 只收 store／hq，預設 store，單位可空白', async () => {
    const r = await insertMaster(C.a, { store_id: st.zt01 });
    expect(r.staff_type).toBe('store');
    expect(r.org_unit_id).toBeNull();
    const bad = await adminDb().from('store_employees').update({ staff_type: 'boss' }).eq('id', r.id);
    expect(bad.error?.message || '').toMatch(/staff_type_check|check constraint/i);
    await purgeStCodes([C.a]);
  });

  test('觸發器 A：新增時依門市決定類別（0000 → hq、其他門市 → store 並清單位、NULL → 保留寫入值）', async () => {
    const toHq = await insertMaster(C.a, { store_id: st.hq });
    expect(toHq.staff_type).toBe('hq');
    const store = await insertMaster(C.b, { store_id: st.zt01, staff_type: 'hq', org_unit_id: real.id }); // 手動寫成 hq 也會被門市蓋回 store 並清單位
    expect(store).toMatchObject({ staff_type: 'store', org_unit_id: null });
    const nullHq = await insertMaster(C.c, { store_id: null, staff_type: 'hq', org_unit_id: real.id });
    expect(nullHq).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    const nullDefault = await insertMaster(C.d, { store_id: null });
    expect(nullDefault.staff_type).toBe('store');
  });

  test('觸發器 A：進 0000 變 hq；離開 0000 變 store 並清空單位；store_id 設為 NULL 保留原類別', async () => {
    const db = adminDb();
    const row = await activeRow(C.b); // ZT01 / store
    let r = (await db.from('store_employees').update({ store_id: st.hq }).eq('id', row.id).select('*').single()).data;
    expect(r.staff_type).toBe('hq');
    r = (await db.from('store_employees').update({ org_unit_id: real.id }).eq('id', row.id).select('*').single()).data;
    expect(r).toMatchObject({ staff_type: 'hq', org_unit_id: real.id }); // 只改單位：類別不動
    r = (await db.from('store_employees').update({ store_id: null }).eq('id', row.id).select('*').single()).data;
    expect(r).toMatchObject({ staff_type: 'hq', org_unit_id: real.id }); // 設為 NULL：保留
    r = (await db.from('store_employees').update({ store_id: st.hq }).eq('id', row.id).select('*').single()).data;
    expect(r).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    r = (await db.from('store_employees').update({ store_id: st.zt02 }).eq('id', row.id).select('*').single()).data;
    expect(r).toMatchObject({ staff_type: 'store', org_unit_id: null }); // 離開 0000
  });

  test('觸發器 A：只改其他欄位，或 store_id 沒變時，手動改的類別保留', async () => {
    const db = adminDb();
    const row = await activeRow(C.b); // ZT02 / store
    let r = (await db.from('store_employees').update({ staff_type: 'hq', org_unit_id: real.id }).eq('id', row.id).select('*').single()).data;
    expect(r).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    r = (await db.from('store_employees').update({ employee_name: 'STT 改名' }).eq('id', row.id).select('*').single()).data;
    expect(r.staff_type).toBe('hq');
    r = (await db.from('store_employees').update({ store_id: st.zt02, position: '主任' }).eq('id', row.id).select('*').single()).data; // store_id 值沒變
    expect(r).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    const other = (await db.from('store_employees').update({ store_id: st.zt01 }).eq('id', row.id).select('*').single()).data; // 真的換門市才重算
    expect(other).toMatchObject({ staff_type: 'store', org_unit_id: null });
  });

  test('觸發器 B：組織入職備註把「無門市」的同員編列設成 hq 並帶入單位；沒有備註的入職不受影響', async () => {
    const db = adminDb();
    await insertMaster(C.e, { store_id: null }); // 無門市、預設 store
    await insertMaster(C.f, { store_id: null });
    await insertMaster(C.g, { store_id: st.zt01 }); // 有門市的列不受影響
    const hist = (code: string, notes: string | null) => db.from('employee_movement_history').insert({ employee_code: code, employee_name: `STT ${code}`, store_id: st.zt01, movement_type: 'onboarding', movement_date: '2090-01-01', notes });
    expect((await hist(C.e, `任職組織:${real.code} ${real.name}`)).error?.message).toBeUndefined();
    expect(await activeRow(C.e)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    expect((await hist(C.f, '一般入職，沒有組織備註')).error?.message).toBeUndefined();
    expect(await activeRow(C.f)).toMatchObject({ staff_type: 'store', org_unit_id: null });
    expect((await hist(C.g, `任職組織:${real.code} ${real.name}`)).error?.message).toBeUndefined();
    expect(await activeRow(C.g)).toMatchObject({ staff_type: 'store', org_unit_id: null });
    // 停用單位代碼：變 hq 但單位留空
    await insertMaster(C.h, { store_id: null });
    expect((await hist(C.h, `任職組織:${temp.inactive.code} 停用單位`)).error?.message).toBeUndefined();
    expect(await activeRow(C.h)).toMatchObject({ staff_type: 'hq', org_unit_id: null });
    // 備註單位代碼無效時，不清掉已經有的單位
    await insertMaster(C.j, { store_id: null, staff_type: 'hq', org_unit_id: real.id });
    expect((await hist(C.j, `任職組織:${temp.inactive.code} 停用單位`)).error?.message).toBeUndefined();
    expect(await activeRow(C.j)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    await purgeStCodes([C.e, C.f, C.g, C.h, C.j]);
  });

  test('新增總部員工 RPC：帶單位、不帶單位、門市（單位被忽略）、重放同一請求', async () => {
    const req = randomUUID();
    const hqData = { employee_code: C.i, employee_name: 'STT 總部甲', current_position: '專員', start_date: '2090-01-01', birthday: null, staff_type: 'hq', org_unit_id: real.id };
    await purgeStCodes([C.a, C.b, C.c, C.d]);
    const a = await rpc('workspace_employee_create', { p_actor: actor(), p_request: req, p_data: hqData });
    expect(a.error).toBe('');
    expect(a.data).toMatchObject({ employee_code: C.i, staff_type: 'hq', org_unit_id: real.id });
    expect(await activeRow(C.i)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id, store_id: st.hq });
    const replay = await rpc('workspace_employee_create', { p_actor: actor(), p_request: req, p_data: hqData });
    expect(replay.error).toBe('');
    expect(replay.data).toEqual(a.data);
    expect((await rowsOf(C.i)).length).toBe(1);
    const reused = await rpc('workspace_employee_create', { p_actor: actor(), p_request: req, p_data: { ...hqData, employee_name: '別人' } });
    expect(reused.error).toContain('WORKSPACE_REQUEST_REUSED');

    const noUnit = await rpc('workspace_employee_create', { p_actor: actor(), p_request: randomUUID(), p_data: { employee_code: C.j, employee_name: 'STT 總部乙', staff_type: 'hq' } });
    expect(noUnit.error).toBe('');
    expect(await activeRow(C.j)).toMatchObject({ staff_type: 'hq', org_unit_id: null, store_id: st.hq });

    const store = await rpc('workspace_employee_create', { p_actor: actor(), p_request: randomUUID(), p_data: { employee_code: C.a, employee_name: 'STT 門市甲', org_unit_id: real.id } });
    expect(store.error).toBe('');
    expect(store.data).toMatchObject({ staff_type: 'store', org_unit_id: null });
    expect(await activeRow(C.a)).toMatchObject({ staff_type: 'store', org_unit_id: null, store_id: null });

    const store2 = await rpc('workspace_employee_create', { p_actor: actor(), p_request: randomUUID(), p_data: { employee_code: C.b, employee_name: 'STT 門市乙', staff_type: 'store', org_unit_id: real.id } });
    expect(store2.error).toBe('');
    expect((await activeRow(C.b)).org_unit_id).toBeNull();
  });

  test('新增總部員工 RPC：類別錯誤與單位不合法的錯誤碼，且不留下資料', async () => {
    const mk = (extra: Record<string, unknown>) => rpc('workspace_employee_create', { p_actor: actor(), p_request: randomUUID(), p_data: { employee_code: C.c, employee_name: 'STT 錯誤', ...extra } });
    expect((await mk({ staff_type: 'boss' })).error).toContain('WORKSPACE_INVALID');
    for (const org_unit_id of [temp.company.id, temp.inactive.id, randomUUID(), 'not-a-uuid']) {
      expect((await mk({ staff_type: 'hq', org_unit_id })).error, String(org_unit_id)).toContain('WORKSPACE_ORGANIZATION');
    }
    expect((await rowsOf(C.c)).length).toBe(0);
    const ok = await mk({ staff_type: 'hq', org_unit_id: temp.active.id });
    expect(ok.error).toBe('');
    expect(await activeRow(C.c)).toMatchObject({ staff_type: 'hq', org_unit_id: temp.active.id });
  });

  test('編輯員工 RPC：改類別與單位；沒帶兩個欄位時不變；hq 改 store 清單位；錯誤與舊快照被擋', async () => {
    const edit = async (code: string, data: Record<string, unknown>, expected?: any) => {
      const snap = expected ?? (await rpc('workspace_employee_edit_state', { p_code: code })).data;
      return { snap, ...(await rpc('workspace_employee_edit', { p_actor: actor(), p_request: randomUUID(), p_data: { employee_code: code, employee_name: 'STT 編輯', current_position: '專員', start_date: null, birthday: null, ...data }, p_expected: snap })) };
    };
    // 快照含 staff_type、org_unit_id
    const st0 = (await rpc('workspace_employee_edit_state', { p_code: C.b })).data;
    expect(st0.masters[0]).toHaveProperty('staff_type');
    expect(st0.masters[0]).toHaveProperty('org_unit_id');

    // 門市 → 總部並帶單位
    let r = await edit(C.b, { staff_type: 'hq', org_unit_id: real.id });
    expect(r.error).toBe('');
    expect(await activeRow(C.b)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    // 都沒帶：行為與舊版相同（類別與單位不變）
    r = await edit(C.b, { employee_name: 'STT 只改名' });
    expect(r.error).toBe('');
    expect(await activeRow(C.b)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id, employee_name: 'STT 只改名' });
    // 只清單位
    r = await edit(C.b, { org_unit_id: '' });
    expect(r.error).toBe('');
    expect(await activeRow(C.b)).toMatchObject({ staff_type: 'hq', org_unit_id: null });
    // 換單位到測試單位
    r = await edit(C.b, { staff_type: 'hq', org_unit_id: temp.active.id });
    expect(await activeRow(C.b)).toMatchObject({ org_unit_id: temp.active.id });
    // 單位不合法
    for (const org_unit_id of [temp.company.id, temp.inactive.id, randomUUID(), 'zzz']) expect((await edit(C.b, { org_unit_id })).error, String(org_unit_id)).toContain('WORKSPACE_ORGANIZATION');
    // 類別不合法
    expect((await edit(C.b, { staff_type: 'boss' })).error).toContain('WORKSPACE_INVALID');
    expect((await edit(C.b, { staff_type: '' })).error).toContain('WORKSPACE_INVALID');
    // hq → store：單位一律清空，store_id 不動
    const before = await activeRow(C.b);
    r = await edit(C.b, { staff_type: 'store', org_unit_id: real.id });
    expect(r.error).toBe('');
    const after = await activeRow(C.b);
    expect(after).toMatchObject({ staff_type: 'store', org_unit_id: null });
    expect(after.store_id).toBe(before.store_id);
    // 舊快照（缺 staff_type／org_unit_id）→ WORKSPACE_CHANGED
    const snap = (await rpc('workspace_employee_edit_state', { p_code: C.b })).data;
    const old = JSON.parse(JSON.stringify(snap));
    for (const m of old.masters) { delete m.staff_type; delete m.org_unit_id; }
    expect((await edit(C.b, { staff_type: 'hq' }, old)).error).toContain('WORKSPACE_CHANGED');
    // 別人先改了類別 → 用舊快照存檔被擋
    expect((await edit(C.b, { staff_type: 'hq' }, snap)).error).toBe('');
    expect((await edit(C.b, { staff_type: 'store' }, snap)).error).toContain('WORKSPACE_CHANGED');
  });

  test('編輯員工 RPC：同員編多筆主檔列一起改', async () => {
    const x = C.d;
    await insertMaster(x, { store_id: null, name: 'STT 現列' });
    await insertMaster(x, { store_id: st.zt01, is_active: false, name: 'STT 舊列' });
    const snap = (await rpc('workspace_employee_edit_state', { p_code: x })).data;
    expect(snap.masters.length).toBe(2);
    const r = await rpc('workspace_employee_edit', { p_actor: actor(), p_request: randomUUID(), p_expected: snap, p_data: { employee_code: x, employee_name: 'STT 兩列', current_position: '專員', start_date: null, birthday: null, staff_type: 'hq', org_unit_id: real.id } });
    expect(r.error).toBe('');
    const rows = await rowsOf(x);
    // 類別與單位只改在職列；停用的舊列不動（避免調店復用舊列時帶回錯的類別）；姓名等其他欄位仍兩列都改
    const cur = rows.find((m) => m.is_active), old = rows.find((m) => !m.is_active);
    expect([cur.staff_type, cur.org_unit_id]).toEqual(['hq', real.id]);
    expect([old.staff_type, old.org_unit_id]).toEqual(['store', null]);
    expect(rows.map((m) => m.employee_name)).toEqual(['STT 兩列', 'STT 兩列']);
  });

  test('編輯員工 RPC：所屬單位後來被停用，沒改單位時其他欄位仍可儲存；改成別的停用單位仍被擋', async () => {
    const x = C.i;
    await purgeStCodes([x]);
    await insertMaster(x, { store_id: null, staff_type: 'hq', org_unit_id: temp.inactive.id });
    const snap = (await rpc('workspace_employee_edit_state', { p_code: x })).data;
    const base = { employee_code: x, employee_name: 'STT 單位停用', current_position: '專員', start_date: null, birthday: null, staff_type: 'hq' };
    const r = await rpc('workspace_employee_edit', { p_actor: actor(), p_request: randomUUID(), p_expected: snap, p_data: { ...base, org_unit_id: temp.inactive.id } });
    expect(r.error).toBe('');
    expect(await activeRow(x)).toMatchObject({ employee_name: 'STT 單位停用', staff_type: 'hq', org_unit_id: temp.inactive.id });
    await purgeStCodes([x]);
  });

  test('匯入檢查：總部列 store_id 可省略、單位代碼不分大小寫；錯誤類別、非 0000、壞單位、公司層、停用單位被擋；舊門市列照舊', async () => {
    const visible = [st.hq, st.zt01];
    const row = (n: number, extra: Record<string, unknown>) => ({ row: n, store_id: st.hq, employee_code: stCode(n), employee_name: `STT 匯入${n}`, position: '專員', start_date: '2090-01-01', ...extra });
    const check = async (rows: any[], vis = visible) => (await rpc('workspace_employee_import_check', { p_rows: rows, p_visible: vis }));
    await purgeStCodes([C.a, C.b, C.c, C.d, C.i, C.j]);
    const ok = await check([
      row(0, { staff_type: 'hq', org_unit_code: real.code.toLowerCase() }),
      row(1, { staff_type: 'hq', store_id: undefined }),
      row(2, { staff_type: 'hq', org_unit_code: '' }),
      row(3, { store_id: st.zt01 }), // 沒有 staff_type：門市舊行為
    ]);
    expect(ok.error).toBe('');
    expect(ok.data.errors).toEqual([]);
    const bad = await check([
      row(4, { staff_type: 'boss' }),
      row(5, { staff_type: 'hq', store_id: st.zt01 }),
      row(6, { staff_type: 'hq', org_unit_code: 'NOPE-XYZ' }),
      row(7, { staff_type: 'hq', org_unit_code: temp.company.code }),
      row(8, { staff_type: 'hq', org_unit_code: temp.inactive.code }),
    ]);
    expect(bad.error).toBe('');
    const msg = (n: number) => bad.data.errors.filter((e: any) => String(e.row) === String(n)).map((e: any) => e.message).join('|');
    expect(msg(4)).toContain('人員類別不正確');
    expect(msg(5)).toContain('總部人員必須放在總部');
    for (const n of [6, 7, 8]) expect(msg(n), `第 ${n} 列`).toContain('單位代碼不存在、已停用或是公司層級');
    // 0000 不在可匯入範圍
    const hidden = await check([row(0, { staff_type: 'hq' })], [st.zt01]);
    expect(hidden.data.errors.map((e: any) => e.message).join('|')).toContain('門市不在可匯入範圍或已停用');
  });

  test('匯入儲存：同一交易寫入 store_id、staff_type、org_unit_id；含壞單位代碼的總部列整批 IMPORT_CONFLICT 不寫入；重放相同請求不重複寫入', async () => {
    const visible = [st.hq, st.zt01];
    const mk = (n: number, extra: Record<string, unknown>) => ({ row: n, store_id: st.hq, employee_code: stCode(n), employee_name: `STT 匯入${n}`, position: '專員', start_date: '2090-01-01', ...extra });
    const conflict = await rpc('workspace_employee_import_save', { p_actor: actor(), p_request: randomUUID(), p_visible: visible, p_rows: [mk(0, { staff_type: 'hq', org_unit_code: real.code }), mk(1, { staff_type: 'hq', org_unit_code: 'NOPE-XYZ' })] });
    expect(conflict.error).toContain('IMPORT_CONFLICT');
    expect(await rowsOf(stCode(0))).toHaveLength(0);
    expect(await rowsOf(stCode(1))).toHaveLength(0);

    const req = randomUUID();
    const rows = [mk(0, { staff_type: 'hq', org_unit_code: real.code.toLowerCase() }), mk(1, { staff_type: 'hq', org_unit_code: '' }), mk(2, { store_id: st.zt01 })];
    const saved = await rpc('workspace_employee_import_save', { p_actor: actor(), p_request: req, p_visible: visible, p_rows: rows });
    expect(saved.error).toBe('');
    expect(await activeRow(stCode(0))).toMatchObject({ store_id: st.hq, staff_type: 'hq', org_unit_id: real.id });
    expect(await activeRow(stCode(1))).toMatchObject({ store_id: st.hq, staff_type: 'hq', org_unit_id: null });
    expect(await activeRow(stCode(2))).toMatchObject({ store_id: st.zt01, staff_type: 'store', org_unit_id: null });
    const replay = await rpc('workspace_employee_import_save', { p_actor: actor(), p_request: req, p_visible: visible, p_rows: rows });
    expect(replay.error).toBe('');
    expect(await rowsOf(stCode(0))).toHaveLength(1);
  });
});
