import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { importFailureReason } from '@/lib/purchase-import-error';

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../..', file), 'utf8');

describe('員購匯入：時間上限與失敗原因', () => {
  it('失敗原因分得出超時、同時匯入、筆數不符與其他錯誤', () => {
    expect(importFailureReason({ code: '57014', message: 'canceling statement due to statement timeout' })).toContain('超過上限');
    expect(importFailureReason({ code: '55P03', message: 'lock timeout' })).toContain('其他人匯入');
    expect(importFailureReason({ code: 'P0001', message: '筆數或金額不符：檔案 2 筆' })).toBe('筆數或金額不符：檔案 2 筆');
    expect(importFailureReason({ code: '22003', message: 'x' })).toBe('寫入資料庫時發生錯誤（代碼 22003）');
    expect(importFailureReason({ message: 'fetch failed' })).toBe('寫入資料庫時發生錯誤');
  });

  it('網站等待時間比資料庫 60 秒上限長，正式區補丁與 DEV 遷移相同', () => {
    const route = read('app/api/employee-purchases/import/route.ts');
    expect(Number(route.match(/export const maxDuration = (\d+)/)?.[1])).toBeGreaterThan(60);
    expect(route).toContain('importFailureReason(replaceError)');
    const patch = read('docs/vue-workspace/parity-plan/m9-sql/175_purchase_import_timeout.sql');
    expect(patch).toContain("SET statement_timeout = '60s'");
    expect(read('supabase/workspace-dev/20261227100000_purchase_import_timeout.sql')).toBe(patch);
  });
});
