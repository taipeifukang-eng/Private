// 補丁 188 程式端檢查（lib/monthly-staff/init-gate.ts）與補丁檔。
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isMonthInitialized, isMonthInitializedAnywhere, movementInitNotice, uninitializedStoreIds } from '@/lib/monthly-staff/init-gate';

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>, fail = false) {
  const calls: string[] = [];
  const from = (table: string) => {
    calls.push(table);
    let rows = tables[table] || [];
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
      in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      maybeSingle: async () => ({ data: rows[0] || null, error: fail ? { message: 'x' } : null }),
      then: (resolve: any) => resolve({ data: rows, error: fail ? { message: 'x' } : null }),
    };
    return q;
  };
  return { from, calls };
}
const mark = (store_id: string, year_month: string) => ({ store_id, year_month });
const stores = [{ id: 'A', store_code: '0001', is_active: true }, { id: 'B', store_code: '0002', is_active: true }, { id: 'HQ', store_code: '0000', is_active: true }];
const now = new Date('2027-02-15T04:00:00Z');

describe('已初始化判斷', () => {
  it('2026-11（含）以前一律已初始化，不查資料庫', async () => {
    const db = fakeDb({});
    expect(await isMonthInitialized(db, 'A', '2026-11')).toBe(true);
    expect(await uninitializedStoreIds(db, '2026-10', ['A'])).toEqual([]);
    expect(await isMonthInitializedAnywhere(db, '2025-12')).toBe(true);
    expect(db.calls).toEqual([]);
  });
  it('2026-12 起查標記表', async () => {
    const db = fakeDb({ monthly_store_initializations: [mark('A', '2026-12')] });
    expect(await isMonthInitialized(db, 'A', '2026-12')).toBe(true);
    expect(await isMonthInitialized(db, 'B', '2026-12')).toBe(false);
    expect(await uninitializedStoreIds(db, '2026-12', ['A', 'B'])).toEqual(['B']);
    expect(await isMonthInitializedAnywhere(db, '2026-12')).toBe(true);
    expect(await isMonthInitializedAnywhere(db, '2027-01')).toBe(false);
  });
  it('讀取失敗不可當成已初始化', async () => {
    await expect(isMonthInitialized(fakeDb({}, true), 'A', '2026-12')).rejects.toThrow('初始化狀態讀取失敗');
  });
});

describe('異動存檔提示', () => {
  const db = () => fakeDb({ stores, monthly_store_initializations: [mark('A', '2026-12'), mark('A', '2027-01'), mark('B', '2026-12')] });
  it('異動月份到本月之間缺哪些月份就列哪些', async () => {
    expect(await movementInitNotice(db(), [{ storeIds: ['A'], date: '2026-12-05' }], now)).toBe('2027-02 名單尚未初始化，這筆異動會在初始化時自動帶入');
    expect(await movementInitNotice(db(), [{ storeIds: ['A', 'B'], date: '2026-12-05' }], now)).toBe('2027-01、2027-02 名單尚未初始化，這筆異動會在初始化時自動帶入');
  });
  it('都初始化了、舊月份、總部、空門市都不提示', async () => {
    expect(await movementInitNotice(db(), [{ storeIds: ['A'], date: '2027-01-05' }], new Date('2027-01-20T04:00:00Z'))).toBeNull();
    expect(await movementInitNotice(db(), [{ storeIds: ['A'], date: '2026-11-05' }], new Date('2026-11-20T04:00:00Z'))).toBeNull();
    expect(await movementInitNotice(db(), [{ storeIds: ['HQ', '', null, 'org:x'], date: '2027-02-05' }], now)).toBeNull();
  });
  it('未來日期的異動看異動月份本身', async () => {
    expect(await movementInitNotice(db(), [{ storeIds: ['A'], date: '2027-03-01' }], now)).toBe('2027-03 名單尚未初始化，這筆異動會在初始化時自動帶入');
  });
  it('讀取失敗只是不提示，不丟錯', async () => {
    expect(await movementInitNotice(fakeDb({ stores }, true), [{ storeIds: ['A'], date: '2027-02-01' }], now)).toBeNull();
    expect(await movementInitNotice(null, [{ storeIds: ['A'], date: '2027-02-01' }], now)).toBeNull();
  });
});

describe('補丁 188 檔案', () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r/g, '');
  const body = (s: string) => s.slice(s.indexOf('BEGIN;'));
  const prod = read('docs/vue-workspace/parity-plan/m9-sql/188_roster_init_gate.sql');
  it('DEV 遷移與正式區補丁本文相同', () => {
    expect(body(read('supabase/workspace-dev/20270101110000_roster_init_gate.sql'))).toBe(body(prod));
    expect(body(read('supabase/workspace-dev/20270101110000_roster_init_gate.rollback.sql'))).toBe(body(read('docs/vue-workspace/parity-plan/m9-sql/188_roster_init_gate.rollback.sql')));
  });
  it('保留補丁 186 的 110 秒、verify 有檢查', () => {
    expect(prod).toContain("ALTER FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) SET statement_timeout = '110s'");
    expect(read('docs/vue-workspace/parity-plan/m9-sql/188_roster_init_gate.verify.sql')).toContain('statement_timeout=110s');
  });
});
