// 補丁 188「初始化前不寫入每月名單」（DEV）。測試門市 ZT01／ZT02、保留月份 2099-08、測試員編 FKF7 範圍；
// 異動登錄的提示用真實本月（測試員編，不會寫出任何名單列）。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import * as XLSX from 'xlsx';
import { apiAs } from '../support/auth';
import { markInitialized, unmarkInitialized } from '../support/init-mark';
import { adminDb, adminUserId, insertHistory, purgeW06, seedMaster, w06Code } from '../support/w06-fixtures';
import { initOk, NOW_CUR, rowsOfStore, ztStores } from '../support/w06-bulk-init-fixtures';

test.describe.configure({ mode: 'serial' });
const MONTH = '2099-08';
// 匯入統計只收已結束的月份：2026-12 是唯一「已結束且需要初始化標記」又固定可用的月份；ZT01／ZT02 在該月的資料測完清掉。
const IMPORT_MONTH = '2026-12';
const IMPORT_FILE = '115.12月匯入業務營業資訊.xlsx';
const MESSAGE = '本月名單尚未初始化，請等總部於次月 1 號建立';
const CODE = w06Code('FKF', 31);
const NEW_CODE = w06Code('FKF', 32);
const MANUAL = w06Code('FKF', 33);
const OLD = w06Code('FKF', 34);
const BATCH = w06Code('FKF', 35);
const MOVER = w06Code('FKF', 36);
let admin: APIRequestContext;
let zt: Awaited<ReturnType<typeof ztStores>>;

const marks = async (month: string) => {
  const { data, error } = await adminDb().from('monthly_store_initializations').select('store_id').eq('year_month', month);
  if (error) throw new Error(error.message);
  return (data || []).map((r: any) => r.store_id);
};
const clean = async () => {
  await purgeW06([CODE, NEW_CODE, MANUAL, OLD, BATCH, MOVER], [zt.ZT01.id, zt.ZT02.id]);
  await adminDb().from('monthly_staff_status').delete().eq('employee_code', OLD).eq('year_month', '2026-11');
  await unmarkInitialized(adminDb(), [zt.ZT01.id, zt.ZT02.id], MONTH);
  await cleanImport();
};
const cleanImport = async () => {
  const ids = [zt.ZT01.id, zt.ZT02.id];
  await adminDb().from('monthly_store_summary').delete().in('store_id', ids).eq('year_month', IMPORT_MONTH);
  await adminDb().from('store_stats_import_logs').delete().eq('year_month', IMPORT_MONTH).overlaps('store_codes', ['ZT01', 'ZT02']);
  await unmarkInitialized(adminDb(), ids, IMPORT_MONTH);
};
const manual = () => admin.post('/api/workspace/monthly/tools', { data: { op: 'manual', store: zt.ZT01.id, month: MONTH, requestId: randomUUID(), employee: { employee_name: '初始化防護手動', employee_code: MANUAL, position: '專員', monthly_status: 'full_month', work_days: 31, work_hours: 0 } } });

test.beforeAll(async () => {
  admin = await apiAs('admin');
  zt = await ztStores();
  await clean();
  await seedMaster(CODE, '初始化防護到職', zt.ZT01.id);
  // 重現起因：本月只有月摘要（以前匯入統計就會被當成已初始化）。
  await markInitialized(adminDb(), zt.ZT01.id, MONTH);
  const { error } = await adminDb().from('monthly_store_summary').insert({ year_month: MONTH, store_id: zt.ZT01.id, total_employees: 0, confirmed_count: 0, store_status: 'pending' });
  if (error) throw new Error(error.message);
  await unmarkInitialized(adminDb(), zt.ZT01.id, MONTH);
});
test.afterAll(async () => {
  await clean();
  await admin?.dispose();
});

test('未初始化：異動成功但不建名單列', async () => {
  await insertHistory({ code: CODE, name: '初始化防護到職', store: zt.ZT01.id, type: 'onboarding', date: `${MONTH}-05` });
  const r = await adminDb().rpc('workspace_roster_recompute', { p_actor: adminUserId(), p_code: CODE, p_from_month: MONTH });
  expect(r.error).toBeNull();
  expect(r.data.created).toBe(0);
  expect(await rowsOfStore(zt.ZT01.id, MONTH)).toHaveLength(0);
});

test('未初始化：手動新增、送審、月摘要、支援時數、匯入、直接寫入都被擋', async () => {
  const page = await (await admin.get('/api/workspace/monthly', { params: { month: MONTH, store: zt.ZT01.id } })).json();
  expect(page.meta.initialized).toBe(false);
  for (const res of [
    await manual(),
    await admin.post('/api/workspace/monthly', { data: { action: 'submit', store: zt.ZT01.id, month: MONTH } }),
    await admin.post('/api/workspace/monthly/tools', { data: { op: 'stats', store: zt.ZT01.id, month: MONTH, version: page.meta.version, updates: { total_staff_count: 1, admin_staff_count: 0, newbie_count: 0, business_days: 1, total_gross_profit: 0, total_customer_count: 0, prescription_addon_only_count: 0 } } }),
    await admin.post('/api/workspace/monthly/tools', { data: { op: 'supportHours', store: zt.ZT01.id, month: MONTH, version: page.meta.version, updates: { support_to_other_stores_hours: 1, support_from_other_stores_hours: 0 } } }),
  ]) {
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe(MESSAGE);
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ 門市代號: 'ZT01', 營業天數: 20 }, { 門市代號: 'ZT02', 營業天數: 20 }]), 'A');
  await markInitialized(adminDb(), zt.ZT02.id, IMPORT_MONTH); // 一間已初始化、一間沒有：整批不匯入
  const imported = await admin.post('/api/workspace/monthly/tools', { multipart: { kind: 'stats', month: IMPORT_MONTH, file: { name: IMPORT_FILE, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) } } });
  expect(imported.status()).toBe(409);
  const message = (await imported.json()).error as string;
  expect(message).toContain('整批未匯入');
  expect(message).toContain('ZT01');
  expect(message).not.toContain('ZT02');
  const { data: zt02 } = await adminDb().from('monthly_store_summary').select('id').eq('store_id', zt.ZT02.id).eq('year_month', IMPORT_MONTH);
  expect(zt02).toHaveLength(0);
  await unmarkInitialized(adminDb(), zt.ZT02.id, IMPORT_MONTH);

  const direct = await adminDb().from('monthly_staff_status').insert({ year_month: MONTH, store_id: zt.ZT01.id, employee_code: MANUAL, employee_name: 'x', position: '專員', employment_type: 'full_time', monthly_status: 'full_month', total_days_in_month: 31, status: 'draft' });
  expect(direct.error?.message).toContain('WORKSPACE_NOT_INITIALIZED');
  const rpc = await adminDb().rpc('workspace_save_monthly_summary', { p_store: zt.ZT01.id, p_month: MONTH, p_updates: {}, p_version: null });
  expect(rpc.error?.message).toContain('WORKSPACE_NOT_INITIALIZED');
});

test('預覽不留標記；單店初始化預覽也不留', async () => {
  const dry = await initOk({ month: MONTH, store: zt.ZT01.id, dryRun: true, now: NOW_CUR });
  expect(dry.store.class).not.toBe('error');
  await unmarkInitialized(adminDb(), zt.ZT02.id, '2099-07'); // 同一輪前面的全門市初始化測試會留下這個月份的標記
  const batch = await adminDb().rpc('workspace_roster_preview_batch', {
    p_actor: adminUserId(), p_month: MONTH, p_stores: [zt.ZT01.id],
    p_seed: [{ year_month: '2099-07', store_id: zt.ZT02.id, employee_code: OLD, employee_name: '種子', position: '專員', employment_type: 'full_time', is_pharmacist: false, monthly_status: 'full_month', work_days: 31, total_days_in_month: 31, work_hours: 0, status: 'draft', is_dual_position: false, has_manager_bonus: false, is_supervisor_rotation: false, is_manually_added: false }],
  });
  expect(batch.error).toBeNull();
  expect(batch.data.seeded_rows).toBe(1);
  expect((batch.data.init.stores as any[])[0].class).not.toBe('error');
  const month = await adminDb().rpc('workspace_roster_preview_month', { p_actor: adminUserId(), p_month: MONTH, p_store: zt.ZT01.id, p_chain: false });
  expect(month.error).toBeNull();
  expect((month.data.init.stores as any[])[0].class).not.toBe('error');
  expect(await marks(MONTH)).not.toContain(zt.ZT01.id);
  expect(await marks('2099-07')).not.toContain(zt.ZT02.id);
  expect(await rowsOfStore(zt.ZT02.id, '2099-07')).toHaveLength(0);
});

test('初始化後：帶入先前登錄的異動，手動新增與送審恢復正常', async () => {
  const done = await initOk({ month: MONTH, store: zt.ZT01.id, now: NOW_CUR });
  expect(done.store.class).not.toBe('error');
  expect(await marks(MONTH)).toContain(zt.ZT01.id);
  const rows = await rowsOfStore(zt.ZT01.id, MONTH);
  expect(rows.map((r) => r.employee_code)).toContain(CODE);
  expect((await manual()).status()).toBe(200);
  const submit = await admin.post('/api/workspace/monthly', { data: { action: 'submit', store: zt.ZT01.id, month: MONTH, skipChecks: true } });
  expect(submit.status()).toBe(200);
});

test('2026-11 以前照舊：不需要標記', async () => {
  const { error } = await adminDb().from('monthly_staff_status').insert({ year_month: '2026-11', store_id: zt.ZT02.id, employee_code: OLD, employee_name: '舊月份', position: '專員', employment_type: 'full_time', monthly_status: 'full_month', total_days_in_month: 30, status: 'draft' });
  expect(error).toBeNull();
  expect(await marks('2026-11')).toHaveLength(0);
});

test('異動登錄頁：本月未初始化時回提示', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
  await unmarkInitialized(adminDb(), zt.ZT01.id, today.slice(0, 7));
  const rows = [{ employee_code: NEW_CODE, employee_name: '初始化防護提示', store_id: zt.ZT01.id, movement_type: 'onboarding', onboarding_is_pharmacist: false, birthday: '1990-01-01', position: '', newbie_level: '', effective_date: today, notes: '', from_store_id: '', to_store_id: '' }];
  const checked = await (await admin.post('/api/workspace/movement-validation', { data: { rows } })).json();
  expect(checked.errors || []).toEqual([]);
  const res = await admin.post('/api/workspace/movement-submit', { data: { rows: checked.rows, version: checked.version, requestId: randomUUID() } });
  const body = await res.json();
  expect(res.status(), JSON.stringify(body)).toBe(200);
  expect(body.initNotice).toBe(`${today.slice(0, 7)} 名單尚未初始化，這筆異動會在初始化時自動帶入`);
  const { data } = await adminDb().from('monthly_staff_status').select('id').eq('employee_code', NEW_CODE);
  expect(data).toHaveLength(0);
});

test('舊版批次異動、異動日期修改：未初始化月份照常成功並提示', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
  const ym = today.slice(0, 7);
  await unmarkInitialized(adminDb(), zt.ZT01.id, ym);
  const notice = `${ym} 名單尚未初始化，這筆異動會在初始化時自動帶入`;

  const batch = await admin.post('/api/employee-movements/batch', { data: { movements: [{ employee_code: BATCH, employee_name: '初始化防護批次', store_id: zt.ZT01.id, movement_type: 'onboarding', onboarding_is_pharmacist: false, birthday: '1990-01-01', position: '', newbie_level: '', effective_date: today, notes: '', from_store_id: '', to_store_id: '' }] } });
  const body = await batch.json();
  expect(batch.status(), JSON.stringify(body)).toBe(200);
  expect(body.message).toContain(notice);

  const { data: history, error } = await adminDb().from('employee_movement_history').select('id').eq('employee_code', BATCH);
  expect(error).toBeNull();
  expect(history).toHaveLength(1);
  // 改成本月 1 號（若今天就是 1 號，先以舊版改到上月底再改回，確保日期真的有變）。
  const first = `${ym}-01`;
  const moved = today === first ? new Date(Date.parse(`${first}T00:00:00Z`) - 86400000).toISOString().slice(0, 10) : first;
  for (const url of [`/api/employee-movements/${history![0].id}`, `/api/workspace/employee-movements/${history![0].id}`]) {
    const date = url.includes('workspace') ? today : moved;
    const res = await admin.patch(url, { data: { employee_name: '初始化防護批次', movement_date: date, notes: '' } });
    const edited = await res.json();
    expect(res.status(), JSON.stringify(edited)).toBe(200);
    expect(edited.message).toContain('名單尚未初始化');
  }
  const { data } = await adminDb().from('monthly_staff_status').select('id').eq('employee_code', BATCH);
  expect(data).toHaveLength(0);
});

test('匯入門市統計：停用門市不擋整批，只略過那一列', async () => {
  const { error } = await adminDb().from('stores').update({ is_active: false }).eq('id', zt.ZT02.id);
  expect(error).toBeNull();
  try {
    await markInitialized(adminDb(), zt.ZT01.id, IMPORT_MONTH);
    await unmarkInitialized(adminDb(), zt.ZT02.id, IMPORT_MONTH);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ 門市代號: 'ZT01', 營業天數: 20 }, { 門市代號: 'ZT02', 營業天數: 20 }]), 'A');
    const res = await admin.post('/api/workspace/monthly/tools', { multipart: { kind: 'stats', month: IMPORT_MONTH, file: { name: IMPORT_FILE, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) } } });
    const body = await res.json();
    expect(res.status(), JSON.stringify(body)).toBe(200);
    expect(JSON.stringify(body)).toContain('總部與停用門市不建立每月名單');
    const { data } = await adminDb().from('monthly_store_summary').select('id').eq('store_id', zt.ZT02.id).eq('year_month', IMPORT_MONTH);
    expect(data).toHaveLength(0);
  } finally {
    await adminDb().from('stores').update({ is_active: true }).eq('id', zt.ZT02.id);
    await cleanImport();
  }
});

test('2026-12 是第一個需要標記的月份', async () => {
  const r = await adminDb().rpc('workspace_month_initialized', { p_store: zt.ZT02.id, p_month: '2026-12' });
  expect(r.error).toBeNull();
  expect(r.data).toBe(false);
  const prev = await adminDb().rpc('workspace_month_initialized', { p_store: zt.ZT02.id, p_month: '2026-11' });
  expect(prev.data).toBe(true);
});

test('舊版調店確認、生效日更正：未初始化月份照常成功並提示', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
  const ym = today.slice(0, 7);
  await unmarkInitialized(adminDb(), [zt.ZT01.id, zt.ZT02.id], ym);
  await seedMaster(MOVER, '初始化防護調店', zt.ZT01.id);
  const created = await adminDb().from('store_transfer_requests').insert({ employee_code: MOVER, employee_name: '初始化防護調店', from_store_id: zt.ZT01.id, to_store_id: zt.ZT02.id, status: 'pending', created_by: adminUserId(), notes: '' }).select('id').single();
  expect(created.error).toBeNull();
  const id = created.data!.id;

  const confirmed = await admin.post(`/api/store-transfer-requests/${id}/confirm`, { data: { effective_date: today } });
  const body = await confirmed.json();
  expect(confirmed.status(), JSON.stringify(body)).toBe(200);
  expect(body.message).toContain('名單尚未初始化');

  const other = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const fixed = await admin.patch(`/api/store-transfer-requests/${id}/effective-date`, { data: { effective_date: other, reason: '測試更正' } });
  const result = await fixed.json();
  expect(fixed.status(), JSON.stringify(result)).toBe(200);
  expect(result.message).toContain('名單尚未初始化');
  const { data } = await adminDb().from('monthly_staff_status').select('id').eq('employee_code', MOVER);
  expect(data).toHaveLength(0);
});
