import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { expect, type Browser, type Page, test } from '@playwright/test';
import { adminDb, assertGaBaseline, callFn, stores } from '../support/m7m8-fixtures';
import { apiForUser } from '../support/cv01-fixtures';
import { callApi, type Persona } from '../support/gaj-fixtures';
import { categoryId } from '../support/gap1c-fixtures';
import { runDevSql } from '../support/gaubbuyer-fixtures';
import { dialog } from '../support/g12-ui';
import { gaNavTo, noPageOverflow, openGaCenter, openGaSide, shell } from '../support/g01-ui';
import { gaNav, openAs, openCenter, realErrors, vis } from '../support/g18-journey';
import { cleanupDataE, cleanupPersonasE, dayOffset, GAP1E_MARK, mkPersonaE, seedDueEquipment, seedDuePart, seedDueVendor } from '../support/gap1e-fixtures';
import { cleanupDataF, cleanupPersonasF, gap1fName, mkPersonaF, seedGap1fEquipment, seedGap1fVendor, seedGap1fWo } from '../support/gap1f-fixtures';
import {
  backdateConfirmation, cleanupGap1g, ensureTestDept, gap1gName, removeTestDept, seedGap1gLocation, seedGap1gPart, seedGap1gVendor, setupGap1gUsers, taipeiDate,
  type Gap1gKey, type Gap1gUser,
} from '../support/gap1g-fixtures';

// 總務第一期第二批整合驗收劇本（規格 5.6；角色接力；桌機 project 跑完整劇本，手機 390 project 跑三個功能的版面與店長端檢查）：
//  E. 到期提醒：總務看三個來源（已退役不列、未設年限標明缺哪欄）、首頁三格數字與看板一致 → 批次標處理中／已完成、不需處理要原因 → 店長（手機）只看自己門市、
//     只能留備註、標完成被擋 → 合約標完成後續約（改到期日）重新出現 → 清冊 Excel 沒有金額。
//  F. 工單金額轉請款：店長（手機）送緊急單（必填原因）→ 總務受理、調急迫、填預計完工日、填報價與實際（超報價寫原因）→ 門市確認完成 → 請款承辦選 2 張同廠商同買受人工單轉成 1 張請款單
//     → 六狀態走到已付款；保固內收費要勾「仍收費」；已請款的費用不能再請、作廢才釋放；店長與督導在列表、詳情、API、資料表都看不到金額與廠商。
//  G. 直送確認：總務開直送門市採購單（單頭門市、一列覆蓋為部門）→ 分三次到貨建出待門市確認卡（只能印標籤，轉移被擋）→ 店長（手機）待收貨清單批次確認一筆、另一筆回報異常（倒數暫停）
//     → 總務放行；部門那筆由部門主管確認；另一筆超過 5 個工作天由總務代確認；請款畫面看到「門市尚未確認」提醒但不擋送簽。
// 資料帶 GAP1E-／GAP1F-／GAP1G- 標記，帳號 gap1e-／gap1f-／gap1g- 前綴，結束只清自己的。
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 });
test.describe.configure({ mode: 'serial' });

const SW = 'general_affairs.service_center.access';
const EQ = ['general_affairs.equipment.manage', 'general_affairs.equipment.view'];
const VD = ['general_affairs.vendor.manage', 'general_affairs.vendor.view'];
const DBD = ['general_affairs.due_board.view', 'general_affairs.due_board.manage'];
const N = '/api/workspace/general-affairs';
const DESKTOP = 'desktop-1440';
const db = () => adminDb() as any;
const key = () => crypto.randomUUID();
const okData = (r: any) => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as any;
};
function expectErr(r: any, status: number, code?: string) {
  expect(r.ok, JSON.stringify(r)).toBe(false);
  expect(r.status, JSON.stringify(r)).toBe(status);
  if (code) expect(r.code, JSON.stringify(r)).toBe(code);
}
const isoDay = (plus: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + plus * 86_400_000));

const E: Record<string, Persona> = {};
const F: Record<string, Persona> = {};
let G: Record<string, Gap1gUser> = {};
let teardownG: () => Promise<string[]> = async () => [];
let st: Awaited<ReturnType<typeof stores>>;
let deptId = '';
const gPrIds: string[] = [];
/** 清掉本劇本替直送採購建立的請款單（備註帶 GAP1G- 標記）：事件表與明細守衛要先暫停，事後恢復。 */
function purgeGapPrs() {
  runDevSql(`BEGIN;
CREATE TEMP TABLE _gap_pr ON COMMIT DROP AS SELECT id FROM public.ga_payment_requests WHERE notes LIKE 'GAP1G-%';
ALTER TABLE public.ga_payment_request_events DISABLE TRIGGER trg_ga_payment_request_events_immutable;
DELETE FROM public.ga_payment_request_events WHERE pr_id IN (SELECT id FROM _gap_pr);
ALTER TABLE public.ga_payment_request_events ENABLE TRIGGER trg_ga_payment_request_events_immutable;
ALTER TABLE public.ga_payment_request_lines DISABLE TRIGGER USER;
DELETE FROM public.ga_payment_request_lines WHERE pr_id IN (SELECT id FROM _gap_pr);
ALTER TABLE public.ga_payment_request_lines ENABLE TRIGGER USER;
ALTER TABLE public.ga_payment_requests DISABLE TRIGGER USER;
DELETE FROM public.ga_payment_requests WHERE id IN (SELECT id FROM _gap_pr);
ALTER TABLE public.ga_payment_requests ENABLE TRIGGER USER;
COMMIT;`);
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  purgeGapPrs();
  await cleanupDataE();
  await cleanupPersonasE();
  await cleanupDataF();
  await cleanupPersonasF();
  await cleanupGap1g();
  st = await stores();
  E.ga = await mkPersonaE('j-ga', [SW, ...EQ, ...VD, ...DBD], { noClient: true });
  E.store = await mkPersonaE('j-store', [SW, 'general_affairs.request.view_own_store'], { storeCode: 'ZT01', noClient: true });
  E.sup = await mkPersonaE('j-sup', [SW, 'general_affairs.equipment.view', 'general_affairs.due_board.view'], { noClient: true });
  F.ga = await mkPersonaF('ga');
  F.acct = await mkPersonaF('acct');
  F.store = await mkPersonaF('store', { storeCode: 'ZT01' });
  F.sup = await mkPersonaF('sup');
  deptId = await ensureTestDept();
  const s = await setupGap1gUsers(['ga', 'store_a', 'dept_mgr', 'sup'], { unitId: deptId });
  G = s.users;
  teardownG = s.teardown;
});
test.afterAll(async () => {
  test.setTimeout(300_000);
  const log: string[] = [];
  purgeGapPrs();
  log.push(...(await cleanupGap1g()));
  await removeTestDept();
  log.push(...(await teardownG()));
  log.push(...(await cleanupDataF()), ...(await cleanupPersonasF(Object.values(F))));
  log.push(...(await cleanupDataE()), ...(await cleanupPersonasE(Object.values(E))));
  void gPrIds;
  expect(log, '清除本劇本的測試資料與帳號').toEqual([]);
});

// ================================================================== E. 到期提醒
const entry = (page: Page, title: string) =>
  page.locator('[data-testid="due-row"]:visible, [data-testid="due-card"]:visible').filter({ hasText: GAP1E_MARK + title });
async function openBoard(page: Page) {
  await openGaCenter(page);
  await gaNavTo(page, '到期提醒');
  await expect(page.getByRole('heading', { name: '到期提醒', exact: true }).first()).toBeVisible();
  const box = shell(page).getByTestId('due-search');
  await box.fill('j-');
  await expect(shell(page).getByTestId('due-total')).toBeVisible();
}
type DueRow = { source: string; ref_id: string; title: string; due_date: string; handled_status: string; note_count: number };
const board = async (p: Persona, q = '') => callApi(p, 'GET', `due-board?q=${encodeURIComponent(GAP1E_MARK)}&pageSize=100&${q}`);
const homeDue = async (p: Persona) => {
  const r = await callApi(p, 'GET', 'home/summary');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const items = r.body.data.items as any[];
  const c = (k: string) => items.find((i) => i.key === k)?.count as number | undefined;
  return { contract: c('due_contract'), warranty: c('due_warranty'), life: c('due_life'), hasOld: items.some((i) => i.key === 'contract_due') };
};
const sourceSummary = async (p: Persona) => (await callApi(p, 'GET', 'due-board/summary')).body.data.sources as Record<string, { within30: number }>;

test('E. 到期提醒：總務看三來源與首頁三格、批次標處理、不需處理要原因；店長只能留備註；續約後重新出現；清冊沒有金額', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, '桌機 project 跑完整劇本');
  test.setTimeout(420_000);
  const before = await homeDue(E.ga);
  expect(before.hasOld, '有到期提醒權限者，首頁舊的 contract_due 已被取代').toBe(false);

  // 準備：20 天後到期的合約、25 天保固、20 天與 60 天年限、已退役設備、只有年限沒有取得日的設備
  const vendor = await seedDueVendor('j-c20', { contract_end_date: dayOffset(20) });
  const tray = await seedDuePart('TRAY', 'j-tray');
  const moni = await seedDuePart('MONI', 'j-moni');
  const back3y = (d: string) => `${Number(d.slice(0, 4)) - 3}${d.slice(4)}`;
  const warr = await seedDueEquipment('ZT01', tray.id, 'j-warr25', { has_warranty: true, warranty_end_date: dayOffset(25) });
  const life20 = await seedDueEquipment('ZT01', moni.id, 'j-life20', { purchased_at: back3y(dayOffset(20)) });
  const life60 = await seedDueEquipment('ZT01', moni.id, 'j-life60', { purchased_at: back3y(dayOffset(60)) });
  await seedDueEquipment('ZT01', tray.id, 'j-retired', { status: 'RETIRED', has_warranty: true, warranty_end_date: dayOffset(12) });
  await seedDueEquipment('ZT01', tray.id, 'j-nodate', { useful_life_years: 3 });

  // 1. 總務看板（API）：三個來源各有對應項目、已退役不在、未設年限標明缺哪欄
  const b = await board(E.ga, 'status=all');
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  const rows = b.body.data as DueRow[];
  const by = (src: string) => rows.filter((x) => x.source === src).map((x) => x.title.replace(GAP1E_MARK, ''));
  expect(by('VENDOR_CONTRACT')).toContain('V-j-c20');
  expect(by('EQUIPMENT_WARRANTY')).toContain('j-warr25');
  expect(by('EQUIPMENT_WARRANTY')).not.toContain('j-retired');
  expect(by('EQUIPMENT_LIFE')).toEqual(expect.arrayContaining(['j-life20', 'j-life60']));
  const unset = (await callApi(E.ga, 'GET', 'due-board/unset?pageSize=100')).body.data as any[];
  expect(unset.find((x) => x.name === GAP1E_MARK + 'j-nodate')?.reason).toBe('NO_PURCHASED_AT');
  expect(unset.some((x) => x.name === GAP1E_MARK + 'j-retired')).toBe(false);

  // 2. 首頁三格：與看板摘要的「30 天內」一致，新增資料帶來的差額正確
  const afterSeed = await homeDue(E.ga);
  const sum0 = await sourceSummary(E.ga);
  expect(afterSeed.contract).toBe(sum0.VENDOR_CONTRACT.within30);
  expect(afterSeed.warranty).toBe(sum0.EQUIPMENT_WARRANTY.within30);
  expect(afterSeed.life).toBe(sum0.EQUIPMENT_LIFE.within30);
  expect(afterSeed.contract! - before.contract!).toBe(1);
  expect(afterSeed.warranty! - before.warranty!).toBe(1); // 已退役那台不算
  expect(afterSeed.life! - before.life!).toBe(1); // life20 在 30 天內，life60 不在

  // 3. 總務（桌機）畫面：批次標處理中 → 已完成；不需處理沒原因被擋、填原因成功
  const ga = await openAs(browser, E.ga.state, 'desktop');
  try {
    await openBoard(ga.page);
    for (const s of ['VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE']) await expect(shell(ga.page).getByTestId(`due-src-${s}`)).toBeVisible();
    await expect(entry(ga.page, 'V-j-c20')).toBeVisible();
    await expect(entry(ga.page, 'j-life60')).toBeVisible();
    await expect(entry(ga.page, 'j-retired')).toHaveCount(0);
    await shell(ga.page).getByTestId('due-src-EQUIPMENT_LIFE').click();
    await shell(ga.page).getByTestId('due-unset-link').click();
    const unsetRow = shell(ga.page).getByTestId('due-unset-row').filter({ hasText: GAP1E_MARK + 'j-nodate' });
    await expect(unsetRow).toContainText('沒有取得日');
    await shell(ga.page).getByTestId('due-unset-link').click();
    await shell(ga.page).getByTestId('due-src-EQUIPMENT_WARRANTY').click();
    await entry(ga.page, 'j-warr25').getByRole('checkbox').check();
    await shell(ga.page).getByTestId('due-batch-progress').click();
    await ga.page.getByTestId('due-status-ok').click();
    await expect(ga.page.getByTestId('due-status-result')).toContainText('已更新 1 筆');
    await ga.page.getByTestId('due-status-close').click();
    await expect(entry(ga.page, 'j-warr25')).toContainText('處理中');
    await entry(ga.page, 'j-warr25').getByRole('checkbox').check();
    await shell(ga.page).getByTestId('due-batch-done').click();
    await ga.page.getByTestId('due-status-ok').click();
    await expect(ga.page.getByTestId('due-status-result')).toContainText('已更新 1 筆');
    await ga.page.getByTestId('due-status-close').click();
    await expect(entry(ga.page, 'j-warr25')).toHaveCount(0); // 已完成者從看板消失
    // 不需處理：年限那台 life20
    await shell(ga.page).getByTestId('due-src-EQUIPMENT_LIFE').click();
    await entry(ga.page, 'j-life20').getByRole('checkbox').check();
    await shell(ga.page).getByTestId('due-batch-notneeded').click();
    await ga.page.getByTestId('due-status-ok').click();
    await expect(ga.page.getByTestId('due-status-error')).toContainText('必須填寫原因');
    await ga.page.getByTestId('due-status-reason').fill('設備已汰換');
    await ga.page.getByTestId('due-status-ok').click();
    await expect(ga.page.getByTestId('due-status-result')).toContainText('已更新 1 筆');
    await ga.page.getByTestId('due-status-close').click();
    await expect(entry(ga.page, 'j-life20')).toHaveCount(0);
    expect(realErrors(ga.errors), '總務端 console／頁面錯誤').toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  // 標完成與不需處理後，首頁數字回到起點
  const afterMark = await homeDue(E.ga);
  expect(afterMark.warranty).toBe(before.warranty);
  expect(afterMark.life).toBe(before.life);

  // 4. 店長（手機）：只看自己門市的保固與年限、沒有合約來源與批次工具；留備註成功、標完成被擋
  const sm = await openAs(browser, E.store.state, 'phone');
  try {
    await openBoard(sm.page);
    await expect(shell(sm.page).getByTestId('due-src-VENDOR_CONTRACT')).toHaveCount(0);
    await expect(entry(sm.page, 'V-j-c20')).toHaveCount(0);
    await expect(entry(sm.page, 'j-life60')).toBeVisible();
    await expect(shell(sm.page).getByTestId('due-select')).toHaveCount(0);
    await expect(sm.page.locator('[data-testid="due-export"]:visible')).toHaveCount(0);
    await entry(sm.page, 'j-life60').getByRole('button', { name: /^備註/ }).click();
    const dlg = sm.page.getByRole('dialog');
    await dlg.getByTestId('due-note-input').fill('店長：已確認設備還在使用');
    await dlg.getByTestId('due-note-save').click();
    await expect(dlg.getByTestId('due-note-list')).toContainText('已確認設備還在使用');
    await dlg.getByTestId('due-note-close').click();
    expect(await noPageOverflow(sm.page), '手機到期提醒不該橫向捲動').toBe(true);
    expect(realErrors(sm.errors), '店長端 console／頁面錯誤').toEqual([]);
  } finally {
    await sm.ctx.close();
  }
  const forbidden = await callApi(E.store, 'POST', 'due-board/status', { status: 'DONE', items: [{ source: 'EQUIPMENT_LIFE', ref_id: life60.id, due_date: dayOffset(60) }] });
  expect(forbidden.status).toBe(403);
  expect(forbidden.body.code).toBe('DUE_MANAGE_REQUIRED');
  expect(((await board(E.ga, 'status=all')).body.data as DueRow[]).find((x) => x.ref_id === life60.id)?.note_count).toBe(1);
  const supMark = await callApi(E.sup, 'POST', 'due-board/status', { status: 'DONE', items: [{ source: 'EQUIPMENT_WARRANTY', ref_id: warr.id, due_date: warr.warranty_end_date }] });
  expect(supMark.status, '督導唯讀不能標').toBe(403);
  expect((await board(E.sup, 'status=all')).status).toBe(200);

  // 5. 合約標已完成 → 首頁合約格下降 → 續約（改到期日）→ 看板重新出現、首頁合約格回升
  const cOld = vendor.contract_end_date as string;
  const c0 = (await homeDue(E.ga)).contract!;
  const mark = await callApi(E.ga, 'POST', 'due-board/status', { status: 'DONE', items: [{ source: 'VENDOR_CONTRACT', ref_id: vendor.id, due_date: cOld }] });
  expect(mark.body.data.updated).toBe(1);
  expect(((await board(E.ga, 'source=VENDOR_CONTRACT')).body.data as DueRow[]).some((x) => x.ref_id === vendor.id)).toBe(false);
  expect((await homeDue(E.ga)).contract).toBe(c0 - 1);
  const cNew = dayOffset(28);
  await db().from('ga_vendors').update({ contract_end_date: cNew }).eq('id', vendor.id);
  const reborn = ((await board(E.ga, 'source=VENDOR_CONTRACT')).body.data as DueRow[]).find((x) => x.ref_id === vendor.id);
  expect(reborn).toMatchObject({ due_date: cNew, handled_status: 'PENDING' });
  expect((await homeDue(E.ga)).contract).toBe(c0);

  // 6. 清冊 Excel：欄位固定、沒有金額欄、有「未設年限」工作表；店長不能匯出
  const res = await E.ga.api.fetch(`${N}/due-board/roster?format=xlsx&status=all`);
  expect(res.status()).toBe(200);
  const wb = XLSX.read(await res.body(), { type: 'buffer' });
  expect(wb.SheetNames).toEqual(['到期清冊', '未設年限']);
  const main = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['到期清冊'], { header: 1 });
  expect(main[0]).toEqual(['財編', '品號', '名稱', '品類', '使用單位', '保管人', '位置', '取得日', '耐用年數', '年限到期日', '剩餘天數', '狀態', '處理狀態']);
  expect(JSON.stringify(main)).not.toMatch(/purchase_amount|acquisition_amount|price|金額/);
  const un = XLSX.utils.sheet_to_json<any[]>(wb.Sheets['未設年限'], { header: 1 });
  expect(un.some((r) => String(r[0]) === GAP1E_MARK + 'j-nodate' && r[6] === '沒有取得日')).toBe(true);
  expect((await callApi(E.store, 'GET', 'due-board/roster')).status).toBe(403);
});

// ================================================================== F. 工單維修金額轉請款
const fnF = (who: string, name: string, args: Record<string, unknown>) => callFn((F[who] as any).client, name, args);
const feeArgs = (vendor: any, over: Record<string, unknown> = {}) => ({ kind: 'ACTUAL', vendor_id: vendor.id, item_name: '更換零件', amount_untaxed: 1000, tax_amount: 50, ...over });
const addFee = (wo: any, vendor: any, over: Record<string, unknown> = {}) => fnF('ga', 'ga_ws_wo_fee_save', { p_wo: wo.id, p_payload: feeArgs(vendor, over) });
const woLight = async (title: string) => okData(await fnF('ga', 'ga_ws_wo_list', { p_filters: { q: title }, p_page: 1, p_page_size: 5 })).rows[0];
const prAction = async (who: string, prId: string, action: string, payload: Record<string, unknown> = {}) => {
  const cur = okData(await fnF(who, 'ga_ws_pay_request_get', { p_id: prId }));
  return fnF(who, 'ga_ws_pay_request_action', { p_id: prId, p_action: action, p_payload: payload, p_key: key(), p_expected_updated_at: cur.updated_at });
};
const F_TITLE = gap1fName('J-冷藏櫃停擺');
const FS: { vendor?: any; reqId?: string; wo1?: any; wo2?: any; prId?: string } = {};

test('F-1. 店長（手機）送緊急需求單必填原因；總務受理、調急迫、填預計完工日、報價與實際金額（超報價寫原因）', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, '桌機 project 跑完整劇本');
  test.setTimeout(420_000);
  FS.vendor = await seedGap1fVendor('J');
  const u = await openAs(browser, F.store.state, 'phone');
  try {
    await openGaCenter(u.page);
    await gaNav(u.page, '新增需求');
    await u.page.getByTestId('type-repair').check();
    if (!(await u.page.getByTestId('f-store').inputValue())) await u.page.getByTestId('f-store').selectOption({ index: 1 });
    await u.page.getByTestId('f-kind').selectOption('UNKNOWN');
    await u.page.getByTestId('f-title').fill(F_TITLE);
    await u.page.getByTestId('f-description').fill('冷藏櫃壓縮機不動，裡面的貨快壞了');
    await u.page.getByTestId('f-priority').selectOption('urgent');
    await u.page.getByTestId('create-submit').click();
    await expect(u.page.getByText('選「緊急」必須寫一句原因').first()).toBeVisible();
    expect((await db().from('ga_service_requests').select('id').eq('title', F_TITLE)).data).toHaveLength(0);
    await u.page.getByTestId('f-urgent-reason').fill('冷藏櫃停擺，藥品要冷藏');
    await u.page.getByTestId('create-submit').click();
    await expect.poll(async () => ((await db().from('ga_service_requests').select('id').eq('title', F_TITLE)).data || []).length, { timeout: 20_000 }).toBe(1);
    FS.reqId = (await db().from('ga_service_requests').select('id').eq('title', F_TITLE).single()).data.id;
    expect(realErrors(u.errors)).toEqual([]);
  } finally {
    await u.ctx.close();
  }
  // 總務受理（需求單工作台流程由 G14～G18 劇本驗證）→ 工單
  const q = (await db().from('ga_service_requests').select('updated_at').eq('id', FS.reqId!).single()).data;
  const acc = okData(await fnF('ga', 'ga_ws_req_accept', { p_id: FS.reqId, p_expected_updated_at: q.updated_at, p_route: 'REPAIR_DISPATCH', p_role: 'GENERAL_AFFAIRS', p_assignee_user: null, p_assignee_name: null, p_internal_note: null }));
  FS.wo1 = (await db().from('maintenance_requests').select('*').eq('id', acc.maintenance_request_id).single()).data;
  expect(FS.wo1).toMatchObject({ priority: 'urgent', urgent_reason: '冷藏櫃停擺，藥品要冷藏' });

  const g = await openAs(browser, F.ga.state, 'desktop');
  try {
    await openCenter(g.page);
    await vis(g.page, 'wob-search').fill(F_TITLE);
    await expect(vis(g.page, 'wob-card')).toHaveCount(1);
    await expect(vis(g.page, 'wob-pin')).toHaveText('緊急');
    await vis(g.page, 'wob-open').first().click();
    await expect(vis(g.page, 'wo-detail')).toBeVisible();
    await vis(g.page, 'wos-priority').selectOption('high');
    await vis(g.page, 'wos-date').fill(isoDay(7));
    await vis(g.page, 'wos-save').click();
    await expect(vis(g.page, 'wos-saved')).toBeVisible();
    expect((await db().from('maintenance_requests').select('priority,expected_done_date').eq('id', FS.wo1.id).single()).data).toEqual({ priority: 'high', expected_done_date: isoDay(7) });
    await vis(g.page, 'woc-tab-quote').click();
    await vis(g.page, 'woc-add').click();
    const addFeeUi = async (item: string, amount: string, over?: string) => {
      await vis(g.page, 'woc-vendor-search').fill(FS.vendor.name);
      await expect(g.page.locator(`[data-testid="woc-vendor"] option[value="${FS.vendor.id}"]`)).toHaveCount(1, { timeout: 15_000 });
      await vis(g.page, 'woc-vendor').selectOption(FS.vendor.id);
      await vis(g.page, 'woc-item').fill(item);
      await vis(g.page, 'woc-amount').fill(amount);
      await vis(g.page, 'woc-mode').selectOption('INCLUDED');
      if (over !== undefined) {
        await expect(vis(g.page, 'woc-over-hint')).toBeVisible();
        await vis(g.page, 'woc-save').click();
        await expect(vis(g.page, 'woc-form-error')).toContainText('超過報價');
        await vis(g.page, 'woc-over-field').fill(over);
      }
      await vis(g.page, 'woc-save').click();
      await expect(g.page.locator('dialog[open]')).toHaveCount(0);
    };
    await addFeeUi('報價：更換壓縮機', '1000');
    await vis(g.page, 'woc-tab-actual').click();
    await vis(g.page, 'woc-add').click();
    await addFeeUi('壓縮機與工資', '1200', '多換了一個啟動器');
    await expect(vis(g.page, 'woc-over-reason')).toContainText('多換了一個啟動器');
    expect(realErrors(g.errors)).toEqual([]);
  } finally {
    await g.ctx.close();
  }
  expect((await db().from('ga_work_order_cost_heads').select('quote_total,actual_total,over_quote_reason').eq('wo_id', FS.wo1.id).single()).data).toMatchObject({ quote_total: 1000, actual_total: 1200, over_quote_reason: '多換了一個啟動器' });
  // 總務送請門市確認 → 店長確認完成（狀態 COMPLETED）
  const r0 = (await db().from('ga_service_requests').select('updated_at').eq('id', FS.reqId!).single()).data;
  const up = await fnF('ga', 'ga_ws_req_transition', { p_id: FS.reqId, p_action: 'update_progress', p_expected_updated_at: r0.updated_at, p_payload: {} });
  expect(up.ok, JSON.stringify(up)).toBe(true);
  const r1 = (await db().from('ga_service_requests').select('updated_at').eq('id', FS.reqId!).single()).data;
  const rc = await fnF('ga', 'ga_ws_req_transition', { p_id: FS.reqId, p_action: 'request_store_confirmation', p_expected_updated_at: r1.updated_at, p_payload: {} });
  expect(rc.ok, JSON.stringify(rc)).toBe(true);
  const cf = await fnF('store', 'ga_ws_req_store_action', { p_id: FS.reqId, p_action: 'confirm_complete', p_note: null, p_expected_updated_at: null });
  expect(cf.ok, JSON.stringify(cf)).toBe(true);
  expect((await db().from('maintenance_requests').select('status,completion_method').eq('id', FS.wo1.id).single()).data).toMatchObject({ status: 'COMPLETED', completion_method: 'STORE_CONFIRMED' });
});

test('F-2. 請款承辦選 2 張同廠商同買受人的工單轉成 1 張請款單，六狀態走到已付款；已請款不能再請、作廢才釋放；保固內收費要勾仍收費', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, '桌機 project 跑完整劇本');
  test.setTimeout(480_000);
  // 第二張工單（同門市、同廠商，已完成）：總務填實際金額 800
  FS.wo2 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: F.store.id, suffix: 'J-2', status: 'COMPLETED' });
  okData(await addFee(FS.wo2, FS.vendor, { amount_untaxed: 800, tax_amount: 40, item_name: '第二張工單工資' }));
  expect((await woLight(F_TITLE)).pay_light).toBe('NONE');

  const a = await openAs(browser, F.acct.state, 'desktop');
  try {
    await openGaCenter(a.page);
    await gaNav(a.page, '請款單');
    await vis(a.page, 'new-pr-wo').click();
    await expect(vis(a.page, 'wp-pick')).toBeVisible();
    await vis(a.page, 'wp-search').fill(gap1fName('J'));
    await vis(a.page, 'wp-search-btn').click();
    await expect(vis(a.page, 'wp-fee')).toHaveCount(2);
    await vis(a.page, 'wp-check').nth(0).check();
    await vis(a.page, 'wp-check').nth(1).check();
    await vis(a.page, 'wp-preview').click();
    await expect(vis(a.page, 'wp-group')).toHaveCount(1); // 同廠商＋同買受人：合併成一組
    await expect(vis(a.page, 'wp-will-create')).toContainText('1 張');
    await vis(a.page, 'wp-create').click();
    await expect(vis(a.page, 'wp-status')).toHaveText('草稿', { timeout: 30_000 });
    await expect(vis(a.page, 'wp-wo-line')).toHaveCount(2);
    await expect(vis(a.page, 'wp-total')).toContainText('2,040'); // 1,200 + 840
    const pr = (await db().from('ga_payment_requests').select('id,source,status').eq('vendor_id', FS.vendor.id).single()).data;
    expect(pr).toMatchObject({ source: 'WORK_ORDER', status: 'DRAFT' });
    FS.prId = pr.id;
    const clickAct = async (act: string, status: string) => {
      await vis(a.page, `wp-act-${act}`).click();
      await vis(a.page, 'wp-act-confirm').click();
      await expect(vis(a.page, 'wp-status')).toHaveText(status, { timeout: 20_000 });
    };
    await clickAct('submit', '待送簽');
    expect((await woLight(F_TITLE)).pay_light).toBe('IN_REQUEST');
    await clickAct('send_finance', '已送財會');
    await clickAct('mark_paid', '已付款');
    expect(realErrors(a.errors)).toEqual([]);
  } finally {
    await a.ctx.close();
  }
  expect((await woLight(F_TITLE)).pay_light).toBe('PAID');
  expect((await db().from('ga_payment_requests').select('status,amount_total').eq('id', FS.prId!).single()).data).toMatchObject({ status: 'PAID', amount_total: 2040 });

  // 已請款的費用不能再請；費用鎖定
  const fee1 = ((await db().from('ga_work_order_fees').select('id').eq('wo_id', FS.wo1.id).eq('kind', 'ACTUAL')).data || [])[0].id as string;
  expectErr(await fnF('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: FS.vendor.id, lines: [{ fee_id: fee1 }] }] }, p_key: key() }), 409, 'FEE_CLAIMED');
  expectErr(await fnF('ga', 'ga_ws_wo_fee_save', { p_wo: FS.wo1.id, p_payload: { id: fee1, vendor_id: FS.vendor.id, item_name: 'x', amount_untaxed: 1, tax_amount: 0 } }), 409, 'FEE_LOCKED');

  // 另一張工單：建請款單 → 送簽 → 作廢 → 費用釋放可重新請款（退回補件期間仍占用）
  const wo3 = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: F.store.id, suffix: 'J-3', status: 'COMPLETED' });
  const fee3 = (await addFee(wo3, FS.vendor, { amount_untaxed: 500, tax_amount: 25, item_name: '第三張工單' })).fee_id as string;
  const d3 = okData(await fnF('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: FS.vendor.id, lines: [{ fee_id: fee3 }] }] }, p_key: key() }));
  const pr3 = d3.requests[0];
  okData(await prAction('acct', pr3.id, 'submit'));
  okData(await prAction('acct', pr3.id, 'return', { reason: '金額要再確認' }));
  expectErr(await fnF('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: FS.vendor.id, lines: [{ fee_id: fee3 }] }] }, p_key: key() }), 409, 'FEE_CLAIMED'); // 退回補件仍占用
  expect(okData(await prAction('acct', pr3.id, 'void', { reason: '建錯了' })).status).toBe('VOID');
  expect((await woLight(wo3.title)).pay_light).toBe('NONE');
  expect(okData(await fnF('acct', 'ga_ws_wo_payment_create', { p_payload: { groups: [{ vendor_id: FS.vendor.id, lines: [{ fee_id: fee3 }] }] }, p_key: key() })).count).toBe(1);

  // 保固：保固內預設 0，填非 0 沒勾仍收費被擋；勾了寫原因才能填；沒設備的舊式回報顯示「無法判斷」
  const eqIn = await seedGap1fEquipment('ZT01', 'J-in', '2027-12-31');
  const wWarr = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: F.store.id, suffix: 'J-warr', equipmentId: eqIn.id, status: 'COMPLETED' });
  expectErr(await addFee(wWarr, FS.vendor), 409, 'WARRANTY_FREE');
  expectErr(await fnF('ga', 'ga_ws_wo_cost_set', { p_wo: wWarr.id, p_payload: { warranty_charge: true } }), 400, 'WARRANTY_REASON_REQUIRED');
  okData(await fnF('ga', 'ga_ws_wo_cost_set', { p_wo: wWarr.id, p_payload: { warranty_charge: true, warranty_charge_reason: '人為破壞不在保固範圍' } }));
  okData(await addFee(wWarr, FS.vendor));
  const legacyView = okData(await fnF('store', 'ga_ws_wo_get', { p_id: FS.wo1.id }));
  expect(legacyView.work_order.warranty_label).toBe('無法判斷');
});

test('F-3. 反向：店長（手機）與督導在列表、詳情、API、資料表都看不到金額與廠商；請款承辦與總務拿得到', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, '桌機 project 跑完整劇本');
  test.setTimeout(300_000);
  for (const who of ['store', 'sup'] as const) {
    const u = await openAs(browser, F[who].state, who === 'store' ? 'phone' : 'desktop');
    try {
      await openCenter(u.page);
      await vis(u.page, 'wob-search').fill(F_TITLE);
      await expect(vis(u.page, 'wob-card')).toHaveCount(1);
      await expect(vis(u.page, 'wob-light')).toHaveCount(0);
      await expect(vis(u.page, 'wob-paylight')).toHaveCount(0);
      await vis(u.page, 'wob-open').first().click();
      await expect(vis(u.page, 'wo-detail')).toBeVisible();
      await expect(vis(u.page, 'woc')).toHaveCount(0);
      await expect(vis(u.page, 'wo-vendor')).toHaveCount(0);
      await expect(vis(u.page, 'wo-expected')).toContainText(isoDay(7)); // 預計完工日門市看得到
      const body = await u.page.locator('body').innerText();
      expect(body).not.toContain(FS.vendor.name);
      expect(body).not.toMatch(/1,200|1,000|2,040/);
      if (who === 'store') expect(await noPageOverflow(u.page)).toBe(true);
      expect(realErrors(u.errors)).toEqual([]);
    } finally {
      await u.ctx.close();
    }
    const r = await F[who].api.get(`${N}/work-orders/${FS.wo1.id}`);
    expect(r.status()).toBe(200);
    const json = await r.json();
    const txt = JSON.stringify(json);
    expect(txt).not.toContain(FS.vendor.name);
    expect('cost' in json.data, '詳情沒有維修費用區塊').toBe(false);
    expect(txt).not.toContain('vendor_id');
    expect(txt).not.toMatch(/quote_total|actual_total|pay_light/);
    expect((await F[who].api.get(`${N}/work-order-costs/${FS.wo1.id}`)).status()).toBe(403);
    expect((await F[who].api.get(`${N}/work-order-costs/claimable`)).status()).toBe(403);
    const list = okData(await fnF(who, 'ga_ws_wo_list', { p_filters: { q: F_TITLE }, p_page: 1, p_page_size: 5 })).rows[0];
    expect(Object.keys(list).some((k) => /quote_total|actual_total|vendor_id|pay_light/.test(k))).toBe(false);
    for (const t of ['ga_work_order_fees', 'ga_work_order_cost_heads', 'ga_payment_request_wo_lines', 'ga_work_order_cost_events']) {
      expect((await (F[who] as any).client.from(t).select('*').limit(1)).error, `${who} 直接查 ${t}`).toBeTruthy();
    }
  }
  const mine = await F.ga.api.get(`${N}/work-orders/${FS.wo1.id}`);
  expect((await mine.json()).data.cost, '總務拿得到金額').toBeTruthy();
  expect((await F.acct.api.get(`${N}/work-order-costs/claimable`)).status()).toBe(200);
});

// ================================================================== G. 直送門市確認收貨
const fnG = (who: Gap1gKey, name: string, args: Record<string, unknown> = {}) => callFn(G[who].client, name, args);
const confsG = async (poId: string) => ((await db().from('ga_po_delivery_confirmations').select('*').eq('po_id', poId).order('created_at').order('id')).data || []) as any[];
async function openG(browser: Browser, who: Gap1gKey, kind: 'desktop' | 'phone') {
  const api = await apiForUser(G[who] as any);
  const state = await api.storageState();
  await api.dispose();
  return openAs(browser, state, kind);
}
async function makeDirectPo(vendor: any, part: any, loc: any, tag: string, qtyStore: number) {
  const created = okData(await fnG('ga', 'ga_ws_po_create', {
    p_header: { notes: gap1gName(tag), vendor_id: vendor.id, receiving_location_id: loc.id, dest_type: 'STORE', dest_store_id: st.VW001.id },
    p_items: [
      { part_id: part.id, item_name: part.name, quantity: qtyStore, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'INHERIT' },
      { part_id: part.id, item_name: part.name, quantity: 1, unit_price: 800, fulfil_mode: 'DIRECT_ASSET', dest_type: 'DEPARTMENT', dest_unit_id: deptId },
    ],
    p_create_key: key(),
  }));
  return okData(await fnG('ga', 'ga_ws_po_action', { p_id: created.id, p_action: 'place_order', p_expected_updated_at: created.updated_at, p_note: null }));
}
const GS: { po?: any; vendor?: any; part?: any; loc?: any; rc3?: any } = {};

test('G-1. 總務開直送門市採購單（單頭門市、一列覆蓋為部門）、分三次到貨建待門市確認卡；待確認卡轉移被擋', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, '桌機 project 跑完整劇本');
  test.setTimeout(300_000);
  GS.vendor = await seedGap1gVendor('J');
  GS.part = await seedGap1gPart('J1');
  GS.loc = await seedGap1gLocation('LJ');
  GS.po = await makeDirectPo(GS.vendor, GS.part, GS.loc, 'J-PO', 3);
  const itemStore = GS.po.items.find((i: any) => i.line_no === 1);
  const itemDept = GS.po.items.find((i: any) => i.line_no === 2);
  const recv = (lines: unknown[]) => fnG('ga', 'ga_ws_po_receive', { p_po_id: GS.po.id, p_header: {}, p_lines: lines, p_key: key() });
  okData(await recv([{ po_item_id: itemStore.id, delivered_qty: 1 }, { po_item_id: itemDept.id, delivered_qty: 1 }])); // 第一次：門市 1 ＋ 部門 1
  okData(await recv([{ po_item_id: itemStore.id, delivered_qty: 1 }])); // 第二次
  GS.rc3 = okData(await recv([{ po_item_id: itemStore.id, delivered_qty: 1 }])); // 第三次
  const confs = await confsG(GS.po.id);
  expect(confs).toHaveLength(4);
  expect(confs.filter((c) => c.dest_type === 'STORE')).toHaveLength(3);
  expect(confs.filter((c) => c.dest_type === 'DEPARTMENT')).toHaveLength(1);
  expect(confs.every((c) => c.status === 'PENDING')).toBe(true);
  const cards = ((await db().from('ga_equipment').select('id,status,confirm_id,store_id').eq('source_purchase_order_id', GS.po.id)).data || []) as any[];
  expect(cards).toHaveLength(4);
  expect(cards.every((c) => c.status === 'IN_STOCK' && c.confirm_id)).toBe(true); // 暫掛庫存中
  // 待確認卡只能列印貼標籤：轉移被擋
  const target = cards.find((c) => c.store_id === st.VW001.id)!;
  const tr = await fnG('ga', 'ga_ws_transfer_create', { p_type: 'EQUIPMENT', p_asset_id: target.id, p_to_store_id: st.VW002.id, p_reason: '測試', p_note: null, p_to_kind: 'STORE', p_to_department_id: null, p_to_custodian_id: null, p_to_location_id: null });
  expectErr(tr, 409, 'CARD_PENDING_CONFIRM');
  expect(tr.error).toContain('確認收貨');
  // 督導不是店長：確認被擋
  const supTry = okData(await fnG('sup', 'ga_ws_po_confirm', { p_ids: [confs[0].id], p_note: null }));
  expect(supTry.confirmed).toBe(0);
});

test('G-2. 店長（手機）待收貨清單：批次確認一筆、另一筆回報異常（倒數暫停）；總務放行；部門主管確認部門那筆', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, '桌機 project 跑完整劇本');
  test.setTimeout(420_000);
  const all = await confsG(GS.po.id);
  const stores3 = all.filter((c) => c.dest_type === 'STORE');
  const dept = all.find((c) => c.dest_type === 'DEPARTMENT')!;
  const [cA, cB] = stores3;
  const sm = await openG(browser, 'store_a', 'phone');
  try {
    await openGaCenter(sm.page);
    await expect(sm.page.getByTestId('home-item-store_receive')).toBeVisible();
    await expect(sm.page.getByTestId('home-count-store_receive')).toHaveText('3');
    await sm.page.getByTestId('home-item-store_receive').getByRole('button').first().click();
    await expect(sm.page.getByTestId('pr-row').locator('visible=true')).toHaveCount(3);
    expect(await noPageOverflow(sm.page), '手機待收貨清單不該橫向捲動').toBe(true);
    const pageText = await sm.page.locator('body').innerText();
    expect(pageText).not.toContain(GS.vendor.name);
    expect(pageText).not.toMatch(/NT\$|單價|含稅|未稅/);
    // 一筆批次確認
    await sm.page.getByTestId('pr-check-' + cA.id).check();
    await sm.page.getByTestId('pr-note').fill('標籤已貼好');
    await sm.page.getByTestId('pr-confirm').click();
    await expect(sm.page.getByTestId('pr-notice')).toContainText('已確認收貨 1 筆');
    await expect.poll(async () => ((await confsG(GS.po.id)).find((c) => c.id === cA.id) as any).status).toBe('CONFIRMED');
    const cardsA = ((await db().from('ga_equipment').select('status,store_id').eq('confirm_id', cA.id)).data || []) as any[];
    expect(cardsA.length).toBeGreaterThan(0);
    for (const c of cardsA) expect(c).toMatchObject({ status: 'ACTIVE', store_id: st.VW001.id });
    // 另一筆回報異常：說明必填，倒數暫停
    await sm.page.getByTestId('pr-report-' + cB.id).click();
    await sm.page.getByTestId('pr-report-submit').click();
    await expect(sm.page.getByTestId('pr-report-error')).toContainText('請寫下');
    await sm.page.getByTestId('pr-report-text-input').fill('外箱破損，少 1 台');
    await sm.page.getByTestId('pr-report-submit').click();
    await expect(sm.page.getByTestId('pr-notice')).toContainText('已回報異常');
    await expect.poll(async () => ((await confsG(GS.po.id)).find((c) => c.id === cB.id) as any).status).toBe('REPORTED');
    const reported = okData(await fnG('store_a', 'ga_ws_po_confirm_list', { p_filters: { status: 'OPEN' } })).rows.find((r: any) => r.id === cB.id);
    expect(reported.remaining_days, '回報異常後倒數暫停').toBeNull();
    expect(realErrors(sm.errors), '店長端 console／頁面錯誤').toEqual([]);
  } finally {
    await sm.ctx.close();
  }
  // 總務放行（桌機）
  const ga = await openG(browser, 'ga', 'desktop');
  try {
    await openGaCenter(ga.page);
    await gaNav(ga.page, '待門市確認');
    await expect(ga.page.getByTestId('pdc-reported')).toHaveText('1');
    await ga.page.getByTestId('pdc-release-' + cB.id).click();
    await ga.page.getByTestId('pdc-rel-note').fill('已與廠商補寄');
    await ga.page.getByTestId('pdc-rel-submit').click();
    await expect(ga.page.getByTestId('pdc-notice')).toContainText('已放行');
    await expect.poll(async () => ((await confsG(GS.po.id)).find((c) => c.id === cB.id) as any).status).toBe('PENDING');
    expect(realErrors(ga.errors), '總務端 console／頁面錯誤').toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  // 放行後店長確認
  expect(okData(await fnG('store_a', 'ga_ws_po_confirm', { p_ids: [cB.id], p_note: null })).confirmed).toBe(1);
  // 部門那筆：部門主管確認；店長不是部門確認人
  const wrong = okData(await fnG('store_a', 'ga_ws_po_confirm', { p_ids: [dept.id], p_note: null }));
  expect(wrong.confirmed).toBe(0);
  const dm = await openG(browser, 'dept_mgr', 'desktop');
  try {
    await openGaCenter(dm.page);
    await gaNav(dm.page, '待收貨');
    await dm.page.getByTestId('pr-check-' + dept.id).check();
    await dm.page.getByTestId('pr-confirm').click();
    await expect(dm.page.getByTestId('pr-notice')).toContainText('已確認收貨 1 筆');
    await expect.poll(async () => ((await confsG(GS.po.id)).find((c) => c.id === dept.id) as any).status).toBe('CONFIRMED');
    expect(realErrors(dm.errors), '部門主管端 console／頁面錯誤').toEqual([]);
  } finally {
    await dm.ctx.close();
  }
});

test('G-3. 請款畫面提醒門市尚未確認（不擋送簽）；超過 5 個工作天由總務代確認（原因必填、門市端顯示）；全部確認完成', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, '桌機 project 跑完整劇本');
  test.setTimeout(420_000);
  const all = await confsG(GS.po.id);
  const pending = all.find((c) => c.status === 'PENDING')!; // 第三批，店長一直沒確認
  expect(pending).toBeTruthy();
  // 請款單：只請第三次到貨（門市尚未確認）
  const dims = { usage_unit_type: 'STORE', usage_unit_id: st.VW001.id, expense_category_id: await categoryId('EQUIPMENT') };
  const pr = okData(await fnG('ga', 'ga_ws_pay_request_create', { p_payload: { vendor_id: GS.vendor.id, notes: gap1gName('J-PR'), lines: [{ receipt_id: GS.rc3.id, ...dims }] }, p_key: key() }));
  gPrIds.push(pr.id);
  const ga = await openG(browser, 'ga', 'desktop');
  try {
    await openGaCenter(ga.page);
    await gaNav(ga.page, '請款單');
    await ga.page.getByTestId('pr-search').locator('visible=true').fill(pr.pr_no);
    const card = ga.page.locator('[data-testid="pr-card"]:visible', { hasText: pr.pr_no });
    await expect(card).toHaveCount(1);
    await card.getByTestId('open-pr').click();
    await expect(ga.page.getByTestId('pe-unconfirmed').locator('visible=true')).toContainText(GS.po.po_no);
    // 只提醒、不擋：可以送簽
    const cur = okData(await fnG('ga', 'ga_ws_pay_request_get', { p_id: pr.id }));
    const submitted = okData(await fnG('ga', 'ga_ws_pay_request_action', { p_id: pr.id, p_action: 'submit', p_payload: {}, p_key: key(), p_expected_updated_at: cur.updated_at }));
    expect(submitted.status).toBe('PENDING_SIGN');
    expect(realErrors(ga.errors)).toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  // 未超過期限：代確認被擋
  const early = okData(await fnG('ga', 'ga_ws_po_confirm_proxy', { p_ids: [pending.id], p_reason: '想提早' }));
  expect(early.results[0]).toMatchObject({ ok: false, code: 'NOT_DUE' });
  // 超過第 5 個工作天：總務代確認（原因必填）
  await backdateConfirmation(pending.id, taipeiDate(-12), taipeiDate(-1));
  const g = await openG(browser, 'ga', 'desktop');
  try {
    await openGaCenter(g.page);
    await gaNav(g.page, '待門市確認');
    await g.page.getByTestId('pdc-check-' + pending.id).check();
    await g.page.getByTestId('pdc-proxy').click();
    await g.page.getByTestId('pdc-proxy-submit').click();
    await expect(g.page.getByTestId('pdc-proxy-error')).toContainText('必須填寫原因');
    await g.page.getByTestId('pdc-proxy-reason').fill('已電話向店長確認貨已到');
    await g.page.getByTestId('pdc-proxy-submit').click();
    await expect(g.page.getByTestId('pdc-notice')).toContainText('已代確認 1 筆');
    await expect.poll(async () => ((await confsG(GS.po.id)).find((c) => c.id === pending.id) as any).status).toBe('PROXY_CONFIRMED');
    expect(realErrors(g.errors)).toEqual([]);
  } finally {
    await g.ctx.close();
  }
  // 店長端（手機）已完成分頁顯示「總務代確認」
  const sm = await openG(browser, 'store_a', 'phone');
  try {
    await openGaCenter(sm.page);
    await gaNav(sm.page, '待收貨');
    await sm.page.getByTestId('pr-tab-done').click();
    await expect(sm.page.getByTestId('pr-proxy').first()).toContainText('已電話向店長確認貨已到');
    expect(await noPageOverflow(sm.page)).toBe(true);
  } finally {
    await sm.ctx.close();
  }
  // 全部確認完成、設備卡轉使用中、請款提醒消失
  const final = await confsG(GS.po.id);
  expect(final.every((c) => ['CONFIRMED', 'PROXY_CONFIRMED'].includes(c.status))).toBe(true);
  const cards = ((await db().from('ga_equipment').select('status').eq('source_purchase_order_id', GS.po.id)).data || []) as any[];
  expect(cards).toHaveLength(4);
  expect(cards.every((c) => c.status === 'ACTIVE')).toBe(true);
  expect(okData(await fnG('ga', 'ga_pay_po_unconfirmed', { p_pr: pr.id })).count).toBe(0);
});

// ================================================================== 手機 390：三個功能的版面
test('手機 390：到期提醒、工單與請款建立頁、待收貨與待門市確認都不橫向捲動，店長端沒有金額與廠商', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', '只在手機 project 跑');
  test.setTimeout(480_000);
  // E
  const part = await seedDuePart('TRAY', 'j-m-tray');
  await seedDueEquipment('ZT01', part.id, 'j-m-warr', { has_warranty: true, warranty_end_date: dayOffset(15) });
  const ga = await openAs(browser, E.ga.state, 'phone');
  try {
    await openBoard(ga.page);
    await expect(entry(ga.page, 'j-m-warr')).toBeVisible();
    expect(await noPageOverflow(ga.page)).toBe(true);
    expect(realErrors(ga.errors)).toEqual([]);
  } finally {
    await ga.ctx.close();
  }
  // F
  const vendor = await seedGap1fVendor('JM');
  const wo = await seedGap1fWo({ storeId: st.ZT01.id, reportedBy: F.store.id, suffix: 'J-m390', status: 'COMPLETED' });
  okData(await addFee(wo, vendor, { amount_untaxed: 500, tax_amount: 25 }));
  const g = await openAs(browser, F.ga.state, 'phone');
  try {
    await openCenter(g.page);
    await vis(g.page, 'wob-search').fill(wo.title);
    await vis(g.page, 'wob-open').first().click();
    await expect(vis(g.page, 'woc')).toBeVisible();
    await expect(vis(g.page, 'woc-fee').first()).toContainText('525');
    expect(await noPageOverflow(g.page)).toBe(true);
  } finally {
    await g.ctx.close();
  }
  const a = await openAs(browser, F.acct.state, 'phone');
  try {
    await openGaCenter(a.page);
    await gaNav(a.page, '請款單');
    await vis(a.page, 'new-pr-wo').click();
    await vis(a.page, 'wp-search').fill(wo.title);
    await vis(a.page, 'wp-search-btn').click();
    await expect(vis(a.page, 'wp-fee')).toHaveCount(1);
    await vis(a.page, 'wp-check').first().check();
    await vis(a.page, 'wp-preview').click();
    await expect(vis(a.page, 'wp-group')).toHaveCount(1);
    expect(await noPageOverflow(a.page)).toBe(true);
  } finally {
    await a.ctx.close();
  }
  const s = await openAs(browser, F.store.state, 'phone');
  try {
    await openCenter(s.page);
    await vis(s.page, 'wob-search').fill(wo.title);
    await vis(s.page, 'wob-open').first().click();
    await expect(vis(s.page, 'wo-detail')).toBeVisible();
    await expect(vis(s.page, 'woc')).toHaveCount(0);
    expect(await s.page.locator('body').innerText()).not.toContain(vendor.name);
    expect(await noPageOverflow(s.page)).toBe(true);
  } finally {
    await s.ctx.close();
  }
  // G
  const gv = await seedGap1gVendor('JM');
  const gp = await seedGap1gPart('JM1');
  const gl = await seedGap1gLocation('LJM');
  const po = await makeDirectPo(gv, gp, gl, 'J-PO-M', 1);
  okData(await fnG('ga', 'ga_ws_po_receive', { p_po_id: po.id, p_header: {}, p_lines: po.items.map((i: any) => ({ po_item_id: i.id, delivered_qty: 1 })), p_key: key() }));
  const sm = await openG(browser, 'store_a', 'phone');
  try {
    await openGaCenter(sm.page);
    await gaNav(sm.page, '待收貨');
    await expect(sm.page.getByTestId('pr-row').locator('visible=true')).toHaveCount(1);
    expect(await noPageOverflow(sm.page)).toBe(true);
    const text = await sm.page.locator('body').innerText();
    expect(text).not.toContain(gv.name);
    expect(text).not.toMatch(/NT\$|單價|含稅|未稅/);
    expect(realErrors(sm.errors)).toEqual([]);
  } finally {
    await sm.ctx.close();
  }
  const gaG = await openG(browser, 'ga', 'phone');
  try {
    await openGaCenter(gaG.page);
    await gaNav(gaG.page, '待門市確認');
    await expect(gaG.page.getByTestId('pdc-summary')).toBeVisible();
    expect(await noPageOverflow(gaG.page)).toBe(true);
    expect(realErrors(gaG.errors)).toEqual([]);
  } finally {
    await gaG.ctx.close();
  }
});

void dialog;
void openGaSide;
