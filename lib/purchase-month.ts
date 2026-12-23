// 員工購物每月統計的彙整（純函式）。輸入是資料庫函式 employee_purchase_month_groups 的分組結果。
export const FAMILY = '親屬';
export const FAMILY_ORPHAN = '親屬（找不到員工）';
export const RELATION = '關係戶';

export type MonthGroup = {
  kind: 'self' | 'family' | 'orphan' | 'relation';
  store_code: string; store_name: string; code: string; name: string; pos: string;
  n: number; matched: number; quantity: number; amount: number; profit: number;
};
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** 職稱彙總的分類：親屬獨立一格，不算進員工的職稱。 */
const categoryOf = (g: MonthGroup) => (g.kind === 'family' ? FAMILY : g.pos);

export function buildMonthView(input: MonthGroup[], position = '') {
  const groups = input.map((g) => ({ ...g, n: num(g.n), matched: num(g.matched), quantity: num(g.quantity), amount: num(g.amount), profit: num(g.profit) }));

  const byCategory = new Map<string, { position: string; sales_count: number; codes: Set<string>; total_quantity: number; total_amount: number; gross_profit: number }>();
  for (const g of groups) {
    const key = categoryOf(g);
    const c = byCategory.get(key) || { position: key, sales_count: 0, codes: new Set<string>(), total_quantity: 0, total_amount: 0, gross_profit: 0 };
    c.sales_count += g.n;
    c.codes.add(g.code || g.name);
    c.total_quantity += g.quantity;
    c.total_amount += g.amount;
    c.gross_profit += g.profit;
    byCategory.set(key, c);
  }
  const summary = Array.from(byCategory.values()).map(({ codes, ...c }) => ({ ...c, employee_count: codes.size })).sort((a, b) => b.total_amount - a.total_amount);

  const stats = { total_count: 0, total_amount: 0, matched_count: 0, unmatched_count: 0, family_count: 0, family_amount: 0, relation_count: 0, relation_amount: 0 };
  for (const g of groups.filter((x) => !position || categoryOf(x) === position)) {
    stats.total_count += g.n;
    stats.total_amount += g.amount;
    if (g.kind === 'family') { stats.family_count += g.n; stats.family_amount += g.amount; }
    else if (g.kind === 'relation') { stats.relation_count += g.n; stats.relation_amount += g.amount; }
    else if (g.kind === 'orphan') stats.unmatched_count += g.n;
    else { stats.matched_count += g.matched; stats.unmatched_count += g.n - g.matched; }
  }

  // 員工列：親屬金額併到同一位員工那一列；本人沒買、只有親屬買的也要有一列。
  const own = groups.filter((g) => g.kind !== 'family').map((g) => ({
    kind: g.kind as string, categories: [categoryOf(g)], recognized_store_code: g.store_code, recognized_store_name: g.store_name, employee_code: g.code, employee_name: g.name, employee_position: g.pos,
    purchase_count: g.n, self_amount: g.kind === 'orphan' ? 0 : g.amount, family_count: g.kind === 'orphan' ? g.n : 0, family_amount: g.kind === 'orphan' ? g.amount : 0, total_amount: g.amount,
  }));
  const selfRow = new Map<string, (typeof own)[number]>();
  for (const r of own) if (r.kind === 'self' && r.employee_code && !selfRow.has(r.employee_code.toUpperCase())) selfRow.set(r.employee_code.toUpperCase(), r);
  for (const g of groups.filter((x) => x.kind === 'family')) {
    let row = selfRow.get(g.code.toUpperCase());
    if (!row) {
      row = { kind: 'self', categories: [], recognized_store_code: g.store_code, recognized_store_name: g.store_name, employee_code: g.code, employee_name: g.name, employee_position: g.pos, purchase_count: 0, self_amount: 0, family_count: 0, family_amount: 0, total_amount: 0 };
      selfRow.set(g.code.toUpperCase(), row);
      own.push(row);
    }
    row.categories.push(FAMILY);
    row.purchase_count += g.n;
    row.family_count += g.n;
    row.family_amount += g.amount;
    row.total_amount += g.amount;
  }
  const rows = own.filter((r) => !position || r.categories.includes(position))
    .sort((a, b) => a.recognized_store_code.localeCompare(b.recognized_store_code) || b.total_amount - a.total_amount || a.employee_code.localeCompare(b.employee_code))
    .map(({ categories, ...r }, index) => ({ id: `${r.recognized_store_code || 'store'}-${r.employee_code || r.employee_name || 'employee'}-${index}`, ...r }));

  return { positions: summary.map((s) => s.position).filter(Boolean).sort((a, b) => a.localeCompare(b, 'zh-Hant-TW')), summary_by_position: summary, rows, ...stats };
}

/** 該月實際存的筆數、金額與最後匯入紀錄不符時回傳差異，相符或沒有匯入紀錄回 null。 */
export function importMismatch(groups: MonthGroup[], batch: { row_count?: unknown; total_amount?: unknown } | null) {
  if (!batch) return null;
  const saved_count = groups.reduce((s, g) => s + num(g.n), 0), saved_amount = groups.reduce((s, g) => s + num(g.amount), 0);
  const file_count = num(batch.row_count), file_amount = num(batch.total_amount);
  return saved_count === file_count && Math.abs(saved_amount - file_amount) < 1 ? null : { saved_count, saved_amount, file_count, file_amount };
}
