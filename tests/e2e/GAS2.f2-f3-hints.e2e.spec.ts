import { expect, type Page, test } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, cleanupM7M8, seedEquipment, seedPartWithCategory } from '../support/m7m8-fixtures';
import { setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { gaNavToIn, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell, visibleHeading } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { makePng } from '../support/png';

// 總務整併第二批：貼標位置說明＋範例圖改放在「品號」（型號範本已退場，F2 轉採購提醒隨範本一起退場，改由採購入庫建卡取代）。桌機 1440 與手機 390 各跑一次。
//  總務在料件（品號）編輯畫面輸入說明（200 字限制）、上傳／替換／移除範例圖；標籤列印頁畫面顯示說明與圖、列印媒體不顯示；沒填就沒有區塊；
//  店長手機（390）在貼標待辦卡看到說明與圖、點圖放大；他店店長看不到別店設備品號的說明（回應也沒有）；沒有商品主檔管理權限的人不能寫（API 403）。
// 測試資料只用 VW001／ZT01 門市，帶 [自動測試]M7M8 標記，結束清除自己建的資料（含範例圖紀錄與實體檔）。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const png = () => makePng({ width: 160, height: 100, inkPixels: 30 });
let users: Record<string, PoUser> = {};
let teardown: () => Promise<string[]> = async () => [];
const states: Record<string, any> = {};
const S = { partA: null as any, partB: null as any, partPlain: null as any, eqA: null as any, eqB: null as any, eqPlain: null as any };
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
  // 三個品號（A 有說明、B 有說明且只給 ZT01 設備用、一個什麼都沒填），各一張設備卡在「待貼標位置照片」
  S.partA = await seedPartWithCategory('PRNT', 'HNT-A', { label_position_note: NOTE_A });
  S.partB = await seedPartWithCategory('PRNT', 'HNT-B', { label_position_note: NOTE_B });
  S.partPlain = await seedPartWithCategory('PRNT', 'HNT-P');
  const onb = { onboarding_status: 'NEEDS_LABEL_PHOTO', onboarding_requires_primary_photo: false, onboarding_requires_label_photo: true };
  S.eqA = await seedEquipment('VW001', { partId: S.partA.id }, 'HNT-設備A', onb);
  S.eqB = await seedEquipment('ZT01', { partId: S.partB.id }, 'HNT-設備B', onb);
  S.eqPlain = await seedEquipment('VW001', { partId: S.partPlain.id }, 'HNT-設備P', onb);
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
const partNote = (id: string) => adminDb().from('ga_parts').select('label_position_note').eq('id', id).single();
const activeImages = async (id: string) => (((await adminDb().from('ga_part_label_images').select('id,file_name').eq('part_id', id).is('deleted_at', null)).data) || []) as any[];

test('F3 品號編輯：輸入說明（200 字限制）、上傳／替換／移除範例圖；沒有商品主檔管理權限的人不能寫', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const { ctx, page, errors } = await pageForUser(browser, states.tpl_ga, testInfo);
  const openEdit = async () => {
    await searchBox(page).fill(S.partPlain.name);
    await page.locator('tr:visible, li:visible', { hasText: S.partPlain.name }).first().getByRole('button', { name: '編輯' }).click();
    return dialog(page);
  };
  try {
    await openGaCenter(page);
    await gaNavToIn(page, '料件管理', '料件列表');
    const form = await openEdit();
    await expect(form.getByTestId('part-label-box')).toBeVisible();
    await expect(form.getByTestId('part-label-note')).toHaveValue('');
    // 200 字：可以儲存；說明跟著品號表單一起存（沒有獨立的說明儲存鈕）
    await form.getByTestId('part-label-note').fill('字'.repeat(200));
    const reloaded1 = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('/general-affairs/parts?')); // 儲存後列表會重新載入：等它回來再開下一次編輯，才不會拿到舊版本而被擋（409）
    await form.getByRole('button', { name: '儲存', exact: true }).click();
    await reloaded1;
    await expect.poll(async () => (((await partNote(S.partPlain.id)).data as any).label_position_note || '').length).toBe(200);
    // 改成正常說明
    const form2 = await openEdit();
    await form2.getByTestId('part-label-note').fill(NOTE_A);
    const reloaded2 = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('/general-affairs/parts?')); // 儲存後列表會重新載入：等它回來再開下一次編輯，才不會拿到舊版本而被擋（409）
    await form2.getByRole('button', { name: '儲存', exact: true }).click();
    await reloaded2;
    await expect.poll(async () => ((await partNote(S.partPlain.id)).data as any).label_position_note).toBe(NOTE_A);
    expect(await noPageOverflow(page)).toBe(true);
    // 上傳範例圖（上傳即生效）
    const form3 = await openEdit();
    await form3.getByTestId('part-label-image-input').setInputFiles({ name: 'm7m8t-hint1.png', mimeType: 'image/png', buffer: png() });
    await expect(form3.getByTestId('part-label-image')).toBeVisible();
    expect(await activeImages(S.partPlain.id)).toHaveLength(1);
    // 替換：舊的標記刪除、仍只有一張有效
    await form3.getByTestId('part-label-image-input').setInputFiles({ name: 'm7m8t-hint2.png', mimeType: 'image/png', buffer: png() });
    await expect.poll(async () => {
      const rows = ((await adminDb().from('ga_part_label_images').select('file_name,deleted_at').eq('part_id', S.partPlain.id)).data || []) as any[];
      return JSON.stringify({ total: rows.length, active: rows.filter((r) => !r.deleted_at).map((r) => r.file_name) });
    }).toBe(JSON.stringify({ total: 2, active: ['m7m8t-hint2.png'] }));
    // 移除範例圖
    await form3.getByTestId('part-label-image-clear').click();
    await expect(form3.getByTestId('part-label-image')).toHaveCount(0);
    expect(await activeImages(S.partPlain.id)).toHaveLength(0);
    // 清除說明：存空白 → 欄位變 null
    await form3.getByTestId('part-label-note').fill('   ');
    const reloaded3 = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('/general-affairs/parts?')); // 儲存後列表會重新載入：等它回來再開下一次編輯，才不會拿到舊版本而被擋（409）
    await form3.getByRole('button', { name: '儲存', exact: true }).click();
    await reloaded3;
    await expect.poll(async () => ((await partNote(S.partPlain.id)).data as any).label_position_note).toBeNull();
    expect(real(errors)).toEqual([]);
  } finally {
    await ctx.close();
  }
  // API 層：沒有商品主檔管理權限的人不能寫說明與範例圖
  const roApi = await apiForUser(users.tpl_view as any);
  const put = await roApi.put(`/api/workspace/general-affairs/parts/${S.partA.id}/label-hint`, { data: { note: '偷改' } });
  expect(put.status()).toBe(403);
  const del = await roApi.delete(`/api/workspace/general-affairs/parts/${S.partA.id}/label-image`);
  expect(del.status()).toBe(403);
  await roApi.dispose();
  expect((await partNote(S.partA.id)).data).toMatchObject({ label_position_note: NOTE_A });
  // 說明超過 200 字：API 擋下
  const gaApi = await apiForUser(users.tpl_ga as any);
  const long = await gaApi.put(`/api/workspace/general-affairs/parts/${S.partA.id}/label-hint`, { data: { note: '字'.repeat(201) } });
  expect(long.status()).toBe(400);
  await gaApi.dispose();
});

test('F3 標籤列印頁：畫面顯示說明與圖、列印媒體不顯示；沒填的品號沒有區塊', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  // 給品號 A 一張範例圖（用 API 上傳，省畫面時間）
  const api = await apiForUser(users.tpl_ga as any);
  const up = await api.post(`/api/workspace/general-affairs/parts/${S.partA.id}/label-image`, { multipart: { file: { name: 'm7m8t-labelA.png', mimeType: 'image/png', buffer: png() } } });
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
    // 沒填的品號：沒有區塊；標籤貼紙本身不含說明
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

test('F3 店長貼標待辦：手機看到自己門市設備品號的說明與圖、點圖放大；沒填的沒有區塊；他店店長看不到別店說明', async ({ browser }, testInfo) => {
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
    // 沒填說明與圖的品號：卡片沒有說明區塊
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
