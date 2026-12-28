import { beforeEach, describe, expect, it, vi } from 'vitest';

const admin = { auth: { admin: { getUserById: vi.fn(), generateLink: vi.fn() } } };
const client = { auth: { verifyOtp: vi.fn(), signOut: vi.fn() } };
vi.mock('@/lib/workspace/server', () => ({
  adminClient: () => admin,
  sessionClient: () => client,
  WorkspaceError: class extends Error {
    constructor(public status: number, message: string) { super(message); }
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
const { signInAsUser, signOutEverywhere } = await import('@/lib/workspace/line-login/session');

const user = { id: 'u1', email: 'a@example.test' };
const link = (id = 'u1') => ({ data: { user: { id }, properties: { hashed_token: 'h', verification_type: 'magiclink' } }, error: null });
beforeEach(() => {
  vi.resetAllMocks();
  admin.auth.admin.getUserById.mockResolvedValue({ data: { user }, error: null });
  admin.auth.admin.generateLink.mockResolvedValue(link());
  client.auth.verifyOtp.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
  client.auth.signOut.mockResolvedValue({ error: null });
});

describe('signInAsUser', () => {
  it('用 auth 的 Email 產生憑證並兌換', async () => {
    await expect(signInAsUser('u1')).resolves.toEqual({ id: 'u1', email: user.email });
    expect(admin.auth.admin.generateLink).toHaveBeenCalledWith({ type: 'magiclink', email: user.email });
  });
  it('帳號不存在或停用時不產生憑證', async () => {
    admin.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { status: 404 } });
    await expect(signInAsUser('u1')).rejects.toMatchObject({ code: 'not_found' });
    admin.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { ...user, banned_until: '2999-01-01' } }, error: null });
    await expect(signInAsUser('u1')).rejects.toMatchObject({ code: 'disabled' });
    expect(admin.auth.admin.generateLink).not.toHaveBeenCalled();
  });
  it('憑證被別的登入作廢時重試一次', async () => {
    client.auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { status: 403 } });
    await expect(signInAsUser('u1')).resolves.toBeTruthy();
    expect(admin.auth.admin.generateLink).toHaveBeenCalledTimes(2);
    client.auth.verifyOtp.mockResolvedValue({ data: {}, error: { status: 403 } });
    await expect(signInAsUser('u1')).rejects.toMatchObject({ code: 'failed' });
  });
  it('429 回「登入人數較多」', async () => {
    client.auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { status: 429 } });
    await expect(signInAsUser('u1')).rejects.toMatchObject({ status: 429, message: '登入人數較多，請稍後再試' });
  });
  it('憑證對應到別的帳號時拒絕', async () => {
    admin.auth.admin.generateLink.mockResolvedValueOnce(link('u2'));
    await expect(signInAsUser('u1')).rejects.toMatchObject({ code: 'failed' });
    expect(client.auth.verifyOtp).not.toHaveBeenCalled();
    client.auth.verifyOtp.mockResolvedValueOnce({ data: { user: { id: 'u2' } }, error: null });
    await expect(signInAsUser('u1')).rejects.toMatchObject({ code: 'failed' });
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});

describe('signOutEverywhere', () => {
  it('兌換後全域登出；登出失敗要丟錯', async () => {
    await expect(signOutEverywhere('u1')).resolves.toBeUndefined();
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: 'global' });
    client.auth.signOut.mockResolvedValueOnce({ error: { status: 500 } });
    await expect(signOutEverywhere('u1')).rejects.toMatchObject({ code: 'failed' });
  });
});
