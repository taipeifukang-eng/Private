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
  return rows.filter((r) => !isSkipped(kind, r)).map(({ auto: _auto, group: _group, ...r }) => r);
}

// ---- 誤餐費（照舊版：一人一張卡、卡內多列日期）----
// 資料仍是一列＝一筆的平面陣列；group 只是畫面分卡用（不用員編，剛新增還沒選人的卡才能各自獨立）。
let groupSeq = 0;
const nextGroup = () => `g${++groupSeq}`;
const codeOf = (r: AllowanceRow) => String(r.employee_code || '').toUpperCase();
const PERIODS = ['中餐', '晚餐', '晚晚餐'];
/** 載入時分卡：同一員編同一張，卡內依日期、時段排序。 */
export function groupMeal(rows: AllowanceRow[]): AllowanceRow[] {
  const groups = new Map<string, string>();
  return [...rows]
    .sort((a, b) => codeOf(a).localeCompare(codeOf(b)) || String(a.record_date || '').localeCompare(String(b.record_date || '')) || PERIODS.indexOf(a.meal_period) - PERIODS.indexOf(b.meal_period))
    .map((r) => {
      const key = codeOf(r);
      const group = (key && groups.get(key)) || nextGroup();
      if (key) groups.set(key, group);
      return { ...r, group };
    });
}
/** 同一張卡的下一列空白列（人員、身分沿用該卡最後一列）。 */
export function newMealRow(from: AllowanceRow): AllowanceRow {
  // 欄位順序要和 blankRow 一樣：dirty 是比對 JSON 字串，順序不同會把沒改過的當成改過。
  return { employee_code: from.employee_code, employee_name: from.employee_name, auto: true, record_date: '', work_hours: '', meal_period: '', employee_type: from.employee_type, group: from.group };
}
/** 「新增人員」：一張還沒選人的空白卡。 */
export const newMealPerson = (): AllowanceRow => newMealRow({ employee_code: '', employee_name: '', employee_type: '', group: nextGroup() });
/** 畫面用的卡片（順序照各卡第一列）；index 是該列在平面陣列的位置。type 為 'mixed' 表示各筆身分不同。 */
export function mealCards(rows: AllowanceRow[]) {
  const by = new Map<string, { group: string; code: string; name: string; type: string; rows: { row: AllowanceRow; index: number }[] }>();
  rows.forEach((row, index) => {
    let card = by.get(row.group);
    if (!card) by.set(row.group, (card = { group: row.group, code: row.employee_code, name: row.employee_name, type: row.employee_type || '', rows: [] }));
    else if (card.type !== (row.employee_type || '')) card.type = 'mixed';
    card.rows.push({ row, index });
  });
  return [...by.values()];
}
/** 在卡片最後一列後面加一列空白。 */
export function addMealRow(rows: AllowanceRow[], group: string): AllowanceRow[] {
  const last = rows.map((r) => r.group).lastIndexOf(group);
  return last < 0 ? rows : [...rows.slice(0, last + 1), newMealRow(rows[last]), ...rows.slice(last + 1)];
}
/** 移除一列；該卡只剩這列時換成空白列，卡片留著。 */
export function removeMealRow(rows: AllowanceRow[], index: number): AllowanceRow[] {
  const hit = rows[index];
  const only = rows.filter((r) => r.group === hit.group).length === 1;
  return rows.flatMap((r, i) => (i !== index ? [r] : only ? [newMealRow(hit)] : []));
}
/** 選人／換人：整張卡換成新的人；這個人已經有卡就併過去，多餘的空白列拿掉。回傳併到哪張卡。 */
export function assignMealPerson(rows: AllowanceRow[], group: string, person: PrefillPerson): { rows: AllowanceRow[]; group: string } {
  const code = person.employee_code.toUpperCase();
  const mine = rows.filter((r) => r.group === group);
  // 選回同一個人：不動，避免把已存各筆的身分改掉。
  if (!mine.length || codeOf(mine[0]) === code) return { rows, group };
  const employee_type = person.is_pharmacist ? '藥師' : '非藥師';
  const target: string = rows.find((r) => r.group !== group && codeOf(r) === code)?.group || group;
  const moved = mine.map((r) => ({ ...r, employee_code: person.employee_code, employee_name: person.employee_name, employee_type, group: target }));
  if (target === group) { let i = 0; return { rows: rows.map((r) => (r.group === group ? moved[i++] : r)), group }; }
  const combined = [...rows.filter((r) => r.group === target), ...moved];
  const filled = combined.filter((r) => !isSkipped('meal', r));
  const at = rows.findIndex((r) => r.group === target);
  const others = (list: AllowanceRow[]) => list.filter((r) => r.group !== group && r.group !== target);
  return { rows: [...others(rows.slice(0, at)), ...(filled.length ? filled : combined.slice(0, 1)), ...others(rows.slice(at))], group: target };
}
/** 儲存前檢查：回傳第一個問題（白話、指出是誰）；沒問題回空字串。 */
export function mealError(rows: AllowanceRow[]): string {
  for (const r of rows) {
    if (isSkipped('meal', r)) continue;
    if (!r.employee_code) return '請為每一張卡選擇人員，或移除空白卡';
    const who = `${r.employee_code} ${r.employee_name || ''}`;
    if (!hasContent('meal', r)) return `${who}：有一筆紀錄被清空了，要刪除請按「移除此列」`;
    const missing = [['record_date', '日期'], ['work_hours', '上班區間'], ['meal_period', '誤餐時段'], ['employee_type', '身分']].filter(([key]) => !String(r[key!] ?? '').trim()).map(([, label]) => label);
    if (missing.length) return `${who}：還沒填${missing.join('、')}`;
  }
  return '';
}
