// 套用「員工管理門市／總部分類」遷移到 DEV：supabase/workspace-dev/20261210100000_employee_staff_type.sql，之後再套用 DEV 專用 seed（補測試用 0000）；加 --rollback 反向執行（先還原 seed，再還原主遷移）。
// 環境守衛只解析 .env.development.local（不讀 .env.local），並確認 supabase CLI 連結的專案是 DEV。可重複執行。
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const { assertDevEnvironment, applyDevEnv } = require("../tests/support/env-guard.cjs");
const { env } = assertDevEnvironment({ root });
applyDevEnv(env);
const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
if (!ref.startsWith("mjpd")) throw Error("連線目標不是 DEV（ref 不是 mjpd 開頭），停止");
if (fs.readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim() !== ref) throw Error("supabase CLI 連結的專案不是 DEV，停止");
const rollback = process.argv.includes("--rollback");
const base = ["supabase/workspace-dev/20261210100000_employee_staff_type", "supabase/workspace-dev/20261210100500_employee_staff_type_dev_seed"];
const files = (rollback ? [base[1], base[0]] : base).map((f) => `${f}${rollback ? ".rollback" : ""}.sql`);
for (const file of files) {
  console.log(`${rollback ? "rollback" : "apply"} ${file}`);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root });
  if (r.status) process.exit(r.status);
}
