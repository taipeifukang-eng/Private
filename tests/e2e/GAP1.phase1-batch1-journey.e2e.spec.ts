import crypto from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, cleanupM7M8, m7Name, seedCategory, seedEquipment, seedLocation, seedLocationPart, stores } from '../support/m7m8-fixtures';
import { seedRequest } from '../support/m7m8-po-fixtures';
import { callApi, type Persona } from '../support/gaj-fixtures';
import { cleanupPersonasA, mkPersonaA } from '../support/gap1a-fixtures';
import { cleanupGaib1, key, mkPo, okData, prAct, receive, seedGaib1Vendor } from '../support/gaib1-fixtures';
import { categoryId, cleanupGap1c, seedGap1cPayee } from '../support/gap1c-fixtures';
import { addBillAttachment } from '../support/g46-fixtures';
import { runDevSql } from '../support/gaubbuyer-fixtures';
import { gaNavToIn, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell, visibleHeading } from '../support/g01-ui';
import { ASSET_COST_COLUMNS, CATALOG_COST_KEYS, deepHasCostKey } from '../../lib/workspace/general-affairs/asset-cost-rules';

// 總務第一期第一批整合驗收劇本（規格 2.5；角色接力，桌機與手機 project 各跑一次）：
//  1. 店長：新舊兩版 API（設備清單、單筆、掃 QR、需求單）都拿不到金額，連欄位名稱都沒有；總務、會計該看的金額沒被誤鎖。（A，補丁 119）
//  2. 總務：建品號填 DPOS 貨號；再建一個同貨號的品號，看到重複提示但仍可存。（B，補丁 120）
//  3. 總務：開採購單看歷史價（3 筆，每筆含未稅與含稅單價、含稅別）。（B）
//  4. 總務：採購單驗入 → 建兩張請款單（每列選使用單位與費用類別）→ 採購列表燈號依序：尚無可請款 → 未請款 → 部分請款 → 已請款。（B、C）
//  5. 總務送簽（待送簽）→ 送財會；會計退回補件（原因必填）→ 列表出現橘點 → 總務看到原因、補完重送 → 會計送財會 → 標已付款；燈號維持已請款、橘點消失；全程畫面沒有「已送出」舊用語。（C）
//  6. 已閉店門市登錄水電帳單（抬頭為門市統編歷史內的公司；歇業要勾「我已評估」才能存）→ 建水電請款單、送簽 → 帳單自動標已繳 → 送財會、標已付款。（C、D）
//  7. 批次送財會（驗收新增）：總務建 3 張待送簽＋1 張草稿 → 請款單列表勾選待送簽（草稿沒有勾選框）→ 批次送財會（確認視窗寫出張數）→ 有一張在勾選後被別人退回補件而被略過；結果視窗列成功與略過張數與原因；每張事件與單張送財會一致。（C）
// 角色：臨時角色 gap1a_test_*（不與角色矩陣撞名）；總務另掛 DEV 既有的採購與水電真實角色。測試資料名稱帶 [自動測試]M7M8／QA-GAIB1-／GAP1C- 標記，結束全清。
// 歇業查核：測試站以 GA_TAX_REGISTRY_MODE=mock 啟動，統編 28453101 固定回「解散」（lib/workspace/general-affairs/tax-registry-lookup.ts），不連政府站。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

const COST = { purchase_amount: 12345, acquisition_amount_gross: 13000, acquisition_amount_net: 12380 };
const DISSOLVED_TAX = '28453101';
const REAL_ROLES_FOR_GA = ['vue_workspace_ga45_clerk', 'vue_workspace_gaup_clerk']; // 採購＋請款管理、水電管理
const SW = 'general_affairs.service_center.access';
const db = () => adminDb();
const noConsole = (errors: string[]) => errors.filter((e) => !/Failed to load resource|favicon|ResizeObserver/i.test(e));
const vis = (page: Page, testid: string) => page.getByTestId(testid).locator('visible=true');
const costKeysIn = (o: unknown) => deepHasCostKey(o, [...ASSET_COST_COLUMNS, ...CATALOG_COST_KEYS, 'price_gross']);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

let ga: Persona;
let sm: Persona;
let acct: Persona;
let sid: Record<string, string> = {};
let vendor: any;
let loc: any;
let partA: any;
let partB: any;
let po5: any;
let r1: any;
let r2: any;
let pr1: any;
let pr2: any;
const dposCode = `GP1J-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
// 閉店門市情境
const tag = crypto.randomBytes(3).toString('hex');
const storeCode = `ZGP1J${tag}`.toUpperCase();
let storeId = '';
let company: { id: string; name: string; tax_id: string } | null = null;
let ownCompany = false;
const requestIds: string[] = [];
let payee: any;
let billIdent = '';
let billId = '';
let ubPr: any;

async function nav(page: Page, label: string) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const asFn = (p: Persona, name: string, args: Record<string, unknown>) => callFn(p.client, name, args);

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  await cleanupPersonasA();
  let left = await cleanupGaib1();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  left = await cleanupGap1c();
  if (left.length) throw new Error(`清除上次水電殘留失敗：${left.join('; ')}`);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersonaA('gap1_ga', [
    SW, 'general_affairs.equipment.manage', 'general_affairs.equipment.view', 'general_affairs.property.manage', 'general_affairs.property.view',
    'general_affairs.asset_cost.view', 'general_affairs.request.view_all', 'general_affairs.part.manage', 'general_affairs.part.view',
  ], { fullName: 'GAP1 總務' });
  acct = await mkPersonaA('gap1_acct', [
    SW, 'general_affairs.purchase_payment.manage', 'general_affairs.purchase_payment.view', 'general_affairs.purchase_review.view', 'general_affairs.vendor.view',
    'general_affairs.utility_bill.view', 'general_affairs.property.view', 'general_affairs.asset_cost.view',
  ], { fullName: 'GAP1 會計' });
  sm = await mkPersonaA('gap1_sm', [SW, 'general_affairs.request.view_own_store'], { storeCode: 'VW001', fullName: 'GAP1 店長' });
  // 總務另掛採購與水電的真實角色（與 DEV 實際總務相同的權限組合）
  for (const code of REAL_ROLES_FOR_GA) {
    const role = (await db().from('roles').select('id').eq('code', code).maybeSingle()).data as { id: string } | null;
    if (!role) throw new Error(`DEV 沒有角色 ${code}`);
    const ur = await db().from('user_roles').insert({ user_id: ga.id, role_id: role.id, is_active: true });
    if (ur.error) throw new Error(`指派角色 ${code} 失敗：${ur.error.message}`);
  }
  vendor = await seedGaib1Vendor('GAP1J');
  loc = await seedLocation(null, 'GAP1J-W');
});

test.afterAll(async () => {
  test.setTimeout(300_000);
  // 先清門市與統編相關（不可改刪的事件表要在單一交易內暫停觸發器），再清水電、採購、帳號
  const reqs = requestIds.map((x) => `'${x}'`).join(',') || "'00000000-0000-0000-0000-000000000000'";
  const sidSql = storeId || '00000000-0000-0000-0000-000000000000';
  const compSql = ownCompany && company ? `'${company.id}'` : "'00000000-0000-0000-0000-000000000000'";
  expect(await cleanupGap1c(), '清除水電測試資料').toEqual([]);
  runDevSql(`BEGIN;
ALTER TABLE public.ga_buyer_company_store_events DISABLE TRIGGER trg_ga_bc_store_events_immutable;
DELETE FROM public.ga_buyer_company_store_events WHERE store_id = '${sidSql}' OR from_company_id = ${compSql} OR to_company_id = ${compSql};
ALTER TABLE public.ga_buyer_company_store_events ENABLE TRIGGER trg_ga_bc_store_events_immutable;
ALTER TABLE public.ga_buyer_company_events DISABLE TRIGGER trg_ga_buyer_company_events_immutable;
DELETE FROM public.ga_buyer_company_events WHERE company_id = ${compSql};
ALTER TABLE public.ga_buyer_company_events ENABLE TRIGGER trg_ga_buyer_company_events_immutable;
DELETE FROM public.stores WHERE id = '${sidSql}';
DELETE FROM public.ga_buyer_companies WHERE id = ${compSql};
DELETE FROM public.workspace_store_requests WHERE request_id IN (${reqs});
COMMIT;`);
  expect(await cleanupGaib1(), '清除採購測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await cleanupPersonasA([ga, sm, acct].filter(Boolean)), '清除測試帳號').toEqual([]);
});

// ================================================================== 1. 店長與金額遮罩
test('1. 店長：新舊兩版 API（設備清單、單筆、掃 QR、需求單）都拿不到金額；總務與會計該看的沒被誤鎖', async () => {
  test.setTimeout(240_000);
  const card = await seedEquipment('VW001', 'MONI', 'GAP1J-cost', { ...COST });
  const fresh = (await db().from('ga_equipment').select('*').eq('id', card.id).single()).data as any;
  expect(fresh.purchase_amount, '種子資料要真的有金額').toBe(COST.purchase_amount);
  const req = await seedRequest(sid.VW001, sm.id, 'GAP1J-req', { request_type: 'REPAIR', resource_type: 'EQUIPMENT', equipment_id: card.id, part_id: null, desired_quantity: null, main_status: 'ACCEPTED' });
  const q = encodeURIComponent(fresh.name);
  const token = fresh.qr_token as string;
  const legacy = (p: Persona, path: string) => p.api.get(`/api/general-affairs/${path}`);

  // 新版 API
  const gaList = await callApi(ga, 'GET', `equipment?search=${q}`);
  expect(gaList.status).toBe(200);
  expect(gaList.body.data.find((r: any) => r.id === card.id)).toMatchObject(COST);
  const smList = await callApi(sm, 'GET', `equipment?search=${q}`);
  expect(smList.status).toBe(200);
  expect(smList.body.data.some((r: any) => r.id === card.id), '店長看得到自己門市的卡').toBe(true);
  expect(costKeysIn(smList.body), '新版清單沒有任何金額鍵').toBe(false);
  expect(JSON.stringify(smList.body)).not.toMatch(/12345|13000|12380/);
  const smOne = await callApi(sm, 'GET', `equipment/${card.id}`);
  expect(smOne.status).toBe(200);
  expect(costKeysIn(smOne.body), '新版單筆沒有任何金額鍵').toBe(false);
  expect((await callApi(ga, 'GET', `equipment/${card.id}`)).body.data).toMatchObject(COST);
  const scan = await callApi(sm, 'GET', `assets/scan/${token}`);
  expect([200, 403], `掃 QR ${scan.status}`).toContain(scan.status);
  expect(costKeysIn(scan.body), '掃 QR 沒有金額').toBe(false);
  const smReq = await callApi(sm, 'GET', `requests/${req.id}`);
  expect(costKeysIn(smReq.body), '需求單帶出的設備資訊沒有金額').toBe(false);

  // 舊版 API（M9 回舊版退路）
  const oList = await legacy(sm, `equipment?search=${q}`);
  expect(oList.status()).toBe(200);
  const oBody = await oList.json();
  expect(oBody.permissions).toEqual({ level: 'basic', seeCost: false });
  expect(costKeysIn(oBody), '舊版清單沒有任何金額鍵').toBe(false);
  expect(JSON.stringify(oBody)).not.toMatch(/12345|13000|12380/);
  const oOne = await legacy(sm, `equipment/${card.id}`);
  expect(oOne.status()).toBe(200);
  expect(costKeysIn(await oOne.json()), '舊版單筆沒有任何金額鍵').toBe(false);
  const oScan = await legacy(sm, `assets/scan/${token}`);
  if (oScan.status() === 200) expect(costKeysIn(await oScan.json()), '舊版掃 QR 沒有金額').toBe(false);
  const oReq = await legacy(sm, `requests/${req.id}`);
  if (oReq.status() === 200) expect(costKeysIn(await oReq.json()), '舊版需求單沒有金額').toBe(false);
  const oGa = await (await legacy(ga, `equipment?search=${q}`)).json();
  expect(oGa.data.find((r: any) => r.id === card.id), '舊版：總務仍看得到金額').toMatchObject(COST);

  // 資料庫層：店長用自己的登入身分直接讀設備表，金額欄讀不到
  for (const col of ASSET_COST_COLUMNS) {
    const r = await sm.client.from('ga_equipment').select(`id,${col}`).eq('id', card.id);
    expect(r.error?.code, `店長讀 ${col}`).toBe('42501');
  }

  // 總務與會計沒被誤鎖：財產目錄都有含稅與未稅金額
  for (const p of [ga, acct]) {
    const c = await callApi(p, 'GET', `property/catalog?type=ALL&q=${q}`);
    expect(c.status, p.key).toBe(200);
    expect(c.body.rows.find((r: any) => r.id === card.id), `${p.key} 目錄`).toMatchObject({ grossAmount: 13000, netAmount: 12380 });
  }
});

// ================================================================== 2. 品號與 DPOS 貨號
test('2. 總務建品號填 DPOS 貨號；再建同貨號的品號：看到重複提示，仍可存', async () => {
  const cat = await seedCategory('part');
  const mk = (name: string, dpos: string) => callApi(ga, 'POST', 'parts', { name: m7Name(name), item_category_id: cat.id, base_unit: '個', purchase_unit: null, dpos_code: dpos });
  const a = await mk('GAP1J-品號A', ` ${dposCode} `); // 前後空白會被去掉
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  partA = a.body.data;
  expect(partA.dpos_code).toBe(dposCode);
  expect(a.body.dpos_duplicates, '第一個品號沒有重複').toEqual([]);
  const b = await mk('GAP1J-品號B', dposCode.toLowerCase()); // 大小寫不同也算重複
  expect(b.status, '重複只提示、不擋存：' + JSON.stringify(b.body)).toBe(201);
  partB = b.body.data;
  expect(b.body.dpos_duplicates.length).toBe(1);
  expect(JSON.stringify(b.body.dpos_duplicates)).toContain(partA.part_code);
  // 單獨查重複提示（表單輸入時用）
  const dup = await callApi(ga, 'GET', `parts/dpos-dup?dpos=${encodeURIComponent(dposCode)}&exclude=${partB.id}`);
  expect(dup.status).toBe(200);
  expect(JSON.stringify(dup.body.data)).toContain(partA.part_code);
  // 用 DPOS 搜尋找得到兩個；資料庫兩筆都存了貨號
  const found = await callApi(ga, 'GET', `parts?search=${encodeURIComponent(dposCode.toLowerCase())}`);
  expect(found.status).toBe(200);
  expect((found.body.data as any[]).map((x) => x.id).sort()).toEqual([partA.id, partB.id].sort());
  const rows = (await db().from('ga_parts').select('id,dpos_code').in('id', [partA.id, partB.id])).data as any[];
  expect(rows.every((x) => x.dpos_code.toUpperCase() === dposCode)).toBe(true);
});

// ================================================================== 3. 歷史價
test('3. 總務開採購單看歷史價：只列 3 筆（新到舊），每筆含未稅與含稅單價、含稅別', async () => {
  test.setTimeout(240_000);
  const mk = async (price: number, mode?: 'INCL') => mkPo(ga, vendor, {
    notes: `gap1j-hist-${price}`, items: [{ part_id: partA.id, quantity: 1, unit_price: price }], header: { receiving_location_id: loc.id, ...(mode ? { price_mode: mode } : {}) },
  });
  await mk(200);
  await mk(300);
  await mk(105, 'INCL'); // 含稅計價：含稅 105 → 未稅 100
  const newest = await mk(400);
  const h = await callApi(ga, 'GET', `purchase-orders/price-history?partId=${partA.id}`);
  expect(h.status, JSON.stringify(h.body)).toBe(200);
  const rows = h.body.data as any[];
  expect(rows, '預設只列 3 筆').toHaveLength(3);
  expect(rows[0].po_no, '新到舊').toBe(newest.po_no);
  for (const r of rows) {
    for (const k of ['unit_price_untaxed', 'unit_price_gross', 'price_mode', 'tax_rate']) expect(r, k).toHaveProperty(k);
    expect(['EXCL', 'INCL']).toContain(r.price_mode);
    expect(Math.abs(Number(r.unit_price_gross) - Number(r.unit_price_untaxed) * (1 + Number(r.tax_rate)))).toBeLessThan(0.05);
  }
  const incl = rows.find((r) => r.price_mode === 'INCL');
  expect(incl, '第 3 筆是含稅計價的那張').toBeTruthy();
  expect(Number(incl.unit_price_gross)).toBe(105);
  expect(Number(incl.unit_price_untaxed)).toBeCloseTo(105 / (1 + Number(incl.tax_rate)), 1);
});

// ================================================================== 4. 驗入、請款單、燈號
test('4. 驗入並建兩張請款單（選使用單位與費用類別）：採購列表燈號依序 尚無可請款 → 未請款 → 部分請款 → 已請款', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  await seedLocationPart(loc.id, partA.id); // 驗入的位置要先設定這個品號
  po5 = await mkPo(ga, vendor, { notes: 'gap1j-main', items: [{ part_id: partA.id, quantity: 10, unit_price: 100 }], header: { receiving_location_id: loc.id } });
  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '採購單');
    await expect(vis(page, 'po-total').first()).toBeVisible();
    const search = vis(page, 'po-search').first();
    await search.fill(po5.po_no);
    const card = () => page.locator('[data-testid="po-card"]:visible').filter({ hasText: po5.po_no }).first();
    const reload = async () => { await vis(page, 'po-filter-prepaid').first().check(); await vis(page, 'po-filter-prepaid').first().uncheck(); await expect(card()).toBeVisible(); };
    await expect(card().getByTestId('pay-light')).toHaveText(/尚無可請款/);

    // 分兩次驗入（各 5 件，含稅 525）
    r1 = await receive(ga, po5, [{ line: 1, qty: 5 }]);
    r2 = await receive(ga, po5, [{ line: 1, qty: 5 }]);
    await reload();
    await expect(card().getByTestId('pay-light')).toHaveText(/未請款/);
    await expect(card().getByTestId('pay-light')).toHaveAttribute('data-color', 'gray');

    // 請款單 1：只請第一次驗入；每列選使用單位（門市 VW001）與費用類別（設備採購）
    const dims = { usage_unit_type: 'STORE', usage_unit_id: sid.VW001, expense_category_id: await categoryId('EQUIPMENT') };
    const mkPr = async (receipt: any, notes: string) => okData(await asFn(ga, 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, notes, lines: [{ receipt_id: receipt.id, ...dims }] }, p_key: key() }));
    pr1 = await mkPr(r1, 'GAP1 第一批貨款');
    expect(pr1.status).toBe('DRAFT');
    await reload();
    await expect(card().getByTestId('pay-light')).toHaveText(/部分請款/);
    await expect(card().getByTestId('pay-light')).toHaveAttribute('data-color', 'yellow');

    // 請款單 2：請第二次驗入 → 已請款
    pr2 = await mkPr(r2, 'GAP1 第二批貨款');
    await reload();
    await expect(card().getByTestId('pay-light')).toHaveText(/已請款/);
    await expect(card().getByTestId('pay-light')).toHaveAttribute('data-color', 'green');
    expect(await noPageOverflow(page)).toBe(true);
  } finally {
    await ctx.close();
  }
  expect(noConsole(errors), 'console 錯誤').toEqual([]);
  // 資料庫：兩張單、每列使用單位與費用類別都存了（送簽前先看得到）
  for (const p of [pr1, pr2]) {
    const lines = (await db().from('ga_payment_request_lines').select('*').eq('pr_id', p.id)).data as any[];
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ usage_unit_type: 'STORE', usage_unit_id: sid.VW001 });
    expect(lines[0].expense_category_id).toBeTruthy();
  }
});

// ================================================================== 5. 請款六狀態接力
test('5. 總務送簽、送財會；會計退回補件（原因必填）；總務補完重送；會計送財會、標已付款；燈號與橘點、舊用語', async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  const dbPr = async (id: string) => (await db().from('ga_payment_requests').select('*').eq('id', id).single()).data as any;
  const events = async (id: string) => ((await db().from('ga_payment_request_events').select('event_type,actor_id,to_status,reason,created_at').eq('pr_id', id).order('created_at').order('id')).data || []) as any[];
  const openPr = async (page: Page, no: string, tab?: 'pay') => {
    await openGaCenter(page);
    await nav(page, '請款單');
    await expect(visibleHeading(page, '請款單')).toBeVisible();
    if (tab === 'pay') await vis(page, 'pr-tab-pay').click();
    await vis(page, 'pr-search').fill(no);
    await expect(page.locator('[data-testid="pr-card"]:visible')).toHaveCount(1);
    return page.locator('[data-testid="pr-card"]:visible').first();
  };
  const noOldWording = async (page: Page) => { await expect(page.locator('body')).not.toContainText('已送出'); };
  const statusOf = (page: Page) => vis(page, 'pe-status');
  const act = async (page: Page, testid: string) => { await vis(page, testid).click(); await vis(page, 'act-confirm').click(); };

  // 總務：開草稿 → 送簽 → 送財會
  const g = await pageForUser(browser, ga.state, testInfo);
  try {
    const card = await openPr(g.page, pr1.pr_no);
    await expect(card.getByTestId('pr-status')).toHaveText('草稿');
    await expect(card.getByTestId('pr-dims')).toContainText('VW001');
    await expect(card.getByTestId('pr-dims')).toContainText('設備採購');
    await noOldWording(g.page);
    await card.getByTestId('open-pr').click();
    await expect(statusOf(g.page)).toHaveText('草稿');
    await act(g.page, 'pe-submit');
    await expect(statusOf(g.page)).toHaveText('待送簽');
    expect(await dbPr(pr1.id)).toMatchObject({ status: 'PENDING_SIGN', submitted_by: ga.id });
    await expect(vis(g.page, 'pe-submit')).toHaveCount(0); // 送簽後內容鎖定
    await act(g.page, 'pe-send-finance');
    await expect(statusOf(g.page)).toHaveText('已送財會');
    expect((await dbPr(pr1.id)).status).toBe('SENT_TO_FINANCE');
    await noOldWording(g.page);
    expect(noConsole(g.errors)).toEqual([]);
  } finally {
    await g.ctx.close();
  }

  // 會計：退回補件，原因必填
  const a = await pageForUser(browser, acct.state, testInfo);
  try {
    const card = await openPr(a.page, pr1.pr_no, 'pay');
    await expect(card.getByTestId('pr-status')).toHaveText('已送財會');
    await card.getByTestId('open-pr').click();
    await expect(statusOf(a.page)).toHaveText('已送財會');
    await expect(vis(a.page, 'pe-paid')).toBeVisible(); // 已送財會才能標已付款
    await act(a.page, 'pe-return');
    await expect(vis(a.page, 'act-error')).toContainText('原因');
    expect((await dbPr(pr1.id)).status, '沒填原因，沒有動作').toBe('SENT_TO_FINANCE');
    await vis(a.page, 'act-reason').fill('發票影本缺一頁，請補件');
    await vis(a.page, 'act-confirm').click();
    await expect(statusOf(a.page)).toHaveText('退回補件');
    expect(await dbPr(pr1.id)).toMatchObject({ status: 'RETURNED', return_reason: '發票影本缺一頁，請補件' });
    await noOldWording(a.page);
    expect(noConsole(a.errors)).toEqual([]);
  } finally {
    await a.ctx.close();
  }

  // 總務：採購列表出現橘點（燈號仍是已請款：退回補件仍佔額度）；開請款單看到退回原因，補完重送
  const g2 = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(g2.page);
    await nav(g2.page, '採購單');
    await expect(vis(g2.page, 'po-total').first()).toBeVisible();
    await vis(g2.page, 'po-search').first().fill(po5.po_no);
    const poCard = g2.page.locator('[data-testid="po-card"]:visible').filter({ hasText: po5.po_no }).first();
    await expect(poCard.getByTestId('pay-light')).toHaveText(/已請款/);
    await expect(poCard.getByTestId('pay-light-returned')).toBeVisible();

    const card = await openPr(g2.page, pr1.pr_no);
    await expect(card.getByTestId('pr-status')).toHaveText('退回補件');
    await expect(card.getByTestId('pr-return-reason')).toContainText('發票影本缺一頁');
    await card.getByTestId('open-pr').click();
    await expect(vis(g2.page, 'pe-returned')).toContainText('發票影本缺一頁，請補件');
    await vis(g2.page, 'pe-notes').fill('GAP1 第一批貨款（已補發票影本）');
    await vis(g2.page, 'pe-save').click();
    await expect(vis(g2.page, 'pe-saved')).toBeVisible();
    await act(g2.page, 'pe-resubmit');
    await expect(statusOf(g2.page)).toHaveText('待送簽'); // 只能回待送簽，不能直接回已送財會
    expect(await dbPr(pr1.id)).toMatchObject({ status: 'PENDING_SIGN' });
    // 操作紀錄：退回的原因、誰做的都看得到
    await expect(vis(g2.page, 'pe-events')).toContainText('發票影本缺一頁，請補件');
    await noOldWording(g2.page);
    expect(noConsole(g2.errors)).toEqual([]);
  } finally {
    await g2.ctx.close();
  }

  // 會計：送財會 → 標已付款（轉帳）
  const a2 = await pageForUser(browser, acct.state, testInfo);
  try {
    const card = await openPr(a2.page, pr1.pr_no, 'pay');
    await card.getByTestId('open-pr').click();
    await expect(statusOf(a2.page)).toHaveText('待送簽');
    await expect(vis(a2.page, 'pe-paid'), '待送簽不能直接標已付款').toHaveCount(0);
    await act(a2.page, 'pe-send-finance');
    await expect(statusOf(a2.page)).toHaveText('已送財會');
    await act(a2.page, 'pe-paid');
    await expect(statusOf(a2.page)).toHaveText('已付款');
    expect(await dbPr(pr1.id)).toMatchObject({ status: 'PAID', paid_by: acct.id });
    await expect(vis(a2.page, 'pe-locked')).toBeVisible();
    await noOldWording(a2.page);
    expect(noConsole(a2.errors)).toEqual([]);
  } finally {
    await a2.ctx.close();
  }

  // 第二張請款單走完同樣流程（資料庫層，確認兩個角色都能推進；也讓採購單全部請款完成）
  let cur = okData(await prAct(ga, pr2, 'submit'));
  expect(cur.status).toBe('PENDING_SIGN');
  cur = okData(await prAct(ga, cur, 'send_finance'));
  cur = okData(await prAct(acct, cur, 'mark_paid', { pay_method: 'TRANSFER' }));
  expect(cur.status).toBe('PAID');

  // 事件：每次狀態變更都有誰與何時；退回原因有記
  const ev = (await events(pr1.id)).filter((e) => ['submit', 'send_finance', 'return', 'resubmit', 'mark_paid'].includes(e.event_type));
  expect(ev.map((e) => e.event_type)).toEqual(['submit', 'send_finance', 'return', 'resubmit', 'send_finance', 'mark_paid']);
  expect(ev.map((e) => e.to_status)).toEqual(['PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID']);
  expect(ev.find((e) => e.event_type === 'return')).toMatchObject({ reason: '發票影本缺一頁，請補件', actor_id: acct.id });
  expect(ev.every((e) => e.actor_id && e.created_at)).toBe(true);

  // 採購列表：全部付款後，燈號仍是已請款（綠），橘點消失
  const g3 = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(g3.page);
    await nav(g3.page, '採購單');
    await expect(vis(g3.page, 'po-total').first()).toBeVisible();
    await vis(g3.page, 'po-search').first().fill(po5.po_no);
    const poCard = g3.page.locator('[data-testid="po-card"]:visible').filter({ hasText: po5.po_no }).first();
    await expect(poCard.getByTestId('pay-light')).toHaveText(/已請款/);
    await expect(poCard.getByTestId('pay-light')).toHaveAttribute('data-color', 'green');
    await expect(poCard.getByTestId('pay-light-returned')).toHaveCount(0);
    // 請款單清單：依六狀態篩選（已付款）看得到兩張
    await nav(g3.page, '請款單');
    await vis(g3.page, 'pr-search').fill(vendor.name);
    await vis(g3.page, 'pr-filter-status').selectOption('PAID');
    await expect(g3.page.locator('[data-testid="pr-card"]:visible')).toHaveCount(2);
    await noOldWording(g3.page);
    expect(noConsole(g3.errors)).toEqual([]);
  } finally {
    await g3.ctx.close();
  }
});

// ================================================================== 6. 閉店門市水電帳單
test('6. 已閉店門市登錄水電帳單（抬頭為歷史統編；歇業要勾「我已評估」才能存）→ 建請款單、送簽後帳單自動標已繳 → 送財會、標已付款', async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  // ---- 準備：自建一間門市；搬遷時填新統編（歇業的測試統編 28453101），統編歷史與買受人對照同步；再把門市標成閉店
  const ex = (await db().from('ga_buyer_companies').select('id,name,tax_id,is_active').eq('tax_id', DISSOLVED_TAX).maybeSingle()).data as any;
  if (ex && !ex.is_active) throw new Error(`DEV 已有停用的買受人公司使用統編 ${DISSOLVED_TAX}，劇本無法沿用`);
  if (ex) company = ex;
  else {
    const ins = await db().from('ga_buyer_companies').insert({ name: `QA-GAP1J-${tag}-歇業公司`, tax_id: DISSOLVED_TAX, is_active: true, is_default: false, sort_order: 900 }).select('id,name,tax_id').single();
    if (ins.error) throw new Error(`建立測試公司失敗：${ins.error.message}`);
    company = ins.data as any;
    ownCompany = true;
  }
  const mut = async (op: string, data: Record<string, unknown>, expected: string | null) => {
    const requestId = crypto.randomUUID();
    requestIds.push(requestId);
    const r = await db().rpc('workspace_store_mutate', { p_actor: ga.id, p_request: requestId, p_operation: op, p_data: data, p_expected: expected });
    expect(r.error?.message ?? '', `${op}`).toBe('');
    return r.data as any;
  };
  const created = await mut('create', { store_code: storeCode, store_name: `QA-GAP1J-${tag}`, is_franchise: false, short_name: 'GP1J', hr_store_code: null, manager_name: null, address: null, phone: null, gps_latitude: null, gps_longitude: null }, null);
  storeId = created.id;
  const cat = (await db().rpc('workspace_store_catalog', { p_inactive: true, p_id: storeId })).data as any[];
  const s0 = cat[0];
  await mut('relocate', { id: storeId, relocation_date: today, new_store_code: s0.store_code, new_store_name: s0.store_name, new_short_name: s0.short_name, new_hr_store_code: s0.hr_store_code, new_manager_name: s0.manager_name, note: 'GAP1J', new_tax_id: DISSOLVED_TAX }, s0.version);
  const hist = (await db().from('ga_store_tax_ids').select('tax_id,effective_to').eq('store_id', storeId)).data as any[];
  expect(hist.map((h) => h.tax_id), '搬遷填的新統編進了這間門市的統編歷史').toEqual([DISSOLVED_TAX]);
  expect((await db().from('stores').update({ is_active: false }).eq('id', storeId)).error).toBeNull();

  payee = await seedGap1cPayee('J');
  billIdent = `GAP1C-J-${tag}`;
  const month = '2036-03';

  // ---- 總務在畫面登錄帳單
  const g = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(g.page);
    await gaNavToIn(g.page, '水電電話網路費', '帳單列表');
    await expect(visibleHeading(g.page, '水電電話網路費')).toBeVisible();
    await vis(g.page, 'new-bill').click();
    const form = g.page.getByTestId('utility-form');
    await expect(form).toBeVisible();
    const storeOpt = g.page.getByTestId('uf-store').locator(`option[value="${storeId}"]`);
    await expect(storeOpt, '門市清單含已閉店門市').toHaveCount(1);
    await expect(storeOpt).toContainText('已閉店');
    await g.page.getByTestId('uf-store').selectOption(storeId);
    await expect(g.page.getByTestId('uf-closed-store')).toBeVisible();
    await g.page.getByTestId('uf-type').selectOption('WATER');
    await g.page.getByTestId('uf-month').fill(month);
    await g.page.getByTestId('uf-payee').selectOption(payee.id);
    // 買受人只列這間門市統編歷史對應的公司
    const buyerOpt = g.page.getByTestId('uf-buyer').locator(`option[value="${company!.id}"]`);
    await expect(buyerOpt).toHaveCount(1);
    await g.page.getByTestId('uf-buyer').selectOption(company!.id);
    await g.page.getByTestId('uf-ident').fill(billIdent);
    await g.page.getByTestId('uf-amount').fill('888');
    await g.page.getByTestId('uf-period-start').fill(`${month}-01`);
    await g.page.getByTestId('uf-period-end').fill(`${month}-28`);
    await vis(g.page, 'uf-save').click();
    // 歇業提醒：沒勾「我已評估」不能存
    await expect(vis(g.page, 'uf-dissolved')).toBeVisible({ timeout: 30_000 });
    await expect(vis(g.page, 'uf-dissolved-message')).toHaveText('此統一編號已經歇業，請評估是否使用');
    await expect(vis(g.page, 'uf-dissolved-ok')).toBeDisabled();
    const n0 = await db().from('ga_utility_bills').select('id', { count: 'exact', head: true }).eq('service_identifier', billIdent);
    expect(n0.count, '沒勾評估之前不存').toBe(0);
    await vis(g.page, 'uf-dissolved-ack').check();
    await expect(vis(g.page, 'uf-dissolved-ok')).toBeEnabled();
    await vis(g.page, 'uf-dissolved-ok').click();
    await expect(vis(g.page, 'bill-saved')).toBeVisible({ timeout: 30_000 });
    // 詳情顯示誰在何時評估了歇業提醒
    await expect(g.page.getByTestId('bill-detail')).toBeVisible();
    await expect(vis(g.page, 'bd-closed')).toBeVisible();
    await expect(vis(g.page, 'bd-dissolved-ack')).toContainText('已評估');
    expect(noConsole(g.errors)).toEqual([]);
  } finally {
    await g.ctx.close();
  }
  const bill = (await db().from('ga_utility_bills').select('*').eq('service_identifier', billIdent).single()).data as any;
  billId = bill.id;
  expect(bill).toMatchObject({ store_id: storeId, buyer_company_id: company!.id, dissolved_check_status: 'DISSOLVED', dissolved_ack_by: ga.id, dissolved_ack_tax_id: DISSOLVED_TAX });
  expect(bill.dissolved_ack_at).toBeTruthy();
  expect(bill.paid_at, '請款前還沒標已繳').toBeNull();

  // ---- 水電請款單：建立 → 送簽（帳單自動標已繳）→ 送財會 → 會計標已付款
  await addBillAttachment(ga.client, billId, ga.id);
  // 畫面「建立水電話費請款單」走依買受人拆單的 ga_ws_pay_ub_create_batch；這張帳單只有一個買受人，建出一張請款單
  const made = okData(await asFn(ga, 'ga_ws_pay_ub_create_batch', { p_payload: { vendor_id: payee.id, bill_month: month, auto_mark_paid: true }, p_key: key() }));
  expect(made.count).toBe(1);
  ubPr = made.requests[0];
  expect(ubPr.status).toBe('DRAFT');
  const dimLines = (await db().from('ga_payment_request_bill_lines').select('*').eq('pr_id', ubPr.id)).data as any[];
  expect(dimLines).toHaveLength(1);
  expect(dimLines[0], '水電明細自動帶門市與費用類別').toMatchObject({ usage_unit_type: 'STORE', usage_unit_id: storeId });
  expect(dimLines[0].expense_category_id).toBeTruthy();
  expect((await db().from('ga_utility_bills').select('paid_at').eq('id', billId).single()).data!.paid_at, '草稿不標已繳').toBeNull();
  const submitted = okData(await prAct(ga, ubPr, 'submit'));
  expect(submitted.status).toBe('PENDING_SIGN');
  const paidBill = (await db().from('ga_utility_bills').select('paid_at,paid_by_pr_id').eq('id', billId).single()).data as any;
  expect(paidBill.paid_at, '送簽（進入待送簽）時帳單自動標已繳').toBeTruthy();
  expect(paidBill.paid_by_pr_id).toBe(ubPr.id);
  const sent = okData(await prAct(ga, submitted, 'send_finance'));
  const paid = okData(await prAct(acct, sent, 'mark_paid', { pay_method: 'TRANSFER' }));
  expect(paid.status).toBe('PAID');
  expect((await db().from('ga_utility_bills').select('paid_by_pr_id').eq('id', billId).single()).data!.paid_by_pr_id).toBe(ubPr.id);

  // ---- 畫面：帳單已鎖定，提示用六狀態名稱，沒有「已送出」舊用語
  const g2 = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(g2.page);
    await gaNavToIn(g2.page, '水電電話網路費', '帳單列表');
    await vis(g2.page, 'filter-month').fill('');
    await vis(g2.page, 'bill-search').fill(billIdent);
    await expect(vis(g2.page, 'bill-total')).toBeVisible();
    await g2.page.locator('[data-testid="bill-card"]:visible').first().getByTestId('open-bill').click();
    await expect(g2.page.getByTestId('bill-detail')).toBeVisible();
    await vis(g2.page, 'bd-edit').click();
    await expect(g2.page.getByTestId('utility-form')).toBeVisible();
    await expect(g2.page.getByTestId('uf-locked-note')).toContainText('已付款');
    await expect(g2.page.locator('body')).not.toContainText('已送出');
    expect(await noPageOverflow(g2.page)).toBe(true);
    expect(noConsole(g2.errors)).toEqual([]);
  } finally {
    await g2.ctx.close();
  }
});

// ================================================================== 7. 批次送財會
test('7. 批次送財會：總務勾選待送簽請款單（草稿不可勾）→ 確認視窗寫出張數 → 2 張成功、勾選後被別人退回的 1 張略過並說明原因', async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  const dbPr = async (id: string) => (await db().from('ga_payment_requests').select('*').eq('id', id).single()).data as any;
  const dims = { usage_unit_type: 'STORE', usage_unit_id: sid.VW001, expense_category_id: await categoryId('EQUIPMENT') };
  const po = await mkPo(ga, vendor, { notes: 'gap1j-batch', items: [{ part_id: partA.id, quantity: 4, unit_price: 100 }], header: { receiving_location_id: loc.id } });
  const mkPr = async (notes: string) => {
    const rc = await receive(ga, po, [{ line: 1, qty: 1 }]);
    return okData(await asFn(ga, 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, notes, lines: [{ receipt_id: rc.id, ...dims }] }, p_key: key() }));
  };
  const pending = async (notes: string) => okData(await prAct(ga, await mkPr(notes), 'submit'));
  const bA = await pending('GAP1 批次 A');
  const bB = await pending('GAP1 批次 B');
  const bD = await pending('GAP1 批次 D（勾選後被退回）');
  const draft = await mkPr('GAP1 批次 草稿');
  expect([bA.status, bB.status, bD.status, draft.status]).toEqual(['PENDING_SIGN', 'PENDING_SIGN', 'PENDING_SIGN', 'DRAFT']);

  const g = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(g.page);
    await nav(g.page, '請款單');
    await expect(visibleHeading(g.page, '請款單')).toBeVisible();
    await vis(g.page, 'pr-search').fill(vendor.name);
    const cardOf = (no: string) => g.page.locator('[data-testid="pr-card"]:visible').filter({ hasText: no });
    await expect(cardOf(draft.pr_no)).toHaveCount(1);
    await expect(cardOf(draft.pr_no).getByTestId('pr-pick'), '草稿不在可選清單').toHaveCount(0);
    await expect(cardOf(bA.pr_no).getByTestId('pr-pick')).toHaveCount(1);
    await expect(vis(g.page, 'pr-batch-send'), '沒勾選時不能按').toBeDisabled();
    for (const p of [bA, bB, bD]) await cardOf(p.pr_no).getByTestId('pr-pick').check();
    await expect(vis(g.page, 'pr-batch-count')).toContainText('已勾選 3 張');
    // 勾選之後，D 被別人（會計）退回補件：版本與狀態都變了
    const back = okData(await prAct(acct, bD, 'return', { reason: 'GAP1 批次測試退回' }));
    expect(back.status).toBe('RETURNED');
    await vis(g.page, 'pr-batch-send').click();
    await expect(vis(g.page, 'pr-batch-confirm-text')).toContainText('3 張');
    expect(await noPageOverflow(g.page)).toBe(true);
    await vis(g.page, 'pr-batch-confirm').click();
    await expect(vis(g.page, 'pr-batch-summary')).toContainText('成功 2 張');
    await expect(vis(g.page, 'pr-batch-summary')).toContainText('略過 1 張');
    const skip = vis(g.page, 'pr-batch-skip');
    await expect(skip).toHaveCount(1);
    await expect(skip).toContainText(bD.pr_no);
    await expect(skip).not.toContainText(/SQLSTATE|violates/);
    expect(await noPageOverflow(g.page)).toBe(true);
    await vis(g.page, 'pr-batch-close').click();
    // 列表重新載入：A、B 已送財會；D 仍是退回補件；草稿沒動
    await expect(cardOf(bA.pr_no).getByTestId('pr-status')).toHaveText('已送財會');
    await expect(cardOf(bB.pr_no).getByTestId('pr-status')).toHaveText('已送財會');
    await expect(cardOf(bD.pr_no).getByTestId('pr-status')).toHaveText('退回補件');
    await expect(cardOf(draft.pr_no).getByTestId('pr-status')).toHaveText('草稿');
    await expect(vis(g.page, 'pr-batch-count')).toContainText('已勾選 0 張');
    await expect(g.page.locator('body')).not.toContainText('已送出');
    expect(noConsole(g.errors)).toEqual([]);
  } finally {
    await g.ctx.close();
  }
  // 資料庫：成功的兩張與單張送財會一致（狀態、送財會人與時間、事件各一筆）；略過與草稿沒被動到
  for (const p of [bA, bB]) {
    expect(await dbPr(p.id)).toMatchObject({ status: 'SENT_TO_FINANCE', sent_finance_by: ga.id });
    const ev = ((await db().from('ga_payment_request_events').select('event_type,actor_id,to_status').eq('pr_id', p.id).order('created_at').order('id')).data || []) as any[];
    expect(ev.map((e) => e.event_type)).toEqual(['create', 'submit', 'send_finance']);
    expect(ev[2]).toMatchObject({ actor_id: ga.id, to_status: 'SENT_TO_FINANCE' });
  }
  expect((await dbPr(bD.id)).status).toBe('RETURNED');
  expect((await dbPr(draft.id)).status).toBe('DRAFT');
});
