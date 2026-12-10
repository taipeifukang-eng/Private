import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// 第一期 B 組（DEV 20261208110000＝正式區補丁 120）的 SQL 檔靜態檢查：檔案成對、md5 守衛與函式本文一致、關鍵行為字串、套用腳本環境守衛、README 與核對檔有登記。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const md5 = (s: string) => crypto.createHash('md5').update(s.replace(/\r/g, '')).digest('hex');
const DEV = 'supabase/workspace-dev/20261208110000_ga_p1b_dpos_price_light';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/120_ga_p1b_dpos_price_light';
const SCRIPT = 'scripts/apply-workspace-ga-p1b-dpos-price-light-dev.cjs';
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const WRITE = /^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|CALL|DO)\b/im;

function functionBodies(sql: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /CREATE OR REPLACE FUNCTION public\.(\w+)\(((?:(?!\$f\$)[\s\S])*?)AS \$function\$([\s\S]*?)\$function\$/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) out[m[1]] = md5(m[3]);
  return out;
}
const REPLACED = ['ga_ws_po_list', 'ga_ws_po_price_history', 'ga_ws_po_settings_get', 'ga_po_data', 'ga_ws_update_part_guarded', 'ga_ws_property_opening_import'];
const PREV_MD5: Record<string, string> = {
  ga_ws_po_list: '7bb08ddbb6f4a50d43d7537bceeb36a4', ga_ws_po_price_history: '03cfa7591eccc6b2be0f950757ecc87f', ga_ws_po_settings_get: '4d5e02a33778e964f969ab79282ee63f',
  ga_po_data: '6e9fb2b032cd3ba78ba0a15c4766d7e2', ga_ws_update_part_guarded: '1a5e1a314b9aa0a742d919a25d155fbd', ga_ws_property_opening_import: 'b7260399c35c43530ef6f19c9c25e8f2',
};

describe('GAP1B 檔案', () => {
  const FILES = [`${DEV}.sql`, `${DEV}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`, SCRIPT];
  it('六個檔案都存在、LF、無 NUL', () => {
    for (const f of FILES) {
      const t = read(f);
      expect(t.length, f).toBeGreaterThan(200);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
      expect(t.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
  });
  it('正式區補丁與 DEV 遷移的程式碼（拿掉註解）完全相同；還原檔同', () => {
    expect(code(read(`${PROD}.sql`))).toBe(code(read(`${DEV}.sql`)));
    expect(code(read(`${PROD}.rollback.sql`))).toBe(code(read(`${DEV}.rollback.sql`)));
  });
  it('套用腳本：只認 DEV 環境（env-guard、ref 開頭 mjpd、CLI 連結專案核對）、有 --rollback 開關、沒有任何正式區連線檔', () => {
    const s = read(SCRIPT);
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('mjpd');
    expect(s).toContain('--rollback');
    expect(s).toContain('20261208110000_ga_p1b_dpos_price_light');
    const live = s.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    expect(live).not.toMatch(/m9-prod|\.env\.local|\.env\.production|prod/i);
  });
  it('兩個 SQL 都包在交易裡、有逾時保護', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`]) {
      const t = read(f);
      expect(t).toMatch(/^BEGIN;/m);
      expect(t).toMatch(/^COMMIT;/m);
      expect(t).toContain("SET LOCAL lock_timeout");
    }
  });
});

describe('GAP1B md5 守衛', () => {
  const sql = read(`${DEV}.sql`);
  const bodies = functionBodies(sql);
  it('6 個被替換函式：守衛接受「前一版」與「本版」，本版 md5 與檔內函式本文一致', () => {
    for (const fn of REPLACED.filter((x) => x !== 'ga_ws_property_opening_import')) {
      expect(bodies[fn], `${fn} 本文`).toBeTruthy();
      const guard = sql.match(new RegExp(`IF v IS NULL OR v NOT IN \\('([0-9a-f]{32})', '([0-9a-f]{32})'\\) THEN RAISE EXCEPTION '${fn} 不是預期版本`));
      expect(guard, `${fn} 守衛`).toBeTruthy();
      expect(guard![1], `${fn} 前一版`).toBe(PREV_MD5[fn]);
      expect(guard![2], `${fn} 本版`).toBe(bodies[fn]);
    }
  });
  it('ga_ws_property_opening_import：守衛接受 115 版、115 版套 128 後、120 舊版、本版（含 128 貼標規則）；本版 md5 與檔內本文一致', () => {
    const body = bodies.ga_ws_property_opening_import;
    expect(body).toBe('f5b8bb8e75acad5c8b0541fc10841621');
    expect(sql).toContain("IF v IS NULL OR v NOT IN ('b7260399c35c43530ef6f19c9c25e8f2', 'd135c2bfa5465be0ec80e284978407b4', '26a843e6541d2daa75b039080666e75d', 'f5b8bb8e75acad5c8b0541fc10841621') THEN RAISE EXCEPTION 'ga_ws_property_opening_import 不是預期版本");
    expect(sql).toContain("WHEN o.holder = 'WAREHOUSE' OR o.store_id IS NOT NULL THEN 'NEEDS_EQUIPMENT_PHOTO' ELSE 'COMPLETED' END");
    expect(sql).not.toContain("OR o.store_id IS NULL THEN 'COMPLETED'");
  });
  it('備份先於替換：6 個函式都備份到 ga_m7m8_function_backups（鍵 ga_p1b:）且只備份前一版', () => {
    const idxBackup = sql.indexOf("INSERT INTO public.ga_m7m8_function_backups");
    const idxFirstReplace = sql.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_update_part_guarded');
    expect(idxBackup).toBeGreaterThan(0);
    expect(idxBackup).toBeLessThan(idxFirstReplace);
    expect((sql.match(/'ga_p1b:/g) || []).length).toBe(6);
    for (const fn of REPLACED) expect(sql).toContain(`'ga_p1b:${fn}(`);
  });
  it('套用前核對檔（99-106_precheck 檔尾 120 區塊）的預期 md5 就是「前一版」', () => {
    const pre = read('docs/vue-workspace/parity-plan/m9-sql/99-106_precheck.readonly.sql');
    const block = pre.slice(pre.indexOf('==== 120'));
    expect(block.length).toBeGreaterThan(500);
    for (const fn of REPLACED) expect(block).toContain(PREV_MD5[fn]);
    expect(code(block)).not.toMatch(WRITE);
  });
});

describe('GAP1B 關鍵行為', () => {
  const sql = read(`${DEV}.sql`);
  it('DPOS 欄位：選填、不唯一（沒有 UNIQUE）、1～60 字、去空白；索引非唯一', () => {
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS dpos_code text');
    expect(sql).toContain('char_length(dpos_code) BETWEEN 1 AND 60');
    expect(sql).toContain('dpos_code = btrim(dpos_code)');
    expect(sql).not.toMatch(/UNIQUE[^;]*dpos_code/i);
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_ga_parts_dpos_code');
  });
  it('重複提示函式：不分大小寫、排除自己與已刪除，只讀不寫', () => {
    const m = sql.match(/FUNCTION public\.ga_ws_part_dpos_dup[\s\S]*?\$f\$;/)![0];
    expect(m).toContain('upper(p.dpos_code) = upper(v_d)');
    expect(m).toContain('p.id <> p_exclude_part');
    expect(m).toContain('p.deleted_at IS NULL');
    expect(m).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });
  it('歷史價：預設 3 筆、回傳含稅別與稅率與未稅／含稅單價；歷史價仍只算已下訂以上', () => {
    const m = sql.match(/FUNCTION public\.ga_ws_po_price_history[\s\S]*?\$function\$;/)![0];
    expect(m).toContain("ga_wf_num('po_price_history_limit', 3)");
    expect(m).not.toContain("'po_price_history_limit', 5");
    for (const k of ["'price_mode'", "'tax_rate'", "'unit_price_untaxed'", "'unit_price_gross'"]) expect(m).toContain(k);
    expect(m).toContain("o.status IN ('ORDERED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED')");
  });
  it('設定值只動「沒被改過的 5」', () => {
    const upd = sql.match(/UPDATE public\.ga_workflow_settings SET value_num = 3[\s\S]*?;/)![0];
    expect(upd).toContain('value_num = 5');
    expect(upd).toContain('updated_by IS NULL');
    expect(upd).toContain('ga_workflow_setting_events');
  });
  it('請款燈號：一次彙總（列表用 ga_pay_po_light_map，不逐列呼叫 ga_pay_po_claimed）；權限者才給；篩選不變', () => {
    const list = sql.match(/FUNCTION public\.ga_ws_po_list[\s\S]*?\$function\$;/)![0];
    expect(list).toContain('ga_pay_po_light_map(');
    expect(list).not.toContain('ga_pay_po_claimed');
    expect(list).toContain('CASE WHEN v_pay THEN jsonb_build_object(\'pay_light\'');
    expect(list).toContain("'has_returned_request'");
    expect(list).toContain('ga_pay_unclaimed_po_ids(v_tol)'); // 待請款篩選條件沒動
    expect(list).toContain('ga_pay_po_prepay_balance(o.id) > 0'); // 已預付篩選沒動
    const light = sql.match(/FUNCTION public\.ga_pay_po_light_map[\s\S]*?\$f\$;/)![0];
    expect(light).toContain("q.status <> 'VOID'"); // 有效請款累計：狀態不是 VOID（與 ga_pay_po_claimed 同一條件）
    expect(light).toContain("g.kind = 'OFFSET'");
    expect(light).toContain('ga_ib1_receipt_calc'); // 驗入含稅額同一個來源
    expect(light).toContain("'NONE_RECEIVED'");
    expect(light).toContain("'UNCLAIMED'");
    expect(light).toContain("'PARTIAL'");
    expect(light).toContain("'CLAIMED'");
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.ga_pay_po_light_map(uuid[], numeric) FROM PUBLIC, anon, authenticated');
  });
  it('不修改 ga_pay_po_claimed／ga_pay_po_received（唯一的有效請款累計定義）與請款相關函式', () => {
    const replaced = Object.keys(functionBodies(sql));
    for (const fn of ['ga_pay_po_claimed', 'ga_pay_po_received', 'ga_ws_pay_request_action', 'ga_ws_pay_request_create', 'ga_pay_ub_sync', 'ga_ws_home_summary']) expect(replaced).not.toContain(fn);
  });
  it('期初建檔匯入：以 dpos_code 讀欄、60 字檢查、新品號寫入、補空不覆蓋、不同值警告', () => {
    const m = sql.match(/FUNCTION public\.ga_ws_property_opening_import[\s\S]*?\$function\$;/)![0];
    expect(m).toContain("t.r->>'dpos_code'");
    expect(m).toContain('DPOS 貨號最多 60 個字');
    expect(m).toContain('part_code_assigned_at, dpos_code)');
    expect(m).toContain('p.dpos_code IS NULL'); // 只補空的
    expect(m).toContain('維持原值');
    expect(m).toContain("'warnings', v_warns");
    expect(m).toContain("'dpos_warning', o.dpos_warn");
  });
  it('品號 API 白名單含 dpos_code；採購明細輸出帶品號與貨號', () => {
    expect(sql).toContain("'label_position_note','dpos_code'];");
    expect(sql).toContain("'part_code', p.part_code, 'dpos_code', p.dpos_code");
  });
});

describe('GAP1B rollback 與 verify', () => {
  const rb = read(`${DEV}.rollback.sql`);
  const vf = read(`${PROD}.verify.sql`);
  it('rollback 與遷移成對：換回備份、刪新函式與索引、設定只動沒被改過的 3、dpos_code 有資料不刪', () => {
    expect(rb).toContain("name LIKE 'ga_p1b:%'");
    for (const f of ['ga_ws_po_pay_light(uuid)', 'ga_pay_po_light_map(uuid[], numeric)', 'ga_ws_part_dpos_dup(text, uuid)']) expect(rb).toContain(`DROP FUNCTION IF EXISTS public.${f}`);
    expect(rb).toContain('DROP INDEX IF EXISTS public.idx_ga_parts_dpos_code');
    expect(rb).toContain('value_num = 3 AND updated_by IS NULL');
    expect(rb).toContain('IF EXISTS (SELECT 1 FROM public.ga_parts WHERE dpos_code IS NOT NULL)');
    expect(rb).toContain("找不到 ga_p1b 的函式備份");
  });
  it('verify 只有 SELECT、24 列、每列 item/ok', () => {
    expect(code(vf)).not.toMatch(WRITE);
    expect((vf.match(/\bUNION ALL\b/g) || []).length + 1).toBe(24);
    expect(vf).toContain('AS item');
    expect(vf).toContain('AS ok');
    expect(vf).toContain('共 24 列');
  });
  it('verify 的「本版」md5 與遷移檔內函式本文一致', () => {
    const bodies = functionBodies(read(`${DEV}.sql`));
    for (const fn of REPLACED) expect(vf).toContain(bodies[fn]);
  });
  it('verify 有兩條資料一致性檢查：燈號累計＝ga_pay_po_claimed、燈號與待請款篩選一致', () => {
    expect(vf).toContain('public.ga_pay_po_claimed(o.id)');
    expect(vf).toContain('ga_pay_unclaimed_po_ids');
  });
});

describe('GAP1B 登記', () => {
  it('README 有 120 的段落（編號、DEV 遷移名、apply 指令、verify 列數）', () => {
    const t = read('docs/vue-workspace/parity-plan/m9-sql/README.md');
    expect(t).toContain('120 `ga_p1b_dpos_price_light`');
    expect(t).toContain('20261208110000_ga_p1b_dpos_price_light.sql');
    expect(t).toContain('apply-workspace-ga-p1b-dpos-price-light-dev.cjs');
    expect(t).toContain('共 24 列');
  });
});

describe('GAP1B 整合驗證檔', () => {
  it('DPOS 匯入驗證 SQL 與執行腳本存在；整筆回滾（結果藏在例外訊息）、腳本只連 DEV', () => {
    const sql = read('tests/integration/GAP1B.dpos-import.sql');
    expect(sql).toContain("RAISE EXCEPTION 'GAP1B_RESULT:%'");
    expect(sql).not.toMatch(/^\s*COMMIT\s*;/im);
    const s = read('scripts/check-ga-p1b-dpos-import-dev.cjs');
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('mjpd');
    expect(s).toContain('tests/integration/GAP1B.dpos-import.sql');
    expect(s).not.toContain('GAIM');
  });
});
