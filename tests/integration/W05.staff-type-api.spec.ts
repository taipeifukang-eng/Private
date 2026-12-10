import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import * as XLSX from 'xlsx';
import { apiAs } from '../support/auth';
import { createEmployee } from '../support/w05-fixtures';
import {
  XLSX_MIME, activeRow, createTempUnits, hqWorkbook, purgeStCodes, purgeTempUnits, realUnit, registerStCodes, rowsOf, stCode, stIds,
  type StIds, type TempUnits,
} from '../support/stype-fixtures';

// 員工管理「門市人員／總部人員」API 整合層（employee-staff-type-spec.md 第 3 節）：
//   GET 名冊回傳類別／門市名稱／單位標籤／orgUnits；POST 新增（預設 store、hq 帶單位）；編輯 GET／PUT（有帶才改、舊快照 409）；匯入總部範本預覽與儲存。
// 以系統管理員（人資權限）呼叫；員編 FKF8hh5x、單位用 DEV 既有單位與 STT-<runId>- 測試單位；測後清除。

const C = { a: stCode(0), b: stCode(1), c: stCode(2), d: stCode(3), e: stCode(4) };
const all = () => Object.values(C);
const SINCE = new Date().toISOString();

test.describe('W05 門市／總部分類（API）', () => {
  test.describe.configure({ mode: 'serial' });
  let admin: APIRequestContext;
  let st: StIds;
  let temp: TempUnits;
  let real: { id: string; code: string; name: string };
  const put = (data: Record<string, unknown>, expected: unknown) => admin.put('/api/workspace/employees/edit', { data: { requestId: randomUUID(), expected, data } });
  const editGet = async (code: string) => (await admin.get('/api/workspace/employees/edit', { params: { employee: code } })).json();
  const listOf = async () => (await (await admin.get('/api/workspace/employees')).json()) as any;
  const preview = async (buffer: Buffer, kind?: string) => {
    const multipart: Record<string, any> = { file: { name: 'stt.xlsx', mimeType: XLSX_MIME, buffer } };
    if (kind) multipart.kind = kind;
    const res = await admin.post('/api/workspace/employee-import', { multipart });
    return { status: res.status(), body: await res.json() };
  };

  test.beforeAll(async () => {
    admin = await apiAs('admin');
    st = await stIds();
    real = await realUnit();
    await purgeStCodes(all());
    await purgeTempUnits();
    temp = await createTempUnits();
  });
  test.afterAll(async () => {
    await registerStCodes(all()).catch(() => undefined);
    await purgeStCodes(all(), SINCE).catch(() => undefined);
    await purgeTempUnits().catch(() => undefined);
    await admin?.dispose();
  });

  test('POST 新增：預設門市；總部帶單位；門市時單位被忽略；錯誤類別與單位回 400', async () => {
    const store = await createEmployee(admin, { employee_code: C.a, employee_name: 'STT API 門市', current_position: '專員' });
    expect(store.status, JSON.stringify(store.body)).toBe(200);
    expect(store.body).toMatchObject({ staff_type: 'store', org_unit_id: null });
    const hq = await createEmployee(admin, { employee_code: C.b, employee_name: 'STT API 總部', current_position: '專員', staff_type: 'hq', org_unit_id: real.id });
    expect(hq.status, JSON.stringify(hq.body)).toBe(200);
    expect(hq.body).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    expect(await activeRow(C.b)).toMatchObject({ staff_type: 'hq', store_id: st.hq, org_unit_id: real.id });
    const storeWithUnit = await createEmployee(admin, { employee_code: C.c, employee_name: 'STT API 門市二', staff_type: 'store', org_unit_id: real.id });
    expect(storeWithUnit.status).toBe(200);
    expect((await activeRow(C.c)).org_unit_id).toBeNull();
    for (const [extra, label] of [[{ staff_type: 'boss' }, '類別錯誤'], [{ staff_type: 'hq', org_unit_id: 'not-a-uuid' }, '單位格式錯誤'], [{ staff_type: 'hq', org_unit_id: temp.company.id }, '公司層'], [{ staff_type: 'hq', org_unit_id: temp.inactive.id }, '停用單位'], [{ staff_type: 'hq', org_unit_id: randomUUID() }, '不存在單位']] as const) {
      const r = await createEmployee(admin, { employee_code: C.d, employee_name: 'STT API 錯誤', ...extra });
      expect(r.status, label).toBe(400);
    }
    expect((await rowsOf(C.d)).length).toBe(0);
  });

  test('GET 名冊：類別、門市名稱、單位標籤，orgUnits 只含有效且非公司層、依代碼排序', async () => {
    const body = await listOf();
    const byCode = new Map<string, any>(body.employees.map((e: any) => [e.employee_code, e]));
    expect(byCode.get(C.a)).toMatchObject({ staff_type: 'store', org_unit_id: null, org_unit_label: null });
    expect(byCode.get(C.b)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id, org_unit_label: `${real.code} ${real.name}` });
    expect(byCode.get(C.b).store_name).toContain('總部');
    const ids = body.orgUnits.map((u: any) => u.id);
    expect(ids).toContain(real.id);
    expect(ids).toContain(temp.active.id);
    expect(ids).not.toContain(temp.inactive.id);
    expect(ids).not.toContain(temp.company.id);
    const codes = body.orgUnits.map((u: any) => u.code);
    expect(codes).toEqual([...codes].sort((x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)));
    expect(body.orgUnits[0]).toEqual({ id: expect.any(String), code: expect.any(String), name: expect.any(String), label: `${body.orgUnits[0].code} ${body.orgUnits[0].name}` });
    // 每位員工都有類別，且只會是 store／hq
    expect(body.employees.every((e: any) => e.staff_type === 'store' || e.staff_type === 'hq')).toBe(true);
  });

  test('編輯 GET／PUT：快照含類別與單位；有帶才改；單位可清空；舊快照與過期快照 409；錯誤 400', async () => {
    const g = await editGet(C.a);
    expect(g.employee).toMatchObject({ staff_type: 'store', org_unit_id: null });
    expect(g.expected.masters[0]).toHaveProperty('staff_type');
    expect(g.expected.masters[0]).toHaveProperty('org_unit_id');
    expect(g.orgUnits.map((u: any) => u.id)).toContain(real.id);
    const base = { employee_code: C.a, employee_name: 'STT API 門市', current_position: '專員' };

    const toHq = await put({ ...base, staff_type: 'hq', org_unit_id: real.id }, g.expected);
    expect(toHq.status(), await toHq.text()).toBe(200);
    expect(await activeRow(C.a)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id });
    // 沒帶類別與單位：維持不變
    let g2 = await editGet(C.a);
    expect((await put({ ...base, employee_name: 'STT API 改名' }, g2.expected)).status()).toBe(200);
    expect(await activeRow(C.a)).toMatchObject({ staff_type: 'hq', org_unit_id: real.id, employee_name: 'STT API 改名' });
    // 只清單位
    g2 = await editGet(C.a);
    expect((await put({ ...base, employee_name: 'STT API 改名', org_unit_id: '' }, g2.expected)).status()).toBe(200);
    expect(await activeRow(C.a)).toMatchObject({ staff_type: 'hq', org_unit_id: null });
    // 錯誤
    g2 = await editGet(C.a);
    const nm = 'STT API 改名';
    expect((await put({ ...base, employee_name: nm, staff_type: 'boss' }, g2.expected)).status()).toBe(400);
    expect((await put({ ...base, employee_name: nm, org_unit_id: 'zzz' }, g2.expected)).status()).toBe(400);
    expect((await put({ ...base, employee_name: nm, org_unit_id: temp.company.id }, g2.expected)).status()).toBe(400);
    expect((await put({ ...base, employee_name: nm, org_unit_id: temp.inactive.id }, g2.expected)).status()).toBe(400);
    // hq → store：單位一律清空
    expect((await put({ ...base, employee_name: nm, staff_type: 'hq', org_unit_id: temp.active.id }, g2.expected)).status()).toBe(200);
    g2 = await editGet(C.a);
    expect((await put({ ...base, employee_name: nm, staff_type: 'store', org_unit_id: real.id }, g2.expected)).status()).toBe(200);
    expect(await activeRow(C.a)).toMatchObject({ staff_type: 'store', org_unit_id: null });
    // 舊快照（沒有 staff_type／org_unit_id 欄位）→ 409；已被別人改過的快照 → 409
    const g3 = await editGet(C.a);
    const old = JSON.parse(JSON.stringify(g3.expected));
    for (const m of old.masters) { delete m.staff_type; delete m.org_unit_id; }
    expect((await put({ ...base, employee_name: nm, staff_type: 'hq' }, old)).status()).toBe(409);
    expect((await put({ ...base, employee_name: nm, staff_type: 'hq' }, g3.expected)).status()).toBe(200);
    expect((await put({ ...base, employee_name: nm, staff_type: 'store' }, g3.expected)).status()).toBe(409);
  });

  test('匯入總部範本：預覽顯示單位、壞單位整批擋下、儲存寫入 0000／類別／單位；門市範本照舊', async () => {
    // 壞單位代碼
    const bad = await preview(hqWorkbook([[C.d, 'STT 匯入甲', '專員', '2090-01-01', 'NOPE-XYZ']]), 'hq');
    expect(bad.status).toBe(200);
    expect(bad.body.valid).toBe(false);
    expect(JSON.stringify(bad.body.errors)).toContain('單位代碼 NOPE-XYZ 不存在或已停用');
    // 公司層、停用單位同樣不存在
    for (const u of [temp.company, temp.inactive]) {
      const r = await preview(hqWorkbook([[C.d, 'STT 匯入甲', '專員', '2090-01-01', u.code]]), 'hq');
      expect(r.body.valid, u.code).toBe(false);
    }
    const good = await preview(hqWorkbook([[C.d, 'STT 匯入甲', '專員', '2090-01-01', real.code.toLowerCase()], [C.e, 'STT 匯入乙', '專員', '2090-01-01', '']]), 'hq');
    expect(good.status).toBe(200);
    expect(good.body.valid, JSON.stringify(good.body.errors)).toBe(true);
    expect(good.body.rows[0]).toMatchObject({ staff_type: 'hq', store_code: '0000', org_unit_code: real.code, org_unit_name: real.name });
    const saved = await admin.put('/api/workspace/employee-import', { data: { requestId: randomUUID(), rows: good.body.rows } });
    expect(saved.status(), await saved.text()).toBe(200);
    expect((await saved.json()).imported).toBe(2);
    expect(await activeRow(C.d)).toMatchObject({ staff_type: 'hq', store_id: st.hq, org_unit_id: real.id });
    expect(await activeRow(C.e)).toMatchObject({ staff_type: 'hq', store_id: st.hq, org_unit_id: null });
    // 儲存時被竄改類別 → 400
    const evil = await admin.put('/api/workspace/employee-import', { data: { requestId: randomUUID(), rows: [{ ...good.body.rows[0], staff_type: 'boss' }] } });
    expect(evil.status()).toBe(400);
    // 門市範本（沒帶 kind）：不帶 staff_type，欄位格式不變
    const sheet = XLSX.utils.aoa_to_sheet([['門市代號', '員編', '姓名', '職位', '到職日期'], ['ZT01', C.d, 'STT 重複', '專員', '2090-01-01']]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, '員工資料');
    const storePrev = await preview(Buffer.from(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })));
    expect(storePrev.status).toBe(200);
    expect(storePrev.body.rows[0].staff_type).toBeUndefined();
    expect(storePrev.body.valid).toBe(false); // 員編已存在且內容不同：不覆寫
  });
});
