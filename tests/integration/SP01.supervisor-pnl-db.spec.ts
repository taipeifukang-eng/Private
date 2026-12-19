import { expect, test } from '@playwright/test';
import { SP_ALIAS, SP_FILE, SP_YEAR, adminDb, adminUserId, hqRow, monthRow, rpc, spPurge, spStores, supRow, yearRow, type SpStore } from '../support/sp-fixtures';

// 各督導損益表資料庫層（補丁 170／DEV 遷移 20261219110000_supervisor_pnl_tables）：
//   匯入總部與督導、督導重交標「督導數字已變更」、點選、補改與範本例外、樂觀鎖衝突、鎖定後拒寫、解鎖需原因、鎖定快照、別名、RLS（一般角色讀不到）。
// 年度只用保留年份 2099、門市只用 ZT01～ZT03，測前測後清除。以 service role 直接呼叫函式。
const fail = (r: { error: any }) => String(r.error?.message ?? '');

test.describe('SP01 各督導損益表（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let A: SpStore, B: SpStore, C: SpStore;
  let actor = '';
  const file = (extra: Record<string, unknown> = {}) => ({ file_name: SP_FILE, ...extra });
  const ver = async () => (await yearRow()).row_version as number;

  test.beforeAll(async () => {
    ({ a: A, b: B, c: C } = await spStores());
    actor = adminUserId();
    await spPurge();
  });
  test.afterAll(async () => {
    await spPurge().catch(() => undefined);
  });
  test.beforeEach(async () => {
    await spPurge();
  });

  test('匯入總部：upsert、寫上傳紀錄與年度來源、版本 +1；重傳整份取代（檔內沒有的列總部資料清掉，督導資料保留）', async () => {
    const r = await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file({ export_date: '2099-12-01' }), p_rows: [hqRow(A.id, 1, 5000), hqRow(A.id, 2, 5100), hqRow(B.id, 1, 6000)] });
    expect(r.error, fail(r)).toBeNull();
    expect(r.data).toMatchObject({ version: 2, rows: 3, stores: 2 });
    const y = await yearRow();
    expect(y).toMatchObject({ locked: false, row_version: 2 });
    expect(y.hq_source).toMatchObject({ file_name: SP_FILE, export_date: '2099-12-01', uploaded_by: actor });
    expect((await monthRow(A.id, 2)).hq.daily_gp).toBe(5100);
    const t = await adminDb().from('supervisor_pnl_template').select('values').eq('year', SP_YEAR).single();
    expect(t.data!.values).toMatchObject({ amortization: 98000, utilities: 20000, telecom: 3500, misc: 4000, tax_rate: 0.05, unit_pharmacist: 110000, unit_staff: 55000, unit_admin: 48500, unit_parttime: 21000, repair: null });
    const up = await adminDb().from('supervisor_pnl_uploads').select('*').eq('year', SP_YEAR);
    expect(up.data).toHaveLength(1);
    expect(up.data![0]).toMatchObject({ kind: 'hq_json', file_name: SP_FILE, uploaded_by: actor });
    expect(up.data![0].summary).toMatchObject({ stores: 2, rows: 3 });
    expect(up.data![0].parsed).toHaveLength(3);

    // 先加督導資料與點選，再重傳只含 A 月 1
    expect((await rpc('workspace_supervisor_pnl_import_sup', { p_actor: actor, p_year: SP_YEAR, p_label: '測試督導', p_file: file(), p_rows: [supRow(B.id, 1)] })).error).toBeNull();
    const r2 = await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 1, 7000)] });
    expect(r2.error, fail(r2)).toBeNull();
    expect((await monthRow(A.id, 1)).hq.daily_gp).toBe(7000);
    expect((await monthRow(A.id, 2)).hq).toBeNull();
    const b1 = await monthRow(B.id, 1);
    expect(b1.hq).toBeNull();
    expect(b1.sup.daily_gp, '督導資料不動').toBe(10000);
  });

  test('匯入總部：格式不正確（重複列、月份、不存在的門市、非物件）一律 WORKSPACE_INVALID 且不留痕', async () => {
    const bad = async (rows: unknown[], p_file: unknown = file()) => fail(await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file, p_rows: rows }));
    expect(await bad([hqRow(A.id, 1, 1), hqRow(A.id, 1, 2)])).toContain('WORKSPACE_INVALID');
    expect(await bad([hqRow(A.id, 13, 1)])).toContain('WORKSPACE_INVALID');
    expect(await bad([hqRow('00000000-0000-0000-0000-000000000000', 1, 1)])).toContain('WORKSPACE_INVALID');
    expect(await bad([{ store_id: 'not-a-uuid', month: 1, hq: {} }])).toContain('WORKSPACE_INVALID');
    expect(await bad([])).toContain('WORKSPACE_INVALID');
    expect(await bad([hqRow(A.id, 1, 1)], 'x')).toContain('WORKSPACE_INVALID');
    const r = await rpc('workspace_supervisor_pnl_import_hq', { p_actor: null, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 1, 1)] });
    expect(fail(r)).toContain('WORKSPACE_INVALID');
    expect(fail(await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: 1999, p_file: file(), p_rows: [hqRow(A.id, 1, 1)] }))).toContain('WORKSPACE_INVALID');
    expect(await yearRow(), '失敗不建年度列').toBeNull();
  });

  test('匯入督導：寫入 sup（補 supervisor_label）與上傳紀錄；同店檔內沒有的月份清掉；其他門市不動', async () => {
    const r = await rpc('workspace_supervisor_pnl_import_sup', { p_actor: actor, p_year: SP_YEAR, p_label: '王測試', p_file: file({ summary: { issues: 2 } }), p_rows: [supRow(A.id, 1), supRow(A.id, 2), supRow(B.id, 1)] });
    expect(r.error, fail(r)).toBeNull();
    expect(r.data).toMatchObject({ rows: 3, stores: 2, flagged: 0 });
    expect((await monthRow(A.id, 1)).sup).toMatchObject({ supervisor_label: '王測試', daily_gp: 10000 });
    const up = await adminDb().from('supervisor_pnl_uploads').select('*').eq('year', SP_YEAR).eq('kind', 'sup_excel').single();
    expect(up.data).toMatchObject({ supervisor_label: '王測試', file_name: SP_FILE });
    expect(up.data!.summary).toMatchObject({ issues: 2, stores: 2, rows: 3 });
    // 重交：A 只剩月 1，月 2 的 sup 清掉；B、C 不動
    expect((await rpc('workspace_supervisor_pnl_import_sup', { p_actor: actor, p_year: SP_YEAR, p_label: '王測試', p_file: file(), p_rows: [supRow(A.id, 1, { daily_gp: 10500 })] })).error).toBeNull();
    expect((await monthRow(A.id, 1)).sup.daily_gp).toBe(10500);
    expect((await monthRow(A.id, 2)).sup).toBeNull();
    expect((await monthRow(B.id, 1)).sup.daily_gp).toBe(10000);
  });

  test('督導重交：被點選為 sup 且相關數字變了 → 標「督導數字已變更」；點 hq 或數字沒變不標；再點選會清除；補改覆蓋的欄位改了不算', async () => {
    const imp = (rows: any[]) => rpc('workspace_supervisor_pnl_import_sup', { p_actor: actor, p_year: SP_YEAR, p_label: '王測試', p_file: file(), p_rows: rows });
    expect((await imp([supRow(A.id, 1), supRow(A.id, 2), supRow(A.id, 3), supRow(B.id, 1)])).error).toBeNull();
    const save = async (ops: any[]) => { const r = await rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: await ver(), p_ops: ops }); expect(r.error, fail(r)).toBeNull(); };
    await save([
      { type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'sup' },
      { type: 'pick', store_id: A.id, month: 2, key: 'gp', value: 'hq' },
      { type: 'pick', store_id: A.id, month: 3, key: 'revenue', value: 'sup' },
      { type: 'manual', store_id: A.id, month: 3, key: 'revenue_file', value: 999 },
      { type: 'pick', store_id: B.id, month: 1, key: 'gp', value: 'sup' },
    ]);
    // A1：毛利日均變、A2：點 hq（不標）、A3：營業額被 manual 覆蓋所以改檔內 revenue_file 不影響有效值、B1：完全沒變
    const r = await imp([supRow(A.id, 1, { daily_gp: 11000 }), supRow(A.id, 2, { daily_gp: 12000 }), supRow(A.id, 3, { revenue_file: 5 }), supRow(B.id, 1)]);
    expect(r.error, fail(r)).toBeNull();
    expect(r.data.flagged).toBe(1);
    expect((await monthRow(A.id, 1)).sup_changed_after_pick).toBe(true);
    expect((await monthRow(A.id, 2)).sup_changed_after_pick).toBe(false);
    expect((await monthRow(A.id, 3)).sup_changed_after_pick).toBe(false);
    expect((await monthRow(B.id, 1)).sup_changed_after_pick).toBe(false);
    expect((await monthRow(A.id, 1)).pick_gp, '已點選不動').toBe('sup');
    // 再點選一次（重新確認）清掉旗標
    await save([{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'sup' }]);
    expect((await monthRow(A.id, 1)).sup_changed_after_pick).toBe(false);
  });

  test('點選、補改、範本例外：分欄點選與清除、批次多筆、補改合併與取消、格式檢查、不可重複', async () => {
    expect((await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 1, 5000)] })).error).toBeNull();
    let v = await ver();
    const save = (ops: any[], expected = v) => rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: expected, p_ops: ops });
    let r = await save([
      { type: 'pick', store_id: A.id, month: 1, key: 'revenue', value: 'hq' },
      { type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'sup' },
      { type: 'pick', store_id: B.id, month: 5, key: 'gp', value: 'hq' }, // 列不存在會自動建立
      { type: 'manual', store_id: A.id, month: 1, key: 'overtime', value: 3000 },
      { type: 'manual', store_id: A.id, month: 1, key: 'bonus', value: 500 },
      { type: 'fixed_override', store_id: A.id, month: 1, key: 'amortization', value: 120000 },
    ]);
    expect(r.error, fail(r)).toBeNull();
    expect(r.data).toMatchObject({ version: v + 1, ops: 6 });
    v = r.data.version;
    let a1 = await monthRow(A.id, 1);
    expect(a1).toMatchObject({ pick_revenue: 'hq', pick_gp: 'sup', pick_rx: null });
    expect(a1.manual).toEqual({ overtime: 3000, bonus: 500 });
    expect(a1.fixed_override).toEqual({ amortization: 120000 });
    expect((await monthRow(B.id, 5)).pick_gp).toBe('hq');
    // 取消：pick null、manual 單鍵 null、override null；沒提到的欄位不動
    r = await save([
      { type: 'pick', store_id: A.id, month: 1, key: 'gp', value: null },
      { type: 'manual', store_id: A.id, month: 1, key: 'bonus', value: null },
      { type: 'manual', store_id: A.id, month: 1, key: 'rent_house', value: 80000 },
      { type: 'fixed_override', store_id: A.id, month: 1, key: 'amortization', value: null },
    ]);
    expect(r.error, fail(r)).toBeNull();
    v = r.data.version;
    a1 = await monthRow(A.id, 1);
    expect(a1).toMatchObject({ pick_revenue: 'hq', pick_gp: null });
    expect(a1.manual).toEqual({ overtime: 3000, rent_house: 80000 });
    expect(a1.fixed_override).toEqual({});
    // 格式錯誤全部 INVALID，且不改版本
    for (const op of [
      { type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'both' },
      { type: 'pick', store_id: A.id, month: 1, key: 'nope', value: 'hq' },
      { type: 'manual', store_id: A.id, month: 1, key: 'overtime', value: 'abc' },
      { type: 'manual', store_id: A.id, month: 1, key: 'supervisor_label', value: 1 },
      { type: 'fixed_override', store_id: A.id, month: 1, key: 'tax_rate', value: 1 },
      { type: 'weird', store_id: A.id, month: 1, key: 'gp', value: 'hq' },
      { type: 'pick', store_id: A.id, month: 0, key: 'gp', value: 'hq' },
      { type: 'pick', store_id: '00000000-0000-0000-0000-000000000000', month: 1, key: 'gp', value: 'hq' },
    ]) expect(fail(await save([op])), JSON.stringify(op)).toContain('WORKSPACE_INVALID');
    expect(fail(await save([{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'hq' }, { type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'sup' }])), '重複').toContain('WORKSPACE_INVALID');
    expect(fail(await save([]))).toContain('WORKSPACE_INVALID');
    expect(fail(await rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: null, p_ops: [{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'hq' }] }))).toContain('WORKSPACE_INVALID');
    expect(await ver()).toBe(v);
  });

  test('3 店 × 12 月（36 格）的批次匯入與點選以單次呼叫完成（集合式寫入）', async () => {
    const ops: any[] = [];
    const rows: any[] = [];
    for (const s of [A, B, C]) for (let m = 1; m <= 12; m++) { rows.push(hqRow(s.id, m, 1000 + m)); ops.push({ type: 'pick', store_id: s.id, month: m, key: 'revenue', value: 'sup' }, { type: 'pick', store_id: s.id, month: m, key: 'gp', value: 'hq' }); }
    expect((await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: rows })).error).toBeNull();
    const t0 = Date.now();
    const r = await rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: await ver(), p_ops: ops });
    expect(r.error, fail(r)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(8000);
    const { count } = await adminDb().from('supervisor_pnl_store_months').select('*', { count: 'exact', head: true }).eq('year', SP_YEAR).eq('pick_revenue', 'sup');
    expect(count).toBe(36);
  });

  test('範本：合併更新、空白科目可填可清、格式檢查、版本比對', async () => {
    expect((await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 1, 1)] })).error).toBeNull();
    const v = await ver();
    const tpl = (values: unknown, expected: number | null = v) => rpc('workspace_supervisor_pnl_template', { p_actor: actor, p_year: SP_YEAR, p_expected_version: expected, p_values: values });
    let r = await tpl({ amortization: 100000, repair: 2500, tax_rate: 0.04 });
    expect(r.error, fail(r)).toBeNull();
    expect(r.data.version).toBe(v + 1);
    expect(r.data.values).toMatchObject({ amortization: 100000, repair: 2500, tax_rate: 0.04, utilities: 20000, unit_staff: 55000 });
    r = await tpl({ repair: null }, v + 1);
    expect(r.error, fail(r)).toBeNull();
    expect(r.data.values.repair).toBeNull();
    for (const bad of [{ tax_rate: 5 }, { utilities: -1 }, { utilities: null }, { unknown_key: 1 }, { misc: 'x' }, {}, []]) expect(fail(await tpl(bad, v + 2)), JSON.stringify(bad)).toContain('WORKSPACE_INVALID');
    expect(fail(await tpl({ misc: 1 }, null))).toContain('WORKSPACE_INVALID');
    expect(fail(await tpl({ misc: 1 }, v))).toContain('WORKSPACE_CONFLICT');
  });

  test('樂觀鎖：舊版本寫入 WORKSPACE_CONFLICT（save、template、lock），內容不變', async () => {
    expect((await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 1, 1)] })).error).toBeNull();
    const v = await ver();
    const op = (value: string) => [{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value }];
    expect((await rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: v, p_ops: op('hq') })).error).toBeNull();
    const stale = await rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: v, p_ops: op('sup') });
    expect(fail(stale)).toContain('WORKSPACE_CONFLICT');
    expect((await monthRow(A.id, 1)).pick_gp).toBe('hq');
    expect(fail(await rpc('workspace_supervisor_pnl_template', { p_actor: actor, p_year: SP_YEAR, p_expected_version: v, p_values: { misc: 1 } }))).toContain('WORKSPACE_CONFLICT');
    expect(fail(await rpc('workspace_supervisor_pnl_lock', { p_actor: actor, p_year: SP_YEAR, p_expected_version: v, p_snapshot: { x: 1 } }))).toContain('WORKSPACE_CONFLICT');
    expect((await yearRow()).locked).toBe(false);
  });

  test('鎖定：寫入快照與紀錄、年度鎖起；之後所有寫入（匯入、點選、範本、重複鎖定）拒絕 WORKSPACE_LOCKED，唯讀資料不變；別名不受鎖定影響', async () => {
    expect((await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 1, 5000)] })).error).toBeNull();
    const v = await ver();
    const snapshot = { year: SP_YEAR, supervisors: { [A.id]: '王測試' }, template: { amortization: 98000 }, stores: [{ store_id: A.id, months: { 1: { revenue: 123, gp: 45 } } }] };
    expect(fail(await rpc('workspace_supervisor_pnl_lock', { p_actor: actor, p_year: SP_YEAR, p_expected_version: v, p_snapshot: null }))).toContain('WORKSPACE_INVALID');
    expect(fail(await rpc('workspace_supervisor_pnl_lock', { p_actor: actor, p_year: SP_YEAR, p_expected_version: v, p_snapshot: 'x' }))).toContain('WORKSPACE_INVALID');
    const r = await rpc('workspace_supervisor_pnl_lock', { p_actor: actor, p_year: SP_YEAR, p_expected_version: v, p_snapshot: snapshot });
    expect(r.error, fail(r)).toBeNull();
    expect(r.data.version).toBe(v + 1);
    const y = await yearRow();
    expect(y).toMatchObject({ locked: true, locked_by: actor, row_version: v + 1 });
    expect(y.locked_at).not.toBeNull();
    const lk = await adminDb().from('supervisor_pnl_locks').select('*').eq('year', SP_YEAR);
    expect(lk.data).toHaveLength(1);
    expect(lk.data![0]).toMatchObject({ id: r.data.lock_id, action: 'lock', actor });
    expect(lk.data![0].snapshot).toEqual(snapshot);

    const cur = v + 1;
    const attempts = [
      rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 2, 1)] }),
      rpc('workspace_supervisor_pnl_import_sup', { p_actor: actor, p_year: SP_YEAR, p_label: 'x', p_file: file(), p_rows: [supRow(A.id, 1)] }),
      rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: cur, p_ops: [{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'hq' }] }),
      rpc('workspace_supervisor_pnl_template', { p_actor: actor, p_year: SP_YEAR, p_expected_version: cur, p_values: { misc: 1 } }),
      rpc('workspace_supervisor_pnl_lock', { p_actor: actor, p_year: SP_YEAR, p_expected_version: cur, p_snapshot: {} }),
    ];
    for (const res of await Promise.all(attempts)) expect(fail(res)).toContain('WORKSPACE_LOCKED');
    expect(await monthRow(A.id, 2)).toBeNull();
    expect((await monthRow(A.id, 1)).pick_gp).toBeNull();
    expect((await yearRow()).row_version).toBe(cur);
    expect((await adminDb().from('supervisor_pnl_uploads').select('id').eq('year', SP_YEAR)).data).toHaveLength(1);
    const al = await rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: SP_ALIAS, p_store_id: A.id });
    expect(al.error, fail(al)).toBeNull();
  });

  test('解鎖：必填原因（空白、NULL 都擋）、未鎖定不能解、成功後寫紀錄且可再寫入；快照保留', async () => {
    expect(fail(await rpc('workspace_supervisor_pnl_unlock', { p_actor: actor, p_year: SP_YEAR, p_reason: '原因' })), '年度列不存在').toContain('WORKSPACE_INVALID');
    expect((await rpc('workspace_supervisor_pnl_import_hq', { p_actor: actor, p_year: SP_YEAR, p_file: file(), p_rows: [hqRow(A.id, 1, 1)] })).error).toBeNull();
    expect(fail(await rpc('workspace_supervisor_pnl_unlock', { p_actor: actor, p_year: SP_YEAR, p_reason: '原因' })), '未鎖定').toContain('WORKSPACE_INVALID');
    const lock = await rpc('workspace_supervisor_pnl_lock', { p_actor: actor, p_year: SP_YEAR, p_expected_version: await ver(), p_snapshot: { n: 1 } });
    expect(lock.error, fail(lock)).toBeNull();
    for (const reason of ['', '   ', null]) expect(fail(await rpc('workspace_supervisor_pnl_unlock', { p_actor: actor, p_year: SP_YEAR, p_reason: reason })), String(reason)).toContain('WORKSPACE_INVALID');
    expect((await yearRow()).locked).toBe(true);
    const r = await rpc('workspace_supervisor_pnl_unlock', { p_actor: actor, p_year: SP_YEAR, p_reason: '  高層要求調整營業額  ' });
    expect(r.error, fail(r)).toBeNull();
    const y = await yearRow();
    expect(y).toMatchObject({ locked: false, locked_at: null, locked_by: null });
    expect(y.row_version).toBe(lock.data.version + 1);
    const lks = (await adminDb().from('supervisor_pnl_locks').select('*').eq('year', SP_YEAR).order('at')).data!;
    expect(lks.map((l: any) => l.action)).toEqual(['lock', 'unlock']);
    expect(lks[1]).toMatchObject({ reason: '高層要求調整營業額', actor, snapshot: null });
    expect(lks[0].snapshot).toEqual({ n: 1 });
    const again = await rpc('workspace_supervisor_pnl_save', { p_actor: actor, p_year: SP_YEAR, p_expected_version: y.row_version, p_ops: [{ type: 'pick', store_id: A.id, month: 1, key: 'gp', value: 'hq' }] });
    expect(again.error, fail(again)).toBeNull();
    // 資料表層級也擋：unlock 紀錄沒有原因寫不進去
    const direct = await adminDb().from('supervisor_pnl_locks').insert({ year: SP_YEAR, action: 'unlock', reason: ' ' });
    expect(direct.error).not.toBeNull();
  });

  test('別名：新增、改對照、刪除、格式檢查；預設種子「千鎂」指到芊美（DEV 有芊美門市時）', async () => {
    let r = await rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: `  ${SP_ALIAS} `, p_store_id: A.id });
    expect(r.error, fail(r)).toBeNull();
    expect(r.data).toEqual({ alias: SP_ALIAS, store_id: A.id });
    r = await rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: SP_ALIAS, p_store_id: B.id });
    expect(r.error, fail(r)).toBeNull();
    let rows = (await adminDb().from('supervisor_pnl_store_aliases').select('*').eq('alias', SP_ALIAS)).data!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ store_id: B.id, created_by: actor });
    expect(fail(await rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: SP_ALIAS, p_store_id: '00000000-0000-0000-0000-000000000000' }))).toContain('WORKSPACE_INVALID');
    expect(fail(await rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: '   ', p_store_id: A.id }))).toContain('WORKSPACE_INVALID');
    expect(fail(await rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: 'x'.repeat(51), p_store_id: A.id }))).toContain('WORKSPACE_INVALID');
    r = await rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: SP_ALIAS, p_store_id: null });
    expect(r.error, fail(r)).toBeNull();
    rows = (await adminDb().from('supervisor_pnl_store_aliases').select('*').eq('alias', SP_ALIAS)).data!;
    expect(rows).toHaveLength(0);

    const qm = await adminDb().from('stores').select('id,short_name,store_code').in('short_name', ['芊美', '芊美店']).neq('store_code', '0000');
    const seed = (await adminDb().from('supervisor_pnl_store_aliases').select('store_id').eq('alias', '千鎂')).data!;
    if ((qm.data || []).length) {
      expect(seed, '千鎂種子').toHaveLength(1);
      expect((qm.data as any[]).map((s) => s.id)).toContain(seed[0].store_id);
    } else expect(seed, 'DEV 沒有芊美門市時不插').toHaveLength(0);
  });

  test('RLS：一般角色（anon／authenticated）讀寫與呼叫函式都被拒絕；service role 可讀', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    test.skip(!url || !anonKey, '沒有 anon 金鑰環境變數');
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false, autoRefreshToken: false } });
    for (const t of ['supervisor_pnl_years', 'supervisor_pnl_template', 'supervisor_pnl_store_months', 'supervisor_pnl_uploads', 'supervisor_pnl_locks', 'supervisor_pnl_store_aliases']) {
      const r = await anon.from(t).select('*').limit(1);
      expect(r.error, `${t} anon select`).not.toBeNull();
    }
    const f = await anon.rpc('workspace_supervisor_pnl_alias', { p_actor: actor, p_alias: SP_ALIAS, p_store_id: A.id });
    expect(f.error, 'anon rpc').not.toBeNull();
    expect((await adminDb().from('supervisor_pnl_store_aliases').select('alias').eq('alias', SP_ALIAS)).data).toHaveLength(0);
    expect((await adminDb().from('supervisor_pnl_years').select('year').limit(1)).error).toBeNull();
  });
});
