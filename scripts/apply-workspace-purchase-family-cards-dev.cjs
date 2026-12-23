// 套用「親屬卡歸戶與安全匯入函式」到 DEV（＝正式區補丁 174），套用後跑唯讀驗證；加 --rollback 還原。只連 DEV。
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
const base = "supabase/workspace-dev/20261223110000_purchase_family_cards_and_safe_import";
const files = rollback ? [`${base}.rollback.sql`] : [`${base}.sql`, "docs/vue-workspace/parity-plan/m9-sql/174_purchase_family_cards_and_safe_import.verify.sql"];
for (const file of files) {
  console.log(file);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root });
  if (r.status) process.exit(r.status);
}
