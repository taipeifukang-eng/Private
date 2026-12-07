// 整併第二批 M8（118_ga_b2_drop_legacy／DEV 20261207160000）套用前的程式引用檢查（只讀檔，不連資料庫）。
// 會被 M8 刪掉的表、函式、欄位只要還有正式程式引用，就回傳失敗（exit 1），不要跑 M8。
// 範圍：app、lib、components、vue-workspace/src、scripts、tests（扣除歷史遷移讀檔斷言與「已刪除」否定斷言，見 exempt）。
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const TERMS = [
  "ga_part_categories", "ga_equipment_templates", "ga_part_compatibilities", "ga_asset_code_sequences",
  "ga_equipment_categories", "ga_equipment_template_label_images", "equipment_template_id", "ga_next_equipment_asset_code",
  "ga_po_make_equipment", "ga_validate_equipment_template",
  "ga_equipment_level2_category_code", "ga_validate_part_compatibility", "ga_soft_delete_part_compatibility", "ga_is_active_equipment_category",
  "ga_is_active_part_category", "ga_parts_check_equipment_template", "ga_ws_save_template", "ga_ws_delete_template",
  "ga_ws_link_equipment_to_template", "ga_soft_delete_equipment_template", "ga_ws_template_label_note_set", "ga_ws_template_label_image_set",
  "ga_ws_template_label_image_clear",
];
// 已用「表在才動」守衛處理、或只做歷史比對的檔案，不算引用。
const ALLOW = new Set([
  "scripts/ga-improve-b1-cleanup.cjs", "scripts/m9-gaj-cleanup.cjs", "scripts/seed-ga-stocktake-demo-dev.cjs", "scripts/reset-ga-nopart-dev.cjs",
  "scripts/m9-coverage/markers.data.cjs", "scripts/build-m7m8-b4-prod-drafts.cjs", "scripts/check-ga-b2-m8-readiness.cjs",
]);
// 腳本與測試的豁免規則（只扣歷史／已刪除斷言，其餘都要清掉）：
//  1. 該行有 m8-ok 標記。
//  2. 單元測試檔內讀取遷移／補丁 SQL 檔（讀 supabase/migrations 或 m9-sql）做文字斷言：舊表名是比對對象，不是執行。
//  3. 該行是「已刪除」的否定斷言（.not. / 不再 / 已刪除 / 已移除 / DROP）。
//  4. 歷史遷移、正式區補丁、rollback 檔本身（副檔名 .sql 不掃，.cjs 產生器在 ALLOW）。
const SQL_READER = /(\.sql\b|workspace-dev|supabase[\/'"`, ]|m9-sql|parity-plan)/;
const NEG_ASSERT = /(\.not\.|not\.to|不再|已刪除|已移除|已停用|被刪|DROP\s)/i;
function exempt(rel, fileText, line) {
  if (line.includes("m8-ok")) return true;
  if (/^tests\/unit\//.test(rel) && SQL_READER.test(fileText)) return true;
  if (/^(tests|scripts)\//.test(rel) && NEG_ASSERT.test(line)) return true;
  return false;
}
const SRC_DIRS = ["app", "lib", "components", "vue-workspace/src"];
const WARN_DIRS = ["scripts", "tests"];
const EXT = /\.(ts|tsx|vue|js|cjs|mjs)$/;
function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (["node_modules", "dist", ".next", ".git"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (EXT.test(e.name)) out.push(p);
  }
  return out;
}
function scan(dirs) {
  const hits = [];
  for (const d of dirs) for (const f of walk(path.join(root, d), [])) {
    const rel = path.relative(root, f).split(path.sep).join("/");
    if (ALLOW.has(rel)) continue;
    const text = fs.readFileSync(f, "utf8");
    const isWarn = !SRC_DIRS.some((d) => rel.startsWith(d + "/"));
    text.split(/\r?\n/).forEach((line, i) => { for (const t of TERMS) if (line.includes(t) && !(isWarn && exempt(rel, text, line))) hits.push(`${rel}:${i + 1}  ${t}`); });
  }
  return hits;
}
const errors = scan(SRC_DIRS);
const warns = scan(WARN_DIRS);
// 腳本與測試（扣除上述豁免後）仍引用，同樣擋下。
errors.push(...warns);
if (errors.length) { console.error(`\n不通過：程式、腳本或測試仍引用 M8 會刪掉的東西（${errors.length} 處）\n` + errors.join("\n")); process.exit(1); }
console.log("\n通過：app、lib、components、vue-workspace/src、scripts、tests 沒有引用 M8 會刪掉的表或函式。");
