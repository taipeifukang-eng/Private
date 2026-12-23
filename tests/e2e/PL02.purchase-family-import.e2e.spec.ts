import { expect, test } from '@playwright/test';
import { apiAs, loginAs } from '../support/auth';
import { adminDb } from '../support/w05-fixtures';
import { collectErrors, noPageOverflow, openNativePage, panel, posBuffer, PURCHASE_TITLE, xlsxFile, type PosRow } from '../support/p01-fixtures';

// 補丁 174：親屬卡歸戶、關係戶分類、匯入核對。只用保留月份 2099-01（桌機）／2099-07（手機）與測試門市 ZT01，測前測後清除。
const API = '/api/workspace/employee-purchases';
const CODE = 'FKF59911', CARD = 'FKFFP59911', ORPHAN = 'FKFFP59912', RELATION = 'FKRS9901';

async function purge(month: string) {
  const db = adminDb();
  for (const r of [
    await db.from('employee_purchase_sales').delete().eq('year_month', month).eq('store_code', 'ZT01'),
    await db.from('employee_purchase_import_batches').delete().eq('year_month', month).like('file_name', 'pl02-%'),
    await db.from('store_employees').delete().eq('employee_code', CODE).eq('employee_name', 'ZT親屬測試'),
  ]) if (r.error) throw new Error(r.error.message);
}
const row = (month: string, i: number, member: string, name: string, amount: number, store = 'ZT01'): PosRow => ({
  store, date: `${month}-${String((i % 28) + 1).padStart(2, '0')} 10:00`, seq: `ZTPL2-${i}`, member, name, product: `P${i}`, productName: `測試品${i}`, qty: 1, profit: 1, amount,
});
const base = (month: string) => [row(month, 1, CODE, 'ZT親屬測試', 100), row(month, 2, CARD, '(親)ZT眷屬', 40), row(month, 3, ORPHAN, '(親)ZT無主', 5), row(month, 4, RELATION, 'ZT房東', 1000), row(month, 5, 'ZTX-NO', 'ZT未比對', 7)];

test('親屬歸戶、跳過列確認、筆數核對、失敗保留原資料', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const mobile = info.project.name === 'mobile-390', month = mobile ? '2099-07' : '2099-01';
  await purge(month);
  const db = adminDb(), api = await apiAs('admin');
  const send = (rows: PosRow[], name: string, allow = false) => api.post(`${API}/import`, { multipart: { file: xlsxFile(posBuffer(rows), `pl02-${name}.xlsx`), ...(allow ? { allow_skipped: '1' } : {}) }, timeout: 180_000 });
  const count = async () => (await db.from('employee_purchase_sales').select('id', { count: 'exact', head: true }).eq('year_month', month)).count;
  const batches = async () => (await db.from('employee_purchase_import_batches').select('id', { count: 'exact', head: true }).eq('year_month', month)).count;
  try {
    const { data: store } = await db.from('stores').select('id').eq('store_code', 'ZT01').single();
    const added = await db.from('store_employees').insert({ employee_code: CODE, employee_name: 'ZT親屬測試', store_id: store!.id, position: '專員', employment_type: 'full_time', start_date: '2026-01-01', current_position: '專員', is_active: true });
    expect(added.error?.message).toBeUndefined();

    // 有列無法匯入：先回報，不寫入
    const bad = [...base(month), row(month, 6, CODE, 'ZT親屬測試', 12, 'ZZ999')];
    const ask = await send(bad, 'ask');
    expect(ask.status()).toBe(409);
    expect(await ask.json()).toMatchObject({ needs_confirm: true, skipped: 1, skipped_amount: 12, importable: 5, skipped_rows: [{ row: 8, amount: 12 }] });
    expect([await count(), await batches()]).toEqual([0, 0]);

    const ok = await send(bad, 'ok', true);
    expect(ok.status(), await ok.text()).toBe(200);
    expect(await ok.json()).toMatchObject({ imported: 5, matched: 1, family: 1, relation: 1, unmatched: 2, skipped: 1 });
    const view = await (await api.get(API, { params: { year_month: month } })).json();
    expect(view).toMatchObject({ total_count: 5, total_amount: 1152, matched_count: 1, family_count: 1, relation_count: 1, unmatched_count: 2, import_mismatch: null });
    expect(view.rows.find((r: any) => r.employee_code === CODE)).toMatchObject({ self_amount: 100, family_amount: 40, total_amount: 140, purchase_count: 2 });
    expect(view.rows.find((r: any) => r.employee_code === ORPHAN)).toMatchObject({ employee_position: '親屬（找不到員工）', recognized_store_code: '' });
    const detail = await (await api.get(`${API}/employee-details`, { params: { year_month: month, employee_code: CODE } })).json();
    expect(detail.details.map((d: any) => [d.buyer, d.total_amount]).sort()).toEqual([['family', 40], ['self', 100]]);

    // 資料庫核對筆數與金額：不符就整筆取消，原資料與匯入紀錄都不變
    const saved = await db.from('employee_purchase_sales').select('store_id,store_code,sale_date,member_code,quantity,gross_profit,unit_price,unit_cost,cash_discount,total_amount,total_cost,price_discount_amount,match_status').eq('year_month', month);
    for (const [n, amount] of [[6, 1152], [5, 9999]]) {
      const r = await db.rpc('employee_purchase_replace_month', { p_batch: { id: crypto.randomUUID(), year_month: month, file_name: 'pl02-bad.xlsx', row_count: n, matched_count: 0, unmatched_count: 0, total_amount: amount }, p_rows: saved.data });
      expect(r.error?.message).toContain('筆數或金額不符');
    }
    expect([await count(), await batches()]).toEqual([5, 1]);

    if (!mobile) {
      // 真實大小：4,600 筆一次換掉；兩份同時匯入時不會混在一起
      const big = Array.from({ length: 4600 }, (_, i) => row(month, i + 10, CODE, 'ZT親屬測試', 1));
      const t0 = Date.now();
      const r = await send(big, 'big');
      expect(r.status(), await r.text()).toBe(200);
      console.log(`4,600 筆匯入 ${Date.now() - t0} ms`);
      expect(await count()).toBe(4600);
      const both = await Promise.all([send(base(month), 'a'), send(base(month).slice(0, 3), 'b')]);
      expect(both.map((x) => x.status())).toEqual([200, 200]);
      const after = await (await api.get(API, { params: { year_month: month } })).json();
      expect([3, 5]).toContain(after.total_count);
      const again = await send(base(month), 'again');
      expect(again.status()).toBe(200);
    }

    // 畫面
    const ctx = await loginAs(browser, 'admin');
    const page = await ctx.newPage();
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 });
    const errors = collectErrors(page);
    await openNativePage(page, PURCHASE_TITLE);
    const p = panel(page);
    const query = async () => { await p.getByLabel('月份').fill(month); await p.getByRole('button', { name: '查詢員購' }).click(); await expect(p.getByText(`顯示 ${month}`)).toBeVisible({ timeout: 40_000 }); };
    await query();
    const cells = p.locator('.module-table tbody tr', { hasText: 'ZT親屬測試' }).locator('td');
    await expect(cells.nth(5)).toHaveText('100');
    await expect(cells.nth(6)).toHaveText('40');
    await expect(cells.nth(7)).toHaveText('140');
    await expect(p.getByTestId('import-mismatch')).toHaveCount(0);
    expect(await noPageOverflow(page)).toBe(true);
    await page.screenshot({ path: `tests/reports/pl02-${info.project.name}.png`, fullPage: mobile });
    await p.locator('.position-grid button', { hasText: '親屬' }).first().click();
    await expect(p.locator('.totals')).toContainText('40');

    // 確認視窗：按取消不會寫入
    await p.getByRole('button', { name: '匯入 POS Excel' }).click();
    const imp = page.getByRole('dialog', { name: '匯入 POS Excel' });
    await imp.locator('input[type=file]').setInputFiles(xlsxFile(posBuffer(bad), 'pl02-ui.xlsx'));
    await imp.getByLabel(/我確認以此檔案覆蓋/).check();
    await imp.getByRole('button', { name: '匯入並覆蓋銷售月份資料' }).click();
    await expect(imp.getByTestId('import-skipped')).toContainText('有 1 列無法匯入，金額共 12', { timeout: 60_000 });
    expect(await noPageOverflow(page)).toBe(true);
    await page.screenshot({ path: `tests/reports/pl02-skip-${info.project.name}.png` });
    await imp.getByRole('button', { name: '取消匯入' }).click();
    await expect(p.getByText('已取消匯入，原本的資料沒有變更')).toBeVisible();
    expect(await count()).toBe(5);

    // 少了一筆 → 紅色提醒
    const del = await db.from('employee_purchase_sales').delete().eq('year_month', month).eq('member_code', RELATION);
    expect(del.error).toBeNull();
    await query();
    await expect(p.getByTestId('import-mismatch')).toContainText('這個月存了 4 筆（152 元），最後匯入的檔案是 5 筆（1,152 元）', { timeout: 40_000 });
    await page.screenshot({ path: `tests/reports/pl02-mismatch-${info.project.name}.png` });
    expect(errors, errors.join('\n')).toEqual([]);
    await ctx.close();
  } finally {
    await api.dispose();
    await purge(month);
    expect([await count(), await batches()]).toEqual([0, 0]);
  }
});
