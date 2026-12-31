import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { expect, request as playwrightRequest, test, type APIRequestContext, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { pageForUser, noPageOverflow } from '../support/g01-ui';
import { openFromMenu } from '../support/m3-fixtures';
import * as XLSX from 'xlsx';
import { REQUIRED_COLUMNS } from '@/lib/workspace/inventory-rotation/import-parse';
import { weekStart, weekEnd } from '@/lib/workspace/inventory-rotation/week';
import { adminDb } from '../support/w05-fixtures';

// IR03 盤點輪盤（多角色劇本，DEV＋真的畫面）：
//   主管設定列入輪盤、盤點人員、責任門市、目標、里程碑 → 灌測試庫存與儲位圖 → 盤點人員從建議門市排兩間、改期與取消（未來日、當天）
//   → 選儲位 → 匯入盤點明細表（200、199 項）→ 進度條變化 → 重新匯入 → 支援日與核可 → 每週 KPI、補未達原因
//   → 主管重新開始一輪（進度歸零、舊紀錄仍在）→ 另一位盤點人員看不到對方資料 → 店長 403 → 只有單一權限的人（匯入／排程／KPI）。
// 帳號與單一權限角色臨時建立（irj-test-*、irj_test_*），門市只用 ZT01～ZT03（不碰 0002～0004 示範資料），檔案是程式產生的假資料。
// 測後清除，目標與里程碑還原成測前狀態。
const PREFIX = 'irj-test-';
const TAG = 'ZTT-IR03';
const BASE = '/api/workspace/inventory-rotation';
const SHOTS = 'C:/Users/user/AppData/Local/Temp/claude/s/172705203710/scratchpad/ir-shots';
type Key = 'mgr' | 'a' | 'b' | 'imp' | 'plan' | 'kpi';
/** 只有單一輪盤權限的臨時角色。 */
const SINGLE: Partial<Record<Key, string>> = { imp: 'inventory.rotation.import', plan: 'inventory.rotation.plan', kpi: 'inventory.rotation.kpi_own' };
const ROLE_PREFIX = 'irj_test_';
const roleCode = (k: Key) => `${ROLE_PREFIX}${k}`;
const ROLE: Record<Key, string> = { mgr: 'vue_workspace_invrot_manager', a: 'vue_workspace_invrot_member', b: 'vue_workspace_invrot_member', imp: roleCode('imp'), plan: roleCode('plan'), kpi: roleCode('kpi') };
const NAME: Record<Key, string> = { mgr: 'IRJ 測試主管', a: 'IRJ 盤點員甲', b: 'IRJ 盤點員乙', imp: 'IRJ 只有匯入', plan: 'IRJ 只有排程', kpi: 'IRJ 只有績效' };
type U = { id: string; email: string; password: string };

const db = () => adminDb();
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const short = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;
const must = <T>(r: { data: T; error: any }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

/** 假庫存品號：門市序號＋流水號，避開排除品項前兩碼。 */
const goods = (store: number, key: string, from: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ code: `5${store}${String(from + i).padStart(6, '0')}`, key }));
const ZT01_V1 = [...goods(1, '1001', 0, 110), ...goods(1, '1002', 200, 90)]; // 剛好 200 項
const ZT01_M05 = goods(1, 'M05', 400, 30);
const ZT01_NONE = goods(1, '', 500, 10);
const ZT02_1 = goods(2, '2001', 0, 199); // 199 項，不到一場
const ZT02_2 = goods(2, '2002', 300, 1);
const ZT03_1 = goods(3, '3001', 0, 20);

/** 產生 DPOS 匯出格式的假資料檔（第一項有盤虧、第二項有盤盈，另加一列排除品項）。 */
function workbook(store: string, lines: { code: string; key: string }[]) {
  const rows = [...lines, { code: '99000001', key: '' }].map((l, i) => {
    const qty = i === 0 ? -1 : i === 1 ? 2 : 0;
    const cost = i === 0 ? -20 : i === 1 ? 50 : 0;
    return [store, '測試店', null, '未結案!', l.code, `${TAG} 品`, '個', l.key, null, qty, cost * 2, cost, 10, 1, 10];
  });
  const sheet = XLSX.utils.aoa_to_sheet([['GridBand2'], [...REQUIRED_COLUMNS], ...rows, [null, null, null, null, null, null, null, null, null, null, 60, 30]]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Sheet');
  return { name: `${TAG}-${store}.xlsx`, mimeType: 'application/octet-stream', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer };
}

/** 清掉 ZT01～ZT03 的輪盤資料（要在場次刪掉之後）。 */
async function cleanStores() {
  const ids = must(await db().from('stores').select('id').in('store_code', ['ZT01', 'ZT02', 'ZT03'])).map((s: any) => s.id);
  for (const t of ['cycles', 'stock', 'stock_syncs', 'store_settings', 'maps', 'location_links']) must(await db().from(`inventory_rotation_${t}`).delete().in('store_id', ids));
  must(await db().from('inventory_rotation_events').delete().eq('entity', 'stock').in('entity_id', ['ZT01', 'ZT02', 'ZT03']));
}
async function cleanRoles() {
  for (const r of must(await db().from('roles').select('id').like('code', `${ROLE_PREFIX}%`)) as any[]) {
    must(await db().from('role_permissions').delete().eq('role_id', r.id));
    must(await db().from('roles').delete().eq('id', r.id));
  }
}

async function cleanup() {
  const list: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await db().auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) throw new Error(r.error.message);
    list.push(...r.data.users.filter((u) => u.email?.startsWith(PREFIX) && u.email.endsWith('@example.test')).map((u) => u.id));
    if (r.data.users.length < 200) break;
  }
  if (!list.length) return;
  for (const [table, col] of [['inventory_rotation_sessions', 'user_id'], ['inventory_rotation_members', 'user_id'], ['inventory_rotation_events', 'actor']] as const) {
    const r = await db().from(table).delete().in(col, list);
    if (r.error) throw new Error(`清除 ${table} 失敗：${r.error.message}`);
  }
  for (const id of list) {
    await db().from('user_roles').delete().eq('user_id', id);
    const d = await db().auth.admin.deleteUser(id);
    if (d.error) console.warn(`刪除測試帳號失敗：${d.error.message}`);
  }
}

async function makeUser(key: Key): Promise<U> {
  const email = `${PREFIX}${randomBytes(3).toString('hex')}-${key}@example.test`;
  const password = `${randomBytes(18).toString('base64url')}aA1!`;
  const c = await db().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: NAME[key] } });
  if (c.error) throw new Error(`建帳號失敗：${c.error.message}`);
  const id = c.data.user.id;
  await db().from('profiles').upsert({ id, email, full_name: NAME[key], role: 'member' });
  const role = await db().from('roles').select('id').eq('code', ROLE[key]).single();
  if (role.error) throw new Error(`DEV 缺少角色 ${ROLE[key]}：${role.error.message}`);
  const ur = await db().from('user_roles').insert({ user_id: id, role_id: role.data.id, is_active: true });
  if (ur.error) throw new Error(`指派角色失敗：${ur.error.message}`);
  return { id, email, password };
}

async function loginApi(u: U): Promise<APIRequestContext> {
  const ctx = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
  const res = await ctx.post('/api/workspace/login', { data: { email: u.email, password: u.password } });
  if (!res.ok()) throw new Error(`登入失敗（HTTP ${res.status()}）`);
  return ctx;
}

/** 開新頁並收集 console 錯誤與非預期的 API 失敗（403／5xx）。 */
async function openPage(browser: Browser, state: any, testInfo: TestInfo) {
  const { ctx, page, errors } = await pageForUser(browser, state, testInfo);
  const bad: string[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/') && (r.status() === 403 || r.status() >= 500)) bad.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  page.setDefaultTimeout(30_000);
  return { ctx, page, errors, bad };
}

const rot = (page: Page) => page.locator('.rotation');
const panel = (page: Page) => page.locator('.rotation > section:visible');
const dialog = (page: Page) => page.locator('dialog.dialog[open]');
const done = (page: Page, text: string | RegExp) => expect(rot(page).locator('.notice.success')).toContainText(text);
const subTab = async (page: Page, name: string) => {
  // 「支援日」分頁有待核可時名稱後面會帶數量
  const tab = rot(page).getByRole('tab', { name: new RegExp(`^${name}($|（)`) });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
};
/** 月曆日期鈕：今天與休假日的名稱後面會帶說明。 */
const dateName = (day: string) => new RegExp(`^${short(day)} 排門市($|（)`);

async function openRotation(page: Page) {
  await openFromMenu(page, '盤點管理');
  await expect(page.getByRole('heading', { name: '輪盤管理與分析', exact: true })).toBeVisible();
  await expect(rot(page).getByRole('tablist')).toBeVisible();
}
async function gotoMonth(page: Page, month: string) {
  const input = rot(page).getByLabel('月份', { exact: true }).first();
  if ((await input.inputValue()) === month) return;
  await input.fill(month);
  await input.dispatchEvent('change');
  await expect(rot(page).getByRole('button', { name: dateName(`${month}-01`) }).locator('visible=true')).toBeVisible();
}
/** 月曆上的某一天（桌機月格或手機逐日清單，只取看得見的）。 */
function dayBox(page: Page, day: string): Locator {
  return panel(page)
    .locator('.grid .cell, .list li')
    .filter({ has: page.getByRole('button', { name: dateName(day) }) })
    .locator('visible=true');
}
const chip = (page: Page, day: string, store: string, status: string) =>
  dayBox(page, day).locator('button.chip').filter({ hasText: store }).filter({ hasText: status });
async function openDay(page: Page, day: string) {
  await gotoMonth(page, day.slice(0, 7));
  await panel(page).getByRole('button', { name: dateName(day) }).click();
  await expect(dialog(page)).toBeVisible();
}
const closeDialog = async (page: Page) => {
  await dialog(page).getByRole('button', { name: '關閉', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
};
/** 在排程對話框裡用下拉選門市排入。 */
async function addByList(page: Page, day: string, label: string, store: string) {
  await openDay(page, day);
  await dialog(page).getByLabel('門市', { exact: false }).selectOption({ label });
  await dialog(page).getByRole('button', { name: '排入', exact: true }).click();
  await done(page, `已排定 ${short(day)} ${store}`);
  await closeDialog(page);
}
async function openSession(page: Page, day: string, store: string, status: string) {
  await gotoMonth(page, day.slice(0, 7));
  await chip(page, day, store, status).click();
  await expect(dialog(page)).toBeVisible();
}
/** 「門市進度」分頁點進一間門市。 */
async function openStore(page: Page, store: { code: string; name: string }) {
  await subTab(page, '門市進度');
  const back = panel(page).getByRole('button', { name: '‹ 回門市清單' });
  if (await back.isVisible()) await back.click();
  await panel(page).getByRole('button', { name: `${store.code} ${store.name} ›` }).click();
  await expect(panel(page).getByRole('heading', { name: `${store.code} ${store.name}`, exact: true })).toBeVisible();
}
/** 場次視窗裡匯入一個檔案；回傳前會停在盤點結果。 */
async function importFile(page: Page, file: ReturnType<typeof workbook>, version: number, stats: [string, string][], meanwhile?: () => Promise<void>) {
  await dialog(page).getByRole('button', { name: version === 1 ? '匯入盤點明細表' : '重新匯入', exact: true }).click();
  await dialog(page).locator('input[type=file]').setInputFiles(file);
  await dialog(page).getByLabel('開始時間').fill('09:00');
  await dialog(page).getByLabel('結束時間').fill('11:00');
  await dialog(page).getByRole('button', { name: '預覽', exact: true }).click();
  await expect(dialog(page).getByRole('heading', { name: `預覽（還沒有寫入）：第 ${version} 版` })).toBeVisible();
  for (const [label, value] of stats)
    await expect(dialog(page).locator('dl div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd')).toHaveText(value);
  await noPageOverflow(page);
  if (version === 1) await shot(page, `${page.viewportSize()!.width}-import-preview-${file.name.slice(-9, -5)}`);
  if (meanwhile) {
    await meanwhile();
    await dialog(page).getByRole('button', { name: '確認匯入', exact: true }).click();
    await expect(dialog(page).locator('.notice.error')).toContainText('已用最新資料重新預覽');
  }
  await dialog(page).getByRole('button', { name: '確認匯入', exact: true }).click();
  await done(page, `已匯入盤點明細表（第 ${version} 版）`);
  await expect(dialog(page).getByRole('heading', { name: `盤點結果（第 ${version} 版）` })).toBeVisible();
}
async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** 頁面是內層捲動，把今天那格捲到中間再截。 */
const showToday = (page: Page) => panel(page).locator('.today:visible').evaluate((el) => el.scrollIntoView({ block: 'center' }));

test.describe('IR03 盤點輪盤（多角色劇本）', () => {
  test.describe.configure({ mode: 'serial' });
  const users = {} as Record<Key, U>;
  const api = {} as Record<Key, APIRequestContext>;
  const stores: { id: string; code: string; name: string; label: string }[] = [];
  let targetsBefore: any[] = [];
  let milestonesBefore: any[] = [];

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    const rows = await db().from('stores').select('id,store_code,store_name,short_name').in('store_code', ['ZT01', 'ZT02', 'ZT03']).order('store_code');
    expect(rows.data).toHaveLength(3);
    for (const r of rows.data as any[]) {
      const name = r.short_name || r.store_name;
      stores.push({ id: r.id, code: r.store_code, name, label: `${r.store_code} ${name}` });
    }
    await cleanup();
    await cleanStores();
    await cleanRoles();
    targetsBefore = must(await db().from('inventory_rotation_targets').select('*')) as any[];
    milestonesBefore = must(await db().from('inventory_rotation_milestones').select('*')) as any[];
    for (const [k, code] of Object.entries(SINGLE) as [Key, string][]) {
      const role = must(await db().from('roles').insert({ code: roleCode(k), name: roleCode(k) }).select('id').single()) as any;
      const perm = must(await db().from('permissions').select('id').eq('code', code).single()) as any;
      must(await db().from('role_permissions').insert({ role_id: role.id, permission_id: perm.id, is_allowed: true }));
    }
    // 測試庫存與一張假儲位圖（1001 同號、1002 對到外盤號碼 A1，M05 圖上沒有）
    const all = [ZT01_V1.concat(ZT01_M05, ZT01_NONE), ZT02_1.concat(ZT02_2), ZT03_1];
    for (const [i, s] of stores.entries()) {
      const rows = all[i].map((l) => ({ code: l.code, name: `${TAG} 品`, unit: '個', locationRaw: l.key, locationKey: l.key, qty: 1 }));
      must(await db().rpc('workspace_inv_rotation_stock_ingest', { p_run: '33333333-3333-4333-8333-333333333333', p_store_code: s.code, p_rows: rows, p_force: true }));
    }
    must(await db().rpc('workspace_inv_rotation_map_import', {
      p_store_code: 'ZT01',
      p_pages: [{ title: `${TAG} 一樓`, mapYear: 2026, source: TAG, h: 320, cells: [['1001', 40, 40, 200, 140], ['A1', 240, 40, 400, 140]], labels: [['大門', 500, 290]], lines: [[0, 0, 1000, 0]] }],
      p_links: [{ key: '1001', cell: '1001', matched: 5, total: 5 }, { key: '1002', cell: 'A1', matched: 5, total: 5 }],
    }));
    for (const k of Object.keys(ROLE) as Key[]) {
      users[k] = await makeUser(k);
      api[k] = await loginApi(users[k]);
    }
  });

  test.afterAll(async () => {
    await Promise.all(Object.values(api).map((c) => c?.dispose()));
    await cleanup();
    await cleanStores();
    await cleanRoles();
    for (const [table, key, before] of [['inventory_rotation_targets', 'effective_month', targetsBefore], ['inventory_rotation_milestones', 'month', milestonesBefore]] as const) {
      const kept = new Set(before.map((r) => r[key]));
      for (const r of must(await db().from(table).select(key)) as any[]) if (!kept.has(r[key])) must(await db().from(table).delete().eq(key, r[key]));
      if (before.length) must(await db().from(table).upsert(before));
    }
  });

  test('主管設定 → 排程／改期／取消 → 選儲位 → 匯入與重匯 → KPI → 重新開始一輪 → 權限隔離', async ({ browser }, testInfo) => {
    test.setTimeout(900_000);
    const mobile = testInfo.project.name.startsWith('mobile');
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date()).slice(0, 7);
    const meta = await (await api.mgr.get(`${BASE}?month=${month}`)).json();
    const today: string = meta.today;
    const f1 = addDays(today, 1);
    const f2 = addDays(today, 2);
    const workdays: string[] = meta.workdays;
    const free = workdays.filter((d) => d !== today && d !== f1 && d !== f2);
    const supportDay = free.find((d) => d >= weekStart(today)) ?? free[0];
    const [s1, s2, s3] = stores;

    const boss = await openPage(browser, await api.mgr.storageState(), testInfo);
    const alice = await openPage(browser, await api.a.storageState(), testInfo);
    const bob = await openPage(browser, await api.b.storageState(), testInfo);
    try {
      await test.step('主管：列入輪盤、盤點人員、責任門市、目標、里程碑', async () => {
        const page = boss.page;
        await openRotation(page);
        await subTab(page, '設定');
        const scope = panel(page).locator('article').filter({ has: page.getByRole('heading', { name: '列入輪盤的門市', exact: true }) });
        for (const s of stores) await scope.locator('.stores label').filter({ hasText: s.code }).locator('input').check();
        // 第 2 間存檔失敗：已存的重抓版本號，沒存到的勾選保留，再按一次就好
        let puts = 0;
        await page.route('**/inventory-rotation/stores/*/scope', (r) => (++puts === 2 ? r.fulfill({ status: 400, json: { error: '測試用失敗' } }) : r.continue()));
        await scope.getByRole('button', { name: '儲存列入清單' }).click();
        await expect(scope.locator('.notice.error')).toContainText('已儲存 1 間，其餘沒有存到');
        await page.unroute('**/inventory-rotation/stores/*/scope');
        for (const s of stores) await expect(scope.locator('.stores label').filter({ hasText: s.code }).locator('input')).toBeChecked();
        await scope.getByRole('button', { name: '儲存列入清單' }).click();
        await done(page, '已儲存 2 間門市的設定');
        const members = panel(page).locator('article').filter({ has: page.getByRole('heading', { name: '盤點人員', exact: true }) });
        for (const k of ['a', 'b'] as const) {
          await members.getByLabel('搜尋員工（姓名或員編）').fill(NAME[k]);
          await members.getByRole('button', { name: '搜尋', exact: true }).click();
          await members.locator('li.pick').filter({ hasText: NAME[k] }).first().getByRole('button', { name: '設為盤點人員' }).click();
          await done(page, `已新增盤點人員 ${NAME[k]}`);
        }
        const assign = panel(page).locator('article').filter({ has: page.getByRole('heading', { name: '責任門市', exact: true }) });
        const pick = async (who: Key, list: typeof stores) => {
          await assign.getByLabel('盤點人員').selectOption({ label: NAME[who] });
          for (const s of list) await assign.locator('.stores label').filter({ hasText: s.code }).locator('input').check();
          await assign.getByRole('button', { name: '儲存責任門市' }).click();
          await done(page, '責任門市已儲存');
          await expect(assign.getByRole('button', { name: '儲存責任門市' })).toBeDisabled();
        };
        await pick('a', [s1, s2]);
        await pick('b', [s3]);
        const target = panel(page).locator('article').filter({ has: page.getByRole('heading', { name: '目標', exact: true }) });
        await expect(target.getByLabel('生效月份')).toHaveValue(month);
        for (const [label, value] of [['每週出盤日', '4'], ['每天門市數', '2'], ['單場最少項數', '200'], ['每日最低項數', '500'], ['每日目標項數', '700']])
          await target.getByLabel(label, { exact: true }).fill(value);
        await target.getByRole('button', { name: '儲存目標' }).click();
        await done(page, `已儲存 ${month} 起的目標`);
        const stone = panel(page).locator('article').filter({ has: page.getByRole('heading', { name: '每月里程碑（門市完成率）' }) });
        await stone.getByLabel('月份', { exact: true }).fill(month);
        await stone.getByLabel('最低標準（%）').fill('10');
        await stone.getByLabel('目標（%）').fill('20');
        await stone.getByRole('button', { name: '儲存里程碑' }).click();
        await done(page, `已儲存 ${month} 的里程碑`);
        // 長頁面下方按儲存，成功訊息仍在可視範圍
        await expect(rot(page).locator('.notice.success')).toBeInViewport();
        await noPageOverflow(page);
      });

      await test.step('只有輪盤權限的盤點人員：直接進輪盤分頁，沒有分析分頁與無權限錯誤', async () => {
        const page = alice.page;
        await openRotation(page);
        await expect(page.getByRole('button', { name: '盤點結果分析報表' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: '輪盤管理與分析' })).toBeVisible();
        await expect(rot(page).getByRole('tab', { name: '設定', exact: true })).toHaveCount(0);
        await expect(rot(page).getByRole('tab', { name: '門市進度', exact: true })).toBeVisible();
        await expect(rot(page).getByLabel('盤點人員')).toHaveCount(0);
        await expect(page.locator('.notice.error:visible')).toHaveCount(0);
        await expect(page.getByText(/沒有權限|無權限/)).toHaveCount(0);
      });

      await test.step('盤點人員：從建議門市排當天兩間', async () => {
        const page = alice.page;
        await openDay(page, today);
        const suggest = dialog(page).locator('ul.suggest');
        await expect(suggest.locator('button')).toHaveCount(2);
        await expect(dialog(page).locator('option').filter({ hasText: s3.code })).toHaveCount(1);
        await expect(dialog(page).locator('option').filter({ hasText: /^0011 / })).toHaveCount(0);
        await expect(suggest).toContainText('還沒盤過');
        await suggest.locator('button').filter({ hasText: s1.name }).click();
        await dialog(page).getByRole('button', { name: '排入', exact: true }).click();
        await done(page, `已排定 ${short(today)} ${s1.name}`);
        await expect(dialog(page)).toContainText('再排一間');
        await suggest.locator('button').filter({ hasText: s2.name }).click();
        await dialog(page).getByRole('button', { name: '排入', exact: true }).click();
        await done(page, `已排定 ${short(today)} ${s2.name}`);
        await expect(dialog(page)).not.toContainText('再排一間');
        await closeDialog(page);
        await expect(chip(page, today, s1.name, '已排定')).toBeVisible();
        await expect(chip(page, today, s2.name, '已排定')).toBeVisible();
      });

      await test.step('未來日：改期（不需原因）後取消', async () => {
        const page = alice.page;
        await addByList(page, f1, s1.label, s1.name);
        await openSession(page, f1, s1.name, '已排定');
        await dialog(page).getByRole('button', { name: '改期', exact: true }).click();
        await dialog(page).getByLabel('新日期').fill(f2);
        await dialog(page).getByRole('button', { name: '儲存', exact: true }).click();
        await done(page, `已改到 ${short(f2)}`);
        await gotoMonth(page, f1.slice(0, 7));
        await expect(dayBox(page, f1).locator('button.chip')).toHaveCount(0);
        await openSession(page, f2, s1.name, '已排定');
        await dialog(page).getByRole('button', { name: '取消排程', exact: true }).click();
        await dialog(page).getByRole('button', { name: '確定取消排程' }).click();
        await done(page, '已取消排程');
        await expect(dayBox(page, f2).locator('button.chip')).toHaveCount(0);
      });

      await test.step('當天：改期與取消都要原因，原場記為未執行', async () => {
        const page = alice.page;
        await addByList(page, today, s3.label, s3.name);
        await openSession(page, today, s3.name, '已排定');
        await dialog(page).getByRole('button', { name: '改期', exact: true }).click();
        await dialog(page).getByLabel('新日期').fill(f1);
        await dialog(page).getByRole('button', { name: '儲存', exact: true }).click();
        await expect(dialog(page).locator('.notice.error')).toContainText('要填原因');
        await dialog(page).getByLabel('原因（必填）').fill(`${TAG} 臨時改期`);
        await dialog(page).getByRole('button', { name: '儲存', exact: true }).click();
        await done(page, `已改到 ${short(f1)}`);
        await gotoMonth(page, today.slice(0, 7));
        await expect(chip(page, today, s3.name, '未執行')).toHaveCount(1);
        await gotoMonth(page, f1.slice(0, 7));
        await expect(chip(page, f1, s3.name, '已排定')).toHaveCount(1);

        await addByList(page, today, s3.label, s3.name);
        await openSession(page, today, s3.name, '已排定');
        await dialog(page).getByRole('button', { name: '取消排程', exact: true }).click();
        await dialog(page).getByRole('button', { name: '確定取消排程' }).click();
        await expect(dialog(page).locator('.notice.error')).toContainText('要填原因');
        await dialog(page).getByLabel('原因（必填）').fill(`${TAG} 門市臨時公休`);
        await dialog(page).getByRole('button', { name: '確定取消排程' }).click();
        await done(page, '已記為未執行');
        await expect(chip(page, today, s3.name, '未執行')).toHaveCount(2);
      });

      await test.step('選儲位：點圖上的格子與清單，即時合計', async () => {
        const page = alice.page;
        await openSession(page, today, s1.name, '已排定');
        await expect(dialog(page).getByRole('button', { name: '人工補登' })).toHaveCount(0);
        await dialog(page).getByRole('button', { name: '選儲位', exact: true }).click();
        const cell = dialog(page).locator('g.cell.pickable').filter({ hasText: '1001' });
        await cell.click();
        await expect(cell).toHaveAttribute('aria-pressed', 'true');
        await expect(dialog(page).locator('.total')).toContainText('已選 1 個儲位，約 110 項還沒盤');
        await expect(dialog(page).locator('.total')).toContainText('300～350');
        const second = dialog(page).locator('g.cell.pickable').filter({ hasText: '1002' });
        await second.focus();
        await second.press('Enter');
        await expect(dialog(page).locator('.total')).toContainText('已選 2 個儲位，約 200 項還沒盤');
        // 兩碼不同的格子：DPOS 代碼、外盤號碼、剩幾項都寫出來
        for (const text of ['1002', '盤A1', '剩90']) await expect(second).toContainText(text);
        await shot(page, `${page.viewportSize()!.width}-slots`);
        await dialog(page).getByRole('button', { name: '儲存儲位' }).click();
        await done(page, '已儲存 2 個儲位');
        await noPageOverflow(page);
        await closeDialog(page);
        await expect(chip(page, today, s1.name, '2 儲位約 200 項')).toBeVisible();
        await expect(panel(page).locator('.week-sum:visible').filter({ hasText: '預估 200 項' })).toHaveCount(1);
      });

      await test.step('匯入盤點明細表：200 項與 199 項', async () => {
        const page = alice.page;
        await openSession(page, today, s1.name, '已排定');
        await importFile(page, workbook(s1.code, ZT01_V1), 1, [['應盤項數', '200'], ['排除品項', '1'], ['本輪第一次盤到', '200'], ['有盤差項數', '2'], ['盤盈虧金額', '30'], ['正負盤差總金額', '70']]);
        await closeDialog(page);
        await openSession(page, today, s2.name, '已排定');
        await importFile(page, workbook(s2.code, ZT02_1), 1, [['應盤項數', '199'], ['本輪第一次盤到', '199']]);
        await closeDialog(page);
        await expect(chip(page, today, s2.name, '未達 200 項，不算場次')).toHaveCount(1);
        await expect(chip(page, today, s1.name, '未達 200 項')).toHaveCount(0);
        await noPageOverflow(page);
      });

      const bar = (page: Page, name: string) => panel(page).getByRole('progressbar', { name }).locator('..');

      await test.step('門市進度：進度條、儲位圖、未盤商品', async () => {
        const page = alice.page;
        await subTab(page, '門市進度');
        await expect(bar(page, `${s1.name} 進度`)).toContainText('200／240 項');
        await expect(bar(page, `${s2.name} 進度`)).toContainText('199／200 項');
        await noPageOverflow(page);
        await openStore(page, s1);
        await expect(bar(page, `${s1.name} 本輪進度`)).toContainText('83%');
        await expect(panel(page)).toContainText('第 1 輪');
        await expect(panel(page).locator('g.cell.done')).toHaveCount(2);
        await expect(panel(page)).toContainText('圖上還找不到位置的儲位（1）');
        await panel(page).getByRole('button', { name: '看 未設儲位 的未盤商品' }).click();
        await expect(dialog(page)).toContainText('未盤 10 項・全部 10 項');
        await closeDialog(page);
        await shot(page, `${page.viewportSize()!.width}-store`);
        await noPageOverflow(page);
      });

      await test.step('重新匯入：第 2 版、舊版保留、進度更新', async () => {
        const page = alice.page;
        await subTab(page, '行事曆');
        await openSession(page, today, s1.name, '已盤點');
        // 停在預覽時主管改了同一場（標收尾場再取消）：自動重新預覽，再按一次就成功
        await importFile(page, workbook(s1.code, ZT01_V1.concat(ZT01_M05)), 2, [['應盤項數', '230']], async () => {
          const row = must(await db().from('inventory_rotation_sessions').select('id').eq('store_id', s1.id).eq('plan_date', today).eq('status', 'counted').single()) as any;
          for (const isClosing of [true, false]) {
            const { session } = await (await api.mgr.get(`${BASE}/sessions/${row.id}/import`)).json();
            const res = await api.mgr.patch(`${BASE}/sessions/${row.id}`, { data: { action: 'closing', isClosing, version: session.version, reason: null } });
            expect(res.status(), await res.text()).toBe(200);
          }
        });
        // 那次 409 是故意製造的，console 的資源錯誤在最後的檢查中略過
        await dialog(page).getByText('歷次版本（2）').click();
        await expect(dialog(page).locator('ul.versions li')).toHaveCount(2);
        await expect(dialog(page).locator('ul.diffs li')).toHaveCount(2);
        await shot(page, `${page.viewportSize()!.width}-summary`);
        await closeDialog(page);
        await openStore(page, s1);
        await expect(bar(page, `${s1.name} 本輪進度`)).toContainText('230／240 項');
        await subTab(page, '行事曆');
      });

      await test.step('盤點人員登記支援日，自己沒有核可按鈕', async () => {
        const page = alice.page;
        await gotoMonth(page, month);
        await subTab(page, '支援日');
        await panel(page).getByLabel('日期').fill(supportDay);
        await panel(page).getByLabel('說明（選填）').fill(`${TAG} 支援開幕`);
        await panel(page).getByRole('button', { name: '登記支援日' }).click();
        await done(page, '支援日已送出');
        const row = panel(page).locator('ul.rows li');
        await expect(row).toHaveCount(1);
        await expect(row).toContainText('待核可');
        await expect(row.getByRole('button', { name: '核可', exact: true })).toHaveCount(0);
      });

      await test.step('主管核可；主管自己的支援日不能自己核可', async () => {
        const page = boss.page;
        await rot(page).getByRole('button', { name: '重新整理' }).click();
        await expect(rot(page).getByRole('tab', { name: /^支援日（待核可 \d+）$/ })).toBeVisible();
        await subTab(page, '支援日');
        await expect(rot(page).locator('.notice.success')).toHaveCount(0);
        const row = panel(page).locator('ul.rows li').filter({ hasText: NAME.a });
        await row.getByRole('button', { name: '核可', exact: true }).click();
        await done(page, '支援日已核可');
        await expect(row).toContainText('已核可');

        // 主管也當盤點人員才能替自己登記
        const add = await api.mgr.put(`${BASE}/members`, { data: { userId: users.mgr.id, isActive: true, startedOn: today, endedOn: null, version: null } });
        expect(add.status(), await add.text()).toBe(200);
        await rot(page).getByRole('button', { name: '重新整理' }).click();
        await panel(page).getByLabel('人員').selectOption({ label: NAME.mgr });
        await panel(page).getByLabel('日期').fill(supportDay);
        await panel(page).getByRole('button', { name: '登記支援日' }).click();
        await done(page, '支援日已送出');
        const own = panel(page).locator('ul.rows li').filter({ hasText: NAME.mgr });
        await expect(own).toContainText('待核可');
        await expect(own.getByRole('button', { name: '核可', exact: true })).toHaveCount(0);
        const mine = (await (await api.mgr.get(`${BASE}?month=${month}`)).json()).supportDays.find((d: any) => d.userId === users.mgr.id);
        const self = await api.mgr.patch(`${BASE}/support-days/${mine.id}`, { data: { action: 'approve', version: mine.version } });
        expect(self.status()).toBe(403);
        expect((await self.json()).error).toContain('不能核可自己');
        await own.getByRole('button', { name: '取消支援日' }).click();
        await done(page, '支援日已取消');
        const off = await api.mgr.put(`${BASE}/members`, { data: { userId: users.mgr.id, isActive: false, startedOn: today, endedOn: null, version: 1 } });
        expect(off.status(), await off.text()).toBe(200);
        await rot(page).getByRole('button', { name: '重新整理' }).click();
      });

      const card = (page: Page) => panel(page).locator('article.card').filter({ has: page.getByRole('heading', { name: NAME.a, exact: true }) });
      const weekTitle = (day: string) => `${short(weekStart(day))}～${short(weekEnd(day))}`;
      const week = (page: Page, day: string) => card(page).locator('section.week').filter({ has: page.getByRole('heading', { name: weekTitle(day) }) });
      const kpiItem = (page: Page, label: string) => week(page, today).locator('ul.items li').filter({ has: page.getByText(label, { exact: true }) });

      await test.step('每週 KPI 數字正確、完成率、補未達原因', async () => {
        const page = alice.page;
        await rot(page).getByRole('button', { name: '重新整理' }).click();
        await subTab(page, 'KPI');
        await expect(panel(page).locator('article.card')).toHaveCount(1);
        // 本週適用「週日所在月份」的目標
        const seen = await (await api.a.get(`${BASE}?month=${month}`)).json();
        const rule = seen.targets.filter((t: any) => t.month <= weekEnd(today).slice(0, 7)).sort((x: any, y: any) => y.month.localeCompare(x.month))[0];
        const current = seen.kpi[0].weeks.find((w: any) => w.start === weekStart(today));
        const deducted = supportDay >= weekStart(today) && supportDay <= weekEnd(today) ? 1 : 0;
        const outing = Math.min(rule.outingDaysPerWeek, Math.round((rule.outingDaysPerWeek * (current.workdays - deducted)) / 5));
        await expect(week(page, today)).toContainText(`工作天 ${current.workdays} 天・支援扣除 ${deducted} 天・未達門檻的場次 1 場`);
        for (const [label, actual, goal, state] of [
          ['出盤日', '1 天', `${outing} 天`, outing <= 1 ? '目前達標' : '目前未達標'],
          ['場次', '1 場', `${outing * rule.storesPerDay} 場`, '目前未達標'],
          ['兩間達成率', '0%', '100%', '目前未達標'],
          ['每日品項', '429 項', `${rule.dailyGoalItems} 項（最低 ${rule.dailyMinItems}）`, '目前未達標'],
        ]) {
          await expect(kpiItem(page, label).locator('strong')).toHaveText(actual);
          await expect(kpiItem(page, label)).toContainText(`目標 ${goal}`);
          await expect(kpiItem(page, label)).toContainText(state);
        }
        await expect(kpiItem(page, '結案時效')).toContainText('尚無資料');
        // 主管剛存的本月目標（每日最低 500）套用在本月結束的週
        const earlier = addDays(today, -7);
        if (earlier.slice(0, 7) === month && weekEnd(earlier).slice(0, 7) === month) await expect(week(page, earlier)).toContainText('最低 500');
        await expect(card(page)).toContainText('個人責任門市完成率（目前，2 間）');
        await expect(card(page)).toContainText('429／440 項');
        await expect(card(page)).toContainText('達目標（本月最低 10%、目標 20%）');
        const unmet = week(page, today).locator('ul.unmet li').filter({ hasText: short(today) });
        await expect(unmet).toContainText('完成 1／需 2 間');
        await unmet.getByRole('textbox').fill(`${TAG} 第二間項數不足`);
        await unmet.getByRole('button', { name: '儲存原因' }).click();
        await done(page, `已儲存 ${short(today)} 的原因`);
        await expect(unmet.locator('p').first()).toContainText(`${TAG} 第二間項數不足`);
        await noPageOverflow(page);
        if (mobile) {
          await shot(page, 'mobile390-kpi');
          await subTab(page, '行事曆');
          await noPageOverflow(page);
          await shot(page, 'mobile390-calendar');
          await panel(page).getByRole('button', { name: '跳到今天' }).click();
          await expect(panel(page).locator('li.today')).toBeInViewport();
          await showToday(page);
          await shot(page, 'mobile390-calendar-today');
          await subTab(page, '門市進度');
          await panel(page).getByRole('button', { name: '‹ 回門市清單' }).click();
          await noPageOverflow(page);
          await shot(page, 'mobile390-stores');
        }
        // 主管端看到同樣的數字與原因
        await rot(boss.page).getByRole('button', { name: '重新整理' }).click();
        await subTab(boss.page, 'KPI');
        await expect(kpiItem(boss.page, '出盤日').locator('strong')).toHaveText('1 天');
        await expect(card(boss.page)).toContainText(`${TAG} 第二間項數不足`);
        await expect(panel(boss.page).getByRole('heading', { name: '全公司門市完成率' })).toBeVisible();
      });

      await test.step('主管：重新開始一輪，進度歸零、舊紀錄仍在', async () => {
        const page = boss.page;
        await openStore(page, s1);
        await expect(bar(page, `${s1.name} 本輪進度`)).toContainText('230／240 項');
        await panel(page).getByRole('button', { name: '重新開始一輪' }).click();
        await expect(dialog(page)).toContainText('目前本輪完成 95%');
        const ok = dialog(page).getByRole('button', { name: '確定重新開始' });
        await dialog(page).getByLabel(`請輸入門市代碼 ${s1.code} 確認`).fill(s2.code);
        await expect(ok).toBeDisabled();
        await dialog(page).getByLabel(`請輸入門市代碼 ${s1.code} 確認`).fill(s1.code);
        await ok.click();
        await done(page, `${s1.name} 已重新開始一輪`);
        await expect(bar(page, `${s1.name} 本輪進度`)).toContainText('0／240 項');
        await expect(panel(page)).toContainText('第 2 輪');
        await expect(panel(page).locator('g.cell.todo')).toHaveCount(2);
        const cycles = must(await db().from('inventory_rotation_cycles').select('cycle_no,end_total,end_done,ended_at').eq('store_id', s1.id).order('cycle_no')) as any[];
        expect(cycles.map((c) => [c.cycle_no, c.end_total, c.end_done, !!c.ended_at])).toEqual([[1, 240, 230, true], [2, null, null, false]]);
        // 盤點人員：舊場次、版本與盤差都還在
        await rot(alice.page).getByRole('button', { name: '重新整理' }).click();
        await subTab(alice.page, '行事曆');
        await openSession(alice.page, today, s1.name, '已盤點');
        await expect(dialog(alice.page).getByRole('heading', { name: '盤點結果（第 2 版）' })).toBeVisible();
        await expect(dialog(alice.page).getByText('歷次版本（2）')).toBeVisible();
        await closeDialog(alice.page);
      });

      await test.step('主管：匯錯場次可作廢匯入', async () => {
        const page = boss.page;
        await subTab(page, '行事曆');
        await openSession(page, today, s2.name, '已盤點');
        await dialog(page).getByRole('button', { name: '作廢匯入', exact: true }).click();
        await dialog(page).getByRole('button', { name: '確定作廢匯入' }).click();
        await expect(dialog(page).locator('.notice.error')).toContainText('請填寫作廢原因');
        await dialog(page).getByLabel('作廢原因（必填）').fill(`${TAG} 匯錯場次`);
        await dialog(page).getByRole('button', { name: '確定作廢匯入' }).click();
        await done(page, '已作廢匯入');
        await expect(chip(page, today, s2.name, '已排定')).toHaveCount(1);
      });

      if (!mobile) {
        await test.step('主管各子分頁 1920×1080 截圖', async () => {
          const page = boss.page;
          await page.setViewportSize({ width: 1920, height: 1080 });
          await openStore(page, s1);
          await expect(bar(page, `${s1.name} 本輪進度`)).toBeVisible();
          await shot(page, 'desktop1920-store');
          await panel(page).getByRole('button', { name: '‹ 回門市清單' }).click();
          for (const [tab, file] of [['行事曆', 'calendar'], ['門市進度', 'stores'], ['KPI', 'kpi'], ['支援日', 'support'], ['設定', 'settings']]) {
            await subTab(page, tab);
            if (tab === '行事曆') await page.locator('.rotation > .module-filters').getByLabel('盤點人員').selectOption(users.a.id);
            await noPageOverflow(page);
            await shot(page, `desktop1920-${file}`);
          }
        });
      }

      await test.step('另一位盤點人員看不到對方資料', async () => {
        const page = bob.page;
        await openRotation(page);
        await gotoMonth(page, month);
        await expect(panel(page).locator('button.chip')).toHaveCount(0);
        await expect(panel(page)).not.toContainText(NAME.a);
        await subTab(page, 'KPI');
        await expect(panel(page).locator('article.card')).toHaveCount(1);
        await expect(panel(page).locator('article.card h2')).toHaveText(NAME.b);
        await subTab(page, '支援日');
        await expect(panel(page).locator('ul.rows li')).toHaveCount(0);
        const seen = await (await api.b.get(`${BASE}?month=${month}`)).json();
        for (const key of ['members', 'assignments', 'sessions', 'supportDays', 'dayNotes', 'kpi'])
          expect(JSON.stringify(seen[key]), key).not.toContain(users.a.id);
        const own = (await (await api.a.get(`${BASE}?month=${month}`)).json()).sessions.find((s: any) => s.status === 'counted');
        const steal = await api.b.patch(`${BASE}/sessions/${own.id}`, {
          data: { action: 'result', version: own.version, orderNo: 'IR03-X', totalItems: 1, validItems: 1, isClosing: null, startedAt: null, endedAt: null, reason: null },
        });
        expect(steal.status()).toBe(403);
      });

      await test.step('沒有輪盤權限的店長：看不到分頁，原分析分頁正常', async () => {
        const mgrApi = await apiAs('store_manager');
        const sm = await openPage(browser, await mgrApi.storageState(), testInfo);
        try {
          await openFromMenu(sm.page, '盤點管理');
          await expect(sm.page.getByRole('button', { name: '盤點結果分析報表' })).toBeVisible();
          await sm.page.waitForLoadState('networkidle');
          await expect(sm.page.getByRole('button', { name: '輪盤管理與分析' })).toHaveCount(0);
          await expect(sm.page.locator('.rotation')).toHaveCount(0);
          await expect(sm.page.locator('.notice.error:visible')).toHaveCount(0);
          for (const path of [`?month=${month}`, `/stores/${s1.id}/progress`, `/stores/${s1.id}/map`, `/stores/${s1.id}/items?key=1001`])
            expect((await mgrApi.get(`${BASE}${path}`)).status(), path).toBe(403);
          await noPageOverflow(sm.page);
          expect(sm.errors, '店長頁面 console 錯誤').toEqual([]);
          expect(sm.bad, '店長頁面 API 失敗').toEqual([]);
        } finally {
          await sm.ctx.close();
          await mgrApi.dispose();
        }
      });

      await test.step('只有單一權限的人：看得到的分頁正確、沒有無權限錯誤', async () => {
        const meta = await api.mgr.put(`${BASE}/members`, { data: { userId: users.imp.id, isActive: true, startedOn: today, endedOn: null, version: null } });
        expect(meta.status(), await meta.text()).toBe(200);
        const add = await api.mgr.post(`${BASE}/sessions`, { data: { storeId: s3.id, planDate: today, userId: users.imp.id } });
        expect(add.status(), await add.text()).toBe(200);
        for (const [who, tabs] of [['imp', ['行事曆', '門市進度']], ['plan', ['行事曆', '門市進度']], ['kpi', ['KPI', '支援日']]] as const) {
          const one = await openPage(browser, await api[who].storageState(), testInfo);
          try {
            await openRotation(one.page);
            await expect(one.page.getByRole('button', { name: '盤點結果分析報表' })).toHaveCount(0);
            await expect(rot(one.page).getByRole('tab')).toHaveText([...tabs]);
            if (who === 'kpi') {
              await subTab(one.page, '支援日');
              expect((await api.kpi.get(`${BASE}/stores/${s1.id}/progress`)).status()).toBe(403);
              // 只看 KPI 的人拿不到各店的到店紀錄
              const list = (await (await api.kpi.get(`${BASE}?month=${month}`)).json()).stores;
              expect(list.filter((x: any) => x.lastCountedOn !== null || x.countedThisMonth !== 0)).toEqual([]);
            } else {
              await openStore(one.page, s1);
              await expect(panel(one.page).getByRole('button', { name: '重新開始一輪' })).toHaveCount(0);
              await subTab(one.page, '行事曆');
            }
            if (who === 'imp') {
              await openSession(one.page, today, s3.name, '已排定');
              for (const name of ['選儲位', '改期', '取消排程', '人工補登', '標記為收尾場']) await expect(dialog(one.page).getByRole('button', { name, exact: true })).toHaveCount(0);
              await importFile(one.page, workbook(s3.code, ZT03_1), 1, [['應盤項數', '20']]);
              await closeDialog(one.page);
              await expect(chip(one.page, today, s3.name, '已盤點')).toHaveCount(1);
            }
            if (who === 'plan') await expect(panel(one.page).getByRole('button', { name: /匯入/ })).toHaveCount(0);
            await expect(one.page.locator('.notice.error:visible')).toHaveCount(0);
            await noPageOverflow(one.page);
            expect(one.errors, `${NAME[who]} console 錯誤`).toEqual([]);
            expect(one.bad, `${NAME[who]} API 403／5xx`).toEqual([]);
          } finally {
            await one.ctx.close();
          }
        }
      });

      for (const [who, p] of [['主管', boss], ['盤點員甲', alice], ['盤點員乙', bob]] as const) {
        expect(p.errors.filter((e) => !/Failed to load resource/.test(e)), `${who} console 錯誤`).toEqual([]);
        expect(p.bad, `${who} API 403／5xx`).toEqual([]);
      }
    } finally {
      await Promise.all([boss.ctx.close(), alice.ctx.close(), bob.ctx.close()]);
    }
  });
});
