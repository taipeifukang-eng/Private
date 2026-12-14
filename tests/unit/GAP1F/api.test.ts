import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// 第二批 F 組 API：假 rpc，檢查路由分派、權限（缺什麼講清楚）、輸入驗證、錯誤碼補提示、工單 API 的遮蔽、舊工單列表篩選參數、需求單急迫程度。
const st = vi.hoisted(() => ({ calls: [] as { name: string; args: any }[], reply: {} as Record<string, any> }));
vi.mock('@/lib/workspace/general-affairs/server', async (orig) => {
  const real = await orig<typeof import('@/lib/workspace/general-affairs/server')>();
  return {
    ...real,
    rpc: async (_ctx: unknown, name: string, args: any) => {
      st.calls.push({ name, args });
      const r = st.reply[name];
      if (r instanceof Error) throw r;
      return { ok: true, status: r?.__status ?? 200, data: r?.__data ?? r, fee_id: r?.fee_id };
    },
  };
});
vi.mock('@/lib/workspace/general-affairs/work-order-photos', async (orig) => ({ ...(await orig<typeof import('@/lib/workspace/general-affairs/work-order-photos')>()), signPhotos: async () => [] }));
import { workOrderCostsApi } from '@/lib/workspace/general-affairs/work-order-costs';
import { workOrdersApi } from '@/lib/workspace/general-affairs/work-orders';
import { GaError } from '@/lib/workspace/general-affairs/server';
import { COST_ROW_KEYS } from '@/lib/workspace/general-affairs/work-order-cost-rules';
import { maskWorkOrderDetail, maskWorkOrderRow, parseListFilters, shapePrint } from '@/lib/workspace/general-affairs/work-order-rules';

const U = '3f2b1c4e-5d6a-4b7c-8d9e-0a1b2c3d4e5f';
const V = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const F = '11111111-2222-4333-8444-555555555555';
const ctxOf = (...codes: string[]): any => ({ permissions: { has: (c: string) => codes.includes(c) }, user: { id: 'u' }, isAdmin: false });
const COST_VIEW = 'general_affairs.work_order_cost.view';
const COST_MANAGE = 'general_affairs.work_order_cost.manage';
const PAY = 'general_affairs.purchase_payment.manage';
const req = (method: string, url: string, body?: unknown) => new NextRequest('http://x/api/workspace/general-affairs/work-order-costs' + url, { method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'content-type': 'application/json' } : undefined });
const reset = () => { st.calls = []; st.reply = {}; };
const err = async (p: Promise<Response>) => { try { await p; return null; } catch (e) { return e as GaError; } };

describe('GAP1F work-order-costs API 權限與路由', () => {
  it('沒有金額權限：每條路徑都 403 且不呼叫資料庫', async () => {
    reset();
    const ctx = ctxOf('general_affairs.work_order.update', 'general_affairs.work_order.view_all');
    for (const [m, url, rest, body] of [
      ['GET', `/${U}`, [U], undefined], ['POST', `/${U}/fees`, [U, 'fees'], { kind: 'ACTUAL' }], ['DELETE', `/${U}/fees/${F}`, [U, 'fees', F], undefined],
      ['POST', `/${U}/cost`, [U, 'cost'], { no_cost: true }], ['POST', `/${U}/backfill`, [U, 'backfill'], {}], ['GET', '/claimable', ['claimable'], undefined],
      ['POST', '/payment-preview', ['payment-preview'], { fee_ids: [F] }], ['POST', '/payment-create', ['payment-create'], { groups: [] }],
    ] as const) {
      const e = await err(workOrderCostsApi(ctx, req(m, url, body), rest as unknown as string[]));
      expect(e?.status, `${m} ${url}`).toBe(403);
    }
    expect(st.calls.length).toBe(0);
  });
  it('只能看（view）：能讀費用，不能填；轉請款缺請款管理講清楚', async () => {
    reset();
    const ctx = ctxOf(COST_VIEW);
    st.reply.ga_ws_wo_fee_list = { fees: [] };
    expect((await (await workOrderCostsApi(ctx, req('GET', `/${U}`), [U])).json()).data).toEqual({ fees: [] });
    expect((await err(workOrderCostsApi(ctx, req('POST', `/${U}/fees`, { kind: 'ACTUAL' }), [U, 'fees'])))?.message).toContain('填寫工單維修金額');
    const e = await err(workOrderCostsApi(ctx, req('GET', '/claimable'), ['claimable']));
    expect(e?.status).toBe(403);
    expect(e?.message).toContain('請款管理');
  });
  it('新增費用：驗證後把金額（含稅別換算）交給資料庫函式', async () => {
    reset();
    st.reply.ga_ws_wo_fee_save = { __status: 201, __data: { fees: [1] }, fee_id: F };
    const res = await workOrderCostsApi(ctxOf(COST_MANAGE), req('POST', `/${U}/fees`, { kind: 'actual', vendor_id: V, item_name: ' 工資 ', amount: 1050, tax_mode: 'INCLUDED' }), [U, 'fees']);
    expect(res.status).toBe(201);
    expect(st.calls[0]).toEqual({ name: 'ga_ws_wo_fee_save', args: { p_wo: U, p_payload: { kind: 'ACTUAL', vendor_id: V, item_name: '工資', amount_untaxed: 1000, tax_amount: 50 } } });
    expect((await res.json()).fee_id).toBe(F);
  });
  it('壞輸入在伺服端就擋（400、不呼叫資料庫）', async () => {
    reset();
    const ctx = ctxOf(COST_MANAGE, COST_VIEW, PAY);
    expect((await err(workOrderCostsApi(ctx, req('POST', `/${U}/fees`, { kind: 'ACTUAL', vendor_id: V, item_name: 'x', amount_untaxed: 1.5 }), [U, 'fees'])))?.status).toBe(400);
    expect((await err(workOrderCostsApi(ctx, req('POST', `/${U}/cost`, { warranty_charge: true }), [U, 'cost'])))?.status).toBe(400);
    expect((await err(workOrderCostsApi(ctx, req('POST', '/payment-preview', { fee_ids: [] }), ['payment-preview'])))?.status).toBe(400);
    expect((await err(workOrderCostsApi(ctx, req('POST', '/payment-preview', { fee_ids: ['x'] }), ['payment-preview'])))?.status).toBe(400);
    expect((await err(workOrderCostsApi(ctx, req('POST', '/payment-create', { groups: [{ vendor_id: V, lines: [{ fee_id: F }] }] }), ['payment-create'])))?.message).toContain('防重複識別碼');
    expect((await err(workOrderCostsApi(ctx, req('GET', '/not-a-uuid'), ['not-a-uuid'])))?.status).toBe(400);
    expect((await err(workOrderCostsApi(ctx, req('PUT', `/${U}`), [U])))?.status).toBe(405);
    expect(st.calls.length).toBe(0);
  });
  it('轉請款：預覽與建立；資料庫的錯誤代碼與訊息原樣傳出並補下一步提示', async () => {
    reset();
    const ctx = ctxOf(COST_VIEW, PAY);
    st.reply.ga_ws_wo_payment_preview = { groups: [] };
    await workOrderCostsApi(ctx, req('POST', '/payment-preview', { fee_ids: [F] }), ['payment-preview']);
    expect(st.calls[0]).toEqual({ name: 'ga_ws_wo_payment_preview', args: { p_fee_ids: [F] } });
    reset();
    st.reply.ga_ws_wo_payment_create = { __status: 201, __data: { count: 1, requests: [] } };
    const res = await workOrderCostsApi(ctx, req('POST', '/payment-create', { idempotency_key: 'k1', groups: [{ vendor_id: V, lines: [{ fee_id: F }] }] }), ['payment-create']);
    expect(res.status).toBe(201);
    expect(st.calls[0].args.p_key).toBe('k1');
    expect(st.calls[0].args.p_payload.groups[0].lines).toEqual([{ fee_id: F }]);
    reset();
    st.reply.ga_ws_wo_payment_create = new GaError(409, 'WO-123：這筆費用已在請款單內', { code: 'FEE_CLAIMED' });
    const e = await err(workOrderCostsApi(ctx, req('POST', '/payment-create', { idempotency_key: 'k2', groups: [{ vendor_id: V, lines: [{ fee_id: F }] }] }), ['payment-create']));
    expect(e?.status).toBe(409);
    expect((e?.extra as any)?.code).toBe('FEE_CLAIMED');
  });
});

describe('GAP1F 工單 API 遮蔽（資料庫之外的第二道防線）', () => {
  const costRow = { id: 'w', wo_no: 'WO-1', assignee_name: 'A', handling_method: 'h', vendor_id: V, vendor_name: '廠商', cost_state: 'FILLED', quote_total: 1, actual_total: 2, pay_light: 'NONE', cost_claim_locked: false, over_quote: false, cost_missing: false, warranty_state: 'IN', expected_done_date: '2026-12-20' };
  it('maskWorkOrderRow：沒有金額權限（即使是總務端）也移除金額與廠商；非總務端再移除處理人', () => {
    const ga = maskWorkOrderRow(costRow, true, false);
    for (const k of COST_ROW_KEYS) expect(k in ga, k).toBe(false);
    expect(ga.assignee_name).toBe('A');
    const store = maskWorkOrderRow(costRow, false, false);
    expect('assignee_name' in store).toBe(false);
    expect(store.warranty_state).toBe('IN');
    expect(maskWorkOrderRow(costRow, true, true)).toBe(costRow);
    expect(maskWorkOrderRow(costRow, true).vendor_id).toBe(V); // 舊呼叫方式（兩個參數）維持原行為
  });
  it('maskWorkOrderDetail：沒有金額權限就移除整個 cost 區塊', () => {
    const d = { work_order: costRow, timeline: [], parts: [], cost: { fees: [{ amount_total: 5 }] }, ga_side: true };
    expect('cost' in maskWorkOrderDetail(d, true, false)).toBe(false);
    expect(hasKey(maskWorkOrderDetail(d, true, false).work_order, 'vendor_id')).toBe(false);
    expect('cost' in maskWorkOrderDetail(d, true, true)).toBe(true);
  });
  it('列印：任何身分都不含金額與廠商', () => {
    const p = shapePrint({ work_order: costRow, public_timeline: [], include_internal: false }, [], true, false);
    for (const k of COST_ROW_KEYS) expect(k in p.work_order, k).toBe(false);
  });
  it('列表 API：沒有金額權限的使用者，資料庫就算多送也被移除；有權限者保留；帶回金額權限旗標', async () => {
    reset();
    st.reply.ga_ws_wo_list = { rows: [costRow], total: 1, focus_counts: {}, extra_counts: { overdue: 1 } };
    const url = 'http://x/api/workspace/general-affairs/work-orders?attention=overdue&priority=urgent';
    const store = await (await workOrdersApi(ctxOf('general_affairs.work_order.view_own_store'), new NextRequest(url), [])).json();
    for (const k of COST_ROW_KEYS) expect(k in store.data[0], k).toBe(false);
    expect(store.permissions.cost.canView).toBe(false);
    expect(st.calls[0].args.p_filters).toEqual({ overdue: true, priority: 'urgent' });
    const ga = await (await workOrdersApi(ctxOf('general_affairs.work_order.manage', COST_VIEW), new NextRequest(url), [])).json();
    expect(ga.data[0].vendor_id).toBe(V);
    expect(ga.permissions.cost.canView).toBe(true);
    expect(ga.extra_counts).toEqual({ overdue: 1 });
  });
  it('詳情 API：資料庫沒標 cost_side（即使 API 層有權限）也不送 cost 區塊', async () => {
    reset();
    st.reply.ga_ws_wo_get = { work_order: costRow, timeline: [], parts: [], attachments: [], legacy_photos: [], abilities: {}, ga_side: true, cost_side: false, cost: { fees: [{ amount_total: 5 }] } };
    const j = await (await workOrdersApi(ctxOf('general_affairs.work_order.manage', COST_VIEW), new NextRequest(`http://x/api/workspace/general-affairs/work-orders/${U}`), [U])).json();
    expect('cost' in j.data).toBe(false);
    expect('vendor_id' in j.data.work_order).toBe(false);
  });
  it('排程 API（急迫程度與預計完工日）：只有工單更新／管理權限；驗證後交給資料庫', async () => {
    reset();
    const e = await err(workOrdersApi(ctxOf('general_affairs.work_order.view_all'), new NextRequest(`http://x/api/workspace/general-affairs/work-orders/${U}/schedule`, { method: 'PATCH', body: JSON.stringify({ priority: 'high' }) }), [U, 'schedule']));
    expect(e?.status).toBe(403);
    st.reply.ga_ws_wo_schedule_set = { id: U };
    await workOrdersApi(ctxOf('general_affairs.work_order.update'), new NextRequest(`http://x/api/workspace/general-affairs/work-orders/${U}/schedule`, { method: 'PATCH', body: JSON.stringify({ priority: 'high', expected_done_date: '2026-12-31' }) }), [U, 'schedule']);
    expect(st.calls[0]).toEqual({ name: 'ga_ws_wo_schedule_set', args: { p_wo: U, p_payload: { priority: 'high', expected_done_date: '2026-12-31' } } });
    reset();
    const bad = await err(workOrdersApi(ctxOf('general_affairs.work_order.update'), new NextRequest(`http://x/api/workspace/general-affairs/work-orders/${U}/schedule`, { method: 'PATCH', body: JSON.stringify({ expected_done_date: 'x' }) }), [U, 'schedule']));
    expect(bad?.status).toBe(400);
    expect(st.calls.length).toBe(0);
  });
  it('列表篩選參數：attention 擴充 overdue／cost_missing；請款狀態與急迫程度；壞值擋', () => {
    expect(parseListFilters(new URLSearchParams({ attention: 'overdue' }))).toEqual({ overdue: true });
    expect(parseListFilters(new URLSearchParams({ attention: 'cost_missing' }))).toEqual({ cost_missing: true });
    expect(parseListFilters(new URLSearchParams({ attention: 'store_rejected' }))).toEqual({ focus: 'store_rejected' });
    expect(parseListFilters(new URLSearchParams({ pay_light: 'paid', priority: 'URGENT' }))).toEqual({ pay_light: 'PAID', priority: 'urgent' });
    expect(() => parseListFilters(new URLSearchParams({ attention: 'x' }))).toThrow('待辦篩選錯誤');
    expect(() => parseListFilters(new URLSearchParams({ pay_light: 'x' }))).toThrow('請款狀態篩選錯誤');
    expect(() => parseListFilters(new URLSearchParams({ priority: 'x' }))).toThrow('急迫程度篩選錯誤');
  });
});

const hasKey = (o: any, k: string) => k in (o || {});
