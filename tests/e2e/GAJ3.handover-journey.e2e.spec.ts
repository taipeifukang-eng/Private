import { expect, type Page, test } from '@playwright/test';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedEquipment, seedLocation, seedPartWithCategory, stores } from '../support/m7m8-fixtures';
import { callApi, disposePersonas, mkPersona, type Persona } from '../support/gaj-fixtures';
import { pageForUser } from '../support/g01-ui';
import { makePng } from '../support/png';

// 劇本三（交接，桌機 1440 與手機 390 各一次）：
//  A. 店長交接單：總務建單（帶出門市設備快照）→ 同門市不能再開第二張 → 總務不能代簽 → 舊店長在手機簽收頁逐項點收（有差異要寫說明）並簽名 → 新店長點收簽名 → 總務結案。
//  B. 人員設備交接：總部人員離職，人資在異動畫面看到保管設備提醒 → 總務開單（沒有接手人）→ 電子簽名 → 結案轉「總務暫管清單」（保管人清空）→ 新人到職，整份轉給新人。
// 測試資料名稱帶 [自動測試]M7M8 標記（含測試員工、單據備註）；臨時角色 m7m8_test_gaj_* 不與角色矩陣撞名。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });
const real = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const db = () => adminDb();
const png = () => `data:image/png;base64,${makePng({ width: 120, height: 60, inkPixels: 40 }).toString('base64')}`;

let ga: Persona;
let oldSm: Persona;
let newSm: Persona;
let hr: Persona;
let sid: Record<string, string> = {};
let eqPart: any;
const S = { order: null as any, eqs: [] as any[], leaver: null as any, newHire: null as any, hq: [] as any[], ch: null as any, holding: null as any, code: '' };

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  sid = Object.fromEntries(Object.entries(await stores()).map(([k, v]) => [k, v.id]));
  ga = await mkPersona('j3_ga', ['general_affairs.service_center.access', 'general_affairs.handover.manage', 'general_affairs.custody.view'], { fullName: 'GAJ3 總務' });
  oldSm = await mkPersona('j3_old', ['general_affairs.handover.sign'], { storeCode: 'VW001', fullName: 'GAJ3 舊店長' });
  newSm = await mkPersona('j3_new', ['general_affairs.handover.sign'], { fullName: 'GAJ3 新店長' });
  hr = await mkPersona('j3_hr', ['employee.promotion.batch', 'general_affairs.custody.view'], { fullName: 'GAJ3 人資' });
  // 第二批：設備分類已退役，設備卡由品號（品類 MONI 螢幕）建立，卡號由資料庫依品類＋取得日期產生或沿用測試指定值
  eqPart = await seedPartWithCategory('MONI', 'GJ3-P');
});
test.afterAll(async () => {
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await disposePersonas([ga, oldSm, newSm, hr].filter(Boolean)), '清除測試帳號').toEqual([]);
});

/** 在簽名板畫一筆並確認（與巡店簽名測試相同做法）。 */
async function drawSign(page: Page) {
  await page.getByRole('button', { name: /開啟簽名板|重新簽名/ }).locator('visible=true').first().click();
  const canvas = page.locator('dialog[open] canvas');
  await expect(canvas).toBeVisible();
  const confirm = page.getByTestId('signature-confirm');
  await expect(confirm).toBeDisabled();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + box.width * (0.2 + i * 0.05), box.y + box.height * (0.5 + (i % 2 ? 0.15 : -0.15)));
  await page.mouse.up();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}
const signUrl = () => `/workspace/index.html#/open/ga-handover-sign/${S.order.id}`;

test('店長交接單：總務建單帶出設備快照；同門市不能再開第二張；總務不能代簽', async () => {
  for (const k of ['A', 'B']) S.eqs.push(await seedEquipment('VW001', { partId: eqPart.id }, `GJ3-${k}`));
  const r = await callApi(ga, 'POST', 'handovers', { store_id: sid.VW001, out_user_id: oldSm.id, in_user_id: newSm.id, note: m7Name('GJ3 店長交接') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect(r.body.data.item_count).toBeGreaterThanOrEqual(2);
  S.order = r.body.data;
  const again = await callApi(ga, 'POST', 'handovers', { store_id: sid.VW001, out_user_id: oldSm.id, in_user_id: newSm.id, note: m7Name('GJ3 重複') });
  expect(again.status).toBe(409);
  expect(again.body.code).toBe('OPEN_HANDOVER');
  // 沒有簽收權限的人不能當接收店長
  const noSign = await callApi(ga, 'POST', 'handovers', { store_id: sid.VW002, out_user_id: oldSm.id, in_user_id: hr.id, note: m7Name('GJ3 無權限') });
  expect(noSign.status).toBeGreaterThanOrEqual(400);
  // 總務（建單人）不能代簽
  const sign = await callApi(ga, 'POST', `handovers/${S.order.id}/sign`, { signature: png() });
  expect(sign.status).toBe(403);
  const detail = await callApi(ga, 'GET', `handovers/${S.order.id}`);
  expect(detail.body.data.status).toBe('PENDING_SIGN');
  // 兩位店長都看得到這張單；人資看不到
  expect((await callApi(oldSm, 'GET', 'handovers')).body.data.some((o: any) => o.id === S.order.id)).toBe(true);
  expect((await callApi(newSm, 'GET', 'handovers')).body.data.some((o: any) => o.id === S.order.id)).toBe(true);
  expect((await callApi(hr, 'GET', 'handovers')).status).toBe(403);
});

test('舊店長在簽收頁逐項點收（一項有差異要寫說明）並簽名；新店長點收簽名；兩邊簽完等總務結案', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  // 舊店長
  {
    const { ctx, page, errors } = await pageForUser(browser, oldSm.state, testInfo);
    try {
      await page.goto(signUrl(), { waitUntil: 'networkidle' });
      await expect(page.getByRole('heading', { name: '店長點收簽名' }).locator('visible=true').first()).toBeVisible();
      const items = page.getByTestId('sign-item').locator('visible=true');
      await expect(items.first()).toBeVisible();
      // 第一項標有差異但不寫說明 → 不能送出
      await items.first().getByTestId('sign-diff').click();
      await page.getByTestId('sign-all-ok').locator('visible=true').click();
      await expect(page.getByTestId('sign-hint').locator('visible=true')).toContainText('沒寫說明');
      await items.first().getByTestId('sign-note').fill('螢幕底座鬆脫');
      await drawSign(page);
      await expect(page.getByTestId('sign-submit').locator('visible=true')).toBeEnabled();
      await page.getByTestId('sign-submit').locator('visible=true').click();
      await expect(page.getByTestId('sign-done').locator('visible=true')).toBeVisible();
      expect(real(errors)).toEqual([]);
    } finally {
      await ctx.close();
    }
  }
  let o = (await callApi(ga, 'GET', `handovers/${S.order.id}`)).body.data;
  expect(o.status).toBe('PENDING_SIGN');
  expect(o.out_signed_at).toBeTruthy();
  expect(o.in_signed_at).toBeFalsy();
  expect(o.items.some((i: any) => i.out_status === 'DIFF' && i.out_note === '螢幕底座鬆脫')).toBe(true);
  // 舊店長簽過不能再簽
  expect((await callApi(oldSm, 'POST', `handovers/${S.order.id}/sign`, { signature: png() })).status).toBeGreaterThanOrEqual(400);
  // 總務此時還不能結案
  expect((await callApi(ga, 'POST', `handovers/${S.order.id}/close`, {})).status).toBeGreaterThanOrEqual(400);
  // 新店長
  {
    const { ctx, page, errors } = await pageForUser(browser, newSm.state, testInfo);
    try {
      await page.goto(signUrl(), { waitUntil: 'networkidle' });
      await expect(page.getByTestId('sign-item').locator('visible=true').first()).toBeVisible();
      await page.getByTestId('sign-all-ok').locator('visible=true').click();
      await drawSign(page);
      await page.getByTestId('sign-submit').locator('visible=true').click();
      await expect(page.getByTestId('sign-done').locator('visible=true')).toBeVisible();
      expect(real(errors)).toEqual([]);
    } finally {
      await ctx.close();
    }
  }
  o = (await callApi(ga, 'GET', `handovers/${S.order.id}`)).body.data;
  expect(o.status).toBe('WAITING_CLOSE');
  expect(o.in_signed_at).toBeTruthy();
});

test('總務結案店長交接單；歷程完整；結案後不能再改', async () => {
  const c = await callApi(ga, 'POST', `handovers/${S.order.id}/close`, { note: '交接完成' });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  const o = (await callApi(ga, 'GET', `handovers/${S.order.id}`)).body.data;
  expect(o.status).toBe('CLOSED');
  const ev = (await db().from('ga_handover_events').select('event_type').eq('order_id', S.order.id)).data || [];
  expect(ev.map((e: any) => e.event_type).sort()).toEqual(['CLOSED', 'CREATED', 'IN_SIGNED', 'OUT_SIGNED']);
  expect((await callApi(ga, 'POST', `handovers/${S.order.id}/cancel`, { reason: '想取消' })).status).toBeGreaterThanOrEqual(400);
  // 新店長還不是名單上的店長，不能當交出店長；結案後同門市可以再開新單（再取消掉）
  const bad = await callApi(ga, 'POST', 'handovers', { store_id: sid.VW001, out_user_id: newSm.id, in_user_id: oldSm.id, note: m7Name('GJ3 反向') });
  expect(bad.status).toBe(400);
  expect(bad.body.error).toContain('不是這間門市目前的店長');
  const next = await callApi(ga, 'POST', 'handovers', { store_id: sid.VW001, out_user_id: oldSm.id, in_user_id: newSm.id, note: m7Name('GJ3 結案後再開') });
  expect(next.status, JSON.stringify(next.body)).toBe(201);
  expect((await callApi(ga, 'POST', `handovers/${next.body.data.id}/cancel`, { reason: '測試取消' })).status).toBe(200);
});

test('總部人員離職：人資在異動畫面看到保管設備提醒；總務開單（無接手人）、電子簽名、結案轉總務暫管清單', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const loc = await seedLocation(null, 'GJ3-HQ');
  S.code = `GJ3${Math.floor(1000 + Math.random() * 8999)}`;
  const emp = (code: string, name: string) => ({ store_id: sid.VW001, employee_code: code, employee_name: m7Name(name), position: '行政', employment_type: 'full_time', is_active: true, start_date: '2026-01-01' });
  const l = await db().from('store_employees').insert(emp(S.code, 'GJ3 離職者')).select('*').single();
  expect(l.error, JSON.stringify(l.error)).toBeNull();
  S.leaver = l.data;
  const nh = await db().from('store_employees').insert(emp(`${S.code}N`, 'GJ3 新人')).select('*').single();
  expect(nh.error, JSON.stringify(nh.error)).toBeNull();
  S.newHire = nh.data;
  for (const k of ['A', 'B']) {
    const e = await db().from('ga_equipment').insert({ store_id: null, inventory_location_id: loc.id, custodian_employee_id: S.leaver.id, part_id: eqPart.id, status: 'ACTIVE', name: m7Name(`GJ3 總部設備${k}`), brand: 'GJ3', model: `M${k}` }).select('*').single();
    expect(e.error, JSON.stringify(e.error)).toBeNull();
    S.hq.push(e.data);
  }

  // 人資：異動畫面選「離職」並輸入員編 → 提醒保管 2 件
  {
    const { ctx, page, errors } = await pageForUser(browser, hr.state, testInfo);
    try {
      // 人資只有批次異動權限：從「選單 → 人員異動管理」進入，預設就在「批次輸入異動」分頁
      await page.goto('/workspace/index.html', { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '選單' }).click();
      await page.getByRole('navigation', { name: '全站功能選單' }).getByRole('button', { name: '人員異動管理', exact: true }).click();
      await expect(page.getByRole('navigation', { name: '人員異動功能' }).getByRole('button', { name: '批次輸入異動' })).toBeVisible();
      await page.getByLabel('員編', { exact: true }).locator('visible=true').first().fill(S.code);
      await page.getByLabel('異動類型').locator('visible=true').first().selectOption({ label: '離職' });
      const note = page.getByTestId('custody-reminder').locator('visible=true').first();
      await expect(note).toBeVisible();
      await expect(note).toContainText('2');
      await expect(note).toContainText('GJ3 總部設備A');
      expect(real(errors)).toEqual([]);
    } finally {
      await ctx.close();
    }
  }

  // 總務開單：沒有接手人；沒簽名不能結案
  const r = await callApi(ga, 'POST', 'custody-handovers', { employee_id: S.leaver.id, reason_kind: 'RESIGNATION', note: m7Name('GJ3 離職交接') });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  S.ch = r.body.data;
  const dup = await callApi(ga, 'POST', 'custody-handovers', { employee_id: S.leaver.id, reason_kind: 'RESIGNATION' });
  expect(dup.status).toBeGreaterThanOrEqual(400);
  expect((await callApi(ga, 'POST', `custody-handovers/${S.ch.id}/close`, {})).status).toBeGreaterThanOrEqual(400);
  const sg = await callApi(ga, 'POST', `custody-handovers/${S.ch.id}/sign`, { method: 'ELECTRONIC', signature: png() });
  expect(sg.status, JSON.stringify(sg.body)).toBe(200);
  // 人資看到「已有進行中的交接單」
  const rem = await callApi(hr, 'GET', `custody-reminder?employeeCode=${S.code}`);
  expect(rem.body.data.total).toBe(2);
  expect(rem.body.data.open_handover).toBeTruthy();
  const cl = await callApi(ga, 'POST', `custody-handovers/${S.ch.id}/close`, {});
  expect(cl.status, JSON.stringify(cl.body)).toBe(200);
  const one = (await callApi(ga, 'GET', `custody-handovers/${S.ch.id}`)).body.data;
  expect(one.status).toBe('CLOSED');
  expect(one.outcome).toBe('HOLDING');
  expect(one.holding?.id).toBeTruthy();
  S.holding = one.holding;
  // 保管人清空、設備仍留在原位置；檢視顯示總務暫管
  const eq = (await db().from('ga_equipment').select('id,custodian_employee_id,inventory_location_id').in('id', S.hq.map((e) => e.id))).data || [];
  for (const e of eq) {
    expect(e.custodian_employee_id).toBeNull();
    expect(e.inventory_location_id).toBe(loc.id);
  }
  const view = (await db().from('ga_equipment_custody_v').select('custodian_kind,custodian_name').in('equipment_id', S.hq.map((e) => e.id))).data || [];
  expect(view.map((v: any) => v.custodian_kind)).toEqual(['GA_HOLDING', 'GA_HOLDING']);
  expect(view[0].custodian_name).toContain('GJ3 離職者');
  const list = await callApi(ga, 'GET', `custody-holding?status=HOLDING&q=${S.code}`);
  expect(list.body.data.some((h: any) => h.id === S.holding.id)).toBe(true);
  const holdOne = (await callApi(ga, 'GET', `custody-holding/${S.holding.id}`)).body.data;
  expect(holdOne.items).toHaveLength(2);
});

test('新人到職：整份暫管清單轉給新人，設備保管人更新並留事件；暫管清單結案', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  // 轉移前：人資提醒查原員編已沒有保管設備
  expect((await callApi(hr, 'GET', `custody-reminder?employeeCode=${S.code}`)).body.data.total).toBe(0);
  const t = await callApi(ga, 'POST', `custody-holding/${S.holding.id}/transfer`, { receiver_employee_id: S.newHire.id, note: '新人到職，整份轉交' });
  expect(t.status, JSON.stringify(t.body)).toBe(200);
  const eq = (await db().from('ga_equipment').select('id,custodian_employee_id').in('id', S.hq.map((e) => e.id))).data || [];
  for (const e of eq) expect(e.custodian_employee_id).toBe(S.newHire.id);
  const h = (await callApi(ga, 'GET', `custody-holding/${S.holding.id}`)).body.data;
  expect(h.status).not.toBe('HOLDING');
  expect(h.items.every((i: any) => i.result === 'TRANSFERRED' || i.released_at)).toBe(true);
  const ev = (await db().from('ga_custody_events').select('equipment_id').in('equipment_id', S.hq.map((e) => e.id))).data || [];
  expect(ev.length).toBeGreaterThanOrEqual(2);
  const view = (await db().from('ga_equipment_custody_v').select('custodian_kind').in('equipment_id', S.hq.map((e) => e.id))).data || [];
  expect(view.map((v: any) => v.custodian_kind)).toEqual(['EMPLOYEE', 'EMPLOYEE']);
  // 不能重複轉
  expect((await callApi(ga, 'POST', `custody-holding/${S.holding.id}/transfer`, { receiver_employee_id: S.newHire.id })).status).toBeGreaterThanOrEqual(400);
  // 新人在人資畫面的提醒：保管 2 件
  expect((await callApi(hr, 'GET', `custody-reminder?employeeCode=${S.newHire.employee_code}`)).body.data.total).toBe(2);
  void browser;
  void testInfo;
});
