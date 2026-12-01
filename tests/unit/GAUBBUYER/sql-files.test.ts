import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// ga-ub-buyer-split：SQL 檔靜態檢查。正式區草稿與 DEV 實測檔內容相同（只差註解）；整支取代的函式在 rollback 都有原版、文字替換的段落有標記；
// 新函式不給匿名；不碰統編查核那批改過的買受人公司儲存函式、不改舊報表簽名；verify 與預覽只有 SELECT。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEV = path.join(ROOT, 'supabase', 'workspace-dev', '20261130160000_ga_ub_buyer_split');
const DEV_CLEAN = path.join(ROOT, 'supabase', 'workspace-dev', '20261130160100_ga_ub_buyer_split_dev_cleanup');
const PROD_DIR = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'ga-buyer-split-sql');
const PROD = path.join(PROD_DIR, '01-ga-buyer-split');
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
const WRITE = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|DO|CALL|EXECUTE)\b/i;
const fnBody = (sql: string, name: string) => {
  const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(i, `找不到函式 ${name}`).toBeGreaterThanOrEqual(0);
  const j = sql.indexOf('$function$;', sql.indexOf('AS $function$', i) + 5);
  return sql.slice(i, j + 11);
};
const created = (sql: string) => (sql.match(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g) || []).map((x) => x.replace(/CREATE OR REPLACE FUNCTION public\.|\(/g, ''));
const WHOLE = ['ga_pay_ub_eligible', 'ga_pay_ub_lines_guard', 'ga_pay_ub_bill_lock_check', 'ga_ub_json_ext', 'ga_ws_pay_ub_candidates', 'ga_ws_ub_autofill', 'ga_ws_pay_export_ub', 'ga_pay_ub_json_ext'];
const PUBLIC_NEW = ['ga_ws_ub_buyers', 'ga_ws_buyer_store_list', 'ga_ws_buyer_store_set', 'ga_ws_buyer_store_reapply', 'ga_ws_pay_ub_create_batch', 'ga_ws_ub_report_ex', 'ga_ws_ub_year_matrix_ex', 'ga_ws_ub_report_details_ex'];
const INTERNAL_NEW = ['ga_ub_effective_buyer', 'ga_ub_store_buyer', 'ga_ub_check_buyer', 'ga_ub_resolve_buyer', 'ga_pay_ub_buyer_guard', 'ga_buyer_company_deactivate_unmap', 'ga_ub_store_map_rows', 'ga_pay_ub_batch_groups', 'ga_ub_draft_buyer_check'];
const SWAPPED = ['ga_ws_ub_save', 'ga_utility_bill_before_write', 'ga_ws_pay_ub_create', 'ga_ws_pay_ub_update'];

describe('ga-ub-buyer-split SQL', () => {
  it('正式區 .sql 與 .rollback.sql 和 DEV 檔內容相同（只差註解）', () => {
    expect(code(read(`${PROD}.sql`))).toBe(code(read(`${DEV}.sql`)));
    expect(code(read(`${PROD}.rollback.sql`))).toBe(code(read(`${DEV}.rollback.sql`)));
  });
  it('檔案齊全，README 有白話段落，套用腳本支援 --rollback，不改 supabase/migrations', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${DEV_CLEAN}.sql`, `${DEV_CLEAN}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, path.join(PROD_DIR, '00-preview-before-apply.sql'), path.join(PROD_DIR, 'README.md'), path.join(ROOT, 'scripts', 'apply-workspace-ga-ub-buyer-split-dev.cjs')]) expect(fs.existsSync(f), f).toBe(true);
    const readme = read(path.join(PROD_DIR, 'README.md'));
    for (const h of ['## 01 水電請款依買受人拆單', '### 做了什麼（白話）', '### 先決條件', '### 套用順序', '### 撤回', '### 設計判斷']) expect(readme).toContain(h);
    const script = read(path.join(ROOT, 'scripts', 'apply-workspace-ga-ub-buyer-split-dev.cjs'));
    expect(script).toContain('--rollback');
    expect(script).toContain('assertDevEnvironment');
    expect(script).toContain("startsWith(\"mjpd\")");
    expect(fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).some((f) => /buyer_split/.test(f))).toBe(false);
  });
  it('建立的函式與設計一致：8 支整支取代、8 支對外新函式、9 支內部函式、一支暫時輔助（用完刪除）', () => {
    const dev = read(`${DEV}.sql`);
    expect(created(dev).slice().sort()).toEqual([...WHOLE, ...PUBLIC_NEW, ...INTERNAL_NEW, 'ga_gabs_swap'].sort());
    expect(dev).toContain('DROP FUNCTION IF EXISTS public.ga_gabs_swap(text, text, text, text);');
  });
  it('不碰統編查核那批改過的買受人公司函式，也不重新定義舊報表函式的簽名', () => {
    const dev = read(`${DEV}.sql`);
    for (const n of ['ga_ws_buyer_company_save', 'ga_ws_buyer_company_list', 'ga_ws_buyer_company_deactivate', 'ga_ws_buyer_company_set_default', 'ga_ib1_buyer_rows', 'ga_ib1_pay_set_buyer', 'ga_ib1_pay_buyer_freeze', 'ga_vendor_registry_apply']) expect(dev, n).not.toContain(`FUNCTION public.${n}(`);
    for (const sig of ['ga_ws_ub_report(text, integer, text', 'ga_ws_ub_year_matrix(integer', 'ga_ws_ub_report_details(text, integer, text']) expect(dev, sig).not.toContain(`CREATE OR REPLACE FUNCTION public.${sig}`);
  });
  it('不新增權限碼、不授權給角色；新函式不給匿名、內部函式不給登入者', () => {
    const dev = read(`${DEV}.sql`);
    expect(code(dev)).not.toMatch(/role_permissions|INSERT INTO public\.permissions/i);
    const grants = dev.slice(dev.indexOf('-- ================================================================ 8. 權限'));
    for (const n of PUBLIC_NEW) expect(grants, n).toContain(`'${n}'`);
    for (const n of INTERNAL_NEW) expect(grants, n).toContain(`'${n}'`);
    expect(grants).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon');
    expect(grants).toContain('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role');
    expect(grants).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(grants).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');
    expect(dev).toContain('REVOKE ALL ON public.ga_buyer_company_stores FROM PUBLIC, anon, authenticated;');
    expect(dev).toContain('ALTER TABLE public.ga_buyer_company_store_events ENABLE ROW LEVEL SECURITY;');
    expect(dev).toContain('ALTER TABLE public.ga_utility_bills_buyer_backfill_bak ENABLE ROW LEVEL SECURITY;');
  });
  it('停用或暫停觸發器一定成對恢復（回填與測試清除）', () => {
    for (const f of [`${DEV}.sql`, `${DEV_CLEAN}.sql`]) {
      const s = read(f);
      expect((s.match(/DISABLE TRIGGER/g) || []).length, f).toBe((s.match(/ENABLE TRIGGER/g) || []).length);
    }
    const dev = read(`${DEV}.sql`);
    expect(dev).toContain('ALTER TABLE public.ga_utility_bills DISABLE TRIGGER trg_ga_utility_bills_before_write;');
    expect(dev.indexOf('ENABLE TRIGGER trg_ga_utility_bills_before_write')).toBeGreaterThan(dev.indexOf('DISABLE TRIGGER trg_ga_utility_bills_before_write'));
  });
  it('整支取代的函式：先比對現行定義指紋（被改過就中止）、都有 GABS 標記；rollback 都有不含 GABS 的原版', () => {
    const dev = read(`${DEV}.sql`);
    const rb = read(`${DEV}.rollback.sql`);
    expect(dev).toContain("IF position('GABS' IN v) = 0 AND md5(v) <> r.fp THEN");
    expect(dev.match(/\('public\.\w+\([^']*\)', '[0-9a-f]{32}'\)/g) || []).toHaveLength(8);
    for (const n of WHOLE) {
      expect(fnBody(dev, n), n).toContain('GABS');
      const orig = fnBody(rb, n);
      expect(orig, `${n} 的還原版不應含新版標記`).not.toContain('GABS');
    }
  });
  it('文字替換的函式：錨點必須剛好出現一次、已套用就略過、標記成對；rollback 依標記移除並確認乾淨', () => {
    const dev = read(`${DEV}.sql`);
    const rb = read(`${DEV}.rollback.sql`);
    expect(dev).toContain("IF v_n <> 1 THEN RAISE EXCEPTION '% 現行定義的錨點出現 % 次（預期 1 次），形狀與預期不同，請人工修改'");
    // 已套用過的標記段落先整段移除再重新插入（可重複執行、可升級）；內容沒變就不重寫函式。
    expect((dev.match(/v_def := regexp_replace\(v_cur, E'\\n\[ \\t\]\*\?-- GABS-BEGIN\.\*\?-- GABS-END', '', 'g'\);/g) || []).length).toBe(4);
    expect((dev.match(/IF v_def IS DISTINCT FROM v_cur THEN EXECUTE v_def; END IF;/g) || []).length).toBe(4);
    expect((dev.match(/-- GABS-BEGIN/g) || []).length).toBe((dev.match(/-- GABS-END/g) || []).length);
    for (const n of SWAPPED) expect(rb, n).toContain(`public.${n}(`);
    // 第一個量詞要是非貪婪的（[ \t]*?），整個正規式才會是非貪婪；否則 .*? 會變貪婪，多組標記會一次吃掉中間所有內容。
    expect(rb).toContain("regexp_replace(v_def, E'\\n[ \\t]*?-- GABS-BEGIN.*?-- GABS-END', '', 'g')");
    expect(rb).toContain("RAISE EXCEPTION '函式 % 的 GABS 標記段落無法完整移除，請人工處理'");
  });
  it('rollback：新函式、觸發器、欄位與三張表都移除；有資料先中止（可強制）', () => {
    const rb = read(`${DEV}.rollback.sql`);
    for (const n of [...PUBLIC_NEW, ...INTERNAL_NEW.filter((x) => !['ga_pay_ub_buyer_guard', 'ga_buyer_company_deactivate_unmap'].includes(x))]) expect(rb, n).toMatch(new RegExp(`DROP FUNCTION IF EXISTS public\\.${n}\\(`));
    expect(rb).toContain('DROP TRIGGER IF EXISTS trg_ga_pay_ub_buyer_guard ON public.ga_payment_requests;');
    expect(rb).toContain('DROP TRIGGER IF EXISTS trg_ga_buyer_company_deactivate_unmap ON public.ga_buyer_companies;');
    expect(rb).toContain('DROP FUNCTION IF EXISTS public.ga_pay_ub_buyer_guard();');
    expect(rb).toContain('DROP FUNCTION IF EXISTS public.ga_buyer_company_deactivate_unmap();');
    expect(rb).toContain('ALTER TABLE public.ga_utility_bills DROP COLUMN IF EXISTS buyer_company_id;');
    expect(rb).toContain('ALTER TABLE public.ga_payment_requests DROP COLUMN IF EXISTS split_batch_key;');
    for (const t of ['ga_buyer_company_stores', 'ga_buyer_company_store_events', 'ga_utility_bills_buyer_backfill_bak']) expect(rb).toContain(`DROP TABLE IF EXISTS public.${t};`);
    expect(rb).toContain("current_setting('ga.buyer_split_force_rollback', true)");
    expect(rb).toContain('還原中止');
    // 順序：欄位在函式還原之後才刪
    expect(rb.indexOf('DROP COLUMN IF EXISTS buyer_company_id')).toBeGreaterThan(rb.indexOf('CREATE OR REPLACE FUNCTION public.ga_ub_json_ext('));
  });
  it('資料表與回填：買受人欄位 RESTRICT、一門市一家、事件不可改刪、回填先備份、可重複執行', () => {
    const dev = read(`${DEV}.sql`);
    expect(dev).toContain('ADD COLUMN IF NOT EXISTS buyer_company_id uuid REFERENCES public.ga_buyer_companies(id) ON DELETE RESTRICT');
    expect(dev).toContain('store_id uuid PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE');
    expect(dev).toContain('EXECUTE FUNCTION public.ga_ib1_events_immutable()');
    expect(dev).toContain("CHECK (event_type IN ('set', 'move', 'clear', 'auto_clear', 'reapply'))");
    expect(dev).toContain("CHECK (source IN ('REQUEST', 'STORE', 'DEFAULT'))");
    expect(dev.match(/ON CONFLICT \(bill_id\) DO NOTHING/g)).toHaveLength(2);
    expect(dev.indexOf('INSERT INTO public.ga_utility_bills_buyer_backfill_bak')).toBeLessThan(dev.indexOf('UPDATE public.ga_utility_bills b SET buyer_company_id'));
    expect(dev).toContain("b.deleted_at IS NULL");
    expect(dev).toContain('ON DELETE CASCADE');
  });
  it('帳單與請款單買受人必須相同：eligible 把買受人檢查放在最後、明細守門、請款單買受人守門、鎖定欄位含買受人', () => {
    const dev = read(`${DEV}.sql`);
    const el = fnBody(dev, 'ga_pay_ub_eligible');
    expect(el.indexOf("'BILL_BUYER_MISMATCH'")).toBeGreaterThan(el.indexOf("'BILL_IN_OTHER_REQUEST'"));
    expect(el).toContain('IF p_pr IS NOT NULL THEN');
    expect(el).toContain('買受人不同：這筆帳單是「');
    expect(fnBody(dev, 'ga_pay_ub_lines_guard')).toContain("'BILL_BUYER_MISMATCH'");
    const lock = fnBody(dev, 'ga_pay_ub_bill_lock_check');
    expect(lock).toContain('n.buyer_company_id');
    expect(lock).toContain('o.buyer_company_id');
    expect(fnBody(dev, 'ga_pay_ub_buyer_guard')).toContain("'BILL_BUYER_MISMATCH'");
    expect(dev).toContain('BEFORE UPDATE OF buyer_company_id ON public.ga_payment_requests');
    expect(fnBody(dev, 'ga_ub_json_ext')).toContain('"delete","buyer_company_id"');
  });
  it('拆單建立：單一函式（單一交易）、先鎖全部帳單、依買受人分組、組數上限、冪等鍵每組衍生、不接受買受人', () => {
    const f = fnBody(read(`${DEV}.sql`), 'ga_ws_pay_ub_create_batch');
    expect(f).toContain("pg_advisory_xact_lock(hashtextextended('ga_pay_request_create:' || v_key, 0))");
    expect(f).toContain('PERFORM 1 FROM public.ga_utility_bills WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE');
    expect(f).toContain("IF p ? 'buyer_company_id' THEN RETURN public.ga_rq_err(400, 'BUYER_BY_BILLS'");
    expect(f).toContain("'TOO_MANY_BUYERS'");
    expect(f).toContain("v_key || '#' || substr(md5(COALESCE(g.bid::text, 'none')), 1, 8)");
    expect(f).toContain('idempotency_key = v_key OR x.split_batch_key = v_key');
    expect(f).toContain("'IDEMPOTENCY_CONFLICT'");
    expect(f).toContain('EXCEPTION WHEN OTHERS THEN');
    expect(f).toContain('ga_pay_ub_apply_bills');
    expect(f).toContain("'split', jsonb_build_object('batch_key', v_key");
    expect(f).toContain('public.ga_pay_can_manage(v_uid)');
    expect(f).toContain('public.ga_ub_can_manage(v_uid)');
  });
  it('新函式權限與保護：買受人清單需水電檢視；門市設定需請款管理；歷史帳單改買受人需請款管理＋水電管理；報表需水電檢視', () => {
    const dev = read(`${DEV}.sql`);
    expect(fnBody(dev, 'ga_ws_ub_buyers')).toContain('public.ga_ub_can_view(v_uid)');
    expect(fnBody(dev, 'ga_ws_buyer_store_list')).toContain('public.ga_pay_can_view(v_uid) OR public.ga_po_can_view(v_uid) OR public.ga_ub_can_view(v_uid)');
    const set = fnBody(dev, 'ga_ws_buyer_store_set');
    expect(set).toContain('public.ga_pay_can_manage(v_uid)');
    expect(set).toContain("'STORE_ALREADY_MAPPED'");
    expect(set).toContain("'STALE'");
    expect(set).toContain("pg_advisory_xact_lock(hashtextextended('ga_buyer_company_stores', 0))");
    const re = fnBody(dev, 'ga_ws_buyer_store_reapply');
    expect(re).toContain('public.ga_pay_can_manage(v_uid)');
    expect(re).toContain('public.ga_ub_can_manage(v_uid)');
    expect(re).toContain("COALESCE(p_dry_run, true)");
    for (const n of ['ga_ws_ub_report_ex', 'ga_ws_ub_year_matrix_ex', 'ga_ws_ub_report_details_ex']) {
      const b = fnBody(dev, n);
      expect(b, n).toContain('public.ga_ub_can_view(v_uid)');
      expect(b, n).toContain('COALESCE(b.buyer_company_id, v_defb)');
      expect(b, n).toContain('v_defb uuid := public.ga_ib1_buyer_default_id()');
      expect(b, n).toContain("fs.is_franchise IS TRUE");
      expect(b, n).toContain("'BUYER_NOT_FOUND'");
      expect(b, n).toContain("'filters'");
    }
  });
  it('DEV 清除函式：刪測試買受人公司前先看帳單是否還參照；只有 DEV 檔，正式區草稿不含', () => {
    const c = read(`${DEV_CLEAN}.sql`);
    expect(c).toContain('ga_utility_bills ub WHERE ub.buyer_company_id = c.id');
    expect(c).toContain('trg_ga_bc_store_events_immutable');
    expect(read(`${DEV_CLEAN}.rollback.sql`)).not.toContain('GABS');
    expect(read(`${PROD}.sql`)).not.toContain('ga_dev_cleanup');
  });
  it('審查修正：草稿請款單內的帳單改買受人當下擋下（帳單寫入觸發器）', () => {
    const dev = read(`${DEV}.sql`);
    const chk = fnBody(dev, 'ga_ub_draft_buyer_check');
    expect(chk).toContain("q.status = 'DRAFT'");
    expect(chk).toContain("'BILL_BUYER_MISMATCH'");
    expect(chk).toContain('請先把它從請款單移出');
    expect(dev).toContain("IF TG_OP = 'UPDATE' AND NEW.buyer_company_id IS DISTINCT FROM OLD.buyer_company_id THEN\n    PERFORM public.ga_ub_draft_buyer_check(NEW.id, NEW.buyer_company_id);");
  });
  it('審查修正：門市歷史帳單改買受人——試算可看未儲存的勾選、稽核事件與實際更新同一個動作、list 回 can_reapply', () => {
    const dev = read(`${DEV}.sql`);
    const re = fnBody(dev, 'ga_ws_buyer_store_reapply');
    expect(re).toContain('IF v_dry AND p_store_ids IS NOT NULL THEN');
    expect(re).toContain('RETURNING b.id, b.store_id, o.old_buyer');
    expect(re).toContain("INSERT INTO public.ga_buyer_company_store_events");
    expect(re).toContain('FROM upd u GROUP BY u.store_id');
    expect(re).not.toContain('FOR r IN SELECT b.store_id');
    expect(fnBody(dev, 'ga_ws_buyer_store_list')).toContain("'can_reapply', public.ga_pay_can_manage(v_uid) AND public.ga_ub_can_manage(v_uid)");
  });
  it('審查修正：買受人清單可附有帳單的已停用公司（報表用）；舊的無參數版本先移除', () => {
    const dev = read(`${DEV}.sql`);
    expect(dev).toContain('DROP FUNCTION IF EXISTS public.ga_ws_ub_buyers();');
    const b = fnBody(dev, 'ga_ws_ub_buyers');
    expect(b).toContain('p_include_inactive boolean DEFAULT false');
    expect(b).toContain("'is_active', c.is_active");
    expect(b).toContain('b.buyer_company_id = c.id AND b.deleted_at IS NULL');
    expect(read(`${DEV}.rollback.sql`)).toContain('DROP FUNCTION IF EXISTS public.ga_ws_ub_buyers(boolean);');
  });
  it('審查修正：拆單建立與舊的單張建立鎖順序一致（請款單號 → 帳單）；整批 200 張的訊息講清楚', () => {
    const f = fnBody(read(`${DEV}.sql`), 'ga_ws_pay_ub_create_batch');
    expect(f.indexOf('PERFORM public.ga_next_pr_no();')).toBeGreaterThan(0);
    expect(f.indexOf('PERFORM public.ga_next_pr_no();')).toBeLessThan(f.indexOf('PERFORM 1 FROM public.ga_utility_bills WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE'));
    expect(f).toContain('整批最多 200 張帳單');
    expect(f).toContain('整批（拆成幾張請款單都合計）最多 200 張');
  });
  it('審查修正：rollback 在有帳單的買受人不是公司預設時中止（可強制）；回填備份表註解寫明存的是回填後的值', () => {
    const rb = read(`${DEV}.rollback.sql`);
    expect(rb).toContain('buyer_company_id IS NOT NULL AND buyer_company_id IS DISTINCT FROM public.ga_ib1_buyer_default_id()');
    expect(rb).toContain('還原中止：有帳單的買受人不是公司預設');
    expect(read(`${DEV}.sql`)).toContain('buyer_company_id 是回填後的值，不是回填前的值');
  });
  it('verify 與預覽只有 SELECT，沒有寫入', () => {
    for (const f of [`${PROD}.verify.sql`, path.join(PROD_DIR, '00-preview-before-apply.sql')]) {
      const sql = code(read(f));
      expect(sql).toMatch(/^SELECT/);
      expect(sql.replace(/'[^']*'/g, "''")).not.toMatch(WRITE);
    }
    expect(read(`${PROD}.verify.sql`).match(/'pass' ELSE 'fail'/g)!.length).toBeGreaterThanOrEqual(12);
  });
  it('檔案用 LF、不含 NUL', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${DEV_CLEAN}.sql`, `${DEV_CLEAN}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, path.join(PROD_DIR, '00-preview-before-apply.sql'), path.join(PROD_DIR, 'README.md')]) {
      const raw = fs.readFileSync(f, 'utf8');
      expect(raw.includes('\r'), f).toBe(false);
      expect(raw.includes('\u0000'), f).toBe(false);
    }
  });
});
