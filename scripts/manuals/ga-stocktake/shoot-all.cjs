'use strict';
/**
 * 一鍵重跑全部手冊截圖（DEV 預演＋拍照）：
 *   1. 重建乾淨的示範底稿（先 --rollback 再 seed），並用 DEV 參考資料重產示範資料 xlsx（填好版＋有錯版）
 *   2. 依序跑 shoot-ga-1（期初建檔）→ 5（貼標）→ 2（盤點計畫與店長初盤）→ 3（複盤、核准、匯出）→ 4（交接與暫管）
 *   3. 預設拍完就 --rollback 清除並查核；加 --keep 不清除（除錯用）
 * 用法：node scripts/manuals/ga-stocktake/shoot-all.cjs [--keep] [--from=2]
 * 注意：會改 DEV 資料，請先取得 e2e 共用鎖（見 common-rules）。
 */
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..', '..', '..');
const keep = process.argv.includes('--keep');
const from = Number((process.argv.find((a) => a.startsWith('--from=')) || '--from=1').slice(7));
const run = (args, env = {}) => { const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } }); if (r.status) throw new Error(`失敗：node ${args.join(' ')}`); };
(async () => {
  const bad = path.join(os.tmpdir(), '期初建檔示範資料-有錯版.xlsx');
  if (from <= 1) {
    run(['scripts/seed-ga-stocktake-demo-dev.cjs', '--rollback']);
    run(['scripts/seed-ga-stocktake-demo-dev.cjs']);
    run(['scripts/manuals/ga-stocktake/make-demo-xlsx.cjs', `--bad=${bad}`]);
  }
  const stages = { 1: 'shoot-ga-1', 2: 'shoot-ga-5', 3: 'shoot-ga-2', 4: 'shoot-ga-3', 5: 'shoot-ga-4' };
  for (const k of Object.keys(stages).map(Number).filter((n) => n >= from)) {
    console.log(`\n===== ${stages[k]} =====`);
    run([`scripts/manuals/ga-stocktake/${stages[k]}.cjs`], { DEMO_BAD_XLSX: bad });
  }
  if (!keep) run(['scripts/seed-ga-stocktake-demo-dev.cjs', '--rollback']);
})().catch((e) => { console.error(e.message); process.exit(1); });
