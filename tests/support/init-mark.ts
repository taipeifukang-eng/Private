// 補丁 188：2026-12 起的（門市, 月份）要先有「已初始化」標記，名單列與月摘要才寫得進去。
// 直接以 service role 建測試名單前呼叫 markInitialized；模擬「未初始化」的測試用 unmarkInitialized。
// 測試月份（2030 年以後）的標記由 global-teardown 清掉。

export async function markInitialized(db: any, storeId: string | string[], month: string | string[]) {
  const rows = ([] as string[]).concat(storeId).flatMap((store_id) => ([] as string[]).concat(month).map((year_month) => ({ store_id, year_month })));
  const { error } = await db.from('monthly_store_initializations').upsert(rows, { onConflict: 'store_id,year_month', ignoreDuplicates: true });
  if (error) throw new Error(`建立初始化標記失敗：${error.message}`);
}

export async function unmarkInitialized(db: any, storeId: string | string[], month: string | string[]) {
  const { error } = await db.from('monthly_store_initializations').delete().in('store_id', ([] as string[]).concat(storeId)).in('year_month', ([] as string[]).concat(month));
  if (error) throw new Error(`清除初始化標記失敗：${error.message}`);
}
