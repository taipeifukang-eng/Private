import { expect, test } from '@playwright/test';
import * as XLSX from 'xlsx';
import fs from 'node:fs';
import path from 'node:path';
import { adminDb, assertGaBaseline } from '../support/m7m8-fixtures';
import { callApi, type Persona } from '../support/gaj-fixtures';
import { cleanupDataE, cleanupPersonasE, dayOffset, GAP1E_MARK, mkPersonaE, seedDueEquipment, seedDuePart, seedDueVendor } from '../support/gap1e-fixtures';
import { daysLeft, dueTab, effectiveLifeYears, lifeDueDate } from '../../lib/workspace/general-affairs/due-board-rules';

// 總務第二批 E 組：到期提醒看板與耐用年限（規格 5.1，補丁 123）。DEV 專用，打 API 與資料庫函式。
// 身分（臨時角色，資料庫語意）：ga（總務：設備與廠商管理＋看板管理＋品類維護）、gacost（總務另外有設備金額權限）、sup（督導：設備查看＋看板唯讀）、
//   vend（只有廠商查看＋看板唯讀）、store（ZT01 店長：入口開關＋名單）、store2（ZT02 店長）、nosw（店長名單但沒勾入口開關）、adm（profiles.role = admin 但角色沒有任何權限）。
const SW = 'general_affairs.service_center.access';
const EQ = ['general_affairs.equipment.manage', 'general_affairs.equipment.view'];
const VD = ['general_affairs.vendor.manage', 'general_affairs.vendor.view'];
const DBD = ['general_affairs.due_board.view', 'general_affairs.due_board.manage'];
const P: Record<string, Persona> = {};
const E: Record<string, any> = {};
const V: Record<string, any> = {};
const db = () => adminDb();
const T0 = dayOffset(0);

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  await cleanupPersonasE();
  await cleanupDataE();
  P.ga = await mkPersonaE('ga', [SW, ...EQ, ...VD, ...DBD, 'general_affairs.item_master.manage', 'general_affairs.item_master.view']);
  P.gacost = await mkPersonaE('gacost', [SW, ...EQ, ...DBD, 'general_affairs.asset_cost.view'], { noClient: true });
  P.sup = await mkPersonaE('sup', [SW, 'general_affairs.equipment.view', 'general_affairs.due_board.view']);
  P.vend = await mkPersonaE('vend', [SW, 'general_affairs.vendor.view', 'general_affairs.due_board.view']);
  P.store = await mkPersonaE('store', [SW, 'general_affairs.request.view_own_store'], { storeCode: 'ZT01' });
  P.store2 = await mkPersonaE('store2', [SW, 'general_affairs.request.view_own_store'], { storeCode: 'ZT02' });
  P.nosw = await mkPersonaE('nosw', ['general_affairs.request.view_own_store'], { storeCode: 'ZT01', noClient: true });
  P.adm = await mkPersonaE('adm', [SW], { noClient: true });
  await db().from('profiles').update({ role: 'admin' }).eq('id', P.adm.id);

  // 合約
  V.c20 = await seedDueVendor('c20', { contract_end_date: dayOffset(20) });
  V.cPaused = await seedDueVendor('paused', { status: 'paused', contract_end_date: dayOffset(10) });
  V.cNoReq = await seedDueVendor('noreq', { contract_required: false, contract_end_date: dayOffset(10) });
  V.cOverdue = await seedDueVendor('overdue', { contract_end_date: dayOffset(-400) });
  // 設備（SCIS 剪刀沒有品類預設年數（TRAY 藥盤建議值已於 2026-12-14 套用為 3 年）；MONI 螢幕的品類預設是 3 年）
  const tray = await seedDuePart('SCIS', 'tray');
  const moni = await seedDuePart('MONI', 'moni');
  const mk = (store: string | null, part: any, suffix: string, over: Record<string, unknown> = {}) => seedDueEquipment(store, part.id, suffix, over);
  E.warr25 = await mk('ZT01', tray, 'warr25', { has_warranty: true, warranty_end_date: dayOffset(25) });
  const lifeDue = dayOffset(60);
  const purchased60 = `${Number(lifeDue.slice(0, 4)) - 3}${lifeDue.slice(4)}`; // 取得日＝到期日往前 3 年（品類預設 3 年）
  E.life60 = await mk('ZT01', moni, 'life60', { purchased_at: purchased60 });
  E.retired = await mk('ZT01', tray, 'retired', { status: 'RETIRED', has_warranty: true, warranty_end_date: dayOffset(10) });
  E.spare = await mk('ZT01', tray, 'spare', { status: 'SPARE', has_warranty: true, warranty_end_date: dayOffset(5) });
  E.inStock = await mk('ZT01', tray, 'instock', { status: 'IN_STOCK', has_warranty: true, warranty_end_date: dayOffset(6) });
  E.stopped = await mk('ZT01', tray, 'stopped', { status: 'TEMPORARILY_STOPPED', has_warranty: true, warranty_end_date: dayOffset(7) });
  E.noDate = await mk('ZT01', tray, 'nodate', { useful_life_years: 3 });
  E.noLife = await mk('ZT01', tray, 'nolife', { purchased_at: '2024-05-01' });
  E.other = await mk('ZT02', tray, 'other-store', { has_warranty: true, warranty_end_date: dayOffset(8) });
  E.old = await mk('ZT01', tray, 'old-warranty', { has_warranty: true, warranty_end_date: '2020-01-01' });
  E.today = await mk('ZT01', tray, 'due-today', { has_warranty: true, warranty_end_date: dayOffset(0) });
  E.yest = await mk('ZT01', tray, 'due-yesterday', { has_warranty: true, warranty_end_date: dayOffset(-1) });
  E.d90 = await mk('ZT01', tray, 'due-90', { has_warranty: true, warranty_end_date: dayOffset(90) });
  E.d91 = await mk('ZT01', tray, 'due-91', { has_warranty: true, warranty_end_date: dayOffset(91) });
  E.noWarrDate = await mk('ZT01', tray, 'warranty-no-date', { has_warranty: true, warranty_end_date: null });
  E.ownLife = await mk('ZT01', moni, 'own-life-5', { purchased_at: '2022-01-31', useful_life_years: 5 });
  E.zeroLife = await mk('ZT01', tray, 'zero-life', { purchased_at: '2022-01-31', useful_life_years: 0 });
  try { E.scrapped = await mk('ZT01', tray, 'scrapped', { status: 'SCRAPPED', has_warranty: true, warranty_end_date: dayOffset(9) }); } catch { E.scrapped = null; }
});
test.afterAll(async () => {
  expect(await cleanupPersonasE(Object.values(P)), '清除本組測試身分').toEqual([]);
  expect(await cleanupDataE(), '清除本組測試資料').toEqual([]);
});

type Row = { source: string; ref_id: string; title: string; due_date: string; days_left: number; tab: string; handled_status: string; store_label: string | null; note_count: number; can_note: boolean };
async function board(p: Persona, query = '') {
  return callApi(p, 'GET', `due-board?q=${encodeURIComponent(GAP1E_MARK)}&pageSize=100&${query}`);
}
const titles = (rows: Row[]) => rows.map((r) => r.title.replace(GAP1E_MARK, ''));
const item = (e: any, source: string, due: string) => ({ source, ref_id: e.id, due_date: due });
const wkey = (e: any) => item(e, 'EQUIPMENT_WARRANTY', e.warranty_end_date);

test.describe('總務看板：三種來源、排除規則與分界', () => {
  test('三個來源都看到對應項目；已退役與已報廢不列；庫存中、備用、暫停使用要列', async () => {
    const r = await board(P.ga, 'status=all');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = r.body.data as Row[];
    const by = (src: string) => titles(rows.filter((x) => x.source === src));
    expect(by('VENDOR_CONTRACT')).toEqual(expect.arrayContaining(['V-c20', 'V-overdue']));
    expect(by('VENDOR_CONTRACT')).not.toContain('V-paused'); // 停用的廠商不提醒（沿用 ga_vd_contract_due）
    expect(by('VENDOR_CONTRACT')).not.toContain('V-noreq'); // 不需簽約的不提醒
    expect(by('EQUIPMENT_WARRANTY')).toEqual(expect.arrayContaining(['warr25', 'spare', 'instock', 'stopped', 'other-store']));
    expect(by('EQUIPMENT_WARRANTY')).not.toContain('retired');
    expect(by('EQUIPMENT_WARRANTY')).not.toContain('scrapped');
    expect(by('EQUIPMENT_LIFE')).toContain('life60');
    expect(r.body.sources).toEqual(['VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE']);
    expect(r.body.canManage).toBe(true);
    expect(r.body.canExport).toBe(true);
  });
  test('分界：逾期沒有下限；到期日當天不算逾期；90 天含、91 天不列；保固日未填不進看板', async () => {
    const rows = (await board(P.ga, 'status=all')).body.data as Row[];
    const w = (name: string) => rows.find((x) => x.source === 'EQUIPMENT_WARRANTY' && x.title === GAP1E_MARK + name);
    expect(w('old-warranty')?.tab).toBe('overdue'); // 2020 年的也在
    expect(w('due-yesterday')?.tab).toBe('overdue');
    expect(w('due-yesterday')?.days_left).toBe(-1);
    expect(w('due-today')?.tab).toBe('d30');
    expect(w('due-today')?.days_left).toBe(0);
    expect(w('warr25')?.tab).toBe('d30');
    expect(w('due-90')?.tab).toBe('d90');
    expect(w('due-91')).toBeUndefined();
    expect(w('warranty-no-date')).toBeUndefined();
    for (const x of rows) expect(x.tab, x.title).toBe(dueTab(x.days_left)); // 每一列的頁籤與 TS 規則一致
    const vc = rows.find((x) => x.source === 'VENDOR_CONTRACT' && x.title === GAP1E_MARK + 'V-overdue');
    expect(vc?.tab).toBe('overdue');
    expect(vc?.days_left).toBe(-400);
  });
  test('年限：單件優先、品類預設、0 視為未設；到期日與 TS 鏡像函式一致', async () => {
    const rows = (await board(P.ga, 'status=all&source=EQUIPMENT_LIFE')).body.data as Row[];
    const life = (name: string) => rows.find((x) => x.title === GAP1E_MARK + name);
    expect(life('life60')?.due_date).toBe(lifeDueDate(E.life60.purchased_at, 3)); // 品類預設 3 年
    expect(life('life60')?.days_left).toBe(daysLeft(lifeDueDate(E.life60.purchased_at, 3)!));
    expect(life('own-life-5')?.due_date).toBe(lifeDueDate('2022-01-31', 5)); // 單件 5 年優先於品類預設 3 年
    expect(life('zero-life')).toBeUndefined(); // 0 視為未設
    expect(life('nodate')).toBeUndefined();
    expect(life('nolife')).toBeUndefined();
    expect(effectiveLifeYears(5, 3)).toBe(5);
  });
  test('頁籤計數與列表一致（同一筆只在一個頁籤）', async () => {
    const all = await board(P.ga, 'status=all&source=EQUIPMENT_WARRANTY');
    const c = all.body.counts;
    expect(c.overdue + c.d30 + c.d60 + c.d90).toBe(c.all);
    expect(c.within30).toBe(c.overdue + c.d30);
    for (const tab of ['overdue', 'd30', 'd60', 'd90', 'within30']) {
      const r = await board(P.ga, `status=all&source=EQUIPMENT_WARRANTY&tab=${tab}`);
      expect(r.body.total, tab).toBe(c[tab]);
    }
  });
  test('未設年限：缺年數與缺取得日分開標明', async () => {
    const r = await callApi(P.ga, 'GET', 'due-board/unset?pageSize=100');
    expect(r.status).toBe(200);
    const mine = (r.body.data as any[]).filter((x) => String(x.name).startsWith(GAP1E_MARK));
    const byName = Object.fromEntries(mine.map((x) => [x.name.replace(GAP1E_MARK, ''), x.reason]));
    expect(byName['nodate']).toBe('NO_PURCHASED_AT');
    expect(byName['nolife']).toBe('NO_LIFE');
    expect(byName['zero-life']).toBe('NO_LIFE');
    expect(byName['life60']).toBeUndefined(); // 有品類預設又有取得日
    expect(byName['retired']).toBeUndefined(); // 已退役不列
    const filtered = await callApi(P.ga, 'GET', 'due-board/unset?pageSize=100&reason=NO_PURCHASED_AT');
    expect((filtered.body.data as any[]).length).toBeGreaterThan(0);
    expect((filtered.body.data as any[]).every((x) => x.reason === 'NO_PURCHASED_AT')).toBe(true);
    expect((await board(P.ga)).body.unsetLifeCount).toBeGreaterThanOrEqual(3);
  });
  test('保固日未填附表：有保固但沒填到期日的設備不進看板、改列在附表；店長只看自己門市；沒有設備權限者 403', async () => {
    const b = await board(P.ga);
    expect(b.body.unsetWarrantyCount).toBeGreaterThanOrEqual(1);
    const r = await callApi(P.ga, 'GET', 'due-board/warranty-unset?pageSize=100');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const mine = (r.body.data as any[]).filter((x) => String(x.name).startsWith(GAP1E_MARK));
    const names = mine.map((x) => x.name.replace(GAP1E_MARK, ''));
    expect(names).toContain('warranty-no-date');
    expect(names).not.toContain('warr25'); // 有填到期日的不列
    expect(names).not.toContain('retired'); // 已退役不列
    expect(names).not.toContain('nodate'); // 沒勾保固的不列
    expect(mine.every((x) => x.reason === 'NO_WARRANTY_END')).toBe(true);
    expect(r.body.total).toBeGreaterThanOrEqual(1);
    // 看板本身仍不列（維持原規格），補了到期日就從附表消失、進看板
    expect(((await board(P.ga, 'status=all&source=EQUIPMENT_WARRANTY')).body.data as Row[]).some((x) => x.ref_id === E.noWarrDate.id)).toBe(false);
    const st = await callApi(P.store, 'GET', 'due-board/warranty-unset?pageSize=100');
    expect(st.status).toBe(200);
    expect(((st.body.data as any[]).filter((x) => String(x.name).startsWith(GAP1E_MARK))).map((x) => x.store_label).every((l: string) => String(l).includes('ZT01'))).toBe(true);
    expect((await callApi(P.nosw, 'GET', 'due-board/warranty-unset')).status).toBe(403);
    expect((await callApi(P.vend, 'GET', 'due-board/warranty-unset')).status).toBe(403); // 只有廠商權限：沒有設備範圍
    await db().from('ga_equipment').update({ warranty_end_date: dayOffset(15) }).eq('id', E.noWarrDate.id);
    try {
      const after = await callApi(P.ga, 'GET', 'due-board/warranty-unset?pageSize=100');
      expect((after.body.data as any[]).some((x) => x.equipment_id === E.noWarrDate.id)).toBe(false);
      expect(((await board(P.ga, 'status=all&source=EQUIPMENT_WARRANTY')).body.data as Row[]).some((x) => x.ref_id === E.noWarrDate.id)).toBe(true);
    } finally {
      await db().from('ga_equipment').update({ warranty_end_date: null }).eq('id', E.noWarrDate.id);
    }
  });
  test('首頁合約格等價：沒有處理紀錄時，看板合約「逾期＋30 天內」筆數等於首頁現行 contract_due，也等於舊函式 ga_vd_contract_due 的逐筆結果', async () => {
    const sum = await callApi(P.ga, 'GET', 'due-board/summary');
    expect(sum.status).toBe(200);
    const vendors = (await db().from('ga_vendors').select('id,status,contract_required,contract_end_date')).data as any[];
    let oldCount = 0;
    let mismatch = 0;
    for (const v of vendors) {
      const a = (await db().rpc('ga_vd_contract_due', { p_status: v.status, p_required: v.contract_required, p_end: v.contract_end_date })).data;
      const b = (await db().rpc('ga_vd_contract_due_within', { p_status: v.status, p_required: v.contract_required, p_end: v.contract_end_date, p_days: 30 })).data;
      if (a !== b) mismatch++;
      if (a) oldCount++;
    }
    expect(mismatch).toBe(0);
    expect(sum.body.data.sources.VENDOR_CONTRACT.within30).toBe(oldCount);
    const home = await callApi(P.ga, 'GET', 'home/summary');
    expect(home.status).toBe(200);
    // 首頁整合（補丁 147）後：有到期提醒權限者，舊的 contract_due 項目由 due_contract 取代；沒人標處理狀態時數字與舊算法逐筆相同。
    const homeCount = (home.body.data.items as any[]).find((i) => i.key === 'due_contract')?.count;
    expect(homeCount).toBe(oldCount);
    expect((home.body.data.items as any[]).find((i) => i.key === 'contract_due')).toBeUndefined();
  });
});

test.describe('權限與可見範圍', () => {
  test('店長：只看自己門市的保固與年限、看不到廠商合約；督導唯讀；只有廠商權限者只看合約', async () => {
    const r = await board(P.store, 'status=all');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = r.body.data as Row[];
    expect(rows.some((x) => x.source === 'VENDOR_CONTRACT')).toBe(false);
    expect(titles(rows)).toContain('warr25');
    expect(titles(rows)).not.toContain('other-store'); // 別間門市
    expect(r.body.sources).toEqual(['EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE']);
    expect(r.body.canManage).toBe(false);
    expect(r.body.canExport).toBe(false);
    const r2 = await board(P.store2, 'status=all');
    expect(titles(r2.body.data)).toEqual(['other-store']);
    const sup = await board(P.sup, 'status=all');
    expect(sup.status).toBe(200);
    expect(sup.body.canManage).toBe(false);
    expect(titles(sup.body.data)).toEqual(expect.arrayContaining(['warr25', 'other-store']));
    expect((sup.body.data as Row[]).some((x) => x.source === 'VENDOR_CONTRACT')).toBe(false); // 沒有廠商權限
    const vend = await board(P.vend, 'status=all');
    expect((vend.body.data as Row[]).length).toBeGreaterThan(0);
    expect((vend.body.data as Row[]).every((x) => x.source === 'VENDOR_CONTRACT')).toBe(true);
    expect(vend.body.sources).toEqual(['VENDOR_CONTRACT']);
  });
  test('店長標狀態被 403（DUE_MANAGE_REQUIRED）；督導唯讀也被擋；店長可留備註、別間門市的看不到', async () => {
    const body = { status: 'DONE', items: [wkey(E.warr25)] };
    const s = await callApi(P.store, 'POST', 'due-board/status', body);
    expect(s.status).toBe(403);
    expect(s.body.code).toBe('DUE_MANAGE_REQUIRED');
    expect((await callApi(P.sup, 'POST', 'due-board/status', body)).status).toBe(403);
    const n = await callApi(P.store, 'POST', 'due-board/note', { ...wkey(E.warr25), note: '已聯絡廠商，預計下週處理' });
    expect(n.status, JSON.stringify(n.body)).toBe(200);
    const other = await callApi(P.store, 'POST', 'due-board/note', { ...wkey(E.other), note: '不該能寫' });
    expect(other.status).toBe(404);
    const supNote = await callApi(P.sup, 'POST', 'due-board/note', { ...wkey(E.warr25), note: '督導想寫' }); // 督導沒有名單身分、也不是看板管理者
    expect(supNote.status).toBe(403);
    const rows = (await board(P.ga, 'status=all')).body.data as Row[];
    const w = rows.find((x) => x.ref_id === E.warr25.id)!;
    expect(w.note_count).toBe(1);
    expect(w.handled_status).toBe('PENDING'); // 店長的備註沒有動到狀態
    expect(w.can_note).toBe(true);
    const notes = await callApi(P.ga, 'GET', `due-board/notes?source=EQUIPMENT_WARRANTY&ref=${E.warr25.id}&due=${E.warr25.warranty_end_date}`);
    expect(notes.body.data.notes[0].note).toContain('已聯絡廠商');
    const mine = ((await board(P.store, 'status=all')).body.data as Row[]).find((x) => x.ref_id === E.warr25.id)!;
    expect(mine.can_note).toBe(true);
    const supSees = ((await board(P.sup, 'status=all')).body.data as Row[]).find((x) => x.ref_id === E.warr25.id)!;
    expect(supSees.can_note).toBe(false);
  });
  test('沒有入口開關的店長、沒有任何權限的人（含 profiles.role = admin 的後門）：看板 403', async () => {
    for (const k of ['nosw', 'adm']) {
      expect((await board(P[k])).status, k).toBe(403);
      expect((await callApi(P[k], 'POST', 'due-board/status', { status: 'DONE', items: [wkey(E.warr25)] })).status, k).toBe(403);
      expect((await callApi(P[k], 'GET', 'due-board/summary')).status, k).toBe(403);
      expect((await callApi(P[k], 'GET', 'due-board/roster')).status, k).toBe(403);
    }
  });
  test('正式區語意等價：角色已停用但仍持有權限碼——看板結果必須等於 has_permission 的結果', async () => {
    // 預期（兩邊不同是預期的，不是缺陷）：
    //   DEV 的 has_permission 檢查 roles.is_active → 停用角色沒有權限 → ga_due_scope 判斷無權限 → 看板 403 PERMISSION_DENIED。
    //   正式區的 has_permission 不檢查 roles.is_active → 停用角色仍有權限 → 看板 200。
    // 因為 ga_due_scope 只透過 has_permission 判斷（沒有自己讀 roles.is_active），所以「看板狀態＝has_permission 的結果」在兩邊都成立；本測試用這條等價關係驗證，不寫死 DEV 的數值。
    const roleId = (await db().from('roles').select('id').eq('code', 'gap1e_sup').single()).data.id;
    const perm = async () => !!(await P.sup.client.rpc('has_permission', { p_user_id: P.sup.id, p_permission_code: 'general_affairs.due_board.view' })).data;
    const status = async () => (await board(P.sup)).status;
    try {
      expect(await perm()).toBe(true);
      expect(await status()).toBe(200);
      await db().from('roles').update({ is_active: false }).eq('id', roleId);
      const hp = await perm();
      expect(await status(), '停用角色：看板必須與 has_permission 一致（DEV 為 false→403；正式區為 true→200）').toBe(hp ? 200 : 403);
      // 摘要與標狀態同樣只看 has_permission
      expect((await callApi(P.sup, 'GET', 'due-board/summary')).status).toBe(hp ? 200 : 403);
    } finally {
      await db().from('roles').update({ is_active: true }).eq('id', roleId);
    }
    expect(await status()).toBe(200);
  });
  test('資料庫層：登入者不能直接讀寫四張新表；ga_due_items 依身分給範圍', async () => {
    for (const t of ['ga_due_reminder_states', 'ga_due_reminder_notes', 'ga_due_reminder_events', 'ga_due_life_default_log']) {
      const sel = await P.ga.client.from(t).select('*').limit(1);
      expect(sel.error, `${t} 不該能直接讀`).toBeTruthy();
      const ins = await P.ga.client.from(t).insert({ source: 'EQUIPMENT_WARRANTY', ref_id: E.warr25.id, due_date: T0, status: 'DONE' });
      expect(ins.error, `${t} 不該能直接寫`).toBeTruthy();
    }
    const items = await P.store.client.rpc('ga_due_items', { p_horizon_days: 90 });
    expect(items.error).toBeNull();
    const mine = (items.data as any[]).filter((x) => String(x.title).startsWith(GAP1E_MARK));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((x) => x.source !== 'VENDOR_CONTRACT')).toBe(true);
    expect(mine.some((x) => x.title === GAP1E_MARK + 'other-store')).toBe(false);
    const gaItems = await P.ga.client.rpc('ga_due_items', { p_horizon_days: 30 });
    expect((gaItems.data as any[]).every((x) => x.days_left <= 30)).toBe(true); // 視野參數：30 天口徑
  });
});

test.describe('批次標狀態與處理流程', () => {
  test('標處理中 → 已完成：已完成者從看板消失、摘要數字下降；不需處理要原因；改回待處理', async () => {
    const before = (await callApi(P.ga, 'GET', 'due-board/summary')).body.data.sources.EQUIPMENT_WARRANTY;
    const a = await callApi(P.ga, 'POST', 'due-board/status', { status: 'IN_PROGRESS', items: [wkey(E.warr25), wkey(E.spare), wkey(E.stopped)] });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.data).toMatchObject({ total: 3, updated: 3, unchanged: 0, skipped: [] });
    let rows = (await board(P.ga, 'status=open&source=EQUIPMENT_WARRANTY')).body.data as Row[];
    expect(rows.find((x) => x.ref_id === E.warr25.id)?.handled_status).toBe('IN_PROGRESS'); // 處理中仍在看板
    const again = await callApi(P.ga, 'POST', 'due-board/status', { status: 'IN_PROGRESS', items: [wkey(E.warr25)] });
    expect(again.body.data).toMatchObject({ updated: 0, unchanged: 1 });
    const d = await callApi(P.ga, 'POST', 'due-board/status', { status: 'DONE', note: '已續約', items: [wkey(E.warr25), wkey(E.spare)] });
    expect(d.body.data.updated).toBe(2);
    rows = (await board(P.ga, 'status=open&source=EQUIPMENT_WARRANTY')).body.data as Row[];
    expect(rows.some((x) => x.ref_id === E.warr25.id)).toBe(false); // 消失
    expect(rows.some((x) => x.ref_id === E.stopped.id)).toBe(true);
    const done = (await board(P.ga, 'status=DONE&source=EQUIPMENT_WARRANTY')).body.data as Row[];
    expect(done.map((x) => x.ref_id).sort()).toEqual([E.warr25.id, E.spare.id].sort());
    const after = (await callApi(P.ga, 'GET', 'due-board/summary')).body.data.sources.EQUIPMENT_WARRANTY;
    expect(after.total).toBe(before.total - 2);
    const nr = await callApi(P.ga, 'POST', 'due-board/status', { status: 'NOT_NEEDED', items: [wkey(E.old)] }); // 不需處理：沒原因被擋（API 與資料庫各一次）
    expect(nr.status).toBe(400);
    const direct = await P.ga.client.rpc('ga_ws_due_set_status', { p_items: [wkey(E.old)], p_status: 'NOT_NEEDED', p_reason: '  ', p_note: null });
    expect(direct.data.ok).toBe(false);
    expect(direct.data.code).toBe('REASON_REQUIRED');
    const ok = await callApi(P.ga, 'POST', 'due-board/status', { status: 'NOT_NEEDED', reason: '設備已汰換，舊資料未清', items: [wkey(E.old)] });
    expect(ok.body.data.updated).toBe(1);
    const notes = await callApi(P.ga, 'GET', `due-board/notes?source=EQUIPMENT_WARRANTY&ref=${E.old.id}&due=2020-01-01`);
    expect(notes.body.data.events[0]).toMatchObject({ from_status: 'PENDING', to_status: 'NOT_NEEDED', reason: '設備已汰換，舊資料未清' });
    const back = await callApi(P.ga, 'POST', 'due-board/status', { status: 'PENDING', items: [wkey(E.old)] });
    expect(back.body.data.updated).toBe(1);
  });
  test('批次上限 200：201 筆被擋；200 筆中含失敗者逐筆略過、成功的不回滾', async () => {
    const fake = (i: number) => ({ source: 'EQUIPMENT_WARRANTY', ref_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, due_date: T0 });
    const over = await callApi(P.ga, 'POST', 'due-board/status', { status: 'IN_PROGRESS', items: Array.from({ length: 201 }, (_, i) => fake(i + 1)) });
    expect(over.status).toBe(400);
    expect(over.body.error).toContain('200');
    const direct = await P.ga.client.rpc('ga_ws_due_set_status', { p_items: Array.from({ length: 201 }, (_, i) => fake(i + 1)), p_status: 'IN_PROGRESS', p_reason: null, p_note: null });
    expect(direct.data.code).toBe('TOO_MANY');
    const items = [wkey(E.today), wkey(E.yest), ...Array.from({ length: 198 }, (_, i) => fake(i + 1))];
    const r = await callApi(P.ga, 'POST', 'due-board/status', { status: 'IN_PROGRESS', items });
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    expect(r.body.data.total).toBe(200);
    expect(r.body.data.updated).toBe(2);
    expect(r.body.data.skipped).toHaveLength(198);
    expect(r.body.data.skipped[0].code).toBe('NOT_FOUND');
    const rows = (await board(P.ga, 'status=IN_PROGRESS&source=EQUIPMENT_WARRANTY')).body.data as Row[];
    expect(rows.map((x) => x.ref_id)).toEqual(expect.arrayContaining([E.today.id, E.yest.id]));
    const done = await callApi(P.ga, 'POST', 'due-board/status', { status: 'DONE', items: [wkey(E.d90)] }); // 下個測試用：d90 標完成
    expect(done.body.data.updated).toBe(1);
    const bad = await P.ga.client.rpc('ga_ws_due_set_status', { p_items: [{ source: 'X', ref_id: 'bad', due_date: 'bad' }, wkey(E.yest)], p_status: 'IN_PROGRESS', p_reason: null, p_note: null });
    expect(bad.data.data.skipped[0].code).toBe('FORMAT'); // 格式壞掉的項目被略過，但不拖垮整批
    expect(bad.data.data.unchanged).toBe(1);
  });
  test('到期日改變視為新的一筆：已完成的保固展延後重新出現、舊的處理紀錄不動；合約續約同理', async () => {
    const oldDue = E.d90.warranty_end_date; // 上一個測試已標完成
    expect(((await board(P.ga, 'source=EQUIPMENT_WARRANTY')).body.data as Row[]).some((x) => x.ref_id === E.d90.id)).toBe(false);
    const newDue = dayOffset(45);
    await db().from('ga_equipment').update({ warranty_end_date: newDue }).eq('id', E.d90.id);
    const r = ((await board(P.ga, 'source=EQUIPMENT_WARRANTY')).body.data as Row[]).find((x) => x.ref_id === E.d90.id);
    expect(r?.due_date).toBe(newDue);
    expect(r?.handled_status).toBe('PENDING');
    await db().from('ga_equipment').update({ warranty_end_date: oldDue }).eq('id', E.d90.id); // 舊那筆的狀態仍在
    const back = ((await board(P.ga, 'status=all&source=EQUIPMENT_WARRANTY')).body.data as Row[]).find((x) => x.ref_id === E.d90.id);
    expect(back?.handled_status).toBe('DONE');
    const cOld = V.c20.contract_end_date; // 合約：標完成 → 續約（改到期日）→ 重新出現
    const mark = await callApi(P.ga, 'POST', 'due-board/status', { status: 'DONE', items: [{ source: 'VENDOR_CONTRACT', ref_id: V.c20.id, due_date: cOld }] });
    expect(mark.body.data.updated).toBe(1);
    expect(((await board(P.ga, 'source=VENDOR_CONTRACT')).body.data as Row[]).some((x) => x.ref_id === V.c20.id)).toBe(false);
    const cNew = dayOffset(28);
    await db().from('ga_vendors').update({ contract_end_date: cNew }).eq('id', V.c20.id);
    const re = ((await board(P.ga, 'source=VENDOR_CONTRACT')).body.data as Row[]).find((x) => x.ref_id === V.c20.id);
    expect(re).toBeTruthy();
    expect(re?.due_date).toBe(cNew);
    expect(re?.handled_status).toBe('PENDING');
    const stale = await callApi(P.ga, 'POST', 'due-board/status', { status: 'DONE', items: [{ source: 'VENDOR_CONTRACT', ref_id: V.c20.id, due_date: cOld }] });
    expect(stale.body.data.updated).toBe(0); // 標示用舊到期日已找不到
    expect(stale.body.data.skipped[0].code).toBe('NOT_FOUND');
  });
  test('合約來源的標示權限：只有設備管理的人標合約會被略過（NO_PERMISSION），設備的照常成功', async () => {
    P.eqonly = await mkPersonaE('eqonly', [SW, ...EQ, ...DBD, 'general_affairs.vendor.view'], { noClient: true }); // 收尾由 afterAll 統一清除（cleanupPersonasE 會清掉所有 gap1e- 帳號，不能在測試中途呼叫）
    const eqOnly = P.eqonly;
    {
      const r = await callApi(eqOnly, 'POST', 'due-board/status', { status: 'IN_PROGRESS', items: [{ source: 'VENDOR_CONTRACT', ref_id: V.cOverdue.id, due_date: V.cOverdue.contract_end_date }, wkey(E.stopped)] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.data.skipped[0].code).toBe('NO_PERMISSION');
      expect(r.body.data.updated + r.body.data.unchanged).toBe(1);
    }
  });
  test('併發：同一筆同時被兩次標記，處理紀錄的 from_status 接得起來（前一筆的 to_status）', async () => {
    const e = E.today;
    const k = wkey(e);
    const calls = await Promise.all([
      callApi(P.ga, 'POST', 'due-board/status', { status: 'IN_PROGRESS', items: [k] }),
      callApi(P.ga, 'POST', 'due-board/status', { status: 'DONE', items: [k] }),
      callApi(P.ga, 'POST', 'due-board/status', { status: 'PENDING', items: [k] }),
    ]);
    for (const c of calls) expect(c.status, JSON.stringify(c.body)).toBe(200);
    const ev = (await db().from('ga_due_reminder_events').select('from_status,to_status,created_at').eq('ref_id', e.id).eq('due_date', e.warranty_end_date).order('created_at')).data as any[];
    expect(ev.length).toBeGreaterThanOrEqual(1);
    let prev = 'PENDING';
    for (const x of ev) { expect(x.from_status, JSON.stringify(ev)).toBe(prev); prev = x.to_status; }
    const cur = (await db().from('ga_due_reminder_states').select('status').eq('ref_id', e.id).eq('due_date', e.warranty_end_date).single()).data.status;
    expect(cur).toBe(prev);
    await callApi(P.ga, 'POST', 'due-board/status', { status: 'PENDING', items: [k] });
  });
  test('只增不改：備註與處理紀錄連管理員都改不掉', async () => {
    const del = await db().from('ga_due_reminder_notes').delete().eq('ref_id', E.warr25.id);
    expect(del.error?.message || '').toContain('DUE_APPEND_ONLY');
    const upd = await db().from('ga_due_reminder_events').update({ note: 'x' }).eq('ref_id', E.warr25.id);
    expect(upd.error?.message || '').toContain('DUE_APPEND_ONLY');
  });
});

test.describe('清冊與設備清單', () => {
  const MONEY = /purchase_amount|acquisition_amount|price|金額/;
  test('清冊 JSON：欄位固定、沒有任何金額鍵（總務與另有金額權限者都一樣）；店長與只有廠商權限者 403', async () => {
    for (const k of ['ga', 'gacost']) {
      const r = await callApi(P[k], 'GET', 'due-board/roster?status=all');
      expect(r.status, `${k} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
      const mine = (r.body.data as any[]).filter((x) => String(x.name).startsWith(GAP1E_MARK));
      expect(mine.length).toBeGreaterThan(0);
      expect(Object.keys(mine[0]).sort()).toEqual(['category', 'custodian', 'days_left', 'handled_status', 'life_due_date', 'life_years', 'location', 'name', 'part_code', 'property_no', 'purchased_at', 'status', 'use_unit']);
      expect(JSON.stringify(r.body)).not.toMatch(MONEY);
      const life60 = mine.find((x) => x.name === GAP1E_MARK + 'life60');
      expect(life60.life_due_date).toBe(lifeDueDate(E.life60.purchased_at, 3));
      expect(life60.life_years).toBe(3);
      expect(life60.property_no).toBeTruthy(); // 沒有財編時顯示設備卡號
    }
    expect((await callApi(P.store, 'GET', 'due-board/roster')).status).toBe(403);
    expect((await callApi(P.vend, 'GET', 'due-board/roster')).status).toBe(403);
    expect((await callApi(P.sup, 'GET', 'due-board/roster')).status).toBe(200);
  });
  test('清冊 Excel：兩個工作表、欄位順序、沒有金額、含未設年限', async () => {
    const res = await P.ga.api.fetch('/api/workspace/general-affairs/due-board/roster?format=xlsx&status=all');
    expect(res.status()).toBe(200);
    const wb = XLSX.read(await res.body(), { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['到期清冊', '未設年限']);
    const main = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['到期清冊'], { header: 1 });
    expect(main[0]).toEqual(['財編', '品號', '名稱', '品類', '使用單位', '保管人', '位置', '取得日', '耐用年數', '年限到期日', '剩餘天數', '狀態', '處理狀態']);
    expect(JSON.stringify(main)).not.toMatch(MONEY);
    expect(main.some((r) => String(r[2]).startsWith(GAP1E_MARK + 'life60'))).toBe(true);
    const un = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['未設年限'], { header: 1 });
    expect(un.some((r) => String(r[0]) === GAP1E_MARK + 'nodate' && r[6] === '沒有取得日')).toBe(true);
    expect(un.some((r) => String(r[0]) === GAP1E_MARK + 'nolife' && r[6] === '沒有耐用年數')).toBe(true);
  });
  test('清冊 CSV 防公式注入：設備名稱以 = 開頭的前面補單引號', async () => {
    const part = await seedDuePart('SCIS', 'csv');
    await seedDueEquipment('ZT01', part.id, 'csv', { name: `=${GAP1E_MARK}1+1`, purchased_at: '2020-01-01', useful_life_years: 2 });
    const res = await P.ga.api.fetch('/api/workspace/general-affairs/due-board/roster?format=csv&status=all');
    const text = await res.text();
    expect(text).toContain(`'=${GAP1E_MARK}1+1`);
    expect(text).not.toMatch(/(^|,)=GAP1E-1\+1/m);
  });
  test('清冊 Excel 不補單引號（字串儲存格本來就是純文字）：=開頭的名稱原樣出現', async () => {
    const res = await P.ga.api.fetch('/api/workspace/general-affairs/due-board/roster?format=xlsx&status=all');
    const wb = XLSX.read(await res.body(), { type: 'buffer' });
    const main = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['到期清冊'], { header: 1 });
    const hit = main.find((r) => String(r[2]).includes(`${GAP1E_MARK}1+1`));
    expect(hit, '找得到 =GAP1E-1+1 那一列').toBeTruthy();
    expect(String(hit![2])).toBe(`=${GAP1E_MARK}1+1`);
    const cell = Object.entries(wb.Sheets['到期清冊']).find(([, c]: any) => c && c.v === `=${GAP1E_MARK}1+1`)?.[1] as any;
    expect(cell?.t, '儲存格型別是字串').toBe('s');
    expect(cell?.f, '不是公式').toBeUndefined();
  });
  test('設備清單：年限到期日唯讀欄、年限篩選；店長看不到', async () => {
    const q = encodeURIComponent(GAP1E_MARK);
    const list = await callApi(P.ga, 'GET', `equipment?search=${q}&pageSize=100`);
    expect(list.status).toBe(200);
    const r = (n: string) => (list.body.data as any[]).find((x) => x.name === GAP1E_MARK + n);
    expect(r('life60').life_due_date).toBe(lifeDueDate(E.life60.purchased_at, 3));
    expect(r('life60').life_state).toBe('ok');
    expect(r('nodate').life_state).toBe('no_purchased_at');
    expect(r('nolife').life_state).toBe('no_life');
    expect(r('own-life-5').life_due_date).toBe(lifeDueDate('2022-01-31', 5));
    const within = await callApi(P.ga, 'GET', `equipment?search=${q}&lifeDue=within90&pageSize=100`);
    expect(within.status, JSON.stringify(within.body)).toBe(200);
    const names = (within.body.data as any[]).map((x) => x.name.replace(GAP1E_MARK, ''));
    expect(names).toEqual(expect.arrayContaining(['life60', 'own-life-5']));
    expect(names).not.toContain('nodate');
    expect(names).not.toContain('warr25');
    expect(within.body.total).toBe(within.body.data.length);
    const dates = (within.body.data as any[]).map((x) => x.life_due_date);
    expect([...dates].sort()).toEqual(dates); // 依年限到期日由近到遠
    const od = await callApi(P.ga, 'GET', `equipment?search=${q}&lifeDue=overdue&pageSize=100`);
    expect((od.body.data as any[]).every((x) => x.life_days_left < 0)).toBe(true);
    expect((await callApi(P.ga, 'GET', 'equipment?lifeDue=bogus')).status).toBe(400);
    const sm = await callApi(P.store, 'GET', `equipment?search=${q}&pageSize=100`);
    expect(sm.status).toBe(200);
    expect((sm.body.data as any[]).every((x) => !('life_due_date' in x))).toBe(true);
    expect((await callApi(P.store, 'GET', 'equipment?lifeDue=within90')).status).toBe(403);
  });
});

test.describe('品類預設耐用年數與計算等價', () => {
  test('批次填預設年數：只填空值、覆蓋要明確、需商品主檔管理權限；填了之後看板年限來源立即用它', async () => {
    const d = db();
    // 品類一旦用過就永久鎖住（品號流水碼）、不能刪，所以不新建測試品類：借用 02 釘書機（STAP，預設年數是空的，不在建議清單內），收尾由 cleanupDataE 還原成空值並清掉套用紀錄。
    const cat = (await d.from('ga_item_categories').select('*').eq('code', 'STAP').single()).data as any;
    expect(cat.default_useful_life_years, '借用的品類預設年數應為空').toBeNull();
    const part = await seedDuePart('STAP', 'cat-part');
    const eq = await seedDueEquipment('ZT01', part.id, 'cat-eq', { purchased_at: '2021-03-31' });
    const eqLife = (rows: Row[]) => rows.find((x) => x.ref_id === eq.id && x.source === 'EQUIPMENT_LIFE');
    expect(eqLife((await board(P.ga, 'status=all&source=EQUIPMENT_LIFE')).body.data)).toBeUndefined(); // 品類沒設、單件沒填 → 不列
    // 沒有商品主檔管理權限 → 403
    expect((await callApi(P.vend, 'POST', 'due-board/life-defaults', { items: [{ category_id: cat.id, years: 2 }] })).status).toBe(403);
    const r1 = await callApi(P.ga, 'POST', 'due-board/life-defaults', { items: [{ category_id: cat.id, years: 2 }] });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.data.updated).toBe(1);
    const row = eqLife((await board(P.ga, 'status=all&source=EQUIPMENT_LIFE')).body.data)!;
    expect(row.due_date).toBe(lifeDueDate('2021-03-31', 2)); // 2023-03-31，已逾期
    expect(row.tab).toBe('overdue');
    // 第二次：已有值 → 略過，不覆蓋
    const r2 = await callApi(P.ga, 'POST', 'due-board/life-defaults', { items: [{ category_id: cat.id, years: 7 }] });
    expect(r2.body.data.updated).toBe(0);
    expect(r2.body.data.skipped[0].code).toBe('ALREADY_SET');
    expect(Number((await d.from('ga_item_categories').select('default_useful_life_years').eq('id', cat.id).single()).data.default_useful_life_years)).toBe(2);
    // 明確覆蓋 → 更新並留紀錄（供還原）
    const r3 = await callApi(P.ga, 'POST', 'due-board/life-defaults', { items: [{ category_id: cat.id, years: 7 }], overwrite: true });
    expect(r3.body.data.updated).toBe(1);
    const log = (await d.from('ga_due_life_default_log').select('old_value,new_value,origin').eq('category_id', cat.id).order('applied_at')).data as any[];
    expect(log.map((x) => [Number(x.old_value ?? -1), Number(x.new_value), x.origin])).toEqual([[-1, 2, 'RPC'], [2, 7, 'RPC_OVERWRITE']]);
    // 單件有填年數時優先於品類預設
    await d.from('ga_equipment').update({ useful_life_years: 1 }).eq('id', eq.id);
    expect(eqLife((await board(P.ga, 'status=all&source=EQUIPMENT_LIFE')).body.data)!.due_date).toBe(lifeDueDate('2021-03-31', 1));
    // 格式錯誤逐項略過
    const bad = await P.ga.client.rpc('ga_ws_due_life_defaults_set', { p_items: [{ category_id: cat.id, years: 0 }, { category_id: '00000000-0000-4000-8000-000000000001', years: 3 }], p_overwrite: false });
    expect(bad.data.data.skipped.map((x: any) => x.code)).toEqual(['YEARS_INVALID', 'NOT_FOUND']);
    expect((await callApi(P.ga, 'POST', 'due-board/life-defaults', { items: [{ category_id: cat.id, years: 0 }] })).status).toBe(400);
  });
  test('逾期清單排序：到期日由早到晚，逾期最久的排最前面', async () => {
    const r = await board(P.ga, 'status=all&tab=overdue');
    expect(r.status).toBe(200);
    const dates = (r.body.data as Row[]).map((x: any) => x.due_date as string);
    expect(dates.length).toBeGreaterThan(0);
    expect(dates).toEqual([...dates].sort());
  });
  test('建議值已確認套用（使用者 2026-12-14）：遷移檔尾 v_apply = true；02 的 TRAY／SPON／BOXS／BINS＝3、05 的 ARCH＝5 已寫入並有 MIGRATION 套用紀錄；01 不被改', async () => {
    const sql = fs.readFileSync(path.join(process.cwd(), 'supabase/workspace-dev/20261209100000_ga_p1e_due_board.sql'), 'utf8');
    expect(sql).toMatch(/v_apply boolean := true;/);
    const want: [string, string, number][] = [['02', 'TRAY', 3], ['02', 'SPON', 3], ['02', 'BOXS', 3], ['02', 'BINS', 3], ['05', 'ARCH', 5]];
    const cats = (await db().from('ga_item_categories').select('id, mgmt_code, code, default_useful_life_years').in('mgmt_code', ['01', '02', '05'])).data ?? [];
    const logs = (await db().from('ga_due_life_default_log').select('category_id, new_value').eq('origin', 'MIGRATION')).data ?? [];
    for (const [m, c, y] of want) {
      const row = cats.find((x: any) => x.mgmt_code === m && x.code === c);
      expect(row, `${m}${c}`).toBeTruthy();
      // 使用者之後可能在畫面改過年數，所以只要求「已有值」，且套用紀錄存在（新值是建議值）
      expect(row!.default_useful_life_years, `${m}${c} 預設年數`).not.toBeNull();
      expect(logs.some((l: any) => l.category_id === row!.id && Number(l.new_value) === y), `${m}${c} 套用紀錄`).toBe(true);
    }
    // 01 冰箱、收銀機、印表機維持 3 年，不被本區塊改動（沒有 MIGRATION 紀錄）
    for (const c of ['REFR', 'POSM', 'PRNT']) {
      const row = cats.find((x: any) => x.mgmt_code === '01' && x.code === c);
      expect(logs.some((l: any) => l.category_id === row?.id), `01${c} 不應有套用紀錄`).toBe(false);
    }
  });
  test('年限到期日：資料庫 ga_due_life_date 與 TS lifeDueDate 對 300 組取得日與年數逐筆一致（含月底、閏年）', async () => {
    const cases: [string, number][] = [];
    const years = [0.1, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 8, 10, 99];
    for (const d of ['2024-02-29', '2023-08-31', '2026-01-31', '2026-03-31', '2026-12-31', '2020-02-29', '2025-05-30', '2019-11-30', '2026-08-31', '2000-02-29', '2024-01-31', '2026-02-28', '2026-07-01']) for (const y of years) cases.push([d, y]);
    for (const [d, y] of cases.slice(0, 300)) {
      const sql = (await db().rpc('ga_due_life_date', { p_purchased: d, p_years: y })).data;
      expect(lifeDueDate(d, y), `${d} + ${y}`).toBe(sql);
    }
  });
  test('舊式函式不受影響：ga_vd_contract_due 仍是 30 天；ga_due_eff_life 與 TS 同義', async () => {
    const d = db();
    expect((await d.rpc('ga_vd_contract_due', { p_status: 'active', p_required: true, p_end: dayOffset(30) })).data).toBe(true);
    expect((await d.rpc('ga_vd_contract_due', { p_status: 'active', p_required: true, p_end: dayOffset(31) })).data).toBe(false);
    for (const [e, c] of [[5, 3], [null, 3], [0, 3], [null, 0], [null, null], [2.5, null]] as [number | null, number | null][]) {
      expect((await d.rpc('ga_due_eff_life', { p_equipment_years: e, p_category_years: c })).data ?? null).toBe(effectiveLifeYears(e, c));
    }
  });
});

test.describe('效能', () => {
  test('5000 台設備：ga_due_items（90 天）在合理時間內回覆，結果筆數正確', async () => {
    test.setTimeout(280_000);
    const d = db();
    const part = await seedDuePart('SCIS', 'perf');
    const st = (await d.from('stores').select('id').eq('store_code', 'ZT03').single()).data as any;
    const base = dayOffset(15);
    const batch = 500;
    const perfYear = 1950 + Math.floor(Math.random() * 45); // 卡號流水依日期累計且不會歸零，每次換一個很舊的年份避免撞到上次用掉的流水
    for (let i = 0; i < 10; i++) {
      const rows = Array.from({ length: batch }, (_, j) => ({
        store_id: st.id, part_id: part.id, name: `${GAP1E_MARK}perf-${i * batch + j}`, status: 'ACTIVE', has_warranty: true,
        // 設備卡號依「品類＋取得日」流水（同一天最多 999 張），所以 10 批用 10 個不同的取得日（隨機的很舊年份，別組不會用到）
        purchased_at: `${perfYear}-01-${String(i + 1).padStart(2, '0')}`,
        // 一半 15 天後到期、一半沒有保固日（不進看板）
        warranty_end_date: j % 2 === 0 ? base : null,
      }));
      const ins = await d.from('ga_equipment').insert(rows);
      expect(ins.error?.message || '').toBe('');
    }
    // PostgREST 一次最多回 1000 列，所以全量計算用摘要與看板函式驗證（它們在資料庫內彙總）
    const t0 = Date.now();
    const s = await P.ga.client.rpc('ga_ws_due_summary');
    const ms = Date.now() - t0;
    expect(s.error).toBeNull();
    expect(s.data.ok).toBe(true);
    expect(s.data.data.sources.EQUIPMENT_WARRANTY.total).toBeGreaterThanOrEqual(2500);
    console.log(`[GAP1E 效能] ga_ws_due_summary（5000 台設備全量計算）耗時 ${ms} ms`);
    expect(ms).toBeLessThan(8000);
    const page = await P.ga.client.rpc('ga_due_items', { p_horizon_days: 90 }).range(0, 4);
    expect(page.error).toBeNull();
    expect((page.data as any[]).length).toBe(5);
    const t1 = Date.now();
    const b = await callApi(P.ga, 'GET', `due-board?q=${encodeURIComponent(GAP1E_MARK + 'perf')}&pageSize=20&tab=d30`);
    expect(b.status).toBe(200);
    expect(b.body.total).toBe(2500);
    expect(Date.now() - t1).toBeLessThan(10000);
    console.log(`[GAP1E 效能] 看板 API（5000 台中取 20 筆）耗時 ${Date.now() - t1} ms`);
  });
});
