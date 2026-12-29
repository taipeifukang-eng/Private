import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import { pageForUser, openFromMenu, noPageOverflow } from '../support/g01-ui';
import { wpWorld, type WpUser, type WpWorld } from '../support/wp-fixtures';
import { addDays } from '../../lib/workspace/work-planner/rules';

// WP05 主管工作安排（角色接力劇本）：管理者建圈加人 → 總經理交辦 → 經理改期填原因 → 交辦人看到日期改過 → 完成 → 退回 → 再完成
// → 私人工作別人看不到 → 刪除與救回 → 甘特圖拖曳與取消 → 一次交辦多件 → 兩人同時改 → 移出成員交接 → 只有檢視權 → 沒有權限。
// 只用 DEV；帳號、角色、工作圈都由 wp-fixtures 建立，結束時清除並重查。
const BASE = '/api/workspace/work-planner';
const TITLE = '工作安排';

type Actor = { user: WpUser; api: APIRequestContext; page: Page; errors: string[]; bad: string[] };

test.describe.configure({ timeout: 300_000 });
test.use({ actionTimeout: 20_000 });

let w: WpWorld;
test.beforeAll(() => { w = wpWorld(); });
test.afterAll(async () => { await w.cleanup(); });

test('主管工作安排角色接力', async ({ browser }, testInfo: TestInfo) => {
  const phone = testInfo.project.name.startsWith('mobile');
  const actors: Actor[] = [];
  const users = {
    admin: await w.user({ perm: 'manage', name: '示範管理員', title: '系統管理' }),
    gm: await w.user({ perm: 'edit', name: '示範總經理', title: '總經理' }),
    vp: await w.user({ perm: 'edit', name: '示範副總', title: '副總經理' }),
    m1: await w.user({ perm: 'edit', name: '示範經理甲', title: '營業經理' }),
    m2: await w.user({ perm: 'edit', name: '示範經理乙', title: '商品經理' }),
    m3: await w.user({ perm: 'edit', name: '示範經理丙', title: '資訊經理' }),
    viewer: await w.user({ perm: 'view', name: '示範檢視', title: '特助' }),
    // 不相干的人：有一般角色（能進系統），但沒有工作安排權限
    out: await w.user({ roleId: (await w.role('outsider', ['dashboard.view'])).id, name: '示範路人', title: '門市人員' }),
  };

  async function enter(user: WpUser, { open = true } = {}): Promise<Actor> {
    const api = await w.passwordLogin(user);
    const { page, errors } = await pageForUser(browser, await api.storageState(), testInfo);
    const bad: string[] = [];
    page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    page.context().setDefaultTimeout(20_000);
    const actor = { user, api, page, errors, bad };
    actors.push(actor);
    if (open) await openFromMenu(page, TITLE);
    return actor;
  }
  const refresh = async (page: Page) => {
    await page.getByRole('button', { name: '重新整理' }).click();
    await expect(page.getByRole('button', { name: '重新整理' })).toBeEnabled();
  };
  const view = (page: Page, key: 'month' | 'gantt' | 'mine' | 'load') => page.locator(`[data-view="${key}"]`).click();
  const dlg = (page: Page) => page.locator('dialog[open]').last();
  const row = (page: Page, title: string) => page.locator('.mine .row').filter({ hasText: title });
  const mineTab = async (page: Page, key: 'todo' | 'given' | 'out') => {
    await view(page, 'mine');
    await page.locator(`[data-tab="${key}"]`).click();
  };
  const board = async (a: Actor) => {
    const res = await a.api.get(BASE);
    expect(res.status()).toBe(200);
    return res.json();
  };
  const taskOf = async (a: Actor, title: string) => (await board(a)).tasks.find((t: any) => t.title === title);
  async function newTask(page: Page, o: { title: string; owner: string; due: string; start?: string; project?: string; isPrivate?: boolean }) {
    await page.getByTestId('planner-new').click();
    const d = dlg(page);
    await d.locator('input[name="title"]').fill(o.title);
    await d.locator('select[name="owner"]').selectOption({ label: o.owner });
    if (o.project) await d.locator('select[name="project"]').selectOption({ label: o.project });
    await d.locator('input[name="due"]').fill(o.due);
    if (o.start) await d.locator('input[name="start"]').fill(o.start);
    if (o.isPrivate) await d.locator('input[name="private"]').check();
    await d.getByRole('button', { name: '新增工作' }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  }

  let admin!: Actor, gm!: Actor, m1!: Actor, m2!: Actor;
  const circleName = w.circleName();
  let circleId = '';
  let today = '';

  await test.step('管理者建立工作圈並加入成員（自己不是成員，看不到工作）', async () => {
    admin = await enter(users.admin);
    const page = admin.page;
    await expect(page.getByText('你還沒有加入工作圈，請管理者把你加入')).toBeVisible();
    await page.locator('.planner-empty').getByRole('button', { name: '管理工作圈' }).click();
    const d = dlg(page);
    await d.locator('input[name="newCircle"]').fill(circleName);
    await d.getByRole('button', { name: '新增工作圈' }).click();
    await expect(d.getByRole('status')).toHaveText(`已新增工作圈「${circleName}」`);
    await expect(d.locator('select[name="circle"] option:checked')).toHaveText(circleName);
    circleId = await d.locator('select[name="circle"]').inputValue();
    for (const u of [users.gm, users.vp, users.m1, users.m2, users.m3, users.viewer]) {
      await d.locator('input[name="q"]').fill(u.code);
      await d.getByRole('button', { name: '搜尋' }).click();
      await d.locator('li').filter({ hasText: u.code }).getByRole('button', { name: '加入' }).click();
      await expect(d.getByRole('status')).toHaveText(`已加入${u.name}`);
    }
    await d.getByRole('button', { name: '示範副總上移' }).click();
    await expect(d.getByRole('status')).toHaveText('已更新排序');
    await d.getByRole('button', { name: '示範副總下移' }).click();
    await expect(d.getByRole('status')).toHaveText('已更新排序');
    await expect(d.getByRole('heading', { name: '成員（6 人）' })).toBeVisible();
    await d.getByRole('button', { name: '關閉' }).click();
    await expect(page.getByText('你還沒有加入工作圈，請管理者把你加入')).toBeVisible();
    expect((await board(admin)).tasks).toEqual([]);
  });

  await test.step('總經理交辦給經理甲', async () => {
    gm = await enter(users.gm);
    today = (await board(gm)).today;
    await newTask(gm.page, { title: '彙整第四季營運報告', owner: users.m1.name, due: addDays(today, 2) });
    await mineTab(gm.page, 'out');
    await expect(row(gm.page, '彙整第四季營運報告')).toContainText(`負責人：${users.m1.name}`);
  });

  await test.step('經理甲改截止日要填原因', async () => {
    m1 = await enter(users.m1);
    const page = m1.page;
    await mineTab(page, 'given');
    await expect(row(page, '彙整第四季營運報告')).toContainText(`由${users.gm.name}交辦`);
    await row(page, '彙整第四季營運報告').getByRole('button', { name: '彙整第四季營運報告' }).click();
    const d = dlg(page);
    await d.locator('input[name="due"]').fill(addDays(today, 4));
    await d.getByRole('button', { name: '儲存變更' }).click();
    await expect(d.getByRole('alert')).toContainText('請填原因');
    await d.locator('textarea[name="reason"]').fill('各店數字晚兩天才齊');
    await d.getByRole('button', { name: '儲存變更' }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(row(page, '彙整第四季營運報告')).toContainText('日期改過');
  });

  await test.step('交辦人看到日期改過與原因', async () => {
    await refresh(gm.page);
    await expect(row(gm.page, '彙整第四季營運報告')).toContainText('日期改過');
    await expect(row(gm.page, '彙整第四季營運報告')).toContainText('改期原因：各店數字晚兩天才齊');
  });

  await test.step('完成 → 退回 → 再完成', async () => {
    await row(m1.page, '彙整第四季營運報告').locator('[data-status="done"]').click();
    await expect.poll(async () => (await taskOf(m1, '彙整第四季營運報告')).status).toBe('done');
    await refresh(gm.page);
    await gm.page.locator('.mine summary').click();
    await row(gm.page, '彙整第四季營運報告').getByRole('button', { name: '退回' }).click();
    await dlg(gm.page).locator('textarea').fill('缺少督導區的比較表');
    await dlg(gm.page).getByRole('button', { name: '退回' }).click();
    await expect(gm.page.locator('dialog[open]')).toHaveCount(0);
    await refresh(m1.page);
    await expect(row(m1.page, '彙整第四季營運報告')).toContainText('被退回');
    await expect(row(m1.page, '彙整第四季營運報告')).toContainText('退回原因：缺少督導區的比較表');
    await row(m1.page, '彙整第四季營運報告').locator('[data-status="done"]').click();
    await expect.poll(async () => (await taskOf(m1, '彙整第四季營運報告')).returnReason).toBeNull();
    await expect(row(m1.page, '彙整第四季營運報告').filter({ hasText: '被退回' })).toHaveCount(0);
  });

  await test.step('私人工作只有負責人與交辦人看得到（畫面與 API）', async () => {
    await newTask(gm.page, { title: '年終獎金核定建議', owner: users.m1.name, due: today, isPrivate: true });
    await refresh(m1.page);
    await mineTab(m1.page, 'given');
    await expect(row(m1.page, '年終獎金核定建議')).toContainText('私人');
    const secret = await taskOf(m1, '年終獎金核定建議');
    m2 = await enter(users.m2);
    await view(m2.page, 'month');
    await expect(m2.page.locator('.planner-month')).toBeVisible();
    await expect(m2.page.getByText('年終獎金核定建議')).toHaveCount(0);
    await view(m2.page, 'load');
    const card = m2.page.locator(`.pcard[data-member="${users.m1.id}"]`);
    await card.locator('.pname').click();
    await expect(m2.page.getByRole('heading', { name: `${users.m1.name}未完成的工作` })).toBeVisible();
    await expect(m2.page.getByText('年終獎金核定建議')).toHaveCount(0);
    await expect(card.locator('dd').first()).toHaveText('0');
    for (const other of [m2.api, admin.api]) {
      const body = await (await other.get(BASE)).text();
      expect(body).not.toContain('年終獎金核定建議');
      expect(body).not.toContain(secret.id);
    }
    expect((await m2.api.get(`${BASE}/tasks/${secret.id}/events`)).status()).toBe(404);
    expect((await m2.api.patch(`${BASE}/tasks/${secret.id}`, { data: { version: secret.version, patch: { title: 'x' } } })).status()).toBe(404);
  });

  await test.step('刪除後由交辦人救回', async () => {
    await newTask(gm.page, { title: '確認冷藏設備保固', owner: users.m1.name, due: today });
    await mineTab(gm.page, 'out');
    await row(gm.page, '確認冷藏設備保固').getByRole('button', { name: '確認冷藏設備保固' }).click();
    await dlg(gm.page).getByRole('button', { name: '刪除工作' }).click();
    await dlg(gm.page).getByRole('button', { name: '確定刪除' }).click();
    await expect(gm.page.locator('dialog[open]')).toHaveCount(0);
    await expect(row(gm.page, '確認冷藏設備保固')).toHaveCount(0);
    await gm.page.getByRole('button', { name: '已刪除' }).click();
    const d = dlg(gm.page);
    await expect(d.locator('li').filter({ hasText: '確認冷藏設備保固' })).toContainText('剩 30 天');
    await d.locator('li').filter({ hasText: '確認冷藏設備保固' }).getByRole('button', { name: '救回' }).click();
    await expect(d.getByText('沒有可以救回的工作。')).toBeVisible();
    await d.getByRole('button', { name: '關閉' }).click();
    await expect(row(gm.page, '確認冷藏設備保固')).toBeVisible();
  });

  await test.step('甘特圖：拖曳移動、改原因視窗按取消會彈回', async () => {
    await view(gm.page, 'gantt');
    await gm.page.getByRole('button', { name: '新增專案' }).click();
    await dlg(gm.page).locator('input').fill('板橋新店開幕');
    await dlg(gm.page).getByRole('button', { name: '新增專案' }).click();
    await expect(gm.page.locator('dialog[open]')).toHaveCount(0);
    await newTask(gm.page, { title: '裝潢工程進度確認', owner: users.m1.name, start: today, due: addDays(today, 4), project: '板橋新店開幕' });
    const id = (await taskOf(gm, '裝潢工程進度確認')).id;
    const barOf = (page: Page) => page.locator(`[data-bar="${id}"]`);
    await refresh(m1.page);
    await view(m1.page, 'gantt');
    await expect(barOf(m1.page)).toBeVisible();
    await expect(barOf(gm.page)).toBeVisible();

    if (phone) {
      // 手機不拖曳：點工作條開視窗改日期
      await barOf(gm.page).click();
      await dlg(gm.page).locator('input[name="due"]').fill(addDays(today, 6));
      await dlg(gm.page).getByRole('button', { name: '儲存變更' }).click();
      await expect(gm.page.locator('dialog[open]')).toHaveCount(0);
      await expect.poll(async () => (await taskOf(gm, '裝潢工程進度確認')).dueDate).toBe(addDays(today, 6));
      await refresh(m1.page);
      await barOf(m1.page).click();
      await dlg(m1.page).locator('input[name="due"]').fill(addDays(today, 9));
      await dlg(m1.page).getByRole('button', { name: '取消' }).click();
      expect((await taskOf(gm, '裝潢工程進度確認')).dueDate).toBe(addDays(today, 6));
      return;
    }
    const drag = async (page: Page, days: number) => {
      await barOf(page).scrollIntoViewIfNeeded();
      const box = (await barOf(page).boundingBox())!;
      const t = await taskOf(gm, '裝潢工程進度確認');
      const span = (Date.parse(t.dueDate) - Date.parse(t.startDate)) / 86_400_000 + 1;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + (box.width / span) * days, y, { steps: 8 });
      await page.mouse.up();
    };
    await drag(gm.page, 2);
    await expect.poll(async () => (await taskOf(gm, '裝潢工程進度確認')).dueDate).toBe(addDays(today, 6));
    expect((await taskOf(gm, '裝潢工程進度確認')).startDate).toBe(addDays(today, 2));
    await expect(gm.page.locator('.planner-toast')).toContainText('裝潢工程進度確認');

    await refresh(m1.page);
    const before = (await barOf(m1.page).boundingBox())!;
    await drag(m1.page, 3);
    await expect(dlg(m1.page).getByRole('heading', { name: '改截止日的原因' })).toBeVisible();
    await dlg(m1.page).getByRole('button', { name: '取消' }).click();
    await expect.poll(async () => Math.round((await barOf(m1.page).boundingBox())!.x)).toBe(Math.round(before.x));
    expect((await taskOf(gm, '裝潢工程進度確認')).dueDate).toBe(addDays(today, 6));
  });

  await test.step('工作量頁一次交辦多件', async () => {
    await view(gm.page, 'load');
    await gm.page.locator(`.pcard[data-member="${users.m2.id}"]`).getByRole('button', { name: '交辦工作' }).click();
    const d = dlg(gm.page);
    await expect(d.locator('select[name="owner"]')).toHaveValue(users.m2.id);
    await d.locator('textarea[name="lines"]').fill('整理春節班表\n\n供應商年約議價\n會員活動檔期表');
    await expect(d.getByText('目前 3 件')).toBeVisible();
    await d.getByRole('button', { name: '交辦出去' }).click();
    await expect(gm.page.locator('dialog[open]')).toHaveCount(0);
    await expect(gm.page.locator(`.pcard[data-member="${users.m2.id}"] dd`).first()).toHaveText('3');
  });

  await test.step('兩個人同時改：衝突提示，輸入內容保留', async () => {
    await mineTab(gm.page, 'out');
    await row(gm.page, '整理春節班表').getByRole('button', { name: '整理春節班表' }).click();
    const d = dlg(gm.page);
    await d.locator('textarea[name="description"]').fill('總經理寫到一半的說明');
    const t = await taskOf(m2, '整理春節班表');
    const res = await m2.api.patch(`${BASE}/tasks/${t.id}`, { data: { version: t.version, patch: { title: '整理春節班表（含支援人力）' } } });
    expect(res.status()).toBe(200);
    await d.getByRole('button', { name: '儲存變更' }).click();
    await expect(d.getByTestId('planner-current')).toContainText('剛被別人改過');
    await expect(d.getByTestId('planner-current')).toContainText('整理春節班表（含支援人力）');
    await expect(d.locator('textarea[name="description"]')).toHaveValue('總經理寫到一半的說明');
    // 再存一次：只送自己改過的欄位，不蓋掉對方改的名稱
    await d.getByRole('button', { name: '儲存變更' }).click();
    await expect(gm.page.locator('dialog[open]')).toHaveCount(0);
    const after = await taskOf(gm, '整理春節班表（含支援人力）');
    expect(after.description).toBe('總經理寫到一半的說明');
  });

  await test.step('移出成員要指定接手人，工作交接', async () => {
    await admin.page.getByRole('button', { name: '管理工作圈' }).first().click();
    const d = dlg(admin.page);
    await d.locator('select[name="circle"]').selectOption(circleId);
    await d.locator('li').filter({ hasText: users.m2.name }).getByRole('button', { name: '移出' }).click();
    await d.getByRole('button', { name: '確定移出' }).click();
    await expect(d.getByRole('alert')).toContainText('接手');
    await d.locator('select[name="successor"]').selectOption({ label: users.m3.name });
    await d.getByRole('button', { name: '確定移出' }).click();
    await expect(d.getByRole('status')).toHaveText(`已移出${users.m2.name}`);
    await d.getByRole('button', { name: '關閉' }).click();
    const moved = (await board(gm)).tasks.filter((t: any) => t.ownerId === users.m3.id);
    expect(moved.map((t: any) => t.title).sort()).toEqual(['供應商年約議價', '會員活動檔期表', '整理春節班表（含支援人力）'].sort());
    expect((await m2.api.get(`${BASE}?circle=${circleId}`)).status()).toBe(404);
  });

  await test.step('只有檢視權：沒有任何新增、編輯、拖曳入口', async () => {
    const viewer = await enter(users.viewer);
    const page = viewer.page;
    await view(page, 'month');
    await expect(page.locator('.planner-month .planner-card').first()).toBeVisible();
    await expect(page.getByTestId('planner-new')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '管理工作圈' })).toHaveCount(0);
    await expect(page.locator('.planner-month .add, .planner-month .day-head button')).toHaveCount(0);
    await view(page, 'gantt');
    await expect(page.locator('[data-bar]').first()).toBeVisible();
    await expect(page.locator('.planner-gantt').getByRole('button', { name: /新增|編輯/ })).toHaveCount(0);
    await expect(page.locator('.planner-gantt .grip, .planner-gantt .bar.grab')).toHaveCount(0);
    await page.locator('[data-bar]').first().click();
    const d = dlg(page);
    await expect(d.getByRole('heading', { name: '工作內容（只能查看）' })).toBeVisible();
    await expect(d.getByRole('button', { name: /儲存|刪除|退回|加入清單/ })).toHaveCount(0);
    await expect(d.locator('input[name="title"]')).toBeDisabled();
    await d.getByRole('button', { name: '關閉' }).click();
    await view(page, 'mine');
    await expect(page.getByRole('button', { name: '已刪除' })).toHaveCount(0);
    await view(page, 'load');
    await expect(page.locator('.pcard').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '交辦工作' })).toHaveCount(0);
    const res = await viewer.api.post(`${BASE}/tasks`, { data: { circleId, tasks: [{ title: 'x', ownerId: users.viewer.id }] } });
    expect(res.status()).toBe(403);
    await noPageOverflow(page);
  });

  await test.step('沒有權限：選單看不到、直接開網址被擋、API 403', async () => {
    const out = await enter(users.out, { open: false });
    const page = out.page;
    await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
    await page.click('.menu-toggle');
    await expect(page.locator(`.workspace-menu button.catalog-item[title="${TITLE}"]`)).toHaveCount(0);
    // 換到空白頁再開深連結，確保是整頁重新載入
    await page.goto('about:blank');
    await page.goto('/workspace/index.html#/open/work-planner', { waitUntil: 'networkidle' });
    await expect(page.getByText('此功能權限已變更，無法繼續查看或編輯。')).toBeVisible();
    await expect(page.locator('.planner')).toBeHidden();
    for (const res of [await out.api.get(BASE), await out.api.get(`${BASE}/admin`), await out.api.post(`${BASE}/tasks`, { data: { circleId, tasks: [] } })]) {
      expect(res.status()).toBe(403);
    }
  });

  // console：只允許劇本裡故意觸發的 409（同時修改）與 400（沒選接手人），以及瀏覽器對它們的固定訊息
  const errors = actors.flatMap((a) => a.errors.filter((e) => !/Failed to load resource/.test(e)).map((e) => `${a.user.name}: ${e}`));
  const bad = actors.flatMap((a) => a.bad);
  testInfo.annotations.push({ type: 'console', description: JSON.stringify({ errors, bad }) });
  console.log(`[WP05 ${testInfo.project.name}] console=${JSON.stringify(errors)} http>=400=${JSON.stringify(bad)}`);
  expect(errors).toEqual([]);
  expect(bad.filter((x) => !/^409 .*\/work-planner\/tasks\/|^400 .*\/work-planner\/admin\/circles\/.*\/members\//.test(x) && !/^403 \/api\/workspace\/work-planner/.test(x))).toEqual([]);
  // 403 只能來自沒有權限的人
  expect(actors.filter((a) => a.user.id !== users.out.id).flatMap((a) => a.bad).filter((x) => x.startsWith('403'))).toEqual([]);
  for (const a of actors) { await a.page.context().close(); await a.api.dispose(); }
});
