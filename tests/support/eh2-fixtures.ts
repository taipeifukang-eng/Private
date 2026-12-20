import { addDays, addMonths, cutoffInfo, expectedStoresForMonth, monthEnd, purgeSeedRows, seedInitializedMonth, taipeiToday } from './w22-fixtures';
import { adminDb, adminUserId, ehBad, ehc, ehDualAssign, ehFix, ehHealth, ehMaster, ehMovement, ehRoster, ehStores, masterById, mine, purgeEh, EH, EH_CODE_RE } from './eh-fixtures';
import type { HealthResult, HealthRow, EhStores, HItem } from './eh-fixtures';

// 員工主檔健檢「主檔應有值」（補丁 166，docs/vue-workspace/parity-plan/health-expected-design.md）測試共用工具。
// 資料原則：員編沿用健檢測試專屬範圍 FKF5####（EH02 用 FKF5 0200～0299，與 EH01 的 0001～0039 不重疊）與 ZHBAD###；門市只用 ZT01～ZT05；
// 「最新已初始化月份」M 與基準日 D 是 DEV 的全域狀態（補丁 168 的 workspace_last_initialized_month／workspace_master_position_cutoff），
// 測試一律用「目前的 M／D」算日期，不寫死；要讓 D 前進（U2 的部分門市情境）用 w22-fixtures 的 seedInitializedMonth，測後一定 cleanup，且只能與 W22 序列執行。
// 測試名單可能落在真實月份（M），所以清除一律依測試員編（purgeEh），不用整月清除。

export { adminDb, adminUserId, ehBad, ehc, ehDualAssign, ehFix, ehHealth, ehMaster, ehMovement, ehRoster, ehStores, masterById, mine, purgeEh, EH, EH_CODE_RE, addDays, addMonths, cutoffInfo, expectedStoresForMonth, monthEnd, purgeSeedRows, seedInitializedMonth, taipeiToday };
export type { HealthResult, HealthRow, EhStores, HItem };

/** EH02 專用員編（FKF5 0200～0299）。 */
export const ehc2 = (n: number) => ehc(200 + n);

export type Latest = { month: string; cutoff: string };
/** 目前的最新已初始化月份 M 與基準日 D（取自健檢函式本身，確認它與補丁 168 一致）。 */
export async function ehLatest(): Promise<Latest> {
  const h = await ehHealth(null);
  const info = await cutoffInfo();
  if (!info.month || !info.cutoff) throw new Error('DEV 沒有已初始化月份，EH02 無法執行');
  if (h.default_month !== info.month) throw new Error(`健檢預設月份 ${h.default_month} 與 workspace_last_initialized_month ${info.month} 不一致`);
  return { month: info.month, cutoff: info.cutoff };
}

/** 升職異動（舊觸發器會同步主檔；ehMovement 寫完會把主檔還原成寫入前的樣子，所以主檔狀態由測試自己指定）。 */
export const ehPromotion = (code: string, name: string, storeId: string, date: string, newPos: string, oldPos: string | null, notes?: string) =>
  ehMovement(code, name, storeId, 'promotion', date, { old_value: oldPos, new_value: newPos, notes: notes ?? null });
/** 代理店長異動（acting_manager；舊寫法是 promotion＋new_value=代理店長，兩種健檢都認）。 */
export const ehActing = (code: string, name: string, storeId: string, date: string) => ehMovement(code, name, storeId, 'acting_manager', date, { new_value: '代理店長' });

/** 一位「到職異動與主檔一致」的在職員工：主檔＋入職異動（到職日相同）。回傳主檔 id。 */
export async function ehEmployee(code: string, name: string, storeId: string, o: { position?: string; start?: string; type?: 'full_time' | 'part_time' } = {}): Promise<string> {
  const start = o.start ?? '2026-01-05';
  const id = await ehMaster(code, name, storeId, { position: o.position ?? '專員', start_date: start, type: o.type });
  await ehMovement(code, name, storeId, 'onboarding', start);
  return id;
}

export const rowOf = (res: HealthResult, item: HItem, code: string) => mine(res).find((x) => x.item === item && x.employee_code === code);
export const itemsOf = (res: HealthResult, code: string) => mine(res).filter((x) => x.employee_code === code).map((x) => x.item).sort();

/** fix 用的 item（直接取健檢列上的 data）。 */
export function fixItem(row: HealthRow, over: Record<string, unknown> = {}) {
  return { item: row.item, employee_code: row.employee_code, master_id: row.data.master_id, roster_id: row.data.roster_id ?? null, old: row.data.old, new: row.data.new, ...over };
}

export async function fixLogOf(code: string) {
  const { data } = await adminDb().from('employee_health_fix_log').select('*').eq('employee_code', code).order('created_at');
  return (data || []) as Record<string, any>[];
}

/**
 * DEV 的 workspace-dev-promotion-activation 每分鐘跑一次，會呼叫補丁 168 的 sync_all，把「主檔職位與升職異動不符」的候選人（升職日對不上、主檔寫代理店長、提前寫入未來升職）自動對齊——
 * 正式區是每天一次，但測試要「刻意造出不一致的主檔」，所以這類資料要在一分鐘內建好並讀完：等到這一分鐘的第 3 秒之後、且剩餘秒數夠用才開始。
 */
export async function ehQuietWindow(needSeconds = 30): Promise<void> {
  const s = new Date().getUTCSeconds();
  if (s >= 2 && s <= 60 - needSeconds) return;
  const waitSec = s < 2 ? 3 - s : 60 - s + 3;
  await new Promise((r) => setTimeout(r, waitSec * 1000));
}
