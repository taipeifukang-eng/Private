'use strict';
/**
 * Playwright globalTeardown：清除本次 run 自己登錄在 created.json 的單次資料。
 * 沒有登錄項目時不連 DB。伺服器由 Playwright webServer 關閉（只關自己啟動的）。
 */
const path = require('node:path');
const { readCreated, RUN_ID_RE } = require('./registry.cjs');

/** 補丁 188：清掉測試月份（2030 年以後）的初始化標記。 */
async function clearTestMarks(env) {
  const { createClient } = require('@supabase/supabase-js');
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { error } = await db.from('monthly_store_initializations').delete().gte('year_month', '2030-01');
  if (error) console.error(`清除測試月份初始化標記失敗：${error.message}`);
}

module.exports = async function globalTeardown() {
  const runId = process.env.TEST_RUN_ID;
  if (!runId || !RUN_ID_RE.test(runId)) return;
  const root = path.resolve(__dirname, '..', '..');
  await clearTestMarks(require('./env-guard.cjs').assertDevEnvironment({ root }).env);
  const created = readCreated(path.join(root, 'tests', 'reports', runId, 'created.json'));
  if (!created || !created.entries.some((e) => e.status === 'pending' || e.status === 'failed')) return;
  const { runSweeper } = require('./sweeper.cjs');
  const result = await runSweeper({ root, mode: 'sweep', phase: 'teardown' });
  if (result.orphanCount > 0) {
    console.warn(`[sweeper] teardown 後仍有 ${result.orphanCount} 筆孤兒資料，請查看 tests/reports`);
  }
};
