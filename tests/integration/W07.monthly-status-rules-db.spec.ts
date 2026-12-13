import { expect, test } from '@playwright/test';
import { adjustmentsOf, insertHistory, recompute, seedMaster, w06Code } from '../support/w06-fixtures';
import { initOk, recheckRows, rowOf, rowsOfStore, seedRows, seedSummary, ztStores, type ZtStore } from '../support/w06-bulk-init-fixtures';
import { adminDb, assignOp, dualSaveOk, dualVoidOk, endOp, purgeDual, registerW06 } from '../support/w07-dual-fixtures';

// 名單函式新規則與雙店長整合（補丁 144）資料庫整合測試：
//   復職寫成 leave_return、事件月滿月不覆蓋狀態（X3）、擔任雙店長的名單效果（新增、覆蓋、沿用、取消後留任／非留任）、
//   離職後再入職（離開區間）、已送審／已確認月份不被動到、作廢後重算（X4）、初始化沿用（雙店長連同原因、X2 跨店支援主店、X7 手動新增也不列）。
// 資料原則：員編只用 FKF7xxxx 流水 70～99（FKPT8xx 流水 70 以上）；月份只用 2099-10、2099-11、2099-12、2100-01（與其他 W06／W07 測試用的 2099-07～09 不撞）；
// 門市只用 DEV 測試門市 ZT01～ZT03。測後只清自己的員編與這四個月份的測試門市資料。

const M0 = '2099-10';
const M1 = '2099-11';
const M2 = '2099-12';
const M3 = '2100-01';
const MONTHS = [M0, M1, M2, M3];
const NOW_M1 = '2099-12-01T00:00:00+08:00'; // 2099-11 月份名單開放的第一刻（台北時間）
const NOW_M2 = '2100-01-01T00:00:00+08:00';
const k = (n: number) => w06Code('FKF', 70 + n);
const c = {
  anchor: k(0), ret: k(1), fa: k(2), fb: k(3), ra: k(4), rb: k(5), pa: w06Code('FKPT', 70),
  d1: k(6), d2: k(7), d3: k(8), d4: k(9), d5: k(10), d6: k(11), d7: k(12), d8: k(13), q: k(14), r: k(15), xs: k(16),
};
const all = () => Object.values(c);
const nm = (code: string) => `W7 ${code.slice(-4)}`;

test.describe('W07 名單函式新規則與雙店長（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let z1: ZtStore, z2: ZtStore, z3: ZtStore;
  let zs: string[];
  const s = (st: ZtStore, role: 'manager' | 'acting_manager' = 'manager') => ({ store_id: st.id, role });
  const hist = (code: string, st: ZtStore, type: string, date: string, extra: { old?: string | null; new?: string | null } = {}) =>
    insertHistory({ code, name: nm(code), store: st.id, type, date, old: extra.old ?? null, new: extra.new ?? null });
  const onboard = (code: string, st: ZtStore, date = '2090-01-01') => hist(code, st, 'onboarding', date, { new: 'active' });
  /** 讓某店某月「已初始化」：放一筆陪襯員工。 */
  const anchors = async (st: ZtStore, months: string[]) => {
    for (const m of months) await seedRows(st.id, m, [{ code: c.anchor, status: 'draft' }]);
  };
  const reset = async () => {
    await purgeDual(all(), []); // 異動歷史、主檔、需重新確認、調整紀錄、2099 名單、雙店長段與重送回條
    const db = adminDb();
    const del = async (table: string, q: any) => {
      const { error } = await q;
      if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
    };
    await del('monthly_staff_status(員編)', db.from('monthly_staff_status').delete().in('employee_code', all()));
    for (const table of ['monthly_staff_status', 'monthly_store_summary', 'monthly_staff_adjustment_log', 'monthly_staff_recheck']) {
      await del(table, db.from(table).delete().in('store_id', zs).in('year_month', MONTHS));
    }
    await del('monthly_init_runs', db.from('monthly_init_runs').delete().in('year_month', MONTHS));
  };

  test.beforeAll(async () => {
    const z = await ztStores();
    ({ ZT01: z1, ZT02: z2, ZT03: z3 } = z);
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

  // ------------------------------------------------------------------ 復職
  test('復職：寫成 leave_return（原因復職、備註 MM/DD復職、異動日期），之後月份沒有事件就改回整月；重算冪等', async () => {
    const p = c.ret;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    await hist(p, z1, 'leave_without_pay', '2099-11-05');
    await hist(p, z1, 'return_to_work', '2099-12-10');
    await seedRows(z1.id, M1, [{ code: p }]);
    await anchors(z1, [M2]);
    await seedRows(z1.id, M3, [{ code: c.anchor }, { code: p, monthly_status: 'leave_return', work_days: 22, partial_month_reason: '復職', partial_month_notes: '12/10復職' }]);
    await recompute(p, M1);
    expect(await rowOf(z1.id, M1, p)).toMatchObject({ monthly_status: 'leave_of_absence', work_days: 4, partial_month_reason: '留職停薪' });
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'leave_return', work_days: 22, partial_month_reason: '復職', partial_month_notes: '12/10復職', partial_month_event_date: '2099-12-10', is_dual_position: false });
    expect(await rowOf(z1.id, M3, p)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, partial_month_notes: null, partial_month_event_date: null, work_days: 31 });
    expect(await recompute(p, M1)).toMatchObject({ updated: 0, created: 0, removed: 0 });
  });

  // ------------------------------------------------------------------ X3
  test('X3：事件月天數滿月且狀態是整月在職（原因當註記），重算不覆蓋；不滿月照舊依事件覆蓋', async () => {
    const { fa, fb, ra, rb, pa } = c;
    for (const code of [fa, fb, ra, rb, pa]) await seedMaster(code, nm(code), z1.id, { type: code === pa ? 'part_time' : 'full_time' });
    await hist(fa, z1, 'onboarding', '2099-11-01', { new: 'active' }); // 1 號到職：整月
    await hist(fb, z1, 'onboarding', '2099-11-10', { new: 'active' }); // 10 號到職：不滿月
    await hist(pa, z1, 'onboarding', '2099-11-01', { new: 'active' }); // 兼職 1 號到職
    await onboard(ra, z1);
    await hist(ra, z1, 'resignation', '2099-11-30'); // 月底最後一天離職：整月
    await onboard(rb, z1);
    await hist(rb, z1, 'resignation', '2099-11-20');
    await seedRows(z1.id, M1, [
      { code: fa, partial_month_reason: '入職', partial_month_notes: '11/01入職（人工註記）' },
      { code: fb },
      { code: pa, employment_type: 'part_time', partial_month_reason: '入職' },
      { code: ra, partial_month_reason: '離職', partial_month_notes: '11/30最後一天' },
      { code: rb },
    ]);
    for (const code of [fa, fb, ra, rb, pa]) await recompute(code, M1);
    expect(await rowOf(z1.id, M1, fa)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: '入職', partial_month_notes: '11/01入職（人工註記）', work_days: 30 });
    expect(await rowOf(z1.id, M1, pa)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: '入職', work_days: null });
    expect(await rowOf(z1.id, M1, ra)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: '離職', partial_month_notes: '11/30最後一天', work_days: 30 });
    expect(await rowOf(z1.id, M1, fb)).toMatchObject({ monthly_status: 'new_hire', work_days: 21, partial_month_notes: '11/10到職' });
    expect(await rowOf(z1.id, M1, rb)).toMatchObject({ monthly_status: 'resigned', work_days: 20, partial_month_reason: '離職', partial_month_event_date: '2099-11-20' });
    // 滿月那幾列的狀態與原因沒有被改，也沒有留下狀態／原因的調整紀錄
    for (const code of [fa, pa, ra]) {
      const fields = (await adjustmentsOf(code)).map((x) => x.field);
      expect(fields).not.toContain('monthly_status');
      expect(fields).not.toContain('partial_month_reason');
    }
  });

  // ------------------------------------------------------------------ 擔任雙店長
  test('擔任雙店長：本店改為擔任雙店長（原因、雙職務，天數不覆蓋），另一家店自動加入（代理店長角色同時勾代理）；之後月份沿用；重算冪等', async () => {
    const p = c.d1;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    await anchors(z1, [M1, M2]);
    await anchors(z2, [M1, M2]);
    await seedRows(z1.id, M1, [{ code: p }]);
    await seedRows(z1.id, M2, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-11-10', stores: [s(z1, 'manager'), s(z2, 'acting_manager')], notes: 'W7 擔任' })]);
    expect(await rowOf(z1.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', is_dual_position: true, is_acting_manager: false, work_days: 30, partial_month_notes: '11/10擔任雙店長', partial_month_event_date: '2099-11-10' });
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', is_dual_position: true, work_days: 31 });
    expect(await rowOf(z2.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙', is_dual_position: true, is_acting_manager: true, work_days: 30, is_manually_added: false, status: 'draft', movement_hint: '請填寫本店實際時數', partial_month_notes: '11/10擔任雙店長', partial_month_event_date: '2099-11-10' });
    expect(await rowOf(z2.id, M2, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙', is_dual_position: true, is_acting_manager: true, work_days: 31 });
    // 生效月之前沒有影響（沒初始化的月份不會憑空建列）
    expect(await rowOf(z2.id, M0, p)).toBeUndefined();
    expect(await recompute(p, M1)).toMatchObject({ updated: 0, created: 0, removed: 0 });
  });

  test('取消雙店長：取消當月仍是雙店長；次月起留任店改回整月（清原因、備註、雙職務、代理），非留任店的列移出（含手動新增）', async () => {
    const p = c.d2;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    for (const st of [z1, z2]) await anchors(st, [M0, M1, M2]);
    for (const m of [M0, M1, M2]) await seedRows(z1.id, m, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-10-05', stores: [s(z1, 'acting_manager'), s(z2, 'manager')] })]);
    expect(await rowOf(z1.id, M0, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙', is_acting_manager: true, is_dual_position: true });
    expect(await rowOf(z2.id, M0, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', is_acting_manager: false, is_dual_position: true });
    // 非留任店的 12 月列是手動新增的：取消後仍要被移出（X7）
    const mark = await adminDb().from('monthly_staff_status').update({ is_manually_added: true }).eq('store_id', z2.id).eq('year_month', M2).eq('employee_code', p);
    expect(mark.error).toBeNull();
    await dualSaveOk([endOp({ code: p, name: nm(p), date: '2099-11-20', keep: z1.id })]);
    for (const m of [M0, M1]) {
      expect(await rowOf(z1.id, m, p), `留任店 ${m}`).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
      expect(await rowOf(z2.id, m, p), `非留任店 ${m}`).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    }
    expect(await rowOf(z2.id, M2, p)).toBeUndefined();
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, partial_month_notes: null, partial_month_event_date: null, is_dual_position: false, is_acting_manager: false, work_days: 31 });
    expect(await recompute(p, M0)).toMatchObject({ updated: 0, created: 0, removed: 0 });
  });

  test('取消雙店長留 A，之後 A 調出到 C：A 在調出後月份的殘留草稿列要被移出，不再因留任而一直列名單', async () => {
    const p = c.q;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    for (const st of [z1, z2, z3]) await anchors(st, [M0, M1, M2, M3]);
    for (const m of [M0, M1, M2, M3]) await seedRows(z1.id, m, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-10-05', stores: [s(z1), s(z2)] })]);
    await dualSaveOk([endOp({ code: p, name: nm(p), date: '2099-11-20', keep: z1.id })]);
    // 12 月 15 日從 A（z1）調到 C（z3）；A 的 12 月仍有 14 天、1 月起沒有上班區段
    await hist(p, z3, 'store_transfer', '2099-12-15', { old: z1.name, new: z3.name });
    await recompute(p, M0);
    expect(await rowOf(z1.id, M2, p), 'A 的調出月仍列名單').toBeDefined();
    expect(await rowOf(z1.id, M3, p), 'A 調出後月份殘留列要移出').toBeUndefined();
    expect(await rowOf(z3.id, M3, p), '新店 C 有列').toBeDefined();
  });

  test('同日改組（取消留 A、擔任 A＋C）：B 在取消次月起移出，C 從生效月加入，A 一路都是雙店長', async () => {
    const p = c.d8;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    for (const st of [z1, z2, z3]) await anchors(st, [M0, M1, M2]);
    for (const m of [M0, M1, M2]) await seedRows(z1.id, m, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-10-05', stores: [s(z1), s(z2)] })]);
    await dualSaveOk([endOp({ code: p, name: nm(p), date: '2099-11-10', keep: z1.id }), assignOp({ code: p, name: nm(p), date: '2099-11-10', stores: [s(z1), s(z3)] })]);
    for (const m of [M0, M1, M2]) expect(await rowOf(z1.id, m, p), `A ${m}`).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    expect(await rowOf(z2.id, M0, p)).toMatchObject({ monthly_status: 'dual_store_manager' });
    expect(await rowOf(z2.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager' }); // 取消當月仍算
    expect(await rowOf(z2.id, M2, p)).toBeUndefined();
    expect(await rowOf(z3.id, M0, p)).toBeUndefined();
    expect(await rowOf(z3.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', is_dual_position: true });
    expect(await rowOf(z3.id, M2, p)).toMatchObject({ monthly_status: 'dual_store_manager' });
  });

  // ------------------------------------------------------------------ 離職後再入職
  test('離職後再入職：離職期間（該月 1 號起）不套用雙店長，月中離職的月份仍算；再入職後的月份雙店長恢復', async () => {
    const p = c.d4;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    for (const st of [z1, z2]) await anchors(st, [M0, M1, M2, M3]);
    for (const m of [M0, M1, M2]) await seedRows(z1.id, m, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-10-05', stores: [s(z1), s(z2)] })]);
    // 直接補離職與再入職歷史（正式流程在雙店長期間會被擋，這裡測的是名單函式的容錯）
    await hist(p, z1, 'resignation', '2099-11-15');
    await hist(p, z1, 'onboarding', '2099-12-10', { new: 'active' });
    await recompute(p, M0);
    expect(await rowOf(z2.id, M0, p)).toMatchObject({ monthly_status: 'dual_store_manager' });
    expect(await rowOf(z1.id, M1, p)).toMatchObject({ monthly_status: 'resigned', work_days: 15, partial_month_reason: '離職' }); // 離職事件優先
    expect(await rowOf(z2.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager' }); // 11/15 才離職，11 月 1 號仍在職
    expect(await rowOf(z2.id, M2, p)).toBeUndefined(); // 12/01 落在 11/15～12/09 離職期間
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'new_hire', work_days: 22, partial_month_notes: '12/10到職', is_dual_position: false });
    expect(await rowOf(z1.id, M3, p)).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    expect(await rowOf(z2.id, M3, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙' });
  });

  // ------------------------------------------------------------------ 已確認月份、作廢
  test('已確認月份不被動到：只記需重新確認；草稿月份照常加入', async () => {
    const p = c.d3;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    await seedRows(z1.id, M1, [{ code: c.anchor, status: 'confirmed' }, { code: p, status: 'confirmed' }]);
    await seedSummary(z1.id, M1, 'confirmed', 2, 2);
    await seedRows(z2.id, M1, [{ code: c.anchor, status: 'confirmed' }]);
    await seedSummary(z2.id, M1, 'confirmed', 1, 1);
    await anchors(z1, [M2]);
    await anchors(z2, [M2]);
    await seedRows(z1.id, M2, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-11-10', stores: [s(z1), s(z2)] })]);
    // 已確認的 11 月：本店原有列不變、另一家店沒有憑空加列
    expect(await rowOf(z1.id, M1, p)).toMatchObject({ status: 'confirmed', monthly_status: 'full_month', is_dual_position: false, partial_month_reason: null });
    expect(await rowOf(z2.id, M1, p)).toBeUndefined();
    const rc1 = await recheckRows(z1.id, M1);
    expect(rc1.filter((x) => x.employee_code === p).map((x) => x.field)).toEqual(expect.arrayContaining(['monthly_status', 'partial_month_reason', 'is_dual_position']));
    const rc2 = await recheckRows(z2.id, M1);
    expect(rc2.find((x) => x.employee_code === p)).toMatchObject({ field: 'roster_row', new_value: '應列入名冊' });
    // 草稿的 12 月照常
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    expect(await rowOf(z2.id, M2, p)).toMatchObject({ monthly_status: 'dual_store_manager', status: 'draft' });
  });

  test('作廢擔任：草稿列還原（本店改回整月、另一家店的列移出）；已確認的列不動只記需重新確認', async () => {
    const p = c.d5;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    for (const st of [z1, z2]) await anchors(st, [M1, M2]);
    for (const m of [M1, M2]) await seedRows(z1.id, m, [{ code: p }]);
    const out = await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-11-10', stores: [s(z1), s(z2, 'acting_manager')] })]);
    expect(await rowOf(z2.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager', is_acting_manager: true });
    const lock = await adminDb().from('monthly_staff_status').update({ status: 'confirmed' }).eq('store_id', z2.id).eq('year_month', M2).eq('employee_code', p);
    expect(lock.error).toBeNull();
    const voided = await dualVoidOk(out.ops[0].history_ids[0], 'W7 登記錯誤');
    expect(voided).toMatchObject({ action: 'assign', employee_code: p });
    for (const m of [M1, M2]) {
      expect(await rowOf(z1.id, m, p), `本店 ${m}`).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, partial_month_notes: null, is_dual_position: false });
    }
    expect(await rowOf(z2.id, M1, p)).toBeUndefined();
    expect(await rowOf(z2.id, M2, p)).toMatchObject({ status: 'confirmed', monthly_status: 'dual_store_manager' }); // 已確認不動
    expect((await recheckRows(z2.id, M2)).find((x) => x.employee_code === p)).toMatchObject({ field: 'roster_row', new_value: '應移出名冊' });
  });

  test('作廢取消：回到進行中，非留任店重新加入、留任店恢復雙店長', async () => {
    const p = c.d6;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    for (const st of [z1, z2]) await anchors(st, [M0, M1, M2]);
    for (const m of [M0, M1, M2]) await seedRows(z1.id, m, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-10-05', stores: [s(z1), s(z2)] })]);
    const ended = await dualSaveOk([endOp({ code: p, name: nm(p), date: '2099-11-20', keep: z1.id })]);
    expect(await rowOf(z2.id, M2, p)).toBeUndefined();
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'full_month', is_dual_position: false });
    const voided = await dualVoidOk(ended.ops[0].history_ids[0], 'W7 取消錯誤');
    expect(voided).toMatchObject({ action: 'end', employee_code: p });
    expect(await rowOf(z2.id, M2, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙' });
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
  });

  // ------------------------------------------------------------------ 初始化沿用
  test('初始化：雙店長連同原因沿用；取消後留任店改回整月、非留任店不複製（即使手動新增）', async () => {
    const p = c.d7;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    for (const st of [z1, z2]) await anchors(st, [M0]);
    await seedRows(z1.id, M0, [{ code: p }]);
    await dualSaveOk([assignOp({ code: p, name: nm(p), date: '2099-10-05', stores: [s(z1, 'acting_manager'), s(z2, 'manager')] })]);
    const a = await initOk({ month: M1, store: z2.id, now: NOW_M1 });
    const b = await initOk({ month: M1, store: z1.id, now: NOW_M1 });
    expect(a.store).toMatchObject({ class: 'create', error: null });
    expect(b.store).toMatchObject({ class: 'create', error: null });
    expect(await rowOf(z1.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙', is_dual_position: true, is_acting_manager: true, work_days: 30, partial_month_notes: null });
    expect(await rowOf(z2.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', is_dual_position: true, is_acting_manager: false, work_days: 30 });
    expect(b.store.reminders.dual_conflict).toEqual(expect.arrayContaining([expect.objectContaining({ code: p, note: '擔任雙店長' })]));
    // 取消（留 z1），11 月列是手動新增的非留任店
    await dualSaveOk([endOp({ code: p, name: nm(p), date: '2099-11-20', keep: z1.id })]);
    const mark = await adminDb().from('monthly_staff_status').update({ is_manually_added: true }).eq('store_id', z2.id).eq('year_month', M1).eq('employee_code', p);
    expect(mark.error).toBeNull();
    await initOk({ month: M2, store: z2.id, now: NOW_M2 });
    await initOk({ month: M2, store: z1.id, now: NOW_M2 });
    expect(await rowOf(z2.id, M2, p)).toBeUndefined();
    expect(await rowOf(z1.id, M2, p)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, is_dual_position: false, is_acting_manager: false, work_days: 31, partial_month_notes: null });
    expect(await rowOf(z1.id, M1, p)).toMatchObject({ monthly_status: 'dual_store_manager' }); // 取消當月仍是雙店長
    expect((await rowsOfStore(z1.id, M2)).map((x) => x.employee_code).sort()).toEqual([c.anchor, p].sort());
  });

  test('X2 初始化沿用跨店支援：次月只在主店（天數較多）建整月列；天數相同兩店都留並提醒總部確認', async () => {
    const { q, r } = c;
    for (const code of [q, r]) {
      await seedMaster(code, nm(code), z1.id);
      await onboard(code, z1);
    }
    await seedRows(z1.id, M0, [{ code: c.anchor }, { code: q, monthly_status: 'cross_store_support', work_days: 20, partial_month_reason: '跨店支援' }, { code: r, monthly_status: 'cross_store_support', work_days: 15, partial_month_reason: '跨店支援' }]);
    await seedRows(z2.id, M0, [{ code: c.anchor }, { code: q, monthly_status: 'cross_store_support', work_days: 11, partial_month_reason: '跨店支援', is_manually_added: true }, { code: r, monthly_status: 'cross_store_support', work_days: 15, partial_month_reason: '跨店支援', is_manually_added: true }]);
    await initOk({ month: M1, store: z2.id, now: NOW_M1 });
    const { store } = await initOk({ month: M1, store: z1.id, now: NOW_M1 });
    expect(await rowOf(z1.id, M1, q)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, partial_month_notes: null, work_days: 30 }); // 主店
    expect(await rowOf(z2.id, M1, q)).toBeUndefined(); // 支援店不列
    for (const st of [z1, z2]) expect(await rowOf(st.id, M1, r), `同天數 ${st.code}`).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, work_days: 30 });
    expect(store.reminders.dual_conflict).toEqual(expect.arrayContaining([expect.objectContaining({ code: r, note: expect.stringContaining('跨店支援') })]));
  });

  // ------------------------------------------------------------------ 非整月原因「跨店支援」（2026-12-13 C1～C3）
  test('原因跨店支援：依異動重算不會清掉；手動新增（資料庫函式）不要求異動日期、也不自動補說明開頭 MM/DD；其他原因仍必填異動日期', async () => {
    const p = c.xs;
    await seedMaster(p, nm(p), z1.id);
    await onboard(p, z1);
    await seedRows(z1.id, M0, [{ code: c.anchor }, { code: p, monthly_status: 'cross_store_support', work_days: 12, partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT02 18 天', is_manually_added: true }]);
    await recompute(p, M0);
    expect(await rowOf(z1.id, M0, p)).toMatchObject({ monthly_status: 'cross_store_support', partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT02 18 天', partial_month_event_date: null, work_days: 12, calculated_block: 3 });

    const add = (code: string, employee: Record<string, unknown>) =>
      adminDb().rpc('workspace_add_monthly_employee', {
        p_store: z2.id, p_month: M0, p_id: crypto.randomUUID(),
        p_employee: { employee_name: nm(code), employee_code: code, position: '專員', employment_type: 'full_time', is_pharmacist: false, work_days: 12, work_hours: 0, ...employee },
      });
    const ok = await add(p, { monthly_status: 'cross_store_support', partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT01 12 天', notes: '主店 ZT01' });
    expect(ok.error?.message ?? null).toBeNull();
    expect(await rowOf(z2.id, M0, p)).toMatchObject({ monthly_status: 'cross_store_support', partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT01 12 天', notes: '主店 ZT01', partial_month_event_date: null, is_manually_added: true, calculated_block: 3 });
    // 帶了異動日期也不存（跨店支援沒有異動日期）
    const q = c.q;
    const withDate = await add(q, { monthly_status: 'cross_store_support', partial_month_reason: '跨店支援', partial_month_event_date: '2099-10-05' });
    expect(withDate.error?.message ?? null).toBeNull();
    expect(await rowOf(z2.id, M0, q)).toMatchObject({ partial_month_reason: '跨店支援', partial_month_event_date: null });
    // 其他原因照舊：沒填異動日期被拒；不在白名單的原因被拒
    const r = c.r;
    expect((await add(r, { monthly_status: 'new_hire', partial_month_reason: '入職' })).error?.message).toContain('event date required');
    expect((await add(r, { monthly_status: 'cross_store_support', partial_month_reason: '跨店支援嗎' })).error?.message).toContain('invalid reason');
    expect(await rowOf(z2.id, M0, r)).toBeUndefined();
  });
});
