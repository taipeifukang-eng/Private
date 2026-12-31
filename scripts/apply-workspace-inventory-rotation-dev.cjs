// 套用盤點輪盤 1A 遷移到 DEV：20261228100000_inventory_rotation_permissions.sql（權限碼＋DEV 測試角色），再套用 20261228110000_inventory_rotation_core.sql（7 張表＋函式）；
// 接著套用第一批 20261230100000_inventory_rotation_batch1.sql。驗證：先跑 176／177 .verify.sql（177 檢查的是 1A 舊簽名，要排在第一批之前），
// 第一批套完再跑 185.verify.sql。加 --rollback 反向執行。只連 DEV，不碰正式區。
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
const base = ["supabase/workspace-dev/20261228100000_inventory_rotation_permissions", "supabase/workspace-dev/20261228110000_inventory_rotation_core"];
const batch1 = "supabase/workspace-dev/20261230100000_inventory_rotation_batch1";
const m9 = "docs/vue-workspace/parity-plan/m9-sql/";
const files = rollback
  ? [batch1, base[1], base[0]].map((f) => `${f}.rollback.sql`)
  : [...base.map((f) => `${f}.sql`), `${m9}176_inventory_rotation_permissions.verify.sql`, `${m9}177_inventory_rotation_core.verify.sql`, `${batch1}.sql`, `${m9}185_inventory_rotation_batch1.verify.sql`];
for (const file of files) {
  console.log(`${rollback ? "rollback" : /verify/.test(file) ? "verify" : "apply"} ${file}`);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file ${file}`], { stdio: "inherit", cwd: root });
  if (r.status) process.exit(r.status);
}
