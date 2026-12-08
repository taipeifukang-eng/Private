// 套用「總務第一期第一批 C 組請款六狀態＋使用單位＋費用類別」到 DEV：
//   supabase/workspace-dev/20261208120000_ga_p1c_payment_six_status.sql（主遷移）與 20261208120500_ga_p1c_dev_cleanup.sql（DEV 專用測試資料清除函式，沒有正式區補丁）。
// 加 --rollback 反向執行（先還原清除函式，再還原主遷移）。可重複執行。
// 環境守衛只解析 .env.development.local（不讀 .env.local），並確認 supabase CLI 連結的專案是 DEV。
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
const names = ["20261208120000_ga_p1c_payment_six_status", "20261208120500_ga_p1c_dev_cleanup"];
for (const n of rollback ? names.slice().reverse() : names) {
  const file = `supabase/workspace-dev/${n}${rollback ? ".rollback" : ""}.sql`;
  console.log(`${rollback ? "rollback" : "apply"} ${file}`);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root });
  if (r.status) process.exit(r.status);
}
