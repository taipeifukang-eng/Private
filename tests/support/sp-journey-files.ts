import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';

// 各督導損益表 e2e（SP05）用的測試小檔：以程式產生（年度 2099、門市只用 DEV 測試門市），不放真實檔案。
// 檔名帶 ZTT-SP 標記，上傳紀錄會用它被 sweeper 辨識。
export const SPJ_DIR = path.resolve(__dirname, '../fixtures/supervisor-pnl');
export const SPJ_YEAR = 2099;
export const SPJ_ALIAS_NAME = 'ZTT-SP05-別名店';
export const SPJ_HQ_FILE = 'ZTT-SP05-年度目標設定.json';
export const SPJ_SUP_A_FILE = 'ZTT-SP05-督導-門市管理報表-測試甲.xlsx';
export const SPJ_SUP_B_FILE = 'ZTT-SP05-督導-門市管理報表-測試乙.xlsx';

/** 系統內的門市全名（short_name 為空時畫面與比對都用 store_name） */
export const NAME = { zt01: 'ZT 測試門市 01', zt02: 'ZT 測試門市 02', zt03: 'ZT 測試門市 03', vw1: 'Vue 測試一店' } as const;

const dim = (m: number) => new Date(Date.UTC(SPJ_YEAR, m, 0)).getUTCDate();

/** 總部：每店日均與月營業額固定，天數＝日曆天數，因此總部營業額＝JSON 的月營業額。 */
export const HQ = {
  [NAME.zt01]: { daily: 12000, revenue: 1_300_000 },
  [NAME.zt02]: { daily: 9000, revenue: 1_000_000 },
  [NAME.zt03]: { daily: 8000, revenue: 900_000 },
  [NAME.vw1]: { daily: 7000, revenue: 800_000 },
} as const;

/** 督導：日均與月營業額（檔內值） */
export const SUP = {
  [NAME.zt01]: { daily: 10000, revenue: 1_000_000 },
  [NAME.zt02]: { daily: 9500, revenue: 1_100_000 },
  [NAME.zt03]: { daily: 7000, revenue: 800_000 },
  [SPJ_ALIAS_NAME]: { daily: 6000, revenue: 700_000 },
} as const;

export function hqJson() {
  const stores = Object.entries(HQ).map(([name, v]) => ({
    name,
    supervisor: '測試督導區',
    monthTargets: Array.from({ length: 12 }, () => v.daily),
    adjustedMonthRevenueTargets: Array.from({ length: 12 }, () => v.revenue),
    adjustedMonthDays: Array.from({ length: 12 }, (_, i) => dim(i + 1)),
    nextYearGrossMargin: 22.5,
    nextEventRevenueTarget: new Array(12).fill(0),
    openingDate: null,
  }));
  return { exportDate: `${SPJ_YEAR}-12-01T00:00:00.000Z`, nextYear: SPJ_YEAR, stores };
}

type StoreCol = { name: string; daily: number; revenue: number; derived?: boolean; rentBlankFrom?: number; rxChronicBlankMonth?: number };

function monthSheet(month: number, cols: StoreCol[]) {
  const ws: Record<string, any> = {};
  const L = (i: number) => String.fromCharCode(65 + i);
  const put = (a: string, v: string | number, f?: string) => {
    ws[a] = typeof v === 'number' ? { t: 'n', v, ...(f ? { f } : {}) } : { t: 's', v };
  };
  put('A1', `ZT 測試督導管理報表 ${SPJ_YEAR} 年 ${month} 月`);
  const labels: Record<number, string> = {
    2: '科目名稱', 3: '營收毛利率', 4: '銷貨收入', 7: '日均毛利', 8: '門市毛利', 18: '處方箋－一般', 19: '處方箋－慢箋',
    22: '藥師-人數', 23: '非藥師-人數', 24: '行政-人數', 25: '工讀-人數', 31: '加班費', 32: '獎金', 35: '房屋租金', 36: '管理費',
    41: '修繕費', 42: '行銷費', 43: '交際費', 44: '文具用品',
  };
  for (const [r, t] of Object.entries(labels)) put(`A${r}`, t);
  const days = dim(month);
  cols.forEach((c, i) => {
    const col = L(2 + i);
    const gp = c.daily * days;
    put(`${col}2`, c.name);
    if (c.derived) put(`${col}4`, Math.round(gp / 0.25), `${col}8/0.25`);
    else put(`${col}4`, c.revenue);
    put(`${col}7`, c.daily);
    put(`${col}8`, gp, `${col}7*${days}`);
    put(`${col}18`, 100);
    if (c.rxChronicBlankMonth !== month) put(`${col}19`, 20);
    put(`${col}22`, 2);
    put(`${col}23`, 3);
    put(`${col}24`, 1);
    put(`${col}25`, 1);
    put(`${col}31`, 5000);
    put(`${col}32`, 10000);
    if (!c.rentBlankFrom || month < c.rentBlankFrom) {
      put(`${col}35`, 60000);
      put(`${col}36`, 5000);
    }
  });
  ws['!ref'] = `A1:${L(2 + cols.length)}44`;
  return ws;
}

function workbook(cols: StoreCol[]) {
  const wb: XLSX.WorkBook = { SheetNames: [], Sheets: {} };
  for (let m = 1; m <= 12; m++) {
    const name = `${SPJ_YEAR}${String(m).padStart(2, '0')}管報`;
    wb.SheetNames.push(name);
    wb.Sheets[name] = monthSheet(m, cols) as XLSX.WorkSheet;
  }
  return wb;
}

/** 產生三個測試檔到 tests/fixtures/supervisor-pnl/，回傳完整路徑 */
export function writeJourneyFiles() {
  fs.mkdirSync(SPJ_DIR, { recursive: true });
  const hq = path.join(SPJ_DIR, SPJ_HQ_FILE);
  fs.writeFileSync(hq, JSON.stringify(hqJson(), null, 1), 'utf8');
  const a = path.join(SPJ_DIR, SPJ_SUP_A_FILE);
  XLSX.writeFile(
    workbook([
      { name: NAME.zt01, ...SUP[NAME.zt01], rxChronicBlankMonth: 12 },
      { name: NAME.zt02, ...SUP[NAME.zt02], derived: true, rentBlankFrom: 3 },
      { name: SPJ_ALIAS_NAME, ...SUP[SPJ_ALIAS_NAME] },
    ]),
    a,
    { bookType: 'xlsx' },
  );
  const b = path.join(SPJ_DIR, SPJ_SUP_B_FILE);
  XLSX.writeFile(workbook([{ name: NAME.zt03, ...SUP[NAME.zt03] }]), b, { bookType: 'xlsx' });
  return { hq, a, b };
}
