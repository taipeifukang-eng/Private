// 套用「總務第一期第二批 F 組：工單維修金額與轉請款」到 DEV：supabase/workspace-dev/20261209110000_ga_p1f_work_order_cost.sql，
// 再套用 DEV 專用清除函式 20261209110500_ga_p1f_dev_cleanup.sql；加 --rollback 反向執行（先拆清除函式再還原主遷移）。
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
const main = "supabase/workspace-dev/20261209110000_ga_p1f_work_order_cost";
const clean = "supabase/workspace-dev/20261209110500_ga_p1f_dev_cleanup";
const files = rollback ? [`${clean}.rollback.sql`, `${main}.rollback.sql`] : [`${main}.sql`, `${clean}.sql`];
for (const file of files) {
  console.log(`${rollback ? "rollback" : "apply"} ${file}`);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root, encoding: "utf8" });
  if (r.status) process.exit(r.status);
}
