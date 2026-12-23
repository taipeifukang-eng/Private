import { WorkspaceError, checked, type Context } from './server';
import { familyBase, familyCardOf } from '@/lib/purchase-card';
import {
  LEAVERS_PERMISSION, LEAVER_WINDOWS, REHIRE_TYPES, buildStints, detailStint, leaverCode, monthRange, monthsBefore, summarizeStint,
  type LeaverDetailSale, type LeaverMovement, type LeaverSale, type LeaverStint, type LeaverWindow,
} from './purchase-leavers';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const PAGE = 1000;
const CHUNK = 40;
const SALE_COLS = 'id,year_month,sale_date,total_amount,gross_profit,employee_code,employee_name,member_code,member_name,match_status';

/** PostgREST 一次最多回 1000 列，要分頁讀完。 */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: any; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const rows = checked(await page(from, from + PAGE - 1)) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
const chunks = <T>(list: T[]) => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));
const uniq = (list: (string | null | undefined)[]) => Array.from(new Set(list.map((x) => String(x || '').trim()).filter(Boolean)));

/** 只看角色有沒有勾，管理員不自動通過。 */
export const canViewLeavers = (ctx: Context) => ctx.permissions.has(LEAVERS_PERMISSION);

function requireLeavers(ctx: Context) {
  if (!canViewLeavers(ctx)) throw new WorkspaceError(403, '沒有「離職前員購」權限');
}
function readWindow(q: URLSearchParams): LeaverWindow {
  const w = q.get('window') || '3';
  if (!(LEAVER_WINDOWS as readonly string[]).includes(w)) throw new WorkspaceError(400, '離職前期間不正確');
  return w as LeaverWindow;
}
const MOVE_COLS = 'id,employee_code,employee_name,store_id,movement_type,movement_date,created_at';

/** 這些人的全部離職與到職／復職異動（判斷復職與上一段任職要看完整歷史）。 */
async function historyOf(ctx: Context, codes: string[]): Promise<LeaverMovement[]> {
  const parts = await Promise.all(chunks(codes).map((part) => all<LeaverMovement>((a, b) =>
    ctx.admin.from('employee_movement_history').select(MOVE_COLS).in('employee_code', part)
      .in('movement_type', ['resignation', ...REHIRE_TYPES]).order('id').range(a, b))));
  return parts.flat();
}

/** 以員編、會員編號、姓名三種方式撈出可能相關的購買，依 id 去重；歸類交給 classifySale。 */
async function salesOf<T extends LeaverSale>(ctx: Context, stints: LeaverStint[], cols: string, window: LeaverWindow): Promise<T[]> {
  if (!stints.length) return [];
  const since = window === 'all' ? null : stints.map((s) => monthsBefore(s.resignedOn, Number(window))).sort()[0];
  const codes = uniq(stints.map((s) => s.code));
  const cards = uniq([...codes, ...codes.map(familyCardOf)]);
  const names = uniq(stints.map((s) => s.name));
  const jobs = ([['employee_code', codes], ['member_code', cards], ['member_name', names]] as const).flatMap(([field, values]) =>
    chunks([...values]).map((part) => () => all<T>((a, b) => {
      let q = ctx.admin.from('employee_purchase_sales').select(cols).in(field, part);
      if (since) q = q.gte('sale_date', since);
      return q.order('id').range(a, b);
    })));
  const found = new Map<string, T>();
  // 一次最多 4 個查詢，避免同時佔滿連線。
  for (let i = 0; i < jobs.length; i += 4)
    for (const rows of await Promise.all(jobs.slice(i, i + 4).map((j) => j()))) for (const r of rows) found.set(r.id, r);
  return Array.from(found.values());
}

export async function listLeavers(ctx: Context, q: URLSearchParams) {
  requireLeavers(ctx);
  const from = q.get('from') || '', to = q.get('to') || '', window = readWindow(q);
  if (!MONTH.test(from) || !MONTH.test(to)) throw new WorkspaceError(400, '月份格式錯誤');
  if (from > to) throw new WorkspaceError(400, '離職月份的起月不能晚於訖月');
  if (monthRange(from, to).length > 36) throw new WorkspaceError(400, '離職月份一次最多查 36 個月');

  const nextMonth = monthsBefore(`${to}-01`, -1);
  const resigned = await all<LeaverMovement>((a, b) => ctx.admin.from('employee_movement_history').select(MOVE_COLS)
    .eq('movement_type', 'resignation').gte('movement_date', `${from}-01`).lt('movement_date', nextMonth).order('id').range(a, b));
  const stints = buildStints(await historyOf(ctx, uniq(resigned.flatMap((m) => [m.employee_code, leaverCode(m.employee_code)]))), from, to);

  const [sales, batches] = await Promise.all([
    salesOf<LeaverSale>(ctx, stints, SALE_COLS, window),
    all<{ year_month: string }>((a, b) => ctx.admin.from('employee_purchase_import_batches').select('year_month').order('id').range(a, b)),
  ]);
  // 依員編與姓名分組，避免每個人都掃全部購買。
  const index = new Map<string, LeaverSale[]>();
  for (const s of sales)
    for (const key of uniq([`c:${leaverCode(s.employee_code)}`, `c:${familyBase(s.member_code) || leaverCode(s.member_code)}`, `n:${String(s.member_name || '').trim()}`]))
      index.set(key, [...(index.get(key) || []), s]);

  const hits = stints
    .map((s) => ({ s, t: summarizeStint(s, Array.from(new Set([...(index.get(`c:${s.code}`) || []), ...(index.get(`n:${s.name.trim()}`) || [])])), window) }))
    .filter(({ t }) => t.before_count + t.after_count + t.pending_count + t.family_before_count + t.family_after_count > 0);

  const storeIds = uniq(hits.map(({ s }) => s.storeId));
  const codes = uniq(hits.map(({ s }) => s.code));
  const [stores, roster] = await Promise.all([
    Promise.all(chunks(storeIds).map((part) => all<any>((a, b) => ctx.admin.from('stores').select('id,store_code,store_name,short_name').in('id', part).order('id').range(a, b)))),
    Promise.all(chunks(codes).map((part) => all<any>((a, b) => ctx.admin.from('monthly_staff_status').select('id,employee_code,position,year_month')
      .in('employee_code', part).lte('year_month', to).not('position', 'is', null).order('id').range(a, b)))),
  ]);
  const storeById = new Map(stores.flat().map((x) => [x.id, x]));
  const positions = roster.flat();
  const rows = hits.map(({ s, t }) => {
    const store = s.storeId ? storeById.get(s.storeId) : null;
    // 職稱取離職當月（含）以前最近一次的月份名單。
    const last = positions.filter((p) => leaverCode(p.employee_code) === s.code && p.year_month <= s.resignedOn.slice(0, 7))
      .sort((a, b) => b.year_month.localeCompare(a.year_month))[0];
    return {
      id: s.id, store_code: store?.store_code || '', store_name: store?.short_name || store?.store_name || '', employee_code: s.code, employee_name: s.name,
      position: last?.position || '', resigned_on: s.resignedOn, returned_on: s.returnedOn, ...t, family_amount: t.family_before_amount + t.family_after_amount,
    };
  }).sort((a, b) => b.resigned_on.localeCompare(a.resigned_on) || a.employee_code.localeCompare(b.employee_code));

  // 期間內沒有匯入員購的月份要提醒，否則會誤以為沒買。「全部」只檢查離職月份區間。
  const imported = new Set(batches.map((b) => b.year_month));
  const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);
  const start = window === 'all' ? from : monthsBefore(`${from}-01`, Number(window)).slice(0, 7);
  const missing = monthRange(start, to < today ? to : today).filter((m) => !imported.has(m));
  return { success: true, rows, resigned_count: stints.length, missing_months: missing };
}

export async function leaverDetail(ctx: Context, q: URLSearchParams) {
  requireLeavers(ctx);
  const window = readWindow(q), id = q.get('id') || '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new WorkspaceError(400, '離職紀錄不正確');
  const move = checked(await ctx.admin.from('employee_movement_history').select(MOVE_COLS).eq('id', id).eq('movement_type', 'resignation').maybeSingle()) as LeaverMovement | null;
  const month = move?.movement_date.slice(0, 7) || '';
  const stint = move && buildStints(await historyOf(ctx, uniq([move.employee_code, leaverCode(move.employee_code)])), month, month).find((s) => s.id === id);
  if (!stint) throw new WorkspaceError(404, '找不到這筆離職紀錄，請重新查詢');
  const sales = await salesOf<any>(ctx, [stint], `${SALE_COLS},product_code,product_name,quantity,store_code,stores:store_id(store_code,store_name,short_name)`, window);
  const rows: LeaverDetailSale[] = sales.map((s) => {
    const store = Array.isArray(s.stores) ? s.stores[0] : s.stores;
    return { ...s, store_label: `${store?.store_code || s.store_code || ''} ${store?.short_name || store?.store_name || ''}`.trim() };
  });
  return { success: true, ...detailStint(stint, rows, window) };
}
