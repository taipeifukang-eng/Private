import { expect, type Page, test } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedCategory, seedEquipment, stores } from '../support/m7m8-fixtures';
import { setupPoUsers, type PoUser } from '../support/m7m8-po-fixtures';
import { gaNavTo, noPageOverflow, openGaCenter, openGaSide, pageForUser, shell, visibleHeading } from '../support/g01-ui';
import { dialog } from '../support/g12-ui';
import { makePng } from '../support/png';

// ga-s2 F4 設備報廢單角色接力劇本（桌機 1440 與手機 390 各跑一次）：
//  主線：總務開報廢單送出 → 主管（只有報廢確認權限）在「待我確認」確認 → 設備清冊看到報廢、QR 掃描回已作廢 → 店長手機在貼標待辦「待處理報廢」卡片拍照回報（沒附照片先被擋）→ 結案，總務詳情看到完整時間軸。
//  支線：駁回（須原因）→ 總務看到駁回橫幅、修改再送；總務撤回；自己提出的單不能自己確認（畫面白話說明、沒有確認按鈕）；總務代為回報（單上標示）；
//        設備資料頁沒有報廢選項、刪除對話框沒有「改為報廢」；他店店長看不到這張單；手機 390 沒有橫向捲動、主要按鈕夠大。
// 測試資料只用 VW001／ZT01 門市，帶 [自動測試]M7M8 標記，結束清除自己建的資料。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const png = () => makePng({ width: 160, height: 100, inkPixels: 30 });
const photoFile = (n: string) => ({ name: `m7m8t-${n}.png`, mimeType: 'image/png', buffer: png() });
let users: Record<string, PoUser> = {};
let teardown: () => Promise<string[]> = async () => [];
const states: Record<string, any> = {};
let sid: Record<string, string> = {};
let cat: any;
const E = '/api/workspace/general-affairs/equipment-scraps';
const tag = `${Date.now().toString(36)}`;
const S: Record<string, any> = {};

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(['scrap_ga', 'scrap_appr', 'scrap_both', 'rq_store_a', 'rq_store_b']);
  users = made.users;
  teardown = made.teardown;
  for (const k of Object.keys(users)) {
    const c = await apiForUser(users[k] as any);
    states[k] = await c.storageState();
    await c.dispose();
  }
  const st = await stores();
  sid = { VW001: st.VW001.id, ZT01: st.ZT01.id };
  cat = await seedCategory('equipment', 'SCJ');
  for (const k of ['main', 'reject', 'cancel', 'self', 'proxy', 'other', 'form']) S[k] = await seedEquipment('VW001', cat.id, `SCJ${tag}-${k}`);
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardown(), '清除測試帳號').toEqual([]);
});

async function nav(page: Page, label: string) {
  await openGaSide(page);
  await shell(page).locator('aside').getByRole('button', { name: label, exact: true }).locator('visible=true').first().click();
}
const rows = (page: Page, text: string) => page.locator('[data-testid="scrap-row"]:visible, [data-testid="scrap-card"]:visible', { hasText: text });
const dbOrderFor = async (equipmentId: string) => (await adminDb().from('ga_equipment_scrap_orders').select('*').eq('equipment_id', equipmentId).order('created_at', { ascending: false }).limit(1).single()).data as any;
async function openScrapPage(page: Page) {
  await openGaCenter(page);
  await nav(page, '設備報廢');
  await expect(visibleHeading(page, '設備報廢')).toBeVisible();
}
async function openRow(page: Page, text: string) {
  const r = rows(page, text);
  await expect(r).toHaveCount(1);
  await r.getByRole('button', { name: /查看|確認報廢|回報已處理/ }).first().click();
  await expect(dialog(page).getByTestId('scrap-detail')).toBeVisible();
}
async function apiMake(who: string, eqId: string, submit = true) {
  const c = await apiForUser(users[who] as any);
  const r = await c.post(E, { data: { equipment_id: eqId, reason: '機身老舊無法維修', disposal_method: 'DISCARD' } });
  expect(r.status(), await r.text()).toBe(201);
  const o = (await r.json()).data;
  if (submit) {
    const a = await c.post(`${E}/${o.id}/actions`, { data: { action: 'submit', expected_updated_at: o.updated_at } });
    expect(a.status(), await a.text()).toBe(200);
  }
  await c.dispose();
  return o as { id: string; scrap_no: string; updated_at: string };
}

test('主線：總務開單送出 → 主管確認 → 設備報廢、QR 作廢 → 店長手機拍照回報 → 結案，總務詳情有完整時間軸', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const eq = S.main;
  // 1. 總務開單
  const ga = await pageForUser(browser, states.scrap_ga, testInfo);
  try {
    await openScrapPage(ga.page);
    await ga.page.getByTestId('scrap-create').click();
    const dlg = dialog(ga.page);
    // 沒填原因與處置方式：前端白話提示
    await dlg.getByTestId('scrap-equipment-search').fill(`SCJ${tag}-main`);
    const opt = dlg.getByTestId('scrap-equipment-option').filter({ hasText: `SCJ${tag}-main` });
    await expect(opt).toHaveCount(1);
    await opt.getByRole('button').click();
    await expect(dlg.getByTestId('scrap-equipment-picked')).toContainText(`SCJ${tag}-main`);
    await dlg.getByTestId('scrap-submit').click();
    await expect(dlg.getByTestId('scrap-form-error')).toContainText('請填寫報廢原因');
    await dlg.getByTestId('scrap-reason').fill('主機板故障，維修報價高於重購，已無使用價值');
    await dlg.getByTestId('scrap-submit').click();
    await expect(dlg.getByTestId('scrap-form-error')).toContainText('請選擇處置方式');
    await dlg.getByTestId('scrap-method').selectOption('RECYCLE');
    await dlg.getByTestId('scrap-photos').getByTestId('upload-input').setInputFiles(photoFile('propose'));
    await dlg.getByTestId('scrap-submit').click();
    await expect(ga.page.getByTestId('scrap-notice')).toContainText('已送出報廢單');
    await expect(rows(ga.page, `SCJ${tag}-main`)).toHaveCount(1);
    expect(await noPageOverflow(ga.page)).toBe(true);
    expect(real(ga.errors)).toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  const o = await dbOrderFor(eq.id);
  expect(o.status).toBe('PENDING_APPROVAL');
  expect(o.disposal_method).toBe('RECYCLE');
  expect((await adminDb().from('ga_equipment_scrap_photos').select('id').eq('order_id', o.id).eq('step', 'PROPOSE')).data).toHaveLength(1);
  S.mainOrder = o;

  // 2. 主管（只有報廢確認權限）在「待我確認」確認；沒有建立按鈕
  const boss = await pageForUser(browser, states.scrap_appr, testInfo);
  try {
    await openScrapPage(boss.page);
    await expect(boss.page.getByTestId('scrap-create')).toHaveCount(0);
    await expect(boss.page.getByTestId('scrap-tab-pending')).toHaveAttribute('aria-selected', 'true');
    await expect(boss.page.getByTestId('scrap-pending-count')).toBeVisible();
    await openRow(boss.page, `SCJ${tag}-main`);
    const dlg = dialog(boss.page);
    await expect(dlg.getByTestId('scrap-act-approve')).toBeVisible();
    await expect(dlg.getByTestId('scrap-act-cancel')).toHaveCount(0); // 主管不能撤回
    await expect(dlg.getByTestId('scrap-act-dispose')).toHaveCount(0);
    await dlg.getByTestId('scrap-act-approve').click();
    await expect(dlg).toContainText('設備會立刻變成「報廢」');
    await dlg.getByTestId('scrap-act-confirm').click();
    await expect(dlg.getByTestId('scrap-status')).toContainText('待門市處理');
    await expect(dlg).toContainText('設備已報廢、QR 已作廢');
    expect(real(boss.errors)).toEqual([]);
  } finally {
    await boss.ctx.close();
  }
  const afterApprove = await adminDb().from('ga_equipment').select('status,qr_token_revoked_at,qr_token,deleted_at').eq('id', eq.id).single();
  expect(afterApprove.data?.status).toBe('SCRAPPED');
  expect(afterApprove.data?.qr_token_revoked_at).toBeTruthy();
  expect(afterApprove.data?.deleted_at).toBeNull();

  // 3. 設備清冊看到已報廢；QR 掃描回「已作廢」
  const ga2 = await pageForUser(browser, states.scrap_ga, testInfo);
  try {
    await openGaCenter(ga2.page);
    await gaNavTo(ga2.page, '設備清冊', '設備管理');
    await ga2.page.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first().fill(`SCJ${tag}-main`);
    const r = ga2.page.locator('tr:visible, li.asset-card:visible', { hasText: `SCJ${tag}-main` });
    await expect(r).toHaveCount(1);
    await expect(r).toContainText('報廢');
    const api = await apiForUser(users.scrap_ga as any);
    const scan = await api.get(`/api/workspace/general-affairs/assets/scan/${afterApprove.data!.qr_token}`);
    expect(scan.status()).toBe(404);
    expect(JSON.stringify(await scan.json())).toContain('REVOKED');
    await api.dispose();
  } finally {
    await ga2.ctx.close();
  }

  // 4. 店長（VW001）在貼標待辦的「待處理報廢」卡片拍照回報
  const sm = await pageForUser(browser, states.rq_store_a, testInfo);
  try {
    await openGaCenter(sm.page);
    await nav(sm.page, '貼標待辦');
    await expect(visibleHeading(sm.page, '貼標待辦')).toBeVisible();
    const list = sm.page.getByTestId('scrap-todo-list');
    await expect(list).toBeVisible();
    const card = list.getByTestId('scrap-todo-card').filter({ hasText: `SCJ${tag}-main` });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('回收');
    await expect(card).toContainText('主機板故障');
    // 手機：卡片不超出視窗、按鈕夠大
    expect(await noPageOverflow(sm.page)).toBe(true);
    const box = (await card.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(sm.page.viewportSize()!.width + 1);
    expect((await card.getByTestId('scrap-todo-submit').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // 沒附照片先被擋
    await card.getByTestId('scrap-todo-submit').click();
    await expect(card.getByTestId('scrap-todo-error')).toContainText('請至少上傳 1 張處理照片');
    expect((await dbOrderFor(eq.id)).status).toBe('WAITING_DISPOSAL');
    await card.getByTestId('scrap-todo-photo').getByTestId('upload-input').setInputFiles(photoFile('dispose'));
    await card.getByTestId('scrap-todo-note').fill('已交給回收商載走');
    await card.getByTestId('scrap-todo-submit').click();
    await expect(sm.page.locator('.notice:visible', { hasText: '已結案' }).first()).toBeVisible();
    await expect(sm.page.getByTestId('scrap-todo-card').filter({ hasText: `SCJ${tag}-main` })).toHaveCount(0);
    expect(real(sm.errors)).toEqual([]);
  } finally {
    await sm.ctx.close();
  }
  const closed = await dbOrderFor(eq.id);
  expect(closed.status).toBe('CLOSED');
  expect(closed.disposed_by_proxy).toBe(false);
  expect(closed.disposed_note).toBe('已交給回收商載走');

  // 5. 總務看到完整時間軸與處理照片
  const ga3 = await pageForUser(browser, states.scrap_ga, testInfo);
  try {
    await openScrapPage(ga3.page);
    await ga3.page.getByTestId('scrap-tab-closed').click();
    await openRow(ga3.page, `SCJ${tag}-main`);
    const dlg = dialog(ga3.page);
    await expect(dlg.getByTestId('scrap-status')).toContainText('已結案');
    await expect(dlg.getByTestId('scrap-event')).toHaveCount(6); // 建立、新增照片、送出、確認、回報、結案
    await expect(dlg.getByTestId('scrap-events')).toContainText('主管確認報廢');
    await expect(dlg.getByTestId('scrap-events')).toContainText('回報已處理');
    await expect(dlg.getByTestId('scrap-disposal-photos').locator('img')).toHaveCount(1);
    expect(await noPageOverflow(ga3.page)).toBe(true);
    expect(real(ga3.errors)).toEqual([]);
  } finally {
    await ga3.ctx.close();
  }
});

test('支線：主管駁回須填原因 → 總務看到駁回橫幅、修改再送 → 另一位主管確認前總務也可撤回', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const o = await apiMake('scrap_ga', S.reject.id);
  const boss = await pageForUser(browser, states.scrap_appr, testInfo);
  try {
    await openScrapPage(boss.page);
    await boss.page.getByTestId('scrap-search').fill(`SCJ${tag}-reject`);
    await openRow(boss.page, `SCJ${tag}-reject`);
    const dlg = dialog(boss.page);
    await dlg.getByTestId('scrap-act-reject').click();
    await dlg.getByTestId('scrap-act-confirm').click();
    await expect(dlg.getByTestId('scrap-error')).toContainText('駁回必須填寫原因');
    await dlg.getByTestId('scrap-note').fill('請補上購買年份與故障照片');
    await dlg.getByTestId('scrap-act-confirm').click();
    await expect(dlg.getByTestId('scrap-status')).toContainText('草稿');
    expect(real(boss.errors)).toEqual([]);
  } finally {
    await boss.ctx.close();
  }
  expect((await dbOrderFor(S.reject.id)).status).toBe('DRAFT');
  const ga = await pageForUser(browser, states.scrap_ga, testInfo);
  try {
    await openScrapPage(ga.page);
    await ga.page.getByTestId('scrap-search').fill(`SCJ${tag}-reject`);
    await openRow(ga.page, `SCJ${tag}-reject`);
    let dlg = dialog(ga.page);
    await expect(dlg.getByTestId('scrap-reject-banner')).toContainText('請補上購買年份與故障照片');
    await expect(dlg.getByTestId('scrap-act-approve')).toHaveCount(0);
    await dlg.getByTestId('scrap-act-edit').click();
    dlg = dialog(ga.page);
    await dlg.getByTestId('scrap-reason').fill('買於 2019 年，主機板故障（已補照片）');
    await dlg.getByTestId('scrap-photos').getByTestId('upload-input').setInputFiles(photoFile('fix'));
    await dlg.getByTestId('scrap-submit').click();
    await expect(ga.page.getByTestId('scrap-notice')).toContainText('已送出報廢單');
    expect(real(ga.errors)).toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  const again = await dbOrderFor(S.reject.id);
  expect(again.status).toBe('PENDING_APPROVAL');
  expect(again.reason).toContain('已補照片');
  expect(again.id).toBe(o.id);
  // 撤回：總務在待確認時撤回（須原因）
  const ga2 = await pageForUser(browser, states.scrap_ga, testInfo);
  try {
    await openScrapPage(ga2.page);
    await ga2.page.getByTestId('scrap-search').fill(`SCJ${tag}-reject`);
    await openRow(ga2.page, `SCJ${tag}-reject`);
    const dlg = dialog(ga2.page);
    await dlg.getByTestId('scrap-act-cancel').click();
    await dlg.getByTestId('scrap-act-confirm').click();
    await expect(dlg.getByTestId('scrap-error')).toContainText('撤回已送出的單必須填寫原因');
    await dlg.getByTestId('scrap-note').fill('改為維修，不報廢了');
    await dlg.getByTestId('scrap-act-confirm').click();
    await expect(dlg.getByTestId('scrap-status')).toContainText('已撤回');
  } finally {
    await ga2.ctx.close();
  }
  expect((await dbOrderFor(S.reject.id)).status).toBe('CANCELED');
  expect((await adminDb().from('ga_equipment').select('status').eq('id', S.reject.id).single()).data?.status).toBe('ACTIVE');
});

test('支線：自己提出的單不能自己確認（沒有確認按鈕、白話說明）；其他主管可以；他店店長看不到這張單', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  await apiMake('scrap_both', S.self.id);
  const me = await pageForUser(browser, states.scrap_both, testInfo);
  try {
    await openScrapPage(me.page);
    await me.page.getByTestId('scrap-search').fill(`SCJ${tag}-self`);
    await openRow(me.page, `SCJ${tag}-self`);
    const dlg = dialog(me.page);
    await expect(dlg.getByTestId('scrap-problem')).toContainText('不能自己確認');
    await expect(dlg.getByTestId('scrap-act-approve')).toHaveCount(0);
    await expect(dlg.getByTestId('scrap-act-reject')).toHaveCount(0);
    await expect(dlg.getByTestId('scrap-act-cancel')).toBeVisible(); // 自己仍可撤回
    expect(real(me.errors)).toEqual([]);
  } finally {
    await me.ctx.close();
  }
  expect((await adminDb().from('ga_equipment').select('status').eq('id', S.self.id).single()).data?.status).toBe('ACTIVE');
  // 他店店長（ZT01 名單）：這張單是 VW001 的設備，看不到；貼標待辦也沒有報廢卡片
  const other = await apiForUser(users.rq_store_b as any);
  const o = await dbOrderFor(S.self.id);
  expect((await other.get(`${E}/${o.id}`)).status()).toBe(404);
  await other.dispose();
  const smB = await pageForUser(browser, states.rq_store_b, testInfo);
  try {
    await openGaCenter(smB.page);
    await nav(smB.page, '貼標待辦');
    await expect(visibleHeading(smB.page, '貼標待辦')).toBeVisible();
    await expect(smB.page.getByTestId('scrap-todo-card').filter({ hasText: `SCJ${tag}` })).toHaveCount(0);
  } finally {
    await smB.ctx.close();
  }
  // 另一位主管確認、再由總務代為回報（沒有店長在場）：單上標示「總務代為回報」
  const boss = await apiForUser(users.scrap_appr as any);
  const ok = await boss.post(`${E}/${o.id}/actions`, { data: { action: 'approve', expected_updated_at: o.updated_at } });
  expect(ok.status(), await ok.text()).toBe(200);
  await boss.dispose();
  const ga = await pageForUser(browser, states.scrap_ga, testInfo);
  try {
    await openScrapPage(ga.page);
    await ga.page.getByTestId('scrap-tab-todo').click();
    await ga.page.getByTestId('scrap-search').fill(`SCJ${tag}-self`);
    await openRow(ga.page, `SCJ${tag}-self`);
    const dlg = dialog(ga.page);
    await dlg.getByTestId('scrap-act-dispose').click();
    await dlg.getByTestId('scrap-act-confirm').click();
    await expect(dlg.getByTestId('scrap-error')).toContainText('請至少上傳 1 張處理照片');
    await dlg.getByTestId('scrap-dispose-photo').getByTestId('upload-input').setInputFiles(photoFile('proxy'));
    await dlg.getByTestId('scrap-act-confirm').click();
    await expect(dlg.getByTestId('scrap-status')).toContainText('已結案');
    await expect(dlg.getByTestId('scrap-proxy-tag')).toContainText('總務代為回報');
    expect(real(ga.errors)).toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  expect((await dbOrderFor(S.self.id)).disposed_by_proxy).toBe(true);
});

test('支線：設備資料頁沒有報廢選項、刪除對話框沒有「改為報廢」，只指向設備報廢頁；設備詳情有報廢單連結', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  // 先讓 form 設備有一張撤回的報廢單，確認詳情的連結
  const o = await apiMake('scrap_ga', S.form.id, false);
  const ga = await pageForUser(browser, states.scrap_ga, testInfo);
  try {
    await openGaCenter(ga.page);
    await gaNavTo(ga.page, '設備清冊', '設備管理');
    await ga.page.getByRole('searchbox', { name: /^搜尋$/ }).locator('visible=true').first().fill(`SCJ${tag}-form`);
    const r = ga.page.locator('tr:visible, li.asset-card:visible', { hasText: `SCJ${tag}-form` });
    await expect(r).toHaveCount(1);
    await r.getByRole('button', { name: /查看/ }).click();
    let dlg = dialog(ga.page);
    await expect(dlg.getByTestId('equip-scrap-link')).toContainText(o.scrap_no);
    await dlg.getByRole('button', { name: '編輯' }).click();
    const status = dialog(ga.page).locator('select[aria-label="狀態"]');
    await expect(status).toBeVisible();
    await expect(status.locator('option[value="SCRAPPED"]')).toHaveCount(0);
    await expect(dialog(ga.page).getByTestId('status-scrap-hint')).toContainText('設備報廢');
    await dialog(ga.page).getByRole('button', { name: '取消' }).click();
    await dialog(ga.page).getByRole('button', { name: '刪除', exact: true }).click();
    await expect(dialog(ga.page).getByRole('button', { name: '改為報廢' })).toHaveCount(0);
    await dialog(ga.page).getByRole('button', { name: /取消|關閉/ }).first().click();
    expect(real(ga.errors)).toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  // 撤回，不留進行中的單
  const c = await apiForUser(users.scrap_ga as any);
  const cur = (await (await c.get(`${E}/${o.id}`)).json()).data;
  expect((await c.post(`${E}/${o.id}/actions`, { data: { action: 'cancel', expected_updated_at: cur.updated_at } })).status()).toBe(200);
  await c.dispose();
});
