import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlannerError, parseCreate, parseProjectPatch, parseReturn, parseStatus, parseSuccessor, parseUpdate } from '@/lib/workspace/work-planner/api-rules';

const h = vi.hoisted(() => ({ ctx: null as any }));
vi.mock('@/lib/workspace/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workspace/server')>()),
  context: async () => h.ctx,
  checkOrigin: () => undefined,
}));
import { DELETE, GET, PATCH, POST } from '@/app/api/workspace/work-planner/[[...path]]/route';
import { visibleEvents } from '@/lib/workspace/work-planner/queries';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = uid(1), BOSS = uid(2), OTHER = uid(3), GONE = uid(4);
const C1 = uid(11), C2 = uid(12);

// 假的 Supabase：支援本功能用到的篩選；range 照實切片且單次最多 1000 筆（模擬上限）。
function fakeAdmin(tables: Record<string, any[]>, rpc = vi.fn(async (_fn: string, _args: any) => ({ data: { ok: true, version: 2 }, error: null }))) {
  const from = (table: string) => {
    let rows = [...(tables[table] || [])];
    let range: [number, number] = [0, 999];
    const q: any = {
      select: () => q,
      order: () => q,
      eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), q),
      in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), q),
      is: (c: string, v: unknown) => ((rows = rows.filter((r) => (r[c] ?? null) === v)), q),
      gte: (c: string, v: string) => ((rows = rows.filter((r) => r[c] != null && r[c] >= v)), q),
      range: (a: number, b: number) => ((range = [a, Math.min(b, a + 999)]), q),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (ok: any, no: any) => Promise.resolve({ data: rows.slice(range[0], range[1] + 1), error: null }).then(ok, no),
    };
    return q;
  };
  return { from, rpc };
}
const task = (n: number, o: Record<string, unknown> = {}) => ({
  id: uid(100 + n), circle_id: C1, project_id: null, title: `工作${n}`, description: '', owner_id: OTHER, requester_id: OTHER,
  start_date: null, due_date: null, agreed_due: null, status: 'todo', done_at: null, is_private: false, checks: [], version: 1, deleted_at: null, ...o,
});
function tables(tasks: any[]) {
  return {
    work_planner_circles: [{ id: C1, name: '高階主管', is_active: true }, { id: C2, name: '別人的圈', is_active: true }],
    work_planner_members: [
      { circle_id: C1, user_id: ME, is_active: true, sort_order: 1 },
      { circle_id: C1, user_id: BOSS, is_active: true, sort_order: 2 },
      { circle_id: C1, user_id: GONE, is_active: false, sort_order: 3 },
      { circle_id: C2, user_id: OTHER, is_active: true, sort_order: 1 },
    ],
    work_planner_projects: [{ id: uid(21), circle_id: C1, name: '展店', archived_at: null }],
    work_planner_tasks: tasks,
    work_planner_events: [{ id: uid(31), task_id: uid(101), actor_id: ME, action: 'create', changes: {}, reason: null, created_at: '2026-12-01T00:00:00Z' }],
    profiles: [{ id: ME, full_name: '我', job_title: '經理' }, { id: BOSS, full_name: '老闆', job_title: null }, { id: GONE, full_name: '已移出', job_title: null }],
    organization_calendar_holiday_imports: [{ id: 'imp', status: 'published' }, { id: 'old', status: 'archived' }],
    organization_calendar_holidays: [
      { import_id: 'imp', holiday_date: '2027-01-01', name: '元旦', day_type: 'national_holiday' },
      { import_id: 'old', holiday_date: '2027-01-02', name: '舊版', day_type: 'national_holiday' },
    ],
  } as Record<string, any[]>;
}
function setup(tasks: any[] = [], codes = ['work_planner.board.edit']) {
  const admin = fakeAdmin(tables(tasks));
  h.ctx = { admin, user: { id: ME }, permissions: new Set(codes) };
  return admin;
}
async function call(handler: any, path: string, body?: unknown, query = '') {
  const req = new Request(`http://localhost/api/workspace/work-planner/${path}${query}`, {
    method: body === undefined ? 'GET' : 'POST',
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const res = await handler(req, { params: { path: path ? path.split('/') : [] } });
  return { status: res.status, body: await res.json() };
}

describe('讀取：私人工作與工作圈隔離', () => {
  it('別人的私人工作不出現在清單，相關已移出者也不列出；自己相關的私人工作看得到', async () => {
    setup([
      task(1, { is_private: true, owner_id: GONE, requester_id: GONE }),
      task(2, { is_private: true, owner_id: ME }),
      task(3, { is_private: true, requester_id: ME }),
      task(4, { status: 'done', done_at: '2026-12-27T17:00:00Z' }),
      task(5, { deleted_at: '2026-12-27T00:00:00Z' }),
    ]);
    const r = await call(GET, '');
    expect(r.status).toBe(200);
    expect(r.body.circle).toEqual({ id: C1, name: '高階主管' });
    expect(r.body.circles).toHaveLength(1);
    expect(r.body.tasks.map((t: any) => t.title)).toEqual(['工作2', '工作3', '工作4']);
    expect(r.body.tasks[2].doneDate).toBe('2026-12-28');
    // OTHER 出現在看得到的工作裡、不是本圈有效成員 → 列為 isActive=false；GONE 只在看不到的私人工作 → 不列
    expect(r.body.members.map((m: any) => [m.id, m.isActive])).toEqual([[ME, true], [BOSS, true], [OTHER, false]]);
    expect(r.body.holidays).toEqual([{ date: '2027-01-01', name: '元旦', type: 'national_holiday' }]);
  });
  it('超過 1000 筆要分頁讀完', async () => {
    setup(Array.from({ length: 1234 }, (_, i) => task(i)));
    expect((await call(GET, '')).body.tasks).toHaveLength(1234);
  });
  it('不屬於自己的圈 404；沒有任何圈回 circle:null', async () => {
    setup();
    const r = await call(GET, '', undefined, `?circle=${C2}`);
    expect([r.status, r.body.code]).toEqual([404, 'not_found']);
    h.ctx.user = { id: uid(99) };
    const none = await call(GET, '');
    expect([none.status, none.body.circle, none.body.tasks]).toEqual([200, null, []]);
  });
  it('看不到的工作紀錄 404；看得到的回姓名', async () => {
    setup([task(1, { is_private: true })]);
    expect((await call(GET, `tasks/${uid(101)}/events`)).status).toBe(404);
    setup([task(1)]);
    const r = await call(GET, `tasks/${uid(101)}/events`);
    expect(r.body.events[0].actorName).toBe('我');
  });
  it('已刪除清單只列 30 天內、自己是交辦人的', async () => {
    const recent = new Date(Date.now() - 86400000).toISOString();
    const old = new Date(Date.now() - 31 * 86400000).toISOString();
    setup([task(1, { requester_id: ME, deleted_at: recent }), task(2, { requester_id: ME, deleted_at: old }), task(3, { deleted_at: recent }), task(4, { requester_id: ME })]);
    const r = await call(GET, 'trash');
    expect(r.body.tasks.map((t: any) => [t.title, t.deletedAt])).toEqual([['工作1', recent]]);
  });
});

describe('權限碼', () => {
  it('沒碼 403；view 不能寫；manage 可管理但不能寫工作；edit 不能管理', async () => {
    const admin = setup([], []);
    expect((await call(GET, '')).status).toBe(403);
    setup([], ['work_planner.board.view']);
    expect((await call(POST, 'tasks', { circleId: C1, tasks: [{ title: 'x' }] })).status).toBe(403);
    expect((await call(GET, 'admin')).status).toBe(403);
    setup([], ['work_planner.board.manage']);
    expect((await call(GET, 'admin')).status).toBe(200);
    expect((await call(POST, 'projects', { circleId: C1, name: 'x' })).status).toBe(403);
    setup([], ['work_planner.board.edit']);
    expect((await call(POST, 'admin/circles', { name: 'x' })).status).toBe(403);
    expect(admin.rpc).not.toHaveBeenCalled();
  });
});

describe('寫入', () => {
  it('呼叫資料庫函式的參數；requester 由 p_actor 決定', async () => {
    const admin = setup();
    await call(POST, 'tasks', { circleId: C1, tasks: [{ title: ' 開會 ', dueDate: '2027-01-05' }] });
    expect(admin.rpc).toHaveBeenLastCalledWith('work_planner_task_create', {
      p_actor: ME, p_circle: C1,
      p_tasks: [{ title: '開會', due_date: '2027-01-05', owner_id: ME, project_id: null, start_date: null, description: '', checks: [], is_private: false }],
    });
    const r = await call(PATCH, `tasks/${uid(101)}`, { version: 3, patch: { dueDate: null, isPrivate: true }, reason: ' ' });
    expect([r.status, r.body]).toEqual([200, { version: 2 }]);
    expect(admin.rpc).toHaveBeenLastCalledWith('work_planner_task_update', { p_actor: ME, p_id: uid(101), p_version: 3, p_patch: { due_date: null, is_private: true }, p_reason: null });
    await call(DELETE, `tasks/${uid(101)}`, { version: 3 });
    expect(admin.rpc).toHaveBeenLastCalledWith('work_planner_task_delete', { p_actor: ME, p_id: uid(101), p_version: 3 });
  });
  it('資料庫拒絕代碼對應 HTTP 狀態與中文訊息', async () => {
    const admin = setup();
    for (const [code, status] of [['conflict', 409], ['not_found', 404], ['forbidden', 403], ['reason_required', 400], ['expired', 400]] as const) {
      admin.rpc.mockResolvedValueOnce({ data: { ok: false, code } as any, error: null });
      const r = await call(POST, `tasks/${uid(101)}/restore`, {});
      expect([r.status, r.body.code]).toEqual([status, code]);
      expect(r.body.error).toMatch(/[一-鿿]/);
    }
    admin.rpc.mockResolvedValueOnce({ data: null as any, error: { message: 'boom' } as any });
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    expect((await call(POST, `tasks/${uid(101)}/restore`, {})).status).toBe(503);
  });
  it('格式錯誤不會打到資料庫', async () => {
    const admin = setup();
    expect((await call(POST, 'tasks', 'not json')).body.code).toBe('invalid_input');
    expect((await call(PATCH, 'tasks/abc', { version: 1, patch: {} })).status).toBe(404);
    expect(admin.rpc).not.toHaveBeenCalled();
  });
});

describe('寫入內容檢查', () => {
  const code = (fn: () => unknown) => {
    try { fn(); } catch (e) { return (e as PlannerError).code; }
    return null;
  };
  const create = (t: Record<string, unknown>) => () => parseCreate({ circleId: C1, tasks: [t] }, ME);
  it.each([
    [{}, 'invalid_title'],
    [{ title: ' ' }, 'invalid_title'],
    [{ title: '字'.repeat(61) }, 'invalid_title'],
    [{ title: 'a', description: 'x'.repeat(2001) }, 'invalid_input'],
    [{ title: 'a', startDate: '2027-01-02' }, 'invalid_dates'],
    [{ title: 'a', startDate: '2027-01-02', dueDate: '2027-01-01' }, 'invalid_dates'],
    [{ title: 'a', dueDate: '2027-02-30' }, 'invalid_dates'],
    [{ title: 'a', dueDate: '0115-01-05' }, 'invalid_dates'],
    [{ title: 'a', startDate: '2027-01-01', dueDate: '2101-01-01' }, 'invalid_dates'],
    [{ title: 'a', ownerId: 'x' }, 'invalid_owner'],
    [{ title: 'a', projectId: 'x' }, 'invalid_project'],
    [{ title: 'a', checks: Array(31).fill({ t: 'a', done: false }) }, 'invalid_checks'],
    [{ title: 'a', checks: [{ t: '', done: false }] }, 'invalid_checks'],
    [{ title: 'a', isPrivate: 'yes' }, 'invalid_input'],
    [{ title: 'a', requesterId: ME }, 'invalid_input'],
  ])('%o', (t, expected) => expect(code(create(t))).toBe(expected));
  it('件數、版本、狀態、原因、專案、接手人', () => {
    expect(code(() => parseCreate({ circleId: C1, tasks: [] }, ME))).toBe('invalid_input');
    expect(code(() => parseCreate({ circleId: C1, tasks: Array(21).fill({ title: 'a' }) }, ME))).toBe('invalid_input');
    expect(code(() => parseUpdate({ version: '1', patch: {} }))).toBe('invalid_input');
    expect(code(() => parseStatus({ version: 1, status: 'x' }))).toBe('invalid_status');
    expect(code(() => parseReturn({ version: 1, reason: '  ' }))).toBe('reason_required');
    expect(code(() => parseProjectPatch({ name: 'a', archived: true }))).toBe('invalid_input');
    expect(code(() => parseSuccessor({ successorId: 'x' }))).toBe('invalid_successor');
    expect(parseSuccessor({})).toBeNull();
  });
});

describe('曾是私人的工作紀錄', () => {
  const task = { owner_id: 'b', requester_id: 'a' };
  const rows = [
    { id: '1', changes: {}, reason: null },
    { id: '2', changes: { status: { from: 'todo', to: 'blocked' } }, reason: '私人原因' },
    { id: '3', changes: { is_private: { from: true, to: false }, title: { from: '私人原名', to: '公開名' } }, reason: '私人備註' },
    { id: '4', changes: {}, reason: '公開後' },
  ];
  it('旁人只看得到公開之後；公開那一筆不帶舊名稱與原因', () => {
    expect(visibleEvents(rows, task, 'c')).toEqual([{ id: '3', changes: { is_private: { from: true, to: false } }, reason: null }, rows[3]]);
  });
  it('當事人看全部；公開後才接手的人比照旁人', () => {
    expect(visibleEvents(rows, task, 'a')).toEqual(rows);
    expect(visibleEvents(rows, task, 'b')).toEqual(rows);
    const later = [...rows, { id: '5', changes: { owner_id: { from: 'b', to: 'c' } }, reason: null }];
    expect(visibleEvents(later, { owner_id: 'c', requester_id: 'a' }, 'c').map((e) => e.id)).toEqual(['3', '4', '5']);
  });
  it('沒有公開過的照原樣', () => expect(visibleEvents(rows.slice(0, 2), task, 'c')).toEqual(rows.slice(0, 2)));
});
