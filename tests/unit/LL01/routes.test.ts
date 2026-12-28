import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FORGOT_PASSWORD_NOTICE } from '@/lib/workspace/auth-public';

const jar = new Map<string, string>();
const rpc = vi.fn();
const signIn = vi.fn();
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
vi.mock('@/lib/workspace/server', async (original) => ({
  ...(await original<typeof import('@/lib/workspace/server')>()),
  adminClient: () => ({ rpc }),
  checkOrigin: () => {},
}));

const start = await import('@/app/api/workspace/auth/line/start/route');
const bind = await import('@/app/api/workspace/auth/line/bind/route');
const callback = await import('@/app/api/workspace/auth/line/callback/route');
const status = await import('@/app/api/workspace/auth/line/status/route');
const invite = await import('@/app/api/workspace/auth/line/invite/route');
const forgot = await import('@/app/api/workspace/auth/forgot-password/route');

const BASE = 'http://localhost:3012';
const post = (body: unknown, headers: Record<string, string> = { host: 'localhost:3012' }) =>
  new Request(`${BASE}/x`, { method: 'POST', headers, body: JSON.stringify(body) });
const enable = () => {
  vi.stubEnv('LINE_LOGIN_ENABLED', 'true');
  vi.stubEnv('LINE_LOGIN_CHANNEL_ID', '123');
  vi.stubEnv('LINE_LOGIN_CHANNEL_SECRET', 'unit-secret');
  vi.stubEnv('LINE_LOGIN_BASE_URL', BASE);
};
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  jar.clear();
});

describe('開關關閉', () => {
  it('status 回 false，其他路由 404 且不查資料庫', async () => {
    vi.stubEnv('LINE_LOGIN_ENABLED', 'false');
    expect(await (await status.GET()).json()).toEqual({ enabled: false });
    for (const response of [
      await start.POST(post({ purpose: 'login' })),
      await invite.POST(post({ token: 'x'.repeat(43) })),
      await bind.GET(),
      await bind.POST(post({ employeeCode: 'FK0001' })),
      await callback.GET(new Request(`${BASE}/x?code=a&state=b`)),
    ]) expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('start', () => {
  it('不在 BASE 主機時回 switchOrigin', async () => {
    enable();
    const response = await start.POST(post({ purpose: 'login' }, { host: 'other.example' }));
    expect(await response.json()).toEqual({ switchOrigin: BASE });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('只把雜湊送進資料庫，沿用瀏覽器 cookie，外部 redirect 丟棄', async () => {
    enable();
    rpc.mockResolvedValue({ data: { ok: true }, error: null });
    const first = await (await start.POST(post({ purpose: 'login', redirect: '//evil.example' }))).json();
    const browser = jar.get('fk-line-browser')!;
    await start.POST(post({ purpose: 'login' }));
    expect(jar.get('fk-line-browser')).toBe(browser);
    const args = rpc.mock.calls[0][1];
    const state = new URL(first.url).searchParams.get('state')!;
    expect(args.p_state_hash).not.toBe(state);
    expect(args.p_browser_hash).not.toBe(browser);
    expect(args.p_redirect_path).toBeNull();
  });
});

describe('callback', () => {
  const location = async (query: string) => {
    const response = await callback.GET(new Request(`${BASE}/api/workspace/auth/line/callback?${query}`));
    expect(response.status).toBe(303);
    return response.headers.get('location');
  };
  it('取消與缺 cookie', async () => {
    enable();
    expect(await location('error=access_denied&state=abc')).toBe(`${BASE}/workspace/index.html#/line-result?code=cancelled`);
    expect(await location(`code=c&state=${'s'.repeat(43)}`)).toBe(`${BASE}/workspace/index.html#/line-result?code=state_invalid`);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('state 用不了', async () => {
    enable();
    jar.set('fk-line-browser', 'b'.repeat(43));
    rpc.mockResolvedValue({ data: { ok: false, code: 'state_invalid' }, error: null });
    expect(await location(`code=c&state=${'s'.repeat(43)}`)).toBe(`${BASE}/workspace/index.html#/line-result?code=state_invalid`);
  });
});

describe('bind', () => {
  const cookiesReady = () => {
    jar.set('fk-line-browser', 'b'.repeat(43));
    jar.set('fk-line-ticket', 't'.repeat(43));
  };
  it('沒有 ticket cookie', async () => {
    enable();
    expect(await (await bind.GET()).json()).toMatchObject({ code: 'ticket_invalid' });
  });
  it('待完成資訊只回遮罩姓名', async () => {
    enable();
    cookiesReady();
    rpc.mockResolvedValue({ data: { ok: true, line_display_name: 'LINE 名', line_picture_url: null, full_name: '王小明', remaining: 5 }, error: null });
    expect(await (await bind.GET()).json()).toEqual({ lineName: 'LINE 名', linePicture: null, name: '王○明', remaining: 5 });
  });
  it('員編錯誤回剩餘次數', async () => {
    enable();
    cookiesReady();
    rpc.mockResolvedValue({ data: { ok: false, code: 'code_mismatch', remaining: 3 }, error: null });
    const response = await bind.POST(post({ employeeCode: ' fk0001 ' }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'code_mismatch', remaining: 3 });
    expect(rpc.mock.calls[0][1].p_employee_code).toBe('FK0001');
    expect(jar.get('fk-line-ticket')).toBeTruthy();
  });
  it('綁定成功但登入失敗回 loggedIn:false，並清掉 ticket', async () => {
    enable();
    cookiesReady();
    rpc.mockResolvedValue({ data: { ok: true, user_id: 'u1' }, error: null });
    signIn.mockRejectedValue(new Error('x'));
    expect(await (await bind.POST(post({ employeeCode: 'FK0001' }))).json()).toMatchObject({ success: true, loggedIn: false });
    expect(jar.get('fk-line-ticket')).toBe('');
  });
});

describe('忘記密碼', () => {
  it('內部代號信箱不寄信，回同一句話', async () => {
    const DEV = 'mjpdfpxqttbhzeimmtqr';
    const jwt = (role: string) => `h.${Buffer.from(JSON.stringify({ ref: DEV, role })).toString('base64url')}.s`;
    vi.stubEnv('WORKSPACE_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', `https://${DEV}.supabase.co`);
    vi.stubEnv('EXPECTED_SUPABASE_PROJECT_REF', DEV);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', jwt('anon'));
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', jwt('service_role'));
    // 沒設網站網址：一般信箱會回 503，內部代號根本不走寄信那段
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');
    vi.stubEnv('WORKSPACE_AUTH_MAIL_MOCK', '');
    const internal = await forgot.POST(post({ email: 'a@line-only.fk.invalid' }));
    expect(internal.status).toBe(200);
    expect((await internal.json()).message).toBe(FORGOT_PASSWORD_NOTICE);
    expect((await forgot.POST(post({ email: 'a@example.test' }))).status).toBe(503);
  });
});
