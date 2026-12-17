import { createRequire } from 'node:module';
import { expect, request as pwRequest, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { TEST_ORIGIN, apiAs } from '../support/auth';
import { openNativePage, workPanel } from '../support/w05-fixtures';
import { submitMovements } from '../support/w06-fixtures';
import {
  addMonth, adminDb, adminUserId, cleanupRpcUsers, rpCode, rpGuard, rpHistory, rpLeftovers, rpMaster, rpPurge, rpRoster, rpStores, rpSummary, setupRpcUsers,
  rpHqCode, rpHqGuard, rpHqLeftovers, rpHqMaster, rpHqPurge, rpHqStore, rpOrgUnit,
  type RpcUser, type ZtStores,
} from '../support/rp-fixtures';
import { ROSTER_PREVIEW_BATCH_SIZE, statusLabel } from '../../lib/workspace/roster-preview';

// 員工管理「名單預覽」多角色接力劇本（docs/vue-workspace/parity-plan/roster-preview-spec.md）。只跑桌機 1440（截圖時改 1920x1080）。
// 月份：由 DEV 真實資料推出（各在職非 0000 門市最新名單月份的眾數 L；可預覽 L+1、L+2），不寫死。只寫入「測試門市 ZT01／ZT02 × L」，
// L+1、L+2 只有最後的「一致性」一步會真的初始化 ZT01 的 L+1；開始前確認這些組合是空的（不空就中止），測後全部清除。
// 角色接力：總務（異動登錄）→ 總部人資（看預覽、差異、匯出、連鎖）→ 有健檢權限的人資（記號）→ 無權限者與店長（403）→ 真的初始化比對。
// 總部預覽：臨時總部人員 FKF64###（主檔 staff_type=hq、掛 0000）＋臨時組織單位 RP64-A／RP64-B，測後全部清除。
// 資料：測試員編 FKF63###；臨時帳號與角色帶 rpc-test- ／ rpc_test_ 前綴。

const nodeRequire = createRequire(__filename);
const SHOTS = process.env.JOURNEY_SHOT_DIR || '';
const c = { keep: rpCode(1), res: rpCode(2), leave: rpCode(3), promo: rpCode(4), newhire: rpCode(5), xfer: rpCode(6), same: rpCode(7) };
const names: Record<string, string> = { keep: '劇本留任', res: '劇本離職', leave: '劇本留停', promo: '劇本升職', newhire: '劇本新進', xfer: '劇本調入', same: '劇本沒變' };
const consoleErrors: string[] = [];
const IGNORED = /employee-health\?summary=1|status of 403|403 \(Forbidden\)/;

async function big(page: Page) {
  if (SHOTS) await page.setViewportSize({ width: 1920, height: 1080 });
}
async function shot(page: Page, name: string, fullPage = false) {
  if (!SHOTS) return;
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

test.describe.configure({ mode: 'serial' });
test.describe('RP01 員工管理名單預覽劇本', () => {
  test.skip(({ isMobile }) => isMobile, '桌機劇本（截圖 1920x1080），手機不重複');
  let st: ZtStores;
  let users: Record<string, RpcUser> = {};
  let teardownUsers: () => Promise<string[]> = async () => [];
  let hq: APIRequestContext, hqh: APIRequestContext, hqnm: APIRequestContext, noperm: APIRequestContext, sm: APIRequestContext, mgr: APIRequestContext, admin: APIRequestContext;
  let L = '', M1 = '', M2 = '';
  let guarded = false;
  let uiCodes: string[] = [];
  const months = () => [L, M1, M2];
  const storeIds = () => [st.ZT01.id, st.ZT02.id];
  let movementActor = '';
  let hqGuarded = false;
  const DEPT_A = 'RP64 部門甲', DEPT_B = 'RP64 部門乙';
  const h = { keep: rpHqCode(1), res: rpHqCode(2), xfer: rpHqCode(3), leave: rpHqCode(4), newhire: rpHqCode(5) };
  const hnames: Record<string, string> = { keep: '總部留任', res: '總部離職', xfer: '總部調入', leave: '總部留停', newhire: '總部新進' };

  // ---- 畫面操作
  async function openPreview(page: Page) {
    await openNativePage(page, '員工管理');
    const tab = workPanel(page).getByTestId('view-tab-preview');
    await expect(tab).toBeVisible({ timeout: 30_000 });
    await tab.click();
    const panel = workPanel(page).getByTestId('roster-preview');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('rp-month')).toBeEnabled({ timeout: 30_000 });
    return panel;
  }
  async function run(panel: ReturnType<typeof workPanel>, o: { month: string; scope?: 'store' | 'hq'; store?: string }) {
    await panel.getByTestId('rp-month').selectOption(o.month);
    await panel.getByTestId('rp-scope').selectOption(o.scope || 'store');
    if ((o.scope || 'store') === 'store') await panel.getByTestId('rp-store').selectOption(o.store ?? '');
    await panel.getByTestId('rp-run').click();
    await expect(panel.getByTestId('rp-generated')).toBeVisible({ timeout: 170_000 });
    await expect(panel.getByTestId('rp-error')).toHaveCount(0);
  }
  const detail = (panel: ReturnType<typeof workPanel>, code: string) => panel.locator('[data-testid=rp-detail-row]', { hasText: code });

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    st = await rpStores();
    await cleanupRpcUsers();
    admin = await apiAs('admin');
    // 由 DEV 真實資料推出基準月 L、可預覽 L+1、L+2
    const meta = await (await admin.get('/api/workspace/roster-preview')).json();
    L = meta.base;
    expect(L, 'DEV 沒有基準月').toMatch(/^\d{4}-\d{2}$/);
    M1 = addMonth(L, 1);
    M2 = addMonth(L, 2);
    expect(meta.months.map((m: any) => m.month)).toEqual([M1, M2]);
    expect(meta.months.map((m: any) => m.chain)).toEqual([false, true]);
    // 保證「真實月份 × 測試門市」原本是空的，不是就中止（不覆蓋、不刪除）
    await rpGuard(storeIds(), months());
    guarded = true;
    await rpHqGuard();
    hqGuarded = true;
    const made = await setupRpcUsers(['hq', 'hqh', 'hqnm', 'noperm', 'sm', 'mgr'], st.ZT01.id);
    users = made.users;
    teardownUsers = made.teardown;
    [hq, hqh, hqnm, noperm, sm, mgr] = [await apiForUser(users.hq as any), await apiForUser(users.hqh as any), await apiForUser(users.hqnm as any), await apiForUser(users.noperm as any), await apiForUser(users.sm as any), await apiForUser(users.mgr as any)];

    // ---- 步驟 1：ZT01 的月份 L 有一份已確認的名單；ZT02 放調入者的原門市名單
    const z1 = st.ZT01.id, z2 = st.ZT02.id;
    await rpMaster(c.keep, names.keep, z1, { start_date: null }); // 到職日空白：主檔健檢 Q 項，給健檢記號用
    await rpMaster(c.res, names.res, z1);
    await rpMaster(c.leave, names.leave, z1);
    await rpMaster(c.promo, names.promo, z1);
    await rpMaster(c.same, names.same, z1);
    await rpMaster(c.xfer, names.xfer, z2);
    for (const k of ['keep', 'res', 'leave', 'promo', 'same'] as const) await rpRoster(z1, L, c[k], names[k]);
    await rpRoster(z2, L, c.xfer, names.xfer);
    await rpSummary(z1, L, 5);
    await rpSummary(z2, L, 1);
    // 調入 ZT01：直接寫異動（與 DB 整合測試一致；API 的調店會進待審核，預覽不算待審核）
    await rpHistory(c.xfer, names.xfer, z1, 'store_transfer', `${M1}-15`, { old: st.ZT02.name, new: st.ZT01.name });

    // ---- 步驟 2：總務（異動登錄權限）登錄 L+1 的異動：離職、1 號留停、升職、新進
    const rows = [
      { employee_code: c.res, employee_name: names.res, store_id: z1, movement_type: 'resignation', effective_date: `${M1}-20` },
      { employee_code: c.leave, employee_name: names.leave, store_id: z1, movement_type: 'leave_without_pay', effective_date: `${M1}-01` },
      { employee_code: c.promo, employee_name: names.promo, store_id: z1, movement_type: 'promotion', position: '組長', effective_date: `${M1}-05` },
      { employee_code: c.newhire, employee_name: names.newhire, store_id: z1, movement_type: 'onboarding', birthday: '1995-05-05', onboarding_is_pharmacist: false, effective_date: `${M1}-10` },
    ];
    let r = await submitMovements(mgr, rows);
    movementActor = '總務臨時角色（employee.promotion.batch）';
    if (!r.ok) {
      console.log(`[RP01] 總務臨時角色登錄異動失敗（${r.stage} HTTP ${r.status}）：${JSON.stringify({ errors: (r.body as any).errors, canSubmit: (r.body as any).canSubmit, refs: ((r.body as any).references || []).filter((x: any) => x && (x.errors?.length || x.blocked || x.message)).slice(0, 6) }).slice(0, 1500)}；改用管理員`);
      r = await submitMovements(admin, rows);
      movementActor = '管理員（總務角色失敗後改用）';
    }
    if (!r.ok) throw new Error(`登錄異動失敗（${r.stage} HTTP ${r.status}）：${JSON.stringify(r.body).slice(0, 600)}`);
    // ---- 步驟 3：總部人員（0000）。上月 L、預覽 L+1；DEV 的總部原本沒有任何人與異動
    const hq0 = await rpHqStore();
    const unitA = await rpOrgUnit('RP64-A', DEPT_A);
    const unitB = await rpOrgUnit('RP64-B', DEPT_B);
    await rpHqMaster(h.keep, hnames.keep, hq0.id, { orgUnitId: unitA });
    await rpHqMaster(h.res, hnames.res, hq0.id, { orgUnitId: unitB, active: false }); // 主檔已停用，仍要列出離職
    await rpHqMaster(h.xfer, hnames.xfer, hq0.id, { orgUnitId: unitA }); // 沒有更早的異動（舊資料常見）：月初不在總部
    await rpHqMaster(h.leave, hnames.leave, hq0.id, { orgUnitId: unitB });
    await rpHqMaster(h.newhire, hnames.newhire, hq0.id, { orgUnitId: unitA, start_date: `${M1}-10` });
    await rpHistory(h.res, hnames.res, hq0.id, 'resignation', `${M1}-20`);
    await rpHistory(h.xfer, hnames.xfer, hq0.id, 'store_transfer', `${M1}-12`, { old: st.ZT01.name, new: hq0.name });
    await rpHistory(h.leave, hnames.leave, hq0.id, 'leave_without_pay', `${M1}-01`);
    await rpHistory(h.newhire, hnames.newhire, hq0.id, 'onboarding', `${M1}-10`);
    console.log(`[RP01] 基準月 L=${L}、預覽 ${M1}／${M2}；異動由 ${movementActor} 登錄`);
  });
  test.afterAll(async () => {
    let purgeErr = '';
    if (guarded) await rpPurge(storeIds(), months()).catch((err) => (purgeErr = String(err)));
    if (hqGuarded) await rpHqPurge().catch((err) => (purgeErr += String(err)));
    const left = await teardownUsers();
    for (const a of [hq, hqh, hqnm, noperm, sm, mgr, admin]) await a?.dispose();
    const leftovers = [...(guarded ? await rpLeftovers(storeIds(), months()) : []), ...(hqGuarded ? await rpHqLeftovers() : [])];
    console.log(`[RP01] 清除確認：${leftovers.length ? '殘留 ' + leftovers.join('、') : '全部 0 筆'}；console 錯誤 ${consoleErrors.length} 則`);
    if (SHOTS && consoleErrors.length) (await import('node:fs')).writeFileSync(`${SHOTS}/console-errors.txt`, consoleErrors.join('\n'));
    expect(purgeErr, '清除測試資料').toBe('');
    expect(left, '清除臨時帳號與角色').toEqual([]);
    expect(leftovers, '清除後仍有殘留').toEqual([]);
  });

  test('1. 準備資料確認：異動已進資料庫、可預覽月份是 L+1／L+2、基準月沒被測試資料改變', async () => {
    const h = await adminDb().from('employee_movement_history').select('employee_code,movement_type,movement_date').like('employee_code', 'FKF63%');
    const key = (code: string, type: string) => (h.data || []).find((x: any) => x.employee_code === code && x.movement_type === type);
    expect(key(c.res, 'resignation')).toMatchObject({ movement_date: `${M1}-20` });
    expect(key(c.leave, 'leave_without_pay')).toMatchObject({ movement_date: `${M1}-01` });
    expect(key(c.promo, 'promotion')).toMatchObject({ movement_date: `${M1}-05` });
    expect(key(c.newhire, 'onboarding')).toMatchObject({ movement_date: `${M1}-10` });
    expect(key(c.xfer, 'store_transfer')).toMatchObject({ movement_date: `${M1}-15` });
    const meta = await (await hq.get('/api/workspace/roster-preview')).json();
    expect(meta.base).toBe(L);
    expect(meta.months.map((m: any) => m.month)).toEqual([M1, M2]);
    expect(meta.stores.some((s: any) => s.store_code === 'ZT01')).toBe(true);
    expect(meta.hq_store?.store_code).toBe('0000');
  });

  test('2. 總部人資（畫面）：名單預覽分頁、差異與造成的異動、只看有變化、欄位、匯出、全部門市總表、總部', async ({ browser }, testInfo) => {
    test.setTimeout(420_000);
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      await big(page);
      const panel = await openPreview(page);
      await expect(panel.getByTestId('rp-month').locator('option')).toHaveCount(2);
      await expect(panel.getByTestId('rp-month').locator('option').nth(1)).toContainText('先模擬上一個月再推算');
      await expect(panel.getByTestId('rp-run')).toBeEnabled();
      // 還沒按「產生預覽」不算
      await expect(panel.getByTestId('rp-generated')).toHaveCount(0);
      await run(panel, { month: M1, store: st.ZT01.id });

      // 差異與造成的異動
      const rowText = async (code: string) => (await detail(panel, code).first().innerText()).replace(/\s+/g, ' ');
      await expect(detail(panel, c.keep)).toHaveCount(1);
      expect(await rowText(c.keep)).toContain('沒變化');
      expect(await rowText(c.same)).toContain('沒變化');
      const res = await rowText(c.res);
      expect(res).toContain('狀態變更');
      expect(res).toContain(`離職 ${M1}-20`);
      const leave = detail(panel, c.leave).first();
      await expect(leave).toHaveClass(/removed/); // 1 號留停：不在名單，以移除列出現
      expect(await rowText(c.leave)).toContain('移除');
      expect(await rowText(c.leave)).toContain(`留停 ${M1}-01`);
      expect(await rowText(c.leave)).toContain('（上月）');
      const promo = await rowText(c.promo);
      expect(promo).toContain('職位變更');
      expect(promo).toContain('組長');
      expect(promo).toContain(`升遷 ${M1}-05`);
      const nh = await rowText(c.newhire);
      expect(nh).toContain('新增');
      expect(nh).toContain(`新進 ${M1}-10`);
      const xf = await rowText(c.xfer);
      expect(xf).toContain('新增');
      expect(xf).toContain(`調入本店 ${M1}-15`);
      // 摘要：新增（新進、調入）、移除（留停）、職位變更（升職）
      const sum = (await panel.getByTestId('rp-summary-row').first().innerText()).replace(/\s+/g, ' ');
      expect(sum).toContain('ZT01');
      expect(sum).toMatch(/新增 \d+/);
      const n = (label: string) => Number(new RegExp(`${label} (\\d+)`).exec(sum)?.[1]);
      expect(n('新增')).toBeGreaterThanOrEqual(2);
      expect(n('移除')).toBeGreaterThanOrEqual(1);
      expect(n('狀態變更')).toBeGreaterThanOrEqual(1);
      expect(n('職位變更')).toBeGreaterThanOrEqual(1);
      uiCodes = (await panel.locator('[data-testid=rp-detail-row]:not(.removed) td:first-child').allInnerTexts()).map((t) => t.replace(/健檢|\s/g, ''));
      for (const k of ['keep', 'same', 'res', 'promo', 'newhire', 'xfer'] as const) expect(uiCodes).toContain(c[k]);
      expect(uiCodes).not.toContain(c.leave);

      // 欄位：沒有代理店長、雙職、時數、到職日；沒有初始化按鈕；有前往每月人員狀態
      const heads = (await panel.locator('th').allInnerTexts()).join('|');
      for (const bad of ['代理店長', '雙職', '雙店長', '時數', '到職日', '督導']) expect(heads, `不應有欄位「${bad}」`).not.toContain(bad);
      for (const good of ['員編', '姓名', '職位', '正兼職', '藥師', '本月狀態', '上班天數', '非整月原因', '新人階段', '差異', '造成的異動']) expect(heads).toContain(good);
      await expect(panel.getByRole('button', { name: /初始化/ })).toHaveCount(0);
      await expect(panel.getByTestId('rp-go-monthly')).toBeVisible();
      await expect(panel.getByTestId('rp-can-init')).toContainText('可以去全門市初始化了'); // L+1 已過次月 1 號
      await expect(panel.getByTestId('rp-generated')).toContainText(`${M1}，與 ${L} 比較`);

      // 只看有變化
      const total = await panel.locator('[data-testid=rp-detail-row]').count();
      await panel.getByTestId('rp-only-changes').check();
      await expect(detail(panel, c.keep)).toHaveCount(0);
      await expect(detail(panel, c.same)).toHaveCount(0);
      for (const k of ['res', 'leave', 'promo', 'newhire', 'xfer'] as const) await expect(detail(panel, c[k])).toHaveCount(1);
      expect(await panel.locator('[data-testid=rp-detail-row]').count()).toBeLessThan(total);
      await panel.getByTestId('rp-only-changes').uncheck();
      await expect(detail(panel, c.keep)).toHaveCount(1);

      // 截圖 1：預覽分頁首屏（單店名單）
      await shot(page, '1-preview-first-screen-store');
      // 截圖 4：整頁
      await shot(page, '4-preview-full-page', true);

      // 匯出 Excel：檔名與兩張工作表
      const [dl] = await Promise.all([page.waitForEvent('download'), panel.getByTestId('rp-export').click()]);
      expect(dl.suggestedFilename()).toMatch(new RegExp(`^人員名單預覽_${M1}_門市_\\d{8}-\\d{4}\\.xlsx$`));
      const XLSX = nodeRequire('xlsx') as typeof import('xlsx');
      const wb = XLSX.readFile((await dl.path())!);
      expect(wb.SheetNames).toEqual(['彙總', '明細']);
      const s1 = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['彙總'], { header: 1 });
      expect(s1[0]).toEqual(['門市代號', '門市', '類型', '預覽人數', '新增', '移除', '狀態變更', '職位變更', '提醒數']);
      expect(s1[1][0]).toBe('ZT01');
      const s2 = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['明細'], { header: 1 });
      expect(s2[0]).toEqual(['門市代號', '門市', '員編', '姓名', '職位', '正兼職', '藥師', '本月狀態', '上班天數', '非整月原因', '新人階段', '差異', '造成的異動']);
      const xrow = (code: string) => s2.find((r) => r[2] === code)!;
      expect(xrow(c.leave)[11]).toContain('移除');
      expect(xrow(c.newhire)[12]).toContain('新進');
      expect(xrow(c.xfer)[12]).toContain('調入本店');

      // 全部門市：總表有 ZT01 那列，點開展開名單
      await run(panel, { month: M1, store: '' });
      const rows = panel.getByTestId('rp-summary-row');
      expect(await rows.count()).toBeGreaterThanOrEqual(2);
      const zt01 = rows.filter({ hasText: 'ZT01' }).first();
      await expect(zt01).toBeVisible();
      await expect(panel.locator('th', { hasText: '預覽人數' })).toBeVisible();
      await zt01.click();
      await expect(detail(panel, c.newhire)).toHaveCount(1);
      await expect(detail(panel, c.leave)).toHaveCount(1);
      await shot(page, '2-all-stores-summary');

      // 總部：簡易版，註記「不追溯」
      await run(panel, { month: M1, scope: 'hq' });
      await expect(panel.getByTestId('rp-hq-note')).toContainText('不追溯');
      await expect(panel.getByTestId('rp-hq-note')).toContainText('不計算天數與獎金');
      await expect(panel.locator('th', { hasText: '部門' })).toBeVisible();
      await shot(page, '3-hq-preview');

      // 前往每月人員狀態
      await panel.getByTestId('rp-go-monthly').click();
      await expect(page.getByRole('heading', { name: '每月人員狀態', exact: true })).toBeVisible();
      consoleErrors.push(...errors.filter((e) => !IGNORED.test(e)).map((e) => `[test2] ${e}`));
      expect(errors.filter((e) => !IGNORED.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('3. 總部人資（畫面）：選 L+2（連鎖）也能產生預覽', async ({ browser }, testInfo) => {
    test.setTimeout(420_000);
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      await big(page);
      const panel = await openPreview(page);
      await panel.getByTestId('rp-month').selectOption(M2);
      await panel.getByTestId('rp-store').selectOption(st.ZT01.id);
      await panel.getByTestId('rp-run').click();
      await expect(panel.getByTestId('rp-progress')).toContainText('第一階段：模擬');
      await expect(panel.getByTestId('rp-generated')).toBeVisible({ timeout: 170_000 });
      await expect(panel.getByTestId('rp-error')).toHaveCount(0);
      await expect(panel.getByTestId('rp-generated')).toContainText(`${M2}，與 ${M1} 比較`);
      // L+2 的名單是接在模擬出的 L+1 後面：留任、沒變的人還在；L+1 離職的人在 L+2 被移除；L+1 留停的人不在名單
      await expect(detail(panel, c.keep)).toHaveCount(1);
      await expect(detail(panel, c.same)).toHaveCount(1);
      await expect(detail(panel, c.newhire)).toHaveCount(1);
      await expect(detail(panel, c.res).first()).toHaveClass(/removed/);
      await expect(detail(panel, c.leave)).toHaveCount(0);
      consoleErrors.push(...errors.filter((e) => !IGNORED.test(e)).map((e) => `[test3] ${e}`));
      expect(errors.filter((e) => !IGNORED.test(e)), 'console 錯誤').toEqual([]);
      // 預覽沒有留下任何名單
      const left = await adminDb().from('monthly_staff_status').select('id', { count: 'exact', head: true }).in('store_id', storeIds()).in('year_month', [M1, M2]);
      expect(left.count).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  // 分批與重試：用 page.route 讓指定的一批 API 回 503，確認那幾家標成「失敗」（不是移除），按「重試失敗的門市」後成功。
  async function slowRoute(page: Page, o: { delay?: number; fail?: (body: any, n: number) => boolean }) {
    const calls: any[] = [];
    await page.route('**/api/workspace/roster-preview', async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      const body = req.postDataJSON();
      if (body?.action !== 'run_batch') return route.continue();
      calls.push(body);
      await new Promise((r) => setTimeout(r, o.delay ?? 700));
      if (o.fail?.(body, calls.length)) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '名單預覽暫時無法使用，請稍後重試' }) });
      return route.continue();
    });
    return calls;
  }

  test('3b. 分批（單月、全部門市）：顯示第 n／N 批與門市代碼；某一批 503 時那幾家標「失敗」不是移除；重試後成功並可匯出', async ({ browser }, testInfo) => {
    test.setTimeout(420_000);
    const meta = await (await hq.get('/api/workspace/roster-preview')).json();
    const total = (meta.stores as any[]).length;
    expect(total, 'DEV 門市數要多於一批，才驗得到分批').toBeGreaterThan(ROSTER_PREVIEW_BATCH_SIZE);
    const batches = Math.ceil(total / ROSTER_PREVIEW_BATCH_SIZE);
    const zt04 = (meta.stores as any[]).find((x) => x.store_code === 'ZT04').id as string;
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      await big(page);
      let failZt04 = true; // 只要這一批含 ZT04 就逾時：會自動對半拆批，拆到 ZT04 單獨一批仍失敗才標失敗
      const calls = await slowRoute(page, { delay: SHOTS ? 2500 : 600, fail: (b) => failZt04 && b.stores.includes(zt04) });
      const panel = await openPreview(page);
      await panel.getByTestId('rp-month').selectOption(M1);
      await panel.getByTestId('rp-scope').selectOption('store');
      await panel.getByTestId('rp-store').selectOption('');
      await panel.getByTestId('rp-run').click();
      await expect(panel.getByTestId('rp-progress')).toContainText(`第 1／${batches} 批`);
      await expect(panel.getByTestId('rp-progress')).toContainText(`模擬 ${M1}`);
      await expect(panel.getByTestId('rp-progress')).toContainText(meta.stores[0].store_code); // 目前處理的門市代碼
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/5-batch-progress.png` });
      // 第二批失敗：總表標成失敗，不是移除
      await expect(panel.getByTestId('rp-failed-note')).toBeVisible({ timeout: 120_000 });
      await expect(panel.getByTestId('rp-retry')).toBeVisible();
      await expect(panel.getByTestId('rp-error')).toHaveCount(0);
      const failedRows = panel.locator('[data-testid=rp-summary-row]:has(.tag[data-class=failed])');
      await expect(failedRows).toHaveCount(1); // 只有 ZT04 失敗，同一批的其他門市在拆批後成功
      await expect(failedRows.first()).toContainText('ZT04');
      expect(calls.some((x) => x.stores.length === 1 && x.stores[0] === zt04), '拆到 ZT04 單獨一批').toBe(true);
      expect(calls.some((x) => x.stores.length > 1 && x.stores.length < ROSTER_PREVIEW_BATCH_SIZE), '有自動拆批').toBe(true);
      await expect(failedRows.first()).toContainText('失敗');
      const cells = (await failedRows.first().locator('td').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
      expect(cells.slice(2)).toEqual(['0', '0', '0', '0', '0', '0']); // 預覽人數、新增、移除、狀態變更、職位變更、提醒數都是 0：不是被當成全員移除
      await failedRows.first().click();
      await expect(panel.locator('.rp-notes .notice.error').first()).toContainText('暫時無法使用');
      await expect(panel.locator('[data-testid=rp-summary-row]')).toHaveCount(total);
      await shot(page, '5b-batch-failed');
      // 重試失敗的門市：只送一批（失敗那批）
      const before = calls.length;
      failZt04 = false;
      await panel.getByTestId('rp-retry').click();
      await expect(panel.getByTestId('rp-progress')).toContainText('第 1／1 批');
      await expect(panel.getByTestId('rp-failed-note')).toHaveCount(0, { timeout: 120_000 });
      expect(calls.length - before).toBe(1);
      expect(calls[calls.length - 1].stores).toEqual([zt04]);
      await expect(panel.locator('[data-testid=rp-summary-row]:has(.tag[data-class=failed])')).toHaveCount(0);
      await expect(panel.getByTestId('rp-generated')).toBeVisible();
      // 總表完整：ZT01 展開有名單，只看有變化、匯出照常
      const zt01 = panel.locator('[data-testid=rp-summary-row]', { hasText: 'ZT01' }).first();
      await zt01.click();
      await expect(detail(panel, c.newhire)).toHaveCount(1);
      await panel.getByTestId('rp-only-changes').check();
      await expect(detail(panel, c.same)).toHaveCount(0);
      await expect(detail(panel, c.newhire)).toHaveCount(1);
      await panel.getByTestId('rp-only-changes').uncheck();
      const [dl] = await Promise.all([page.waitForEvent('download'), panel.getByTestId('rp-export').click()]);
      expect(dl.suggestedFilename()).toMatch(new RegExp(`^人員名單預覽_${M1}_門市_\\d{8}-\\d{4}\\.xlsx$`));
      const XLSX = nodeRequire('xlsx') as typeof import('xlsx');
      const wb = XLSX.readFile((await dl.path())!);
      const sheet = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['彙總'], { header: 1 });
      expect(sheet.length - 1).toBe(total);
      await shot(page, '6-batch-done');
      const left = await adminDb().from('monthly_staff_status').select('id', { count: 'exact', head: true }).in('store_id', storeIds()).in('year_month', [M1, M2]);
      expect(left.count).toBe(0);
      consoleErrors.push(...errors.filter((e) => !IGNORED.test(e) && !/status of 503/.test(e)).map((e) => `[test3b] ${e}`));
      expect(errors.filter((e) => !IGNORED.test(e) && !/status of 503/.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('3c. 分批（兩個月模式）：第一階段／第二階段分段顯示；第一階段有批次失敗就停在那裡、要先重試；第二階段失敗的門市標失敗、重試後成功', async ({ browser }, testInfo) => {
    test.setTimeout(420_000);
    const meta = await (await hq.get('/api/workspace/roster-preview')).json();
    const total = (meta.stores as any[]).length;
    const batches = Math.ceil(total / ROSTER_PREVIEW_BATCH_SIZE);
    const zt04 = (meta.stores as any[]).find((x) => x.store_code === 'ZT04').id as string;
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      await big(page);
      let failStage1 = true;
      let failStage2 = true;
      const calls = await slowRoute(page, {
        delay: 500,
        fail: (b) => (b.month === M1 && failStage1 && b.stores.includes(zt04)) || (b.month === M2 && failStage2 && ((failStage2 = false), true)),
      });
      const panel = await openPreview(page);
      await panel.getByTestId('rp-month').selectOption(M2);
      await panel.getByTestId('rp-store').selectOption(st.ZT01.id);
      await panel.getByTestId('rp-run').click();
      await expect(panel.getByTestId('rp-progress')).toContainText(`第一階段：模擬 ${M1}，第 1／${batches} 批`);
      // 第一階段第 1 批就失敗：停在第一階段，第二階段不開始，沒有總表
      await expect(panel.getByTestId('rp-failed-note')).toBeVisible({ timeout: 120_000 });
      await expect(panel.getByTestId('rp-failed-note')).toContainText('第一階段');
      await expect(panel.getByTestId('rp-failed-note')).toContainText('第二階段要等第一階段完整才會開始');
      await expect(panel.getByTestId('rp-summary-row')).toHaveCount(0);
      expect(calls.filter((x) => x.month === M2)).toHaveLength(0);
      expect(calls.filter((x) => x.month === M1).every((x) => x.full_rows === true && typeof x.base === 'string')).toBe(true); // 每批都要完整列（給第二階段當種子）
      expect(calls.filter((x) => x.month === M1).length).toBeGreaterThan(batches); // 有自動拆批
      await expect(panel.getByTestId('rp-failed-note')).toContainText('ZT04');
      // 重試：只補失敗那家，接著進第二階段（第二階段第一次也會失敗一次）
      failStage1 = false;
      await panel.getByTestId('rp-retry').click();
      await expect(panel.getByTestId('rp-progress')).toContainText(`第一階段：模擬 ${M1}，第 1／1 批`);
      await expect(panel.getByTestId('rp-progress')).toContainText(`第二階段：模擬 ${M2}，第 1／1 批`, { timeout: 120_000 });
      await expect(panel.getByTestId('rp-failed-note')).toBeVisible({ timeout: 120_000 });
      await expect(panel.getByTestId('rp-failed-note')).not.toContainText('第一階段');
      await expect(panel.getByTestId('rp-summary-row')).toContainText('失敗');
      expect((await panel.getByTestId('rp-summary-row').innerText()).replace(/\s+/g, ' ')).toContain('預覽 0 人，新增 0、移除 0'); // 失敗不是全員移除
      const stage2 = calls.filter((x) => x.month === M2);
      expect(stage2).toHaveLength(1);
      expect(stage2[0].stores).toEqual([st.ZT01.id]); // 第二階段只做選取的門市
      expect(stage2[0].seed.length).toBeGreaterThan(0);
      // 再重試：第一階段已完整不重做，只重做第二階段那一批
      const n1 = calls.filter((x) => x.month === M1).length;
      await panel.getByTestId('rp-retry').click();
      await expect(panel.getByTestId('rp-generated')).toBeVisible({ timeout: 120_000 });
      await expect(panel.getByTestId('rp-failed-note')).toHaveCount(0);
      expect(calls.filter((x) => x.month === M1).length).toBe(n1);
      expect(calls.filter((x) => x.month === M2)).toHaveLength(2);
      await expect(panel.getByTestId('rp-generated')).toContainText(`${M2}，與 ${M1} 比較`);
      await expect(detail(panel, c.keep)).toHaveCount(1);
      await expect(detail(panel, c.newhire)).toHaveCount(1);
      await expect(detail(panel, c.res).first()).toHaveClass(/removed/);
      await expect(detail(panel, c.leave)).toHaveCount(0);
      const left = await adminDb().from('monthly_staff_status').select('id', { count: 'exact', head: true }).in('store_id', storeIds()).in('year_month', [M1, M2]);
      expect(left.count).toBe(0);
      consoleErrors.push(...errors.filter((e) => !IGNORED.test(e) && !/status of 503/.test(e)).map((e) => `[test3c] ${e}`));
      expect(errors.filter((e) => !IGNORED.test(e) && !/status of 503/.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('4. 健檢記號：有健檢權限的人資在預覽名單上看到記號，點了切到主檔健檢並篩出這個人；沒有健檢權限的人資不標', async ({ browser }, testInfo) => {
    test.setTimeout(420_000);
    const withHealth = await pageForUser(browser, await hqh.storageState(), testInfo);
    try {
      await big(withHealth.page);
      const panel = await openPreview(withHealth.page);
      await run(panel, { month: M1, store: st.ZT01.id });
      const mark = detail(panel, c.keep).getByTestId('rp-health-mark');
      await expect(mark).toBeVisible({ timeout: 30_000 }); // 到職日空白＝健檢 Q 項，未處理
      await expect(detail(panel, c.same).getByTestId('rp-health-mark')).toHaveCount(0);
      await mark.click();
      const health = workPanel(withHealth.page).getByTestId('employee-health');
      await expect(health).toBeVisible({ timeout: 30_000 });
      await expect(health.locator(`tbody tr[data-code="${c.keep}"]`).first()).toBeVisible({ timeout: 30_000 });
      await expect(health.locator(`tbody tr[data-code="${c.same}"]`)).toHaveCount(0);
      expect(withHealth.errors.filter((e) => !IGNORED.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await withHealth.ctx.close();
    }
    const noHealth = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      const panel = await openPreview(noHealth.page);
      await run(panel, { month: M1, store: st.ZT01.id });
      await expect(detail(panel, c.keep)).toHaveCount(1);
      await expect(panel.getByTestId('rp-health-mark')).toHaveCount(0);
    } finally {
      await noHealth.ctx.close();
    }
  });

  test('5. 權限：未登入 401；店長與沒有預覽權限的員工管理者 403（GET 與 POST）、看不到分頁；人資與管理員 200', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const anon = await pwRequest.newContext({ baseURL: TEST_ORIGIN });
    expect((await anon.get('/api/workspace/roster-preview')).status()).toBe(401);
    await anon.dispose();
    const body: any = { action: 'run_batch', month: M1, base: L, stores: [st.ZT01.id] };
    for (const [who, label] of [[sm, '店長'], [noperm, '員工管理者（無預覽權限）'], [mgr, '總務']] as const) {
      expect((await who.get('/api/workspace/roster-preview')).status(), `${label} GET`).toBe(403);
      expect((await who.post('/api/workspace/roster-preview', { data: body })).status(), `${label} POST`).toBe(403);
      expect((await who.post('/api/workspace/roster-preview', { data: { action: 'run', month: M1, scope: 'hq' } })).status(), `${label} POST 總部`).toBe(403);
    }
    for (const who of [hq, hqh, hqnm, admin]) expect((await who.get('/api/workspace/roster-preview')).status()).toBe(200);
    // 參數檢查（有權限者）
    const bad = async (data: unknown) => (await hq.post('/api/workspace/roster-preview', { data })).status();
    expect(await bad({ ...body, action: 'x' })).toBe(400);
    expect(await bad({ action: 'run', month: M1, scope: 'x' })).toBe(400);
    expect(await bad({ action: 'run', month: M1, scope: 'store', store: st.ZT01.id }), '門市預覽一律分批，舊的整批 run 不再接受').toBe(400);
    expect(await bad({ ...body, month: '2026-13' })).toBe(400);
    expect(await bad({ ...body, month: addMonth(M2, 1) }), '不在可預覽範圍').toBe(400);
    expect(await bad({ ...body, stores: ['not-a-uuid'] })).toBe(400);
    expect(await bad({ ...body, stores: [] }), '至少一家').toBe(400);
    expect(await bad({ ...body, stores: undefined })).toBe(400);
    expect(await bad({ ...body, stores: [st.ZT01.id, st.ZT01.id] }), '重複的門市').toBe(400);
    expect(await bad({ ...body, stores: Array.from({ length: 13 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`) }), '超過一批上限').toBe(400);
    expect(await bad({ ...body, stores: ['00000000-0000-4000-8000-000000000001'] }), '不存在的門市').toBe(404);
    expect(await bad({ ...body, seed: [] }), '種子列只能用在兩個月模式的第二個月').toBe(400);
    const okL2 = await hq.post('/api/workspace/roster-preview', { data: { ...body, month: M2, seed: [] } });
    expect(okL2.status(), '第二個月帶空種子可以').toBe(200);
    expect(await bad({ ...body, month: M2 }), '兩個月模式的第二個月一定要帶種子列').toBe(400);
    expect(await bad({ ...body, month: M2, full_rows: true, seed: [] }), '完整列只給第一階段月份').toBe(400);
    expect(await bad({ ...body, base: undefined }), '沒帶基準月').toBe(400);
    expect(await bad({ ...body, base: '2001-01' }), '基準月不合理').toBe(400);
    expect(await bad({ ...body, base: M1 }), '月份不是基準月的下一或下下個月').toBe(400);
    const dupRow = { year_month: M1, store_id: st.ZT01.id, employee_code: 'X' };
    expect(await bad({ ...body, month: M2, seed: [dupRow, { ...dupRow, employee_code: ' x ' }] }), '同店同員編重複').toBe(400);
    expect(await bad({ ...body, month: M2, seed: [{ year_month: M2, store_id: st.ZT01.id, employee_code: 'X' }] }), '種子列月份要是上個月').toBe(400);
    expect(await bad({ ...body, month: M2, seed: [{ year_month: M1, store_id: 'bad', employee_code: 'X' }] })).toBe(400);
    expect(await bad({ ...body, month: M2, seed: 'x' })).toBe(400);
    // 合法的一批：200，回這批的差異與摘要
    const ok = await hq.post('/api/workspace/roster-preview', { data: body });
    expect(ok.status()).toBe(200);
    const okBody = await ok.json();
    expect(Object.keys(okBody.diffs)).toEqual([st.ZT01.id]);
    expect(okBody.summary).toHaveLength(1);
    expect(okBody.full_rows).toBeUndefined();
    const withFull = await (await hq.post('/api/workspace/roster-preview', { data: { ...body, full_rows: true } })).json();
    expect(withFull.full_rows.length).toBeGreaterThan(0);
    // 畫面：沒有預覽權限者看不到「名單預覽」分頁，員工名冊照常
    const np = await pageForUser(browser, await noperm.storageState(), testInfo);
    try {
      const probe = np.page.waitForResponse((r) => r.url().includes('/api/workspace/roster-preview') && r.request().method() === 'GET', { timeout: 30_000 });
      await openNativePage(np.page, '員工管理');
      expect((await probe).status()).toBe(403);
      await expect(workPanel(np.page).getByLabel('搜尋員工')).toBeVisible({ timeout: 30_000 });
      await expect(np.page.getByTestId('view-tab-preview')).toHaveCount(0);
      await expect(np.page.getByTestId('roster-preview')).toHaveCount(0);
    } finally {
      await np.ctx.close();
    }
    // 店長：選單沒有員工管理，也看不到分頁
    const smp = await pageForUser(browser, await sm.storageState(), testInfo);
    try {
      await smp.page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
      await smp.page.waitForSelector('.menu-toggle');
      await smp.page.click('.menu-toggle');
      await expect(smp.page.locator('.workspace-menu button.catalog-item[title="員工管理"]')).toHaveCount(0);
      await expect(smp.page.getByTestId('view-tab-preview')).toHaveCount(0);
    } finally {
      await smp.ctx.close();
    }
  });

  test('6. 一致性：真的初始化 ZT01 的 L+1（p_now 注入次月 1 號）後，實際名單與預覽的人、狀態、職位一致', async () => {
    test.setTimeout(300_000);
    const res = await hq.post('/api/workspace/roster-preview', { data: { action: 'run_batch', month: M1, base: L, stores: [st.ZT01.id] } });
    expect(res.status()).toBe(200);
    const pv = await res.json();
    const previewRows = (pv.diffs[st.ZT01.id] as any[]).filter((r) => !r.removed);
    expect(previewRows.length).toBeGreaterThan(0);
    // 與剛才畫面上看到的人一致
    expect(previewRows.map((r) => r.employee_code).sort()).toEqual(uiCodes.slice().sort());
    // 預覽前資料庫沒有 L+1 名單
    const before = await adminDb().from('monthly_staff_status').select('id', { count: 'exact', head: true }).in('store_id', storeIds()).eq('year_month', M1);
    expect(before.count).toBe(0);

    const now = `${addMonth(M1, 1)}-01T00:00:00+08:00`;
    const init = await adminDb().rpc('workspace_roster_init_month', { p_actor: adminUserId(), p_month: M1, p_store: st.ZT01.id, p_dry_run: false, p_trigger: 'manual', p_now: now });
    expect(init.error, '初始化').toBeNull();
    const real = await adminDb().from('monthly_staff_status').select('employee_code,monthly_status,position,employment_type,is_pharmacist,work_days').eq('store_id', st.ZT01.id).eq('year_month', M1);
    expect(real.error).toBeNull();
    const norm = (list: any[]) => Object.fromEntries(list.map((r) => [r.employee_code, `${r.monthly_status}|${r.position}|${r.employment_type}|${!!r.is_pharmacist}|${r.work_days ?? ''}`]));
    expect(norm(real.data || [])).toEqual(norm(previewRows));
    const codes = (real.data || []).map((r: any) => r.employee_code);
    expect(codes).toContain(c.newhire);
    expect(codes).toContain(c.xfer);
    expect(codes).not.toContain(c.leave); // 1 號留停不列
    expect((real.data || []).find((r: any) => r.employee_code === c.res)).toMatchObject({ monthly_status: 'resigned' });
    expect((real.data || []).find((r: any) => r.employee_code === c.promo)).toMatchObject({ position: '組長' });
  });
  test('7. 每月人員狀態權限：有權限的人資看得到「前往每月人員狀態」與可初始化提示；只有名單預覽權限的人資看不到', async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    // session 的 capabilities.monthly 就是每月人員狀態頁入口（導覽列）用的判斷
    const cap = async (who: APIRequestContext) => (await (await who.get('/api/workspace/session')).json()).capabilities?.monthly;
    expect(await cap(hq)).toBe(true);
    expect(await cap(hqnm)).toBe(false);
    const withM = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      const panel = await openPreview(withM.page);
      await run(panel, { month: M1, scope: 'hq' });
      await expect(panel.getByTestId('rp-go-monthly')).toBeVisible();
      await expect(panel.getByTestId('rp-can-init')).toContainText('可以去全門市初始化了'); // L+1 已過次月 1 號
      expect(withM.errors.filter((e) => !IGNORED.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await withM.ctx.close();
    }
    const noM = await pageForUser(browser, await hqnm.storageState(), testInfo);
    try {
      const panel = await openPreview(noM.page);
      await expect(panel.getByTestId('rp-go-monthly')).toHaveCount(0);
      await expect(panel.getByTestId('rp-can-init')).toHaveCount(0);
      await run(panel, { month: M1, scope: 'hq' }); // 預覽本身照常可用
      await expect(panel.getByTestId('rp-go-monthly')).toHaveCount(0);
      await expect(panel.getByTestId('rp-can-init')).toHaveCount(0);
      const all = await panel.innerText();
      expect(all).not.toContain('可以去全門市初始化了');
      expect(all).not.toContain('不能初始化');
      expect(noM.errors.filter((e) => !IGNORED.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await noM.ctx.close();
    }
  });

  test('8. 總部預覽（有資料）：API 與畫面的名單、狀態、差異、造成的異動、部門篩選、只看有變化、匯出、不追溯註記', async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    // ---- API（scope=hq）
    const res = await hq.post('/api/workspace/roster-preview', { data: { action: 'run', month: M1, scope: 'hq' } });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ scope: 'hq', month: M1, prev_month: L });
    expect(body.departments).toEqual(expect.arrayContaining([DEPT_A, DEPT_B]));
    const mine = (body.rows as any[]).filter((r) => /^FKF64/.test(r.employee_code));
    expect(mine.map((r) => r.employee_code).sort()).toEqual(Object.values(h).sort());
    const by = (k: keyof typeof h) => mine.find((r) => r.employee_code === h[k]);
    expect(by('keep')).toMatchObject({ department: DEPT_A, changes: ['none'], monthly_status: 'full_month', removed: false, event_date: null });
    expect(by('res')).toMatchObject({ department: DEPT_B, changes: ['status'], monthly_status: 'resigned', event_date: `${M1}-20`, cause_text: `離職 ${M1}-20`, removed: false, prev_status: 'full_month' });
    expect(by('xfer')).toMatchObject({ department: DEPT_A, changes: ['added'], monthly_status: 'transferred_in', event_date: `${M1}-12`, cause_text: `調入總部 ${M1}-12` });
    expect(by('leave')).toMatchObject({ department: DEPT_B, changes: ['removed'], removed: true, prev_status: 'full_month', cause_text: `留停 ${M1}-01` });
    expect(by('newhire')).toMatchObject({ department: DEPT_A, changes: ['added'], monthly_status: 'new_hire', event_date: `${M1}-10`, cause_text: `新進 ${M1}-10` });
    // 上月 L：總部人員都還沒變化（調入者與新進者當時不在總部），所以沒有預覽 L 的差異可比；L+2 連鎖不影響
    const { ctx, page, errors } = await pageForUser(browser, await hq.storageState(), testInfo);
    try {
      await big(page);
      const panel = await openPreview(page);
      await run(panel, { month: M1, scope: 'hq' });
      await expect(panel.getByTestId('rp-hq-note')).toContainText('不追溯');
      for (const k of Object.keys(h) as (keyof typeof h)[]) await expect(detail(panel, h[k])).toHaveCount(1);
      const text = async (k: keyof typeof h) => (await detail(panel, h[k]).first().innerText()).replace(/\s+/g, ' ');
      const keep = await text('keep');
      expect(keep).toContain(DEPT_A);
      expect(keep).toContain(statusLabel('full_month'));
      expect(keep).toContain('沒變化');
      const res2 = await text('res');
      expect(res2).toContain(statusLabel('resigned'));
      expect(res2).toContain(`${M1}-20`);
      expect(res2).toContain('狀態變更');
      expect(res2).toContain(`離職 ${M1}-20`);
      const xf = await text('xfer');
      expect(xf).toContain(statusLabel('transferred_in'));
      expect(xf).toContain('新增');
      expect(xf).toContain(`調入總部 ${M1}-12`);
      const nh = await text('newhire');
      expect(nh).toContain(statusLabel('new_hire'));
      expect(nh).toContain('新增');
      expect(nh).toContain(`新進 ${M1}-10`);
      await expect(detail(panel, h.leave).first()).toHaveClass(/removed/);
      const lv = await text('leave');
      expect(lv).toContain('移除');
      expect(lv).toContain('（上月）');
      expect(lv).toContain(`留停 ${M1}-01`);

      // 部門篩選：只留該部門的人
      const dept = panel.getByTestId('rp-dept');
      await dept.selectOption({ label: DEPT_A });
      for (const k of ['keep', 'xfer', 'newhire'] as const) await expect(detail(panel, h[k])).toHaveCount(1);
      for (const k of ['res', 'leave'] as const) await expect(detail(panel, h[k])).toHaveCount(0);
      await dept.selectOption({ label: DEPT_B });
      for (const k of ['res', 'leave'] as const) await expect(detail(panel, h[k])).toHaveCount(1);
      for (const k of ['keep', 'xfer', 'newhire'] as const) await expect(detail(panel, h[k])).toHaveCount(0);
      await dept.selectOption('');
      await expect(detail(panel, h.keep)).toHaveCount(1);

      // 只看有變化：留任的人消失，關掉後回來
      await panel.getByTestId('rp-only-changes').check();
      await expect(detail(panel, h.keep)).toHaveCount(0);
      for (const k of ['res', 'xfer', 'leave', 'newhire'] as const) await expect(detail(panel, h[k])).toHaveCount(1);
      await panel.getByTestId('rp-only-changes').uncheck();
      await expect(detail(panel, h.keep)).toHaveCount(1);

      // 匯出 Excel（全部部門）
      const [dl] = await Promise.all([page.waitForEvent('download'), panel.getByTestId('rp-export').click()]);
      expect(dl.suggestedFilename()).toMatch(new RegExp(`^人員名單預覽_${M1}_總部_\\d{8}-\\d{4}\\.xlsx$`));
      const XLSX = nodeRequire('xlsx') as typeof import('xlsx');
      const wb = XLSX.readFile((await dl.path())!);
      expect(wb.SheetNames).toEqual(['彙總', '明細']);
      const s1 = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['彙總'], { header: 1 });
      expect(s1[0]).toEqual(['部門', '預覽人數', '新增', '移除', '狀態變更', '職位變更']);
      expect(s1.find((r) => r[0] === DEPT_A)).toEqual([DEPT_A, '3', '2', '0', '0', '0']);
      expect(s1.find((r) => r[0] === DEPT_B)).toEqual([DEPT_B, '1', '0', '1', '1', '0']);
      const s2 = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['明細'], { header: 1 });
      expect(s2[0]).toEqual(['員編', '姓名', '部門', '職位', '狀態', '事件日期', '差異', '造成的異動']);
      const xrow = (k: keyof typeof h) => s2.find((r) => r[0] === h[k])!;
      for (const k of Object.keys(h) as (keyof typeof h)[]) expect(xrow(k), `明細應有 ${h[k]}`).toBeTruthy();
      expect(xrow('keep')[2]).toBe(DEPT_A);
      expect(xrow('res')).toEqual(expect.arrayContaining([hnames.res, DEPT_B, statusLabel('resigned'), `${M1}-20`, '狀態變更', `離職 ${M1}-20`]));
      expect(xrow('xfer')[6]).toContain('新增');
      expect(xrow('xfer')[7]).toBe(`調入總部 ${M1}-12`);
      expect(xrow('leave')[6]).toContain('移除');
      expect(xrow('newhire')[7]).toBe(`新進 ${M1}-10`);

      await shot(page, '3-hq-preview-with-data');
      consoleErrors.push(...errors.filter((e) => !IGNORED.test(e)).map((e) => `[test8] ${e}`));
      expect(errors.filter((e) => !IGNORED.test(e)), 'console 錯誤').toEqual([]);
    } finally {
      await ctx.close();
    }
  });
});
