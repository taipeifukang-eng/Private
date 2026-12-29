import { randomBytes } from 'node:crypto';
import { expect, request as playwrightRequest, test, type APIRequestContext } from '@playwright/test';
import XLSX from 'xlsx';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { PG_REGIONS, adminDb, adminUserId, pgCode, pgPurge, pgRows, pgStores, pgVersion, type PgStore } from '../support/pg-fixtures';

// 藥師服務保證金 API（app/api/workspace/pharmacist-guarantee）：四種權限各動作允許／403、管理員沒勾碼 403、確認金額不符 409、
// Origin 檢查、檔案路徑防護、假資料匯入預覽與寫入、超過 1000 列的分頁。
// DEV 的 ZT 門市沒有地址，本檔暫時給 ZT01（台北市）、ZT02（高雄市）地址，測完還原；員編一律 ZTTPG。
const EMAIL_PREFIX = 'pg03-test-';
const BASE = '/api/workspace/pharmacist-guarantee';
const NONE = '00000000-0000-4000-8000-000000000000';
const ROLES = ['view', 'edit', 'confirm', 'admin'] as const;
type Role = (typeof ROLES)[number];

async function cleanupUsers() {
  const db = adminDb();
  for (let page = 1; page <= 5; page++) {
    const r = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (r.error) break;
    for (const u of r.data.users || []) {
      if (u.email?.startsWith(EMAIL_PREFIX) && u.email.endsWith('@example.test')) {
        await db.from('user_roles').delete().eq('user_id', u.id);
        await db.auth.admin.deleteUser(u.id);
      }
    }
    if ((r.data.users || []).length < 200) break;
  }
}
async function login(key: Role): Promise<APIRequestContext> {
  const db = adminDb();
  const email = `${EMAIL_PREFIX}${key}@example.test`;
  const password = `${randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `PG03 ${key}` } });
  if (created.error) throw new Error(`建立帳號失敗：${created.error.message}`);
  const id = created.data.user.id;
  await db.from('profiles').update({ role: 'member' }).eq('id', id);
  const role = await db.from('roles').select('id').eq('code', `vue_workspace_pg_${key}`).single();
  if (role.error) throw new Error(`DEV 缺少角色 vue_workspace_pg_${key}：${role.error.message}`);
  const ur = await db.from('user_roles').insert({ user_id: id, role_id: role.data.id, is_active: true });
  if (ur.error) throw new Error(`指派角色失敗：${ur.error.message}`);
  const ctx = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, extraHTTPHeaders: { Origin: TEST_ORIGIN } });
  const res = await ctx.post('/api/workspace/login', { data: { email, password } });
  if (!res.ok()) throw new Error(`登入失敗（HTTP ${res.status()}）`);
  return ctx;
}
async function cleanupPeople() {
  const db = adminDb();
  for (const t of ['employee_movement_history', 'store_employees']) {
    const r = await db.from(t).delete().like('employee_code', 'ZTTPG%');
    if (r.error) throw new Error(`清除 ${t} 失敗：${r.error.message}`);
  }
}
async function addPharmacist(n: number, store: PgStore) {
  const r = await adminDb().from('store_employees').insert({
    employee_code: pgCode(n), employee_name: `測試藥師${n}`, store_id: store.id, employment_type: 'full_time', is_pharmacist: true, is_active: true, position: '藥師',
  });
  if (r.error) throw new Error(`建立測試藥師失敗：${r.error.message}`);
}
async function addResignation(n: number, store: PgStore, date: string) {
  const r = await adminDb().from('employee_movement_history').insert({
    employee_code: pgCode(n), employee_name: `測試藥師${n}`, store_id: store.id, movement_type: 'resignation', movement_date: date, created_by: adminUserId(),
  });
  if (r.error) throw new Error(`寫入離職異動失敗：${r.error.message}`);
}
async function expectStatus(res: { status(): number; text(): Promise<string> }, status: number, label = '') {
  expect(res.status(), `${label} ${res.status() === status ? '' : await res.text()}`).toBe(status);
}

/** 與舊表版面相同的假資料：60 人 × 19 個月（超過 1000 列）、一位離職缺解約紀錄、一位續約後歸零。 */
function importFile() {
  const months = Array.from({ length: 19 }, (_, i) => {
    const n = 2025 * 12 + 4 + i;
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
  });
  const serial = (d: string) => Date.parse(d) / 86400_000 + 25569;
  const header = [
    ['員工資訊', '', '', '', '', '', ...months.map((m, i) => (i === 0 || m.endsWith('-01') ? `${m.slice(0, 4)}年` : ''))],
    ['部門', '員工工號', '姓名', '到職日', '起始簽約紀錄', '離職日', ...months.map((m) => `${Number(m.slice(5))}月`)],
  ];
  const row = (code: string, period: string, amounts: (number | string)[], leave?: string) =>
    ['901甲北', code, `假名${code}`, serial('2024-01-01'), period, leave ? serial(leave) : '', ...months.map((_, i) => amounts[i] ?? '')];
  const sheet = (rows: unknown[][]) => XLSX.utils.aoa_to_sheet([...header, ...rows]);
  const many = Array.from({ length: 60 }, (_, i) => row(pgCode(100 + i), '202505-202704', months.map(() => 7000)));
  many.push(row(pgCode(901), '202505-202704', months.map((m) => (m === '2026-11' ? 0 : 7000))));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet([]), '1年');
  XLSX.utils.book_append_sheet(wb, sheet(many), '2年');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['追款確認清單'], ['員工工號', '姓名', '部門', '到職日', '離職日', '應退還簽約金額', '返還確認']]), '解約紀錄');
  XLSX.utils.book_append_sheet(wb, sheet([row(pgCode(902), '202608-202707', months.map((m) => (m === '2026-08' ? 5000 : '')), '2026-09-30')]), '離職轉約異動清單');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
const xlsxPart = (buffer: Buffer) => ({ name: 'fake.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
const PDF = { name: '合約.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n測試\n%%EOF') };

test.describe('PG03 藥師服務保證金（API）', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });
  let A: PgStore, B: PgStore;
  const api = {} as Record<Role, APIRequestContext>;
  let adminApi: APIRequestContext, deniedApi: APIRequestContext;
  let addresses: { id: string; address: string | null }[] = [];

  const overview = async (who: Role = 'view', month?: string) => {
    const res = await api[who].get(`${BASE}${month ? `?month=${month}` : ''}`);
    await expectStatus(res, 200, 'overview');
    return res.json();
  };
  const send = async (who: Role, method: 'post' | 'patch' | 'delete', path: string, data: Record<string, unknown>, status = 200) => {
    const res = await api[who][method](`${BASE}/${path}`, { data: { version: await pgVersion(), ...data } });
    await expectStatus(res, status, `${who} ${method} ${path}`);
    return res.json();
  };

  test.beforeAll(async () => {
    ({ a: A, b: B } = await pgStores());
    await cleanupUsers();
    await pgPurge();
    await cleanupPeople();
    const before = await adminDb().from('stores').select('id,address').in('id', [A.id, B.id]);
    addresses = before.data || [];
    await adminDb().from('stores').update({ address: '臺北市測試路 1 號' }).eq('id', A.id);
    await adminDb().from('stores').update({ address: '高雄市測試路 2 號' }).eq('id', B.id);
    for (const n of [1, 2, 3]) await addPharmacist(n, A);
    for (const role of ROLES) api[role] = await login(role);
    adminApi = await apiAs('admin');
    deniedApi = await apiAs('denied');
  });
  test.afterAll(async () => {
    await Promise.all([...Object.values(api), adminApi, deniedApi].map((c) => c?.dispose()));
    await pgPurge().catch(() => undefined);
    await cleanupPeople().catch(() => undefined);
    for (const s of addresses) await adminDb().from('stores').update({ address: s.address }).eq('id', s.id);
    await cleanupUsers().catch(() => undefined);
  });

  test('未登入 401；管理員沒勾碼與一般角色全部 403；session 與導覽', async () => {
    const anon = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN });
    try {
      await expectStatus(await anon.get(BASE), 401);
    } finally {
      await anon.dispose();
    }
    for (const who of [adminApi, deniedApi]) {
      for (const p of ['', `/contracts/${NONE}`, '/employees?q=a', '/months/2026-01/export', `/files?path=uploads/${NONE}/${NONE}.pdf`]) await expectStatus(await who.get(BASE + p), 403, p);
      for (const p of ['quote', 'contracts', 'adjustments', 'rates', `months/2026-01/confirm`, `months/2026-01/unlock`, `refunds/${NONE}/step`]) await expectStatus(await who.post(`${BASE}/${p}`, { data: {} }), 403, p);
      for (const p of ['files', 'import/preview', 'import/commit']) await expectStatus(await who.post(`${BASE}/${p}`, { multipart: { file: PDF } }), 403, p);
    }
    const s = await (await adminApi.get('/api/workspace/session')).json();
    expect([s.capabilities.pharmacistGuarantee, s.capabilities.pharmacistManagement, s.capabilities.pharmacists]).toEqual([false, true, true]);
    for (const role of ROLES) {
      const me = await (await api[role].get('/api/workspace/session')).json();
      expect([me.capabilities.pharmacistGuarantee, me.capabilities.pharmacistManagement, me.capabilities.pharmacists], role).toEqual([true, false, true]);
      expect(me.navigation.flatMap((g: any) => g.items).find((i: any) => i.href === '/admin/pharmacist-management')).toMatchObject({ kind: 'pharmacists' });
    }
    // 原藥師 API 不放寬
    await expectStatus(await api.edit.post('/api/workspace/pharmacists/overview?year_month=2026-01'), 403);
    await expectStatus(await api.view.get('/api/workspace/pharmacists/profiles'), 403);
  });

  test('各動作的權限：有碼的不是 403，沒碼的一律 403', async () => {
    const reads: [string, Role[]][] = [['', [...ROLES]], [`/contracts/${NONE}`, [...ROLES]], ['/months/2026-01/export', [...ROLES]], ['/employees?q=ZTTPG', ['edit']]];
    for (const [p, allowed] of reads)
      for (const role of ROLES) expect((await api[role].get(BASE + p)).status() === 403, `${role} GET ${p}`).toBe(!allowed.includes(role));
    const writes: ['post' | 'patch' | 'delete', string, Role][] = [
      ['post', 'quote', 'edit'], ['post', 'contracts', 'edit'], ['patch', `contracts/${NONE}`, 'edit'], ['post', `contracts/${NONE}/end-preview`, 'edit'],
      ['post', `contracts/${NONE}/end`, 'edit'], ['post', `contracts/${NONE}/reopen`, 'edit'], ['post', `contracts/${NONE}/void`, 'edit'],
      ['post', 'adjustments', 'edit'], ['delete', `adjustments/${NONE}`, 'edit'], ['post', `refunds/${NONE}/step`, 'edit'],
      ['post', 'months/2026-01/confirm', 'confirm'], ['post', 'months/2026-01/unlock', 'admin'], ['post', 'rates', 'admin'], ['delete', `rates/${NONE}`, 'admin'],
    ];
    for (const [method, p, owner] of writes)
      for (const role of ROLES) {
        // 內容刻意給空物件：有權限的會停在 400／404，不會寫入
        const status = (await api[role][method](`${BASE}/${p}`, { data: {} })).status();
        if (role === owner) expect([400, 404], `${role} ${method} ${p} → ${status}`).toContain(status);
        else expect(status, `${role} ${method} ${p}`).toBe(403);
      }
    for (const [p, owner] of [['files', 'edit'], ['import/preview', 'admin'], ['import/commit', 'admin']] as const)
      for (const role of ROLES) {
        const status = (await api[role].post(`${BASE}/${p}`, { multipart: { note: 'x' } })).status();
        expect(status, `${role} POST ${p}`).toBe(role === owner ? 400 : 403);
      }
    await expectStatus(await api.view.get(`${BASE}/nope`), 404);
  });

  test('Origin 不符的寫入被擋', async () => {
    const evil = await playwrightRequest.newContext({ baseURL: TEST_ORIGIN, storageState: await api.edit.storageState(), extraHTTPHeaders: { Origin: 'https://evil.example.com' } });
    try {
      await expectStatus(await evil.post(`${BASE}/quote`, { data: { employee_code: pgCode(1), term_years: 2, sign_date: '2026-09-01' } }), 403);
      await expectStatus(await evil.post(`${BASE}/files`, { multipart: { file: PDF } }), 403);
    } finally {
      await evil.dispose();
    }
  });

  test('簽約、確認（金額被動過手腳 409）、匯出、解除鎖定、補扣、離職退款、改約', async () => {
    const people = (await (await api.edit.get(`${BASE}/employees?q=ZTTPG`)).json()).employees;
    expect(people).toHaveLength(3);
    expect(people[0]).toMatchObject({ employee_code: pgCode(1), store_code: 'ZT01', region_key: 'north', eligible: true });
    const input = { employee_code: pgCode(1), store_id: A.id, term_years: 2, sign_date: '2026-09-01' };
    const quote = await send('edit', 'post', 'quote', input);
    expect(quote).toMatchObject({ ok: true, start_month: '2026-09', monthly_amount: 7000, total: 168000 });
    // 前端送的金額不採用
    const one = (await send('edit', 'post', 'contracts', { ...input, monthly_amount: 99999 })).id;
    const two = (await send('edit', 'post', 'contracts', { ...input, employee_code: pgCode(2), term_years: 1 })).id;
    expect((await send('edit', 'post', 'contracts', input, 400)).error).toContain('進行中');
    await expectStatus(await api.edit.post(`${BASE}/contracts`, { data: { ...input, employee_code: pgCode(3), version: 1 } }), 409, '舊版本');

    let o = await overview('confirm');
    expect(o).toMatchObject({ nextMonth: '2026-09', isEmpty: false, caps: { view: true, edit: false, confirm: true, admin: false } });
    expect(o.month).toMatchObject({ canConfirm: true, people: 2, total: 12000 });
    for (const bad of [{ expectedTotal: 11000, expectedPeople: 2 }, { expectedTotal: 12000, expectedPeople: 3 }]) await send('confirm', 'post', 'months/2026-09/confirm', bad, 409);
    expect(await pgRows('runs')).toHaveLength(0);
    await expectStatus(await api.view.get(`${BASE}/months/2026-09/export`), 400);
    await send('confirm', 'post', 'months/2026-09/confirm', { expectedTotal: 12000, expectedPeople: 2 });
    const exported = await (await api.view.get(`${BASE}/months/2026-09/export`)).json();
    expect(exported.rows[0]).toEqual({ store_code: 'ZT01', month: '2026-09', employee_code: pgCode(1), employee_name: '測試藥師1', amount: 7000, note: '' });
    await send('admin', 'post', 'months/2026-09/unlock', { reason: '' }, 400);
    await send('admin', 'post', 'months/2026-09/unlock', { reason: '測試解鎖' });
    await send('confirm', 'post', 'months/2026-09/confirm', { expectedTotal: 12000, expectedPeople: 2 });

    const adj = { contract_id: one, pay_month: '2026-10', target_month: '2026-09', amount: -7001, kind: 'leave_clawback', reason: '事後留停' };
    expect((await send('edit', 'post', 'adjustments', adj, 400)).error).toContain('不可超過');
    const adjId = (await send('edit', 'post', 'adjustments', { ...adj, amount: -7000 })).id;
    await send('edit', 'delete', `adjustments/${adjId}`, {});

    // 離職：要有異動紀錄、日期一致、退款金額由系統算
    const end = { type: 'resigned', endDate: '2026-10-15' };
    expect((await send('edit', 'post', `contracts/${two}/end-preview`, end)).errors[0]).toContain('請先登錄離職');
    await addResignation(2, A, '2026-10-15');
    expect((await send('edit', 'post', `contracts/${two}/end-preview`, { ...end, endDate: '2027-12-01' })).errors[0]).toContain('一致');
    const preview = await send('edit', 'post', `contracts/${two}/end-preview`, end);
    expect(preview).toMatchObject({ errors: [], refund_required: true, preview: { refund_amount: 5000, last_month: '2026-09' } });
    await send('edit', 'post', `contracts/${two}/end`, { ...end, expectedRefund: 1 }, 409);
    const ended = await send('edit', 'post', `contracts/${two}/end`, { ...end, expectedRefund: 5000 });
    expect((await send('admin', 'post', 'months/2026-09/unlock', { reason: 'x' }, 409)).error).toContain('退款');
    await send('edit', 'post', `refunds/${ended.refund_id}/step`, { to: 'confirmed', date: '2026-10-20' });
    await send('edit', 'post', `refunds/${ended.refund_id}/step`, { to: 'collected', date: '2026-10-25' });
    await send('edit', 'post', `contracts/${two}/reopen`, { reason: 'x' }, 400);
    await send('edit', 'post', `contracts/${two}/void`, { reason: 'x' }, 409);

    // 公司改約：舊約不退，新約用新年限金額
    const convert = { type: 'converted', endDate: '2026-10-01', approval: { approver: '經理', approved_on: '2026-09-20', reason: '改一年' }, newContract: { term_years: 1, sign_date: '2026-10-01', store_id: A.id } };
    const cp = await send('edit', 'post', `contracts/${one}/end-preview`, convert);
    expect(cp).toMatchObject({ errors: [], refund_required: false, preview: { last_month: '2026-09' }, newContract: { start_month: '2026-10', monthly_amount: 5000 } });
    const converted = await send('edit', 'post', `contracts/${one}/end`, convert);
    const detail = await (await api.view.get(`${BASE}/contracts/${converted.new_contract_id}`)).json();
    expect(detail.contract).toMatchObject({ origin: 'renegotiated', previous_contract_id: one, current_amount: 5000, needs_end_date: false });
    const old = await (await api.view.get(`${BASE}/contracts/${one}`)).json();
    expect(old.events.map((e: any) => e.action)).toContain('contract_end');
    expect(old.events[0].actor_name).toBe('PG03 edit');
  });

  test('期滿不續約：通知逾期要經理同意；金額表新增與刪除', async () => {
    const made = (await send('edit', 'post', 'contracts', { employee_code: pgCode(3), term_years: 1, sign_date: '2026-10-01' })).id;
    const end = { type: 'expired', endDate: '2027-09-30', noticeDate: '2027-09-01', newContract: { term_years: 2 } };
    const late = await send('edit', 'post', `contracts/${made}/end-preview`, end);
    expect(late).toMatchObject({ notice: { deadline: '2027-08-31', late: true }, end_date: '2027-09-30' });
    expect(late.errors.join()).toContain('超過期限');
    const ok = await send('edit', 'post', `contracts/${made}/end-preview`, { ...end, noticeDate: '2026-12-01' });
    expect(ok).toMatchObject({ errors: [], newContract: { start_month: '2027-10', monthly_amount: 7000 } });

    const rate = { effective_from: '2030-01-01', renewal_use_new: true, regions: PG_REGIONS, note: '公告' };
    const id = (await send('admin', 'post', 'rates', rate)).id;
    expect((await overview()).rates.find((r: any) => r.id === id)).toMatchObject({ locked: false, in_use: false });
    await send('admin', 'delete', `rates/${id}`, {});
  });

  test('上傳檔案與路徑防護', async () => {
    // API 只簽網址，檔案本體直接傳到儲存桶（主機單次請求約 4.5MB 上限）
    const upload = async (buffer: Buffer, size = buffer.length) => {
      const sign = await api.edit.post(`${BASE}/files`, { data: { type: PDF.mimeType, size } });
      await expectStatus(sign, 200, 'sign');
      const ticket = await sign.json();
      const put = await fetch(ticket.url, { method: 'PUT', headers: { 'content-type': PDF.mimeType }, body: new Uint8Array(buffer) });
      expect(put.status, 'PUT').toBe(200);
      return ticket.path as string;
    };
    for (const data of [{ type: 'text/html', size: 10 }, { type: PDF.mimeType, size: 11 * 1024 * 1024 }]) {
      await expectStatus(await api.edit.post(`${BASE}/files`, { data }), 400, JSON.stringify(data));
    }
    const big = Buffer.concat([PDF.buffer, Buffer.alloc(6 * 1024 * 1024, 0x20)]);
    const path = await upload(big);
    const fake = await upload(Buffer.from('<html></html>'));
    expect(path).toMatch(/^uploads\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/);
    const q = (p: string) => `${BASE}/files?path=${encodeURIComponent(p)}`;
    await expectStatus(await api.edit.get(q(path)), 200, '自己剛上傳');
    await expectStatus(await api.view.get(q(path)), 404, '還沒掛到合約');
    for (const p of [`${path}/../x`, `uploads/../${path}`, 'x.pdf', '']) await expectStatus(await api.edit.get(q(p)), 404, p);
    const target = (await pgRows('contracts', { employee_code: pgCode(3) }))[0].id;
    for (const file_path of [`uploads/${NONE}/${NONE}.pdf`, '../secret.pdf']) await send('edit', 'patch', `contracts/${target}`, { file_path }, 400);
    expect((await send('edit', 'patch', `contracts/${target}`, { file_path: fake }, 400)).error).toContain('不是支援的');
    await expectStatus(await api.edit.get(q(fake)), 404, '內容不符的檔案要刪掉');
    await send('edit', 'patch', `contracts/${target}`, { file_path: path, note: '有附件' });
    const signed = await api.view.get(q(path));
    await expectStatus(signed, 200, '掛上合約後可看');
    expect((await signed.json()).url).toContain('pharmacist-guarantee-files');
    await send('edit', 'patch', `contracts/${target}`, { end_date: '2026-10-01' }, 400);
  });

  test('匯入舊資料：預覽、寫入、超過 1000 列、補填離職日', async () => {
    const file = xlsxPart(importFile());
    const options = JSON.stringify({ through: '2026-11', decisions: { [pgCode(902)]: { refund_status: 'collected' } } });
    // 901 只在寫入時補選「待確認」；預覽允許先不選
    const chosen = JSON.stringify({ through: '2026-11', decisions: { [pgCode(901)]: { refund_status: 'pending' }, [pgCode(902)]: { refund_status: 'collected' } } });
    // 已經有合約時可以預覽、不能寫入
    let res = await api.admin.post(`${BASE}/import/commit`, { multipart: { file, options, version: String(await pgVersion()) } });
    await expectStatus(res, 409);
    await pgPurge();
    // 匯入時門市改用系統目前門市（假 Excel 的部門是 901甲北）
    await addPharmacist(100, A);
    // 匯入前已登錄、匯入界線之後才生效的調店：合約存調店前的門市
    await addPharmacist(101, B);
    const move = await adminDb().from('employee_movement_history').insert({
      employee_code: pgCode(101), employee_name: '測試藥師101', store_id: B.id, movement_type: 'store_transfer',
      movement_date: '2027-01-05', old_value: A.name, new_value: B.name, created_by: adminUserId(),
    });
    expect(move.error).toBeNull();
    res = await api.admin.post(`${BASE}/import/preview`, { multipart: { file, options } });
    await expectStatus(res, 200);
    const preview = await res.json();
    expect(preview.store_changes).toEqual([
      { employee_code: pgCode(100), employee_name: `假名${pgCode(100)}`, excel_dept: '901甲北', system_store: expect.stringContaining(A.code) },
      { employee_code: pgCode(101), employee_name: `假名${pgCode(101)}`, excel_dept: '901甲北', system_store: expect.stringContaining(`2027-01-05 調到 `) },
    ]);
    expect(preview).toMatchObject({ through: '2026-11', canCommit: true, counts: { contracts: 62, runs: 19, refunds: 2 } });
    expect(preview.counts.lines).toBeGreaterThan(1000);
    expect(preview.draft).toMatchObject({ month: '2026-12', people: 60, total: 420000 });
    expect(preview.decisions.find((d: any) => d.employee_code === pgCode(901))).toMatchObject({ end_date: '', resolved: false });
    expect(preview.decisions.find((d: any) => d.employee_code === pgCode(902))).toMatchObject({ end_date: '2026-09-30', resolved: true, refund_status: 'collected' });
    await expectStatus(await api.admin.post(`${BASE}/import/preview`, { multipart: { file: xlsxPart(Buffer.from('not excel')), options: '' } }), 400);
    await expectStatus(await api.admin.post(`${BASE}/import/commit`, { multipart: { file, options: chosen, version: '999' } }), 409);
    await expectStatus(await api.admin.post(`${BASE}/import/commit`, { multipart: { file, options: '{}', version: String(await pgVersion()) } }), 400, '沒帶已發放到');
    res = await api.admin.post(`${BASE}/import/commit`, { multipart: { file, options, version: String(await pgVersion()) } });
    await expectStatus(res, 400, '901 的退款狀態還沒選');
    expect((await res.json()).error).toContain(`還沒選退款狀態：${pgCode(901)}`);
    res = await api.admin.post(`${BASE}/import/commit`, { multipart: { file, options: chosen, version: String(await pgVersion()) } });
    await expectStatus(res, 200);
    expect(await res.json()).toMatchObject({ success: true, contracts: 62, runs: 19, lines: preview.counts.lines });

    const o = await overview('view', '2026-12');
    expect(o).toMatchObject({ isEmpty: false, importedThrough: '2026-11', lastConfirmed: '2026-11', month: { people: 60, total: 420000 } });
    expect(o.contracts).toHaveLength(62);
    const [current] = await pgRows('contracts', { employee_code: pgCode(100) });
    expect(current).toMatchObject({ store_id: A.id, store_code: A.code, region_key: 'north', monthly_amount: 7000 });
    const [history] = await pgRows('lines', { employee_code: pgCode(100), month: '2026-11' });
    expect(history.store_id).not.toBe(A.id);
    const [transferred] = await pgRows('contracts', { employee_code: pgCode(101) });
    expect(transferred).toMatchObject({ store_id: A.id, region_key: 'north', monthly_amount: 7000 });
    for (const [month, store] of [['2026-12', A], ['2027-01', B]] as const) {
      const line = (await overview('view', month)).month.lines.find((l: any) => l.employee_code === pgCode(101));
      expect(line, month).toMatchObject({ store_code: store.code, amount: 7000 });
    }
    expect(o.contracts.reduce((s: number, c: any) => s + c.paid_total, 0), '明細超過 1000 列要全部讀到').toBe(o.runs.reduce((s: number, r: any) => s + r.total, 0));
    expect(o.pending.filter((p: any) => p.type === 'missing_end_date')).toHaveLength(1);
    await send('admin', 'post', 'months/2026-11/unlock', { reason: 'x' }, 409);

    const blank = o.contracts.find((c: any) => c.needs_end_date);
    expect(blank).toMatchObject({ employee_code: pgCode(901), end_date: null, last_month: '2026-10' });
    const refund = o.refunds.find((r: any) => r.contract_id === blank.id);
    await send('edit', 'patch', `contracts/${blank.id}`, { end_date: '2026-11-05' });
    const after = await (await api.view.get(`${BASE}/contracts/${blank.id}`)).json();
    expect(after.contract).toMatchObject({ end_date: '2026-11-05', last_month: '2026-10', needs_end_date: false });
    expect(after.refund.amount).toBe(refund.amount);
    await send('edit', 'patch', `contracts/${blank.id}`, { end_date: '2026-11-06' }, 400);
  });

  test('離職只認第一筆、違約日上下限、期滿後留停順延、作廢不擋匯入', async () => {
    await pgPurge();
    await cleanupPeople();
    for (const n of [1, 2]) await addPharmacist(n, A);
    const make = async (n: number, sign: string) => (await send('edit', 'post', 'contracts', { employee_code: pgCode(n), term_years: 1, sign_date: sign })).id as string;
    const one = await make(1, '2025-05-01');
    await addResignation(1, A, '2026-03-31');
    await addResignation(1, A, '2026-09-30');
    expect((await send('edit', 'post', `contracts/${one}/end-preview`, { type: 'resigned', endDate: '2026-09-30' })).errors.join()).toContain('2026-03-31');
    for (const [endDate, text] of [['2025-04-30', '不可早於'], ['2099-01-01', '未來'], ['2026-04-01', '不可晚於']]) {
      expect((await send('edit', 'post', `contracts/${one}/end-preview`, { type: 'breach', endDate })).errors.join(), endDate).toContain(text);
    }

    const two = await make(2, '2025-05-01');
    const end = { type: 'expired', endDate: '2026-04-30', noticeDate: '2026-03-01', newContract: { term_years: 2 } };
    const next = (await send('edit', 'post', `contracts/${two}/end`, end)).new_contract_id;
    const r = await adminDb().from('employee_movement_history').insert(
      [['leave_without_pay', '2026-04-10'], ['return_to_work', '2026-04-21']].map(([movement_type, movement_date]) => ({
        employee_code: pgCode(2), employee_name: '測試藥師2', store_id: A.id, movement_type, movement_date, created_by: adminUserId(),
      })),
    );
    expect(r.error).toBeNull();
    const detail = async (id: string) => (await (await api.view.get(`${BASE}/contracts/${id}`)).json()).contract;
    expect(await detail(two)).toMatchObject({ last_month: '2026-05', due_month: '2026-05' });
    expect(await detail(next)).toMatchObject({ start_month: '2026-06' });
    const may = (await overview('view', '2026-05')).month.lines.filter((l: any) => l.employee_code === pgCode(2));
    expect(may.map((l: any) => [l.contract_id, l.amount])).toEqual([[two, 5000]]);

    await pgPurge();
    const only = await make(2, '2026-09-01');
    await send('edit', 'post', `contracts/${only}/void`, { reason: '試建' });
    expect((await overview()).isEmpty).toBe(true);
    await send('confirm', 'post', 'months/2026-09/confirm', { expectedTotal: 0, expectedPeople: 0 }, 400);
  });
});
