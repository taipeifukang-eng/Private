import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// ga-s2 F1 日期補登：SQL 檔靜態檢查。正式區草稿與 DEV 實測檔內容相同（只差註解）；三支既有函式整支覆蓋、rollback 還原原版、錨點預檢、verify／00 只讀。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEV_DIR = path.join(ROOT, 'supabase', 'workspace-dev');
const PROD_DIR = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'ga-s2-journey-sql');
const DEV_REQ = path.join(DEV_DIR, '20261128100000_ga_s2_req_reported_on');
const DEV_PO = path.join(DEV_DIR, '20261128110000_ga_s2_po_ordered_on');
const PROD_REQ = path.join(PROD_DIR, '01-ga-s2-req-reported-on');
const PROD_PO = path.join(PROD_DIR, '02-ga-s2-po-ordered-on');
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
const WRITE = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|DO|CALL|EXECUTE)\b/i;
const fnBody = (sql: string, name: string) => {
  const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(i, `找不到函式 ${name}`).toBeGreaterThanOrEqual(0);
  const j = sql.indexOf('$function$;', sql.indexOf('AS $function$', i) + 5);
  return sql.slice(i, j + 11);
};

describe('ga-s2 F1 SQL', () => {
  it('正式區 .sql 與 .rollback.sql 和 DEV 檔內容相同（只差註解）', () => {
    expect(code(read(`${PROD_REQ}.sql`))).toBe(code(read(`${DEV_REQ}.sql`)));
    expect(code(read(`${PROD_REQ}.rollback.sql`))).toBe(code(read(`${DEV_REQ}.rollback.sql`)));
    expect(code(read(`${PROD_PO}.sql`))).toBe(code(read(`${DEV_PO}.sql`)));
    expect(code(read(`${PROD_PO}.rollback.sql`))).toBe(code(read(`${DEV_PO}.rollback.sql`)));
  });
  it('檔案齊全；README 有 F1 段落（先決條件、套用順序、撤回、風險）；不改 supabase/migrations', () => {
    for (const f of [`${DEV_REQ}.sql`, `${DEV_REQ}.rollback.sql`, `${DEV_PO}.sql`, `${DEV_PO}.rollback.sql`, `${PROD_REQ}.verify.sql`, `${PROD_PO}.verify.sql`, path.join(PROD_DIR, '00-preview-before-apply.sql'), path.join(PROD_DIR, 'README.md')]) {
      expect(fs.existsSync(f), f).toBe(true);
    }
    const readme = read(path.join(PROD_DIR, 'README.md'));
    const sec = readme.slice(readme.indexOf('## 01、02 日期補登'));
    expect(sec.length).toBeGreaterThan(400);
    for (const h of ['### 先決條件', '### 套用順序', '### 撤回', '### 風險']) expect(sec).toContain(h);
    expect(sec).toContain('pg_get_functiondef');
    expect(sec).toContain('採購分析');
    expect(fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).some((f) => /reported_on|ordered_on|ga_s2/.test(f))).toBe(false);
  });
  it('需求單：reported_on 先回填再設預設與 NOT NULL，不是直接 ADD COLUMN NOT NULL DEFAULT', () => {
    const sql = code(read(`${DEV_REQ}.sql`));
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS reported_on date;');
    expect(sql).not.toMatch(/ADD COLUMN[^;]*reported_on date[^;]*NOT NULL/i);
    const iAdd = sql.indexOf('ADD COLUMN IF NOT EXISTS reported_on date;');
    const iFill = sql.indexOf("SET reported_on = (created_at AT TIME ZONE 'Asia/Taipei')::date WHERE reported_on IS NULL");
    const iNotNull = sql.indexOf('ALTER COLUMN reported_on SET NOT NULL');
    expect(iAdd).toBeGreaterThanOrEqual(0);
    expect(iFill).toBeGreaterThan(iAdd);
    expect(iNotNull).toBeGreaterThan(iFill);
    expect(sql).toContain("ALTER COLUMN reported_on SET DEFAULT ((now() AT TIME ZONE 'Asia/Taipei')::date)");
    expect(sql).toContain('idx_ga_service_requests_reported');
  });
  it('需求單：ga_ws_req_create 驗證（未來、過舊、格式）、寫入欄位、事件 metadata；原有規則逐字保留', () => {
    const f = fnBody(read(`${DEV_REQ}.sql`), 'ga_ws_req_create');
    for (const k of ['REPORTED_ON_FUTURE', 'REPORTED_ON_TOO_OLD', 'REPORTED_ON_INVALID', '實際提出日不可晚於今天', "v_reported < v_today - 60"]) expect(f).toContain(k);
    expect(f).toContain('public_progress, reported_on)');
    expect(f).toContain("'backfilled', v_reported <> v_today");
    // 事件時間不動：沒有任何更新事件 created_at
    expect(f).not.toMatch(/SET[^;]*created_at/i);
    for (const k of ['STORE_REQUIRED', 'STORE_SCOPE', 'PERMISSION_DENIED', 'ga_req_create:', 'pg_advisory_xact_lock', "interval '30 minutes'", 'idempotency_key']) expect(f).toContain(k);
  });
  it('採購單：ordered_on 可空；觸發器只在 ordered_at 由空變有值時寫；旗標沒設＝今天', () => {
    const sql = code(read(`${DEV_PO}.sql`));
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS ordered_on date;');
    expect(sql).not.toMatch(/ordered_on date NOT NULL/i);
    expect(sql).toContain('IF OLD.ordered_at IS NULL AND NEW.ordered_at IS NOT NULL THEN');
    expect(sql).toContain("current_setting('app.ga_po_ordered_on', true)");
    expect(sql).toContain('BEFORE UPDATE OF ordered_at ON public.ga_purchase_orders');
  });
  it('採購單：ga_ws_po_place_order 驗日期、設旗標後呼叫原 ga_ws_po_action，不檢查採購單建立日，授權只給登入者', () => {
    const sql = read(`${DEV_PO}.sql`);
    const i = sql.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_po_place_order(');
    const f = sql.slice(i, sql.indexOf('$$;', sql.indexOf('AS $$', i) + 5) + 3);
    for (const k of ['ORDERED_ON_FUTURE', 'ORDERED_ON_TOO_OLD', '實際下訂日不可晚於今天', "set_config('app.ga_po_ordered_on'", "public.ga_ws_po_action(p_id, 'place_order', p_expected_updated_at, p_note)"]) expect(f).toContain(k);
    expect(f).not.toContain('created_at');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.ga_ws_po_place_order(uuid, timestamptz, date, text) FROM PUBLIC, anon;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.ga_ws_po_place_order(uuid, timestamptz, date, text) TO authenticated;');
  });
  it('採購單：只整支覆蓋 ga_ws_po_receive、ga_ws_po_price_history，不碰 ga_ws_po_action、ga_po_data、ga_ws_po_list', () => {
    const dev = read(`${DEV_PO}.sql`);
    const created = (dev.match(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g) || []).map((x) => x.replace(/CREATE OR REPLACE FUNCTION public\.|\(/g, ''));
    expect(created.slice().sort()).toEqual(['ga_po_set_ordered_on', 'ga_ws_po_place_order', 'ga_ws_po_price_history', 'ga_ws_po_receive']);
    const recv = fnBody(dev, 'ga_ws_po_receive');
    expect(recv).toContain('COALESCE(v_po.ordered_on, (v_po.ordered_at AT TIME ZONE \'Asia/Taipei\')::date)');
    for (const k of ['DATE_BEFORE_ORDER', 'GAIB1-S3', 'FUTURE_DATE', 'DATE_INVALID', 'ga_po_raise']) expect(recv).toContain(k);
    const hist = fnBody(dev, 'ga_ws_po_price_history');
    expect(hist).toContain("'backfilled', t.backfilled");
    expect(hist).toContain('po_price_history_limit');
  });
  it('rollback：還原原版（不含 ordered_on／reported_on／backfilled），有補登資料時中止，最後移除欄位', () => {
    const reqRb = read(`${DEV_REQ}.rollback.sql`);
    expect(fnBody(reqRb, 'ga_ws_req_create')).not.toMatch(/reported_on|REPORTED_ON/);
    expect(reqRb).toContain('已有補登的需求單');
    expect(code(reqRb)).toContain('DROP COLUMN IF EXISTS reported_on');
    expect(code(reqRb)).toContain('DROP INDEX IF EXISTS public.idx_ga_service_requests_reported');
    const poRb = read(`${DEV_PO}.rollback.sql`);
    expect(fnBody(poRb, 'ga_ws_po_receive')).not.toContain('ordered_on');
    expect(fnBody(poRb, 'ga_ws_po_receive')).toContain('GAIB1-S3');
    expect(fnBody(poRb, 'ga_ws_po_price_history')).not.toMatch(/ordered_on|backfilled/);
    expect(poRb).toContain('已有補登的採購單');
    for (const k of ['DROP TRIGGER IF EXISTS trg_ga_purchase_orders_ordered_on', 'DROP FUNCTION IF EXISTS public.ga_po_set_ordered_on()', 'DROP FUNCTION IF EXISTS public.ga_ws_po_place_order(uuid, timestamptz, date, text)', 'DROP COLUMN IF EXISTS ordered_on']) expect(code(poRb)).toContain(k);
  });
  it('錨點預檢：覆蓋前檢查現行定義含原版特徵字串，不符就中止；02 要求 ib1 已套用', () => {
    const req = read(`${DEV_REQ}.sql`);
    expect(req).toContain("d NOT LIKE '%ga_req_create:%'");
    expect(req).toContain('RAISE EXCEPTION');
    const po = read(`${DEV_PO}.sql`);
    expect(po).toContain("d NOT LIKE '%DATE_BEFORE_ORDER%' OR d NOT LIKE '%GAIB1-S3%'");
    expect(po).toContain("to_regprocedure('public.ga_ib1_po_header_ext(uuid,jsonb)') IS NULL");
    // 預檢在任何寫入之前
    expect(po.indexOf('RAISE EXCEPTION')).toBeLessThan(po.indexOf('ALTER TABLE'));
    expect(req.indexOf('RAISE EXCEPTION')).toBeLessThan(req.indexOf('ALTER TABLE'));
  });
  it('不新增權限碼、不授權角色、不建新資料表', () => {
    for (const f of [`${DEV_REQ}.sql`, `${DEV_PO}.sql`]) {
      expect(code(read(f))).not.toMatch(/role_permissions|INSERT INTO public\.(permissions|role_permissions)|CREATE TABLE/i);
    }
  });
  it('verify 與 00-preview 只有 SELECT，沒有寫入', () => {
    for (const f of [`${PROD_REQ}.verify.sql`, `${PROD_PO}.verify.sql`, path.join(PROD_DIR, '00-preview-before-apply.sql')]) {
      const sql = code(read(f));
      expect(sql, f).toMatch(/^SELECT/);
      expect(sql.replace(/'[^']*'/g, "''"), f).not.toMatch(WRITE);
    }
  });
  it('檔案用 LF、不含 NUL', () => {
    for (const f of [`${DEV_REQ}.sql`, `${DEV_REQ}.rollback.sql`, `${DEV_PO}.sql`, `${DEV_PO}.rollback.sql`, `${PROD_REQ}.sql`, `${PROD_REQ}.rollback.sql`, `${PROD_REQ}.verify.sql`, `${PROD_PO}.sql`, `${PROD_PO}.rollback.sql`, `${PROD_PO}.verify.sql`, path.join(PROD_DIR, '00-preview-before-apply.sql'), path.join(PROD_DIR, 'README.md')]) {
      const raw = fs.readFileSync(f, 'utf8');
      expect(raw.includes('\r'), f).toBe(false);
      expect(raw.includes('\u0000'), f).toBe(false);
    }
  });
});
