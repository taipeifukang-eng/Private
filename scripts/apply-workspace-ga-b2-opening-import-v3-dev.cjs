// 套用「總務整併第二批 M4 期初建檔 v3（卡號改品類碼、拿掉設備分類與料件分類、允許 07 與 IN_STOCK、舊 Excel 匯入停用）」到 DEV：supabase/workspace-dev/20261207130000_ga_b2_opening_import_v3.sql；加 --rollback 反向執行。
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
const file = `supabase/workspace-dev/20261207130000_ga_b2_opening_import_v3${rollback ? ".rollback" : ""}.sql`;
console.log(`${rollback ? "rollback" : "apply"} ${file}`);
const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root, encoding: "utf8" });
process.exit(r.status || 0);
