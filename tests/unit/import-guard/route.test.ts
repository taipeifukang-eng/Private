// 匯入路由（/api/import-store-stats）接線：直接打 API 繞不過檢查、確認重送、紀錄建立失敗、權限。時間用 vi.setSystemTime 注入。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

const state = {
  user: { id: 'u1', email: 'a@example.test' } as any,
  profile: { role: 'admin', department: '營業部', job_title: 'x' } as any,
  previous: [] as any[],
  logInsertFails: false,
  existing: [] as any[],
  updateBlocked: false,
  writes: [] as { table: string; op: string; payload: any }[],
};
const stores = ['S1', 'S2', 'S3'].map((code) => ({ id: code.toLowerCase(), store_code: code, store_name: code, is_active: true }));

function chain(table: string) {
  let op = 'select';
  const result = () => {
    if (table === 'profiles') return { data: { ...state.profile, full_name: '測試匯入者' }, error: null };
    if (table === 'stores') return { data: stores, error: null };
    if (table === 'monthly_store_initializations') return { data: stores.map((s) => ({ store_id: s.id })), error: null };
    if (table === 'store_stats_import_logs') {
      return op === 'insert' && state.logInsertFails ? { data: null, error: { message: 'boom' } } : { data: op === 'insert' ? { id: 'log1' } : [], error: null };
    }
    if (table === 'monthly_store_summary') {
      // 有帶毛利欄位的查詢＝上月比對；其餘＝查既有列／寫入。
      if (op === 'update') return { data: state.updateBlocked ? [] : [{ id: 'old' }], error: null };
      return { data: op === 'compare' ? state.previous : op === 'select' ? state.existing : { id: 'new' }, error: null };
    }
    return { data: [], error: null };
  };
  const q: any = {
    select: (cols?: string) => { if (cols?.includes('total_gross_profit')) op = 'compare'; return q; },
    eq: () => q, in: () => q, order: () => q, limit: () => q,
    insert: (payload: any) => { op = 'insert'; state.writes.push({ table, op, payload }); return q; },
    update: (payload: any) => { op = 'update'; state.writes.push({ table, op, payload }); return q; },
    single: async () => result(),
    maybeSingle: async () => result(),
    then: (res: any, rej: any) => Promise.resolve(result()).then(res, rej),
  };
  return q;
}
const client = { auth: { getUser: async () => ({ data: { user: state.user } }) }, from: chain };
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client, createAdminClient: () => client }));

function request(fileName: string, yearMonth: string, extra: Record<string, string> = {}) {
  const sheet = XLSX.utils.json_to_sheet(stores.map((s, i) => ({ 門市代號: s.store_code, 毛利: 1000 + i, 總來客數: 100 + i })));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 's');
  const form = new FormData();
  form.set('file', new File([XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })], fileName));
  form.set('yearMonth', yearMonth);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return new Request('http://localhost/api/import-store-stats', { method: 'POST', body: form }) as any;
}
const post = async (req: any) => {
  const { POST } = await import('@/app/api/import-store-stats/route');
  const res = await POST(req);
  return { status: res.status, body: await res.json() };
};
const FILE = '115.12月匯入業務營業資訊.xlsx';
const samePrevious = () => stores.map((s, i) => ({ store_id: s.id, total_gross_profit: 1000 + i, total_customer_count: 100 + i }));
const summaryWrites = () => state.writes.filter((w) => w.table === 'monthly_store_summary');
const logWrites = () => state.writes.filter((w) => w.table === 'store_stats_import_logs');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
  Object.assign(state, { user: { id: 'u1', email: 'a@example.test' }, profile: { role: 'admin', department: '營業部', job_title: 'x' }, previous: [], logInsertFails: false, existing: [], updateBlocked: false, writes: [] });
});
afterEach(() => vi.useRealTimers());

describe('匯入路由防呆', () => {
  it('正常匯入：先建進行中紀錄，寫完補結果；中文檔名原樣保存', async () => {
    const r = await post(request(FILE, '2026-12'));
    expect(r.status).toBe(200);
    expect(state.writes[0]).toMatchObject({ table: 'store_stats_import_logs', op: 'insert' });
    expect(logWrites()[0].payload).toMatchObject({ year_month: '2026-12', file_name: FILE, file_month: '2026-12', actor: 'u1', actor_name: '測試匯入者', status: 'in_progress', store_codes: ['S1', 'S2', 'S3'], same_as_previous_confirmed: false });
    expect(logWrites()[0].payload.file_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(logWrites()[1].payload).toMatchObject({ status: 'completed', success_count: 3, failed_count: 0 });
    expect(summaryWrites()).toHaveLength(3);
  });

  it.each([['stats.xlsx', '2026-12'], ['115.11月.xlsx', '2026-12'], ['116.1月.xlsx', '2027-01']])(
    '直接打 API 帶 confirmSame、now 也擋：%s → %s', async (name, month) => {
      const r = await post(request(name, month, { confirmSame: '1', now: '2030-01-01' }));
      expect(r.status).toBe(400);
      expect(r.body.error).toContain('整批未匯入');
      expect(state.writes).toHaveLength(0);
    });

  it('跨年：台北時間 2027-02-01 起可匯入 116.1月，並與 2026-12 比對', async () => {
    vi.setSystemTime(new Date('2027-01-31T16:00:00Z'));
    state.previous = samePrevious();
    const r = await post(request('116.1月.xlsx', '2027-01'));
    expect(r.status).toBe(409);
    expect(r.body.previousMonth).toBe('2026-12');
  });

  it('與上月相同：409 列出門市且什麼都沒寫；confirmSame 重送才匯入並記錄', async () => {
    state.previous = samePrevious();
    const first = await post(request(FILE, '2026-12'));
    expect(first.status).toBe(409);
    expect(first.body).toMatchObject({ code: 'SAME_AS_PREVIOUS', previousMonth: '2026-11', comparable: 3 });
    expect(first.body.stores.map((s: any) => s.storeCode)).toEqual(['S1', 'S2', 'S3']);
    expect(state.writes).toHaveLength(0);
    const second = await post(request(FILE, '2026-12', { confirmSame: '1' }));
    expect(second.status).toBe(200);
    expect(logWrites()[0].payload.same_as_previous_confirmed).toBe(true);
    expect(summaryWrites()).toHaveLength(3);
  });

  it('紀錄建立失敗：500，統計一筆都不寫', async () => {
    state.logInsertFails = true;
    const r = await post(request(FILE, '2026-12'));
    expect(r.status).toBe(500);
    expect(r.body.error).toContain('匯入紀錄');
    expect(summaryWrites()).toHaveLength(0);
  });

  it('既有列更新 0 列（權限規則擋下）算失敗，不算成功', async () => {
    state.existing = stores.map((s) => ({ id: `row-${s.id}`, store_id: s.id }));
    state.updateBlocked = true;
    const r = await post(request(FILE, '2026-12'));
    expect(r.body.details).toMatchObject({ success: 0, failed: 3 });
    expect(logWrites()[1].payload).toMatchObject({ status: 'failed', success_count: 0, failed_count: 3 });
  });

  it('空白工作表：400，不寫紀錄也不寫統計', async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['門市代號', '毛利', '總來客數']]), 's');
    const form = new FormData();
    form.set('file', new File([XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })], FILE));
    form.set('yearMonth', '2026-12');
    const r = await post(new Request('http://localhost/api/import-store-stats', { method: 'POST', body: form }));
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('沒有任何資料列');
    expect(state.writes).toHaveLength(0);
  });

  it('權限：未登入 401、非營業部一般人員 403；讀紀錄同一套', async () => {
    const { GET } = await import('@/app/api/import-store-stats/route');
    const logs = () => GET(new Request('http://localhost/api/import-store-stats?yearMonth=2026-12') as any);
    state.user = null;
    expect((await post(request(FILE, '2026-12'))).status).toBe(401);
    expect((await logs()).status).toBe(401);
    state.user = { id: 'u2' };
    state.profile = { role: 'member', department: '資訊部', job_title: 'x' };
    expect((await post(request(FILE, '2026-12'))).status).toBe(403);
    expect((await logs()).status).toBe(403);
    expect(state.writes).toHaveLength(0);
  });
});
