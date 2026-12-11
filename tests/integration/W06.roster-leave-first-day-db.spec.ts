import { expect, test } from '@playwright/test';
import { BI, NOW_CUR, NOW_NEXT, bc, initOk, insertHistory, purgeBulk, rowOf, rowsOfStore, seedMaster, seedRows, ztStores, type ZtStore } from '../support/w06-bulk-init-fixtures';
import { recompute } from '../support/w06-fixtures';

// 留停規則（使用者 2026-12-11 定案）：留停且未復職的人不列在月結名單上；
// 留停起始月當月有上班日才列（天數＝留停日前一天的日數，例 5 號留停＝4 天）、1 號留停當月不列；之後月份不列；復職月由復職異動建列；同月留停又復職照現行規則。
// 資料只用測試員編 FKF7xxxx（流水 51 起）、保留月份 2099-07／08／09、測試門市 ZT01，測後清除。

const { prev: M0, cur: M1, next: M2 } = BI;
const c = { a1: bc(51), a5: bc(52), ret: bc(53), same: bc(54), keep: bc(55), resid: bc(56), s1: bc(57), s2: bc(58), s3: bc(59), s4: bc(60) };
const all = () => Object.values(c);

test.describe('W06 留停日與名單（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let z1: ZtStore;
  const reset = () => purgeBulk(all(), [z1.id]);
  const hist = (code: string, type: string, date: string) => insertHistory({ code, name: `LV ${code.slice(-4)}`, store: z1.id, type, date });

  test.beforeAll(async () => {
    z1 = (await ztStores()).ZT01;
    await reset();
  });
  test.afterAll(async () => {
    await reset().catch(() => undefined);
  });
  test.beforeEach(async () => {
    await reset();
  });

  test('1 號留停：該月不列；5 號留停：該月列留停 4 天；下個月都不列', async () => {
    await seedRows(z1.id, M0, [{ code: c.a1 }, { code: c.a5 }, { code: c.keep }]);
    await hist(c.a1, 'leave_without_pay', `${M1}-01`);
    await hist(c.a5, 'leave_without_pay', `${M1}-05`);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(await rowOf(z1.id, M1, c.a1)).toBeUndefined();
    expect(await rowOf(z1.id, M1, c.a5)).toMatchObject({ monthly_status: 'leave_of_absence', work_days: 4, partial_month_reason: '留職停薪' });
    expect(await rowOf(z1.id, M1, c.keep)).toMatchObject({ monthly_status: 'full_month', work_days: 31 });
    await initOk({ month: M2, store: z1.id, now: NOW_NEXT });
    expect(await rowOf(z1.id, M2, c.a1)).toBeUndefined();
    expect(await rowOf(z1.id, M2, c.a5)).toBeUndefined();
    expect(await rowOf(z1.id, M2, c.keep)).toBeTruthy();
  });

  test('全門市初始化：上月在職、本月 1 號留停 → 不列（含已被提早建立的殘列會被移出）', async () => {
    await seedRows(z1.id, M0, [{ code: c.a1 }, { code: c.keep }]);
    await hist(c.a1, 'leave_without_pay', `${M1}-01`);
    const r = await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(r.store).toMatchObject({ class: 'create', error: null });
    expect((await rowsOfStore(z1.id, M1)).map((x) => x.employee_code)).toEqual([c.keep]);
  });

  test('依異動重算：1 號留停不列並移除殘列；5 號留停列 4 天；1 號留停之後的月份不列', async () => {
    await seedMaster(c.resid, 'LV 殘列', z1.id);
    await seedMaster(c.a5, 'LV 五號', z1.id);
    await seedRows(z1.id, M0, [{ code: c.resid }, { code: c.a5 }]);
    await seedRows(z1.id, M1, [{ code: c.resid }, { code: c.a5 }]);
    await seedRows(z1.id, M2, [{ code: c.resid }, { code: c.a5 }]);
    await hist(c.resid, 'leave_without_pay', `${M1}-01`);
    await hist(c.a5, 'leave_without_pay', `${M1}-05`);
    await recompute(c.resid, M0, { store: z1.id });
    await recompute(c.a5, M0, { store: z1.id });
    expect(await rowOf(z1.id, M0, c.resid)).toBeTruthy();
    expect(await rowOf(z1.id, M1, c.resid)).toBeUndefined();
    expect(await rowOf(z1.id, M2, c.resid)).toBeUndefined();
    expect(await rowOf(z1.id, M1, c.a5)).toMatchObject({ monthly_status: 'leave_of_absence', work_days: 4 });
    expect(await rowOf(z1.id, M2, c.a5)).toBeUndefined();
  });

  test('復職月由復職異動建列；同月留停又復職：留停前 4 天加復職後的天數', async () => {
    await seedRows(z1.id, M0, [{ code: c.ret }, { code: c.same }]);
    await hist(c.ret, 'leave_without_pay', `${M1}-01`);
    await hist(c.ret, 'return_to_work', `${M2}-12`);
    await hist(c.same, 'leave_without_pay', `${M1}-05`);
    await hist(c.same, 'return_to_work', `${M1}-20`);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(await rowOf(z1.id, M1, c.ret)).toBeUndefined();
    expect(await rowOf(z1.id, M1, c.same)).toMatchObject({ work_days: 16 }); // 4 + 12，與現行規則一致
    const n = await initOk({ month: M2, store: z1.id, now: NOW_NEXT });
    expect(n.store.error).toBeNull();
    expect(await rowOf(z1.id, M2, c.ret)).toMatchObject({ monthly_status: 'leave_return', work_days: 19, partial_month_reason: '復職' }); // 30 - 11
  });

  test('初始化與依異動重算結果一致', async () => {
    const codes = [c.s1, c.s2, c.s3, c.s4];
    for (const code of codes) await seedMaster(code, `LV ${code.slice(-4)}`, z1.id);
    await seedRows(z1.id, M0, codes.map((code) => ({ code })));
    await hist(c.s1, 'leave_without_pay', `${M1}-01`);
    await hist(c.s2, 'leave_without_pay', `${M1}-05`);
    await hist(c.s3, 'leave_without_pay', `${M1}-05`);
    await hist(c.s3, 'return_to_work', `${M1}-20`);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    const snap = async () => (await rowsOfStore(z1.id, M1)).filter((r) => codes.includes(r.employee_code)).map((r) => [r.employee_code, r.monthly_status, r.work_days]);
    const before = await snap();
    for (const code of codes) await recompute(code, M1, { store: z1.id });
    expect(await snap()).toEqual(before);
    expect(before.map((x) => x[0])).toEqual([c.s2, c.s3, c.s4].sort());
  });
});
