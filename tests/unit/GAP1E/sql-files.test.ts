import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { LIFE_SUGGESTIONS } from '@/lib/workspace/general-affairs/due-board-rules';

// 總務第二批 E 組（補丁 123）SQL 檔靜態檢查：檔案成對、正式區檔與 DEV 檔本體一致、只讀不寫金額、日期只用 ga_po_today、舊合約函式不替換、
// 還原檔與主檔對稱、建議年限預設不套用且與規則檔一致、沒有 has_permission 以外的權限後門（正式區語意等價）、不連正式區。
const root = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r/g, '');
const DEV = 'supabase/workspace-dev/20261209100000_ga_p1e_due_board';
const CLEAN = 'supabase/workspace-dev/20261209100500_ga_p1e_dev_cleanup';
const PROD = 'docs/vue-workspace/parity-plan/m9-sql/123_ga_p1e_due_board';
const SCRIPT = 'scripts/apply-workspace-ga-p1e-due-board-dev.cjs';
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const dev = read(`${DEV}.sql`);
const rb = read(`${DEV}.rollback.sql`);
const prod = read(`${PROD}.sql`);
const verify = read(`${PROD}.verify.sql`);

function functionNames(sql: string): string[] {
  return [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map((m) => m[1]);
}
function body(sql: string, name: string): string {
  const re = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(([\\s\\S]*?)AS \\$function\\$([\\s\\S]*?)\\$function\\$`);
  const m = re.exec(sql);
  if (!m) throw new Error(`找不到函式 ${name}`);
  return m[2];
}

describe('GAP1E 補丁 123 SQL 檔', () => {
  it('檔案齊全、LF、無 NUL；套用腳本有環境守衛與 rollback 開關、含清理函式', () => {
    for (const f of [`${DEV}.sql`, `${DEV}.rollback.sql`, `${CLEAN}.sql`, `${CLEAN}.rollback.sql`, `${PROD}.sql`, `${PROD}.rollback.sql`, `${PROD}.verify.sql`]) {
      const raw = fs.readFileSync(path.join(root, f), 'utf8');
      expect(raw.length, f).toBeGreaterThan(50);
      expect(raw.includes('\0'), `${f} 含 NUL`).toBe(false);
    }
    const s = read(SCRIPT);
    expect(s).toContain('assertDevEnvironment');
    expect(s).toContain('startsWith("mjpd")');
    expect(s).toContain('--rollback');
    expect(s).toContain('20261209100000_ga_p1e_due_board');
    expect(s).toContain('20261209100500_ga_p1e_dev_cleanup');
  });

  it('正式區檔與 DEV 檔本體一致（只差檔頭）；還原檔本體一致', () => {
    const tail = (s: string) => s.slice(s.indexOf('BEGIN;'));
    expect(tail(prod)).toBe(tail(dev));
    const rbTail = (s: string) => s.slice(s.indexOf('BEGIN;'));
    expect(rbTail(read(`${PROD}.rollback.sql`))).toBe(rbTail(rb));
    expect(prod.startsWith('-- 正式區補丁 123')).toBe(true);
    expect(prod).toContain('只寫未套用');
  });

  it('交易包住、鎖逾時、前置檢查', () => {
    expect(dev).toContain('BEGIN;');
    expect(dev.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(dev).toContain("SET LOCAL lock_timeout = '10s'");
    expect(dev).toContain('前置檢查失敗');
  });

  it('日期只用 ga_po_today()，沒有 now()::date／current_date', () => {
    const c = code(dev);
    expect(c).not.toMatch(/now\(\)\s*::\s*date/i);
    expect(c).not.toMatch(/current_date/i);
    expect(c).toContain('public.ga_po_today()');
  });

  it('沒有替換任何既有函式：舊合約函式、首頁摘要、請款、採購函式都沒出現在 CREATE', () => {
    const names = functionNames(dev);
    for (const n of ['ga_vd_contract_due', 'ga_hm_counts', 'ga_ws_home_summary', 'ga_has_permission', 'has_permission', 'ga_pay_po_claimed', 'ga_ws_po_receive']) expect(names, n).not.toContain(n);
    expect(names).toContain('ga_vd_contract_due_within');
    expect(code(dev)).not.toMatch(/ga_m7m8_function_backups/); // 沒有替換，所以沒有備份
  });

  it('ga_vd_contract_due_within 的 30 天條件與舊 ga_vd_contract_due 逐字同義', () => {
    const within = body(dev, 'ga_vd_contract_due_within').replace(/\s+/g, ' ');
    const stem = "p_status = 'active' AND COALESCE(p_required, false) AND p_end IS NOT NULL AND p_end <= public.ga_po_today() +";
    expect(within).toContain(stem + ' COALESCE(p_days, 30)');
    // 舊函式本體（DEV 現況）在 supabase 舊遷移中的條件文字
    const all = fs.readdirSync(path.join(root, 'supabase/workspace-dev')).filter((f) => f.endsWith('.sql') && !f.includes('rollback'));
    const old = all.map((f) => read(`supabase/workspace-dev/${f}`)).find((t) => /FUNCTION public\.ga_vd_contract_due\(/.test(t));
    expect(old, '找得到舊函式定義').toBeTruthy();
    expect(old!.replace(/\s+/g, ' ')).toContain(stem + ' 30');
  });

  it('清冊與年限函式不讀任何金額欄位', () => {
    for (const n of ['ga_ws_due_roster', 'ga_due_items', 'ga_due_life_unset', 'ga_ws_due_life_for', 'ga_ws_due_equipment_ids', 'ga_ws_due_board']) {
      const b = body(dev, n);
      expect(b, n).not.toMatch(/purchase_amount|acquisition_amount/);
    }
  });

  it('權限一律走 has_permission／ga_vd_can_*（正式區語意等價：沒有自己查 roles／user_roles／is_active，也沒有 profiles.role 後門）', () => {
    for (const n of functionNames(dev)) {
      const b = body(dev, n);
      expect(b, n).not.toMatch(/user_roles|role_permissions|profiles\.role|roles r|FROM public\.roles/);
      expect(b, n).not.toMatch(/is_active\s*=\s*true/i);
    }
    expect(body(dev, 'ga_due_scope')).toContain('public.has_permission(v_uid');
    // 只增不改觸發器
    expect(dev).toContain('trg_ga_due_notes_append_only');
    expect(dev).toContain('trg_ga_due_events_append_only');
  });

  it('資料表只開資料庫函式：RLS 開啟、撤銷一般身分、只給 service_role；函式撤銷 anon', () => {
    for (const t of ['ga_due_reminder_states', 'ga_due_reminder_notes', 'ga_due_reminder_events', 'ga_due_life_default_log']) {
      expect(dev).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
    }
    expect(dev).toMatch(/REVOKE ALL ON TABLE[^;]*FROM PUBLIC, anon, authenticated/);
    expect(code(dev)).not.toMatch(/CREATE POLICY/);
    for (const n of functionNames(dev).filter((x) => x.startsWith('ga_ws_due_') || x === 'ga_due_items')) {
      expect(dev, n).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${n}\\([^)]*\\) FROM PUBLIC, anon`));
    }
  });

  it('處理狀態表：四種狀態、三種來源、唯一鍵、不需處理必有原因', () => {
    expect(dev).toContain("CHECK (status IN ('PENDING', 'IN_PROGRESS', 'DONE', 'NOT_NEEDED'))");
    expect(dev).toContain("CHECK (source IN ('VENDOR_CONTRACT', 'EQUIPMENT_WARRANTY', 'EQUIPMENT_LIFE'))");
    expect(dev).toContain('UNIQUE (source, ref_id, due_date)');
    expect(dev).toContain("CHECK (status <> 'NOT_NEEDED' OR (reason IS NOT NULL AND btrim(reason) <> ''))");
  });

  it('設備來源排除已退役、已報廢、已刪除；批次上限 200', () => {
    const b = body(dev, 'ga_due_items');
    expect(b).toContain("e.status NOT IN ('RETIRED', 'SCRAPPED')");
    expect(b).toContain('e.deleted_at IS NULL');
    expect(body(dev, 'ga_ws_due_set_status')).toContain('> 200');
    expect(dev).toContain("WHERE has_warranty AND warranty_end_date IS NOT NULL AND status NOT IN ('RETIRED', 'SCRAPPED') AND deleted_at IS NULL".replace('WHERE has_warranty', 'WHERE has_warranty'));
  });

  it('還原檔與主檔對稱：每個函式、資料表、索引、權限都有對應的還原', () => {
    for (const n of functionNames(dev).filter((x) => x !== 'ga_due_append_only' || true)) expect(rb, `還原檔沒有 DROP ${n}`).toMatch(new RegExp(`DROP FUNCTION IF EXISTS public\\.${n}\\(`));
    for (const t of ['ga_due_reminder_states', 'ga_due_reminder_notes', 'ga_due_reminder_events', 'ga_due_life_default_log']) expect(rb).toContain(`DROP TABLE IF EXISTS public.${t}`);
    for (const i of ['idx_ga_equipment_due_warranty', 'idx_ga_equipment_due_purchased']) { expect(dev).toContain(i); expect(rb).toContain(`DROP INDEX IF EXISTS public.${i}`); }
    expect(rb).toContain("'general_affairs.due_board.view', 'general_affairs.due_board.manage'");
    // 先還原品類預設年數，再刪紀錄表
    expect(rb.indexOf('ga_due_life_default_log')).toBeLessThan(rb.indexOf('DROP TABLE IF EXISTS public.ga_due_life_default_log'));
  });

  it('逾期清單排序：看板與首頁 top 都是到期日由早到晚（逾期最久的排前面）', () => {
    const board = body(dev, 'ga_ws_due_board');
    expect(board).toContain('SELECT * FROM sel ORDER BY due_date, title, ref_id OFFSET');
    const home = read('docs/vue-workspace/parity-plan/m9-sql/147_ga_p1_home_due_wo_po.sql');
    expect(home).toContain('ORDER BY i.due_date, i.ref_id LIMIT 5');
  });

  it('建議年限區塊已確認套用（v_apply = true，使用者 2026-12-14），且清單與規則檔的 02／05 建議一致', () => {
    expect(dev).toMatch(/v_apply boolean := true;/);
    expect(dev).toContain('WHERE c.default_useful_life_years IS NULL'); // 只填空值
    const values = [...dev.matchAll(/\('(\d{2})', '(\w{4})', (\d+)::numeric\)/g)].map((m) => ({ mgmt: m[1], code: m[2], years: Number(m[3]) }));
    expect(values.length).toBe(5);
    for (const v of values) expect(LIFE_SUGGESTIONS.find((s) => s.mgmt === v.mgmt && s.code === v.code)?.years).toBe(v.years);
    // 套用區塊不碰 01 電腦與電器與 07 設施（已有預設，需使用者另行決定）
    for (const v of values) expect(['02', '05']).toContain(v.mgmt);
  });

  it('權限補給規則：看給廠商／設備查看或管理，標只給管理；只增權限不動別的權限碼', () => {
    expect(dev).toContain("p.code IN ('general_affairs.vendor.view', 'general_affairs.vendor.manage', 'general_affairs.equipment.view', 'general_affairs.equipment.manage')");
    expect(dev).toContain("p.code IN ('general_affairs.vendor.manage', 'general_affairs.equipment.manage')");
    expect(dev).toContain("'general_affairs.due_board.view'");
    expect(dev).toContain("'general_affairs.due_board.manage'");
  });

  it('verify 檔：21 列檢查＋3 列資訊；只有 SELECT；清理函式只放 DEV', () => {
    const rows = verify.split('\n').filter((l) => /^(SELECT|UNION ALL SELECT) /.test(l));
    expect(rows.length).toBe(24);
    expect(rows.filter((l) => l.includes("'info：")).length).toBe(3);
    expect(code(verify)).not.toMatch(/^\s*(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE)\b/im);
    expect(prod).not.toContain('ga_dev_cleanup_gap1e');
    const clean = read(`${CLEAN}.sql`);
    expect(clean).toContain("'GAP1E-'");
    expect(clean).toContain('DISABLE TRIGGER trg_ga_due_notes_append_only');
  });

  it('保固日未填附表：兩支函式、看板回傳數量；權限授權重跑不覆蓋人工撤銷；批次標狀態對每筆取鎖並排序', () => {
    for (const n of ['ga_due_warranty_unset', 'ga_ws_due_warranty_unset']) {
      expect(functionNames(dev)).toContain(n);
      expect(rb).toContain(`DROP FUNCTION IF EXISTS public.${n}(`);
    }
    expect(body(dev, 'ga_due_warranty_unset')).toMatch(/has_warranty AND e\.warranty_end_date IS NULL/);
    expect(body(dev, 'ga_ws_due_board')).toContain('unset_warranty_count');
    expect(code(dev)).not.toMatch(/is_allowed = true;/);
    expect((code(dev).match(/ON CONFLICT \(role_id, permission_id\) DO NOTHING/g) || []).length).toBe(2);
    const st = body(dev, 'ga_ws_due_set_status');
    expect(st).toContain('pg_advisory_xact_lock');
    expect(st).toMatch(/ORDER BY value->>'source'/);
    expect(verify).toContain("'ga_ws_due_warranty_unset', 'ga_due_warranty_unset'");
  });

  it('不連正式區：新增檔案沒有正式區 ref、沒有 .env.m9-prod', () => {
    for (const t of [dev, prod, rb, read(SCRIPT), read(`${CLEAN}.sql`)]) {
      expect(t).not.toMatch(/odvk/);
      expect(t).not.toMatch(/\.env\.m9-prod/);
    }
  });
});
