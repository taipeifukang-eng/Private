// 藥師服務保證金 API 的資料讀寫與各動作（app/api/workspace/pharmacist-guarantee 呼叫）。
// 權限只認角色權限集合（管理員沒勾碼一樣 403）；金額一律由 calc.ts／rates.ts 重算後交給資料庫函式，不信任前端。
import { randomUUID } from "node:crypto";
import * as XLSX from "xlsx";
import { checked, respond, WorkspaceError, type Context } from "@/lib/workspace/server";
import { pharmacistGuaranteeCaps } from "./access";
import {
  blankUnknownEndDates, missingRefundChoices, body, extensionOf, importPayload, isOwnUpload, isUploadPath, MAX_FILE_BYTES, parseAdjustBody, parseConfirmBody,
  parseContractBody, parseEndBody, parseId, parseImportOptions, parseMonth, parsePatchBody, parseRateBody, parseReason,
  parseStepBody, parseUploadBody, parseVersion, PgHttpError, rpcError, sniffFile, STALE,
} from "./api-rules";
import {
  addMonths, buildContext, contractSchedule, contractSummary, computeTerms, endPreview, exportRows, firstDay, lastDay, monthDraft,
  monthOf, netPaid, newContractError, nextMonth, noticeDeadline, pendingItems, quoteContract, rateAt, regionOfStore, startOf, stopDateErrors, stopOf, storeAt, endOf,
  taiwanToday, type Context as Calc,
} from "./calc";
import { parseGuaranteeWorkbook } from "./import-parse";
import type { AdjustmentRow, CalcInput, ContractRow, LineRow, MovementRow, RateRow, RefundRow, RunRow, StoreRow } from "./types";
import type {
  PgAdjustment, PgContractDetail, PgContractItem, PgEmployee, PgEndPreview, PgImportPreview, PgOverview, PgPending, PgQuote,
  PgRate, PgRefund, PgRun,
} from "./wire";

const BUCKET = "pharmacist-guarantee-files";
const PAGE = 500;
const MOVEMENT_TYPES = ["leave_without_pay", "return_to_work", "resignation", "onboarding", "store_transfer"];
const PHARMACIST_FILTER = "is_pharmacist.eq.true,current_position.ilike.%藥師%,position.ilike.%藥師%";
const table = (ctx: Context, name: string) => ctx.admin.from(`pharmacist_guarantee_${name}`);

/** Supabase 一次最多回 1000 列：所有列表都分頁讀完（排序欄位必須能唯一定序）。 */
async function all<T = any>(query: () => any): Promise<T[]> {
  const out: T[] = [];
  for (let start = 0; ; start += PAGE) {
    const rows = checked(await query().range(start, start + PAGE - 1)) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
const chunks = <T,>(list: T[], n = 100) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const upper = (s: string) => String(s ?? "").trim().toUpperCase();

export function caps(ctx: Context, need: "view" | "edit" | "confirm" | "admin") {
  const c = pharmacistGuaranteeCaps(ctx.permissions);
  if (!c[need]) {
    const what = { view: "檢視", edit: "合約編輯", confirm: "確認每月名單", admin: "管理" }[need];
    throw new WorkspaceError(403, `沒有藥師服務保證金的${what}權限`);
  }
  return c;
}

async function profileNames(ctx: Context, ids: (string | null | undefined)[]) {
  const names = new Map<string, string>();
  for (const part of chunks(Array.from(new Set(ids.filter(Boolean) as string[])))) {
    const rows = (checked(await ctx.admin.from("profiles").select("id,full_name").in("id", part)) || []) as any[];
    for (const p of rows) if (p.full_name) names.set(p.id, p.full_name);
  }
  return names;
}

async function loadState(ctx: Context) {
  return checked(await table(ctx, "state").select("row_version,imported_through").eq("id", 1).single()) as { row_version: number; imported_through: string | null };
}
const loadStores = (ctx: Context) => all<StoreRow>(() => ctx.admin.from("stores").select("id,store_code,store_name,short_name,address").order("id"));
const loadRates = (ctx: Context) => all<RateRow>(() => table(ctx, "rates").select("*").order("effective_from"));
async function loadMovements(ctx: Context, codes: string[]) {
  const out: MovementRow[] = [];
  for (const part of chunks(Array.from(new Set(codes))))
    out.push(...(await all<MovementRow>(() => ctx.admin.from("employee_movement_history")
      .select("id,employee_code,movement_type,movement_date,store_id,old_value,new_value,created_at")
      .in("employee_code", part).in("movement_type", MOVEMENT_TYPES).order("movement_date").order("id"))));
  return out;
}

/** 版本要先讀：之後若有人寫入，客戶端拿到的是舊版本，下一次寫入會 409。 */
async function load(ctx: Context) {
  const state = await loadState(ctx);
  const [contracts, rates, runs, lines, adjustments, refunds, stores] = await Promise.all([
    all<ContractRow>(() => table(ctx, "contracts").select("*").order("start_month").order("id")),
    loadRates(ctx),
    all<RunRow>(() => table(ctx, "runs").select("*").order("month")),
    all<LineRow>(() => table(ctx, "lines").select("*").order("month").order("contract_id")),
    all<AdjustmentRow>(() => table(ctx, "adjustments").select("*").order("created_at").order("id")),
    all<RefundRow>(() => table(ctx, "refunds").select("*").order("created_at").order("id")),
    loadStores(ctx),
  ]);
  const movements = await loadMovements(ctx, contracts.map((c) => c.employee_code));
  const input: CalcInput = { contracts, rates, runs, lines, adjustments, refunds, stores, movements, today: taiwanToday(), imported_through: state.imported_through };
  return { version: state.row_version, input, calc: buildContext(input) };
}
type Data = Awaited<ReturnType<typeof load>>;

async function rpc(ctx: Context, fn: string, version: number, args: Record<string, unknown> = {}) {
  const res = await ctx.admin.rpc(`workspace_pg_${fn}`, { p_actor: ctx.user.id, p_expected_version: version, ...args });
  if (res.error) {
    const e = rpcError(res.error.message);
    if (e.status >= 500) console.error("[workspace/pharmacist-guarantee] rpc failed:", fn, res.error.message);
    throw e;
  }
  return (res.data || {}) as any;
}
const done = (r: any, extra: Record<string, unknown> = {}) => respond({ success: true, version: r.version, ...(r.id ? { id: r.id } : {}), ...extra });
function findContract(d: Data, id: string) {
  const c = d.input.contracts.find((x) => x.id === id);
  if (!c) throw new PgHttpError(404, "找不到這份合約");
  return c;
}

// ---------------------------------------------------------------------------------------------------------------- 讀取

function contractItem(d: Data, c: ContractRow): PgContractItem {
  const s = contractSummary(d.input, c, d.calc);
  // 起算月與最後服務月用目前算出來的（期滿後留停會順延）
  const last = endOf(d.calc, c);
  const at = storeAt(d.calc, c, c.end_type && last ? last : nextMonth(d.calc));
  const rate = rateAt(d.input.rates, d.input.today) ?? d.input.rates[0];
  const { contract_id: _ignored, monthly_amount: current, ...summary } = s;
  return {
    ...c,
    start_month: startOf(d.calc, c),
    last_month: last,
    ...summary,
    current_amount: current,
    region_name: rate?.regions.find((r) => r.key === c.region_key)?.name ?? c.region_key,
    current_store_code: at.store_code,
    current_store_name: at.store_name,
    needs_end_date: (c.end_type === "resigned" || c.end_type === "breach") && !c.end_date,
  };
}
function refundItem(d: Data, r: RefundRow, names: Map<string, string>): PgRefund {
  const c = d.input.contracts.find((x) => x.id === r.contract_id);
  return {
    ...r,
    employee_code: c?.employee_code ?? "",
    employee_name: c?.employee_name ?? "",
    store_code: c?.store_code ?? "",
    store_name: c?.store_name ?? "",
    end_type: c?.end_type ?? null,
    end_date: c?.end_date ?? null,
    confirmed_by_name: (r.confirmed_by && names.get(r.confirmed_by)) || null,
    collected_by_name: (r.collected_by && names.get(r.collected_by)) || null,
  };
}
function adjustmentItem(d: Data, a: AdjustmentRow, names: Map<string, string>): PgAdjustment {
  return {
    ...a,
    employee_name: d.input.contracts.find((x) => x.id === a.contract_id)?.employee_name ?? "",
    created_by_name: (a.created_by && names.get(a.created_by)) || null,
    locked: a.applied || (!!d.calc.lastConfirmed && a.pay_month <= d.calc.lastConfirmed),
  };
}
const actorIds = (d: Data) => [
  ...(d.input.runs ?? []).map((r) => r.confirmed_by),
  ...(d.input.refunds ?? []).flatMap((r) => [r.confirmed_by, r.collected_by]),
  ...d.input.adjustments.map((a) => a.created_by),
];

export async function getOverview(ctx: Context, url: URL) {
  const c = caps(ctx, "view");
  const d = await load(ctx);
  const next = nextMonth(d.calc);
  const raw = url.searchParams.get("month");
  const month = raw ? parseMonth(raw) : next;
  if (month > addMonths(next, 120)) throw new PgHttpError(400, "月份太遠，請選十年內的月份");
  const names = await profileNames(ctx, actorIds(d));
  const runs: PgRun[] = (d.input.runs ?? []).map((r) => ({
    month: r.month, source: r.source, people: r.people, total: r.total, confirmed_at: r.confirmed_at ?? null,
    confirmed_by_name: (r.confirmed_by && names.get(r.confirmed_by)) || null,
  }));
  const draft = monthDraft(d.input, month, d.calc);
  const live = d.input.contracts.filter((x) => x.end_type !== "void");
  const contracts = d.input.contracts.map((x) => contractItem(d, x));
  const last = runs[runs.length - 1];
  const rateRows = d.input.rates;
  const frozen = last ? lastDay(last.month) : null;
  const rates: PgRate[] = rateRows.map((r) => {
    const inUse = live.some((x) => x.rate_id === r.id);
    return { ...r, in_use: inUse, locked: inUse || (!!frozen && r.effective_from <= frozen) };
  });
  const pending: PgPending[] = [
    ...pendingItems(d.input, undefined, d.calc),
    ...contracts.filter((x) => x.needs_end_date).map((x) => ({
      type: "missing_end_date" as const, blocking: false, contract_id: x.id, employee_code: x.employee_code, employee_name: x.employee_name,
      month: x.last_month ?? x.start_month, message: "離職日還沒填，請在合約明細補填",
    })),
  ];
  const out: PgOverview = {
    version: d.version,
    caps: c,
    today: d.input.today,
    importedThrough: d.input.imported_through ?? null,
    lastConfirmed: d.calc.lastConfirmed,
    nextMonth: next,
    isEmpty: !live.length && !runs.length,
    month: {
      month, state: draft.state, payDate: draft.pay_date, canConfirm: draft.can_confirm && live.length > 0,
      blockers: live.length ? draft.blockers : [...draft.blockers, "還沒有任何合約"],
      people: draft.people, total: draft.total, lines: draft.lines, renewed: draft.renewed,
      run: runs.find((r) => r.month === month) ?? null,
      canUnlock: !!last && last.month === month && last.source === "system",
    },
    runs,
    contracts,
    pending,
    refunds: (d.input.refunds ?? []).map((r) => refundItem(d, r, names)),
    adjustments: d.input.adjustments.map((a) => adjustmentItem(d, a, names)),
    rates,
  };
  return respond(out);
}

export async function getContract(ctx: Context, id: string) {
  caps(ctx, "view");
  parseId(id, "合約");
  const d = await load(ctx);
  const c = findContract(d, id);
  const events = await all<any>(() => table(ctx, "events").select("*").eq("contract_id", id).order("id"));
  const names = await profileNames(ctx, [...actorIds(d), ...events.map((e) => e.actor)]);
  const item = contractItem(d, c);
  const refund = (d.input.refunds ?? []).find((r) => r.contract_id === id);
  const out: PgContractDetail = {
    version: d.version,
    contract: item,
    terms: computeTerms(d.calc, c, item.due_month),
    schedule: c.end_type === "void" ? [] : contractSchedule(d.input, c, d.calc),
    adjustments: d.input.adjustments.filter((a) => a.contract_id === id).map((a) => adjustmentItem(d, a, names)),
    refund: refund ? refundItem(d, refund, names) : null,
    events: events.map((e) => ({ ...e, actor_name: names.get(e.actor) ?? null })),
    others: d.input.contracts
      .filter((x) => x.employee_code === c.employee_code && x.id !== id)
      .map((x) => ({ id: x.id, start_month: startOf(d.calc, x), last_month: endOf(d.calc, x), term_years: x.term_years, end_type: x.end_type, origin: x.origin, previous_contract_id: x.previous_contract_id })),
  };
  return respond(out);
}

export async function getEmployees(ctx: Context, url: URL) {
  caps(ctx, "edit");
  // 會組進 PostgREST 的 or 條件，拿掉有語法意義的字元
  const q = (url.searchParams.get("q") || "").replace(/[,()%*\\"]/g, "").trim().slice(0, 30);
  if (!q) return respond({ employees: [] });
  const rows = (checked(await ctx.admin.from("store_employees").select("employee_code,employee_name,store_id")
    .eq("is_active", true).or(`employee_code.ilike.%${q}%,employee_name.ilike.%${q}%`).or(PHARMACIST_FILTER)
    .order("employee_code").order("id").limit(50)) || []) as any[];
  const [stores, rates] = await Promise.all([loadStores(ctx), loadRates(ctx)]);
  const codes = Array.from(new Set(rows.map((r) => upper(r.employee_code)).filter(Boolean)));
  const open = codes.length ? (checked(await table(ctx, "contracts").select("employee_code").is("end_type", null).in("employee_code", codes)) as any[]) : [];
  const busy = new Set(open.map((r) => r.employee_code));
  const rate = rateAt(rates, taiwanToday());
  const seen = new Set<string>();
  const employees: PgEmployee[] = [];
  for (const r of rows) {
    const code = upper(r.employee_code);
    const store = stores.find((s) => s.id === r.store_id);
    if (!code || !store || seen.has(`${code}|${store.id}`)) continue;
    seen.add(`${code}|${store.id}`);
    const region = regionOfStore(store, rate);
    const reason = busy.has(code) ? "已有進行中的合約" : region.reason;
    employees.push({
      employee_code: code, employee_name: r.employee_name ?? "", store_id: store.id, store_code: store.store_code, store_name: store.store_name,
      county: region.county, region_key: region.region_key, region_name: rate?.regions.find((x) => x.key === region.region_key)?.name ?? null,
      eligible: !reason, reason,
    });
  }
  return respond({ employees });
}

// ---------------------------------------------------------------------------------------------------------------- 簽約試算

type ContractBody = ReturnType<typeof parseContractBody>;
type QuoteResult = { quote: PgQuote; employeeName: string };

/** 在職藥師＋簽約當時門市 → 金額表試算。endingId＝同一筆要結束的舊約；startMonth＝改年限的固定起算月。 */
async function quoteFor(ctx: Context, d: Data, b: ContractBody, opts: { endingId?: string; startMonth?: string } = {}): Promise<QuoteResult> {
  const rows = (checked(await ctx.admin.from("store_employees").select("employee_name,store_id")
    .eq("employee_code", b.employee_code).eq("is_active", true).or(PHARMACIST_FILTER).order("id")) || []) as any[];
  const errors: string[] = [];
  const warnings: string[] = [];
  const storeIds = Array.from(new Set(rows.map((r) => r.store_id).filter(Boolean))) as string[];
  let store: StoreRow | null = null;
  if (!rows.length) errors.push("找不到這位在職藥師");
  else {
    // 簽約日之後有調店：金額看簽約當時的門市（第一筆之後調店的原門市）
    const moves = await loadMovements(ctx, [b.employee_code]);
    const later = moves.find((m) => m.movement_type === "store_transfer" && m.movement_date > b.sign_date);
    if (later) {
      store = d.input.stores.find((s) => s.store_name === later.old_value) ?? null;
      if (!store) errors.push("簽約日之後有調店，但找不到簽約當時的門市，請確認人員異動紀錄");
      else warnings.push(`簽約日之後有調店，以簽約當時門市「${store.store_name}」計算`);
    } else if (b.store_id) {
      if (!storeIds.includes(b.store_id)) errors.push("這位藥師目前不在所選門市");
      else store = d.input.stores.find((s) => s.id === b.store_id) ?? null;
    } else if (storeIds.length > 1) errors.push("這位藥師掛在多間門市，請指定簽約門市");
    else store = d.input.stores.find((s) => s.id === storeIds[0]) ?? null;
  }
  const q = quoteContract({ signDate: b.sign_date, termYears: b.term_years, store, rates: d.input.rates, exception: b.exception });
  if (!errors.length) errors.push(...q.errors);
  const start = errors.length ? null : (opts.startMonth ?? q.start_month);
  if (start) {
    const e = newContractError(d.input.contracts, b.employee_code, start, opts.endingId, d.calc);
    if (e) errors.push(e);
    if (d.calc.lastConfirmed && start <= d.calc.lastConfirmed)
      warnings.push(`起算月 ${start} 已在確認過的月份內，${d.calc.lastConfirmed} 以前要用補發處理`);
  }
  const rate = rateAt(d.input.rates, b.sign_date);
  return {
    employeeName: rows[0]?.employee_name ?? "",
    quote: {
      ...q,
      ok: !errors.length,
      errors,
      start_month: start ?? q.start_month,
      end_month: start ? addMonths(start, b.term_years * 12 - 1) : q.end_month,
      region_name: rate?.regions.find((r) => r.key === q.region_key)?.name ?? null,
      store_id: store?.id ?? null,
      store_code: store?.store_code ?? null,
      store_name: store?.store_name ?? null,
      warnings,
    },
  };
}
const contractPayload = (b: ContractBody, q: QuoteResult) => ({
  employee_code: b.employee_code, employee_name: q.employeeName, store_id: q.quote.store_id, store_code: q.quote.store_code, store_name: q.quote.store_name,
  region_key: q.quote.region_key, term_years: b.term_years, sign_date: b.sign_date, start_month: q.quote.start_month,
  monthly_amount: q.quote.monthly_amount, rate_id: q.quote.rate_id, exception: b.exception, file_path: b.file_path, note: b.note,
});
/**
 * 合約只能掛自己上傳的檔案（或原本就掛著的那一個），避免指到別人的檔案。
 * 檔案是前端直傳儲存桶、沒經過伺服器，新掛上時在這裡驗檔頭，內容不符就刪掉。
 */
async function checkFilePath(ctx: Context, path: string | null | undefined, current?: string | null) {
  if (!path || path === current) return;
  if (!isOwnUpload(path, ctx.user.id)) throw new PgHttpError(400, "檔案路徑不正確，請重新上傳");
  const file = await ctx.admin.storage.from(BUCKET).download(path);
  if (file.error) throw new PgHttpError(400, "找不到上傳的檔案，請重新上傳");
  const type = sniffFile(new Uint8Array(await file.data.slice(0, 16).arrayBuffer()));
  if (!type || !path.endsWith(`.${extensionOf(type)}`)) {
    await ctx.admin.storage.from(BUCKET).remove([path]);
    throw new PgHttpError(400, "檔案內容不是支援的 PDF 或圖片，請重新上傳");
  }
}

export async function postQuote(ctx: Context, raw: unknown) {
  caps(ctx, "edit");
  const b = parseContractBody(raw);
  const d = await load(ctx);
  return respond((await quoteFor(ctx, d, b)).quote);
}

export async function postContract(ctx: Context, raw: unknown) {
  caps(ctx, "edit");
  const version = parseVersion(body(raw).version);
  const b = parseContractBody(raw);
  await checkFilePath(ctx, b.file_path);
  const d = await load(ctx);
  if (d.version !== version) throw new PgHttpError(409, STALE);
  const q = await quoteFor(ctx, d, b);
  if (!q.quote.ok) throw new PgHttpError(400, q.quote.errors.join("；"));
  return done(await rpc(ctx, "contract_create", version, { p_contract: contractPayload(b, q) }));
}

export async function patchContract(ctx: Context, id: string, raw: unknown) {
  caps(ctx, "edit");
  parseId(id, "合約");
  const { version, patch } = parsePatchBody(raw);
  if (patch.file_path) {
    const row = checked(await table(ctx, "contracts").select("file_path").eq("id", id).maybeSingle()) as any;
    await checkFilePath(ctx, patch.file_path, row?.file_path);
  }
  return done(await rpc(ctx, "contract_update", version, { p_id: id, p_patch: patch }));
}

// ---------------------------------------------------------------------------------------------------------------- 終止

async function planEnd(ctx: Context, d: Data, id: string, raw: unknown) {
  const b = parseEndBody(raw);
  const c = findContract(d, id);
  if (c.end_type) throw new PgHttpError(400, "合約已經結束");
  const errors: string[] = [];
  const stop = stopOf(d.calc, c);
  const refunding = b.type === "resigned" || b.type === "breach";
  if (b.type === "resigned" || b.type === "breach") errors.push(...stopDateErrors(d.calc, c, b.type, b.endDate));
  if (!refunding && stop && !stop.completed) errors.push(`人員異動有 ${stop.date} 離職紀錄，請改用離職終止`);

  // 本期起訖只看終止日；改約的最後服務月要先有新約起算月
  const base = endPreview(d.input, id, { type: b.type, endDate: b.endDate }, d.calc);
  let next: (QuoteResult & { body: ContractBody }) | null = null;
  if (b.newContract) {
    const signDate = b.newContract.sign_date || (b.type === "expired" ? (b.noticeDate as string) : "");
    if (!signDate) errors.push("請填寫新約的簽約日");
    else {
      if (b.type === "expired" && b.newContract.exception) errors.push("改年限的新約固定從期滿次月起算，不需要破例");
      const nb: ContractBody = { ...b.newContract, employee_code: c.employee_code, sign_date: signDate, exception: b.type === "expired" ? null : b.newContract.exception };
      await checkFilePath(ctx, nb.file_path);
      const q = await quoteFor(ctx, d, nb, { endingId: id, startMonth: b.type === "expired" ? addMonths(base.term_end, 1) : undefined });
      errors.push(...q.quote.errors.map((e) => `新約：${e}`));
      next = { ...q, body: nb };
    }
  }
  const preview = next?.quote.ok && b.type === "converted"
    ? endPreview(d.input, id, { type: b.type, endDate: b.endDate, newStartMonth: next.quote.start_month as string }, d.calc)
    : base;
  if (b.type === "converted" && preview.last_month < addMonths(c.start_month, -1)) errors.push("新約起算月不可早於舊約起算月");
  // 離職日由人員異動決定，事後補登時後面已發的月份只能放行；其他終止不可蓋過已發的月份
  if (b.type !== "resigned" && d.input.lines.some((l) => l.contract_id === id && l.month > preview.last_month && l.base > 0))
    errors.push(`最後服務月 ${preview.last_month} 之後已有確認發放的紀錄，不能這樣終止`);
  let notice: PgEndPreview["notice"] = null;
  if (b.type === "expired") {
    const deadline = noticeDeadline(preview.term_end);
    notice = { deadline, late: (b.noticeDate as string) > deadline };
    if (notice.late && !b.approval) errors.push(`通知日超過期限 ${deadline}，要填同意經理、日期與原因`);
  }
  const refundRequired = refunding && !preview.completed && preview.refund_amount > 0;
  const endDate = b.type === "expired" ? lastDay(preview.term_end) : b.endDate;
  return { b, c, preview, errors, notice, next, refundRequired, endDate };
}

export async function postEndPreview(ctx: Context, id: string, raw: unknown) {
  caps(ctx, "edit");
  parseId(id, "合約");
  const d = await load(ctx);
  const p = await planEnd(ctx, d, id, raw);
  const out: PgEndPreview = {
    version: d.version, preview: p.preview, refund_required: p.refundRequired, end_date: p.endDate,
    notice: p.notice, newContract: p.next?.quote ?? null, errors: p.errors,
  };
  return respond(out);
}

export async function postEnd(ctx: Context, id: string, raw: unknown) {
  caps(ctx, "edit");
  parseId(id, "合約");
  const version = parseVersion(body(raw).version);
  const d = await load(ctx);
  if (d.version !== version) throw new PgHttpError(409, STALE);
  const p = await planEnd(ctx, d, id, raw);
  if (p.errors.length) throw new PgHttpError(400, p.errors.join("；"));
  const expected = body(raw).expectedRefund;
  const amount = p.refundRequired ? p.preview.refund_amount : 0;
  if (expected !== undefined && expected !== amount) throw new PgHttpError(409, "退款金額已變動，請重新整理後再確認");
  const { b } = p;
  const late = !!p.notice?.late;
  const r = await rpc(ctx, "contract_end", version, {
    p_id: id,
    p_end: {
      type: b.type,
      last_month: p.preview.last_month,
      end_date: p.endDate,
      info: {
        // 期滿結束記期別：之後登錄的留停要能順延那一期
        ...(b.type === "expired" ? { term_no: p.preview.term_no } : {}),
        ...(b.noticeDate ? { notice_date: b.noticeDate } : {}),
        ...(b.type === "converted" || late ? { approval: b.approval } : {}),
        ...(b.waive && p.refundRequired ? { waive: b.waive } : {}),
        ...(b.note ? { note: b.note } : {}),
      },
      refund: p.refundRequired
        ? { term_no: p.preview.term_no, amount, detail: p.preview.detail, status: b.waive ? "waived" : "pending", waiver: b.waive }
        : null,
      new_contract: p.next ? contractPayload(p.next.body, p.next) : null,
    },
  });
  return done(r, { new_contract_id: r.new_contract_id ?? null, refund_id: r.refund_id ?? null });
}

export async function postContractAction(ctx: Context, id: string, raw: unknown, action: "reopen" | "void") {
  caps(ctx, "edit");
  parseId(id, "合約");
  const b = body(raw);
  return done(await rpc(ctx, `contract_${action}`, parseVersion(b.version), { p_id: id, p_reason: parseReason(b.reason) }));
}

// ---------------------------------------------------------------------------------------------------------------- 補發扣回、月名單、退款、金額表

export async function postAdjustment(ctx: Context, raw: unknown) {
  caps(ctx, "edit");
  const { version, adjust } = parseAdjustBody(raw);
  if (adjust.kind === "leave_clawback") {
    const d = await load(ctx);
    const c = d.input.contracts.find((x) => x.id === adjust.contract_id);
    const paid = c ? netPaid(d.calc, c, adjust.target_month) : null;
    if (paid !== null && -adjust.amount > paid) throw new PgHttpError(400, `扣回不可超過 ${adjust.target_month} 已發放的 ${paid.toLocaleString("en-US")} 元`);
  }
  return done(await rpc(ctx, "adjust_save", version, { p_adjust: adjust }));
}
export async function deleteAdjustment(ctx: Context, id: string, raw: unknown) {
  caps(ctx, "edit");
  parseId(id, "補發扣回紀錄");
  return done(await rpc(ctx, "adjust_delete", parseVersion(body(raw).version), { p_id: id }));
}

export async function postConfirm(ctx: Context, rawMonth: string, raw: unknown) {
  caps(ctx, "confirm");
  const month = parseMonth(rawMonth);
  const b = parseConfirmBody(raw);
  const d = await load(ctx);
  if (d.version !== b.version) throw new PgHttpError(409, STALE);
  if (!d.input.contracts.some((c) => c.end_type !== "void")) throw new PgHttpError(400, "還沒有任何合約，不能確認月份");
  const draft = monthDraft(d.input, month, d.calc);
  if (draft.state === "confirmed") throw new PgHttpError(409, "這個月份已經確認");
  if (!draft.can_confirm) throw new PgHttpError(400, draft.blockers.join("；"));
  if (draft.total !== b.expectedTotal || draft.people !== b.expectedPeople) throw new PgHttpError(409, "名單已變動，請重新整理後再確認");
  const lines = draft.lines.map(({ term_years: _y, term_month_no: _n, hold: _h, month: _m, ...line }) => line);
  const r = await rpc(ctx, "month_confirm", b.version, { p_month: month, p_lines: lines, p_people: draft.people, p_total: draft.total });
  return done(r, { month: r.month, people: r.people, total: r.total });
}
export async function postUnlock(ctx: Context, rawMonth: string, raw: unknown) {
  caps(ctx, "admin");
  const month = parseMonth(rawMonth);
  const b = body(raw);
  return done(await rpc(ctx, "month_unlock", parseVersion(b.version), { p_month: month, p_reason: parseReason(b.reason) }), { month });
}
export async function getExport(ctx: Context, rawMonth: string) {
  caps(ctx, "view");
  const month = parseMonth(rawMonth);
  const run = checked(await table(ctx, "runs").select("month").eq("month", month).maybeSingle());
  if (!run) throw new PgHttpError(400, "這個月份還沒確認，確認後才能匯出");
  const lines = await all<LineRow>(() => table(ctx, "lines").select("*").eq("month", month).order("contract_id"));
  return respond({ month, rows: exportRows(lines, month) });
}

export async function postRefundStep(ctx: Context, id: string, raw: unknown) {
  caps(ctx, "edit");
  parseId(id, "退款紀錄");
  const { version, step } = parseStepBody(raw);
  const r = await rpc(ctx, "refund_step", version, { p_id: id, p_step: step });
  return done(r, { status: r.status });
}

export async function postRate(ctx: Context, raw: unknown) {
  caps(ctx, "admin");
  const { version, rate } = parseRateBody(raw);
  return done(await rpc(ctx, "rate_save", version, { p_rate: rate }));
}
export async function deleteRate(ctx: Context, id: string, raw: unknown) {
  caps(ctx, "admin");
  parseId(id, "金額表");
  return done(await rpc(ctx, "rate_delete", parseVersion(body(raw).version), { p_id: id }));
}

// ---------------------------------------------------------------------------------------------------------------- 檔案

async function formFile(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new PgHttpError(400, "上傳內容格式錯誤，或檔案太大（單檔上限 10MB）");
  }
  const file = form.get("file");
  if (!file || typeof file === "string" || !file.size) throw new PgHttpError(400, "請選擇檔案");
  if (file.size > MAX_FILE_BYTES) throw new PgHttpError(400, "檔案超過 10MB，請壓縮後再上傳");
  return { form, file: file as File, bytes: new Uint8Array(await file.arrayBuffer()) };
}

export async function postFile(ctx: Context, read: () => Promise<unknown>) {
  caps(ctx, "edit");
  const { type } = parseUploadBody(await read());
  const path = `uploads/${ctx.user.id}/${randomUUID()}.${extensionOf(type)}`;
  const signed = await ctx.admin.storage.from(BUCKET).createSignedUploadUrl(path);
  if (signed.error) throw new PgHttpError(503, "暫時無法上傳檔案，請稍後再試");
  return respond({ path, url: signed.data.signedUrl });
}

export async function getFile(ctx: Context, url: URL) {
  const c = caps(ctx, "view");
  const path = url.searchParams.get("path") || "";
  if (!isUploadPath(path)) throw new PgHttpError(404, "找不到檔案");
  // 只給合約上掛著的檔案，或自己剛上傳、還沒掛上合約的檔案
  if (!(c.edit && isOwnUpload(path, ctx.user.id))) {
    const rows = checked(await table(ctx, "contracts").select("id").eq("file_path", path).limit(1)) as any[];
    if (!rows.length) throw new PgHttpError(404, "找不到檔案");
  }
  const signed = await ctx.admin.storage.from(BUCKET).createSignedUrl(path, 600);
  if (signed.error) throw new PgHttpError(404, "找不到檔案");
  return respond({ url: signed.data.signedUrl });
}

// ---------------------------------------------------------------------------------------------------------------- 匯入舊資料

async function parseUpload(ctx: Context, request: Request) {
  const { form, file, bytes } = await formFile(request);
  const options = parseImportOptions(form.get("options"));
  const today = taiwanToday();
  if (options.through && (options.through >= monthOf(today) || options.through < "2025-05"))
    throw new PgHttpError(400, "「已發放到」要是 2025-05 到上個月之間的月份");
  const state = await loadState(ctx);
  const [stores, rates, employees, transfers] = await Promise.all([
    loadStores(ctx),
    loadRates(ctx),
    all<{ employee_code: string | null; store_id: string | null; is_active: boolean | null }>(
      () => ctx.admin.from("store_employees").select("employee_code,store_id,is_active").order("id")),
    all<MovementRow>(() => ctx.admin.from("employee_movement_history")
      .select("id,employee_code,movement_type,movement_date,store_id,old_value,new_value,created_at")
      .eq("movement_type", "store_transfer").order("movement_date").order("id")),
  ]);
  let result;
  try {
    const workbook = XLSX.read(Buffer.from(bytes), { type: "buffer" });
    result = parseGuaranteeWorkbook(workbook, {
      today, through: options.through, stores, rates, decisions: options.decisions,
      employeeCodes: employees.map((e) => e.employee_code ?? "").filter(Boolean), assignments: employees, movements: transfers,
    });
  } catch (e) {
    const message = e instanceof Error && /工作表/.test(e.message) ? e.message : "讀不懂這個 Excel，請確認是「藥師服務年限保證金」檔案";
    throw new PgHttpError(400, message);
  }
  blankUnknownEndDates(result, options.decisions);
  const [contract, run] = await Promise.all([
    table(ctx, "contracts").select("id", { count: "exact", head: true }).or("end_type.is.null,end_type.neq.void"),
    table(ctx, "runs").select("month", { count: "exact", head: true }),
  ]);
  checked(contract);
  checked(run);
  const isEmpty = !contract.count && !run.count;
  return { form, file, options, result, state, stores, rates, today, isEmpty };
}

export async function postImportPreview(ctx: Context, request: Request) {
  caps(ctx, "admin");
  const p = await parseUpload(ctx, request);
  const { result: r } = p;
  const input: CalcInput = {
    contracts: r.contracts, rates: p.rates, lines: r.lines, adjustments: r.adjustments, refunds: r.refunds, runs: r.runs,
    stores: p.stores, movements: await loadMovements(ctx, r.contracts.map((c) => c.employee_code)), today: p.today, imported_through: r.through,
  };
  const draft = monthDraft(input, addMonths(r.through, 1));
  const blockReason = !p.isEmpty ? "已經有合約或確認月份，不能再匯入" : !r.contracts.length || !r.runs.length ? "檔案裡沒有可匯入的合約或月份" : null;
  const out: PgImportPreview = {
    version: p.state.row_version,
    fileName: p.file.name,
    through: r.through,
    counts: { contracts: r.contracts.length, runs: r.runs.length, lines: r.lines.length, adjustments: r.adjustments.length, refunds: r.refunds.length },
    months: r.months,
    differences: r.differences,
    decisions: r.decisions,
    warnings: r.warnings,
    unknown_employees: r.unknown_employees,
    store_changes: r.store_changes,
    cross_region: pendingItems(input, draft.month)
      .filter((x) => x.type === "import_cross_region")
      .map((x) => ({ employee_code: x.employee_code, employee_name: x.employee_name, message: x.message })),
    draft: { month: draft.month, people: draft.people, total: draft.total },
    canCommit: !blockReason,
    blockReason,
  };
  return respond(out);
}

export async function postImportCommit(ctx: Context, request: Request) {
  caps(ctx, "admin");
  const p = await parseUpload(ctx, request);
  const version = parseVersion(p.form.get("version"));
  // 寫入的「已發放到」必須是預覽看到的那個月；留空會依當天日期重算
  if (!p.options.through) throw new PgHttpError(400, "缺少「已發放到」月份，請重新預覽後再匯入");
  if (!p.isEmpty) throw new PgHttpError(409, "已經有合約或確認月份，不能再匯入");
  // 退款狀態沒有預設值：每一筆都要使用者自己選過
  const missing = missingRefundChoices(p.result, p.options.decisions);
  if (missing.length) throw new PgHttpError(400, `還沒選退款狀態：${missing.join("、")}。請在「需要你決定」逐筆選好，重新預覽後再匯入`);
  // 免退一定要有同意資料（解析器只帶使用者給的內容）
  for (const refund of p.result.refunds) if (refund.status === "waived" && !refund.waiver) throw new PgHttpError(400, "免退要填同意經理、日期與原因");
  const r = await rpc(ctx, "import", version, { p_payload: importPayload(p.result) });
  return respond({ success: true, version: r.version, contracts: r.contracts, runs: r.runs, lines: r.lines, adjustments: r.adjustments, refunds: r.refunds, through: r.through });
}
