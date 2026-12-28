// 用真正的模擬 LINE 伺服器走一輪：授權 → 換憑證 → 驗證 → 個人資料。
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LineEndpoints, LineLoginConfig } from '@/lib/workspace/line-login/config';
import { buildAuthorizeUrl, resolveLineIdentity } from '@/lib/workspace/line-login/line-client';

const { createMockLineServer } = createRequire(import.meta.url)('../../../scripts/mock-line-server.cjs');
const config: LineLoginConfig = {
  channelId: 'unit-channel', channelSecret: 'unit-secret', baseUrl: 'http://localhost:3012',
  redirectUri: 'http://localhost:3012/api/workspace/auth/line/callback',
};
let server: any;
let endpoints: LineEndpoints;
beforeAll(async () => {
  server = createMockLineServer({ clientId: config.channelId, clientSecret: config.channelSecret });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  endpoints = {
    authorize: `${base}/oauth2/v2.1/authorize`, token: `${base}/oauth2/v2.1/token`,
    verify: `${base}/oauth2/v2.1/verify`, profile: `${base}/v2/profile`,
  };
});
afterAll(() => new Promise((done) => server.close(done)));

const input = (mobile = false) => ({
  config, endpoints, state: 'state-1234567890abcdef', nonce: 'nonce-1', codeVerifier: 'v'.repeat(43), mobile,
});
async function authorize(action = 'allow') {
  const url = new URL(buildAuthorizeUrl(input()));
  const form = new URLSearchParams(url.search);
  form.set('line_user_id', 'U-unit');
  form.set('display_name', '單元測試');
  form.set('action', action);
  const response = await fetch(endpoints.authorize, { method: 'POST', body: form, redirect: 'manual' });
  return new URL(response.headers.get('location')!);
}

describe('授權網址', () => {
  it('電腦帶 prompt=login consent（空白為 %20），手機不帶', () => {
    const desktop = buildAuthorizeUrl(input());
    expect(desktop).toContain('scope=profile%20openid');
    expect(desktop).toContain('prompt=login%20consent');
    expect(desktop).toContain('code_challenge_method=S256');
    expect(desktop).not.toContain(config.channelSecret);
    expect(desktop).not.toContain('v'.repeat(43));
    expect(buildAuthorizeUrl(input(true))).not.toContain('prompt=');
  });
});

describe('換取身分', () => {
  const resolve = (code: string, extra = {}) =>
    resolveLineIdentity({ config, endpoints, code, codeVerifier: 'v'.repeat(43), nonce: 'nonce-1', ...extra });
  it('成功取得 LINE 身分；授權碼只能用一次', async () => {
    const code = (await authorize()).searchParams.get('code')!;
    await expect(resolve(code)).resolves.toEqual({ userId: 'U-unit', displayName: '單元測試', pictureUrl: null });
    await expect(resolve(code)).rejects.toThrow('換取憑證失敗');
  });
  it('PKCE、nonce、secret 錯誤都拒絕，訊息不含祕密', async () => {
    for (const extra of [{ codeVerifier: 'x'.repeat(43) }, { nonce: 'other' }, { config: { ...config, channelSecret: 'wrong-secret' } }]) {
      const code = (await authorize()).searchParams.get('code')!;
      const error = await resolve(code, extra).catch((e) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toMatch(/secret|wrong/);
      expect((error as Error).message).not.toContain(code);
    }
  });
  it('取消授權帶回 access_denied', async () => {
    expect((await authorize('cancel')).searchParams.get('error')).toBe('access_denied');
  });
});
