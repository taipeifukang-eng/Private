// 正式區補丁 181 靜態檢查：函式本文與 DEV 遷移相同；預檢與驗證檔沒有寫入語句。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ADMIN_LEVEL_ROLE_CODES } from '@/lib/workspace/user-management-rules';

const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const patch = (suffix: string) => read(`docs/vue-workspace/parity-plan/m9-sql/181_line_login${suffix}`);
const dev = read('supabase/workspace-dev/20261229100000_line_login.sql');
const functionsOf = (sql: string) =>
  [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(line_login_\w+)\([\s\S]*?AS \$\$([\s\S]*?)\$\$;/g)]
    .map((m) => ({ name: m[1], definition: m[0], md5: createHash('md5').update(m[2]).digest('hex') }));
const fromTables = (sql: string) => sql.slice(sql.indexOf('-- ------------------------------------------------------------ 資料表'));
/** 去掉註解與字串常值後的語句 */
const code = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/E?'(?:[^'\\]|\\.|'')*'/g, "''");

describe('181 LINE 登入正式區補丁', () => {
  it('資料表、函式、權限段落與 DEV 遷移逐字相同', () => {
    expect(functionsOf(dev)).toHaveLength(18);
    expect(functionsOf(patch('.sql'))).toEqual(functionsOf(dev));
    expect(fromTables(patch('.sql'))).toBe(fromTables(dev));
  });

  it.each(['.sql', '.precheck.readonly.sql', '.verify.sql', '.rollback.sql'])('%s 內的函式 md5 是目前版本', (suffix) => {
    for (const f of functionsOf(dev)) {
      expect(patch(suffix)).toMatch(new RegExp(`'public\\.${f.name}\\([^)]*\\)', '${f.md5}'`));
    }
  });

  it.each(['.precheck.readonly.sql', '.verify.sql'])('%s 是單一唯讀查詢', (suffix) => {
    const sql = code(patch(suffix)).trim();
    expect(sql.startsWith('WITH')).toBe(true);
    expect(sql.split(';').filter((s) => s.trim())).toHaveLength(1);
    expect(sql).not.toMatch(/\b(insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|into|copy|call|do|execute|set_config|nextval)\b/i);
  });

  it('預檢的管理員代碼清單與程式相同', () => {
    const list = patch('.precheck.readonly.sql').match(/unnest\(ARRAY\[([^\]]*)\]\) AS code/)![1];
    expect([...list.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([...ADMIN_LEVEL_ROLE_CODES]);
  });
});
