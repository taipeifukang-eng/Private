import crypto from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedCategory, seedEquipment, seedEquipmentTemplate, seedLocation, seedLocationPart, seedPart, stores } from '../support/m7m8-fixtures';
import { seedRequest, seedVendor, setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { gaNavToIn, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell, visibleHeading } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { makePng } from '../support/png';
import { NO_STOCK_REQUEST_HINT } from '../../lib/workspace/general-affairs/purchase-order-rules';

// ga-s2 F2 轉採購提醒 與 F3 型號貼標位置說明＋範例圖（桌機 1440 與手機 390 各跑一次）：
//  F2：採購評估選「進入採購」時，設備／設備類料件的需求出現提醒（逐字），一般耗材與沒有設備型號的料件不出現；改選別的決策就消失。
//      採購單草稿編輯：品項「不入庫」且連結需求單顯示提醒、可儲存（不擋）；改成「到貨直接建立設備」就消失。下訂面板：有「不入庫」品項時多一行提醒、不擋下訂。
//  F3：總務在型號頁輸入說明（200 字限制）、上傳／替換／移除範例圖；標籤列印頁畫面顯示說明與圖、列印媒體不顯示；沒填就沒有區塊；
//      店長手機（390）在貼標待辦卡看到說明與圖、點圖放大；他店店長看不到別店設備型號的說明（回應也沒有）；唯讀者看不到編輯按鈕。
// 測試資料只用 VW001／ZT01 門市，帶 [自動測試]M7M8 標記，結束清除自己建的資料（含範例圖紀錄與實體檔）。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const png = () => makePng({ width: 160, height: 100, inkPixels: 30 });
let users: Record<string, PoUser> = {};
let teardown: () => Promise<string[]> = async () => [];
const states: Record<string, any> = {};
let sid: Record<string, string> = {};
let eqCat: any;
let vendor: any;
let loc: any;
const S = {
  reqEquip: { id: '', title: '' }, reqSupply: { id: '', title: '' }, reqPartTpl: { id: '', title: '' }, reqPartPlain: { id: '', title: '' },
  poNo: '', tplA: null as any, tplB: null as any, tplPlain: null as any, eqA: null as any, eqB: null as any, eqPlain: null as any,
};
const NOTE_A = '貼在機身右側面板、電源開關下方，不要貼在出紙口';
const NOTE_B = 'ZT 門市專用說明：貼在背面上方';

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(['rq_staff', 'tpl_ga', 'tpl_view', 'rq_store_a', 'rq_store_b']);
  users = made.users;
  teardown = made.teardown;
  for (const k of Object.keys(users)) {
    const c = await apiForUser(users[k] as any);
    states[k] = await c.storageState();
    await c.dispose();
  }
  const st = await stores();
  sid = { VW001: st.VW001.id, ZT01: st.ZT01.id };
  eqCat = await seedCategory('equipment', 'HNT');
  const partCat = await seedCategory('part', 'HNP');
  vendor = await seedVendor('HNT');
  loc = await seedLocation(null, 'HNT-W');
  // F2：兩個料件（一個對應設備型號、一個不對應）
  const tplForPart = await seedEquipmentTemplate(eqCat.id, 'HNT-TP');
  const partTpl = await seedPart(partCat.id, 'HNT-印表機料件', { equipment_template_id: tplForPart.id });
  const partPlain = await seedPart(partCat.id, 'HNT-耗材料件');
  await seedLocationPart(loc.id, partTpl.id);
  const mk = async (suffix: string, over: Record<string, unknown>) => {
    const r = await seedRequest(sid.VW001, users.rq_store_a.id, suffix, { request_type: 'PURCHASE_SUPPLEMENT', main_status: 'ACCEPTED', intake_route: 'PURCHASE_REVIEW', assignee_role: 'GENERAL_AFFAIRS', ...over });
    return { id: r.id as string, title: r.title as string };
  };
  S.reqEquip = await mk('F2-甲設備需求', { resource_type: 'EQUIPMENT' });
  S.reqSupply = await mk('F2-乙耗材需求', { resource_type: 'GENERAL_SUPPLY' });
  S.reqPartTpl = await mk('F2-丙印表機料件需求', { resource_type: 'PART', part_id: partTpl.id });
  S.reqPartPlain = await mk('F2-丁一般料件需求', { resource_type: 'PART', part_id: partPlain.id });
  // F3：三個型號（A 有說明、B 有說明且只給 ZT01 設備用、一個什麼都沒填），各一台設備在「待貼標位置照片」
  S.tplA = await seedEquipmentTemplate(eqCat.id, 'HNT-A');
  S.tplB = await seedEquipmentTemplate(eqCat.id, 'HNT-B');
  S.tplPlain = await seedEquipmentTemplate(eqCat.id, 'HNT-P');
  await adminDb().from('ga_equipment_templates').update({ label_position_note: NOTE_A }).eq('id', S.tplA.id);
  await adminDb().from('ga_equipment_templates').update({ label_position_note: NOTE_B }).eq('id', S.tplB.id);
  const onb = { onboarding_status: 'NEEDS_LABEL_PHOTO', onboarding_requires_primary_photo: false, onboarding_requires_label_photo: true };
  S.eqA = await seedEquipment('VW001', eqCat.id, 'HNT-設備A', { template_id: S.tplA.id, ...onb });
  S.eqB = await seedEquipment('ZT01', eqCat.id, 'HNT-設備B', { template_id: S.tplB.id, ...onb });
  S.eqPlain = await seedEquipment('VW001', eqCat.id, 'HNT-設備P', { template_id: S.tplPlain.id, ...onb });
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

async function nav(page: Page, label: string) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const searchBox = (page: Page) => page.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first();
const detail = (page: Page) => dialog(page).getByTestId('request-detail');

async function openReview(page: Page, title: string) {
  await openGaCenter(page);
  await nav(page, '總務需求工作台');
  await searchBox(page).fill(title);
  const row = page.locator('[data-testid="rq-row"]:visible, [data-testid="rq-card"]:visible', { hasText: title });
  await expect(row).toHaveCount(1);
  await row.getByTestId('open-detail').click();
  await expect(detail(page)).toBeVisible();
  await dialog(page).getByTestId('act-purchase-review').click();
  await expect(dialog(page).getByTestId('review-form')).toBeVisible();
}
async function closeAll(page: Page) {
  await page.keyboard.press('Escape');
}

test('F2 採購評估：設備與設備類料件選進入採購時出現提醒（逐字），耗材與一般料件沒有；改選別的決策就消失', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const { ctx, page, errors } = await pageForUser(browser, states.rq_staff, testInfo);
  try {
    // 設備需求：預設決策就是進入採購 → 立刻看得到
    await openReview(page, S.reqEquip.title);
    let form = dialog(page).getByTestId('review-form');
    const hint = form.getByTestId('rv-equipment-hint');
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText(NO_STOCK_REQUEST_HINT);
    expect(NO_STOCK_REQUEST_HINT).toContain('『到貨直接建立設備』');
    expect(await noPageOverflow(page)).toBe(true);
    await form.getByTestId('rv-decision').selectOption('STOCK_ISSUE');
    await expect(hint).toHaveCount(0);
    await form.getByTestId('rv-decision').selectOption('PURCHASE');
    await expect(hint).toBeVisible();
    await closeAll(page);
    await closeAll(page);
    // 一般耗材：不提醒
    await openReview(page, S.reqSupply.title);
    form = dialog(page).getByTestId('review-form');
    await expect(form.getByTestId('rv-decision')).toHaveValue('PURCHASE');
    await expect(form.getByTestId('rv-equipment-hint')).toHaveCount(0);
    await closeAll(page);
    await closeAll(page);
    // 對應設備型號的料件：提醒
    await openReview(page, S.reqPartTpl.title);
    await expect(dialog(page).getByTestId('rv-equipment-hint')).toBeVisible();
    await closeAll(page);
    await closeAll(page);
    // 沒有設備型號的一般料件：不提醒
    await openReview(page, S.reqPartPlain.title);
    await expect(dialog(page).getByTestId('rv-decision')).toHaveValue('PURCHASE');
    await expect(dialog(page).getByTestId('rv-equipment-hint')).toHaveCount(0);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('F2 採購單：草稿品項「不入庫」且連結需求單顯示提醒、可儲存；改成到貨直接建立設備就消失；下訂面板有不入庫品項時提醒一行、不擋下訂', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const api = await apiForUser(users.rq_staff as any);
  const created = await api.post('/api/workspace/general-affairs/purchase-orders', {
    data: {
      header: { vendor_id: vendor.id, receiving_location_id: loc.id, notes: m7Name('HNT-F2採購') },
      items: [{ item_name: m7Name('HNT-噴墨連續印表機'), unit: '台', quantity: 1, unit_price: 100, fulfil_mode: 'NO_STOCK', request_id: S.reqEquip.id }],
      idempotency_key: crypto.randomUUID(),
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  S.poNo = (await created.json()).data.po_no;
  await api.dispose();
  const { ctx, page, errors } = await pageForUser(browser, states.rq_staff, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '採購單');
    await page.getByTestId('po-search').locator('visible=true').fill(S.poNo);
    const card = page.locator('[data-testid="po-card"]:visible', { hasText: S.poNo });
    await expect(card).toHaveCount(1);
    await card.getByTestId('open-detail').click();
    const d = dialog(page);
    await expect(d.getByTestId('po-detail')).toBeVisible();
    // 下訂面板：有「不入庫」品項且連結需求單 → 一行提醒，不擋下訂（先不確定，取消）
    await d.getByTestId('act-place_order').click();
    await expect(d.getByTestId('po-no-stock-hint')).toBeVisible();
    await expect(d.getByTestId('po-no-stock-hint')).toContainText('到貨直接建立設備');
    expect(await noPageOverflow(page)).toBe(true);
    await d.getByTestId('action-cancel').click();
    await expect(d.getByTestId('action-form')).toHaveCount(0);
    // 編輯草稿：品項旁提醒
    await d.getByTestId('act-edit').click();
    await expect(visibleHeading(page, '編輯採購單')).toBeVisible().catch(() => undefined);
    const item = page.getByTestId('pe-item').locator('visible=true').first();
    await expect(item).toBeVisible();
    const eqHint = page.getByTestId('pe-equipment-hint-0').locator('visible=true');
    await expect(eqHint).toBeVisible();
    await expect(eqHint).toContainText('到貨直接建立設備');
    expect(await noPageOverflow(page)).toBe(true);
    // 不擋儲存
    await page.getByTestId('pe-save').locator('visible=true').click();
    await expect(page.getByTestId('pe-saved').locator('visible=true')).toBeVisible();
    await expect(eqHint).toBeVisible();
    // 改成到貨直接建立設備 → 提醒消失
    await page.getByTestId('pe-mode-0').locator('visible=true').selectOption('DIRECT_ASSET');
    await expect(eqHint).toHaveCount(0);
    await page.getByTestId('pe-mode-0').locator('visible=true').selectOption('NO_STOCK');
    await expect(eqHint).toBeVisible();
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('F3 型號頁：輸入說明（200 字限制、唯讀者不能編輯）、上傳／替換／移除範例圖', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const { ctx, page, errors } = await pageForUser(browser, states.tpl_ga, testInfo);
  try {
    await openGaCenter(page);
    await gaNavToIn(page, '設備管理', '公司設備型號');
    await expect(visibleHeading(page, '公司設備型號')).toBeVisible();
    await searchBox(page).fill(S.tplPlain.name);
    const trow = page.locator('tr:visible, [data-testid="tpl-row"]:visible', { hasText: S.tplPlain.name }).first();
    await expect(trow).toBeVisible();
    await trow.getByRole('button', { name: '編輯' }).click();
    const form = dialog(page);
    const box = form.getByTestId('tpl-hint');
    await expect(box).toBeVisible();
    await expect(form.getByTestId('tpl-hint-note')).toHaveValue('');
    // 201 字：前端擋下並說白話
    await form.getByTestId('tpl-hint-note').fill('字'.repeat(201));
    await expect(form.getByTestId('tpl-hint-count')).toContainText('201 / 200');
    await form.getByTestId('tpl-hint-save').click();
    await expect(form.getByTestId('tpl-hint-error')).toContainText('貼標位置說明最多 200 字');
    expect((await adminDb().from('ga_equipment_templates').select('label_position_note').eq('id', S.tplPlain.id).single()).data).toMatchObject({ label_position_note: null });
    // 200 字：可以
    await form.getByTestId('tpl-hint-note').fill('字'.repeat(200));
    await form.getByTestId('tpl-hint-save').click();
    await expect(form.getByTestId('tpl-hint-notice')).toContainText('已儲存貼標位置說明');
    expect(((await adminDb().from('ga_equipment_templates').select('label_position_note').eq('id', S.tplPlain.id).single()).data as any).label_position_note).toHaveLength(200);
    // 改成正常說明；接著主表單儲存不會誤報「已被其他人修改」
    await form.getByTestId('tpl-hint-note').fill(NOTE_A);
    await form.getByTestId('tpl-hint-save').click();
    await expect(form.getByTestId('tpl-hint-notice')).toContainText('已儲存貼標位置說明');
    expect(await noPageOverflow(page)).toBe(true);
    // 上傳範例圖
    await form.getByTestId('tpl-hint-image-input').getByTestId('upload-input').setInputFiles({ name: 'm7m8t-hint1.png', mimeType: 'image/png', buffer: png() });
    await form.getByTestId('tpl-hint-image-replace').click();
    await expect(form.getByTestId('tpl-hint-notice')).toContainText('已儲存貼標位置範例圖');
    await expect(form.getByTestId('tpl-hint-image-preview')).toBeVisible();
    const act1 = ((await adminDb().from('ga_equipment_template_label_images').select('id,file_name,deleted_at').eq('template_id', S.tplPlain.id)).data || []) as any[];
    expect(act1.filter((r) => !r.deleted_at)).toHaveLength(1);
    // 替換：舊的標記刪除、仍只有一張有效
    await form.getByTestId('tpl-hint-image-input').getByTestId('upload-input').setInputFiles({ name: 'm7m8t-hint2.png', mimeType: 'image/png', buffer: png() });
    await form.getByTestId('tpl-hint-image-replace').click();
    await expect(form.getByTestId('tpl-hint-notice')).toContainText('已儲存貼標位置範例圖');
    await expect.poll(async () => {
      const rows = ((await adminDb().from('ga_equipment_template_label_images').select('file_name,deleted_at').eq('template_id', S.tplPlain.id)).data || []) as any[];
      return JSON.stringify({ total: rows.length, active: rows.filter((r) => !r.deleted_at).map((r) => r.file_name) });
    }).toBe(JSON.stringify({ total: 2, active: ['m7m8t-hint2.png'] }));
    // 主表單儲存（不誤報衝突）
    await form.getByRole('button', { name: '儲存', exact: true }).click();
    await expect(page.locator('.notice:visible', { hasText: `已儲存設備型號「${S.tplPlain.name}」` }).first()).toBeVisible();
    // 重新打開：說明與圖都還在；移除範例圖
    await searchBox(page).fill(S.tplPlain.name);
    await page.locator('tr:visible, [data-testid="tpl-row"]:visible', { hasText: S.tplPlain.name }).first().getByRole('button', { name: '編輯' }).click();
    const form2 = dialog(page);
    await expect(form2.getByTestId('tpl-hint-note')).toHaveValue(NOTE_A);
    await expect(form2.getByTestId('tpl-hint-image-preview')).toBeVisible();
    await form2.getByTestId('tpl-hint-image-remove').click();
    await expect(form2.getByTestId('tpl-hint-notice')).toContainText('已移除貼標位置範例圖');
    await expect(form2.getByTestId('tpl-hint-image-preview')).toHaveCount(0);
    expect((((await adminDb().from('ga_equipment_template_label_images').select('id').eq('template_id', S.tplPlain.id).is('deleted_at', null)).data) || [])).toHaveLength(0);
    // 清除說明：存空字串 → 欄位變 null
    await form2.getByTestId('tpl-hint-note').fill('   ');
    await form2.getByTestId('tpl-hint-save').click();
    await expect(form2.getByTestId('tpl-hint-notice')).toContainText('已清除貼標位置說明');
    expect((await adminDb().from('ga_equipment_templates').select('label_position_note').eq('id', S.tplPlain.id).single()).data).toMatchObject({ label_position_note: null });
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  // 唯讀者（只有型號查看）：整區唯讀、沒有儲存與上傳按鈕
  const ro = await pageForUser(browser, states.tpl_view, testInfo);
  try {
    await openGaCenter(ro.page);
    await gaNavToIn(ro.page, '設備管理', '公司設備型號');
    await expect(visibleHeading(ro.page, '公司設備型號')).toBeVisible();
    await searchBox(ro.page).fill(S.tplA.name);
    await ro.page.locator('tr:visible, [data-testid="tpl-row"]:visible', { hasText: S.tplA.name }).first().getByRole('button', { name: /編輯|檢視|查看/ }).first().click().catch(() => undefined);
    const f = dialog(ro.page);
    if (await f.getByTestId('tpl-hint').count()) {
      await expect(f.getByTestId('tpl-hint-note')).toBeDisabled();
      await expect(f.getByTestId('tpl-hint-save')).toHaveCount(0);
      await expect(f.getByTestId('tpl-hint-image-replace')).toHaveCount(0);
    }
  } finally {
    await ro.ctx.close();
  }
  // API 層：唯讀者不能寫
  const roApi = await apiForUser(users.tpl_view as any);
  const put = await roApi.put(`/api/workspace/general-affairs/templates/equipment/${S.tplA.id}/label-hint`, { data: { note: '偷改' } });
  expect(put.status()).toBe(403);
  const del = await roApi.delete(`/api/workspace/general-affairs/templates/equipment/${S.tplA.id}/label-image`);
  expect(del.status()).toBe(403);
  await roApi.dispose();
  expect((await adminDb().from('ga_equipment_templates').select('label_position_note').eq('id', S.tplA.id).single()).data).toMatchObject({ label_position_note: NOTE_A });
});

test('F3 標籤列印頁：畫面顯示說明與圖、列印媒體不顯示；沒填的型號沒有區塊', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  // 給型號 A 一張範例圖（用 API 上傳，省畫面時間）
  const api = await apiForUser(users.tpl_ga as any);
  const up = await api.post(`/api/workspace/general-affairs/templates/equipment/${S.tplA.id}/label-image`, { multipart: { file: { name: 'm7m8t-labelA.png', mimeType: 'image/png', buffer: png() } } });
  expect(up.status(), await up.text()).toBe(201);
  expect((await up.json()).data.label_image.url).toBeTruthy();
  await api.dispose();
  const { ctx, page, errors } = await pageForUser(browser, states.tpl_ga, testInfo);
  try {
    await openGaCenter(page);
    await gaNavToIn(page, '設備管理', 'QR 標籤列印');
    await expect(visibleHeading(page, '設備 QR 標籤列印')).toBeVisible();
    await searchBox(page).fill('HNT-設備');
    const wrapA = page.locator('li.label-wrap:visible', { hasText: 'HNT-設備A' });
    await expect(wrapA).toHaveCount(1);
    await expect(wrapA.getByTestId('label-card')).toBeVisible();
    await expect(wrapA.getByTestId('label-hint-note')).toHaveText(NOTE_A);
    await expect(wrapA.getByTestId('label-hint-image')).toBeVisible();
    // 沒填的型號：沒有區塊；標籤貼紙本身不含說明
    const wrapP = page.locator('li.label-wrap:visible', { hasText: 'HNT-設備P' });
    await expect(wrapP).toHaveCount(1);
    await expect(wrapP.getByTestId('label-hint')).toHaveCount(0);
    expect(await wrapA.getByTestId('label-card').innerText()).not.toContain('貼在機身右側');
    expect(await noPageOverflow(page)).toBe(true);
    // 點圖放大
    await wrapA.getByTestId('label-hint-zoom').click();
    await expect(dialog(page).getByTestId('label-hint-zoom-image')).toBeVisible();
    await dialog(page).getByTestId('label-hint-zoom-close').click();
    // 列印媒體：說明區塊不顯示、標籤貼紙仍在
    await page.emulateMedia({ media: 'print' });
    await expect(wrapA.getByTestId('label-hint')).toBeHidden();
    await expect(wrapA.getByTestId('label-card')).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
    await expect(wrapA.getByTestId('label-hint')).toBeVisible();
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('F3 店長貼標待辦：手機看到自己門市設備型號的說明與圖、點圖放大；沒填的沒有區塊；他店店長看不到別店說明', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  // API 層：A 店店長的待辦只含 VW001 的設備，label_hint 只有自己設備的型號說明；B 店店長只看到 ZT01 的
  const apiA = await apiForUser(users.rq_store_a as any);
  const resA = await apiA.get('/api/workspace/general-affairs/onboarding/tasks?statuses=NEEDS_LABEL_PHOTO&pageSize=100&q=HNT-設備');
  expect(resA.status(), await resA.text()).toBe(200);
  const bodyA = await resA.json();
  const textA = JSON.stringify(bodyA);
  const byName = (rows: any[], n: string) => rows.find((r) => String(r.name).includes(n));
  expect(byName(bodyA.data, 'HNT-設備A')?.label_hint?.note).toBe(NOTE_A);
  expect(byName(bodyA.data, 'HNT-設備A')?.label_hint?.image?.url).toBeTruthy();
  expect(byName(bodyA.data, 'HNT-設備P')?.label_hint ?? null).toBeNull();
  expect(byName(bodyA.data, 'HNT-設備B')).toBeUndefined();
  expect(textA).not.toContain(NOTE_B);
  await apiA.dispose();
  const apiB = await apiForUser(users.rq_store_b as any);
  const resB = await apiB.get('/api/workspace/general-affairs/onboarding/tasks?statuses=NEEDS_LABEL_PHOTO&pageSize=100&q=HNT-設備');
  const bodyB = await resB.json();
  expect(byName(bodyB.data, 'HNT-設備B')?.label_hint?.note).toBe(NOTE_B);
  expect(JSON.stringify(bodyB)).not.toContain(NOTE_A);
  expect(byName(bodyB.data, 'HNT-設備A')).toBeUndefined();
  await apiB.dispose();
  // 畫面
  const { ctx, page, errors } = await pageForUser(browser, states.rq_store_a, testInfo);
  try {
    await openGaCenter(page);
    await nav(page, '貼標待辦');
    await expect(visibleHeading(page, '貼標待辦')).toBeVisible();
    await searchBox(page).fill('HNT-設備');
    const cardA = page.locator('li[data-testid="onb-card"]:visible', { hasText: 'HNT-設備A' });
    await expect(cardA).toHaveCount(1);
    await expect(cardA).toContainText('第 2 步：拍貼標位置照片');
    await expect(cardA.getByTestId('label-hint-note')).toHaveText(NOTE_A);
    await expect(cardA.getByTestId('label-hint-image')).toBeVisible();
    // 說明在「第 2 步」標題下方（先看說明再拍照）
    const stepBox = (await cardA.locator('.step').boundingBox())!;
    const hintBox = (await cardA.getByTestId('label-hint').boundingBox())!;
    expect(hintBox.y).toBeGreaterThan(stepBox.y);
    // 手機 390 寬：沒有橫向捲動、縮圖與卡片不超出視窗、放大按鈕夠大
    expect(await noPageOverflow(page)).toBe(true);
    const cardBox = (await cardA.boundingBox())!;
    expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    expect((await cardA.getByTestId('label-hint-zoom').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await cardA.getByTestId('label-hint-zoom').click();
    const zoomImg = dialog(page).getByTestId('label-hint-zoom-image');
    await expect(zoomImg).toBeVisible();
    expect((await zoomImg.boundingBox())!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await dialog(page).getByTestId('label-hint-zoom-close').click();
    // 沒填說明與圖的型號：卡片沒有說明區塊
    const cardP = page.locator('li[data-testid="onb-card"]:visible', { hasText: 'HNT-設備P' });
    await expect(cardP).toHaveCount(1);
    await expect(cardP.getByTestId('label-hint')).toHaveCount(0);
    // 他店設備（ZT01）不在這位店長的待辦
    await expect(page.locator('li[data-testid="onb-card"]:visible', { hasText: 'HNT-設備B' })).toHaveCount(0);
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
});
