import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

const db = vi.hoisted(() => vi.fn(() => { throw new Error('停用時不可建立資料庫連線'); }));
vi.mock('@/lib/supabase/server', () => ({ createClient: db, createAdminClient: db }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const redirect = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ redirect }));
const currentUser = vi.hoisted(() => vi.fn());
vi.mock('@/app/auth/actions', () => ({ getCurrentUser: currentUser }));
vi.mock('next/link', () => ({ default: (p: any) => createElement('a', p) }));

import * as actions from '../../../app/actions';
import DashboardLayout from '../../../app/dashboard/layout';
import TaskModuleGate from '../../../components/TaskModuleGate';
import { workspaceNavigation } from '../../../lib/workspace/navigation';
import { activeFallbacks } from '../../../lib/workspace/page-fallbacks';
import { WORKSPACE_DETAIL_KINDS, WORKSPACE_NAV_KINDS } from '../../../lib/workspace/page-kinds';
import { TASK_MODULE_KINDS, taskModulesEnabled } from '../../../lib/workspace/task-modules';
import { WORKSPACE_PAGE_META } from '../../../vue-workspace/src/workspace-page-meta';
import { TASK_CAPABILITIES, TASK_HREFS } from '../../support/task-modules';

// 任務四模組停用：單一開關、選單、舊頁、server action、API 入口。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const set = (v: string | undefined) => vi.stubEnv('NEXT_PUBLIC_TASK_MODULES_ENABLED', v as string);
const admin = { isAdmin: true, roleCodes: new Set<string>(), has: () => true } as any;
const nav = (features: any = {}) => workspaceNavigation(admin, { taskManagement: true, taskArchive: true, ...features });
const hrefs = (groups: ReturnType<typeof nav>) => groups.flatMap((g) => g.items.map((i) => i.href));
const signedIn = (yes: boolean) => currentUser.mockResolvedValue({ user: yes ? { id: 'u' } : null });
afterEach(() => { vi.unstubAllEnvs(); redirect.mockClear(); currentUser.mockReset(); });

describe('開關', () => {
  it('只有等於 "true" 才啟用，沒設就是停用', () => {
    for (const v of [undefined, '', 'false', 'TRUE', '1']) { set(v); expect(taskModulesEnabled(), String(v)).toBe(false); }
    set('true');
    expect(taskModulesEnabled()).toBe(true);
  });
  it('停用的頁面種類涵蓋所有只靠任務能力開啟的頁面', () => {
    const byCapability = [...WORKSPACE_NAV_KINDS, ...WORKSPACE_DETAIL_KINDS].filter((k) => WORKSPACE_PAGE_META[k].permission.every((c) => TASK_CAPABILITIES.includes(c)));
    expect([...TASK_MODULE_KINDS].sort()).toEqual(byCapability.sort());
  });
});

describe('選單', () => {
  it('停用：系統管理員也沒有四項，群組改名「工作安排」只剩工作安排', () => {
    set(undefined);
    const groups = nav({ workPlanner: true });
    for (const h of TASK_HREFS) expect(hrefs(groups)).not.toContain(h);
    expect(groups.find((g) => g.label === '派發任務')).toBeUndefined();
    expect(groups.find((g) => g.label === '工作安排')!.items.map((i) => i.href)).toEqual(['/work-planner']);
  });
  it('停用且沒有工作安排：整組不顯示', () => {
    set(undefined);
    expect(nav().map((g) => g.label)).not.toContain('工作安排');
  });
  it('啟用：群組名稱與內容維持原樣', () => {
    set('true');
    expect(nav({ workPlanner: true }).find((g) => g.label === '派發任務')!.items.map((i) => i.href)).toEqual(['/my-tasks', '/dashboard', '/work-planner', '/admin/templates', '/admin/archived']);
  });
  it('停用時既有的「回舊版」設定不套用到任務頁', async () => {
    const client = { from: () => ({ select: () => ({ eq: async () => ({ data: [{ kind: 'my-tasks' }, { kind: 'inventory' }], error: null }) }) }) } as any;
    set(undefined);
    expect((await activeFallbacks(client)).map((f) => f.kind)).toEqual(['inventory']);
    set('true');
    expect((await activeFallbacks(client)).map((f) => f.kind)).toEqual(['my-tasks', 'inventory']);
  });
});

describe('舊版頁面', () => {
  const page = async () => renderToStaticMarkup(await TaskModuleGate({ children: createElement('p', null, '任務內容') }));
  it('停用：只顯示「此功能已停用」與回首頁，不渲染子頁面；啟用：原樣渲染', async () => {
    signedIn(true);
    set(undefined);
    const off = await page();
    expect(off).toContain('此功能已停用');
    expect(off).toContain('href="/"');
    expect(off).not.toContain('任務內容');
    expect(redirect).not.toHaveBeenCalled();
    set('true');
    expect(await page()).toBe('<p>任務內容</p>');
  });
  it('停用：未登入開任務舊頁照舊導去登入頁', async () => {
    signedIn(false);
    set(undefined);
    await page();
    expect(redirect).toHaveBeenCalledWith('/login');
  });
  it('任務類路由都掛上停用 layout', () => {
    for (const dir of ['my-tasks', 'assignment', 'admin/templates', 'admin/archived', 'admin/assign', 'admin/template', 'admin/edit', 'admin/create'])
      expect(read(`app/${dir}/layout.tsx`), dir).toContain('@/components/TaskModuleGate');
  });
  it('/dashboard 停用時已登入導回首頁、未登入導去登入頁，啟用時照舊', async () => {
    set(undefined);
    signedIn(true);
    await DashboardLayout({ children: null });
    expect(redirect).toHaveBeenLastCalledWith('/');
    signedIn(false);
    await DashboardLayout({ children: null });
    expect(redirect).toHaveBeenLastCalledWith('/login');
    redirect.mockClear();
    set('true');
    await DashboardLayout({ children: null });
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe('後端', () => {
  it('停用：app/actions.ts 每一個 server action 都直接拒絕，不建立資料庫連線', async () => {
    set(undefined);
    const names = Object.keys(actions);
    expect(names.length).toBe(20);
    for (const name of names) {
      const result = await (actions as any)[name]('x', 'x', 'checked');
      expect(result, name).toMatchObject({ success: false, error: '此功能已停用' });
    }
    expect(db).not.toHaveBeenCalled();
  });
  it('任務 API 一律走 taskContext（先驗登入，再回 410）', () => {
    for (const name of ['tasks', 'task-detail', 'task-dispatch', 'task-management', 'task-template', 'task-archive', 'dashboard']) {
      const src = read(`app/api/workspace/${name}/route.ts`);
      expect(src, name).toContain('await taskContext()');
      expect(src, name).not.toMatch(/\bcontext\(/);
    }
    expect(read('lib/workspace/server.ts')).toContain('new WorkspaceError(410, TASK_MODULE_DISABLED_MESSAGE)');
  });
});
