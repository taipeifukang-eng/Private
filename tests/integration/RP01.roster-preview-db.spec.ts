import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import {
  BI, NOW_CUR, NOW_NEXT, adminDb, adminUserId, bc, initOk, initRpc, insertHistory, purgeBulk, seedMaster, seedRows, seedSummary, ztStores, type ZtStore,
} from '../support/w06-bulk-init-fixtures';

// 員工管理「名單預覽」資料庫層（docs/vue-workspace/parity-plan/roster-preview-spec.md；補丁 163 對應 DEV 遷移 20261217110000_roster_preview）。
// workspace_roster_preview_month 在子交易裡真的跑 workspace_roster_init_month 後整筆復原。這裡驗證：
//   1. 預覽結果＝「接著真的初始化」的名單（逐欄位）  2. 預覽前後完全不留痕  3. p_chain 與「先真跑上個月再真跑本月」相同
//   4. 不受次月 1 號限制（初始化本身仍被擋）  5. 錯誤碼  6. 只有 service role 能呼叫。
// 資料只用測試門市 ZT01～ZT05、測試員編 FKF7xxxx、保留月份 2099-07／08／09，測後清除。

const nodeRequire = createRequire(__filename);
const { prev: M0, cur: M1, next: M2 } = BI;
const c = {
  keep: bc(1), newPrev: bc(2), resign: bc(3), leaveFirst: bc(4), leaveMid: bc(5), back: bc(6), xferIn: bc(7), xferOut: bc(8), support: bc(9),
  newHire: bc(10), part: bc(11), late: bc(12), gone2: bc(13),
};
const all = () => Object.values(c);
const FIELDS = ['store_id', 'employee_code', 'employee_name', 'position', 'employment_type', 'is_pharmacist', 'monthly_status', 'work_days', 'total_days_in_month',
  'partial_month_reason', 'partial_month_notes', 'newbie_level', 'is_acting_manager', 'is_dual_position', 'start_date', 'status', 'is_manually_added'] as const;

const norm = (rows: Record<string, any>[]) =>
  rows
    .map((r) => Object.fromEntries(FIELDS.map((f) => [f, r[f] ?? null])))
    .sort((a, b) => `${a.store_id}|${a.employee_code}`.localeCompare(`${b.store_id}|${b.employee_code}`));

async function realRows(storeIds: string[], month: string) {
  const { data, error } = await adminDb().from('monthly_staff_status').select(FIELDS.join(',')).in('store_id', storeIds).eq('year_month', month);
  if (error) throw new Error(`讀取名單失敗：${error.message}`);
  return norm(data || []);
}

async function preview(o: { month: string; store?: string | null; chain?: boolean; actor?: string | null }) {
  const r = await adminDb().rpc('workspace_roster_preview_month', { p_actor: o.actor === undefined ? adminUserId() : o.actor, p_month: o.month, p_store: o.store ?? null, p_chain: o.chain ?? false });
  return { data: r.data as any, error: r.error as { message: string } | null };
}
async function previewOk(o: Parameters<typeof preview>[0]) {
  const r = await preview(o);
  if (r.error) throw new Error(`workspace_roster_preview_month 失敗：${r.error.message}`);
  return r.data;
}

/** 預覽不留痕：把所有「可能被初始化寫入」的表整份抓下來比對（2099 保留月份全部門市＋測試員編）。 */
async function snapshot(codes: string[]) {
  const db = adminDb();
  const out: Record<string, string> = {};
  for (const t of ['monthly_staff_status', 'monthly_store_summary', 'monthly_staff_adjustment_log', 'monthly_staff_recheck', 'monthly_init_runs']) {
    const { data, error } = await db.from(t).select('*').like('year_month', '2099-%').order('id');
    if (error) throw new Error(`snapshot ${t}：${error.message}`);
    out[t] = JSON.stringify(data);
  }
  for (const t of ['store_employees', 'employee_movement_history', 'store_transfer_requests']) {
    const { data, error } = await db.from(t).select('*').in('employee_code', codes).order('id');
    if (error) throw new Error(`snapshot ${t}：${error.message}`);
    out[t] = JSON.stringify(data);
  }
  const act = await db.from('workspace_promotion_activation').select('*').order('history_id');
  if (act.error) throw new Error(`snapshot workspace_promotion_activation：${act.error.message}`);
  out.workspace_promotion_activation = JSON.stringify(act.data);
  const hist = await db.from('employee_movement_history').select('id', { count: 'exact', head: true });
  out.movement_total = String(hist.count);
  return out;
}

test.describe('RP01 名單預覽（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let z1: ZtStore, z2: ZtStore, z3: ZtStore, z4: ZtStore, z5: ZtStore;
  const ids = () => [z1.id, z2.id, z3.id, z4.id, z5.id];
  const reset = () => purgeBulk(all(), ids());
  const hist = (code: string, store: ZtStore, type: string, date: string, extra: { old?: string | null; new?: string | null } = {}) =>
    insertHistory({ code, name: `RP ${code.slice(-4)}`, store: store.id, type, date, old: extra.old ?? null, new: extra.new ?? null });

  /** 一組涵蓋多種異動的資料：z1 為主，z2 配合調店與跨店支援。 */
  async function seedScenario() {
    await seedMaster(c.back, 'RP 復職者', z1.id);
    await seedMaster(c.xferIn, 'RP 調入者', z2.id);
    await seedMaster(c.xferOut, 'RP 調出者', z1.id);
    await seedRows(z1.id, M0, [
      { code: c.keep, position: '組長', is_pharmacist: true }, // 一般沿用
      { code: c.newPrev, monthly_status: 'new_hire', work_days: 20, partial_month_reason: '到職', partial_month_notes: '07/12到職', position: '新人', newbie_level: '一階新人' }, // 到職下月改回整月
      { code: c.resign }, // 月中離職
      { code: c.leaveFirst }, // 1 號留停不列
      { code: c.leaveMid }, // 12/5 型月中留停：列
      { code: c.back, monthly_status: 'leave_of_absence' }, // 復職
      { code: c.xferOut }, // 調出
      { code: c.support, monthly_status: 'cross_store_support', work_days: 20, partial_month_reason: '跨店支援' }, // 跨店支援：天數多的主店
      { code: c.part, employment_type: 'part_time', position: '兼職助理', work_hours: 30 },
    ]);
    await seedRows(z2.id, M0, [
      { code: c.xferIn },
      { code: c.support, monthly_status: 'cross_store_support', work_days: 10, partial_month_reason: '跨店支援' },
    ]);
    await seedSummary(z1.id, M0, 'confirmed', 9, 9);
    await seedSummary(z2.id, M0, 'confirmed', 2, 2);
    await hist(c.newHire, z1, 'onboarding', `${M1}-10`, { new: 'active' });
    await hist(c.resign, z1, 'resignation', `${M1}-20`);
    await hist(c.leaveFirst, z1, 'leave_without_pay', `${M1}-01`);
    await hist(c.leaveMid, z1, 'leave_without_pay', `${M1}-05`);
    await hist(c.back, z1, 'leave_without_pay', `${M0}-05`);
    await hist(c.back, z1, 'return_to_work', `${M1}-12`);
    await hist(c.xferIn, z1, 'store_transfer', `${M1}-15`, { old: z2.name, new: z1.name });
    await hist(c.xferOut, z2, 'store_transfer', `${M1}-15`, { old: z1.name, new: z2.name });
  }

  test.beforeAll(async () => {
    const st = await ztStores();
    ({ ZT01: z1, ZT02: z2, ZT03: z3, ZT04: z4, ZT05: z5 } = st);
    await reset();
  });
  test.afterAll(async () => {
    await reset().catch(() => undefined);
  });
  test.beforeEach(async () => {
    await reset();
  });

  test('核心：預覽名單與「接著真的初始化」的名單逐欄位相同（一般沿用、到職改回整月、離職、1 號留停不列、月中留停、復職、調入、調出、跨店支援）', async () => {
    await seedScenario();
    const p1 = await previewOk({ month: M1, store: z1.id });
    const p2 = await previewOk({ month: M1, store: z2.id });
    expect(p1).toMatchObject({ month: M1, prev_month: M0, chained: false, chain_summary: null });
    expect(typeof p1.generated_at).toBe('string');
    expect(p1.init).toMatchObject({ mode: 'init', month: M1, dry_run: false });
    expect(await realRows([z1.id, z2.id], M1)).toEqual([]); // 預覽沒有留下任何名單

    // 預覽內容的合理性（不是只比對「預覽＝真跑」）
    const by = (rows: any[], code: string) => rows.find((r) => r.employee_code === code);
    expect(by(p1.rows, c.keep)).toMatchObject({ monthly_status: 'full_month', position: '組長', is_pharmacist: true, work_days: 31, total_days_in_month: 31, status: 'draft' });
    expect(by(p1.rows, c.newPrev)).toMatchObject({ monthly_status: 'full_month', partial_month_reason: null, work_days: 31 });
    expect(by(p1.rows, c.resign)).toMatchObject({ monthly_status: 'resigned', work_days: 20 });
    expect(by(p1.rows, c.leaveFirst)).toBeUndefined();
    expect(by(p1.rows, c.leaveMid)).toMatchObject({ monthly_status: 'leave_of_absence' });
    expect(by(p1.rows, c.back)).toMatchObject({ monthly_status: 'leave_return' });
    expect(by(p1.rows, c.newHire)).toMatchObject({ monthly_status: 'new_hire' });
    expect(by(p1.rows, c.xferIn)).toBeTruthy();
    expect(by(p1.rows, c.support)).toBeTruthy(); // 跨店支援只留主店（天數多的那家）
    expect(by(p2.rows, c.support)).toBeUndefined();
    expect(p1.rows.every((r: any) => r.store_id === z1.id)).toBe(true); // 有 p_store 只取該店
    // prev_rows：上月名單（本店＋來源店）；movements：上月 1 號～本月底、員編出現在名單的異動
    expect(p1.prev_rows.map((r: any) => r.employee_code)).toEqual(expect.arrayContaining([c.keep, c.resign, c.support]));
    expect(p1.prev_rows.every((r: any) => r.store_id === z1.id)).toBe(true);
    const mv = (code: string, type: string) => p1.movements.find((m: any) => m.employee_code === code && m.movement_type === type);
    expect(mv(c.resign, 'resignation')).toMatchObject({ movement_date: `${M1}-20` });
    expect(mv(c.back, 'return_to_work')).toMatchObject({ movement_date: `${M1}-12` });
    expect(mv(c.newHire, 'onboarding')).toBeTruthy();
    expect(Object.keys(p1.movements[0]).sort()).toEqual(['created_at', 'employee_code', 'employee_name', 'id', 'movement_date', 'movement_type', 'new_value', 'old_value', 'store_id']);
    expect(p1.stores.some((s: any) => s.id === z1.id && s.store_code === 'ZT01')).toBe(true);
    expect(p1.stores.every((s: any) => s.store_code !== '0000')).toBe(true);

    // 真的跑初始化後，名單逐欄位相同
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    await initOk({ month: M1, store: z2.id, now: NOW_CUR });
    expect(norm(p1.rows)).toEqual(await realRows([z1.id], M1));
    expect(norm(p2.rows)).toEqual(await realRows([z2.id], M1));
    expect(norm(p1.rows).length).toBeGreaterThan(5);
  });

  test('不帶門市（全部門市）的預覽：測試門市的列與逐店預覽相同', async () => {
    await seedScenario();
    const one = await previewOk({ month: M1, store: z1.id });
    const allP = await previewOk({ month: M1 });
    expect(norm(allP.rows.filter((r: any) => r.store_id === z1.id))).toEqual(norm(one.rows));
    expect(allP.init.stores.length).toBeGreaterThanOrEqual(2);
    const zt = allP.rows.filter((r: any) => ids().includes(r.store_id));
    await initOk({ month: M1, store: z1.id, now: NOW_CUR });
    await initOk({ month: M1, store: z2.id, now: NOW_CUR });
    expect(norm(zt)).toEqual(await realRows(ids(), M1));
  });

  test('不留痕：預覽（含連鎖）前後，名單、月摘要、調整紀錄、待重新確認、執行紀錄、升遷佇列、主檔、異動全部完全相同', async () => {
    await seedScenario();
    const before = await snapshot(all());
    await previewOk({ month: M1, store: z1.id });
    await previewOk({ month: M1 });
    await previewOk({ month: M2, chain: true });
    const after = await snapshot(all());
    expect(after).toEqual(before);
    expect(await realRows(ids(), M1)).toEqual([]);
    expect(await realRows(ids(), M2)).toEqual([]);
    // 執行紀錄也沒有多出 2099 的列
    const runs = await adminDb().from('monthly_init_runs').select('id').like('year_month', '2099-%');
    expect(runs.data || []).toEqual([]);
  });

  test('p_chain：預覽 M+2 ＝ 先真跑 M+1 再真跑 M+2；prev_rows ＝ 模擬出的 M+1', async () => {
    await seedScenario();
    // M+2 的異動：離職、留停、新進
    await hist(c.keep, z1, 'resignation', `${M2}-10`);
    await hist(c.late, z1, 'onboarding', `${M2}-05`, { new: 'active' });
    await hist(c.gone2, z2, 'onboarding', `${M1}-03`, { new: 'active' });
    const p = await previewOk({ month: M2, chain: true });
    expect(p).toMatchObject({ month: M2, prev_month: M1, chained: true });
    expect(p.chain_summary).toMatchObject({ stores_total: expect.any(Number) });
    expect(p.init).toMatchObject({ month: M2 });
    const ztRows = (rows: any[]) => norm(rows.filter((r) => ids().includes(r.store_id)));
    expect(ztRows(p.rows).length).toBeGreaterThan(0);
    expect(ztRows(p.prev_rows).length).toBeGreaterThan(0);
    expect(await realRows(ids(), M1)).toEqual([]);

    for (const z of [z1, z2, z3, z4, z5]) await initOk({ month: M1, store: z.id, now: NOW_CUR });
    for (const z of [z1, z2, z3, z4, z5]) await initOk({ month: M2, store: z.id, now: NOW_NEXT });
    expect(ztRows(p.prev_rows)).toEqual(await realRows(ids(), M1));
    expect(ztRows(p.rows)).toEqual(await realRows(ids(), M2));
    expect(p.rows.find((r: any) => r.employee_code === c.keep)).toMatchObject({ monthly_status: 'resigned' });
    expect(p.rows.find((r: any) => r.employee_code === c.late)).toMatchObject({ monthly_status: 'new_hire' });
  });

  test('時間限制：次月 1 號之前仍可預覽，初始化本身仍被擋（WORKSPACE_TOO_EARLY）', async () => {
    await seedScenario();
    const early = '2099-08-31T23:59:00+08:00';
    const blocked = await initRpc({ month: M1, store: z1.id, now: early, dryRun: false });
    expect(blocked.error?.message || '').toContain('WORKSPACE_TOO_EARLY');
    const p = await previewOk({ month: M1, store: z1.id }); // 真實時間遠早於 2099-09-01，預覽照常成功
    expect(p.rows.length).toBeGreaterThan(0);
    const blockedAgain = await initRpc({ month: M1, store: z1.id, now: early, dryRun: false });
    expect(blockedAgain.error?.message || '').toContain('WORKSPACE_TOO_EARLY');
    expect(await realRows([z1.id], M1)).toEqual([]);
  });

  test('錯誤碼：月份格式、不存在／停用／總部 0000 門市', async () => {
    expect((await preview({ month: 'bad' })).error?.message || '').toContain('WORKSPACE_INVALID');
    expect((await preview({ month: '2099-13' })).error?.message || '').toContain('WORKSPACE_INVALID');
    expect((await preview({ month: M1, store: '00000000-0000-0000-0000-000000000000' })).error?.message || '').toContain('WORKSPACE_NOT_FOUND');
    const hq = await adminDb().from('stores').select('id').eq('store_code', '0000').maybeSingle();
    if (hq.data?.id) expect((await preview({ month: M1, store: hq.data.id })).error?.message || '').toContain('WORKSPACE_NOT_FOUND');
  });

  test('權限：匿名與已登入身分都不能直接呼叫預覽函式', async () => {
    const guard = nodeRequire('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
    const { getAccount } = nodeRequire('../support/credentials.cjs') as { getAccount: (key: string) => { email: string; password: string } };
    const { env } = guard.assertDevEnvironment({ root: process.cwd() });
    const { createClient } = nodeRequire('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };
    const opt = { auth: { persistSession: false, autoRefreshToken: false } };
    const denied = /permission denied|not allowed|42501/i;
    const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, opt);
    const a = await anon.rpc('workspace_roster_preview_month', { p_actor: null, p_month: M1, p_store: null, p_chain: false });
    expect(a.error?.message || '').toMatch(denied);
    const acct = getAccount('admin');
    const authed = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, opt);
    const login = await authed.auth.signInWithPassword({ email: acct.email, password: acct.password });
    expect(login.error).toBeNull();
    const b = await authed.rpc('workspace_roster_preview_month', { p_actor: adminUserId(), p_month: M1, p_store: null, p_chain: false });
    expect(b.error?.message || '').toMatch(denied);
  });
});
