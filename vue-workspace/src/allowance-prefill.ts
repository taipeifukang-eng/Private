// 獎金／津貼五個視窗共用：自動帶出名單的列（auto）只要沒填內容就不存檔，也不檢查必填。
export type PrefillPerson = { employee_code: string; employee_name: string; position?: string | null; is_pharmacist?: boolean | null };
export type AllowanceRow = Record<string, any>;

const SPRING_MANAGERS = ['主任', '副店長', '店長', '督導', '代理店長', '督導(代理店長)'];
export const springCategory = (p: { position?: string | null; is_pharmacist?: boolean | null }) => (p.is_pharmacist ? '藥師' : SPRING_MANAGERS.includes(p.position || '') ? '主管' : '專員');
const text = (v: unknown) => String(v ?? '').trim() !== '';

/** 這一列有沒有填任何內容（身分、對象分類是自動帶的，不算）。 */
export function hasContent(kind: string, r: AllowanceRow): boolean {
  if (kind === 'support') return Number(r.bonus_amount) > 0;
  if (kind === 'transport') return Number(r.monthly_transport_expense) > 0 || text(r.transport_expense_notes);
  if (kind === 'talent') return Number(r.cultivation_bonus) > 0 || text(r.cultivation_target);
  if (kind === 'spring') return text(r.attendance_date) || Number(r.bonus_amount) > 0;
  return text(r.record_date) || text(r.work_hours) || text(r.meal_period);
}
export const isSkipped = (kind: string, r: AllowanceRow) => !!r.auto && !hasContent(kind, r);

function blankRow(kind: string, p: PrefillPerson): AllowanceRow {
  const base = { employee_code: p.employee_code, employee_name: p.employee_name, auto: true };
  if (kind === 'support') return { ...base, bonus_amount: 0 };
  if (kind === 'transport') return { ...base, monthly_transport_expense: 0, transport_expense_notes: '' };
  if (kind === 'talent') return { ...base, cultivation_bonus: 0, cultivation_target: '' };
  if (kind === 'spring') return { ...base, attendance_date: '', category: springCategory(p), bonus_amount: 0 };
  return { ...base, record_date: '', work_hours: '', meal_period: '', employee_type: p.is_pharmacist ? '藥師' : '非藥師' };
}
/** 已存的列＋名單上還沒有列的人，依員編排在一起（同一人多列維持原順序）。 */
export function withPrefill(kind: string, saved: AllowanceRow[], roster: PrefillPerson[]): AllowanceRow[] {
  const have = new Set(saved.map((r) => String(r.employee_code || '').toUpperCase()));
  const rows = [...saved, ...roster.filter((p) => p.employee_code && !have.has(p.employee_code)).map((p) => blankRow(kind, p))];
  return rows.sort((a, b) => String(a.employee_code || '').localeCompare(String(b.employee_code || '')));
}
/** 沒填的列不會送出，伺服器回的「第 N 列」和畫面對不上：改成員編姓名。 */
export function nameRowInError(message: string, sent: AllowanceRow[]): string {
  return message.replace(/^第 (\d+) 列：/, (whole, n) => { const r = sent[Number(n) - 1]; return r?.employee_code ? `${r.employee_code} ${r.employee_name || ''}：` : whole; });
}
/** 送出前：拿掉沒填的自動列與畫面用的標記。 */
export function toSave(kind: string, rows: AllowanceRow[]): AllowanceRow[] {
  return rows.filter((r) => !isSkipped(kind, r)).map(({ auto: _auto, ...r }) => r);
}
