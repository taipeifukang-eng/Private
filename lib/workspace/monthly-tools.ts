import { checked, type Context, WorkspaceError } from './server';

export const monthlyTools = {
  support: { table: 'support_staff_bonus', permission: 'monthly.allowance.edit_support_bonus', fields: ['bonus_amount'] },
  transport: { table: 'monthly_staff_status', permission: 'monthly.allowance.edit_support_bonus', fields: ['monthly_transport_expense', 'transport_expense_notes'] },
  talent: { table: 'talent_cultivation_bonus', permission: 'monthly.allowance.edit_support_bonus', fields: ['cultivation_bonus', 'cultivation_target'] },
  spring: { table: 'spring_festival_bonus', permission: 'monthly.allowance.edit_support_bonus', fields: ['attendance_date', 'category', 'bonus_amount'] },
  meal: { table: 'meal_allowance_records', permission: 'monthly.allowance.edit_support_bonus', fields: ['record_date', 'work_hours', 'meal_period', 'employee_type'] },
} as const;
export type MonthlyTool = keyof typeof monthlyTools;
export function toolFor(kind: string) {
  if (!Object.hasOwn(monthlyTools, kind)) throw new WorkspaceError(400, '不支援的獎金項目');
  return monthlyTools[kind as MonthlyTool];
}
export function permit(ctx: Context, code: string) {
  if (!ctx.has(code)) throw new WorkspaceError(403, '沒有此項操作權限');
}
export async function editableMonth(ctx: Context, store: string, month: string) {
  const summary = checked(await ctx.admin.from('monthly_store_summary').select('store_status').eq('store_id', store).eq('year_month', month).maybeSingle());
  // 2026-12-01 照舊版：已送審到確認前仍可補登；只有已確認才鎖。
  const locked = checked(await ctx.admin.from('monthly_staff_status').select('id').eq('store_id', store).eq('year_month', month).eq('status', 'confirmed').limit(1));
  if (summary?.store_status === 'confirmed' || locked?.length)
    throw new WorkspaceError(409, '此月份已確認，請先取消確認再修改');
}
/** 前一個月（YYYY-MM）。 */
export function previousMonth(month: string) {
  const year = Number(month.slice(0, 4)), m = Number(month.slice(5));
  return m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, '0')}`;
}
type RosterRow = { employee_code?: string | null; employee_name?: string | null; position?: string | null; is_pharmacist?: boolean | null };
/** 獎金／津貼視窗預先帶出的人員：去掉沒有員編或姓名的列、員編轉大寫去重，依員編排序。 */
export function prefillPeople(rows: RosterRow[]) {
  const by = new Map<string, { employee_code: string; employee_name: string; position: string | null; is_pharmacist: boolean }>();
  for (const r of rows) {
    const code = (r.employee_code || '').trim().toUpperCase(), name = (r.employee_name || '').trim();
    if (code && name && !by.has(code)) by.set(code, { employee_code: code, employee_name: name, position: r.position ?? null, is_pharmacist: !!r.is_pharmacist });
  }
  return Array.from(by.values()).sort((a, b) => a.employee_code.localeCompare(b.employee_code));
}
/**
 * 預先帶出的名單（只讀，按儲存才寫入）。單品獎金填的是上個月的獎金：先用上個月名冊；
 * 其他項目填的是本月：本月名冊已建就用本月，還沒初始化才用上個月。
 */
export async function allowanceRoster(ctx: Context, store: string, month: string, kind: string) {
  const prev = previousMonth(month);
  for (const from of kind === 'support' ? [prev, month] : [month, prev]) {
    let people = prefillPeople(checked(await ctx.admin.from('monthly_staff_status').select('employee_code,employee_name,position,is_pharmacist').eq('store_id', store).eq('year_month', from)) || []);
    if (!people.length) continue;
    if (kind === 'transport') {
      // 暫存交通費只收本店主檔人員：已調走的人不帶出，避免填了存不進去。
      const master = checked(await ctx.admin.from('store_employees').select('employee_code').eq('store_id', store).neq('staff_type', 'hq').in('employee_code', people.map((p) => p.employee_code))) || [];
      const own = new Set((master as any[]).map((m) => String(m.employee_code).toUpperCase()));
      people = people.filter((p) => own.has(p.employee_code));
    }
    return { roster: people, rosterMonth: from };
  }
  return { roster: [], rosterMonth: null };
}
export function validateAllowance(kind: string, rows: any[], month: string) {
  const tool = toolFor(kind);
  if (!Array.isArray(rows) || rows.length > 1500) throw new WorkspaceError(400, '資料筆數不正確');
  const keys = new Set<string>();
  return rows.map((r, i) => {
    const fail = (message: string): never => { throw new WorkspaceError(400, `第 ${i + 1} 列：${message}`); };
    if (!r || typeof r !== 'object') fail('資料格式不正確');
    const out: Record<string, any> = {};
    for (const key of ['employee_code', 'employee_name', ...tool.fields]) {
      const value = r[key];
      if (['bonus_amount', 'monthly_transport_expense', 'cultivation_bonus'].includes(key)) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10000000) fail('金額須為 0 至 10,000,000');
        if (['talent', 'spring'].includes(kind) && !Number.isInteger(value)) fail('金額須為整數');
      } else if (typeof value !== 'string' || value.length > (key === 'employee_code' ? 50 : 2000) || (!value.trim() && key !== 'transport_expense_notes')) fail('請填完整員工及明細');
      out[key] = typeof value === 'string' ? value.trim() : value;
    }
    out.employee_code = out.employee_code.toUpperCase();
    if (kind === 'transport' && out.monthly_transport_expense > 0 && !out.transport_expense_notes) fail('交通費須填寫原因');
    if (kind === 'spring') {
      if (!['藥師', '主管', '專員'].includes(out.category)) fail('出勤分類不正確');
      const date = out.attendance_date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !date.startsWith(month + '-') || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) fail('日期須在目前月份');
    }
    if (kind === 'meal') {
      if (!['藥師', '非藥師'].includes(out.employee_type) || !['中餐', '晚餐', '晚晚餐'].includes(out.meal_period)) fail('誤餐時段或身分不正確');
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(out.work_hours)) fail('上班區間格式為 HH:MM-HH:MM');
      if (!/^\d{2}\/\d{2}$/.test(out.record_date)) fail('日期格式為 MM/DD');
      const date = month.slice(0,4) + '-' + out.record_date.replace('/', '-');
      if (!date.startsWith(month + '-') || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) fail('誤餐日期須在目前月份');
    }
    const key = [out.employee_code, kind === 'spring' ? out.attendance_date : kind === 'meal' ? out.record_date + out.meal_period : ''].join(':');
    if (keys.has(key)) fail('員工或出勤項目重複');
    keys.add(key);
    return out;
  });
}

/**
 * 名單未初始化時的暫存交通費（monthly_transport_pending）：驗證欄位。員編轉大寫、金額須為 0～10,000,000 整數、金額大於 0 須填原因、員編不可重複。
 * 員工是否為本店人員由路由查主檔確認（見 monthlyTransportPending）。
 */
export function validateTransportPending(rows: any[]) {
  if (!Array.isArray(rows) || rows.length > 1500) throw new WorkspaceError(400, '資料筆數不正確');
  const seen = new Set<string>();
  return rows.map((r, i) => {
    const fail = (message: string): never => { throw new WorkspaceError(400, `第 ${i + 1} 列：${message}`); };
    if (!r || typeof r !== 'object') fail('資料格式不正確');
    const code = typeof r.employee_code === 'string' ? r.employee_code.trim().toUpperCase() : '';
    if (!code || code.length > 50) fail('請選擇人員');
    const amount = r.monthly_transport_expense;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0 || amount > 10000000) fail('交通費須為 0 至 10,000,000 的整數');
    const notes = typeof r.transport_expense_notes === 'string' ? r.transport_expense_notes.trim() : '';
    if (notes.length > 2000) fail('原因最多 2000 字');
    if (amount > 0 && !notes) fail('交通費須填寫原因');
    if (seen.has(code)) fail('員工重複');
    seen.add(code);
    return { employee_code: code, employee_name: '', monthly_transport_expense: amount, transport_expense_notes: notes };
  });
}
/** 暫存列轉成與資料庫 expected 比對的形狀。 */
export function normalizePendingExpected(rows: any[]) {
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    employee_code: String(r?.employee_code || '').toUpperCase(),
    monthly_transport_expense: Number(r?.monthly_transport_expense) || 0,
    transport_expense_notes: String(r?.transport_expense_notes || ''),
  }));
}
