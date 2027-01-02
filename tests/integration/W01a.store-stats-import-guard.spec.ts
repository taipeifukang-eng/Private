// 門市統計匯入防呆與匯入紀錄（DEV 實機）。測試門市 ZT01～ZT03、久遠的過去月份（民國 90～91 年），測完清掉。
import { expect, test, type APIRequestContext } from '@playwright/test';
import * as XLSX from 'xlsx';
import { apiAs } from '../support/auth';
import { adminDb } from '../support/w06-fixtures';
import { testStoreIds } from '../support/w01a-fixtures';

test.describe.configure({ mode: 'serial' });
const PREV = '2001-12';
const MONTH = '2002-01'; // 跨年：上個月是 2001-12
const FILE = '91.1月匯入業務營業資訊.xlsx';
const CODES = ['ZT01', 'ZT02', 'ZT03'];
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let admin: APIRequestContext;
let ids: Record<string, string>;

const buffer = () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(CODES.map((code, i) => ({ 門市代號: code, 營業天數: 20, 毛利: 1000 + i, 總來客數: 100 + i }))), 's');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
};
const viaWorkspace = (name: string, month: string, extra: Record<string, string> = {}) =>
  admin.post('/api/workspace/monthly/tools', { multipart: { kind: 'stats', month, ...extra, file: { name, mimeType: MIME, buffer: buffer() } } });
const viaLegacy = (name: string, month: string, extra: Record<string, string> = {}) =>
  admin.post('/api/import-store-stats', { multipart: { yearMonth: month, ...extra, file: { name, mimeType: MIME, buffer: buffer() } } });
const summaries = async (month: string) => {
  const { data, error } = await adminDb().from('monthly_store_summary').select('store_id,total_gross_profit').eq('year_month', month).in('store_id', CODES.map((c) => ids[c]));
  if (error) throw new Error(error.message);
  return data || [];
};
const clean = async () => {
  await adminDb().from('monthly_store_summary').delete().in('year_month', [PREV, MONTH]).in('store_id', CODES.map((c) => ids[c]));
  await adminDb().from('store_stats_import_logs').delete().in('year_month', [PREV, MONTH]).overlaps('store_codes', CODES);
};

test.beforeAll(async () => {
  admin = await apiAs('admin');
  ids = await testStoreIds(admin, '2099-03');
  await clean();
});
test.afterAll(async () => {
  if (ids) await clean();
  await admin?.dispose();
});

test('檔名看不出月份、月份不符、月份未結束：兩個入口都擋，帶 confirmSame 也一樣', async () => {
  for (const send of [viaWorkspace, viaLegacy]) {
    for (const [name, month] of [['stats.xlsx', MONTH], ['90.12月匯入.xlsx', MONTH], ['188.1月匯入.xlsx', '2099-01']]) {
      const res = await send(name, month, { confirmSame: '1' });
      expect(res.status(), `${name} ${month}`).toBe(400);
      expect((await res.json()).error).toContain('整批未匯入');
    }
  }
  expect(await summaries(MONTH)).toHaveLength(0);
});

test('正常匯入寫紀錄，中文檔名不亂碼；下個月與上月相同須確認', async () => {
  const first = await viaWorkspace('90.12月匯入業務營業資訊.xlsx', PREV);
  expect(first.status(), await first.text()).toBe(200);

  const blocked = await viaWorkspace(FILE, MONTH);
  expect(blocked.status()).toBe(409);
  const body = await blocked.json();
  expect(body).toMatchObject({ code: 'SAME_AS_PREVIOUS', previousMonth: PREV, comparable: 3 });
  expect(body.stores.map((s: any) => s.storeCode).sort()).toEqual(CODES);
  expect(await summaries(MONTH)).toHaveLength(0);

  const confirmed = await viaWorkspace(FILE, MONTH, { confirmSame: '1' });
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  expect(await summaries(MONTH)).toHaveLength(3);

  const logs = await (await admin.get('/api/workspace/monthly/tools', { params: { op: 'importLogs', month: MONTH, store: ids.ZT01 } })).json();
  expect(logs.logs[0]).toMatchObject({ file_name: FILE, status: 'completed', success_count: 3, failed_count: 0, same_as_previous_confirmed: true });
  expect(logs.logs[0].actor_name).toBeTruthy();
  expect(logs.logs).toHaveLength(1); // 被擋下的不留紀錄
  const legacyLogs = await (await admin.get('/api/import-store-stats', { params: { yearMonth: PREV } })).json();
  expect(legacyLogs.logs[0]).toMatchObject({ file_name: '90.12月匯入業務營業資訊.xlsx', same_as_previous_confirmed: false });
});

test('沒有匯入權限：讀紀錄與匯入都 403', async () => {
  const other = await apiAs('store_manager');
  try {
    expect((await other.get('/api/workspace/monthly/tools', { params: { op: 'importLogs', month: MONTH, store: ids.ZT01 } })).status()).toBe(403);
    const res = await other.post('/api/workspace/monthly/tools', { multipart: { kind: 'stats', month: MONTH, file: { name: FILE, mimeType: MIME, buffer: buffer() } } });
    expect(res.status()).toBe(403);
    expect((await other.get('/api/import-store-stats', { params: { yearMonth: MONTH } })).status()).toBe(403);
  } finally {
    await other.dispose();
  }
});
