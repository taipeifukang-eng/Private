import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import {
  BI, DAYS, NOW_CUR, NOW_NEXT, adminDb, adminUserId, bc, initOk, initRpc, insertHistory, logCount, purgeBulk, recheckRows, recomputeAllRpc,
  rowOf, rowsOfStore, runsOf, seedMaster, seedRows, seedSummary, summaryOf, ztStores, type ZtStore,
} from '../support/w06-bulk-init-fixtures';

// 全門市一鍵初始化 DEV 資料庫層（docs/vue-workspace/parity-plan/monthly-bulk-init-spec.md 第 2、6 節）。
// 直接呼叫 workspace_roster_init_month／workspace_roster_recompute_month_all（service role），一律帶 p_store 只處理測試門市 ZT01～ZT05；
// 時間用 p_now 注入（2099-08 月份要到台北時間 2099-09-01 才開放）；資料只用測試員編 FKF7xxxx 與保留月份 2099-07／08／09，測後清除。
// 唯一一次不帶 p_store 的呼叫是預覽（dry_run），驗證範圍與「預覽不留痕」。畫面與 API 劇本在 tests/e2e/W06.monthly-bulk-init.e2e.spec.ts。

const nodeRequire = createRequire(__filename);
const { prev: M0, cur: M1, next: M2 } = BI;
const c = {
  keep: bc(1), newbie: bc(2), pt: bc(3), sup: bc(4), gone: bc(5), leaveStatus: bc(6), outStatus: bc(7), normal: bc(8),
  resBefore: bc(9), leaveBefore: bc(10), leaveReturnBefore: bc(11), xferOutBefore: bc(12), xferInBefore: bc(13), rehire: bc(14),
  newHire: bc(15), resign: bc(16), leave: bc(17), back: bc(18), xferIn: bc(19), promo: bc(20), actEnd: bc(21), actKeep: bc(22),
  lockedA: bc(23), lockedB: bc(24), lockedC: bc(25), lockedHire: bc(26),
  fillEdited: bc(27), fillManual: bc(28), fillMiss1: bc(29), fillMiss2: bc(30), fillHire: bc(31), fillGone: bc(32),
  nsHire: bc(33), nsXfer: bc(34), nsOther: bc(35), nsMan: bc(36),
  mvA: bc(37), mvB: bc(38),
  rcLate: bc(39), rcLocked: bc(40),
  rem1: bc(41), rem2: bc(42), rem3: bc(43), rem4: bc(44), rem5: bc(45), rem6: bc(46),
  dupA: bc(47), inact: bc(48), twoType: bc(49), twoOther: bc(50),
};
const all = () => Object.values(c);

test.describe('W06 全門市初始化（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let st: Awaited<ReturnType<typeof ztStores>>;
  let z1: ZtStore, z2: ZtStore, z3: ZtStore, z4: ZtStore, z5: ZtStore;
  const orig4 = { src: null as string | null };
  const ids = () => [z1.id, z2.id, z3.id, z4.id, z5.id];
  const reset = () => purgeBulk(all(), ids());
  const codesOf = (rows: Record<string, any>[]) => rows.map((r) => r.employee_code).sort();
  const hist = (code: string, store: ZtStore, type: string, date: string, extra: { old?: string | null; new?: string | null } = {}) =>
    insertHistory({ code, name: `BI ${code.slice(-4)}`, store: store.id, type, date, old: extra.old ?? null, new: extra.new ?? null });

  test.beforeAll(async () => {
    st = await ztStores();
    ({ ZT01: z1, ZT02: z2, ZT03: z3, ZT04: z4, ZT05: z5 } = st);
    orig4.src = z4.source_store_id;
    await reset();
  });
  test.afterAll(async () => {
    await adminDb().from('stores').update({ source_store_id: orig4.src }).eq('id', z4.id).then(() => undefined, () => undefined);
    await adminDb().from('stores').update({ is_active: st?.ZT05.is_active ?? true }).eq('id', z5.id).then(() => undefined, () => undefined);
    await reset().catch(() => undefined);
  });
  test.beforeEach(async () => {
    await reset();
  });

  // ------------------------------------------------------------------ 複製規則
  test('上月有名單、本月無異動：等級與標記都保留，狀態重設為整月，留下紀錄與提醒底稿', async () => {
    await seedRows(z1.id, M0, [
      { code: c.keep, position: '組長', is_dual_position: true, has_manager_bonus: true, is_pharmacist: true, is_manually_added: true, extra_tasks: ['加班任務'], monthly_status: 'new_hire', work_days: 20, partial_month_reason: '到職', partial_month_notes: '07/12到職', status: 'confirmed', start_date: '2090-03-01', user_id: null },
      { code: c.newbie, position: '新人', newbie_level: '一階新人', status: 'confirmed' },
      { code: c.pt, employment_type: 'part_time', position: '兼職助理', work_hours: 33, status: 'confirmed' },
      { code: c.sup, position: '督導', is_supervisor_rotation: true, supervisor_shift_hours: 12, supervisor_employee_code: c.keep, supervisor_name: 'BI 督導', supervisor_position: '督導', status: 'confirmed' },
      { code: c.gone, monthly_status: 'resigned', status: 'confirmed' },
      { code: c.leaveStatus, monthly_status: 'leave_of_absence', status: 'confirmed' },
      { code: c.outStatus, monthly_status: 'transferred_out', status: 'confirmed' },
    ]);
    await seedSummary(z1.id, M0, 'confirmed', 7, 7);
    const { store, result } = await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(store).toMatchObject({ class: 'create', source: 'prev_month', existing_rows: 0, copied: 4, final_rows: 4, created: 4, filled: 0, based_on_unconfirmed_prev: false, error: null });
    expect(result).toMatchObject({ mode: 'init', month: M1, dry_run: false, trigger: 'manual' });
    expect(result.summary).toMatchObject({ create: 1, rows_created: 4, errors: 0 });
    const rows = await rowsOfStore(z1.id, M1);
    expect(rows.map((r) => r.employee_code).sort()).toEqual([c.keep, c.newbie, c.pt, c.sup].sort()); // 離職、留停、調出狀態的人不複製
    for (const r of rows) expect(r).toMatchObject({ status: 'draft', monthly_status: 'full_month', partial_month_reason: null, partial_month_notes: null, total_days_in_month: DAYS.cur });
    const keep = rows.find((r) => r.employee_code === c.keep)!;
    expect(keep).toMatchObject({ position: '組長', is_dual_position: true, has_manager_bonus: true, is_pharmacist: true, is_manually_added: true, extra_tasks: ['加班任務'], work_days: DAYS.cur, start_date: '2090-03-01' });
    expect(rows.find((r) => r.employee_code === c.newbie)).toMatchObject({ position: '新人', newbie_level: '一階新人', work_days: DAYS.cur });
    expect(rows.find((r) => r.employee_code === c.pt)).toMatchObject({ employment_type: 'part_time', work_days: null, work_hours: 0 }); // 兼職時數歸 0
    expect(rows.find((r) => r.employee_code === c.sup)).toMatchObject({ is_supervisor_rotation: true, supervisor_shift_hours: 0, supervisor_employee_code: c.keep, supervisor_name: 'BI 督導', supervisor_position: '督導' }); // 督導欄位保留、卡班時數歸 0
    // 每新建一列寫一筆 roster_row 紀錄；門市月摘要同步人數且仍是待處理
    expect(await logCount(z1.id, M1, { field: 'roster_row' })).toBe(4);
    expect(await summaryOf(z1.id, M1)).toMatchObject({ total_employees: 4, confirmed_count: 0, store_status: 'pending' });
    // 執行紀錄
    const runs = await runsOf(M1, 'init');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ actor: adminUserId(), mode: 'init', trigger: 'manual', dry_run: false });
    expect(runs[0].finished_at).not.toBeNull();
    expect(result.run_id).toBe(runs[0].id);
    expect((runs[0].result.stores as any[]).find((s) => s.store_id === z1.id)).toMatchObject({ class: 'create', created: 4 });
    expect(runs[0].summary).toMatchObject({ create: 1, rows_created: 4 });
  });

  test('上月未確認也能建，並標註「依未確認的上月資料」；上月完全沒名單就不建', async () => {
    await seedRows(z2.id, M0, [{ code: c.normal, status: 'draft' }]); // 沒有月摘要 → 視為未確認
    const a = await initOk({ month: M1, store: z2.id, now: NOW_CUR });
    expect(a.store).toMatchObject({ class: 'create', based_on_unconfirmed_prev: true, copied: 1 });
    expect(await rowOf(z2.id, M1, c.normal)).toBeTruthy();
    // 上月沒名單、也沒有異動：沒有任何一列被建立，分類為「需人工」
    const b = await initOk({ month: M1, store: z3.id, now: NOW_CUR });
    expect(b.store).toMatchObject({ class: 'manual', source: null, copied: 0, final_rows: 0, created: 0 });
    expect(await rowsOfStore(z3.id, M1)).toHaveLength(0);
    expect(await summaryOf(z3.id, M1)).toBeNull(); // 沒建出任何列就不留空的月摘要
  });

  test('上月離職、月前離職、月前留停、已調出本店：不複製；留停後復職、調入本店、離職後再入職：照樣複製', async () => {
    await seedRows(z1.id, M0, [
      { code: c.normal }, { code: c.resBefore }, { code: c.leaveBefore }, { code: c.leaveReturnBefore }, { code: c.xferOutBefore }, { code: c.xferInBefore }, { code: c.rehire },
      { code: c.gone, monthly_status: 'resigned' }, { code: c.leaveStatus, monthly_status: 'leave_of_absence' }, { code: c.outStatus, monthly_status: 'transferred_out' },
    ]);
    await hist(c.resBefore, z1, 'onboarding', '2090-01-01', { new: 'active' });
    await hist(c.resBefore, z1, 'resignation', '2099-06-20');
    await hist(c.leaveBefore, z1, 'leave_without_pay', '2099-06-10');
    await hist(c.leaveReturnBefore, z1, 'leave_without_pay', '2099-06-05');
    await hist(c.leaveReturnBefore, z1, 'return_to_work', '2099-06-25');
    await hist(c.xferOutBefore, z2, 'store_transfer', '2099-06-15', { old: z1.name, new: z2.name });
    await hist(c.xferInBefore, z1, 'store_transfer', '2099-06-15', { old: z2.name, new: z1.name });
    await hist(c.rehire, z1, 'resignation', '2099-05-01');
    await hist(c.rehire, z1, 'onboarding', '2099-06-10', { new: 'active' });
    const { store } = await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(store).toMatchObject({ class: 'create', copied: 4, final_rows: 4 });
    expect(codesOf(await rowsOfStore(z1.id, M1))).toEqual([c.normal, c.leaveReturnBefore, c.xferInBefore, c.rehire].sort());
  });

  // ------------------------------------------------------------------ 各類異動
  test('各類異動各一例：入職、離職、留停、復職、調入、調出、升遷、代理結束（與代理持續）', async () => {
    const a = z1.id;
    await seedMaster(c.back, 'BI 復職者', a);
    await seedMaster(c.xferIn, 'BI 調入者', z2.id);
    await seedRows(a, M0, [
      { code: c.resign }, { code: c.leave }, { code: c.back, monthly_status: 'leave_of_absence', position: '專員' }, { code: c.promo, position: '專員' },
      { code: c.actEnd, position: '專員', is_acting_manager: true }, { code: c.actKeep, position: '專員', is_acting_manager: true },
    ]);
    await seedRows(z2.id, M0, [{ code: c.xferIn }]);
    await hist(c.newHire, z1, 'onboarding', `${M1}-10`, { new: 'active' });
    await hist(c.resign, z1, 'resignation', `${M1}-20`);
    await hist(c.leave, z1, 'leave_without_pay', `${M1}-10`);
    await hist(c.back, z1, 'leave_without_pay', `${M0}-05`);
    await hist(c.back, z1, 'return_to_work', `${M1}-12`);
    await hist(c.xferIn, z1, 'store_transfer', `${M1}-15`, { old: z2.name, new: z1.name });
    await hist(c.promo, z1, 'promotion', `${M1}-15`, { old: '專員', new: '組長' });
    await hist(c.actEnd, z1, 'acting_manager', '2099-06-01');
    await hist(c.actEnd, z1, 'promotion', `${M1}-10`, { old: '專員', new: '店長' });
    await hist(c.actKeep, z1, 'acting_manager', '2099-06-01');

    const first = await initOk({ month: M1, store: a, now: NOW_CUR });
    expect(first.store).toMatchObject({ class: 'create', error: null });
    const row = (code: string) => rowOf(a, M1, code);
    expect(await row(c.newHire)).toMatchObject({ monthly_status: 'new_hire', work_days: 22, position: '新人', newbie_level: '未過階新人', start_date: `${M1}-10`, partial_month_notes: '08/10到職', status: 'draft' });
    expect(await row(c.resign)).toMatchObject({ monthly_status: 'resigned', work_days: 20, partial_month_reason: '離職' });
    expect(await row(c.leave)).toMatchObject({ monthly_status: 'leave_of_absence', work_days: 9, partial_month_reason: '留職停薪' });
    expect(await row(c.back)).toMatchObject({ monthly_status: 'leave_return', work_days: 20, partial_month_reason: '復職', partial_month_notes: '08/12復職' }); // 上月留停不複製，由復職異動建列
    expect(await row(c.xferIn)).toMatchObject({ monthly_status: 'transferred_in', work_days: 17, partial_month_reason: '調入店', movement_hint: '請填寫本店實際時數' });
    expect(await row(c.promo)).toMatchObject({ position: '組長' }); // 升遷日所在月整月算新職位
    expect(await row(c.actEnd)).toMatchObject({ position: '店長', is_acting_manager: false }); // 升為店長：代理結束
    expect(await row(c.actKeep)).toMatchObject({ is_acting_manager: true }); // 沒有結束異動：代理持續
    // 變動的欄位都有調整紀錄，標記為全門市初始化
    const { data: logs } = await adminDb().from('monthly_staff_adjustment_log').select('field,movement_label').eq('store_id', a).eq('year_month', M1).eq('employee_code', c.promo);
    expect(logs).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'position', movement_label: '全門市初始化' })]));
    // 調出：原店 ZT02 另外初始化時，調出者狀態與天數依異動
    const out = await initOk({ month: M1, store: z2.id, now: NOW_CUR });
    expect(out.store).toMatchObject({ class: 'create', copied: 1 });
    expect(await rowOf(z2.id, M1, c.xferIn)).toMatchObject({ monthly_status: 'transferred_out', work_days: 14, partial_month_reason: '調出店' });
    // 留停當月的提醒清單
    const rem = first.store.reminders;
    expect(rem.on_leave).toEqual(expect.arrayContaining([expect.objectContaining({ code: c.leave, note: '本月名單為留停' })]));
  });

  test('留停規則：留停開始的那個月列在名單上，之後沒復職就不列，復職時由復職異動建列', async () => {
    const a = z1.id;
    await seedRows(a, M0, [{ code: c.leave }, { code: c.normal }]);
    await hist(c.leave, z1, 'leave_without_pay', `${M1}-10`);
    await initOk({ month: M1, store: a, now: NOW_CUR });
    expect(await rowOf(a, M1, c.leave)).toMatchObject({ monthly_status: 'leave_of_absence', work_days: 9 }); // 留停當月有列，依留停日算天數
    // 下個月：沒復職就不列，提醒清單標示「上月為留停」
    const sep = await initOk({ month: M2, store: a, now: NOW_NEXT });
    expect(sep.store).toMatchObject({ class: 'create', copied: 1 });
    expect(await rowOf(a, M2, c.leave)).toBeUndefined();
    expect(sep.store.reminders.on_leave).toEqual(expect.arrayContaining([expect.objectContaining({ code: c.leave, note: '上月為留停' })]));
    // 復職異動補登後再跑一次（補漏）：由復職異動建列
    await hist(c.leave, z1, 'return_to_work', `${M2}-12`);
    const again = await initOk({ month: M2, store: a, now: NOW_NEXT });
    expect(again.store).toMatchObject({ class: 'fill' });
    expect(await rowOf(a, M2, c.leave)).toMatchObject({ monthly_status: 'leave_return', partial_month_reason: '復職', work_days: 19 });
    expect(await rowOf(a, M2, c.normal)).toBeTruthy();
  });

  // ------------------------------------------------------------------ 冪等、鎖定、預覽、時間
  test('冪等：重複執行不產生重複列、不增加調整紀錄，唯一索引擋同店同月同員編', async () => {
    await seedRows(z1.id, M0, [{ code: c.normal }, { code: c.resBefore }, { code: c.xferOutBefore }, { code: c.resign }]);
    await hist(c.resBefore, z1, 'resignation', '2099-06-20'); // 月初前離職：每次都會被排除（不能再被複製又移除）
    await hist(c.xferOutBefore, z2, 'store_transfer', '2099-06-15', { old: z1.name, new: z2.name });
    await hist(c.resign, z1, 'resignation', `${M1}-20`);
    const first = await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(first.store.class).toBe('create');
    const snap = async () => ({ rows: await rowsOfStore(z1.id, M1), logs: await logCount(z1.id, M1), sum: await summaryOf(z1.id, M1) });
    const before = await snap();
    for (let i = 0; i < 3; i += 1) {
      const again = await initOk({ month: M1, store: z1.id, now: NOW_CUR });
      expect(again.store).toMatchObject({ class: 'fill', copied: 0, filled: 0, error: null });
    }
    const after = await snap();
    expect(after.rows.map((r) => [r.id, r.employee_code, r.status, r.monthly_status, r.work_days, r.updated_at])).toEqual(before.rows.map((r) => [r.id, r.employee_code, r.status, r.monthly_status, r.work_days, r.updated_at]));
    expect(after.logs).toBe(before.logs);
    expect(after.sum?.total_employees).toBe(before.sum?.total_employees);
    expect(await runsOf(M1, 'init')).toHaveLength(4); // 每次正式執行各留一筆紀錄
    // 唯一索引
    const dup = await adminDb().from('monthly_staff_status').insert({ year_month: M1, store_id: z1.id, employee_code: c.normal, employee_name: 'dup', position: '專員', employment_type: 'full_time', total_days_in_month: 31, monthly_status: 'full_month', status: 'draft' });
    expect(dup.error?.code).toBe('23505');
    // 空員編不受唯一索引限制
    const nul = await adminDb().from('monthly_staff_status').insert([1, 2].map(() => ({ year_month: M1, store_id: z1.id, employee_code: null, employee_name: 'BI 無員編', position: '專員', employment_type: 'full_time', total_days_in_month: 31, monthly_status: 'full_month', status: 'draft' })));
    expect(nul.error).toBeNull();
  });

  test('同人同月正職＋兼職各一列（月中轉兼職）：建立、補漏、重跑都不報錯、不多補，唯一索引只擋同型別重複', async () => {
    // 上月：twoType 有「正職已離職」與「兼職手動新增」兩列，twoOther 一般一列
    await seedRows(z3.id, M0, [
      { code: c.twoType, employment_type: 'full_time', monthly_status: 'resigned', work_days: 15, status: 'confirmed' },
      { code: c.twoType, employment_type: 'part_time', position: '兼職助理', status: 'confirmed' },
      { code: c.twoOther, status: 'confirmed' },
    ]);
    await seedSummary(z3.id, M0, 'confirmed', 3, 3);
    // 1) 建立：離職的正職列不複製，兼職列只複製一列，不衝突
    const first = await initOk({ month: M1, store: z3.id, now: NOW_CUR });
    expect(first.store).toMatchObject({ class: 'create', copied: 2, final_rows: 2, error: null });
    expect((await rowsOfStore(z3.id, M1)).map((r) => [r.employee_code, r.employment_type]).sort()).toEqual([[c.twoOther, 'full_time'], [c.twoType, 'part_time']].sort());
    // 2) 同月補成正職＋兼職兩列（唯一索引允許）；重跑 fill 不得把這個人當缺人、不得報錯
    const two = await adminDb().from('monthly_staff_status').insert({ year_month: M1, store_id: z3.id, employee_code: c.twoType, employee_name: 'BI 轉兼職', position: '專員', employment_type: 'full_time', total_days_in_month: DAYS.cur, work_days: 15, monthly_status: 'resigned', status: 'draft' });
    expect(two.error).toBeNull();
    const snap = async () => ({ rows: await rowsOfStore(z3.id, M1), logs: await logCount(z3.id, M1), sum: await summaryOf(z3.id, M1) });
    const before = await snap();
    expect(before.rows).toHaveLength(3);
    for (let i = 0; i < 2; i += 1) {
      const again = await initOk({ month: M1, store: z3.id, now: NOW_CUR });
      expect(again.store).toMatchObject({ class: 'fill', existing_rows: 3, copied: 0, filled: 0, final_rows: 3, error: null });
      expect(again.store.missing).toEqual([]);
    }
    const after = await snap();
    expect(after.rows.map((r) => [r.id, r.employee_code, r.employment_type, r.monthly_status, r.work_days, r.updated_at])).toEqual(before.rows.map((r) => [r.id, r.employee_code, r.employment_type, r.monthly_status, r.work_days, r.updated_at]));
    expect(after.logs).toBe(before.logs);
    expect(after.sum?.total_employees).toBe(3);
    // 3) 缺人時 fill 只補缺的人：本月先只放兩列的人，twoOther 沒有 → 只補 twoOther
    await adminDb().from('monthly_staff_status').delete().eq('store_id', z3.id).eq('year_month', M1).eq('employee_code', c.twoOther);
    const fill = await initOk({ month: M1, store: z3.id, now: NOW_CUR });
    expect(fill.store).toMatchObject({ class: 'fill', existing_rows: 2, copied: 1, filled: 1, final_rows: 3, error: null });
    expect(codesOf(await rowsOfStore(z3.id, M1))).toEqual([c.twoOther, c.twoType, c.twoType].sort());
    // 4) 唯一索引：同人同型別重複被擋；不同型別（兼職）允許
    const dup = await adminDb().from('monthly_staff_status').insert({ year_month: M1, store_id: z3.id, employee_code: c.twoType, employee_name: 'dup', position: '專員', employment_type: 'part_time', total_days_in_month: DAYS.cur, monthly_status: 'full_month', status: 'draft' });
    expect(dup.error?.code).toBe('23505');
    const other = await adminDb().from('monthly_staff_status').insert({ year_month: M1, store_id: z3.id, employee_code: c.twoOther, employee_name: 'BI 兼職', position: '兼職助理', employment_type: 'part_time', total_days_in_month: DAYS.cur, monthly_status: 'full_month', status: 'draft' });
    expect(other.error).toBeNull();
  });

  test('鎖定月不動：含已送審或已確認列、或門市已送審，只列差異（沒補上的人）', async () => {
    await seedRows(z2.id, M0, [{ code: c.lockedA }, { code: c.lockedB }, { code: c.lockedC }]);
    await seedRows(z2.id, M1, [{ code: c.lockedA, status: 'submitted', position: '主任' }, { code: c.lockedB, status: 'draft' }]);
    await hist(c.lockedHire, z2, 'onboarding', `${M1}-08`, { new: 'active' });
    const before = await rowsOfStore(z2.id, M1);
    const a = await initOk({ month: M1, store: z2.id, now: NOW_CUR });
    expect(a.store).toMatchObject({ class: 'skip_locked', skip_reason: '本月名單已送審或已確認', copied: 0, created: 0, filled: 0, final_rows: 2 });
    expect((a.store.missing as any[]).map((x) => x.code).sort()).toEqual([c.lockedC, c.lockedHire].sort()); // 上月有、依本月異動應有，但沒補上的人
    const after = await rowsOfStore(z2.id, M1);
    expect(after.map((r) => [r.id, r.status, r.position, r.updated_at])).toEqual(before.map((r) => [r.id, r.status, r.position, r.updated_at]));
    expect(await logCount(z2.id, M1)).toBe(0);
    // 門市層已送審（列都是草稿）也跳過；已確認同樣
    for (const status of ['submitted', 'confirmed'] as const) {
      await adminDb().from('monthly_staff_status').delete().eq('store_id', z1.id).eq('year_month', M1);
      await adminDb().from('monthly_store_summary').delete().eq('store_id', z1.id).eq('year_month', M1);
      await seedRows(z1.id, M0, [{ code: c.normal }]).catch(() => undefined);
      await seedRows(z1.id, M1, [{ code: c.keep, status: 'draft' }]);
      await seedSummary(z1.id, M1, status, 1, 0);
      const b = await initOk({ month: M1, store: z1.id, now: NOW_CUR });
      expect(b.store).toMatchObject({ class: 'skip_locked', skip_reason: '本月門市已送審或已確認', created: 0, filled: 0 });
      expect(codesOf(await rowsOfStore(z1.id, M1))).toEqual([c.keep]);
    }
  });

  test('預覽（dry_run）：結構與正式執行相同，但不留下任何資料也不留執行紀錄', async () => {
    await seedRows(z1.id, M0, [{ code: c.keep, position: '組長' }, { code: c.normal }, { code: c.newHire }]);
    await hist(c.back, z1, 'onboarding', `${M1}-05`, { new: 'active' });
    const rowsBefore = (await adminDb().from('monthly_staff_status').select('id', { count: 'exact', head: true }).like('year_month', '2099-%')).count;
    const logBefore = (await adminDb().from('monthly_staff_adjustment_log').select('id', { count: 'exact', head: true }).like('year_month', '2099-%')).count;
    const prev = await initOk({ month: M1, store: z1.id, dryRun: true, now: NOW_CUR });
    expect(prev.result).toMatchObject({ dry_run: true, run_id: null });
    expect(prev.store).toMatchObject({ class: 'create', copied: 3, created: 4, final_rows: 4, error: null }); // 3 人複製 + 1 位入職
    expect((await adminDb().from('monthly_staff_status').select('id', { count: 'exact', head: true }).like('year_month', '2099-%')).count).toBe(rowsBefore);
    expect((await adminDb().from('monthly_staff_adjustment_log').select('id', { count: 'exact', head: true }).like('year_month', '2099-%')).count).toBe(logBefore);
    expect(await summaryOf(z1.id, M1)).toBeNull();
    expect(await runsOf(M1)).toHaveLength(0);
    // 預覽可重複，結果一致；正式執行的逐店結果與預覽相同
    const prev2 = await initOk({ month: M1, store: z1.id, dryRun: true, now: NOW_CUR });
    expect(prev2.store).toEqual(prev.store);
    const real = await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    const pick = (s: any) => ({ class: s.class, copied: s.copied, created: s.created, filled: s.filled, final_rows: s.final_rows, existing_rows: s.existing_rows, apply: s.apply, reminders: s.reminders });
    expect(pick(real.store)).toEqual(pick(prev.store));
    expect(real.result.run_id).toBeTruthy();
    // 範圍檢查：不帶門市的預覽只處理啟用中、非總部（0000）的門市，且不寫入任何資料
    const wide = await initRpc({ month: M1, dryRun: true, now: NOW_CUR });
    expect(wide.error).toBeNull();
    const { data: active } = await adminDb().from('stores').select('id,store_code').eq('is_active', true).neq('store_code', '0000');
    const codes = (wide.data.stores as any[]).map((s) => s.store_code);
    expect(codes.sort()).toEqual((active as any[]).map((s) => s.store_code).sort());
    expect(codes).not.toContain('0000');
    expect((wide.data.stores as any[]).filter((s) => s.class === 'error')).toEqual([]);
    expect((await adminDb().from('monthly_staff_status').select('id', { count: 'exact', head: true }).like('year_month', '2099-%')).count).toBe((rowsBefore || 0) + 4);
    expect(await runsOf(M1)).toHaveLength(1); // 只有上面那一次正式執行
  });

  test('時間檢查：未到次月 1 號（台北時間）被擋，剛好到點可以；不留任何資料', async () => {
    await seedRows(z1.id, M0, [{ code: c.normal }]);
    const early = await initRpc({ month: M1, store: z1.id, now: '2099-08-31T15:59:59Z' }); // 台北 2099-08-31 23:59:59
    expect(early.error?.message).toContain('WORKSPACE_TOO_EARLY');
    const early2 = await initRpc({ month: M1, store: z1.id, now: '2099-08-15T04:00:00Z' });
    expect(early2.error?.message).toContain('WORKSPACE_TOO_EARLY');
    const early3 = await initRpc({ month: M1, store: z1.id, dryRun: false, now: '2098-12-31T16:00:00Z' });
    expect(early3.error?.message).toContain('WORKSPACE_TOO_EARLY');
    expect(await rowsOfStore(z1.id, M1)).toHaveLength(0);
    expect(await runsOf(M1)).toHaveLength(0);
    const ok = await initRpc({ month: M1, store: z1.id, now: '2099-08-31T16:00:00Z', dryRun: true }); // 台北 2099-09-01 00:00:00
    expect(ok.error).toBeNull();
    expect(ok.data.now_taipei).toBe('2099-09-01 00:00:00');
    // 不給 p_now 就用真實時間：2099 年一定太早，現在這個月份也一定太早
    const real = await initRpc({ month: M1, store: z1.id });
    expect(real.error?.message).toContain('WORKSPACE_TOO_EARLY');
    const nowMonth = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
    expect((await initRpc({ month: nowMonth, store: z1.id, dryRun: true })).error?.message).toContain('WORKSPACE_TOO_EARLY');
    // 參數檢查
    expect((await initRpc({ month: '2099-13', store: z1.id, now: NOW_CUR })).error?.message).toContain('WORKSPACE_INVALID');
    expect((await initRpc({ month: M1, store: z1.id, now: NOW_CUR, trigger: 'bogus' })).error?.message).toContain('WORKSPACE_INVALID');
    expect((await initRpc({ month: M1, store: '00000000-0000-4000-8000-000000000000', now: NOW_CUR })).error?.message).toContain('WORKSPACE_NOT_FOUND');
    // 自動排程標記
    const cron = await initOk({ month: M1, store: z1.id, now: NOW_CUR, trigger: 'cron' });
    expect((await runsOf(M1))[0]).toMatchObject({ trigger: 'cron' });
    expect(cron.store.class).toBe('create');
  });

  // ------------------------------------------------------------------ 新開門市、搬遷門市、補漏
  test('新開門市：不從主檔建；入職、調入異動建列，其他人列入需人工', async () => {
    await seedMaster(c.nsHire, 'BI 新店入職', z3.id);
    await seedMaster(c.nsXfer, 'BI 新店調入', z3.id);
    await seedMaster(c.nsOther, 'BI 新店主檔', z3.id);
    await seedRows(z2.id, M0, [{ code: c.nsXfer }]);
    await hist(c.nsHire, z3, 'onboarding', `${M1}-06`, { new: 'active' });
    await hist(c.nsXfer, z3, 'store_transfer', `${M1}-10`, { old: z2.name, new: z3.name });
    const { store } = await initOk({ month: M1, store: z3.id, now: NOW_CUR });
    expect(store).toMatchObject({ class: 'manual', source: null, copied: 0, error: null });
    const rows = await rowsOfStore(z3.id, M1);
    expect(codesOf(rows)).toEqual([c.nsHire, c.nsXfer].sort()); // 只有異動建的列，主檔的人沒有被建
    expect(rows.find((r) => r.employee_code === c.nsHire)).toMatchObject({ monthly_status: 'new_hire', work_days: 26 });
    expect(rows.find((r) => r.employee_code === c.nsXfer)).toMatchObject({ monthly_status: 'transferred_in', work_days: 22 });
    expect((store.manual as any[]).map((x) => x.code)).toEqual([c.nsOther]);
    expect(store.final_rows).toBe(2);
    expect(await summaryOf(z3.id, M1)).toMatchObject({ total_employees: 2, store_status: 'pending' });
    // 再跑一次（已有部分列、上月沒名單）：變成補漏，需人工清單仍在，且不新增列
    const again = await initOk({ month: M1, store: z3.id, now: NOW_CUR });
    expect(again.store).toMatchObject({ class: 'fill', filled: 0 });
    expect((again.store.manual as any[]).map((x) => x.code)).toEqual([c.nsOther]);
    expect(await rowsOfStore(z3.id, M1)).toHaveLength(2);
  });

  test('只有部分草稿列、上月沒有名單的新店：補漏時仍產出需人工清單', async () => {
    await seedMaster(c.nsMan, 'BI 新店手動', z3.id);
    await seedMaster(c.nsOther, 'BI 新店主檔', z3.id);
    await seedRows(z3.id, M1, [{ code: c.nsMan, is_manually_added: true }]);
    const { store } = await initOk({ month: M1, store: z3.id, now: NOW_CUR });
    expect(store).toMatchObject({ class: 'fill', filled: 0, existing_rows: 1 });
    expect((store.manual as any[]).map((x) => x.code)).toEqual([c.nsOther]);
  });

  test('搬遷門市：用原店上月名單建立並標示來源，原店本身不受影響', async () => {
    await seedRows(z5.id, M0, [{ code: c.normal, position: '主任' }, { code: c.keep }]);
    await adminDb().from('stores').update({ source_store_id: z5.id }).eq('id', z4.id);
    try {
      const { store } = await initOk({ month: M1, store: z4.id, now: NOW_CUR });
      expect(store).toMatchObject({ class: 'create', source: 'source_store', source_store_id: z5.id, copied: 2, final_rows: 2 });
      expect(codesOf(await rowsOfStore(z4.id, M1))).toEqual([c.normal, c.keep].sort());
      expect(await rowOf(z4.id, M1, c.normal)).toMatchObject({ position: '主任', store_id: z4.id });
      expect(await rowsOfStore(z5.id, M1)).toHaveLength(0); // 原店沒被動到
    } finally {
      await adminDb().from('stores').update({ source_store_id: orig4.src }).eq('id', z4.id);
    }
  });

  test('已提早建立的店只補漏掉的人：既有列與手動加入的人原封不動，離職的人不會補回', async () => {
    await seedRows(z2.id, M0, [{ code: c.fillEdited, position: '專員' }, { code: c.fillMiss1 }, { code: c.fillMiss2, position: '副店長' }, { code: c.fillGone }]);
    await hist(c.fillGone, z2, 'onboarding', '2090-01-01', { new: 'active' });
    await hist(c.fillGone, z2, 'resignation', '2099-06-30');
    await hist(c.fillHire, z2, 'onboarding', `${M1}-09`, { new: 'active' });
    await seedRows(z2.id, M1, [
      { code: c.fillEdited, position: '主任', work_days: 15, notes: '店長手改', transport_expense_notes: '保留', monthly_transport_expense: 500 },
      { code: c.fillManual, is_manually_added: true, position: '兼職助理' },
    ]);
    await seedSummary(z2.id, M1, 'pending', 2, 1);
    const before = Object.fromEntries((await rowsOfStore(z2.id, M1)).map((r) => [r.employee_code, r]));
    const { store } = await initOk({ month: M1, store: z2.id, now: NOW_CUR });
    expect(store).toMatchObject({ class: 'fill', existing_rows: 2, copied: 2, filled: 3, final_rows: 5, error: null });
    const rows = await rowsOfStore(z2.id, M1);
    expect(codesOf(rows)).toEqual([c.fillEdited, c.fillManual, c.fillMiss1, c.fillMiss2, c.fillHire].sort());
    for (const code of [c.fillEdited, c.fillManual]) expect(rows.find((r) => r.employee_code === code)).toEqual(before[code]); // 一個欄位都沒動（含 updated_at）
    expect(rows.find((r) => r.employee_code === c.fillMiss2)).toMatchObject({ position: '副店長', status: 'draft' });
    expect(rows.find((r) => r.employee_code === c.fillHire)).toMatchObject({ monthly_status: 'new_hire', work_days: 23 });
    // 月摘要同步人數，但狀態與已確認人數不被蓋回
    expect(await summaryOf(z2.id, M1)).toMatchObject({ total_employees: 5, confirmed_count: 1, store_status: 'pending' });
    expect((store.reminders.manually_added as any[]).map((x) => x.code)).toContain(c.fillManual);
  });

  // ------------------------------------------------------------------ 提醒清單與停用門市
  test('提醒清單：待處理調店、雙店長或卡班、店長與代理店長並存、藥師職位不一致、手動加入、留停中', async () => {
    await seedRows(z1.id, M0, [
      { code: c.rem1, position: '店長' },
      { code: c.rem2, position: '專員', is_acting_manager: true },
      { code: c.rem3, position: '專員', is_dual_position: true },
      { code: c.rem4, position: '兼職藥師', employment_type: 'part_time', is_pharmacist: false },
      { code: c.rem5, position: '專員', is_manually_added: true },
      { code: c.rem6, position: '專員', monthly_status: 'leave_of_absence' },
    ]);
    await seedRows(z2.id, M1, [{ code: c.rem3 }]); // 同月在另一家門市也有列：卡班
    const tr = await adminDb().from('store_transfer_requests').insert({ employee_code: c.rem5, employee_name: 'BI 待調店', from_store_id: z1.id, to_store_id: z2.id, status: 'pending', created_by: adminUserId(), notes: '' }).select('id').single();
    expect(tr.error).toBeNull();
    const { store } = await initOk({ month: M1, store: z1.id, dryRun: true, now: NOW_CUR });
    const r = store.reminders;
    const codes = (k: string) => (r[k] as any[]).map((x) => x.code).sort();
    expect(codes('pending_transfers')).toEqual([c.rem5]);
    expect(r.pending_transfers[0]).toMatchObject({ direction: 'out' });
    expect(codes('dual_conflict')).toEqual([c.rem3]);
    expect(r.dual_conflict[0].note).toBe('同月在多家門市有列（卡班）');
    expect(codes('acting_and_manager')).toEqual([c.rem1, c.rem2].sort());
    expect(codes('pharmacist_mismatch')).toEqual([c.rem4]);
    expect(codes('manually_added')).toEqual([c.rem5]);
    expect(codes('on_leave')).toEqual([c.rem6]);
    expect(r.on_leave[0].note).toBe('上月為留停');
    expect(store.reminders && (await initRpc({ month: M1, store: z1.id, dryRun: true, now: NOW_CUR })).data.summary.reminders_total).toBeGreaterThanOrEqual(7);
  });

  test('停用門市與 0000 總部不處理；停用門市本月的離職、調出只列在報告', async () => {
    await seedMaster(c.inact, 'BI 停用店員', z5.id);
    await hist(c.inact, z5, 'resignation', `${M1}-18`);
    await hist(c.dupA, z5, 'store_transfer', `${M1}-12`, { old: z5.name, new: z1.name });
    await adminDb().from('stores').update({ is_active: false }).eq('id', z5.id);
    try {
      const r = await initRpc({ month: M1, store: z5.id, now: NOW_CUR });
      expect(r.error).toBeNull();
      expect(r.data.stores).toEqual([]); // 停用門市不建名單
      const rep = (r.data.inactive_stores as any[]).find((x) => x.store_id === z5.id);
      expect(rep.movements.map((m: any) => [m.code, m.type]).sort()).toEqual([[c.dupA, 'store_transfer'], [c.inact, 'resignation']].sort());
      expect(await rowsOfStore(z5.id, M1)).toHaveLength(0);
      const wide = await initRpc({ month: M1, dryRun: true, now: NOW_CUR });
      expect((wide.data.stores as any[]).map((s) => s.store_code)).not.toContain('ZT05');
      expect((wide.data.inactive_stores as any[]).map((s) => s.store_code)).toContain('ZT05');
      const hq = await adminDb().from('stores').select('id').eq('store_code', '0000').maybeSingle();
      if (hq.data) expect((await initRpc({ month: M1, store: hq.data.id, dryRun: true, now: NOW_CUR })).data.stores).toEqual([]);
    } finally {
      await adminDb().from('stores').update({ is_active: st.ZT05.is_active }).eq('id', z5.id);
    }
  });

  // ------------------------------------------------------------------ 全門市依異動重算
  test('全門市依異動重算：補登漏掉的異動後草稿被更新、已送審的月份只記需重新確認；預覽不寫入', async () => {
    await seedRows(z1.id, M0, [{ code: c.rcLate }, { code: c.normal }]);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    await seedRows(z2.id, M1, [{ code: c.rcLocked, status: 'submitted' }]);
    await seedSummary(z2.id, M1, 'submitted', 1, 0);
    // 按完初始化才發現漏登：離職與留停補登
    await hist(c.rcLate, z1, 'resignation', `${M1}-25`);
    await hist(c.rcLocked, z2, 'resignation', `${M1}-14`);
    const logsBefore = await logCount(z1.id, M1);
    const prev = await recomputeAllRpc({ month: M1, dryRun: true });
    expect(prev.error).toBeNull();
    expect(prev.data).toMatchObject({ mode: 'recompute', dry_run: true, run_id: null });
    const byCode = (d: any, code: string) => (d.stores as any[]).find((s) => s.store_code === code);
    expect(byCode(prev.data, 'ZT01')).toMatchObject({ class: 'recomputed', locked: false });
    expect(byCode(prev.data, 'ZT01').result.updated).toBeGreaterThanOrEqual(1);
    expect(byCode(prev.data, 'ZT02')).toMatchObject({ class: 'recomputed_locked', locked: true });
    expect(byCode(prev.data, 'ZT03')).toMatchObject({ class: 'no_roster' });
    expect(await rowOf(z1.id, M1, c.rcLate)).toMatchObject({ monthly_status: 'full_month' }); // 預覽沒動
    expect(await logCount(z1.id, M1)).toBe(logsBefore);
    expect(await runsOf(M1, 'recompute')).toHaveLength(0);
    const lockedBefore = await rowOf(z2.id, M1, c.rcLocked);
    const real = await recomputeAllRpc({ month: M1, dryRun: false });
    expect(real.error).toBeNull();
    expect(real.data.summary).toMatchObject({ errors: 0, recomputed: 2 });
    expect(real.data.run_id).toBeTruthy();
    expect(await rowOf(z1.id, M1, c.rcLate)).toMatchObject({ monthly_status: 'resigned', work_days: 25, partial_month_reason: '離職' });
    const { data: logs } = await adminDb().from('monthly_staff_adjustment_log').select('field,movement_label').eq('store_id', z1.id).eq('year_month', M1).eq('employee_code', c.rcLate);
    expect(logs).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'monthly_status', movement_label: '全門市依異動重算' })]));
    expect(await rowOf(z2.id, M1, c.rcLocked)).toEqual(lockedBefore); // 已送審的列沒被更動
    expect((await recheckRows(z2.id, M1)).length).toBeGreaterThanOrEqual(1);
    const runs = await runsOf(M1, 'recompute');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ mode: 'recompute', actor: adminUserId(), dry_run: false });
    // 只動草稿：再重算一次，草稿不再有變動（冪等）
    const l1 = await logCount(z1.id, M1);
    const second = await recomputeAllRpc({ month: M1, dryRun: false });
    expect(byCode(second.data, 'ZT01').result).toMatchObject({ updated: 0, created: 0, removed: 0, adjusted: 0 });
    expect(await logCount(z1.id, M1)).toBe(l1);
    expect((await recomputeAllRpc({ month: 'bad', dryRun: true })).error?.message).toContain('WORKSPACE_INVALID');
  });

  // ------------------------------------------------------------------ 權限
  test('兩支函式只開給 service role：匿名與已登入身分都不能直接呼叫，執行紀錄表也讀不到', async () => {
    const guard = nodeRequire('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
    const { env } = guard.assertDevEnvironment({ root: process.cwd() });
    const { createClient } = nodeRequire('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };
    const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const a = await anon.rpc('workspace_roster_init_month', { p_actor: null, p_month: M1, p_dry_run: true, p_now: NOW_CUR });
    expect(a.error?.message || '').toMatch(/permission denied|not allowed|42501/i);
    const b = await anon.rpc('workspace_roster_recompute_month_all', { p_actor: null, p_month: M1, p_dry_run: true });
    expect(b.error?.message || '').toMatch(/permission denied|not allowed|42501/i);
    await seedRows(z1.id, M0, [{ code: c.normal }]);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    const runs = await anon.from('monthly_init_runs').select('id').eq('year_month', M1);
    expect(runs.data || []).toEqual([]);
  });
});
