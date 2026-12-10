// 第一批（交接、盤點、期初建檔）測試資料清除：由 cleanupM7M8 在刪設備前後呼叫。不引用其他測試工具檔，避免與 m7m8-fixtures 循環載入。
// 標記同 [自動測試]M7M8（單據備註、計畫名稱、檔名、測試員工姓名）。
/** 3 筆以上的 id 查詢用（避免 URL 太長）。 */
async function idsLike(db: any, table: string, col: string, like: string): Promise<string[]> {
  const out: string[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await db.from(table).select('id').like(col, like).order('id').range(from, from + 999);
    if (r.error) { if (r.error.code === '42P01' || r.error.code === 'PGRST205') return out; throw new Error(`${table}: ${r.error.message}`); }
    out.push(...(r.data || []).map((x: { id: string }) => x.id));
    if (!r.data || r.data.length < 1000) break;
  }
  return out;
}
async function delIn(db: any, table: string, col: string, values: string[], log: string[]) {
  for (let i = 0; i < values.length; i += 100) {
    const r = await db.from(table).delete().in(col, values.slice(i, i + 100));
    if (r.error && r.error.code !== '42P01' && r.error.code !== 'PGRST205') log.push(`${table}.${col}: ${r.error.message}`);
  }
}
async function selectIn(db: any, table: string, select: string, col: string, values: string[]): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < values.length; i += 100) {
    const r = await db.from(table).select(select).in(col, values.slice(i, i + 100));
    if (r.error) { if (r.error.code === '42P01' || r.error.code === 'PGRST205') return out; throw new Error(`${table}: ${r.error.message}`); }
    out.push(...(r.data || []));
  }
  return out;
}

/** 刪設備之前：交接單、暫管清單、盤點計畫、設備保管事件（都引用設備）。 */
export async function sweepGajPre(db: any, log: string[], eqIds: string[], markLike: string) {
  const empIds = await idsLike(db, 'store_employees', 'employee_name', markLike);
  const hoIds = await idsLike(db, 'ga_handover_orders', 'note', markLike);
  const chById = new Set<string>(await idsLike(db, 'ga_custody_handovers', 'note', markLike));
  for (const r of await selectIn(db, 'ga_custody_handovers', 'id', 'employee_id', empIds)) chById.add(r.id);
  const chIds = Array.from(chById);
  const holdIds = (await selectIn(db, 'ga_custody_holdings', 'id', 'source_handover_id', chIds)).map((r) => r.id);
  await delIn(db, 'ga_handover_events', 'order_id', [...hoIds, ...chIds, ...holdIds], log);
  await delIn(db, 'ga_custody_holding_items', 'holding_id', holdIds, log);
  await delIn(db, 'ga_custody_holdings', 'id', holdIds, log);
  await delIn(db, 'ga_custody_handover_items', 'order_id', chIds, log);
  await delIn(db, 'ga_custody_handovers', 'id', chIds, log);
  await delIn(db, 'ga_handover_items', 'order_id', hoIds, log);
  await delIn(db, 'ga_handover_orders', 'id', hoIds, log);
  await delIn(db, 'ga_custody_events', 'equipment_id', eqIds, log);
  await delIn(db, 'ga_stocktake_plans', 'id', await idsLike(db, 'ga_stocktake_plans', 'name', markLike), log);
}

/** 刪設備之後：測試員工、期初建檔批次、測試品類（先清序號列）。 */
export async function sweepGajPost(db: any, log: string[], markLike: string) {
  await delIn(db, 'ga_property_import_batches', 'id', await idsLike(db, 'ga_property_import_batches', 'file_name', markLike), log);
  // 單筆新增的批次檔名固定是「單筆新增」，用測試帳號姓名（GAJ 開頭）辨識，不會動到真實資料
  await delIn(db, 'ga_property_import_batches', 'id', await idsLike(db, 'ga_property_import_batches', 'created_by_name', 'GAJ%'), log);
  await delIn(db, 'store_employees', 'id', await idsLike(db, 'store_employees', 'employee_name', markLike), log);
  const cats = (await db.from('ga_item_categories').select('id').like('code', 'GJ%').like('name', markLike)).data || [];
  const catIds = cats.map((c: { id: string }) => c.id);
  if (catIds.length) {
    await delIn(db, 'ga_item_part_seq', 'item_category_id', catIds, log);
    await delIn(db, 'ga_card_no_seq', 'item_category_id', catIds, log);
    await delIn(db, 'ga_item_categories', 'id', catIds, log);
  }
}
