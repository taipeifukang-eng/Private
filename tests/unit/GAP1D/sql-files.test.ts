import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// 總務第一期 D 組（補丁 122）SQL 檔靜態檢查：檔案成對、守衛、md5 與函式本文一致、關鍵行為字串、不引用第二批 118 刪的舊表、不連正式區。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const md5 = (s: string) => crypto.createHash('md5').update(s.replace(/\r/g, '')).digest('hex');
const DEV = 'supabase/workspace-dev/20261208130000_ga_p1d_store_tax_history';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/122_ga_p1d_store_tax_history';
const SCRIPT = 'scripts/apply-workspace-ga-p1d-store-tax-history-dev.cjs';
const WRITE = /^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|CALL|DO)\b/im;
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--') && !l.trim().startsWith('//')).join('\n');
const REPLACED = ['ga_ws_ub_save', 'ga_ws_ub_stores', 'ga_ub_json', 'workspace_store_mutate'];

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

describe('GAP1D 補丁 122 SQL 檔', () => {
  it('六個檔案都存在、LF、無 NUL；套用腳本有環境守衛與 rollback 開關；時間戳依規格', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`]) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(200);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
    expect(path.basename(DEV)).toBe('20261208130000_ga_p1d_store_tax_history');
    const s = read(SCRIPT);
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('--rollback');
    expect(s).toContain(path.basename(DEV));
  });
  it('正式區 .sql 與 DEV 檔的本體一致（只差檔頭註解），rollback 也一致', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${PROD}.sql`))).toBe(body(dev));
    expect(body(read(`${PROD}.rollback.sql`))).toBe(body(rb));
  });
  it('交易包起來、鎖逾時、前置守衛、md5 守衛接受前一版與本版、備份鍵 ga_p1d:', () => {
    expect(dev).toMatch(/BEGIN;\nSET LOCAL lock_timeout = '10s';/);
    expect(dev.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(dev).toContain('Missing prerequisite');
    expect((dev.match(/md5\(replace\(prosrc, E'\\r', ''\)\) INTO v/g) || []).length).toBe(REPLACED.length);
    expect((dev.match(/v NOT IN \(/g) || []).length).toBe(REPLACED.length);
    expect((dev.match(/INSERT INTO public\.ga_m7m8_function_backups/g) || []).length).toBe(REPLACED.length);
    expect(dev).toContain("'ga_p1d:");
  });
  it('守衛與 verify 裡的「本版 md5」＝檔內函式本文實際 md5', () => {
    const bodies = functionBodies(dev);
    for (const fn of REPLACED) {
      expect(bodies[fn], fn).toBeTruthy();
      expect(dev, `${fn} 的 md5 沒出現在守衛`).toContain(`'${bodies[fn]}'`);
      expect(verify, `${fn} 的 md5 沒出現在 verify`).toContain(`'${bodies[fn]}'`);
    }
  });
  it('rollback：用備份還原四個函式、守衛前一版與本版、已有資料就中止、可重複', () => {
    expect(rb).toContain('ga_m7m8_function_backups');
    for (const fn of REPLACED) expect(rb).toContain(`'ga_p1d:public.${fn}`.replace("'ga_p1d:public.", "'ga_p1d:")); 
    expect(rb).toContain('ga.p1d_force_rollback');
    expect(rb).toContain('RAISE EXCEPTION');
    expect(rb).toContain('DROP TABLE IF EXISTS public.ga_store_tax_ids');
    expect(rb).toContain('DROP TRIGGER IF EXISTS trg_ga_store_tax_sync');
    expect(rb.trimEnd().endsWith('COMMIT;')).toBe(true);
    // 還原檔裡的 md5 守衛（前一版、本版）與遷移檔一致
    const bodies = functionBodies(dev);
    for (const fn of REPLACED) expect(rb, `${fn} 的本版 md5 沒出現在還原檔`).toContain(`'${bodies[fn]}'`);
  });
  it('verify 只讀（只有 SELECT）、每列回 ok、19 列檢查', () => {
    const v = code(verify);
    expect(v).not.toMatch(WRITE);
    expect(v).toContain('AS ok');
    expect((verify.match(/ AS ok/g) || []).length).toBe(1 + (verify.match(/UNION ALL SELECT '(?!info)/g) || []).length - 0);
    expect(verify).toContain('共 19 列檢查');
  });
  it('不引用第二批 118 之後才刪的舊表與欄位', () => {
    for (const t of ['ga_equipment_categories', 'ga_part_categories', 'ga_equipment_templates', 'category_id']) {
      expect(code(dev), t).not.toContain(t);
    }
  });
  it('只加法：不改既有欄位型別、不刪既有資料；沒有新增權限碼；不動請款相關函式（C 組）', () => {
    const c = code(dev);
    expect(c).not.toMatch(/ALTER TABLE[^;]*\bDROP COLUMN\b/i);
    expect(c).not.toMatch(/INSERT INTO (public\.)?permissions/i);
    expect(c).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_(pay|ws_pay)_/i);
    expect(c).not.toMatch(/DELETE FROM public\.(ga_utility_bills|stores|ga_buyer_)/i);
  });
  it('不連正式區：套用腳本與遷移檔不含正式區連線檔名', () => {
    for (const t of [read(SCRIPT), dev, rb]) {
      expect(code(t)).not.toMatch(/\.env\.m9-prod|\.env\.production|\.env\.local/);
    }
  });
});

describe('GAP1D 內容', () => {
  it('統編歷史表：唯一限制、使用中唯一索引、RLS 讀取政策、登入者只能讀', () => {
    expect(dev).toContain('CONSTRAINT ga_store_tax_ids_store_tax_uq UNIQUE (store_id, tax_id)');
    expect(dev).toContain('ga_store_tax_ids_one_current_uidx ON public.ga_store_tax_ids (store_id) WHERE effective_to IS NULL');
    expect(dev).toContain("CHECK (source IN ('RELOCATION', 'BUYER_MAP', 'MANUAL'))");
    expect(dev).toContain('ALTER TABLE public.ga_store_tax_ids ENABLE ROW LEVEL SECURITY');
    expect(dev).toContain('GRANT SELECT ON public.ga_store_tax_ids TO authenticated');
    expect(dev).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL) ON public\.ga_store_tax_ids TO authenticated/);
  });
  it('回填只在表是空的時候做；對照變動由觸發器同步', () => {
    expect(dev).toContain('IF EXISTS (SELECT 1 FROM public.ga_store_tax_ids) THEN RETURN; END IF;');
    expect(dev).toContain('AFTER INSERT OR UPDATE OF buyer_company_id OR DELETE ON public.ga_buyer_company_stores');
  });
  it('ga_ws_ub_save：不再有 STORE_INACTIVE；有統編歷史、查核、歇業提醒與 ack 紀錄；定案文字原字', () => {
    const save = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_ub_save'), dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_ub_stores'));
    expect(save).not.toContain("'STORE_INACTIVE'");
    for (const s of ['TAX_ID_NOT_STORE_HISTORY', 'TAX_CHECK_NEEDED', 'TAX_ID_DISSOLVED', 'dissolved_ack', 'dissolved_ack_by', 'dissolved_ack_at', 'dissolved_ack_tax_id', 'TAX_CHECK_UNAVAILABLE']) expect(save, s).toContain(s);
    expect(save).toContain("'此統一編號已經歇業，請評估是否使用'");
    expect(save).toContain("'這個統一編號不是這間門市用過的，請改選，或先到門市沿革補登'");
    // 檢查在寫入之前（TAX_CHECK_NEEDED 回傳時不能已經寫入）
    expect(save.indexOf("'TAX_CHECK_NEEDED'")).toBeLessThan(save.indexOf('INSERT INTO public.ga_utility_bills'));
    expect(save.indexOf("'TAX_ID_DISSOLVED'")).toBeLessThan(save.indexOf('INSERT INTO public.ga_utility_bills'));
  });
  it('ga_ws_ub_stores 含已閉店門市；ga_ub_json 附歇業評估欄位', () => {
    const stores = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_ub_stores'), dev.indexOf('CREATE OR REPLACE FUNCTION public.ga_ub_json'));
    expect(stores).toContain("'is_active', s.is_active");
    expect(stores).not.toContain('is_active IS TRUE');
    expect(dev).toContain('|| public.ga_ub_dissolved_json(b.id)');
  });
  it('搬遷：新統編同交易內更新統編歷史與買受人對照、找不到公司要新公司名稱、沒填新統編不動；補建沿革只補歷史', () => {
    const m = dev.slice(dev.indexOf('CREATE OR REPLACE FUNCTION public.workspace_store_mutate'), dev.indexOf('CREATE OR REPLACE FUNCTION public.workspace_store_tax_ids'));
    for (const s of ['ga_store_tax_apply_relocation', 'ga_buyer_company_store_events', 'COMPANY_NAME_REQUIRED', 'ga_store_tax_apply_history', 'tax-add', 'tax-delete', 'TAX_ROW_NOT_MANUAL', 'old_tax_id', 'new_tax_id']) expect(m, s).toContain(s);
    expect(m).toContain("CASE WHEN v_map IS NULL THEN 'set' ELSE 'move' END");
    expect(m).toContain('AND NOT v_tax_changed THEN RAISE EXCEPTION');
    // history-add 不更新門市主檔與對照
    const hist = m.slice(m.indexOf("ELSIF p_operation='history-add'"), m.indexOf("ELSIF p_operation='tax-add'"));
    expect(hist).not.toContain('UPDATE stores');
    expect(hist).not.toContain('INSERT INTO ga_buyer_company_stores');
  });
  it('新函式權限：兩個對登入者開放，其餘內部函式只給 service_role', () => {
    expect(dev).toContain("p.proname IN ('ga_ws_store_tax_history', 'ga_ws_store_tax_add')");
    expect(dev).toContain("GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role");
    expect(dev).toContain("'workspace_store_tax_ids', 'workspace_store_buyer_by_tax'");
    expect(dev).toContain("has_permission(v_uid, 'store.manage') OR public.has_permission(v_uid, 'store.store.clone')");
  });
});

describe('GAP1D 文件', () => {
  it('README 有 122 段落；precheck 有 122 區塊（4 個函式前一版 md5）', () => {
    const readme = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(readme).toContain('## 第一期第一批 122');
    expect(readme).toContain('ga_p1d_store_tax_history');
    const pre = read('docs/vue-workspace/parity-plan/m9-sql/99-106_precheck.readonly.sql');
    expect(pre).toContain('==== 122（第一期 D 組');
    for (const fn of REPLACED) expect(pre, fn).toContain(`122 ${fn}`);
    expect(pre).toContain('bc9961eb413574da453617c0b7bb7483');
  });
});
