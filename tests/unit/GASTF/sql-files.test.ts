import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261205120000_ga_stocktake_followup';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/106_ga_stocktake_followup';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];
const md5 = (t: string) => crypto.createHash('md5').update(t.replace(/\r/g, '')).digest('hex');
/** 取出某個函式 $fn$ ... $fn$ 之間的本文（與資料庫 prosrc 相同） */
function bodyOf(sql: string, fn: string) {
  const i = sql.indexOf(`FUNCTION public.${fn}(`);
  expect(i, fn).toBeGreaterThan(-1);
  const a = sql.indexOf('$fn$', i) + 4;
  return sql.slice(a, sql.indexOf('$fn$', a));
}
const ORIG_TRANSITION = '7b0144ca86f85b0db245baa3a0f1de3f';
const ORIG_DEFAULT = 'c24337f86659c9f14b7afa35a3d8f3b0';

describe('106 盤點後續 SQL 檔', () => {
  it('五個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('不動被保護的函式與取號：收貨、配發、asset_code 取號、序號表、設備資料表', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_(receive|dispatch)/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
      expect(t, f).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
      expect(t, f).not.toMatch(/ALTER TABLE public\.ga_equipment\b/i);
      expect(t, f).not.toMatch(/INSERT INTO public\.(permissions|role_permissions)/i);
    }
  });
  it('正式區檔與 DEV 檔的本體一致（只差檔頭）', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${PROD}.sql`))).toBe(body(read(`${DEV}.sql`)));
    expect(body(read(`${PROD}.rollback.sql`))).toBe(body(read(`${DEV}.rollback.sql`)));
  });
  it('原版 md5 與 102 補丁裡的函式本文一致，守衛接受原版與 106 版', () => {
    const s102 = read('docs/vue-workspace/parity-plan/m9-sql/102_ga_stocktake.sql');
    expect(md5(bodyOf(s102, 'ga_ws_stocktake_transition'))).toBe(ORIG_TRANSITION);
    expect(md5(bodyOf(s102, 'ga_stocktake_default_disposition'))).toBe(ORIG_DEFAULT);
    const t = read(`${PROD}.sql`);
    const newTransition = md5(bodyOf(t, 'ga_ws_stocktake_transition'));
    const newDefault = md5(bodyOf(t, 'ga_stocktake_default_disposition'));
    expect(newTransition).not.toBe(ORIG_TRANSITION);
    expect(newDefault).not.toBe(ORIG_DEFAULT);
    expect(t).toMatch(new RegExp(`NOT IN \\('${ORIG_TRANSITION}', '${newTransition}'\\)`));
    expect(t).toMatch(new RegExp(`NOT IN \\('${ORIG_DEFAULT}', '${newDefault}'\\)`));
    expect(t).toMatch(/md5\(replace\(prosrc, E'\\r', ''\)\)/);
    expect(t).toContain('不是原版也不是 106 版');
    // 驗證檔寫的 md5 也是這兩個新值
    const v = read(`${PROD}.verify.sql`);
    expect(v).toContain(newTransition);
    expect(v).toContain(newDefault);
  });
  it('還原檔守衛資料存在、換回原版函式（md5 與原版一致）、把事件類型檢查換回舊版', () => {
    const t = read(`${PROD}.rollback.sql`);
    expect(md5(bodyOf(t, 'ga_ws_stocktake_transition'))).toBe(ORIG_TRANSITION);
    expect(md5(bodyOf(t, 'ga_stocktake_default_disposition'))).toBe(ORIG_DEFAULT);
    expect(t).toContain("v_md NOT IN ('7b0144ca86f85b0db245baa3a0f1de3f', 'd4d0e1146f976bedac5f74bf257c7981')");
    expect(t).toContain("v_md NOT IN ('c24337f86659c9f14b7afa35a3d8f3b0', '075745a307798afc5821621047a4b566')");
    expect(t).toContain('已有補建卡待辦資料，不能還原');
    expect(t).toContain('DROP TABLE IF EXISTS public.ga_stocktake_card_todos');
    expect(t).toContain('DROP FUNCTION IF EXISTS public.ga_ws_stocktake_card_todo_complete(uuid, uuid)');
    expect(t).toContain('DROP FUNCTION IF EXISTS public.ga_ws_stocktake_card_todo_cancel(uuid, text)');
    // 表不存在時也能重複還原：不能在 IF 條件裡直接引用該表
    expect(t).not.toMatch(/IF [^\n]*EXISTS \(SELECT 1 FROM public\.ga_stocktake_card_todos\)/);
    expect(t).not.toMatch(/CARD_TODO_DONE'\)\)\s*;\s*\n\s*END IF;\s*\nEND \$\$;\s*\nDROP/);
  });
  it('核准：盤虧或轉報廢呼叫 ga_scrap_create_draft（來源 STOCKTAKE＋計畫 id、原因帶計畫號），補建卡寫入待辦表', () => {
    const body = bodyOf(read(`${PROD}.sql`), 'ga_ws_stocktake_transition');
    expect(body).toContain("public.ga_scrap_create_draft(ARRAY[i.equipment_id], v_reason, v_uid, 'STOCKTAKE', pl.id)");
    expect(body).toContain("'盤點計畫 ' || pl.plan_no");
    expect(body).toContain('INSERT INTO public.ga_stocktake_card_todos');
    expect(body).toContain('ON CONFLICT (item_id) DO NOTHING');
    // 回傳與核准事件都帶新的統計
    expect((body.match(/'scrap_drafts', v_scrap_made/g) || []).length).toBeGreaterThanOrEqual(2);
    expect((body.match(/'card_todos', v_cards/g) || []).length).toBeGreaterThanOrEqual(2);
    // 沒有改動數量調整與更新設備資料的既有邏輯
    expect(body).toContain("ga_post_inventory_transaction(CASE WHEN v_delta > 0 THEN 'ADJUST_IN' ELSE 'ADJUST_OUT' END");
    expect(body).toContain("v_disp = 'UPDATE_RECORD' AND i.item_kind = 'EQUIPMENT'");
  });
  it('盤虧設備預設處理改為轉報廢；盤盈清冊外仍是補建卡', () => {
    const t = bodyOf(read(`${PROD}.sql`), 'ga_stocktake_default_disposition');
    expect(t).toContain("WHEN p_tags && ARRAY['MISSING'] THEN 'SCRAP'");
    expect(t).toContain("WHEN p_kind = 'SURPLUS' THEN CASE WHEN p_has_equipment THEN 'NONE' ELSE 'ADD_CARD' END");
  });
  it('補建卡待辦表：欄位、狀態檢查、一個盤點項目一筆、RLS 只給 service_role', () => {
    const t = read(`${PROD}.sql`);
    for (const c of ['plan_id', 'item_id', 'item_name', 'place_text', 'scan_info', 'status', 'equipment_id', 'done_at', 'canceled_reason']) expect(t, c).toContain(c);
    expect(t).toContain("CHECK (status IN ('OPEN', 'DONE', 'CANCELLED'))");
    expect(t).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_stocktake_card_todos_item ON public.ga_stocktake_card_todos (item_id)');
    expect(t).toContain('ALTER TABLE public.ga_stocktake_card_todos ENABLE ROW LEVEL SECURITY');
    expect(t).toContain('REVOKE ALL ON public.ga_stocktake_card_todos FROM PUBLIC, anon, authenticated');
    expect(t).toContain('GRANT ALL ON public.ga_stocktake_card_todos TO service_role');
    expect(t).toContain("'CARD_TODO_DONE', 'CARD_TODO_CANCELED'");
  });
  it('結案要財產管理權限、取消要原因且限 300 字；兩個函式只授權給登入者與 service_role', () => {
    const t = read(`${PROD}.sql`);
    const done = bodyOf(t, 'ga_ws_stocktake_card_todo_complete');
    expect(done).toContain("has_permission(v_uid, 'general_affairs.property.manage')");
    expect(done).toContain('e.created_at < t.created_at');
    const cancel = bodyOf(t, 'ga_ws_stocktake_card_todo_cancel');
    expect(cancel).toContain("has_permission(v_uid, 'general_affairs.stocktake.manage')");
    expect(cancel).toContain("has_permission(v_uid, 'general_affairs.property.manage')");
    expect(cancel).toContain('取消請填原因');
    expect(cancel).toContain('char_length(v_reason) > 300');
    expect(t).toContain('REVOKE ALL ON FUNCTION public.ga_ws_stocktake_card_todo_complete(uuid, uuid), public.ga_ws_stocktake_card_todo_cancel(uuid, text) FROM PUBLIC, anon');
    expect(t).toContain('TO authenticated, service_role');
  });
  it('前置守衛要求 102 與 104 已套用，且全部操作在同一個交易', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('請先套用 102_ga_stocktake');
    expect(t).toContain('請先套用 104_ga_hq_transfer_scrap');
    expect((t.match(/^BEGIN;$/gm) || []).length).toBe(1);
    expect((t.match(/^COMMIT;$/gm) || []).length).toBe(1);
  });
  it('驗證檔只有 SELECT，沒有任何寫入', () => {
    const v = read(`${PROD}.verify.sql`);
    expect(v).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE)\b\s/i);
    expect((v.match(/^SELECT|^UNION ALL SELECT/gm) || []).length).toBeGreaterThanOrEqual(10);
  });
  it('DEV 整合驗證 SQL 與執行腳本存在，且有環境守衛', () => {
    expect(read('tests/integration/GASTF.stocktake-followup.sql')).toContain('GASTF_RESULT');
    const s = read('scripts/check-ga-stocktake-followup-dev.cjs');
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain("startsWith(\"mjpd\")");
    const a = read('scripts/apply-workspace-ga-stocktake-followup-dev.cjs');
    expect(a).toContain('assertDevEnvironment');
    expect(a).toContain('20261205120000_ga_stocktake_followup');
  });
});

describe('盤點後續 API 與畫面串接（原始碼檢查）', () => {
  it('盤點 API 有補建卡待辦的讀取、取消、結案路由，並檢查權限', () => {
    const t = read('lib/workspace/general-affairs/stocktakes.ts');
    expect(t).toContain('a === "card-todos" && !b && m === "GET"');
    expect(t).toContain('a === "card-todos" && b && c === "cancel" && m === "POST"');
    expect(t).toContain('a === "card-todos" && b && c === "complete" && m === "POST"');
    expect(t).toContain('"ga_ws_stocktake_card_todo_cancel"');
    expect(t).toContain('"ga_ws_stocktake_card_todo_complete"');
    // card-todos 的路由必須在通用的 GET /:id 之前
    expect(t.indexOf('a === "card-todos" && !b')).toBeLessThan(t.indexOf('if (a && !b && m === "GET") return one'));
  });
  it('期初建檔單筆新增接受 stocktakeTodoId，建好後結案；預檢不結案', () => {
    const t = read('lib/workspace/general-affairs/property-import.ts');
    expect(t).toContain('b.stocktakeTodoId');
    expect(t).toContain('ga_ws_stocktake_card_todo_complete');
    expect(t).toContain('todoId && !dryRun');
    expect(t).toContain("specs->>property_import_batch_id");
  });
  it('報廢單詳情帶出盤點來源，畫面顯示來源', () => {
    expect(read('lib/workspace/general-affairs/equipment-scraps.ts')).toContain('source_type === "STOCKTAKE"');
    expect(read('vue-workspace/src/components/ga/EquipmentScrapDetailDialog.vue')).toContain('data-testid="scrap-source"');
  });
});
