import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261204140000_ga_handover';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/103_ga_handover';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];
const RPCS = [
  'ga_ws_handover_create', 'ga_ws_handover_check', 'ga_ws_handover_sign', 'ga_ws_handover_close', 'ga_ws_handover_cancel',
  'ga_ws_custody_handover_create', 'ga_ws_custody_handover_update', 'ga_ws_custody_handover_sign', 'ga_ws_custody_handover_close', 'ga_ws_custody_handover_cancel',
  'ga_ws_custody_holding_transfer',
];

describe('ga-handover SQL 檔', () => {
  it('五個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('不動被保護的函式與表（收貨、配發、asset_code 取號、序號表）', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_(receive|dispatch)/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
      expect(t, f).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
      expect(t, f).not.toMatch(/ALTER TABLE public\.ga_equipment\b/i);
    }
  });
  it('正式區檔與 DEV 檔的本體一致（只差檔頭）', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${PROD}.sql`))).toBe(body(read(`${DEV}.sql`)));
    expect(body(read(`${PROD}.rollback.sql`))).toBe(body(read(`${DEV}.rollback.sql`)));
  });
  it('不新增權限碼、不授權給任何角色（權限碼由 99 建立）', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/INSERT INTO public\.(permissions|role_permissions)/i);
    }
  });
  it('11 個使用者函式都驗登入與權限，且 anon 不能執行、authenticated 可以', () => {
    const t = read(`${DEV}.sql`);
    for (const fn of RPCS) {
      const m = t.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?END \\$fn\\$;`));
      expect(m, fn).toBeTruthy();
      expect(m![0], fn).toContain('auth.uid()');
      expect(m![0], fn).toContain('has_permission(v_uid');
      expect(t, fn).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION[\\s\\S]*public\\.${fn}\\(`));
    }
    expect(t).toContain('FROM PUBLIC, anon');
  });
  it('店長簽名只認單上的兩位店長（函式內以 auth.uid() 對 out_user_id／in_user_id）', () => {
    const t = read(`${DEV}.sql`);
    const sign = t.match(/CREATE OR REPLACE FUNCTION public\.ga_ws_handover_sign[\s\S]*?END \$fn\$;/)![0];
    expect(sign).toContain('v_uid = o.out_user_id');
    expect(sign).toContain('v_uid = o.in_user_id');
    expect(sign).not.toContain("has_permission(v_uid, 'general_affairs.handover.manage')");
  });
  it('建單檢查另一位店長的簽收權限不用 has_permission（它只能查自己）', () => {
    const t = read(`${DEV}.sql`);
    expect(t).toContain('ga_handover_user_can_sign(p_out_user_id)');
    expect(t).toContain('ga_handover_user_can_sign(p_in_user_id)');
    expect(t).not.toMatch(/has_permission\(p_(out|in)_user_id/);
  });
  it('還原檔先把檢視換回 99 版（不含 GA_HOLDING）再刪表，且暫管中不能還原', () => {
    const r = read(`${DEV}.rollback.sql`);
    expect(r.indexOf('CREATE OR REPLACE VIEW public.ga_equipment_custody_v')).toBeLessThan(r.indexOf('DROP TABLE IF EXISTS public.ga_custody_holding_items'));
    expect(r.slice(r.indexOf('CREATE OR REPLACE VIEW'), r.indexOf('DROP FUNCTION'))).not.toContain('GA_HOLDING');
    expect(r).toContain("status = 'HOLDING'");
  });
  it('檢視有守衛：套用與還原前都確認是 99 版或 103 版形狀', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`, `${DEV}.rollback.sql`, `${PROD}.rollback.sql`]) {
      const t = read(f);
      expect(t, f).toContain('檢視守衛');
      expect(t, f).toContain('pg_get_viewdef');
    }
    const s = read(`${DEV}.sql`);
    expect(s.indexOf('檢視守衛')).toBeLessThan(s.indexOf('CREATE OR REPLACE VIEW public.ga_equipment_custody_v'));
  });
  it('人員交接結案與暫管轉移都略過已報廢設備', () => {
    const t = read(`${DEV}.sql`);
    for (const fn of ['ga_ws_custody_handover_close', 'ga_ws_custody_holding_transfer']) {
      const m = t.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?END \\$fn\\$;`))![0];
      expect(m, fn).toContain("v_eq.status = 'SCRAPPED'");
    }
  });
  it('建單挑人在資料庫端分組，只給 service_role', () => {
    const t = read(`${DEV}.sql`);
    expect(t).toContain('CREATE OR REPLACE FUNCTION public.ga_custody_held_employees');
    expect(t).toMatch(/GRANT EXECUTE ON FUNCTION public\.ga_custody_held_employees\(text, integer\) TO service_role/);
    expect(read('lib/workspace/general-affairs/custody.ts')).toContain('ga_custody_held_employees');
  });
  it('DEV 套用腳本有環境守衛', () => {
    const t = read('scripts/apply-workspace-ga-handover-dev.cjs');
    expect(t).toContain('assertDevEnvironment');
    expect(t).toContain('startsWith("mjpd")');
    expect(t).toContain('20261204140000_ga_handover');
  });
});
