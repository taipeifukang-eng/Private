// 套用「藥師服務保證金」遷移到 DEV：20261228130000_pharmacist_guarantee_permissions.sql（權限碼＋DEV 測試角色），再套 20261228140000_pharmacist_guarantee_core.sql；
// 套用後自動跑正式區補丁的唯讀驗證檔（178／179 .verify.sql）。加 --rollback 反向執行。只連 DEV，不碰正式區。
// 環境守衛只解析 .env.development.local，並確認 supabase CLI 連結的專案是 DEV。可重複執行。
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
const base = ["supabase/workspace-dev/20261228130000_pharmacist_guarantee_permissions", "supabase/workspace-dev/20261228140000_pharmacist_guarantee_core"];
const files = (rollback ? [base[1], base[0]] : base).map((f) => `${f}${rollback ? ".rollback" : ""}.sql`);
if (!rollback) files.push("docs/vue-workspace/parity-plan/m9-sql/178_pharmacist_guarantee_permissions.verify.sql", "docs/vue-workspace/parity-plan/m9-sql/179_pharmacist_guarantee_core.verify.sql");
for (const file of files) {
  console.log(`${rollback ? "rollback" : /verify/.test(file) ? "verify" : "apply"} ${file}`);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root });
  if (r.status) process.exit(r.status);
}
