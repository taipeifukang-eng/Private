import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { ASSET_COST_COLUMNS, deepHasCostKey } from '@/lib/workspace/general-affairs/asset-cost-rules';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(root, p));

// ---- 舊版 API：假 supabase（依登入者權限集合回答 current_user_has_permission）
const st = vi.hoisted(() => ({ perms: new Set<string>(), manager: true, rows: [] as any[], full: null as any, selects: [] as string[], updates: [] as any[], costRows: [] as any[] }));
function chain(table: string, admin = false): any {
  const c: any = new Proxy(() => c, {
    get: (_t, p) => {
      if (p === 'select') return (s: string) => { st.selects.push(`${admin ? 'admin' : 'user'}:${table}:${s}`); return c; };
      if (p === 'update') return (u: any) => { st.updates.push(u); return c; };
      if (p === 'maybeSingle' || p === 'single') return () => Promise.resolve({ data: table === 'ga_equipment' ? (admin ? st.full : st.rows[0] ?? null) : null, error: null });
      if (p === 'then') return (res: any) => res(table === 'store_managers' ? { data: st.manager ? [{ store_id: 's1' }] : [], error: null } : { data: st.rows, error: null, count: st.rows.length });
      return c;
    },
    apply: () => c,
  });
  return c;
}
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
    from: (t: string) => chain(t),
    rpc: async (name: string, args: any) => {
      if (name === 'current_user_has_permission') return { data: st.perms.has(args.p_permission_code), error: null };
      if (name === 'ga_ws_equipment_cost') return { data: { ok: true, status: 200, data: st.costRows }, error: null };
      if (name === 'ga_soft_delete_equipment') return { data: { ok: true, data: {} }, error: null };
      return { data: null, error: null };
    },
  }),
  createAdminClient: () => ({ from: (t: string) => chain(t, true) }),
}));

import { GET as listGet } from '@/app/api/general-affairs/equipment/route';
import { GET as oneGet, PATCH as onePatch } from '@/app/api/general-affairs/equipment/[id]/route';

const EID = '22222222-2222-4222-8222-222222222222';
const row = { id: EID, store_id: 's1', name: '冷氣', asset_code: 'IC01', status: 'ACTIVE', updated_at: '2026-12-01T00:00:00+00:00' };
const cost = { purchase_amount: 5000, acquisition_amount_gross: 5250, acquisition_amount_net: 5000 };
function setup(perms: string[], manager = false) {
  st.perms = new Set(perms); st.manager = manager; st.rows = [{ ...row }]; st.full = { ...row, ...cost, serial_number: 'S1', notes: '內部備註' }; st.selects = []; st.updates = []; st.costRows = [{ id: EID, ...cost }];
}
const r = (method: string, url = 'http://x/api/general-affairs/equipment', body?: unknown) => new NextRequest(url, { method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'content-type': 'application/json' } : undefined });

describe('舊版設備 API：權限缺口補齊（店長打直接呼叫拿不到金額）', () => {
  it('清單：沒有任何權限、也不是店長 → 403', async () => {
    setup([]);
    expect((await listGet(r('GET'))).status).toBe(403);
  });
  it('清單：店長有名單身分但沒勾入口開關 → 403（與新版一致）', async () => {
    setup([], true);
    expect((await listGet(r('GET'))).status).toBe(403);
  });
  it('清單：店長（入口開關＋名單）→ 只給白名單欄位，查詢欄位不含金額與序號，回應不含金額', async () => {
    setup(['general_affairs.service_center.access'], true);
    const res = await listGet(r('GET'));
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.permissions).toEqual({ level: 'basic', seeCost: false });
    expect(deepHasCostKey(body)).toBe(false);
    for (const s of st.selects) for (const k of [...ASSET_COST_COLUMNS, 'serial_number', 'notes', 'barcode']) expect(s, `${k} in ${s}`).not.toContain(k);
  });
  it('清單：設備查看者（沒有金額權限）→ 完整欄位但沒有金額；查詢欄位不含金額', async () => {
    setup(['general_affairs.equipment.view']);
    const body: any = await (await listGet(r('GET'))).json();
    expect(body.permissions).toEqual({ level: 'full', seeCost: false });
    expect(deepHasCostKey(body)).toBe(false);
    for (const s of st.selects) for (const k of ASSET_COST_COLUMNS) expect(s).not.toContain(k);
  });
  it('清單：有金額權限 → 合併三個金額欄', async () => {
    setup(['general_affairs.equipment.view', 'general_affairs.asset_cost.view']);
    const body: any = await (await listGet(r('GET'))).json();
    expect(body.permissions.seeCost).toBe(true);
    expect(body.data[0]).toMatchObject(cost);
  });
  it('單筆：沒權限 403；店長只給白名單；設備查看者無金額；有金額權限才有', async () => {
    setup([]);
    expect((await oneGet(r('GET'), { params: { id: EID } })).status).toBe(403);
    setup(['general_affairs.service_center.access'], true);
    const mgr: any = await (await oneGet(r('GET'), { params: { id: EID } })).json();
    expect(mgr.permissions.level).toBe('basic');
    expect(deepHasCostKey(mgr)).toBe(false);
    setup(['general_affairs.equipment.view']);
    const v: any = await (await oneGet(r('GET'), { params: { id: EID } })).json();
    expect(deepHasCostKey(v)).toBe(false);
    expect(v.data.serial_number).toBe('S1');
    expect(st.selects.filter((s) => s.startsWith('user:ga_equipment:')).every((s) => !s.includes('*'))).toBe(true);
    setup(['general_affairs.equipment.view', 'general_affairs.asset_cost.view']);
    const c: any = await (await oneGet(r('GET'), { params: { id: EID } })).json();
    expect(c.data).toMatchObject(cost);
  });
  it('單筆編輯：沒有金額權限的購買金額被丟掉，回傳不含金額', async () => {
    setup(['general_affairs.equipment.manage']);
    const res = await onePatch(r('PATCH', 'http://x/e', { name: '新名稱', purchase_amount: 1 }), { params: { id: EID } });
    expect(res.status).toBe(200);
    expect(st.updates[0].name).toBe('新名稱');
    expect(st.updates[0]).not.toHaveProperty('purchase_amount');
    expect(deepHasCostKey(await res.json())).toBe(false);
  });
});

describe('舊版 /general-affairs 入口檢查（純函式）', async () => {
  const { canEnterGaCenterFromAssignments } = await import('@/lib/general-affairs/center-entry');
  const assign = (...codes: string[]) => [{ is_active: true, expires_at: null, role: { code: 'r', role_permissions: codes.map((c) => ({ is_allowed: true, permission: { code: c, is_active: true } })) } }];
  it('有入口開關 → 放行', () => expect(canEnterGaCenterFromAssignments(assign('general_affairs.service_center.access'), null)).toBe(true));
  it('有任何服務中心入口權限（設備查看）→ 放行，不弄壞原本有總務權限的人', () => expect(canEnterGaCenterFromAssignments(assign('general_affairs.equipment.view'), null)).toBe(true));
  it('只有店長角色、沒勾入口開關、沒有其他總務權限 → 擋下', () => {
    const a = [{ is_active: true, expires_at: null, role: { code: 'store_manager', role_permissions: [{ is_allowed: true, permission: { code: 'task.view_own', is_active: true } }] } }];
    expect(canEnterGaCenterFromAssignments(a, null)).toBe(false);
  });
  it('只有金額權限 → 擋下（不是入口碼）', () => expect(canEnterGaCenterFromAssignments(assign('general_affairs.asset_cost.view'), null)).toBe(false));
  it('管理員類角色與 profiles.role = admin 放行（與舊版 isAdminLike 一致）', () => {
    expect(canEnterGaCenterFromAssignments([{ is_active: true, expires_at: null, role: { code: 'admin', role_permissions: [] } }], null)).toBe(true);
    expect(canEnterGaCenterFromAssignments([], 'admin')).toBe(true);
  });
  it('已過期的角色指派不算；沒有任何指派 → 擋下', () => {
    const expired = [{ is_active: true, expires_at: '2020-01-01T00:00:00Z', role: { code: 'r', role_permissions: [{ is_allowed: true, permission: { code: 'general_affairs.service_center.access', is_active: true } }] } }];
    expect(canEnterGaCenterFromAssignments(expired, null)).toBe(false);
    expect(canEnterGaCenterFromAssignments([], null)).toBe(false);
  });
});

describe('SQL 檔案：DEV 遷移與正式區補丁 119（存在、回滾對稱、內容）', () => {
  const dev = 'supabase/workspace-dev/20261208100000_ga_p1a_cost_mask.sql';
  const devRb = 'supabase/workspace-dev/20261208100000_ga_p1a_cost_mask.rollback.sql';
  const prod = ['119_ga_p1a_cost_mask.sql', '119_ga_p1a_cost_mask.rollback.sql', '119_ga_p1a_cost_mask.verify.sql'].map((f) => `docs/vue-workspace/parity-plan/m9-sql/${f}`);
  it('檔案都在、apply 腳本在', () => {
    for (const f of [dev, devRb, ...prod, 'scripts/apply-workspace-ga-p1a-cost-mask-dev.cjs']) expect(exists(f), f).toBe(true);
    expect(read('scripts/apply-workspace-ga-p1a-cost-mask-dev.cjs')).toContain('20261208100000_ga_p1a_cost_mask');
    expect(read('scripts/apply-workspace-ga-p1a-cost-mask-dev.cjs')).toContain('--rollback');
  });
  it('遷移內容：權限碼、角色補法（manage＋admin，不補 view）、欄位鎖定、取值函式', () => {
    const t = read(dev);
    expect(t).toContain("'general_affairs.asset_cost.view'");
    expect(t).toContain("IN ('general_affairs.equipment.manage', 'general_affairs.property.manage')");
    expect(t).not.toMatch(/IN \([^)]*(equipment|property)\.view[^)]*\)\s*\)\s*ON CONFLICT/);
    for (const c of ASSET_COST_COLUMNS) expect(t).toContain(`'${c}'`);
    expect(t).toContain('REVOKE SELECT ON TABLE public.ga_equipment FROM anon, authenticated');
    expect(t).toContain('ga_ws_equipment_cost');
    expect(t).toContain('ga_equipment_sync_select_grants');
    expect(t).toContain('ga_can_see_asset_cost');
    expect(t).toMatch(/BEGIN;[\s\S]*COMMIT;/);
  });
  it('遷移內容：用字串替換並在找不到預期字串時中止；先備份函式（鍵 ga_p1a:）', () => {
    const t = read(dev);
    expect(t).toContain('找不到預期字串');
    expect(t).toContain("'ga_p1a:ga_ws_req_issuable_cards'");
    expect(t).toContain("'ga_p1a:ga_po_dispatch_data(uuid)'");
    expect(t).not.toMatch(/ga_equipment_categories|ga_part_categories|ga_equipment_templates|category_id/); // 不依賴 118 要刪的東西
  });
  it('回滾對稱：還原函式、整表 SELECT、刪新函式與權限碼', () => {
    const t = read(devRb);
    expect(t).toContain('GRANT SELECT ON TABLE public.ga_equipment TO anon, authenticated');
    for (const fn of ['ga_ws_equipment_cost(uuid[])', 'ga_equipment_sync_select_grants()', 'ga_can_see_asset_cost()']) expect(t).toContain(`DROP FUNCTION IF EXISTS public.${fn}`);
    expect(t).toContain("DELETE FROM public.permissions WHERE code = 'general_affairs.asset_cost.view'");
    expect(t).toContain('DELETE FROM public.role_permissions');
    // 反向替換：新舊字串各出現在兩份檔
    for (const s of ["'price_gross', o.acquisition_amount_gross", "'purchase_amount', e.purchase_amount"]) {
      expect(read(dev)).toContain(s);
      expect(t).toContain(s);
    }
  });
  it('正式區補丁與 DEV 遷移本體一致（只有檔頭說明不同）', () => {
    const body = (f: string) => read(f).replace(/\r/g, '').split('\nBEGIN;\n').slice(1).join('\nBEGIN;\n');
    expect(body(prod[0])).toBe(body(dev));
    expect(body(prod[1])).toBe(body(devRb));
  });
  it('正式區補丁：只寫不連——不含任何連線資訊；verify 為唯讀 SELECT 17 列', () => {
    for (const f of prod) expect(read(f)).not.toMatch(/\.env|postgres(ql)?:\/\/|service_role_key|--db-url/i);
    const v = read(prod[2]);
    expect(v).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|GRANT|REVOKE)\b\s+(INTO|FROM|TABLE|public|ON)/i);
    expect((v.match(/^SELECT '|^UNION ALL SELECT '/gm) || []).length).toBe(17);
    expect(v).toContain('共 17 列');
  });
  it('README 與 precheck 都有 119 段落（含建議勾選角色名單說明）', () => {
    const rd = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(rd).toContain('## 第一期第一批 119');
    expect(rd).toContain('不會被勾到');
    const pre = read('docs/vue-workspace/parity-plan/m9-sql/99-106_precheck.readonly.sql');
    expect(pre).toContain('-- ==== 119（A 組）====');
    expect(pre).toContain("'nogrant'");
  });
});

describe('角色矩陣與手冊登記', () => {
  it('role-matrix.json：持有 equipment.manage 的測試角色已加金額權限且 permissionCount 同步', () => {
    const j = JSON.parse(read('tests/fixtures/role-matrix.json'));
    for (const a of j.accounts) {
      if (!Array.isArray(a.permissions)) continue;
      const manage = a.permissions.some((c: string) => c === 'general_affairs.equipment.manage' || c === 'general_affairs.property.manage');
      expect(a.permissions.includes('general_affairs.asset_cost.view'), a.key).toBe(manage);
      if (a.permissions.includes('general_affairs.asset_cost.view')) expect(a.expected.permissionCount, a.key).toBe(a.permissions.length);
    }
  });
  it('手冊角色說明有這個權限，且寫明沒勾就沒有金額欄', () => {
    const t = read('scripts/manuals/ga-stocktake/manual-lib.cjs');
    expect(t).toContain("['asset_cost.view'");
    expect(t).toContain('沒勾的人，這些畫面、匯出與列印都不會出現金額欄位');
  });
});
