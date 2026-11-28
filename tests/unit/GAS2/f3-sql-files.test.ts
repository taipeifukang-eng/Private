import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// ga-s2 F3 型號貼標位置說明：SQL 檔靜態檢查。正式區草稿（03）與 DEV 實測檔（20261128120000）內容相同（只差註解）；不改任何既有函式；rollback 有資料時中止；verify 只讀。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEV = path.join(ROOT, 'supabase', 'workspace-dev', '20261128120000_ga_s2_template_label_hint');
const PROD_DIR = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'ga-s2-journey-sql');
const PROD = path.join(PROD_DIR, '03-ga-s2-template-label-hint');
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
const WRITE = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|DO|CALL|EXECUTE)\b/i;

describe('ga-s2 F3 SQL', () => {
  it('正式區 .sql 與 .rollback.sql 和 DEV 檔內容相同（只差註解）', () => {
    expect(code(read(`${PROD}.sql`))).toBe(code(read(`${DEV}.sql`)));
    expect(code(read(`${PROD}.rollback.sql`))).toBe(code(read(`${DEV}.rollback.sql`)));
  });
  it('檔案齊全；README 有 F3 段落（先決條件、套用順序、撤回、風險）', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`]) expect(fs.existsSync(f), f).toBe(true);
    const readme = read(path.join(PROD_DIR, 'README.md'));
    const sec = readme.slice(readme.indexOf('## 03 型號貼標位置說明'));
    expect(sec.length).toBeGreaterThan(400);
    for (const h of ['### 先決條件', '### 套用順序', '### 撤回', '### 風險']) expect(sec).toContain(h);
    expect(fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).some((f) => /label_hint|label_position/.test(f))).toBe(false);
  });
  it('欄位 ≤200 字 CHECK；範例圖表：同桶、路徑防護、只收圖片、一型號一張有效圖、RLS 開、只給 SELECT', () => {
    const sql = code(read(`${DEV}.sql`));
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS label_position_note text');
    expect(sql).toContain('char_length(label_position_note) <= 200');
    expect(sql).toContain("storage_bucket = 'general-affairs-attachments'");
    expect(sql).toContain("content_type LIKE 'image/%'");
    expect(sql).toContain('ON public.ga_equipment_template_label_images (template_id) WHERE deleted_at IS NULL');
    expect(sql).toContain('ALTER TABLE public.ga_equipment_template_label_images ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('GRANT SELECT ON public.ga_equipment_template_label_images TO authenticated');
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)/);
  });
  it('三個新函式：只開放給登入者、要型號管理權限、替換圖在同一個函式內標刪舊圖再新增、路徑限制在該型號底下', () => {
    const sql = read(`${DEV}.sql`);
    for (const f of ['ga_ws_template_label_note_set(uuid, text, timestamptz)', 'ga_ws_template_label_image_set(uuid, text, text, text, bigint)', 'ga_ws_template_label_image_clear(uuid)']) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${f} FROM PUBLIC, anon;`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${f} TO authenticated;`);
    }
    expect((sql.match(/has_permission\(v_uid, 'general_affairs\.equipment_template\.manage'\)/g) || []).length).toBe(3);
    const set = sql.slice(sql.indexOf('FUNCTION public.ga_ws_template_label_image_set('), sql.indexOf('FUNCTION public.ga_ws_template_label_image_clear('));
    expect(set.indexOf('SET deleted_at = now()')).toBeGreaterThan(-1);
    expect(set.indexOf('SET deleted_at = now()')).toBeLessThan(set.indexOf('INSERT INTO ga_equipment_template_label_images'));
    expect(set).toContain("'equipment-templates/' || p_id::text || '/label-position/'");
    expect(sql).toContain("'STALE'");
  });
  it('不改任何既有函式（沒有覆蓋既有 ga_ws_save_template 等）、不新增權限碼、不授權角色', () => {
    const sql = read(`${DEV}.sql`);
    const created = (sql.match(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g) || []).map((x) => x.replace(/CREATE OR REPLACE FUNCTION public\.|\(/g, ''));
    expect(created.slice().sort()).toEqual(['ga_ws_template_label_image_clear', 'ga_ws_template_label_image_set', 'ga_ws_template_label_note_set']);
    expect(code(sql)).not.toMatch(/role_permissions|INSERT INTO public\.permissions/i);
  });
  it('rollback：有圖或有說明資料時中止；移除函式、表、CHECK、欄位', () => {
    const rb = read(`${DEV}.rollback.sql`);
    expect(rb).toContain('已有貼標位置範例圖資料');
    expect(rb).toContain('已有貼標位置說明資料');
    expect(rb.indexOf('RAISE EXCEPTION')).toBeLessThan(rb.indexOf('DROP FUNCTION'));
    for (const k of ['DROP TABLE IF EXISTS public.ga_equipment_template_label_images', 'DROP COLUMN IF EXISTS label_position_note', 'DROP CONSTRAINT IF EXISTS ga_equipment_templates_label_note_len']) expect(code(rb)).toContain(k);
  });
  it('verify 只有 SELECT，沒有寫入', () => {
    const sql = code(read(`${PROD}.verify.sql`));
    expect(sql).toMatch(/^SELECT/);
    expect(sql.replace(/'[^']*'/g, "''")).not.toMatch(WRITE);
  });
  it('00-preview 含 F3 先決條件列且仍只有 SELECT', () => {
    const f = path.join(PROD_DIR, '00-preview-before-apply.sql');
    const sql = read(f);
    expect(sql).toContain('03 型號貼標位置說明');
    expect(code(sql).replace(/'[^']*'/g, "''")).not.toMatch(WRITE);
  });
  it('檔案用 LF、不含 NUL', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, path.join(PROD_DIR, '00-preview-before-apply.sql'), path.join(PROD_DIR, 'README.md')]) {
      const raw = fs.readFileSync(f, 'utf8');
      expect(raw.includes('\r'), f).toBe(false);
      expect(raw.includes('\u0000'), f).toBe(false);
    }
  });
});
