// 套用「全門市一鍵初始化」遷移到 DEV：20261211100000_monthly_bulk_init.sql，再套用 20261211110000_monthly_init_all_permission.sql（權限碼，DEV 只授權 admin）；加 --rollback 反向執行（先還原權限，再還原主遷移）。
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
const base = ["supabase/workspace-dev/20261211100000_monthly_bulk_init", "supabase/workspace-dev/20261211110000_monthly_init_all_permission"];
const files = (rollback ? [base[1], base[0]] : base).map((f) => `${f}${rollback ? ".rollback" : ""}.sql`);
for (const file of files) {
  console.log(`${rollback ? "rollback" : "apply"} ${file}`);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root });
  if (r.status) process.exit(r.status);
}
