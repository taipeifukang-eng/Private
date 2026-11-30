import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// ga-vendor-registry：SQL 檔靜態檢查。正式區草稿與 DEV 實測檔內容相同（只差註解）；防偽造三道（觸發器、寫入函式只給 service_role、儲存函式不讀查核欄位）；四支既有函式以文字替換修改且 rollback 對稱。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEV = path.join(ROOT, 'supabase', 'workspace-dev', '20261130140000_ga_vendor_registry');
const PROD_DIR = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'ga-vendor-registry-sql');
const PROD = path.join(PROD_DIR, '01-ga-vendor-registry');
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
const WRITE = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|DO|CALL|EXECUTE)\b/i;
const dev = read(`${DEV}.sql`);
const rb = read(`${DEV}.rollback.sql`);

describe('ga-vendor-registry SQL', () => {
  it('換行字元不影響套用與撤回：每一處多行錨點比對前都先去掉回車字元；保留上一次結果時支援 kept_status 重算', () => {
    const strip = (sql: string) => sql.split("v_o := replace(v_o, E'\\r', ''); v_n := replace(v_n, E'\\r', '');").length - 1;
    const news = (sql: string) => sql.split('v_new := replace(v_def, v_o, v_n);').length - 1;
    expect(strip(dev)).toBe(news(dev));
    expect(strip(rb)).toBe(news(rb));
    expect(news(dev)).toBeGreaterThanOrEqual(6);
    expect(dev).toContain("r ->> 'kept_status'");
    expect(dev).toContain('registry_status = v_kept_status');
  });
  it('正式區 .sql 與 .rollback.sql 和 DEV 檔內容相同（只差註解）', () => {
    expect(code(read(`${PROD}.sql`))).toBe(code(dev));
    expect(code(read(`${PROD}.rollback.sql`))).toBe(code(rb));
  });
  it('檔案齊全，README 有白話段落與必備小節（含 Vercel 境外 IP 提醒），不改 supabase/migrations', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, path.join(PROD_DIR, 'README.md'), path.join(ROOT, 'scripts', 'apply-workspace-ga-vendor-registry-dev.cjs')]) expect(fs.existsSync(f), f).toBe(true);
    const readme = read(path.join(PROD_DIR, 'README.md'));
    for (const h of ['### 做了什麼', '### 先決條件', '### 套用順序', '### 撤回', '### 設計判斷', 'bom1']) expect(readme).toContain(h);
    expect(fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).some((f) => /vendor_registry/.test(f))).toBe(false);
  });
  it('套用腳本：只認 DEV（mjpd）、支援 --rollback、不讀 .env.local 與 production', () => {
    const s = read(path.join(ROOT, 'scripts', 'apply-workspace-ga-vendor-registry-dev.cjs'));
    expect(s).toContain('mjpd');
    expect(s).toContain('--rollback');
    expect(s).toContain('20261130140000_ga_vendor_registry');
    expect(s.replace(/^\/\/.*$/gm, '')).not.toMatch(/\.env\.local|\.env\.production|dotenv/);
  });
  it('8 個查核欄位都是新增欄位（可為空）與合法值檢查；沒有新權限碼、資料表、角色授權', () => {
    for (const c of ['registry_status', 'registry_checked_at', 'registry_source', 'registry_name', 'registry_address', 'registry_hq_tax_id', 'registry_hq_name', 'registry_status_desc']) expect(dev).toContain(`ADD COLUMN IF NOT EXISTS ${c} `);
    expect(dev).toContain("registry_status IN ('MATCH', 'NAME_MISMATCH', 'NOT_FOUND', 'DISSOLVED', 'UNAVAILABLE', 'CHECKSUM_INVALID')");
    expect(dev).toContain("registry_source IN ('FIA_BIZ', 'FIA_NONBIZ', 'FIA_SCHOOL', 'GCIS')");
    expect(code(dev)).not.toMatch(/role_permissions|INSERT INTO public\.permissions|CREATE TABLE/i);
  });
  it('防偽造 1：寫入函式只開放 service_role，登入者與匿名沒有執行權限', () => {
    expect(dev).toContain('REVOKE ALL ON FUNCTION public.ga_vendor_registry_apply(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;');
    expect(dev).toContain('GRANT EXECUTE ON FUNCTION public.ga_vendor_registry_apply(uuid, jsonb, text) TO service_role;');
    expect(dev).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.ga_vendor_registry_apply[^;]*TO authenticated/);
    const apply = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_vendor_registry_apply('), dev.indexOf('REVOKE ALL ON FUNCTION public.ga_vendor_registry_apply'));
    expect(apply).toContain('SECURITY DEFINER');
    expect(apply).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(apply).toContain('FOR UPDATE');
    expect(apply).toContain('TAX_CHANGED'); // 查詢期間統編被改掉不能寫入
    expect(apply).toContain('registry_checked_at = now()'); // 查核時間用資料庫時間，不收前端的值
    expect(apply).not.toContain("r ->> 'checked_at'");
  });
  it('防偽造 2：觸發器擋登入者直接寫入或修改查核欄位；統編變動自動清空；寫入函式保留 updated_at', () => {
    const g = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_vendors_registry_guard()'), dev.indexOf('REVOKE ALL ON FUNCTION public.ga_vendors_registry_guard()'));
    expect(g).not.toContain('SECURITY DEFINER'); // 以呼叫者身分執行，current_user 才能分辨登入者與擁有者
    expect(g).toContain("current_user IN ('authenticated', 'anon')");
    expect(g).toContain('REGISTRY_READONLY');
    expect(g).toContain("ERRCODE = '42501'");
    expect(g).toContain('NEW.registry_status := NULL');
    expect(g).toContain("current_setting('ga.vendor_registry_apply', true) = 'on'");
    expect(g).toContain('NEW.updated_at := OLD.updated_at');
    expect(g.replace(/--.*$/gm, '')).not.toContain('ga_vd_norm_tax'); // 登入者沒有該函式的執行權限，觸發器不能呼叫
    expect(dev).toContain('CREATE TRIGGER trg_ga_vendors_zz_registry_guard BEFORE INSERT OR UPDATE ON public.ga_vendors');
    expect(rb).toContain('DROP TRIGGER IF EXISTS trg_ga_vendors_zz_registry_guard ON public.ga_vendors;');
  });
  it('防偽造 3：廠商儲存函式不讀 payload 的 registry_*（只換掉檢查碼提醒那一行）', () => {
    expect(dev).not.toMatch(/p_payload\s*\?\s*'registry_/);
    expect(dev).toContain("RETURN public.ga_rq_err(400, 'TAX_CHECKSUM_INVALID'");
    expect(dev).toContain("v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'TAX_CHECKSUM'");
  });
  it('四支既有函式都以「讀現行定義做文字替換」修改：形狀不符中止、已套用略過、rollback 逐段還原', () => {
    for (const n of ['ga_ws_vendor_save(uuid,jsonb,timestamp with time zone)', 'ga_vd_json(public.ga_vendors,boolean)', 'ga_ws_vendor_list(jsonb,integer,integer)', 'ga_ws_buyer_company_save(jsonb,text,timestamp with time zone)']) {
      expect(dev).toContain(`pg_get_functiondef('public.${n}'::regprocedure)`);
      expect(rb).toContain(`pg_get_functiondef('public.${n}'::regprocedure)`);
    }
    expect((dev.match(/RAISE EXCEPTION '[^']*請人工/g) || []).length).toBeGreaterThanOrEqual(6);
    expect(dev).toContain("E'\\r'"); // 現行定義可能含 CRLF，先去掉再比對
    expect(dev).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(ga_ws_vendor_save|ga_vd_json|ga_ws_vendor_list|ga_ws_buyer_company_save)\(/); // 沒有整支覆蓋
  });
  it('可見性：精簡版 JSON 只加 registry_status／checked_at，其餘六欄只在完整版（與統編同等級）', () => {
    const slim = dev.match(/v_o := \$gavr\$'email', v\.email, 'updated_at', v\.updated_at\);\$gavr\$;\s*v_n := \$gavr\$([^$]*)\$gavr\$/)![1];
    expect(slim).toContain("'registry_status'");
    expect(slim).toContain("'registry_checked_at'");
    expect(slim).not.toMatch(/registry_(source|name|address|hq|status_desc)/);
    const full = dev.match(/v_o := \$gavr\$'bank_account_name', v\.bank_account_name,\$gavr\$;\s*v_n := \$gavr\$([^$]*)\$gavr\$/)![1];
    for (const k of ['registry_source', 'registry_name', 'registry_address', 'registry_hq_tax_id', 'registry_hq_name', 'registry_status_desc']) expect(full).toContain(`'${k}'`);
  });
  it('rollback：移除寫入函式、觸發器、檢查條件與 8 個欄位；不留 TAX_CHECKSUM_INVALID 以外的新東西', () => {
    expect(rb).toContain('DROP FUNCTION IF EXISTS public.ga_vendor_registry_apply(uuid, jsonb, text);');
    expect(rb).toContain('DROP FUNCTION IF EXISTS public.ga_vendors_registry_guard();');
    expect(rb).toContain('DROP CONSTRAINT IF EXISTS ga_vendors_registry_check');
    for (const c of ['registry_status', 'registry_checked_at', 'registry_source', 'registry_name', 'registry_address', 'registry_hq_tax_id', 'registry_hq_name', 'registry_status_desc']) expect(rb).toContain(`DROP COLUMN IF EXISTS ${c};`);
  });
  it('verify 只有 SELECT，沒有寫入', () => {
    const sql = code(read(`${PROD}.verify.sql`));
    expect(sql).toMatch(/^SELECT/);
    expect(sql.replace(/'[^']*'/g, "''")).not.toMatch(WRITE);
  });
  it('檔案用 LF、不含 NUL', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, path.join(PROD_DIR, 'README.md')]) {
      const raw = fs.readFileSync(f, 'utf8');
      expect(raw.includes('\r'), f).toBe(false);
      expect(raw.includes('\u0000'), f).toBe(false);
    }
  });
});

describe('差異清單腳本', () => {
  it('唯讀：只送 SELECT、不呼叫寫入、不印連線字串、不讀 production 環境檔；--db-url 用環境變數傳給子程序', () => {
    const s = read(path.join(ROOT, 'scripts', 'ga-vendor-registry-report.cjs'));
    const body = s.replace(/^\s*\/\/.*$/gm, '');
    expect(body).toContain('只允許唯讀 SELECT');
    expect(body).toContain('const SQL = "select ');
    expect(body).not.toMatch(/\.rpc\(|\.insert\(|\.update\(|\.delete\(|ga_vendor_registry_apply/);
    expect(body).not.toMatch(/\.env\.local|\.env\.production|dotenv|\.env\.m9/);
    expect(body).toContain('$env:GA_REPORT_DB_URL');
    expect(body).not.toMatch(/console\.(log|error)\([^)]*dbUrl/);
    expect(body).toContain('--db-url');
    expect(body).toContain('--rate');
  });
});
