// 「初始化前不寫入每月名單」（補丁 188）：程式端共用的檢查。規格：docs/vue-workspace/parity-plan/roster-init-gate-spec.md。
// 已初始化＝monthly_store_initializations 有該（門市, 月份）；2026-11（含）以前一律視為已初始化。
// 該表只開給 service_role，db 一律傳 admin client。資料庫另有防護觸發器（WORKSPACE_NOT_INITIALIZED）作最後防線。

export const INIT_GATE_LAST_OPEN_MONTH = '2026-11';
export const NOT_INITIALIZED_MESSAGE = '本月名單尚未初始化，請等總部於次月 1 號建立';

export const needsInitCheck = (month: string) => month > INIT_GATE_LAST_OPEN_MONTH;

export async function isMonthInitialized(db: any, storeId: string, month: string): Promise<boolean> {
  if (!needsInitCheck(month)) return true;
  const { data, error } = await db.from('monthly_store_initializations').select('store_id').eq('store_id', storeId).eq('year_month', month).maybeSingle();
  if (error) throw new Error(`名單初始化狀態讀取失敗：${error.message}`);
  return !!data;
}

/** 給定門市中，該月尚未初始化的門市 id。 */
export async function uninitializedStoreIds(db: any, month: string, storeIds: string[]): Promise<string[]> {
  if (!needsInitCheck(month) || !storeIds.length) return [];
  const { data, error } = await db.from('monthly_store_initializations').select('store_id').eq('year_month', month).in('store_id', storeIds);
  if (error) throw new Error(`名單初始化狀態讀取失敗：${error.message}`);
  const done = new Set((data || []).map((r: any) => r.store_id));
  return storeIds.filter((id) => !done.has(id));
}

/** 這個月是否至少有一家門市初始化過（跨門市作業的按鈕用）。 */
export async function isMonthInitializedAnywhere(db: any, month: string): Promise<boolean> {
  if (!needsInitCheck(month)) return true;
  const { data, error } = await db.from('monthly_store_initializations').select('store_id').eq('year_month', month).limit(1);
  if (error) throw new Error(`名單初始化狀態讀取失敗：${error.message}`);
  return !!data?.length;
}

const taipeiMonth = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);

function monthsBetween(from: string, to: string) {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  for (;;) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    if (ym > to || out.length >= 120) return out;
    out.push(ym);
    if (++m > 12) { m = 1; y++; }
  }
}

export type InitHintItem = { storeIds: (string | null | undefined)[]; date: string | null | undefined };

/**
 * 異動存檔後的提示：異動月份到本月（未來日期的異動只看異動月份）之間，相關門市有未初始化的月份才回訊息。
 * 只是提示，任何讀取失敗都回 null，不可讓異動因此失敗。
 */
export async function movementInitNotice(db: any, items: InitHintItem[], now = new Date()): Promise<string | null> {
  try {
    const current = taipeiMonth(now);
    const pairs = items.flatMap((item) => {
      const month = String(item.date || '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) return [];
      const months = monthsBetween(month, month > current ? month : current).filter(needsInitCheck);
      return item.storeIds.filter((id): id is string => !!id && !id.startsWith('org:')).flatMap((store) => months.map((ym) => ({ store, ym })));
    });
    if (!pairs.length) return null;
    // 只有初始化會處理的門市（營業中、非總部 0000）才提示。
    const { data: stores, error } = await db.from('stores').select('id,store_code,is_active').in('id', Array.from(new Set(pairs.map((p) => p.store))));
    if (error) return null;
    const real = new Set((stores || []).filter((s: any) => s.is_active !== false && s.store_code !== '0000').map((s: any) => s.id));
    const wanted = pairs.filter((p) => real.has(p.store));
    if (!wanted.length) return null;
    const marks = await db.from('monthly_store_initializations').select('store_id,year_month')
      .in('store_id', Array.from(real)).in('year_month', Array.from(new Set(wanted.map((p) => p.ym))));
    if (marks.error) return null;
    const done = new Set((marks.data || []).map((r: any) => `${r.store_id}|${r.year_month}`));
    const missing = Array.from(new Set(wanted.filter((p) => !done.has(`${p.store}|${p.ym}`)).map((p) => p.ym))).sort();
    return missing.length ? `${missing.join('、')} 名單尚未初始化，這筆異動會在初始化時自動帶入` : null;
  } catch {
    return null;
  }
}
