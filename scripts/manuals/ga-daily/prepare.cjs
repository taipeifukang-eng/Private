'use strict';
// 總務日常作業手冊：建立示範底稿（只連 DEV；資料帶 GAP1M- 標記）。先清掉自己上一輪的資料再建。
// 內容：示範門市（示範中山店）、總務與店長帳號、廠商、品號、庫存位置、到期提醒用的設備與合約。
// 用法：node scripts/manuals/ga-daily/prepare.cjs
const fs = require('node:fs');
const S = require('./seed-lib.cjs');
const { admin, ok, taipeiDay, yearsBack, uniqueTaxId } = S;
const M = 'GAP1M-';

async function part(catCode, name, over = {}) {
  const cat = ok(await admin.from('ga_item_categories').select('id').eq('code', catCode).single(), `品類 ${catCode}`);
  const code = ok(await admin.rpc('ga_next_part_code', { p_item_category_id: cat.id }), `品號 ${name}`);
  return ok(await admin.from('ga_parts').insert({ item_category_id: cat.id, part_code: code, name: `${M}${name}`, base_unit: '台', specs: {}, tags: [], is_active: true, ...over }).select('*').single(), `建立品號 ${name}`);
}
async function equipment(storeId, partId, name, over = {}) {
  return ok(await admin.from('ga_equipment').insert({ store_id: storeId, part_id: partId, name: `${M}${name}`, status: 'ACTIVE', ...over }).select('*').single(), `建立設備 ${name}`);
}
async function vendor(name, over = {}) {
  return ok(await admin.from('ga_vendors').insert({ name: `${M}${name}`, vendor_type: 'company', status: 'active', tax_id: uniqueTaxId(), payment_terms: '月結 30 天', bank_name: '示範銀行', bank_branch: '示範分行', bank_account: '123-456-789012', bank_account_name: '示範戶名', ...over }).select('*').single(), `建立廠商 ${name}`);
}

(async () => {
  console.log('先清掉上一輪的示範資料…');
  console.log((await S.C.cleanup()).join('\n'));

  const store = ok(await admin.from('stores').insert({ store_code: S.C.STORE_CODE, store_name: '示範中山店', is_active: true }).select('*').single(), '建立示範門市');
  const ga = await S.mkPersona('ga', '陳雅婷', null);
  const sm = await S.mkPersona('sm', '林志明', store.id);
  fs.mkdirSync(require('node:path').dirname(S.ACCOUNTS_FILE), { recursive: true });
  fs.writeFileSync(S.ACCOUNTS_FILE, JSON.stringify({ accounts: { ga, sm } }, null, 2));
  console.log('帳號完成：總務、店長（示範中山店）');

  // 廠商：合約快到期的兩家，與維修廠商
  const vContract = await vendor('中山清潔公司', { contract_required: true, contract_end_date: taipeiDay(21) });
  const vContract2 = await vendor('信義冷氣工程行', { contract_required: true, contract_end_date: taipeiDay(55) });
  const vRepair = await vendor('大安維修行');
  const vSupply = await vendor('松山設備行');

  // 品號與設備（到期提醒用）：保固、年限、未設年限
  const pPos = await part('POSM', '收銀機');
  const pRef = await part('REFR', '冷藏冰箱');
  const pPrn = await part('PRNT', '標籤印表機');
  const pMon = await part('MONI', '24 吋螢幕');
  const pTray = await part('TRAY', '藥盤');
  const eqs = {};
  eqs.warr12 = await equipment(store.id, pPos.id, '收銀機 1 號機', { has_warranty: true, warranty_start_date: yearsBack(taipeiDay(12), 1), warranty_end_date: taipeiDay(12), purchased_at: yearsBack(taipeiDay(12), 1) });
  eqs.warr45 = await equipment(store.id, pRef.id, '冷藏冰箱（後場）', { has_warranty: true, warranty_start_date: yearsBack(taipeiDay(45), 1), warranty_end_date: taipeiDay(45), purchased_at: yearsBack(taipeiDay(45), 1) });
  eqs.warrOver = await equipment(store.id, pPrn.id, '標籤印表機', { has_warranty: true, warranty_start_date: yearsBack(taipeiDay(-9), 1), warranty_end_date: taipeiDay(-9), purchased_at: yearsBack(taipeiDay(-9), 1) });
  eqs.warr80 = await equipment(store.id, pMon.id, '24 吋螢幕（櫃台）', { has_warranty: true, warranty_start_date: yearsBack(taipeiDay(80), 1), warranty_end_date: taipeiDay(80), purchased_at: yearsBack(taipeiDay(80), 1) });
  eqs.life18 = await equipment(store.id, pMon.id, '24 吋螢幕（備藥區）', { purchased_at: yearsBack(taipeiDay(18), 3) });
  eqs.life70 = await equipment(store.id, pPos.id, '收銀機 2 號機', { purchased_at: yearsBack(taipeiDay(70), 3) });
  eqs.nodate = await equipment(store.id, pRef.id, '冷藏冰箱（前場）', { useful_life_years: 3 });
  eqs.nolife = await equipment(store.id, pTray.id, '藥盤組', { purchased_at: yearsBack(taipeiDay(-200), 1) });

  // 工單示範用：有保固的設備（保固內）、沒有保固的設備
  const pAc = await part('MONI', '候位叫號螢幕');
  eqs.inWarranty = await equipment(store.id, pAc.id, '叫號螢幕', { has_warranty: true, warranty_start_date: '2026-01-01', warranty_end_date: taipeiDay(200), purchased_at: '2026-01-01' });

  // 直送採購用：品號與庫存位置
  const pDirect = await part('MONI', '示範用收銀螢幕');
  const loc = ok(await admin.from('ga_inventory_locations').insert({ code: `GAP1M${Math.random().toString(16).slice(2, 5).toUpperCase()}`, name: `${M}總部倉庫`, location_type: 'CENTRAL_WAREHOUSE', is_active: true }).select('*').single(), '建立庫存位置');

  // 門市預設買受人（請款單抬頭）
  const buyer = ok(await admin.from('ga_buyer_companies').insert({ name: `${M}富康活力藥局股份有限公司`, tax_id: uniqueTaxId(), is_default: false, is_active: true, sort_order: 9000 }).select('*').single(), '建立買受人公司');
  ok(await admin.from('ga_buyer_company_stores').upsert({ store_id: store.id, buyer_company_id: buyer.id }, { onConflict: 'store_id' }), '設定門市預設買受人');

  // 部門收貨人設定示範：一個示範部門＋指定總務為收貨人（部門收貨人設定視窗才有下拉選項與「目前」文字）
  const unit = ok(await admin.from('organization_units').upsert({ code: 'GAP1MDEPT', name: '示範採購部', type: 'department', status: 'active', sort_order: 9999 }, { onConflict: 'code' }).select('id').single(), '建立示範部門');
  ok(await admin.from('ga_dept_receivers').upsert({ unit_id: unit.id, user_id: ga.id }, { onConflict: 'unit_id,user_id' }), '設定部門收貨人');

  S.saveState({ storeId: store.id, vendors: { contract: vContract.id, contract2: vContract2.id, repair: vRepair.id, supply: vSupply.id }, repairVendorName: vRepair.name, supplyVendorName: vSupply.name,
    parts: { direct: pDirect.id, directName: pDirect.name, directCode: pDirect.part_code }, locId: loc.id, locName: loc.name, eq: Object.fromEntries(Object.entries(eqs).map(([k, v]) => [k, v.id])) });
  console.log('底稿完成');
})().catch((e) => { console.error(e); process.exit(1); });
