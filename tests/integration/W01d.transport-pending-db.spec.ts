import { expect, test } from '@playwright/test';
import {
  BI, NOW_CUR, adminDb, adminUserId, bc, initOk, purgeBulk, rowOf, rowsOfStore, seedMaster, seedRows, seedSummary, ztStores, type ZtStore,
} from '../support/w06-bulk-init-fixtures';

// 名單未初始化月份先填交通費（補丁 164／DEV 遷移 20261217120000_monthly_transport_pending）資料庫層：
//   1. 暫存的交通費在名單初始化時帶入名冊列並標記已併入；不在名單上的人留著（未對應）
//   2. 名單預覽（子交易整筆復原）不留任何痕跡：名冊沒有列、暫存仍是未併入
//   3. 儲存函式：整份取代、版本比對、已確認擋、已在名冊的人擋、已送審仍可存
//   4. 手動新增（任何 INSERT 進名冊）也會併入；本列已有交通費時不覆蓋
// 資料只用測試門市 ZT01、測試員編 FKF7xxxx、保留月份 2099-07／08／09，測後清除。
const { prev: M0, cur: M1 } = BI;
const c = { keep: bc(61), ghost: bc(62), manual: bc(63), explicit: bc(64) };
const all = () => Object.values(c);

test.describe('W01d 暫存交通費（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let z1: ZtStore;
  const reset = async () => {
    await purgeBulk(all(), [z1.id]);
    const r = await adminDb().from('monthly_transport_pending').delete().like('year_month', '2099-%');
    if (r.error) throw new Error(`清除暫存失敗：${r.error.message}`);
  };
  const save = (rows: any[], expected: any[], o: { month?: string } = {}) =>
    adminDb().rpc('workspace_save_monthly_transport_pending', { p_actor: adminUserId(), p_store: z1.id, p_month: o.month ?? M1, p_rows: rows, p_expected: expected });
  const pend = async (month = M1) => {
    const { data, error } = await adminDb().from('monthly_transport_pending').select('*').eq('store_id', z1.id).eq('year_month', month).order('employee_code');
    if (error) throw new Error(error.message);
    return data as any[];
  };
  const row = (code: string, amount: number, notes = '往返') => ({ employee_code: code, employee_name: `W01d ${code.slice(-4)}`, monthly_transport_expense: amount, transport_expense_notes: notes });
  const view = (rows: any[]) => rows.map((r) => ({ employee_code: r.employee_code, monthly_transport_expense: r.monthly_transport_expense, transport_expense_notes: r.transport_expense_notes || '' }));

  test.beforeAll(async () => {
    ({ ZT01: z1 } = await ztStores());
    await reset();
  });
  test.afterAll(async () => {
    await reset().catch(() => undefined);
  });
  test.beforeEach(async () => {
    await reset();
    await seedMaster(c.keep, 'W01d 留任', z1.id);
    await seedRows(z1.id, M0, [{ code: c.keep, employee_name: 'W01d 留任' }]);
    await seedSummary(z1.id, M0, 'confirmed', 1, 1);
  });

  test('初始化後交通費帶進名冊列、標記已併入；不在名單上的暫存留著', async () => {
    const r = await save([row(c.keep, 150, '支援分店往返'), row(c.ghost, 90, '不在名單')], []);
    expect(r.error, r.error?.message).toBeNull();
    expect(await rowsOfStore(z1.id, M1)).toHaveLength(0);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    const keep = await rowOf(z1.id, M1, c.keep);
    expect(keep).toMatchObject({ monthly_transport_expense: 150, transport_expense_notes: '支援分店往返', status: 'draft' });
    const rows = await pend();
    const merged = rows.find((p) => p.employee_code === c.keep)!;
    expect(merged.merged_at).not.toBeNull();
    expect(merged.merged_status_id).toBe(keep!.id);
    expect(rows.find((p) => p.employee_code === c.ghost)!.merged_at, '不在名單的人：未對應，保留').toBeNull();
    // 再重跑（補漏）不會重複帶入、不報錯
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect((await rowOf(z1.id, M1, c.keep))!.monthly_transport_expense).toBe(150);
  });

  test('名單預覽（子交易復原）不留痕：名冊沒有列、暫存仍未併入', async () => {
    expect((await save([row(c.keep, 150)], [])).error).toBeNull();
    const before = JSON.stringify(await pend());
    const p = await adminDb().rpc('workspace_roster_preview_month', { p_actor: adminUserId(), p_month: M1, p_store: z1.id, p_chain: false });
    expect(p.error, p.error?.message).toBeNull();
    const previewed = (p.data?.rows || p.data?.roster || []) as any[];
    void previewed;
    expect(await rowsOfStore(z1.id, M1)).toHaveLength(0);
    expect(JSON.stringify(await pend()), '暫存前後完全相同（merged_at 仍為 null）').toBe(before);
    expect((await pend())[0].merged_at).toBeNull();
  });

  test('儲存函式：整份取代、版本比對、已在名冊擋、已確認擋、已送審仍可存', async () => {
    expect((await save([row(c.ghost, 100), row(c.explicit, 200)], [])).error).toBeNull();
    let cur = view(await pend());
    expect(cur).toHaveLength(2);
    // 版本不符
    const stale = await save([row(c.ghost, 1)], []);
    expect(stale.error?.message).toMatch(/data changed/);
    // 整份取代：移除 explicit、改 ghost
    expect((await save([row(c.ghost, 120, '改過')], cur)).error).toBeNull();
    cur = view(await pend());
    expect(cur).toEqual([{ employee_code: c.ghost, monthly_transport_expense: 120, transport_expense_notes: '改過' }]);
    // 已送審仍可存
    await seedSummary(z1.id, M1, 'submitted', 0, 0);
    expect((await save([row(c.ghost, 130)], cur)).error).toBeNull();
    cur = view(await pend());
    // 名冊已有這個人 → 擋
    await seedRows(z1.id, M1, [{ code: c.manual, employee_name: 'W01d 手動' }]);
    const onRoster = await save([row(c.manual, 50)], cur);
    expect(onRoster.error?.message).toMatch(/on roster/);
    // 已確認 → 擋
    await adminDb().from('monthly_store_summary').update({ store_status: 'confirmed' }).eq('store_id', z1.id).eq('year_month', M1);
    const locked = await save([row(c.ghost, 140)], cur);
    expect(locked.error?.message).toMatch(/month locked/);
  });

  test('一般角色不能直接讀寫暫存表', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    test.skip(!url || !anon, '沒有 anon key 環境變數');
    const c2 = createClient(url, anon, { auth: { persistSession: false } });
    const r = await c2.from('monthly_transport_pending').select('id').limit(1);
    expect(r.data ?? []).toHaveLength(0);
    expect(r.error).not.toBeNull();
  });

  test('任何 INSERT 進名冊都會併入（手動新增）；本列已有交通費時不覆蓋', async () => {
    expect((await save([row(c.manual, 75, '手動甲'), row(c.explicit, 60, '暫存值')], [])).error).toBeNull();
    await seedRows(z1.id, M1, [{ code: c.manual, employee_name: 'W01d 手動' }, { code: c.explicit, employee_name: 'W01d 自帶', monthly_transport_expense: 999, transport_expense_notes: '自帶' }]);
    expect(await rowOf(z1.id, M1, c.manual)).toMatchObject({ monthly_transport_expense: 75, transport_expense_notes: '手動甲' });
    expect(await rowOf(z1.id, M1, c.explicit)).toMatchObject({ monthly_transport_expense: 999, transport_expense_notes: '自帶' });
    const rows = await pend();
    expect(rows.every((p) => p.merged_at !== null)).toBe(true);
  });

  // ---- 2026-12-17 使用者決定：暫存是最新值來源，名冊列被重建時補回；名冊上改交通費同步寫回暫存。
  const dropRow = async (code: string) => {
    const r = await adminDb().from('monthly_staff_status').delete().eq('store_id', z1.id).eq('year_month', M1).eq('employee_code', code);
    if (r.error) throw new Error(r.error.message);
  };
  const setTransport = async (code: string, amount: number | null, notes: string | null) => {
    const r = await adminDb().from('monthly_staff_status').update({ monthly_transport_expense: amount, transport_expense_notes: notes }).eq('store_id', z1.id).eq('year_month', M1).eq('employee_code', code);
    if (r.error) throw new Error(r.error.message);
  };

  test('名冊列被重建（刪掉再補漏）：交通費從暫存補回', async () => {
    expect((await save([row(c.keep, 150, '往返')], [])).error).toBeNull();
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect((await rowOf(z1.id, M1, c.keep))!.monthly_transport_expense).toBe(150);
    await dropRow(c.keep);
    expect(await rowOf(z1.id, M1, c.keep)).toBeUndefined();
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(await rowOf(z1.id, M1, c.keep)).toMatchObject({ monthly_transport_expense: 150, transport_expense_notes: '往返' });
  });

  test('名冊上改成 0（或清空）同步寫回暫存；重建後仍是 0，不被舊值蓋回', async () => {
    expect((await save([row(c.keep, 150, '往返')], [])).error).toBeNull();
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    await setTransport(c.keep, 0, '');
    let p = (await pend()).find((x) => x.employee_code === c.keep)!;
    expect(p).toMatchObject({ monthly_transport_expense: 0 });
    expect(p.merged_at).not.toBeNull();
    await dropRow(c.keep);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(Number((await rowOf(z1.id, M1, c.keep))!.monthly_transport_expense || 0)).toBe(0);
    // 清空（NULL）同樣
    await setTransport(c.keep, 80, '再填');
    await setTransport(c.keep, null, null);
    p = (await pend()).find((x) => x.employee_code === c.keep)!;
    expect(p.monthly_transport_expense).toBe(0);
    await dropRow(c.keep);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(Number((await rowOf(z1.id, M1, c.keep))!.monthly_transport_expense || 0)).toBe(0);
  });

  test('名冊建立後才第一次填的交通費（原本沒有暫存）會建暫存，重建後補回；金額 0 且沒有暫存不建', async () => {
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(await pend(), '初始化沒有交通費就沒有暫存').toHaveLength(0);
    await setTransport(c.keep, 0, '');
    expect(await pend(), '改成 0 且沒有暫存：不建').toHaveLength(0);
    await setTransport(c.keep, 200, '名冊後填');
    const p = await pend();
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ employee_code: c.keep, monthly_transport_expense: 200, transport_expense_notes: '名冊後填' });
    expect(p[0].merged_at).not.toBeNull();
    await dropRow(c.keep);
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    expect(await rowOf(z1.id, M1, c.keep)).toMatchObject({ monthly_transport_expense: 200, transport_expense_notes: '名冊後填' });
  });

  test('名單預覽（子交易復原）在已併入、改過的情況下也不留痕：名冊列與暫存前後完全相同', async () => {
    expect((await save([row(c.keep, 150, '往返')], [])).error).toBeNull();
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    await setTransport(c.keep, 0, '');
    await dropRow(c.keep); // 名冊列不在，預覽會把它「重建」再復原
    const snap = async () => JSON.stringify([await pend(), await rowsOfStore(z1.id, M1)]);
    const before = await snap();
    const p = await adminDb().rpc('workspace_roster_preview_month', { p_actor: adminUserId(), p_month: M1, p_store: z1.id, p_chain: false });
    expect(p.error, p.error?.message).toBeNull();
    expect(await snap()).toBe(before);
    expect(await rowOf(z1.id, M1, c.keep), '預覽後名冊仍沒有這列').toBeUndefined();
  });
});
