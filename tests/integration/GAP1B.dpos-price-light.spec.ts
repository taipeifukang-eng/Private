import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { adminDb, assertGaBaseline, cleanupM7M8, m7Name, seedCategory, seedLocation, seedPart } from '../support/m7m8-fixtures';
import { setupGa45Users, type Ga45Key, type Ga45User } from '../support/m7m8-ga45-fixtures';
import { call, cleanupGaib1, cleanupM7Users, key, mkPo, okData, prAct, receive, seedGaib1Vendor } from '../support/gaib1-fixtures';

// 第一期 B 組（補丁 120）資料庫層整合：搜尋命中 DPOS、歷史價預設 3 筆並標含稅別、請款燈號四態、燈號與「待請款」篩選一致、作廢請款單後燈號回復、
//   沒有請款權限者看不到燈號、設定值「只動沒被改過的 5」。
// 測試資料：廠商名稱帶 QA-GAIB1- 標記、採購單備註帶 [自動測試]M7M8 標記、只用 DEV；結束只清自己的。
test.describe.configure({ mode: 'serial' });
test.setTimeout(420_000);

const root = path.resolve(__dirname, '..', '..');
const KEYS: Ga45Key[] = ['clerk', 'accountant', 'purchaser', 'nobody'];
let users: Record<string, Ga45User> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
let vendor: any;
let part: any;
let loc: any;
const db = () => adminDb();
const clerk = () => users.clerk;
const lightOf = (rows: any[], id: string) => rows.find((r) => r.id === id);
const listAll = async (who: Ga45User, filters: Record<string, unknown> = {}) => {
  const r = await call(who, 'ga_ws_po_list', { p_filters: { vendor_id: vendor.id, ...filters }, p_page: 1, p_page_size: 100 });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as any;
};
/** 用 service role 直接取一批採購單的燈號資料（內部彙總函式，登入者不能直接呼叫）。 */
const lightMap = async (ids: string[]) => {
  const r = await db().rpc('ga_pay_po_light_map', { p_ids: ids, p_tol: 5 });
  expect(r.error, JSON.stringify(r.error)).toBeNull();
  return new Map((r.data as any[]).map((x) => [x.po_id as string, x]));
};

test.beforeAll(async () => {
  await assertGaBaseline();
  const left = await cleanupGaib1();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const s = await setupGa45Users(KEYS);
  users = s.users;
  teardownUsers = s.teardown;
  vendor = await seedGaib1Vendor('P1B');
  const cat = await seedCategory('part', 'P1B');
  loc = await seedLocation(null, 'P1B-W');
  part = await seedPart(cat.id, 'GAP1B-P1', { purchase_unit: '箱', purchase_to_base_rate: 12, dpos_code: `DP-${crypto.randomBytes(4).toString('hex').toUpperCase()}` });
});
test.afterAll(async () => {
  expect(await cleanupGaib1(), '清除測試資料').toEqual([]);
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
  expect(await cleanupM7Users(), '清除測試帳號（殘留）').toEqual([]);
});

test('搜尋：採購列表輸入品號的 DPOS 貨號找得到那張單（不分大小寫、部分比對）', async () => {
  const po = await mkPo(clerk(), vendor, { notes: 'p1b-search', items: [{ part_id: part.id, quantity: 2, unit_price: 100 }], header: { receiving_location_id: loc.id } });
  const other = await mkPo(clerk(), vendor, { notes: 'p1b-search-other' });
  const dpos = part.dpos_code as string;
  for (const q of [dpos, dpos.toLowerCase(), dpos.slice(2, 7)]) {
    const r = await listAll(clerk(), { q });
    const ids = (r.data as any[]).map((x) => x.id);
    expect(ids, `q=${q}`).toContain(po.id);
    expect(ids, `q=${q}`).not.toContain(other.id);
  }
  expect((await listAll(clerk(), { q: 'NO-SUCH-DPOS-ZZZ' })).data).toEqual([]);
  // 採購明細與詳情：品項帶品號與 DPOS 貨號
  const d = okData(await call(clerk(), 'ga_ws_po_get', { p_id: po.id }));
  expect(d.items[0]).toMatchObject({ part_id: part.id, part_code: part.part_code, dpos_code: dpos });
  // 自由品名品項沒有品號與貨號
  const d2 = okData(await call(clerk(), 'ga_ws_po_get', { p_id: other.id }));
  expect(d2.items[0].part_code ?? null).toBeNull();
  expect(d2.items[0].dpos_code ?? null).toBeNull();
});

test('歷史價：預設 3 筆；每筆同時有未稅與含稅單價與含稅別、稅率；可調的上限仍有效', async () => {
  const settings = okData(await call(clerk(), 'ga_ws_po_settings_get', {}));
  expect(settings.price_history_limit).toBe(3);
  const mk = async (price: number, mode?: 'INCL') => {
    const c = okData(await call(clerk(), 'ga_ws_po_create', {
      p_header: { notes: m7Name(`p1b-hist-${price}-${mode ?? 'EXCL'}`), vendor_id: vendor.id, receiving_location_id: loc.id, ...(mode ? { price_mode: mode } : {}) },
      p_items: [{ part_id: part.id, quantity: 1, unit_price: price }], p_create_key: key(),
    }));
    return okData(await call(clerk(), 'ga_ws_po_action', { p_id: c.id, p_action: 'place_order', p_expected_updated_at: c.updated_at, p_note: null }));
  };
  const a = await mk(200); // 未稅 200 → 含稅 210
  await mk(300);
  const incl = await mk(105, 'INCL'); // 含稅 105 → 未稅 100
  const d = await mk(400);
  const h = await call(clerk(), 'ga_ws_po_price_history', { p_part_id: part.id });
  expect(h.ok, JSON.stringify(h)).toBe(true);
  expect(h.limit).toBe(3);
  expect(h.data).toHaveLength(3);
  expect(h.data[0].po_no).toBe(d.po_no); // 新到舊
  for (const row of h.data) {
    for (const k of ['unit_price', 'unit_price_untaxed', 'unit_price_gross', 'price_mode', 'tax_rate']) expect(row, k).toHaveProperty(k);
    const rate = Number(row.tax_rate);
    expect(['EXCL', 'INCL']).toContain(row.price_mode);
    // 含稅 ≈ 未稅 × (1 + 稅率)（含稅計價單的未稅是推算值，容許四捨五入誤差）
    expect(Math.abs(Number(row.unit_price_gross) - Number(row.unit_price_untaxed) * (1 + rate))).toBeLessThan(0.05);
  }
  // 調大上限：看得到含稅計價與未稅計價的兩張
  const more = await call(clerk(), 'ga_ws_po_price_history', { p_part_id: part.id, p_limit: 10 });
  const byPo = new Map((more.data as any[]).map((r) => [r.po_id, r]));
  expect(more.data.length).toBeGreaterThanOrEqual(4);
  const ra = byPo.get(a.id);
  expect(ra).toMatchObject({ price_mode: 'EXCL', unit_price_untaxed: 200 });
  expect(Number(ra.unit_price_gross)).toBeCloseTo(200 * (1 + Number(ra.tax_rate)), 1);
  const ri = byPo.get(incl.id);
  expect(ri).toMatchObject({ price_mode: 'INCL', unit_price_gross: 105 });
  expect(Number(ri.unit_price_untaxed)).toBeCloseTo(105 / (1 + Number(ri.tax_rate)), 1);
  expect(Number(ri.unit_price)).toBe(Number(ri.unit_price_untaxed)); // 舊欄位 unit_price 維持原義（未稅）
});

test('請款燈號：尚無可請款 → 未請款 → 部分請款 → 已請款；作廢請款單後回復；列表一次彙總', async () => {
  const po = await mkPo(clerk(), vendor, { notes: 'p1b-light' }); // 10 × 100，含稅 1050
  let list = await listAll(clerk());
  expect(lightOf(list.data, po.id)).toMatchObject({ pay_light: 'NONE_RECEIVED', has_returned_request: false });

  const r1 = await receive(clerk(), po, [{ line: 1, qty: 5 }]); // 驗入含稅 525
  list = await listAll(clerk());
  expect(lightOf(list.data, po.id).pay_light).toBe('UNCLAIMED');

  const pr1 = okData(await call(clerk(), 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: [{ receipt_id: r1.id }] }, p_key: key() }));
  list = await listAll(clerk());
  expect(lightOf(list.data, po.id).pay_light).toBe('CLAIMED'); // 已驗入的 525 都請款了（以驗入為準）

  const r2 = await receive(clerk(), po, [{ line: 1, qty: 5 }]); // 再驗入 525，累計驗入 1050，請款 525
  list = await listAll(clerk());
  expect(lightOf(list.data, po.id).pay_light).toBe('PARTIAL');

  const pr2 = okData(await call(clerk(), 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: [{ receipt_id: r2.id }] }, p_key: key() }));
  list = await listAll(clerk());
  expect(lightOf(list.data, po.id).pay_light).toBe('CLAIMED');

  // 作廢第二張請款單：回到部分請款；再作廢第一張：回到未請款
  okData(await prAct(clerk(), pr2, 'void'));
  list = await listAll(clerk());
  expect(lightOf(list.data, po.id).pay_light).toBe('PARTIAL');
  okData(await prAct(clerk(), pr1, 'void'));
  list = await listAll(clerk());
  expect(lightOf(list.data, po.id).pay_light).toBe('UNCLAIMED');

  // 詳情用的單張 RPC 與列表一致
  const one = okData(await call(clerk(), 'ga_ws_po_pay_light', { p_po_id: po.id }));
  expect(one).toMatchObject({ pay_light: 'UNCLAIMED', has_returned_request: false });
  expect(Number(one.received_total)).toBe(1050);
  expect(Number(one.claimed_total)).toBe(0);
});

test('尾差：差額在尾差內視為已請款；超過尾差是部分請款', async () => {
  const po = await mkPo(clerk(), vendor, { notes: 'p1b-tol', items: [{ item_name: 'QA-GAIB1 尾差品項', unit: '個', quantity: 1, unit_price: 100 }] }); // 含稅 105
  const r = await receive(clerk(), po);
  // 請款 103（未稅 98＋稅 5，差額原因必填）：比驗入含稅 105 少 2 元
  const created = await call(clerk(), 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: [{ receipt_id: r.id, claim_untaxed: 98, claim_tax: 5, diff_reason: '尾差測試' }] }, p_key: key() });
  const pr = okData(created);
  const at = async (tol: number) => {
    const x = await db().rpc('ga_pay_po_light_map', { p_ids: [po.id], p_tol: tol });
    expect(x.error).toBeNull();
    return (x.data as any[])[0];
  };
  expect(Number((await at(5)).claimed_total)).toBe(103);
  expect(Number((await at(5)).received_total)).toBe(105);
  expect((await at(5)).light).toBe('CLAIMED'); // 差 2 ≤ 尾差 5
  expect((await at(2)).light).toBe('CLAIMED'); // 剛好等於尾差：含尾差
  expect((await at(1)).light).toBe('PARTIAL'); // 差 2 > 尾差 1
  expect((await at(0)).light).toBe('PARTIAL');
  // 列表用的是目前的尾差設定（預設 5）
  expect(lightOf((await listAll(clerk())).data, po.id).pay_light).toBe(Number(okData(await call(clerk(), 'ga_ws_pay_settings_get', {})).tolerance ?? 5) >= 2 ? 'CLAIMED' : 'PARTIAL');
  okData(await prAct(clerk(), pr, 'void'));
  expect((await at(5)).light).toBe('UNCLAIMED');
});

test('燈號與「待請款」篩選、有效請款累計定義一致（同一批資料逐張比對）', async () => {
  const pos: any[] = [];
  // 不同狀況各一張：未驗入、已驗入未請款、部分請款、已請款
  const p0 = await mkPo(clerk(), vendor, { notes: 'p1b-eq-0' });
  const p1 = await mkPo(clerk(), vendor, { notes: 'p1b-eq-1' }); await receive(clerk(), p1);
  const p2 = await mkPo(clerk(), vendor, { notes: 'p1b-eq-2' }); const r2a = await receive(clerk(), p2, [{ line: 1, qty: 3 }]); await receive(clerk(), p2, [{ line: 1, qty: 3 }]);
  okData(await call(clerk(), 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: [{ receipt_id: r2a.id }] }, p_key: key() }));
  const p3 = await mkPo(clerk(), vendor, { notes: 'p1b-eq-3' }); const r3 = await receive(clerk(), p3);
  okData(await call(clerk(), 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: [{ receipt_id: r3.id }] }, p_key: key() }));
  pos.push(p0, p1, p2, p3);

  const all = await listAll(clerk());
  const lights = Object.fromEntries(pos.map((p) => [p.po_no, lightOf(all.data, p.id)?.pay_light]));
  expect(lights).toEqual({ [p0.po_no]: 'NONE_RECEIVED', [p1.po_no]: 'UNCLAIMED', [p2.po_no]: 'PARTIAL', [p3.po_no]: 'CLAIMED' });

  const ids = pos.map((p) => p.id as string);
  const map = await lightMap(ids);
  for (const p of pos) {
    const claimed = await db().rpc('ga_pay_po_claimed', { p_po: p.id });
    expect(claimed.error).toBeNull();
    // 燈號累計請款＝唯一的有效請款累計定義 ga_pay_po_claimed
    expect(Number(map.get(p.id).claimed_total), p.po_no).toBe(Number(claimed.data));
  }
  // 「待請款」篩選的結果集合＝（未請款或部分請款，且驗入 − 累計 > 尾差）
  const filtered = await listAll(clerk(), { pay_unclaimed: true });
  const filteredIds = new Set((filtered.data as any[]).map((x) => x.id));
  for (const p of pos) {
    const m = map.get(p.id);
    const expectIn = ['UNCLAIMED', 'PARTIAL'].includes(m.light) && Number(m.received_total) - Number(m.claimed_total) > 5;
    expect(filteredIds.has(p.id), `${p.po_no} 篩選 vs 燈號 ${m.light}`).toBe(expectIn);
  }
  // 整張列表的每一列都比對（含其他測試留下的單）
  const fullMap = await lightMap((all.data as any[]).map((x) => x.id));
  for (const row of all.data as any[]) {
    const m = fullMap.get(row.id);
    expect(row.pay_light, row.po_no).toBe(m.light);
    expect(filteredIds.has(row.id) || !(['UNCLAIMED', 'PARTIAL'].includes(m.light) && Number(m.received_total) - Number(m.claimed_total) > 5), `${row.po_no}`).toBe(true);
  }
});

test('權限：沒有請款檢視權限的人（採購角色）列表看不到燈號欄位、詳情燈號 RPC 回 403；有請款權限的會計看得到', async () => {
  const po = await mkPo(clerk(), vendor, { notes: 'p1b-perm' });
  await receive(clerk(), po);
  const asPurchaser = await listAll(users.purchaser);
  const row = lightOf(asPurchaser.data, po.id);
  expect(row).toBeTruthy();
  expect(row).not.toHaveProperty('pay_light');
  expect(row).not.toHaveProperty('has_returned_request');
  const denied = await call(users.purchaser, 'ga_ws_po_pay_light', { p_po_id: po.id });
  expect(denied.ok).toBe(false);
  expect(denied.status).toBe(403);
  const ghost = await call(clerk(), 'ga_ws_po_pay_light', { p_po_id: '00000000-0000-4000-8000-000000000000' });
  expect(ghost.status).toBe(404);
  expect(lightOf((await listAll(users.accountant)).data, po.id).pay_light).toBe('UNCLAIMED');
  // 內部彙總函式：登入者不能直接呼叫
  const direct = await call(clerk(), 'ga_pay_po_light_map', { p_ids: [po.id], p_tol: 5 });
  expect(direct.ok).not.toBe(true);
  // 重複提示函式：沒有料件權限的帳號被擋
  const dup = await call(users.nobody, 'ga_ws_part_dpos_dup', { p_dpos: part.dpos_code, p_exclude_part: null });
  expect(dup.status).toBe(403);
});

test('退回補件的請款單：列表有橘點旗標（請款六狀態存在時才驗；舊 DEV 不允許該狀態時略過這一段）', async () => {
  const po = await mkPo(clerk(), vendor, { notes: 'p1b-returned' });
  const r = await receive(clerk(), po);
  const pr = okData(await call(clerk(), 'ga_ws_pay_request_create', { p_payload: { vendor_id: vendor.id, lines: [{ receipt_id: r.id }] }, p_key: key() }));
  // 六狀態不能跳步：草稿 → 送簽（待送簽）→ 退回補件（原因必填），照正式流程走
  const sub = okData(await call(clerk(), 'ga_ws_pay_request_action', { p_id: pr.id, p_action: 'submit', p_payload: {}, p_key: key(), p_expected_updated_at: pr.updated_at }));
  const ret = await call(clerk(), 'ga_ws_pay_request_action', { p_id: pr.id, p_action: 'return', p_payload: { reason: '測試退回補件' }, p_key: key(), p_expected_updated_at: sub.updated_at });
  expect(okData(ret).status).toBe('RETURNED');
  const row = lightOf((await listAll(clerk())).data, po.id);
  expect(row.has_returned_request).toBe(true);
  expect(row.pay_light).toBe('CLAIMED'); // 退回補件仍佔額度（與有效請款累計同一個定義）
  const one = okData(await call(clerk(), 'ga_ws_po_pay_light', { p_po_id: po.id }));
  expect(one.has_returned_request).toBe(true);
  const cur = okData(await call(clerk(), 'ga_ws_pay_request_get', { p_id: pr.id }));
  okData(await call(clerk(), 'ga_ws_pay_request_action', { p_id: pr.id, p_action: 'void', p_payload: { reason: 'GAP1B 測試' }, p_key: key(), p_expected_updated_at: cur.updated_at }));
  expect(lightOf((await listAll(clerk())).data, po.id).has_returned_request).toBe(false);
});

// ---------------------------------------------------------------------------------------------- 設定值遷移語意
/** 用遷移檔裡真正的那一句 UPDATE，在交易內對指定情境執行，結果藏在例外訊息裡，整筆回滾。 */
function settingUpdateStatement(): string {
  const sql = fs.readFileSync(path.join(root, 'supabase/workspace-dev/20261208110000_ga_p1b_dpos_price_light.sql'), 'utf8');
  const m = sql.match(/UPDATE public\.ga_workflow_settings SET value_num = 3[\s\S]*?;/);
  if (!m) throw new Error('找不到遷移檔裡的設定值 UPDATE');
  return m[0];
}
function runSql(sql: string) {
  const file = path.join(os.tmpdir(), `gap1b-${crypto.randomBytes(4).toString('hex')}.sql`);
  fs.writeFileSync(file, sql);
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `supabase db query --linked --file "${file.replace(/\\/g, '/')}"`], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return `${r.stdout || ''}\n${r.stderr || ''}`;
  } finally {
    fs.rmSync(file, { force: true });
  }
}
test('設定值遷移：只動「值 5、沒有修改人、沒有修改紀錄」的預設值；調整過的保留', async () => {
  const upd = settingUpdateStatement();
  const sql = `
DO $$
DECLARE v_uid uuid; a numeric; b numeric; c numeric; d numeric; res jsonb;
BEGIN
  SELECT id INTO v_uid FROM profiles ORDER BY id LIMIT 1;
  -- 情境 A：沒被動過的 5 → 3
  DELETE FROM ga_workflow_setting_events WHERE setting_key = 'po_price_history_limit';
  UPDATE ga_workflow_settings SET value_num = 5, updated_by = NULL WHERE key = 'po_price_history_limit';
  ${upd}
  SELECT value_num INTO a FROM ga_workflow_settings WHERE key = 'po_price_history_limit';
  -- 情境 B：值 5 但有修改人（有人調過又調回 5）→ 不動
  UPDATE ga_workflow_settings SET value_num = 5, updated_by = v_uid WHERE key = 'po_price_history_limit';
  ${upd}
  SELECT value_num INTO b FROM ga_workflow_settings WHERE key = 'po_price_history_limit';
  -- 情境 C：值 5、沒有修改人但有修改紀錄 → 不動
  UPDATE ga_workflow_settings SET value_num = 5, updated_by = NULL WHERE key = 'po_price_history_limit';
  INSERT INTO ga_workflow_setting_events (setting_key, old_value_num, new_value_num, actor_id) VALUES ('po_price_history_limit', 5, 5, v_uid);
  ${upd}
  SELECT value_num INTO c FROM ga_workflow_settings WHERE key = 'po_price_history_limit';
  -- 情境 D：值 7（被調過）→ 不動
  DELETE FROM ga_workflow_setting_events WHERE setting_key = 'po_price_history_limit';
  UPDATE ga_workflow_settings SET value_num = 7, updated_by = NULL WHERE key = 'po_price_history_limit';
  ${upd}
  SELECT value_num INTO d FROM ga_workflow_settings WHERE key = 'po_price_history_limit';
  RAISE EXCEPTION 'GAP1B_SETTING:%', jsonb_build_object('A', a, 'B', b, 'C', c, 'D', d);
END $$;`;
  const out = runSql(sql);
  const m = out.match(/GAP1B_SETTING:(\{[^}]*\})/);
  expect(m, out.slice(0, 1500)).toBeTruthy();
  const res = JSON.parse(m![1].replace(/\\"/g, '"'));
  expect(res).toEqual({ A: 3, B: 5, C: 5, D: 7 });
  // 交易已回滾：現行設定沒被動到
  expect(okData(await call(clerk(), 'ga_ws_po_settings_get', {})).price_history_limit).toBe(3);
});
