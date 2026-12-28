// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 舊版 /login 頁（正式區不轉址時使用者看到的頁面）的 LINE 登入按鈕。
// DEV 測試站一定把 /login 轉到新版，劇本測不到，所以在這裡直接渲染頁面。
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/app/auth/actions', () => ({ signIn: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ from: () => ({ select: () => ({ eq: async () => ({ count: 1 }) }) }) }),
}));
const { default: LoginPage } = await import('@/app/login/page');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
const assign = vi.fn();
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });
const fetchMock = vi.fn();

async function render(enabled: boolean, start: unknown = {}) {
  fetchMock.mockImplementation(async (url: string) => reply(url.endsWith('/status') ? { enabled } : start));
  await act(async () => root.render(createElement(LoginPage)));
}
const button = () => host.querySelector<HTMLButtonElement>('[data-testid=line-start]');

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { pathname: '/login', search: '?redirect=%2Ftasks', hash: '', assign });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('舊版登入頁', () => {
  it('開關關閉：沒有 LINE 按鈕，密碼表單照舊', async () => {
    await render(false);
    expect(button()).toBeNull();
    expect(host.querySelector('input[type=password]')).not.toBeNull();
    expect(host.textContent).not.toContain('或使用帳號密碼');
  });
  it('開關開啟：按下後帶 redirect 開始授權並前往 LINE，密碼表單保留', async () => {
    await render(true, { url: 'https://access.line.me/x' });
    expect(host.querySelector('input[type=password]')).not.toBeNull();
    await act(async () => button()!.click());
    const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/workspace/auth/line/start')!;
    expect(JSON.parse(init.body)).toEqual({ purpose: 'login', redirect: '/tasks' });
    expect(assign).toHaveBeenCalledWith('https://access.line.me/x');
  });
  it('主機不同時帶著同一個路徑換到正式網址', async () => {
    await render(true, { switchOrigin: 'https://main.example' });
    await act(async () => button()!.click());
    expect(assign).toHaveBeenCalledWith('https://main.example/login?redirect=%2Ftasks');
  });
});
