import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const DEV = 'supabase/workspace-dev/20261205100000_ga_hq_transfer_scrap';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/104_ga_hq_transfer_scrap';
const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`];
const GUARDED = [
  'ga_ws_transfer_create', 'ga_ws_transfer_confirm_handover', 'ga_ws_transfer_confirm_receive', 'ga_ws_correct_asset_store',
  'ga_ws_asset_move_preview', 'ga_ws_scrap_candidates', 'ga_ws_scrap_save', 'ga_ws_scrap_action', 'ga_ws_transfer_cancel',
];
const ORIGINAL_MD5 = [
  '3777875f5686fba3ed4a6bec5188f5ba', '9f7d5794969be325f878d2c99c8cb844', '566a78ce52f5462381cdbf629932b4d8', '8d02a7c92e7e8a9400d748258228f7fb',
  '2fb777307134514ab5d61642b31a6185', '1a77fd84c4c9d42514ac182aba3d15ee', 'c9b96e563e92dce1ca2364382228cfec', 'c0895e163e52bf74f326f4b9d13efa1b',
  'ef5a8cbad15e6437d06654ba6818d572',
];

describe('104 總部與倉庫設備轉移報廢 SQL 檔', () => {
  it('五個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(100);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('不動被保護的函式與取號：收貨、配發、asset_code 取號、序號表', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) {
      const t = read(f);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_ws_po_(receive|dispatch)/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_next_equipment_asset_code/i);
      expect(t, f).not.toMatch(/CREATE OR REPLACE FUNCTION public\.ga_validate_equipment/i);
      expect(t, f).not.toMatch(/(ALTER|DROP|DELETE FROM|UPDATE|INSERT INTO)\s+(TABLE\s+)?public\.ga_asset_code_sequences/i);
      expect(t, f).not.toMatch(/ALTER TABLE public\.ga_equipment\b/i);
    }
  });
  it('正式區檔與 DEV 檔的本體一致（只差檔頭）', () => {
    const body = (t: string) => t.slice(t.indexOf('BEGIN;')).replace(/\s+/g, ' ');
    expect(body(read(`${PROD}.sql`))).toBe(body(read(`${DEV}.sql`)));
    expect(body(read(`${PROD}.rollback.sql`))).toBe(body(read(`${DEV}.rollback.sql`)));
  });
  it('不新增權限碼、不授權給任何角色', () => {
    for (const f of [`${DEV}.sql`, `${PROD}.sql`]) expect(read(f), f).not.toMatch(/INSERT INTO public\.(permissions|role_permissions)/i);
  });
  it('9 個既有函式都有 md5 守衛，且接受原版與 104 版', () => {
    const t = read(`${PROD}.sql`);
    for (const m of ORIGINAL_MD5) expect(t, m).toContain(m);
    for (const fn of GUARDED) expect(t, fn).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`));
    expect(t).toMatch(/md5\(replace\(prosrc, E'\\r', ''\)\)/);
    // 守衛區段每個函式都要有「不是原版也不是 104 版」的中止訊息（ga_ws_transfer_create 另有新舊簽章雙分支）
    expect((t.match(/不是原版也不是 104 版/g) || []).length).toBeGreaterThanOrEqual(8);
    expect(t).toContain('新簽章的本文不是 104 版');
  });
  it('還原檔守衛同一批 md5，並把 9 個函式換回原版', () => {
    const t = read(`${PROD}.rollback.sql`);
    for (const m of ORIGINAL_MD5) expect(t, m).toContain(m);
    for (const fn of GUARDED) expect(t, fn).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`));
    expect(t).toContain('還原中止：已有總部或倉庫的轉移單');
    expect(t).toContain('還原中止：已有總部或倉庫設備的報廢單');
    expect(t).toContain('HQ_EQUIPMENT_UNSUPPORTED');
  });
  it('審查補強：還原檔可重複執行（欄位不存在時略過檢查）', () => {
    for (const f of [`${DEV}.rollback.sql`, `${PROD}.rollback.sql`]) {
      const r = read(f);
      expect(r, f).toContain("information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_asset_transfers' AND column_name = 'from_kind'");
      expect(r, f).not.toMatch(/^ {2}IF EXISTS \(SELECT 1 FROM public\.ga_asset_transfers WHERE from_kind/m);
    }
  });
  it('審查補強：發起轉移單擋進行中的報廢單；取消轉移單的事件帶轉出轉入文字', () => {
    const s = read(`${PROD}.sql`);
    const create = s.match(/CREATE OR REPLACE FUNCTION public\.ga_ws_transfer_create\([\s\S]*?\n\$function\$;/)![0];
    expect(create).toContain("'code', 'OPEN_SCRAP'");
    expect(create).toContain("status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL')");
    const cancel = s.match(/CREATE OR REPLACE FUNCTION public\.ga_ws_transfer_cancel\([\s\S]*?\n\$function\$;/)![0];
    expect(cancel).toContain("actor_id, actor_name, from_place, to_place)");
    expect(cancel).toContain('t.from_place, t.to_place');
    expect(s).toContain('GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_cancel(uuid, text) TO authenticated;');
  });
  it('建立報廢單草稿的內部函式：簽章、只開給 service_role、回傳 created／skipped', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('CREATE OR REPLACE FUNCTION public.ga_scrap_create_draft(');
    expect(t).toContain('p_equipment_ids uuid[], p_reason text, p_actor uuid, p_source text DEFAULT \'MANUAL\', p_source_id uuid DEFAULT NULL');
    expect(t).toContain('REVOKE ALL ON FUNCTION public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;');
    expect(t).toContain('GRANT EXECUTE ON FUNCTION public.ga_scrap_create_draft(uuid[], text, uuid, text, uuid, text, uuid, uuid) TO service_role;');
    expect(t).toContain("jsonb_build_object('created', v_created, 'skipped', v_skipped)");
    expect(t).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.ga_scrap_create_draft[^;]*TO authenticated/);
  });
  it('手動建單（ga_ws_scrap_save）改呼叫同一個內部函式，不再自己 INSERT 報廢單', () => {
    const t = read(`${PROD}.sql`);
    const m = t.match(/CREATE OR REPLACE FUNCTION public\.ga_ws_scrap_save\([\s\S]*?\n\$function\$;/);
    expect(m).toBeTruthy();
    expect(m![0]).toContain('ga_scrap_create_draft(ARRAY[v_eq]');
    expect(m![0]).not.toContain('INSERT INTO ga_equipment_scrap_orders');
  });
  it('轉移完成依放置處限制設定欄位：門市清空其他欄位、總部放使用單位與保管人、倉庫放庫存位置', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('UPDATE ga_equipment SET store_id = t.to_store_id, use_department_id = NULL, inventory_location_id = NULL, custodian_employee_id = NULL');
    expect(t).toContain('UPDATE ga_equipment SET store_id = NULL, use_department_id = t.to_department_id, inventory_location_id = NULL, custodian_employee_id = t.to_custodian_id');
    expect(t).toContain('UPDATE ga_equipment SET store_id = NULL, use_department_id = NULL, inventory_location_id = t.to_location_id, custodian_employee_id = NULL');
  });
  it('總部與倉庫端由設備管理權限的總務確認；沒有 admin 放行、不看 roles.is_active', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('ELSIF NOT has_permission(v_uid, ga_ws_asset_manage_code(t.asset_type)) THEN');
    expect(t).not.toMatch(/is_active\s*=\s*true[\s\S]{0,80}code\s*=\s*'admin'/);
    expect(t).not.toMatch(/roles\.is_active/);
  });
  it('只有門市對門市才搬維修單；其餘完成事件用 PLACE_TRANSFER', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain("IF t.from_kind = 'STORE' AND t.to_kind = 'STORE' THEN\n    v_moved := ga_ws_asset_move_open_requests(");
    expect(t).toContain("CASE WHEN t.from_kind = 'STORE' AND t.to_kind = 'STORE' THEN 'STORE_TRANSFER' ELSE 'PLACE_TRANSFER' END");
  });
  it('移除 99 的擋板：兩個觸發器與函式；報廢單 store_id 放寬可空', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('DROP TRIGGER IF EXISTS trg_ga_asset_transfers_hq_unsupported ON public.ga_asset_transfers;');
    expect(t).toContain('DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_orders_hq_unsupported ON public.ga_equipment_scrap_orders;');
    expect(t).toContain('DROP FUNCTION IF EXISTS public.ga_hq_equipment_unsupported();');
    expect(t).toContain('ALTER TABLE public.ga_equipment_scrap_orders ALTER COLUMN store_id DROP NOT NULL;');
  });
  it('新簽章的 ga_ws_transfer_create 只開給登入者（匿名不可）', () => {
    const t = read(`${PROD}.sql`);
    expect(t).toContain('REVOKE ALL ON FUNCTION public.ga_ws_transfer_create(text, uuid, uuid, text, text, text, uuid, uuid, uuid) FROM PUBLIC, anon;');
    expect(t).toContain('GRANT EXECUTE ON FUNCTION public.ga_ws_transfer_create(text, uuid, uuid, text, text, text, uuid, uuid, uuid) TO authenticated;');
  });
  it('驗證檔只有 SELECT', () => {
    const t = read(`${PROD}.verify.sql`);
    expect(t).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|GRANT|REVOKE)\b\s/i);
    expect(t).toContain('ga_scrap_create_draft');
  });
  it('DEV 整合驗證 SQL 一定回滾（用例外帶出結果、不 COMMIT）', () => {
    const t = read('tests/integration/GAHQT.hq-transfer-scrap.sql');
    expect(t).toContain("RAISE EXCEPTION 'GAHQT_RESULT:%'");
    expect(t).not.toMatch(/^\s*COMMIT;/m);
  });
});
