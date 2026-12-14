'use strict';
/**
 * DEV 專用：總務示範「流程資料」（新模型：品號 → 採購入庫建卡 → 配發／選卡出庫 → 盤點），由 scripts/seed-ga-stocktake-demo-dev.cjs 呼叫。
 * 只連 DEV。名稱都用自然的中文（不帶 [自動測試]）；辨識標記放在「備註」欄：[示範]。
 *
 * 建立內容：
 *   廠商「大安辦公設備行」；品號涵蓋管理分類 01 螢幕／印表機／事務機、02 藥盤、03 影印紙、04 網路線、06 鑰匙、07 招牌／冷氣；
 *   採購單一（總部倉）：開單 → 送核准 → 主管核准 → 下訂 → 驗收入庫；卡品項每件一張卡（庫存中 IN_STOCK、掛示範總部倉庫），03／04 品項進數量庫存；
 *   採購單二（總部倉）：單價達列管門檻的事務機一台（財產編號：列管）；
 *   採購單三（直送中山店）：單價達列帳門檻的冷氣兩台（財產編號：列帳）、招牌一面，驗收直接建卡在門市（使用中）；
 *   需求單：中山店要一台事務機與兩台螢幕，總務用「選卡出庫」把總部倉的卡配到中山店（列管卡、一般卡各一張出庫單）；
 *   盤點示範：一份「年末盤點」，範圍＝中山店＋示範總部倉庫，並標記幾件。
 */
const crypto = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');

const MARK = '[示範]';
const VENDOR_NAME = '大安辦公設備行';

function taxIdOk(t) {
  const w = [1, 2, 1, 2, 1, 2, 4, 1];
  let sum = 0;
  for (let i = 0; i < 8; i += 1) {
    const p = Number(t[i]) * w[i];
    sum += Math.floor(p / 10) + (p % 10);
  }
  return sum % 10 === 0 || (t[6] === '7' && (sum + 1) % 10 === 0);
}
function pickTaxId() {
  for (let n = 0; n < 1000; n += 1) {
    const t = String(91230000 + Math.floor(Math.random() * 9999));
    if (taxIdOk(t)) return t;
  }
  throw new Error('找不到可用統編');
}

const ok = (r, what) => { if (r.error) throw new Error(`${what} 失敗：${r.error.code || ''} ${r.error.message}`); return r.data; };
const key = () => crypto.randomUUID();

// 示範品號（品類 4 碼英文碼 → 品號資料）。brand／model 要填，因為 01／07 品類要求品牌型號。
const PARTS = [
  { cat: 'MONI', k: 'monitor', name: '24 吋液晶螢幕', unit: '台', brand: 'ASUS', model: 'VA24EHE', warranty: 36, loc: false },
  { cat: 'PRNT', k: 'printer', name: 'A4 黑白雷射印表機', unit: '台', brand: 'Brother', model: 'HL-L2375DW', warranty: 12, loc: false },
  { cat: 'PRNT', k: 'mfp', name: 'A3 彩色數位事務機', unit: '台', brand: 'Ricoh', model: 'IM C2010', warranty: 12, loc: false },
  { cat: 'TRAY', k: 'tray', name: '不鏽鋼藥盤', unit: '個', brand: '三協', model: 'T-30', loc: false },
  { cat: 'KEYS', k: 'key', name: '店面大門鑰匙', unit: '支', brand: '', model: '', loc: false },
  { cat: 'PAPR', k: 'paper', name: 'A4 影印紙 70 磅', unit: '包', brand: '', model: '', loc: true },
  { cat: 'LANC', k: 'lan', name: 'Cat6 網路線 2 公尺', unit: '條', brand: '', model: '', loc: true },
  { cat: 'AIRC', k: 'aircon', name: '變頻分離式冷氣 5 噸', unit: '台', brand: '大金', model: 'RXV-50', warranty: 60, loc: false },
  { cat: 'SIGN', k: 'sign', name: 'LED 發光招牌', unit: '面', brand: '光特', model: 'LS-180', warranty: 12, loc: false },
];

async function loginClient(env, email, password) {
  const c = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const l = await c.auth.signInWithPassword({ email, password });
  if (l.error) throw new Error(`示範帳號登入失敗（${email}）：${l.error.message}`);
  return c;
}
async function fn(client, name, args) {
  const r = await client.rpc(name, args);
  if (r.error) throw new Error(`${name} 呼叫失敗：${r.error.message}`);
  if (!r.data || r.data.ok !== true) throw new Error(`${name} 被拒絕：${JSON.stringify(r.data).slice(0, 600)}`);
  return r.data;
}
const taipeiDate = () => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return p;
};

async function seedFlow({ env, db, storeId, loc, accounts }) {
  const existing = ok(await db.from('ga_purchase_orders').select('id').like('notes', `${MARK}%`).limit(1), '查示範採購單');
  if (existing.length) { console.log('示範流程資料已存在（採購單有 [示範] 標記），略過；要重建請先 --rollback'); return; }

  const buyer = await loginClient(env, accounts.buyer.email, accounts.buyer.password);
  const boss = await loginClient(env, accounts.boss.email, accounts.boss.password);
  const ga = await loginClient(env, accounts.ga.email, accounts.ga.password);

  // 廠商
  let vendor = ok(await db.from('ga_vendors').select('id').eq('name', VENDOR_NAME).maybeSingle(), '查廠商');
  if (!vendor) vendor = ok(await db.from('ga_vendors').insert({ name: VENDOR_NAME, vendor_type: 'company', status: 'active', tax_id: pickTaxId(), payment_terms: '月結 30 天' }).select('id').single(), '建廠商');

  // 品號
  const cats = ok(await db.from('ga_item_categories').select('id,code').in('code', [...new Set(PARTS.map((p) => p.cat))]), '讀品類');
  const catId = Object.fromEntries(cats.map((c) => [c.code, c.id]));
  const part = {};
  for (const p of PARTS) {
    if (!catId[p.cat]) throw new Error(`DEV 找不到品類 ${p.cat}`);
    const code = ok(await db.rpc('ga_next_part_code', { p_item_category_id: catId[p.cat] }), `取品號 ${p.name}`);
    part[p.k] = ok(await db.from('ga_parts').insert({
      item_category_id: catId[p.cat], part_code: code, name: p.name, base_unit: p.unit, brand: p.brand || null, model: p.model || null,
      default_warranty_months: p.warranty || null, specs: {}, tags: [], is_active: true, notes: `${MARK} 手冊示範品號`,
    }).select('id,part_code,name').single(), `建品號 ${p.name}`);
    if (p.loc) ok(await db.from('ga_inventory_location_parts').insert({ location_id: loc.id, part_id: part[p.k].id }), `位置料件 ${p.name}`);
  }

  const mkPo = async (header, items) => {
    const r = await fn(buyer, 'ga_ws_po_create', { p_header: { notes: `${MARK} ${header.notes}`, vendor_id: vendor.id, receiving_location_id: loc.id }, p_items: items, p_create_key: key() });
    return r.data;
  };
  const act = async (client, po, action) => (await fn(client, 'ga_ws_po_action', { p_id: po.id, p_action: action, p_expected_updated_at: po.updated_at, p_note: null })).data;
  const approveAndOrder = async (po) => {
    let x = await act(buyer, po, 'submit');
    x = await act(boss, x, 'approve');
    return act(buyer, x, 'place_order');
  };
  const itemOf = (po, n) => po.items.find((i) => i.line_no === n).id;
  const line = (p, qty, price, extra = {}) => ({ part_id: p.id, quantity: qty, unit_price: price, ...extra });
  const recv = (po, lines) => fn(buyer, 'ga_ws_po_receive', { p_po_id: po.id, p_header: {}, p_lines: lines, p_key: key() });

  // 採購單一：總部倉一般入庫（卡品項建卡 IN_STOCK；03／04 進數量庫存）
  let po1 = await mkPoOrdered();
  async function mkPoOrdered() {
    const po = await mkPo({ notes: '總部倉年度設備與耗材補貨' }, [
      line(part.monitor, 3, 5200), line(part.printer, 2, 6800), line(part.tray, 4, 450), line(part.key, 6, 80), line(part.paper, 20, 120), line(part.lan, 10, 60),
    ]);
    return approveAndOrder(po);
  }
  const r1 = await recv(po1, [1, 2, 3, 4, 5, 6].map((n) => ({ po_item_id: itemOf(po1, n), delivered_qty: [3, 2, 4, 6, 20, 10][n - 1] })));
  console.log(`採購單一 ${po1.po_no} 驗收入庫：建卡 ${r1.cards_created} 張`);

  // 採購單二：單價達列管門檻的事務機（含稅 ≥ 20,000）
  let po2 = await mkPo({ notes: '總部倉新購事務機（列管）' }, [line(part.mfp, 2, 28000)]);
  po2 = await approveAndOrder(po2);
  const r2 = await recv(po2, [{ po_item_id: itemOf(po2, 1), delivered_qty: 2 }]);
  console.log(`採購單二 ${po2.po_no} 驗收入庫：建卡 ${r2.cards_created} 張（列管）`);

  // 採購單三：直送中山店（冷氣列帳、招牌）
  let po3 = await mkPo({ notes: '中山店新店裝修：冷氣與招牌' }, [
    line(part.aircon, 2, 85000, { fulfil_mode: 'DIRECT_ASSET', target_store_id: storeId }),
    line(part.sign, 1, 60000, { fulfil_mode: 'DIRECT_ASSET', target_store_id: storeId }),
  ]);
  po3 = await approveAndOrder(po3);
  const r3 = await recv(po3, [{ po_item_id: itemOf(po3, 1), delivered_qty: 2 }, { po_item_id: itemOf(po3, 2), delivered_qty: 1 }]);
  console.log(`採購單三 ${po3.po_no} 直送門市：建卡 ${r3.cards_created} 張（列帳／列管）`);
  // 第二批 G：直送門市的卡先標「待門市確認」（暫掛庫存中）。示範資料直接視為店長已確認，後面的盤點示範才會納入這些卡。
  ok(await db.from('ga_po_delivery_confirmations').update({ status: 'CONFIRMED', confirmed_at: new Date().toISOString() }).eq('po_id', po3.id), '示範資料確認收貨');
  ok(await db.from('ga_equipment').update({ status: 'ACTIVE' }).eq('source_purchase_order_id', po3.id).eq('status', 'IN_STOCK'), '示範設備卡轉使用中');

  // 需求單 + 選卡出庫
  const sm = accounts.sm;
  const issue = async (title, partRow, qty) => {
    const req = ok(await db.from('ga_service_requests').insert({
      store_id: storeId, created_by: sm.id, request_type: 'PURCHASE_SUPPLEMENT', title, description: `${MARK} 手冊示範需求單`, resource_type: 'PART',
      part_id: partRow.id, desired_quantity: qty, desired_unit: '台', main_status: 'ACCEPTED', intake_route: 'STOCK_ISSUE',
    }).select('id').single(), `建需求單 ${title}`);
    const cards = ok(await db.from('ga_equipment').select('id,asset_code').eq('part_id', partRow.id).eq('status', 'IN_STOCK').eq('inventory_location_id', loc.id).is('deleted_at', null).order('asset_code').limit(qty), '找庫存卡');
    if (cards.length < qty) throw new Error(`總部倉的 ${partRow.name} 庫存卡不足`);
    const r = await fn(buyer, 'ga_ws_req_card_issue', { p_id: req.id, p_equipment_ids: cards.map((c) => c.id), p_substitute_reason: null, p_notes: null, p_key: key() });
    console.log(`需求單「${title}」選卡出庫：${cards.map((c) => c.asset_code).join('、')}`);
    return r;
  };
  await issue('中山店新增一台事務機', part.mfp, 1);
  await issue('中山店櫃台增購兩台螢幕', part.monitor, 2);

  // 盤點示範
  const plan = await fn(ga, 'ga_ws_stocktake_create', { p_payload: { name: '2026 年末資產盤點', stocktake_type: 'FULL', base_date: taipeiDate(), note: `${MARK} 手冊示範盤點`, scopes: [{ kind: 'STORE', id: storeId }, { kind: 'LOCATION', id: loc.id }] } });
  console.log(`盤點計畫 ${plan.data.plan_no}：設備 ${plan.data.equipment_count} 件、數量品項 ${plan.data.quantity_count} 項`);

  // 摘要
  const eq = ok(await db.from('ga_equipment').select('asset_code,name,status,store_id,property_type,property_no').or(`store_id.eq.${storeId},inventory_location_id.eq.${loc.id}`).is('deleted_at', null).order('asset_code'), '讀示範卡');
  const sum = {};
  for (const e of eq) {
    const k = `${e.store_id ? '中山店' : '總部倉'}／${e.status}／${e.property_type || '無財產編號'}`;
    sum[k] = (sum[k] || 0) + 1;
  }
  console.log('示範設備卡分布：' + JSON.stringify(sum));
  return { pos: [po1.po_no, po2.po_no, po3.po_no], plan: plan.data.plan_no };
}

// 清除用的 SQL 片段：塞進 seed-ga-stocktake-demo-dev.cjs 的 rollbackSql()／verifySql()
const SCOPE_DECL = `
  v_dpo uuid[]; v_dreq uuid[]; v_dparts uuid[]; v_cis uuid[]; v_dbal uuid[];`;
const SCOPE_COMPUTE = `
  v_dpo := ARRAY(SELECT id FROM ga_purchase_orders WHERE notes LIKE '[示範]%' OR vendor_id IN (SELECT id FROM ga_vendors WHERE name = '大安辦公設備行'));
  v_dreq := ARRAY(SELECT id FROM ga_service_requests WHERE store_id = ANY (v_store) OR description LIKE '[示範]%');
  v_dparts := ARRAY(SELECT id FROM ga_parts WHERE notes LIKE '[示範]%');`;
const RB_PRE = `
  -- 示範流程資料（採購、選卡出庫）：先清選卡出庫單、需求單、卡事件，之後才能刪設備
  v_cis := ARRAY(SELECT id FROM ga_card_issues WHERE request_id = ANY (v_dreq));
  DELETE FROM ga_card_issue_items WHERE issue_id = ANY (v_cis) OR equipment_id = ANY (v_eq);
  DELETE FROM ga_card_issues WHERE id = ANY (v_cis);
  DELETE FROM ga_service_requests WHERE id = ANY (v_dreq);
  ALTER TABLE ga_asset_events DISABLE TRIGGER trg_ga_asset_events_immutable;
  DELETE FROM ga_asset_events WHERE asset_id = ANY (v_eq);
  ALTER TABLE ga_asset_events ENABLE TRIGGER trg_ga_asset_events_immutable;
  -- 設備轉移單（手冊示範：退回倉庫、設施轉門市）：照片會連帶刪除
  DELETE FROM ga_asset_transfers WHERE asset_id = ANY (v_eq) OR from_store_id = ANY (v_store) OR to_store_id = ANY (v_store);`;
const RB_POST = `
  -- 示範流程資料：採購單（連驗收）、庫存、品號、廠商
  ALTER TABLE ga_purchase_order_events DISABLE TRIGGER trg_ga_po_events_immutable;
  DELETE FROM ga_purchase_orders WHERE id = ANY (v_dpo);
  ALTER TABLE ga_purchase_order_events ENABLE TRIGGER trg_ga_po_events_immutable;
  v_dbal := ARRAY(SELECT id FROM ga_inventory_balances WHERE part_id = ANY (v_dparts) OR location_id = ANY (v_loc));
  DELETE FROM ga_inventory_holding_events WHERE balance_id = ANY (v_dbal);
  DELETE FROM ga_inventory_holding_allocations WHERE balance_id = ANY (v_dbal);
  DELETE FROM ga_inventory_balances WHERE id = ANY (v_dbal);
  DELETE FROM ga_inventory_location_parts WHERE part_id = ANY (v_dparts) OR location_id = ANY (v_loc);
  ALTER TABLE ga_inventory_transactions DISABLE TRIGGER trg_ga_inventory_transactions_immutable;
  DELETE FROM ga_inventory_transactions WHERE part_id = ANY (v_dparts) OR location_id = ANY (v_loc);
  ALTER TABLE ga_inventory_transactions ENABLE TRIGGER trg_ga_inventory_transactions_immutable;
  DELETE FROM ga_part_label_images WHERE part_id = ANY (v_dparts);
  DELETE FROM ga_parts WHERE id = ANY (v_dparts);
  DELETE FROM ga_vendors v WHERE v.name = '${VENDOR_NAME}' AND NOT EXISTS (SELECT 1 FROM ga_purchase_orders o WHERE o.vendor_id = v.id);
  DELETE FROM ga_card_no_seq s USING ga_item_categories ic WHERE ic.id = s.item_category_id
     AND NOT EXISTS (SELECT 1 FROM ga_equipment e WHERE e.asset_code LIKE ic.code || to_char(s.acquired_on, 'YYYYMMDD') || '%');`;
const VERIFY_EXTRA = `
    '示範採購單', cardinality(v_dpo), '示範需求單', cardinality(v_dreq), '示範品號(備註[示範])', cardinality(v_dparts),
    '示範廠商', (SELECT count(*) FROM ga_vendors WHERE name = '${VENDOR_NAME}'),`;

module.exports = { seedFlow, SCOPE_DECL, SCOPE_COMPUTE, RB_PRE, RB_POST, VERIFY_EXTRA, MARK };
