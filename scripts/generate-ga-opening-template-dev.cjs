// 產生「期初建檔填寫範本.xlsx」與「期初建檔填寫說明.html」靜態檔（只連 DEV，唯讀）。
// 產生邏輯與系統匯入頁「下載範本」是同一份：lib/workspace/general-affairs/property-opening-template.ts 的 buildOpeningTemplate／renderOpeningGuideHtml；
// 這支腳本只負責用 DEV 啟用中的代碼（品類、資產分類、設備分類、門市、使用單位、庫存位置、料件分類）組出參考資料再呼叫它們。
// 用法：node scripts/generate-ga-opening-template-dev.cjs [--out=docs/vue-workspace/manuals/ga-stocktake/ga]
// 後續要做「示範資料填好版」：同樣 require 這支腳本裡的 loadDevReference()（module.exports），或直接呼叫
//   const { buildOpeningTemplate, openingExampleRows } = require("jiti")(__filename)("../lib/workspace/general-affairs/property-opening-template.ts");
//   buildOpeningTemplate(ref) 回傳 Buffer；範例列定義在 openingExampleRows(ref)；填資料的列請放在「填寫」分頁第 4 列起（名稱不要以【範例】開頭）。
// 環境守衛：只解析 .env.development.local（不讀 .env.local），並確認 supabase CLI 連結的專案是 DEV（ref 以 mjpd 開頭）；只執行 SELECT。
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = path.resolve(__dirname, "..");

function loadDevReference() {
  const { assertDevEnvironment, applyDevEnv } = require("../tests/support/env-guard.cjs");
  const { env } = assertDevEnvironment({ root });
  applyDevEnv(env);
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0];
  if (!ref.startsWith("mjpd")) throw Error("連線目標不是 DEV（ref 不是 mjpd 開頭），停止");
  if (fs.readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim() !== ref) throw Error("supabase CLI 連結的專案不是 DEV，停止");
  const sql = `SELECT jsonb_build_object(
  'stores', (SELECT COALESCE(jsonb_agg(jsonb_build_object('store_code', store_code, 'store_name', store_name, 'short_name', short_name) ORDER BY store_code), '[]') FROM stores WHERE is_active),
  'equipmentCategories', (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', code, 'name', name) ORDER BY code), '[]') FROM ga_equipment_categories WHERE deleted_at IS NULL AND is_active),
  'itemCategories', (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', code, 'name', name, 'mgmt_code', mgmt_code, 'default_asset_class_code', default_asset_class_code, 'default_useful_life_years', default_useful_life_years, 'is_info_storage', is_info_storage, 'label_spec', label_spec) ORDER BY mgmt_code, code), '[]') FROM ga_item_categories WHERE is_active),
  'locations', (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', code, 'name', name) ORDER BY name), '[]') FROM ga_inventory_locations WHERE deleted_at IS NULL AND is_active),
  'departments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', code, 'name', name) ORDER BY sort_order, name), '[]') FROM organization_units WHERE status = 'active'),
  'assetClasses', (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', code, 'name', name) ORDER BY code), '[]') FROM ga_asset_classes WHERE is_active),
  'mgmtCategories', (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', code, 'name', name) ORDER BY code), '[]') FROM ga_item_mgmt_categories),
  'partCategories', (SELECT COALESCE(jsonb_agg(jsonb_build_object('code', code, 'name', name) ORDER BY code), '[]') FROM ga_part_categories WHERE deleted_at IS NULL AND is_active AND code IS NOT NULL)
) AS ref`;
  const f = path.join(os.tmpdir(), `opening-template-ref-${process.pid}-${Date.now()}.sql`);
  fs.writeFileSync(f, sql);
  try {
    const r = spawnSync("supabase", ["db", "query", "--linked", "-o", "json", "--file", f], { cwd: root, encoding: "utf8", shell: true, timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
    if (r.status) throw Error(`讀取參考資料失敗：${(r.stderr || r.stdout || "").slice(0, 800)}`);
    const out = r.stdout || "";
    const data = JSON.parse(out.slice(out.indexOf("{")));
    return data.rows[0].ref;
  } finally {
    try { fs.unlinkSync(f); } catch {}
  }
}

module.exports = { loadDevReference };

if (require.main === module) {
  const arg = process.argv.find((a) => a.startsWith("--out="));
  const outDir = path.resolve(root, arg ? arg.slice(6) : "docs/vue-workspace/manuals/ga-stocktake/ga");
  const jiti = require("jiti")(__filename, { interopDefault: true });
  const { buildOpeningTemplate, renderOpeningGuideHtml } = jiti("../lib/workspace/general-affairs/property-opening-template.ts");
  const ref = loadDevReference();
  fs.mkdirSync(outDir, { recursive: true });
  const xlsxPath = path.join(outDir, "期初建檔填寫範本.xlsx");
  const htmlPath = path.join(outDir, "期初建檔填寫說明.html");
  fs.writeFileSync(xlsxPath, buildOpeningTemplate(ref));
  fs.writeFileSync(htmlPath, renderOpeningGuideHtml(ref));
  console.log(`已產生：\n  ${xlsxPath}\n  ${htmlPath}\n  參考資料：品類 ${ref.itemCategories.length}、資產分類 ${ref.assetClasses.length}、設備分類 ${ref.equipmentCategories.length}、門市 ${ref.stores.length}、使用單位 ${ref.departments.length}、庫存位置 ${ref.locations.length}、料件分類 ${ref.partCategories.length}`);
}
