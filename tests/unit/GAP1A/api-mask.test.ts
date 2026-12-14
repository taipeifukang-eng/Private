import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { ASSET_COST_COLUMNS, CATALOG_COST_KEYS, deepHasCostKey } from '@/lib/workspace/general-affairs/asset-cost-rules';

// 假資料庫：每個表一個列陣列；查詢忽略篩選，只驗「輸出有沒有金額」「查詢欄位有沒有金額」「寫入內容有沒有金額」。
const db = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, selects: [] as string[], updates: [] as any[], adminSelects: [] as string[] }));
function chainOf(table: string, log: string[], updates: any[]) {
  const chain: any = new Proxy(() => chain, {
    get: (_t, p) => {
      if (p === 'select') return (s: string) => { log.push(`${table}:${s}`); return chain; };
      if (p === 'update') return (u: any) => { updates.push(u); return chain; };
      if (p === 'maybeSingle' || p === 'single') return () => Promise.resolve({ data: (db.tables[table] || [])[0] ?? null, error: null });
      if (p === 'then') return (res: any) => res({ data: db.tables[table] || [], error: null, count: (db.tables[table] || []).length });
      return chain;
    },
    apply: () => chain,
  });
  return chain;
}
const costRpc = vi.hoisted(() => ({ calls: [] as any[], rows: [] as any[] }));
vi.mock('@/lib/workspace/server', async (orig) => {
  const real = await orig<typeof import('@/lib/workspace/server')>();
  return { ...real, adminClient: () => ({ from: (t: string) => chainOf(t, db.adminSelects, []), storage: { from: () => ({ createSignedUrls: async () => ({ data: [] }) }) } }) };
});

import { equipmentApi } from '@/lib/workspace/general-affairs/assets';
import { propertyApi } from '@/lib/workspace/general-affairs/property';
import { GA } from '@/lib/workspace/general-affairs/access';

const EID = '11111111-1111-4111-8111-111111111111';
const baseRow = { id: EID, store_id: 's1', name: '冷氣', asset_code: 'IC01', status: 'ACTIVE', brand: 'D', model: 'X', serial_number: 'S', has_warranty: false, warranty_end_date: null, updated_at: '2026-12-01T00:00:00+00:00', specs: {}, part_id: null };
const costRow = { purchase_amount: 5000, acquisition_amount_gross: 5250, acquisition_amount_net: 5000 };

function ctxOf(...codes: string[]) {
  const auth = {
    from: (t: string) => chainOf(t, db.selects, db.updates),
    rpc: async (name: string, args: any) => {
      costRpc.calls.push({ name, args });
      if (name === 'ga_ws_equipment_cost') return { data: { ok: true, status: 200, data: costRpc.rows }, error: null };
      return { data: { ok: true, status: 200, data: {} }, error: null };
    },
  };
  return { user: { id: 'u1' }, permissions: new Set(codes), has: (...c: string[]) => c.some((x) => codes.includes(x)), roleCodes: new Set<string>(), auth } as any;
}
const req = (method: string, url: string, body?: unknown) => new NextRequest(url, { method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'content-type': 'application/json' } : undefined });
const json = async (p: Promise<Response>) => (await p).json();

beforeEach(() => {
  db.tables = { ga_equipment: [{ ...baseRow }], stores: [], ga_parts: [], ga_item_categories: [], ga_resource_attachments: [], ga_asset_transfers: [], ga_equipment_custody_v: [], ga_asset_classes: [], store_managers: [{ store_id: 's1' }] };
  db.selects = []; db.updates = []; db.adminSelects = []; costRpc.calls = []; costRpc.rows = [{ id: EID, ...costRow }];
});

describe('新版設備清單與詳情：沒有 asset_cost.view 就連金額鍵都沒有', () => {
  it('清單：設備查看者（沒金額權限）→ 金額鍵不存在、查詢欄位不含金額、沒呼叫取值函式', async () => {
    const body: any = await json(equipmentApi(ctxOf(GA.equipmentView), req('GET', 'http://x/equipment'), []));
    expect(body.data).toHaveLength(1);
    for (const k of ASSET_COST_COLUMNS) expect(body.data[0], k).not.toHaveProperty(k);
    expect(deepHasCostKey(body)).toBe(false);
    expect(body.permissions.seeCost).toBe(false);
    expect(costRpc.calls.filter((c) => c.name === 'ga_ws_equipment_cost')).toHaveLength(0); // 第二批 E 組：清單另外呼叫 ga_ws_due_life_for（年限到期日），與金額無關
    for (const s of db.selects) for (const k of ASSET_COST_COLUMNS) expect(s, `${k} in ${s}`).not.toContain(k);
  });
  it('清單：有金額權限 → 呼叫 ga_ws_equipment_cost 合併三個金額欄', async () => {
    const body: any = await json(equipmentApi(ctxOf(GA.equipmentView, GA.assetCostView), req('GET', 'http://x/equipment'), []));
    expect(body.data[0]).toMatchObject(costRow);
    expect(body.permissions.seeCost).toBe(true);
    expect(costRpc.calls[0]).toMatchObject({ name: 'ga_ws_equipment_cost', args: { p_ids: [EID] } });
  });
  it('清單：只有金額權限、沒有設備查看 → 照樣 403（金額權限不能當入口）', async () => {
    const r: any = await equipmentApi(ctxOf(GA.assetCostView), req('GET', 'http://x/equipment'), []).catch((e) => e);
    expect(r.status).toBe(403);
  });
  it('清單：店長（名單身分＋入口開關）→ 基本層級，永遠沒有金額，即使同時有金額權限', async () => {
    const body: any = await json(equipmentApi(ctxOf(GA.serviceAccess, GA.assetCostView), req('GET', 'http://x/equipment'), []));
    expect(body.permissions.level).toBe('basic');
    expect(body.permissions.seeCost).toBe(false);
    expect(deepHasCostKey(body)).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/5000|5250|serial_number/);
    expect(costRpc.calls).toHaveLength(0);
  });
  it('詳情：服務端整列讀到金額（模擬資料庫整列）也會被拿掉；有權限才合併回來', async () => {
    db.tables.ga_equipment = [{ ...baseRow, ...costRow }];
    const no: any = await json(equipmentApi(ctxOf(GA.equipmentView), req('GET', `http://x/equipment/${EID}`), [EID]));
    expect(deepHasCostKey(no)).toBe(false);
    expect(no.data.name).toBe('冷氣');
    const yes: any = await json(equipmentApi(ctxOf(GA.equipmentView, GA.assetCostView), req('GET', `http://x/equipment/${EID}`), [EID]));
    expect(yes.data).toMatchObject(costRow);
    // 對使用者身分的查詢只選 id（範圍檢查），不碰金額欄
    for (const s of db.selects) for (const k of ASSET_COST_COLUMNS) expect(s).not.toContain(k);
  });
  it('編輯：沒有金額權限送來的購買金額被丟掉，寫入內容不含金額；回傳不含金額', async () => {
    db.tables.ga_equipment = [{ ...baseRow, ...costRow }];
    const body: any = await json(equipmentApi(ctxOf(GA.equipmentManage), req('PATCH', `http://x/equipment/${EID}`, { expected_updated_at: baseRow.updated_at, name: '新名稱', purchase_amount: 1 }), [EID]));
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0].name).toBe('新名稱');
    for (const k of ASSET_COST_COLUMNS) expect(db.updates[0], k).not.toHaveProperty(k);
    expect(deepHasCostKey(body)).toBe(false);
  });
  it('編輯：有金額權限可以改購買金額', async () => {
    db.tables.ga_equipment = [{ ...baseRow, ...costRow }];
    await json(equipmentApi(ctxOf(GA.equipmentManage, GA.assetCostView), req('PATCH', `http://x/equipment/${EID}`, { expected_updated_at: baseRow.updated_at, purchase_amount: 9999 }), [EID]));
    expect(db.updates[0].purchase_amount).toBe(9999);
  });
});

describe('新版財產目錄：沒有 asset_cost.view 就沒有含稅／未稅金額', () => {
  const row = { id: EID, asset_code: 'IC01', name: '冷氣', property_no: 'P1', property_type: 'LEDGER', store_id: null, use_department_id: null, status: 'ACTIVE', registration_status: 'CONFIRMED', updated_at: '2026-12-01T00:00:00+00:00', purchased_at: '2026-01-01', acquisition_amount_gross: 5250, acquisition_amount_net: 5000, ga_parts: null };
  beforeEach(() => { db.tables.ga_equipment = [row]; });
  const call = (codes: string[], rest: string[], url: string) => json(propertyApi(ctxOf(...codes), req('GET', url), rest));

  it('列表、匯出、單件：會計（只有 property.view）沒有金額鍵；有金額權限才有', async () => {
    for (const [rest, url] of [[['catalog'], 'http://x/property/catalog'], [['catalog', 'export'], 'http://x/property/catalog/export']] as const) {
      const no: any = await call([GA.propertyView], [...rest], url);
      expect(no.seeCost, url).toBe(false);
      for (const r of no.rows) for (const k of CATALOG_COST_KEYS) expect(r, `${url} ${k}`).not.toHaveProperty(k);
      expect(JSON.stringify(no)).not.toMatch(/5250|netAmount|grossAmount/);
      const yes: any = await call([GA.propertyView, GA.assetCostView], [...rest], url);
      expect(yes.seeCost).toBe(true);
      expect(yes.rows[0]).toMatchObject({ grossAmount: 5250, netAmount: 5000 });
    }
    const itemNo: any = await call([GA.propertyView], ['items', EID], `http://x/property/items/${EID}`);
    for (const k of CATALOG_COST_KEYS) expect(itemNo.item).not.toHaveProperty(k);
    const itemYes: any = await call([GA.propertyView, GA.assetCostView], ['items', EID], `http://x/property/items/${EID}`);
    expect(itemYes.item.grossAmount).toBe(5250);
  });
  it('建檔確認清單：property.manage 但沒有金額權限 → 沒有金額鍵', async () => {
    const no: any = await call([GA.propertyManage], ['confirm'], 'http://x/property/confirm');
    for (const r of no.rows) for (const k of CATALOG_COST_KEYS) expect(r).not.toHaveProperty(k);
    expect(no.seeCost).toBe(false);
  });
  it('建檔確認修改草稿：沒有金額權限時，送來的取得金額不會傳給資料庫函式', async () => {
    const ctx = ctxOf(GA.propertyManage);
    await propertyApi(ctx, req('PATCH', 'http://x/property/confirm/items/' + EID, { patch: { name: 'n', acquisition_amount_gross: '1', acquisition_amount_net: '2' }, expectedUpdatedAt: null }), ['confirm', 'items', EID]);
    const sent = costRpc.calls.find((c) => c.name === 'ga_ws_property_register_update');
    expect(sent.args.p_patch.name).toBe('n');
    expect(sent.args.p_patch).not.toHaveProperty('acquisition_amount_gross');
    expect(sent.args.p_patch).not.toHaveProperty('acquisition_amount_net');
    costRpc.calls = [];
    await propertyApi(ctxOf(GA.propertyManage, GA.assetCostView), req('PATCH', 'http://x/property/confirm/items/' + EID, { patch: { acquisition_amount_gross: '1' }, expectedUpdatedAt: null }), ['confirm', 'items', EID]);
    expect(costRpc.calls.find((c) => c.name === 'ga_ws_property_register_update').args.p_patch.acquisition_amount_gross).toBeDefined();
  });
  it('沒有 property.view 也沒有 manage：照樣 403', async () => {
    const r: any = await propertyApi(ctxOf(GA.assetCostView), req('GET', 'http://x/property/catalog'), ['catalog']).catch((e) => e);
    expect(r.status).toBe(403);
  });
});
