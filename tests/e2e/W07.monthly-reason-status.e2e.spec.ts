import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, loginAs } from '../support/auth';
import { readRowsAsServiceRole } from '../support/parity';
import { addManual, editUpdates, ensureSummarySafe, openNativeEditor, postSave, readMonth, registerFixtureRows, runIdOrThrow, staffCode, testStoreIds, W01B_MONTHS } from '../support/w01b-fixtures';

// 月結編輯：非整月原因帶出狀態、異動日期、跨店支援（規格 monthly-status-rules-spec.md 第 1～2 節、X1、X8）。
// 月份用 W01b 的 e2e 保留月份（桌機 2099-09、手機 2099-10，ZT01 測試門市），員編 staffCode 流水，sweeper 清除。
//   A. 資料與規則流程（存檔 API，兩種 viewport 都跑）：原因對不上狀態被擋、沒填異動日期被擋、填了之後說明開頭自動帶 MM/DD、
//      跨店支援狀態可存、算區塊 3，而且「依異動重算」不會把手動新增的跨店支援列移走。
//   B. 畫面（編輯頁）：選原因自動帶狀態、異動日期欄、不符紅字。Vue 編輯頁已有這些欄位。
const STORE_LABEL = 'ZT01 ZT 測試門市 01';
const nodeRequire = createRequire(__filename);
// 測試專用：直接把一列改成「舊資料」樣子（有原因、沒有異動日期）。只用通過 DEV 守衛的 service role，只動自己測試員編的那一列。
async function forceRow(id: string, patch: Record<string, unknown>) {
  const guard = nodeRequire('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
  const { env } = guard.assertDevEnvironment({ root: path.resolve(__dirname, '..', '..') });
  const { createClient } = nodeRequire('@supabase/supabase-js') as any;
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const r = await db.from('monthly_staff_status').update(patch).eq('id', id);
  if (r.error) throw new Error(r.error.message);
}
const dbRow = async (id: string) => (await readRowsAsServiceRole('monthly_staff_status', { eq: { id } }))[0];

test('原因與狀態對應、異動日期、跨店支援（存檔規則）', async ({}, testInfo) => {
  test.setTimeout(240_000);
  runIdOrThrow();
  const mobile = testInfo.project.name === 'mobile-390';
  const month = mobile ? W01B_MONTHS.e2eMobile : W01B_MONTHS.e2eDesktop;
  const day = (n: number) => `${month}-${String(n).padStart(2, '0')}`;
  const admin: APIRequestContext = await apiAs('admin');
  try {
    const stores = await testStoreIds(admin, month);
    const a = await addManual(admin, stores.ZT01, month, { name: 'E2E 原因甲', code: staffCode('X'), work_days: 20 });
    const b = await addManual(admin, stores.ZT01, month, { name: 'E2E 跨店', code: staffCode('Y') });
    await ensureSummarySafe(admin, stores.ZT01, month);
    await registerFixtureRows(stores.ZT01, month);
    const fresh = async (id: string) => (await readMonth(admin, stores.ZT01, month)).body.records.find((r: any) => r.id === id);
    const save = async (id: string, patch: Record<string, unknown>) => postSave(admin, stores.ZT01, month, id, (await fresh(id)).updated_at, editUpdates(patch));

    // 原因「入職」要搭配「到職」：選整月在職且天數不滿月會被擋，訊息說明要搭配哪個狀態
    const mismatch = await save(a.id, { monthly_status: 'full_month', work_days: 20, partial_month_reason: '入職', partial_month_event_date: day(10) });
    expect(mismatch.status(), await mismatch.text()).toBe(400);
    expect(await mismatch.text()).toContain('入職');
    // 選了原因沒填異動日期被擋
    const noDate = await save(a.id, { monthly_status: 'new_hire', work_days: 20, partial_month_reason: '入職' });
    expect(noDate.status()).toBe(400);
    // 日期不在本月被擋
    expect((await save(a.id, { monthly_status: 'new_hire', work_days: 20, partial_month_reason: '入職', partial_month_event_date: '2099-01-05' })).status()).toBe(400);
    expect((await dbRow(a.id)).partial_month_reason ?? null).toBeNull();
    // 對得上就存：說明開頭自動寫 MM/DD
    const ok = await save(a.id, { monthly_status: 'new_hire', work_days: 20, partial_month_reason: '入職', partial_month_event_date: day(10), partial_month_notes: '新同事' });
    expect(ok.status(), await ok.text()).toBe(200);
    const mm = month.slice(5);
    expect(await dbRow(a.id)).toMatchObject({ monthly_status: 'new_hire', partial_month_reason: '入職', calculated_block: 3 });
    expect(String((await dbRow(a.id)).partial_month_event_date).slice(0, 10)).toBe(day(10));
    expect(String((await dbRow(a.id)).partial_month_notes)).toMatch(new RegExp(`^${mm}/10`));
    // 清掉原因就連異動日期一起清
    const cleared = await save(a.id, { monthly_status: 'new_hire', work_days: 20, partial_month_reason: null, partial_month_event_date: day(10) });
    expect(cleared.status(), await cleared.text()).toBe(200);
    expect((await dbRow(a.id)).partial_month_event_date ?? null).toBeNull();

    // X8 例外只放行「舊資料列」：非手動新增、原因與狀態都沒改、原本沒有日期。其餘一律要填日期。
    await forceRow(a.id, { is_manually_added: false, monthly_status: 'new_hire', partial_month_reason: '入職', partial_month_event_date: null, partial_month_notes: null });
    const legacySame = await save(a.id, { monthly_status: 'new_hire', work_days: 20, partial_month_reason: '入職' });
    expect(legacySame.status(), await legacySame.text()).toBe(200); // 舊資料列、原因與狀態沒動：放行
    expect((await dbRow(a.id)).partial_month_event_date ?? null).toBeNull();
    const legacyChangedStatus = await save(a.id, { monthly_status: 'full_month', work_days: 31, partial_month_reason: '入職' });
    expect(legacyChangedStatus.status()).toBe(400); // 改了狀態：要補日期
    await forceRow(a.id, { is_manually_added: true, monthly_status: 'new_hire', partial_month_reason: '入職', partial_month_event_date: null });
    const manualNoDate = await save(a.id, { monthly_status: 'new_hire', work_days: 20, partial_month_reason: '入職' });
    expect(manualNoDate.status()).toBe(400); // 手動新增列：一律必填
    expect(await manualNoDate.text()).toContain('異動日期');
    await forceRow(a.id, { is_manually_added: false, monthly_status: 'full_month', partial_month_reason: null, partial_month_event_date: null });

    // 快速更新（只改天數、時數、備註）：白名單外的欄位（例如狀態、原因）會被忽略，不會被偷改
    const quickBefore = await dbRow(b.id);
    const quick = await postSave(admin, stores.ZT01, month, b.id, (await fresh(b.id)).updated_at, { work_days: 13, work_hours: 0, notes: '快速更新', monthly_status: 'resigned', partial_month_reason: '離職' });
    expect(quick.status(), await quick.text()).toBe(200);
    expect(await dbRow(b.id)).toMatchObject({ monthly_status: quickBefore.monthly_status, work_days: 13 });
    expect((await dbRow(b.id)).partial_month_reason ?? null).toBeNull();

    // 跨店支援：狀態可存、區塊 3；依異動重算不會把手動新增的支援列移走
    const sup = await save(b.id, { monthly_status: 'cross_store_support', work_days: 12 });
    expect(sup.status(), await sup.text()).toBe(200);
    expect(await dbRow(b.id)).toMatchObject({ monthly_status: 'cross_store_support', calculated_block: 3, work_days: 12 });
    const re = await admin.post('/api/workspace/monthly', { data: { action: 'recompute', store: stores.ZT01, month } });
    expect(re.status(), await re.text()).toBe(200);
    expect(await dbRow(b.id)).toMatchObject({ monthly_status: 'cross_store_support', work_days: 12 });

    // 非整月原因「跨店支援」（2026-12-13 C1、C2）：不要求異動日期；狀態必須是跨店支援，不論天數（滿月也一樣）；填了日期也不存
    const noDateOk = await save(b.id, { monthly_status: 'cross_store_support', work_days: 12, partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT02 12 天' });
    expect(noDateOk.status(), await noDateOk.text()).toBe(200);
    expect(await dbRow(b.id)).toMatchObject({ monthly_status: 'cross_store_support', partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT02 12 天', calculated_block: 3 });
    expect((await dbRow(b.id)).partial_month_event_date ?? null).toBeNull();
    const withDate = await save(b.id, { monthly_status: 'cross_store_support', work_days: 12, partial_month_reason: '跨店支援', partial_month_event_date: day(5), partial_month_notes: '支援 ZT02 12 天' });
    expect(withDate.status(), await withDate.text()).toBe(200);
    expect((await dbRow(b.id)).partial_month_event_date ?? null).toBeNull();
    expect(String((await dbRow(b.id)).partial_month_notes)).not.toMatch(/^\d\d\/\d\d/); // 沒有異動日期就不補 MM/DD
    const fullDays = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
    const fullBad = await save(b.id, { monthly_status: 'full_month', work_days: fullDays, partial_month_reason: '跨店支援' });
    expect(fullBad.status(), await fullBad.text()).toBe(400); // 滿月也不能整月在職加跨店支援原因
    expect(await fullBad.text()).toContain('跨店支援');
    const partBad = await save(b.id, { monthly_status: 'full_month', work_days: 10, partial_month_reason: '跨店支援' });
    expect(partBad.status()).toBe(400);
    expect(await dbRow(b.id)).toMatchObject({ monthly_status: 'cross_store_support', partial_month_reason: '跨店支援' });
    // 手動新增可帶跨店支援原因（不必填異動日期）
    const manual = await admin.post('/api/workspace/monthly/tools', { data: { op: 'manual', store: stores.ZT01, month, requestId: randomUUID(), employee: { employee_name: 'E2E 手動跨店', employee_code: staffCode('W'), position: '專員', monthly_status: 'cross_store_support', work_days: 9, work_hours: 0, partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT02 9 天' } } });
    expect(manual.status(), await manual.text()).toBe(200);
    const manualId = (await manual.json()).data.id as string;
    await registerFixtureRows(stores.ZT01, month);
    expect(await dbRow(manualId)).toMatchObject({ monthly_status: 'cross_store_support', partial_month_reason: '跨店支援', partial_month_notes: '支援 ZT02 9 天', is_manually_added: true, calculated_block: 3 });
    expect((await dbRow(manualId)).partial_month_event_date ?? null).toBeNull();
    // 手動新增：整月在職搭配跨店支援原因被擋；其他原因沒填日期仍被擋
    const manualBad = await admin.post('/api/workspace/monthly/tools', { data: { op: 'manual', store: stores.ZT01, month, requestId: randomUUID(), employee: { employee_name: 'E2E 手動錯', employee_code: staffCode('V'), position: '專員', monthly_status: 'full_month', work_days: fullDays, work_hours: 0, partial_month_reason: '跨店支援' } } });
    expect(manualBad.status()).toBe(400);
    const manualNoEventDate = await admin.post('/api/workspace/monthly/tools', { data: { op: 'manual', store: stores.ZT01, month, requestId: randomUUID(), employee: { employee_name: 'E2E 手動缺日期', employee_code: staffCode('U'), position: '專員', monthly_status: 'new_hire', work_days: 9, work_hours: 0, partial_month_reason: '入職' } } });
    expect(manualNoEventDate.status()).toBe(400);
  } finally {
    await admin.dispose();
  }
});

test('編輯頁：選非整月原因自動帶狀態、要填異動日期、不符顯示紅字', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  runIdOrThrow();
  const mobile = testInfo.project.name === 'mobile-390';
  const month = mobile ? W01B_MONTHS.e2eMobile : W01B_MONTHS.e2eDesktop;
  const admin: APIRequestContext = await apiAs('admin');
  try {
    const stores = await testStoreIds(admin, month);
    const code = staffCode('Z');
    await addManual(admin, stores.ZT01, month, { name: 'E2E 畫面原因', code, work_days: 20 });
    await ensureSummarySafe(admin, stores.ZT01, month);
    await registerFixtureRows(stores.ZT01, month);
    const ctx = await loginAs(browser, 'admin');
    try {
      const page = await ctx.newPage();
      await openNativeEditor(page, STORE_LABEL, month, code);
      const panel = page.locator('section.work-page:visible');
      await panel.locator('[name=work_days]').fill('20');
      const reason = panel.locator('[name=partial_month_reason]');
      await expect(reason.locator('option')).toHaveCount(10); // 請選擇 + 9 個原因（含跨店支援）
      await reason.selectOption('入職');
      await expect(panel.locator('[name=monthly_status]')).toHaveValue('new_hire');
      await expect(panel.locator('[name=partial_month_event_date]')).toBeVisible();
      await panel.locator('[name=monthly_status]').selectOption('full_month');
      await expect(panel.getByText(/應搭配狀態/)).toBeVisible();
      // 選原因「跨店支援」：自動帶狀態、不出現異動日期欄、說明欄提示支援門市與天數
      await reason.selectOption('跨店支援');
      await expect(panel.locator('[name=monthly_status]')).toHaveValue('cross_store_support');
      await expect(panel.locator('[name=partial_month_event_date]')).toHaveCount(0);
      await expect(panel.locator('[name=partial_month_notes]')).toHaveAttribute('placeholder', '例如：支援 0019 華興 6 天');
      // 本月狀態先選跨店支援、原因空白：自動帶出原因
      await reason.selectOption('');
      await panel.locator('[name=monthly_status]').selectOption('full_month');
      await panel.locator('[name=monthly_status]').selectOption('cross_store_support');
      await expect(reason).toHaveValue('跨店支援');
    } finally {
      await ctx.close();
    }
  } finally {
    await admin.dispose();
  }
});
