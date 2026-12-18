import { expect, test } from '@playwright/test';
import {
  W21_CODE_RANGE,
  activeRows,
  adminDb,
  confirmTransfer,
  freeUserIds,
  historyOf,
  insertMovement,
  legacyTransfer,
  masterOf,
  purgeW21,
  queryRows,
  registerW21,
  rowAt,
  runSqlFile,
  runSqlText,
  seedMaster,
  sqlFile,
  w21Code,
  w21Stores,
} from '../support/w21-fixtures';
import path from 'node:path';

// W21 整合層（補丁 167：調店新建主檔帶到職日、生日、user_id、新人等級、最後升職日；onboarding 不覆蓋兼職；167b 補回腳本）。
// DEV 已套用 supabase/workspace-dev/20261218100000_transfer_start_date.sql（含與正式區相同的舊觸發器函式與兩個觸發器）。
// 資料只用測試員編 FK4xxx／FKF4xxxx／FKPT4xx、ZT01～ZT04 與保留年份 2099，測後清除。
// 實測結論（補丁 167 前）：舊版路徑只寫異動歷史，新店列是觸發器建的，缺 start_date／birthday／user_id／newbie_level／last_promotion_date；
//   新版 workspace_transfer_confirm 與觸發器並存時，新店會出現兩筆在職列。167 版兩條路徑都只留一筆且齊全。
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

const c = {
  legacy: w21Code('FK', 1),
  confirm: w21Code('FK', 2),
  multi: w21Code('FK', 3),
  onb: w21Code('FK', 4),
  exist: w21Code('FK', 5),
  user: w21Code('FK', 6),
  chain: w21Code('FK', 7),
  other: w21Code('FK', 8),
  keep: w21Code('FK', 9),
  fkf: w21Code('FKF', 11),
  fkf2: w21Code('FKF', 12),
  ucf: w21Code('FK', 10),
  pt: w21Code('FKPT', 1),
  pt2: w21Code('FKPT', 2),
  full: w21Code('FKF', 13),
  b1: w21Code('FKF', 21),
  b2: w21Code('FKF', 22),
  b3: w21Code('FKF', 23),
  b4: w21Code('FKF', 24),
};
const all = () => Object.values(c);
let st: Record<string, string> = {};
const D = '2099-08-10';

test.beforeAll(async () => {
  for (const code of all()) expect(code).toMatch(W21_CODE_RANGE);
  st = await w21Stores();
  await purgeW21(all());
});
test.afterAll(async () => {
  await registerW21(all()).catch(() => undefined);
  await purgeW21(all()).catch(() => undefined);
  // 補回腳本測試建的暫存備份表（保險：測試中途失敗時）
  runSqlText('DROP TABLE IF EXISTS public._m9_backup_167_employee; DROP TABLE IF EXISTS public._m9_backup_167_fn;');
});

test('函式與觸發器：DEV 的 167 版本文含各欄位，觸發器 trg_auto_handle_employee_movement 在（168 前還有重複的一個）', async () => {
  const rows = queryRows(`SELECT proname, prosrc FROM pg_proc WHERE proname IN ('auto_handle_employee_movement','workspace_transfer_confirm')`);
  const auto = rows.find((r) => r.proname === 'auto_handle_employee_movement')!.prosrc as string;
  const conf = rows.find((r) => r.proname === 'workspace_transfer_confirm')!.prosrc as string;
  expect(auto).toContain('start_date, birthday, user_id, newbie_level, last_promotion_date');
  expect(conf).toContain('SELECT * INTO target2 FROM store_employees');
  const trg = queryRows(`SELECT tgname FROM pg_trigger WHERE tgrelid='public.employee_movement_history'::regclass AND NOT tgisinternal AND tgname IN ('trg_auto_handle_employee_movement','trigger_auto_handle_movement')`);
  // 補丁 168 套用後重複觸發器 trigger_auto_handle_movement 會被刪除，只留 trg_auto_handle_employee_movement（167 當時兩個都在）。
  expect(trg.map((r) => r.tgname)).toContain('trg_auto_handle_employee_movement');
  expect(trg.length).toBeGreaterThanOrEqual(1);
});

test('舊版路徑（只寫 store_transfer 異動）：新店只有一筆列且帶齊到職日、生日、新人等級、最後升職日', async () => {
  await seedMaster(c.legacy, 'W21 舊版', st.ZT01, { startDate: '2090-03-04', birthday: '1991-05-06', newbie: '2', lastPromo: '2095-02-03', position: '主任' });
  await legacyTransfer(c.legacy, 'W21 舊版', st.ZT01, st.ZT04, D);
  const rows = await masterOf(c.legacy);
  expect(rows).toHaveLength(2);
  const old = (await rowAt(c.legacy, st.ZT01))[0];
  expect(old.is_active).toBe(false);
  const fresh = await rowAt(c.legacy, st.ZT04);
  expect(fresh).toHaveLength(1);
  expect(fresh[0]).toMatchObject({ is_active: true, employment_status: 'active', start_date: '2090-03-04', birthday: '1991-05-06', newbie_level: '2', last_promotion_date: '2095-02-03', position: '主任', current_position: '主任', employment_type: 'full_time', last_movement_type: 'store_transfer' });
});

test('新版路徑（workspace_transfer_confirm，觸發器同時存在）：新店只有一筆在職列且欄位齊全，沒有重複列', async () => {
  await seedMaster(c.confirm, 'W21 確認', st.ZT01, { startDate: '2090-03-04', birthday: '1991-05-06', newbie: '3', lastPromo: '2095-02-03', position: '店長' });
  const r = await confirmTransfer(c.confirm, 'W21 確認', st.ZT01, st.ZT04, D);
  expect(r.error?.message).toBeUndefined();
  expect(r.data).toMatchObject({ status: 'confirmed' });
  expect(await masterOf(c.confirm)).toHaveLength(2);
  const act = await activeRows(c.confirm);
  expect(act).toHaveLength(1);
  expect(act[0]).toMatchObject({ store_id: st.ZT04, start_date: '2090-03-04', birthday: '1991-05-06', newbie_level: '3', last_promotion_date: '2095-02-03', position: '店長', last_movement_type: 'store_transfer' });
  expect((await rowAt(c.confirm, st.ZT01))[0].is_active).toBe(false);
});

test('到職日來源：原店列空白時取同員編所有列非空到職日的最小值（不是最新舊列）', async () => {
  // 原店列（在職）到職日空白；另兩筆非在職舊列有不同到職日，取最小
  await seedMaster(c.multi, 'W21 多列', st.ZT03, { active: false, status: 'resigned', startDate: '2089-01-01', lastMovement: '2095-01-01' });
  await seedMaster(c.multi, 'W21 多列', st.ZT02, { active: false, status: 'resigned', startDate: '2088-05-01', lastMovement: '2094-01-01' });
  await seedMaster(c.multi, 'W21 多列', st.ZT01, { startDate: null });
  await legacyTransfer(c.multi, 'W21 多列', st.ZT01, st.ZT04, D);
  const fresh = await rowAt(c.multi, st.ZT04);
  expect(fresh).toHaveLength(1);
  expect(fresh[0].start_date).toBe('2088-05-01');
});

test('到職日來源：所有列都空白時退取入職異動（有門市者）最早日；新版 confirm 同樣處理', async () => {
  await seedMaster(c.onb, 'W21 入職', st.ZT01, { startDate: null });
  await insertMovement({ code: c.onb, name: 'W21 入職', store: st.ZT01, type: 'onboarding', date: '2087-03-03' });
  // onboarding 分支會把空的到職日補成入職日；為了測退取邏輯，把主檔到職日清空後再調店
  await adminDb().from('store_employees').update({ start_date: null }).eq('employee_code', c.onb);
  await legacyTransfer(c.onb, 'W21 入職', st.ZT01, st.ZT04, D);
  expect((await rowAt(c.onb, st.ZT04))[0].start_date).toBe('2087-03-03');

  await seedMaster(c.fkf, 'W21 入職2', st.ZT01, { startDate: null });
  await insertMovement({ code: c.fkf, name: 'W21 入職2', store: st.ZT01, type: 'onboarding', date: '2086-02-02' });
  await adminDb().from('store_employees').update({ start_date: null }).eq('employee_code', c.fkf);
  const r = await confirmTransfer(c.fkf, 'W21 入職2', st.ZT01, st.ZT04, D);
  expect(r.error?.message).toBeUndefined();
  const act = await activeRows(c.fkf);
  expect(act).toHaveLength(1);
  // confirm 的來源是原店列（空白）→ 退取同員編所有列最小值也沒有 → 觸發器先建的新列已用入職日補上
  expect(act[0].start_date).toBe('2086-02-02');
});

test('新店已有列（舊版路徑）：到職日、生日、新人等級只補空值，既有值不覆蓋', async () => {
  await seedMaster(c.exist, 'W21 已有列', st.ZT01, { startDate: '2090-03-04', birthday: '1991-05-06', newbie: '2', lastPromo: '2095-02-03' });
  // 新店既有（非在職）列：生日有值，到職日與新人等級空白
  await seedMaster(c.exist, 'W21 已有列', st.ZT04, { active: false, status: 'resigned', startDate: null, birthday: '1980-01-01', newbie: null, lastMovement: '2000-01-01' });
  await legacyTransfer(c.exist, 'W21 已有列', st.ZT01, st.ZT04, D);
  const fresh = await rowAt(c.exist, st.ZT04);
  expect(fresh).toHaveLength(1);
  expect(fresh[0]).toMatchObject({ is_active: true, birthday: '1980-01-01', start_date: '2090-03-04', newbie_level: '2' });
});

test('新店已有列（confirm）：原店欄位為空時不把新店既有值洗成空；原店有值時以原店為準（原行為）', async () => {
  await seedMaster(c.keep, 'W21 保留', st.ZT01, { startDate: '2090-03-04', birthday: null, newbie: null });
  await seedMaster(c.keep, 'W21 保留', st.ZT04, { active: false, status: 'resigned', startDate: '2000-02-02', birthday: '1980-01-01', newbie: '5', lastMovement: '2000-01-01' });
  const r = await confirmTransfer(c.keep, 'W21 保留', st.ZT01, st.ZT04, D);
  expect(r.error?.message).toBeUndefined();
  const act = await activeRows(c.keep);
  expect(act).toHaveLength(1);
  expect(act[0]).toMatchObject({ store_id: st.ZT04, birthday: '1980-01-01', newbie_level: '5', start_date: '2090-03-04' });
});

test('user_id：沒人使用時帶到新店；已被其他員編的在職列使用時不帶', async () => {
  const [free1, free2] = await freeUserIds(2);
  await seedMaster(c.user, 'W21 帳號', st.ZT01, { userId: free1 });
  await legacyTransfer(c.user, 'W21 帳號', st.ZT01, st.ZT04, D);
  expect((await rowAt(c.user, st.ZT04))[0].user_id).toBe(free1);

  // 另一位員編在職且使用同一個 user_id：新列不帶（避免一個帳號對到兩個在職員工）
  await seedMaster(c.other, 'W21 另一人', st.ZT02, { userId: free2 });
  await seedMaster(c.ucf, 'W21 帳號衝突', st.ZT01, { userId: free2 });
  await legacyTransfer(c.ucf, 'W21 帳號衝突', st.ZT01, st.ZT04, D);
  const fresh = await rowAt(c.ucf, st.ZT04);
  expect(fresh).toHaveLength(1);
  expect(fresh[0].user_id).toBeNull();
});

test('三連續調店：每一站新店只有一筆列，到職日、生日一路帶到最後一站', async () => {
  await seedMaster(c.chain, 'W21 連調', st.ZT01, { startDate: '2090-03-04', birthday: '1991-05-06', newbie: '1' });
  await legacyTransfer(c.chain, 'W21 連調', st.ZT01, st.ZT02, '2099-08-10');
  await legacyTransfer(c.chain, 'W21 連調', st.ZT02, st.ZT03, '2099-08-11');
  const r = await confirmTransfer(c.chain, 'W21 連調', st.ZT03, st.ZT04, '2099-08-12');
  expect(r.error?.message).toBeUndefined();
  for (const s of [st.ZT02, st.ZT03, st.ZT04]) expect(await rowAt(c.chain, s)).toHaveLength(1);
  const act = await activeRows(c.chain);
  expect(act).toHaveLength(1);
  expect(act[0]).toMatchObject({ store_id: st.ZT04, start_date: '2090-03-04', birthday: '1991-05-06', newbie_level: '1' });
  expect((await historyOf(c.chain)).filter((h) => h.movement_type === 'store_transfer')).toHaveLength(3);
});

test('U1 onboarding：已存在的兼職列不被改成「新人／full_time／異動日」；新建 FKPT 員編為兼職，一般員編為新人', async () => {
  // 已存在列（新路徑 workspace_movement_save 先建好列再寫異動）：兼職助理、part_time、到職日 2090-01-02
  await seedMaster(c.fkf2, 'W21 兼職列', st.ZT01, { position: '兼職助理', type: 'part_time', startDate: '2090-01-02' });
  await insertMovement({ code: c.fkf2, name: 'W21 兼職列', store: st.ZT01, type: 'onboarding', date: '2090-06-06' });
  const kept = (await rowAt(c.fkf2, st.ZT01))[0];
  expect(kept).toMatchObject({ position: '兼職助理', current_position: '兼職助理', employment_type: 'part_time', start_date: '2090-01-02', is_active: true, last_movement_type: 'onboarding' });
  // 到職日空白才補
  await seedMaster(c.full, 'W21 空到職', st.ZT02, { startDate: null });
  await insertMovement({ code: c.full, name: 'W21 空到職', store: st.ZT02, type: 'onboarding', date: '2090-07-07' });
  expect((await rowAt(c.full, st.ZT02))[0].start_date).toBe('2090-07-07');
  // 新建列
  await insertMovement({ code: c.pt, name: 'W21 新兼職', store: st.ZT03, type: 'onboarding', date: '2099-08-01' });
  const pt = await rowAt(c.pt, st.ZT03);
  expect(pt).toHaveLength(1);
  expect(pt[0]).toMatchObject({ position: '兼職助理', employment_type: 'part_time', is_pharmacist: false, start_date: '2099-08-01', is_active: true });
  await insertMovement({ code: c.pt2, name: 'W21 新兼職藥師', store: st.ZT03, type: 'onboarding', date: '2099-08-01', pharmacist: true });
  expect((await rowAt(c.pt2, st.ZT03))[0]).toMatchObject({ position: '兼職藥師', employment_type: 'part_time', is_pharmacist: true });
  await insertMovement({ code: c.b1, name: 'W21 新正職', store: st.ZT03, type: 'onboarding', date: '2099-08-01' });
  const full = await rowAt(c.b1, st.ZT03);
  expect(full).toHaveLength(1);
  expect(full[0]).toMatchObject({ position: '新人', employment_type: 'full_time', start_date: '2099-08-01' });
});

test('其他分支不變：離職、留停、復職仍照舊更新狀態', async () => {
  await seedMaster(c.b2, 'W21 狀態', st.ZT01);
  await insertMovement({ code: c.b2, name: 'W21 狀態', store: st.ZT01, type: 'leave_without_pay', date: '2099-08-02' });
  expect((await rowAt(c.b2, st.ZT01))[0]).toMatchObject({ employment_status: 'leave_without_pay', last_movement_type: 'leave_without_pay' });
  await insertMovement({ code: c.b2, name: 'W21 狀態', store: st.ZT01, type: 'return_to_work', date: '2099-08-03' });
  expect((await rowAt(c.b2, st.ZT01))[0]).toMatchObject({ employment_status: 'active', last_movement_type: 'return_to_work' });
  await insertMovement({ code: c.b2, name: 'W21 狀態', store: st.ZT01, type: 'resignation', date: '2099-08-04' });
  expect((await rowAt(c.b2, st.ZT01))[0]).toMatchObject({ employment_status: 'resigned', is_active: false });
});

test('167b 補回腳本在 DEV 實跑：守衛（人數不符、舊列到職日矛盾）中止、補回後值正確、verify 全 true、rollback 還原', async () => {
  // 167b 需要補丁 167 的備份表；DEV 用 migration 套用（沒有這張表），測試期間建一張空的，結束刪除。
  expect(runSqlText('CREATE TABLE IF NOT EXISTS public._m9_backup_167_fn (name text PRIMARY KEY, definition text, prosrc_md5 text, backed_up_at timestamptz DEFAULT now());').status).toBe(0);
  const [u1] = await freeUserIds(1);
  // b1/b2/b3：在職、到職日空白；各有非在職舊列。b3 的舊列到職日互相矛盾（要中止）。
  await purgeW21([c.b1, c.b2, c.b3, c.b4]);
  await seedMaster(c.b1, 'W21 補回一', st.ZT04, { startDate: null, birthday: null, newbie: null });
  await seedMaster(c.b1, 'W21 補回一', st.ZT01, { active: false, status: 'resigned', startDate: '2088-01-01', birthday: '1990-01-01', newbie: '2', userId: u1, lastMovement: '2099-01-01' });
  await seedMaster(c.b2, 'W21 補回二', st.ZT04, { startDate: null, birthday: '1985-05-05', newbie: null });
  await seedMaster(c.b2, 'W21 補回二', st.ZT01, { active: false, status: 'resigned', startDate: null, birthday: '1999-09-09', lastMovement: '2099-01-01' });
  await seedMaster(c.b2, 'W21 補回二', st.ZT02, { active: false, status: 'resigned', startDate: '2087-07-07', lastMovement: '2098-01-01' });
  await seedMaster(c.b3, 'W21 矛盾', st.ZT04, { startDate: null });
  await seedMaster(c.b3, 'W21 矛盾', st.ZT01, { active: false, status: 'resigned', startDate: '2088-01-01', lastMovement: '2099-01-01' });
  await seedMaster(c.b3, 'W21 矛盾', st.ZT02, { active: false, status: 'resigned', startDate: '2089-01-01', lastMovement: '2098-01-01' });

  const original = sqlFile('167b_transfer_start_date_backfill_data.sql');
  const predicate = "WHERE e.is_active AND e.start_date IS NULL AND e.staff_type = 'store';";
  expect(original.split(predicate)).toHaveLength(2);
  expect(original).toContain('v_expected integer := 46;');
  // 只把候選範圍限縮到本測試的員編（不碰 DEV 真實資料）；其餘守衛與更新邏輯逐字使用正式區檔案
  const scoped = (n: number, codes: string[]) =>
    original
      .replace(predicate, `WHERE e.is_active AND e.start_date IS NULL AND e.staff_type = 'store' AND e.employee_code IN (${codes.map((x) => `'${x}'`).join(',')});`)
      .replace('v_expected integer := 46;', `v_expected integer := ${n};`);

  // 1) 人數不符：中止、沒有備份表、沒有改任何列
  const wrongCount = runSqlText(scoped(5, [c.b1, c.b2]));
  expect(wrongCount.status).not.toBe(0);
  expect(wrongCount.out).toContain('候選人數');
  expect(queryRows(`SELECT to_regclass('public._m9_backup_167_employee') IS NULL AS none`)[0].none).toBe(true);
  // 2) 舊列到職日矛盾：中止
  const conflict = runSqlText(scoped(3, [c.b1, c.b2, c.b3]));
  expect(conflict.status).not.toBe(0);
  expect(conflict.out).toContain('互相矛盾');
  expect((await rowAt(c.b1, st.ZT04))[0].start_date).toBeNull();
  // 2b) 兩位候選的舊列用同一個 user_id：中止（store_employees.user_id 沒有唯一索引，資料庫不會擋）
  await seedMaster(c.b4, 'W21 同 uid', st.ZT04, { startDate: null });
  await seedMaster(c.b4, 'W21 同 uid', st.ZT01, { active: false, status: 'resigned', startDate: '2088-01-01', userId: u1, lastMovement: '2099-01-01' });
  const dupUid = runSqlText(scoped(3, [c.b1, c.b2, c.b4]));
  expect(dupUid.status).not.toBe(0);
  expect(dupUid.out).toContain('user_id 同時要補給不同員編');
  expect((await rowAt(c.b4, st.ZT04))[0].user_id).toBeNull();
  // 3) 正式補回
  const applied = runSqlText(scoped(2, [c.b1, c.b2]));
  expect(applied.status, applied.out).toBe(0);
  const b1 = (await rowAt(c.b1, st.ZT04))[0];
  expect(b1).toMatchObject({ start_date: '2088-01-01', birthday: '1990-01-01', newbie_level: '2', user_id: u1 });
  const b2 = (await rowAt(c.b2, st.ZT04))[0];
  expect(b2).toMatchObject({ start_date: '2087-07-07', birthday: '1985-05-05', newbie_level: null }); // 最新舊列到職日空白，仍取較舊列的到職日；原本有的生日不覆蓋
  expect((await rowAt(c.b3, st.ZT04))[0].start_date).toBeNull(); // 不在候選範圍
  // 4) 再跑一次：略過（備份表已存在），值不變
  const again = runSqlText(scoped(2, [c.b1, c.b2]));
  expect(again.status, again.out).toBe(0);
  // 5) verify 全 true
  const ver = queryRows(sqlFile('167b_transfer_start_date_backfill_data.verify.sql').replace(/;\s*$/, ''));
  expect(ver.length).toBeGreaterThan(5);
  for (const row of ver) {
    // 名冊對照、入職異動對照檢查是對全體備份列做的，DEV 測試資料沒有名冊與入職異動，應為「不一致人數 = 0」的真值
    expect(row.ok, String(row.item)).toBe(true);
  }
  // 6) rollback：還原成空值、備份表刪除；人工改過的值不被還原
  await adminDb().from('store_employees').update({ birthday: '2001-01-01' }).eq('employee_code', c.b1).eq('store_id', st.ZT04);
  const rb = runSqlFile(path.join(__dirname, '..', '..', 'docs', 'vue-workspace', 'parity-plan', 'm9-sql', '167b_transfer_start_date_backfill_data.rollback.sql'));
  expect(rb.status, rb.out).toBe(0);
  const r1 = (await rowAt(c.b1, st.ZT04))[0];
  expect(r1).toMatchObject({ start_date: null, newbie_level: null, user_id: null, birthday: '2001-01-01' });
  expect((await rowAt(c.b2, st.ZT04))[0]).toMatchObject({ start_date: null, birthday: '1985-05-05' });
  expect(queryRows(`SELECT to_regclass('public._m9_backup_167_employee') IS NULL AS none`)[0].none).toBe(true);
  runSqlText('DROP TABLE IF EXISTS public._m9_backup_167_fn;');
});

test('清除：測試資料全部刪乾淨', async () => {
  await purgeW21(all());
  for (const code of all()) {
    expect(await masterOf(code)).toHaveLength(0);
    expect(await historyOf(code)).toHaveLength(0);
  }
});
