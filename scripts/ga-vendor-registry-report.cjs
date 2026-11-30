// 廠商統編官方查核差異清單（唯讀，不寫入資料庫）。
// 讀全部有統編的廠商，逐一向財政部／經濟部查官方登記（節流，預設每秒 2 筆），輸出「有問題」的清單：
//   檢查碼錯誤、官方查無、已解散或撤銷、名稱不符、查不到結果（連線失敗）。完全相符的不列（加 --include-ok 才列）。
// 用法：
//   node scripts/ga-vendor-registry-report.cjs                      讀 DEV（環境守衛：只認 .env.development.local，並確認 supabase CLI 連結的是 DEV）
//   node scripts/ga-vendor-registry-report.cjs --db-url <連線字串>   讀指定資料庫（正式區用；連線字串也可放環境變數 GA_REPORT_DB_URL，避免出現在指令列）。
//                                                                  正式區要先取得使用者同意才能跑；腳本只送一條 SELECT。
//   選項：--rate <每秒幾筆，預設 2>  --limit <最多查幾家>  --md <輸出 Markdown 檔>  --csv <輸出 CSV 檔>  --include-ok
// 不印出連線字串；不呼叫任何寫入函式；查詢核心與廠商存檔時用的是同一份程式（lib/workspace/general-affairs/tax-registry-lookup.ts）。
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = path.resolve(__dirname, "..");

// ---------------------------------------------------------------- 載入 TypeScript 模組（不需要 tsx：用 typescript 逐檔轉成 CommonJS）
const ts = require(path.join(root, "node_modules", "typescript"));
const moduleCache = new Map();
function loadTs(file) {
  const abs = path.resolve(file);
  if (moduleCache.has(abs)) return moduleCache.get(abs).exports;
  const src = fs.readFileSync(abs, "utf8");
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  moduleCache.set(abs, mod);
  const localRequire = (id) => {
    if (id.startsWith(".")) return loadTs(path.resolve(path.dirname(abs), id.endsWith(".ts") ? id : id + ".ts"));
    return require(id);
  };
  new Function("require", "module", "exports", out)(localRequire, mod, mod.exports);
  return mod.exports;
}
const GA = path.join(root, "lib", "workspace", "general-affairs");
const { lookupTaxRegistry } = loadTs(path.join(GA, "tax-registry-lookup.ts"));
const { diffKindOf, REGISTRY_DIFF_LABELS, REGISTRY_SOURCE_LABELS, cleanBan, banChecksumOk, emptyLookup } = loadTs(path.join(GA, "tax-registry-rules.ts"));

// ---------------------------------------------------------------- 參數
function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : null;
}
const has = (name) => process.argv.includes(name);
const dbUrl = argValue("--db-url") || process.env.GA_REPORT_DB_URL || null;
const rate = Math.max(0.2, Math.min(5, Number(argValue("--rate") || 2)));
const limit = Number(argValue("--limit") || 0);
const mdOut = argValue("--md");
const csvOut = argValue("--csv");
const includeOk = has("--include-ok");

// ---------------------------------------------------------------- 讀廠商（唯讀 SELECT）
const SQL = "select id, name, alias, billing_title, tax_id, status, vendor_type from public.ga_vendors where nullif(btrim(tax_id), '') is not null order by name, id";
if (!/^\s*select\b/i.test(SQL) || /\b(insert|update|delete|drop|alter|create|grant|truncate)\b/i.test(SQL)) throw Error("只允許唯讀 SELECT");

function readVendors() {
  const env = { ...process.env };
  let target = "DEV";
  if (dbUrl) {
    target = "指定資料庫（--db-url）";
    env.GA_REPORT_DB_URL = dbUrl;
  } else {
    const { assertDevEnvironment, applyDevEnv } = require(path.join(root, "tests", "support", "env-guard.cjs"));
    const { env: devEnv } = assertDevEnvironment({ root });
    applyDevEnv(devEnv);
    const ref = new URL(devEnv.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
    if (!ref.startsWith("mjpd")) throw Error("連線目標不是 DEV（ref 不是 mjpd 開頭），停止");
    if (fs.readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim() !== ref) throw Error("supabase CLI 連結的專案不是 DEV，停止");
    Object.assign(env, process.env);
  }
  const tmp = path.join(os.tmpdir(), `ga-vendor-registry-${process.pid}.sql`);
  fs.writeFileSync(tmp, SQL + ";\n");
  try {
    const cmd = dbUrl ? `supabase db query --db-url $env:GA_REPORT_DB_URL --file '${tmp}'` : `supabase db query --linked --file '${tmp}'`;
    const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", cmd], { cwd: root, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) throw Error("讀取廠商失敗（連線字串與錯誤細節不顯示）：exit " + r.status);
    const text = r.stdout || "";
    const json = JSON.parse(text.slice(text.indexOf("{")));
    if (!Array.isArray(json.rows)) throw Error("讀取廠商失敗：回應格式不符");
    return { target, rows: json.rows };
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const csvCell = (v) => {
  const s = String(v ?? "");
  const guarded = /^[=+\-@]/.test(s) ? "'" + s : s;
  return /[",\n]/.test(guarded) ? '"' + guarded.replace(/"/g, '""') + '"' : guarded;
};

async function main() {
  const { target, rows: all } = readVendors();
  const vendors = limit > 0 ? all.slice(0, limit) : all;
  console.error(`資料來源：${target}；有統編的廠商 ${all.length} 家，本次查 ${vendors.length} 家（每秒 ${rate} 筆）。只讀取，不寫入資料庫。`);
  const results = [];
  let unavailable = 0;
  for (let i = 0; i < vendors.length; i += 1) {
    const v = vendors[i];
    const ban = cleanBan(v.tax_id);
    let lookup;
    if (!banChecksumOk(ban)) lookup = emptyLookup(ban, "CHECKSUM_INVALID");
    else {
      lookup = await lookupTaxRegistry(ban, { noCache: false });
      await sleep(1000 / rate);
    }
    const kind = diffKindOf(lookup, { name: v.name, billing_title: v.billing_title, alias: v.alias });
    if (lookup.status === "UNAVAILABLE") unavailable += 1;
    results.push({ v, ban, lookup, kind });
    if ((i + 1) % 20 === 0) console.error(`  已查 ${i + 1} / ${vendors.length}`);
    if (i === 4 && unavailable === 5) {
      console.error("前 5 筆都連不上政府網站（可能被擋境外 IP 或網路問題），停止。");
      break;
    }
  }
  const shown = results.filter((r) => r.kind || includeOk);
  const order = ["CHECKSUM_INVALID", "NOT_FOUND", "DISSOLVED", "NAME_MISMATCH", "UNAVAILABLE", null];
  shown.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || String(a.v.name).localeCompare(String(b.v.name), "zh-Hant"));

  const counts = {};
  for (const r of results) counts[r.kind || "OK"] = (counts[r.kind || "OK"] || 0) + 1;
  const stamp = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei", dateStyle: "short", timeStyle: "medium" }).format(new Date());
  const lines = [];
  lines.push(`# 廠商統編官方查核差異清單`, "", `產生時間（台北）：${stamp}　資料來源：${target}　查核廠商：${results.length} 家（唯讀，未寫入任何資料）`, "");
  lines.push(`| 結果 | 家數 |`, `| --- | ---: |`);
  lines.push(`| 完全相符 | ${counts.OK || 0} |`);
  for (const k of order.filter(Boolean)) lines.push(`| ${REGISTRY_DIFF_LABELS[k]} | ${counts[k] || 0} |`);
  lines.push("");
  for (const k of order.filter(Boolean)) {
    const group = shown.filter((r) => r.kind === k);
    if (!group.length) continue;
    lines.push(`## ${REGISTRY_DIFF_LABELS[k]}（${group.length}）`, "", `| 廠商名稱 | 統編 | 廠商狀態 | 官方名稱 | 總機構 | 官方狀態 | 來源 |`, `| --- | --- | --- | --- | --- | --- | --- |`);
    for (const r of group) {
      const l = r.lookup;
      lines.push(`| ${r.v.name} | ${r.ban} | ${r.v.status} | ${l.name || ""} | ${l.hq_tax_id ? l.hq_tax_id + (l.hq_name ? " " + l.hq_name : "") : ""} | ${l.status_desc || ""} | ${l.source ? REGISTRY_SOURCE_LABELS[l.source] : ""} |`);
    }
    lines.push("");
  }
  const md = lines.join("\n");
  if (mdOut) fs.writeFileSync(mdOut, md, "utf8");
  else console.log(md);
  if (csvOut) {
    const head = ["差異類型", "廠商名稱", "別名", "發票抬頭", "統編", "廠商狀態", "官方名稱", "官方地址", "總機構統編", "總機構名稱", "官方狀態", "來源"];
    const body = shown.map((r) => [r.kind ? REGISTRY_DIFF_LABELS[r.kind] : "完全相符", r.v.name, r.v.alias, r.v.billing_title, r.ban, r.v.status, r.lookup.name, r.lookup.address, r.lookup.hq_tax_id, r.lookup.hq_name, r.lookup.status_desc, r.lookup.source ? REGISTRY_SOURCE_LABELS[r.lookup.source] : ""].map(csvCell).join(","));
    // BOM 讓 Excel 正確顯示中文（統編以 Excel 開啟會掉前導 0，要核對請看 Markdown 版或匯入時把統編欄設為文字）。
    fs.writeFileSync(csvOut, "﻿" + [head.join(","), ...body].join("\r\n"), "utf8");
  }
  if (mdOut || csvOut) console.error(`已輸出：${[mdOut, csvOut].filter(Boolean).join("、")}`);
  console.error(`完成：相符 ${counts.OK || 0}、有差異 ${results.length - (counts.OK || 0)}（其中連線失敗 ${counts.UNAVAILABLE || 0}）。`);
}
main().catch((e) => {
  console.error("失敗：" + (e && e.message ? e.message : e));
  process.exit(1);
});
