import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  SQL_DIR,
  W22_CODE_RANGE,
  addDays,
  addMonths,
  adminDb,
  adminUserId,
  candidates,
  cutoffInfo,
  storesMissingMonth,
  historyOf,
  insertMovement,
  insertSeedRow,
  masterOf,
  monthEnd,
  movementDelete,
  movementUpdate,
  promotionSave,
  purgeReceipts,
  purgeW22,
  queryRows,
  registerW22,
  runSqlText,
  seedInitializedMonth,
  seedMaster,
  syncAll,
  syncMaster,
  taipeiMonth,
  w22Code,
  w22Stores,
} from '../support/w22-fixtures';

// W22 整合層（補丁 168：升職更新主檔的時點改為最後初始化月份月底；使用者決定 U2：所有營業門市都建了才算）。
// DEV 已套用 supabase/workspace-dev/20261218110000_master_position_cutoff.sql。
// 基準日 D 是全域狀態（DEV 的名單月份），所以日期都以「目前的 D」為基準算（D 當天、D 後一天），不寫死；
// 需要讓 D 前進時用 seedInitializedMonth（佔位名單，測後清除）。員編只用 FK3xxx／FKF3xxxx／FKPT3xx，門市只用 ZT01／ZT02，初始化測試用保留年份 2099。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

const c = {
  onD: w22Code('FK', 1),
  afterD: w22Code('FK', 2),
  adv: w22Code('FK', 3),
  part: w22Code('FK', 4),
  cross: w22Code('FK', 5),
  del: w22Code('FK', 6),
  delFut: w22Code('FK', 7),
  acting: w22Code('FK', 8),
  actOld: w22Code('FK', 9),
  actFix: w22Code('FKF', 1),
  manual: w22Code('FKF', 2),
  ptime: w22Code('FKPT', 1),
  due: w22Code('FKF', 3),
  init: w22Code('FKF', 4),
  nofut: w22Code('FKF', 5),
  stage: w22Code('FKF', 6),
  inact: w22Code('FKF', 7),
  flag: w22Code('FKF', 8),
  exempt: w22Code('FKF', 9),
};
const all = () => [...Object.values(c), w22Code('FKF', 11), w22Code('FKF', 12), w22Code('FKF', 13), w22Code('FKF', 14), w22Code('FKF', 15)];
let zt: Record<string, string> = {};
let M0: string;
let D: string; // 目前基準日
let started = '';
const AFTER = () => addDays(D, 1);
const BEFORE = () => addDays(D, -20);

test.beforeAll(async () => {
  for (const code of all()) expect(code).toMatch(W22_CODE_RANGE);
  zt = await w22Stores();
  await purgeW22(all(), [zt.ZT01, zt.ZT02]);
  started = new Date().toISOString();
  const info = await cutoffInfo();
  if (!info.month || !info.cutoff) {
    const h = await seedInitializedMonth();
    await h.cleanup();
    throw new Error('DEV 沒有任何名單月份，W22 測試無法決定基準日（請先確認 DEV 名單資料）');
  }
  M0 = info.month;
  D = info.cutoff;
});
test.afterAll(async () => {
  await registerW22(all()).catch(() => undefined);
  await purgeW22(all(), [zt.ZT01, zt.ZT02]).catch(() => undefined);
  await purgeReceipts(started, [zt.ZT01, zt.ZT02]).catch(() => undefined);
});

test('函式：M 與基準日 D 對得上（D＝M 月底）；基準日不晚於台北本月', async () => {
  const info = await cutoffInfo();
  expect(info.month).toBe(M0);
  expect(info.cutoff).toBe(monthEnd(M0));
  expect(M0 <= taipeiMonth()).toBe(true);
  // 重複觸發器已刪除：每筆異動只觸發一次
  const trg = queryRows(`SELECT tgname FROM pg_trigger WHERE tgrelid='public.employee_movement_history'::regclass AND NOT tgisinternal AND tgfoid='public.auto_handle_employee_movement'::regproc`);
  expect(trg.map((r) => r.tgname)).toEqual(['trg_auto_handle_employee_movement']);
  // 新函式只有 service_role 可執行
  for (const fn of ['workspace_last_initialized_month()', 'workspace_master_position_cutoff()', 'workspace_employee_master_position_sync(text)', 'workspace_employee_master_position_candidates()', 'workspace_employee_master_position_sync_all()']) {
    const [r] = queryRows(`SELECT has_function_privilege('anon','public.${fn}','EXECUTE') AS a, has_function_privilege('authenticated','public.${fn}','EXECUTE') AS u, has_function_privilege('service_role','public.${fn}','EXECUTE') AS s`);
    expect(r, fn).toEqual({ a: false, u: false, s: true });
  }
});

test('D 邊界：D 當天生效的升職寫進主檔；D 後一天生效的不寫（主檔維持舊職位、升職日不變）', async () => {
  await seedMaster(c.onD, 'W22 D當天', zt.ZT01, { position: '專員' });
  await seedMaster(c.afterD, 'W22 D後一天', zt.ZT01, { position: '專員' });
  const a = await promotionSave(zt.ZT01, [{ employee_code: c.onD, employee_name: 'W22 D當天', position: '組長', effective_date: D }]);
  expect(a.error?.message).toBeUndefined();
  const b = await promotionSave(zt.ZT01, [{ employee_code: c.afterD, employee_name: 'W22 D後一天', position: '組長', effective_date: AFTER() }]);
  expect(b.error?.message).toBeUndefined();
  const on = (await masterOf(c.onD))[0];
  expect(on).toMatchObject({ position: '組長', current_position: '組長', last_promotion_date: D });
  const after = (await masterOf(c.afterD))[0];
  expect(after).toMatchObject({ position: '專員', current_position: '專員', last_promotion_date: null });
  // 異動歷史照常寫入
  expect((await historyOf(c.afterD)).map((x) => [x.movement_type, x.movement_date, x.new_value])).toEqual([['promotion', AFTER(), '組長']]);
});

test('D 前進：該月份所有營業門市都有名單後，D 後一天的升職才寫進主檔；D 退回時（佔位名單清除）同步會把主檔退回舊職位', async () => {
  test.skip(addMonths(M0, 1) > taipeiMonth(), `DEV 的 M（${M0}）已經是台北本月，無法再前進`);
  await seedMaster(c.adv, 'W22 前進', zt.ZT01, { position: '專員' });
  const r = await promotionSave(zt.ZT01, [{ employee_code: c.adv, employee_name: 'W22 前進', position: '主任', effective_date: AFTER() }]);
  expect(r.error?.message).toBeUndefined();
  expect((await masterOf(c.adv))[0].current_position).toBe('專員');
  const h = await seedInitializedMonth({ month: addMonths(M0, 1) });
  try {
    expect((await cutoffInfo()).month).toBe(addMonths(M0, 1));
    expect((await cutoffInfo()).cutoff).toBe(monthEnd(addMonths(M0, 1)));
    // 初始化後同步（等同初始化 API 與每日排程做的事）
    const n = await syncAll();
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await masterOf(c.adv))[0]).toMatchObject({ current_position: '主任', position: '主任', last_promotion_date: AFTER() });
    expect(await syncAll()).toBe(0); // 冪等
  } finally {
    await h.cleanup();
  }
  expect((await cutoffInfo()).month).toBe(M0);
  // D 退回後，主檔職位正是 D 之後最早一筆升職的新職位 → 退回該筆的原職位，升職日清空
  expect(await syncMaster(c.adv)).toBe(true);
  expect((await masterOf(c.adv))[0]).toMatchObject({ current_position: '專員', position: '專員', last_promotion_date: null });
  expect(await syncMaster(c.adv)).toBe(false);
});

test('U2：只有部分門市建了新月份，M 不前進、主檔不改；全部門市建好後才前進', async () => {
  const next = addMonths(M0, 1);
  test.skip(next > taipeiMonth(), `DEV 的 M（${M0}）已經是台北本月`);
  // 只挑主檔還有在職員工的門市當「沒建名單」的那家（主檔已沒有在職員工的門市不納入要求，見下一個測試）
  const expectedAll = await storesMissingMonth(next);
  const staffed = await adminDb().from('store_employees').select('store_id').eq('is_active', true).in('store_id', expectedAll.map((x) => x.id)).limit(5000);
  const staffedIds = new Set((staffed.data || []).map((r: any) => String(r.store_id)));
  const expected = expectedAll.filter((x) => staffedIds.has(x.id));
  test.skip(expected.length < 1, `${next} 還缺名單且有在職員工的營業門市只有 ${expected.length} 家，無法做部分門市案例`);
  await seedMaster(c.stage, 'W22 分階段', zt.ZT01, { position: '專員' });
  expect((await promotionSave(zt.ZT01, [{ employee_code: c.stage, employee_name: 'W22 分階段', position: '店長', effective_date: AFTER() }])).error?.message).toBeUndefined();
  const missing = expected[0].store_code;
  const h = await seedInitializedMonth({ month: next, exceptStoreCodes: [missing] });
  try {
    expect(h.skippedStores).toHaveLength(1);
    // 部分門市先建：M 仍是 M0，基準日不變
    expect((await cutoffInfo()).month).toBe(M0);
    expect((await cutoffInfo()).cutoff).toBe(D);
    await syncAll();
    expect((await masterOf(c.stage))[0]).toMatchObject({ current_position: '專員', last_promotion_date: null });
    // 補齊最後一家：M 前進，主檔更新
    await h.fill([missing]);
    expect((await cutoffInfo()).month).toBe(next);
    expect(await syncAll()).toBeGreaterThanOrEqual(1);
    expect((await masterOf(c.stage))[0]).toMatchObject({ current_position: '店長', last_promotion_date: AFTER() });
  } finally {
    await h.cleanup();
  }
  expect((await cutoffInfo()).month).toBe(M0);
  await syncMaster(c.stage);
});

test('跨 D 改日期：D 以前改成 D 之後 → 退回舊職位；D 之後改回 D 以前 → 前進；刪除升職', async () => {
  await seedMaster(c.cross, 'W22 跨D', zt.ZT01, { position: '專員' });
  const r = await promotionSave(zt.ZT01, [{ employee_code: c.cross, employee_name: 'W22 跨D', position: '主任', effective_date: BEFORE() }]);
  expect(r.error?.message).toBeUndefined();
  expect((await masterOf(c.cross))[0]).toMatchObject({ current_position: '主任', last_promotion_date: BEFORE() });
  const mv = (await historyOf(c.cross)).find((x) => x.movement_type === 'promotion')!;
  const later = await movementUpdate(mv.id, { movement_date: addDays(D, 5) });
  expect(later.error?.message).toBeUndefined();
  expect((await masterOf(c.cross))[0]).toMatchObject({ current_position: '專員', last_promotion_date: null });
  const back = await movementUpdate(mv.id, { movement_date: BEFORE() });
  expect(back.error?.message).toBeUndefined();
  expect((await masterOf(c.cross))[0]).toMatchObject({ current_position: '主任', last_promotion_date: BEFORE() });
  // 刪除已生效（≤D）的升職：退回原職位
  const del = await movementDelete(mv.id);
  expect(del.error?.message).toBeUndefined();
  expect((await masterOf(c.cross))[0]).toMatchObject({ current_position: '專員', last_promotion_date: null });
});

test('刪除升職：D 之後才生效的升職刪除不影響主檔（本來就沒寫入）；≤D 的升職刪除後主檔退回原職位', async () => {
  await seedMaster(c.delFut, 'W22 刪未生效', zt.ZT01, { position: '專員' });
  expect((await promotionSave(zt.ZT01, [{ employee_code: c.delFut, employee_name: 'W22 刪未生效', position: '店長', effective_date: AFTER() }])).error?.message).toBeUndefined();
  expect((await masterOf(c.delFut))[0].current_position).toBe('專員');
  const mv = (await historyOf(c.delFut)).find((x) => x.movement_type === 'promotion')!;
  expect((await movementDelete(mv.id)).error?.message).toBeUndefined();
  expect((await masterOf(c.delFut))[0]).toMatchObject({ current_position: '專員', last_promotion_date: null });

  await seedMaster(c.del, 'W22 刪已生效', zt.ZT01, { position: '專員' });
  expect((await promotionSave(zt.ZT01, [{ employee_code: c.del, employee_name: 'W22 刪已生效', position: '副店長', effective_date: BEFORE() }])).error?.message).toBeUndefined();
  expect((await masterOf(c.del))[0].current_position).toBe('副店長');
  const mv2 = (await historyOf(c.del)).find((x) => x.movement_type === 'promotion')!;
  expect((await movementDelete(mv2.id)).error?.message).toBeUndefined();
  expect((await masterOf(c.del))[0]).toMatchObject({ current_position: '專員', last_promotion_date: null });
});

test('代理店長：代理異動不改主檔職位；舊寫法「升職→代理店長」也不寫進主檔；有升職紀錄的人若主檔被寫成代理店長，同步會改回有效職位', async () => {
  await seedMaster(c.acting, 'W22 代理', zt.ZT01, { position: '副店長' });
  await insertMovement({ code: c.acting, name: 'W22 代理', store: zt.ZT01, type: 'acting_manager', date: BEFORE(), new: '代理店長' });
  expect((await masterOf(c.acting))[0]).toMatchObject({ current_position: '副店長', position: '副店長' });
  await seedMaster(c.actOld, 'W22 舊代理', zt.ZT01, { position: '新人' });
  await insertMovement({ code: c.actOld, name: 'W22 舊代理', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '新人', new: '代理店長' });
  expect((await masterOf(c.actOld))[0]).toMatchObject({ current_position: '新人', position: '新人', last_promotion_date: null });
  expect(await syncMaster(c.actOld)).toBe(false);
  // 主檔被寫成代理店長、但有 ≤D 的升職紀錄：列為候選，同步後改回
  await seedMaster(c.actFix, 'W22 代理修正', zt.ZT01, { position: '代理店長' });
  await insertMovement({ code: c.actFix, name: 'W22 代理修正', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '主任', new: '副店長' });
  // 舊觸發器路徑已經同步過一次；再人工寫回代理店長，模擬資料庫既有髒資料
  await adminDb().from('store_employees').update({ position: '代理店長', current_position: '代理店長' }).eq('employee_code', c.actFix);
  expect(await candidates()).toContain(c.actFix);
  expect(await syncAll()).toBeGreaterThanOrEqual(1);
  expect((await masterOf(c.actFix))[0]).toMatchObject({ current_position: '副店長', position: '副店長', last_promotion_date: BEFORE() });
  expect(await candidates()).not.toContain(c.actFix);
});

test('sync_all 只處理候選：人工在員工管理改過職位、升職日一致的人不會被碰；兼職列不被覆蓋', async () => {
  await seedMaster(c.manual, 'W22 人工改', zt.ZT01, { position: '專員' });
  expect((await promotionSave(zt.ZT01, [{ employee_code: c.manual, employee_name: 'W22 人工改', position: '組長', effective_date: BEFORE() }])).error?.message).toBeUndefined();
  // 員工管理手動改職位（不動 last_promotion_date）
  await adminDb().from('store_employees').update({ position: '主任', current_position: '主任' }).eq('employee_code', c.manual);
  expect(await candidates()).not.toContain(c.manual);
  await syncAll();
  expect((await masterOf(c.manual))[0]).toMatchObject({ current_position: '主任', last_promotion_date: BEFORE() });

  await seedMaster(c.ptime, 'W22 兼職', zt.ZT01, { position: '兼職助理', type: 'part_time' });
  await insertMovement({ code: c.ptime, name: 'W22 兼職', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '兼職助理', new: '組長' });
  expect(await syncMaster(c.ptime)).toBe(false);
  expect(await candidates()).not.toContain(c.ptime);
  expect((await masterOf(c.ptime))[0]).toMatchObject({ current_position: '兼職助理', position: '兼職助理', employment_type: 'part_time' });
});

test('D 之後升職，退回分支：舊職位為空或「代理店長」不動；主檔職位不是該筆新職位也不動', async () => {
  await seedMaster(c.nofut, 'W22 退回邊界', zt.ZT01, { position: '店長' });
  // old_value 為空：無法推算原職位，不動
  await insertMovement({ code: c.nofut, name: 'W22 退回邊界', store: zt.ZT01, type: 'promotion', date: AFTER(), old: null, new: '店長' });
  expect(await syncMaster(c.nofut)).toBe(false);
  expect((await masterOf(c.nofut))[0].current_position).toBe('店長');
  await adminDb().from('employee_movement_history').update({ old_value: '代理店長' }).eq('employee_code', c.nofut);
  expect(await syncMaster(c.nofut)).toBe(false);
  await adminDb().from('employee_movement_history').update({ old_value: '主任' }).eq('employee_code', c.nofut);
  await adminDb().from('store_employees').update({ position: '專員', current_position: '專員' }).eq('employee_code', c.nofut);
  expect(await syncMaster(c.nofut)).toBe(false); // 主檔職位（專員）不是那筆升職的新職位（店長），不退回
  expect((await masterOf(c.nofut))[0].current_position).toBe('專員');
});

test('新人階段保留（使用者決定）：(a) 退回到新人時保留原階段', async () => {
  const code = w22Code('FKF', 13);
  // 主檔已被舊版寫成「專員」（升職日在 D 之後），階段仍是一階新人
  await seedMaster(code, 'W22 退回保留階段', zt.ZT01, { position: '專員', newbie: '一階新人' });
  await insertMovement({ code, name: 'W22 退回保留階段', store: zt.ZT01, type: 'promotion', date: AFTER(), old: '新人', new: '專員' });
  await syncMaster(code);
  expect((await masterOf(code))[0]).toMatchObject({ position: '新人', current_position: '新人', last_promotion_date: null, newbie_level: '一階新人' });
});

test('新人階段保留（使用者決定）：(b) 升職紀錄沒寫階段的新人／行政升職不清空原階段；升到其他職位仍為空', async () => {
  const code = w22Code('FKF', 14);
  await seedMaster(code, 'W22 升職沒寫階段', zt.ZT01, { position: '新人', newbie: '二階新人' });
  // 升職紀錄備註沒有「新人等級／行政階級」：階段不被清空
  await insertMovement({ code, name: 'W22 升職沒寫階段', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '新人', new: '行政', notes: null });
  expect((await masterOf(code))[0]).toMatchObject({ position: '行政', current_position: '行政', newbie_level: '二階新人' });
  await syncMaster(code); // 重跑不會變動
  expect((await masterOf(code))[0]).toMatchObject({ position: '行政', newbie_level: '二階新人' });
  // 有寫階段就以升職紀錄為準
  await insertMovement({ code, name: 'W22 升職沒寫階段', store: zt.ZT01, type: 'promotion', date: addDays(BEFORE(), 1), old: '行政', new: '行政', notes: '行政階級:過階行政' });
  expect((await masterOf(code))[0]).toMatchObject({ position: '行政', newbie_level: '過階行政' });
  // 升到其他職位：階段維持原本的規則（空）
  await insertMovement({ code, name: 'W22 升職沒寫階段', store: zt.ZT01, type: 'promotion', date: addDays(BEFORE(), 2), old: '行政', new: '專員', notes: null });
  expect((await masterOf(code))[0]).toMatchObject({ position: '專員', newbie_level: null });
});

test('新人階段保留（使用者決定）：(c) 刪除升職退回原職位時保留階段', async () => {
  const code = w22Code('FKF', 15);
  await seedMaster(code, 'W22 刪除保留階段', zt.ZT01, { position: '新人', newbie: '一階新人' });
  const r = await promotionSave(zt.ZT01, [{ employee_code: code, employee_name: 'W22 刪除保留階段', position: '行政', effective_date: BEFORE(), newbie_level: '未過階行政' }]);
  expect(r.error?.message).toBeUndefined();
  expect((await masterOf(code))[0]).toMatchObject({ position: '行政', newbie_level: '未過階行政' });
  const mv = (await historyOf(code)).find((x) => x.movement_type === 'promotion')!;
  expect((await movementDelete(mv.id)).error?.message).toBeUndefined();
  expect((await masterOf(code))[0]).toMatchObject({ position: '新人', current_position: '新人', last_promotion_date: null, newbie_level: '未過階行政' });
});

test('M 的門市要求：主檔已沒有在職員工的門市不納入（人全走光但 is_active 沒關也不會卡住 M）；之後又有在職員工就納入', async () => {
  const next = addMonths(M0, 1);
  test.skip(next > taipeiMonth(), `DEV 的 M（${M0}）已經是台北本月`);
  const busy = await adminDb().from('store_employees').select('id').eq('store_id', zt.ZT02).eq('is_active', true).limit(1);
  test.skip((busy.data || []).length > 0, 'ZT02 有在職員工，無法做「沒有在職員工」案例');
  // ZT02 在 M0 有一列佔位名單 → 下個月被要求；但 ZT02 主檔沒有任何在職員工，所以不納入
  const rowId = await insertSeedRow(zt.ZT02, M0);
  let h: Awaited<ReturnType<typeof seedInitializedMonth>> | null = null;
  try {
    h = await seedInitializedMonth({ month: next, exceptStoreCodes: ['ZT02'] });
    expect((await cutoffInfo()).month).toBe(next);
    // ZT02 又有在職員工 → 被要求但沒建 → M 退回
    await seedMaster(c.exempt, 'W22 豁免', zt.ZT02, { position: '專員' });
    expect((await cutoffInfo()).month).toBe(M0);
  } finally {
    if (h) await h.cleanup();
    await adminDb().from('monthly_staff_status').delete().eq('id', rowId);
  }
  expect((await cutoffInfo()).month).toBe(M0);
});

test('sync 與候選只處理在職主檔列：已離職的舊店列不被改，也不會讓人變成候選', async () => {
  await seedMaster(c.inact, 'W22 離職舊列', zt.ZT02, { position: '專員', active: false, status: 'resigned' });
  await seedMaster(c.inact, 'W22 離職舊列', zt.ZT01, { position: '專員' });
  await insertMovement({ code: c.inact, name: 'W22 離職舊列', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '專員', new: '主任' });
  const rows = await masterOf(c.inact);
  expect(rows.find((r) => r.is_active)).toMatchObject({ current_position: '主任', last_promotion_date: BEFORE() });
  expect(rows.find((r) => !r.is_active)).toMatchObject({ current_position: '專員', last_promotion_date: null });
  expect(await candidates()).not.toContain(c.inact);
  expect(await syncMaster(c.inact)).toBe(false);
  expect((await masterOf(c.inact)).find((r) => !r.is_active)).toMatchObject({ current_position: '專員', last_promotion_date: null });
});

test('批次對齊開關：關閉時 sync_all 與 apply_due 都不動主檔（正式區 168 套用後的預設狀態）；打開後才對齊；單一員編 sync 不受影響', async () => {
  await seedMaster(c.flag, 'W22 開關', zt.ZT01, { position: '專員' });
  await insertMovement({ code: c.flag, name: 'W22 開關', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '專員', new: '主任' });
  await adminDb().from('store_employees').update({ position: '專員', current_position: '專員', last_promotion_date: null }).eq('employee_code', c.flag);
  expect(await candidates()).toContain(c.flag);
  const setFlag = (v: boolean) => runSqlText(`UPDATE public._m9_flags SET enabled = ${v}, updated_at = now() WHERE key = 'master_position_sync_all'`);
  try {
    await setFlag(false);
    expect(await syncAll()).toBe(0);
    const r = await adminDb().rpc('workspace_apply_due_promotions');
    expect(r.error?.message).toBeUndefined();
    expect((await masterOf(c.flag))[0]).toMatchObject({ current_position: '專員', last_promotion_date: null });
    expect(await candidates()).toContain(c.flag); // 候選仍列得出來（precheck 用）
    // 單一員編 sync 不受開關影響
    expect(await syncMaster(c.flag)).toBe(true);
    expect((await masterOf(c.flag))[0]).toMatchObject({ current_position: '主任', last_promotion_date: BEFORE() });
    await adminDb().from('store_employees').update({ position: '專員', current_position: '專員', last_promotion_date: null }).eq('employee_code', c.flag);
    await setFlag(true);
    expect(await syncAll()).toBeGreaterThanOrEqual(1);
    expect((await masterOf(c.flag))[0]).toMatchObject({ current_position: '主任', last_promotion_date: BEFORE() });
  } finally {
    await setFlag(true);
  }
});

test('apply_due_promotions：沒有生效佇列時也先執行 sync_all（mastersUpdated 含這次對齊的人數）', async () => {
  await seedMaster(c.due, 'W22 排程', zt.ZT01, { position: '專員' });
  await insertMovement({ code: c.due, name: 'W22 排程', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '專員', new: '主任' });
  expect((await masterOf(c.due))[0].current_position).toBe('主任'); // 觸發器已同步
  await adminDb().from('store_employees').update({ position: '專員', current_position: '專員', last_promotion_date: null }).eq('employee_code', c.due);
  expect(await candidates()).toContain(c.due);
  const r = await adminDb().rpc('workspace_apply_due_promotions');
  expect(r.error?.message).toBeUndefined();
  expect(Number((r.data as any).mastersUpdated)).toBeGreaterThanOrEqual(1);
  expect((await masterOf(c.due))[0]).toMatchObject({ current_position: '主任', last_promotion_date: BEFORE() });
});

test('全門市初始化（非預覽）在寫執行紀錄前先同步主檔，summary 帶 master_position_sync；預覽不同步', async () => {
  await seedMaster(c.init, 'W22 初始化', zt.ZT01, { position: '專員' });
  await insertMovement({ code: c.init, name: 'W22 初始化', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '專員', new: '組長' });
  await adminDb().from('store_employees').update({ position: '專員', current_position: '專員', last_promotion_date: null }).eq('employee_code', c.init);
  const month = '2099-08';
  const now = '2099-09-01T00:00:00+08:00';
  const prev = await adminDb().rpc('workspace_roster_init_month', { p_actor: adminUserId(), p_month: month, p_store: zt.ZT01, p_dry_run: true, p_now: now });
  expect(prev.error?.message).toBeUndefined();
  expect((prev.data as any).summary.master_position_sync).toBeNull();
  expect((await masterOf(c.init))[0].current_position).toBe('專員'); // 預覽不寫入
  const run = await adminDb().rpc('workspace_roster_init_month', { p_actor: adminUserId(), p_month: month, p_store: zt.ZT01, p_dry_run: false, p_now: now });
  expect(run.error?.message).toBeUndefined();
  const sum = (run.data as any).summary;
  expect(typeof sum.master_position_sync).toBe('number');
  // 初始化前置的 apply_due_promotions 已經先做過一次 sync_all（回報在 promotions.mastersUpdated），後面這次是補充（通常為 0），兩者加起來要有這位員工。
  expect(sum.master_position_sync + Number(sum.promotions?.mastersUpdated ?? 0)).toBeGreaterThanOrEqual(1);
  expect((await masterOf(c.init))[0]).toMatchObject({ current_position: '組長', last_promotion_date: BEFORE() });
  // 執行紀錄的 summary 也有這個欄位
  const { data: runs } = await adminDb().from('monthly_init_runs').select('summary').eq('year_month', month).eq('dry_run', false);
  expect((runs || []).some((x: any) => typeof x.summary?.master_position_sync === 'number')).toBe(true);
  await adminDb().from('monthly_init_runs').delete().like('year_month', '2099-%');
  await adminDb().from('monthly_staff_status').delete().eq('store_id', zt.ZT01).like('year_month', '2099-%');
  await adminDb().from('monthly_store_summary').delete().eq('store_id', zt.ZT01).like('year_month', '2099-%');
});

test('D 為 NULL（沒有任何名單月份）：基準日為 NULL，sync／sync_all／candidates 一律不動（交易內模擬，結束回滾）', async () => {
  const sql = `BEGIN;
DO $t$
DECLARE c text := '${c.nofut}'; before_pos text; n integer;
BEGIN
  SELECT current_position INTO before_pos FROM store_employees WHERE employee_code = c LIMIT 1;
  DELETE FROM monthly_staff_status;
  IF workspace_last_initialized_month() IS NOT NULL OR workspace_master_position_cutoff() IS NOT NULL THEN RAISE EXCEPTION 'D 應為 NULL'; END IF;
  UPDATE store_employees SET position = '督導', current_position = '督導', last_promotion_date = NULL WHERE employee_code = c;
  IF workspace_employee_master_position_sync(c) THEN RAISE EXCEPTION 'D 為 NULL 時 sync 不該動'; END IF;
  SELECT workspace_employee_master_position_sync_all() INTO n;
  IF n <> 0 THEN RAISE EXCEPTION 'D 為 NULL 時 sync_all 不該動'; END IF;
  IF EXISTS (SELECT 1 FROM workspace_employee_master_position_candidates()) THEN RAISE EXCEPTION 'D 為 NULL 時不該有候選'; END IF;
  IF (SELECT current_position FROM store_employees WHERE employee_code = c LIMIT 1) <> '督導' THEN RAISE EXCEPTION '主檔被動到'; END IF;
END
$t$;
ROLLBACK;`;
  const r = runSqlText(sql);
  expect(r.status, r.out).toBe(0);
  expect((await cutoffInfo()).month).toBe(M0); // 回滾後名單還在
});

test('168b 回補腳本在 DEV 實跑：人數不符中止；符合時只改候選、備份後值正確；rollback 還原且不蓋掉人工修改', async () => {
  const back = 'public._m9_backup_168_employee';
  runSqlText(`DROP TABLE IF EXISTS ${back};`);
  // DEV 遷移沒有備份表 _m9_backup_168_fn（正式區 168 才建）；168b 的前置檢查要它存在，測試期間暫時建立、結束刪除。
  const hadFnBackup = queryRows(`SELECT to_regclass('public._m9_backup_168_fn') AS t`)[0].t !== null;
  if (!hadFnBackup) expect(runSqlText('CREATE TABLE public._m9_backup_168_fn (name text PRIMARY KEY, definition text, prosrc_md5 text, backed_up_at timestamptz DEFAULT now());').status).toBe(0);
  const a = w22Code('FKF', 11);
  const b = w22Code('FKF', 12);
  await seedMaster(a, 'W22 回補甲', zt.ZT01, { position: '專員' });
  await seedMaster(b, 'W22 回補乙', zt.ZT01, { position: '專員' });
  await insertMovement({ code: a, name: 'W22 回補甲', store: zt.ZT01, type: 'promotion', date: BEFORE(), old: '專員', new: '主任' });
  await insertMovement({ code: b, name: 'W22 回補乙', store: zt.ZT01, type: 'promotion', date: AFTER(), old: '專員', new: '店長' });
  // 造候選：甲＝主檔沒寫升職日、職位舊；乙＝D 之後升職被提前寫進主檔（要退回）
  await adminDb().from('store_employees').update({ position: '專員', current_position: '專員', last_promotion_date: null }).eq('employee_code', a);
  await adminDb().from('store_employees').update({ position: '店長', current_position: '店長', last_promotion_date: AFTER() }).eq('employee_code', b);
  try {
    const cand = await candidates();
    expect(cand).toEqual(expect.arrayContaining([a, b]));
    const sql = readSql('168b_master_position_cutoff_backfill.sql');
    expect(sql).toContain('v_expected integer := 50;');
    // 人數不符：整批中止、沒有備份表、主檔沒被改
    const bad = runSqlText(sql);
    expect(bad.status, bad.out).not.toBe(0);
    expect(queryRows(`SELECT to_regclass('${back}') AS t`)[0].t).toBeNull();
    expect((await masterOf(a))[0].current_position).toBe('專員');
    // 人數相符：只回補候選（DEV 目前所有候選，含這兩位）
    const good = runSqlText(sql.replace('v_expected integer := 50;', `v_expected integer := ${cand.length};`));
    expect(good.status, good.out).toBe(0);
    expect((await masterOf(a))[0]).toMatchObject({ current_position: '主任', position: '主任', last_promotion_date: BEFORE() });
    expect((await masterOf(b))[0]).toMatchObject({ current_position: '專員', position: '專員', last_promotion_date: null });
    expect(await candidates()).toEqual([]);
    expect(queryRows("SELECT enabled FROM public._m9_flags WHERE key = 'master_position_sync_all'")[0].enabled).toBe(true);
    const rows = queryRows(`SELECT employee_code, position, after_position, after_last_promotion_date::text AS after_lp FROM ${back} WHERE employee_code IN ('${a}','${b}') ORDER BY employee_code`);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.employee_code === a)).toMatchObject({ position: '專員', after_position: '主任', after_lp: BEFORE() });
    // verify 全 true
    const v = queryRows(readSql('168b_master_position_cutoff_backfill.verify.sql'));
    for (const r of v) expect(r.ok, String(r.item)).toBe(true);
    // 回補後人工把乙改成別的職位：還原不能蓋掉
    await adminDb().from('store_employees').update({ position: '督導', current_position: '督導' }).eq('employee_code', b);
    const rb = runSqlText(readSql('168b_master_position_cutoff_backfill.rollback.sql'));
    expect(rb.status, rb.out).toBe(0);
    expect((await masterOf(a))[0]).toMatchObject({ current_position: '專員', last_promotion_date: null }); // 還原
    expect((await masterOf(b))[0].current_position).toBe('督導'); // 人工修改保留
    // 168b 還原會把批次對齊開關關掉（避免排程又把職位對齊回去）
    expect(queryRows("SELECT enabled FROM public._m9_flags WHERE key = 'master_position_sync_all'")[0].enabled).toBe(false);
  } finally {
    // DEV 的開關預設打開（測試需要），測後還原
    runSqlText("UPDATE public._m9_flags SET enabled = true, updated_at = now() WHERE key = 'master_position_sync_all'");
    runSqlText(`DROP TABLE IF EXISTS ${back};`);
    if (!hadFnBackup) runSqlText('DROP TABLE IF EXISTS public._m9_backup_168_fn;');
  }
});

function readSql(name: string): string {
  return fs.readFileSync(`${SQL_DIR}/${name}`, 'utf8').replace(/\r/g, '');
}
