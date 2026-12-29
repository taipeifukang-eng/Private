import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 主管工作安排 DEV 遷移靜態檢查：檔案成對、RLS／REVOKE、函式設定、還原完整、不授權既有角色、sweeper 登記。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r/g, '');
const BASE = 'supabase/workspace-dev/20261229110000_work_planner';
const sql = read(`${BASE}.sql`);
const rollback = read(`${BASE}.rollback.sql`);
const TABLES = ['work_planner_circles', 'work_planner_members', 'work_planner_projects', 'work_planner_tasks', 'work_planner_events'];
const CODES = ['work_planner.board.view', 'work_planner.board.edit', 'work_planner.board.manage'];
const ROLES = ['vue_workspace_planner_view', 'vue_workspace_planner_edit', 'vue_workspace_planner_manage'];
const functions = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(([\s\S]*?)AS \$\$/g)].map((m) => ({ name: m[1], head: m[0] }));
const RPCS = ['task_create', 'task_update', 'task_status', 'task_return', 'task_delete', 'task_restore', 'project_save', 'project_archive',
  'circle_save', 'member_add', 'member_remove', 'member_sort'].map((n) => `work_planner_${n}`);

describe('主管工作安排 DEV 遷移', () => {
  it('遷移、還原、套用腳本都存在；套用腳本只用 DEV', () => {
    const script = read('scripts/apply-workspace-work-planner-dev.cjs');
    expect(script).toContain('assertDevEnvironment');
    expect(script).toContain('20261229110000_work_planner');
    expect(script).not.toMatch(/supabase link\b/);
  });
  it('五張表啟用 RLS、不建政策、撤掉 anon／authenticated', () => {
    for (const t of TABLES) expect(sql).toContain(`CREATE TABLE IF NOT EXISTS public.${t} (`);
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated');
    expect(sql).not.toMatch(/CREATE POLICY/i);
  });
  it('規格列出的函式都有，且第一個參數是 p_actor uuid', () => {
    for (const name of RPCS) expect(sql, name).toContain(`CREATE OR REPLACE FUNCTION public.${name}(p_actor uuid`);
  });
  it('所有函式 SECURITY DEFINER、固定 search_path、只給 service_role', () => {
    expect(functions.length).toBe(20);
    for (const f of functions) {
      expect(f.head, f.name).toContain('SECURITY DEFINER');
      expect(f.head, f.name).toContain('SET search_path = public, pg_temp');
    }
    expect(sql).toContain('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION %s TO service_role');
  });
  it('不改既有物件；內建工作圈可重複執行', () => {
    expect(sql).not.toMatch(/ALTER TABLE public\.(?!%I|work_planner_)/);
    expect(sql).not.toMatch(/DROP (TABLE|FUNCTION)/i);
    expect(sql).not.toMatch(/user_roles/);
    expect(sql).toContain("SELECT '高階主管' WHERE NOT EXISTS (SELECT 1 FROM public.work_planner_circles);");
  });
  it('三個權限碼與三個只勾單一碼的 DEV 角色', () => {
    for (const code of CODES) expect(sql).toContain(`'${code}'`);
    ROLES.forEach((role, i) => expect(sql).toMatch(new RegExp(`'${role}', jsonb_build_array\\('[^']+', '${CODES[i].replace(/\./g, '\\.')}'\\)`)));
  });
  it('還原刪掉全部函式、表、角色與權限碼', () => {
    for (const f of functions) expect(rollback, f.name).toContain(`DROP FUNCTION IF EXISTS public.${f.name}(`);
    for (const t of TABLES) expect(rollback).toContain(`DROP TABLE IF EXISTS public.${t};`);
    for (const v of [...CODES, ...ROLES]) expect(rollback).toContain(`'${v}'`);
  });
  it('sweeper 登記測試工作圈', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const st = require(path.join(ROOT, 'tests/support/sweep-targets.cjs'));
    expect(st.MARKER_TARGETS).toContainEqual({ table: 'work_planner_circles', column: 'name', pattern: 'WP測試%', action: 'delete' });
  });
});
