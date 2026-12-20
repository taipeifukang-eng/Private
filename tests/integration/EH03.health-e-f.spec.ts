import { expect, test } from '@playwright/test';
import { addDays, adminDb, ehEmployee, ehHealth, ehLatest, ehMaster, ehMovement, ehRoster, ehStores, ehc2, itemsOf, purgeEh, rowOf, type EhStores, type HealthResult } from '../support/eh2-fixtures';

// 補丁 171：健檢 E／F 假警報修正＋S 加 resign 原因碼（DEV 資料庫層）。員編用 FKF5 0250～0269；只看測試員編的列。
// 最新已初始化月份 M（LM）與基準日 D 是 DEV 全域狀態，日期一律以目前的 LM／D 計算。
const c = Object.fromEntries(['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map((k, i) => [k, ehc2(50 + i)])) as Record<string, string>;

test.describe('EH03 健檢 E／F 修正與 S resign（資料庫）', () => {
  test.describe.configure({ mode: 'serial' });
  let st: EhStores;
  let LM = '';
  let D = '';
  let res: HealthResult;
  const storeIds = () => [st.ZT01.id, st.ZT02.id, st.ZT03.id, st.ZT04.id, st.ZT05.id, st.HQ.id];
  const cleanReq = async () => { await adminDb().from('store_transfer_requests').delete().in('employee_code', Object.values(c)); };

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    st = await ehStores();
    const L = await ehLatest();
    LM = L.month;
    D = L.cutoff;
    await purgeEh(storeIds());
    await cleanReq();
    const z1 = st.ZT01.id, z2 = st.ZT02.id, z3 = st.ZT03.id;
    const first = `${LM}-01`;
    const inactive = { active: false, status: 'resigned' };
    // ---- E：名單月份內離職（異動＋名單狀態 resigned）→ 不列 E、不列 S
    await ehMaster(c.e1, '離甲', z1, { ...inactive, start_date: '2026-01-05' });
    await ehMovement(c.e1, '離甲', z1, 'onboarding', '2026-01-05');
    await ehMovement(c.e1, '離甲', z1, 'resignation', addDays(first, 10));
    await ehRoster(z1, LM, c.e1, '離甲', { start_date: '2026-01-05', monthly_status: 'resigned' });
    // ---- 名單月份內離職但名單狀態仍是整月（草稿）→ 不列 E，改列 S（resign）
    await ehMaster(c.e2, '離乙', z1, { ...inactive, start_date: '2026-01-05' });
    await ehMovement(c.e2, '離乙', z1, 'onboarding', '2026-01-05');
    await ehMovement(c.e2, '離乙', z1, 'resignation', addDays(first, 6));
    await ehRoster(z1, LM, c.e2, '離乙', { start_date: '2026-01-05', monthly_status: 'full_month' });
    // ---- 名單月份開始前就離職卻還在名單 → 仍列 E
    await ehMaster(c.e3, '離丙', z1, { ...inactive, start_date: '2026-01-05' });
    await ehMovement(c.e3, '離丙', z1, 'onboarding', '2026-01-05');
    await ehMovement(c.e3, '離丙', z1, 'resignation', addDays(first, -20));
    await ehRoster(z1, LM, c.e3, '離丙', { start_date: '2026-01-05' });
    // ---- 沒有離職異動，只有主檔「離職＋最後異動日在名單月份內」→ 不列 E
    const m4 = await ehMaster(c.e4, '離丁', z1, { ...inactive, start_date: '2026-01-05' });
    await adminDb().from('store_employees').update({ last_movement_date: addDays(first, 3), last_movement_type: 'resignation' }).eq('id', m4);
    await ehRoster(z1, LM, c.e4, '離丁', { start_date: '2026-01-05' });
    // ---- 主檔停用、沒有任何日期可判斷 → 仍列 E
    await ehMaster(c.e5, '離戊', z1, { active: false, status: 'active', start_date: '2026-01-05' });
    await ehRoster(z1, LM, c.e5, '離戊', { start_date: '2026-01-05' });
    // ---- 名單月份「之後」才離職（未來離職異動）且主檔已先停用 → 不列 E
    await ehMaster(c.e6, '離己', z1, { ...inactive, start_date: '2026-01-05' });
    await ehMovement(c.e6, '離己', z1, 'onboarding', '2026-01-05');
    await ehMovement(c.e6, '離己', z1, 'resignation', addDays(D, 40));
    await ehRoster(z1, LM, c.e6, '離己', { start_date: '2026-01-05' });
    // ---- F：主檔在 z1，依 D 以前的異動應在 z2
    const fut = addDays(D, 30);
    const mk = async (k: string, name: string) => {
      await ehMaster(c[k], name, z1, { start_date: '2026-01-05' });
      await ehMovement(c[k], name, z2, 'onboarding', '2026-01-05');
    };
    await mk('f1', '調甲'); // 已確認未來調店異動（store_transfer 異動）目的地 = 主檔門市 → 不列 F
    await ehMovement(c.f1, '調甲', z1, 'store_transfer', fut, { old_value: st.ZT02.name, new_value: st.ZT01.name });
    await mk('f2', '調乙'); // 已確認的調店申請（requests）目的地 = 主檔門市、生效日在 D 之後 → 不列 F
    await mk('f3', '調丙'); // 真的門市不同、沒有未來調店 → 列 F
    await mk('f4', '調丁'); // 調店申請只是 pending → 列 F
    await mk('f5', '調戊'); // 未來調店目的地是別家門市（不是主檔門市）→ 列 F
    await ehMovement(c.f5, '調戊', z3, 'store_transfer', fut, { old_value: st.ZT02.name, new_value: st.ZT03.name });
    await mk('f6', '調己'); // 已確認申請但生效日在 D 之前（不是未來調店）→ 列 F
    const req = (code: string, name: string, status: string, eff: string) => ({ employee_code: code, employee_name: name, from_store_id: z2, to_store_id: z1, status, effective_date: eff });
    const ins = await adminDb().from('store_transfer_requests').insert([
      req(c.f2, '調乙', 'confirmed', fut), req(c.f4, '調丁', 'pending', fut), req(c.f6, '調己', 'confirmed', addDays(D, -5)),
    ]);
    if (ins.error) throw new Error(`建立調店申請失敗：${ins.error.message}`);
    res = await ehHealth(null);
  });
  test.afterAll(async () => {
    await cleanReq().catch(() => undefined);
    await purgeEh(storeIds()).catch(() => undefined);
  });

  test('E：名單月份內（含）或之後離職不列；月份前離職、沒有日期的停用仍列', () => {
    expect(res.month).toBe(LM);
    expect(rowOf(res, 'E', c.e1)).toBeUndefined();
    expect(rowOf(res, 'E', c.e2)).toBeUndefined();
    expect(rowOf(res, 'E', c.e4)).toBeUndefined();
    expect(rowOf(res, 'E', c.e6)).toBeUndefined();
    expect(rowOf(res, 'E', c.e3)).toBeTruthy();
    expect(rowOf(res, 'E', c.e5)).toBeTruthy();
  });

  test('S：當月離職但名單狀態不是 resigned 列 S（resign）；名單已是 resigned 不列；月份前離職仍是 gone', () => {
    const reasons = (code: string) => (rowOf(res, 'S', code)?.data.reasons as string[] | undefined) ?? [];
    expect(reasons(c.e2)).toContain('resign');
    expect(rowOf(res, 'S', c.e2)!.detail).toContain('不是離職');
    expect(rowOf(res, 'S', c.e2)!.fixable).toBe(false);
    expect(itemsOf(res, c.e1)).not.toContain('S');
    expect(reasons(c.e3)).toContain('gone');
    expect(reasons(c.e3)).not.toContain('resign');
  });

  test('F：已確認且生效日在 D 之後的調店（異動或申請）目的門市 = 主檔門市時不列；真的不同、pending、別家門市、已過期的仍列', () => {
    expect(rowOf(res, 'F', c.f1)).toBeUndefined();
    expect(rowOf(res, 'F', c.f2)).toBeUndefined();
    for (const k of ['f3', 'f4', 'f5', 'f6']) expect(rowOf(res, 'F', c[k]), k).toBeTruthy();
  });

  test('F 的指紋與列內容不受修正影響（f3 仍以 id|store_id|exp_store_ids 計）', () => {
    const r = rowOf(res, 'F', c.f3)!;
    expect(r.data.exp_store_ids).toEqual([st.ZT02.id]);
    expect(r.fixable).toBe(false);
  });
});
