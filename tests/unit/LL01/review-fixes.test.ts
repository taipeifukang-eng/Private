import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signoutBlocked, unbindBlocked } from '@/vue-workspace/src/components/users/line-users';

// 審查修正：登入與解除綁定同時發生、內部代號帳號不可設密碼、登出所有裝置的可用條件。
const jar = new Map<string, string>();
const rpc = vi.fn();
const signIn = vi.fn();
const auth = { getUser: vi.fn(), updateUser: vi.fn(), signOut: vi.fn() };
vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    getAll: () => [],
  }),
}));
vi.mock('@/lib/workspace/line-login/session', () => ({
  signInAsUser: signIn,
  LineSessionError: class extends Error { constructor(public code: string) { super(code); } },
}));
vi.mock('@/lib/workspace/line-login/line-client', async (original) => ({
  ...(await original<typeof import('@/lib/workspace/line-login/line-client')>()),
  resolveLineIdentity: async () => ({ userId: 'U1', displayName: 'n', pictureUrl: null }),
}));
vi.mock('@/lib/workspace/server', async (original) => ({
  ...(await original<typeof import('@/lib/workspace/server')>()),
  adminClient: () => ({ rpc }),
  sessionClient: () => ({ auth }),
  checkOrigin: () => {},
}));

const callback = await import('@/app/api/workspace/auth/line/callback/route');
const resetPassword = await import('@/app/api/workspace/auth/reset-password/route');

const BASE = 'http://localhost:3012';
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  jar.clear();
  vi.stubEnv('LINE_LOGIN_ENABLED', 'true');
  vi.stubEnv('LINE_LOGIN_CHANNEL_ID', '123');
  vi.stubEnv('LINE_LOGIN_CHANNEL_SECRET', 'unit-secret');
  vi.stubEnv('LINE_LOGIN_BASE_URL', BASE);
});

describe('LINE 登入與解除綁定同時發生', () => {
  const run = async (touch: unknown) => {
    jar.set('fk-line-browser', 'b'.repeat(43));
    rpc.mockImplementation(async (name: string) => ({
      data:
        name === 'line_login_consume_state'
          ? { ok: true, purpose: 'login', code_verifier: 'v', nonce: 'n', state_id: 's', user_id: null, redirect_path: null }
          : name === 'line_login_lookup' ? { user_id: 'u1' } : touch,
      error: null,
    }));
    signIn.mockResolvedValue({ id: 'u1', email: 'a@example.test' });
    const response = await callback.GET(new Request(`${BASE}/x?code=c&state=${'s'.repeat(43)}`));
    return response.headers.get('location');
  };

  it('綁定在登入完成前被刪掉：撤銷剛建立的登入並轉到未綁定', async () => {
    expect(await run({ ok: false, code: 'not_found' })).toBe(`${BASE}/workspace/index.html#/line-result?code=not_bound`);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
  it('綁定還在：照常登入', async () => {
    expect(await run({ ok: true })).toBe(`${BASE}/`);
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});

describe('只用 LINE 的帳號不能自己設定密碼', () => {
  const post = () =>
    resetPassword.POST(new Request(`${BASE}/x`, { method: 'POST', body: JSON.stringify({ password: 'abcdef12', confirmPassword: 'abcdef12' }) }));
  it('內部代號帳號回 400，不更新密碼', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'x@line-only.fk.invalid' } } });
    const response = await post();
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('只使用 LINE 登入');
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
  it('一般帳號照舊', async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'a@example.test' } } });
    auth.updateUser.mockResolvedValue({ error: null });
    expect((await post()).status).toBe(200);
  });
});

describe('登出所有裝置的可用條件', () => {
  const caps = { line: true };
  it('沒綁定的帳號仍可登出（解除綁定時登出失敗後補做）', () => {
    const user = { has_auth: true, line: { status: 'none' } };
    expect(unbindBlocked(user, caps)).toBe('尚未綁定 LINE');
    expect(signoutBlocked(user, caps)).toBe('');
  });
  it('沒有權限、沒有登入帳號、已停用時說明原因', () => {
    expect(signoutBlocked({}, {})).toBe('只有管理員可以操作');
    expect(signoutBlocked({ has_auth: false }, caps)).toBe('沒有登入帳號');
    expect(signoutBlocked({ is_disabled: true }, caps)).toBe('帳號已停用登入');
  });
});
