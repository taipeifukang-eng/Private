import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261204110000_ga_item_master_po';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/100_ga_item_master_po';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];
const ORIG_MD5 = '882da03d24ab79fcfd3fe274c9c45656';

/** 取出 CREATE OR REPLACE FUNCTION public.ga_po_make_equipment 的函式本文（兩個 $$ 之間）。 */
function makeEquipmentBody(t: string) {
  const i = t.indexOf('CREATE OR REPLACE FUNCTION public.ga_po_make_equipment(');
  const a = t.indexOf('$$', i) + 2;
  return t.slice(a, t.indexOf('$$', a));
}
const md5 = (s: string) => crypto.createHash('md5').update(s.replace(/\r/g, '')).digest('hex');

describe('A 線採購建卡 SQL 檔（100）', () => {
  it('五個檔案存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('只替換 ga_po_make_equipment，不碰被保護的函式與序號表', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_receive/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_dispatch/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
      expect(t, f).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
    }
  });
  it('新函式本文：寫入含稅取得金額與品項料件、同採購品項為同一批、缺分類碼報 ASSET_CLASS_REQUIRED；沒有自己產生資產編號', () => {
    const body = makeEquipmentBody(read(`${DEV}.sql`));
    expect(body).toContain("ga_assign_equipment_property(v_id, 'PO_ITEM'");
    expect(body).toContain('ga_po_item_gross_unit_price_base(p_po_item_id)');
    expect(body).toContain('acquisition_amount_gross');
    expect(body).toContain('part_id');
    expect(body).toContain('ASSET_CLASS_REQUIRED');
    expect(body).not.toMatch(/asset_code\s*(,|=)/);
  });
  it('DEV 與正式區的函式本文逐字相同，正式區檔含原版與 100 版兩個 md5 守衛', () => {
    const dev = makeEquipmentBody(read(`${DEV}.sql`));
    expect(makeEquipmentBody(read(`${PROD}.sql`))).toBe(dev);
    const sum = md5(dev);
    for (const f of [`${PROD}.sql`, `${PROD}.rollback.sql`]) {
      expect(read(f), f).toContain(ORIG_MD5);
      expect(read(f), f).toContain(sum);
    }
    expect(read(`${PROD}.verify.sql`)).toContain(sum);
  });
  it('rollback 換回原版：本文 md5 = 34-b4 版', () => {
    expect(md5(makeEquipmentBody(read(`${DEV}.rollback.sql`)))).toBe(ORIG_MD5);
    expect(md5(makeEquipmentBody(read(`${PROD}.rollback.sql`)))).toBe(ORIG_MD5);
    expect(md5(makeEquipmentBody(read('supabase/workspace-dev/20261112120000_m7m8_b4_receipt_dispatch.sql')))).toBe(ORIG_MD5);
  });
  it('新的選分類碼函式：只限 property.manage、未建檔確認且沒有財產編號', () => {
    const t = read(`${DEV}.sql`);
    expect(t).toContain("has_permission(v_uid, 'general_affairs.property.manage')");
    expect(t).toContain('CONFIRMED_LOCKED');
    expect(t).toContain('PROPERTY_NO_ISSUED');
  });
  it('選分類碼會留 ASSET_CLASS_SET 事件，DEV 與正式區都換了事件類型約束；沒有料件的缺分類碼訊息不同', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).toContain("'ASSET_CLASS_SET', e.asset_class_code");
      expect(t, f).toContain("'REGISTRATION_CONFIRMED', 'ASSET_CLASS_SET'");
      expect(t, f).toContain('沒有選料件');
    }
  });
  it('DEV 專用的測試清除函式不進正式區檔案', () => {
    expect(read(`${DEV}.sql`)).toContain('ga_dev_cleanup_property_events');
    for (const f of [`${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`]) expect(read(f), f).not.toContain('ga_dev_cleanup');
  });
  it('DEV 套用腳本有環境守衛', () => {
    const s = read('scripts/apply-workspace-ga-item-master-po-dev.cjs');
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('mjpd');
    expect(s).toContain('20261204110000_ga_item_master_po');
  });
});
