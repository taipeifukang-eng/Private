import { expect, type Page, test } from '@playwright/test';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Code, m7Name, seedEquipment, stores } from '../support/m7m8-fixtures';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { openGaCenter, openGaSide, pageForUser, shell } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';

// 劇本二（盤點，桌機 1440 與手機 390 各一次）：
//  總務建盤點計畫（VW001 門市）→ 別店店長進不去 → VW001 店長在手機畫面輸入設備卡號初盤（在、不在、盤盈）與 API 標記（毀損＋地點不符）→
//  沒盤完不能回報完成、盤完回報 → 總務開始複盤、改判不在為在、指定待查 → 差異報告（盤盈、盤虧、資料不符、毀損）→ 送審 → 主管核准 → 設備資料更新（狀態、位置說明）。
//  盤點後續（106）：核准後盤虧（沒指定處理方式）的設備自動產生報廢單草稿（來源是這份盤點、原因帶計畫號）、選待查的不產生；
//  清冊外盤盈列為補建卡待辦 → 總務取消一筆（填原因）、另一筆一鍵開期初建檔單筆新增並帶入資料，建好後待辦自動結案。
// 測試資料名稱帶 [自動測試]M7M8 標記；臨時角色 m7m8_test_gaj_* 不與角色矩陣撞名。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const db = () => adminDb();

let ga: Persona;
let sm: Persona;
let other: Persona;
let boss: Persona;
let sid: Record<string, string> = {};
const S = { plan: null as any, unit: null as any, eq: {} as Record<string, any>, planName: '', todoName: '', scrap: null as any };
const items = async (unitId: string, p: Persona) => (await callApi(p, 'GET', `stocktakes/${S.plan.id}/items?unitId=${unitId}`)).body.data as any[];

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersona('j2_ga', ['general_affairs.service_center.access', 'general_affairs.stocktake.manage', 'general_affairs.stocktake.view', 'general_affairs.equipment.view', 'general_affairs.equipment.manage', 'general_affairs.property.manage'], { fullName: 'GAJ2 總務' });
  sm = await mkPersona('j2_sm', ['general_affairs.service_center.access', 'general_affairs.stocktake.count'], { storeCode: 'VW001', fullName: 'GAJ2 店長' });
  other = await mkPersona('j2_other', ['general_affairs.service_center.access', 'general_affairs.stocktake.count'], { storeCode: 'ZT01', fullName: 'GAJ2 別店店長' });
  boss = await mkPersona('j2_boss', ['general_affairs.service_center.access', 'general_affairs.stocktake.approve', 'general_affairs.stocktake.view', 'general_affairs.inventory_transaction.manage', 'general_affairs.part.view'], { fullName: 'GAJ2 主管' });
  const eqCat = (await db().from('ga_equipment_categories').select('id').eq('code', 'IC0201').is('deleted_at', null).single()).data;
  for (const k of ['A', 'B', 'C', 'D', 'F']) S.eq[k] = await seedEquipment('VW001', eqCat.id, `GJ2-${k}`, { asset_code: m7Code(`J2${k}`) });
  S.eq.E = await seedEquipment('VW002', eqCat.id, 'GJ2-E', { asset_code: m7Code('J2E') });
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga, sm, other, boss].filter(Boolean)), '清除測試帳號').toEqual([]);
});

async function nav(page: Page, label: string) {
  await openGaSide(page);
  const aside = shell(page).locator('aside');
  const btn = aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first();
  if (!(await btn.isVisible())) for (const g of await aside.locator('button[aria-expanded="false"]').all()) await g.click().catch(() => undefined);
  await aside.getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}

test('總務建盤點計畫：範圍 VW001，產生清冊快照；店長不能建立也不能流轉', async () => {
  S.planName = m7Name('GJ2 年度盤點');
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  expect((await callApi(sm, 'POST', 'stocktakes', { name: S.planName, base_date: today, scopes: [{ kind: 'STORE', id: sid.VW001 }] })).status).toBe(403);
  const r = await callApi(ga, 'POST', 'stocktakes', { name: S.planName, stocktake_type: 'FULL', base_date: today, scopes: [{ kind: 'STORE', id: sid.VW001 }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.data.equipment_count).toBeGreaterThanOrEqual(5);
  S.plan = r.body.data;
  const detail = await callApi(ga, 'GET', `stocktakes/${S.plan.id}`);
  expect(detail.body.data.status).toBe('COUNTING');
  S.unit = detail.body.data.units[0];
  expect(S.unit.label).toContain('VW001');
  // 店長不能流轉狀態；別店店長看不到這份計畫的 VW001 單位
  expect((await callApi(sm, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'start_recount' })).status).toBe(403);
  const mine = await callApi(sm, 'GET', 'stocktakes/mine');
  expect(mine.body.data.some((u: any) => u.id === S.unit.id)).toBe(true);
  expect((await callApi(other, 'GET', 'stocktakes/mine')).body.data.some((u: any) => u.id === S.unit.id)).toBe(false);
  expect((await callApi(other, 'GET', `stocktakes/${S.plan.id}/lookup?code=${S.eq.A.asset_code}`)).status).toBe(403);
  expect((await callApi(other, 'GET', `stocktakes/${S.plan.id}/items?unitId=${S.unit.id}`)).status).toBeGreaterThanOrEqual(403);
});

test('店長手機初盤：輸入設備卡號標記在／不在、清冊外設備與自由物品記為盤盈；沒盤完不能回報完成', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await pageForUser(browser, sm.state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '掃描初盤');
    const sh = page.locator('[data-testid="ga-shell"]:visible').first();
    const unitRow = sh.getByTestId('count-unit').locator('visible=true').filter({ hasText: S.planName });
    await expect(unitRow).toBeVisible();
    await unitRow.getByTestId('count-open').click();
    // A：在
    await sh.getByTestId('count-code').fill(S.eq.A.asset_code);
    await sh.getByTestId('count-lookup').click();
    await dialog(page).getByTestId('mark-present').click();
    await dialog(page).getByTestId('mark-save').click();
    await expect(sh.getByTestId('count-notice')).toContainText('已記錄');
    // B：不在
    await sh.getByTestId('count-code').fill(S.eq.B.asset_code);
    await sh.getByTestId('count-lookup').click();
    await dialog(page).getByTestId('mark-absent').click();
    await dialog(page).getByTestId('mark-note').fill('找不到，請總務確認');
    await dialog(page).getByTestId('mark-save').click();
    await expect(sh.getByTestId('count-notice')).toContainText('已記錄');
    // 還有設備沒盤：回報完成被擋
    await sh.getByTestId('count-finish').click();
    await dialog(page).getByTestId('finish-confirm').click();
    await expect(dialog(page).getByTestId('finish-error')).toContainText('沒有盤');
    await page.keyboard.press('Escape');
    // E：別的門市的設備，不在這份清冊 → 記為盤盈
    await sh.getByTestId('count-code').fill(S.eq.E.asset_code);
    await sh.getByTestId('count-lookup').click();
    await dialog(page).getByTestId('surplus-save').click();
    await expect(sh.getByTestId('count-notice')).toContainText('已記為盤盈');
    // 清冊外的物品（沒有設備卡）
    await sh.getByTestId('count-free-surplus').click();
    await dialog(page).getByTestId('surplus-name').fill(m7Name('GJ2 清冊外的印表機'));
    await dialog(page).getByTestId('surplus-save').click();
    await expect(page.locator('dialog[open]'), '自由盤盈視窗應關閉：' + (await page.locator('dialog[open] .notice').allTextContents().catch(() => [])).join('|')).toHaveCount(0);
    await expect(sh.getByTestId('count-notice')).toContainText('GJ2 清冊外的印表機');
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  const list = await items(S.unit.id, sm);
  const of = (k: string) => list.find((i: any) => i.equipment_id === S.eq[k].id && i.item_kind !== 'SURPLUS') || list.find((i: any) => i.equipment_id === S.eq[k].id);
  expect(of('A').count_result).toBe('PRESENT');
  expect(of('B').count_result).toBe('ABSENT');
  expect(list.filter((i: any) => i.item_kind === 'SURPLUS')).toHaveLength(2);
});

test('店長用 API 標記其餘設備（C 毀損＋地點不符、D 不在、其他在），盤完回報完成', async () => {
  const list = await items(S.unit.id, sm);
  const byEq = (k: string) => list.find((i: any) => i.equipment_id === S.eq[k].id && i.item_kind === 'EQUIPMENT');
  const mark = (id: string, b: Record<string, unknown>) => callApi(sm, 'POST', `stocktakes/items/${id}/mark`, b);
  expect((await mark(byEq('C').id, { result: 'PRESENT', condition: 'DAMAGED', location_mismatch: true, actual_location_text: '倉庫後方', note: '螢幕破裂' })).status).toBe(200);
  expect((await mark(byEq('D').id, { result: 'ABSENT' })).status).toBe(200);
  // F：不在，之後不指定處理方式（預設轉報廢，核准後自動建報廢單草稿）
  expect((await mark(byEq('F').id, { result: 'ABSENT' })).status).toBe(200);
  // 再記一筆清冊外的物品（盤盈，沒有設備卡）：核准後列為補建卡待辦
  S.todoName = m7Name('GJ2 補建卡甲');
  const sur = await callApi(sm, 'POST', `stocktakes/${S.plan.id}/surplus`, { unit_id: S.unit.id, name: S.todoName, note: '在倉庫角落發現' });
  expect(sur.status, JSON.stringify(sur.body)).toBe(201);
  // 其餘（DEV 這個門市原本就有的設備或品項）：設備標在、數量品項填帳面數
  for (const i of list) {
    if (['A', 'B', 'C', 'D', 'F'].some((k) => byEq(k)?.id === i.id) || i.item_kind === 'SURPLUS' || i.count_result || i.counted_qty !== null) continue;
    const r = i.item_kind === 'QUANTITY' ? await mark(i.id, { counted_qty: Number(i.system_qty) }) : await mark(i.id, { result: 'PRESENT' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const done = await callApi(sm, 'POST', `stocktakes/units/${S.unit.id}/done`, { done: true });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  // 回報完成後店長不能再改
  expect((await mark(byEq('A').id, { result: 'ABSENT' })).status).toBeGreaterThanOrEqual(400);
});

test('總務複盤：開始複盤、改判 B 為在、D 指定待查；差異報告列出盤盈、盤虧、資料不符、毀損', async () => {
  const start = await callApi(ga, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'start_recount' });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const list = (await callApi(ga, 'GET', `stocktakes/${S.plan.id}/items?unitId=${S.unit.id}`)).body.data as any[];
  const byEq = (k: string) => list.find((i: any) => i.equipment_id === S.eq[k].id && i.item_kind === 'EQUIPMENT');
  const rb = await callApi(ga, 'PATCH', `stocktakes/items/${byEq('B').id}/review`, { recount_result: 'PRESENT', recount_note: '複盤時在倉庫找到' });
  expect(rb.status, JSON.stringify(rb.body)).toBe(200);
  const rd = await callApi(ga, 'PATCH', `stocktakes/items/${byEq('D').id}/review`, { recount_result: 'ABSENT', disposition: 'INVESTIGATE', review_note: '請門市再找一週' });
  expect(rd.status, JSON.stringify(rd.body)).toBe(200);
  const rep = await callApi(ga, 'GET', `stocktakes/${S.plan.id}/report`);
  expect(rep.status).toBe(200);
  const tags = (k: string) => (rep.body.data.find((i: any) => i.equipment_id === S.eq[k].id && i.item_kind === 'EQUIPMENT')?.tags || []) as string[];
  expect(tags('A')).toEqual([]);
  expect(tags('B'), '複盤改為在，不再是盤虧').not.toContain('MISSING');
  expect(tags('C')).toEqual(expect.arrayContaining(['DAMAGED', 'MISMATCH']));
  expect(tags('D')).toContain('MISSING');
  expect(tags('F')).toContain('MISSING');
  expect(rep.body.data.filter((i: any) => i.item_kind === 'SURPLUS' && i.tags.includes('SURPLUS'))).toHaveLength(3);
  expect(rep.body.summary.byTag.SURPLUS).toBeGreaterThanOrEqual(3);
  // 盤虧沒指定處理方式：預設轉報廢；D 明確選待查
  const eff = (k: string) => rep.body.data.find((i: any) => i.equipment_id === S.eq[k].id && i.item_kind === 'EQUIPMENT')?.effective_disposition;
  expect(eff('F')).toBe('SCRAP');
  expect(eff('D')).toBe('INVESTIGATE');
  // 只看盤虧
  const missing = await callApi(ga, 'GET', `stocktakes/${S.plan.id}/report?tag=MISSING`);
  expect(missing.body.data.some((i: any) => i.equipment_id === S.eq.D.id)).toBe(true);
  // 總務不能核准
  expect((await callApi(ga, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'approve' })).status).toBe(403);
  const sub = await callApi(ga, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'submit', note: '請核准' });
  expect(sub.status, JSON.stringify(sub.body)).toBe(200);
  expect(sub.body.data.status).toBe('PENDING_APPROVAL');
});

test('主管核准：盤點結案，毀損設備改為暫停使用、地點不符更新位置說明；盤虧待查不變動；畫面看得到已結案', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  expect((await callApi(sm, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'approve' })).status).toBe(403);
  const ok = await callApi(boss, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'approve', note: '核准結案' });
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  expect(ok.body.data.status).toBe('CLOSED');
  const eq = Object.fromEntries(await Promise.all(Object.keys(S.eq).map(async (k) => [k, (await db().from('ga_equipment').select('status,location_detail').eq('id', S.eq[k].id).single()).data])));
  expect(eq.C.status).toBe('TEMPORARILY_STOPPED');
  expect(eq.C.location_detail).toBe('倉庫後方');
  for (const k of ['A', 'B', 'D', 'F']) expect(eq[k].status, `${k} 本身不會被核准直接報廢`).toBe('ACTIVE');
  // 盤點後續：F 盤虧（預設轉報廢）→ 報廢單草稿；D 選待查 → 沒有
  expect(ok.body.data.scrap_drafts).toBe(1);
  expect(ok.body.data.card_todos).toBe(2);
  const scraps = (await db().from('ga_equipment_scrap_orders').select('id,scrap_no,status,reason,source_type,source_id,equipment_id').in('equipment_id', [S.eq.A.id, S.eq.B.id, S.eq.C.id, S.eq.D.id, S.eq.F.id])).data || [];
  expect(scraps.map((x: any) => x.equipment_id), '只有 F 產生報廢單草稿').toEqual([S.eq.F.id]);
  expect(scraps[0]).toMatchObject({ status: 'DRAFT', source_type: 'STOCKTAKE', source_id: S.plan.id });
  expect(scraps[0].reason).toContain(S.plan.plan_no);
  S.scrap = scraps[0];
  // 計畫內容 API：帶出報廢單草稿與補建卡待辦；報廢單詳情帶出盤點來源
  const det = await callApi(ga, 'GET', `stocktakes/${S.plan.id}`);
  expect(det.body.data.scrap_orders.map((o: any) => o.scrap_no)).toEqual([S.scrap.scrap_no]);
  expect(det.body.data.card_todos).toHaveLength(2);
  expect(det.body.data.card_todos.every((t: any) => t.status === 'OPEN')).toBe(true);
  const sd = await callApi(ga, 'GET', `equipment-scraps/${S.scrap.id}`);
  expect(sd.status, JSON.stringify(sd.body)).toBe(200);
  expect(sd.body.data.source).toMatchObject({ type: 'STOCKTAKE', plan_id: S.plan.id, plan_no: S.plan.plan_no, can_open: true });
  // 待辦清單（總務端）：全部待處理都看得到；店長看不到
  const todos = await callApi(ga, 'GET', `stocktakes/card-todos?planId=${S.plan.id}`);
  expect(todos.body.data.map((t: any) => t.item_name).sort()).toEqual([S.todoName, m7Name('GJ2 清冊外的印表機')].sort());
  expect((await callApi(sm, 'GET', 'stocktakes/card-todos')).status).toBe(403);
  const plan = (await db().from('ga_stocktake_plans').select('status,approved_by_name').eq('id', S.plan.id).single()).data;
  expect(plan.status).toBe('CLOSED');
  const ev = (await db().from('ga_stocktake_events').select('event_type').eq('plan_id', S.plan.id)).data || [];
  expect(ev.map((e: any) => e.event_type)).toEqual(expect.arrayContaining(['APPROVED', 'ITEM_APPLIED']));
  // 差異報告匯出 Excel：主管（核准＋查看）可下載，店長（只有初盤）不行；讀回驗證分頁、核准人、差異筆數與處理結果
  const exportUrl = `/api/workspace/general-affairs/stocktakes/${S.plan.id}/report/export`;
  expect((await sm.api.fetch(exportUrl)).status(), '只有初盤權限的店長不能匯出').toBe(403);
  const xr = await boss.api.fetch(exportUrl);
  expect(xr.status()).toBe(200);
  expect(xr.headers()['content-type']).toContain('spreadsheetml');
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await xr.body(), { type: 'buffer' });
  expect(wb.SheetNames).toEqual(['摘要', '差異明細', '全部盤點明細']);
  const sumMap = new Map((XLSX.utils.sheet_to_json(wb.Sheets['摘要'], { header: 1 }) as any[][]).map((r) => [r[0], r[1]]));
  expect(sumMap.get('計畫號')).toBe(S.plan.plan_no);
  expect(sumMap.get('狀態')).toBe('已結案');
  expect(sumMap.get('核准人')).toBe('GAJ2 主管');
  expect(sumMap.get('核准意見')).toBe('核准結案');
  expect(String(sumMap.get('核准時間'))).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  const diffRows = XLSX.utils.sheet_to_json(wb.Sheets['差異明細']) as any[];
  const allRows = XLSX.utils.sheet_to_json(wb.Sheets['全部盤點明細']) as any[];
  expect(allRows.length).toBeGreaterThan(diffRows.length);
  expect(diffRows.filter((r) => r['差異類型'].includes('盤虧'))).toHaveLength(2);
  expect(diffRows.filter((r) => r['差異類型'].includes('盤盈'))).toHaveLength(3);
  expect(diffRows.some((r) => r['差異類型'].includes('資料不符') && r['差異類型'].includes('毀損'))).toBe(true);
  expect(diffRows.find((r) => String(r['處理結果']).includes(S.scrap.scrap_no))?.['處理結果']).toContain(`報廢單 ${S.scrap.scrap_no}（草稿）`);
  expect(diffRows.filter((r) => String(r['處理結果']).includes('補建卡待辦（待處理）'))).toHaveLength(2);
  // 結案後不能再改
  expect((await callApi(ga, 'POST', `stocktakes/${S.plan.id}/actions`, { action: 'cancel', note: '想取消' })).status).toBeGreaterThanOrEqual(400);

  const { ctx, page, errors } = await pageForUser(browser, boss.state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '盤點計畫');
    const sh = page.locator('[data-testid="ga-shell"]:visible').first();
    await sh.getByRole('tab', { name: '已結案／取消' }).click();
    const row = sh.getByTestId('stocktake-row').locator('visible=true').filter({ hasText: S.planName });
    await expect(row).toBeVisible();
    await expect(row.getByTestId('stocktake-status')).toContainText('已結案');
    await row.getByTestId('stocktake-open').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('已結案');
    await expect(page.getByTestId('stocktake-tag-SURPLUS').locator('visible=true')).toBeVisible();
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('補建卡待辦：總務在計畫內容取消一筆（填原因）、另一筆一鍵開期初建檔帶入資料，單筆新增建好後待辦自動結案；報廢單看得到盤點來源', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const printerName = m7Name('GJ2 清冊外的印表機');
  const { ctx, page, errors } = await pageForUser(browser, ga.state, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '盤點計畫');
    const sh = page.locator('[data-testid="ga-shell"]:visible').first();
    await sh.getByRole('tab', { name: '已結案／取消' }).click();
    await sh.getByTestId('stocktake-row').locator('visible=true').filter({ hasText: S.planName }).getByTestId('stocktake-open').click();
    await expect(page.getByTestId('stocktake-detail-status').locator('visible=true')).toContainText('已結案');
    const detail = page.locator('[data-testid="ga-shell"]:visible').first();
    // 盤虧產生的報廢單草稿看得到，詳情顯示來源是這份盤點
    await expect(detail.getByTestId('stocktake-scrap-row').locator('visible=true')).toContainText(S.scrap.scrap_no);
    await detail.getByTestId('stocktake-scrap-open').locator('visible=true').first().click();
    await expect(dialog(page).getByTestId('scrap-source')).toContainText(S.plan.plan_no);
    await page.keyboard.press('Escape');
    // 補建卡待辦：兩筆待處理；取消「印表機」那筆（要填原因）
    const todoRows = detail.getByTestId('card-todo').locator('visible=true');
    await expect(todoRows).toHaveCount(2);
    const printer = todoRows.filter({ hasText: printerName });
    await printer.getByTestId('card-todo-cancel').click();
    await dialog(page).getByTestId('card-todo-cancel-confirm').click();
    await expect(dialog(page).getByTestId('card-todo-cancel-error')).toContainText('原因');
    await dialog(page).getByTestId('card-todo-cancel-reason').fill('這是舊物品，不需要建卡');
    await dialog(page).getByTestId('card-todo-cancel-confirm').click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(detail.getByTestId('card-todo').locator('visible=true').filter({ hasText: printerName })).toContainText('已取消');
    // 另一筆：一鍵補建設備卡 → 期初建檔單筆新增，帶入名稱與盤點註記
    await detail.getByTestId('card-todo').locator('visible=true').filter({ hasText: S.todoName }).getByTestId('card-todo-build').click();
    const banner = page.getByTestId('single-todo-banner').locator('visible=true');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(S.todoName);
    await expect(page.getByTestId('f-name').locator('visible=true')).toHaveValue(S.todoName);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  const cancelled = (await db().from('ga_stocktake_card_todos').select('status,canceled_reason,canceled_by_name').eq('plan_id', S.plan.id).eq('item_name', printerName).single()).data as any;
  expect(cancelled).toMatchObject({ status: 'CANCELLED', canceled_reason: '這是舊物品，不需要建卡' });
  expect(cancelled.canceled_by_name).toBeTruthy();

  // 單筆新增（帶待辦 id）：建好設備後待辦自動結案並連結設備；預檢不結案
  const todo = (await db().from('ga_stocktake_card_todos').select('id,status').eq('plan_id', S.plan.id).eq('item_name', S.todoName).single()).data as any;
  const ref = (await callApi(ga, 'GET', 'property/opening/reference')).body;
  const cat = (ref.itemCategories as any[]).find((c) => c.mgmt_code === '01' && !c.is_info_storage && c.default_asset_class_code && c.default_useful_life_years) || (ref.itemCategories as any[]).find((c) => c.default_asset_class_code && c.default_useful_life_years && !c.is_info_storage);
  expect(cat, 'DEV 沒有可用的品類').toBeTruthy();
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const newName = m7Name('GJ2 補建卡建立的設備');
  const row = { name: newName, item_category_code: cat.code, acquired_at: today, amount_gross: '1000', store_code: 'VW001', equipment_category_code: 'IC0201', quantity: '1' };
  const dry = await callApi(ga, 'POST', 'property/opening/single', { row, dryRun: true, stocktakeTodoId: todo.id });
  expect(dry.status, JSON.stringify(dry.body)).toBe(200);
  expect((await db().from('ga_stocktake_card_todos').select('status').eq('id', todo.id).single()).data?.status, '預檢不結案').toBe('OPEN');
  const made = await callApi(ga, 'POST', 'property/opening/single', { row, dryRun: false, idempotencyKey: `gaj2-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, stocktakeTodoId: todo.id });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  expect(made.body.committed, JSON.stringify(made.body)).toBe(true);
  expect(made.body.todoLink, JSON.stringify(made.body)).toMatchObject({ linked: true });
  const eq = (await db().from('ga_equipment').select('id,name').eq('name', newName).single()).data as any;
  const done = (await db().from('ga_stocktake_card_todos').select('status,equipment_id,done_by_name').eq('id', todo.id).single()).data as any;
  expect(done).toMatchObject({ status: 'DONE', equipment_id: eq.id });
  expect(done.done_by_name).toBeTruthy();
  // 已結案、已取消的待辦不能再處理
  expect((await callApi(ga, 'POST', `stocktakes/card-todos/${todo.id}/cancel`, { reason: '想取消' })).status).toBe(409);
  const left = await callApi(ga, 'GET', 'stocktakes/card-todos?status=OPEN');
  expect((left.body.data as any[]).some((t) => t.plan_id === S.plan.id), '這份盤點已沒有待處理的補建卡待辦').toBe(false);
  expect((await callApi(boss, 'POST', `stocktakes/card-todos/${todo.id}/complete`, { equipment_id: eq.id })).status, '核准主管沒有財產管理權限').toBe(403);
});
