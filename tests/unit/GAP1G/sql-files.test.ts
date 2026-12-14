import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PENDING_CARD_GUARDS } from '@/lib/workspace/general-affairs/po-delivery-rules';

// 第二批 G 組（補丁 125）SQL 檔靜態檢查：檔案成對、正式區與 DEV 本體一致、守衛與備份、verify 的 md5 與檔內函式一致、守衛觸發器逐表、還原對稱、不引用 roles.is_active、不連正式區。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const md5 = (s: string) => crypto.createHash('md5').update(s.replace(/\r/g, '')).digest('hex');
const DEV = 'supabase/workspace-dev/20261209120000_ga_p1g_direct_receive';
const CLEAN = 'supabase/workspace-dev/20261209120500_ga_p1g_dev_cleanup';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/125_ga_p1g_direct_receive';
const SCRIPT = 'scripts/apply-workspace-ga-p1g-direct-receive-dev.cjs';
const REPLACED = [
  'ga_ws_po_receive', 'ga_po_make_card', 'ga_po_items_apply', 'ga_po_header_apply', 'ga_po_check_ready', 'ga_po_data', 'ga_po_receipt_data',
  'ga_ws_transfer_create', 'ga_scrap_equipment_problem', 'ga_ws_stocktake_create', 'ga_ws_handover_create', 'ga_p1c_line_dims',
];
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
function functionBodies(sql: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /CREATE OR REPLACE FUNCTION public\.(\w+)\(([\s\S]*?)AS \$function\$([\s\S]*?)\$function\$/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) out[m[1]] = md5(m[3]);
  return out;
}
const dev = read(`${DEV}.sql`);
const rb = read(`${DEV}.rollback.sql`);
const verify = read(`${PROD}.verify.sql`);
const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');

describe('GAP1G 補丁 125 SQL 檔', () => {
  it('檔案成對存在、LF、無 NUL；套用腳本有環境守衛與 rollback 開關', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, `${CLEAN}.sql`, `${CLEAN}.rollback.sql`]) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(50);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
    const s = read(SCRIPT);
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('--rollback');
    expect(s).toContain(path.basename(DEV));
  });
  it('正式區 .sql 與還原檔的本體跟 DEV 檔一致（只差檔頭註解）', () => {
    expect(body(read(`${PROD}.sql`))).toBe(body(dev));
    expect(body(read(`${PROD}.rollback.sql`))).toBe(body(rb));
  });
  it('交易包起來、鎖逾時、前置守衛、md5 守衛接受前一版與本版（GAP1G 標記）、備份鍵 ga_p1g:', () => {
    expect(dev).toMatch(/BEGIN;\nSET LOCAL lock_timeout = '10s';/);
    expect(dev.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(dev).toContain('Missing prerequisite');
    expect(dev).toContain("position('/* GAP1G */' IN v) = 0");
    expect((dev.match(/INSERT INTO public\.ga_m7m8_function_backups/g) || []).length).toBe(REPLACED.length);
    expect(dev).toContain("'ga_p1g:");
    for (const fn of REPLACED) expect(dev, fn).toContain(`'ga_p1g:${fn}(`);
  });
  it('十二個被替換函式都有 GAP1G 標記；舊簽章的 ga_po_make_card 先刪再建新簽章（12 參數，兩個選填）', () => {
    const bodies = functionBodies(dev);
    for (const fn of REPLACED) {
      expect(bodies[fn], fn).toBeTruthy();
      const m = dev.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?AS \\$function\\$([\\s\\S]*?)\\$function\\$`));
      expect(m![1], `${fn} 缺 GAP1G 標記`).toContain('/* GAP1G */');
    }
    expect(dev).toContain('DROP FUNCTION IF EXISTS public.ga_po_make_card(uuid, uuid, uuid, text, date, numeric, uuid, uuid, uuid, uuid);');
    expect(dev).toMatch(/p_dept_id uuid DEFAULT NULL::uuid, p_confirm_id uuid DEFAULT NULL::uuid\)/);
  });
  it('118 之後可套用：make_card 守衛與備份接受 118 改寫的 10 參數版 b3134fca…；12 參數版本文不寫 category_id（md5 d6193e3e…＝118 $mk12$ 結果）；還原檔有 category_id 守衛', () => {
    expect(dev).toContain("v <> r.expect AND v <> 'b3134fcad471df475767943e059331eb'");
    expect(dev).toContain("IN ('0ed2ec94f3fe252f2261070ea41a6e42', 'b3134fcad471df475767943e059331eb')");
    expect(functionBodies(dev).ga_po_make_card).toBe('d6193e3e331f82c2f6f91363c09e107e');
    expect(dev).not.toContain('inventory_location_id, category_id');
    expect(rb).toContain("position('inventory_location_id, category_id, name' IN definition) > 0");
  });
  it('verify 裡的「本版 md5」＝檔內函式本文實際 md5', () => {
    const bodies = functionBodies(dev);
    for (const fn of REPLACED) {
      const m = verify.match(new RegExp(`'${fn} 是本版'[\\s\\S]*?= '([0-9a-f]{32})'`));
      expect(m, fn).toBeTruthy();
      expect(m![1], fn).toBe(bodies[fn]);
    }
    expect(verify).toContain('ga_p1g:%');
    expect(code(verify)).not.toMatch(/^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE)\b/im);
  });
  it('待確認卡守衛：七張動作資料表各一個 BEFORE INSERT 觸發器（盤點另擋核准套用），與規則檔的守衛清單一致', () => {
    for (const g of PENDING_CARD_GUARDS) {
      expect(dev, g.table).toMatch(new RegExp(`CREATE TRIGGER trg_ga_p1g_guard BEFORE INSERT[^;]*ON public\\.${g.table} FOR EACH ROW EXECUTE FUNCTION public\\.ga_guard_pending_card\\(\\);`));
      expect(rb, g.table).toContain(`DROP TRIGGER IF EXISTS trg_ga_p1g_guard ON public.${g.table};`);
    }
    expect(dev).toContain('BEFORE INSERT OR UPDATE OF applied_at, apply_result ON public.ga_stocktake_items');
    expect(dev).toContain('CARD_PENDING_CONFIRM:');
  });
  it('不新增設備狀態值；確認表狀態四種；舊卡不追溯（遷移不補任何確認列）', () => {
    expect(code(dev)).not.toMatch(/ga_equipment_status_check/);
    expect(dev).toContain("status IN ('PENDING', 'CONFIRMED', 'REPORTED', 'PROXY_CONFIRMED')");
    expect(code(dev)).not.toMatch(/INSERT INTO public\.ga_po_delivery_confirmations\s*\(.*\)\s*SELECT/i);
    expect(dev).toContain('SELECT public.ga_equipment_sync_select_grants();');
  });
  it('不引用 roles.is_active、不碰首頁摘要函式與請款函式、不連正式區', () => {
    for (const t of [dev, rb]) {
      expect(code(t)).not.toMatch(/roles\.is_active|\bFROM public\.roles\b/i);
      expect(code(t)).not.toMatch(/ga_ws_home_summary|ga_hm_counts/);
      expect(code(t)).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_pay_(?!po_unconfirmed)/);
      expect(t).not.toMatch(/\.env\.m9-prod|m9-prod/);
    }
  });
  it('還原檔對稱：新函式、新表、新欄位都有對應的刪除；備份缺漏整支中止', () => {
    const created = Array.from(dev.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)).map((m) => m[1]).filter((n) => !REPLACED.includes(n));
    for (const fn of new Set(created)) expect(rb, fn).toMatch(new RegExp(`DROP FUNCTION IF EXISTS public\\.${fn}\\(`));
    for (const t of ['ga_po_delivery_confirmations', 'ga_dept_receivers']) expect(rb).toContain(`DROP TABLE IF EXISTS public.${t};`);
    expect(rb).toContain('DROP COLUMN IF EXISTS confirm_id');
    expect(rb).toContain('找不到完整的函式備份');
    expect(rb).toContain('舊結構放不下');
  });
  it('DEV 專用清除函式只清 GAP1G- 標記、不寫正式區補丁', () => {
    const c = read(`${CLEAN}.sql`);
    expect(c).toContain("left(p_marker, 6) <> 'GAP1G-'");
    expect(fs.existsSync(path.join(root, 'docs/vue-workspace/parity-plan/m9-sql/125b_ga_p1g_dev_cleanup.sql'))).toBe(false);
  });
});

describe('GAP1G 審查修正（退貨出路、設備卡編輯守衛、回報閉店）', () => {
  it('待確認判斷排除退貨處理（RETURN）；DEV 與正式區一致', () => {
    for (const t of [dev, read(`${PROD}.sql`)]) {
      expect(t).toContain("AND c.release_action IS DISTINCT FROM 'RETURN'); $function$;");
      expect(t).toContain("AND c.release_action IS DISTINCT FROM 'RETURN' ORDER BY");
      expect(t).toContain('CREATE TRIGGER trg_ga_p1g_guard_edit BEFORE UPDATE OF status, store_id, use_department_id ON public.ga_equipment');
      expect(t).toContain('IF v_dt IS NULL OR v_dt NOT IN');
      expect(t).toContain('這間門市已閉店，不能由門市回報，請總務處理');
    }
    expect(rb).toContain('DROP TRIGGER IF EXISTS trg_ga_p1g_guard_edit ON public.ga_equipment;');
  });
});
