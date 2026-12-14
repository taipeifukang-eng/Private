import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BADGE_MENUS, BADGE_MENU_KIND, HOME_ITEMS, HOME_ITEM_KEYS, MENU_PAYLOAD, homeTotal } from '@/lib/workspace/general-affairs/home-rules';
import { DUE_SOURCES } from '@/lib/workspace/general-affairs/due-board-rules';
import { WORKSPACE_TAB_KINDS } from '@/lib/workspace/page-kinds';

// 第二批首頁整合（補丁 147）：E→F→G 一次疊加。檢查 SQL 檔結構（守衛、備份、只替換三支函式、不含金額與廠商）與 home-rules 對照。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r/g, '');
const DEV = read('supabase/workspace-dev/20261209130000_ga_p1_home_due_wo_po.sql');
const DEV_RB = read('supabase/workspace-dev/20261209130000_ga_p1_home_due_wo_po.rollback.sql');
const PROD = read('docs/vue-workspace/parity-plan/m9-sql/147_ga_p1_home_due_wo_po.sql');
const PROD_RB = read('docs/vue-workspace/parity-plan/m9-sql/147_ga_p1_home_due_wo_po.rollback.sql');
const VERIFY = read('docs/vue-workspace/parity-plan/m9-sql/147_ga_p1_home_due_wo_po.verify.sql');
const NEW_KEYS = ['due_contract', 'due_warranty', 'due_life', 'wo_overdue', 'wo_cost_missing', 'wo_pay_pending', 'store_receive', 'receive_proxy_due', 'receive_reported'] as const;
const stripHeader = (s: string) => s.slice(s.indexOf('BEGIN;'));

describe('SQL 檔：只替換三支首頁函式，守衛與備份齊全', () => {
  it('DEV 遷移與正式區補丁 147 內容相同（只差檔頭說明）', () => {
    expect(stripHeader(PROD)).toBe(stripHeader(DEV));
    expect(stripHeader(PROD_RB)).toBe(stripHeader(DEV_RB));
  });
  it('只有三支 CREATE OR REPLACE：ga_hm_counts、ga_ws_home_summary、ga_ws_home_badges；全檔在一個交易內', () => {
    const fns = [...DEV.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map((m) => m[1]);
    expect(fns).toEqual(['ga_hm_counts', 'ga_ws_home_summary', 'ga_ws_home_badges']);
    expect(DEV.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(DEV).not.toMatch(/\b(DROP|ALTER TABLE|CREATE TABLE|DELETE FROM|UPDATE public)\b/);
  });
  it('三支函式都有 md5 守衛（接受 GAP1C 現行版本）、備份鍵 ga_p1h:、已含 GAP1H 者略過', () => {
    for (const md5 of ['3925e012e1f55eb33de6fd7f63548eff', '3be7801c7ae0f7e12afc393fd794e1ec', '91217bdcd421a1e5d4fd75b8934708bf']) expect(DEV).toContain(md5);
    expect(DEV).toContain("'ga_p1h:' || r.nm");
    expect(DEV).toContain("position('GAP1H' IN v_src) = 0");
    expect((DEV.match(/\/\* GAP1H \*\//g) || []).length).toBe(3);
    for (const fn of ['ga_due_scope()', 'ga_due_items(integer)', 'ga_wo_claimable_rows(uuid[],uuid,uuid,text,integer)', 'ga_ws_home_receive_count()', 'ga_po_is_confirmer(uuid)']) expect(DEV).toContain(fn);
  });
  it('rollback 只用備份還原並清掉備份，找不到備份就中止', () => {
    expect(DEV_RB).toContain("LIKE 'ga_p1h:%'");
    expect(DEV_RB).toContain('EXECUTE r.definition');
    expect(DEV_RB).toContain('RAISE EXCEPTION');
  });
  it('九個新鍵都寫進 ga_hm_counts 與 ga_ws_home_summary；日期用 ga_po_today()，不用 CURRENT_DATE', () => {
    for (const k of NEW_KEYS) {
      expect(DEV, k).toContain(`'${k}'`);
      expect(VERIFY, k).toContain(k);
    }
    expect(DEV).not.toMatch(/CURRENT_DATE|current_date|now\(\)::date/);
    expect(DEV).toContain('ga_po_today()');
  });
  it('既有計數段完全沒被改寫（原有鍵與述詞都還在）', () => {
    for (const s of ["ga_att_request_intake(main_status)", "ga_vd_contract_due(status, contract_required, contract_end_date)", "ga_pay_unclaimed_po_ids(v_tol)", "ga_pay_stale_draft_ids()", "public.ga_wo_focus(status, progress_stage) = 'store_rejected'", "status IN ('PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED')"]) expect(DEV, s).toContain(s);
  });
  it('合約格取代規則：有 due_contract 才隱藏舊 contract_due 項目，合計不重複計入', () => {
    expect(DEV).toContain("IF v_c ? 'contract_due' AND NOT (v_c ? 'due_contract') THEN");
    expect(DEV.split("v_c - 'po_menu' - 'contract_due'").length - 1).toBe(2); // summary 與 badges 各一處
  });
  it('F、G 項目的 top 不含金額與廠商欄位', () => {
    const f = DEV.slice(DEV.indexOf('GAP1H-F：工單三項'), DEV.indexOf('GAP1H-G：收貨確認'));
    const g = DEV.slice(DEV.indexOf('GAP1H-G：收貨確認'), DEV.indexOf("SELECT COALESCE(sum(value::integer), 0) INTO v_total"));
    for (const seg of [f, g]) for (const bad of ['amount_total', 'amount_untaxed', 'tax_amount', 'vendor_name', 'vendor_id', 'unit_price', 'total_amount']) expect(seg, bad).not.toContain(bad);
  });
  it('權限判斷用既有函式：逾期＝ga_wo_can_update、待補＝ga_wo_cost_manage、待轉請款＝金額檢視且請款管理、收貨＝入口開關＋確認人或採購評估管理', () => {
    expect(DEV).toContain('IF public.ga_wo_can_update(v_uid) THEN');
    expect(DEV).toContain('IF public.ga_wo_cost_manage(v_uid) THEN');
    expect(DEV).toContain('IF public.ga_wo_cost_side(v_uid) AND public.ga_pay_can_manage(v_uid) THEN');
    expect(DEV).toContain("has_permission(v_uid, 'general_affairs.service_center.access'), false) AND COALESCE(public.ga_po_is_confirmer(v_uid), false)");
    expect(DEV).toContain("has_permission(v_uid, 'general_affairs.purchase_review.manage')");
  });
});

describe('home-rules 對照', () => {
  it('新鍵都登錄、選單與頁面 kind 正確', () => {
    for (const k of NEW_KEYS) expect(HOME_ITEM_KEYS).toContain(k);
    expect(HOME_ITEM_KEYS).toHaveLength(21);
    for (const k of NEW_KEYS) {
      const d = HOME_ITEMS[k];
      expect(BADGE_MENUS, k).toContain(d.menu);
      expect(WORKSPACE_TAB_KINDS, k).toContain(d.kind);
    }
    expect(BADGE_MENU_KIND.due_board).toBe('ga-due-board');
    expect(BADGE_MENU_KIND.po_receive).toBe('ga-po-receive');
    expect(BADGE_MENU_KIND.po_delivery).toBe('ga-po-delivery');
    expect(MENU_PAYLOAD.due_board).toBeUndefined();
  });
  it('到期提醒三格帶來源與 within30，來源都是看板認得的來源', () => {
    expect(HOME_ITEMS.due_contract.payload).toEqual({ source: 'VENDOR_CONTRACT', range: 'within30' });
    expect(HOME_ITEMS.due_warranty.payload).toEqual({ source: 'EQUIPMENT_WARRANTY', range: 'within30' });
    expect(HOME_ITEMS.due_life.payload).toEqual({ source: 'EQUIPMENT_LIFE', range: 'within30' });
    for (const k of ['due_contract', 'due_warranty', 'due_life'] as const) expect(DUE_SOURCES as readonly string[]).toContain((HOME_ITEMS[k].payload as { source: string }).source);
  });
  it('工單三項點進去的篩選與 F 組頁面一致；待轉請款開工單維修費請款頁', () => {
    expect(HOME_ITEMS.wo_overdue.payload).toEqual({ attention: 'overdue' });
    expect(HOME_ITEMS.wo_cost_missing.payload).toEqual({ attention: 'cost_missing' });
    expect(HOME_ITEMS.wo_pay_pending).toMatchObject({ kind: 'ga-payment-request-edit', payload: { source: 'WORK_ORDER' } });
    expect(HOME_ITEMS.wo_store_rejected.payload).toEqual({ attention: 'store_rejected' }); // 第一批不變
  });
  it('首頁合計：有 due_contract 時不重複計 contract_due', () => {
    expect(homeTotal({ contract_due: 3, due_contract: 3, wo_overdue: 2 })).toBe(5);
    expect(homeTotal({ contract_due: 3, wo_overdue: 2 })).toBe(5);
  });
});
