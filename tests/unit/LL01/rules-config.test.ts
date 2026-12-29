import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { lineEndpoints, lineLoginConfig } from '@/lib/workspace/line-login/config';
import { isToken, pkceChallenge, randomToken, sha256Hex } from '@/lib/workspace/line-login/crypto';
import {
  displayEmail, INTERNAL_EMAIL_DOMAIN, isInternalEmail, isMobileUserAgent, LINE_ERROR_TEXT, lineStatusOf, maskName,
} from '@/lib/workspace/line-login/rules';

const DEV = 'https://mjpdfpxqttbhzeimmtqr.supabase.co';
const full = {
  LINE_LOGIN_ENABLED: 'true', LINE_LOGIN_CHANNEL_ID: '123', LINE_LOGIN_CHANNEL_SECRET: 'unit-secret',
  LINE_LOGIN_BASE_URL: 'http://localhost:3012/',
};

describe('rules', () => {
  it('不 import 任何模組（Vue 與 Next 共用）', () => {
    expect(readFileSync('lib/workspace/line-login/rules.ts', 'utf8')).not.toMatch(/^\s*import\s|require\(/m);
  });
  it('內部代號信箱不顯示', () => {
    const fake = `abc@${INTERNAL_EMAIL_DOMAIN}`;
    expect(isInternalEmail(fake.toUpperCase())).toBe(true);
    expect(isInternalEmail(`a@x${INTERNAL_EMAIL_DOMAIN}`)).toBe(false);
    expect(displayEmail(fake)).toBe('');
    expect(displayEmail(null)).toBe('');
    expect(displayEmail('a@example.test')).toBe('a@example.test');
  });
  it('姓名遮罩', () => {
    expect(maskName('王小明')).toBe('王○明');
    expect(maskName('王明')).toBe('王○');
    expect(maskName('歐陽小明')).toBe('歐○○明');
    expect(maskName('')).toBe('');
  });
  it('LINE 狀態', () => {
    const now = Date.parse('2026-12-28T00:00:00Z');
    expect(lineStatusOf({}, now)).toBe('none');
    expect(lineStatusOf({ inviteExpiresAt: '2026-12-29T00:00:00Z' }, now)).toBe('invited');
    expect(lineStatusOf({ inviteExpiresAt: '2026-12-27T00:00:00Z' }, now)).toBe('expired');
    expect(lineStatusOf({ boundAt: '2026-12-01T00:00:00Z', inviteExpiresAt: '2026-12-27T00:00:00Z' }, now)).toBe('bound');
  });
  it('資料庫代碼都有中文說明', () => {
    for (const code of ['invite_invalid', 'invite_expired', 'invite_locked', 'already_bound', 'line_taken', 'admin_target',
      'no_employee_code', 'duplicate_employee_code', 'disabled', 'code_mismatch', 'ticket_invalid', 'state_invalid', 'not_found'])
      expect(LINE_ERROR_TEXT[code]).toBeTruthy();
  });
  it('手機判斷，判斷不出來當電腦', () => {
    expect(isMobileUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toBe(true);
    expect(isMobileUserAgent('Mozilla/5.0 (Windows NT 10.0)')).toBe(false);
    expect(isMobileUserAgent(null)).toBe(false);
  });
});

describe('config', () => {
  it('沒開或缺任何必填值都視為未開啟，且訊息不含設定值', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(lineLoginConfig({ ...full, LINE_LOGIN_ENABLED: '1' })).toBeNull();
    for (const key of ['LINE_LOGIN_CHANNEL_ID', 'LINE_LOGIN_CHANNEL_SECRET', 'LINE_LOGIN_BASE_URL'])
      expect(lineLoginConfig({ ...full, [key]: '' })).toBeNull();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('unit-secret');
    warn.mockRestore();
  });
  it('callback 網址由 BASE 組成', () => {
    expect(lineLoginConfig(full)?.redirectUri).toBe('http://localhost:3012/api/workspace/auth/line/callback');
  });
  it('模擬 LINE 只在本機＋DEV＋localhost 採用', () => {
    const env = { NEXT_PUBLIC_SUPABASE_URL: DEV, LINE_LOGIN_MOCK_BASE: 'http://127.0.0.1:3013' };
    expect(lineEndpoints(env).token).toBe('http://127.0.0.1:3013/oauth2/v2.1/token');
    for (const bad of [
      { ...env, VERCEL_ENV: 'preview' },
      { ...env, VERCEL_ENV: 'production' },
      { ...env, NEXT_PUBLIC_SUPABASE_URL: 'https://other.supabase.co' },
      { ...env, LINE_LOGIN_MOCK_BASE: 'http://evil.example.com' },
      { ...env, LINE_LOGIN_MOCK_BASE: 'http://localhost.evil.example.com' },
    ]) {
      expect(lineEndpoints(bad).token).toBe('https://api.line.me/oauth2/v2.1/token');
      expect(lineEndpoints(bad).authorize).toBe('https://access.line.me/oauth2/v2.1/authorize');
    }
  });
});

describe('crypto', () => {
  it('權杖格式、SHA-256 與 PKCE S256', () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isToken(randomToken())).toBe(true);
    expect(isToken("a'b")).toBe(false);
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    // RFC 7636 附錄 B 的範例
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});
