import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// 總務整併第二批地基（M1＝補丁 112、M2＝補丁 113、M3＝補丁 114、M4＝補丁 115）的 SQL 檔靜態檢查：檔案成對、守衛、md5 與函式本文一致、關鍵行為字串、套用腳本環境守衛。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const md5 = (s: string) => crypto.createHash('md5').update(s.replace(/\r/g, '')).digest('hex');

const M = [
  { name: 'M1', dev: 'supabase/workspace-dev/20261207100000_ga_b2_foundation', prod: 'docs/vue-workspace/parity-plan/m9-sql/112_ga_b2_foundation', script: 'scripts/apply-workspace-ga-b2-foundation-dev.cjs', replaced: 3, created: 5 },
  { name: 'M2', dev: 'supabase/workspace-dev/20261207110000_ga_b2_card_from_part', prod: 'docs/vue-workspace/parity-plan/m9-sql/113_ga_b2_card_from_part', script: 'scripts/apply-workspace-ga-b2-card-from-part-dev.cjs', replaced: 18, created: 3 },
  { name: 'M3', dev: 'supabase/workspace-dev/20261207120000_ga_b2_req_card_issue', prod: 'docs/vue-workspace/parity-plan/m9-sql/114_ga_b2_req_card_issue', script: 'scripts/apply-workspace-ga-b2-req-card-issue-dev.cjs', replaced: 2, created: 5 },
  { name: 'M4', dev: 'supabase/workspace-dev/20261207130000_ga_b2_opening_import_v3', prod: 'docs/vue-workspace/parity-plan/m9-sql/115_ga_b2_opening_import_v3', script: 'scripts/apply-workspace-ga-b2-opening-import-v3-dev.cjs', replaced: 2, created: 0 },
];
const PRECHECK = 'docs/vue-workspace/parity-plan/m9-sql/112-113_precheck.readonly.sql';
const PRECHECK2 = 'docs/vue-workspace/parity-plan/m9-sql/114-115_precheck.readonly.sql';
const WRITE = /^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|CALL|DO)\b/im;
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

/** 取出檔內所有 CREATE OR REPLACE FUNCTION ... AS $function$ 本文，回傳 { 函式名: 本文 md5 }。 */
function functionBodies(sql: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /CREATE OR REPLACE FUNCTION public\.(\w+)\(([\s\S]*?)AS \$function\$([\s\S]*?)\$function\$/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) out[m[1]] = md5(m[3]);
  return out;
}

describe.each(M)('GAB2 $name SQL 檔', (m) => {
  const FILES = [`${m.dev}.sql`, `${m.dev}.rollback.sql`, `${m.prod}.sql`, `${m.prod}.rollback.sql`, `${m.prod}.verify.sql`];
  it('五個檔案都存在、LF、無 NUL；套用腳本有環境守衛與 rollback 開關', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(200);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
    const s = read(m.script);
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('--rollback');
    expect(s).toContain(path.basename(m.dev));
  });
  it('正式區 .sql 與 DEV 檔的本體一致（只差檔頭註解），rollback 也一致', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${m.prod}.sql`))).toBe(body(read(`${m.dev}.sql`)));
    expect(body(read(`${m.prod}.rollback.sql`))).toBe(body(read(`${m.dev}.rollback.sql`)));
  });
  it('交易包起來、鎖逾時、前置守衛與 md5 守衛（接受前一版與本版）、備份', () => {
    const t = read(`${m.dev}.sql`);
    expect(t).toMatch(/BEGIN;\nSET LOCAL lock_timeout = '10s';/);
    expect(t.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(t).toContain('Missing prerequisite');
    expect((t.match(/md5\(replace\(prosrc, E'\\r', ''\)\) INTO v/g) || []).length).toBe(m.replaced);
    expect((t.match(/NOT IN \(/g) || []).length).toBeGreaterThanOrEqual(m.replaced);
    expect((t.match(/INSERT INTO public\.ga_m7m8_function_backups/g) || []).length).toBe(m.replaced);
    expect(t).toContain("'ga_b2:");
  });
  it('守衛與 verify 裡的「本版 md5」＝檔內函式本文實際 md5', () => {
    const t = read(`${m.dev}.sql`);
    const v = read(`${m.prod}.verify.sql`);
    const bodies = functionBodies(t);
    expect(Object.keys(bodies).length).toBe(m.replaced + m.created);
    for (const [fn, h] of Object.entries(bodies)) {
      // 被替換的既有函式才有 md5 守衛；新函式只在 verify 驗證。
      if (t.includes(`to_regprocedure('public.${fn}(`) && t.includes(`'${fn} 不是預期版本`)) expect(t, `${fn} 的 md5 沒出現在守衛`).toContain(`'${h}'`);
      expect(v, `${fn} 的 md5 沒出現在 verify`).toContain(`'${h}'`);
    }
  });
  it('rollback：用備份還原、已有資料就中止、可重複', () => {
    const r = read(`${m.dev}.rollback.sql`);
    expect(r).toContain('ga_m7m8_function_backups');
    expect(r).toContain('RAISE EXCEPTION');
    if (m.name === 'M1' || m.name === 'M2') expect(r).toContain('IN_STOCK');
    expect(r.trimEnd().endsWith('COMMIT;')).toBe(true);
  });
  it('verify 只讀（只有 SELECT）、每列回 ok', () => {
    const v = code(read(`${m.prod}.verify.sql`));
    expect(v).not.toMatch(WRITE);
    expect(v).toContain('AS ok');
  });
});

describe('GAB2 M1 內容（112）', () => {
  const t = read('supabase/workspace-dev/20261207100000_ga_b2_foundation.sql');
  it('品類 4 旗標、07 設施與 4 品類、IN_STOCK、事件類型、category_id 可空', () => {
    for (const c of ['requires_brand', 'requires_model', 'requires_serial_number', 'requires_warranty']) expect(t).toContain(`ADD COLUMN IF NOT EXISTS ${c} boolean NOT NULL DEFAULT false`);
    expect(t).toContain("('07', '設施', 7)");
    for (const c of ['SIGN', 'AIRC', 'CNTR', 'RENO']) expect(t).toContain(`'07', '${c}'`);
    expect(t).toContain("'IN_STOCK'::text");
    expect(t).toContain("'CARD_CREATED'::text");
    expect(t).toContain("'CARD_ISSUED'::text");
    expect(t).toContain('ALTER TABLE public.ga_equipment ALTER COLUMN category_id DROP NOT NULL');
    expect(t).toContain('管理分類是固定的 7 筆');
  });
  it('ga_item_needs_card 納入 07；ga_next_card_no：advisory lock、掃最大值、999 上限、台北日、只給 service_role', () => {
    expect(t).toContain("p_mgmt_code IN ('01', '02', '06', '07') THEN true");
    expect(t).toContain("hashtextextended('ga_card:'");
    expect(t).toContain("'Asia/Taipei'");
    expect(t).toContain('CARD_NO_LIMIT');
    expect(t).toContain('v_next > 999');
    expect(t).toContain('GRANT EXECUTE ON FUNCTION public.ga_next_card_no(uuid, date) TO service_role');
    expect(t).toMatch(/REVOKE ALL ON FUNCTION public\.ga_next_card_no\(uuid, date\) FROM PUBLIC, anon, authenticated/);
    expect(t).toContain('ga_part_needs_card');
  });
  it('貼標範例圖：同桶、路徑限制在 parts/{id}/label-position/、只給 SELECT、權限 item_master.manage', () => {
    expect(t).toContain("storage_bucket = 'general-affairs-attachments'");
    expect(t).toContain("'parts/' || p_id::text || '/label-position/'");
    expect(t).toContain('GRANT SELECT ON public.ga_part_label_images TO authenticated');
    expect(t).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)/);
    expect(t).toContain("has_permission(v_uid, 'general_affairs.item_master.manage')");
  });
  it('不新增權限碼、不動舊卡號函式與序號表', () => {
    expect(t).not.toMatch(/INSERT INTO (public\.)?permissions/i);
    expect(t).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
    expect(t).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
  });
});

describe('GAB2 M2 內容（113）', () => {
  const t = read('supabase/workspace-dev/20261207110000_ga_b2_card_from_part.sql');
  const bodies = (fn: string) => {
    const m = t.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(([\\s\\S]*?)AS \\$function\\$([\\s\\S]*?)\\$function\\$`));
    expect(m, fn).not.toBeNull();
    return m![2];
  };
  it('ga_validate_equipment：由品號帶出，不再讀舊設備分類與舊卡號函式', () => {
    const b = bodies('ga_validate_equipment');
    expect(b).toContain('ga_next_card_no');
    expect(b).toContain("'IN_STOCK'");
    expect(b).not.toContain('ga_equipment_categories');
    expect(b).not.toContain('ga_next_equipment_asset_code');
    expect(b).not.toContain('ga_equipment_templates');
  });
  it('ga_ws_po_receive：入庫即建卡，不再用範本與 ga_po_make_equipment', () => {
    const b = bodies('ga_ws_po_receive');
    expect(b).toContain('ga_po_make_card');
    expect(b).toContain('DIRECT_NOT_CARD');
    expect(b).toContain('cards_created');
    expect(b).not.toContain('ga_po_make_equipment');
    expect(b).not.toContain('TEMPLATE_REQUIRED');
    expect(b).not.toContain('ga_equipment_templates');
  });
  it('配發停用、作廢建卡行被擋、庫存護欄、設施只能轉門市（函式＋觸發器）', () => {
    expect(bodies('ga_ws_po_dispatch')).toContain('DISPATCH_RETIRED');
    expect(bodies('ga_ws_po_receipt_void')).toContain('RECEIPT_ASSET_CREATED');
    expect(bodies('ga_ws_inv_post')).toContain('CARD_PART_NO_QTY');
    expect(bodies('ga_ws_inv_add_location_parts')).toContain('CARD_PART_NO_QTY');
    expect(bodies('ga_ws_transfer_create')).toContain('FACILITY_STORE_ONLY');
    expect(t).toContain('CREATE TRIGGER trg_ga_asset_transfers_facility_card_store_only BEFORE INSERT ON public.ga_asset_transfers');
    const c = bodies('ga_ws_transfer_confirm_receive');
    expect(c).toContain("status = CASE WHEN status = 'IN_STOCK' THEN 'ACTIVE' ELSE status END");
    expect(c).toContain("status = CASE WHEN status = 'ACTIVE' THEN 'IN_STOCK' ELSE status END");
  });
  it('IN_STOCK 的卡可以報廢；check_ready／items_apply 擋 DIRECT_NOT_CARD 且不再讀範本', () => {
    expect(bodies('ga_scrap_equipment_problem')).toContain("'ACTIVE', 'IN_STOCK'");
    expect(bodies('ga_ws_scrap_candidates')).toContain("IN ('ACTIVE', 'IN_STOCK')");
    for (const fn of ['ga_po_check_ready', 'ga_po_items_apply']) {
      const b = bodies(fn);
      expect(b, fn).toContain('DIRECT_NOT_CARD');
      expect(b, fn).not.toContain('ga_equipment_templates');
      expect(b, fn).not.toContain('equipment_template_id');
    }
  });
  it('內部函式只有 service_role 可執行；ga_po_serial_conflict 先 DROP 再建；舊 ga_po_make_equipment 不動', () => {
    expect(t).toMatch(/REVOKE ALL ON FUNCTION public\.ga_po_make_card\([^)]*\) FROM PUBLIC, anon, authenticated/);
    expect(t).toContain('DROP FUNCTION IF EXISTS public.ga_po_serial_conflict(uuid,text,uuid);');
    expect(t).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_po_make_equipment/);
    expect(t).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/);
  });
});

describe('GAB2 precheck 與 README', () => {
  it('112-113_precheck 只讀，列出 21 個被替換函式', () => {
    const p = read(PRECHECK);
    expect(code(p)).not.toMatch(WRITE);
    expect((p.match(/^ \('11[23] /gm) || []).length).toBe(21);
  });
  it('README 有 112、113 段落並註明歷史 verify 只適用當時版本', () => {
    const r = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(r).toContain('第二批 112～113');
    expect(r).toContain('112 `ga_b2_foundation`');
    expect(r).toContain('113 `ga_b2_card_from_part`');
    expect(r).toContain('歷史 `.verify.sql` 只適用於當時版本');
  });
});

describe('GAB2 M3 內容（114 需求單選卡出庫）', () => {
  const t = read('supabase/workspace-dev/20261207120000_ga_b2_req_card_issue.sql');
  const bodies = (fn: string) => {
    const m = t.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(([\\s\\S]*?)AS \\$function\\$([\\s\\S]*?)\\$function\\$`));
    expect(m, fn).not.toBeNull();
    return m![2];
  };
  it('兩張出庫單表：RLS、只給 SELECT、冪等鍵唯一、單號唯一', () => {
    expect(t).toContain('CREATE TABLE IF NOT EXISTS public.ga_card_issues');
    expect(t).toContain('CREATE TABLE IF NOT EXISTS public.ga_card_issue_items');
    expect(t).toContain('issue_no text NOT NULL UNIQUE');
    expect(t).toContain('CONSTRAINT uq_ga_card_issues_request_key UNIQUE (request_id, idempotency_key)');
    expect(t).toContain('ALTER TABLE public.ga_card_issues ENABLE ROW LEVEL SECURITY');
    expect(t).toContain('ALTER TABLE public.ga_card_issue_items ENABLE ROW LEVEL SECURITY');
    expect(t).toContain('GRANT SELECT ON public.ga_card_issues TO authenticated');
    expect(t).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)/);
  });
  it('ga_ws_req_card_issue：權限、冪等、200 張上限、卡檢查與錯誤碼、轉門市與事件、履行文件沿用 STOCK_ISSUE', () => {
    const b = bodies('ga_ws_req_card_issue');
    for (const c of ['CARDS_REQUIRED', 'TOO_MANY_CARDS', 'CARDS_INVALID', 'CARDS_DUPLICATED', 'CARD_NOT_FOUND', 'CARD_NOT_IN_STOCK', 'CARD_BLOCKED', 'SERIAL_REQUIRED', 'SUBSTITUTE_REASON_REQUIRED', 'OVER_REQUEST', 'IDEMPOTENCY_KEY_REQUIRED', 'INVALID_STATE', 'STORE_INACTIVE']) expect(b, c).toContain(c);
    expect(b).toContain("has_permission(v_uid, 'general_affairs.part_fulfillment.manage')");
    expect(b).toContain("has_permission(v_uid, 'general_affairs.inventory_transaction.manage')");
    expect(b).toContain('jsonb_array_length(p_equipment_ids) > 200');
    expect(b).toContain('FOR UPDATE');
    expect(b).toContain("status = 'ACTIVE', source_request_id = p_id");
    expect(b).toContain('inventory_location_id = NULL');
    expect(b).toContain("'CARD_ISSUED'");
    expect(b).toContain("'STOCK_ISSUE', v_issue.id, v_issue.issue_no");
    expect(b).toContain('ga_scrap_equipment_problem');
    expect(b).toContain('ga_ful_recompute');
    expect(b).not.toContain('ga_ws_inv_post');
  });
  it('卡品號擋數量出庫與工單領料（replay 不擋）；新函式權限', () => {
    const si = bodies('ga_ws_req_stock_issue');
    expect(si).toContain('USE_CARD_ISSUE');
    expect(si).toContain('NOT v_replay AND public.ga_part_is_card_only(p_part_id)');
    const wo = bodies('ga_ws_wo_issue_part');
    expect(wo).toContain('USE_CARD_TRANSFER');
    expect(wo).toContain('設備轉移單');
    expect(wo).toContain('NOT v_replay AND public.ga_part_is_card_only(p_part_id)');
    expect(bodies('ga_part_is_card_only')).toContain("('01', '02', '06', '07')");
    expect(t).toMatch(/REVOKE ALL ON FUNCTION public\.ga_next_card_issue_no\(\) FROM PUBLIC, anon, authenticated/);
    expect(t).toContain('GRANT EXECUTE ON FUNCTION public.ga_next_card_issue_no() TO service_role');
    expect(t).toContain('GRANT EXECUTE ON FUNCTION public.ga_ws_req_card_issue(uuid, jsonb, text, text, text) TO authenticated');
  });
  it('rollback：已有出庫單或 CARD_ISSUED 事件就中止，用備份換回 2 個函式，刪新函式與表', () => {
    const r = read('supabase/workspace-dev/20261207120000_ga_b2_req_card_issue.rollback.sql');
    expect(r).toContain('已有選卡出庫單');
    expect(r).toContain("event_type = 'CARD_ISSUED'");
    expect(r).toContain('DROP TABLE IF EXISTS public.ga_card_issue_items');
    expect(r).toContain('DROP TABLE IF EXISTS public.ga_card_issues');
    expect((r.match(/EXECUTE d;/g) || []).length).toBe(2);
  });
});

describe('GAB2 M4 內容（115 期初建檔 v3）', () => {
  const t = read('supabase/workspace-dev/20261207130000_ga_b2_opening_import_v3.sql');
  const bodies = (fn: string) => {
    const m = t.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(([\\s\\S]*?)AS \\$function\\$([\\s\\S]*?)\\$function\\$`));
    expect(m, fn).not.toBeNull();
    return m![2];
  };
  it('期初建檔：不再碰設備分類、料件分類、舊卡號流水；改用品類碼與 ga_card_no_seq', () => {
    const b = bodies('ga_ws_property_opening_import');
    for (const old of ['ga_equipment_categories', 'ga_part_categories', 'ga_asset_code_sequences', 'OPENING-EQUIP', 'eqcat', 'pcat', 'level2', 'ga_category_has_active_path', 'ga_equipment_level2_category_code', 'equipment_template']) expect(b, old).not.toContain(old);
    expect(b).not.toContain('equipment_category_code');
    expect(b).not.toContain('part_category_code');
    expect(b).toContain('ga_card_no_seq');
    expect(b).toContain('a.ccode || to_char(o.acq');
    expect(b).toContain('start_no + c.cum - 1 > 999');
    expect(b).toContain('FOR UPDATE OF s');
    expect(b).toContain('INSERT INTO ga_parts (id, name, brand, model, specification, base_unit, part_code, item_category_id, part_code_assigned_at)');
    expect(b).toContain('INSERT INTO ga_equipment (id, store_id, name,');
  });
  it('期初建檔：IN_STOCK 規則、品類旗標、07 沿用 ga_item_needs_card、其餘行為不變', () => {
    const b = bodies('ga_ws_property_opening_import');
    expect(b).toContain("'ACTIVE', 'TEMPORARILY_STOPPED', 'SPARE', 'RETIRED', 'IN_STOCK'");
    expect(b).toContain("CASE WHEN holder = 'WAREHOUSE' THEN 'IN_STOCK' ELSE 'ACTIVE' END");
    expect(b).toContain("status = 'IN_STOCK' AND holder <> 'WAREHOUSE'");
    for (const c of ['requires_brand', 'requires_model', 'requires_serial_number']) expect(b, c).toContain(c);
    expect(b).toContain("o.status <> 'IN_STOCK'");
    expect(b).toContain('ga_item_needs_card(c.mgmt_code, o.gross, c.is_info_storage, v_control)');
    expect(b).toContain('c_max_rows CONSTANT integer := 2000');
    expect(b).toContain('c_max_qty CONSTANT integer := 999');
    expect(b).toContain("'ga_property_import_all'");
  });
  it('舊 Excel 匯入：全部拒收、不寫任何資料、不再檢查設施權限', () => {
    const b = bodies('ga_ws_import_assets');
    expect(b).toContain('Excel 匯入已停用');
    expect(b).not.toMatch(/INSERT INTO|UPDATE |DELETE FROM/);
    expect(b).not.toContain('facility.manage');
    expect(b).toContain("'committed', false");
  });
  it('rollback 用備份換回兩個函式（107 版、111 版）', () => {
    const r = read('supabase/workspace-dev/20261207130000_ga_b2_opening_import_v3.rollback.sql');
    expect((r.match(/EXECUTE d;/g) || []).length).toBe(2);
    expect(r).toContain('f02654efd316ea5161fa69dbe276a6d9');
    expect(r).toContain('bf9705a97af961975f2401f668553d35');
  });
});

describe('GAB2 114-115 precheck、README 與套用腳本', () => {
  it('114-115_precheck 只讀，列出 4 個被替換函式與前置、新物件尚未存在', () => {
    const p = read(PRECHECK2);
    expect(code(p)).not.toMatch(WRITE);
    expect((p.match(/^ \('11[45] /gm) || []).length).toBe(4);
    for (const h of ['398f5f8d27af744a3c6cc030ad7d1f98', 'b8d25b6c6634ffe22e795b6d52f835d3', 'f02654efd316ea5161fa69dbe276a6d9', 'bf9705a97af961975f2401f668553d35']) expect(p).toContain(h);
    expect(p).toContain('ga_card_issues');
  });
  it('README 有 114、115 段落', () => {
    const r = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(r).toContain('114 `ga_b2_req_card_issue`');
    expect(r).toContain('115 `ga_b2_opening_import_v3`');
    expect(r).toContain('USE_CARD_ISSUE');
  });
  it('M3、M4 套用腳本只連 DEV（環境守衛、不讀 .env.local）', () => {
    for (const s of ['scripts/apply-workspace-ga-b2-req-card-issue-dev.cjs', 'scripts/apply-workspace-ga-b2-opening-import-v3-dev.cjs']) {
      const t = read(s);
      expect(t).toContain('assertDevEnvironment');
      expect(t).toContain('startsWith("mjpd")');
      expect(t).not.toContain('.env.production');
    }
  });
});

// ============================================================================================================
// M5（補丁 116 設施併入）、M6（補丁 117 型號範本與相容性併入品號）、M8（補丁 118 刪舊表，只寫未套用）、M7（DEV 清空腳本，只寫未執行）
// ============================================================================================================
const M56 = [
  { name: 'M5', dev: 'supabase/workspace-dev/20261207140000_ga_b2_facility_merge', prod: 'docs/vue-workspace/parity-plan/m9-sql/116_ga_b2_facility_merge', script: 'scripts/apply-workspace-ga-b2-facility-merge-dev.cjs', replaced: 24, prefix: 'ga_b2m5' },
  { name: 'M6', dev: 'supabase/workspace-dev/20261207150000_ga_b2_compat_to_part', prod: 'docs/vue-workspace/parity-plan/m9-sql/117_ga_b2_compat_to_part', script: 'scripts/apply-workspace-ga-b2-compat-to-part-dev.cjs', replaced: 13, prefix: 'ga_b2m6' },
];
const PRECHECK3 = 'docs/vue-workspace/parity-plan/m9-sql/116-118_precheck.readonly.sql';
const fnBody = (sql: string, fn: string) => {
  const m = sql.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(([\\s\\S]*?)AS \\$function\\$([\\s\\S]*?)\\$function\\$`));
  expect(m, fn).not.toBeNull();
  return m![2];
};

describe.each(M56)('GAB2 $name SQL 檔', (m) => {
  const FILES = [`${m.dev}.sql`, `${m.dev}.rollback.sql`, `${m.prod}.sql`, `${m.prod}.rollback.sql`, `${m.prod}.verify.sql`];
  it('五個檔案都存在、LF、無 NUL；套用腳本只連 DEV、有 rollback 開關', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(200);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
    const s = read(m.script);
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('--rollback');
    expect(s).toContain(path.basename(m.dev));
    expect(s).not.toContain('.env.production');
  });
  it('正式區 .sql 與 DEV 檔的本體一致（只差檔頭註解），rollback 也一致', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${m.prod}.sql`))).toBe(body(read(`${m.dev}.sql`)));
    expect(body(read(`${m.prod}.rollback.sql`))).toBe(body(read(`${m.dev}.rollback.sql`)));
  });
  it('交易包起來、鎖逾時、前置與資料守衛、md5 守衛（前一版或本版）、備份用專屬前綴', () => {
    const t = read(`${m.dev}.sql`);
    expect(t).toMatch(/BEGIN;\nSET LOCAL lock_timeout = '10s';/);
    expect(t.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(t).toContain('Missing prerequisite');
    expect(t).toContain('已中止、未做任何修改');
    expect((t.match(/md5\(replace\(prosrc, E'\\r', ''\)\) INTO v/g) || []).length).toBe(m.replaced);
    expect((t.match(/v NOT IN \(/g) || []).length).toBe(m.replaced);
    expect((t.match(/INSERT INTO public\.ga_m7m8_function_backups/g) || []).length).toBe(m.replaced);
    expect(t).toContain(`'${m.prefix}:`);
    expect(t).not.toContain("'ga_b2:");
    expect(t).not.toMatch(/INSERT INTO (public\.)?permissions/i);
  });
  it('守衛與 verify 裡的「本版 md5」＝檔內函式本文實際 md5；前一版 md5 也在守衛裡', () => {
    const t = read(`${m.dev}.sql`);
    const v = read(`${m.prod}.verify.sql`);
    const bodies = functionBodies(t);
    expect(Object.keys(bodies).length).toBe(m.replaced);
    for (const [fn, h] of Object.entries(bodies)) {
      expect(t, `${fn} 的 md5 沒出現在守衛`).toContain(`'${h}'`);
      expect(v, `${fn} 的 md5 沒出現在 verify`).toContain(`'${h}'`);
    }
  });
  it('rollback：交易、md5 守衛、從備份換回、已有資料就中止、可重複', () => {
    const r = read(`${m.dev}.rollback.sql`);
    expect(r).toMatch(/BEGIN;\nSET LOCAL lock_timeout = '10s';/);
    expect(r.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect((r.match(/EXECUTE d;/g) || []).length).toBe(m.replaced);
    expect(r).toContain(`'${m.prefix}:`);
    expect(r).toContain('RAISE EXCEPTION');
  });
  it('verify 只讀（只有 SELECT）、每列回 ok', () => {
    const v = code(read(`${m.prod}.verify.sql`));
    expect(v).not.toMatch(WRITE);
    expect(v).toContain('AS ok');
    expect(v).toContain('UNION ALL');
  });
});

describe('GAB2 M5 內容（116 設施併入）', () => {
  const t = read('supabase/workspace-dev/20261207140000_ga_b2_facility_merge.sql');
  it('結構：移除 facility_id 與設施專屬觸發器，type 約束只剩 EQUIPMENT，移除舊 CHECK，舊設施三表停止新增', () => {
    expect(t).toContain('ALTER TABLE public.ga_service_requests DROP COLUMN IF EXISTS facility_id');
    expect(t).toContain('DROP INDEX IF EXISTS public.idx_ga_service_requests_facility');
    expect(t).toContain("CHECK (resource_type IS NULL OR resource_type = ANY (ARRAY['EQUIPMENT'::text, 'PART'::text, 'GENERAL_SUPPLY'::text, 'OTHER_PURCHASE'::text]))");
    expect(t).toContain("CHECK (request_type <> 'REPAIR' OR (resource_type IS NULL AND equipment_id IS NULL) OR resource_type = 'EQUIPMENT')");
    for (const c of ['ga_asset_events_asset_type_check', 'ga_asset_transfers_asset_type_check', 'ga_asset_transfer_moved_requests_asset_type_check']) expect(t).toContain(`ADD CONSTRAINT ${c} CHECK (asset_type = 'EQUIPMENT'::text)`);
    expect(t).toContain('DROP CONSTRAINT IF EXISTS ga_asset_transfers_facility_store_only');
    expect(t).toContain('DROP TRIGGER IF EXISTS trg_ga_resource_attachments_facility_onboarding_sync');
    for (const p of ['ga_facilities_insert', 'ga_facility_categories_insert', 'ga_facility_templates_manage']) expect(t).toContain(`DROP POLICY IF EXISTS ${p}`);
    expect(t).not.toMatch(/DROP TABLE/i);
    expect(t).not.toMatch(/DROP COLUMN IF EXISTS (?!facility_id)/);
  });
  it('資料守衛：還有 FACILITY 資料就中止', () => {
    for (const s of ['ga_asset_events WHERE asset_type', 'ga_asset_transfers WHERE asset_type', 'ga_asset_transfer_moved_requests WHERE asset_type', 'ga_resource_attachments WHERE resource_type', 'facility_id IS NOT NULL OR resource_type']) expect(t).toContain(s);
  });
  it('這些函式不再碰 ga_facilities／facility_id／FACILITY 分支，資產類型只收 EQUIPMENT', () => {
    for (const fn of ['ga_ws_lock_asset', 'ga_ws_open_order_count', 'ga_ws_onboarding_list', 'ga_ws_review_onboarding', 'ga_ws_submit_onboarding_photo', 'ga_ws_asset_maintenance_history', 'ga_ws_asset_repair_summary',
      'ga_ws_asset_unlinked_work_orders', 'ga_ws_correct_asset_store', 'ga_ws_restore_asset', 'ga_ws_asset_move_preview', 'ga_ws_asset_move_open_requests', 'ga_ws_onboarding_progress',
      'ga_resource_attachment_can_read', 'ga_resource_attachment_can_manage', 'ga_revoke_asset_qr_on_terminal_status', 'ga_ws_transfer_create', 'ga_ws_transfer_confirm_receive']) {
      const b = fnBody(t, fn);
      expect(b, `${fn} 還有 ga_facilities`).not.toContain('ga_facilities');
      expect(b, `${fn} 還有 facility_id`).not.toMatch(/\bfacility_id\b/);
      expect(b, `${fn} 還有 FACILITY 分支`).not.toMatch(/= 'FACILITY'|'EQUIPMENT', 'FACILITY'/);
    }
    for (const fn of ['ga_ws_lock_asset', 'ga_ws_open_order_count', 'ga_ws_review_onboarding', 'ga_ws_submit_onboarding_photo', 'ga_ws_asset_move_preview', 'ga_ws_correct_asset_store', 'ga_ws_restore_asset', 'ga_ws_asset_repair_summary']) {
      const b = fnBody(t, fn);
      if (fn !== 'ga_ws_lock_asset' && fn !== 'ga_ws_open_order_count') expect(b, fn).toContain("<> 'EQUIPMENT'");
    }
  });
  it('D10：設施卡（品號屬 07）的轉移單目的地只能是門市，DB 與訊息仍在；移除的是 asset_type = FACILITY 那條舊規則', () => {
    const c = fnBody(t, 'ga_ws_transfer_create');
    expect(c).toContain('FACILITY_STORE_ONLY');
    expect(c).toContain('public.ga_equipment_is_facility(p_asset_id)');
    expect(c).toContain('設施只能轉到門市');
    expect(c).toContain("v_to_kind <> 'STORE'");
    expect(t).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_transfer_facility_guard/);
    expect(t).not.toMatch(/(DROP|DISABLE) TRIGGER[^;]*trg_ga_asset_transfers_facility_card_store_only/);
    const v = read('docs/vue-workspace/parity-plan/m9-sql/116_ga_b2_facility_merge.verify.sql');
    expect(v).toContain('trg_ga_asset_transfers_facility_card_store_only');
    expect(v).toContain('FACILITY_STORE_ONLY');
  });
  it('舊設施表停止新增、分類表不再支援 facility、需求單回 FACILITY_RETIRED、ga_wo_row／進度保留過渡鍵', () => {
    expect(fnBody(t, 'ga_validate_facility')).toContain("IF TG_OP = 'INSERT' THEN");
    expect(fnBody(t, 'ga_validate_facility')).toContain('舊設施表不再新增');
    expect(fnBody(t, 'ga_category_before_write')).not.toContain('ga_facility_categories');
    expect(fnBody(t, 'ga_category_table_name')).not.toContain('facility');
    expect(fnBody(t, 'ga_ws_req_create')).toContain('FACILITY_RETIRED');
    expect(fnBody(t, 'ga_wo_row')).toContain("'facility_id', NULL::uuid");
    expect(fnBody(t, 'ga_ws_onboarding_progress')).toContain('0::bigint AS fac_total');
  });
  it('rollback：補回 facility_id、約束、觸發器、三個政策；不刪任何資料', () => {
    const r = read('supabase/workspace-dev/20261207140000_ga_b2_facility_merge.rollback.sql');
    expect(r).toContain('ADD COLUMN IF NOT EXISTS facility_id uuid');
    expect(r).toContain('CREATE TRIGGER trg_ga_resource_attachments_facility_onboarding_sync');
    expect(r).toContain('ga_asset_transfers_facility_store_only');
    for (const p of ['ga_facilities_insert', 'ga_facility_categories_insert', 'ga_facility_templates_manage']) expect(r).toContain(`CREATE POLICY ${p}`);
    expect(r).not.toMatch(/DELETE FROM|DROP TABLE|DROP COLUMN/i);
  });
});

describe('GAB2 M6 內容（117 型號範本與相容性併入品號）', () => {
  const t = read('supabase/workspace-dev/20261207150000_ga_b2_compat_to_part.sql');
  it('相容性約束只剩 PART；有非 PART 的資料就中止', () => {
    expect(t).toContain("CHECK (target_type = 'PART'::text)");
    expect(t).toContain("WHERE target_type <> 'PART'");
    const b = fnBody(t, 'ga_validate_part_target_compatibility');
    expect(b).toContain("NEW.target_type IS DISTINCT FROM 'PART'");
    expect(b).toContain('NEW.deleted_at IS NOT NULL THEN RETURN NEW');
    expect(b).not.toContain('ga_equipment_templates');
    expect(b).not.toContain('ga_facilities');
    expect(b).not.toContain('ga_facility_templates');
  });
  it('ga_ws_replace_target_compat：只收 PART、檢查主設備品號與耗材清單、可用 item_master.manage', () => {
    const b = fnBody(t, 'ga_ws_replace_target_compat');
    expect(b).toContain("p_target_type IS DISTINCT FROM 'PART'");
    expect(b).toContain("has_permission(v_uid, 'general_affairs.item_master.manage')");
    expect(b).toContain('主設備品號不能同時是自己的適用耗材');
    expect(b).toContain("'code', 'STALE'");
    expect(b).not.toContain('EQUIPMENT_TEMPLATE');
  });
  it('刪品號連帶軟刪新相容性（不碰舊 ga_part_compatibilities），回傳仍含 deleted_compatibilities', () => {
    for (const fn of ['ga_soft_delete_part', 'ga_ws_delete_part']) {
      const b = fnBody(t, fn);
      expect(b, fn).toContain('ga_part_target_compatibilities');
      expect(b, fn).toContain("target_type = 'PART' AND target_id = p_part_id");
      expect(b, fn).not.toContain('UPDATE ga_part_compatibilities');
      expect(b, fn).toContain('deleted_compatibilities');
    }
  });
  it('ga_validate_part：不查舊料件分類；品類必填保固時品號必填保固月數（D7）', () => {
    const b = fnBody(t, 'ga_validate_part');
    expect(b).not.toContain('ga_is_active_part_category');
    expect(b).toContain('requires_warranty');
    expect(b).toContain('WARRANTY_REQUIRED:');
    expect(b).toContain("ERRCODE = '23514'");
    expect(b).toContain('NOT v_is_soft_delete');
  });
  it('ga_ws_update_part_guarded：可改欄位換成保固月數與貼標說明，拿掉舊分類與範本；錯誤碼 WARRANTY_REQUIRED／PART_INVALID', () => {
    const b = fnBody(t, 'ga_ws_update_part_guarded');
    expect(b).toContain("'default_warranty_months','label_position_note'");
    expect(b).not.toContain("'equipment_template_id'");
    expect(b).not.toContain("'category_id'");
    expect(b).toContain("'WARRANTY_REQUIRED'");
    expect(b).toContain("'PART_INVALID'");
    expect(b).not.toContain('TEMPLATE_INVALID');
  });
  it('7 個範本 RPC 一律回 410 TEMPLATE_RETIRED（簽章不變、不碰任何表）', () => {
    for (const fn of ['ga_ws_save_template', 'ga_ws_delete_template', 'ga_ws_link_equipment_to_template', 'ga_soft_delete_equipment_template', 'ga_ws_template_label_note_set', 'ga_ws_template_label_image_set', 'ga_ws_template_label_image_clear']) {
      const b = fnBody(t, fn);
      expect(b, fn).toContain("'status', 410");
      expect(b, fn).toContain('TEMPLATE_RETIRED');
      expect(b, fn).not.toMatch(/INSERT|UPDATE|DELETE|SELECT/);
    }
  });
  it('rollback：已有相容性資料就中止，放回舊約束', () => {
    const r = read('supabase/workspace-dev/20261207150000_ga_b2_compat_to_part.rollback.sql');
    expect(r).toContain('FROM public.ga_part_target_compatibilities');
    expect(r).toContain("'EQUIPMENT_TEMPLATE'::text, 'FACILITY'::text, 'FACILITY_TEMPLATE'::text");
  });
});

describe('GAB2 M8（118 刪舊表）：DEV 2026-12-09 已演練；正式區只寫未套用', () => {
  const DEV = 'supabase/workspace-dev/20261207160000_ga_b2_drop_legacy';
  const PROD = 'docs/vue-workspace/parity-plan/m9-sql/118_ga_b2_drop_legacy';
  const t = read(`${DEV}.sql`);
  const p = read(`${PROD}.sql`);
  it('五個檔案都存在、LF；有 DEV 套用腳本（apply／--rollback／--verify）；正式區檔頭註明 117b 前置與 ga_parts 不再要求 0 筆', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`]) {
      const x = read(f);
      expect(x.length, f).toBeGreaterThan(200);
      expect(x.includes('\r'), `${f} 含 CR`).toBe(false);
    }
    const apply = read('scripts/apply-workspace-ga-b2-drop-legacy-dev.cjs');
    expect(apply).toContain('assertDevEnvironment');
    expect(apply).toContain('startsWith("mjpd")');
    expect(apply).toContain('--rollback');
    expect(apply).toContain('--verify');
    expect(t).toContain('DEV 於 2026-12-09 M7 清空後演練');
    expect(p).toContain('前置 112～117 與 117b');
    expect(p).toContain('不再要求 ga_parts 為 0 筆');
    expect(p).toContain('原計畫編號 119');
    expect(p).toContain('原 118 正式區清理已於 2026-12-06 手動完成而取消');
  });
  it('正式區本體與 DEV 只差：資料守衛的嚴格度（設備分類 0 筆、OPENING-EQUIP 未被引用；不再要求 ga_parts 0 筆）與 DEV 專用函式 ga_dev_cleanup_m7m8_purchasing（正式區完全不碰）', () => {
    const afterGuard = (x: string) => x.slice(x.indexOf('-- 備份將被刪除的函式'));
    // DEV 版去掉 DEV 專用函式的整段替換後，備份起的本體必須與正式區一字不差。
    const stripDev = (x: string) => x.slice(0, x.indexOf('CREATE OR REPLACE FUNCTION public.ga_dev_cleanup_m7m8_purchasing')) + x.slice(x.lastIndexOf('COMMIT;'));
    expect(afterGuard(p).replace(/\s+/g, ' ')).toBe(afterGuard(stripDev(t)).replace(/\s+/g, ' '));
    expect(code(p)).not.toContain('ga_dev_cleanup_m7m8_purchasing');
    expect(code(t)).toContain('ga_dev_cleanup_m7m8_purchasing');
    expect(p).toContain("'ga_equipment_categories'");
    expect(p).toContain('OPENING-EQUIP 還被 % 個品號引用');
    expect(p).not.toContain('ga_parts 還有 % 筆');
    expect(t).not.toContain('ga_parts 還有 % 筆');
    expect(t).toContain('DEV：舊料件分類是系統種子資料');
    for (const x of [t, p]) {
      for (const tb of ['ga_equipment_templates', 'ga_equipment_template_label_images', 'ga_part_compatibilities', 'ga_asset_code_sequences']) expect(x).toContain(`'${tb}'`);
      expect(x).toContain('Missing prerequisite');
      // 117b 前置：沒套 117b 就中止
      expect(x).toContain("to_regprocedure('public.ga_part_is_facility(uuid)') IS NULL");
      expect(x).toContain('idx_ga_equipment_asset_code_prefix');
      expect(x).toContain('需要先套用 117b');
    }
  });
  it('刪的東西：6 個欄位、6 張表（子表先刪）、16 個函式、8 個權限碼；不碰設施三表', () => {
    for (const c of ['ga_equipment DROP COLUMN IF EXISTS category_id', 'ga_equipment DROP COLUMN IF EXISTS template_id', 'ga_parts DROP COLUMN IF EXISTS equipment_template_id', 'ga_parts DROP COLUMN IF EXISTS category_id',
      'ga_purchase_order_items DROP COLUMN IF EXISTS equipment_template_id', 'ga_stock_dispatches DROP COLUMN IF EXISTS equipment_template_id']) expect(t).toContain(`ALTER TABLE public.${c}`);
    const order = ['ga_equipment_template_label_images', 'ga_part_compatibilities', 'ga_equipment_templates', 'ga_equipment_categories', 'ga_part_categories', 'ga_asset_code_sequences'].map((n) => t.indexOf(`DROP TABLE IF EXISTS public.${n};`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect((t.match(/DROP FUNCTION IF EXISTS public\./g) || []).length).toBe(16);
    for (const f of ['ga_next_equipment_asset_code', 'ga_equipment_level2_category_code', 'ga_po_make_equipment', 'ga_validate_equipment_template', 'ga_parts_check_equipment_template', 'ga_is_active_equipment_category', 'ga_is_active_part_category',
      'ga_validate_part_compatibility', 'ga_soft_delete_part_compatibility', 'ga_ws_save_template', 'ga_ws_delete_template', 'ga_ws_link_equipment_to_template', 'ga_soft_delete_equipment_template', 'ga_ws_template_label_note_set', 'ga_ws_template_label_image_set', 'ga_ws_template_label_image_clear'])
      expect(t, f).toMatch(new RegExp(`DROP FUNCTION IF EXISTS public\\.${f}\\(`));
    for (const c of ['equipment_category', 'equipment_template', 'part_category', 'facility_category']) for (const a of ['view', 'manage']) expect(t).toContain(`'general_affairs.${c}.${a}'`);
    // 審查修正：M8 不再自動把 item_master 權限補給 facility_category.* 的持有者（不在使用者決定範圍，會無意間升權）。
    expect(t).not.toContain("'general_affairs.item_master.view'");
    expect(t).not.toMatch(/INSERT INTO public\.role_permissions/);
    // 刪權限碼之前先備份「角色代碼、權限碼、is_allowed」；rollback 依備份補回授權
    expect(t).toContain('ga_m7m8_role_permission_backups');
    expect(t.indexOf('INSERT INTO public.ga_m7m8_role_permission_backups')).toBeGreaterThan(0);
    expect(t.indexOf('INSERT INTO public.ga_m7m8_role_permission_backups')).toBeLessThan(t.indexOf('DELETE FROM public.role_permissions'));
    expect(t).not.toMatch(/DROP TABLE[^;]*ga_facilit/);
    expect(t).not.toMatch(/DROP (TYPE|COLUMN IF EXISTS)[^;]*(ga_category_kind|facility)/);
  });
  it('被替換的函式：分類表函式一律拒絕、ga_po_make_card（10 與 12 參數版）不寫 category_id、DEV 清理函式改用 ga_card_no_seq；md5 守衛接受前一版與本版', () => {
    expect(fnBody(t, 'ga_category_table_name')).toContain('分類表已停用');
    expect(fnBody(t, 'ga_category_before_write')).toContain('分類表已停用');
    for (const fn of ['ga_ws_category_usage', 'ga_ws_set_category_active', 'ga_ws_delete_category']) expect(fnBody(t, fn), fn).toContain('CATEGORY_RETIRED');
    expect(fnBody(t, 'ga_po_make_card')).not.toContain('inventory_location_id, category_id');
    // 125 之後的 12 參數版：用「取代兩處字串」改寫現行定義，守衛接受 125 版與改寫後版本
    for (const x of [t, p]) {
      expect(x).toContain("'inventory_location_id, category_id, name,', 'inventory_location_id, name,'");
      expect(x).toContain("'p_store_id, p_location_id, NULL, v_part.name', 'p_store_id, p_location_id, v_part.name'");
      expect(x).toContain('0959146ab1ea29e2738635a79d251829');
      expect(x).toContain('d6193e3e331f82c2f6f91363c09e107e');
      expect(x).toContain("to_regprocedure('public.ga_po_make_card(uuid,uuid,uuid,text,date,numeric,uuid,uuid,uuid,uuid)') IS NOT NULL THEN");
    }
    const c = fnBody(t, 'ga_dev_cleanup_m7m8_purchasing');
    expect(c).toContain('ga_card_no_seq');
    expect(c).not.toContain('ga_asset_code_sequences');
    const bodies = functionBodies(t);
    expect(Object.keys(bodies).length).toBe(7);
    const v = read(`${PROD}.verify.sql`);
    for (const [fn, h] of Object.entries(bodies)) {
      expect(t, `${fn} 守衛`).toContain(`'${h}'`);
      if (fn !== 'ga_dev_cleanup_m7m8_purchasing') expect(v, `${fn} verify`).toContain(`'${h}'`);
    }
    expect(v).toContain("'6e3f390557b4f1caa34b2c734934b891'"); // DEV 專用函式在 verify 裡是「沒有這支也算 ok」
    expect((t.match(/v NOT IN \(/g) || []).length).toBe(7);
    expect((p.match(/v NOT IN \(/g) || []).length).toBe(6);
    expect((t.match(/INSERT INTO public\.ga_m7m8_function_backups/g) || []).length).toBe(7 + 1 + 16);
    expect((p.match(/INSERT INTO public\.ga_m7m8_function_backups/g) || []).length).toBe(6 + 1 + 16);
    expect(t).toContain("'ga_b2m8:");
  });
  it('rollback：重建 6 張空表、欄位、外鍵、索引、觸發器、政策與 8 個權限碼，函式從備份換回；授權依備份補回、註明舊表資料不還原', () => {
    const r = read(`${DEV}.rollback.sql`);
    for (const n of ['ga_equipment_categories', 'ga_part_categories', 'ga_equipment_templates', 'ga_equipment_template_label_images', 'ga_part_compatibilities', 'ga_asset_code_sequences']) expect(r).toContain(`CREATE TABLE public.${n}`);
    expect(r).toContain('ADD COLUMN IF NOT EXISTS category_id uuid');
    expect(r).toContain('CREATE TRIGGER trg_ga_parts_check_equipment_template');
    expect(r).toContain('ON CONFLICT (code) DO NOTHING');
    expect((r.match(/EXECUTE d;/g) || []).length).toBe(7 + 1 + 16);
    expect(r).toContain('舊表資料');
    expect(r).toContain('不還原');
    expect(r).toContain('INSERT INTO public.role_permissions');
    expect(r).toContain('ga_m7m8_role_permission_backups');
    const rp = read(`${PROD}.rollback.sql`);
    expect(code(rp)).not.toContain('ga_dev_cleanup_m7m8_purchasing');
    expect((rp.match(/EXECUTE d;/g) || []).length).toBe(6 + 1 + 16);
  });
  it('verify 只讀', () => {
    const v = code(read(`${PROD}.verify.sql`));
    expect(v).not.toMatch(WRITE);
    expect(v).toContain('AS ok');
  });
});

describe('GAB2 M7（DEV 清空腳本）：只寫未跑', () => {
  const s = read('scripts/reset-ga-nopart-dev.cjs');
  it('預設 dry-run；--apply 要再加 --yes；環境守衛只連 DEV、不讀正式區設定', () => {
    expect(s).toContain('const mode = apply ? "apply" : verify ? "verify" : "dry-run"');
    expect(s).toContain('--apply 要再加 --yes');
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).not.toContain('.env.production');
    expect(s).not.toMatch(/readFileSync\([^)]*\.env/);
    expect(s).toContain("RAISE EXCEPTION 'GARESET_RESULT:%'");
    expect(s).toContain('ROLLBACK;');
    expect(s).toContain('.tmp-check');
    expect(s).toContain('ga-reset-snapshot.json');
  });
  it('計畫 5.3 的順序：盤點交接暫管報廢 -> 轉移與事件 -> 出庫單與附件 -> 採購鏈 -> 需求單 -> 設備與設施 -> 庫存 -> 料件與型號 -> 財產編號殘留 -> 劇本倉庫', () => {
    const marks = ['===== 1. 盤點', '===== 2. 轉移與事件', '===== 3. 選卡出庫單', '===== 4. 採購鏈', '===== 5. 需求單', '===== 6. 設備卡與舊設施', '===== 7. 庫存', '===== 8. 料件', '===== 9. 財產編號殘留', '===== 10. 劇本倉庫'].map((x) => s.indexOf(x));
    expect(marks.every((i) => i > 0)).toBe(true);
    expect([...marks].sort((a, b) => a - b)).toEqual(marks);
    expect(s.indexOf('installed_in_equipment_id = NULL')).toBeLessThan(s.indexOf('DELETE FROM ga_equipment WHERE id = ANY(v_eq)'));
    expect(s.indexOf('DELETE FROM ga_inventory_balances')).toBeLessThan(s.indexOf('DELETE FROM ga_inventory_transactions'));
  });
  it('範圍：part_id 為空或其品號 part_code 為空；停下來問的情況（請款連結、混合採購單、範圍外引用型號、劇本倉庫仍被引用）', () => {
    expect(s).toContain('WHERE part_code IS NULL');
    expect(s).toContain('part_id IS NULL OR part_id = ANY(v_parts)');
    for (const k of ['ga_payment_request_lines', 'ga_payment_prepay_ledger', 'ga_purchase_invoice_receipts', 'GARESET_STOP:']) expect(s).toContain(k);
    expect(s).toContain('範圍外（有品號編碼）的品項');
    expect(s).toContain('引用舊型號範本');
    expect(s).toContain("code IN ('ZTJ-HQ-WH', 'ZTK-HQ-WH')");
    expect(s).toContain("'HQ-WH', '總部中央倉'");
  });
  it('D19 保留範圍：水電帳單、請款、發票、廠商、系統設定不刪；附件只刪設備、設施、品號與範圍內單據；不可改刪的事件表只暫停觸發器再恢復', () => {
    // 請款相關只有 --include-payments-for 指定的採購單範圍才會刪（使用者 2026-12-07 授權），發票本體、水電帳單、水電請款明細一律不刪
    expect(s).not.toMatch(/DELETE FROM ga_(vendors|utility_bills|payment_request_bill_lines|purchase_invoices |workflow_settings|item_|buyer_)/);
    expect(s).toContain('--include-payments-for');
    expect(s).toContain("DELETE FROM ga_payment_requests WHERE id = ANY(v_pr)");
    for (const k of ['ga_vendors', 'ga_utility_bills', 'ga_payment_requests', 'ga_purchase_invoices', 'ga_workflow_settings', 'ga_item_categories', 'ga_buyer_companies']) expect(s).toContain(`"${k}"`);
    expect(s).toContain("attachments_UTILITY_BILL");
    expect(s).toContain("attachments_PURCHASE_INVOICE");
    expect(s).not.toMatch(/resource_type = 'UTILITY_BILL'\s+OR|a\.resource_type = 'UTILITY_BILL'/);
    expect(s).toContain('IS DISTINCT FROM v_after');
    for (const trg of ['trg_ga_inventory_transactions_immutable', 'trg_ga_scrap_events_immutable', 'trg_ga_po_events_immutable', 'trg_ga_property_events_immutable', 'trg_ga_asset_events_immutable', 'trg_ga_custody_events_immutable'])
      expect(s, trg).toContain(trg);
    expect((s.match(/DISABLE TRIGGER/g) || []).length).toBe(1);
    expect(s).toContain('ENABLE TRIGGER');
    expect(s).toContain('storage_paths');
  });
});

describe('GAB2 116-118 precheck 與 README', () => {
  it('116-118_precheck 只讀，列出 24＋13＋23 個函式 md5 與資料前置', () => {
    const p = read(PRECHECK3);
    expect(code(p)).not.toMatch(WRITE);
    expect((p.match(/^ \('116 /gm) || []).length).toBe(24);
    expect((p.match(/^ \('117 /gm) || []).length).toBe(13);
    expect((p.match(/^ \('118 /gm) || []).length).toBe(24);
    expect(p).not.toContain('ga_parts（預期 0）');
    expect(p).toContain('OPENING-EQUIP 被品號引用');
    expect(p).toContain('ga_parts.equipment_template_id 有值的品號');
    // DEV 專用函式與 125 之後才有的 12 參數版：沒有就略過（optional）
    expect(p).toContain('WITH fn(label, sig, expect, optional) AS');
    expect(p).toMatch(/ga_dev_cleanup_m7m8_purchasing（DEV 專用；正式區沒有就略過）[^\n]*, true\)/);
    // 117b 已套用的前置列
    expect(p).toContain('117b 已套用');
    expect(p).toContain('idx_ga_equipment_asset_code_prefix');
  });
  it('README 有 116、117、118 段落，註明 118 是原 119、正式區清理已手動完成、設施只能轉門市（D10）', () => {
    const r = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(r).toContain('116 `ga_b2_facility_merge`');
    expect(r).toContain('117 `ga_b2_compat_to_part`');
    expect(r).toContain('118 `ga_b2_drop_legacy`');
    expect(r).toContain('原 119');
    expect(r).toContain('正式區清理已手動完成');
    expect(r).toContain('設施只能轉到門市');
    expect(r).toContain('116-118_precheck.readonly.sql');
    expect(r).toContain('reset-ga-nopart-dev.cjs');
    expect(r).toContain('112 → 113 → 114 → 115 → 116 → 117 → 117b → 118');
    expect(r).toContain('117b verify 14 列說明');
    expect(r).toContain('ga_m7m8_role_permission_backups');
    expect(r).toContain('不還原舊表資料');
  });
});

// 審查修正追加遷移（DEV 20261207155000＝正式區補丁 117b）：檔案成對、正式區與 DEV 本文一致（只差檔頭註解）、關鍵修正字串、README 與 M8 前置檢查腳本。
describe('GAB2 審查修正（117b）', () => {
  const dev = 'supabase/workspace-dev/20261207155000_ga_b2_review_fixes';
  const prod = 'docs/vue-workspace/parity-plan/m9-sql/117b_ga_b2_review_fixes';
  const body = (s: string) => s.split('\n').filter((l) => !l.startsWith('--')).join('\n');
  it('檔案齊全、正式區本文與 DEV 一致、位在 M6 與 M8 之間', () => {
    for (const f of [`${dev}.sql`, `${dev}.rollback.sql`, `${prod}.sql`, `${prod}.rollback.sql`, `${prod}.verify.sql`, 'scripts/apply-workspace-ga-b2-review-fixes-dev.cjs']) expect(fs.existsSync(path.join(root, f)), f).toBe(true);
    expect(body(read(`${prod}.sql`))).toBe(body(read(`${dev}.sql`)));
    expect('20261207150000' < '20261207155000' && '20261207155000' < '20261207160000').toBe(true);
  });
  it('D11：4 支判斷函式、2 條政策、轉移函式認設施管理且限 07、不開放 anon', () => {
    const t = read(`${dev}.sql`);
    for (const f of ['ga_part_is_facility', 'ga_ws_facility_ok', 'ga_ws_equipment_manage_ok', 'ga_equipment_facility_rls']) expect(t).toContain(`FUNCTION public.${f}(`);
    expect(t).toContain('CREATE POLICY ga_equipment_facility_read');
    expect(t).toContain('CREATE POLICY ga_equipment_facility_update');
    expect(t).toMatch(/WITH CHECK \(public\.ga_equipment_facility_rls\(part_id, true\)\)/);
    expect(t).toContain("'general_affairs.facility.manage'");
    expect(t).toContain('ga_equipment_is_facility(p_asset_id)');
    for (const f of ['ga_ws_transfer_create', 'ga_ws_transfer_confirm_receive', 'ga_ws_transfer_confirm_handover', 'ga_ws_transfer_cancel']) expect(t).toContain(`public.${f}(`);
    expect(t).toMatch(/REVOKE ALL ON FUNCTION public\.ga_ws_facility_ok\(uuid, uuid, boolean\) FROM PUBLIC, anon, authenticated/);
    expect(t).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.ga_ws_facility_ok[^;]*(anon|authenticated)/);
  });
  it('序號、ADJUST_IN、冪等、CARD_NO_LIMIT、預先取鎖、索引、07 名稱', () => {
    const t = read(`${dev}.sql`);
    expect(t).toContain("NOT IN ('IN_STOCK', 'SCRAPPED', 'RETIRED')");
    expect(t).toContain("'SERIAL_REQUIRED'");
    expect(t).toContain("IN ('RECEIPT', 'ADJUST_IN')");
    expect(t).toContain("'IDEMPOTENCY_CONFLICT'");
    expect(t).toContain("'CARD_NO_LIMIT'");
    expect(t).toContain("pg_advisory_xact_lock(hashtextextended('ga_card:' || v_txt, 0))");
    expect(t).toContain('text_pattern_ops');
    for (const n of ['冷氣空調', '櫃台貨架', '裝潢工程']) expect(t).toContain(`'${n}'`);
    expect(t).toContain('唯一的修改位置');
  });
  it('rollback 換回備份並刪掉新物件；verify 唯讀', () => {
    const r = read(`${dev}.rollback.sql`);
    expect(r).toContain("LIKE 'ga_b2f:%'");
    for (const x of ['DROP POLICY IF EXISTS ga_equipment_facility_read', 'DROP POLICY IF EXISTS ga_equipment_facility_update', 'DROP FUNCTION IF EXISTS public.ga_equipment_facility_rls', 'DROP INDEX IF EXISTS public.idx_ga_equipment_asset_code_prefix']) expect(r).toContain(x);
    expect(read(`${prod}.verify.sql`)).not.toMatch(WRITE);
  });
  it('M8 前置檢查腳本與 README、113／114／116 verify 的 md5 列接受後續版本', () => {
    expect(fs.existsSync(path.join(root, 'scripts/check-ga-b2-m8-readiness.cjs'))).toBe(true);
    const r = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(r).toContain('117b `ga_b2_review_fixes`');
    expect(r).toContain('check-ga-b2-m8-readiness.cjs');
    expect(read('docs/vue-workspace/parity-plan/m9-sql/113_ga_b2_card_from_part.verify.sql')).toContain("IN ('aec5baa93adf4f1b5cb979cc2a687f7b', '20bf3b680c02fca247a22b21f753a6b5', 'afe6f1d2a47e218e4815b4d1c7447c67')");
  });
});

describe('GAB2 補丁 128（期初建檔倉庫卡也出貼標待辦）', () => {
  const dev = 'supabase/workspace-dev/20261210100000_ga_b2_opening_label_todo';
  const prod = 'docs/vue-workspace/parity-plan/m9-sql/128_ga_b2_opening_label_todo';
  const OLD = "onboarding = CASE WHEN c.label_spec = 'NONE' OR o.store_id IS NULL THEN 'COMPLETED' ELSE 'NEEDS_EQUIPMENT_PHOTO' END";
  const NEW = "onboarding = CASE WHEN c.label_spec = 'NONE' THEN 'COMPLETED' WHEN o.holder = 'WAREHOUSE' OR o.store_id IS NOT NULL THEN 'NEEDS_EQUIPMENT_PHOTO' ELSE 'COMPLETED' END";
  const count = (s: string, sub: string) => s.split(sub).length - 1;
  it('五個檔案與套用腳本都存在、LF、無 NUL；套用腳本有環境守衛與 rollback 開關', () => {
    for (const f of [`${dev}.sql`, `${dev}.rollback.sql`, `${prod}.sql`, `${prod}.rollback.sql`, `${prod}.verify.sql`]) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(200);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
    const s = read('scripts/apply-workspace-ga-b2-opening-label-todo-dev.cjs');
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('--rollback');
    expect(s).toContain('20261210100000_ga_b2_opening_label_todo');
  });
  it('正式區與 DEV 本體一致；交易包起來；舊片段恰好一次才替換、已套用不動、備份鍵 ga_b2_128', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${prod}.sql`))).toBe(body(read(`${dev}.sql`)));
    expect(body(read(`${prod}.rollback.sql`))).toBe(body(read(`${dev}.rollback.sql`)));
    const t = read(`${prod}.sql`);
    expect(t).toMatch(/BEGIN;\nSET LOCAL lock_timeout = '10s';/);
    expect(t.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(t).toContain(OLD);
    expect(t).toContain(NEW);
    expect(t).toContain('pg_get_functiondef');
    expect(t).toContain('n_old <> 1 OR n_new <> 0');
    expect(t).toContain("'ga_b2_128:ga_ws_property_opening_import(jsonb,text,text,boolean)'");
    expect(t).toContain('ga_m7m8_function_backups');
  });
  it('115 檔恰好含一次舊片段（不被改動）；120 檔已內含 128 的新規則（正式區順序 128 先於 120，120 不得把規則蓋回舊版）', () => {
    expect(count(read('supabase/workspace-dev/20261207130000_ga_b2_opening_import_v3.sql'), OLD)).toBe(1);
    expect(count(read('supabase/workspace-dev/20261208110000_ga_p1b_dpos_price_light.sql'), OLD)).toBe(0);
    expect(count(read('supabase/workspace-dev/20261208110000_ga_p1b_dpos_price_light.sql'), NEW)).toBe(1);
    expect(count(read('docs/vue-workspace/parity-plan/m9-sql/120_ga_p1b_dpos_price_light.sql'), NEW)).toBe(1);
  });
  it('規則：NONE 不出待辦、倉庫與門市出待辦、其餘（總部使用單位）不出待辦；verify 唯讀', () => {
    expect(NEW).toMatch(/label_spec = 'NONE' THEN 'COMPLETED' WHEN o\.holder = 'WAREHOUSE' OR o\.store_id IS NOT NULL THEN 'NEEDS_EQUIPMENT_PHOTO' ELSE 'COMPLETED'/);
    const v = read(`${prod}.verify.sql`);
    expect(v).not.toMatch(WRITE);
    expect(v).toContain(NEW);
    expect(read(`${prod}.rollback.sql`)).toContain('DELETE FROM public.ga_m7m8_function_backups');
  });
});
