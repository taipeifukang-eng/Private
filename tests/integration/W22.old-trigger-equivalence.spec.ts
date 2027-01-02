import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { ROOT, SQL_DIR, W22_CODE_RANGE, addDays, cutoffInfo, purgeW22, queryRows, w22Code } from '../support/w22-fixtures';

// W22 舊觸發器等價測試（補丁 168，設計 3.3）：證明 auto_handle_employee_movement() 在「非升職分支」行為完全不變，並列舉升職分支的刻意差異。
// 做法：每個案例各跑一次「正式區 168 前的原版（md5 39c44835…，tests/support/w22-old-auto-handle.sql）」、「167 版」與「168 版（DEV 現行）」，
// 每次都在單一資料庫交易內（BEGIN 之後不 COMMIT，連線結束即回滾）：換上該版本函式 → 建立起始資料 → 寫入一筆異動 → 取回主檔（與 2099 名冊）快照；
// 因為從不 COMMIT，DEV 的函式與資料都不會改變。員編只用 FK3xxx／FKF3xxxx／FKPT3xx、ZT01／ZT02 測試門市、保留年份 2099 的名冊。
test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

const read = (p: string) => fs.readFileSync(p, 'utf8').replace(/\r/g, '');
const OLD_FN = read(path.join(ROOT, 'tests', 'support', 'w22-old-auto-handle.sql')).trimEnd().replace(/;?$/, ';');
const S167 = read(path.join(SQL_DIR, '167_transfer_start_date_backfill.sql'));
const FN_167 = (() => {
  const a = S167.indexOf('CREATE OR REPLACE FUNCTION public.auto_handle_employee_movement()');
  const end = '$function$;';
  const b = S167.indexOf(end, S167.indexOf('$function$', a) + 10);
  return S167.slice(a, b + end.length);
})();
type Variant = 'orig' | '167' | '168';
const FN: Record<Variant, string | null> = { orig: OLD_FN, '167': FN_167, '168': null };

const ZT1 = `(SELECT id FROM stores WHERE store_code='ZT01')`;
const ZT2 = `(SELECT id FROM stores WHERE store_code='ZT02')`;
type MasterOpts = { store?: 1 | 2; position?: string; type?: 'full_time' | 'part_time'; active?: boolean; status?: string; start?: string | null; birthday?: string | null; newbie?: string | null; lastPromo?: string | null; lastMove?: string | null };
const lit = (v: string | null | undefined) => (v === null || v === undefined ? 'NULL' : `'${v}'`);
function master(code: string, o: MasterOpts = {}): string {
  const pos = o.position ?? '專員';
  return `INSERT INTO store_employees(employee_code,employee_name,store_id,position,current_position,employment_type,employment_status,is_active,start_date,birthday,newbie_level,last_promotion_date,last_movement_date)
 VALUES('${code}','W22 等價',${o.store === 2 ? ZT2 : ZT1},'${pos}','${pos}','${o.type ?? 'full_time'}','${o.status ?? 'active'}',${o.active ?? true},${lit(o.start === undefined ? '2090-01-01' : o.start)},${lit(o.birthday)},${lit(o.newbie)},${lit(o.lastPromo)},${lit(o.lastMove)});`;
}
type Mv = { type: string; date: string; store?: 1 | 2; old?: string | null; new?: string | null; pharm?: boolean };
function movement(code: string, m: Mv): string {
  return `INSERT INTO employee_movement_history(employee_code,employee_name,store_id,movement_type,movement_date,old_value,new_value,onboarding_is_pharmacist,created_by)
 VALUES('${code}','W22 等價',${m.store === 2 ? ZT2 : ZT1},'${m.type}','${m.date}',${lit(m.old)},${lit(m.new)},${m.pharm === undefined ? 'NULL' : m.pharm},(SELECT id FROM profiles LIMIT 1));`;
}
function roster(code: string, month: string, position: string): string {
  // 補丁 188：先寫初始化標記（同一交易，結束即回滾）。
  return `INSERT INTO monthly_store_initializations(store_id,year_month) VALUES(${ZT1},'${month}') ON CONFLICT DO NOTHING;
INSERT INTO monthly_staff_status(year_month,store_id,employee_code,employee_name,position,employment_type,is_pharmacist,monthly_status,work_days,total_days_in_month,status)
 VALUES('${month}',${ZT1},'${code}','W22 等價','${position}','full_time',false,'full_month',31,31,'draft');`;
}
const snapshot = (code: string) => `SELECT jsonb_build_object(
 'master',(SELECT coalesce(jsonb_agg((to_jsonb(e) - 'id' - 'created_at' - 'updated_at' - 'store_id') || jsonb_build_object('store',(SELECT store_code FROM stores WHERE id=e.store_id)) ORDER BY (SELECT store_code FROM stores WHERE id=e.store_id)),'[]'::jsonb) FROM store_employees e WHERE e.employee_code='${code}'),
 'roster',(SELECT coalesce(jsonb_agg(jsonb_build_object('m',year_month,'position',position,'level',newbie_level) ORDER BY year_month),'[]'::jsonb) FROM monthly_staff_status WHERE employee_code='${code}')) AS snap;`;

/** 在單一交易內（不 COMMIT）以指定版本的函式執行案例，回傳快照。 */
function run(variant: Variant, code: string, steps: string[]): any {
  const body = [`BEGIN;`, FN[variant] ?? '', ...steps, snapshot(code)].join('\n');
  const rows = queryRows(body);
  return rows[0].snap;
}
type Snap = { master: Record<string, any>[]; roster: Record<string, any>[] };
function diffKeys(a: Snap, b: Snap): string[] {
  const keys = new Set<string>();
  if (a.master.length !== b.master.length) keys.add('#master_rows');
  a.master.forEach((row, i) => {
    const other = b.master[i];
    if (!other) return;
    for (const k of new Set([...Object.keys(row), ...Object.keys(other)])) if (JSON.stringify(row[k]) !== JSON.stringify(other[k])) keys.add(k);
  });
  if (JSON.stringify(a.roster) !== JSON.stringify(b.roster)) keys.add('#roster');
  return Array.from(keys).sort();
}

let D = '';
let BEFORE = '';
let AFTER = '';
const code = (n: number) => w22Code('FKF', 40 + n);
const PCODE = (n: number) => w22Code('FKPT', 40 + n);

test.beforeAll(async () => {
  const info = await cutoffInfo();
  if (!info.cutoff) throw new Error('DEV 沒有任何名單月份，無法決定基準日');
  D = info.cutoff;
  BEFORE = addDays(D, -20);
  AFTER = addDays(D, 1);
  for (let i = 1; i <= 20; i += 1) expect(code(i)).toMatch(W22_CODE_RANGE);
  await purgeW22([code(1)]); // 保險（本檔不會真的寫入資料）
});

// ---- 非升職分支：168 版與 167 版完全相同；與原版相同或只差 167 刻意新增的欄位 ----
const STRICT_ORIG_SAME: Array<{ name: string; n: number; steps: (c: string) => string[] }> = [
  { name: 'leave_without_pay（留職停薪）', n: 1, steps: (c) => [master(c, { lastMove: '2090-02-02' }), movement(c, { type: 'leave_without_pay', date: BEFORE })] },
  { name: 'return_to_work（復職）', n: 2, steps: (c) => [master(c, { status: 'leave_without_pay' }), movement(c, { type: 'return_to_work', date: BEFORE })] },
  { name: 'pass_probation（過試用期）', n: 3, steps: (c) => [master(c), movement(c, { type: 'pass_probation', date: BEFORE })] },
  { name: 'resignation（離職）', n: 4, steps: (c) => [master(c), movement(c, { type: 'resignation', date: BEFORE })] },
  { name: 'acting_manager（代理，ELSE 只 NOTICE）', n: 5, steps: (c) => [master(c, { position: '副店長' }), movement(c, { type: 'acting_manager', date: BEFORE, new: '代理店長' })] },
];
for (const cs of STRICT_ORIG_SAME) {
  test(`等價：${cs.name} — 原版、167 版、168 版結果逐欄相同`, async () => {
    const c = code(cs.n);
    const orig = run('orig', c, cs.steps(c));
    const v167 = run('167', c, cs.steps(c));
    const v168 = run('168', c, cs.steps(c));
    expect(diffKeys(v168, v167)).toEqual([]);
    expect(diffKeys(v168, orig)).toEqual([]);
    expect(v168.master.length).toBeGreaterThan(0);
  });
}

const FIELDS_167 = ['birthday', 'last_promotion_date', 'newbie_level', 'start_date', 'user_id'];
test('等價：onboarding（新員編，正職 FK）— 與原版、167 版相同', async () => {
  const c = code(6);
  const steps = [movement(c, { type: 'onboarding', date: BEFORE, pharm: false })];
  const [orig, v167, v168] = [run('orig', c, steps), run('167', c, steps), run('168', c, steps)];
  expect(diffKeys(v168, v167)).toEqual([]);
  expect(diffKeys(v168, orig)).toEqual([]);
  expect(v168.master).toHaveLength(1);
  expect(v168.master[0]).toMatchObject({ position: '新人', employment_type: 'full_time', start_date: BEFORE });
});
test('差異（167 刻意）：onboarding 新員編 FKPT 建為兼職；已存在的列不再被覆蓋成「新人／full_time／異動日」；168 與 167 相同', async () => {
  const p = PCODE(7);
  const steps = [movement(p, { type: 'onboarding', date: BEFORE, pharm: false })];
  const [orig, v167, v168] = [run('orig', p, steps), run('167', p, steps), run('168', p, steps)];
  expect(diffKeys(v168, v167)).toEqual([]);
  expect(v168.master[0]).toMatchObject({ position: '兼職助理', employment_type: 'part_time' });
  expect(orig.master[0]).toMatchObject({ position: '新人', employment_type: 'full_time' });
  const c = code(8);
  const exist = [master(c, { position: '兼職助理', type: 'part_time', start: '2090-05-05' }), movement(c, { type: 'onboarding', date: BEFORE })];
  const [o2, s167, s168] = [run('orig', c, exist), run('167', c, exist), run('168', c, exist)];
  expect(diffKeys(s168, s167)).toEqual([]);
  expect(s168.master[0]).toMatchObject({ position: '兼職助理', employment_type: 'part_time', start_date: '2090-05-05' });
  expect(o2.master[0]).toMatchObject({ position: '新人', employment_type: 'full_time', start_date: BEFORE }); // 原版覆蓋
});
const TRANSFER: Array<{ name: string; n: number; steps: (c: string) => string[] }> = [
  { name: 'store_transfer（新店沒有列）', n: 9, steps: (c) => [master(c, { start: '2090-03-04', birthday: '1991-05-06', newbie: '2', lastPromo: '2095-02-03', lastMove: '2090-03-04' }), movement(c, { type: 'store_transfer', date: BEFORE, store: 2 })] },
  { name: 'store_transfer（新店已有列）', n: 10, steps: (c) => [master(c, { start: '2090-03-04', birthday: '1991-05-06', lastMove: '2090-03-04' }), master(c, { store: 2, active: false, status: 'resigned', start: null, lastMove: '2080-01-01' }), movement(c, { type: 'store_transfer', date: BEFORE, store: 2 })] },
  { name: 'store_transfer（連續調店 ZT01→ZT02→ZT01）', n: 11, steps: (c) => [master(c, { start: '2090-03-04', birthday: '1991-05-06', lastMove: '2090-03-04' }), movement(c, { type: 'store_transfer', date: addDays(BEFORE, -5), store: 2 }), movement(c, { type: 'store_transfer', date: BEFORE, store: 1 })] },
];
for (const cs of TRANSFER) {
  test(`等價：${cs.name} — 168 版與 167 版逐欄相同；與原版只差 167 新增帶入的欄位`, async () => {
    const c = code(cs.n);
    const orig = run('orig', c, cs.steps(c));
    const v167 = run('167', c, cs.steps(c));
    const v168 = run('168', c, cs.steps(c));
    expect(diffKeys(v168, v167)).toEqual([]);
    for (const k of diffKeys(v168, orig)) expect([...FIELDS_167, '#master_rows'], `${cs.name} 與原版差異欄位 ${k}`).toContain(k);
  });
}

// ---- 升職分支：刻意差異 ----
test('升職（生效日 ≤ D）：新舊都更新主檔職位與升職日；差異只在舊版另外寫 last_movement_*，且舊版整批覆蓋名冊', async () => {
  const c = code(12);
  const steps = [master(c, { position: '專員' }), roster(c, '2099-01', '專員'), roster(c, '2099-02', '專員'), movement(c, { type: 'promotion', date: BEFORE, old: '專員', new: '組長' })];
  const orig = run('orig', c, steps);
  const v168 = run('168', c, steps);
  expect(orig.master[0]).toMatchObject({ position: '組長', current_position: '組長', last_promotion_date: BEFORE, last_movement_type: 'promotion' });
  expect(v168.master[0]).toMatchObject({ position: '組長', current_position: '組長', last_promotion_date: BEFORE });
  expect(v168.master[0].last_movement_type).not.toBe('promotion'); // 168 不再寫 last_movement_*
  expect(diffKeys(v168, orig).sort()).toEqual(['#roster', 'last_movement_date', 'last_movement_type'].sort());
  // 名冊：舊版整批覆蓋該月以後；新版不動（由 promotion_save／roster_recompute 負責）
  expect(orig.roster.map((r: any) => r.position)).toEqual(['組長', '組長']);
  expect(v168.roster.map((r: any) => r.position)).toEqual(['專員', '專員']);
});
test('升職（生效日 > D，含 D 後一天）：舊版立刻改主檔；新版主檔維持舊職位、升職日不變', async () => {
  const c = code(13);
  const steps = [master(c, { position: '專員' }), movement(c, { type: 'promotion', date: AFTER, old: '專員', new: '店長' })];
  const orig = run('orig', c, steps);
  const v168 = run('168', c, steps);
  expect(orig.master[0]).toMatchObject({ position: '店長', current_position: '店長', last_promotion_date: AFTER });
  expect(v168.master[0]).toMatchObject({ position: '專員', current_position: '專員', last_promotion_date: null });
});
test('升職（new_value＝代理店長）：舊版寫進主檔；新版主檔職位不變', async () => {
  const c = code(14);
  const steps = [master(c, { position: '副店長' }), movement(c, { type: 'promotion', date: BEFORE, old: '副店長', new: '代理店長' })];
  const orig = run('orig', c, steps);
  const v168 = run('168', c, steps);
  expect(orig.master[0]).toMatchObject({ current_position: '代理店長' });
  expect(v168.master[0]).toMatchObject({ current_position: '副店長', position: '副店長', last_promotion_date: null });
});
test('升職（兼職列）：新版不處理兼職列（兼職職稱以名單為準）；舊版會改', async () => {
  const c = code(15);
  const steps = [master(c, { position: '兼職助理', type: 'part_time' }), movement(c, { type: 'promotion', date: BEFORE, old: '兼職助理', new: '組長' })];
  const orig = run('orig', c, steps);
  const v168 = run('168', c, steps);
  expect(orig.master[0].current_position).toBe('組長');
  expect(v168.master[0]).toMatchObject({ current_position: '兼職助理', position: '兼職助理' });
});
test('觸發器數量：每筆異動只觸發一次（只剩 trg_auto_handle_employee_movement；函式本身沒有被停用）', async () => {
  const rows = queryRows(`SELECT t.tgname, t.tgenabled FROM pg_trigger t WHERE t.tgrelid='public.employee_movement_history'::regclass AND NOT t.tgisinternal AND t.tgfoid='public.auto_handle_employee_movement'::regproc`);
  expect(rows).toEqual([{ tgname: 'trg_auto_handle_employee_movement', tgenabled: 'O' }]);
});
