import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { GA, GA_ITEM_MASTER_CODES } from '@/lib/workspace/general-affairs/access';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261204100000_ga_item_master_foundation';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/99_ga_item_master_foundation';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];

describe('ga-item-master 基礎線 SQL 檔', () => {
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
      expect(t, f).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
    }
  });
  it('正式區檔與 DEV 檔的建表／函式本體一致（只差檔頭與前置守衛）', () => {
    const strip = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/-- 前置守衛[\s\S]*?END \$\$;\n/, '');
    expect(strip(read(`${PROD}.sql`)).replace(/\s+/g, ' ')).toBe(strip(read(`${DEV}.sql`)).replace(/\s+/g, ' '));
  });
  it('11 個新權限碼都寫進 SQL 與 lib 常數，且管理員授權涵蓋全部', () => {
    const sql = read(`${DEV}.sql`);
    expect(GA_ITEM_MASTER_CODES).toHaveLength(11);
    for (const code of GA_ITEM_MASTER_CODES) expect(sql, code).toContain(`'${code}'`);
    expect(Object.values(GA)).toEqual(expect.arrayContaining([...GA_ITEM_MASTER_CODES]));
  });
  it('DEV 套用腳本有環境守衛', () => {
    const t = read('scripts/apply-workspace-ga-item-master-foundation-dev.cjs');
    expect(t).toContain('assertDevEnvironment');
    expect(t).toContain('startsWith("mjpd")');
  });
});
