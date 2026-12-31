'use strict';
/**
 * 把 data/*.json 匯入 DEV 資料庫（只准 DEV，由 env-guard 把關）。
 *   node --experimental-websocket tools/inventory-rotation-maps/load.cjs            全部
 *   node --experimental-websocket tools/inventory-rotation-maps/load.cjs 0002 0003  指定門市
 */
const fs = require('node:fs');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');
const { assertDevEnvironment } = require('../../tests/support/env-guard.cjs');

const dataDir = path.join(__dirname, 'data');

async function main(codes) {
  const { env } = assertDevEnvironment({ root: path.resolve(__dirname, '..', '..') });
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
  const { data: stores, error } = await db.from('stores').select('store_code');
  if (error) throw new Error(`讀門市失敗：${error.message}`);
  const known = new Set(stores.map((s) => s.store_code));
  const all = fs.readdirSync(dataDir).filter((f) => /^\d{4}B?\.json$/.test(f)).map((f) => f.slice(0, -5));
  const missing = codes.filter((c) => !all.includes(c));
  if (missing.length) throw new Error(`沒有這些門市的圖資料：${missing.join(' ')}`);

  let failed = 0;
  for (const code of codes.length ? codes : all) {
    if (!known.has(code)) {
      console.log(code, '菁英網沒有這間門市，跳過');
      continue;
    }
    const map = JSON.parse(fs.readFileSync(path.join(dataDir, `${code}.json`), 'utf8'));
    const source = `外盤公司平面圖；商品表 ${map.tableDate}`;
    const { error: failure } = await db.rpc('workspace_inv_rotation_map_import', {
      p_store_code: code,
      p_pages: map.pages.map((page) => ({ ...page, mapYear: map.mapYear, source })),
      p_links: map.links,
    });
    if (failure) failed += 1;
    console.log(code, failure ? `失敗：${failure.message}` : `已匯入 ${map.pages.length} 頁、${map.links.length} 個對應`);
  }
  if (failed) process.exitCode = 1;
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
