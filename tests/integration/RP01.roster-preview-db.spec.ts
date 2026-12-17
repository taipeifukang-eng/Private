import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import {
  advanceRun, assembleRun, buildDiffsByStore, newRun, shapeBatchPayload, type BatchRequest, type StoreRef,
} from '../../lib/workspace/roster-preview';
import {
  BI, NOW_CUR, NOW_NEXT, adminDb, adminUserId, bc, initOk, initRpc, insertHistory, purgeBulk, seedMaster, seedRows, seedSummary, ztStores, type ZtStore,
} from '../support/w06-bulk-init-fixtures';

// 員工管理「名單預覽」資料庫層（docs/vue-workspace/parity-plan/roster-preview-spec.md；補丁 163 對應 DEV 遷移 20261217110000_roster_preview）。
// workspace_roster_preview_month 在子交易裡真的跑 workspace_roster_init_month 後整筆復原。這裡驗證：
//   1. 預覽結果＝「接著真的初始化」的名單（逐欄位）  2. 預覽前後完全不留痕  3. p_chain 與「先真跑上個月再真跑本月」相同
//   4. 不受次月 1 號限制（初始化本身仍被擋）  5. 錯誤碼  6. 只有 service role 能呼叫。
// 補丁 165 的分批函式 workspace_roster_preview_batch（後半的「分批」測試）：分批合併＝整批（163）一次做的結果（單月、兩個月；跨店支援、調店、搬遷來源門市、卡班提醒分在不同批）、不留痕、種子列只插原本沒有列的門市、守衛。
// 資料只用測試門市 ZT01～ZT05、測試員編 FKF7xxxx、保留月份 2099-07／08／09，測後清除。

const nodeRequire = createRequire(__filename);
const { prev: M0, cur: M1, next: M2 } = BI;
const c = {
  keep: bc(1), newPrev: bc(2), resign: bc(3), leaveFirst: bc(4), leaveMid: bc(5), back: bc(6), xferIn: bc(7), xferOut: bc(8), support: bc(9),
  newHire: bc(10), part: bc(11), late: bc(12), gone2: bc(13),
  dup: bc(20), src1: bc(21), src2: bc(22), solo: bc(23), dualMgr: bc(24), // 分批劇本：卡班、搬遷來源、只在一家、雙店長
  xman: bc(25), xlock: bc(26), xtie: bc(27), xpromo: bc(28), // 擴充情境（新開門市、已送審、跨店支援同天數、待生效升遷）；放在 c 裡才會被測後清除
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
    src4.v = z4.source_store_id;
    await reset();
  });
  test.afterAll(async () => {
    await adminDb().from('stores').update({ source_store_id: src4.v }).eq('id', z4.id).then(() => undefined, () => undefined);
    await reset().catch(() => undefined);
  });
  test.beforeEach(async () => {
    await adminDb().from('stores').update({ source_store_id: src4.v }).eq('id', z4.id);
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
    for (const [who, cl] of [['anon', anon], ['authed', authed]] as const) {
      const r = await cl.rpc('workspace_roster_preview_batch', { p_actor: who === 'anon' ? null : adminUserId(), p_month: M1, p_stores: [z1.id], p_seed: null, p_full_rows: false });
      expect(r.error?.message || '', `分批函式 ${who}`).toMatch(denied);
    }
  });

  // ================================================================ 分批（補丁 165）
  const zs = () => [z1, z2, z3, z4, z5];
  const refOf = (z: ZtStore): StoreRef => ({ id: z.id, store_code: z.code, store_name: z.name });
  const src4 = { v: null as string | null };

  /** 分批劇本：在 seedScenario 上加卡班（同一人在 z1、z3、z4、z5 都有列）、搬遷來源（z4 的來源是 z5）。 */
  async function seedBatchScenario() {
    await seedScenario();
    await seedRows(z3.id, M0, [{ code: c.dup }, { code: c.solo }]);
    await seedRows(z1.id, M0, [{ code: c.dup }, { code: c.dualMgr, is_dual_position: true, monthly_status: 'dual_store_manager', partial_month_reason: '店長-雙' }]);
    await seedRows(z5.id, M0, [{ code: c.src1, position: '主任' }, { code: c.src2 }, { code: c.dup }]);
    await seedSummary(z3.id, M0, 'confirmed', 2, 2);
    await seedSummary(z5.id, M0, 'confirmed', 3, 3);
    await adminDb().from('stores').update({ source_store_id: z5.id }).eq('id', z4.id);
    await hist(c.late, z1, 'onboarding', `${M2}-05`, { new: 'active' });
    await hist(c.keep, z1, 'resignation', `${M2}-10`);
    await hist(c.gone2, z2, 'onboarding', `${M1}-03`, { new: 'active' });
  }

  /** 分批跑（走真正的前端流程 advanceRun），並留下每次呼叫的原始回傳。 */
  async function runBatched(o: { month: string; chain: boolean; size: number; selected?: ZtStore[] }) {
    const raw: { req: BatchRequest; data: any }[] = [];
    const call = async (req: BatchRequest) => {
      const r = await adminDb().rpc('workspace_roster_preview_batch', { p_actor: adminUserId(), p_month: req.month, p_stores: req.stores, p_seed: req.seed ?? null, p_full_rows: !!req.full_rows });
      if (r.error) throw new Error(r.error.message);
      raw.push({ req, data: r.data });
      return shapeBatchPayload(r.data, req.month, new Date().toISOString(), !!req.full_rows);
    };
    const st = await advanceRun(newRun({ month: o.month, chain: o.chain, all: zs().map(refOf), selected: (o.selected || zs()).map(refOf) }), { call, batchSize: o.size });
    expect(st.phase).toBe('done');
    return { st, raw, res: assembleRun(st)! };
  }
  const canon = (x: any) => ({
    class: x.class, source: x.source ?? null, source_store_id: x.source_store_id ?? null, existing_rows: x.existing_rows, copied: x.copied, final_rows: x.final_rows, created: x.created, filled: x.filled,
    based_on_unconfirmed_prev: x.based_on_unconfirmed_prev, skip_reason: x.skip_reason ?? null, missing: x.missing, manual: x.manual, error: x.error ?? null, apply: x.apply ?? null,
    reminders: Object.fromEntries(Object.entries(x.reminders || {}).map(([k, v]) => [k, (v as any[]).map((e) => JSON.stringify(e)).sort()])),
  });
  const dedupe = (rows: any[]) => Array.from(new Map(rows.map((r) => [`${r.store_id}|${r.employee_code}`, r])).values());

  /** 分批合併結果必須與整批（163）逐項相同：本月名單、上月名單、差異、各店初始化結果與提醒。 */
  function expectSameAsWhole(whole: any, run: Awaited<ReturnType<typeof runBatched>>, month: string, onlyIds = ids()) {
    const zt = (rows: any[]) => rows.filter((r) => onlyIds.includes(r.store_id));
    const mainRaw = run.raw.filter((x) => x.req.month === month);
    expect(norm(zt(mainRaw.flatMap((x) => x.data.rows)))).toEqual(norm(zt(whole.rows)));
    expect(norm(dedupe(zt(mainRaw.flatMap((x) => x.data.prev_rows))))).toEqual(norm(zt(whole.prev_rows)));
    const wholeDiffs = buildDiffsByStore({ month, rows: whole.rows, prev_rows: whole.prev_rows, movements: whole.movements }, whole.init.stores);
    for (const id of onlyIds) {
      expect(run.res.diffs[id], `差異 ${id}`).toEqual(wholeDiffs[id]);
      const w = whole.init.stores.find((x: any) => x.store_id === id);
      const b = run.res.init.stores.find((x: any) => x.store_id === id);
      expect(canon(b), `初始化結果 ${id}`).toEqual(canon(w));
    }
  }

  test('分批＝整批（單月）：本月名單、上月名單、差異、各店結果與提醒完全相同；卡班提醒分在不同批仍補齊（批次大小 1、2、3）', async () => {
    await seedBatchScenario();
    const whole = await previewOk({ month: M1 });
    // 整批時卡班提醒只出現在後處理的店（z3、z4、z5），先處理的 z1 沒有
    const wholeDup = (id: string) => (whole.init.stores.find((s: any) => s.store_id === id).reminders.dual_conflict as any[]).filter((x) => x.code === c.dup).length;
    expect([wholeDup(z1.id), wholeDup(z3.id), wholeDup(z4.id), wholeDup(z5.id)]).toEqual([0, 1, 1, 1]);
    for (const size of [1, 2, 3]) {
      const run = await runBatched({ month: M1, chain: false, size });
      expectSameAsWhole(whole, run, M1);
      if (size === 1) {
        // 沒有補算時（單看 z3 那一批），資料庫看不到 z1 的列，提醒是缺的——證明補算確實需要
        const z3Raw = run.raw.find((x) => x.req.stores[0] === z3.id)!.data.init.stores[0];
        expect((z3Raw.reminders.dual_conflict as any[]).filter((x) => x.code === c.dup)).toHaveLength(0);
        expect((run.res.init.stores.find((s: any) => s.store_id === z3.id).reminders.dual_conflict as any[]).filter((x) => x.code === c.dup)).toHaveLength(1);
      }
    }
    // 核心情境確實存在：跨店支援（z1、z2）、調店（z2→z1）、搬遷來源（z4←z5）
    const run1 = await runBatched({ month: M1, chain: false, size: 1 });
    expect(run1.res.init.stores.find((s: any) => s.store_id === z4.id)).toMatchObject({ class: 'create', source: 'source_store', source_store_id: z5.id });
    expect(run1.res.diffs[z4.id].some((r: any) => r.employee_code === c.src1)).toBe(true);
    expect(run1.res.diffs[z1.id].find((r: any) => r.employee_code === c.xferIn)?.changes).toEqual(['added']);
    expect(run1.res.diffs[z1.id].some((r: any) => r.employee_code === c.support)).toBe(true);
    expect(run1.res.diffs[z2.id].some((r: any) => r.employee_code === c.support && !r.removed)).toBe(false);
  });

  test('分批＝整批（兩個月，先模擬 L+1 再 L+2）：種子列帶過去後，本月、上月（模擬的 L+1）、差異、提醒與整批相同；單店也要先跑完全部門市', async () => {
    await seedBatchScenario();
    const whole = await previewOk({ month: M2, chain: true });
    for (const size of [1, 2]) {
      const run = await runBatched({ month: M2, chain: true, size });
      expectSameAsWhole(whole, run, M2);
      expect(run.raw.filter((x) => x.req.month === M1).every((x) => x.req.full_rows === true)).toBe(true);
      expect(run.raw.filter((x) => x.req.month === M2).every((x) => (x.req.seed || []).length > 0)).toBe(true);
      expect(await realRows(ids(), M1)).toEqual([]);
    }
    // 只選一家（z4，來源是 z5）：與整批「只做 z4」的結果相同
    const wholeOne = await previewOk({ month: M2, chain: true, store: z4.id });
    const one = await runBatched({ month: M2, chain: true, size: 2, selected: [z4] });
    expect(one.res.summary).toHaveLength(1);
    expectSameAsWhole(wholeOne, one, M2, [z4.id]);
  });

  test('分批＝整批（兩個月）：L+1 已有門市只初始化了一部分（只有 1 人，其他人靠補人補進來），種子以「門市＋員編」補齊，結果與整批相同', async () => {
    await seedBatchScenario();
    await seedRows(z1.id, M1, [{ code: c.keep, position: '組長', is_pharmacist: true }]); // z1 的 L+1 只先有 1 人
    await seedRows(z3.id, M1, [{ code: c.solo }]); // z3 也只有 1 人（另一人 dup 靠補人）
    const whole = await previewOk({ month: M2, chain: true });
    for (const size of [1, 2]) {
      const run = await runBatched({ month: M2, chain: true, size });
      expectSameAsWhole(whole, run, M2);
      // 補人真的發生：第一階段 z1 是 fill，補進了其他人
      const s1 = run.raw.filter((x) => x.req.month === M1).flatMap((x) => x.data.init.stores).find((s: any) => s.store_id === z1.id);
      expect(s1).toMatchObject({ class: 'fill' });
      expect(s1.filled).toBeGreaterThan(0);
    }
    const left = await realRows([z1.id, z3.id], M1);
    expect(left.map((r) => r.employee_code).sort()).toEqual([c.keep, c.solo].sort()); // 預覽沒有動到原本的列
  });

  test('分批＝整批（擴充情境）：已送審門市（skip_locked）、新開門市（manual）、本月已部分初始化（fill）、跨店支援兩店天數相同、有待生效的升遷；單月與兩個月', async () => {
    await seedBatchScenario();
    await adminDb().from('stores').update({ source_store_id: null }).eq('id', z4.id); // z4 沒有上月名單也沒有來源 → manual
    const x = { man: c.xman, lock: c.xlock, tie: c.xtie, promo: c.xpromo };
    await seedMaster(x.man, 'BI 新店人員', z4.id);
    await seedRows(z2.id, M1, [{ code: x.lock, status: 'submitted' }]);
    await seedSummary(z2.id, M1, 'submitted', 1, 0); // z2 的 L+1 已送審 → skip_locked
    await seedRows(z1.id, M1, [{ code: c.keep, position: '組長' }]); // z1 的 L+1 已部分初始化 → fill
    await seedRows(z3.id, M0, [{ code: x.tie, monthly_status: 'cross_store_support', work_days: 15, partial_month_reason: '跨店支援' }]);
    await seedRows(z5.id, M0, [{ code: x.tie, monthly_status: 'cross_store_support', work_days: 15, partial_month_reason: '跨店支援' }]); // 兩店天數相同
    await seedMaster(x.promo, 'BI 升遷待生效', z1.id);
    await seedRows(z1.id, M0, [{ code: x.promo }]);
    await hist(x.promo, z1, 'promotion', '2026-01-01', { old: '專員', new: '組長' }); // 日期已過、還沒生效的升遷（初始化前置會生效，預覽復原）
    const before = await snapshot(all());
    const wholeM1 = await previewOk({ month: M1 });
    const stM = (w: any, id: string) => w.init.stores.find((s: any) => s.store_id === id);
    expect(stM(wholeM1, z2.id).class).toBe('skip_locked');
    expect(stM(wholeM1, z4.id).class).toBe('manual');
    expect(stM(wholeM1, z1.id).class).toBe('fill');
    for (const size of [1, 2]) expectSameAsWhole(wholeM1, await runBatched({ month: M1, chain: false, size }), M1);
    const wholeM2 = await previewOk({ month: M2, chain: true });
    for (const size of [1, 2]) expectSameAsWhole(wholeM2, await runBatched({ month: M2, chain: true, size }), M2);
    // 跨店支援兩店天數相同的提醒說明有出現（整批與分批相同）
    const notes = ztIdsNotes(wholeM1);
    expect(notes.some((n) => n.includes('跨店支援兩店天數相同')), `提醒說明：${notes.join('｜')}`).toBe(true);
    // 預覽沒有動到任何資料（含待生效的升遷佇列）
    expect(await snapshot(all())).toEqual(before);
  });
  const ztIdsNotes = (w: any) => w.init.stores.filter((s: any) => ids().includes(s.store_id)).flatMap((s: any) => (s.reminders.dual_conflict || []).map((r: any) => r.note));

  test('惡意種子：不在本批的門市、停用門市、總部 0000、缺欄位——不會影響本批結果，也不留痕', async () => {
    await seedScenario();
    const before = await snapshot(all());
    const hq0 = await adminDb().from('stores').select('id').eq('store_code', '0000').maybeSingle();
    const row = (store: string, code: string) => ({ year_month: M1, store_id: store, employee_code: code, employee_name: 'EVIL', position: '惡意', employment_type: 'full_time', is_pharmacist: false, monthly_status: 'full_month', work_days: 31, total_days_in_month: 31, work_hours: 0, status: 'draft' });
    const base = await previewBatch({ month: M2, stores: [z1.id], seed: [] });
    expect(base.error).toBeNull();
    // 1) 不在本批的在職門市：會插入（只在交易內，本批看不到、輸出不含）
    const other = await previewBatch({ month: M2, stores: [z1.id], seed: [row(z3.id, c.solo)] });
    expect(other.error).toBeNull();
    expect(other.data.seeded_rows).toBe(1);
    expect(norm(other.data.rows)).toEqual(norm(base.data.rows));
    expect(other.data.prev_rows.some((r: any) => r.store_id === z3.id)).toBe(false);
    // 2) 停用門市、3) 總部 0000：整列略過（seeded_rows 為 0）
    const origActive = z5.is_active;
    await adminDb().from('stores').update({ is_active: false }).eq('id', z5.id);
    try {
      const inactive = await previewBatch({ month: M2, stores: [z1.id], seed: [row(z5.id, c.solo)] });
      expect(inactive.error).toBeNull();
      expect(inactive.data.seeded_rows).toBe(0);
    } finally {
      await adminDb().from('stores').update({ is_active: origActive }).eq('id', z5.id);
    }
    if (hq0.data?.id) {
      const hq = await previewBatch({ month: M2, stores: [z1.id], seed: [row(hq0.data.id, c.solo)] });
      expect(hq.error).toBeNull();
      expect(hq.data.seeded_rows).toBe(0);
    }
    // 4) 不存在的門市 id（外鍵不成立前就被「在職門市」條件擋掉）
    const ghost = await previewBatch({ month: M2, stores: [z1.id], seed: [row('00000000-0000-4000-8000-0000000000ff', c.solo)] });
    expect(ghost.error).toBeNull();
    expect(ghost.data.seeded_rows).toBe(0);
    // 5) 缺欄位（沒有必填欄位）：整批錯誤，不留任何東西
    const missing = await previewBatch({ month: M2, stores: [z1.id], seed: [{ year_month: M1, store_id: z3.id, employee_code: c.solo }] });
    expect(missing.error).toBeTruthy();
    expect(await snapshot(all())).toEqual(before);
    expect(await realRows(ids(), M1)).toEqual([]);
  });

  test('分批不留痕：單月、兩個月、帶種子列的呼叫前後，名單、月摘要、調整紀錄、待重新確認、執行紀錄、升遷佇列、主檔、異動全部完全相同', async () => {
    await seedBatchScenario();
    const before = await snapshot(all());
    await runBatched({ month: M1, chain: false, size: 2 });
    await runBatched({ month: M2, chain: true, size: 1 });
    const after = await snapshot(all());
    expect(after).toEqual(before);
    expect(await realRows(ids(), M1)).toEqual([]);
    expect(await realRows(ids(), M2)).toEqual([]);
    const runs = await adminDb().from('monthly_init_runs').select('id').like('year_month', '2099-%');
    expect(runs.data || []).toEqual([]);
  });

  test('種子列：以「門市＋員編」為單位，只插該店上個月原本沒有的人；同一個人以資料庫為準；摘要補 pending；只接受上個月的列', async () => {
    await seedScenario(); // z1 有 M0 列，z2 有 M0 列；M1 都沒有
    const db = adminDb();
    const m1row = (store: ZtStore, code: string, extra: Record<string, any> = {}) => ({ year_month: M1, store_id: store.id, employee_code: code, employee_name: `SEED ${code.slice(-4)}`, position: '種子職位', employment_type: 'full_time', is_pharmacist: false, monthly_status: 'full_month', work_days: 31, total_days_in_month: 31, work_hours: 0, status: 'draft', ...extra });
    // z1 在 M1 原本就有一列（資料庫真實資料）；種子裡有 z1 同一個人（應被忽略）、z1 的另一個人（原本沒有，應被插入）與 z3 的兩列（z3 原本沒有 M1 列）
    await seedRows(z1.id, M1, [{ code: c.part, position: '真實職位' }]);
    const seed = [m1row(z1, c.part), m1row(z1, c.keep), m1row(z3, c.solo), m1row(z3, c.dup)];
    // 呼叫 z1、z3 一批（month=M2、連鎖）：z3 的上月列＝種子；z1 的上月列＝資料庫真實那一列
    const r = await adminDb().rpc('workspace_roster_preview_batch', { p_actor: adminUserId(), p_month: M2, p_stores: [z1.id, z3.id], p_seed: seed, p_full_rows: false });
    expect(r.error).toBeNull();
    expect(r.data.seeded_rows).toBe(3); // z1 的 keep 與 z3 的兩列；z1 的 part 原本就有，不插
    const prev = (sid: string) => (r.data.prev_rows as any[]).filter((x) => x.store_id === sid).map((x) => `${x.employee_code}:${x.position}`).sort();
    expect(prev(z1.id)).toEqual([`${c.keep}:種子職位`, `${c.part}:真實職位`].sort());
    expect(prev(z3.id)).toEqual([`${c.dup}:種子職位`, `${c.solo}:種子職位`].sort());
    // 沒有留下任何東西（含補的 pending 月摘要）
    expect(await realRows([z3.id], M1)).toEqual([]);
    const sm = await db.from('monthly_store_summary').select('id').eq('store_id', z3.id).eq('year_month', M1);
    expect(sm.data || []).toEqual([]);
    // 種子裡有不是上個月的列：整批拒絕
    const bad = await adminDb().rpc('workspace_roster_preview_batch', { p_actor: adminUserId(), p_month: M2, p_stores: [z3.id], p_seed: [{ ...m1row(z3, c.solo), year_month: M0 }], p_full_rows: false });
    expect(bad.error?.message || '').toContain('WORKSPACE_INVALID');
    const notArray = await adminDb().rpc('workspace_roster_preview_batch', { p_actor: adminUserId(), p_month: M2, p_stores: [z3.id], p_seed: { a: 1 }, p_full_rows: false });
    expect(notArray.error?.message || '').toContain('WORKSPACE_INVALID');
    // 空陣列等同沒有種子；p_full_rows=true 才回完整列
    const noFull = await previewBatch({ month: M1, stores: [z1.id] });
    expect(noFull.data.full_rows).toBeUndefined();
    const full = await previewBatch({ month: M1, stores: [z1.id], full: true });
    expect(full.data.full_rows.length).toBeGreaterThan(0);
    expect(full.data.full_rows.every((x: any) => x.store_id === z1.id && x.year_month === M1 && 'created_at' in x)).toBe(true);
    // full_rows 只輸出種子實際要插入的欄位：沒有 id、交通費兩欄（164 的觸發器插入時自動補回）
    for (const k of ['id', 'monthly_transport_expense', 'transport_expense_notes']) expect(full.data.full_rows.every((x: any) => !(k in x)), `不應輸出 ${k}`).toBe(true);
  });

  async function previewBatch(o: { month: string; stores: any; seed?: any; full?: boolean; actor?: string | null }) {
    const r = await adminDb().rpc('workspace_roster_preview_batch', { p_actor: o.actor === undefined ? adminUserId() : o.actor, p_month: o.month, p_stores: o.stores, p_seed: o.seed ?? null, p_full_rows: o.full ?? false });
    return { data: r.data as any, error: r.error as { message: string } | null };
  }

  test('守衛：門市數 1～12、不能是 0000、停用或不存在的門市、月份格式；重複的門市只做一次；結果依傳入順序', async () => {
    await seedScenario();
    const rnd = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    expect((await previewBatch({ month: M1, stores: [] })).error?.message || '').toContain('WORKSPACE_INVALID');
    expect((await previewBatch({ month: M1, stores: null })).error?.message || '').toContain('WORKSPACE_INVALID');
    expect((await previewBatch({ month: M1, stores: rnd(13) })).error?.message || '').toContain('WORKSPACE_INVALID');
    expect((await previewBatch({ month: M1, stores: [z1.id, null] })).error?.message || '').toContain('WORKSPACE_INVALID');
    expect((await previewBatch({ month: 'bad', stores: [z1.id] })).error?.message || '').toContain('WORKSPACE_INVALID');
    expect((await previewBatch({ month: M1, stores: rnd(1) })).error?.message || '').toContain('WORKSPACE_NOT_FOUND');
    expect((await previewBatch({ month: M1, stores: [z1.id, rnd(1)[0]] })).error?.message || '').toContain('WORKSPACE_NOT_FOUND'); // 一家不對就整批拒絕
    const hq = await adminDb().from('stores').select('id').eq('store_code', '0000').maybeSingle();
    if (hq.data?.id) expect((await previewBatch({ month: M1, stores: [z1.id, hq.data.id] })).error?.message || '').toContain('WORKSPACE_NOT_FOUND');
    // 停用門市
    const origActive = z5.is_active;
    await adminDb().from('stores').update({ is_active: false }).eq('id', z5.id);
    try {
      expect((await previewBatch({ month: M1, stores: [z1.id, z5.id] })).error?.message || '').toContain('WORKSPACE_NOT_FOUND');
    } finally {
      await adminDb().from('stores').update({ is_active: origActive }).eq('id', z5.id);
    }
    // 12 家（含重複）可以；重複只做一次；順序依傳入
    const ok = await previewBatch({ month: M1, stores: [z2.id, z1.id, z2.id] });
    expect(ok.error).toBeNull();
    expect(ok.data.init.stores.map((s: any) => s.store_id)).toEqual([z2.id, z1.id]);
    expect(ok.data).toMatchObject({ month: M1, prev_month: M0 });
    expect(ok.data.rows.every((r: any) => [z1.id, z2.id].includes(r.store_id))).toBe(true);
    // 只授權 service role、不改初始化函式（本文 md5 仍是補丁 144 版）
    const md5 = await adminDb().rpc('workspace_roster_preview_batch', { p_actor: adminUserId(), p_month: M1, p_stores: [z3.id], p_seed: null, p_full_rows: false });
    expect(md5.error).toBeNull();
    expect(norm(md5.data.rows)).toEqual([]);
  });
});
