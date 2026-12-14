import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import * as XLSX from 'xlsx';

// 到期提醒 API：假 rpc，檢查路由分派、驗證、錯誤碼，以及清冊 Excel／CSV 的內容（欄位、防公式注入、不含金額）。
const st = vi.hoisted(() => ({ calls: [] as { name: string; args: any }[], reply: {} as Record<string, any> }));
vi.mock('@/lib/workspace/general-affairs/server', async (orig) => {
  const real = await orig<typeof import('@/lib/workspace/general-affairs/server')>();
  return {
    ...real,
    rpc: async (_ctx: unknown, name: string, args: any) => {
      st.calls.push({ name, args });
      const r = st.reply[name];
      if (r instanceof Error) throw r;
      return { ok: true, status: 200, data: r };
    },
  };
});
import { dueBoardApi } from '@/lib/workspace/general-affairs/due-board';
import { GaError } from '@/lib/workspace/general-affairs/server';

const ctx: any = {};
const U = '3f2b1c4e-5d6a-4b7c-8d9e-0a1b2c3d4e5f';
const req = (method: string, url: string, body?: unknown) => new NextRequest('http://x/api/workspace/general-affairs/due-board' + url, { method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'content-type': 'application/json' } : undefined });
const reset = () => { st.calls = []; st.reply = {}; };
const err = async (p: Promise<Response>) => { try { await p; return null; } catch (e) { return e as GaError; } };

describe('GAP1E due-board API', () => {
  it('看板：參數轉成資料庫函式的篩選，回傳分頁與計數', async () => {
    reset();
    st.reply.ga_ws_due_board = { rows: [{ title: 'A' }], total: 41, counts: { overdue: 1, d30: 2, d60: 3, d90: 4, within30: 3, all: 10 }, sources: ['EQUIPMENT_LIFE'], can_manage: true, can_export: true, unset_life_count: 2, today: '2026-12-09' };
    const res = await dueBoardApi(ctx, req('GET', `?tab=d30&status=all&source=EQUIPMENT_LIFE&storeId=${U}&q=冷氣&page=2&pageSize=20`), []);
    const j = await res.json();
    expect(st.calls[0].args.p_filters).toEqual({ source: 'EQUIPMENT_LIFE', tab: 'd30', status: 'all', store_id: U, q: '冷氣' });
    expect(st.calls[0].args.p_page).toBe(2);
    expect(j.meta).toEqual({ page: 2, pageSize: 20, total: 41, totalPages: 3 });
    expect(j.canManage).toBe(true);
    expect(j.unsetLifeCount).toBe(2);
  });
  it('看板：壞參數 400', async () => {
    reset();
    expect((await err(dueBoardApi(ctx, req('GET', '?tab=zzz'), [])))?.status).toBe(400);
    expect((await err(dueBoardApi(ctx, req('GET', '?storeId=x'), [])))?.status).toBe(400);
    expect(st.calls.length).toBe(0);
  });
  it('批次標狀態：不需處理沒原因在伺服端就擋（不呼叫資料庫）', async () => {
    reset();
    const e = await err(dueBoardApi(ctx, req('POST', '/status', { status: 'NOT_NEEDED', items: [{ source: 'EQUIPMENT_LIFE', ref_id: U, due_date: '2026-12-20' }] }), ['status']));
    expect(e?.status).toBe(400);
    expect(e?.message).toContain('必須填寫原因');
    expect(st.calls.length).toBe(0);
  });
  it('批次標狀態：把驗證後的內容交給資料庫函式；資料庫回 403 原樣傳出（店長）', async () => {
    reset();
    st.reply.ga_ws_due_set_status = { total: 1, updated: 1, unchanged: 0, skipped: [] };
    const res = await dueBoardApi(ctx, req('POST', '/status', { status: 'DONE', note: ' 已續約 ', items: [{ source: 'VENDOR_CONTRACT', ref_id: U, due_date: '2026-12-20' }] }), ['status']);
    expect((await res.json()).data.updated).toBe(1);
    expect(st.calls[0].args).toEqual({ p_items: [{ source: 'VENDOR_CONTRACT', ref_id: U, due_date: '2026-12-20' }], p_status: 'DONE', p_reason: null, p_note: '已續約' });
    reset();
    st.reply.ga_ws_due_set_status = new GaError(403, '只有總務可以標示到期提醒的處理狀態，店長只能留備註', { code: 'DUE_MANAGE_REQUIRED' });
    const e = await err(dueBoardApi(ctx, req('POST', '/status', { status: 'DONE', items: [{ source: 'VENDOR_CONTRACT', ref_id: U, due_date: '2026-12-20' }] }), ['status']));
    expect(e?.status).toBe(403);
  });
  it('備註與品類預設年數', async () => {
    reset();
    st.reply.ga_ws_due_note_add = { id: U };
    await dueBoardApi(ctx, req('POST', '/note', { source: 'EQUIPMENT_WARRANTY', ref_id: U, due_date: '2026-12-20', note: '已聯絡廠商' }), ['note']);
    expect(st.calls[0].args).toEqual({ p_source: 'EQUIPMENT_WARRANTY', p_ref_id: U, p_due_date: '2026-12-20', p_note: '已聯絡廠商' });
    expect((await err(dueBoardApi(ctx, req('POST', '/note', { source: 'EQUIPMENT_WARRANTY', ref_id: U, due_date: '2026-12-20', note: ' ' }), ['note'])))?.status).toBe(400);
    reset();
    st.reply.ga_ws_due_life_defaults_set = { updated: 1, skipped: [] };
    await dueBoardApi(ctx, req('POST', '/life-defaults', { items: [{ category_id: U, years: 3 }] }), ['life-defaults']);
    expect(st.calls[0].args).toEqual({ p_items: [{ category_id: U, years: 3 }], p_overwrite: false });
    expect((await err(dueBoardApi(ctx, req('POST', '/life-defaults', { items: [{ category_id: U, years: 0 }] }), ['life-defaults'])))?.status).toBe(400);
  });
  it('方法與路徑：不支援的回 405／404', async () => {
    reset();
    expect((await err(dueBoardApi(ctx, req('DELETE', ''), [])))?.status).toBe(405);
    expect((await err(dueBoardApi(ctx, req('GET', '/nope'), ['nope'])))?.status).toBe(404);
    expect((await err(dueBoardApi(ctx, req('GET', '/status'), ['status'])))?.status).toBe(404);
    expect((await err(dueBoardApi(ctx, req('GET', '/summary/x'), ['summary', 'x'])))?.status).toBe(404);
  });
  const rosterReply = {
    rows: [{ property_no: '=HYPERLINK("http://x")', part_code: '01MONI001', name: '螢幕', category: '螢幕', use_unit: '0001 店', custodian: '王小明', location: '櫃台', purchased_at: '2023-01-31', life_years: 3, life_due_date: '2026-01-31', days_left: -312, status: 'ACTIVE', handled_status: 'PENDING', purchase_amount: 9999 }],
    unset: [{ name: '+cmd', asset_code: 'X1', store_label: '0001 店', category: '印表機', purchased_at: null, life_years: 3, reason: 'NO_PURCHASED_AT' }], from: null, to: '2027-03-09', today: '2026-12-09',
  };
  it('清冊 Excel：兩個工作表、欄位固定、防公式注入、不含金額', async () => {
    reset();
    st.reply.ga_ws_due_roster = rosterReply;
    const res = await dueBoardApi(ctx, req('GET', '/roster?format=xlsx'), ['roster']);
    expect(res.headers.get('Content-Type')).toContain('spreadsheetml');
    expect(res.headers.get('Content-Disposition')).toContain('filename*=UTF-8');
    const wb = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['到期清冊', '未設年限']);
    const main = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['到期清冊'], { header: 1 });
    expect(main[0]).toEqual(['財編', '品號', '名稱', '品類', '使用單位', '保管人', '位置', '取得日', '耐用年數', '年限到期日', '剩餘天數', '狀態', '處理狀態']);
    expect(main[1][0]).toBe(`=HYPERLINK("http://x")`); // xlsx 不補單引號：字串儲存格是純文字型別，不會被當公式
    const a2: any = wb.Sheets['到期清冊'].A2;
    expect(a2.t).toBe('s');
    expect(a2.f).toBeUndefined();
    expect(main[1][8]).toBe(3);
    expect(JSON.stringify(wb)).not.toContain('9999');
    expect(JSON.stringify(main)).not.toMatch(/金額|9999/);
    // 儲存格一律是文字或數字，沒有公式
    for (const ws of Object.values(wb.Sheets)) for (const [k, c] of Object.entries(ws)) if (!k.startsWith('!')) expect((c as any).f, k).toBeUndefined();
    const un = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['未設年限'], { header: 1 });
    expect(un[1][0]).toBe('+cmd');
    expect(un[1][6]).toBe('沒有取得日');
  });
  it('清冊 CSV 與 JSON；格式錯誤 400；區間錯誤 400', async () => {
    reset();
    st.reply.ga_ws_due_roster = rosterReply;
    const csv = await (await dueBoardApi(ctx, req('GET', '/roster?format=csv&from=2026-01-01&to=2026-12-31&status=open'), ['roster'])).text();
    expect(csv).toContain(`'=HYPERLINK`);
    expect(csv).not.toContain('9999');
    expect(st.calls[0].args.p_filters).toEqual({ from: '2026-01-01', to: '2026-12-31', store_id: null, status: 'open' });
    const j = await (await dueBoardApi(ctx, req('GET', '/roster'), ['roster'])).json();
    expect(j.data.length).toBe(1);
    expect((await err(dueBoardApi(ctx, req('GET', '/roster?format=pdf'), ['roster'])))?.status).toBe(400);
    expect((await err(dueBoardApi(ctx, req('GET', '/roster?from=2026-12-31&to=2026-01-01'), ['roster'])))?.status).toBe(400);
  });
});
