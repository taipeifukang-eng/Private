import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { adminDb } from '../support/w05-fixtures';

// 盤點輪盤資料庫層（補丁 176／177、DEV 遷移 20261228100000／20261228110000）：
//   權限、版本衝突、排程凍結、並行支援日、責任門市交接、同店同日唯一、anon／authenticated 無法存取。
// 第一批（185）套用後的規則：target_save 改每週目標、人工登錄結果限主管（見 IR04 的匯入流程）。
// 直接以 service role 呼叫函式。帳號為臨時建立的 irdb-test-*（掛 DEV 測試角色），門市只用 ZT01～ZT04，
// 排程用遠期日期（2099 年）與「今天」；測後依自己的帳號清除。
const nodeRequire = createRequire(path.join(process.cwd(), 'package.json'));
const PREFIX = 'irdb-test-';
const TAG = 'ZTT-IR01';
const TABLES = ['inventory_rotation_members', 'inventory_rotation_store_assignments', 'inventory_rotation_targets', 'inventory_rotation_support_days', 'inventory_rotation_sessions', 'inventory_rotation_day_notes', 'inventory_rotation_events'];
type Key = 'mgr' | 'a' | 'b' | 'outsider' | 'none';
const ROLE: Record<Key, string | null> = { mgr: 'vue_workspace_invrot_manager', a: 'vue_workspace_invrot_member', b: 'vue_workspace_invrot_member', outsider: 'vue_workspace_invrot_member', none: null };

const db = () => adminDb();
const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
/** 2099-03 起的第 n 個平日／週末（沒有已發布年曆，只看週六日）。 */
const day2099 = (n: number, weekend = false) => {
  let d = '2099-03-01';
  for (let i = 0; ; d = addDays(d, 1)) if (isWeekend(d) === weekend && i++ === n) return d;
};

function env(): Record<string, string> {
  return nodeRequire('./tests/support/env-guard.cjs').assertDevEnvironment({ root: process.cwd() }).env;
}
function client(key: string) {
  const { createClient } = nodeRequire('@supabase/supabase-js');
  return createClient(env().NEXT_PUBLIC_SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
function must<T = any>(r: { data: any; error: any }, label: string): T {
  if (r.error) throw new Error(`${label}：${r.error.message}`);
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

const create = (actor: Key, day: string, store = 0, user: Key | null = null) => ({ p_actor: uid(actor), p_user_id: user ? uid(user) : null, p_store_id: stores[store], p_plan_date: day, p_note: TAG });
const change = (actor: Key, id: string, action: string, version: number, data: Record<string, unknown> = {}) => ({ p_actor: uid(actor), p_id: id, p_action: action, p_version: version, p_data: data });
const support = (actor: Key, day: string, fraction = 1, user: Key | null = null) => ({ p_actor: uid(actor), p_user_id: user ? uid(user) : null, p_day: day, p_fraction: fraction, p_reason_type: 'leave', p_note: TAG });
const decide = (actor: Key, id: string, action: string, version: number) => ({ p_actor: uid(actor), p_id: id, p_action: action, p_note: null, p_version: version });
const assign = (user: Key, list: number[], from: string, confirm = false, actor: Key = 'mgr') => ({ p_actor: uid(actor), p_user_id: uid(user), p_store_ids: list.map((i) => stores[i]), p_effective_from: from, p_confirm: confirm });
const result = (order: string, total = 260, valid = 230, extra: Record<string, unknown> = {}) => ({ order_no: order, total_items: total, valid_items: valid, ...extra });
const session = async (id: string) => must(await db().from('inventory_rotation_sessions').select('*').eq('id', id).single(), '讀場次');
const assignments = async () => must<any[]>(await db().from('inventory_rotation_store_assignments').select('*').in('user_id', ids()).order('effective_from'), '讀指派');
/** 直接寫入一筆過去的排定場次（函式不允許新增過去日期）。 */
const insertPast = async (user: Key, day: string, store = 0) =>
  must<{ id: string }>(await db().from('inventory_rotation_sessions').insert({ store_id: stores[store], plan_date: day, user_id: uid(user), note: TAG }).select('id').single(), '寫入過去場次').id;

/** 清掉本測試帳號的輪盤資料（含 2099-01 測試目標與操作紀錄）。 */
async function purge() {
  const list = ids();
  if (!list.length) return;
  must(await db().from('inventory_rotation_sessions').delete().in('user_id', list), '清場次');
  must(await db().from('inventory_rotation_members').delete().in('user_id', list), '清人員'); // 指派、支援日、原因 cascade
  must(await db().from('inventory_rotation_targets').delete().eq('effective_month', '2099-01-01'), '清目標');
  must(await db().from('inventory_rotation_events').delete().in('actor', list), '清紀錄');
}

async function seedMembers() {
  for (const k of ['mgr', 'a', 'b'] as Key[]) await ok('member_save', { p_actor: uid('mgr'), p_user_id: uid(k), p_is_active: true, p_started_on: '2026-01-01', p_ended_on: null, p_version: null });
}

test.describe('IR01 盤點輪盤（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  const today = taipeiToday();

  test.beforeAll(async () => {
    const rows = must<any[]>(await db().from('stores').select('id,store_code').in('store_code', ['ZT01', 'ZT02', 'ZT03', 'ZT04']).order('store_code'), '讀門市');
    expect(rows).toHaveLength(4);
    stores = rows.map((r) => r.id);
    const run = randomBytes(4).toString('hex');
    for (const k of Object.keys(ROLE) as Key[]) {
      const email = `${PREFIX}${run}-${k}@example.test`;
      const password = `${randomBytes(18).toString('base64url')}aA1!`;
      const c = must<any>(await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `IRDB ${k}` } }), `建帳號 ${k}`);
      users[k] = { id: c.user.id, email, password };
      must(await db().from('profiles').upsert({ id: c.user.id, email, full_name: `IRDB ${k}` }), `profile ${k}`);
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
    await seedMembers();
  });

  test('權限：沒有權限的人全部拒絕；盤點人員只能寫自己的；沒被設為盤點人員回 forbidden', async () => {
    const d = day2099(0);
    expect(await code('session_create', create('none', d))).toBe('forbidden');
    expect(await code('support_save', support('none', d))).toBe('forbidden');
    expect(await code('day_note_save', { p_actor: uid('none'), p_user_id: null, p_day: d, p_reason: TAG, p_version: null })).toBe('forbidden');
    expect(await code('session_create', { ...create('a', d), p_actor: null })).toBe('forbidden');
    for (const actor of ['a', 'none'] as Key[]) {
      expect(await code('member_save', { p_actor: uid(actor), p_user_id: uid('a'), p_is_active: false, p_started_on: '2027-01-01', p_ended_on: null, p_version: 1 })).toBe('forbidden');
      expect(await code('assign_stores', assign('a', [0], d, false, actor))).toBe('forbidden');
      expect(await code('target_save', { p_actor: uid(actor), p_month: '2099-01-01', p_outing_days_per_week: 4, p_stores_per_day: 2, p_min_items: 200, p_daily_min_items: 600, p_daily_goal_items: 700, p_close_workdays: 5, p_version: null })).toBe('forbidden');
    }
    expect(await code('session_create', create('a', d, 0, 'b'))).toBe('forbidden');
    expect(await code('support_save', support('a', d, 1, 'b'))).toBe('forbidden');
    const bad = await call('session_create', create('outsider', d));
    expect(bad.error?.message).toContain('您還沒被設為盤點人員');
    const own = await ok('session_create', create('a', d));
    expect(await code('session_change', change('b', own.id, 'cancel', 1))).toBe('forbidden');
    expect(await code('session_change', change('a', own.id, 'closing', 1, { is_closing: true }))).toBe('forbidden');
    // 主管可替任何盤點人員排程、修改
    const other = await ok('session_create', create('mgr', d, 1, 'b'));
    await ok('session_change', change('mgr', other.id, 'closing', 1, { is_closing: true }));
    expect((await session(other.id)).is_closing).toBe(true);
    // 停用的盤點人員不能再寫自己的
    await ok('member_save', { p_actor: uid('mgr'), p_user_id: uid('a'), p_is_active: false, p_started_on: '2027-01-01', p_ended_on: null, p_version: 1 });
    expect(await code('session_change', change('a', own.id, 'cancel', 1))).toBe('forbidden');
  });

  test('版本衝突與格式：人員、目標、場次', async () => {
    const member = (p_version: number | null, p_ended_on: string | null = null) => ({ p_actor: uid('mgr'), p_user_id: uid('a'), p_is_active: true, p_started_on: '2027-01-01', p_ended_on, p_version });
    expect(await code('member_save', member(null))).toBe('version_conflict');
    expect(await code('member_save', member(9))).toBe('version_conflict');
    expect(await code('member_save', member(1, '2026-01-01'))).toBe('invalid');
    expect((await ok('member_save', member(1))).version).toBe(2);
    const target = (p_version: number | null, extra: Record<string, unknown> = {}) => ({ p_actor: uid('mgr'), p_month: '2099-01-01', p_outing_days_per_week: 4, p_stores_per_day: 2, p_min_items: 200, p_daily_min_items: 600, p_daily_goal_items: 700, p_close_workdays: 5, p_version, ...extra });
    expect(await code('target_save', target(1))).toBe('version_conflict');
    expect((await ok('target_save', target(null))).version).toBe(1);
    expect(await code('target_save', target(null))).toBe('version_conflict');
    expect((await ok('target_save', target(1, { p_outing_days_per_week: 5 }))).version).toBe(2);
    expect(await code('target_save', target(2, { p_month: '2099-01-02' }))).toBe('invalid');
    expect(await code('target_save', target(2, { p_outing_days_per_week: 8 }))).toBe('invalid');
    expect(await code('target_save', target(2, { p_daily_goal_items: 500 }))).toBe('invalid');
    const seed = must<any>(await db().from('inventory_rotation_targets').select('*').eq('effective_month', '2027-01-01').single(), '讀預設目標');
    expect(seed).toBeTruthy();
    const s = await ok('session_create', create('a', day2099(0)));
    expect(await code('session_change', change('a', s.id, 'cancel', 2))).toBe('version_conflict');
    expect(await code('session_change', change('a', s.id, 'move', 1, { plan_date: 'abc' }))).toBe('invalid');
    expect(await code('session_change', change('a', s.id, 'nope', 1))).toBe('invalid');
    expect(await code('session_change', change('a', '00000000-0000-0000-0000-000000000000', 'cancel', 1))).toBe('not_found');
  });

  test('同店同日唯一（含並行）；取消後可重排；不可新增過去日期；今天標記當天新增', async () => {
    const d = day2099(1);
    const both = await Promise.all([call('session_create', create('a', d)), call('session_create', create('b', d))]);
    expect(both.filter((r) => !r.error)).toHaveLength(1);
    expect(both.find((r) => r.error)!.error!.message).toContain('duplicate|');
    const winner = both.findIndex((r) => !r.error);
    const id = (both[winner].data as any).id;
    await ok('session_change', change(winner === 0 ? 'a' : 'b', id, 'cancel', 1));
    expect((await session(id)).status).toBe('cancelled');
    await ok('session_create', create('b', d));
    expect(await code('session_create', create('a', addDays(today, -1)))).toBe('invalid');
    expect(await code('session_create', create('mgr', addDays(today, -1), 1, 'a'))).toBe('invalid');
    expect((await ok('session_create', create('a', today, 2))).sameDayAdded).toBe(true);
    expect((await ok('session_create', create('a', d, 3))).sameDayAdded).toBe(false);
  });

  test('排程凍結：未來直接改期／取消；今天或以前改期、取消都記 missed 且必填原因', async () => {
    const f = await ok('session_create', create('a', day2099(2)));
    const moved = await ok('session_change', change('a', f.id, 'move', 1, { plan_date: day2099(3) }));
    expect(moved).toMatchObject({ status: 'planned', version: 2, movedTo: null });
    expect((await session(f.id)).plan_date).toBe(day2099(3));

    const past = await insertPast('a', addDays(today, -3), 1);
    expect(await code('session_change', change('a', past, 'move', 1, { plan_date: today }))).toBe('invalid');
    expect(await code('session_change', change('a', past, 'move', 1, { plan_date: addDays(today, -1), reason: TAG }))).toBe('invalid');
    expect(await code('session_change', change('a', past, 'cancel', 1))).toBe('invalid');
    const m = await ok('session_change', change('a', past, 'move', 1, { plan_date: today, reason: `${TAG} 臨時有事` }));
    expect(m.status).toBe('missed');
    expect(await session(past)).toMatchObject({ status: 'missed', reason: `${TAG} 臨時有事`, moved_to: m.movedTo, plan_date: addDays(today, -3) });
    expect(await session(m.movedTo)).toMatchObject({ status: 'planned', plan_date: today, is_same_day_added: true });

    // 今天的場次取消也算 missed
    const c = await ok('session_change', change('a', m.movedTo, 'cancel', 1, { reason: TAG }));
    expect(c.status).toBe('missed');
    // missed 不能再改
    expect(await code('session_change', change('a', m.movedTo, 'cancel', 2, { reason: TAG }))).toBe('invalid');
    // 改期撞到已排的日子：整個交易回滾，原場次維持 planned
    await ok('session_create', create('b', today, 2));
    const past2 = await insertPast('a', addDays(today, -2), 2);
    expect(await code('session_change', change('a', past2, 'move', 1, { plan_date: today, reason: TAG }))).toBe('duplicate');
    expect(await session(past2)).toMatchObject({ status: 'planned', row_version: 1 });
  });

  test('登錄結果：只有主管可以人工登錄；日期、欄位、單號唯一、超過 7 天要原因、收尾場只有主管', async () => {
    const future = await ok('session_create', create('a', day2099(4)));
    expect(await code('session_change', change('mgr', future.id, 'result', 1, result(`${TAG}-1`)))).toBe('invalid');
    const s = await ok('session_create', create('a', today, 1));
    expect(await code('session_change', change('a', s.id, 'result', 1, result(`${TAG}-1`)))).toBe('forbidden');
    expect(await code('session_change', change('mgr', s.id, 'result', 1, { order_no: `${TAG}-1` }))).toBe('invalid');
    expect(await code('session_change', change('mgr', s.id, 'result', 1, result(`${TAG}-1`, 100, 101)))).toBe('invalid');
    expect(await code('session_change', change('a', s.id, 'closing', 1, { is_closing: true }))).toBe('forbidden');
    expect((await ok('session_change', change('mgr', s.id, 'result', 1, result(`${TAG}-1`)))).status).toBe('counted');
    expect(await session(s.id)).toMatchObject({ status: 'counted', order_no: `${TAG}-1`, total_items: 260, valid_items: 230, source: 'manual', row_version: 2 });
    expect(await code('session_change', change('a', s.id, 'cancel', 2, { reason: TAG }))).toBe('invalid');
    await ok('session_change', change('mgr', s.id, 'result', 2, result(`${TAG}-1`, 270, 240)));

    const old = await insertPast('a', addDays(today, -1), 1);
    expect(await code('session_change', change('mgr', old, 'result', 1, result(`${TAG}-1`)))).toBe('duplicate');
    await ok('session_change', change('mgr', old, 'result', 1, result(`${TAG}-2`)));

    must(await db().from('inventory_rotation_sessions').update({ counted_at: new Date(Date.now() - 10 * 86_400_000).toISOString() }).eq('id', s.id), '改登錄時間');
    expect(await code('session_change', change('a', s.id, 'result', 3, result(`${TAG}-1`)))).toBe('forbidden');
    expect(await code('session_change', change('mgr', s.id, 'result', 3, result(`${TAG}-1`)))).toBe('invalid');
    await ok('session_change', change('mgr', s.id, 'result', 3, result(`${TAG}-1`, 300, 280, { reason: `${TAG} 更正`, is_closing: true })));
    expect(await session(s.id)).toMatchObject({ total_items: 300, is_closing: true, row_version: 4 });
    const ev = must<any[]>(await db().from('inventory_rotation_events').select('action,actor,detail').eq('entity', 'session').eq('entity_id', s.id), '讀紀錄');
    expect(ev.map((e) => e.action).sort()).toEqual(['create', 'result', 'result', 'result']);
  });

  test('支援日：只收工作天、同日合計最多 1 天（含並行）、核可與取消規則', async () => {
    expect(await code('support_save', support('a', day2099(0, true)))).toBe('invalid');
    expect(await code('support_save', support('a', day2099(0), 0.3))).toBe('invalid');

    const full = await Promise.all([1, 2, 3, 4].map(() => call('support_save', support('a', day2099(1)))));
    expect(full.filter((r) => !r.error)).toHaveLength(1);
    for (const r of full.filter((x) => x.error)) expect(r.error!.message).toContain('duplicate|');
    const half = await Promise.all([1, 2, 3, 4].map(() => call('support_save', support('a', day2099(2), 0.5))));
    expect(half.filter((r) => !r.error)).toHaveLength(2);

    const mine = (full.find((r) => !r.error)!.data as any).id;
    expect(await code('support_decide', decide('a', mine, 'approve', 1))).toBe('forbidden');
    expect(await code('support_decide', decide('b', mine, 'cancel', 1))).toBe('forbidden');
    expect(await code('support_decide', decide('mgr', mine, 'approve', 5))).toBe('version_conflict');
    expect((await ok('support_decide', decide('mgr', mine, 'approve', 1))).status).toBe('approved');
    expect(await code('support_decide', decide('mgr', mine, 'reject', 2))).toBe('invalid');
    expect(await code('support_decide', decide('a', mine, 'cancel', 2))).toBe('forbidden');
    expect((await ok('support_decide', decide('mgr', mine, 'cancel', 2))).status).toBe('cancelled');
    // 取消後可重登；pending 本人可取消
    const again = await ok('support_save', support('a', day2099(1)));
    expect((await ok('support_decide', decide('a', again.id, 'cancel', 1))).status).toBe('cancelled');
    // 主管不能核可自己的
    const boss = await ok('support_save', support('mgr', day2099(3)));
    expect(await code('support_decide', decide('mgr', boss.id, 'approve', 1))).toBe('forbidden');
  });

  test('責任門市交接：需確認、舊指派收到前一天、同一生效日重存覆寫、期間不可重疊', async () => {
    const d1 = '2099-01-01';
    const d2 = '2099-03-01';
    expect(await ok('assign_stores', assign('a', [0, 1], d1))).toMatchObject({ needsConfirm: false, added: 2 });
    const ask = await ok('assign_stores', assign('b', [1, 2], d2));
    expect(ask.needsConfirm).toBe(true);
    expect(ask.conflicts).toEqual([expect.objectContaining({ storeId: stores[1], userId: uid('a'), from: d1 })]);
    expect(await assignments()).toHaveLength(2);

    expect((await ok('assign_stores', assign('b', [1, 2], d2, true))).needsConfirm).toBe(false);
    const view = async () => (await assignments()).map((r) => `${stores.indexOf(r.store_id)}:${r.user_id === uid('a') ? 'a' : 'b'}:${r.effective_from}~${r.effective_to ?? ''}`).sort();
    expect(await view()).toEqual([`0:a:${d1}~`, `1:a:${d1}~2099-02-28`, `1:b:${d2}~`, `2:b:${d2}~`]);
    // 同一生效日重存：拿掉的直接刪除，不留 0 天區間
    await ok('assign_stores', assign('b', [2, 3], d2));
    expect(await view()).toEqual([`0:a:${d1}~`, `1:a:${d1}~2099-02-28`, `2:b:${d2}~`, `3:b:${d2}~`]);
    // 重存相同清單不動任何列
    expect(await ok('assign_stores', assign('b', [2, 3], d2))).toMatchObject({ added: 0, closed: 0, removed: 0 });
    // 空清單：自生效日起全部結束
    await ok('assign_stores', assign('a', [], d2));
    expect(await view()).toEqual([`0:a:${d1}~2099-02-28`, `1:a:${d1}~2099-02-28`, `2:b:${d2}~`, `3:b:${d2}~`]);
    const overlap = await db().from('inventory_rotation_store_assignments').insert({ store_id: stores[2], user_id: uid('a'), effective_from: '2099-05-01' });
    expect(overlap.error?.message).toContain('duplicate|');
    expect(await code('assign_stores', assign('outsider', [0], d2))).toBe('invalid');
  });

  test('盤點人員有效期間：新增與改期都檢查起始日、結束日、啟用狀態', async () => {
    const member = (p_version: number, p_started_on: string, p_ended_on: string | null, p_is_active = true) => ({ p_actor: uid('mgr'), p_user_id: uid('a'), p_is_active, p_started_on, p_ended_on, p_version });
    await ok('member_save', member(1, day2099(2), day2099(5)));
    expect(await code('session_create', create('mgr', day2099(1), 0, 'a'))).toBe('invalid');
    expect(await code('session_create', create('mgr', day2099(6), 0, 'a'))).toBe('invalid');
    const s = await ok('session_create', create('a', day2099(3)));
    expect(await code('session_change', change('a', s.id, 'move', 1, { plan_date: day2099(1) }))).toBe('invalid');
    expect(await code('session_change', change('a', s.id, 'move', 1, { plan_date: day2099(6) }))).toBe('invalid');
    await ok('member_save', member(2, day2099(2), day2099(5), false));
    expect(await code('session_change', change('mgr', s.id, 'move', 1, { plan_date: day2099(4) }))).toBe('invalid');
    expect(await session(s.id)).toMatchObject({ plan_date: day2099(3), row_version: 1 });
  });

  test('收尾場：登錄超過 7 天要填原因', async () => {
    const s = await ok('session_create', create('a', today));
    await ok('session_change', change('mgr', s.id, 'result', 1, result(`${TAG}-c`, 199, 199)));
    await ok('session_change', change('mgr', s.id, 'closing', 2, { is_closing: true }));
    must(await db().from('inventory_rotation_sessions').update({ counted_at: new Date(Date.now() - 10 * 86_400_000).toISOString() }).eq('id', s.id), '改登錄時間');
    expect(await code('session_change', change('mgr', s.id, 'closing', 3, { is_closing: false }))).toBe('invalid');
    expect(await session(s.id)).toMatchObject({ is_closing: true, row_version: 3 });
    await ok('session_change', change('mgr', s.id, 'closing', 3, { is_closing: false, reason: `${TAG} 誤標` }));
    expect(await session(s.id)).toMatchObject({ is_closing: false, reason: `${TAG} 誤標`, row_version: 4 });
  });

  test('未達原因：新增、版本比對、只能寫自己的', async () => {
    const note = (actor: Key, p_version: number | null, user: Key | null = null) => ({ p_actor: uid(actor), p_user_id: user ? uid(user) : null, p_day: day2099(0), p_reason: `${TAG} 只排一間`, p_version });
    expect((await ok('day_note_save', note('a', null))).version).toBe(1);
    expect(await code('day_note_save', note('a', null))).toBe('version_conflict');
    expect((await ok('day_note_save', note('a', 1))).version).toBe(2);
    expect(await code('day_note_save', note('b', 2, 'a'))).toBe('forbidden');
    expect((await ok('day_note_save', note('mgr', 2, 'a'))).version).toBe(3);
  });

  test('anon 與 authenticated：資料表與函式全部無法存取', async () => {
    const anonKey = env().NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const anon = client(anonKey);
    const authed = client(anonKey);
    const login = await authed.auth.signInWithPassword({ email: users.mgr.email, password: users.mgr.password });
    expect(login.error).toBeNull();
    await ok('session_create', create('a', day2099(0)));
    for (const [name, c] of [['anon', anon], ['authenticated', authed]] as const) {
      for (const t of TABLES) {
        const r = await c.from(t).select('*').limit(1);
        expect(r.error, `${name} select ${t}`).not.toBeNull();
      }
      expect((await c.from('inventory_rotation_sessions').insert({ store_id: stores[1], plan_date: day2099(0), user_id: uid('a') })).error, `${name} insert`).not.toBeNull();
      const calls: [string, Record<string, unknown>][] = [
        ['member_save', { p_actor: uid('mgr'), p_user_id: uid('a'), p_is_active: false, p_started_on: '2027-01-01' }],
        ['assign_stores', assign('a', [0], '2099-01-01')],
        ['target_save', { p_actor: uid('mgr'), p_month: '2099-01-01', p_outing_days_per_week: 1, p_stores_per_day: 1, p_min_items: 1, p_daily_min_items: 1, p_daily_goal_items: 1, p_close_workdays: 1 }],
        ['support_save', support('mgr', day2099(1), 1, 'a')],
        ['support_decide', decide('mgr', '00000000-0000-0000-0000-000000000000', 'approve', 1)],
        ['session_create', create('mgr', day2099(1), 1, 'a')],
        ['session_change', change('mgr', '00000000-0000-0000-0000-000000000000', 'cancel', 1)],
        ['day_note_save', { p_actor: uid('mgr'), p_user_id: uid('a'), p_day: day2099(1), p_reason: TAG }],
        ['has', { p_actor: uid('mgr'), p_code: 'inventory.rotation.kpi_manage' }],
      ];
      for (const [fn, args] of calls) {
        const r = await c.rpc(`workspace_inv_rotation_${fn}`, args);
        expect(r.error?.message ?? 'OK', `${name} ${fn}`).toMatch(/permission denied|Could not find/i);
      }
    }
  });
});
