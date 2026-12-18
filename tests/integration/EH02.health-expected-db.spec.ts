import { expect, test } from '@playwright/test';
import {
  EH, addDays, addMonths, adminDb, adminUserId, cutoffInfo, ehActing, ehDualAssign, ehQuietWindow, ehEmployee, ehFix, ehHealth, ehLatest, ehMaster, ehMovement, ehPromotion, ehRoster, ehStores, ehc2,
  expectedStoresForMonth, fixItem, fixLogOf, itemsOf, masterById, monthEnd, mine, purgeEh, purgeSeedRows, rowOf, seedInitializedMonth, taipeiToday,
  type EhStores, type HealthResult, type Latest,
} from '../support/eh2-fixtures';

// 員工主檔健檢「主檔應有值」DEV 資料庫層（補丁 166，設計 docs/vue-workspace/parity-plan/health-expected-design.md 第 1 節＋6.1 的 U2／U3）。
// 直接呼叫 workspace_employee_health／workspace_employee_health_fix（service role）。DEV 有真實資料，所以每個斷言只看測試員編 FKF5 0200～0299 的列。
// 最新已初始化月份 M、基準日 D 是 DEV 的全域狀態：所有日期都以目前的 D／今天算；測試名單放在 M（真實月份）與 2099-10（保留月份），測後依員編清除。
// 讓 D 前進的 U2 情境要與 W22 序列執行（本檔 serial、runner 單一 worker）。

const c = Object.fromEntries(
  ['hp1', 'hr1', 'ha1', 'ha2', 'hn1', 'hn2', 'hn3', 'hh1', 'hh2', 'hh3', 'hno', 'f1', 'f2', 'f3', 'f4', 'm1', 'm2', 'm2b', 'm3', 'm4', 'q1', 'q2', 'q3', 'q4', 'q5', 's1', 's2', 's3', 's3b', 's4', 's5', 's6', 'sok', 'pt1', 'hr2'].map((k, i) => [k, ehc2(i + 1)]),
) as Record<string, string>;

test.describe('EH02 健檢「主檔應有值」（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let st: EhStores;
  let L: Latest;
  let D = '';
  let LM = '';
  let PREV = '';
  const storeIds = () => [st.ZT01.id, st.ZT02.id, st.ZT03.id, st.ZT04.id, st.ZT05.id, st.HQ.id];

  test.beforeAll(async () => {
    st = await ehStores();
    L = await ehLatest();
    D = L.cutoff;
    LM = L.month;
    PREV = addMonths(LM, -1);
    await purgeEh(storeIds());
  });
  test.afterAll(async () => {
    await purgeEh(storeIds()).catch(() => undefined);
    await purgeSeedRows().catch(() => undefined);
  });

  // ------------------------------------------------------------------ 列表：H 五種來源、F、M、Q、S
  test.describe('列表（同一份資料）', () => {
    let res: HealthResult;
    test.beforeAll(async () => {
      test.setTimeout(300_000);
      await purgeEh(storeIds());
      const z1 = st.ZT01.id, z2 = st.ZT02.id;
      const today = taipeiToday();
      // ---- H part_time：名單是兼職職稱，主檔要一樣
      await ehEmployee(c.hn1, '兼戊', z1, { position: '新人', type: 'full_time' });
      await ehRoster(z1, LM, c.hn1, '兼戊', { position: '兼職助理', type: 'part_time', status: 'confirmed', start_date: '2026-01-05' });
      await ehEmployee(c.hn2, '兼己', z1, { position: '新人' });
      await ehRoster(z1, LM, c.hn2, '兼己', { position: '兼職專員', type: 'part_time', start_date: '2026-01-05' });
      await ehEmployee(c.hn3, '兼庚', z1, { position: '兼職助理', type: 'part_time' });
      await ehRoster(z1, LM, c.hn3, '兼庚', { position: '兼職助理', type: 'part_time', status: 'confirmed', start_date: '2026-01-05' });
      // ---- H roster_history：沒有升職異動，只比名單歷史（不可修）；U3：主檔寫成代理店長 → 名單最近的非代理職位（名單已確認才可修）
      await ehEmployee(c.hh1, '史辛', z1, { position: '專員' });
      await ehRoster(z1, LM, c.hh1, '史辛', { position: '組長', status: 'confirmed', start_date: '2026-01-05' });
      await ehEmployee(c.hh2, '史壬', z1, { position: '代理店長' });
      await ehRoster(z1, LM, c.hh2, '史壬', { position: '代理店長', start_date: '2026-01-05' });
      await ehRoster(z1, PREV, c.hh2, '史壬', { position: '副店長', status: 'confirmed', start_date: '2026-01-05' });
      await ehEmployee(c.hh3, '史癸', z1, { position: '代理店長' });
      await ehRoster(z1, LM, c.hh3, '史癸', { position: '代理店長', start_date: '2026-01-05' });
      await ehRoster(z1, PREV, c.hh3, '史癸', { position: '副店長', status: 'draft', start_date: '2026-01-05' });
      // ---- H none：主檔是代理店長、什麼都推算不出
      await ehEmployee(c.hno, '無子', z1, { position: '代理店長' });
      // ---- F：用 store_id 比、不比名稱；未來調店不計；雙店不誤報
      await ehMaster(c.f1, '店丑', z1, { start_date: '2026-01-05' });
      await ehMovement(c.f1, '店丑', z1, 'onboarding', '2026-01-05');
      await ehMovement(c.f1, '店丑', z2, 'store_transfer', '2026-02-10', { old_value: '亂寫舊店名', new_value: '亂寫新店名' });
      await ehMaster(c.f2, '店寅', z1, { start_date: '2026-01-05' });
      await ehMovement(c.f2, '店寅', z1, 'onboarding', '2026-01-05');
      await ehMovement(c.f2, '店寅', z2, 'store_transfer', addDays(today, 30), { old_value: st.ZT01.name, new_value: st.ZT02.name });
      await ehMaster(c.f3, '店卯', z2, { start_date: '2026-01-05' });
      await ehMovement(c.f3, '店卯', z1, 'onboarding', '2026-01-05');
      await ehDualAssign(c.f3, '店卯', [z1, z2], '2026-02-01');
      await ehMaster(c.f4, '店辰', z2, { start_date: '2026-01-05' });
      await ehMovement(c.f4, '店辰', z1, 'onboarding', '2026-01-05');
      await ehDualAssign(c.f4, '店辰', [z1, z2], '2026-02-01', { date: '2026-03-01', keep: z1 });
      // ---- M：狀態與異動不一致
      await ehMaster(c.m1, '態甲', z1, { start_date: '2026-01-05' });
      await ehMovement(c.m1, '態甲', z1, 'onboarding', '2026-01-05');
      await ehMovement(c.m1, '態甲', z1, 'resignation', '2026-05-30');
      await ehMaster(c.m2, '態乙', z1, { start_date: '2026-01-05' });
      await ehMovement(c.m2, '態乙', z1, 'onboarding', '2026-01-05');
      await ehMovement(c.m2, '態乙', z1, 'leave_without_pay', '2026-06-01');
      await ehMaster(c.m2b, '態乙二', z1, { start_date: '2026-01-05', status: 'leave_without_pay' });
      await ehMovement(c.m2b, '態乙二', z1, 'onboarding', '2026-01-05');
      await ehMovement(c.m2b, '態乙二', z1, 'leave_without_pay', '2026-06-01');
      await ehMaster(c.m3, '態丙', z1, { start_date: '2026-01-05', active: false, status: 'resigned' });
      await ehMovement(c.m3, '態丙', z1, 'onboarding', '2026-01-05');
      await ehMaster(c.m4, '態丁', z1, { start_date: '2026-01-05' });
      await ehMovement(c.m4, '態丁', z1, 'onboarding', '2026-01-05');
      await ehMovement(c.m4, '態丁', z1, 'resignation', '2026-03-01');
      await ehMovement(c.m4, '態丁', z1, 'onboarding', '2026-04-01');
      // ---- Q：缺漏（有／沒有到職異動可參考）、不同、相同、店別為空的到職異動不算
      await ehMaster(c.q1, '日甲', z1, { start_date: null });
      await ehMaster(c.q2, '日乙', z1, { start_date: null });
      await ehMovement(c.q2, '日乙', z1, 'onboarding', '2026-02-02');
      await ehMaster(c.q3, '日丙', z1, { start_date: '2026-03-03' });
      await ehMovement(c.q3, '日丙', z1, 'onboarding', '2026-02-02');
      await ehMaster(c.q4, '日丁', z1, { start_date: '2026-02-02' });
      await ehMovement(c.q4, '日丁', z1, 'onboarding', '2026-02-02');
      await ehMaster(c.q5, '日戊', z1, { start_date: '2026-03-03' });
      await ehMovement(c.q5, '日戊', null as unknown as string, 'onboarding', '2026-01-01', { new_value: 'FA01002 門市會計組' });
      await ehMovement(c.q5, '日戊', z1, 'onboarding', '2026-03-03');
      // ---- S：名單與異動不一致
      await ehEmployee(c.s1, '單一', z1, { position: '主任' });
      await ehPromotion(c.s1, '單一', z1, addDays(D, -10), '主任', '專員');
      await ehRoster(z1, LM, c.s1, '單一', { position: '專員', start_date: '2026-01-05' });
      await ehEmployee(c.s2, '單二', z1, { position: '專員' });
      await ehRoster(z1, LM, c.s2, '單二', { position: '代理店長', start_date: '2026-01-05' });
      await ehEmployee(c.s3, '單三', z1, { position: '副店長' });
      await ehPromotion(c.s3, '單三', z1, addDays(D, -60), '副店長', '專員');
      await ehActing(c.s3, '單三', z1, addDays(D, -5));
      await ehRoster(z1, LM, c.s3, '單三', { position: '副店長', acting: false, start_date: '2026-01-05' });
      await ehEmployee(c.s3b, '單三乙', z1, { position: '專員' });
      await ehRoster(z1, LM, c.s3b, '單三乙', { position: '專員', acting: true, start_date: '2026-01-05' });
      await ehEmployee(c.s4, '單四', z1, { position: '專員' });
      await ehRoster(z2, LM, c.s4, '單四', { position: '專員', start_date: '2026-01-05' });
      await ehEmployee(c.s5, '單五', z1, { position: '專員' });
      await ehRoster(z1, LM, c.s5, '單五', { position: '專員', start_date: '2026-02-02' });
      await ehEmployee(c.s6, '單六', z1, { position: '專員' });
      await ehMovement(c.s6, '單六', z1, 'resignation', addDays(`${LM}-01`, -20));
      await ehRoster(z1, LM, c.s6, '單六', { position: '專員', start_date: '2026-01-05' });
      await ehEmployee(c.sok, '單正常', z1, { position: '專員' });
      await ehRoster(z1, LM, c.sok, '單正常', { position: '專員', start_date: '2026-01-05' });
      await ehEmployee(c.pt1, '單兼', z1, { position: '兼職助理', type: 'part_time' });
      await ehRoster(z1, LM, c.pt1, '單兼', { position: '兼職助理', type: 'part_time', start_date: '2026-01-05' });
      // 以下三組是 DEV 每分鐘排程（sync_all）會自動對齊的候選人，要在同一分鐘內建好並讀完
      await ehQuietWindow(40);
      // ---- H promotion：D 之前升職，主檔還是舊職位；名單已是新職位
      await ehEmployee(c.hp1, '升甲', z1, { position: '專員' });
      await ehPromotion(c.hp1, '升甲', z1, addDays(D, -10), '主任', '專員');
      await ehRoster(z1, LM, c.hp1, '升甲', { position: '主任', start_date: '2026-01-05' });
      // ---- H revert：D 之後才生效的升職，舊版提前寫進主檔 → 應退回舊職位
      await ehEmployee(c.hr1, '退乙', z1, { position: '主任' });
      await ehPromotion(c.hr1, '退乙', z1, addDays(D, 1), '主任', '專員');
      await ehRoster(z1, LM, c.hr1, '退乙', { position: '專員', start_date: '2026-01-05' });
      // ---- H revert 但主檔是人工改成的其他值（不是那筆未生效升職的新職位）：168 的 sync 不會退回，所以不列為可修
      await ehEmployee(c.hr2, '退丙', z1, { position: '組長' });
      await ehPromotion(c.hr2, '退丙', z1, addDays(D, 1), '主任', '專員');
      await ehRoster(z1, LM, c.hr2, '退丙', { position: '專員', start_date: '2026-01-05' });
      // ---- H 副店長＋代理店長：主檔不可寫「代理店長」，應為副店長；ha2 主檔已是副店長（有代理異動）不報
      await ehEmployee(c.ha1, '代丙', z1, { position: '代理店長' });
      await ehPromotion(c.ha1, '代丙', z1, addDays(D, -30), '副店長', '專員');
      await ehActing(c.ha1, '代丙', z1, addDays(D, -5));
      await ehRoster(z1, LM, c.ha1, '代丙', { position: '副店長', acting: true, start_date: '2026-01-05' });
      await ehEmployee(c.ha2, '代丁', z1, { position: '副店長' });
      await ehPromotion(c.ha2, '代丁', z1, addDays(D, -30), '副店長', '專員');
      await ehActing(c.ha2, '代丁', z1, addDays(D, -5));
      await ehRoster(z1, LM, c.ha2, '代丁', { position: '副店長', acting: true, start_date: '2026-01-05' });
      res = await ehHealth(LM);
    });

    test('回傳基準資訊：預設月份＝補丁 168 的最後初始化月份、cutoff_date＝月底、選的是最新月份', async () => {
      expect(res.month).toBe(LM);
      expect(res.default_month).toBe(LM);
      expect((res as any).cutoff_date).toBe(D);
      expect(D).toBe(monthEnd(LM));
      expect((res as any).is_latest_month).toBe(true);
      expect(Object.keys(res.counts).sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'M', 'N', 'O', 'Q', 'R', 'S']);
      expect(res.total_open).toBe(Object.values(res.counts).reduce((n, x) => n + x.open, 0));
    });

    test('H promotion：D 之前的升職，主檔仍是舊職位 → 應為新職位，可依異動更新', () => {
      const r = rowOf(res, 'H', c.hp1)!;
      expect(r).toBeTruthy();
      expect(r.data).toMatchObject({ old: '專員', new: '主任', source: 'promotion', exp_pos_date: addDays(D, -10), cutoff_date: D });
      expect(r.fixable).toBe(true);
      expect(r.detail).toContain('依異動應為「主任」');
      expect(r.detail).toContain(`${addDays(D, -10)} 升職`);
    });

    test('H revert：D 之後才生效的升職，主檔已提前改掉 → 應維持舊職位（尚未初始化）', () => {
      const r = rowOf(res, 'H', c.hr1)!;
      expect(r.data).toMatchObject({ old: '主任', new: '專員', source: 'revert', exp_pos_date: addDays(D, 1) });
      expect(r.fixable).toBe(true);
      expect(r.detail).toContain('尚未初始化');
    });

    test('H revert：主檔是人工改成的其他值（不是未生效升職的新職位）→ 仍列出，但不可一鍵修（改請到員工管理）', () => {
      const r = rowOf(res, 'H', c.hr2)!;
      expect(r).toBeTruthy();
      expect(r.data).toMatchObject({ old: '組長', new: '專員', source: 'revert' });
      expect(r.fixable).toBe(false);
    });

    test('H 副店長＋代理店長：主檔寫成「代理店長」→ 應為副店長；主檔已是副店長者不報（代理異動不改職位）', () => {
      const r = rowOf(res, 'H', c.ha1)!;
      expect(r.data).toMatchObject({ old: '代理店長', new: '副店長', source: 'promotion', exp_acting: true });
      expect(r.fixable).toBe(true);
      expect(r.detail).toContain('代理店長不是職稱');
      expect(rowOf(res, 'H', c.ha2)).toBeUndefined();
    });

    test('H part_time：名單是兼職職稱 → 主檔要一樣；名單已確認才可更新；已一致者不報', () => {
      const a = rowOf(res, 'H', c.hn1)!;
      expect(a.data).toMatchObject({ old: '新人', new: '兼職助理', source: 'part_time', roster_status: 'confirmed' });
      expect(a.data.roster_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(a.fixable).toBe(true);
      const b = rowOf(res, 'H', c.hn2)!;
      expect(b.data).toMatchObject({ new: '兼職專員', source: 'part_time' });
      expect(b.fixable).toBe(false);
      expect(rowOf(res, 'H', c.hn3)).toBeUndefined();
    });

    test('H roster_history／none：沒有升職異動只比名單歷史（不可修）；主檔是代理店長且名單最近非代理職位已確認（U3）才可依名單更新', () => {
      const a = rowOf(res, 'H', c.hh1)!;
      expect(a.data).toMatchObject({ old: '專員', new: '組長', source: 'roster_history' });
      expect(a.fixable).toBe(false);
      const u = rowOf(res, 'H', c.hh2)!;
      expect(u.data).toMatchObject({ old: '代理店長', new: '副店長', source: 'roster_history', roster_status: 'confirmed' });
      expect(u.fixable).toBe(true);
      expect(u.detail).toContain('代理店長');
      const v = rowOf(res, 'H', c.hh3)!;
      expect(v.data).toMatchObject({ new: '副店長', source: 'roster_history', roster_status: 'draft' });
      expect(v.fixable).toBe(false);
      const n = rowOf(res, 'H', c.hno)!;
      expect(n.data).toMatchObject({ old: '代理店長', source: 'none' });
      expect(n.data.new ?? null).toBeNull();
      expect(n.fixable).toBe(false);
      expect(n.detail).toContain('請人工指定');
    });

    test('F：用 store_id 比不比名稱；未來調店不計；未結束的雙店不誤報；結束後只剩留任的店', () => {
      const f1 = rowOf(res, 'F', c.f1)!;
      expect(f1.store_code).toBe('ZT01');
      expect(f1.data.exp_store_names).toEqual([st.ZT02.name]);
      expect(f1.detail).toContain(`應在「${st.ZT02.name}」`);
      expect(rowOf(res, 'F', c.f2)).toBeUndefined();
      expect(rowOf(res, 'F', c.f3)).toBeUndefined();
      const f4 = rowOf(res, 'F', c.f4)!;
      expect(f4.data.exp_store_names).toEqual([st.ZT01.name]);
    });

    test('M：離職、留停、在職三種不一致各自命中；一致者與離職後又到職者不報', () => {
      const m1 = rowOf(res, 'M', c.m1)!;
      expect(m1.data).toMatchObject({ exp_status: 'resigned', exp_status_date: '2026-05-30' });
      expect(m1.detail).toContain('已離職，主檔仍是在職');
      const m2 = rowOf(res, 'M', c.m2)!;
      expect(m2.data).toMatchObject({ exp_status: 'leave_without_pay' });
      expect(rowOf(res, 'M', c.m2b)).toBeUndefined();
      const m3 = rowOf(res, 'M', c.m3)!;
      expect(m3.data).toMatchObject({ exp_status: 'active', is_active: false });
      expect(m3.detail).toContain('沒有任何在職的一筆');
      expect(rowOf(res, 'M', c.m4)).toBeUndefined();
    });

    test('Q：缺漏（含有／沒有到職異動可參考）與不同兩種原因；相同、店別為空的到職異動不算', () => {
      expect(rowOf(res, 'Q', c.q1)!.data).toMatchObject({ reason: 'missing', exp_start_date: null });
      expect(rowOf(res, 'Q', c.q1)!.detail).toContain('沒有到職異動可參考');
      expect(rowOf(res, 'Q', c.q2)!.data).toMatchObject({ reason: 'missing', exp_start_date: '2026-02-02' });
      expect(rowOf(res, 'Q', c.q3)!.data).toMatchObject({ reason: 'differs', start_date: '2026-03-03', exp_start_date: '2026-02-02' });
      expect(rowOf(res, 'Q', c.q3)!.detail).toContain('主檔 2026-03-03，到職異動為 2026-02-02');
      expect(rowOf(res, 'Q', c.q4)).toBeUndefined();
      expect(rowOf(res, 'Q', c.q5)).toBeUndefined();
    });

    test('S：五個原因碼各自命中；一致者、兼職不比職位；S 不可修、不寫主檔', () => {
      const reasons = (code: string) => (rowOf(res, 'S', code)?.data.reasons as string[] | undefined) ?? [];
      expect(reasons(c.s1)).toEqual(['pos']);
      expect(rowOf(res, 'S', c.s1)!.detail).toContain('名單職位「專員」，依異動應為「主任」');
      expect(reasons(c.s2)).toEqual(['pos']);
      expect(rowOf(res, 'S', c.s2)!.detail).toContain('代理店長不是職稱');
      expect(reasons(c.s3)).toEqual(['acting']);
      expect(reasons(c.s3b)).toEqual(['acting']);
      expect(reasons(c.s4)).toEqual(['store']);
      expect(reasons(c.s5)).toEqual(['start']);
      expect(reasons(c.s6)).toContain('gone');
      expect(rowOf(res, 'S', c.sok)).toBeUndefined();
      expect(rowOf(res, 'S', c.pt1)).toBeUndefined();
      for (const r of mine(res).filter((x) => x.item === 'S')) {
        expect(r.fixable).toBe(false);
        expect(r.master_id).toBeNull();
      }
    });

    test('正常的人沒有任何項目（有升職、代理、一致的名單與異動）', () => {
      expect(itemsOf(res, c.sok)).toEqual([]);
      expect(itemsOf(res, c.ha2)).not.toContain('H');
    });

    test('沒有重複的 (項目, 員編, 門市)；每列都有指紋', () => {
      const keys = res.items.map((x) => `${x.item}|${x.employee_code}|${x.store_id}`);
      expect(new Set(keys).size).toBe(keys.length);
      for (const r of mine(res)) expect(typeof r.fingerprint).toBe('string');
    });

    test('不是最新月份：只列出（H／I／N 全部不可修），S 不比對，is_latest_month=false', async () => {
      const old = await ehHealth(EH.month);
      expect((old as any).is_latest_month).toBe(false);
      expect((old as any).cutoff_date).toBe(D);
      const h = mine(old).filter((x) => ['H', 'I', 'N'].includes(x.item));
      expect(h.length).toBeGreaterThan(0);
      expect(h.every((x) => x.fixable === false)).toBe(true);
      expect(mine(old).some((x) => x.item === 'S')).toBe(false);
      const hp1 = mine(old).find((x) => x.item === 'H' && x.employee_code === c.hp1)!;
      expect(hp1.data.source).toBe('promotion');
    });

    test('指紋：H 含來源與主檔職位、S 含原因碼與名單值；變動即恢復提醒；S 可標記不再提醒', async () => {
      const db = adminDb();
      const hr = rowOf(res, 'H', c.hp1)!;
      const ins = await db.from('employee_health_acks').insert({ item: 'H', employee_code: c.hp1, store_id: hr.store_id, fingerprint: hr.fingerprint, reason: '測試標記', created_by: adminUserId() });
      expect(ins.error).toBeNull();
      const s5 = rowOf(res, 'S', c.s5)!;
      const insS = await db.from('employee_health_acks').insert({ item: 'S', employee_code: c.s5, store_id: s5.store_id, fingerprint: s5.fingerprint, reason: '測試標記 S', created_by: adminUserId() });
      expect(insS.error, 'acks 的項目 CHECK 要接受 S').toBeNull();
      const again = await ehHealth(LM);
      expect(rowOf(again, 'H', c.hp1)).toMatchObject({ acked: true, ack_changed: false });
      expect(rowOf(again, 'S', c.s5)).toMatchObject({ acked: true, ack_changed: false });
      await db.from('monthly_staff_status').update({ start_date: '2026-02-03' }).eq('employee_code', c.s5).eq('year_month', LM);
      expect(rowOf(await ehHealth(LM), 'S', c.s5)).toMatchObject({ acked: false, ack_changed: true });
      await db.from('store_employees').update({ position: '組長', current_position: '組長' }).eq('employee_code', c.hp1);
      expect(rowOf(await ehHealth(LM), 'H', c.hp1)).toMatchObject({ acked: false, ack_changed: true });
      await db.from('store_employees').update({ position: '專員', current_position: '專員' }).eq('employee_code', c.hp1);
      await db.from('monthly_staff_status').update({ start_date: '2026-02-02' }).eq('employee_code', c.s5).eq('year_month', LM);
      expect(rowOf(await ehHealth(LM), 'H', c.hp1)).toMatchObject({ acked: true });
      await db.from('employee_health_acks').delete().in('employee_code', [c.hp1, c.s5]);
    });
  });

  // ------------------------------------------------------------------ 修正
  test.describe('依異動／依名單更新主檔', () => {
    let ids: Record<string, string> = {};
    test.beforeEach(async () => {
      test.setTimeout(180_000);
      await purgeEh(storeIds());
      const z1 = st.ZT01.id;
      ids = {};
      ids.hn1 = await ehEmployee(c.hn1, '兼戊', z1, { position: '新人' });
      await ehRoster(z1, LM, c.hn1, '兼戊', { position: '兼職助理', type: 'part_time', status: 'confirmed', start_date: '2026-01-05' });
      ids.hh1 = await ehEmployee(c.hh1, '史辛', z1, { position: '專員' });
      await ehRoster(z1, LM, c.hh1, '史辛', { position: '組長', status: 'confirmed', start_date: '2026-01-05' });
      ids.hh2 = await ehEmployee(c.hh2, '史壬', z1, { position: '代理店長' });
      await ehRoster(z1, LM, c.hh2, '史壬', { position: '代理店長', start_date: '2026-01-05' });
      await ehRoster(z1, PREV, c.hh2, '史壬', { position: '副店長', status: 'confirmed', start_date: '2026-01-05' });
      ids.hh3 = await ehEmployee(c.hh3, '史癸', z1, { position: '代理店長' });
      await ehRoster(z1, LM, c.hh3, '史癸', { position: '代理店長', start_date: '2026-01-05' });
      await ehRoster(z1, PREV, c.hh3, '史癸', { position: '副店長', status: 'draft', start_date: '2026-01-05' });
      ids.hno = await ehEmployee(c.hno, '無子', z1, { position: '代理店長' });
      // 以下三組是 DEV 每分鐘排程（sync_all）會自動對齊的候選人，要在同一分鐘內建好並讀完
      await ehQuietWindow(45);
      ids.hp1 = await ehEmployee(c.hp1, '升甲', z1, { position: '專員' });
      await ehPromotion(c.hp1, '升甲', z1, addDays(D, -10), '主任', '專員');
      await ehRoster(z1, LM, c.hp1, '升甲', { position: '主任', start_date: '2026-01-05' });
      ids.hr1 = await ehEmployee(c.hr1, '退乙', z1, { position: '主任' });
      await adminDb().from('store_employees').update({ last_promotion_date: addDays(D, 1) }).eq('id', ids.hr1);
      await ehPromotion(c.hr1, '退乙', z1, addDays(D, 1), '主任', '專員');
      await ehRoster(z1, LM, c.hr1, '退乙', { position: '專員', start_date: '2026-01-05' });
      ids.ha1 = await ehEmployee(c.ha1, '代丙', z1, { position: '代理店長' });
      await ehPromotion(c.ha1, '代丙', z1, addDays(D, -30), '副店長', '專員');
      await ehActing(c.ha1, '代丙', z1, addDays(D, -5));
      await ehRoster(z1, LM, c.ha1, '代丙', { position: '副店長', acting: true, start_date: '2026-01-05' });
    });
    const load = async () => ehHealth(LM);

    test('依異動：升職（D 之前）→ 呼叫 168 的同步，主檔職位、最近升職日更新；逐欄寫紀錄；更新後不再出現', async () => {
      const h = await load();
      const r = await ehFix(LM, [fixItem(rowOf(h, 'H', c.hp1)!)]);
      expect(r.error).toBeNull();
      expect(r.data).toMatchObject({ month: LM, updated: 1, skipped: 0 });
      expect(r.data.results[0].fields).toEqual(expect.arrayContaining(['position', 'current_position', 'last_promotion_date']));
      expect(await masterById(ids.hp1)).toMatchObject({ position: '主任', current_position: '主任', last_promotion_date: addDays(D, -10) });
      const log = await fixLogOf(c.hp1);
      expect(log.map((x) => x.field).sort()).toEqual(['current_position', 'last_promotion_date', 'position']);
      expect(log.find((x) => x.field === 'position')).toMatchObject({ item: 'H', old_value: '專員', new_value: '主任', year_month: LM, actor: adminUserId(), master_id: ids.hp1 });
      expect(log.every((x) => x.roster_id === null)).toBe(true);
      expect(rowOf(await load(), 'H', c.hp1)).toBeUndefined();
    });

    test('依異動：D 之後的升職被提前寫進主檔 → 退回舊職位、最近升職日清空', async () => {
      const r = await ehFix(LM, [fixItem(rowOf(await load(), 'H', c.hr1)!)]);
      expect(r.data).toMatchObject({ updated: 1, skipped: 0 });
      expect(await masterById(ids.hr1)).toMatchObject({ position: '專員', current_position: '專員', last_promotion_date: null });
      expect((await fixLogOf(c.hr1)).map((x) => x.field)).toEqual(expect.arrayContaining(['position', 'last_promotion_date']));
    });

    test('依異動：主檔寫成「代理店長」→ 改成異動推算的副店長', async () => {
      const r = await ehFix(LM, [fixItem(rowOf(await load(), 'H', c.ha1)!)]);
      expect(r.data).toMatchObject({ updated: 1 });
      expect(await masterById(ids.ha1)).toMatchObject({ position: '副店長', current_position: '副店長', last_promotion_date: addDays(D, -30) });
    });

    test('依名單：兼職職稱（名單已確認）更新 position、current_position，紀錄帶名單列 id', async () => {
      const r = await ehFix(LM, [fixItem(rowOf(await load(), 'H', c.hn1)!)]);
      expect(r.data).toMatchObject({ updated: 1 });
      expect(await masterById(ids.hn1)).toMatchObject({ position: '兼職助理', current_position: '兼職助理' });
      const log = await fixLogOf(c.hn1);
      expect(log).toHaveLength(2);
      expect(log.every((x) => x.roster_id)).toBe(true);
    });

    test('U3：主檔寫成「代理店長」且無異動可推算 → 依名單最近的非代理職位（名單已確認）更新；未確認者跳過', async () => {
      const h = await load();
      const r = await ehFix(LM, [fixItem(rowOf(h, 'H', c.hh2)!), fixItem(rowOf(h, 'H', c.hh3)!)]);
      expect(r.data).toMatchObject({ updated: 1, skipped: 1 });
      expect(r.data.results.find((x: any) => x.employee_code === c.hh2).status).toBe('updated');
      expect(r.data.results.find((x: any) => x.employee_code === c.hh3)).toMatchObject({ status: 'skipped', reason: 'not_confirmed' });
      expect(await masterById(ids.hh2)).toMatchObject({ position: '副店長', current_position: '副店長' });
      expect(await masterById(ids.hh3)).toMatchObject({ position: '代理店長' });
      const log = await fixLogOf(c.hh2);
      expect(log.every((x) => x.roster_id)).toBe(true);
    });

    test('沒有可依據的異動：roster_history（主檔不是代理店長）與 none 都不能修（not_fixable），主檔不動', async () => {
      const h = await load();
      const r = await ehFix(LM, [fixItem(rowOf(h, 'H', c.hh1)!), fixItem(rowOf(h, 'H', c.hno)!, { new: '副店長' })]);
      expect(r.data.results.map((x: any) => x.reason)).toEqual(['not_fixable', 'not_fixable']);
      expect(await masterById(ids.hh1)).toMatchObject({ position: '專員' });
      expect(await masterById(ids.hno)).toMatchObject({ position: '代理店長' });
      expect(await fixLogOf(c.hh1)).toEqual([]);
    });

    test('伺服器重算：前端送的新職位與異動推算不同 → expected_changed；主檔被改過 → master_changed；已一致 → already_same', async () => {
      const item = fixItem(rowOf(await load(), 'H', c.hp1)!);
      const a = await ehFix(LM, [{ ...item, new: '店長' }]);
      expect(a.data.results[0]).toMatchObject({ status: 'skipped', reason: 'expected_changed' });
      await adminDb().from('store_employees').update({ position: '組長', current_position: '組長' }).eq('id', ids.hp1);
      const b = await ehFix(LM, [item]);
      expect(b.data.results[0]).toMatchObject({ status: 'skipped', reason: 'master_changed' });
      await adminDb().from('store_employees').update({ position: '主任', current_position: '主任' }).eq('id', ids.hp1);
      const d = await ehFix(LM, [{ ...item, old: '主任' }]);
      expect(d.data.results[0]).toMatchObject({ status: 'skipped', reason: 'already_same' });
      expect(await fixLogOf(c.hp1)).toEqual([]);
    });

    test('不是最新月份：H、I、N 一律 not_latest_month，主檔不動', async () => {
      const h = await load();
      const r = await ehFix(EH.month, [fixItem(rowOf(h, 'H', c.hp1)!), fixItem(rowOf(h, 'H', c.hn1)!)]);
      expect(r.data.results.map((x: any) => x.reason)).toEqual(['not_latest_month', 'not_latest_month']);
      expect(await masterById(ids.hp1)).toMatchObject({ position: '專員' });
    });

    test('同步後主檔仍不符 → sync_no_effect，整筆回滾（主檔員編帶空白，168 的同步找不到那一列）', async () => {
      const z1 = st.ZT01.id;
      const bad = ehc2(90);
      const ins = await adminDb().from('store_employees').insert({
        employee_code: `${bad} `, employee_name: '空白員編', store_id: z1, position: '專員', current_position: '專員', employment_type: 'full_time',
        is_pharmacist: false, employment_status: 'active', is_active: true, start_date: '2026-01-05', staff_type: 'store',
      }).select('id').single();
      expect(ins.error).toBeNull();
      await ehMovement(bad, '空白員編', z1, 'onboarding', '2026-01-05');
      await ehPromotion(bad, '空白員編', z1, addDays(D, -10), '主任', '專員');
      await ehRoster(z1, LM, bad, '空白員編', { position: '主任', start_date: '2026-01-05' });
      const row = rowOf(await load(), 'H', bad)!;
      expect(row).toBeTruthy();
      const r = await ehFix(LM, [fixItem(row)]);
      expect(r.data.results[0]).toMatchObject({ status: 'skipped', reason: 'sync_no_effect' });
      expect(r.data.updated).toBe(0);
      expect(await masterById(String(ins.data!.id))).toMatchObject({ position: '專員', current_position: '專員' });
      expect(await fixLogOf(bad)).toEqual([]);
    });

    test('兼職主檔（employment_type=part_time）不比對升職型的職位，所以不會出現 H', async () => {
      const z1 = st.ZT01.id;
      const pc = ehc2(91);
      await ehMaster(pc, '兼升', z1, { position: '專員', type: 'part_time', start_date: '2026-01-05' });
      await ehMovement(pc, '兼升', z1, 'onboarding', '2026-01-05');
      await ehPromotion(pc, '兼升', z1, addDays(D, -10), '主任', '專員');
      expect(rowOf(await load(), 'H', pc)).toBeUndefined();
    });

    test('I、N 沿用依名單更新：已確認名單可更新', async () => {
      const z1 = st.ZT01.id;
      const ic = ehc2(92), nc = ehc2(93);
      const i1 = await ehEmployee(ic, '正兼', z1, { position: '專員' });
      await ehRoster(z1, LM, ic, '正兼', { type: 'part_time', status: 'confirmed', start_date: '2026-01-05' });
      const n1 = await ehEmployee(nc, '藥身', z1, { position: '專員' });
      await ehRoster(z1, LM, nc, '藥身', { pharmacist: true, status: 'confirmed', start_date: '2026-01-05' });
      const h = await load();
      const r = await ehFix(LM, [fixItem(rowOf(h, 'I', ic)!), fixItem(rowOf(h, 'N', nc)!)]);
      expect(r.data).toMatchObject({ updated: 2 });
      expect(await masterById(i1)).toMatchObject({ employment_type: 'part_time' });
      expect(await masterById(n1)).toMatchObject({ is_pharmacist: true });
    });

    test('roster_id 選填：H 依異動不需要名單列；I／N 沒有 roster_id 一律 invalid_item', async () => {
      const h = await load();
      const ok = await ehFix(LM, [{ ...fixItem(rowOf(h, 'H', c.hp1)!), roster_id: null }]);
      expect(ok.data.results[0].status).toBe('updated');
      const i = await ehFix(LM, [{ item: 'I', employee_code: c.hp1, master_id: ids.hp1, roster_id: null, old: 'full_time', new: 'part_time' }]);
      expect(i.data.results[0]).toMatchObject({ status: 'skipped', reason: 'invalid_item' });
    });
  });

  // ------------------------------------------------------------------ U2：預設月份跟著補丁 168 的 M
  test.describe('U2：只有所有營業門市都建了名單，預設月份與基準日才前進', () => {
    test('部分門市先建下個月：預設月份與 cutoff_date 不變；補齊後才前進到下個月月底', async () => {
      test.setTimeout(240_000);
      const before = await ehHealth(null);
      const base = await cutoffInfo();
      expect(before.default_month).toBe(base.month);
      const next = addMonths(base.month!, 1);
      const expected = await expectedStoresForMonth(next);
      test.skip(expected.length < 1, 'DEV 沒有可補佔位名單的營業門市');
      const h = await seedInitializedMonth({ month: next, exceptStoreCodes: [expected[0].store_code] });
      try {
        const partial = await ehHealth(null);
        expect(partial.default_month).toBe(base.month);
        expect((partial as any).cutoff_date).toBe(base.cutoff);
        await h.fill();
        const full = await ehHealth(null);
        expect(full.default_month).toBe(next);
        expect((full as any).cutoff_date).toBe(monthEnd(next));
        expect((full as any).is_latest_month).toBe(true);
        const old = await ehHealth(base.month);
        expect((old as any).is_latest_month).toBe(false);
      } finally {
        await h.cleanup();
      }
      const after = await ehHealth(null);
      expect(after.default_month).toBe(base.month);
    });
  });

  test('新函式只開給 service role：匿名不能呼叫 expected／movement_state／health', async () => {
    const { createRequire } = await import('node:module');
    const req = createRequire(__filename);
    const guard = req('../support/env-guard.cjs') as { assertDevEnvironment: (o: { root: string }) => { env: Record<string, string> } };
    const { env } = guard.assertDevEnvironment({ root: process.cwd() });
    const { createClient } = req('@supabase/supabase-js') as { createClient: (u: string, k: string, o: unknown) => any };
    const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    for (const [fn, args] of [['workspace_employee_expected', { p_month: LM, p_code: null }], ['workspace_employee_movement_state', { p_until: D, p_code: null }], ['workspace_employee_health', { p_month: LM }]] as const) {
      const r = await anon.rpc(fn, args);
      expect(r.error?.message || '', fn).toMatch(/permission denied|not allowed|42501/i);
    }
  });
});
