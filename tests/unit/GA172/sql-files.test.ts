import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// DEV 20261222100000＝正式區補丁 172 的 SQL 檔靜態檢查：兩邊程式碼一致、守衛接受正式區現行 md5、套用腳本只認 DEV。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const DEV = 'supabase/workspace-dev/20261222100000_ga_store_name_and_units';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/172_ga_store_name_and_units';

describe('GA172 檔案', () => {
  it('正式區補丁與 DEV 遷移的程式碼相同；還原檔同', () => {
    expect(code(read(`${PROD}.sql`))).toBe(code(read(`${DEV}.sql`)));
    expect(code(read(`${PROD}.rollback.sql`))).toBe(code(read(`${DEV}.rollback.sql`)));
  });
  it('守衛接受正式區現行 md5、備份鍵 ga_172:、precheck／verify 只讀', () => {
    const sql = read(`${PROD}.sql`);
    for (const h of ['f5b8bb8e75acad5c8b0541fc10841621', '75a267a653fda650fa46729e0be502fd', 'bd012a25b5ddc4f3d94632c6dc9e4ebc']) expect(sql).toContain(h);
    expect(sql).toContain("'ga_172:'");
    expect(sql).toContain('OR s.short_name ILIKE v_like');
    for (const f of [`${PROD}.precheck.readonly.sql`, `${PROD}.verify.sql`]) expect(code(read(f))).not.toMatch(/^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|DO)\b/im);
  });
  it('套用腳本只認 DEV', () => {
    const s = read('scripts/apply-workspace-ga-store-name-units-dev.cjs');
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('mjpd');
    expect(s).toContain('--rollback');
    expect(s.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')).not.toMatch(/m9-prod|\.env\.local|\.env\.production/);
  });
});
