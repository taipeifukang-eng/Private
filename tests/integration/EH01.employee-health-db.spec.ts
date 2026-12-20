import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import {
  EH, EH_CODE_RE, HEALTH_ITEMS, adminDb, adminUserId, codesOf, ehBad, ehDualAssign, ehFix, ehHealth, ehMaster, ehMovement, ehRoster, ehStores, ehc, masterById, mine, purgeEh,
  type EhStores, type HItem,
} from '../support/eh-fixtures';

// 員工主檔健檢 DEV 資料庫層（docs/vue-workspace/parity-plan/employee-health-spec.md）。
// 直接呼叫 workspace_employee_health／workspace_employee_health_fix（service role）。DEV 有真實資料，所以每個斷言都只看測試員編
// （FKF5####、ZHBAD###）的列；名單用保留月份 2099-10（A 項的 12 個月窗口外用 2098-09）；測後清除。畫面與 API 劇本在 tests/e2e/EH01.employee-health.e2e.spec.ts。

const nodeRequire = createRequire(__filename);
const M = EH.month;
// 補丁 166：只有「最新已初始化月份」（預設月份）可以一鍵更新，所以批次更新的測試用它（beforeAll 取得）；其餘列表型測試仍用保留月份 2099-10。
let LM = '';
const c = {
  ok: ehc(1), a1: ehc(2), a2: ehc(3), a3: ehc(4), b1: ehc(5), b2: ehc(6), c1: ehc(7), c2: ehc(8),
  d1: ehc(9), d2: ehc(10), d3: ehc(11), d4: ehc(12), d5: ehc(13), d6: ehc(14),
  e1: ehc(15), f1: ehc(16), f2: ehc(17), g1: ehc(18), h1: ehc(19), h2: ehc(20), h3: ehc(21), i1: ehc(22), i2: ehc(23), n1: ehc(24),
  j1: ehc(25), j2: ehc(26), j3: ehc(27), k1: ehc(28), k2: ehc(29), m1: ehc(30), m2: ehc(31), q1: ehc(32), q2: ehc(33),
  r1: ehc(34), r2: ehc(35), hq1: ehc(36), hq2: ehc(37), x1: ehc(38), x2: ehc(39), bad: ehBad(1),
};

// 16 項各自的「正例」與「反例」：反例用 neg 列出，必須完全不出現在該項。
const EXPECT: Record<HItem, { pos: string[]; neg: string[]; why: string }> = {
  A: { pos: [c.a1], neg: [c.a2, c.a3, c.ok], why: 'a1 名單有、主檔沒有；a2 名單在 12 個月窗口外、a3 名單在 0000 總部門市、ok 有主檔' },
  B: { pos: [c.b1], neg: [c.b2, c.x2, c.ok], why: 'b1 異動有、主檔沒有；b2 異動在 0000 總部門市、x2 最新一筆異動調到 0000（舊的一筆在門市）、ok 有主檔' },
  C: { pos: [c.c1, c.x1], neg: [c.c2, c.ok], why: 'c1 兩筆在職主檔；x1 一筆門市加一筆總部（0000）在職主檔也要列；c2 一筆在職加一筆離職、ok 只有一筆' },
  D: { pos: [c.d1], neg: [c.d2, c.d3, c.d4, c.d5, c.d6, c.ok], why: 'd1 在職沒名單；d2 到職日在 M 月底之後、d3 門市當月沒有任何名單、d4 總部人員、d5 留停、d6 掛 0000' },
  E: { pos: [c.e1], neg: [c.ok, c.c2], why: 'e1 名單有、主檔只有離職的；ok、c2 有在職主檔' },
  F: { pos: [c.f1], neg: [c.f2, c.x1, c.ok], why: 'f1 主檔 ZT02、最新入職異動在 ZT01；f2 異動有 ZT01 加未結束的雙店 ZT02、主檔在 ZT02；x1 沒有入職／調店異動不比；ok 同店' },
  G: { pos: [c.g1], neg: [c.ok], why: 'g1 姓名差一個字；ok 相同' },
  H: { pos: [c.h1, c.h2], neg: [c.h3, c.ok, c.hq1], why: 'h1 名單已確認、h2 名單未確認（沒有升職異動，只依名單歷史列出、不可修）；h3 current_position 與名單相同、hq1 總部人員' },
  I: { pos: [c.i1], neg: [c.i2, c.ok], why: 'i1 主檔正職、名單兼職；i2 名單同時有正職與兼職兩列、ok 相同' },
  N: { pos: [c.n1], neg: [c.ok], why: 'n1 主檔非藥師、名單藥師；ok 相同' },
  S: { pos: [], neg: ['FKF50001'], why: '只在最新已初始化月份比對名單與異動；測試月份 2099-10 不是最新，所以沒有 S（S 的正反例在 EH02）' },
  J: { pos: [c.j1], neg: [c.j2, c.j3, c.ok], why: 'j1 在職門市人員沒有門市；j2 已離職、j3 總部人員' },
  K: { pos: [c.k1, c.k2], neg: [c.e1, c.q2, c.ok], why: 'k1 在職但狀態 resigned、k2 非在職但狀態 active；e1、q2 離職且狀態 resigned' },
  M: { pos: [c.m1], neg: [c.m2, c.ok], why: 'm1 異動推算已離職但主檔仍在職；m2 離職後又到職、ok 沒有狀態異動（2099 的入職是未來日，不算）' },
  Q: { pos: [c.q1], neg: [c.q2, c.hq1, c.hq2, c.x1, c.ok, c.m2], why: 'q1 在職沒到職日；q2 已離職、hq1／hq2 總部人員；m2 主檔到職日與入職異動相同' },
  O: { pos: [c.bad], neg: [c.ok], why: 'ZHBAD001 不符合 FK 格式；ok 符合' },
  R: { pos: [c.r1], neg: [c.r2, c.ok], why: 'r1 在職掛在停用的 ZT05；r2 已離職、ok 在營業中的門市' },
};
const sorted = (a: string[]) => [...a].sort();

test.describe('EH01 員工主檔健檢（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let st: EhStores;
  let origZt05 = true;
  const storeIds = () => [st.ZT01.id, st.ZT02.id, st.ZT03.id, st.ZT04.id, st.ZT05.id, st.HQ.id];

  test.beforeAll(async () => {
    st = await ehStores();
    LM = (await ehHealth(null)).default_month;
    origZt05 = st.ZT05.is_active;
    await purgeEh(storeIds());
  });
  test.afterAll(async () => {
    await adminDb().from('stores').update({ is_active: origZt05 }).eq('id', st.ZT05.id).then(() => undefined, () => undefined);
    await purgeEh(storeIds()).catch(() => undefined);
  });

  // ------------------------------------------------------------------ 16 項正反例
  test.describe('16 項：每項至少一個正例、一個反例；總部人員與 0000 完全排除', () => {
    let res: Awaited<ReturnType<typeof ehHealth>>;
    test.beforeAll(async () => {
      test.setTimeout(240_000);
      await purgeEh(storeIds());
      await adminDb().from('stores').update({ is_active: false }).eq('id', st.ZT05.id);
      const z1 = st.ZT01.id, z2 = st.ZT02.id, z3 = st.ZT03.id, hqId = st.HQ.id;
      const prev = EH.old;
      // 正常人：主檔、名單、異動一致，應該在任何一項都不出現
      await ehMaster(c.ok, '正常甲', z1);
      await ehRoster(z1, M, c.ok, '正常甲');
      await ehMovement(c.ok, '正常甲', z1, 'onboarding', '2099-01-01');
      // A／B
      await ehRoster(z1, M, c.a1, '甲A');
      await ehRoster(z1, prev, c.a2, '甲A舊');
      await ehRoster(hqId, M, c.a3, '總部A');
      await ehMovement(c.b1, '乙B', z1, 'onboarding', '2099-09-05');
      await ehMovement(c.b2, '總部B', hqId, 'onboarding', '2099-09-05');
      // C
      await ehMaster(c.c1, '丙C', z1);
      await ehMaster(c.c1, '丙C', z1);
      await ehRoster(z1, M, c.c1, '丙C');
      await ehMaster(c.c2, '丙D', z1);
      await ehMaster(c.c2, '丙D', z1, { active: false, status: 'resigned' });
      await ehRoster(z1, M, c.c2, '丙D');
      // D
      await ehMaster(c.d1, '丁一', z1);
      await ehMaster(c.d2, '丁二', z1, { start_date: '2099-12-01' });
      await ehMaster(c.d3, '丁三', z3);
      await ehMaster(c.d4, '丁四', z1, { staff_type: 'hq' });
      await ehMaster(c.d5, '丁五', z1, { status: 'leave_without_pay' });
      await ehMaster(c.d6, '丁六', hqId);
      // E／F
      await ehMaster(c.e1, '戊E', z1, { active: false, status: 'resigned' });
      await ehRoster(z1, M, c.e1, '戊E');
      await ehMaster(c.f1, '己F', z2, { start_date: '2026-01-05' });
      await ehRoster(z1, M, c.f1, '己F');
      await ehMovement(c.f1, '己F', z1, 'onboarding', '2026-01-05');
      await ehMaster(c.f2, '己雙', z2, { start_date: '2026-01-05' });
      await ehRoster(z1, M, c.f2, '己雙');
      await ehRoster(z2, M, c.f2, '己雙');
      await ehMovement(c.f2, '己雙', z1, 'onboarding', '2026-01-05');
      await ehDualAssign(c.f2, '己雙', [z1, z2], '2026-02-01');
      // G
      await ehMaster(c.g1, '陳大文', z1);
      await ehRoster(z1, M, c.g1, '陳大雯');
      // H／I／N
      await ehMaster(c.h1, '庚H一', z1);
      await ehRoster(z1, M, c.h1, '庚H一', { position: '組長', status: 'confirmed' });
      await ehMaster(c.h2, '庚H二', z1);
      await ehRoster(z1, M, c.h2, '庚H二', { position: '組長' });
      await ehMaster(c.h3, '庚H三', z1, { position: '專員', current_position: '店長' });
      await ehRoster(z1, M, c.h3, '庚H三', { position: '店長' });
      await ehMaster(c.i1, '辛I一', z1);
      await ehRoster(z1, M, c.i1, '辛I一', { type: 'part_time', status: 'confirmed' });
      await ehMaster(c.i2, '辛I二', z1);
      await ehRoster(z1, M, c.i2, '辛I二');
      await ehRoster(z1, M, c.i2, '辛I二', { type: 'part_time' });
      await ehMaster(c.n1, '壬N', z1);
      await ehRoster(z1, M, c.n1, '壬N', { pharmacist: true, status: 'confirmed' });
      // J／K
      await ehMaster(c.j1, '癸J一', null);
      await ehMaster(c.j2, '癸J二', null, { active: false, status: 'resigned' });
      await ehMaster(c.j3, '癸J三', null, { staff_type: 'hq' });
      await ehMaster(c.k1, '子K一', z1, { status: 'resigned' });
      await ehRoster(z1, M, c.k1, '子K一');
      await ehMaster(c.k2, '子K二', z1, { active: false, status: 'active' });
      // M
      await ehMaster(c.m1, '丑M一', z1);
      await ehRoster(z1, M, c.m1, '丑M一');
      await ehMovement(c.m1, '丑M一', z1, 'resignation', '2026-01-30');
      await ehMaster(c.m2, '丑M二', z1, { start_date: '2026-01-20' });
      await ehRoster(z1, M, c.m2, '丑M二');
      await ehMovement(c.m2, '丑M二', z1, 'resignation', '2026-01-10');
      await ehMovement(c.m2, '丑M二', z1, 'onboarding', '2026-01-20');
      // Q／O／R
      await ehMaster(c.q1, '寅Q一', z1, { start_date: null });
      await ehRoster(z1, M, c.q1, '寅Q一');
      await ehMaster(c.q2, '寅Q二', z1, { start_date: null, active: false, status: 'resigned' });
      await ehMaster(c.bad, '卯O', z1);
      await ehRoster(z1, M, c.bad, '卯O');
      await ehMaster(c.r1, '辰R一', st.ZT05.id);
      await ehMaster(c.r2, '辰R二', st.ZT05.id, { active: false, status: 'resigned' });
      // 同員編門市與總部兩筆在職主檔：總部那筆不被 F／Q 檢查；B 先取最新異動再排除 0000
      await ehMaster(c.x1, '雙X', z1);
      await ehMaster(c.x1, '雙X', hqId, { start_date: null });
      await ehRoster(z1, M, c.x1, '雙X');
      await ehMovement(c.x2, '調總部', z1, 'onboarding', '2099-05-01');
      await ehMovement(c.x2, '調總部', hqId, 'store_transfer', '2099-08-01');
      // 總部人員：就算有問題也完全不檢查
      await ehMaster(c.hq1, '總部甲', z1, { staff_type: 'hq', start_date: null, status: 'resigned' });
      await ehRoster(z1, M, c.hq1, '總部甲', { position: '組長' });
      await ehMaster(c.hq2, '總部乙', hqId, { start_date: null });
      res = await ehHealth(M);
    });

    for (const item of HEALTH_ITEMS) {
      test(`${item} 項：${EXPECT[item].why}`, () => {
        const got = codesOf(res, item);
        expect(got, `${item} 項的測試員編`).toEqual(sorted(EXPECT[item].pos));
        for (const code of EXPECT[item].neg) expect(got, `${code} 不該出現在 ${item} 項`).not.toContain(code);
      });
    }

    test('總部人員（staff_type=hq）與掛 0000 門市的人，任何一項都不出現', () => {
      const hqCodes = [c.hq1, c.hq2, c.d4, c.d6, c.j3, c.a3, c.b2];
      const bad = mine(res).filter((x) => hqCodes.includes(x.employee_code));
      expect(bad.map((x) => `${x.item}:${x.employee_code}`)).toEqual([]);
    });

    test('正常人沒有任何問題', () => {
      expect(mine(res).filter((x) => x.employee_code === c.ok)).toEqual([]);
    });

    test('H／I／N：選的不是最新已初始化月份時一律只列出、不可更新（補丁 166）；仍附上舊值與新值', () => {
      expect(res.is_latest_month).toBe(false);
      const h = mine(res).filter((x) => x.item === 'H');
      const h1 = h.find((x) => x.employee_code === c.h1)!;
      const h2 = h.find((x) => x.employee_code === c.h2)!;
      expect(h1.fixable).toBe(false);
      expect(h2.fixable).toBe(false);
      expect(h1.data).toMatchObject({ old: '專員', new: '組長', source: 'roster_history', roster_status: 'confirmed' });
      expect(h1.data.master_id).toBe(h1.master_id);
      const i1 = mine(res).find((x) => x.item === 'I' && x.employee_code === c.i1)!;
      expect(i1).toMatchObject({ fixable: false, data: expect.objectContaining({ old: 'full_time', new: 'part_time' }) });
      const n1 = mine(res).find((x) => x.item === 'N' && x.employee_code === c.n1)!;
      expect(n1).toMatchObject({ fixable: false, data: expect.objectContaining({ old: 'false', new: 'true' }) });
    });

    test('G 項顯示姓名兩邊；C 項列出每一筆主檔；F 項列出名單門市', () => {
      const g = mine(res).find((x) => x.item === 'G')!;
      expect(g.data).toMatchObject({ master_name: '陳大文', roster_name: '陳大雯' });
      const cc = mine(res).find((x) => x.item === 'C')!;
      expect(cc.data.masters).toHaveLength(2);
      const f = mine(res).find((x) => x.item === 'F' && x.employee_code === c.f1)!;
      expect(f.store_code).toBe('ZT02');
      expect(f.data.exp_store_names).toEqual([st.ZT01.name]);
    });

    test('回傳結構：月份清單、17 項筆數、待處理總數；沒有重複的 (項目, 員編, 門市)', () => {
      expect(res.month).toBe(M);
      expect(res.months).toContain(M);
      expect(Object.keys(res.counts).sort()).toEqual([...HEALTH_ITEMS].sort());
      for (const item of HEALTH_ITEMS) expect(res.counts[item].open).toBeGreaterThanOrEqual(EXPECT[item].pos.length);
      expect(res.total_open).toBe(HEALTH_ITEMS.reduce((n, i) => n + res.counts[i].open, 0));
      const keys = res.items.map((x) => `${x.item}|${x.employee_code}|${x.store_id}`);
      expect(new Set(keys).size).toBe(keys.length);
      expect(res.default_month <= new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)).toBe(true);
    });

    test('月份格式不正確會被擋；沒指定月份用最近一個已建立名單的月份（不超過本月）', async () => {
      const bad = await adminDb().rpc('workspace_employee_health', { p_month: '2099-13' });
      expect(bad.error?.message || '').toContain('WORKSPACE_INVALID');
      const def = await ehHealth(null);
      expect(def.month).toBe(def.default_month);
      expect(def.month <= new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7)).toBe(true);
    });
  });

  // ------------------------------------------------------------------ 不再提醒
  test.describe('不再提醒標記', () => {
    let q1Id = '';
    test.beforeEach(async () => {
      await purgeEh(storeIds());
      q1Id = await ehMaster(c.q1, '寅Q一', st.ZT01.id, { start_date: null });
      await ehRoster(st.ZT01.id, M, c.q1, '寅Q一');
    });
    const row = async () => (await ehHealth(M)).items.find((x) => x.item === 'Q' && x.employee_code === c.q1)!;
    const ack = (fp: string, reason = '已確認是這樣', storeId: string | null = st.ZT01.id) =>
      adminDb().from('employee_health_acks').insert({ item: 'Q', employee_code: c.q1, store_id: storeId, fingerprint: fp, reason, created_by: adminUserId() });

    test('標記後預設算已標記、筆數移到「已標記」；指紋沒變就一直是已標記', async () => {
      const before = await ehHealth(M);
      const r0 = before.items.find((x) => x.item === 'Q' && x.employee_code === c.q1)!;
      expect(r0).toMatchObject({ acked: false, ack_changed: false, ack: null });
      const ins = await ack(r0.fingerprint);
      expect(ins.error).toBeNull();
      const after = await ehHealth(M);
      const r1 = after.items.find((x) => x.item === 'Q' && x.employee_code === c.q1)!;
      expect(r1.acked).toBe(true);
      expect(r1.ack_changed).toBe(false);
      expect(r1.ack).toMatchObject({ reason: '已確認是這樣', created_by: adminUserId() });
      expect(r1.ack?.created_at).toBeTruthy();
      expect(after.counts.Q.open).toBe(before.counts.Q.open - 1);
      expect(after.counts.Q.acked).toBe(before.counts.Q.acked + 1);
      expect(after.total_open).toBe(before.total_open - 1);
    });

    test('比對內容（指紋）改變就恢復提醒，並標示內容已變更；改回原值又回到已標記', async () => {
      const r0 = await row();
      expect((await ack(r0.fingerprint)).error).toBeNull();
      // 補丁 166：Q 的指紋是 id、主檔到職日、異動推算的到職日；補一筆入職異動讓推算到職日出現，指紋就改變（刪掉再回到原樣）
      const mv = await ehMovement(c.q1, '寅Q一', st.ZT01.id, 'onboarding', '2026-03-01');
      expect(q1Id).toBeTruthy();
      const changed = await row();
      expect(changed.fingerprint).not.toBe(r0.fingerprint);
      expect(changed).toMatchObject({ acked: false, ack_changed: true });
      expect(changed.ack?.reason).toBe('已確認是這樣');
      const total = await ehHealth(M);
      expect(total.counts.Q.changed).toBeGreaterThanOrEqual(1);
      await adminDb().from('employee_movement_history').delete().eq('id', mv);
      expect(await row()).toMatchObject({ acked: true, ack_changed: false });
    });

    test('取消標記就是刪除那一筆：刪掉後恢復為待處理', async () => {
      const r0 = await row();
      await ack(r0.fingerprint);
      const del = await adminDb().from('employee_health_acks').delete().eq('item', 'Q').eq('employee_code', c.q1);
      expect(del.error).toBeNull();
      expect(await row()).toMatchObject({ acked: false, ack_changed: false, ack: null });
    });

    test('唯一鍵 (項目, 員編, 門市)：同鍵不能重複；沒有門市（NULL）也一樣不能重複；原因不能是空白', async () => {
      const r0 = await row();
      expect((await ack(r0.fingerprint)).error).toBeNull();
      expect((await ack(r0.fingerprint)).error?.message || '').toMatch(/duplicate|unique|23505/i);
      expect((await ack(r0.fingerprint, 'x', null)).error).toBeNull();
      expect((await ack(r0.fingerprint, 'y', null)).error?.message || '').toMatch(/duplicate|unique|23505/i);
      expect((await ack(r0.fingerprint, '   ', st.ZT02.id)).error?.message || '').toMatch(/check|violates|23514/i);
    });

    test('不同門市的同員編標記互不影響', async () => {
      const r0 = await row();
      expect((await ack(r0.fingerprint, '別間門市', st.ZT02.id)).error).toBeNull();
      expect((await row()).acked).toBe(false);
    });
  });

  // ------------------------------------------------------------------ 批次更新
  test.describe('批次更新 H／I／N', () => {
    let ids: Record<string, string> = {};
    const item = (it: string, code: string, health: Awaited<ReturnType<typeof ehHealth>>) => {
      const r = health.items.find((x) => x.item === it && x.employee_code === code)!;
      return { item: it, employee_code: code, master_id: r.data.master_id, roster_id: r.data.roster_id, old: r.data.old, new: r.data.new };
    };
    test.beforeEach(async () => {
      await purgeEh(storeIds());
      const z1 = st.ZT01.id;
      ids = {};
      // 補丁 166：H 依名單更新只剩「兼職職稱」（名單是兼職助理／兼職專員／兼職藥師）與「主檔寫成代理店長」兩種；這裡用兼職職稱。
      ids.h1 = await ehMaster(c.h1, '庚H一', z1, { position: '新人' });
      await ehRoster(z1, LM, c.h1, '庚H一', { position: '兼職助理', status: 'confirmed' });
      ids.h2 = await ehMaster(c.h2, '庚H二', z1, { position: '新人' });
      await ehRoster(z1, LM, c.h2, '庚H二', { position: '兼職助理' });
      ids.i1 = await ehMaster(c.i1, '辛I一', z1);
      await ehRoster(z1, LM, c.i1, '辛I一', { type: 'part_time', status: 'confirmed' });
      ids.n1 = await ehMaster(c.n1, '壬N', z1);
      await ehRoster(z1, LM, c.n1, '壬N', { pharmacist: true, status: 'confirmed' });
      ids.hq1 = await ehMaster(c.hq1, '總部甲', z1, { staff_type: 'hq' });
      await ehRoster(z1, LM, c.hq1, '總部甲', { position: '組長', status: 'confirmed' });
    });

    test('已確認名單：H 更新職位與 current_position、I 更新正兼職、N 更新藥師；逐欄寫入更新紀錄；更新後不再出現', async () => {
      const health = await ehHealth(LM);
      const r = await ehFix(LM, [item('H', c.h1, health), item('I', c.i1, health), item('N', c.n1, health)]);
      expect(r.error).toBeNull();
      expect(r.data).toMatchObject({ month: LM, updated: 3, skipped: 0 });
      expect((r.data.results as any[]).map((x) => x.status)).toEqual(['updated', 'updated', 'updated']);
      expect(await masterById(ids.h1)).toMatchObject({ position: '兼職助理', current_position: '兼職助理' });
      expect(await masterById(ids.i1)).toMatchObject({ employment_type: 'part_time' });
      expect(await masterById(ids.n1)).toMatchObject({ is_pharmacist: true });
      const log = await adminDb().from('employee_health_fix_log').select('*').in('employee_code', [c.h1, c.i1, c.n1]).order('item');
      expect(log.data).toHaveLength(4);
      const h = (log.data as any[]).filter((x) => x.item === 'H');
      expect(h.map((x) => x.field).sort()).toEqual(['current_position', 'position']);
      expect(h[0]).toMatchObject({ employee_code: c.h1, master_id: ids.h1, old_value: '新人', new_value: '兼職助理', year_month: LM, actor: adminUserId() });
      expect(h[0].roster_id).toBeTruthy();
      expect((log.data as any[]).find((x) => x.item === 'N')).toMatchObject({ field: 'is_pharmacist', old_value: 'false', new_value: 'true' });
      const after = await ehHealth(LM);
      for (const [it, code] of [['H', c.h1], ['I', c.i1], ['N', c.n1]] as const) expect(after.items.some((x) => x.item === it && x.employee_code === code)).toBe(false);
    });

    test('名單未確認的列不能更新（跳過、主檔不動、不寫紀錄）', async () => {
      const health = await ehHealth(LM);
      const h2 = health.items.find((x) => x.item === 'H' && x.employee_code === c.h2)!;
      const r = await ehFix(LM, [{ item: 'H', employee_code: c.h2, master_id: h2.data.master_id, roster_id: h2.data.roster_id, old: h2.data.old, new: h2.data.new }]);
      expect(r.data).toMatchObject({ updated: 0, skipped: 1 });
      expect(r.data.results[0]).toMatchObject({ status: 'skipped', reason: 'not_confirmed' });
      expect(await masterById(ids.h2)).toMatchObject({ position: '新人', current_position: '新人' });
      const log = await adminDb().from('employee_health_fix_log').select('id').eq('employee_code', c.h2);
      expect(log.data).toEqual([]);
    });

    test('畫面上看到後主檔被別人改過（值變了）：跳過並回報，不覆蓋；其他筆照常更新', async () => {
      const health = await ehHealth(LM);
      const items = [item('H', c.h1, health), item('I', c.i1, health)];
      await adminDb().from('store_employees').update({ position: '店員', current_position: '店員' }).eq('id', ids.h1);
      const r = await ehFix(LM, items);
      expect(r.data).toMatchObject({ updated: 1, skipped: 1 });
      expect(r.data.results.find((x: any) => x.employee_code === c.h1)).toMatchObject({ status: 'skipped', reason: 'master_changed' });
      expect(await masterById(ids.h1)).toMatchObject({ position: '店員', current_position: '店員' });
      expect(await masterById(ids.i1)).toMatchObject({ employment_type: 'part_time' });
    });

    test('名單被改過（新值對不上名單現值）、主檔已與名單一致：各自跳過', async () => {
      const health = await ehHealth(LM);
      const h1 = item('H', c.h1, health);
      const r1 = await ehFix(LM, [{ ...h1, new: '主任' }]);
      expect(r1.data.results[0]).toMatchObject({ status: 'skipped', reason: 'roster_changed' });
      await adminDb().from('store_employees').update({ position: '兼職助理', current_position: '兼職助理' }).eq('id', ids.h1);
      const r2 = await ehFix(LM, [{ ...h1, old: '兼職助理' }]);
      expect(r2.data.results[0]).toMatchObject({ status: 'skipped', reason: 'already_same' });
    });

    test('總部人員的主檔、其他月份的名單列、對不上的員編：都不能更新', async () => {
      const health = await ehHealth(LM);
      const hq = health.items.find((x) => x.employee_code === c.hq1);
      expect(hq, '總部人員不會出現在健檢').toBeUndefined();
      const roster = await adminDb().from('monthly_staff_status').select('id').eq('employee_code', c.hq1).eq('year_month', LM).single();
      const rHq = await ehFix(LM, [{ item: 'H', employee_code: c.hq1, master_id: ids.hq1, roster_id: roster.data.id, old: '專員', new: '組長' }]);
      expect(rHq.data.results[0]).toMatchObject({ status: 'skipped', reason: 'out_of_scope' });
      expect(await masterById(ids.hq1)).toMatchObject({ position: '專員' });
      const h1 = item('H', c.h1, health);
      // 不是最新已初始化月份（補丁 166）：一律不能更新
      const other = await ehFix('2099-09', [h1]);
      expect(other.data.results[0]).toMatchObject({ status: 'skipped', reason: 'not_latest_month' });
      const stale = await ehFix(M, [h1]);
      expect(stale.data.results[0]).toMatchObject({ status: 'skipped', reason: 'not_latest_month' });
      const wrong = await ehFix(LM, [{ ...h1, employee_code: c.h2 }]);
      expect(wrong.data.results[0]).toMatchObject({ status: 'skipped', reason: 'mismatch' });
      expect(await masterById(ids.h1)).toMatchObject({ position: '新人' });
    });

    test('只允許 H／I／N；格式不對、空清單、沒有執行人都直接報錯', async () => {
      const health = await ehHealth(LM);
      const h1 = item('H', c.h1, health);
      const bad = await ehFix(LM, [{ ...h1, item: 'Q' }]);
      expect(bad.data.results[0]).toMatchObject({ status: 'skipped', reason: 'invalid_item' });
      expect((await ehFix(LM, [])).error?.message || '').toContain('WORKSPACE_INVALID');
      expect((await ehFix('2099-1', [h1])).error?.message || '').toContain('WORKSPACE_INVALID');
      expect((await ehFix(LM, [h1], null)).error?.message || '').toContain('WORKSPACE_INVALID');
      expect(await masterById(ids.h1)).toMatchObject({ position: '新人' });
    });
  });

  // ------------------------------------------------------------------ 權限
  test('兩支函式與兩張表只開給 service role：匿名與已登入身分都不能直接呼叫或讀取', async () => {
    const guard = nodeRequire('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
    const { env } = guard.assertDevEnvironment({ root: process.cwd() });
    const { createClient } = nodeRequire('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };
    const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const a = await anon.rpc('workspace_employee_health', { p_month: M });
    expect(a.error?.message || '').toMatch(/permission denied|not allowed|42501/i);
    const b = await anon.rpc('workspace_employee_health_fix', { p_actor: null, p_month: M, p_items: [] });
    expect(b.error?.message || '').toMatch(/permission denied|not allowed|42501/i);
    for (const table of ['employee_health_acks', 'employee_health_fix_log']) {
      const r = await anon.from(table).select('id').limit(1);
      expect(r.data || [], table).toEqual([]);
      const w = await anon.from(table).insert({ item: 'Q', employee_code: 'FKF59999', fingerprint: 'x', reason: 'x' });
      expect(w.error, `${table} 匿名不能寫入`).not.toBeNull();
    }
    expect(EH_CODE_RE.test('FKF59999')).toBe(true);
  });
});
