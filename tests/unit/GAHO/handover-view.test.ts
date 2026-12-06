import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';

// 查詢一律回空資料；這裡只驗權限判斷，不連資料庫。
const hold = vi.hoisted(() => ({ order: null as any }));
vi.mock('@/lib/workspace/server', async (orig) => {
  const real = await orig<typeof import('@/lib/workspace/server')>();
  const chain: any = new Proxy(() => chain, {
    get: (_t, p) => (p === 'maybeSingle' ? () => Promise.resolve({ data: hold.order, error: null }) : p === 'then' ? (res: any) => res({ data: [], error: null, count: 0 }) : chain),
    apply: () => chain,
  });
  return { ...real, adminClient: () => ({ rpc: async () => ({ data: [], error: null }), from: () => chain }) };
});

import { dbCan, GA, gaFlags } from '@/lib/workspace/general-affairs/access';
import { custodyHandoversApi, custodyHoldingApi } from '@/lib/workspace/general-affairs/custody';
import { handoversApi } from '@/lib/workspace/general-affairs/handovers';
import { workspaceNavigation } from '@/lib/workspace/navigation';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const ctxOf = (...codes: string[]) => ({ user: { id: '11111111-1111-4111-8111-111111111111' }, permissions: new Set(codes) }) as any;
const req = (method: string, url = 'http://x/api/workspace/general-affairs/custody-handovers') => new NextRequest(url, { method });
const status = async (p: Promise<unknown>) => { try { const r: any = await p; return r?.status ?? 200; } catch (e: any) { return e?.status ?? 500; } };

describe('交接唯讀權限 general_affairs.handover.view：權限碼與前端旗標', () => {
  it('權限碼', () => {
    expect(GA.handoverView).toBe('general_affairs.handover.view');
  });
  it('只有 view：看得到交接單與兩個人員設備頁，但 manage 旗標是 false', () => {
    const has = (...c: string[]) => c.some((x) => x === GA.handoverView);
    const f = gaFlags(has, false, false, false, has);
    expect(f.gaHandover).toBe(true);
    expect(f.gaHandoverRead).toBe(true);
    expect(f.gaHandoverManage).toBe(false);
    expect(f.gaHandoverSign).toBe(false);
  });
  it('只有 manage：讀寫旗標都是 true；只有 sign：只看得到店長交接單與點收頁', () => {
    const only = (code: string) => (...c: string[]) => c.includes(code);
    const m = gaFlags(only(GA.handoverManage), false, false, false, only(GA.handoverManage));
    expect([m.gaHandover, m.gaHandoverRead, m.gaHandoverManage]).toEqual([true, true, true]);
    const s = gaFlags(only(GA.handoverSign), false, false, false, only(GA.handoverSign));
    expect([s.gaHandover, s.gaHandoverRead, s.gaHandoverManage, s.gaHandoverSign]).toEqual([true, false, false, true]);
  });
  it('只有 view 的人，左側選單的總務服務中心入口與只有 manage 的人一致', () => {
    const ctxWith = (codes: string[]) => ({ isAdmin: false, roleCodes: new Set<string>(), has: (...c: string[]) => c.some((x) => codes.includes(x)) }) as any;
    const entryOf = (codes: string[]) => workspaceNavigation(ctxWith(codes), {}).flatMap((g: any) => g.items).find((i: any) => i.href === '/general-affairs');
    expect(!!entryOf(['general_affairs.handover.view'])).toBe(!!entryOf(['general_affairs.handover.manage']));
    expect(entryOf(['general_affairs.handover.view'])).toBeTruthy();
  });
  it('dbCan：view 與 manage 各自獨立', () => {
    expect(dbCan(new Set([GA.handoverView]), GA.handoverManage)).toBe(false);
    expect(dbCan(new Set([GA.handoverView]), GA.handoverView, GA.handoverManage)).toBe(true);
  });
});

describe('交接唯讀權限：API 讀可寫不可（直接呼叫也要 403）', () => {
  const viewer = ctxOf(GA.handoverView);
  const manager = ctxOf(GA.handoverManage);
  const nobody = ctxOf(GA.custodyView);
  it('人員設備交接單：view 可讀清單、明細、選人員；寫入全部 403', async () => {
    expect(await status(custodyHandoversApi(viewer, req('GET'), []))).toBe(200);
    expect(await status(custodyHandoversApi(viewer, req('GET'), ['employees']))).toBe(200);
    expect(await status(custodyHandoversApi(viewer, req('POST'), []))).toBe(403);
    for (const [m, rest] of [['PATCH', ['a']], ['POST', ['a', 'sign']], ['POST', ['a', 'close']], ['POST', ['a', 'cancel']]] as const) {
      expect(await status(custodyHandoversApi(viewer, req(m), [...rest])), `${m} ${rest.join('/')}`).toBe(403);
    }
  });
  it('總務暫管清單：view 可讀；整份轉給新人 403', async () => {
    expect(await status(custodyHoldingApi(viewer, req('GET', 'http://x/h'), []))).toBe(200);
    expect(await status(custodyHoldingApi(viewer, req('POST', 'http://x/h'), ['a', 'transfer']))).toBe(403);
  });
  it('沒有 view 也沒有 manage：連讀都 403', async () => {
    expect(await status(custodyHandoversApi(nobody, req('GET'), []))).toBe(403);
    expect(await status(custodyHoldingApi(nobody, req('GET', 'http://x/h'), []))).toBe(403);
    expect(await status(handoversApi(nobody, req('GET', 'http://x/handovers'), []))).toBe(403);
  });
  it('manage：讀與寫的權限檢查都放行（寫入會進到內容驗證，不是 403 權限不足）', async () => {
    expect(await status(custodyHandoversApi(manager, req('GET'), []))).toBe(200);
    const r: any = await custodyHandoversApi(manager, req('POST'), []).catch((e) => e);
    expect(r?.status).not.toBe(403);
  });
  it('店長交接單：view 可讀全部；建單、點收、簽名、結案、取消、選項 403', async () => {
    expect(await status(handoversApi(viewer, req('GET', 'http://x/handovers'), []))).toBe(200);
    expect(await status(handoversApi(viewer, req('POST', 'http://x/handovers'), []))).toBe(403);
    expect(await status(handoversApi(viewer, req('GET', 'http://x/handovers/options'), ['options']))).toBe(403);
    for (const act of ['close', 'cancel']) {
      expect(await status(handoversApi(viewer, req('POST', 'http://x/handovers/a/' + act), ['a', act])), act).toBe(403);
    }
  });
});

describe('交接唯讀權限：people／check／sign 的 403 與簽名圖不外洩', () => {
  const UID = '22222222-2222-4222-8222-222222222222';
  const viewer = ctxOf(GA.handoverView);
  it('view 呼叫 people、check、sign 都是 403（用 UUID 走到權限檢查）', async () => {
    hold.order = { id: UID, status: 'PENDING_SIGN', out_user_id: UID, in_user_id: UID, out_signed_at: null, in_signed_at: null };
    expect(await status(handoversApi(viewer, req('GET', 'http://x/handovers/people?q=a'), ['people']))).toBe(403);
    expect(await status(handoversApi(viewer, req('POST', `http://x/handovers/${UID}/check`), [UID, 'check']))).toBe(403);
    expect(await status(handoversApi(viewer, req('POST', `http://x/handovers/${UID}/sign`), [UID, 'sign']))).toBe(403);
  });
  const order = (o: any = {}) => ({ id: UID, handover_no: 'H1', store_id: UID, status: 'WAITING_CLOSE', out_user_id: UID, in_user_id: '33333333-3333-4333-8333-333333333333', out_name: 'A', in_name: 'B', out_signed_at: '2026-12-01T00:00:00Z', in_signed_at: null, out_signature: 'data:image/png;base64,AAAA', in_signature: null, ...o });
  it('one()：只有 view 且不是單上當事人，不回簽名圖與 sign_url，只回已簽／未簽布林', async () => {
    hold.order = order();
    const r: any = await handoversApi(viewer, req('GET', `http://x/handovers/${UID}`), [UID]);
    const d = (await r.json()).data;
    expect(d.out_signature).toBeUndefined();
    expect(d.in_signature).toBeUndefined();
    expect(d.sign_url).toBeNull();
    expect(JSON.stringify(d)).not.toContain('data:image');
    expect([d.out_signed, d.in_signed]).toEqual([true, false]);
    expect(d.canView).toBe(true);
    expect(d.canSign).toBe(false);
  });
  it('one()：manage 與單上店長看得到簽名圖', async () => {
    hold.order = order();
    const m: any = await (await handoversApi(ctxOf(GA.handoverManage), req('GET', `http://x/handovers/${UID}`), [UID])).json();
    expect(m.data.out_signature).toContain('data:image');
    hold.order = order({ out_user_id: '11111111-1111-4111-8111-111111111111' });
    const party: any = await (await handoversApi(ctxOf(GA.handoverView, GA.handoverSign), req('GET', `http://x/handovers/${UID}`), [UID])).json();
    expect(party.data.out_signature).toContain('data:image');
  });
});

describe('補丁 108 與 DEV 遷移檔', () => {
  const DEV = 'supabase/workspace-dev/20261206100000_ga_handover_view';
  const PROD = 'docs/vue-workspace/parity-plan/m9-sql/108_ga_handover_view';
  const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];
  it('五個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('新增權限碼 view 並只授權 admin 角色；不替換任何函式', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).toContain("'general_affairs.handover.view'");
      expect(t, f).toContain("r.code = 'admin'");
      expect(t, f).toContain('ON CONFLICT (code) DO UPDATE');
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION/i);
    }
  });
  it('正式區檔與 DEV 檔的本體一致（只差檔頭）', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${PROD}.sql`))).toBe(body(read(`${DEV}.sql`)));
    expect(body(read(`${PROD}.rollback.sql`))).toBe(body(read(`${DEV}.rollback.sql`)));
  });
  it('rollback 刪 role_permissions 與權限；verify 檢查存在、只有 admin、寫入函式仍是 manage', () => {
    const rb = read(`${PROD}.rollback.sql`);
    expect(rb).toContain('DELETE FROM public.role_permissions');
    expect(rb).toContain("DELETE FROM public.permissions WHERE code = 'general_affairs.handover.view'");
    const v = read(`${PROD}.verify.sql`);
    expect(v).toContain('只有 admin 角色有這個權限');
    expect(v).toContain('ga_ws_custody_handover_create');
    expect(v).toContain('ga_ws_custody_holding_transfer');
    expect(v.replace(/--.*$/gm, '')).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i);
  });
  it('103 的寫入函式仍只認 manage（DEV 遷移沒被改、108 不動它們）', () => {
    const t = read('supabase/workspace-dev/20261204140000_ga_handover.sql');
    expect(t).not.toContain('general_affairs.handover.view');
  });
  it('DEV 套用腳本有環境守衛；README 有 108 段落且寫明在 107 之後、尚未套用', () => {
    const s = read('scripts/apply-workspace-ga-handover-view-dev.cjs');
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain("startsWith(\"mjpd\")");
    const readme = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(readme).toContain('108_ga_handover_view');
    expect(readme).toMatch(/108[\s\S]{0,300}尚未套用/);
  });
  it('正式區 103 檔的函式本體沒有被 108 改動（108 不含 103 的任何函式名）', () => {
    for (const f of [`${PROD}.sql`, `${PROD}.rollback.sql`]) expect(read(f)).not.toMatch(/ga_ws_(custody_)?(handover|holding)/);
  });
});
