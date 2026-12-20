import { createRequire } from 'node:module';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { apiAs } from '../support/auth';
import { openNativePage, workPanel } from '../support/w05-fixtures';
import { ehLatest } from '../support/eh2-fixtures';
import {
  EH, adminDb, cleanupEhcUsers, ehHealth, ehMaster, ehMovement, ehRoster, ehStores, ehc, guardRealMonth, purgeEh, purgeRealMonth, setupEhcUsers, watch403, non403, unexpected403, type EhStores, type EhcUser,
} from '../support/eh-fixtures';

// 員工主檔健檢多角色劇本（docs/vue-workspace/parity-plan/employee-health-spec.md）。桌機 1440 與手機 390 各跑一次。
// 月份：全程用 DEV 沒有任何名單資料的真實過去月份 2026-05（開始前檢查，不空就中止；測後整月清除），名單只放測試門市 ZT01／ZT02。
// 角色接力：總部人資（有健檢權限）走完篩選、不再提醒、取消標記、去處理、批次更新、匯出 → 無權限的員工管理者與店長看不到分頁、API 403
// → 只有全門市初始化權限的人看不到健檢提示 → 管理員在初始化彈窗看到健檢筆數並一鍵開啟。
// 資料：測試員編 FKF5####、ZHBAD###；臨時帳號與角色帶 ehc-test- ／ ehc_test_ 前綴，測後清除。

const nodeRequire = createRequire(__filename);
const RM = EH.realMonth;
// 補丁 166：H／I／N 只有「最新已初始化月份」能更新；列表與不再提醒仍用 RM（過去月份），更新劇本用 LM。
let LM = '';
// 截圖（選用）：設定 JOURNEY_SHOT_DIR 時，以 1920x1080 輸出關鍵畫面；沒設定就完全不動作。
const SHOTS = process.env.JOURNEY_SHOT_DIR || '';
async function big(page: Page) {
  if (SHOTS) await page.setViewportSize({ width: 1920, height: 1080 });
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}
// 員工管理頁會多呼叫名單預覽（補丁 162，需 employees.roster_preview）；總部人資測試角色沒勾，會有一筆 403，與健檢無關。
const benign = non403;
const c = { q1: ehc(1), a1: ehc(2), h1: ehc(3), h2: ehc(4), i1: ehc(5), n1: ehc(6), d1: ehc(7), zok: ehc(8), hqx: ehc(9) };

test.describe.configure({ mode: 'serial' });
test.describe('EH01 員工主檔健檢劇本', () => {
  let st: EhStores;
  let users: Record<string, EhcUser> = {};
  let teardownUsers: () => Promise<string[]> = async () => [];
  let hq: APIRequestContext;
  let noperm: APIRequestContext;
  let sm: APIRequestContext;
  let admin: APIRequestContext;
  let guarded = false;
  let ids: Record<string, string> = {};
  const storeIds = () => [st.ZT01.id, st.ZT02.id, st.ZT03.id, st.ZT04.id, st.ZT05.id, st.HQ.id];

  async function seed() {
    await purgeEh(storeIds());
    await guardRealMonth(RM, storeIds());
    const z1 = st.ZT01.id, z2 = st.ZT02.id;
    ids = {};
    ids.q1 = await ehMaster(c.q1, '寅Q一', z1, { start_date: null });
    await ehRoster(z1, RM, c.q1, '寅Q一', { start_date: null });
    await ehRoster(z1, RM, c.a1, '甲A一');
    ids.h1 = await ehMaster(c.h1, '庚H一', z1);
    await ehRoster(z1, RM, c.h1, '庚H一', { position: '組長', status: 'confirmed' });
    ids.h2 = await ehMaster(c.h2, '庚H二', z1);
    await ehRoster(z1, RM, c.h2, '庚H二', { position: '組長' });
    ids.i1 = await ehMaster(c.i1, '辛I一', z1);
    await ehRoster(z1, RM, c.i1, '辛I一', { type: 'part_time', status: 'confirmed' });
    ids.n1 = await ehMaster(c.n1, '壬N一', z1);
    await ehRoster(z1, RM, c.n1, '壬N一', { pharmacist: true, status: 'confirmed' });
    // 最新月份的名單（更新劇本用）：兼職職稱、兼職、藥師
    await ehRoster(z1, LM, c.h1, '庚H一', { position: '兼職助理', status: 'confirmed' });
    await ehRoster(z1, LM, c.h2, '庚H二', { position: '兼職助理' });
    await ehRoster(z1, LM, c.i1, '辛I一', { type: 'part_time', status: 'confirmed' });
    await ehRoster(z1, LM, c.n1, '壬N一', { pharmacist: true, status: 'confirmed' });
    ids.d1 = await ehMaster(c.d1, '丁D一', z2, { start_date: '2020-01-01' });
    ids.zok = await ehMaster(c.zok, '正常Z', z2, { start_date: '2020-01-01' });
    await ehRoster(z2, RM, c.zok, '正常Z');
    // 總部人員（掛 0000、沒到職日）：健檢不該出現
    ids.hqx = await ehMaster(c.hqx, '總部X', st.HQ.id, { start_date: null });
  }
  const row = (page: Page, code: string, item?: string) =>
    workPanel(page).locator(`[data-testid=employee-health] tbody tr[data-code="${code}"]${item ? `[data-item="${item}"]` : ''}`);
  async function openHealth(page: Page, month = RM) {
    await openNativePage(page, '員工管理');
    const tab = workPanel(page).getByTestId('view-tab-health');
    await expect(tab).toBeVisible({ timeout: 30_000 });
    await tab.click();
    const panel = workPanel(page).getByTestId('employee-health');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('health-month')).toBeEnabled({ timeout: 30_000 });
    await panel.getByTestId('health-month').selectOption(month);
    await expect(panel.getByTestId('health-count-A')).toHaveText('1', { timeout: 30_000 });
    return panel;
  }
  async function waitIdle(page: Page) {
    await expect(workPanel(page).locator('[data-testid=employee-health] >> text=載入健檢資料')).toHaveCount(0, { timeout: 30_000 });
  }

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    st = await ehStores();
    LM = (await ehLatest()).month;
    await cleanupEhcUsers();
    const made = await setupEhcUsers(['hq', 'noperm', 'sm', 'initonly'], st.ZT01.id);
    users = made.users;
    teardownUsers = made.teardown;
    [hq, noperm, sm, admin] = [await apiForUser(users.hq as any), await apiForUser(users.noperm as any), await apiForUser(users.sm as any), await apiAs('admin')];
    await guardRealMonth(RM, storeIds());
    guarded = true;
  });
  test.afterAll(async () => {
    await purgeEh(st ? storeIds() : []).catch(() => undefined);
    if (guarded) await purgeRealMonth(RM).catch((err) => console.error('整月清除失敗', err));
    const left = await teardownUsers();
    for (const a of [hq, noperm, sm, admin]) await a?.dispose();
    expect(left, '清除臨時帳號與角色').toEqual([]);
  });
  test.beforeEach(async () => {
    await seed();
  });

  test('1. API 權限：未登入 401；店長與無健檢權限者 403（GET 與每個 POST 動作）；總部人資與管理員 200', async () => {
    const anon = await (await import('@playwright/test')).request.newContext({ baseURL: (await import('../support/auth')).TEST_ORIGIN });
    expect((await anon.get('/api/workspace/employee-health?summary=1')).status()).toBe(401);
    await anon.dispose();
    for (const who of [sm, noperm]) {
      expect((await who.get('/api/workspace/employee-health?summary=1')).status()).toBe(403);
      expect((await who.get(`/api/workspace/employee-health?month=${RM}`)).status()).toBe(403);
      for (const body of [
        { action: 'ack', month: RM, item: 'Q', employee_code: c.q1, store_id: st.ZT01.id, reason: '試' },
        { action: 'unack', item: 'Q', employee_code: c.q1, store_id: st.ZT01.id },
        { action: 'fix', month: RM, items: [{ item: 'H', employee_code: c.h1, master_id: ids.h1, roster_id: ids.h1, old: '專員', new: '組長' }] },
      ]) expect((await who.post('/api/workspace/employee-health', { data: body })).status(), JSON.stringify(body.action)).toBe(403);
    }
    // 沒有被擋下的寫入：沒有任何標記或更新紀錄
    const acks = await adminDb().from('employee_health_acks').select('id').like('employee_code', 'FKF5%');
    expect(acks.data).toEqual([]);
    for (const who of [hq, admin]) {
      const res = await who.get('/api/workspace/employee-health?summary=1');
      expect(res.status()).toBe(200);
      const body = await res.json();
      expect(Object.keys(body.counts)).toHaveLength(17);
      expect(body).not.toHaveProperty('items');
      expect(typeof body.total_open).toBe('number');
    }
    const full = await (await hq.get(`/api/workspace/employee-health?month=${RM}`)).json();
    expect(full.month).toBe(RM);
    expect(full.items.some((x: any) => x.employee_code === c.hqx), '總部人員不出現').toBe(false);
    expect(full.items.find((x: any) => x.item === 'Q' && x.employee_code === c.q1)).toBeTruthy();
    expect((await hq.get('/api/workspace/employee-health?month=2026-13')).status()).toBe(400);
  });

  test('2. API：不再提醒必填原因、指紋由伺服器比對、取消標記；批次更新只收 H／I／N 且值變了要跳過', async () => {
    const post = async (body: Record<string, unknown>) => {
      const r = await hq.post('/api/workspace/employee-health', { data: body });
      return { status: r.status(), body: (await r.json().catch(() => ({}))) as any };
    };
    const key = { item: 'Q', employee_code: c.q1, store_id: st.ZT01.id };
    expect((await post({ action: 'ack', month: RM, ...key, reason: '   ' })).status, '原因空白').toBe(400);
    expect((await post({ action: 'ack', month: RM, ...key })).status, '沒有原因').toBe(400);
    expect((await post({ action: 'ack', month: RM, ...key, reason: 'x'.repeat(501) })).status, '原因太長').toBe(400);
    expect((await post({ action: 'ack', month: RM, item: 'Z', employee_code: c.q1, store_id: st.ZT01.id, reason: '試' })).status, '項目不存在').toBe(400);
    expect((await post({ action: 'ack', month: RM, item: 'Q', employee_code: 'FKF59999', store_id: st.ZT01.id, reason: '試' })).status, '不在健檢結果裡').toBe(409);
    expect((await post({ action: 'ack', month: RM, ...key, reason: '總部確認' })).status).toBe(200);
    let r = (await ehHealth(RM)).items.find((x) => x.item === 'Q' && x.employee_code === c.q1)!;
    expect(r).toMatchObject({ acked: true });
    expect(r.ack?.reason).toBe('總部確認');
    expect(r.ack?.created_by).toBe(users.hq.id);
    expect((await post({ action: 'ack', month: RM, ...key, reason: '改寫原因' })).status, '重複標記視為更新').toBe(200);
    expect((await ehHealth(RM)).items.find((x) => x.item === 'Q' && x.employee_code === c.q1)!.ack?.reason).toBe('改寫原因');
    expect((await post({ action: 'unack', ...key })).status).toBe(200);
    r = (await ehHealth(RM)).items.find((x) => x.item === 'Q' && x.employee_code === c.q1)!;
    expect(r).toMatchObject({ acked: false, ack: null });
    // 批次更新
    const base = { employee_code: c.h1, master_id: ids.h1, roster_id: (await ehHealth(LM)).items.find((x) => x.item === 'H' && x.employee_code === c.h1)!.data.roster_id, old: '專員', new: '兼職助理' };
    const notLatest = await post({ action: 'fix', month: RM, items: [{ ...base, item: 'H' }] });
    expect(notLatest.body.result.results[0].reason, '非最新月份不可更新').toBe('not_latest_month');
    expect((await post({ action: 'fix', month: RM, items: [{ ...base, item: 'Q' }] })).status).toBe(400);
    expect((await post({ action: 'fix', month: RM, items: [] })).status).toBe(400);
    expect((await post({ action: 'fix', month: RM, items: [{ ...base, item: 'H', master_id: 'x' }] })).status).toBe(400);
    await adminDb().from('store_employees').update({ position: '店員', current_position: '店員' }).eq('id', ids.h1);
    const skipped = await post({ action: 'fix', month: LM, items: [{ ...base, item: 'H' }] });
    expect(skipped.status).toBe(200);
    expect(skipped.body.result).toMatchObject({ updated: 0, skipped: 1 });
    expect(skipped.body.result.results[0].reason).toBe('master_changed');
    await adminDb().from('store_employees').update({ position: '專員', current_position: '專員' }).eq('id', ids.h1);
    const done = await post({ action: 'fix', month: LM, items: [{ ...base, item: 'H' }] });
    expect(done.body.result).toMatchObject({ updated: 1, skipped: 0 });
  });

  test('3. 總部人資（畫面）：卡片與門市／項目篩選、月份、不再提醒（含 ESC）、取消標記、顯示已標記、內容變了恢復提醒', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    const f403 = watch403(page);
    try {
      await big(page);
      const panel = await openHealth(page);
      await waitIdle(page);
      await shot(page, 'a-health-tab-first-screen');
      // 17 張卡片；筆數：名單相關的項目只有測試資料，所以是確定的數字
      await expect(panel.locator('.health-card')).toHaveCount(17);
      // 版面不可橫向溢位（手機 390 也要成立；表格自己在容器內捲動）
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      const count = async (item: string) => Number(await panel.getByTestId(`health-count-${item}`).innerText());
      expect([await count('A'), await count('D'), await count('I'), await count('N')]).toEqual([1, 1, 1, 1]);
      // H：測試的 2 筆＋DEV 真實資料可能有的（例如主檔寫代理店長又推算不出職位的人），所以只比下限；ZT01 篩選後才是確定的數字
      expect(await count('H')).toBeGreaterThanOrEqual(2);
      expect(await count('Q')).toBeGreaterThanOrEqual(1);
      // 門市篩選：ZT01 只有 6 筆（A、Q、H×2、I、N）；ZT02 只有 D
      await panel.getByTestId('health-store').selectOption('ZT01');
      await expect(panel.locator('tbody tr[data-code]')).toHaveCount(6);
      await panel.getByTestId('health-store').selectOption('ZT02');
      await expect(panel.locator('tbody tr[data-code]')).toHaveCount(1);
      await expect(row(page, c.d1, 'D')).toBeVisible();
      await panel.getByTestId('health-store').selectOption('ZT01');
      // 點卡片篩選：H 只剩兩筆；再點一次取消；項目下拉同步篩選
      await panel.getByTestId('health-card-H').click();
      await expect(panel.getByTestId('health-card-H')).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.locator('tbody tr[data-code]')).toHaveCount(2);
      await shot(page, 'b-filtered-by-H');
      await panel.getByTestId('health-card-H').click();
      await expect(panel.locator('tbody tr[data-code]')).toHaveCount(6);
      await panel.getByTestId('health-item').selectOption('N');
      await expect(panel.locator('tbody tr[data-code]')).toHaveCount(1);
      await expect(row(page, c.n1, 'N')).toBeVisible();
      await panel.getByTestId('health-item').selectOption('');
      // 總部人員不出現
      await panel.getByTestId('health-store').selectOption('');
      await expect(row(page, c.hqx)).toHaveCount(0);
      await panel.getByTestId('health-store').selectOption('ZT01');
      // 不再提醒：原因必填；ESC 關閉彈窗不留下標記
      const q1 = row(page, c.q1, 'Q');
      await q1.getByTestId('health-ack').click();
      const dlg = page.getByRole('dialog', { name: '不再提醒' });
      await expect(dlg).toBeVisible();
      await dlg.getByTestId('health-ack-submit').click();
      await expect(dlg.getByRole('alert')).toContainText('請填寫不再提醒的原因');
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);
      expect((await adminDb().from('employee_health_acks').select('id').eq('employee_code', c.q1)).data).toEqual([]);
      await q1.getByTestId('health-ack').click();
      await dlg.getByTestId('health-ack-reason').fill('到職日待人資補，先不提醒');
      await shot(page, 'c-ack-dialog');
      await dlg.getByTestId('health-ack-submit').click();
      await expect(dlg).toHaveCount(0);
      await expect(panel.getByTestId('health-message')).toContainText('已標記');
      await expect(row(page, c.q1, 'Q'), '已標記預設隱藏').toHaveCount(0);
      const stored = await adminDb().from('employee_health_acks').select('*').eq('employee_code', c.q1);
      expect(stored.data).toHaveLength(1);
      expect(stored.data![0]).toMatchObject({ item: 'Q', reason: '到職日待人資補，先不提醒', created_by: users.hq.id, store_id: st.ZT01.id });
      // 顯示已標記開關
      await panel.getByTestId('health-show-acked').check();
      await expect(q1).toBeVisible();
      await expect(q1).toContainText('已標記');
      await expect(q1).toContainText('到職日待人資補，先不提醒');
      await expect(q1.getByTestId('health-ack')).toHaveCount(0);
      // 取消標記
      await q1.getByTestId('health-unack').click();
      await expect(q1).not.toContainText('已標記');
      await expect(q1.getByTestId('health-ack')).toBeVisible();
      expect((await adminDb().from('employee_health_acks').select('id').eq('employee_code', c.q1)).data).toEqual([]);
      await panel.getByTestId('health-show-acked').uncheck();
      // 再標記一次，之後主檔內容改變 → 重新整理後恢復提醒並標示
      await q1.getByTestId('health-ack').click();
      await dlg.getByTestId('health-ack-reason').fill('再標記');
      await dlg.getByTestId('health-ack-submit').click();
      await expect(row(page, c.q1, 'Q')).toHaveCount(0);
      // 補丁 166：Q 的指紋是「主檔到職日＋異動推算的到職日」，改名不算；補一筆到職異動讓推算值改變
      await ehMovement(c.q1, '寅Q一', st.ZT01.id, 'onboarding', '2026-02-02');
      await panel.getByRole('button', { name: '重新整理' }).click();
      await expect(row(page, c.q1, 'Q')).toBeVisible({ timeout: 30_000 });
      await expect(row(page, c.q1, 'Q')).toContainText('內容已變更，恢復提醒');
      // 切換月份：有名單的其他月份（DEV 資料）不影響測試資料；回到預設月份不含測試資料
      await panel.getByTestId('health-month').selectOption({ index: 0 });
      await waitIdle(page);
      expect(benign(errors), 'console 錯誤').toEqual([]);
      expect(unexpected403(f403), '只有名單預覽 API 可以 403').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('4. 總部人資（畫面）：去處理（新增員工帶入資料、員工編輯）、批次更新（確認彈窗、ESC、結果）、值變了會跳過、匯出 Excel', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    const f403 = watch403(page);
    try {
      await big(page);
      const panel = await openHealth(page);
      await panel.getByTestId('health-store').selectOption('ZT01');
      // 去處理：A（名單有員編沒主檔）→ 新增員工，帶入員編、姓名並說明名單資料
      await row(page, c.a1, 'A').getByTestId('health-handle').click();
      await expect(page.getByRole('heading', { name: '新增員工', exact: true })).toBeVisible();
      await expect(page.getByTestId('employee-create-hint')).toContainText('名單資料');
      await expect(page.getByLabel('員編')).toHaveValue(c.a1);
      await expect(page.getByLabel('姓名')).toHaveValue('甲A一');
      // 回到員工管理分頁
      await openNativePage(page, '員工管理');
      const panel2 = workPanel(page).getByTestId('employee-health');
      if (!(await panel2.isVisible())) await workPanel(page).getByTestId('view-tab-health').click();
      await expect(panel2.getByTestId('health-month')).toBeEnabled({ timeout: 30_000 });
      await panel2.getByTestId('health-month').selectOption(RM);
      await expect(panel2.getByTestId('health-count-A')).toHaveText('1', { timeout: 30_000 });
      await panel2.getByTestId('health-store').selectOption('ZT01');
      // 去處理：Q（到職日空白）→ 開員工編輯，ESC 關閉
      await row(page, c.q1, 'Q').getByTestId('health-handle').click();
      const editDlg = page.locator('dialog[open]').first();
      await expect(editDlg).toBeVisible({ timeout: 30_000 });
      await expect(editDlg).toContainText(c.q1);
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      // 批次更新只能在最新月份：先切到最新月份（RM 是過去月份，H／I／N 只供查看）
      await expect(row(page, c.h1, 'H').getByTestId('health-check')).toHaveCount(0);
      await panel2.getByTestId('health-month').selectOption(LM);
      await expect(row(page, c.h1, 'H').getByTestId('health-check')).toBeVisible({ timeout: 30_000 });
      // 只有名單已確認的列有勾選框（h2 沒有）
      await expect(row(page, c.h2, 'H').getByTestId('health-check')).toHaveCount(0);
      await expect(row(page, c.h2, 'H')).toContainText('名單未確認');
      await expect(panel2.getByTestId('health-fix')).toBeDisabled();
      for (const [code, item] of [[c.h1, 'H'], [c.i1, 'I'], [c.n1, 'N']] as const) await row(page, code, item).getByTestId('health-check').check();
      await expect(panel2.getByTestId('health-fix')).toContainText('（3）');
      await panel2.getByTestId('health-fix').click();
      const confirm = page.getByRole('dialog', { name: '依名單更新主檔' });
      await expect(confirm).toBeVisible();
      await expect(confirm.getByTestId('health-fix-list').locator('li')).toHaveCount(3);
      await expect(confirm).toContainText('職位：專員 → 兼職助理');
      await expect(confirm).toContainText('正兼職：正職 → 兼職');
      await expect(confirm).toContainText('藥師身分：非藥師 → 藥師');
      await shot(page, 'd-fix-confirm-dialog');
      await page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      expect((await adminDb().from('employee_health_fix_log').select('id').in('employee_code', [c.h1, c.i1, c.n1])).data, 'ESC 不會更新').toEqual([]);
      // 確認前 i1 的主檔被別人改過 → 跳過、不覆蓋
      await adminDb().from('store_employees').update({ employment_type: 'part_time' }).eq('id', ids.i1);
      await panel2.getByTestId('health-fix').click();
      await confirm.getByTestId('health-fix-confirm').click();
      const result = page.getByRole('dialog', { name: '更新結果' });
      await expect(result).toBeVisible({ timeout: 30_000 });
      await expect(result.getByTestId('health-fix-summary')).toContainText('已更新 2 筆，跳過 1 筆');
      await expect(result).toContainText(c.i1);
      await page.keyboard.press('Escape');
      await expect(result).toHaveCount(0);
      expect((await adminDb().from('store_employees').select('position,current_position').eq('id', ids.h1).single()).data).toMatchObject({ position: '兼職助理', current_position: '兼職助理' });
      expect((await adminDb().from('store_employees').select('is_pharmacist').eq('id', ids.n1).single()).data).toMatchObject({ is_pharmacist: true });
      expect((await adminDb().from('employee_health_fix_log').select('id').in('employee_code', [c.h1, c.n1])).data).toHaveLength(3);
      // 更新後列表自動重讀：h1、n1 不再出現，h2 仍在
      await expect(row(page, c.h1, 'H')).toHaveCount(0);
      await expect(row(page, c.n1, 'N')).toHaveCount(0);
      await expect(row(page, c.h2, 'H')).toBeVisible();
      // 匯出 Excel：目前篩選（ZT01）的列
      const [dl] = await Promise.all([page.waitForEvent('download'), panel2.getByTestId('health-export').click()]);
      expect(dl.suggestedFilename()).toContain(`員工主檔健檢_${LM}`);
      const XLSX = nodeRequire('xlsx') as typeof import('xlsx');
      const wb = XLSX.readFile((await dl.path())!);
      const sheet = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
      expect(sheet[0]).toEqual(['項目', '員編', '姓名', '門市', '說明', '依據', '狀態', '不再提醒原因']);
      const codes = sheet.slice(1).map((r) => r[1]);
      expect(codes).toContain(c.q1);
      expect(codes).toContain(c.h2);
      expect(codes).not.toContain(c.d1);
      expect(codes).not.toContain(c.hqx);
      expect(benign(errors), 'console 錯誤').toEqual([]);
      expect(unexpected403(f403), '只有名單預覽 API 可以 403').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('5. 沒有健檢權限的員工管理者、店長：看不到「主檔健檢」分頁；員工名冊照常使用', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const { ctx, page } = await pageForUser(browser, await noperm.storageState(), testInfo);
    try {
      const summary = page.waitForResponse((r) => r.url().includes('employee-health?summary=1'), { timeout: 30_000 });
      await openNativePage(page, '員工管理');
      expect((await summary).status()).toBe(403);
      await expect(workPanel(page).getByRole('button', { name: '重新整理' })).toBeEnabled({ timeout: 30_000 });
      await expect(workPanel(page).getByLabel('搜尋員工')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('view-tab-health')).toHaveCount(0);
      await expect(page.getByTestId('employee-health')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
    // 店長：員工管理頁本來就進不去（選單沒有），健檢 API 也是 403（見測試 1）
    const smPage = await pageForUser(browser, await sm.storageState(), testInfo);
    try {
      await smPage.page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
      await smPage.page.waitForSelector('.menu-toggle');
      await smPage.page.click('.menu-toggle');
      await expect(smPage.page.locator('.workspace-menu button.catalog-item[title="員工管理"]')).toHaveCount(0);
      await expect(smPage.page.getByTestId('view-tab-health')).toHaveCount(0);
    } finally {
      await smPage.ctx.close();
    }
  });

  test('6. 全門市初始化彈窗：有健檢權限者看到「員工主檔健檢還有 N 項」並可開啟；沒有健檢權限者不顯示', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const openInit = async (page: Page) => {
      await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
      await page.waitForSelector('.menu-toggle');
      await page.click('.menu-toggle');
      await page.locator('.workspace-menu button.catalog-item[title="每月人員狀態"]').click();
      await expect(page.getByRole('heading', { name: '每月人員狀態', exact: true })).toBeVisible();
      await page.waitForFunction(() => !document.querySelector('[role=status]'), undefined, { timeout: 30_000 });
      const summary = page.waitForResponse((r) => r.url().includes('employee-health?summary=1'), { timeout: 30_000 });
      await page.getByTestId('open-init-all').click();
      await expect(page.getByTestId('monthly-init-all')).toBeVisible();
      return (await summary).status();
    };
    // 只有初始化權限：不顯示
    const only = await pageForUser(browser, await (await apiForUser(users.initonly as any)).storageState(), testInfo);
    try {
      expect(await openInit(only.page)).toBe(403);
      await expect(only.page.getByTestId('init-all-health')).toHaveCount(0);
      await expect(only.page.getByTestId('init-all-open-health')).toHaveCount(0);
      await only.page.keyboard.press('Escape');
    } finally {
      await only.ctx.close();
    }
    // 管理員（兩種權限都有）：顯示筆數，按鈕開啟員工管理的主檔健檢
    const adm = await pageForUser(browser, await admin.storageState(), testInfo);
    try {
      await big(adm.page);
      await openInit(adm.page);
      const note = adm.page.getByTestId('init-all-health');
      await expect(note).toBeVisible({ timeout: 30_000 });
      const total = (await (await admin.get('/api/workspace/employee-health?summary=1')).json()).total_open as number;
      await expect(adm.page.getByTestId('init-all-health-count')).toHaveText(String(total));
      await expect(note).toContainText('員工主檔健檢還有');
      await shot(adm.page, 'e-init-all-modal-health-note');
      await adm.page.getByTestId('init-all-open-health').click();
      await expect(adm.page.getByTestId('init-all-health')).toHaveCount(0);
      await expect(adm.page.getByRole('heading', { name: '員工管理', exact: true })).toBeVisible();
      await expect(workPanel(adm.page).getByTestId('employee-health')).toBeVisible({ timeout: 30_000 });
      await expect(workPanel(adm.page).getByTestId('health-total')).toContainText('項待處理', { timeout: 30_000 });
      expect(adm.errors, 'console 錯誤').toEqual([]);
    } finally {
      await adm.ctx.close();
    }
  });
});
