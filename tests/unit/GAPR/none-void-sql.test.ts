import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261205110000_ga_property_none_void';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/105_ga_property_none_void';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];
const fnOf = (t: string) => t.slice(t.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_property_change_judgement'), t.indexOf('END $fn$;') + 9).replace(/\s+/g, ' ');

describe('不編號作廢舊號（105）SQL 檔', () => {
  it('五個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('改成不編號時一律作廢舊號、只限 DRAFT（CONFIRMED 擋）', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).toContain("v_void := e.property_no IS NOT NULL AND (p_regenerate OR p_new_type = 'NONE');");
      expect(t, f).toContain("'PROPERTY_NO_VOIDED'");
      expect(t, f).toContain('CONFIRMED_LOCKED');
      expect(t, f).toContain("registration_status = 'DRAFT' AND property_type = 'NONE' AND property_no IS NOT NULL");
    }
  });
  it('正式區與 DEV 的函式本體一致，且不碰被保護的函式', () => {
    expect(fnOf(read(`${PROD}.sql`))).toBe(fnOf(read(`${DEV}.sql`)));
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/FUNCTION public\.ga_ws_po_(receive|dispatch)/i);
      expect(t, f).not.toMatch(/ga_next_equipment_asset_code|ga_asset_code_sequences|asset_code\s*=/i);
    }
  });
  it('正式區檔有交易與 md5 守衛（接受 101 版或 105 版）', () => {
    for (const f of [`${PROD}.sql`, `${PROD}.rollback.sql`]) {
      const t = read(f);
      expect(t).toContain('BEGIN;');
      expect(t).toContain('COMMIT;');
      expect(t).toContain("f59e10f31595e8b5ec624fe831203fff");
      expect(t).toContain("b46606ae6719dfdf39dbe20957a6cd39");
    }
  });
  it('rollback 換回 101 版（不含 v_void）；驗證檔只有 SELECT', () => {
    expect(read(`${PROD}.rollback.sql`)).not.toContain('v_void');
    expect(read(`${DEV}.rollback.sql`)).not.toContain('v_void');
    expect(read(`${PROD}.verify.sql`)).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i);
  });
  it('DEV 套用腳本有環境守衛', () => {
    const t = read('scripts/apply-workspace-ga-property-none-void-dev.cjs');
    expect(t).toContain('assertDevEnvironment');
    expect(t).toContain('startsWith("mjpd")');
    expect(t).toContain('20261205110000_ga_property_none_void');
  });
});
