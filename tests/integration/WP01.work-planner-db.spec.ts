import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { must, wpClient, wpEnv, wpWorld, WP_TABLES, type WpUser, type WpWorld } from '../support/wp-fixtures';

// 主管工作安排資料庫層（docs/vue-workspace/parity-plan/work-planner-spec.md 第 1、3 節；DEV 遷移 20261229110000_work_planner）。
// 只連 DEV、不需要網站。資料只用自己建立的帳號與工作圈，結束時刪除並重查為 0。

let w: WpWorld;
let boss: WpUser; // 交辦人
let staff: WpUser; // 負責人
let other: WpUser; // 同圈旁人
let admin: WpUser; // 系統管理員＋管理權限，但不是成員
let circle: { id: string; name: string };

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async () => {
  w = wpWorld();
  boss = await w.user({ perm: 'edit' });
  staff = await w.user({ perm: 'edit' });
  other = await w.user({ perm: 'edit' });
  admin = await w.user({ perm: ['manage', 'edit'], profileRole: 'admin' });
  circle = await w.circle([boss, staff, other]);
});
test.afterAll(async () => {
  test.setTimeout(180_000);
  await w?.cleanup();
});

const create = (actor: WpUser, items: unknown, circleId = circle.id) =>
  w.rpc('work_planner_task_create', { p_actor: actor.id, p_circle: circleId, p_tasks: items });
/** 交辦人開一件工作，回傳 id */
async function newTask(over: Record<string, unknown> = {}, actor = boss): Promise<string> {
  const res = await create(actor, [{ title: '測試工作', owner_id: staff.id, ...over }]);
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return res.ids[0];
}
const row = async (id: string) => (must(await w.db.from('work_planner_tasks').select('*').eq('id', id), '讀工作') as any[])[0];
const events = async (taskId: string) =>
  must(await w.db.from('work_planner_events').select('action,actor_id,changes,reason').eq('task_id', taskId).order('created_at'), '讀紀錄') as any[];

const update = async (actor: WpUser, id: string, patch: unknown, reason: string | null = null, version?: number) =>
  w.rpc('work_planner_task_update', { p_actor: actor.id, p_id: id, p_version: version ?? (await row(id))?.version ?? 1, p_patch: patch, p_reason: reason });
const status = async (actor: WpUser, id: string, value: string, reason: string | null = null, version?: number) =>
  w.rpc('work_planner_task_status', { p_actor: actor.id, p_id: id, p_version: version ?? (await row(id))?.version ?? 1, p_status: value, p_reason: reason });
const giveBack = async (actor: WpUser, id: string, reason: string | null, version?: number) =>
  w.rpc('work_planner_task_return', { p_actor: actor.id, p_id: id, p_version: version ?? (await row(id))?.version ?? 1, p_reason: reason });
const remove = async (actor: WpUser, id: string, version?: number) =>
  w.rpc('work_planner_task_delete', { p_actor: actor.id, p_id: id, p_version: version ?? (await row(id))?.version ?? 1 });
const restore = (actor: WpUser, id: string) => w.rpc('work_planner_task_restore', { p_actor: actor.id, p_id: id });
const projectSave = (actor: WpUser, name: string, id: string | null = null, circleId: string | null = circle.id) =>
  w.rpc('work_planner_project_save', { p_actor: actor.id, p_circle: circleId, p_id: id, p_name: name });
const archive = (actor: WpUser, id: string, value: boolean | null) =>
  w.rpc('work_planner_project_archive', { p_actor: actor.id, p_id: id, p_archived: value });
const memberAdd = (circleId: string, user: string) => w.rpc('work_planner_member_add', { p_actor: admin.id, p_circle: circleId, p_user: user });
const memberRemove = (circleId: string, user: string, successor: string | null = null) =>
  w.rpc('work_planner_member_remove', { p_actor: admin.id, p_circle: circleId, p_user: user, p_successor: successor });

const no = (code: string) => ({ ok: false, code });

test('anon 與登入者（含有權限的成員）讀不到、寫不進五張表，也呼叫不了函式', async () => {
  const env = wpEnv();
  const anon = wpClient(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const authed = wpClient(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  must(await authed.auth.signInWithPassword({ email: boss.email, password: boss.password }), '登入測試帳號');
  const id = await newTask();
  const z = randomUUID();
  const calls: [string, Record<string, unknown>][] = [
    ['work_planner_task_create', { p_actor: boss.id, p_circle: circle.id, p_tasks: [{ title: 'x' }] }],
    ['work_planner_task_update', { p_actor: boss.id, p_id: id, p_version: 1, p_patch: { title: 'x' }, p_reason: null }],
    ['work_planner_task_status', { p_actor: staff.id, p_id: id, p_version: 1, p_status: 'done', p_reason: null }],
    ['work_planner_task_return', { p_actor: boss.id, p_id: id, p_version: 1, p_reason: 'x' }],
    ['work_planner_task_delete', { p_actor: boss.id, p_id: id, p_version: 1 }],
    ['work_planner_task_restore', { p_actor: boss.id, p_id: id }],
    ['work_planner_project_save', { p_actor: boss.id, p_circle: circle.id, p_id: null, p_name: 'x' }],
    ['work_planner_project_archive', { p_actor: boss.id, p_id: z, p_archived: true }],
    ['work_planner_circle_save', { p_actor: boss.id, p_id: null, p_name: w.circleName() }],
    ['work_planner_member_add', { p_actor: boss.id, p_circle: circle.id, p_user: admin.id }],
    ['work_planner_member_remove', { p_actor: boss.id, p_circle: circle.id, p_user: other.id, p_successor: null }],
    ['work_planner_member_sort', { p_actor: boss.id, p_circle: circle.id, p_user_ids: [boss.id] }],
    ['work_planner_fields', { p_base: {}, p_patch: {}, p_circle: circle.id, p_old_owner: null, p_old_project: null }],
    ['work_planner_log', { p_task: id, p_circle: circle.id, p_actor: boss.id, p_action: 'update', p_changes: {}, p_reason: null }],
    ['work_planner_task_lock', { p_actor: boss.id, p_id: id, p_deleted: false }],
    ['work_planner_enter', { p_actor: boss.id, p_circle: circle.id }],
    ['work_planner_is_member', { p_circle: circle.id, p_user: boss.id }],
    ['work_planner_date', { p_text: '2026-01-01' }],
    ['work_planner_trim', { p_text: 'x' }],
    ['work_planner_fail', { p_code: 'x' }],
  ];
  for (const [who, c] of [['anon', anon], ['authenticated', authed]] as const) {
    for (const table of WP_TABLES) {
      expect((await c.from(table).select('*').limit(1)).error?.code, `${who} 讀 ${table}`).toBe('42501');
      expect((await c.from(table).insert({})).error?.code, `${who} 寫 ${table}`).toBe('42501');
    }
    const col = (table: string) => (table === 'work_planner_members' ? 'circle_id' : 'id');
    for (const table of WP_TABLES) {
      expect((await c.from(table).update({ [col(table)]: z }).eq(col(table), z)).error?.code, `${who} 改 ${table}`).toBe('42501');
      expect((await c.from(table).delete().eq(col(table), z)).error?.code, `${who} 刪 ${table}`).toBe('42501');
    }
    for (const [name, args] of calls) expect((await c.rpc(name, args)).error?.code, `${who} 呼叫 ${name}`).toBe('42501');
  }
  expect(await row(id)).toMatchObject({ title: '測試工作', version: 1, deleted_at: null });
});

test('新增：成功的欄位與順序；每一種拒絕代碼；整批有一件錯就全部不建', async () => {
  const project = await projectSave(boss, '新增用專案');
  expect(project.ok).toBe(true);
  const res = await create(boss, [
    { title: '  第一件　', owner_id: staff.id, project_id: project.id, start_date: day(1), due_date: day(3), description: '說明', checks: [{ t: ' 項目 ', done: false, extra: 1 }] },
    { title: '第二件', is_private: true },
  ]);
  expect(res.ok, JSON.stringify(res)).toBe(true);
  expect(res.ids).toHaveLength(2);
  expect(await row(res.ids[0])).toMatchObject({
    title: '第一件', owner_id: staff.id, requester_id: boss.id, project_id: project.id, start_date: day(1), due_date: day(3), agreed_due: day(3),
    status: 'todo', description: '說明', checks: [{ t: '項目', done: false }], is_private: false, version: 1,
  });
  expect(await row(res.ids[1])).toMatchObject({ title: '第二件', owner_id: boss.id, requester_id: boss.id, due_date: null, agreed_due: null, is_private: true, checks: [] });
  expect((await events(res.ids[0])).map((e) => e.action)).toEqual(['create']);

  const elsewhere = await w.circle([other]);
  const foreign = await projectSave(other, '別圈專案', null, elsewhere.id);
  const archived = await projectSave(boss, '封存用專案');
  await archive(boss, archived.id, true);
  const bad: [string, Record<string, unknown>][] = [
    ['invalid_title', { title: '   ' }],
    ['invalid_title', { title: 'x'.repeat(61) }],
    ['invalid_title', { owner_id: staff.id }],
    ['invalid_owner', { title: 'a', owner_id: admin.id }],
    ['invalid_owner', { title: 'a', owner_id: 'abc' }],
    ['invalid_owner', { title: 'a', owner_id: null }],
    ['invalid_project', { title: 'a', project_id: randomUUID() }],
    ['invalid_project', { title: 'a', project_id: 'abc' }],
    ['invalid_project', { title: 'a', project_id: foreign.id }],
    ['invalid_project', { title: 'a', project_id: archived.id }],
    ['invalid_dates', { title: 'a', start_date: day(1) }],
    ['invalid_dates', { title: 'a', start_date: day(3), due_date: day(1) }],
    ['invalid_dates', { title: 'a', due_date: '2026/01/01' }],
    ['invalid_dates', { title: 'a', due_date: '2026-02-30' }],
    ['invalid_checks', { title: 'a', checks: 'x' }],
    ['invalid_checks', { title: 'a', checks: [{ t: '', done: false }] }],
    ['invalid_checks', { title: 'a', checks: [{ t: 'x'.repeat(101), done: false }] }],
    ['invalid_checks', { title: 'a', checks: [{ t: 'x' }] }],
    ['invalid_checks', { title: 'a', checks: ['x'] }],
    ['invalid_checks', { title: 'a', checks: Array.from({ length: 31 }, () => ({ t: 'x', done: false })) }],
    ['invalid_input', { title: 'a', description: 'x'.repeat(2001) }],
    ['invalid_input', { title: 'a', is_private: 'yes' }],
    ['invalid_input', { title: 'a', requester_id: staff.id }],
  ];
  const count = async () => (must(await w.db.from('work_planner_tasks').select('id').eq('circle_id', circle.id), '數工作') as any[]).length;
  const before = await count();
  for (const [code, item] of bad) expect(await create(boss, [{ title: '好的' }, item]), `${code} ${JSON.stringify(item).slice(0, 80)}`).toEqual(no(code));
  for (const items of [[], {}, Array.from({ length: 21 }, () => ({ title: 'a' }))]) expect(await create(boss, items)).toEqual(no('invalid_input'));
  expect(await create(admin, [{ title: 'a' }])).toEqual(no('not_found'));
  expect(await create(boss, [{ title: 'a' }], randomUUID())).toEqual(no('not_found'));
  expect(await count(), '整批沒有任何一件被建立').toBe(before);
  expect((await create(boss, Array.from({ length: 20 }, (_, i) => ({ title: `批次${i}` })))).ids).toHaveLength(20);
});

test('權限矩陣：交辦人、負責人、旁人、非成員管理者', async () => {
  const id = await newTask({ due_date: day(5) });
  // 旁人看得到但不能動；非成員（即使是系統管理員）一律找不到
  for (const [who, code] of [[other, 'forbidden'], [admin, 'not_found']] as const) {
    expect(await update(who, id, { title: 'x' })).toEqual(no(code));
    expect(await status(who, id, 'done')).toEqual(no(code));
    expect(await giveBack(who, id, '原因')).toEqual(no(code));
    expect(await remove(who, id)).toEqual(no(code));
  }
  expect(await status(boss, id, 'done')).toEqual(no('forbidden'));
  expect(await update(staff, id, { owner_id: other.id })).toEqual(no('forbidden'));
  expect(await update(staff, id, { is_private: true })).toEqual(no('forbidden'));
  expect(await remove(staff, id)).toEqual(no('forbidden'));
  expect(await update(staff, id, { title: '負責人改名', description: '新說明', checks: [{ t: 'a', done: true }] })).toEqual({ ok: true, version: 2 });
  expect((await events(id)).at(-1)).toMatchObject({ action: 'update', actor_id: staff.id, changes: { title: { from: '測試工作', to: '負責人改名' }, description: true, checks: true } });
  expect(await update(boss, id, { title: '交辦人改名' })).toEqual({ ok: true, version: 3 });
  // 沒有實際變動：不加版本、不留紀錄
  expect(await update(boss, id, { title: '交辦人改名', owner_id: staff.id, due_date: day(5) })).toEqual({ ok: true, version: 3 });
  expect(await update(staff, id, { owner_id: staff.id, is_private: false })).toEqual({ ok: true, version: 3 });
  expect(await events(id)).toHaveLength(3);
  // 改負責人
  expect(await update(boss, id, { owner_id: admin.id })).toEqual(no('invalid_owner'));
  expect(await update(boss, id, { owner_id: other.id })).toEqual({ ok: true, version: 4 });
  expect((await events(id)).at(-1)).toMatchObject({ action: 'reassign', changes: { owner_id: { from: staff.id, to: other.id } } });
  expect(await update(staff, id, { title: 'x' })).toEqual(no('forbidden'));
  // 其他欄位驗證
  expect(await update(boss, id, { title: '' })).toEqual(no('invalid_title'));
  expect(await update(boss, id, { start_date: day(9) })).toEqual(no('invalid_dates'));
  expect(await update(boss, id, { project_id: randomUUID() })).toEqual(no('invalid_project'));
  expect(await update(boss, id, { checks: null })).toEqual(no('invalid_checks'));
  expect(await update(boss, id, { status: 'done' })).toEqual(no('invalid_input'));
  expect(await update(boss, randomUUID(), { title: 'x' })).toEqual(no('not_found'));
});

test('私人工作：只有負責人與交辦人，其他人（含管理權限者）一律找不到', async () => {
  const id = await newTask({ is_private: true });
  for (const who of [other, admin]) {
    expect(await update(who, id, { title: 'x' })).toEqual(no('not_found'));
    expect(await update(who, id, { title: 'x' }, null, 99), '版本錯也不能透露存在').toEqual(no('not_found'));
    expect(await status(who, id, 'done')).toEqual(no('not_found'));
    expect(await giveBack(who, id, '原因')).toEqual(no('not_found'));
    expect(await remove(who, id)).toEqual(no('not_found'));
    expect(await restore(who, id)).toEqual(no('not_found'));
  }
  expect((await status(staff, id, 'doing')).ok).toBe(true);
  expect((await update(staff, id, { title: '私人改名' })).ok).toBe(true);
  expect((await remove(boss, id)).ok).toBe(true);
  for (const who of [staff, other, admin]) expect(await restore(who, id)).toEqual(no('not_found'));
  expect((await restore(boss, id)).ok).toBe(true);
});

test('改期原因與約定截止日', async () => {
  const id = await newTask({ start_date: day(1), due_date: day(5) });
  expect(await update(staff, id, { due_date: day(8) })).toEqual(no('reason_required'));
  expect(await update(staff, id, { due_date: day(8) }, '  ')).toEqual(no('reason_required'));
  expect((await update(staff, id, { start_date: day(2) })).ok, '只改開始日不用原因').toBe(true);
  expect((await update(staff, id, { due_date: day(8) }, '廠商延後')).ok).toBe(true);
  expect(await row(id)).toMatchObject({ due_date: day(8), agreed_due: day(5), last_move_reason: '廠商延後' });
  expect((await events(id)).at(-1)).toMatchObject({ action: 'due', reason: '廠商延後', changes: { due_date: { from: day(5), to: day(8) } } });
  expect((await update(staff, id, { due_date: day(5) }, '改回來')).ok).toBe(true);
  expect(await row(id)).toMatchObject({ due_date: day(5), agreed_due: day(5), last_move_reason: null });

  // 交辦人改期不用原因，約定日跟著更新
  await update(staff, id, { due_date: day(9) }, '再延');
  expect((await update(boss, id, { due_date: day(10) })).ok).toBe(true);
  expect(await row(id)).toMatchObject({ due_date: day(10), agreed_due: day(10), last_move_reason: null });

  // 負責人清掉要原因；清掉後再填一樣要原因（不可分兩步繞過）
  expect(await update(staff, id, { start_date: null, due_date: null })).toEqual(no('reason_required'));
  expect((await update(staff, id, { start_date: null, due_date: null }, '待確認')).ok).toBe(true);
  expect(await update(staff, id, { due_date: day(20) })).toEqual(no('reason_required'));
  expect((await update(staff, id, { due_date: day(20) }, '新日期')).ok).toBe(true);
  expect(await row(id)).toMatchObject({ due_date: day(20), agreed_due: day(10), last_move_reason: '新日期' });

  // 年份不合理（例如民國年）一律拒絕
  for (const due_date of ['0115-01-05', '1999-12-31', '2101-01-01']) expect(await update(boss, id, { due_date })).toEqual(no('invalid_dates'));

  // 原本沒有截止日，第一次填上不用原因
  const blank = await newTask();
  expect((await update(staff, blank, { due_date: day(3) })).ok).toBe(true);
  expect(await row(blank)).toMatchObject({ due_date: day(3), agreed_due: day(3) });

  // 自己開給自己的工作不用原因
  const own = await newTask({ owner_id: boss.id, due_date: day(1) });
  expect((await update(boss, own, { due_date: day(2) })).ok).toBe(true);
  expect(await row(own)).toMatchObject({ agreed_due: day(2) });
});

test('狀態與退回', async () => {
  const id = await newTask();
  expect(await status(staff, id, 'finished')).toEqual(no('invalid_status'));
  expect(await status(staff, id, 'blocked')).toEqual(no('reason_required'));
  expect(await status(staff, id, 'todo')).toEqual({ ok: true, version: 1 });
  expect(await status(staff, id, 'blocked', '等回覆')).toEqual({ ok: true, version: 2 });
  expect(await row(id)).toMatchObject({ status: 'blocked', block_reason: '等回覆' });
  expect(await giveBack(boss, id, '原因')).toEqual(no('invalid_status'));
  expect((await status(staff, id, 'done')).ok).toBe(true);
  let t = await row(id);
  expect(t).toMatchObject({ status: 'done', block_reason: null });
  expect(t.done_at).toBeTruthy();
  expect(await giveBack(staff, id, '原因')).toEqual(no('forbidden'));
  expect(await giveBack(other, id, '原因')).toEqual(no('forbidden'));
  expect(await giveBack(boss, id, ' ')).toEqual(no('reason_required'));
  expect((await giveBack(boss, id, '數字不對')).ok).toBe(true);
  expect(await row(id)).toMatchObject({ status: 'doing', return_reason: '數字不對', done_at: null });
  expect((await status(staff, id, 'todo')).ok).toBe(true);
  expect(await row(id), '還沒再完成前保留退回標記').toMatchObject({ return_reason: '數字不對' });
  expect((await status(staff, id, 'done')).ok).toBe(true);
  t = await row(id);
  expect(t).toMatchObject({ status: 'done', return_reason: null });
  expect((await events(id)).map((e) => [e.action, e.reason])).toContainEqual(['return', '數字不對']);

  const own = await newTask({ owner_id: boss.id });
  await status(boss, own, 'done');
  expect(await giveBack(boss, own, '原因')).toEqual(no('forbidden'));
});

test('刪除與 30 天內救回', async () => {
  const id = await newTask();
  expect(await restore(boss, id), '沒刪除的不能救回').toEqual(no('not_found'));
  expect((await remove(boss, id)).ok).toBe(true);
  expect((await row(id)).deleted_by).toBe(boss.id);
  expect(await update(boss, id, { title: 'x' })).toEqual(no('not_found'));
  expect(await status(staff, id, 'done')).toEqual(no('not_found'));
  expect(await remove(boss, id)).toEqual(no('not_found'));
  expect(await restore(staff, id)).toEqual(no('not_found'));

  const age = async (hours: number) =>
    must(await w.db.from('work_planner_tasks').update({ deleted_at: new Date(Date.now() - hours * 3_600_000).toISOString() }).eq('id', id), '改刪除時間');
  await age(30 * 24 + 1);
  expect(await restore(boss, id)).toEqual(no('expired'));
  await age(30 * 24 - 1);
  expect((await restore(boss, id)).ok).toBe(true);
  expect(await row(id)).toMatchObject({ deleted_at: null, deleted_by: null });
  expect((await events(id)).map((e) => e.action)).toEqual(['create', 'delete', 'restore']);
});

test('版本衝突；兩人同時改只有一個成功', async () => {
  const id = await newTask();
  expect(await update(boss, id, { title: 'x' }, null, 2)).toEqual(no('conflict'));
  expect(await status(staff, id, 'done', null, 2)).toEqual(no('conflict'));
  expect(await remove(boss, id, 2)).toEqual(no('conflict'));
  await status(staff, id, 'done');
  expect(await giveBack(boss, id, '原因', 1)).toEqual(no('conflict'));
  expect(await w.rpc('work_planner_task_update', { p_actor: boss.id, p_id: id, p_version: null, p_patch: { title: 'x' }, p_reason: null })).toEqual(no('conflict'));

  for (let round = 0; round < 5; round += 1) {
    const t = await newTask();
    const results = await Promise.all([
      update(boss, t, { title: `交辦人${round}` }, null, 1),
      update(staff, t, { title: `負責人${round}` }, null, 1),
      status(staff, t, 'doing', null, 1),
    ]);
    expect(results.filter((r) => r.ok), JSON.stringify(results)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => r.code)).toEqual(['conflict', 'conflict']);
    expect((await row(t)).version).toBe(2);
  }
});

test('專案：新增、改名、封存與拒絕代碼', async () => {
  const a = await projectSave(boss, ' 專案甲 ');
  expect(a.ok).toBe(true);
  expect(await projectSave(staff, '專案甲')).toEqual(no('duplicate_name'));
  expect(await projectSave(boss, '  ')).toEqual(no('invalid_name'));
  expect(await projectSave(boss, 'x'.repeat(61))).toEqual(no('invalid_name'));
  expect(await projectSave(admin, '專案乙')).toEqual(no('not_found'));
  expect(await projectSave(admin, '改名', a.id, null)).toEqual(no('not_found'));
  expect(await projectSave(boss, '改名', randomUUID())).toEqual(no('not_found'));
  expect(await projectSave(boss, '改名', a.id, randomUUID())).toEqual(no('not_found'));
  expect(await projectSave(staff, '專案甲改', a.id, null)).toEqual({ ok: true, id: a.id });

  const task = await newTask({ project_id: a.id });
  expect(await archive(admin, a.id, true)).toEqual(no('not_found'));
  expect(await archive(boss, randomUUID(), true)).toEqual(no('not_found'));
  expect(await archive(boss, a.id, null)).toEqual(no('invalid_input'));
  expect(await archive(other, a.id, true)).toEqual({ ok: true, id: a.id });
  expect((await update(boss, task, { title: '封存後仍可改', project_id: a.id })).ok).toBe(true);
  expect(await create(boss, [{ title: 'x', project_id: a.id }])).toEqual(no('invalid_project'));
  const same = await projectSave(boss, '專案甲改');
  expect(same.ok, '封存的名稱可以再用').toBe(true);
  expect(await archive(boss, a.id, false)).toEqual(no('duplicate_name'));
  await archive(boss, same.id, true);
  expect((await archive(boss, a.id, false)).ok).toBe(true);
});

test('工作圈與成員：新增、改名、加入、排序與拒絕代碼', async () => {
  const name = w.circleName();
  const save = (id: string | null, value: string) => w.rpc('work_planner_circle_save', { p_actor: admin.id, p_id: id, p_name: value });
  const made = await save(null, name);
  expect(made.ok).toBe(true);
  expect(await save(null, name)).toEqual(no('duplicate_name'));
  expect(await save(made.id, circle.name)).toEqual(no('duplicate_name'));
  expect(await save(null, ' ')).toEqual(no('invalid_name'));
  expect(await save(made.id, 'x'.repeat(31))).toEqual(no('invalid_name'));
  expect(await save(randomUUID(), 'x')).toEqual(no('not_found'));
  expect(await save(made.id, `${name}改`)).toEqual({ ok: true, id: made.id });

  expect(await memberAdd(randomUUID(), boss.id)).toEqual(no('not_found'));
  expect(await memberAdd(made.id, randomUUID())).toEqual(no('not_found'));
  expect(await memberAdd(made.id, boss.id)).toEqual({ ok: true });
  expect(await memberAdd(made.id, staff.id)).toEqual({ ok: true });
  expect(await memberAdd(made.id, boss.id)).toEqual(no('already_member'));

  const sort = (circleId: string, ids: string[]) => w.rpc('work_planner_member_sort', { p_actor: admin.id, p_circle: circleId, p_user_ids: ids });
  expect(await sort(randomUUID(), [])).toEqual(no('not_found'));
  for (const ids of [[boss.id], [boss.id, boss.id], [boss.id, staff.id, other.id]]) expect(await sort(made.id, ids)).toEqual(no('invalid_input'));
  expect(await sort(made.id, [staff.id, boss.id])).toEqual({ ok: true });
  const members = async () =>
    must(await w.db.from('work_planner_members').select('user_id,sort_order,is_active').eq('circle_id', made.id).order('sort_order'), '讀成員') as any[];
  expect((await members()).map((m) => m.user_id)).toEqual([staff.id, boss.id]);

  expect(await memberRemove(made.id, other.id)).toEqual(no('not_found'));
  expect(await memberRemove(made.id, staff.id)).toEqual({ ok: true });
  expect(await memberRemove(made.id, staff.id)).toEqual(no('not_found'));
  expect((await members()).find((m) => m.user_id === staff.id)).toMatchObject({ is_active: false });
  expect(await create(staff, [{ title: 'x' }], made.id), '移出後不再是成員').toEqual(no('not_found'));
  expect(await memberAdd(made.id, staff.id), '重新加入＝恢復').toEqual({ ok: true });
  expect((await members()).map((m) => m.is_active)).toEqual([true, true]);

  const actions = must(await w.db.from('work_planner_events').select('action').eq('circle_id', made.id), '讀紀錄') as any[];
  expect(actions.map((a) => a.action).sort()).toEqual(['circle_create', 'circle_rename', 'member_add', 'member_add', 'member_add', 'member_remove']);
});

test('移出成員：交接規則、接手人檢查，私人工作不洩漏', async () => {
  const leaver = await w.user({ perm: 'edit' });
  const next = await w.user({ perm: 'edit' });
  const c = await w.circle([boss, leaver, next]);
  const make = async (actor: WpUser, over: Record<string, unknown>) => {
    const res = await create(actor, [{ title: '交接', ...over }], c.id);
    expect(res.ok, JSON.stringify(res)).toBe(true);
    return res.ids[0] as string;
  };
  const owned = await make(boss, { owner_id: leaver.id });
  const requested = await make(leaver, { owner_id: boss.id });
  const self = await make(leaver, { owner_id: leaver.id });
  const done = await make(boss, { owner_id: leaver.id });
  await status(leaver, done, 'done');
  const deleted = await make(boss, { owner_id: leaver.id });
  await remove(boss, deleted);
  const privateOwned = await make(boss, { owner_id: leaver.id, is_private: true });
  const privateRequested = await make(leaver, { owner_id: next.id, is_private: true });
  const privateSelf = await make(leaver, { owner_id: leaver.id, is_private: true });
  const untouched = await make(boss, { owner_id: next.id });

  expect(await memberRemove(c.id, leaver.id)).toEqual(no('successor_required'));
  expect(await memberRemove(c.id, leaver.id, leaver.id)).toEqual(no('invalid_successor'));
  expect(await memberRemove(c.id, leaver.id, other.id)).toEqual(no('invalid_successor'));
  expect(await row(owned)).toMatchObject({ owner_id: leaver.id, version: 1 });

  expect(await memberRemove(c.id, leaver.id, next.id)).toEqual({ ok: true });
  expect(await row(owned)).toMatchObject({ owner_id: next.id, requester_id: boss.id, version: 2 });
  expect(await row(requested)).toMatchObject({ owner_id: boss.id, requester_id: next.id });
  expect(await row(self)).toMatchObject({ owner_id: next.id, requester_id: next.id });
  expect(await row(done)).toMatchObject({ owner_id: leaver.id, requester_id: boss.id });
  expect(await row(privateOwned)).toMatchObject({ owner_id: boss.id, requester_id: boss.id });
  expect(await row(privateRequested)).toMatchObject({ owner_id: next.id, requester_id: next.id });
  expect(await row(privateSelf)).toMatchObject({ owner_id: leaver.id, requester_id: leaver.id, version: 1 });
  expect(await row(untouched)).toMatchObject({ version: 1 });
  expect((await events(owned)).at(-1)).toMatchObject({ action: 'handover', actor_id: admin.id, changes: { owner_id: { from: leaver.id, to: next.id } } });
  expect((await events(privateRequested)).at(-1)).toMatchObject({ action: 'handover', changes: { requester_id: { from: leaver.id, to: next.id } } });

  // 已完成工作的負責人已移出：要先改負責人才能退回
  expect(await giveBack(boss, done, '原因')).toEqual(no('invalid_owner'));
  // 刪除期間負責人被移出：救回後由交辦人負責
  expect((await restore(boss, deleted)).ok).toBe(true);
  expect(await row(deleted)).toMatchObject({ owner_id: boss.id });
  // 移出後看不到任何工作
  expect(await update(leaver, privateSelf, { title: 'x' })).toEqual(no('not_found'));

  // 只剩私人工作時不必指定接手人，回應也不透露任何數量
  const quiet = await w.user({ perm: 'edit' });
  await memberAdd(c.id, quiet.id);
  const hidden = await make(boss, { owner_id: quiet.id, is_private: true });
  const hiddenSelf = await make(quiet, { owner_id: quiet.id, is_private: true });
  expect(await memberRemove(c.id, quiet.id)).toEqual({ ok: true });
  expect(await row(hidden)).toMatchObject({ owner_id: boss.id, requester_id: boss.id });
  expect(await row(hiddenSelf)).toMatchObject({ owner_id: quiet.id, requester_id: quiet.id });
});

test('交辦人移出後，已完成工作改回未完成：交辦人改為負責人', async () => {
  const giver = await w.user({ perm: 'edit' });
  const c = await w.circle([giver, staff, other]);
  const made = await create(giver, [{ title: '已完成', owner_id: staff.id }, { title: '私人已完成', owner_id: staff.id, is_private: true }], c.id);
  expect(made.ok, JSON.stringify(made)).toBe(true);
  for (const id of made.ids) await status(staff, id, 'done');
  expect(await memberRemove(c.id, giver.id, other.id)).toEqual({ ok: true });
  for (const id of made.ids) {
    expect(await row(id)).toMatchObject({ requester_id: giver.id, status: 'done' });
    expect((await status(staff, id, 'doing')).ok).toBe(true);
    expect(await row(id)).toMatchObject({ requester_id: staff.id, status: 'doing' });
    expect((await events(id)).at(-1)).toMatchObject({ action: 'status', changes: { requester_id: { from: giver.id, to: staff.id } } });
    expect((await remove(staff, id)).ok, '接手後可以刪除').toBe(true);
  }
});

test('移出成員與指派工作同時發生：不會留下沒人接的工作', async () => {
  for (let round = 0; round < 4; round += 1) {
    const leaver = await w.user();
    const c = await w.circle([boss, staff, leaver]);
    const [made, removed] = await Promise.all([
      create(boss, [{ title: '同時', owner_id: leaver.id }], c.id),
      memberRemove(c.id, leaver.id, staff.id),
    ]);
    expect(removed).toEqual({ ok: true });
    if (!made.ok) expect(made).toEqual(no('invalid_owner'));
    const orphan = must(await w.db.from('work_planner_tasks').select('id').eq('circle_id', c.id).eq('owner_id', leaver.id), '查孤兒');
    expect(orphan).toEqual([]);
  }
});
