import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261204120000_ga_property_register';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/101_ga_property_register';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];

describe('期初建檔（B 線）SQL 檔', () => {
  it('五個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('不改動被保護的函式與表（asset_code 取號、序號表、收貨與配發）', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_receive/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_dispatch/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_validate_equipment/i);
      expect(t, f).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
      expect(t, f).not.toMatch(/asset_code\s*=/i);
    }
  });
  it('正式區檔與 DEV 檔的函式與建表本體一致（只差檔頭、交易包裝與前置守衛）', () => {
    const body = (t: string) => t.slice(t.indexOf('-- ===================================================================== 1. 匯入批次')).replace(/\n\nCOMMIT;\s*$/, '').replace(/\s+/g, ' ').trim();
    expect(body(read(`${PROD}.sql`))).toBe(body(read(`${DEV}.sql`)));
  });
  it('正式區檔有交易、前置守衛，並要求先套用 99', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('BEGIN;');
    expect(t).toContain('COMMIT;');
    expect(t).toContain('前置守衛');
    expect(t).toContain('99_ga_item_master_foundation');
  });
  it('寫入函式都驗 property.manage 權限（資料庫語意，不給管理員後備）', () => {
    const t = read(`${DEV}.sql`);
    expect(t.match(/has_permission\(v_uid, 'general_affairs\.property\.manage'\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(t).toContain('REVOKE ALL ON FUNCTION public.ga_ws_property_opening_import');
  });
  it('驗證檔只有 SELECT', () => {
    const t = read(`${PROD}.verify.sql`);
    expect(t).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/i);
  });
  it('DEV 套用腳本有環境守衛', () => {
    const t = read('scripts/apply-workspace-ga-property-register-dev.cjs');
    expect(t).toContain('assertDevEnvironment');
    expect(t).toContain('startsWith("mjpd")');
    expect(t).toContain('20261204120000_ga_property_register');
  });
  it('審查修正：分類碼改號、批次鍵、負數、貼標同步、預檢帶識別碼、逾時上限、rollback 不誤刪分類', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).toContain("ga_next_property_no('SINGLE', gen_random_uuid(), e.property_type, v_class, 1)");
      expect(t, f).toContain("ga_next_property_no(''SINGLE'', gen_random_uuid(), p_new_type");
      expect(t, f).toContain('金額不可小於 0');
      expect(t, f).toContain('v_onb := ');
      expect(t, f).toContain('IF v_n > 300 THEN');
      expect(t, f).not.toContain('PROPERTY_NO_EXISTS');
      expect(t, f).toMatch(/IF v_key IS NOT NULL THEN\s+SELECT \* INTO v_existing/);
    }
    for (const f of [`${DEV}.rollback.sql`, `${PROD}.rollback.sql`]) expect(read(f), f).toContain('c.description =');
  });
});
