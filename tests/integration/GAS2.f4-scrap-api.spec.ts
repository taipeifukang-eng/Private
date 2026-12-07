import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiForUser } from '../support/cv01-fixtures';
import { adminDb, assertGaBaseline, cleanupM7M8, M7_ROLE_PREFIX, m7Name, seedCategory, seedEquipment, stores } from '../support/m7m8-fixtures';
import { multipartBody } from '../support/multipart';
import { setupPoUsers, type PoKey, type PoUser } from '../support/m7m8-po-fixtures';
import { makePng } from '../support/png';

// ga-s2 F4 設備報廢單（API 與資料庫函式層，正式區語意：臨時角色只掛指定權限，profiles.role = admin 不繞過）。
// 涵蓋：全流程（建立→送出→確認→店長回報→結案）、駁回（須原因）回草稿再送、撤回、自己提出／最後送出不能自己確認（含管理員身分）、同一台只能一張進行中（含並發）、
//      候選設備排除（非使用中、已報廢、進行中轉移、進行中報廢單）、確認時設備立刻報廢且 QR 作廢、處理回報必附照片、他店店長看不到與不能回報、總務代報標記、
//      守門（登入者含管理員直接改報廢失敗、service_role 放行、新增帶報廢失敗、確認後同一連線再改別台仍被擋）、進行中報廢單擋轉移／刪除／恢復、事件留存與不可改刪、權限矩陣。
const E = '/api/workspace/general-affairs/equipment-scraps';
const KEYS: PoKey[] = ['scrap_ga', 'scrap_appr', 'scrap_appr2', 'scrap_both', 'scrap_admin', 'scrap_view', 'storemgr_a', 'storemgr_b', 'nobody', 'admin'];
let users: Record<string, PoUser> = {};
let teardownUsers: () => Promise<string[]> = async () => [];
const apis: Record<string, APIRequestContext> = {};
let sid: Record<string, string> = {};
let cat: any;
let seq = 0;
const png = makePng({ width: 64, height: 64, inkPixels: 10 });
const photo = () => ({ name: 'p.png', mimeType: 'image/png', buffer: png });
const db = () => adminDb();
const j = async (r: any) => ({ status: r.status(), body: await r.json().catch(() => ({})) });
const get = async (k: string, p: string) => j(await apis[k].get(p));
const send = async (k: string, method: 'post' | 'patch' | 'delete', p: string, data?: unknown) => j(await (apis[k] as any)[method](p, { data: data ?? {} }));
const eq = async (store = 'VW001', over: Record<string, unknown> = {}) => seedEquipment(store, cat.id, `SC${(seq += 1)}`, over);
const dbEq = async (id: string) => (await db().from('ga_equipment').select('*').eq('id', id).single()).data as any;
const dbOrder = async (id: string) => (await db().from('ga_equipment_scrap_orders').select('*').eq('id', id).single()).data as any;
// 回報處理與結案在同一個交易（時間戳相同），id 又是隨機 uuid，所以同時間的事件依流程先後排（回報在結案前），不靠 id 運氣
const EVENT_RANK = ['CREATED', 'SUBMITTED', 'WITHDRAWN', 'REJECTED', 'UPDATED', 'APPROVED', 'DISPOSAL_REPORTED', 'CLOSED'];
const dbEvents = async (id: string) => {
  const rows = ((await db().from('ga_equipment_scrap_events').select('*').eq('order_id', id).order('created_at').order('id')).data || []) as any[];
  const rank = (t: string) => { const i = EVENT_RANK.indexOf(t); return i < 0 ? 99 : i; };
  return rows.map((r, i) => ({ r, i })).sort((x, y) => (x.r.created_at < y.r.created_at ? -1 : x.r.created_at > y.r.created_at ? 1 : rank(x.r.event_type) - rank(y.r.event_type) || x.i - y.i)).map((x) => x.r);
};
const body = (equipmentId: string, over: Record<string, unknown> = {}) => ({ equipment_id: equipmentId, reason: '機身老舊無法維修，已不堪使用', disposal_method: 'DISCARD', ...over });
async function mk(who: string, equipmentId: string, over: Record<string, unknown> = {}) {
  const r = await send(who, 'post', E, body(equipmentId, over));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data as { id: string; scrap_no: string; updated_at: string };
}
const detail = async (k: string, id: string) => (await get(k, `${E}/${id}`)).body.data as any;
async function act(who: string, id: string, action: string, note?: string) {
  const d = await detail(who, id);
  return send(who, 'post', `${E}/${id}/actions`, { action, note, expected_updated_at: d?.updated_at ?? new Date().toISOString() });
}
async function mkSubmitted(who: string, equipmentId: string) {
  const o = await mk(who, equipmentId);
  const r = await act(who, o.id, 'submit');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return o;
}
const dispose = async (k: string, id: string, files: ReturnType<typeof photo>[], note = '') => {
  const d = await detail(k, id);
  const mp = multipartBody(files, { ...(note ? { note } : {}), expected_updated_at: d.updated_at });
  return j(await apis[k].post(`${E}/${id}/dispose`, { headers: mp.headers, data: mp.data }));
};

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(300_000);
  await assertGaBaseline();
  const left = await cleanupM7M8();
  if (left.length) throw new Error(`清除上次殘留失敗：${left.join('; ')}`);
  const made = await setupPoUsers(KEYS);
  users = made.users;
  teardownUsers = made.teardown;
  // 總務入口總開關：店長角色不再自動放行，要勾「進入總務服務中心」才進得了報廢單 API；這裡只替兩位店長帳號補掛，其餘帳號與權限不動
  const accessPerm = (await db().from('permissions').select('id').eq('code', 'general_affairs.service_center.access').single()).data;
  const swRole = (await db().from('roles').insert({ code: `${M7_ROLE_PREFIX}po_storemgr_sw`, name: 'M7M8 測試 店長入口總開關', description: 'GAS2 F4 測試臨時角色', is_active: true, is_system: false }).select('id').single()).data;
  await db().from('role_permissions').insert({ role_id: swRole.id, permission_id: accessPerm.id, is_allowed: true });
  await db().from('user_roles').insert(['storemgr_a', 'storemgr_b'].map((k) => ({ user_id: users[k].id, role_id: swRole.id, is_active: true })));
  for (const k of KEYS) apis[k] = await apiForUser(users[k] as any);
  const st = await stores();
  sid = { VW001: st.VW001.id, ZT01: st.ZT01.id };
  cat = await seedCategory('equipment', 'SCRAP');
});
test.afterAll(async () => {
  for (const c of Object.values(apis)) await c.dispose();
  expect(await cleanupM7M8(), '清除總務測試資料').toEqual([]);
  expect(await teardownUsers(), '清除測試帳號').toEqual([]);
});

test('權限矩陣：建立只有設備管理；店長與只能查看的人不能建立；沒有任何權限者連列表都是 403', async () => {
  const e = await eq();
  expect((await send('storemgr_a', 'post', E, body(e.id))).status).toBe(403);
  expect((await send('scrap_view', 'post', E, body(e.id))).status).toBe(403);
  expect((await send('scrap_appr', 'post', E, body(e.id))).status).toBe(403);
  expect((await send('nobody', 'post', E, body(e.id))).status).toBe(403);
  expect((await get('nobody', E)).status).toBe(403);
  expect((await get('scrap_view', E)).status).toBe(200);
  expect((await get('scrap_appr', E)).status).toBe(200);
  expect((await get('storemgr_a', E)).status).toBe(200);
  const cand = await get('storemgr_a', `${E}/candidates`);
  expect(cand.status).toBe(403);
  expect((await get('scrap_view', `${E}/candidates`)).status).toBe(403);
  // 資料庫函式層同樣：沒有權限直接呼叫 RPC 回 403 結果
  const r = await users.storemgr_a.client.rpc('ga_ws_scrap_save', { p_id: null, p_payload: body(e.id), p_expected_updated_at: null });
  expect(r.data?.ok).toBe(false);
  expect(r.data?.status).toBe(403);
});

test('欄位檢查：原因與處置方式必填、處置方式要在清單內、取代設備不可是同一台', async () => {
  const e = await eq();
  expect((await send('scrap_ga', 'post', E, body(e.id, { reason: '  ' }))).status).toBe(400);
  expect((await send('scrap_ga', 'post', E, body(e.id, { disposal_method: '' }))).status).toBe(400);
  expect((await send('scrap_ga', 'post', E, body(e.id, { disposal_method: 'BURN' }))).status).toBe(400);
  expect((await send('scrap_ga', 'post', E, { reason: 'x', disposal_method: 'DISCARD' })).status).toBe(400);
  expect((await send('scrap_ga', 'post', E, body(e.id, { replacement_equipment_id: e.id }))).status).toBe(400);
  expect((await send('scrap_ga', 'post', E, body(e.id, { reason: 'x'.repeat(501) }))).status).toBe(400);
  const repl = await eq();
  const ok = await send('scrap_ga', 'post', E, body(e.id, { replacement_equipment_id: repl.id }));
  expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  const o = await dbOrder(ok.body.data.id);
  expect(o.replacement_equipment_id).toBe(repl.id);
  expect(o.status).toBe('DRAFT');
  expect(o.scrap_no).toMatch(/^ES\d{8}-\d{4}$/);
});

test('候選設備：只列使用中；已報廢、備品、有進行中轉移單、有進行中報廢單的都排除', async () => {
  const active = await eq();
  const spare = await eq('VW001', { status: 'SPARE' });
  const scrapped = await eq('VW001', { status: 'SCRAPPED' }); // service_role 直接寫入：守門放行後台維護
  const moving = await eq();
  const busy = await eq();
  const t = await db().from('ga_asset_transfers').insert({ transfer_no: `AT-SC-${Date.now()}`, asset_type: 'EQUIPMENT', asset_id: moving.id, asset_name: moving.name, from_store_id: sid.VW001, to_store_id: sid.ZT01, status: 'PENDING_HANDOVER', reason: '測試' });
  expect(t.error?.message).toBeUndefined();
  await mk('scrap_ga', busy.id);
  const r = await get('scrap_ga', `${E}/candidates?limit=50&q=${encodeURIComponent('[自動測試]')}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const ids = (r.body.data as any[]).map((x) => x.id);
  expect(ids).toContain(active.id);
  for (const x of [spare, scrapped, moving, busy]) expect(ids, x.name).not.toContain(x.id);
  // 直接建立也被擋（不只是候選清單過濾）
  for (const [x, label] of [[spare, '備品'], [scrapped, '已報廢'], [moving, '轉移中']] as const) {
    const bad = await send('scrap_ga', 'post', E, body(x.id));
    expect(bad.status, label).toBe(409);
  }
  expect((await send('scrap_ga', 'post', E, body(busy.id))).status).toBe(409);
});

test('同一台設備同時只有一張進行中報廢單：並發雙建一個成功一個 409；撤回後可以再開', async () => {
  const e = await eq();
  const [a, b] = await Promise.all([send('scrap_ga', 'post', E, body(e.id)), send('scrap_both', 'post', E, body(e.id))]);
  const codes = [a.status, b.status].sort();
  expect(codes, JSON.stringify([a.body, b.body])).toEqual([201, 409]);
  const winner = a.status === 201 ? a : b;
  const loser = a.status === 201 ? b : a;
  expect(loser.body.code).toBe('ALREADY_OPEN');
  const cancel = await act('scrap_ga', winner.body.data.id, 'cancel');
  expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
  expect((await send('scrap_ga', 'post', E, body(e.id))).status).toBe(201);
});

test('草稿修改：版本衝突 409、只有草稿可改；提出照片最多 3 張、可刪除', async () => {
  const e = await eq();
  const o = await mk('scrap_ga', e.id);
  const fresh = await detail('scrap_ga', o.id);
  const ok = await send('scrap_ga', 'patch', `${E}/${o.id}`, { reason: '改過的原因', disposal_method: 'RECYCLE', expected_updated_at: fresh.updated_at });
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  const stale = await send('scrap_ga', 'patch', `${E}/${o.id}`, { reason: '又改', disposal_method: 'RECYCLE', expected_updated_at: fresh.updated_at });
  expect(stale.status).toBe(409);
  expect(stale.body.code).toBe('STALE');
  // 照片
  const mp1 = multipartBody([photo()]);
  const p1 = await j(await apis.scrap_ga.post(`${E}/${o.id}/photos`, { headers: mp1.headers, data: mp1.data }));
  expect(p1.status, JSON.stringify(p1.body)).toBe(201);
  const mp4 = multipartBody([photo(), photo(), photo(), photo()]);
  expect((await j(await apis.scrap_ga.post(`${E}/${o.id}/photos`, { headers: mp4.headers, data: mp4.data }))).status).toBe(400);
  const mp3 = multipartBody([photo(), photo(), photo()]);
  const tooMany = await j(await apis.scrap_ga.post(`${E}/${o.id}/photos`, { headers: mp3.headers, data: mp3.data }));
  expect(tooMany.status, '1 + 3 > 3').toBe(400);
  const d = await detail('scrap_ga', o.id);
  expect(d.photos).toHaveLength(1);
  expect(d.photos[0].url).toBeTruthy();
  expect((await send('scrap_ga', 'delete', `${E}/${o.id}/photos/${d.photos[0].id}`)).status).toBe(200);
  expect((await detail('scrap_ga', o.id)).photos).toHaveLength(0);
  // 送出後不可改
  expect((await act('scrap_ga', o.id, 'submit')).status).toBe(200);
  const after = await detail('scrap_ga', o.id);
  expect((await send('scrap_ga', 'patch', `${E}/${o.id}`, { reason: '送出後硬改', disposal_method: 'DISCARD', expected_updated_at: after.updated_at })).status).toBe(409);
});

test('確認／駁回：沒權限 403；提出人與最後送出的人不能自己確認（含管理員身分）；管理員身分沒掛權限也不行', async () => {
  const e1 = await eq();
  const o1 = await mkSubmitted('scrap_both', e1.id); // 同時有設備管理與報廢確認：自己提出自己確認要被擋
  const self = await act('scrap_both', o1.id, 'approve');
  expect(self.status, JSON.stringify(self.body)).toBe(403);
  expect(self.body.code).toBe('SELF_APPROVAL');
  expect(String(self.body.error)).toContain('不能自己確認');
  expect((await act('scrap_both', o1.id, 'reject', '不同意')).status).toBe(403);
  // 直接呼叫資料庫函式也擋（管理員身分 + 有報廢確認權限，仍然不能確認自己提出的單）
  const e2 = await eq();
  const o2 = await mk('scrap_admin', e2.id);
  expect((await act('scrap_admin', o2.id, 'submit')).status).toBe(200);
  const d2 = await dbOrder(o2.id);
  const viaRpc = await users.scrap_admin.client.rpc('ga_ws_scrap_action', { p_id: o2.id, p_action: 'approve', p_expected_updated_at: d2.updated_at, p_note: null, p_photos: null });
  expect(viaRpc.data?.ok).toBe(false);
  expect(viaRpc.data?.code).toBe('SELF_APPROVAL');
  expect((await dbEq(e2.id)).status).toBe('ACTIVE');
  // 最後送出的人也不能確認：A 建立、B 送出
  const e3 = await eq();
  const o3 = await mk('scrap_ga', e3.id);
  expect((await act('scrap_both', o3.id, 'submit')).status).toBe(200);
  expect((await act('scrap_both', o3.id, 'approve')).status).toBe(403);
  // 沒有報廢確認權限：總務、店長、只能查看、管理員身分但沒掛權限
  for (const k of ['scrap_ga', 'storemgr_a', 'scrap_view', 'admin']) {
    const r = await act(k, o3.id, 'approve');
    expect([403, 404], k + JSON.stringify(r.body)).toContain(r.status);
    expect((await dbEq(e3.id)).status).toBe('ACTIVE');
  }
  // 換一個有權限的人就可以
  const ok = await act('scrap_appr', o3.id, 'approve', '同意報廢');
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  // 清理流程：把另外兩張送出的單撤回，避免影響後面的測試資料
  expect((await act('scrap_both', o1.id, 'cancel', '測試結束撤回')).status).toBe(200);
  expect((await act('scrap_admin', o2.id, 'cancel', '測試結束撤回')).status).toBe(200);
});

test('全流程：建立→送出→駁回（須原因）→修改再送→確認（設備立刻報廢、QR 作廢）→店長回報（必附照片）→結案，事件完整', async () => {
  const e = await eq();
  const repl = await eq();
  const o = await mk('scrap_ga', e.id, { replacement_equipment_id: repl.id });
  expect((await act('scrap_ga', o.id, 'submit')).status).toBe(200);
  expect((await dbOrder(o.id)).status).toBe('PENDING_APPROVAL');
  // 待確認清單看得到、有確認權限的人 abilities 為真，提出人看不到按鈕
  const asAppr = await detail('scrap_appr', o.id);
  expect(asAppr.canApprove).toBe(true);
  expect(asAppr.canReject).toBe(true);
  expect((await detail('scrap_ga', o.id)).canApprove).toBe(false);
  const pend = await get('scrap_appr', `${E}?view=pending`);
  expect((pend.body.data as any[]).map((x) => x.id)).toContain(o.id);
  // 駁回：須原因
  expect((await act('scrap_appr', o.id, 'reject')).status).toBe(400);
  expect((await act('scrap_appr', o.id, 'reject', '  ')).status).toBe(400);
  const rej = await act('scrap_appr', o.id, 'reject', '請補上購買年份與故障照片');
  expect(rej.status, JSON.stringify(rej.body)).toBe(200);
  const afterRej = await dbOrder(o.id);
  expect(afterRej.status).toBe('DRAFT');
  expect(afterRej.last_reject_reason).toBe('請補上購買年份與故障照片');
  expect(afterRej.submitted_by).toBeNull();
  expect((await detail('scrap_ga', o.id)).canEdit).toBe(true);
  // 總務修改再送，換另一位主管確認
  const fresh = await detail('scrap_ga', o.id);
  expect((await send('scrap_ga', 'patch', `${E}/${o.id}`, { reason: '買於 2019 年，主機板故障，已拍照', disposal_method: 'RECYCLE', expected_updated_at: fresh.updated_at })).status).toBe(200);
  expect((await act('scrap_ga', o.id, 'submit')).status).toBe(200);
  const ok = await act('scrap_appr2', o.id, 'approve', '確認');
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  const eqAfter = await dbEq(e.id);
  expect(eqAfter.status).toBe('SCRAPPED');
  expect(eqAfter.qr_token_revoked_at, '既有觸發器自動作廢 QR').toBeTruthy();
  expect(eqAfter.deleted_at, '報廢不刪除').toBeNull();
  expect((await dbOrder(o.id)).status).toBe('WAITING_DISPOSAL');
  // 店長（VW001）待處理清單看得到；他店店長與其他人看不到、不能回報
  const todoA = await get('storemgr_a', `${E}?view=todo&mine=1`);
  expect((todoA.body.data as any[]).map((x) => x.id)).toContain(o.id);
  expect((todoA.body.data as any[]).find((x) => x.id === o.id).canDispose).toBe(true);
  expect(((await get('storemgr_b', `${E}?view=todo`)).body.data as any[]).map((x) => x.id)).not.toContain(o.id);
  expect((await get('storemgr_b', `${E}/${o.id}`)).status).toBe(404);
  expect((await dispose('storemgr_a', o.id, [])).status, '沒附照片').toBe(400);
  const mpWrong = multipartBody([photo()]);
  const wrong = await j(await apis.storemgr_b.post(`${E}/${o.id}/dispose`, { headers: mpWrong.headers, data: mpWrong.data }));
  expect([403, 404]).toContain(wrong.status);
  expect((await dispose('scrap_view', o.id, [photo()])).status, '只能查看的人不能回報').toBe(403);
  expect((await dispose('scrap_appr', o.id, [photo()])).status, '主管不能回報').toBe(403);
  const done = await dispose('storemgr_a', o.id, [photo(), photo()], '已送回收商');
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  const closed = await dbOrder(o.id);
  expect(closed.status).toBe('CLOSED');
  expect(closed.disposed_by_proxy).toBe(false);
  expect(closed.closed_at).toBeTruthy();
  const d = await detail('scrap_ga', o.id);
  expect(d.photos.filter((p: any) => p.step === 'DISPOSAL')).toHaveLength(2);
  expect(d.photos.every((p: any) => !!p.url)).toBe(true);
  // 事件：每個動作都有（誰、何時、原因）
  const types = (await dbEvents(o.id)).map((x) => x.event_type);
  expect(types).toEqual(['CREATED', 'SUBMITTED', 'REJECTED', 'UPDATED', 'SUBMITTED', 'APPROVED', 'DISPOSAL_REPORTED', 'CLOSED']);
  const evs = await dbEvents(o.id);
  expect(evs.every((x) => x.actor_id && x.actor_name && x.created_at)).toBe(true);
  expect(evs.find((x) => x.event_type === 'REJECTED').note).toBe('請補上購買年份與故障照片');
  // 報廢後設備仍可查、設備詳情有報廢單連結
  const eqDetail = await get('scrap_ga', `/api/workspace/general-affairs/equipment/${e.id}`);
  expect(eqDetail.status).toBe(200);
  expect(eqDetail.body.data.status).toBe('SCRAPPED');
  const link = await get('scrap_ga', `${E}?equipmentId=${e.id}&pageSize=1`);
  expect(link.status).toBe(200);
  expect(link.body.data[0]?.scrap_no).toBe(o.scrap_no);
  expect(link.body.data[0]?.status).toBe('CLOSED');
  expect((await get('scrap_ga', `${E}?equipmentId=nope`)).status).toBe(400);
  // 已結案不可再動
  expect((await act('scrap_ga', o.id, 'cancel', '想撤回')).status).toBe(409);
  // 事件不可修改或刪除（一般登入使用者）
  await users.scrap_ga.client.from('ga_equipment_scrap_events').delete().eq('order_id', o.id);
  await users.scrap_ga.client.from('ga_equipment_scrap_events').update({ note: '竄改' }).eq('order_id', o.id);
  const evsAfter = await dbEvents(o.id);
  expect(evsAfter.length).toBe(8);
  expect(evsAfter.some((x) => x.note === '竄改')).toBe(false);
});

test('總務代為回報：非門市名單成員用設備管理權限回報，標記 disposed_by_proxy；總部（沒有店長的門市）也一樣', async () => {
  const e = await eq();
  const o = await mkSubmitted('scrap_ga', e.id);
  expect((await act('scrap_appr', o.id, 'approve')).status).toBe(200);
  const done = await dispose('scrap_ga', o.id, [photo()], '總務到店處理');
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  expect(done.body.data.disposed_by_proxy).toBe(true);
  const row = await dbOrder(o.id);
  expect(row.status).toBe('CLOSED');
  expect(row.disposed_by_proxy).toBe(true);
  const ev = (await dbEvents(o.id)).find((x) => x.event_type === 'DISPOSAL_REPORTED');
  expect(ev.metadata.proxy).toBe(true);
  const d = await detail('scrap_ga', o.id);
  expect(d.disposed_by_proxy).toBe(true);
});

test('撤回：草稿不需原因、已送出要原因；撤回後設備不變、主管不能再確認；他人不能撤回', async () => {
  const e = await eq();
  const o = await mk('scrap_ga', e.id);
  expect((await act('scrap_appr', o.id, 'cancel')).status, '主管不能撤回').toBe(403);
  expect((await act('scrap_ga', o.id, 'cancel')).status).toBe(200);
  expect((await dbOrder(o.id)).status).toBe('CANCELED');
  const e2 = await eq();
  const o2 = await mkSubmitted('scrap_ga', e2.id);
  expect((await act('scrap_ga', o2.id, 'cancel')).status, '已送出要原因').toBe(400);
  expect((await act('scrap_ga', o2.id, 'cancel', '誤開')).status).toBe(200);
  const row = await dbOrder(o2.id);
  expect(row.status).toBe('CANCELED');
  expect(row.canceled_reason).toBe('誤開');
  expect((await dbEq(e2.id)).status).toBe('ACTIVE');
  expect((await act('scrap_appr', o2.id, 'approve')).status).toBe(409);
  const evs = (await dbEvents(o2.id)).map((x) => x.event_type);
  expect(evs).toEqual(['CREATED', 'SUBMITTED', 'WITHDRAWN']);
});

test('守門：登入者（含管理員身分、含 SECURITY DEFINER 函式）直接改報廢失敗；service_role 放行；新增帶報廢失敗；API 回白話 400', async () => {
  const e = await eq();
  // API：新版編輯設備
  const cur = await dbEq(e.id);
  const viaApi = await send('scrap_ga', 'patch', `/api/workspace/general-affairs/equipment/${e.id}`, { status: 'SCRAPPED', expected_updated_at: cur.updated_at });
  expect(viaApi.status, JSON.stringify(viaApi.body)).toBe(400);
  expect(viaApi.body.code).toBe('USE_SCRAP_ORDER');
  expect(String(viaApi.body.error)).toContain('設備報廢單');
  expect((await dbEq(e.id)).status).toBe('ACTIVE');
  // 資料庫直接更新（總務與管理員身分）
  for (const k of ['scrap_ga', 'scrap_both', 'scrap_admin']) {
    const r = await users[k].client.from('ga_equipment').update({ status: 'SCRAPPED' }).eq('id', e.id).select('id');
    expect((await dbEq(e.id)).status, `${k} ${JSON.stringify(r.error)}`).toBe('ACTIVE');
  }
  // 新增時帶報廢（登入者）失敗
  const ins = await users.scrap_ga.client.from('ga_equipment').insert({ store_id: sid.VW001, category_id: cat.id, name: m7Name('SC-INS'), status: 'SCRAPPED' }).select('id');
  expect(ins.error || (ins.data || []).length === 0).toBeTruthy();
  // API 新增帶報廢
  const created = await send('scrap_ga', 'post', '/api/workspace/general-affairs/equipment', { store_id: sid.VW001, category_id: cat.id, name: m7Name('SC-API'), status: 'SCRAPPED' });
  expect(created.status).toBe(400);
  // service_role 放行（後台維護通道，D6）
  const svc = await db().from('ga_equipment').update({ status: 'SCRAPPED' }).eq('id', e.id).select('id');
  expect(svc.error).toBeNull();
  expect((await dbEq(e.id)).status).toBe('SCRAPPED');
  // 確認報廢後，旗標只在確認函式交易內有效：同一個登入者再改別台仍被擋
  const e2 = await eq();
  const o = await mkSubmitted('scrap_ga', e2.id);
  expect((await act('scrap_appr', o.id, 'approve')).status).toBe(200);
  const e3 = await eq();
  await users.scrap_ga.client.from('ga_equipment').update({ status: 'SCRAPPED' }).eq('id', e3.id);
  expect((await dbEq(e3.id)).status).toBe('ACTIVE');
});

test('進行中報廢單：不能發起轉移、不能刪除設備；待門市處理時不能恢復，結案後可用既有「恢復使用」補救', async () => {
  const e = await eq();
  const o = await mk('scrap_ga', e.id);
  // 轉移：資料庫函式（觸發器擋）
  const tr = await users.scrap_ga.client.rpc('ga_ws_transfer_create', { p_type: 'EQUIPMENT', p_asset_id: e.id, p_to_store_id: sid.ZT01, p_reason: '測試', p_note: null });
  expect(JSON.stringify(tr)).toContain('報廢單');
  const trApi = await send('scrap_ga', 'post', '/api/workspace/general-affairs/transfers', { assetType: 'EQUIPMENT', assetId: e.id, toStoreId: sid.ZT01, reason: '測試' });
  expect(trApi.status).toBeGreaterThanOrEqual(400);
  expect(String(trApi.body.error)).toContain('報廢單');
  // 刪除設備（API）被擋、提示報廢單
  const del = await send('scrap_ga', 'delete', `/api/workspace/general-affairs/equipment/${e.id}`, { reason: '測試刪除', expected_updated_at: (await dbEq(e.id)).updated_at });
  expect(del.status, JSON.stringify(del.body)).toBeGreaterThanOrEqual(400);
  expect((await dbEq(e.id)).deleted_at).toBeNull();
  // 送出、確認 → 待門市處理：不能恢復
  expect((await act('scrap_ga', o.id, 'submit')).status).toBe(200);
  expect((await act('scrap_appr', o.id, 'approve')).status).toBe(200);
  const cur = await dbEq(e.id);
  const rest = await send('scrap_ga', 'post', `/api/workspace/general-affairs/equipment/${e.id}/restore`, { reason: '想恢復', expected_updated_at: cur.updated_at });
  expect(rest.status, JSON.stringify(rest.body)).toBeGreaterThanOrEqual(400);
  expect((await dbEq(e.id)).status).toBe('SCRAPPED');
  // 結案後可恢復（誤報廢補救）
  expect((await dispose('storemgr_a', o.id, [photo()])).status).toBe(200);
  const cur2 = await dbEq(e.id);
  const rest2 = await send('scrap_ga', 'post', `/api/workspace/general-affairs/equipment/${e.id}/restore`, { reason: '誤報廢，恢復', expected_updated_at: cur2.updated_at });
  expect(rest2.status, JSON.stringify(rest2.body)).toBe(200);
  expect((await dbEq(e.id)).status).toBe('ACTIVE');
});

test('設備刪除對話框的訊息：有未結案單時指向報廢單，不再出現「改為報廢」', async () => {
  const e = await eq();
  const reqRow = await db().from('ga_service_requests').insert({ store_id: sid.VW001, created_by: users.storemgr_a.id, request_type: 'REPAIR', title: m7Name('SC-OPEN'), description: 'x', resource_type: 'EQUIPMENT', equipment_id: e.id, main_status: 'IN_PROGRESS' }).select('id').single();
  expect(reqRow.error?.message).toBeUndefined();
  const del = await send('scrap_ga', 'delete', `/api/workspace/general-affairs/equipment/${e.id}`, { reason: '測試刪除', expected_updated_at: (await dbEq(e.id)).updated_at });
  expect(del.status).toBe(409);
  expect(del.body.code).toBe('OPEN_ORDERS');
  expect(String(del.body.error)).not.toContain('改為「報廢」');
  expect(String(del.body.error)).toContain('設備報廢單');
});

test('列表與統計：分頁、搜尋、view 篩選、數字（待確認、待門市處理）', async () => {
  const e = await eq();
  const o = await mkSubmitted('scrap_ga', e.id);
  const all = await get('scrap_ga', `${E}?view=all&q=${encodeURIComponent(e.name)}`);
  expect(all.status).toBe(200);
  expect((all.body.data as any[]).map((x) => x.id)).toEqual([o.id]);
  expect(all.body.permissions).toMatchObject({ create: true, approve: false });
  const pending = await get('scrap_appr', `${E}?view=pending`);
  expect(pending.body.permissions).toMatchObject({ create: false, approve: true });
  expect(pending.body.pendingCount).toBeGreaterThanOrEqual(1);
  expect((await get('scrap_ga', `${E}?view=bogus`)).status).toBe(400);
  expect((await get('scrap_ga', `${E}?status=NOPE`)).status).toBe(400);
  const mine = await get('scrap_ga', `${E}?view=mine`);
  expect((mine.body.data as any[]).every((x) => x.created_by === users.scrap_ga.id)).toBe(true);
  expect((await act('scrap_ga', o.id, 'cancel', '清理')).status).toBe(200);
});

test('審查補強：進行中報廢單擋更正所屬門市；假照片路徑不能結案；店長不看到別店的取代設備', async () => {
  const e = await eq();
  const other = await eq('ZT01');
  const o = await mk('scrap_ga', e.id, { replacement_equipment_id: other.id });
  // 草稿與待門市處理期間都不能換門市（資料庫觸發器，服務金鑰也一樣）
  const upd = await db().from('ga_equipment').update({ store_id: sid.ZT01 }).eq('id', e.id);
  expect(String(upd.error?.message)).toContain('報廢單');
  expect((await dbEq(e.id)).store_id).toBe(sid.VW001);
  expect((await act('scrap_ga', o.id, 'submit')).status).toBe(200);
  expect((await act('scrap_appr', o.id, 'approve')).status).toBe(200);
  const upd2 = await db().from('ga_equipment').update({ store_id: sid.ZT01 }).eq('id', e.id);
  expect(String(upd2.error?.message)).toContain('報廢單');
  // 店長直接呼叫函式、帶沒有真的上傳的檔案路徑：不能結案
  const d = await detail('scrap_ga', o.id);
  const fake = await users.storemgr_a.client.rpc('ga_ws_scrap_action', { p_id: o.id, p_action: 'report_disposal', p_expected_updated_at: d.updated_at, p_note: null, p_photos: [{ path: `equipment-scraps/${o.id}/disposal/fake.jpg`, content_type: 'image/jpeg', size_bytes: 1, file_name: 'fake' }] });
  expect(JSON.stringify(fake.data)).toContain('照片尚未上傳完成');
  expect((await dbOrder(o.id)).status).toBe('WAITING_DISPOSAL');
  // 店長（只靠門市名單身分）看不到別店設備當取代設備；總務看得到
  expect((await detail('storemgr_a', o.id)).replacement).toBeNull();
  expect((await detail('scrap_ga', o.id)).replacement?.id).toBe(other.id);
  expect((await dispose('storemgr_a', o.id, [photo()])).status).toBe(200);
  // 結案後可更正門市（不再有進行中報廢單）
  const upd3 = await db().from('ga_equipment').update({ store_id: sid.ZT01 }).eq('id', e.id);
  expect(upd3.error).toBeNull();
});
