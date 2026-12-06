'use strict';
// 第 6 段：人資主管「查誰保管哪些設備」（人員設備交接單的建單視窗會列出有保管設備的人與件數；只看不建）。
const L = require('./lib.cjs');
module.exports = async function stage6() {
  const hr = await L.openAs('hr');
  const p = hr.page;
  await L.enterGa(p);
  await L.nav(p, '人員設備交接單');
  await p.getByTestId('custody-create').locator('visible=true').first().click();
  const d = L.dialog(p);
  await d.getByTestId('custody-employee-option').first().waitFor({ timeout: 20000 });
  await L.shot(p, 'hr/shots/09-who-holds.png', [{ sel: d.getByTestId('custody-employee-search'), n: 1 }, { sel: d.getByTestId('custody-employee-option').first(), n: 2 }]);
  console.log('stage6 errors', hr.errors);
  await hr.browser.close();
};
if (require.main === module) module.exports().catch((e) => { console.error(e); process.exit(1); });
