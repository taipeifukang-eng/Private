// 套用「主管工作安排資料庫」到 DEV，套用後跑唯讀驗證；加 --rollback 還原（會刪掉 work_planner_* 表的資料）。只連 DEV。
// 加 --verify 只跑驗證（唯讀，也用於套用前確認沒有同名物件）。
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = path.resolve(__dirname, "..");
const { assertDevEnvironment, applyDevEnv } = require("../tests/support/env-guard.cjs");
const { env } = assertDevEnvironment({ root });
applyDevEnv(env);
const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
if (!ref.startsWith("mjpd")) throw Error("連線目標不是 DEV（ref 不是 mjpd 開頭），停止");
if (fs.readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim() !== ref) throw Error("supabase CLI 連結的專案不是 DEV，停止");

const run = (file) => {
  console.log(file);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file "${file}"`], { stdio: "inherit", cwd: root });
  if (r.status !== 0) process.exit(r.status || 1);
};

const base = "supabase/workspace-dev/20261229110000_work_planner";
if (!process.argv.includes("--verify")) run(process.argv.includes("--rollback") ? `${base}.rollback.sql` : `${base}.sql`);

// 驗證：套用後 5 張表都有 RLS、沒有政策，anon/authenticated 沒有任何表與函式權限；還原後全部是 0。
const verify = `
WITH t AS (
  SELECT c.oid, c.relrowsecurity FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname LIKE 'work\\_planner\\_%'
), f AS (
  SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'work\\_planner\\_%'
)
SELECT
  (SELECT count(*) FROM t) AS tables,
  (SELECT count(*) FROM t WHERE NOT relrowsecurity) AS tables_without_rls,
  (SELECT count(*) FROM pg_policy WHERE polrelid IN (SELECT oid FROM t)) AS policies,
  (SELECT count(*) FROM t, unnest(ARRAY['anon','authenticated']) r
    WHERE has_table_privilege(r, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS open_tables,
  (SELECT count(*) FROM f) AS functions,
  (SELECT count(*) FROM f, unnest(ARRAY['anon','authenticated']) r WHERE has_function_privilege(r, f.oid, 'EXECUTE')) AS open_functions,
  (SELECT count(*) FROM f WHERE NOT has_function_privilege('service_role', f.oid, 'EXECUTE')) AS service_role_missing,
  (SELECT count(*) FROM public.permissions WHERE code LIKE 'work\\_planner.%') AS permission_codes,
  (SELECT count(*) FROM public.roles WHERE code LIKE 'vue\\_workspace\\_planner\\_%') AS dev_roles,
  (SELECT count(*) FROM public.role_permissions rp JOIN public.permissions p ON p.id = rp.permission_id
    WHERE p.code LIKE 'work\\_planner.%') AS grants;
`;
const tmp = path.join(os.tmpdir(), `work-planner-verify-${process.pid}.sql`);
fs.writeFileSync(tmp, verify);
try {
  run(tmp);
} finally {
  fs.rmSync(tmp, { force: true });
}
