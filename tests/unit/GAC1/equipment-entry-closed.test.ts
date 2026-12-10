import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EQUIPMENT_ROW_REJECTED, IMPORT_COLUMNS, mapImportRow, type RawRow } from '@/lib/workspace/general-affairs/import-columns';

// 整併第一批 A1／A2：單筆新增設備改走期初建檔、舊 Excel 匯入拒收設備（靜態守門＋純函式）。
const root = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r/g, '');
const raw = (cells: Record<string, string>): RawRow => ({ row_no: 2, cells: Object.fromEntries(IMPORT_COLUMNS.map((c) => [c.key, cells[c.key] ?? ''])) });

describe('A1 單筆新增設備改走期初建檔', () => {
  const api = read('lib/workspace/general-affairs/assets.ts');
  const create = api.slice(api.indexOf('async function create('), api.indexOf('// ---------------------------------------------------------------------------------------- 編輯'));
  it('設備 create 一律回 400（USE_PROPERTY_OPENING）、白話訊息；先檢查管理權限（沒權限仍是 403）', () => {
    expect(api).toContain('新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號');
    const iManage = create.indexOf('requireManage(ctx, kind)');
    const iClosed = create.indexOf('throw new GaError(400, EQUIPMENT_CREATE_CLOSED, { code: "USE_PROPERTY_OPENING" })');
    expect(iManage).toBeGreaterThanOrEqual(0);
    expect(iClosed).toBeGreaterThan(iManage);
    expect(create).not.toContain('await body(request)');
  });
  it('第二批：設施併入設備卡（管理分類 07），設施舊 API 回 410，不再有建設施的程式', () => {
    expect(api).not.toContain('validateFacilityPayload');
    expect(api).not.toContain('.from("ga_facilities")');
    expect(api).toContain('throw new GaError(410, FACILITY_RETIRED_MESSAGE, { code: "FACILITY_RETIRED" })');
  });
  it('新版「新增設備」頁只剩說明與按鈕，不再有建設備的 API 呼叫；按鈕帶到期初建檔的單筆新增', () => {
    const vue = read('vue-workspace/src/pages/ga/EquipmentCreate.vue');
    expect(vue).not.toMatch(/api\s*[<(]/);
    expect(vue).not.toContain('method: "POST"');
    expect(vue).toContain('新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號');
    expect(vue).toContain('openGaPage("ga-property-opening", undefined, { mode: "single" })');
    expect(read('vue-workspace/src/pages/ga/PropertyOpening.vue')).toContain('mode === "single") mode.value = "single"');
  });
  it('舊版 Next 新增設備頁改成說明＋連結（檔案保留）', () => {
    const page = read('app/general-affairs/equipment/new/page.tsx');
    expect(page).toContain('期初建檔');
    expect(page).not.toContain('EquipmentCreatePageClient');
  });
});

describe('A2 舊 Excel 匯入（第二批整個停用）', () => {
  it('設備列（中文、英文代碼、大小寫）在預檢擋下，只回報一則白話原因', () => {
    for (const k of ['設備', 'EQUIPMENT', 'equipment']) {
      const m = mapImportRow(raw({ kind: k, store_code: 'ZT01', category_code: 'AB01', name: '冰箱', brand: 'B' }));
      expect(m.row).toBeNull();
      expect(m.errors).toEqual([EQUIPMENT_ROW_REJECTED]);
    }
    expect(EQUIPMENT_ROW_REJECTED).toBe('設備請改用期初建檔匯入');
  });
  it('頁面與 API：整頁停用並導向期初建檔，API 回 410，不再讀任何分類表', () => {
    const vue = read('vue-workspace/src/pages/ga/AssetImport.vue');
    expect(vue).toContain('<h1>Excel 匯入已停用</h1>');
    expect(vue).toContain('期初建檔');
    const ts = read('lib/workspace/general-affairs/asset-import.ts');
    expect(ts).toContain('throw new GaError(410, ASSET_IMPORT_RETIRED_MESSAGE');
    expect(ts).toContain('期初建檔');
    expect(ts).not.toContain('ga_equipment_categories');
    expect(ts).not.toContain('ga_facility_categories');
  });
  it('補丁 111（DEV 遷移與正式區）：守衛接受原版與 111 版 md5；設備列報錯；DEV 與正式區函式本文一致；md5 與檔案本文相符', () => {
    const ORIG = '7fc7299dcd2e2f7acc1f74adc009cbc6', NEW = 'bf9705a97af961975f2401f668553d35';
    const dev = read('supabase/workspace-dev/20261206140000_ga_import_assets_facility_only.sql');
    const prod = read('docs/vue-workspace/parity-plan/m9-sql/111_ga_import_assets_facility_only.sql');
    const body = (sql: string) => sql.match(/CREATE OR REPLACE FUNCTION public\.ga_ws_import_assets\([\s\S]*?\nAS \$\$([\s\S]*?)\$\$;/)![1];
    expect(createHash('md5').update(body(prod)).digest('hex')).toBe(NEW);
    expect(body(dev)).toBe(body(prod));
    for (const sql of [dev, prod]) {
      expect(sql).toContain(`NOT IN ('${ORIG}','${NEW}')`);
      expect(sql).toContain("IF v_kind = 'EQUIPMENT' THEN RAISE EXCEPTION '設備請改用期初建檔匯入");
      expect(sql).not.toContain("'沒有設備管理權限，不能匯入設備'");
    }
    // 還原檔：換回原版，函式本文 md5 等於原版
    const rb = read('docs/vue-workspace/parity-plan/m9-sql/111_ga_import_assets_facility_only.rollback.sql');
    expect(createHash('md5').update(body(rb)).digest('hex')).toBe(ORIG);
    const origSrc = read('supabase/workspace-dev/20261110120000_m7m8_b2_import_history.sql');
    expect(body(rb)).toBe(body(origSrc));
    expect(prod).toContain('BEGIN;');
    expect(prod).toContain('COMMIT;');
    expect(read('docs/vue-workspace/parity-plan/m9-sql/README.md')).toContain('111 舊 Excel 匯入只收設施');
  });
});

describe('舊版 Next API 旁門關閉（審查修正）', () => {
  it('舊版 POST /api/general-affairs/equipment 通過權限後一律回 400，不再建設備', () => {
    const src = read('app/api/general-affairs/equipment/route.ts');
    const post = src.slice(src.indexOf('export async function POST'));
    expect(post).toContain('EQUIPMENT_CREATE_CLOSED_MESSAGE, 400');
    expect(post).not.toContain('.insert(');
    expect(src).toContain('新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號');
  });
  it('舊版 POST /api/general-affairs/parts 一律回 400（無法取品號），不再 insert', () => {
    const src = read('app/api/general-affairs/parts/route.ts');
    const post = src.slice(src.indexOf('export async function POST'));
    expect(post).toContain('PART_CREATE_CLOSED_MESSAGE, 400');
    expect(post).not.toContain('.insert(');
  });
});
