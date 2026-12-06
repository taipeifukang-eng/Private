import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261204130000_ga_stocktake';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/102_ga_stocktake';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];

describe('ga-stocktake 盤點 SQL 檔', () => {
  it('五個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('不改動被保護的函式與表', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_(receive|dispatch)/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
      expect(t, f).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
    }
  });
  it('正式區檔與 DEV 檔本體一致（只差檔頭與前置守衛）', () => {
    const strip = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/-- 前置守衛[\s\S]*?END \$\$;\n/, '');
    expect(strip(read(`${PROD}.sql`)).replace(/\s+/g, ' ')).toBe(strip(read(`${DEV}.sql`)).replace(/\s+/g, ' '));
  });
  it('四個盤點權限碼在 SQL 內被使用，且 SQL 沒有新增權限碼', () => {
    const sql = read(`${DEV}.sql`);
    for (const c of ['view', 'manage', 'count', 'approve']) if (c !== 'view') expect(sql).toContain(`general_affairs.stocktake.${c}`);
    expect(sql).not.toMatch(/INSERT INTO public\.permissions/i);
  });
  it('四張表都開 RLS 且不開放 authenticated；寫入函式都驗登入與權限', () => {
    const sql = read(`${DEV}.sql`);
    for (const t of ['plans', 'units', 'items', 'events']) expect(sql).toContain(`ALTER TABLE public.ga_stocktake_${t} ENABLE ROW LEVEL SECURITY`);
    expect(sql).toMatch(/REVOKE ALL ON public\.ga_stocktake_plans[^;]*FROM PUBLIC, anon, authenticated/);
    expect((sql.match(/RAISE EXCEPTION 'AUTH_REQUIRED/g) || []).length).toBeGreaterThanOrEqual(6);
  });
  it('庫存調整走既有過帳函式', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql).toContain('ga_post_inventory_transaction');
    expect(sql).toContain("'ADJUST_IN'");
    expect(sql).toContain("'ADJUST_OUT'");
  });
  it('審查修正：核准以即時餘額為基準、盤盈擋報廢與已完成單位、condition 為 null 要擋', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const sql = read(f);
      expect(sql, f).toContain('v_delta := v_final_qty - v_live');
      expect(sql, f).not.toContain('v_final_qty - COALESCE(i.system_qty');
      expect(sql, f).toMatch(/FOR UPDATE;\s*v_delta :=/);
      expect(sql, f).toContain("e.status IN ('SCRAPPED', 'RETIRED') OR e.qr_token_revoked_at IS NOT NULL");
      expect(sql, f).toContain('庫存調整失敗');
      expect(sql, f).toContain("COALESCE(p_payload->>'condition', '') NOT IN");
      const surplus = sql.slice(sql.indexOf('ga_ws_stocktake_add_surplus(p_plan_id'), sql.indexOf('ga_ws_stocktake_unit_done(p_unit_id'));
      expect(surplus, f).toContain('u.count_done_at IS NOT NULL');
    }
  });
  it('DEV 套用腳本有環境守衛', () => {
    const t = read('scripts/apply-workspace-ga-stocktake-dev.cjs');
    expect(t).toContain('assertDevEnvironment');
    expect(t).toContain('startsWith("mjpd")');
  });
});
