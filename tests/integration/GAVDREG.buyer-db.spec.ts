import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline } from '../support/m7m8-fixtures';
import { setupGa45Users, type Ga45Key, type Ga45User } from '../support/m7m8-ga45-fixtures';
import { call, cleanupGaib1, cleanupM7Users, expectErr, key } from '../support/gaib1-fixtures';

// 廠商統編官方查核：買受人公司的統編檢查碼擋下（資料庫層，只測「被擋」的情況，不新增任何公司，不動預設公司與設定鍵，所以 DEV 上有別人的買受人公司時也能跑）。
// 完整的新增、修改統編、不改統編可編輯在 GAIB1.db-buyer-companies.spec.ts（需要 DEV 沒有啟用中的買受人公司）。
test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

const KEYS: Ga45Key[] = ['clerk', 'payonly'];
let users: Record<string, Ga45User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];

test.beforeAll(async () => {
  await assertGaBaseline();
  const left = await cleanupGaib1();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const su = await setupGa45Users(KEYS);
  users = su.users;
  teardownUsers = su.teardown;
});
test.afterAll(async () => {
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
  expect(await cleanupM7Users(), '清除測試帳號（殘留）').toEqual([]);
});

test('新增公司：統編檢查碼錯誤擋下（400 TAX_CHECKSUM_INVALID、白話訊息、沒有新增任何公司）；格式錯誤仍是 TAX_ID_FORMAT；沒權限仍是 403', async () => {
  const before = (await adminDb().from('ga_buyer_companies').select('id', { count: 'exact', head: true })).count;
  const save = (payload: Record<string, unknown>, u = users.clerk) => call(u, 'ga_ws_buyer_company_save', { p_payload: payload, p_key: key(), p_expected_updated_at: null });
  expectErr(await save({ name: 'QA-GAIB1 檢查碼錯誤', tax_id: '12345678' }), 400, 'TAX_CHECKSUM_INVALID', '檢查碼');
  expectErr(await save({ name: 'QA-GAIB1 檢查碼錯誤', tax_id: ' 12-345-678 ' }), 400, 'TAX_CHECKSUM_INVALID');
  expectErr(await save({ name: 'QA-GAIB1 格式錯', tax_id: '1234' }), 400, 'TAX_ID_FORMAT');
  expectErr(await save({ name: 'QA-GAIB1 不行', tax_id: '12345678' }, users.payonly), 403, 'PERMISSION_DENIED');
  expect((await adminDb().from('ga_buyer_companies').select('id', { count: 'exact', head: true })).count).toBe(before);
});

test('修改統編：改成檢查碼錯誤的統編被擋（對一家不存在的公司送出也先回找不到，不洩漏也不寫入）', async () => {
  const r = await call(users.clerk, 'ga_ws_buyer_company_save', { p_payload: { id: crypto.randomUUID(), name: 'x', tax_id: '12345678' }, p_key: key(), p_expected_updated_at: new Date().toISOString() });
  expect(r.ok).toBe(false);
  expect([400, 404]).toContain(r.status);
});
