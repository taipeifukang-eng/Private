// 正式區補丁 183 靜態檢查：與 DEV 遷移一致、不建測試角色、不授權；預檢與驗證檔沒有寫入語句。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const patch = (suffix: string) => read(`docs/vue-workspace/parity-plan/m9-sql/183_work_planner${suffix}`);
const dev = read('supabase/workspace-dev/20261229110000_work_planner.sql');
const devRollback = read('supabase/workspace-dev/20261229110000_work_planner.rollback.sql');
const main = patch('.sql');
const functionsOf = (sql: string) =>
  [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(work_planner_\w+)\([\s\S]*?AS \$\$([\s\S]*?)\$\$;/g)]
    .map((m) => ({ name: m[1], definition: m[0], md5: createHash('md5').update(m[2]).digest('hex') }));
const START = '-- ------------------------------------------------------------ 資料表';
const PERM = '-- ------------------------------------------------------------ 權限碼';
const schemaPart = (sql: string) => sql.slice(sql.indexOf(START), sql.indexOf(PERM));
const permissionInsert = (sql: string) => sql.match(/INSERT INTO public\.permissions[\s\S]*?;\n/)![0];
/** 去掉註解 */
const noComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
/** 再去掉字串常值 */
const code = (sql: string) => noComments(sql).replace(/E?'(?:[^'\\]|\\.|'')*'/g, "''");
const guardOf = (sql: string, tag: string) => sql.slice(sql.indexOf(`DO $${tag}$`), sql.indexOf(`END $${tag}$;`)).split('\nBEGIN\n')[1];

describe('183 主管工作安排正式區補丁', () => {
  it('資料表、索引、函式、權限段落與 DEV 遷移逐字相同', () => {
    expect(functionsOf(dev)).toHaveLength(20);
    expect(functionsOf(main)).toEqual(functionsOf(dev));
    expect(schemaPart(main).length).toBeGreaterThan(10000);
    expect(schemaPart(main)).toBe(schemaPart(dev));
    expect(permissionInsert(main)).toBe(permissionInsert(dev));
  });

  it.each(['.sql', '.precheck.readonly.sql', '.verify.sql', '.rollback.sql'])('%s 內的函式 md5 是目前版本', (suffix) => {
    for (const f of functionsOf(dev)) {
      expect(patch(suffix)).toMatch(new RegExp(`'public\\.${f.name}\\([^)]*\\)', '${f.md5}'`));
    }
  });

  it('內建工作圈只在完全沒有工作圈時新增，DEV 遷移相同', () => {
    for (const sql of [main, dev]) {
      expect(sql).toContain("INSERT INTO public.work_planner_circles (name)\nSELECT '高階主管' WHERE NOT EXISTS (SELECT 1 FROM public.work_planner_circles);");
      expect(sql).not.toContain('ON CONFLICT (name) DO NOTHING');
    }
  });

  it('不建測試角色、不授權給任何角色、不加成員', () => {
    const sql = noComments(main);
    // 只允許守衛以外的地方完全不出現 DEV 測試角色
    expect(sql).not.toMatch(/vue_workspace/);
    expect(sql).not.toMatch(/user_roles/);
    expect(sql).not.toMatch(/(INSERT INTO|UPDATE|DELETE FROM) public\.(roles|role_permissions)\b/i);
    // 成員只由函式 work_planner_member_add 在執行時寫入，補丁本身不寫
    const outsideFunctions = functionsOf(main).reduce((s, f) => s.replace(noComments(f.definition), ''), sql);
    expect(outsideFunctions).not.toMatch(/INSERT INTO (public\.)?work_planner_members/i);
  });

  it('補丁整批在一個交易內，守衛在任何異動之前', () => {
    const sql = main.replace(/\$\$[\s\S]*?\$\$/g, "''");
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(main.indexOf('END $pre$;')).toBeLessThan(main.indexOf('CREATE TABLE'));
  });

  it.each(['.precheck.readonly.sql', '.verify.sql'])('%s 是單一唯讀查詢', (suffix) => {
    const sql = code(patch(suffix)).trim();
    expect(sql.startsWith('WITH')).toBe(true);
    expect(sql.split(';').filter((s) => s.trim())).toHaveLength(1);
    expect(sql).not.toMatch(/\b(insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|into|copy|call|do|execute|set_config|nextval)\b/i);
  });

  it('預檢把停用的既有權限碼列為不通過，補丁不自動啟用', () => {
    expect(patch('.precheck.readonly.sql')).toContain("AND j->>'action' = codes.action AND j->>'is_active' = 'true', false)");
    expect(permissionInsert(main)).not.toContain('is_active');
  });

  it('驗證比對五張表的欄位預設值與外鍵', () => {
    const verify = patch('.verify.sql');
    expect(verify).toContain("'欄位預設值相符：' || t");
    expect(verify).toContain("'外鍵相符：' || t");
    expect(verify).toContain("'circle_id>work_planner_circles.id:c;project_id>work_planner_projects.id:a'");
  });

  it('預檢不讀帳號與員工資料列', () => {
    expect(noComments(patch('.precheck.readonly.sql'))).not.toMatch(/FROM public\.(profiles|store_employees|user_roles)\b/);
  });

  it('還原：版本守衛與補丁相同、有資料要明確確認、只刪本功能物件', () => {
    const rollback = patch('.rollback.sql');
    expect(guardOf(rollback, 'rb')).toBe(guardOf(main, 'pre'));
    expect(rollback).toMatch(/^-- SET LOCAL work_planner\.confirm_rollback = 'delete-all-data';$/m);
    expect(noComments(rollback)).not.toMatch(/SET LOCAL work_planner/);
    expect(rollback).toContain("current_setting('work_planner.confirm_rollback', true) IS DISTINCT FROM 'delete-all-data'");
    expect(rollback.indexOf('END $data$;')).toBeLessThan(rollback.indexOf('DROP FUNCTION'));
    const drops = (sql: string) => sql.split('\n').filter((l) => /^DROP /.test(l));
    expect(drops(rollback)).toHaveLength(25);
    expect(drops(rollback)).toEqual(drops(devRollback));
    expect(noComments(rollback)).not.toMatch(/CASCADE|user_roles|DELETE FROM public\.roles/);
    expect(noComments(rollback).match(/DELETE FROM public\.\w+/g)).toEqual(['DELETE FROM public.role_permissions', 'DELETE FROM public.permissions']);
  });
});
