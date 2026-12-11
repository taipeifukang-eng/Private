import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { pageForUser } from '../support/g01-ui';
import { apiAs } from '../support/auth';
import { readMonth, saveRow } from '../support/w01a-fixtures';
import { adminDb, initOk, insertHistory, rowOf, rowsOfStore, seedMaster, seedRows, seedSummary, ztStores, type ZtStore } from '../support/w06-bulk-init-fixtures';
import { purgeDual, registerW06 } from '../support/w07-dual-fixtures';
import { w06Code } from '../support/w06-fixtures';

// 雙店長多角色劇本（規格 monthly-status-rules-spec.md 第 3、4、6 節）：
//   異動管理者登記「擔任雙店長」→ 兩店店長各自看到雙店長列、填自己的天數 → 送審：狀態與原因不符被擋（略過檢查也不行）、修正後通過
//   → 次月總部初始化沿用（連同原因）→ 異動管理者登記「取消雙店長（留 A）」→ 再次月：留任店整月、另一店不列
//   → 作廢最新一筆（取消）→ 名單回到雙店長 → 異動歷程顯示雙店長列且不可直接修改刪除。
// 資料：員編 FKF7xxxx 流水 60～65；月份用 2099-10～2099-12（月結 API 只接受 20xx 年；與 W07 名單函式 DB 測試同月份，需單工執行）；只跑桌機（手機版畫面由 W07.dual-store-ui 涵蓋）；
//   門市 ZT01（A 店）、ZT02（C 店）；兩位店長是臨時帳號（信箱 w7j-test-、角色 w7j_test_ 前綴），測後清除。
//   「總部初始化」用資料庫函式帶 p_now（網頁上的全門市初始化只認真實時間，無法用 2100 年月份）；異動管理者用 admin 帳號。

const EMAIL_PREFIX = 'w7j-test-';
const ROLE_PREFIX = 'w7j_test_';
const SM_PERMS = ['monthly.status.view', 'monthly.status.view_all', 'monthly.status.view_own', 'monthly.status.edit', 'monthly.status.submit'];
const addMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const dimOf = (m: string) => new Date(Number(m.slice(0, 4)), Number(m.slice(5)), 0).getDate();
const firstOf = (m: string) => `${m}-01T00:00:00+08:00`;

type Acc = { id: string; email: string; password: string };

test.describe.configure({ mode: 'serial' });
test.describe('W07 雙店長多角色劇本', () => {
  let mobile = false;
  let tag = '';
  let M0 = '';
  let M1 = '';
  let M2 = '';
    let P = '';
  let ANCHOR = '';
  let zA: ZtStore;
  let zC: ZtStore;
  let admin: APIRequestContext;
  let smA: APIRequestContext;
  let smC: APIRequestContext;
  let accounts: Acc[] = [];
  let roleId = '';
  let storeIds: string[] = [];
  const nm = () => `W7J 雙店長`;
  const months = () => [M0, M1, M2];

  const dual = (ops: unknown[], who: APIRequestContext = admin, requestId: string = randomUUID()) =>
    who.post('/api/workspace/dual-store', { data: { requestId, ops } });
  const assignOp = (date: string) => ({
    action: 'assign', employee_code: P, employee_name: nm(), effective_date: date,
    stores: [{ store_id: zA.id, role: 'manager' }, { store_id: zC.id, role: 'acting_manager' }], notes: 'E2E 劇本擔任',
  });
  const endOp = (date: string) => ({ action: 'end', employee_code: P, employee_name: nm(), effective_date: date, keep_store_id: zA.id, notes: 'E2E 劇本取消' });
  const monthCall = (who: APIRequestContext, action: string, store: string, month: string, extra: Record<string, unknown> = {}) =>
    who.post('/api/workspace/monthly', { data: { action, store, month, ...extra } }).then(async (r) => ({ status: r.status(), body: (await r.json().catch(() => ({}))) as any }));

  async function resetData() {
    const db = adminDb();
    await purgeDual([P, ANCHOR], []);
    const codes = [P, ANCHOR];
    for (const [table, col] of [['monthly_staff_status', 'employee_code'], ['monthly_staff_recheck', 'employee_code'], ['monthly_staff_adjustment_log', 'employee_code']] as const) {
      const { error } = await db.from(table).delete().in(col, codes);
      if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
    }
    for (const table of ['monthly_staff_status', 'monthly_store_summary', 'monthly_staff_adjustment_log', 'monthly_staff_recheck']) {
      const { error } = await db.from(table).delete().in('store_id', storeIds).in('year_month', months());
      if (error) throw new Error(`清除 ${table} 失敗：${error.message}`);
    }
    await db.from('monthly_init_runs').delete().in('year_month', months());
  }

  async function cleanupAccounts() {
    const db = adminDb();
    const profs = await db.from('profiles').select('id').like('email', `${EMAIL_PREFIX}${tag}-%@example.test`);
    const uids = (profs.data || []).map((p: { id: string }) => p.id);
    if (uids.length) {
      await db.from('store_managers').delete().in('user_id', uids);
      await db.from('user_roles').delete().in('user_id', uids);
    }
    const roles = await db.from('roles').select('id').eq('code', `${ROLE_PREFIX}${tag}`);
    const ids = (roles.data || []).map((r: { id: string }) => r.id);
    if (ids.length) {
      await db.from('user_roles').delete().in('role_id', ids);
      await db.from('role_permissions').delete().in('role_id', ids);
      await db.from('roles').delete().in('id', ids);
    }
    for (const id of uids) await db.auth.admin.deleteUser(id);
  }

  async function makeManager(key: string, store: string): Promise<Acc> {
    const db = adminDb();
    const email = `${EMAIL_PREFIX}${tag}-${key}@example.test`;
    const password = `${randomBytes(18).toString('base64url')}aA1!`;
    const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `W7J ${key}` } });
    if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
    const uid = created.data.user.id as string;
    const steps = [
      await db.from('profiles').update({ role: 'member', job_title: '測試', department: null }).eq('id', uid),
      await db.from('user_roles').insert({ user_id: uid, role_id: roleId, is_active: true }),
      await db.from('store_managers').insert({ user_id: uid, store_id: store, role_type: 'store_manager', is_primary: true }),
    ];
    for (const s of steps) if (s.error) throw new Error(`設定帳號 ${key} 失敗：${s.error.message}`);
    return { id: uid, email, password };
  }

  test.beforeAll(async ({}, testInfo) => {
    test.setTimeout(240_000);
    mobile = testInfo.project.name === 'mobile-390';
    test.skip(mobile, '多角色資料流程只跑桌機；手機版畫面由 W07.dual-store-ui 涵蓋');
    tag = 'd';
    M0 = '2099-10';
    [M1, M2] = [addMonth(M0, 1), addMonth(M0, 2)];
    P = w06Code('FKF', 60);
    ANCHOR = w06Code('FKF', 61);
    const z = await ztStores();
    zA = z.ZT01;
    zC = z.ZT02;
    storeIds = Object.values(z).map((s) => s.id);
    await cleanupAccounts();
    await resetData();
    // 臨時角色與兩位店長（各管一家店）
    const db = adminDb();
    const role = await db.from('roles').insert({ code: `${ROLE_PREFIX}${tag}`, name: `W7J 測試店長 ${tag}`, description: '雙店長劇本的測試臨時角色', is_active: true, is_system: false }).select('id').single();
    if (role.error) throw new Error(`建立角色失敗：${role.error.message}`);
    roleId = role.data.id;
    const perms = await db.from('permissions').select('id,code').in('code', SM_PERMS);
    if ((perms.data || []).length !== SM_PERMS.length) throw new Error('DEV 缺少店長權限碼');
    const rp = await db.from('role_permissions').insert((perms.data || []).map((p: any) => ({ role_id: roleId, permission_id: p.id, is_allowed: true })));
    if (rp.error) throw new Error(`角色權限失敗：${rp.error.message}`);
    accounts = [await makeManager('a', zA.id), await makeManager('c', zC.id)];
    admin = await apiAs('admin');
    smA = await apiForUser({ key: 'a', ...accounts[0] } as any);
    smC = await apiForUser({ key: 'c', ...accounts[1] } as any);
    // 起始名單：員工 P 掛 A 店、入職很早；兩店 M0 都已有名單（陪襯員工），A 店有 P 整月在職
    await seedMaster(P, nm(), zA.id);
    await insertHistory({ code: P, name: nm(), store: zA.id, type: 'onboarding', date: '2090-01-01', new: 'active' });
    await seedRows(zA.id, M0, [{ code: ANCHOR, employee_name: 'W7J 陪襯' }, { code: P, employee_name: nm() }]);
    await seedRows(zC.id, M0, [{ code: ANCHOR, employee_name: 'W7J 陪襯' }]);
    await seedSummary(zA.id, M0, 'pending', 2);
    await seedSummary(zC.id, M0, 'pending', 1);
  });

  test.afterAll(async () => {
    await registerW06([P, ANCHOR]).catch(() => undefined);
    await resetData().catch((e) => console.error('清除劇本資料失敗', e));
    await cleanupAccounts().catch((e) => console.error('清除臨時帳號失敗', e));
    for (const a of [admin, smA, smC]) await a?.dispose();
  });

  test('1. 異動管理者登記擔任雙店長；兩店店長都看到雙店長列並填自己的天數', async () => {
    test.setTimeout(240_000);
    const day = `${M0}-10`;
    const r = await dual([assignOp(day)]);
    expect(r.status(), await r.text()).toBe(200);
    // 名單效果：A 店改成擔任雙店長（店長-雙），C 店新增一列（代理店長-雙），都帶異動日期與 MM/DD 備註
    expect(await rowOf(zA.id, M0, P)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', is_dual_position: true, partial_month_event_date: day });
    expect(await rowOf(zC.id, M0, P)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙', is_dual_position: true, is_acting_manager: true, partial_month_event_date: day });
    // 同一個人不能再登記第二段進行中的雙店長
    expect((await dual([assignOp(`${M0}-12`)])).status()).toBe(409);

    // 兩位店長各看各店的列、各自填本店天數（規格：兩家店各填本店實際天數）
    for (const [who, store, days] of [[smA, zA, 14], [smC, zC, 10]] as const) {
      const month = await readMonth(who, store.id, M0);
      expect(month.status).toBe(200);
      const rec = (month.body.records as any[]).find((x) => x.employee_code === P);
      expect(rec, '店長看得到雙店長列').toBeTruthy();
      expect(rec.monthly_status).toBe('dual_store_manager');
      await saveRow(who, store.id, M0, rec, { work_days: days, partial_month_event_date: day, partial_month_notes: '' });
      expect(await rowOf(store.id, M0, P)).toMatchObject({ work_days: days, monthly_status: 'dual_store_manager', partial_month_reason: store.id === zA.id ? '店長-雙' : '代理店長-雙' });
      expect((await rowOf(store.id, M0, P))!.partial_month_notes).toMatch(/^10\/10/);
    }
  });

  test('2. 送審：狀態與原因不符被擋（略過檢查也不行），修正後通過', async () => {
    test.setTimeout(240_000);
    // 模擬舊資料：A 店 P 的狀態被改成整月在職，但原因仍是「店長-雙」且天數不滿月
    const db = adminDb();
    const bad = await db.from('monthly_staff_status').update({ monthly_status: 'full_month' }).eq('store_id', zA.id).eq('year_month', M0).eq('employee_code', P);
    expect(bad.error).toBeNull();
    const blocked = await monthCall(smA, 'submit', zA.id, M0, { skipChecks: true });
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(409);
    expect(JSON.stringify(blocked.body)).toContain('不符');
    expect((await rowOf(zA.id, M0, P))!.status).toBe('draft');
    // 店長在編輯畫面看到的不符清單（precheck）
    const pre = await smA.get('/api/workspace/monthly', { params: { month: M0, store: zA.id, op: 'precheck' } });
    expect(pre.status()).toBe(200);
    const report = (await pre.json()).report;
    expect(report.reasonStatusMismatch.map((m: any) => m.employee_code)).toContain(P);
    // 直接存檔也擋：狀態與原因不符回 400
    const month = await readMonth(smA, zA.id, M0);
    const rec = (month.body.records as any[]).find((x) => x.employee_code === P);
    const badSave = await smA.post('/api/workspace/monthly', {
      data: { action: 'save', store: zA.id, month: M0, id: rec.id, version: rec.updated_at, updates: { position: rec.position, employment_type: rec.employment_type, monthly_status: 'full_month', partial_month_reason: '店長-雙', partial_month_event_date: `${M0}-10`, work_days: 14, work_hours: 0, notes: '' } },
    });
    expect(badSave.status()).toBe(400);
    // 修正：改回擔任雙店長
    const fresh = (await readMonth(smA, zA.id, M0)).body.records.find((x: any) => x.employee_code === P);
    await saveRow(smA, zA.id, M0, fresh, { monthly_status: 'dual_store_manager', work_days: 14, partial_month_event_date: `${M0}-10` });
    const ok = await monthCall(smA, 'submit', zA.id, M0, { skipChecks: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await rowOf(zA.id, M0, P))!.status).toBe('submitted');
    const okC = await monthCall(smC, 'submit', zC.id, M0, { skipChecks: true });
    expect(okC.status, JSON.stringify(okC.body)).toBe(200);
  });

  test('3. 次月總部初始化：雙店長連同原因沿用到兩家店', async () => {
    test.setTimeout(240_000);
    for (const z of [zA, zC]) {
      const { store } = await initOk({ month: M1, store: z.id, now: firstOf(addMonth(M1, 1)) });
      expect(store, `初始化 ${z.code} 有回傳結果`).toBeTruthy();
    }
    expect(await rowOf(zA.id, M1, P)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙', is_dual_position: true, status: 'draft' });
    expect(await rowOf(zC.id, M1, P)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙', is_dual_position: true, status: 'draft' });
    // 沿用的列沒有填天數與說明，等店長填本店實際天數
    const a = (await rowOf(zA.id, M1, P))!;
    expect(a.partial_month_notes ?? null).toBeNull();
    // 店長看得到次月沿用的列
    const month = await readMonth(smC, zC.id, M1);
    expect((month.body.records as any[]).some((x) => x.employee_code === P && x.monthly_status === 'dual_store_manager')).toBe(true);
  });

  test('4. 取消雙店長（留 A 店）：取消當月仍是雙店長；再次月 A 店整月、C 店不列', async () => {
    test.setTimeout(240_000);
    const day = `${M1}-20`;
    const r = await dual([endOp(day)]);
    expect(r.status(), await r.text()).toBe(200);
    // 取消生效當月仍維持雙店長
    expect(await rowOf(zA.id, M1, P)).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    expect(await rowOf(zC.id, M1, P)).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    // 取消後不能再取消（沒有進行中的一段）
    expect((await dual([endOp(`${M1}-21`)])).status()).toBe(409);
    // 再次月的名單：留任的 A 店整月在職且沒有原因；C 店沒有這個人
    for (const z of [zA, zC]) {
      const { store } = await initOk({ month: M2, store: z.id, now: firstOf(addMonth(M2, 1)) });
      expect(store).toBeTruthy();
    }
    expect(await rowOf(zA.id, M2, P)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, is_dual_position: false });
    expect(await rowOf(zC.id, M2, P)).toBeUndefined();
    expect(await rowOf(zA.id, M2, ANCHOR)).toBeTruthy();
    expect(await rowOf(zC.id, M2, ANCHOR)).toBeTruthy();
  });

  test('5. 作廢最新一筆（取消）：名單回到雙店長；異動歷程顯示雙店長列且不能直接修改刪除', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    // 作廢前：歷程有擔任（兩店各一筆）與取消（兩店各一筆）；只有「取消」那次可作廢
    const listAll = async () => {
      const out: any[] = [];
      for (const [month, type] of [[M0, 'dual_store_assign'], [M1, 'dual_store_end']] as const) {
        const res = await admin.get('/api/workspace/employee-movements', { params: { month, type, size: '100' } });
        expect(res.status(), await res.text()).toBe(200);
        out.push(...(await res.json()).rows.filter((x: any) => x.employee_code === P));
      }
      return out;
    };
    let rows = await listAll();
    const assigns = rows.filter((x: any) => x.movement_type === 'dual_store_assign');
    const ends = rows.filter((x: any) => x.movement_type === 'dual_store_end');
    expect(assigns).toHaveLength(2);
    expect(ends).toHaveLength(2);
    expect(rows.every((x: any) => x.is_latest === false || x.is_dual === false)).toBe(true);
    expect(assigns[0]).toMatchObject({ is_dual: true, type_label: '擔任雙店長' });
    expect(ends[0]).toMatchObject({ is_dual: true, type_label: '取消雙店長' });
    // 作廢較早的擔任會被擋（只能作廢最新一筆）
    const early = await admin.post('/api/workspace/dual-store', { data: { action: 'void', historyId: assigns[0].id, reason: '不該成功' } });
    expect(early.status()).toBe(409);
    // 直接改刪雙店長歷史列被擋，要求改用作廢
    expect((await admin.delete(`/api/workspace/employee-movements/${ends[0].id}`)).status()).toBe(409);
    // 作廢取消
    const v = await admin.post('/api/workspace/dual-store', { data: { action: 'void', historyId: ends[0].id, reason: 'E2E 作廢取消' } });
    expect(v.status(), await v.text()).toBe(200);
    expect((await v.json()).action).toBe('end');
    // 名單回到雙店長：兩店都是雙店長列（C 店的列重新出現）
    expect(await rowOf(zA.id, M1, P)).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    expect(await rowOf(zC.id, M1, P)).toMatchObject({ monthly_status: 'dual_store_manager', is_dual_position: true });
    expect(await rowOf(zA.id, M2, P)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙' });
    expect(await rowOf(zC.id, M2, P)).toMatchObject({ monthly_status: 'dual_store_manager', partial_month_reason: '代理店長-雙' });
    // 歷程：只剩擔任的兩筆，且仍看得到雙店長標籤
    rows = await listAll();
    expect(rows.filter((x: any) => x.movement_type === 'dual_store_end')).toHaveLength(0);
    expect(rows.filter((x: any) => x.movement_type === 'dual_store_assign' && x.type_label === '擔任雙店長')).toHaveLength(2);
    // 目前狀態
    const st = await (await admin.get('/api/workspace/dual-store', { params: { code: P } })).json();
    expect(st.active?.stores).toHaveLength(2);

    // 畫面：異動歷史頁看得到擔任雙店長列，沒有修改刪除按鈕、沒有水平溢出
    const { ctx, page, errors } = await pageForUser(browser, await admin.storageState(), testInfo);
    try {
      await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
      await page.waitForSelector('.menu-toggle');
      await page.click('.menu-toggle');
      await page.locator('.workspace-menu button.catalog-item[title="人員異動管理"]').click();
      await page.getByRole('button', { name: '查看歷史紀錄' }).click();
      const panel = page.locator('section.work-page:visible');
      await panel.getByLabel('生效月份').fill(M0);
      await panel.getByRole('button', { name: '查詢紀錄' }).click();
      const line = panel.locator('tbody tr', { hasText: P }).filter({ hasText: '擔任雙店長' });
      await expect(line.first()).toBeVisible({ timeout: 30_000 });
      await expect(line.first().getByTestId('movement-dual-hint')).toBeVisible();
      await expect(line.first().getByTestId('movement-edit')).toHaveCount(0);
      await expect(line.first().getByTestId('movement-delete')).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, '頁面層級水平溢出').toBeLessThanOrEqual(0);
      expect(errors.filter((e: string) => !/favicon/i.test(e)), errors.join('\n')).toEqual([]);
    } finally {
      await ctx.close();
    }
    expect((await rowsOfStore(zA.id, M0)).length).toBeGreaterThan(0);
  });
});
