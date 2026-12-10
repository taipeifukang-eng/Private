import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { parseEmployeeImport } from '../../../lib/workspace/employee-import';

// 員工管理「門市人員／總部人員」單元層（employee-staff-type-spec.md 第 6 節）：
//   遷移／rollback／正式區補丁成對且可重複執行、不誤碰正式區；API 把類別與單位傳到資料庫；下游四處排除 hq；總部範本解析補充案例。
// 資料庫行為（觸發器、函式、匯入）在 tests/integration/W05.staff-type-db.spec.ts；畫面劇本在 tests/e2e/W05.staff-type-journey.e2e.spec.ts。

const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(ROOT, p));
const DEV = 'supabase/workspace-dev/20261210100000_employee_staff_type';
const SEED = 'supabase/workspace-dev/20261210100500_employee_staff_type_dev_seed';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/126_employee_staff_type';

describe('遷移檔案成對、可重複執行、不誤碰正式區', () => {
  it('DEV 遷移、DEV seed、正式區補丁 126 都有對應的 rollback，正式區另有 verify 與唯讀回填預覽', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${SEED}.sql`, `${SEED}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, `${PROD}.backfill-preview.readonly.sql`]) expect(exists(f), f).toBe(true);
  });
  it('DEV 遷移可重複執行：欄位、約束、索引、函式、觸發器都用冪等寫法', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS staff_type text NOT NULL DEFAULT 'store'/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS org_unit_id uuid/);
    expect(sql).toMatch(/CHECK \(staff_type IN \('store','hq'\)\)/);
    expect(sql).toMatch(/ON DELETE SET NULL/);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_store_employees_staff_type/);
    expect((sql.match(/DROP TRIGGER IF EXISTS/g) || []).length).toBe(2);
    expect(sql).toMatch(/BEFORE INSERT OR UPDATE OF store_id ON public\.store_employees/);
    expect(sql).toMatch(/AFTER INSERT ON public\.employee_movement_history/);
    expect(sql.trim()).toMatch(/COMMIT;$/);
  });
  it('觸發器 A 的規則：只在新增或 store_id 真的變動時重算；0000 → hq；其他門市 → store 並清單位；NULL 保留', () => {
    const sql = read(`${DEV}.sql`);
    expect(sql).toContain("IF TG_OP='UPDATE' AND NEW.store_id IS NOT DISTINCT FROM OLD.store_id THEN RETURN NEW; END IF;");
    expect(sql).toContain('IF NEW.store_id IS NULL THEN RETURN NEW; END IF;');
    expect(sql).toContain("store_code='0000') THEN NEW.staff_type:='hq'");
    expect(sql).toContain("NEW.staff_type:='store';NEW.org_unit_id:=NULL;");
  });
  it('rollback 會還原函式、刪觸發器與欄位', () => {
    const rb = read(`${DEV}.rollback.sql`);
    expect(rb).toMatch(/DROP TRIGGER IF EXISTS workspace_employee_staff_type_sync/);
    expect(rb).toMatch(/DROP TRIGGER IF EXISTS workspace_employee_staff_type_from_onboarding/);
    expect(rb).toMatch(/DROP COLUMN IF EXISTS staff_type/);
    expect(rb).toMatch(/DROP COLUMN IF EXISTS org_unit_id/);
  });
  it('DEV 專用 seed 只在沒有 0000 時才補，且明寫不可套用正式區；正式區補丁不含 seed', () => {
    const seed = read(`${SEED}.sql`);
    expect(seed).toContain('絕對不可套用到正式區');
    expect(seed).toMatch(/WHERE NOT EXISTS \(SELECT 1 FROM public\.stores WHERE store_code = '0000'\)/);
    expect(read(`${PROD}.sql`)).not.toMatch(/INSERT INTO public\.stores/);
  });
  it('套用腳本守衛：DEV 環境守衛、ref 必須 mjpd 開頭、與 supabase CLI 連結專案比對，且沒有碰正式區環境檔', () => {
    const js = read('scripts/apply-workspace-employee-staff-type-dev.cjs');
    expect(js).toContain('assertDevEnvironment');
    expect(js).toContain('startsWith("mjpd")');
    expect(js).toContain('supabase/.temp/project-ref');
    expect(js).not.toContain('m9-prod');
  });
  it('正式區補丁 126：md5 守衛、備份、回填先預覽、README 標記只寫未套用', () => {
    const sql = read(`${PROD}.sql`);
    expect(sql).toMatch(/md5\(/);
    expect(sql).toContain('已中止、未做任何修改');
    expect(sql).toMatch(/backfill-preview/);
    const readme = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(readme).toMatch(/126/);
    expect(readme).toMatch(/只寫未套用/);
  });
  it('五個函式簽章不變（沿用 uuid／jsonb 參數，不新增重載）', () => {
    const sql = read(`${DEV}.sql`);
    for (const sig of ['workspace_employee_create(p_actor uuid,p_request uuid,p_data jsonb)', 'workspace_employee_edit(p_actor uuid,p_request uuid,p_data jsonb,p_expected jsonb)', 'workspace_employee_import_check(p_rows jsonb,p_visible uuid[])', 'workspace_employee_import_save(p_actor uuid,p_request uuid,p_rows jsonb,p_visible uuid[])']) expect(sql, sig).toContain(sig);
    expect(sql).toContain('workspace_employee_edit_state');
  });
});

describe('API 把類別與單位傳到資料庫、單位名稱用服務端查詢', () => {
  it('新增與編輯都轉送 staff_type／org_unit_id，並對應錯誤碼', () => {
    const create = read('app/api/workspace/employees/route.ts');
    expect(create).toMatch(/staff_type:type,org_unit_id:orgUnit/);
    expect(create).toContain('WORKSPACE_ORGANIZATION');
    const edit = read('app/api/workspace/employees/edit/route.ts');
    expect(edit).toMatch(/\.\.\.extra/);
    expect(edit).toContain("extra.staff_type=staffType");
    expect(edit).toContain("'org_unit_id' in d");
    expect(edit).toContain('WORKSPACE_ORGANIZATION');
  });
  it('員工名冊不得用登入身分直接嵌套 organization_units（authenticated 沒有該表的讀取權限，會讓整個名冊 503）', () => {
    const list = read('app/api/workspace/employees/route.ts');
    expect(list).not.toMatch(/ctx\.auth\.from\('store_employees'\)[^;]*organization_units/);
    expect(list).toMatch(/ctx\.admin\.from\('organization_units'\)/);
  });
  it('匯入 API：總部範本才多傳 staff_type／org_unit_code，單位清單排除公司層與停用', () => {
    const imp = read('app/api/workspace/employee-import/route.ts');
    expect(imp).toMatch(/\.eq\('status','active'\)\.neq\('type','company'\)/);
    expect(imp).toContain('人員類別不正確');
  });
});

describe('下游排除總部人員（規格第 3 節），調店與總務不排除', () => {
  it('月結手動加人、督導紀錄人員清單、首頁生日都排除 staff_type=hq', () => {
    expect(read('app/api/workspace/monthly/tools/route.ts')).toMatch(/\.neq\('staff_type','hq'\)/);
    const hqExcluded = /\.neq\(\s*['"]staff_type['"],\s*['"]hq['"]\s*\)/; // 這幾支檔案單雙引號寫法不一
    for (const f of ['lib/workspace/supervisor-voice.ts', 'lib/supervisor-management-log/voice.ts', 'lib/workspace/home.ts']) expect(read(f), f).toMatch(hqExcluded);
  });
  it('調店選單不排除總部人員（總部人員要能調回門市）', () => {
    expect(read('app/api/workspace/transfers/create/route.ts')).not.toContain('staff_type');
  });
});

// ---- 總部範本解析補充（基本案例在 entry-points.test.ts）----
const HQ = { id: '22222222-2222-4222-8222-222222222222', store_code: '0000', store_name: '總部' };
const U1 = { id: '33333333-3333-4333-8333-333333333333', code: 'HR01004', name: '總務組', type: 'team' };
function book(header: string[], rows: unknown[][]): Buffer {
  const b = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(b, XLSX.utils.aoa_to_sheet([header, ...rows]), '員工資料');
  return Buffer.from(XLSX.write(b, { type: 'buffer', bookType: 'xlsx' }));
}
const H = ['員編', '姓名', '職位', '到職日期', '單位代碼'];
describe('總部人員範本解析（補充）', () => {
  it('單位代碼前後空白與大小寫混用都能對上，輸出一律用單位表上的正式代碼與名稱', () => {
    const r = parseEmployeeImport(book(H, [['FK1234', '甲', '專員', '2026-10-01', '  hr01004 ']]), [HQ], 'hq', [U1]);
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toMatchObject({ org_unit_code: 'HR01004', org_unit_name: '總務組', staff_type: 'hq', store_code: '0000' });
  });
  it('門市範本（含「門市代號」欄）以門市模式解析時，不帶 staff_type', () => {
    const store = { id: '11111111-1111-4111-8111-111111111111', store_code: 'ZT01', store_name: '測試門市' };
    const r = parseEmployeeImport(book(['門市代號', '員編', '姓名', '職位', '到職日期'], [['ZT01', 'FK1234', '甲', '專員', '2026-10-01']]), [store, HQ]);
    expect(r.errors).toEqual([]);
    expect(r.rows[0].staff_type).toBeUndefined();
    expect(r.rows[0].store_id).toBe(store.id);
  });
  it('總部列的員編規則、職位清單、重複員編都照樣檢查', () => {
    const r = parseEmployeeImport(book(H, [['FKI001', '甲', '專員', '2026-10-01', ''], ['FK1234', '乙', '實習藥師', '2026-10-01', ''], ['FK5678', '丙', '專員', '2026-10-01', ''], ['FK5678', '丁', '專員', '2026-10-01', '']]), [HQ], 'hq', []);
    const msgs = r.errors.map((e) => `${e.row}:${e.message}`).join('\n');
    expect(msgs).toContain('2:');
    expect(msgs).toContain('實習生');
    expect(msgs).toContain('職位不在公司職位清單內');
    expect(msgs).toContain('5:員編與第 4 列重複');
    expect(r.valid).toBe(false);
  });
  it('停用或公司層的單位不在傳入清單時，一律視為不存在', () => {
    const r = parseEmployeeImport(book(H, [['FK1234', '甲', '專員', '2026-10-01', 'COMPANY-1']]), [HQ], 'hq', [U1]);
    expect(r.errors[0].message).toBe('單位代碼 COMPANY-1 不存在或已停用');
  });
  it('空白列略過、Excel 只填 4 位數字會補 FK', () => {
    const r = parseEmployeeImport(book(H, [['', '', '', '', ''], ['1234', '甲', '專員', '2026-10-01', '']]), [HQ], 'hq', []);
    expect(r.skipped).toBe(1);
    expect(r.rows[0].employee_code).toBe('FK1234');
  });
});
