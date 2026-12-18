import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { FIX_ITEMS, FIX_SKIP_LABELS, HEALTH_ITEMS, HEALTH_ITEM_LABELS, cleanReason, nameDiff, validMonth } from '../../../lib/workspace/employee-health';

// 員工主檔健檢單元層（docs/vue-workspace/parity-plan/employee-health-spec.md）：
//   共用小工具（項目、原因、月份、姓名比對）；遷移／rollback／套用腳本／正式區補丁 150、151 成對且只動 DEV；
//   API 的權限、動作分流與原因必填；畫面使用 Modal、16 張卡片、分頁依權限顯示；sweeper 有登記測試資料。
// 資料庫行為在 tests/integration/EH01.employee-health-db.spec.ts；API 與畫面劇本在 tests/e2e/EH01.employee-health.e2e.spec.ts。

const ROOT = path.resolve(__dirname, '..', '..', '..');
const nodeRequire = createRequire(__filename);
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(ROOT, p));
const DEV = 'supabase/workspace-dev/20261213100000_employee_health';
const PERM = 'supabase/workspace-dev/20261213110000_employee_health_permission';
const P150 = 'docs/vue-workspace/parity-plan/m9-sql/150_employee_health_permission';
const P151 = 'docs/vue-workspace/parity-plan/m9-sql/151_employee_health';
const ROUTE = 'app/api/workspace/employee-health/route.ts';
const funcs = (sql: string) => sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.workspace_employee_health('));

describe('共用小工具', () => {
  it('17 個項目（補丁 166 新增 S）、不重複、都有白話名稱；可批次更新的只有 H／I／N', () => {
    expect(HEALTH_ITEMS).toHaveLength(17);
    expect(new Set(HEALTH_ITEMS).size).toBe(17);
    expect([...HEALTH_ITEMS].sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'M', 'N', 'O', 'Q', 'R', 'S']);
    expect(HEALTH_ITEMS.join('')).toBe('ABCDEFGHINSJKMQOR');
    for (const c of HEALTH_ITEMS) expect(HEALTH_ITEM_LABELS[c], c).toBeTruthy();
    expect(FIX_ITEMS).toEqual(['H', 'I', 'N']);
  });
  it('月份格式只收 YYYY-MM（01～12）', () => {
    expect(validMonth('2026-11')).toBe(true);
    expect(validMonth('2026-13')).toBe(false);
    expect(validMonth('2026-1')).toBe(false);
    expect(validMonth('2026-11-01')).toBe(false);
    expect(validMonth(null)).toBe(false);
    expect(validMonth(202611)).toBe(false);
  });
  it('不再提醒的原因必填：去頭尾空白、空白字串與超過 500 字都不合格', () => {
    expect(cleanReason('  已確認  ')).toBe('已確認');
    expect(cleanReason('')).toBe('');
    expect(cleanReason('   ')).toBe('');
    expect(cleanReason(undefined)).toBe('');
    expect(cleanReason(123)).toBe('');
    expect(cleanReason('字'.repeat(500))).toHaveLength(500);
    expect(cleanReason('字'.repeat(501))).toBe('');
  });
  it('姓名比對：列出不同的字（含異體字），長度不同時多出的字也算', () => {
    expect(nameDiff('陳大文', '陳大文')).toEqual([]);
    expect(nameDiff('陳大文', '陳大雯')).toEqual([{ index: 2, a: '文', b: '雯' }]);
    expect(nameDiff('王小明', '王小明明')).toEqual([{ index: 3, a: '', b: '明' }]);
    expect(nameDiff('', '')).toEqual([]);
  });
  it('批次更新的跳過原因：資料庫函式用到的每個原因都有白話說明', () => {
    const sql = read(`${DEV}.sql`);
    const reasons = Array.from(sql.matchAll(/reason:='([a-z_]+)'/g)).map((m) => m[1]);
    expect(reasons.length).toBeGreaterThanOrEqual(10);
    for (const r of new Set(reasons)) expect(FIX_SKIP_LABELS[r], r).toBeTruthy();
  });
});

describe('遷移檔案成對、可重複執行、只動 DEV', () => {
  it('DEV 遷移、權限遷移、套用腳本、正式區補丁 150／151 都有 rollback、verify 與唯讀預檢', () => {
    const files = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PERM}.sql`, `${PERM}.rollback.sql`, 'scripts/apply-workspace-employee-health-dev.cjs'];
    for (const p of [P150, P151]) files.push(`${p}.sql`, `${p}.rollback.sql`, `${p}.verify.sql`, `${p}.precheck.readonly.sql`);
    for (const f of files) expect(exists(f), f).toBe(true);
  });
  it('DEV 遷移：兩張表用 IF NOT EXISTS、啟用 RLS、不開放 anon／authenticated；原因必填；唯一鍵含門市為空的情況', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql.match(/CREATE TABLE IF NOT EXISTS public\.employee_health_(acks|fix_log)/g)).toHaveLength(2);
    expect(sql.match(/ENABLE ROW LEVEL SECURITY/g)).toHaveLength(2);
    expect(sql.match(/REVOKE ALL ON public\.employee_health_(acks|fix_log) FROM PUBLIC,anon,authenticated/g)).toHaveLength(2);
    expect(sql).not.toMatch(/GRANT[^;]*public\.employee_health_[a-z_]+ TO (anon|authenticated)/);
    expect(sql).toMatch(/reason text NOT NULL CHECK \(btrim\(reason\)<>''\)/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS employee_health_acks_key_uk[\s\S]*coalesce\(store_id,'00000000-0000-0000-0000-000000000000'::uuid\)/);
    expect(sql).toMatch(/item IN \('A','B','C','D','E','F','G','H','I','N','J','K','M','Q','O','R'\)/);
    expect(sql.trim()).toMatch(/^[\s\S]*BEGIN;[\s\S]*COMMIT;$/);
  });
  it('兩支函式：SECURITY DEFINER、固定 search_path、只授權 service_role', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2);
    expect(sql.match(/SECURITY DEFINER SET search_path=public,pg_temp/g)).toHaveLength(2);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.workspace_employee_health\(text\) FROM PUBLIC,anon,authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.workspace_employee_health\(text\) TO service_role/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.workspace_employee_health_fix\(uuid,text,jsonb\) FROM PUBLIC,anon,authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.workspace_employee_health_fix\(uuid,text,jsonb\) TO service_role/);
    expect(sql).not.toMatch(/GRANT EXECUTE[^;]* TO (anon|authenticated|PUBLIC)/);
  });
  it('151 版健檢函式涵蓋 16 項（S 是補丁 166 新增，不在 151）；範圍排除總部人員與 0000 門市', () => {
    const sql = read(`${DEV}.sql`);
    for (const c of HEALTH_ITEMS.filter((x) => x !== 'S')) expect(sql, c).toMatch(new RegExp(`SELECT '${c}'(::text)? item|SELECT '${c}',`));
    expect(sql).toMatch(/coalesce\(e\.staff_type,'store'\)<>'hq' AND coalesce\(s\.store_code,''\)<>'0000'/);
    expect(sql).toMatch(/s\.store_code<>'0000'/);
  });
  it('批次更新函式：只限已確認名單、更新前重新比對、逐欄寫紀錄、鎖定主檔列', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql).toMatch(/ro\.status IS DISTINCT FROM 'confirmed' THEN reason:='not_confirmed'/);
    expect(sql).toMatch(/reason:='master_changed'/);
    expect(sql).toMatch(/FROM store_employees WHERE id=v_master FOR UPDATE/);
    expect(sql).toMatch(/v_item NOT IN\('H','I','N'\)/);
    expect(sql.match(/INSERT INTO employee_health_fix_log/g)!.length).toBeGreaterThanOrEqual(3);
    expect(sql).toMatch(/jsonb_array_length\(p_items\)>500/);
  });
  it('權限碼遷移：新增 employees.health_check；DEV 只授權 admin；正式區補丁 150 不授權給任何角色', () => {
    const dev = read(`${PERM}.sql`);
    expect(dev).toMatch(/'employees\.health_check'/);
    expect(dev).toMatch(/r\.code = 'admin' AND p\.code = 'employees\.health_check'/);
    const prod = read(`${P150}.sql`);
    expect(prod).toMatch(/'employees\.health_check'/);
    expect(prod).not.toMatch(/INSERT INTO public\.role_permissions/);
    expect(read(`${P150}.rollback.sql`)).toMatch(/DELETE FROM public\.permissions WHERE code = 'employees\.health_check'/);
  });
  it('正式區補丁 151：函式本文與 DEV 逐字相同、有前置檢查、標明尚未套用、rollback 刪兩函式兩表', () => {
    const dev = read(`${DEV}.sql`).replace(/\r/g, '');
    const prod = read(`${P151}.sql`).replace(/\r/g, '');
    expect(funcs(prod)).toBe(funcs(dev));
    expect(prod).toMatch(/前置檢查失敗：缺少 public\./);
    expect(prod).toMatch(/只寫未套用，不連正式區/);
    const rb = read(`${P151}.rollback.sql`);
    expect(rb.match(/DROP FUNCTION IF EXISTS/g)).toHaveLength(2);
    expect(rb.match(/DROP TABLE IF EXISTS/g)).toHaveLength(2);
    expect(read(`${P151}.verify.sql`)).toMatch(/只有 SELECT|唯讀/);
  });
  it('README 150、151 段落標明已套用到正式區', () => {
    const readme = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    const tail = readme.slice(readme.lastIndexOf('## 150、151'));
    expect(tail).toMatch(/已套用到正式區/);
    expect(tail).toMatch(/150_employee_health_permission\.sql/);
    expect(tail).toMatch(/151_employee_health\.sql/);
  });
  it('套用腳本：只解析 DEV 環境、確認連結專案是 DEV、支援 --rollback、不碰正式區環境檔', () => {
    const js = read('scripts/apply-workspace-employee-health-dev.cjs');
    expect(js).toMatch(/assertDevEnvironment/);
    expect(js).toMatch(/startsWith\("mjpd"\)/);
    expect(js).toMatch(/--rollback/);
    expect(js).toMatch(/20261213100000_employee_health/);
    expect(js).toMatch(/20261213110000_employee_health_permission/);
    expect(js).not.toMatch(/m9-prod|\.env\.m9/);
  });
});

describe('API 路由', () => {
  const src = read(ROUTE);
  it('沒有權限一律 403：GET 與 POST 都先檢查 employees.health_check（管理員亦可）', () => {
    expect(src).toMatch(/ctx\.has\("employees\.health_check"\)/);
    expect(src.match(/throw new WorkspaceError\(403, "沒有員工主檔健檢的權限"\)/g)).toHaveLength(2);
    expect(src.indexOf('canCheck(ctx)')).toBeLessThan(src.indexOf('await loadHealth('));
  });
  it('資料庫函式只用 service role 呼叫（ctx.admin），POST 要檢查來源', () => {
    expect(src).toMatch(/ctx\.admin\.rpc\("workspace_employee_health"/);
    expect(src).toMatch(/ctx\.admin\.rpc\("workspace_employee_health_fix"/);
    expect(src).not.toMatch(/ctx\.auth\.rpc/);
    expect(src).toMatch(/checkOrigin\(request\)/);
  });
  it('GET 支援 month 與 summary=1；POST 的 action 有 ack、unack、fix，其他一律 400', () => {
    expect(src).toMatch(/searchParams\.get\("month"\)/);
    expect(src).toMatch(/get\("summary"\) === "1"/);
    for (const a of ['ack', 'unack', 'fix']) expect(src).toContain(`"${a}"`);
    expect(src).toMatch(/不支援的操作/);
  });
  it('ack 的原因必填，且指紋以伺服器即時比對為準（不信任前端）', () => {
    expect(src).toMatch(/cleanReason\(body\.reason\)/);
    expect(src).toMatch(/請填寫不再提醒的原因/);
    expect(src).toMatch(/fingerprint: row\.fingerprint/);
    expect(src).not.toMatch(/body\.fingerprint/);
  });
  it('fix 只收 H／I／N、每筆都要有主檔 id 與名單列 id、一次最多 500 筆', () => {
    expect(src).toMatch(/FIX_ITEMS\.includes\(x\.item\)/);
    expect(src).toMatch(/uuid\(x\.master_id\)/);
    expect(src).toMatch(/uuid\(x\.roster_id\)/);
    expect(src).toMatch(/items\.length > 500/);
  });
});

describe('畫面', () => {
  const comp = read('vue-workspace/src/components/EmployeeHealth.vue');
  it('所有彈窗都用 Modal（ESC 由 Modal 處理），沒有原生 confirm／alert／prompt', () => {
    expect(comp).toMatch(/import Modal from "\.\/Modal\.vue"/);
    expect(comp.match(/<Modal /g)!.length).toBeGreaterThanOrEqual(3);
    expect(comp).not.toMatch(/\b(window\.)?(confirm|alert|prompt)\(/);
    const modal = read('vue-workspace/src/components/Modal.vue');
    expect(modal).toMatch(/@cancel\.prevent="!props\.busy && emit\('cancel'\)"/);
  });
  it('16 張項目卡片、門市與項目篩選、月份切換、顯示已標記開關、匯出、批次更新都在', () => {
    expect(comp).toMatch(/v-for="c in HEALTH_ITEMS"[\s\S]*health-card/);
    for (const id of ['health-month', 'health-store', 'health-item', 'health-show-acked', 'health-export', 'health-fix', 'health-ack-reason', 'health-unack', 'health-handle']) expect(comp, id).toContain(`data-testid="${id}"`);
    expect(comp).toMatch(/healthWorkbook/);
    expect(comp).toMatch(/action: "fix"/);
    expect(comp).toMatch(/action: "ack"/);
    expect(comp).toMatch(/action: "unack"/);
  });
  it('新增員工用 work.open(employee-create) 帶入資料；員工編輯用既有的 EmployeeEdit', () => {
    expect(comp).toMatch(/work\.open\("employee-create"\)/);
    expect(comp).toMatch(/prefill:/);
    expect(comp).toMatch(/emit\("edit", emp\)/);
    const create = read('vue-workspace/src/pages/EmployeeCreate.vue');
    expect(create).toMatch(/props\.tab\.payload\?\.prefill/);
    const emp = read('vue-workspace/src/pages/Employees.vue');
    expect(emp).toMatch(/@edit="editing=\$event"/);
    expect(emp).toMatch(/<EmployeeEdit v-if="editing"/);
  });
  it('員工管理頁：摘要回 200 才顯示「主檔健檢」分頁；失敗就留在名冊', () => {
    const emp = read('vue-workspace/src/pages/Employees.vue');
    expect(emp).toMatch(/api\('employee-health\?summary=1'\)/);
    expect(emp).toMatch(/healthOn\.value=true/);
    expect(emp).toMatch(/st===401\|\|st===403/);
    expect(emp).toMatch(/<div v-if="healthOn(\|\|previewOn)?" class="view-tabs"/);
  });
  it('全門市初始化彈窗：摘要回 200 才顯示「員工主檔健檢還有 N 項」與開啟按鈕', () => {
    const m = read('vue-workspace/src/pages/Monthly.vue');
    expect(m).toMatch(/employee-health\?summary=1/);
    expect(m).toMatch(/v-if="healthOpenCount !== null"/);
    expect(m).toMatch(/員工主檔健檢還有/);
    expect(m).toMatch(/data-testid="init-all-open-health"/);
  });
});

describe('測試資料登記', () => {
  it('sweeper 標記掃描登記了健檢的標記、更新紀錄、主檔與異動測試員編（FKF5####、ZHBAD###）', () => {
    const { MARKER_TARGETS } = nodeRequire('../../support/sweep-targets.cjs') as { MARKER_TARGETS: { table: string; column: string; pattern: string; action: string }[] };
    const has = (table: string, pattern: string, action = 'delete') => MARKER_TARGETS.some((t) => t.table === table && t.column === 'employee_code' && t.pattern === pattern && t.action === action);
    for (const t of ['employee_health_acks', 'employee_health_fix_log', 'employee_movement_history', 'store_employees']) expect(has(t, 'FKF5%'), t).toBe(true);
    expect(has('employee_health_acks', 'ZHBAD%')).toBe(true);
    expect(has('store_employees', 'ZHBAD%')).toBe(true);
    expect(MARKER_TARGETS.some((t) => t.table === 'profiles' && t.pattern === 'ehc-test-%')).toBe(true);
    expect(MARKER_TARGETS.some((t) => t.table === 'roles' && t.pattern === 'ehc_test_%')).toBe(true);
  });
});
