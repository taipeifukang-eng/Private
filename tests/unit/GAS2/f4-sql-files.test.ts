import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// ga-s2 F4 設備報廢單 SQL 檔靜態檢查：正式區草稿（04、05）與 DEV 實測檔內容相同（只差註解）；表與 RLS；守門；rollback；verify 只讀；不改既有函式；不授權給任何角色；LF 且無 NUL。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEV_DIR = path.join(ROOT, 'supabase', 'workspace-dev');
const PROD_DIR = path.join(ROOT, 'docs', 'vue-workspace', 'parity-plan', 'ga-s2-journey-sql');
const PAIRS = [
  { dev: '20261128130000_ga_s2_scrap_orders', prod: '04-ga-s2-scrap-orders' },
  { dev: '20261128140000_ga_s2_scrap_guard', prod: '05-ga-s2-scrap-guard' },
];
const raw = (f: string) => fs.readFileSync(f, 'utf8');
const read = (f: string) => raw(f).replace(/\r\n/g, '\n');
const code = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
const WRITE = /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|GRANT|REVOKE|TRUNCATE|COPY|DO|CALL|EXECUTE)\b/i;

describe('ga-s2 F4 SQL 檔', () => {
  it('正式區 .sql 與 .rollback.sql 和 DEV 檔內容相同（只差註解）', () => {
    for (const p of PAIRS) {
      expect(code(read(path.join(PROD_DIR, `${p.prod}.sql`))), p.prod).toBe(code(read(path.join(DEV_DIR, `${p.dev}.sql`))));
      expect(code(read(path.join(PROD_DIR, `${p.prod}.rollback.sql`))), `${p.prod} rollback`).toBe(code(read(path.join(DEV_DIR, `${p.dev}.rollback.sql`))));
    }
  });
  it('檔案齊全；README 有 F4 段落（先決條件、套用順序、撤回、風險）；不動 supabase/migrations', () => {
    for (const p of PAIRS) for (const f of [path.join(DEV_DIR, `${p.dev}.sql`), path.join(DEV_DIR, `${p.dev}.rollback.sql`), path.join(PROD_DIR, `${p.prod}.sql`), path.join(PROD_DIR, `${p.prod}.rollback.sql`), path.join(PROD_DIR, `${p.prod}.verify.sql`)]) expect(fs.existsSync(f), f).toBe(true);
    const readme = read(path.join(PROD_DIR, 'README.md'));
    const sec = readme.slice(readme.indexOf('## 04、05 設備報廢單'));
    expect(sec.length).toBeGreaterThan(800);
    for (const h of ['### 先決條件', '### 套用順序', '### 撤回', '### 風險']) expect(sec).toContain(h);
    expect(sec).toContain('權限勾選頁');
    expect(sec).toContain('管理員同樣被擋');
    expect(fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).some((f) => /scrap/i.test(f))).toBe(false);
  });
  it('套用順序：04 在 05 前面（DEV 時間戳也一樣晚於更早的檔；之後新增的檔不納入比較）', () => {
    expect(PAIRS[0].dev < PAIRS[1].dev).toBe(true);
    const latestBefore = fs.readdirSync(DEV_DIR).filter((f) => /^\d{14}_/.test(f) && !f.includes('ga_s2_scrap') && f.slice(0, 14) < PAIRS[1].dev.slice(0, 14)).sort().pop()!;
    expect(PAIRS[0].dev.slice(0, 14) > latestBefore.slice(0, 14) || latestBefore.includes('ga_s2')).toBe(true);
  });
  it('04：三張表 RLS 開、登入者只有 SELECT、同一台只有一張進行中、事件不可改刪、單號序號', () => {
    const sql = code(read(path.join(DEV_DIR, `${PAIRS[0].dev}.sql`)));
    for (const t of ['ga_equipment_scrap_orders', 'ga_equipment_scrap_photos', 'ga_equipment_scrap_events']) {
      expect(sql).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`GRANT SELECT ON`);
    }
    expect(sql).toMatch(/REVOKE ALL ON public\.ga_equipment_scrap_orders[^;]*FROM PUBLIC, anon, authenticated/);
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL) ON public\.ga_equipment_scrap/);
    expect(sql).toContain("WHERE status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL')");
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_scrap_open_equipment');
    expect(sql).toContain('trg_ga_scrap_events_immutable BEFORE UPDATE OR DELETE');
    expect(sql).toContain("'ES' || to_char(");
    for (const s of ['DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL', 'CLOSED', 'CANCELED']) expect(sql).toContain(`'${s}'`);
    for (const m of ['DISCARD', 'RECYCLE', 'SELL', 'DONATE', 'RETURN_VENDOR']) expect(sql).toContain(`'${m}'`);
  });
  it('04：權限碼只新增、不授權給任何角色（沒有 INSERT INTO role_permissions）', () => {
    const sql = code(read(path.join(DEV_DIR, `${PAIRS[0].dev}.sql`)));
    expect(sql).toContain("'general_affairs.equipment_scrap.approve'");
    expect(sql).toContain('ON CONFLICT (code) DO NOTHING');
    expect(sql).not.toMatch(/INSERT INTO\s+(public\.)?role_permissions/i);
    expect(sql).not.toMatch(/user_roles/i);
  });
  it('04：函式只開放給登入者；確認／駁回用報廢確認權限並擋提出人與最後送出的人，沒有管理員繞過；沒有改任何既有函式', () => {
    const sql = read(path.join(DEV_DIR, `${PAIRS[0].dev}.sql`));
    const created = Array.from(sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)/g)).map((m) => m[1]).sort();
    expect(created).toEqual(['ga_scrap_equipment_problem', 'ga_scrap_event', 'ga_scrap_events_immutable', 'ga_scrap_touch', 'ga_ws_scrap_action', 'ga_ws_scrap_add_photos', 'ga_ws_scrap_candidates', 'ga_ws_scrap_remove_photo', 'ga_ws_scrap_save'].sort());
    for (const f of ['ga_ws_scrap_candidates', 'ga_ws_scrap_save', 'ga_ws_scrap_add_photos', 'ga_ws_scrap_remove_photo', 'ga_ws_scrap_action']) {
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon;`));
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO authenticated;`));
    }
    const action = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.ga_ws_scrap_action'));
    expect(action).toContain("has_permission(v_uid, 'general_affairs.equipment_scrap.approve')");
    expect(action).toContain('o.created_by = v_uid OR o.submitted_by = v_uid');
    expect(action).toContain('SELF_APPROVAL');
    expect(action).not.toMatch(/is_admin|profiles\.role|role = 'admin'/i);
    expect(action).toContain("set_config('app.ga_scrap_confirm', 'on', true)");
    expect(action).toContain("set_config('app.ga_scrap_confirm', '', true)");
    expect(action).toContain('請至少上傳 1 張處理照片');
    expect(action).toContain('駁回必須填寫原因');
    // 不改任何既有函式：只出現新函式名稱，且沒有覆蓋既有的 ga_ws_* 資產／轉移／匯入函式
    for (const old of ['ga_ws_restore_asset', 'ga_ws_import_assets', 'ga_ws_delete_asset', 'ga_ws_transfer_create', 'ga_ws_save_template', 'ga_ws_home_badges']) expect(sql, old).not.toContain(`FUNCTION public.${old}`);
  });
  it('05：守門觸發器五個；放行沒有登入身分的呼叫；旗標加待確認報廢單雙重鑰匙；04 先決檢查', () => {
    const sql = code(read(path.join(DEV_DIR, `${PAIRS[1].dev}.sql`)));
    for (const t of ['trg_ga_equipment_scrap_guard', 'trg_ga_asset_transfers_scrap_block', 'trg_ga_equipment_scrap_block_restore', 'trg_ga_equipment_scrap_block_delete', 'trg_ga_equipment_scrap_block_store_change']) expect(sql).toContain(`CREATE TRIGGER ${t}`);
    expect(sql).toContain('auth.uid() IS NOT NULL');
    expect(sql).toContain("current_setting('app.ga_scrap_confirm', true)");
    expect(sql).toContain("o.status = 'PENDING_APPROVAL'");
    expect(sql).toContain('SCRAP_ORDER_REQUIRED');
    expect(sql).toContain("to_regclass('public.ga_equipment_scrap_orders') IS NULL");
    expect(sql).not.toMatch(/is_admin|role = 'admin'/i);
  });
  it('rollback：04 有資料時中止並要求先撤回守門；05 把觸發器與函式都移除；權限碼只在沒有角色勾選時才刪', () => {
    const r4 = read(path.join(DEV_DIR, `${PAIRS[0].dev}.rollback.sql`));
    expect(r4).toContain('已有資料，rollback 中止');
    expect(r4).toContain('請先執行 20261128140000_ga_s2_scrap_guard.rollback.sql');
    expect(r4).toMatch(/DELETE FROM public\.permissions WHERE code = 'general_affairs\.equipment_scrap\.approve'\s+AND NOT EXISTS/);
    const r5 = read(path.join(DEV_DIR, `${PAIRS[1].dev}.rollback.sql`));
    for (const t of ['trg_ga_equipment_scrap_guard', 'trg_ga_asset_transfers_scrap_block', 'trg_ga_equipment_scrap_block_restore', 'trg_ga_equipment_scrap_block_delete', 'trg_ga_equipment_scrap_block_store_change']) expect(r5).toContain(`DROP TRIGGER IF EXISTS ${t}`);
  });
  it('verify 與 00 預覽只有 SELECT；00 含 04、05 的先決與現況列', () => {
    for (const f of ['04-ga-s2-scrap-orders.verify.sql', '05-ga-s2-scrap-guard.verify.sql', '00-preview-before-apply.sql']) {
      const sql = code(read(path.join(PROD_DIR, f)));
      expect(sql, f).toMatch(/^SELECT/);
      expect(sql.replace(/'[^']*'/g, "''"), f).not.toMatch(WRITE);
    }
    const pre = read(path.join(PROD_DIR, '00-preview-before-apply.sql'));
    expect(pre).toContain('04 設備報廢單');
    expect(pre).toContain('05 報廢守門');
    expect(pre).toContain('trg_ga_equipment_qr_auto_revoke');
  });
  it('DEV 專用角色檔不進正式區；所有檔案 LF 且無 NUL', () => {
    expect(fs.readdirSync(PROD_DIR).some((f) => /dev_roles|dev-roles/.test(f))).toBe(false);
    const files = [
      ...PAIRS.flatMap((p) => [path.join(DEV_DIR, `${p.dev}.sql`), path.join(DEV_DIR, `${p.dev}.rollback.sql`), path.join(PROD_DIR, `${p.prod}.sql`), path.join(PROD_DIR, `${p.prod}.rollback.sql`), path.join(PROD_DIR, `${p.prod}.verify.sql`)]),
      path.join(PROD_DIR, 'README.md'), path.join(PROD_DIR, '00-preview-before-apply.sql'),
    ];
    for (const f of files) {
      const t = raw(f);
      expect(t.includes('\u0000'), `${f} 含 NUL`).toBe(false);
      expect(t.includes('\r'), `${f} 含 CR`).toBe(false);
    }
  });
});
