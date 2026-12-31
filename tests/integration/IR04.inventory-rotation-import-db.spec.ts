import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { adminDb } from '../support/w05-fixtures';

// 盤點輪盤第一批資料庫層（補丁 185、DEV 遷移 20261230100000）：
//   同步庫存、進度分子分母、匯入與重匯、重算、重新開始一輪、並行、權限、anon／authenticated、大量資料耗時。
// 直接以 service role 呼叫函式。帳號為臨時建立的 irimp-test-*，門市只用 ZT01～ZT04（不碰 0002～0004 示範資料），
// 場次用 2020 年的過去日期。耗時量測的合成資料在單一 DO 區塊內建立，最後丟例外整批還原。
const nodeRequire = createRequire(path.join(process.cwd(), 'package.json'));
const PREFIX = 'irimp-test-';
const TAG = 'ZTT-IR04';
const TABLES = ['store_settings', 'stock', 'stock_syncs', 'cycles', 'imports', 'import_items', 'session_slots', 'maps', 'location_links', 'milestones'].map((t) => `inventory_rotation_${t}`);
type Key = 'mgr' | 'a' | 'b' | 'admin' | 'boss' | 'none';
const ROLE: Record<Key, string | null> = { mgr: 'vue_workspace_invrot_manager', a: 'vue_workspace_invrot_member', b: 'vue_workspace_invrot_member', admin: 'admin', boss: 'vue_workspace_store_manager', none: null };
const CODES = ['ZT01', 'ZT02', 'ZT03', 'ZT04'];

const db = () => adminDb();
const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
const env = (): Record<string, string> => nodeRequire('./tests/support/env-guard.cjs').assertDevEnvironment({ root: process.cwd() }).env;
const client = (key: string) => nodeRequire('@supabase/supabase-js').createClient(env().NEXT_PUBLIC_SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
function must<T>(r: { data: any; error: any }, label: string): T {
  if (r.error) throw new Error(`${label}: ${r.error.message}`);
  return r.data as T;
}

const users = {} as Record<Key, { id: string; email: string; password: string }>;
let stores: string[] = [];
const uid = (k: Key) => users[k].id;
const ids = () => Object.values(users).map((u) => u.id);

const call = (fn: string, args: Record<string, unknown>) => db().rpc(`workspace_inv_rotation_${fn}`, args);
const ok = async (fn: string, args: Record<string, unknown>) => {
  const r = await call(fn, args);
  expect(r.error, `${fn}: ${r.error?.message}`).toBeNull();
  return r.data as any;
};
/** 回傳錯誤代碼（訊息的「|」之前）。 */
const code = async (fn: string, args: Record<string, unknown>) => String((await call(fn, args)).error?.message ?? 'OK').split('|')[0];

const stockRow = (c: string, key: string, qty = 1) => ({ code: c, name: `${TAG} 品 ${c}`, unit: '個', locationRaw: key, locationKey: key, qty });
const ingest = (rows: unknown[], store = 0, force = false) => ({ p_run: '11111111-1111-1111-1111-111111111111', p_store_code: CODES[store], p_rows: rows, p_force: force });
const item = (c: string, key = '1001', diffQty = 0, diffCost = 0, stockAmount = 0) =>
  ({ code: c, name: `${TAG} 品 ${c}`, unit: '個', location1: key, location2: '2027/1/1', locationKey: key, diffQty, diffMemberAmount: diffCost * 2, diffCost, unitCost: 10, stockQty: 1, stockAmount });
const meta = (extra: Record<string, unknown> = {}) => ({
  fileName: `${TAG}.xlsx`, fileSha256: randomBytes(32).toString('hex'), orderNo: null, settled: false,
  startedAt: '2020-03-02T09:00:00+08:00', endedAt: '2020-03-02T17:00:00+08:00', ...extra,
});
const imp = (actor: Key, id: string, version: number, items: unknown[], extra: Record<string, unknown> = {}) =>
  ({ p_actor: uid(actor), p_session_id: id, p_version: version, p_meta: meta(extra), p_items: items });
/** 直接寫入一筆排定場次（函式不允許新增過去日期）。 */
const planned = async (day: string, store = 0, user: Key = 'a') =>
  must<{ id: string }>(await db().from('inventory_rotation_sessions').insert({ store_id: stores[store], plan_date: day, user_id: uid(user), note: TAG }).select('id').single(), '寫入場次').id;
const session = async (id: string) => must<any>(await db().from('inventory_rotation_sessions').select('*').eq('id', id).single(), '讀場次');
const rows = async (table: string, store = 0) => must<any[]>(await db().from(`inventory_rotation_${table}`).select('*').eq('store_id', stores[store]), `讀 ${table}`);
const progress = (store = 0) => ok('store_progress', { p_store_id: stores[store] });
const locations = (p: any) => Object.fromEntries(p.locations.map((l: any) => [l.key, [l.total, l.done]]));
const items = (key: string, store = 0) => ok('location_items', { p_store_id: stores[store], p_key: key });

/** 只清本測試的資料：自己帳號的場次（匯入、儲位隨之 CASCADE）與 ZT01～ZT04 的輪盤資料。 */
async function purge() {
  const list = ids();
  if (!list.length || !stores.length) return;
  must(await db().from('inventory_rotation_sessions').delete().in('user_id', list), '清場次');
  must(await db().from('inventory_rotation_members').delete().in('user_id', list), '清人員');
  for (const t of ['cycles', 'stock', 'stock_syncs', 'store_settings', 'maps', 'location_links']) {
    must(await db().from(`inventory_rotation_${t}`).delete().in('store_id', stores), `清 ${t}`);
  }
  must(await db().from('inventory_rotation_milestones').delete().eq('month', '2099-01-01'), '清里程碑');
  must(await db().from('inventory_rotation_targets').delete().eq('effective_month', '2099-01-01'), '清目標');
  must(await db().from('inventory_rotation_events').delete().in('actor', list), '清紀錄');
  must(await db().from('inventory_rotation_events').delete().in('entity', ['stock', 'map']).in('entity_id', CODES), '清同步紀錄');
}

test.describe('IR04 盤點輪盤匯入與進度（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  const today = taipeiToday();

  test.beforeAll(async () => {
    const found = must<any[]>(await db().from('stores').select('id,store_code').in('store_code', CODES).order('store_code'), '讀門市');
    expect(found).toHaveLength(4);
    stores = found.map((r) => r.id);
    const run = randomBytes(4).toString('hex');
    for (const k of Object.keys(ROLE) as Key[]) {
      const email = `${PREFIX}${run}-${k}@example.test`;
      const password = `${randomBytes(18).toString('base64url')}aA1!`;
      const c = must<any>(await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `IRIMP ${k}` } }), `建帳號 ${k}`);
      users[k] = { id: c.user.id, email, password };
      must(await db().from('profiles').upsert({ id: c.user.id, email, full_name: `IRIMP ${k}`, ...(k === 'admin' ? { role: 'admin' } : {}) }), `profile ${k}`);
      if (ROLE[k]) {
        const role = must<{ id: string }>(await db().from('roles').select('id').eq('code', ROLE[k]!).single(), `讀角色 ${ROLE[k]}`);
        must(await db().from('user_roles').insert({ user_id: c.user.id, role_id: role.id, is_active: true }), `user_roles ${k}`);
      }
    }
  });
  test.afterAll(async () => {
    await purge();
    for (const id of ids()) {
      await db().from('user_roles').delete().eq('user_id', id);
      const d = await db().auth.admin.deleteUser(id);
      if (d.error) console.warn(`刪除測試帳號失敗：${d.error.message}`);
    }
  });
  test.beforeEach(async () => {
    await purge();
    for (const k of ['mgr', 'a', 'b'] as Key[]) await ok('member_save', { p_actor: uid('mgr'), p_user_id: uid(k), p_is_active: true, p_started_on: '2019-01-01', p_ended_on: null, p_version: null });
  });

  test('同步庫存：空陣列與驟減拒絕、排除品項不存、重複執行不變、增修刪', async () => {
    expect(await code('stock_ingest', ingest([]))).toBe('invalid');
    expect(await code('stock_ingest', ingest([stockRow('01000001', '1001'), stockRow('97000001', '1001'), stockRow('50000001', '1001', 0)]))).toBe('invalid');
    expect(await ok('stock_ingest', { ...ingest([stockRow('50000001', '1001')]), p_store_code: 'ZTT-NO-STORE' })).toMatchObject({ skipped: true });
    const base = [stockRow('50000001', '1001'), stockRow('50000002', 'M05'), stockRow('123456', ''), stockRow('50000004', '1002'),
      stockRow('01000001', '1001'), stockRow('98000001', '1001'), stockRow('99000001', '1001'), stockRow('1000002', '1001'), stockRow('50000009', '1001', -1)];
    expect(await ok('stock_ingest', ingest(base))).toMatchObject({ rows: 4, inserted: 4, updated: 0, deleted: 0 });
    expect((await rows('stock')).map((r) => r.product_code).sort()).toEqual(['00123456', '50000001', '50000002', '50000004']);
    expect(await ok('stock_ingest', ingest(base))).toMatchObject({ rows: 4, inserted: 0, updated: 0, deleted: 0 });
    expect(await ok('stock_ingest', ingest([stockRow('50000001', '1005'), stockRow('50000002', 'M05', 3), stockRow('50000005', '1001')]))).toMatchObject({ rows: 3, inserted: 1, updated: 2, deleted: 2 });

    for (const bad of [{ ...stockRow('50000001', 'abc') }, stockRow('50000001', 'A B'), stockRow('50000001', 'Ａ1'), stockRow('50000001', 'X'.repeat(21)),
      { code: '50000001', qty: 1 }, { ...stockRow('50000001', '1001'), qty: 'x' }]) {
      expect(await code('stock_ingest', ingest([bad]))).toBe('invalid');
    }
    expect(await code('stock_ingest', ingest([stockRow('50000001', '1001'), stockRow('50000001', '1002'), stockRow('50000002', '1')]))).toBe('invalid');
    // 3 筆 -> 1 筆不到一半
    expect(await code('stock_ingest', ingest([stockRow('50000001', '1001')]))).toBe('invalid');
    expect(await rows('stock')).toHaveLength(3);
    expect(await ok('stock_ingest', ingest([stockRow('50000001', '1001')], 0, true))).toMatchObject({ rows: 1, deleted: 2 });
    expect((await rows('stock_syncs'))[0]).toMatchObject({ row_count: 1 });

    const both = await Promise.all([1, 2].map(() => call('stock_ingest', ingest([stockRow('50000001', '1001'), stockRow('50000002', '1001')]))));
    expect(both.map((r) => r.error)).toEqual([null, null]);
    expect(await rows('stock')).toHaveLength(2);
  });

  test('匯入與進度：分子分母（已盤但無庫存、換儲位、未設儲位、非四碼代碼、排除品項）、金額', async () => {
    const stock = [stockRow('50000001', '1001'), stockRow('50000002', '1001'), stockRow('50000003', '1001'), stockRow('50000004', 'M05'), stockRow('50000005', ''), stockRow('50000006', '1002')];
    await ok('stock_ingest', ingest(stock));
    expect(await progress()).toMatchObject({ cycle: null, total: 6, done: 0 });
    const s = await planned('2020-03-02');
    const r = await ok('import_save', imp('a', s, 1, [item('50000001', '1001', -1, -10.5, 100), item('50000002', '1001', 2, 30, 200), item('50000007', '1003', 0, 0, 50),
      item('50000004', '9999'), item('97000001', '1001', 5, 999, 999)]));
    expect(r).toMatchObject({ status: 'counted', version: 2, importVersion: 1, cycleNo: 1, rowCount: 5, itemCount: 4, validItems: 4, diffCount: 2 });
    expect([r.netAmount, r.grossAmount, r.stockAmount].map(Number)).toEqual([19.5, 40.5, 350]);
    expect(await session(s)).toMatchObject({ status: 'counted', source: 'import', order_no: null, total_items: 5, valid_items: 4, cycle_id: r.cycleId });

    const p = await progress();
    expect(p).toMatchObject({ total: 7, done: 4, cycle: { id: r.cycleId, cycleNo: 1, startedOn: '2020-03-02' } });
    expect(locations(p)).toEqual({ '1001': [3, 2], 'M05': [1, 1], '': [1, 0], '1002': [1, 0], '1003': [1, 1] });
    expect((await items('1001')).map((i: any) => [i.code, i.counted, i.countedOn])).toEqual([['50000003', false, null], ['50000001', true, '2020-03-02'], ['50000002', true, '2020-03-02']]);
    expect(await items('1003')).toEqual([expect.objectContaining({ code: '50000007', qty: 0, counted: true })]);
    expect((await items('')).map((i: any) => i.code)).toEqual(['50000005']);

    // 同步後換儲位：已盤品項跟著現在的儲位
    await ok('stock_ingest', ingest([stockRow('50000001', '1002'), ...stock.slice(1)]));
    expect(locations(await progress())).toMatchObject({ '1001': [2, 1], '1002': [2, 1] });
    await ok('scope_save', { p_actor: uid('mgr'), p_store_id: stores[0], p_in_scope: true, p_note: TAG, p_version: null });
    const sum = (await ok('progress_summary', {})).find((x: any) => x.storeId === stores[0]);
    expect(sum).toMatchObject({ total: 7, done: 4, cycleNo: 1, startedOn: '2020-03-02' });
    expect(sum.syncedAt).toBeTruthy();
    expect((await ok('progress_summary', {})).find((x: any) => x.storeId === stores[1])).toBeUndefined();
  });

  test('重匯版本、7 天規則、同檔／同單號拒絕、格式錯誤整筆不寫', async () => {
    const s = await planned('2020-03-02');
    const sha = randomBytes(32).toString('hex');
    const first = [item('50000001'), item('50000002')];
    await ok('stock_ingest', ingest([stockRow('50000001', '1001')])); // 有同步過才有進度分母
    await ok('import_save', imp('a', s, 1, first, { fileSha256: sha, orderNo: `${TAG}-1`, settled: true }));
    expect(await code('import_save', imp('a', s, 1, first))).toBe('version_conflict');
    const v2 = await ok('import_save', imp('a', s, 2, [item('50000001'), item('50000003'), item('50000004')], { fileSha256: sha, orderNo: `${TAG}-1`, settled: true }));
    expect(v2).toMatchObject({ version: 3, importVersion: 2, validItems: 3, rowCount: 3 });
    const list = must<any[]>(await db().from('inventory_rotation_imports').select('version_no,is_current,row_count').eq('session_id', s).order('version_no'), '讀匯入');
    expect(list).toEqual([{ version_no: 1, is_current: false, row_count: 2 }, { version_no: 2, is_current: true, row_count: 3 }]);
    expect(await progress()).toMatchObject({ total: 3, done: 3 });

    const other = await planned('2020-03-03', 0, 'b');
    expect(await code('import_save', imp('b', other, 1, first, { fileSha256: sha }))).toBe('duplicate');
    expect(await code('import_save', imp('b', other, 1, first, { orderNo: `${TAG}-1` }))).toBe('duplicate');
    for (const bad of [imp('b', other, 1, []), imp('b', other, 1, [item('50000001'), item('50000001')]), imp('b', other, 1, [item('50000001', 'a b')]),
      imp('b', other, 1, [{ ...item('50000001'), diffQty: 'x' }]), imp('b', other, 1, first, { fileSha256: 'abc' }), imp('b', other, 1, first, { settled: 'no' }),
      imp('b', other, 1, first, { startedAt: null }), imp('b', other, 1, first, { endedAt: '2020-03-01T00:00:00+08:00' })]) {
      expect(await code('import_save', bad)).toBe('invalid');
    }
    expect(await session(other)).toMatchObject({ status: 'planned', row_version: 1, cycle_id: null });
    expect(must<any[]>(await db().from('inventory_rotation_imports').select('id').eq('session_id', other), '讀匯入')).toHaveLength(0);
    const future = await planned('2099-03-02', 1);
    expect(await code('import_save', imp('a', future, 1, first))).toBe('invalid');
    expect(await code('import_save', imp('a', '00000000-0000-0000-0000-000000000000', 1, first))).toBe('not_found');

    // 人工登錄：匯入過的場次主管也不能改
    expect(await code('session_change', { p_actor: uid('mgr'), p_id: s, p_action: 'result', p_version: 3, p_data: { order_no: 'X', total_items: 1, valid_items: 1 } })).toBe('invalid');
    must(await db().from('inventory_rotation_imports').update({ imported_at: new Date(Date.now() - 9 * 86_400_000).toISOString() }).eq('session_id', s), '改匯入時間');
    expect(await code('import_save', imp('a', s, 3, first))).toBe('forbidden');
    expect((await ok('import_save', imp('mgr', s, 3, first))).importVersion).toBe(3);
  });

  test('從沒同步過庫存：沒有分母，不可顯示 100%', async () => {
    await ok('scope_save', { p_actor: uid('mgr'), p_store_id: stores[0], p_in_scope: true, p_note: TAG, p_version: null });
    const s = await planned('2020-03-02');
    const r = await ok('import_save', imp('a', s, 1, [item('50000001'), item('50000002')]));
    const summary = async () => (await ok('progress_summary', {})).find((x: any) => x.storeId === stores[0]);
    expect(await progress()).toMatchObject({ syncedAt: null, total: 0, done: 0, locations: [] });
    expect(await items('1001')).toEqual([]);
    expect(await summary()).toMatchObject({ syncedAt: null, total: 0, done: 0 });
    // 重新開始一輪：不知道分母，結束快照留空
    const next = await ok('restart_cycle', { p_actor: uid('mgr'), p_store_id: stores[0], p_cycle_id: r.cycleId, p_note: TAG });
    expect(next.closed).toMatchObject({ total: null, done: null });
    expect((await rows('cycles')).find((c) => c.cycle_no === 1)).toMatchObject({ end_total: null, end_done: null });
    await ok('stock_ingest', ingest([stockRow('50000001', '1001')]));
    expect(await summary()).toMatchObject({ total: 1, done: 0 });
  });

  test('匯錯場次：主管作廢後回到排定中、原檔可匯到正確場次；被取代的舊版不擋', async () => {
    await ok('stock_ingest', ingest([stockRow('50000001', '1001'), stockRow('50000002', '1001'), stockRow('50000003', '1001')]));
    const sha = randomBytes(32).toString('hex');
    const wrong = await planned('2020-03-02');
    const right = await planned('2020-03-09', 0, 'b');
    const file = [item('50000001'), item('50000002')];
    await ok('import_save', imp('a', wrong, 1, file, { fileSha256: sha, orderNo: `${TAG}-V`, settled: true }));
    expect(await code('import_save', imp('b', right, 1, file, { fileSha256: sha }))).toBe('duplicate');
    const voidArgs = (actor: Key, version: number, reason: string | null = TAG, id = wrong) => ({ p_actor: uid(actor), p_session_id: id, p_version: version, p_reason: reason });
    expect(await code('import_void', voidArgs('a', 2))).toBe('forbidden');
    expect(await code('import_void', voidArgs('mgr', 2, ' '))).toBe('invalid');
    expect(await code('import_void', voidArgs('mgr', 1))).toBe('version_conflict');
    expect(await code('import_void', voidArgs('mgr', 1, TAG, right))).toBe('invalid');
    expect(await ok('import_void', voidArgs('mgr', 2))).toMatchObject({ status: 'planned', version: 3 });
    expect(await session(wrong)).toMatchObject({ status: 'planned', source: null, order_no: null, total_items: null, valid_items: null, cycle_id: null, reason: TAG });
    expect(await progress()).toMatchObject({ total: 3, done: 0 });
    expect(await ok('import_save', imp('b', right, 1, file, { fileSha256: sha, orderNo: `${TAG}-V`, settled: true }))).toMatchObject({ validItems: 2 });
    expect(await progress()).toMatchObject({ done: 2 });
    // 版本紀錄保留；原場次之後匯別的檔從第 2 版起
    expect((await ok('import_save', imp('a', wrong, 3, [item('50000003')], { fileSha256: sha.replace(/./, sha[0] === 'a' ? 'b' : 'a') }))).importVersion).toBe(2);
    // 被取代的舊版本不擋原檔匯到別場
    const old = randomBytes(32).toString('hex');
    const x = await planned('2020-03-16');
    const y = await planned('2020-03-23');
    await ok('import_save', imp('a', x, 1, [item('50000001')], { fileSha256: old }));
    await ok('import_save', imp('a', x, 2, [item('50000002')]));
    expect(await code('import_save', imp('a', y, 1, [item('50000001')], { fileSha256: old }))).toBe('OK');
  });

  test('較早的場次後來才匯入：同輪各場有效項數重算，第 1 輪起日往前移', async () => {
    const late = await planned('2020-03-10');
    expect((await ok('import_save', imp('a', late, 1, [item('50000001'), item('50000002'), item('50000003'), item('01000001')]))).validItems).toBe(3);
    const early = await planned('2020-03-03', 0, 'b');
    const r = await ok('import_save', imp('b', early, 1, [item('50000001'), item('50000004')]));
    expect(r).toMatchObject({ validItems: 2, cycleNo: 1 });
    expect(await session(late)).toMatchObject({ valid_items: 2, total_items: 4, row_version: 2 });
    expect((await rows('cycles'))[0]).toMatchObject({ started_on: '2020-03-03' });
    // 重匯拿掉品項：另一場的有效項數要加回來
    await ok('import_save', imp('b', early, 2, [item('50000004')]));
    expect((await session(late)).valid_items).toBe(3);
  });

  test('重新開始一輪：版本衝突、結算、歸零、舊紀錄保留、晚匯歸舊輪', async () => {
    await ok('stock_ingest', ingest([stockRow('50000001', '1001'), stockRow('50000002', '1001')]));
    const s = await planned('2020-03-02');
    const r = await ok('import_save', imp('a', s, 1, [item('50000001'), item('50000009')]));
    const restart = (cycle: string | null, actor: Key = 'mgr') => ({ p_actor: uid(actor), p_store_id: stores[0], p_cycle_id: cycle, p_note: TAG });
    expect(await code('restart_cycle', restart(r.cycleId, 'a'))).toBe('forbidden');
    expect(await code('restart_cycle', restart(null))).toBe('version_conflict');
    const next = await ok('restart_cycle', restart(r.cycleId));
    expect(next).toMatchObject({ cycleNo: 2, startedOn: today, closed: { cycleId: r.cycleId, total: 3, done: 2 } });
    expect(await code('restart_cycle', restart(r.cycleId))).toBe('version_conflict');
    expect(await progress()).toMatchObject({ total: 2, done: 0, cycle: { cycleNo: 2 } });
    const cycles = (await rows('cycles')).sort((x, y) => x.cycle_no - y.cycle_no);
    expect(cycles[0]).toMatchObject({ end_total: 3, end_done: 2, ended_by: uid('mgr') });
    expect(await session(s)).toMatchObject({ status: 'counted', cycle_id: r.cycleId, valid_items: 2 });

    // 日期早於現行輪的場次後來才匯入 → 歸舊輪；舊場次重匯不換輪；今天的場次歸新輪
    const lateOld = await planned('2020-03-05', 0, 'b');
    expect(await ok('import_save', imp('b', lateOld, 1, [item('50000001'), item('50000002')]))).toMatchObject({ cycleNo: 1, validItems: 1 });
    expect((await ok('import_save', imp('a', s, 2, [item('50000001')]))).cycleNo).toBe(1);
    const nowSession = await planned(today, 0, 'a');
    expect(await ok('import_save', imp('a', nowSession, 1, [item('50000001')]))).toMatchObject({ cycleNo: 2, validItems: 1 });
    expect(await progress()).toMatchObject({ total: 2, done: 1 });

    const twice = await Promise.all([1, 2].map(() => call('restart_cycle', restart(next.cycleId))));
    expect(twice.filter((x) => !x.error)).toHaveLength(1);
    expect(twice.find((x) => x.error)!.error!.message).toContain('version_conflict|');
    expect(await rows('cycles')).toHaveLength(3);
  });

  test('並行匯入：同場同版本只成功一次、同檔只能進一場、同店兩場有效項數不重複計', async () => {
    const s = await planned('2020-03-02');
    const same = await Promise.all([1, 2].map(() => call('import_save', imp('a', s, 1, [item('50000001')]))));
    expect(same.filter((r) => !r.error)).toHaveLength(1);
    expect(same.find((r) => r.error)!.error!.message).toContain('version_conflict|');

    const sha = randomBytes(32).toString('hex');
    const two = [await planned('2020-03-03'), await planned('2020-03-02', 1)];
    const dup = await Promise.all(two.map((id) => call('import_save', imp('a', id, 1, [item('50000001')], { fileSha256: sha }))));
    expect(dup.filter((r) => !r.error)).toHaveLength(1);
    expect(dup.find((r) => r.error)!.error!.message).toContain('duplicate|');

    const list = [await planned('2020-03-04'), await planned('2020-03-05', 0, 'b')];
    const par = await Promise.all(list.map((id, i) => call('import_save', imp(i ? 'b' : 'a', id, 1, [item('50000010'), item('50000011')]))));
    expect(par.map((r) => r.error)).toEqual([null, null]);
    expect([(await session(list[0])).valid_items, (await session(list[1])).valid_items]).toEqual([2, 0]);
    expect(await rows('cycles')).toHaveLength(1);
  });

  test('選儲位、列入設定、里程碑、每週目標、儲位圖、過期改期帶著儲位', async () => {
    const s = await planned('2099-03-02');
    const slots = (keys: unknown, version: number, actor: Key = 'a') => ({ p_actor: uid(actor), p_session_id: s, p_keys: keys, p_version: version });
    expect(await ok('slots_save', slots(['1001', 'M05', '', '1001'], 1))).toMatchObject({ version: 2, count: 3 });
    expect(await code('slots_save', slots(['1001'], 1))).toBe('version_conflict');
    expect(await code('slots_save', slots(['a b'], 2))).toBe('invalid');
    expect(await code('slots_save', slots([null], 2))).toBe('invalid');
    expect(await code('slots_save', slots(['1001'], 2, 'b'))).toBe('forbidden');
    expect(await ok('slots_save', slots(['1002'], 2, 'mgr'))).toMatchObject({ version: 3, count: 1 });

    const old = await planned('2020-03-02', 1);
    await ok('slots_save', { p_actor: uid('a'), p_session_id: old, p_keys: ['1001', '1002'], p_version: 1 });
    const moved = await ok('session_change', { p_actor: uid('a'), p_id: old, p_action: 'move', p_version: 2, p_data: { plan_date: '2099-03-09', reason: TAG } });
    expect(must<any[]>(await db().from('inventory_rotation_session_slots').select('location_key').eq('session_id', moved.movedTo), '讀儲位')).toHaveLength(2);
    expect(await code('slots_save', { p_actor: uid('a'), p_session_id: old, p_keys: [], p_version: 3 })).toBe('invalid');

    const scope = (v: number | null, inScope = false) => ({ p_actor: uid('mgr'), p_store_id: stores[0], p_in_scope: inScope, p_note: TAG, p_version: v });
    expect((await ok('scope_save', scope(null, true))).version).toBe(1);
    expect(await code('scope_save', scope(null))).toBe('version_conflict');
    expect(await ok('scope_save', scope(1))).toMatchObject({ inScope: false, version: 2 });

    const mile = (v: number | null, min = 10, goal = 20) => ({ p_actor: uid('mgr'), p_month: '2099-01-01', p_min: min, p_goal: goal, p_version: v });
    expect(await ok('milestone_save', mile(null))).toMatchObject({ month: '2099-01', version: 1 });
    expect(await code('milestone_save', mile(null))).toBe('version_conflict');
    expect(await code('milestone_save', mile(1, 30, 20))).toBe('invalid');
    expect((await ok('milestone_save', mile(1, 15, 25))).version).toBe(2);
    await ok('target_save', { p_actor: uid('mgr'), p_month: '2099-01-01', p_outing_days_per_week: 4, p_stores_per_day: 2, p_min_items: 200, p_daily_min_items: 600, p_daily_goal_items: 700, p_close_workdays: 5, p_version: null });

    const map = { p_store_code: 'ZT01', p_pages: [{ title: `${TAG} 1F`, mapYear: 2026, source: TAG, h: 700, cells: [['1001', 0, 0, 10, 10]] }, { title: `${TAG} 2F`, h: 500 }], p_links: [{ key: 'M05', cell: '1001', matched: 3, total: 4 }] };
    expect(await ok('map_import', map)).toMatchObject({ pages: 2, links: 1 });
    expect((await rows('maps')).sort((x, y) => x.page_no - y.page_no)[0]).toMatchObject({ page_no: 1, map_year: 2026, data: { h: 700, cells: [['1001', 0, 0, 10, 10]] } });
    expect(await ok('map_import', { ...map, p_pages: [map.p_pages[1]], p_links: [] })).toMatchObject({ pages: 1, links: 0 });
    expect(await rows('maps')).toHaveLength(1);
    expect(await code('map_import', { ...map, p_pages: [] })).toBe('invalid');
    expect(await code('map_import', { ...map, p_links: [map.p_links[0], map.p_links[0]] })).toBe('invalid');
    expect(await rows('maps')).toHaveLength(1);
    expect(await ok('map_import', { ...map, p_store_code: 'ZTT-NO-STORE' })).toMatchObject({ skipped: true });
  });

  test('權限：店長、沒勾碼的管理員、無角色一律 forbidden；盤點人員只能匯入自己的場次', async () => {
    const s = await planned('2020-03-02');
    for (const k of ['boss', 'admin', 'none'] as Key[]) {
      const p_actor = uid(k);
      const calls: [string, Record<string, unknown>][] = [
        ['import_save', imp(k, s, 1, [item('50000001')])],
        ['slots_save', { p_actor, p_session_id: s, p_keys: ['1001'], p_version: 1 }],
        ['scope_save', { p_actor, p_store_id: stores[0], p_in_scope: true, p_note: TAG, p_version: null }],
        ['restart_cycle', { p_actor, p_store_id: stores[0], p_cycle_id: null, p_note: TAG }],
        ['import_void', { p_actor, p_session_id: '00000000-0000-0000-0000-000000000000', p_version: 1, p_reason: TAG }],
        ['milestone_save', { p_actor, p_month: '2099-01-01', p_min: 1, p_goal: 2, p_version: null }],
        ['target_save', { p_actor, p_month: '2099-01-01', p_outing_days_per_week: 4, p_stores_per_day: 2, p_min_items: 200, p_daily_min_items: 600, p_daily_goal_items: 700, p_close_workdays: 5, p_version: null }],
      ];
      for (const [fn, args] of calls) expect(await code(fn, args), `${k} ${fn}`).toBe('forbidden');
    }
    expect(await code('import_save', imp('b', s, 1, [item('50000001')]))).toBe('forbidden');
    expect((await ok('import_save', imp('a', s, 1, [item('50000001')]))).status).toBe('counted');
  });

  test('anon 與 authenticated：新資料表與函式全部無法讀寫', async () => {
    const anonKey = env().NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const authed = client(anonKey);
    expect((await authed.auth.signInWithPassword({ email: users.mgr.email, password: users.mgr.password })).error).toBeNull();
    const zero = '00000000-0000-0000-0000-000000000000';
    for (const [name, c] of [['anon', client(anonKey)], ['authenticated', authed]] as const) {
      for (const t of TABLES) {
        expect((await c.from(t).select('*').limit(1)).error, `${name} select ${t}`).not.toBeNull();
        expect((await c.from(t).insert({})).error?.message, `${name} insert ${t}`).toMatch(/permission denied/i);
      }
      const calls: [string, Record<string, unknown>][] = [
        ['stock_ingest', ingest([stockRow('50000001', '1001')])],
        ['progress_summary', {}],
        ['store_progress', { p_store_id: stores[0] }],
        ['location_items', { p_store_id: stores[0], p_key: '' }],
        ['scope_save', { p_actor: uid('mgr'), p_store_id: stores[0], p_in_scope: true }],
        ['restart_cycle', { p_actor: uid('mgr'), p_store_id: stores[0], p_cycle_id: null }],
        ['import_void', { p_actor: uid('mgr'), p_session_id: zero, p_version: 1, p_reason: TAG }],
        ['slots_save', { p_actor: uid('mgr'), p_session_id: zero, p_keys: [], p_version: 1 }],
        ['import_save', imp('mgr', zero, 1, [item('50000001')])],
        ['milestone_save', { p_actor: uid('mgr'), p_month: '2099-01-01', p_min: 1, p_goal: 2 }],
        ['map_import', { p_store_code: 'ZT01', p_pages: [{}], p_links: [] }],
        ['items', { p_store_id: stores[0], p_cycle_id: null }],
        ['recount', { p_cycle_id: zero }],
        ['can', { p_actor: uid('mgr'), p_cap: 'manage' }],
      ];
      for (const [fn, args] of calls) {
        expect((await c.rpc(`workspace_inv_rotation_${fn}`, args)).error?.message ?? 'OK', `${name} ${fn}`).toMatch(/permission denied|Could not find/i);
      }
    }
  });

  test('耗時：同步 2,800 筆要在 8 秒內；匯入 5,000 列；46 店約 10 萬筆的進度摘要要在 3 秒內', async () => {
    test.setTimeout(300_000);
    const many = Array.from({ length: 2800 }, (_, i) => stockRow(String(50_000_000 + i), String(1001 + (i % 90))));
    const timed = async (label: string, fn: () => Promise<unknown>) => {
      const t = Date.now();
      await fn();
      const ms = Date.now() - t;
      console.log(`耗時（含網路）${label}: ${ms} ms`);
      return ms;
    };
    expect(await timed('stock_ingest 2800 筆首次', () => ok('stock_ingest', ingest(many)))).toBeLessThan(8000);
    expect(await timed('stock_ingest 2800 筆重跑', () => ok('stock_ingest', ingest(many)))).toBeLessThan(8000);
    const s = await planned('2020-03-02');
    await timed('import_save 5000 列', () => ok('import_save', imp('a', s, 1, Array.from({ length: 5000 }, (_, i) => item(String(50_000_000 + i))))));
    await timed('store_progress（2800 庫存＋已盤 5000）', () => progress());

    // 整段在一個 DO 區塊（單一交易）：建 46 間臨時門市、每店 2,200 筆庫存、其中 3 場匯入共 1,500 項，量完丟例外全部還原。
    const sql = `DO $t$
DECLARE v_store uuid; v_cycle uuid; v_session uuid; v_import uuid; t0 timestamptz; v_summary_ms numeric; v_one_ms numeric; v_n integer; v_rows bigint;
BEGIN
  FOR i IN 1..46 LOOP
    INSERT INTO public.stores (store_code, store_name) VALUES ('ZTT-T' || i, 'ZTT-IR04 耗時') RETURNING id INTO v_store;
    INSERT INTO public.inventory_rotation_store_settings (store_id, in_scope) VALUES (v_store, true);
    INSERT INTO public.inventory_rotation_stock_syncs (store_id, row_count) VALUES (v_store, 2200);
    INSERT INTO public.inventory_rotation_stock (store_id, product_code, location_key, qty)
    SELECT v_store, (50000000 + g)::text, (1001 + g % 90)::text, 1 FROM generate_series(1, 2200) g;
    INSERT INTO public.inventory_rotation_cycles (store_id, cycle_no, started_on) VALUES (v_store, 1, '2020-01-01') RETURNING id INTO v_cycle;
    FOR j IN 0..2 LOOP
      INSERT INTO public.inventory_rotation_sessions (store_id, plan_date, user_id, status, source, total_items, valid_items, cycle_id)
      VALUES (v_store, DATE '2020-02-01' + j, '${uid('a')}', 'counted', 'import', 500, 500, v_cycle) RETURNING id INTO v_session;
      INSERT INTO public.inventory_rotation_imports (session_id, version_no, file_name, file_sha256, settled, row_count, item_count, diff_count, net_amount, gross_amount, stock_amount)
      VALUES (v_session, 1, 'ZTT-IR04', md5(v_session::text), false, 500, 500, 0, 0, 0, 0) RETURNING id INTO v_import;
      INSERT INTO public.inventory_rotation_import_items (import_id, product_code, location_key, excluded)
      SELECT v_import, (50000000 + j * 500 + g)::text, '1001', false FROM generate_series(1, 500) g;
    END LOOP;
  END LOOP;
  ANALYZE public.inventory_rotation_stock;
  ANALYZE public.inventory_rotation_import_items;
  SELECT count(*) INTO v_rows FROM public.inventory_rotation_stock;
  t0 := clock_timestamp();
  SELECT jsonb_array_length(public.workspace_inv_rotation_progress_summary()) INTO v_n;
  v_summary_ms := extract(epoch FROM clock_timestamp() - t0) * 1000;
  t0 := clock_timestamp();
  PERFORM public.workspace_inv_rotation_store_progress(v_store);
  v_one_ms := extract(epoch FROM clock_timestamp() - t0) * 1000;
  RAISE EXCEPTION 'TIMING stores=% rows=% summary_ms=% store_ms=%', v_n, v_rows, round(v_summary_ms), round(v_one_ms);
END $t$;`;
    env(); // 確認是 DEV
    const file = path.join(os.tmpdir(), `ir04-timing-${randomBytes(4).toString('hex')}.sql`);
    writeFileSync(file, sql);
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `supabase db query --linked --file '${file}'`], { encoding: 'utf8', timeout: 240_000 });
    const m = `${r.stdout}${r.stderr}`.match(/TIMING stores=(\d+) rows=(\d+) summary_ms=(\d+) store_ms=(\d+)/);
    expect(m, `${r.stdout}${r.stderr}`.slice(0, 800)).not.toBeNull();
    console.log(`資料庫端耗時 ${m![0]}`);
    expect(Number(m![1])).toBeGreaterThanOrEqual(46);
    expect(Number(m![2])).toBeGreaterThan(100_000);
    expect(Number(m![3])).toBeLessThan(3000);
  });
});
