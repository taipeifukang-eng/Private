// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlannerBoard, PlannerTask } from '../../../lib/workspace/work-planner/types';
import { load } from './load';

const { createPlanner } = load('lib/work-planner-store.ts');
const Page = load('pages/WorkPlanner.vue').default;

const task = (id: string, patch: Partial<PlannerTask> = {}): PlannerTask => ({
  id, projectId: null, title: `工作${id}`, description: '', ownerId: 'me', requesterId: 'me',
  startDate: null, dueDate: '2026-12-30', agreedDue: '2026-12-30', status: 'todo',
  blockReason: null, returnReason: null, lastMoveReason: null, doneDate: null, isPrivate: false, checks: [], version: 1, ...patch,
});
const makeBoard = (patch: Partial<PlannerBoard> = {}): PlannerBoard => ({
  me: 'me', today: '2026-12-29', caps: { edit: true, manage: false },
  circles: [{ id: 'c', name: '高階主管' }], circle: { id: 'c', name: '高階主管' },
  members: [
    { id: 'me', name: '王一', title: '經理', isActive: true },
    { id: 'boss', name: '李二', title: '總經理', isActive: true },
  ],
  projects: [], holidays: [], tasks: [], ...patch,
});

let board: PlannerBoard;
let calls: { method: string; url: string; body: any }[];
let reply: (method: string, url: string) => { status?: number; body: unknown } | undefined;
const writes = () => calls.filter((c) => c.method !== 'GET');
const mounted: { unmount(): void }[] = [];

beforeEach(() => {
  board = makeBoard();
  calls = [];
  reply = () => undefined;
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit = {}) => {
    const method = options.method || 'GET';
    calls.push({ method, url, body: options.body ? JSON.parse(String(options.body)) : undefined });
    const r = reply(method, url) || { body: method === 'GET' ? (url.includes('/events') ? { events: [] } : board) : { ok: true, version: 2 } };
    const status = r.status || 200;
    return { ok: status < 300, status, json: async () => r.body };
  }));
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function store(patch: Partial<PlannerBoard> = {}) {
  board = makeBoard(patch);
  const planner = createPlanner();
  await planner.reload();
  return planner;
}
async function page(patch: Partial<PlannerBoard> = {}) {
  board = makeBoard(patch);
  const wrapper = mount(Page, { props: { tab: {} }, attachTo: document.body });
  mounted.push(wrapper);
  await flushPromises();
  return wrapper;
}
// 對話框 Teleport 到 body
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const button = (text: string, scope: ParentNode = document) =>
  Array.from(scope.querySelectorAll('button')).find((b) => b.textContent!.trim() === text)!;
async function type(selector: string, value: string) {
  const el = $<HTMLInputElement>(selector);
  el.value = value;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  await flushPromises();
}
async function click(el: Element) {
  (el as HTMLElement).click();
  await flushPromises();
}
async function submit() {
  $('dialog form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flushPromises();
}

describe('寫入動作（work-planner-store）', () => {
  const given = task('1', { requesterId: 'boss' });

  it('改別人交辦工作的截止日會要原因；取消不送出', async () => {
    const planner = await store({ tasks: [given] });
    const result = planner.setDates(given, null, '2027-01-05');
    expect(planner.reasonAsk.value.message).toContain('李二');
    planner.reasonAsk.value.cancel();
    expect(await result).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  it('填了原因送出 PATCH；復原用新版本送回原日期並帶固定原因', async () => {
    const planner = await store({ tasks: [given] });
    const result = planner.setDates(given, null, '2027-01-05');
    planner.reasonAsk.value.submit('等報價');
    expect(await result).toBe(true);
    expect(writes()[0]).toMatchObject({ method: 'PATCH', url: '/api/workspace/work-planner/tasks/1', body: { version: 1, reason: '等報價', patch: { dueDate: '2027-01-05' } } });
    await planner.toast.value.undo();
    expect(writes()[1].body).toMatchObject({ version: 2, reason: '復原剛才的修改', patch: { dueDate: '2026-12-30' } });
  });

  it('開始日晚於截止日不送出', async () => {
    const planner = await store();
    expect(await planner.setDates(task('1'), '2027-01-02', '2027-01-01')).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  it('標記卡住要原因；409 顯示訊息並重新載入', async () => {
    const planner = await store();
    reply = (method) => (method === 'POST' ? { status: 409, body: { error: 'x', code: 'conflict' } } : undefined);
    const done = planner.setStatus(task('1'), 'blocked');
    await planner.reasonAsk.value.submit('等廠商');
    // 失敗時原因視窗保留，使用者取消才結束
    expect(planner.reasonAsk.value).not.toBeNull();
    expect(planner.failure.value).toBe('這件工作剛被別人改過，已重新載入');
    expect(writes()[0].body).toEqual({ version: 1, status: 'blocked', reason: '等廠商' });
    expect(planner.toast.value.message).toBe('這件工作剛被別人改過，已重新載入');
    expect(planner.toast.value.undo).toBeUndefined();
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
    // 再按一次用重新載入後的版本送出
    board = makeBoard({ tasks: [task('1', { version: 5 })] });
    await planner.reload();
    await planner.reasonAsk.value.submit('等廠商');
    planner.reasonAsk.value.cancel();
    await done;
  });

  it('負責人第一次替交辦工作填截止日：不提供日期復原', async () => {
    const blank = task('1', { requesterId: 'boss', dueDate: null, agreedDue: null });
    const planner = await store({ tasks: [blank] });
    expect(await planner.setDates(blank, null, '2027-01-05')).toBe(true);
    expect(planner.toast.value.undo).toBeUndefined();
  });

  it('原因視窗：送出失敗時文字保留在視窗內並顯示原因', async () => {
    await page({ tasks: [task('2', { ownerId: 'boss', status: 'done' })] });
    reply = (method) => (method === 'POST' ? { status: 503, body: { error: '暫時失敗' } } : undefined);
    await click($('.planner-card[data-task="2"]'));
    await click(button('退回', $('dialog')));
    await type('dialog textarea', '缺少報價');
    await submit();
    expect($<HTMLTextAreaElement>('dialog textarea').value).toBe('缺少報價');
    expect($('dialog [role="alert"]').textContent).toBe('暫時失敗');
    reply = () => undefined;
    await submit();
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('新增視窗開著時被移出工作圈：停用送出，不會建到另一個圈', async () => {
    const wrapper = await page();
    await click($('[data-testid="planner-new"]'));
    await type('dialog [name="title"]', '只給原本的圈');
    board = makeBoard({ circle: { id: 'd', name: '另一圈' }, circles: [{ id: 'd', name: '另一圈' }] });
    await click(button('重新整理', wrapper.element as ParentNode));
    expect($<HTMLButtonElement>('dialog button[type="submit"]').disabled).toBe(true);
    await submit();
    expect(writes()).toHaveLength(0);
    expect($<HTMLInputElement>('dialog [name="title"]').value).toBe('只給原本的圈');
  });

  it('送出中不重複送', async () => {
    const planner = await store();
    await Promise.all([planner.setStatus(task('1'), 'done'), planner.setStatus(task('1'), 'doing')]);
    expect(writes()).toHaveLength(1);
  });

  it('刪除後的復原是 restore', async () => {
    const planner = await store();
    await planner.deleteTask(task('1'));
    await planner.toast.value.undo();
    expect(writes().map((c) => `${c.method} ${c.url}`)).toEqual(['DELETE /api/workspace/work-planner/tasks/1', 'POST /api/workspace/work-planner/tasks/1/restore']);
  });
});

describe('頁面', () => {
  it('沒有工作圈：說明文字；有 manage 才有管理按鈕', async () => {
    const wrapper = await page({ circle: null, circles: [], caps: { edit: false, manage: true } });
    expect(wrapper.text()).toContain('你還沒有加入工作圈，請管理者把你加入');
    expect(button('管理工作圈')).toBeTruthy();
    expect(document.querySelector('.views')).toBeNull();
  });

  it('電腦預設月表，手機預設我的工作；記住上次分頁', async () => {
    const wrapper = await page();
    expect($('.views [aria-current="page"]').textContent).toBe('工作月表');
    await click($('[data-view="load"]'));
    expect(localStorage.getItem('workPlannerView')).toBe('load');
    wrapper.unmount();
    mounted.length = 0;
    await page();
    expect($('.views [aria-current="page"]').textContent).toBe('工作量');
    mounted.splice(0).forEach((w) => w.unmount());
    localStorage.clear();
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    const narrow = createPlanner();
    expect(narrow.narrow.value).toBe(true);
    await page();
    expect($('.views [aria-current="page"]').textContent).toBe('我的工作');
  });

  it('只有檢視權：沒有任何新增入口，工作視窗唯讀', async () => {
    await page({ caps: { edit: false, manage: false }, tasks: [task('1')] });
    expect(document.querySelector('[data-testid="planner-new"]')).toBeNull();
    expect(document.querySelector('.planner-month .add')).toBeNull();
    await click($('.planner-card[data-task="1"]'));
    expect($<HTMLInputElement>('dialog [name="title"]').disabled).toBe(true);
    expect(document.querySelector('dialog button[type="submit"]')).toBeNull();
  });
});

describe('工作月表', () => {
  it('工作放在截止日與負責人那一格，逾期與交辦人都有標示', async () => {
    await page({ tasks: [task('1', { dueDate: '2026-12-28', requesterId: 'boss', isPrivate: true })] });
    const card = $('tr[data-day="2026-12-28"] td[data-owner="me"] .planner-card');
    for (const text of ['工作1', '逾期', '未開始', '私人', '由李二交辦']) expect(card.textContent).toContain(text);
  });

  it('快速新增：組字中的 Enter 不送出，Enter 送出後可連續輸入，Esc 結束', async () => {
    await page();
    await click($('tr[data-day="2026-12-31"] td[data-owner="boss"] .add'));
    await type('.planner-quick input', '整理報表');
    const enter = (isComposing: boolean) =>
      $('.planner-quick input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing, bubbles: true, cancelable: true }));
    enter(true);
    await flushPromises();
    expect(writes()).toHaveLength(0);
    enter(false);
    await flushPromises();
    expect(writes()[0].body).toEqual({ circleId: 'c', tasks: [{ title: '整理報表', ownerId: 'boss', dueDate: '2026-12-31' }] });
    expect($<HTMLInputElement>('.planner-quick input').value).toBe('');
    $('.planner-quick input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(document.querySelector('.planner-quick')).toBeNull();
  });
});

describe('快速新增送出中', () => {
  it('接著打的下一件不會被清掉；失敗且沒打字就放回原文', async () => {
    await page();
    await click($('tr[data-day="2026-12-31"] td[data-owner="me"] .add'));
    const input = () => $<HTMLInputElement>('.planner-quick input');
    const enter = () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await type('.planner-quick input', '第一件');
    enter();
    input().value = '第二件正在打';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    expect(input().value).toBe('第二件正在打');
    reply = (method) => (method === 'POST' ? { status: 503, body: { error: 'x' } } : undefined);
    await type('.planner-quick input', '第三件');
    enter();
    await flushPromises();
    expect(input().value).toBe('第三件');
  });
});

describe('工作視窗', () => {
  async function open(tasks: PlannerTask[]) {
    await page({ tasks });
    await click($('.planner-card[data-task="1"]'));
  }

  it('只送出改過的欄位；改別人交辦的截止日要填原因', async () => {
    await open([task('1', { requesterId: 'boss' })]);
    expect($<HTMLSelectElement>('dialog [name="owner"]').disabled).toBe(true);
    await type('dialog [name="due"]', '2027-01-04');
    await submit();
    expect(writes()).toHaveLength(0);
    expect($('dialog .planner-error').textContent).toContain('請填原因');
    await type('dialog [name="reason"]', '等報價');
    await submit();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toEqual({ version: 1, patch: { dueDate: '2027-01-04' }, reason: '等報價' });
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('409：保留填好的內容、列出目前內容，再按一次用新版本送出', async () => {
    await open([task('1')]);
    await type('dialog [name="title"]', '我改的名稱');
    reply = (method) => {
      if (method !== 'PATCH') return undefined;
      board = makeBoard({ tasks: [task('1', { title: '別人改的名稱', version: 5 })] });
      return { status: 409, body: { error: 'x', code: 'conflict' } };
    };
    await submit();
    expect($<HTMLInputElement>('dialog [name="title"]').value).toBe('我改的名稱');
    expect($('[data-testid="planner-current"]').textContent).toContain('別人改的名稱');
    reply = () => undefined;
    await submit();
    expect(writes()[1].body).toEqual({ version: 5, patch: { title: '我改的名稱' } });
  });

  it('改狀態與名稱：先送狀態，再用新版本送內容', async () => {
    await open([task('1')]);
    await type('dialog [name="status"]', 'done');
    await type('dialog [name="title"]', '新名稱');
    await submit();
    expect(writes().map((c) => c.body)).toEqual([{ version: 1, status: 'done' }, { version: 2, patch: { title: '新名稱' } }]);
  });

  it('交辦人在已完成的工作看得到「退回」，原因必填', async () => {
    await open([task('1', { ownerId: 'boss', status: 'done' })]);
    await click(button('退回', $('dialog')));
    await submit();
    expect(writes()).toHaveLength(0);
    await type('dialog textarea', '缺報價');
    await submit();
    expect(writes()[0]).toMatchObject({ url: '/api/workspace/work-planner/tasks/1/return', body: { version: 1, reason: '缺報價' } });
  });
});

describe('交辦、管理、已刪除', () => {
  it('交辦多件：一行一件，一次送出', async () => {
    await page();
    await click($('[data-view="load"]'));
    await click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes('交辦工作'))!);
    await type('dialog [name="owner"]', 'boss');
    await type('dialog [name="lines"]', '甲\n\n乙');
    await submit();
    expect(writes()[0].body.tasks.map((t: any) => [t.title, t.ownerId])).toEqual([['甲', 'boss'], ['乙', 'boss']]);
  });

  it('移出成員帶接手人', async () => {
    reply = (method, url) =>
      url.endsWith('/admin') ? { body: { circles: [{ id: 'c', name: '高階主管', members: board.members }] } } : undefined;
    await page({ caps: { edit: true, manage: true } });
    await click(button('管理工作圈'));
    await click(button('移出', $('dialog')));
    await type('dialog [name="successor"]', 'boss');
    await click(button('確定移出', $('dialog')));
    expect(writes()[0]).toMatchObject({ method: 'DELETE', url: '/api/workspace/work-planner/admin/circles/c/members/me', body: { successorId: 'boss' } });
  });

  it('已刪除：顯示剩餘天數並可救回', async () => {
    reply = (method, url) =>
      url.includes('/trash') ? { body: { tasks: [task('9', { deletedAt: '2026-12-19T02:00:00Z' })] } } : undefined;
    await page();
    await click($('[data-view="mine"]'));
    await click(button('已刪除'));
    expect($('dialog').textContent).toContain('剩 20 天');
    await click(button('救回', $('dialog')));
    expect(writes()[0]).toMatchObject({ method: 'POST', url: '/api/workspace/work-planner/tasks/9/restore' });
  });
});

describe('登錄', () => {
  it('workspace-pages 登錄 work-planner', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../vue-workspace/src/workspace-pages.ts'), 'utf8');
    expect(source).toMatch(/"work-planner": WorkPlanner,/);
  });
});
