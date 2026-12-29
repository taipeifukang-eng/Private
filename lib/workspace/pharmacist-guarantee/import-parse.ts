/**
 * 舊 Excel「藥師服務年限保證金」解析（規格第 7 節）。
 * 輸入是 SheetJS 的 workbook（XLSX.read 預設即含註解）；本檔不讀檔、不依賴 Node API。
 */
import { matchStore } from '../supervisor-pnl/store-match';
import { buildContext, monthDraft } from './calc';
import { addMonths, defaultImportThrough, lastDay, monthOf, ymIndex } from './months';
import { HQ_STORE_CODE, rateAt, regionAmount, regionOfStore } from './rates';
import type {
  AdjustmentRow, CalcInput, ContractRow, LineRow, MovementRow, RateRow, RefundRow, RunRow, StoreRow, TermYears,
} from './types';

export interface ImportWorkbook {
  SheetNames: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Sheets: Record<string, any>;
}

/** 使用者在預覽填的決定，鍵＝員編。 */
export interface ImportDecision {
  end_date?: string;
  refund_status?: 'pending' | 'confirmed' | 'collected' | 'waived';
  waiver?: RefundRow['waiver'];
}

export interface ImportOptions {
  today: string;
  through?: string;
  stores: StoreRow[];
  rates: RateRow[];
  /** 系統內的員編；有給才檢查查無名單 */
  employeeCodes?: Iterable<string>;
  /** 系統的員工門市列（store_employees）；有給才把仍有後續月份的合約改用目前門市 */
  assignments?: { employee_code: string | null; store_id: string | null; is_active: boolean | null }[];
  /** 人員異動（只看調店）；界線之後才調店的人，合約要存調店前的門市 */
  movements?: MovementRow[];
  decisions?: Record<string, ImportDecision>;
  newId?: () => string;
}

export interface ImportWarning {
  employee_code: string | null;
  message: string;
}

export interface ImportResult {
  through: string;
  contracts: ContractRow[];
  runs: RunRow[];
  lines: LineRow[];
  adjustments: AdjustmentRow[];
  refunds: RefundRow[];
  /** 每月 Excel 對系統（>through 的月份是系統預排） */
  months: { month: string; excel_people: number; excel_total: number; people: number; total: number }[];
  differences: { month: string; employee_code: string; employee_name: string; excel: number; system: number; reason: string }[];
  decisions: { employee_code: string; employee_name: string; contract_id: string; message: string; end_date: string; refund_amount: number; refund_status: string; resolved: boolean; end_date_known: boolean }[];
  warnings: ImportWarning[];
  unknown_employees: { employee_code: string; employee_name: string }[];
  /** 合約門市改用系統目前門市（界線後有調店者用調店前門市），與 Excel 部門對到的不同的人 */
  store_changes: { employee_code: string; employee_name: string; excel_dept: string; system_store: string }[];
}

const SHEETS = ['1年', '2年', '離職轉約異動清單'] as const;
const REFUND_SHEET = '解約紀錄';
const code = (s: unknown) => String(s ?? '').trim().toUpperCase();
const money = (n: number) => n.toLocaleString('en-US');

/** 註解讀出來是 latin1 亂碼 → 轉回 utf8（本來就正常的文字原樣保留）。 */
export function decodeComment(text: string): string {
  const chars = Array.from(text);
  if (chars.some((c) => c.charCodeAt(0) > 255)) return text;
  return new TextDecoder('utf-8').decode(Uint8Array.from(chars, (c) => c.charCodeAt(0)));
}

function excelDate(v: unknown): string | null {
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date((Math.floor(v) - 25569) * 86400_000).toISOString().slice(0, 10);
  if (v instanceof Date) return new Date(v.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(String(v ?? '').trim());
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}

function colName(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sheetSize(sheet: any): { rows: number; cols: number } {
  const m = /:([A-Z]+)(\d+)$/.exec(String(sheet?.['!ref'] ?? ''));
  if (!m) return { rows: 0, cols: 0 };
  let cols = 0;
  for (const ch of m[1]) cols = cols * 26 + ch.charCodeAt(0) - 64;
  return { rows: Number(m[2]), cols };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const value = (sheet: any, r: number, c: number): unknown => sheet?.[`${colName(c)}${r}`]?.v;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const comments = (sheet: any, r: number, c: number): string[] => (sheet?.[`${colName(c)}${r}`]?.c ?? []).map((x: any) => decodeComment(String(x.t ?? '')).trim()).filter(Boolean);

interface SheetRow {
  sheet: string;
  row: number;
  dept: string;
  employee_code: string;
  employee_name: string;
  start: string;
  months: number;
  leave_date: string | null;
  cells: Map<string, number>;
  notes: string[];
}

function parseRows(wb: ImportWorkbook, warnings: ImportWarning[]): SheetRow[] {
  const out: SheetRow[] = [];
  for (const name of SHEETS) {
    const sheet = wb.Sheets[name];
    if (!sheet) throw new Error(`Excel 缺少工作表「${name}」`);
    const size = sheetSize(sheet);
    // 第 1 列年份（合併格，往右沿用）、第 2 列月份
    const columns: { c: number; month: string }[] = [];
    let year = 0;
    for (let c = 6; c < size.cols; c++) {
      const y = /(\d{4})/.exec(String(value(sheet, 1, c) ?? ''));
      if (y) year = Number(y[1]);
      const m = /^(\d{1,2})\s*月?$/.exec(String(value(sheet, 2, c) ?? '').trim());
      if (year && m) columns.push({ c, month: `${year}-${m[1].padStart(2, '0')}` });
    }
    if (!columns.length) throw new Error(`工作表「${name}」找不到月份欄`);
    for (let r = 3; r <= size.rows; r++) {
      const employee = code(value(sheet, r, 1));
      if (!employee) continue;
      const period = /(\d{4})(\d{2})\s*[-~～－]\s*(\d{4})(\d{2})/.exec(String(value(sheet, r, 4) ?? ''));
      const start = period ? `${period[1]}-${period[2]}` : '';
      let months = period ? ymIndex(`${period[3]}-${period[4]}`) - ymIndex(start) + 1 : 0;
      // 舊表迄月多打或少打一個月（如「一年(202508-202608)」）：依「一年／兩年」字樣認定
      const label = /[兩二]年/.test(String(value(sheet, r, 4))) ? 24 : /一年/.test(String(value(sheet, r, 4))) ? 12 : 0;
      if (period && label && months !== label && Math.abs(months - label) === 1) {
        warnings.push({ employee_code: employee, message: `「${name}」第 ${r} 列期間寫 ${months} 個月，依字樣以 ${label} 個月認定` });
        months = label;
      }
      if (months !== 12 && months !== 24) {
        warnings.push({ employee_code: employee, message: `「${name}」第 ${r} 列的合約期間看不懂（要是 12 或 24 個月的 YYYYMM-YYYYMM），這列沒有匯入` });
        continue;
      }
      const cells = new Map<string, number>();
      const notes: string[] = [];
      for (const { c, month } of columns) {
        const v = value(sheet, r, c);
        if (typeof v === 'number') cells.set(month, Math.round(v));
        for (const t of comments(sheet, r, c)) notes.push(t);
      }
      out.push({
        sheet: name, row: r, dept: String(value(sheet, r, 0) ?? '').trim(), employee_code: employee,
        employee_name: String(value(sheet, r, 2) ?? '').trim(), start, months, leave_date: excelDate(value(sheet, r, 5)), cells, notes,
      });
    }
  }
  return out;
}

interface RefundRecord { employee_code: string; leave_date: string | null; amount: number; confirmed_on: string | null }

/** 「7/22已確認」沒有年份：取離職日附近的那一年。 */
function nearDate(text: string, near: string | null): string | null {
  const full = /(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(text);
  if (full) return `${full[1]}-${full[2].padStart(2, '0')}-${full[3].padStart(2, '0')}`;
  const m = /(\d{1,2})\/(\d{1,2})/.exec(text);
  if (!m || !near) return null;
  const year = Number(near.slice(0, 4));
  const options = [year - 1, year, year + 1].map((y) => `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`);
  const distance = (d: string) => Math.abs(Date.parse(d) - Date.parse(near));
  return options.sort((a, b) => distance(a) - distance(b))[0];
}

function parseRefunds(wb: ImportWorkbook): RefundRecord[] {
  const sheet = wb.Sheets[REFUND_SHEET];
  if (!sheet) throw new Error(`Excel 缺少工作表「${REFUND_SHEET}」`);
  const out: RefundRecord[] = [];
  for (let r = 3; r <= sheetSize(sheet).rows; r++) {
    const employee = code(value(sheet, r, 0));
    const amount = Number(value(sheet, r, 5));
    if (!employee || !Number.isFinite(amount)) continue;
    const leave = excelDate(value(sheet, r, 4));
    const confirm = value(sheet, r, 6);
    out.push({ employee_code: employee, leave_date: leave, amount, confirmed_on: excelDate(confirm) ?? nearDate(String(confirm ?? ''), leave) });
  }
  return out;
}

/** 金額整段早一格（填錯格）：期間起月以前就有金額、且格數剛好一期 → 往後移。 */
function realign(row: SheetRow, warnings: ImportWarning[]): Map<string, number> {
  const paid = Array.from(row.cells).filter(([, v]) => v > 0).map(([m]) => m).sort();
  if (!paid.length || paid[0] >= row.start || paid.length !== row.months) return row.cells;
  const shift = ymIndex(row.start) - ymIndex(paid[0]);
  warnings.push({ employee_code: row.employee_code, message: `「${row.sheet}」第 ${row.row} 列金額比合約期間早 ${shift} 個月，已往後移` });
  return new Map(Array.from(row.cells, ([m, v]) => [addMonths(m, shift), v] as [string, number]));
}

function mode(values: number[]): number {
  const count = new Map<number, number>();
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
  return Array.from(count).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

const shortNameOf = (s: StoreRow) => s.short_name || s.store_name;
const codeNumber = (storeCode: string) => Number(storeCode.replace(/[A-Za-z]+$/, ''));

/**
 * 部門（三碼代號＋名稱）→ 門市。名稱先比（含「名稱＋店」，例如「021新店」→「新店店」）；
 * 名稱完全對不到時，才用代號對「唯一」一家（忽略前導 0 與字尾英文字母），byCode＝true 要請使用者核對。
 */
function matchDept(dept: string, stores: StoreRow[]): { store: StoreRow | null; byCode: boolean } {
  const prefix = /^(\d{3})[A-Za-z]?/.exec(dept);
  const name = dept.slice(prefix?.[0].length ?? 0).trim();
  let named = name ? stores.filter((s) => shortNameOf(s) === name) : [];
  if (name && !named.length) named = stores.filter((s) => shortNameOf(s) === `${name}店`);
  if (named.length === 1) return { store: named[0], byCode: false };
  const id = matchStore(dept, stores.map((s) => ({ id: s.id, storeCode: s.store_code, shortName: shortNameOf(s), storeName: s.store_name }))).storeId;
  if (id) return { store: stores.find((s) => s.id === id) ?? null, byCode: false };
  if (named.length || !prefix) return { store: null, byCode: false };
  const same = stores.filter((s) => codeNumber(s.store_code) === Number(prefix[1]));
  return same.length === 1 ? { store: same[0], byCode: true } : { store: null, byCode: false };
}

/** 員編 → 目前在職且有門市的門市 id（不重複）。 */
function activeStores(assignments: NonNullable<ImportOptions['assignments']>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const a of assignments) {
    if (!a.is_active || !a.store_id) continue;
    const key = code(a.employee_code);
    out.set(key, (out.get(key) ?? new Set<string>()).add(a.store_id));
  }
  return out;
}

/** 員編 → 依日期排序的調店異動。 */
function transfersOf(movements: MovementRow[]): Map<string, MovementRow[]> {
  const out = new Map<string, MovementRow[]>();
  const sorted = movements.filter((m) => m.movement_type === 'store_transfer')
    .sort((a, b) => a.movement_date.localeCompare(b.movement_date) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  for (const m of sorted) out.set(code(m.employee_code), [...(out.get(code(m.employee_code)) ?? []), m]);
  return out;
}

/**
 * 界線之後第一筆調店之前所在的門市：先看那筆的原門市名稱（要唯一），
 * 再看界線以前最後一筆調店的新門市；都查不到回 undefined。
 */
function storeBefore(moves: MovementRow[], through: string, stores: StoreRow[]): StoreRow | undefined {
  const byName = (name: string | null | undefined) => {
    const found = stores.filter((s) => s.store_name === name);
    return found.length === 1 ? found[0] : undefined;
  };
  const first = moves.find((m) => m.movement_date > lastDay(through))!;
  const previous = moves.filter((m) => m.movement_date <= lastDay(through)).pop();
  return byName(first.old_value) ?? (previous && (stores.find((s) => s.id === previous.store_id) ?? byName(previous.new_value)));
}

function inferRegion(rates: RateRow[], termYears: TermYears, amount: number, at: string): string {
  const rate = rateAt(rates, at) ?? rates[0];
  return rate?.regions.find((r) => regionAmount(r, termYears) === amount)?.key ?? '';
}

export function parseGuaranteeWorkbook(wb: ImportWorkbook, options: ImportOptions): ImportResult {
  const { today, stores, rates } = options;
  const through = options.through ?? defaultImportThrough(today);
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const warnings: ImportWarning[] = [];
  const rows = parseRows(wb, warnings);
  const refundRecords = parseRefunds(wb);
  // 「1年」A1 註解寫保證金已歸還 → 解約紀錄視為已收回
  const returned = comments(wb.Sheets['1年'], 1, 0).some((t) => t.includes('歸還'));
  const current = activeStores(options.assignments ?? []);
  const storeChanges = new Map<string, ImportResult['store_changes'][number]>();
  const manyStores = new Set<string>();
  const transfers = transfersOf(options.movements ?? []);

  const contracts: ContractRow[] = [];
  const lines: LineRow[] = [];
  const adjustments: AdjustmentRow[] = [];
  const refunds: RefundRow[] = [];
  const decisions: ImportResult['decisions'] = [];
  const excel = new Map<string, Map<string, number>>(); // 月份 → 員編 → Excel 原始金額
  const names = new Map<string, string>();
  const shifted = new Set<string>();

  const people = new Map<string, SheetRow[]>();
  for (const row of rows) {
    people.set(row.employee_code, [...(people.get(row.employee_code) ?? []), row]);
    names.set(row.employee_code, row.employee_name);
    for (const [month, v] of Array.from(row.cells)) {
      const m = excel.get(month) ?? new Map<string, number>();
      m.set(row.employee_code, (m.get(row.employee_code) ?? 0) + v);
      excel.set(month, m);
    }
  }

  for (const [employee, list] of Array.from(people)) {
    list.sort((a, b) => a.start.localeCompare(b.start));
    // 同一月歸屬「起月 ≤ 該月」的較新那份約
    const pooled = list.map(() => new Map<string, number>());
    const hasData = list.map(() => new Map<string, number>());
    list.forEach((row, ri) => {
      const cells = realign(row, warnings);
      if (cells !== row.cells) shifted.add(employee);
      for (const [month, v] of Array.from(cells)) {
        let owner = 0;
        list.forEach((r, i) => { if (r.start <= month) owner = i; });
        pooled[owner].set(month, (pooled[owner].get(month) ?? 0) + v);
        hasData[ri].set(month, v);
      }
    });

    let previousId: string | null = null;
    list.forEach((row, i) => {
      const id = newId();
      const termYears = (row.months / 12) as TermYears;
      const cells = pooled[i];
      const newer = list[i + 1];
      const paidMonths = Array.from(cells).filter(([, v]) => v > 0).map(([m]) => m).sort();
      const lastPaid = paidMonths[paidMonths.length - 1] ?? null;
      const termEnd = (m: string) => addMonths(row.start, Math.ceil(Math.max(1, ymIndex(m) - ymIndex(row.start) + 1) / row.months) * row.months - 1);

      // 漏發／重複發放：相鄰兩月合起來剛好兩個月額
      const reference = mode(Array.from(cells.values()).filter((v) => v > 0));
      const paired = new Map<string, number>(); // 月份 → 應發月額
      const keys = Array.from(cells.keys()).sort();
      for (let k = 0; k + 1 < keys.length; k++) {
        const [a, b] = [keys[k], keys[k + 1]];
        const [va, vb] = [cells.get(a)!, cells.get(b)!];
        if (!paired.has(a) && b === addMonths(a, 1) && va !== vb && va + vb === reference * 2) {
          paired.set(a, reference);
          paired.set(b, reference);
        }
      }

      const firstEnd = addMonths(row.start, row.months - 1);
      const inFirst = keys.filter((m) => m >= row.start && m <= firstEnd);
      const lastPositive = [...inFirst].reverse().find((m) => !paired.has(m) && cells.get(m)! > 0);
      const at = `${row.start}-01`;

      // 門市與區域
      const hq = row.dept === HQ_STORE_CODE;
      const found = hq ? { store: stores.find((s) => s.store_code === HQ_STORE_CODE) ?? null, byCode: false } : matchDept(row.dept, stores);
      const match = found.store;
      if (match && found.byCode) {
        warnings.push({ employee_code: employee, message: `部門名稱與系統不同，依代號對到 ${match.store_code} ${shortNameOf(match)}，請核對（Excel 部門「${row.dept}」）` });
      }
      let monthly = lastPositive ? cells.get(lastPositive)! : reference;
      let region = match ? (regionOfStore(match, rateAt(rates, at) ?? rates[0] ?? null).region_key ?? '') : hq ? 'north' : '';
      if (!region) {
        region = inferRegion(rates, termYears, monthly, at) || inferRegion(rates, termYears === 1 ? 2 : 1, monthly, at);
        warnings.push({ employee_code: employee, message: region ? `部門「${row.dept}」認不出區域，依金額推定` : `部門「${row.dept}」認不出區域，金額也對不到金額表` });
      }
      if (!keys.length) warnings.push({ employee_code: employee, message: `合約 ${row.start} 整列沒有金額，系統會依金額表預排，請核對` });
      const rate = rateAt(rates, at) ?? rates[0];
      const tableRegion = rate?.regions.find((r) => r.key === region);
      if (!monthly && tableRegion) monthly = regionAmount(tableRegion, termYears);
      if (tableRegion && monthly !== regionAmount(tableRegion, termYears)) {
        warnings.push({ employee_code: employee, message: `合約 ${row.start} 月額 ${money(monthly)} 與金額表（${money(regionAmount(tableRegion, termYears))}）不同，依 Excel` });
      }

      const c: ContractRow = {
        id, employee_code: employee, employee_name: row.employee_name, store_id: match?.id ?? null,
        store_code: match?.store_code ?? (/^\d+/.exec(row.dept)?.[0] ?? ''), store_name: match?.store_name ?? row.dept,
        region_key: region, term_years: termYears, sign_date: null, start_month: row.start, monthly_amount: monthly, rate_id: null,
        origin: 'import', previous_contract_id: previousId, exception: null, approval: null, schedule_override: null, file_path: null,
        note: row.notes.join('；') || null, end_type: null, last_month: null, end_date: null, end_info: null,
      };
      previousId = id;

      // 結束狀態
      const record = refundRecords.find((r) => r.employee_code === employee && r.leave_date && monthOf(r.leave_date) >= row.start && (!newer || monthOf(r.leave_date) < newer.start));
      const zeroAfter = !!lastPaid && keys.some((m) => m > lastPaid && cells.get(m) === 0 && m <= termEnd(lastPaid));
      const stoppedAt = Array.from(hasData[i].keys()).filter((m) => hasData[i].get(m)! > 0).sort().pop() ?? null;
      const marked = hasMarker(wb, row);
      const end = (type: ContractRow['end_type'], last: string, date: string, note?: string) => {
        c.end_type = type;
        c.last_month = last;
        c.end_date = date;
        c.end_info = { note: note ?? c.note };
      };
      let refundStatus: RefundRow['status'] | null = null;
      let refundAmount = 0;
      let confirmedOn: string | null = null;
      let decision: string | null = null;
      let endKnown = false; // 舊表已有離職日，只需決定退款狀態
      if (record) {
        end('resigned', lastPaid ?? addMonths(row.start, -1), record.leave_date!);
        refundStatus = returned ? 'collected' : 'confirmed';
        refundAmount = record.amount;
        confirmedOn = record.confirmed_on;
      } else if (newer) {
        let last = addMonths(newer.start, -1);
        if (stoppedAt && stoppedAt < last) last = stoppedAt;
        const type = (ymIndex(last) - ymIndex(row.start) + 1) % row.months === 0 ? 'expired' : 'converted';
        end(type, last, lastDay(last));
      } else if (row.leave_date && row.leave_date < lastDay(termEnd(monthOf(row.leave_date)))) {
        end('resigned', lastPaid ?? addMonths(row.start, -1), row.leave_date);
        refundStatus = 'pending';
        warnings.push({ employee_code: employee, message: `${row.leave_date} 離職但「解約紀錄」沒有這筆，退款列為待確認` });
        endKnown = true;
        decision = `${row.leave_date} 離職但「解約紀錄」沒有這筆，請確認退款狀態`;
      } else if (lastPaid && zeroAfter && cells.get(keys[keys.length - 1]) === 0) {
        end('resigned', lastPaid, lastDay(lastPaid), '舊表之後金額為 0，視為離職或終止');
        refundStatus = 'pending';
        decision = `${addMonths(lastPaid, 1)} 起金額為 0，請填離職日並確認退款`;
      } else if (marked && lastPaid) {
        if (lastPaid === termEnd(lastPaid)) end('expired', lastPaid, lastDay(lastPaid));
        else {
          end('resigned', lastPaid, lastDay(lastPaid), '舊表期中標記結束');
          refundStatus = 'pending';
          decision = `${lastPaid} 之後舊表標記結束但本期未做滿，請填離職日並確認退款`;
        }
      }

      // 調區後停發又恢復型：期中金額改變且延續到未匯入月份 → 第一期逐月覆寫
      if (!c.end_type) {
        const odd = inFirst.find((m) => !paired.has(m) && cells.get(m) !== reference);
        if (odd && inFirst.some((m) => m >= odd && m > through && cells.get(m) !== monthly)) {
          // 漏發／重複發放的月份用應發月額，差額由補發扣回處理
        c.schedule_override = Object.fromEntries(inFirst.filter((m) => m >= odd).map((m) => [m, paired.get(m) ?? cells.get(m)!]));
        }
      }
      contracts.push(c);

      // 已匯入月份的明細
      for (const month of keys) {
        if (month > through || (c.last_month && month > c.last_month)) continue;
        const amount = cells.get(month)!;
        const base = paired.get(month) ?? amount;
        const termNo = Math.max(1, Math.floor((ymIndex(month) - ymIndex(row.start)) / row.months) + 1);
        const note = base !== amount ? (amount > base ? `舊表補發 ${money(amount - base)}` : `舊表少發 ${money(base - amount)}`) : null;
        lines.push({
          month, contract_id: id, employee_code: employee, employee_name: row.employee_name, store_id: c.store_id,
          store_code: c.store_code, store_name: c.store_name, base, adjust: amount - base, amount, status: 'pay',
          term_no: termNo, auto_renewed: termNo > 1, note,
        });
      }
      // 漏發／重複發放剛好跨在已匯入月與次月 → 次月併入補發或扣回
      for (const month of keys) {
        const next = addMonths(month, 1);
        if (month <= through && next > through && paired.has(month) && paired.has(next) && (!c.last_month || next <= c.last_month)) {
          const amount = cells.get(next)! - reference;
          adjustments.push({
            id: newId(), contract_id: id, employee_code: employee, pay_month: next, target_month: month,
            amount, kind: amount > 0 ? 'makeup' : 'clawback', reason: amount > 0 ? '舊表漏發補發' : '舊表重複發放扣回', applied: false,
          });
        }
      }

      // 匯入界線之後仍有月份的合約：門市改用系統目前門市（區域、月額、已發明細仍依 Excel）。
      // 界線之後才調店的人改存調店前的門市，之後各月由 calc.ts 的 storeAt 依異動換成新門市。
      let moved: StoreRow | undefined;
      const open = !c.end_type || c.last_month! > through;
      const moves = transfers.get(employee) ?? [];
      const later = open ? moves.filter((m) => m.movement_date > lastDay(through)) : [];
      const assigned = current.get(employee);
      if (later.length) {
        moved = storeBefore(moves, through, stores);
        if (!moved) warnings.push({ employee_code: employee, message: `${later[0].movement_date} 有調店，但查不到調店前的門市，門市保留 Excel 部門，請核對` });
      } else if (open && assigned) {
        if (assigned.size > 1) manyStores.add(employee);
        else moved = stores.find((s) => assigned.has(s.id));
      }
      if (!match) warnings.push({ employee_code: employee, message: `部門「${row.dept}」對不到系統門市，${moved ? `門市改用${later.length ? '調店前門市' : '系統目前門市'}` : '門市欄會留空'}` });

      if (refundStatus) {
        const termNo = Math.max(1, Math.floor((ymIndex(c.last_month!) - ymIndex(row.start)) / row.months) + 1);
        const detail = lines.filter((l) => l.contract_id === id && l.term_no === termNo).map((l) => ({ month: l.month, amount: l.amount }));
        const paid = detail.reduce((s, d) => s + d.amount, 0);
        const chosen = options.decisions?.[employee];
        if (record && refundAmount !== paid) warnings.push({ employee_code: employee, message: `解約紀錄退款 ${money(refundAmount)} 與該期已發合計 ${money(paid)} 不符` });
        if (!record) refundAmount = paid;
        if (decision) {
          if (chosen?.end_date) c.end_date = chosen.end_date;
          if (chosen?.refund_status) refundStatus = chosen.refund_status;
          decisions.push({
            employee_code: employee, employee_name: row.employee_name, contract_id: id, message: decision, end_date: c.end_date!,
            refund_amount: refundAmount, refund_status: refundStatus!, resolved: endKnown ? !!chosen?.refund_status : !!chosen?.end_date,
            end_date_known: endKnown,
          });
        }
        refunds.push({
          id: newId(), contract_id: id, term_no: termNo, amount: refundAmount, detail, status: refundStatus!,
          confirmed_on: confirmedOn, collected_on: null, waiver: refundStatus === 'waived' ? (chosen?.waiver ?? null) : null,
          note: record ? '舊表解約紀錄' : decision && chosen?.refund_status ? '匯入時由使用者確認' : '匯入時推定，請確認',
        });
      }
      // 明細已經用 Excel 門市寫好，這裡只改合約
      if (moved && moved.id !== c.store_id) {
        Object.assign(c, { store_id: moved.id, store_code: moved.store_code, store_name: moved.store_name });
        const after = later.map((m) => `${m.movement_date} 調到 ${m.new_value ?? ''}`).join('、');
        storeChanges.set(employee, { employee_code: employee, employee_name: row.employee_name, excel_dept: row.dept, system_store: `${moved.store_code} ${shortNameOf(moved)}${after ? `（${after}）` : ''}` });
      }
    });
  }

  for (const employee of Array.from(manyStores)) warnings.push({ employee_code: employee, message: '系統裡掛在多間門市，門市保留 Excel 部門，請核對' });

  for (const r of refundRecords) {
    if (!people.has(r.employee_code)) warnings.push({ employee_code: r.employee_code, message: '解約紀錄有這個人，但找不到合約列' });
  }

  // 已匯入月份
  const runs: RunRow[] = [];
  const first = lines.map((l) => l.month).sort()[0];
  if (first) {
    for (let month = first; month <= through; month = addMonths(month, 1)) {
      const list = lines.filter((l) => l.month === month);
      runs.push({ month, source: 'import', people: new Set(list.filter((l) => l.amount > 0).map((l) => l.employee_code)).size, total: list.reduce((s, l) => s + l.amount, 0) });
    }
  }

  // Excel 對系統（只比 Excel 有填的範圍）
  const input: CalcInput = { contracts, rates, lines, adjustments, movements: [], stores, today, runs, refunds, imported_through: through };
  const ctx = buildContext(input);
  const months: ImportResult['months'] = [];
  const differences: ImportResult['differences'] = [];
  for (const month of Array.from(excel.keys()).sort()) {
    const sheet = excel.get(month)!;
    const draft = monthDraft(input, month, ctx);
    const system = new Map<string, number>();
    for (const l of draft.lines) system.set(l.employee_code, (system.get(l.employee_code) ?? 0) + l.amount);
    months.push({
      month,
      excel_people: Array.from(sheet.values()).filter((v) => v > 0).length,
      excel_total: Array.from(sheet.values()).reduce((s, v) => s + v, 0),
      people: draft.people,
      total: draft.total,
    });
    for (const employee of Array.from(new Set([...Array.from(sheet.keys()), ...Array.from(system.keys())]))) {
      const [a, b] = [sheet.get(employee) ?? 0, system.get(employee) ?? 0];
      if (a === b) continue;
      differences.push({
        month, employee_code: employee, employee_name: names.get(employee) ?? '', excel: a, system: b,
        reason: shifted.has(employee) ? '舊表金額填錯格，已依合約期間調整' : !sheet.has(employee) ? '舊表沒有預排（系統自動續約）' : '金額不一致，請核對',
      });
    }
  }

  const known = options.employeeCodes ? new Set(Array.from(options.employeeCodes, code)) : null;
  return {
    through, contracts, runs, lines, adjustments, refunds, months, differences, decisions, warnings,
    store_changes: Array.from(storeChanges.values()),
    unknown_employees: known ? Array.from(people.keys()).filter((e) => !known.has(e)).map((e) => ({ employee_code: e, employee_name: names.get(e)! })) : [],
  };
}

/** 該列是否有「END」「改約」等結束標記。 */
function hasMarker(wb: ImportWorkbook, row: SheetRow): boolean {
  const sheet = wb.Sheets[row.sheet];
  for (let c = 6; c < sheetSize(sheet).cols; c++) {
    if (/END|改約/i.test(String(value(sheet, row.row, c) ?? ''))) return true;
  }
  return false;
}
