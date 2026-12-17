import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizePendingExpected, validateTransportPending } from '../../../lib/workspace/monthly-tools';

// 名單未初始化月份的獎金填寫與預覽：純原始碼接線檢查（不連資料庫）。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const tools = read('vue-workspace/src/components/MonthlyTools.vue');

describe('填寫預覽（MonthlyTools）', () => {
  it('預覽按鈕不看名冊、不看已確認鎖定；只看五種補登權限', () => {
    expect(tools).toContain("previewAvailable = computed(()=>Object.keys(fields).some(k=>caps.value[k]))");
    const btn = tools.split('\n').find((l) => l.includes("open('preview')"))!;
    expect(btn).toContain('v-if="previewAvailable"');
    expect(btn).not.toContain('locked');
    expect(btn).not.toContain('rows.length');
  });
  it('預覽只讀既有 allowance 端點，不新增 API', () => {
    expect(tools).toMatch(/kinds\.map\(k=>read\('allowance',\{kind:k\}\)\)/);
  });
  it('誤餐費金額照匯出規則：藥師 200、非藥師 100', () => {
    expect(tools).toContain("x.employee_type==='藥師'?200:100");
    expect(read('app/api/export-single-item-bonus-pdf/route.ts')).toContain("item.employee_type === '藥師' ? 200 : 100");
  });
  it('未初始化月份：單品、育才、春節、誤餐費、統計不依賴名冊；交通費改存暫存表', () => {
    const t = read('lib/workspace/monthly-tools.ts');
    for (const table of ['support_staff_bonus', 'talent_cultivation_bonus', 'spring_festival_bonus', 'meal_allowance_records']) expect(t).toContain(`table: '${table}'`);
    expect(t).toContain("transport: { table: 'monthly_staff_status'");
    expect(tools).toContain('transport-pending-mode');
    expect(tools).toContain('transport-unmapped');
  });
});

describe('暫存交通費（補丁 164）', () => {
  const ok = { employee_code: 'fk0001', monthly_transport_expense: 120, transport_expense_notes: ' 往返 ' };
  it('驗證：員編轉大寫、原因去空白、姓名留空由路由補主檔', () => {
    expect(validateTransportPending([ok])).toEqual([{ employee_code: 'FK0001', employee_name: '', monthly_transport_expense: 120, transport_expense_notes: '往返' }]);
  });
  it('驗證：金額須為整數且 0～10,000,000；大於 0 要原因；員編不可重複；不可空員編', () => {
    expect(() => validateTransportPending([{ ...ok, monthly_transport_expense: 1.5 }])).toThrow(/整數/);
    expect(() => validateTransportPending([{ ...ok, monthly_transport_expense: -1 }])).toThrow();
    expect(() => validateTransportPending([{ ...ok, monthly_transport_expense: 10000001 }])).toThrow();
    expect(() => validateTransportPending([{ ...ok, transport_expense_notes: '' }])).toThrow(/原因/);
    expect(validateTransportPending([{ ...ok, monthly_transport_expense: 0, transport_expense_notes: '' }])).toHaveLength(1);
    expect(() => validateTransportPending([ok, { ...ok, employee_code: 'FK0001' }])).toThrow(/重複/);
    expect(() => validateTransportPending([{ ...ok, employee_code: ' ' }])).toThrow(/選擇人員/);
    expect(() => validateTransportPending('x' as any)).toThrow();
  });
  it('版本比對形狀：只留員編、金額、原因，員編轉大寫', () => {
    expect(normalizePendingExpected([{ employee_code: 'fk0001', employee_name: 'x', monthly_transport_expense: '120', transport_expense_notes: null, id: 1 }])).toEqual([{ employee_code: 'FK0001', monthly_transport_expense: 120, transport_expense_notes: '' }]);
  });
  it('路由接線：GET 附 pending／rosterExists；POST transportPending 驗證主檔本店人員並呼叫儲存函式；權限同交通費', () => {
    const route = read('app/api/workspace/monthly/tools/route.ts');
    expect(route).toContain("rosterExists: records.length > 0, pending");
    expect(route).toContain("b.op === 'transportPending'");
    expect(route).toContain("permit(ctx, monthlyTools.transport.permission)");
    expect(route).toContain(".eq('store_id',store).neq('staff_type','hq').in('employee_code',codes)");
    expect(route).toContain("workspace_save_monthly_transport_pending");
  });
  it('補丁 164 與 DEV 遷移本文逐字相同；不改初始化函式；有 verify／rollback／precheck', () => {
    const strip = (t: string) => t.split('\n').filter((l) => !l.startsWith('--')).join('\n');
    const prod = read('docs/vue-workspace/parity-plan/m9-sql/164_monthly_transport_pending.sql');
    const dev = read('supabase/workspace-dev/20261217120000_monthly_transport_pending.sql');
    expect(strip(prod)).toBe(strip(dev));
    expect(prod).not.toMatch(/CREATE OR REPLACE FUNCTION public\.workspace_roster_init_month/i);
    expect(prod).toContain('BEFORE INSERT ON public.monthly_staff_status');
    expect(prod).toContain('AFTER INSERT ON public.monthly_staff_status');
    for (const ext of ['rollback', 'verify', 'precheck.readonly']) expect(fs.existsSync(path.join(ROOT, `docs/vue-workspace/parity-plan/m9-sql/164_monthly_transport_pending.${ext}.sql`))).toBe(true);
  });
  it('164 修訂：暫存是最新值；INSERT 帶入（含已併入）、INSERT／UPDATE 同步寫回；舊 mark 觸發器移除', () => {
    const prod = read('docs/vue-workspace/parity-plan/m9-sql/164_monthly_transport_pending.sql');
    expect(prod).toContain('AFTER UPDATE OF monthly_transport_expense, transport_expense_notes ON public.monthly_staff_status');
    expect(prod).toContain('AFTER INSERT ON public.monthly_staff_status');
    expect(prod).toContain('DROP TRIGGER IF EXISTS workspace_pending_transport_mark');
    const applyFn = prod.slice(prod.indexOf('FUNCTION public.workspace_pending_transport_apply()'), prod.indexOf('FUNCTION public.workspace_pending_transport_sync()'));
    expect(applyFn, '帶入不再限定未併入，重建時才補得回來').not.toContain('merged_at is null');
    const rb = read('docs/vue-workspace/parity-plan/m9-sql/164_monthly_transport_pending.rollback.sql');
    for (const n of ['workspace_pending_transport_sync_ins', 'workspace_pending_transport_sync_upd', 'workspace_pending_transport_sync()']) expect(rb).toContain(n);
  });
  it('挑人只列本店：前端交通費帶 scope=store；API 加 store_id 篩選；本店檢查保留', () => {
    expect(tools).toContain("mode.value==='transport'?{q:query.value,scope:'store'}");
    const route = read('app/api/workspace/monthly/tools/route.ts');
    expect(route).toContain("p.get('scope') === 'store'");
    expect(route).toContain("recordsQuery.eq('store_id', store)");
    expect(route).toContain("不在本店人員名單，無法登記交通費");
  });
});
