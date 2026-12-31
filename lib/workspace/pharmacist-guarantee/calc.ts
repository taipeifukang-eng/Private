/**
 * 藥師服務年限保證金：金額規則（只寫在這裡；前後端與測試共用，純函式）。
 * 月份比較一律用 YYYY-MM 字串（字典序即時間序）。
 */
import { addMonths, firstDay, isFranchisePharmacist, lastDay, monthOf, payDate } from './months';
import { HQ_STORE_CODE, rateAt, regionOfStore, renewalAmount } from './rates';
import type {
  AdjustmentRow, CalcInput, ContractRow, ContractSummary, DraftLine, EndPreview, EndType, LineRow, MonthDraft,
  MovementRow, PendingItem, RefundMonth, ScheduleMonth, StoreRow, Term,
} from './types';

export * from './months';
export * from './rates';

const code = (s: string) => String(s ?? '').trim().toUpperCase();
const money = (n: number) => n.toLocaleString('en-US');

function group<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  return map;
}

export interface Context {
  input: CalcInput;
  through: string | null;
  lastConfirmed: string | null;
  confirmed: Set<string>;
  lines: Map<string, LineRow[]>;
  adjustments: Map<string, AdjustmentRow[]>;
  movements: Map<string, MovementRow[]>;
  stores: Map<string, StoreRow>;
  contracts: Map<string, ContractRow>;
  /** startOf／endOf 的暫存 */
  starts: Map<string, string>;
  ends: Map<string, string | null>;
}

/** 建索引；大量資料時先建一次再重複使用。 */
export function buildContext(input: CalcInput): Context {
  const through = input.imported_through ?? null;
  const confirmed = new Set<string>(input.runs ? input.runs.map((r) => r.month) : input.lines.map((l) => l.month));
  let lastConfirmed = through;
  for (const m of Array.from(confirmed)) if (!lastConfirmed || m > lastConfirmed) lastConfirmed = m;
  const movements = group(input.movements, (m) => code(m.employee_code));
  for (const list of Array.from(movements.values())) {
    list.sort((a, b) => a.movement_date.localeCompare(b.movement_date) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  }
  return {
    input,
    through,
    lastConfirmed,
    confirmed,
    lines: group(input.lines, (l) => l.contract_id),
    adjustments: group(input.adjustments, (a) => a.contract_id),
    movements,
    stores: new Map(input.stores.map((s) => [s.id, s])),
    contracts: new Map(input.contracts.map((c) => [c.id, c])),
    starts: new Map(),
    ends: new Map(),
  };
}

/** 月份是否已鎖定（匯入前的月份一併視為已確認）。 */
function isConfirmed(ctx: Context, month: string): boolean {
  return ctx.confirmed.has(month) || (!!ctx.through && month <= ctx.through);
}

const movesOf = (ctx: Context, c: ContractRow) => ctx.movements.get(code(c.employee_code)) ?? [];
const linesOf = (ctx: Context, c: ContractRow) => ctx.lines.get(c.id) ?? [];
const adjustmentsOf = (ctx: Context, c: ContractRow) => ctx.adjustments.get(c.id) ?? [];

/** 異動是否在這份約的觀察範圍：簽約日起；匯入約只看匯入月之後。 */
function floorDate(ctx: Context, c: ContractRow): string {
  if (c.origin === 'import' && ctx.through) return firstDay(addMonths(ctx.through, 1));
  return c.sign_date ?? firstDay(c.start_month);
}

/** 依異動判斷該月是否有任何一天留停（復職日算上班）。 */
export function onLeave(movements: MovementRow[], month: string): boolean {
  const from = firstDay(month);
  const to = lastDay(month);
  let start: string | null = null;
  for (const m of movements) {
    if (m.movement_type === 'leave_without_pay') start ??= m.movement_date;
    else if (start && ['return_to_work', 'resignation', 'onboarding'].includes(m.movement_type)) {
      // 結束日（不含）：復職日當天算上班
      if (start <= to && m.movement_date > from && m.movement_date > start) return true;
      start = null;
    }
  }
  return !!start && start <= to;
}

function isPaused(ctx: Context, c: ContractRow, month: string, horizon: string): boolean {
  if (adjustmentsOf(ctx, c).some((a) => a.kind === 'leave_clawback' && a.target_month === month)) return true;
  const line = linesOf(ctx, c).find((l) => l.month === month);
  if (line && line.status !== 'makeup_only') return line.status === 'paused';
  if (c.origin === 'import' && ctx.through && month <= ctx.through) return false;
  // 未復職：只算到 horizon，之後假設復職，才算得出預計期滿月
  return month <= horizon && onLeave(movesOf(ctx, c), month);
}

/**
 * 合約實際起算月。接在期滿舊約後面的新約跟著舊約順延後的期滿次月；
 * 已有確認明細的以第一筆明細為準（歷史不移動）。
 */
export function startOf(ctx: Context, c: ContractRow): string {
  const cached = ctx.starts.get(c.id);
  if (cached) return cached;
  const prev = c.previous_contract_id ? ctx.contracts.get(c.previous_contract_id) : undefined;
  let start = c.start_month;
  if (prev?.end_type === 'expired' && (c.origin === 'term_change' || c.origin === 'import')) {
    const first = linesOf(ctx, c).filter((l) => l.status !== 'makeup_only').map((l) => l.month).sort()[0];
    // 匯入的約只有整份都在匯入月之後才跟著移
    if (c.origin === 'import') {
      if (!first && !(ctx.through && c.start_month <= ctx.through)) start = addMonths(endOf(ctx, prev) as string, 1);
    } else start = first ?? addMonths(endOf(ctx, prev) as string, 1);
  }
  ctx.starts.set(c.id, start);
  return start;
}

/** 最後服務月份。期滿結束的約依目前的留停重算那一期的期滿月；其他照登錄值。 */
export function endOf(ctx: Context, c: ContractRow): string | null {
  // 匯入資料可能有「一個月都沒做」的舊約（最後服務月早於起算月），照登錄值
  if (c.end_type !== 'expired' || !c.last_month || c.last_month < c.start_month) return c.last_month;
  const cached = ctx.ends.get(c.id);
  if (cached) return cached;
  const no = Number(c.end_info?.term_no) || 0;
  const terms = computeTerms(ctx, c, c.last_month, no);
  // 舊紀錄沒有期別：取含登錄的最後服務月那一期
  const end = (no ? terms[no - 1] : termAt(terms, c.last_month)).end_month;
  ctx.ends.set(c.id, end);
  return end;
}

/** 期別（含留停順延、自動續約），一路算到涵蓋 until；給 count 則固定算到第 count 期。 */
export function computeTerms(ctx: Context, c: ContractRow, until: string, count = 0): Term[] {
  const length = c.term_years * 12;
  const today = monthOf(ctx.input.today);
  const horizon = until > today ? until : today;
  const terms: Term[] = [];
  let start = startOf(ctx, c);
  let amount = c.monthly_amount;
  for (let no = 1; no <= 100; no++) {
    if (no > 1) amount = renewalAmount(ctx.input.rates, c.region_key, c.term_years, terms[no - 2].start_month, start, amount);
    const paused: string[] = [];
    let month = start;
    let counted = 0;
    for (let guard = 0; guard < 1200; guard++) {
      if (isPaused(ctx, c, month, horizon)) paused.push(month);
      else counted++;
      if (counted >= length) break;
      month = addMonths(month, 1);
    }
    terms.push({ term_no: no, start_month: start, end_month: month, monthly_amount: amount, auto_renewed: no > 1, paused_months: paused });
    if (count ? no >= count : month >= until) break;
    start = addMonths(month, 1);
  }
  return terms;
}

/** 該月所屬期別；超出合約範圍時回最近的一期。 */
function termAt(terms: Term[], month: string): Term {
  return terms.find((t) => month <= t.end_month) ?? terms[terms.length - 1];
}

function termMonthNo(term: Term, month: string): number {
  let n = 0;
  for (let m = term.start_month; m <= month && m <= term.end_month; m = addMonths(m, 1)) if (!term.paused_months.includes(m)) n++;
  return n;
}

export interface Stop {
  date: string;
  term: Term;
  /** 離職日 ≥ 期滿日：本期做滿 */
  completed: boolean;
}

function stopFor(ctx: Context, c: ContractRow, date: string): Stop {
  const terms = computeTerms(ctx, c, monthOf(date));
  const term = terms.find((t) => date <= lastDay(t.end_month)) ?? terms[terms.length - 1];
  return { date, term, completed: date >= lastDay(term.end_month) };
}

/** 讓這份約停發的離職／違約。已結案用結束日；未結案看異動（取消異動就自動恢復）。 */
export function stopOf(ctx: Context, c: ContractRow): Stop | null {
  if (c.end_type === 'resigned' || c.end_type === 'breach') return c.end_date ? stopFor(ctx, c, c.end_date) : null;
  if (c.end_type === 'void') return null;
  const floor = floorDate(ctx, c);
  const resign = movesOf(ctx, c).find((m) => m.movement_type === 'resignation' && m.movement_date >= floor);
  if (!resign) return null;
  const end = c.end_type ? endOf(ctx, c) : null;
  if (end && resign.movement_date > lastDay(end)) return null;
  return stopFor(ctx, c, resign.movement_date);
}

/** 未確認月份是否仍在合約可發範圍。 */
function payable(ctx: Context, c: ContractRow, stop: Stop | null, month: string): boolean {
  if (c.end_type === 'void' || month < startOf(ctx, c)) return false;
  const end = endOf(ctx, c);
  if (end && month > end) return false;
  if (!stop) return true;
  return stop.completed ? month <= stop.term.end_month : month < stop.term.start_month;
}

/** 該月月底所屬門市（依調店異動推）。moved＝簽約後有調店。 */
export function storeAt(ctx: Context, c: ContractRow, month: string): { store: StoreRow | null; store_id: string | null; store_code: string; store_name: string; moved: boolean } {
  const floor = c.origin === 'import' && ctx.through ? lastDay(ctx.through) : floorDate(ctx, c);
  let move: MovementRow | null = null;
  for (const m of movesOf(ctx, c)) {
    if (m.movement_type === 'store_transfer' && m.movement_date > floor && m.movement_date <= lastDay(month)) move = m;
  }
  if (!move) return { store: c.store_id ? (ctx.stores.get(c.store_id) ?? null) : null, store_id: c.store_id, store_code: c.store_code, store_name: c.store_name, moved: false };
  const store = (move.store_id ? ctx.stores.get(move.store_id) : ctx.input.stores.find((s) => s.store_name === move!.new_value)) ?? null;
  return { store, store_id: store?.id ?? move.store_id, store_code: store?.store_code ?? '', store_name: store?.store_name ?? move.new_value ?? '', moved: true };
}

/** 該月月底在合約區以外（含認不出區）→ 要列待處理。 */
function crossRegion(ctx: Context, c: ContractRow, month: string): boolean {
  const at = storeAt(ctx, c, month);
  if (!at.moved) return false;
  const rate = rateAt(ctx.input.rates, lastDay(month));
  if (at.store_code === HQ_STORE_CODE) return c.region_key !== 'north';
  return regionOfStore(at.store, rate).region_key !== c.region_key;
}

/** 跨區暫停從調動生效月的次月起（調動當月照舊約發）：本月與前一個月月底都在合約區以外。 */
function crossHold(ctx: Context, c: ContractRow, month: string): boolean {
  return crossRegion(ctx, c, month) && crossRegion(ctx, c, addMonths(month, -1));
}

/** 目前已登錄的異動中，month 之後有某個月底已回到合約區。 */
function cameBack(ctx: Context, c: ContractRow, month: string): boolean {
  let last = month;
  for (const m of movesOf(ctx, c)) {
    if (m.movement_type === 'store_transfer' && monthOf(m.movement_date) > last) last = monthOf(m.movement_date);
  }
  for (let k = addMonths(month, 1); k <= last; k = addMonths(k, 1)) if (!crossRegion(ctx, c, k)) return true;
  return false;
}

/** 匯入界線以前（起算月起）的調店使人落在合約區以外，且之後沒調回：回傳那筆調店。 */
function importCrossMove(ctx: Context, c: ContractRow): MovementRow | null {
  if (c.origin !== 'import' || !ctx.through) return null;
  const transfers = movesOf(ctx, c).filter((m) => m.movement_type === 'store_transfer' && m.movement_date >= firstDay(c.start_month));
  const before = transfers.filter((m) => m.movement_date <= lastDay(ctx.through!)).pop();
  if (!before) return null;
  const outside = (m: MovementRow) => {
    const store = (m.store_id ? ctx.stores.get(m.store_id) : ctx.input.stores.find((s) => s.store_name === m.new_value)) ?? null;
    if (store?.store_code === HQ_STORE_CODE) return c.region_key !== 'north';
    return regionOfStore(store, rateAt(ctx.input.rates, m.movement_date)).region_key !== c.region_key;
  };
  return outside(before) && outside(transfers[transfers.length - 1]) ? before : null;
}

/** 一份約在某個未確認月份的應發列；沒有東西要列回 null。 */
function draftLine(ctx: Context, c: ContractRow, month: string): DraftLine | null {
  if (c.end_type === 'void') return null;
  const adjust = adjustmentsOf(ctx, c).filter((a) => a.pay_month === month).reduce((s, a) => s + a.amount, 0);
  const hasAdjust = adjustmentsOf(ctx, c).some((a) => a.pay_month === month);
  const stop = stopOf(ctx, c);
  const inRange = payable(ctx, c, stop, month);
  if (!inRange && !hasAdjust) return null;
  const terms = computeTerms(ctx, c, month);
  const term = termAt(terms, month);
  const at = storeAt(ctx, c, month);
  let status: LineRow['status'] = 'makeup_only';
  let base = 0;
  let hold = false;
  const notes: string[] = [];
  if (inRange) {
    status = term.paused_months.includes(month) ? 'paused' : 'pay';
    if (status === 'paused') notes.push('留停不發，期滿順延');
    else if (crossHold(ctx, c, month)) {
      hold = true;
      if (cameBack(ctx, c, month)) notes.push('當月整月在合約區以外，不發');
      else notes.push(c.end_type && c.end_type !== 'expired' ? '已調到合約區以外，本月不發' : '跨區調動未處理，暫不發放');
    } else {
      const override = term.term_no === 1 ? c.schedule_override?.[month] : undefined;
      base = override ?? term.monthly_amount;
      if (crossRegion(ctx, c, month)) notes.push('調動當月照舊約發');
    }
  }
  for (const a of adjustmentsOf(ctx, c)) {
    if (a.pay_month === month) notes.push(`${a.amount > 0 ? '補發' : '扣回'} ${a.target_month} ${money(Math.abs(a.amount))}（${a.reason}）`);
  }
  return {
    month,
    contract_id: c.id,
    employee_code: c.employee_code,
    employee_name: c.employee_name,
    store_id: at.store_id,
    store_code: at.store_code,
    store_name: at.store_name,
    base,
    adjust,
    amount: base + adjust,
    status,
    term_no: term.term_no,
    auto_renewed: term.auto_renewed,
    note: notes.join('；') || null,
    term_years: c.term_years,
    term_month_no: termMonthNo(term, month),
    hold,
  };
}

/** 下一個要確認的月份。 */
export function nextMonth(ctx: Context): string {
  if (ctx.lastConfirmed) return addMonths(ctx.lastConfirmed, 1);
  const starts = ctx.input.contracts.filter((c) => c.end_type !== 'void').map((c) => c.start_month).sort();
  return starts[0] ?? addMonths(monthOf(ctx.input.today), -1);
}

const byStore = (a: LineRow, b: LineRow) => a.store_code.localeCompare(b.store_code) || a.employee_code.localeCompare(b.employee_code);

/** 某月名單：已確認回快照，未確認即時計算。 */
export function monthDraft(input: CalcInput, month: string, context?: Context): MonthDraft {
  const ctx = context ?? buildContext(input);
  const byId = new Map(input.contracts.map((c) => [c.id, c]));
  const confirmed = isConfirmed(ctx, month);
  let lines: DraftLine[];
  if (confirmed) {
    lines = input.lines.filter((l) => l.month === month).map((l) => {
      const c = byId.get(l.contract_id);
      const no = c ? termMonthNo(termAt(computeTerms(ctx, c, month), month), month) : 0;
      return { ...l, term_years: c?.term_years ?? 1, term_month_no: no, hold: false };
    });
  } else {
    lines = input.contracts.map((c) => draftLine(ctx, c, month)).filter((l): l is DraftLine => !!l);
  }
  lines.sort(byStore);
  const blockers: string[] = [];
  const next = nextMonth(ctx);
  const state: MonthDraft['state'] = confirmed ? 'confirmed' : month >= monthOf(input.today) ? 'future' : 'draft';
  if (confirmed) blockers.push('這個月份已經確認');
  else {
    if (month !== next) blockers.push(`要依順序確認，請先確認 ${next}`);
    if (state === 'future') blockers.push('服務月份還沒結束，下個月 1 號起才能確認');
    for (const p of pendingItems(input, month, ctx)) if (p.blocking) blockers.push(`${p.employee_name}（${p.employee_code}）：${p.message}`);
    for (const [employee, list] of Array.from(group(lines, (l) => code(l.employee_code)))) {
      const sum = list.reduce((s, l) => s + l.amount, 0);
      if (sum < 0 || list.some((l) => l.amount < 0)) blockers.push(`${list[0].employee_name}（${employee}）本月實發為負數，請把扣回拆到其他月份`);
    }
  }
  return {
    month,
    state,
    pay_date: payDate(month),
    can_confirm: blockers.length === 0,
    blockers,
    people: new Set(lines.filter((l) => l.amount > 0).map((l) => code(l.employee_code))).size,
    total: lines.reduce((s, l) => s + l.amount, 0),
    lines,
    renewed: lines.filter((l) => l.auto_renewed && l.status === 'pay' && l.term_month_no === 1),
  };
}

/** 各服務月份已確認發放淨額；併在別月的補扣歸回對應的服務月份。 */
function netByMonth(ctx: Context, c: ContractRow): Map<string, number> {
  const sums = new Map<string, number>();
  const add = (m: string, v: number) => sums.set(m, (sums.get(m) ?? 0) + v);
  const paidMonths = new Set<string>();
  const applied = adjustmentsOf(ctx, c);
  for (const l of linesOf(ctx, c)) {
    paidMonths.add(l.month);
    add(l.month, l.amount - applied.filter((a) => a.pay_month === l.month).reduce((s, a) => s + a.amount, 0));
  }
  for (const a of applied) if (paidMonths.has(a.pay_month)) add(a.target_month, a.amount);
  return sums;
}

/** 某服務月份的實發淨額；沒有發放紀錄回 null。 */
export function netPaid(ctx: Context, c: ContractRow, month: string): number | null {
  return netByMonth(ctx, c).get(month) ?? null;
}

/** 某期已確認發放淨額。 */
function termNet(ctx: Context, c: ContractRow, term: Term): RefundMonth[] {
  const inTerm = (m: string) => (term.term_no === 1 || m >= term.start_month) && m <= term.end_month;
  return Array.from(netByMonth(ctx, c), ([month, amount]) => ({ month, amount }))
    .filter((r) => inTerm(r.month))
    .sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * 離職／違約終止日的檢查。離職只認簽約日起第一筆離職紀錄（與停發同一筆）；
 * 違約日不可早於簽約日、不可是未來、不可晚於離職日。
 */
export function stopDateErrors(ctx: Context, c: ContractRow, type: 'resigned' | 'breach', date: string): string[] {
  const floor = c.sign_date ?? firstDay(c.start_month);
  const resigned = stopOf(ctx, c)?.date
    ?? movesOf(ctx, c).find((m) => m.movement_type === 'resignation' && m.movement_date >= floor)?.movement_date;
  if (type === 'resigned') {
    if (!resigned) return ['人員異動沒有這位藥師的離職紀錄，請先登錄離職'];
    return date === resigned ? [] : [`離職日要與人員異動一致（${resigned}）`];
  }
  const errors: string[] = [];
  if (date < floor) errors.push(`違約終止日不可早於簽約日／起算日 ${floor}`);
  if (date > ctx.input.today) errors.push('違約終止日不可是未來日期');
  if (resigned && date > resigned) errors.push(`${resigned} 已離職，違約終止日不可晚於離職日`);
  return errors;
}

/** 終止試算。離職／違約退「該期已確認淨額」；改約、期滿不退。 */
export function endPreview(
  input: CalcInput,
  contractId: string,
  opts: { type: Exclude<EndType, 'void'>; endDate: string; newStartMonth?: string },
  context?: Context,
): EndPreview {
  const ctx = context ?? buildContext(input);
  const c = input.contracts.find((x) => x.id === contractId);
  if (!c) throw new Error('找不到合約');
  const stop = stopFor(ctx, c, opts.endDate);
  const term = stop.term;
  const refundable = (opts.type === 'resigned' || opts.type === 'breach') && !stop.completed;
  const detail = termNet(ctx, c, term);
  let last: string;
  if (opts.type === 'converted') last = addMonths(opts.newStartMonth ?? monthOf(opts.endDate), -1);
  else if (opts.type === 'expired' || stop.completed) last = term.end_month;
  else {
    // 最後服務月：前一期期滿月，或本期最後一個已確認月
    last = addMonths(term.start_month, -1);
    for (const l of linesOf(ctx, c)) if (l.status !== 'makeup_only' && l.month >= term.start_month && l.month <= term.end_month && l.month > last) last = l.month;
  }
  return {
    term_no: term.term_no,
    term_start: term.start_month,
    term_end: term.end_month,
    completed: stop.completed,
    last_month: last,
    refund_amount: refundable ? Math.max(0, detail.reduce((s, d) => s + d.amount, 0)) : 0,
    detail,
  };
}

/** 待處理清單。month＝檢查到哪個服務月份（預設下一個要確認的月份）。 */
export function pendingItems(input: CalcInput, month?: string, context?: Context): PendingItem[] {
  const ctx = context ?? buildContext(input);
  const until = month ?? nextMonth(ctx);
  const items: PendingItem[] = [];
  const push = (c: ContractRow, item: Omit<PendingItem, 'contract_id' | 'employee_code' | 'employee_name'>) =>
    items.push({ contract_id: c.id, employee_code: c.employee_code, employee_name: c.employee_name, ...item });
  const live = input.contracts.filter((c) => c.end_type !== 'void');

  for (const c of live) {
    const stop = stopOf(ctx, c);
    if (!c.end_type) {
      if (stop) {
        const refund = endPreview(input, c.id, { type: 'resigned', endDate: stop.date }, ctx).refund_amount;
        push(c, {
          type: 'resigned', blocking: false, month: monthOf(stop.date), refund_amount: refund,
          message: stop.completed ? `${stop.date} 離職，本期已做滿，請結案（不用退）` : `${stop.date} 離職，本期停發，請結案並處理退款 ${money(refund)} 元`,
        });
      }
      if (c.origin === 'import' && ctx.through) {
        const old = movesOf(ctx, c).find((m) => m.movement_type === 'resignation' && m.movement_date >= firstDay(c.start_month) && m.movement_date <= lastDay(ctx.through!));
        if (old) push(c, { type: 'import_resigned', blocking: false, month: monthOf(old.movement_date), message: `異動紀錄有 ${old.movement_date} 離職（匯入月份以前），但合約仍進行中，請確認` });
      }
      const moved = importCrossMove(ctx, c);
      if (moved) {
        push(c, {
          type: 'import_cross_region', blocking: false, month: monthOf(moved.movement_date),
          message: `${moved.movement_date} 調到合約區以外的門市（${moved.new_value ?? ''}），在匯入月份以前，系統照發不停發；請確認公司是否同意，不同意請改約或違約終止`,
        });
      }
    } else if (stop || c.end_type === 'resigned' || c.end_type === 'breach') {
      for (const a of adjustmentsOf(ctx, c)) {
        if (a.amount < 0 && !isConfirmed(ctx, a.pay_month)) push(c, { type: 'clawback_after_end', blocking: false, month: a.pay_month, message: `合約已結束仍有未併入的扣回 ${money(-a.amount)} 元，請確認沒有和退款重複` });
      }
    }
    // 跨區：進行中的約，以及已登錄期滿但還有月份沒確認的約
    if (!c.end_type || c.end_type === 'expired') {
      let noticed = false;
      const end = endOf(ctx, c);
      for (let m = startOf(ctx, c); m <= until; m = addMonths(m, 1)) {
        if (isConfirmed(ctx, m) || !payable(ctx, c, stop, m) || !crossRegion(ctx, c, m)) continue;
        const where = `調到合約區以外的門市（${storeAt(ctx, c, m).store_name}）`;
        if (cameBack(ctx, c, m)) {
          if (!noticed) push(c, { type: 'cross_returned', blocking: false, month: m, message: `${m} 曾${where}、之後已調回；調動當月與調回後照舊約發，整月在外的月份不發` });
          noticed = true;
          continue;
        }
        // 已登錄期滿：之後沒有會暫停的月份（調動當月就是最後服務月）就不用處理
        if (end && c.end_type) {
          let held = false;
          for (let k = m; k <= end && !held; k = addMonths(k, 1)) held = !isConfirmed(ctx, k) && payable(ctx, c, stop, k) && crossHold(ctx, c, k);
          if (!held) break;
        }
        const leave = computeTerms(ctx, c, m).some((t) => t.paused_months.includes(m));
        const effect = crossHold(ctx, c, m) ? `${m} 起${where}，暫不發放` : `${m} ${where}，當月${leave ? '留停不發' : '照舊約發'}，次月起暫不發放`;
        push(c, c.end_type
          ? { type: 'cross_region', blocking: true, month: m, needs_reopen: true, message: `${effect}；這份約已登錄期滿不續約／改年限，請先撤銷終止（有新約要先作廢），再選擇公司同意改約或違約終止` }
          : { type: 'cross_region', blocking: true, month: m, message: `${effect}；請選擇公司同意改約或違約終止` });
        break;
      }
    }
    if (c.end_type === 'expired') {
      if (stop && !stop.completed) {
        push(c, { type: 'mismatch', blocking: false, month: monthOf(stop.date), message: `期滿結束已登錄，但 ${stop.date} 離職時本期尚未做滿、已停發；請撤銷終止（有新約先作廢）後改用離職終止` });
      }
      // 留停讓期滿順延到已經確認、但沒有發這份約的月份
      const end = endOf(ctx, c) as string;
      for (let m = addMonths(c.last_month as string, 1); m <= end && isConfirmed(ctx, m); m = addMonths(m, 1)) {
        if (linesOf(ctx, c).some((l) => l.month === m) || adjustmentsOf(ctx, c).some((a) => a.kind === 'makeup' && a.target_month === m)) continue;
        if (payable(ctx, c, stop, m)) push(c, { type: 'mismatch', blocking: false, month: m, message: `${m} 是留停順延的月份，確認時沒有發放，如需補發請新增補發` });
      }
    }
    // 事後補登：已確認（系統）月份和目前異動不一致，只提示
    for (const l of linesOf(ctx, c)) {
      if (ctx.through && l.month <= ctx.through) continue;
      const clawed = adjustmentsOf(ctx, c).some((a) => a.kind === 'leave_clawback' && a.target_month === l.month);
      const leave = onLeave(movesOf(ctx, c), l.month);
      if (l.status === 'pay' && l.base > 0 && leave && !clawed) push(c, { type: 'mismatch', blocking: false, month: l.month, message: `${l.month} 已發放，但事後登錄了留停，如需扣回請新增「留停扣回」` });
      else if (l.status === 'paused' && !leave) push(c, { type: 'mismatch', blocking: false, month: l.month, message: `${l.month} 以留停未發，但留停紀錄已不存在，如需補發請新增補發` });
      else if (l.status === 'pay' && l.base > 0 && stop && l.month > monthOf(stop.date)) push(c, { type: 'mismatch', blocking: false, month: l.month, message: `${l.month} 已發放，但離職日是 ${stop.date}` });
      else if (l.status === 'pay' && l.base > 0 && crossHold(ctx, c, l.month)) {
        // 本期已發會整筆列入退款（離職／違約），不重複提示
        const refunded = !!stop && !stop.completed && l.month >= stop.term.start_month;
        const back = adjustmentsOf(ctx, c).some((a) => (a.kind === 'clawback' || a.kind === 'leave_clawback') && a.target_month === l.month);
        if (!refunded && !back) push(c, { type: 'mismatch', blocking: false, month: l.month, message: `${l.month} 已發放，但依目前的人員異動，當月整月在合約區以外、應暫停不發；如需扣回請新增扣回` });
      }
    }
  }

  // 合約起訖矛盾：同一人同一個未確認月份有兩份約可發
  for (const list of Array.from(group(live, (c) => code(c.employee_code)).values())) {
    if (list.length < 2) continue;
    const stops = list.map((c) => stopOf(ctx, c));
    for (let m = nextMonth(ctx); m <= until; m = addMonths(m, 1)) {
      const hit = list.filter((c, i) => payable(ctx, c, stops[i], m));
      if (hit.length > 1) {
        push(hit[hit.length - 1], { type: 'conflict', blocking: true, month: m, message: `${m} 同時有兩份合約可發放，請作廢或終止其中一份` });
        break;
      }
    }
  }
  return items;
}

/** 合約摘要（以下一個要確認的月份為基準；asOf 可指定）。 */
export function contractSummary(input: CalcInput, c: ContractRow, context?: Context, asOf?: string): ContractSummary {
  const ctx = context ?? buildContext(input);
  let month = asOf ?? nextMonth(ctx);
  const start = startOf(ctx, c);
  const end = endOf(ctx, c);
  if (month < start) month = start;
  if (end && c.end_type && month > end) month = end < start ? start : end;
  const stop = stopOf(ctx, c);
  if (stop && month > stop.term.end_month) month = stop.term.end_month;
  const term = termAt(computeTerms(ctx, c, month), month);
  const before = (asOf ?? nextMonth(ctx)) < start;
  const status: ContractSummary['status'] = c.end_type ? 'ended' : stop ? 'stopping' : before ? 'upcoming' : term.paused_months.includes(month) ? 'paused' : 'active';
  return {
    contract_id: c.id,
    status,
    term_no: term.term_no,
    term_month_no: termMonthNo(term, month),
    term_start: term.start_month,
    due_month: term.end_month,
    monthly_amount: term.monthly_amount,
    paid_total: linesOf(ctx, c).reduce((s, l) => s + l.amount, 0),
  };
}

/** 明細頁逐月時間軸：已確認取快照，之後預排到目前這一期期滿。 */
export function contractSchedule(input: CalcInput, c: ContractRow, context?: Context): ScheduleMonth[] {
  const ctx = context ?? buildContext(input);
  const rows: ScheduleMonth[] = linesOf(ctx, c).map((l) => ({ month: l.month, term_no: l.term_no, confirmed: true, status: l.status, base: l.base, adjust: l.adjust, amount: l.amount }));
  let end = contractSummary(input, c, ctx).due_month;
  if (c.end_type && c.last_month) end = endOf(ctx, c) as string;
  for (const a of adjustmentsOf(ctx, c)) if (a.pay_month > end) end = a.pay_month;
  for (let m = startOf(ctx, c); m <= end; m = addMonths(m, 1)) {
    if (isConfirmed(ctx, m)) continue;
    const l = draftLine(ctx, c, m);
    if (l) rows.push({ month: m, term_no: l.term_no, confirmed: false, status: l.status, base: l.base, adjust: l.adjust, amount: l.amount });
  }
  return rows.sort((a, b) => a.month.localeCompare(b.month));
}

/** 新約起始月必須晚於舊約最後一個月，且一人只能一份進行中。endingId＝同一筆交易要結束的舊約。 */
export function newContractError(contracts: ContractRow[], employeeCode: string, startMonth: string, endingId?: string, ctx?: Context): string | null {
  for (const c of contracts) {
    if (code(c.employee_code) !== code(employeeCode) || c.end_type === 'void' || c.id === endingId) continue;
    if (!c.end_type) return '這位藥師已有進行中的合約';
    const end = ctx ? endOf(ctx, c) : c.last_month;
    if (end && startMonth <= end) return `新約起算月必須晚於舊約最後一個月（${end}）`;
  }
  return null;
}

export interface ExportRow {
  store_code: string;
  month: string;
  employee_code: string;
  employee_name: string;
  amount: number;
  note: string;
}

/** 匯出列（已確認月份的快照）；金額 0 不列，不加總計列。 */
export function exportRows(lines: LineRow[], month: string): ExportRow[] {
  // 加盟店藥師（FKF）不列入匯出
  return lines.filter((l) => l.month === month && l.amount !== 0 && !isFranchisePharmacist(l.employee_code)).sort(byStore).map((l) => ({
    store_code: l.store_code, month: l.month, employee_code: l.employee_code, employee_name: l.employee_name, amount: l.amount, note: l.note ?? '',
  }));
}
