// 執行 tests/integration/GAB2.card-no.sql（可用第一個參數換成別支，例如 GAB2.card-issue.sql；總務整併第二批 M1／M2 的 DEV 整合驗證，整筆交易回滾，不留資料）並印出每一項結果；有任何一項不是 ok 就以非 0 結束。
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
const sqlFile = process.argv[2] || "GAB2.card-no.sql";
if (!/^GAB2\.[\w.-]+\.sql$/.test(sqlFile)) throw Error("只能執行 tests/integration/GAB2.*.sql");
const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", `supabase db query --linked --file tests/integration/${sqlFile}`], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const out = `${r.stdout || ""}\n${r.stderr || ""}`;

// 結果藏在例外訊息裡：unexpected status 400: {"message":"Failed to run sql query: ERROR:  P0001: GAB2_RESULT:[...]"}
let rows = null;
const start = out.indexOf('{"message":');
if (start >= 0) {
  const lineEnd = out.indexOf("\n", start);
  try {
    const msg = JSON.parse(lineEnd > 0 ? out.slice(start, lineEnd) : out.slice(start)).message || "";
    const i = msg.indexOf("GAB2_RESULT:");
    if (i >= 0) rows = JSON.parse(msg.slice(i + "GAB2_RESULT:".length, msg.lastIndexOf("}]") + 2));
  } catch (e) {
    console.error("解析結果失敗：" + e.message);
  }
}
if (!rows) {
  console.error(out.slice(0, 4000));
  console.error("找不到驗證結果（SQL 可能在中途出錯）");
  process.exit(2);
}
let bad = 0;
for (const x of rows) {
  if (!x.ok) bad++;
  console.log(`${x.ok ? "OK  " : "FAIL"} ${x.item}${x.ok ? "" : "  → " + (x.detail || "")}`);
}
console.log(`\n共 ${rows.length} 項，失敗 ${bad} 項（交易已因例外整筆回滾）`);
process.exit(bad ? 1 : 0);
