import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import {
  parseGpFormula,
  parseSupervisorWorkbook,
  supervisorLabelFromFileName,
  type WorkbookLike,
} from '@/lib/workspace/supervisor-pnl/excel-parse';
import { calcStoreMonth, DEFAULT_TEMPLATE } from '@/lib/workspace/supervisor-pnl/calc';
import type { ParsedSupFile, SupMonth } from '@/lib/workspace/supervisor-pnl/types';

const DIR = 'f:/Desktop/富康程式開發/富康菁英業務網/督導2027管報/';
const file = (n: string) => `${DIR}督導-門市管理報表-${n}.xlsx`;
const available = (n: string) => fs.existsSync(file(n));

const cache = new Map<string, ParsedSupFile>();
function load(name: string): ParsedSupFile {
  let r = cache.get(name);
  if (!r) {
    const wb = XLSX.readFile(file(name), { cellFormula: true });
    r = parseSupervisorWorkbook(wb as unknown as WorkbookLike, { year: 2027, fileName: `督導-門市管理報表-${name}.xlsx` });
    cache.set(name, r);
  }
  return r;
}
const store = (r: ParsedSupFile, raw: string) => r.stores.find((s) => s.rawName === raw)!;
const codes = (r: ParsedSupFile) => new Set(r.issues.map((i) => i.code));

/** 合成最小 workbook（不需要真檔的案例用） */
function fakeSheet(title: string, cells: Record<string, unknown>) {
  const labels: Record<number, [string, string]> = {
    2: ['科目名稱', ''], 4: ['', '銷貨收入-門市'], 7: ['營業毛利', ''], 8: ['', '門市毛利'],
    18: ['', '處方箋張數 (一般)'], 19: ['', '處方箋張數 (慢箋)'], 22: ['', '藥師-人數'], 23: ['', '非藥師-人數'],
    24: ['', '行政-人數'], 25: ['', '工讀生-人數'], 31: ['', '加班費'], 32: ['', '獎金'],
    35: ['', '租金支出-房屋(含稅)'], 36: ['', '租金支出-其他(管理費)'],
  };
  const ws: Record<string, unknown> = { A1: { t: 's', v: title } };
  for (const [r, [a, b]] of Object.entries(labels)) {
    if (a) ws[`A${r}`] = { t: 's', v: a };
    if (b) ws[`B${r}`] = { t: 's', v: b };
  }
  for (const [k, v] of Object.entries(cells)) ws[k] = v;
  return ws;
}

describe('parseGpFormula', () => {
  const none = () => null;
  it('一次性加項、乘數、第 1 列天數', () => {
    expect(parseGpFormula('C7*31+250000', none)).toEqual({ days: 31, oneOff: 250000 });
    expect(parseGpFormula('C7*30', none)).toEqual({ days: 30, oneOff: 0 });
    expect(parseGpFormula('C1*31', () => 22000)).toEqual({ days: 31, oneOff: 0 });
    expect(parseGpFormula('D7*C1', (ref) => (ref === 'C1' ? 28 : null))).toEqual({ days: 28, oneOff: 0 });
    expect(parseGpFormula('C7*$C$1', () => 31)).toEqual({ days: 31, oneOff: 0 });
    expect(parseGpFormula(undefined, none)).toEqual({ days: null, oneOff: 0 });
    expect(parseGpFormula('SUM(C1:C3)', none)).toEqual({ days: null, oneOff: 0 });
  });
  it('檔名取督導名稱', () => {
    expect(supervisorLabelFromFileName('督導-門市管理報表-王建貴.xlsx')).toBe('王建貴');
    expect(supervisorLabelFromFileName('C:\\x\\督導-門市管理報表-葉宸延.xlsx')).toBe('葉宸延');
    expect(supervisorLabelFromFileName('abc.xlsx')).toBeNull();
  });
});

describe('parseSupervisorWorkbook（合成）', () => {
  it('工作表名稱 trim；A1 標題與名稱不一致 → SHEET_YEAR_MISMATCH 並整檔拒收', () => {
    const wb: WorkbookLike = {
      SheetNames: ['202701管報 '],
      Sheets: { '202701管報 ': fakeSheet('管理報表2027年2月份', { C2: { t: 's', v: 'A店' } }) },
    };
    const r = parseSupervisorWorkbook(wb, { year: 2027, supervisorLabel: '甲' });
    expect(r.stores).toEqual([]);
    expect(r.issues.some((i) => i.code === 'SHEET_YEAR_MISMATCH' && i.level === 'block')).toBe(true);
  });

  it('缺月份 → SHEET_MISSING；單月解析：日均文字、一次性加項、錯誤格、公式無快取、空白字元', () => {
    const sheet = fakeSheet('管理報表2027年1月份', {
      C2: { t: 's', v: '測試店' },
      N2: { t: 's', v: '合計' },
      C7: { t: 's', v: '日均 18,000' },
      C8: { t: 'n', v: 558000, f: 'C7*31+10000' },
      C4: { t: 'n', v: 1900000, f: 'C8/0.3' },
      C18: { t: 'e', v: 7, w: '#REF!' },
      C19: { t: 'n', f: 'SUM(A1:A2)' },
      C22: { t: 'n', v: 2 },
      C25: { t: 's', v: ' ' },
    });
    const r = parseSupervisorWorkbook({ SheetNames: ['202701管報'], Sheets: { '202701管報': sheet } }, { year: 2027, supervisorLabel: '甲' });
    expect(r.issues.filter((i) => i.code === 'SHEET_MISSING')).toHaveLength(11);
    const m = r.stores[0].months[1];
    expect(m.daily_gp).toBe(18000);
    expect(m.one_off).toBe(10000);
    expect(m.file_days).toBe(31);
    expect(m.revenue_source).toBe('derived');
    expect(m.rx_general).toBeNull();
    const c = codes(r);
    for (const code of ['GP_TEXT', 'GP_ONE_OFF', 'ERROR_CELL', 'FORMULA_NO_CACHE', 'TEXT_IN_NUMBER', 'RX_MISSING', 'REVENUE_DERIVED']) {
      expect(c.has(code), code).toBe(true);
    }
  });

  it('列標籤不符 → LABEL_MISMATCH（block），該表不讀', () => {
    const sheet = fakeSheet('管理報表2027年1月份', { C2: { t: 's', v: 'A店' }, B8: { t: 's', v: '別的科目' } });
    const r = parseSupervisorWorkbook({ SheetNames: ['202701管報'], Sheets: { '202701管報': sheet } }, { year: 2027 });
    expect(r.issues.some((i) => i.code === 'LABEL_MISMATCH' && i.level === 'block')).toBe(true);
    expect(r.stores).toEqual([]);
  });

  it('督導檔名與系統登記督導不同 → FILE_SUPERVISOR_MISMATCH', () => {
    const r = parseSupervisorWorkbook(
      { SheetNames: [], Sheets: {} },
      { year: 2027, fileName: '督導-門市管理報表-甲.xlsx', expectedSupervisorLabel: '乙' },
    );
    expect(r.issues.some((i) => i.code === 'FILE_SUPERVISOR_MISMATCH')).toBe(true);
  });

  it('隱藏欄 → HIDDEN_COLUMN；店欄不寫死 C～L', () => {
    const sheet = fakeSheet('管理報表2027年3月份', {
      D2: { t: 's', v: 'X店' },
      E2: { t: 's', v: 'Y店' },
      D8: { t: 'n', v: 100000 },
      '!cols': [{}, {}, {}, { hidden: true }],
    });
    const r = parseSupervisorWorkbook({ SheetNames: ['202703管報'], Sheets: { '202703管報': sheet } }, { year: 2027 });
    expect(r.stores.map((s) => s.rawName)).toEqual(['X店', 'Y店']);
    expect(codes(r).has('HIDDEN_COLUMN')).toBe(true);
    expect(codes(r).has('COLUMN_SHIFT')).toBe(true);
  });
});

describe.skipIf(!available('王建貴'))('真檔：王建貴', () => {
  const r = () => load('王建貴');
  it('10 家店、12 月、毛利額 = 第 7 列日均 × 日曆天數、營業額由 C8/C3 推算', () => {
    expect(r().supervisorLabel).toBe('王建貴');
    expect(r().stores).toHaveLength(10);
    expect(r().issues.filter((i) => i.level === 'block')).toEqual([]);
    const m = store(r(), '七堵店').months[1];
    expect(Object.keys(store(r(), '七堵店').months)).toHaveLength(12);
    expect(m.daily_gp).toBe(31000);
    expect(m.gp_file).toBe(961000);
    expect(m.file_days).toBe(31);
    expect(m.revenue_source).toBe('derived');
    expect(m.implied_margin).toBeCloseTo(0.32, 6);
    expect(m.rent_house).toBe(79654);
    expect(m.rx_general).toBe(190);
    expect(store(r(), '七堵店').months[2].file_days).toBe(28);
  });
  it('跨表公式與無藥師只是資訊', () => {
    expect(codes(r()).has('CROSS_SHEET_FORMULA')).toBe(true);
    expect(r().issues.filter((i) => i.code === 'NO_PHARMACIST').every((i) => i.level === 'info')).toBe(true);
  });
});

describe.skipIf(!available('王秉翔'))('真檔：王秉翔', () => {
  const r = () => load('王秉翔');
  it('只有惠國、睦新兩家（空欄略過），天數來自 C1，2 月 28 天', () => {
    expect(r().stores.map((s) => s.rawName)).toEqual(['惠國店', '睦新店']);
    const h = store(r(), '惠國店');
    expect(h.months[1].daily_gp).toBe(20500);
    expect(h.months[1].file_days).toBe(31);
    expect(h.months[2].file_days).toBe(28);
    expect(h.months[1].revenue_source).toBe('derived');
    expect(h.months[1].implied_margin).toBeCloseTo(0.33, 6);
  });
  it('睦新 1 月營業額寫死 2019696 → file；3 月 D3 空白字元 → TEXT_IN_NUMBER；尾端空白的工作表仍被認得', () => {
    const m = store(r(), '睦新店').months[1];
    expect(m.revenue_file).toBe(2019696);
    expect(m.revenue_source).toBe('file');
    expect(r().issues.some((i) => i.code === 'TEXT_IN_NUMBER' && i.month === 3)).toBe(true);
    expect(Object.keys(store(r(), '惠國店').months)).toHaveLength(12);
  });
});

describe.skipIf(!available('王郁捷'))('真檔：王郁捷', () => {
  it('整份是 2026 年實績 → SHEET_YEAR_MISMATCH（block）整檔拒收', () => {
    const r = load('王郁捷');
    expect(r.stores).toEqual([]);
    const mm = r.issues.filter((i) => i.code === 'SHEET_YEAR_MISMATCH');
    expect(mm).toHaveLength(12);
    expect(mm.every((i) => i.level === 'block')).toBe(true);
  });
});

describe.skipIf(!available('王雅璇'))('真檔：王雅璇', () => {
  const r = () => load('王雅璇');
  it('南港 5 月一次性加項 250000、12 月 300000；其他月 0', () => {
    const s = store(r(), '南港店');
    expect(s.months[5].one_off).toBe(250000);
    expect(s.months[5].daily_gp).toBe(39681);
    expect(s.months[12].one_off).toBe(300000);
    expect(s.months[1].one_off).toBe(0);
    expect(s.months[5].issues).toContain('GP_ONE_OFF');
  });
  it('南港 7 月毛利額誤用 30 天 → file_days 30 並警告；營業額由 /33.81% 推算', () => {
    const s = store(r(), '南港店');
    expect(s.months[7].file_days).toBe(30);
    expect(s.months[7].issues).toContain('GP_NOT_DAILY_TIMES_DAYS');
    expect(s.months[1].file_days).toBe(31);
    expect(s.months[1].revenue_source).toBe('derived');
    expect(s.months[1].implied_margin).toBeCloseTo(0.3381, 4);
  });
  it('新欣：日均來自第 7 列公式 D8/30、營業額寫死 → file、租金 6800 → 68000 跳變警告', () => {
    const s = store(r(), '新欣店');
    expect(s.months[5].daily_gp).toBeCloseTo(820000 / 30, 4);
    expect(s.months[5].revenue_source).toBe('file');
    expect(s.months[11].rent_house).toBe(68000);
    expect(r().issues.some((i) => i.code === 'RENT_JUMP' && i.store === '新欣店' && i.level === 'warn')).toBe(true);
  });
  it('一次性加項進入計算：南港 5 月督導毛利額 = 日均 × D + 250000', () => {
    const m = store(r(), '南港店').months[5];
    const l = calcStoreMonth(
      { store_id: 'n', month: 5, hq: null, sup: m, manual: null, fixed_override: null, pick_revenue: null, pick_gp: null },
      'sup',
      { year: 2027, template: DEFAULT_TEMPLATE },
    )!;
    expect(l.gp).toBe(39681 * 31 + 250000);
    expect(l.oneOff).toBe(250000);
  });
});

describe.skipIf(!available('葉宸延'))('真檔：葉宸延', () => {
  const r = () => load('葉宸延');
  it('202702 整排右移一欄：10 家店 12 個月都在，千鎂（M 欄）也讀到', () => {
    expect(r().stores).toHaveLength(10);
    const q = store(r(), '千鎂');
    expect(Object.keys(q.months)).toHaveLength(12);
    expect(q.months[2].gp_file).toBe(308000);
    expect(q.months[2].daily_gp).toBe(11000);
    expect(r().issues.some((i) => i.code === 'COLUMN_SHIFT' && i.month === 2)).toBe(true);
    expect(store(r(), '小港').months[2].gp_file).toBe(504000);
  });
  it('第 7 列文字「日均18000」→ 取出數字；其他月份用毛利額反推', () => {
    const s = store(r(), '小港');
    expect(s.months[1].daily_gp).toBe(18000);
    expect(s.months[1].issues).toContain('GP_TEXT');
    expect(s.months[2].daily_gp).toBe(18000);
    expect(s.months[2].issues).toContain('GP_ONLY');
  });
  it('整列營業額空白 → 暫估 + REVENUE_MISSING（warn）', () => {
    const m = store(r(), '小港').months[1];
    expect(m.revenue_file).toBeNull();
    expect(m.revenue_source).toBe('estimated');
    expect(m.issues).toContain('REVENUE_MISSING');
  });
  it('租金只有部分月份有填：沿用前一個有填的月份並標 carried', () => {
    const s = store(r(), '小港');
    expect(s.months[1].rent_house).toBe(25031);
    expect(s.months[1].rent_source).toBe('file');
    expect(s.months[2].rent_house).toBe(25031);
    expect(s.months[2].rent_source).toBe('carried');
    expect(s.months[2].issues).toContain('RENT_CARRIED');
    expect(s.months[3].rent_source).toBe('carried');
    expect(s.months[4].rent_source).toBe('file');
  });
});

describe.skipIf(!available('蔡佳妤'))('真檔：蔡佳妤', () => {
  it('日均在第 1 列（22000 / 32000），毛利額 = C1×31，營業額 /28% 推算', () => {
    const r = load('蔡佳妤');
    expect(r.stores).toHaveLength(8);
    const a = store(r, '大龍').months[1];
    expect(a.daily_gp).toBe(22000);
    expect(a.gp_file).toBe(682000);
    expect(a.file_days).toBe(31);
    expect(a.revenue_source).toBe('derived');
    expect(a.implied_margin).toBeCloseTo(0.28, 6);
    expect(store(r, '景新').months[1].daily_gp).toBe(32000);
  });
});

describe.skipIf(!available('藍喬怡'))('真檔：藍喬怡', () => {
  const r = () => load('藍喬怡');
  it('店名帶 3 碼代碼原樣保留（比對交給 store-match）', () => {
    expect(r().stores[0].rawName).toBe('018永和店');
    expect(r().stores).toHaveLength(9);
  });
  it('租金只有 1 月有填：2～12 月沿用 1 月並標 carried', () => {
    const s = store(r(), '018永和店');
    expect(s.months[1].rent_house).toBe(159000);
    expect(s.months[1].rent_source).toBe('file');
    for (let m = 2; m <= 12; m++) {
      expect(s.months[m].rent_house, `${m} 月`).toBe(159000);
      expect(s.months[m].rent_source).toBe('carried');
    }
  });
  it('只有毛利額沒有日均 → 以檔內天數反推', () => {
    const m = store(r(), '018永和店').months[1];
    expect(m.gp_file).toBe(775000);
    expect(m.daily_gp).toBe(25000);
    expect(m.revenue_source).toBe('file');
    expect(m.revenue_file).toBe(2420000);
  });
});

describe.skipIf(!available('郭穎榛'))('真檔：郭穎榛', () => {
  const r = () => load('郭穎榛');
  it('營業額 = 毛利 × 2.96 → derived，implied_margin ≈ 1/2.96；富景 ×4 → 0.25', () => {
    const m = store(r(), '東湖店').months[1];
    expect(m.revenue_source).toBe('derived');
    expect(m.implied_margin).toBeCloseTo(1 / 2.96, 6);
    expect(store(r(), '富景店').months[1].implied_margin).toBeCloseTo(0.25, 6);
  });
  it('外部連結公式（處方箋）取快取值、標資訊', () => {
    const m = store(r(), '南港店').months[1];
    expect(m.rx_general).toBe(201);
    expect(r().issues.filter((i) => i.code === 'EXTERNAL_LINK').every((i) => i.level === 'info')).toBe(true);
    expect(codes(r()).has('EXTERNAL_LINK')).toBe(true);
  });
  it('只填整月毛利額的店月：督導毛利額 = 檔內值，不受總部營業天數 D 影響（東科 1 月）', () => {
    const s = r().stores.find((x) => x.rawName.includes('東科'));
    expect(s).toBeTruthy();
    const m = s!.months[1];
    expect(m.issues).toContain('GP_ONLY');
    expect(m.gp_file).not.toBeNull();
    for (const d of [15, 22, 31]) {
      const l = calcStoreMonth(
        {
          store_id: 'x', month: 1,
          hq: { daily_gp: 30000, revenue_json: 3000000, days: d, gross_margin_pct: 32, event_revenue: 0, opening_date: null, is_new: false } as never,
          sup: m, manual: null, fixed_override: null, pick_revenue: null, pick_gp: null,
        },
        'sup',
        { year: 2027, template: DEFAULT_TEMPLATE },
      )!;
      expect(l.gp).toBe(m.gp_file);
    }
  });
  it('南港同時出現在王雅璇與郭穎榛兩份檔案', () => {
    if (!available('王雅璇')) return;
    const a = load('王雅璇').stores.map((s) => s.rawName);
    const b = r().stores.map((s) => s.rawName);
    expect(a.filter((n) => b.includes(n))).toEqual(['南港店']);
  });
});

describe.skipIf(!fs.existsSync(DIR))('真檔：所有檔案共通', () => {
  it('除王郁捷外，7 份都沒有 block 以外的 SHEET 問題，且每家店 12 個月', () => {
    for (const n of ['王建貴', '王秉翔', '王雅璇', '葉宸延', '蔡佳妤', '藍喬怡', '郭穎榛']) {
      if (!available(n)) continue;
      const r = load(n);
      expect(r.issues.filter((i) => i.level === 'block'), n).toEqual([]);
      for (const s of r.stores) expect(Object.keys(s.months).length, `${n} ${s.rawName}`).toBe(12);
    }
  });
  it('每個欄位都是數字或 null，沒有 NaN', () => {
    for (const n of ['王建貴', '王秉翔', '王雅璇', '葉宸延', '蔡佳妤', '藍喬怡', '郭穎榛']) {
      if (!available(n)) continue;
      for (const s of load(n).stores) {
        for (const m of Object.values(s.months) as SupMonth[]) {
          for (const [k, v] of Object.entries(m)) {
            if (typeof v === 'number') expect(Number.isFinite(v), `${n} ${s.rawName} ${k}`).toBe(true);
          }
        }
      }
    }
  });
});

/* ---------- 依標籤找列（插列／刪列） ---------- */

const TEMPLATE_LABELS: Record<number, [string, string]> = {
  2: ['科目名稱', ''], 3: ['營業收入', ''], 4: ['', '銷貨收入-門市'], 5: ['', '健保處方點值'], 6: ['營業收入合計', ''],
  7: ['營業毛利', ''], 8: ['', '門市毛利'], 9: ['', '門市毛利率'], 10: ['', '費用率'], 11: ['', '營業淨利率'],
  12: ['', '健保毛利合計'], 13: ['', '一般箋(70/張)'], 14: ['', '慢箋(120/張)'], 15: ['營業毛利合計', ''],
  16: ['來客數', ''], 17: ['', '門市來客數'], 18: ['', '處方箋張數 (一般)'], 19: ['', '處方箋張數 (慢箋)'],
  20: ['營業費用', ''], 21: ['', '員工人數'], 22: ['', '藥師-人數'], 23: ['', '非藥師-人數'], 24: ['', '行政-人數'],
  25: ['', '工讀生-人數'], 26: ['', '用人費用'], 27: ['110000', '藥師'], 28: ['55000', '非藥師'], 29: ['48500', '行政'],
  30: ['21000', '工讀生'], 31: ['', '加班費'], 32: ['', '獎金'], 33: ['', '用人費用小計'], 34: ['', '租金成本'],
  35: ['', '租金支出-房屋(含稅)'], 36: ['', '租金支出-其他(管理費)'], 37: ['', '租金成本小計'],
  38: ['98000/月/店', '各項攤提'], 39: ['', '水電費用'], 40: ['', '電信網路'], 41: ['', '修繕費'], 42: ['', '行銷費'],
  43: ['', '交際費(敦親睦鄰.年節禮盒)'], 44: ['', '文具用品(ex:印表機.墨水.紙...)'], 45: ['', '雜項費用'],
  46: ['營業費用合計', ''], 47: ['費用率', ''], 48: ['營業淨利', ''],
};
const TEMPLATE_VALUES: Record<string, unknown> = {
  C2: { t: 's', v: '甲店' }, D2: { t: 's', v: '乙店' },
  C3: { t: 'n', v: 0.3 },
  C7: { t: 'n', v: 18000 }, C8: { t: 'n', v: 558000, f: 'C7*31' }, C4: { t: 'n', v: 1900000 },
  D7: { t: 'n', v: 20000 }, D8: { t: 'n', v: 620000, f: 'D7*31' }, D4: { t: 'n', v: 2000000 },
  C18: { t: 'n', v: 1200 }, C19: { t: 'n', v: 300 }, D18: { t: 'n', v: 1500 }, D19: { t: 'n', v: 400 },
  C22: { t: 'n', v: 2 }, C23: { t: 'n', v: 1 }, C24: { t: 'n', v: 1 }, C25: { t: 'n', v: 3 },
  D22: { t: 'n', v: 3 }, D23: { t: 'n', v: 2 }, D24: { t: 'n', v: 0 }, D25: { t: 'n', v: 1 },
  C31: { t: 'n', v: 5000 }, C32: { t: 'n', v: 8000 }, D31: { t: 'n', v: 6000 }, D32: { t: 'n', v: 9000 },
  C35: { t: 'n', v: 60000 }, C36: { t: 'n', v: 3000 }, D35: { t: 'n', v: 70000 }, D36: { t: 'n', v: 4000 },
  C41: { t: 'n', v: 1000 }, C42: { t: 'n', v: 1500 }, C43: { t: 'n', v: 800 }, C44: { t: 'n', v: 500 },
  D41: { t: 'n', v: 1100 }, D42: { t: 'n', v: 1600 }, D43: { t: 'n', v: 900 }, D44: { t: 'n', v: 600 },
};
function templateSheet(): Record<string, any> {
  const ws: Record<string, any> = { A1: { t: 's', v: '管理報表2027年1月份' } };
  for (const [r, [a, b]] of Object.entries(TEMPLATE_LABELS)) {
    if (a) ws[`A${r}`] = { t: 's', v: a };
    if (b) ws[`B${r}`] = { t: 's', v: b };
  }
  for (const [k, v] of Object.entries(TEMPLATE_VALUES)) ws[k] = { ...(v as object) };
  return ws;
}
/** 在第 at 列插入一列（at 以後的列往下移），可附標籤 */
function insertRow(ws: Record<string, any>, at: number, label?: [string, string]) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(ws)) {
    const m = /^([A-Z]+)(\d+)$/.exec(k);
    if (m && Number(m[2]) >= at) out[`${m[1]}${Number(m[2]) + 1}`] = v;
    else out[k] = v;
  }
  if (label) {
    if (label[0]) out[`A${at}`] = { t: 's', v: label[0] };
    if (label[1]) out[`B${at}`] = { t: 's', v: label[1] };
  }
  return out;
}
function deleteRow(ws: Record<string, any>, at: number) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(ws)) {
    const m = /^([A-Z]+)(\d+)$/.exec(k);
    if (m && Number(m[2]) === at) continue;
    if (m && Number(m[2]) > at) out[`${m[1]}${Number(m[2]) - 1}`] = v;
    else out[k] = v;
  }
  return out;
}
const parseOne = (ws: Record<string, any>) =>
  parseSupervisorWorkbook({ SheetNames: ['202701管報'], Sheets: { '202701管報': ws } }, { year: 2027, supervisorLabel: '甲' });
const blocks = (r: ParsedSupFile) => r.issues.filter((i) => i.level === 'block' && i.code !== 'SHEET_MISSING');

describe('依標籤找列', () => {
  const base = parseOne(templateSheet());
  it('標準範本：2 家店、無 block、無 ROW_SHIFTED', () => {
    expect(base.stores.map((s) => s.rawName)).toEqual(['甲店', '乙店']);
    expect(blocks(base)).toEqual([]);
    expect(codes(base).has('ROW_SHIFTED')).toBe(false);
    const m = base.stores[0].months[1];
    expect(m.daily_gp).toBe(18000);
    expect(m.gp_file).toBe(558000);
    expect(m.revenue_file).toBe(1900000);
    expect(m.rx_general).toBe(1200);
    expect(m.rx_chronic).toBe(300);
    expect([m.hc_pharmacist, m.hc_staff, m.hc_admin, m.hc_parttime]).toEqual([2, 1, 1, 3]);
    expect([m.overtime, m.bonus, m.rent_house, m.rent_other]).toEqual([5000, 8000, 60000, 3000]);
    expect([m.repair, m.marketing, m.entertainment, m.stationery]).toEqual([1000, 1500, 800, 500]);
  });

  it('(a) 第 9～17 列之間插入「門市淨毛利率」：讀值相同、無 block、有 ROW_SHIFTED info', () => {
    const r = parseOne(insertRow(templateSheet(), 10, ['', '門市淨毛利率']));
    expect(blocks(r)).toEqual([]);
    expect(r.stores).toEqual(base.stores);
    const sh = r.issues.filter((i) => i.code === 'ROW_SHIFTED');
    expect(sh).toHaveLength(1);
    expect(sh[0].level).toBe('info');
  });

  it('插列後訊息與儲存格位置用實際列號', () => {
    const ws = insertRow(templateSheet(), 10, ['', '門市淨毛利率']);
    ws.C19 = { t: 'e', v: 7, w: '#REF!' }; // 實際第 19 列＝範本第 18 列（處方箋一般）
    const r = parseOne(ws);
    const e = r.issues.find((i) => i.code === 'ERROR_CELL')!;
    expect(e.cell).toBe('C19');
    expect(e.message).toContain('C19');
  });

  it('(b) 刪掉非必要列（第 17 列門市來客數、第 10 列費用率）仍正確讀到', () => {
    for (const at of [17, 10]) {
      const r = parseOne(deleteRow(templateSheet(), at));
      expect(blocks(r), `刪第 ${at} 列`).toEqual([]);
      expect(r.stores).toEqual(base.stores);
      expect(codes(r).has('ROW_SHIFTED')).toBe(true);
    }
  });

  it('(b2) 刪掉選用的第 7 列、修繕費列 → warn 略過，其餘照讀', () => {
    const r = parseOne(deleteRow(templateSheet(), 7));
    expect(blocks(r)).toEqual([]);
    expect(r.issues.some((i) => i.code === 'LABEL_MISMATCH' && i.level === 'warn')).toBe(true);
    expect(r.stores[0].months[1].rx_general).toBe(1200);
    expect(r.stores[0].months[1].gp_file).toBe(558000);
    const r2 = parseOne(deleteRow(templateSheet(), 41));
    expect(blocks(r2)).toEqual([]);
    expect(r2.stores[0].months[1].repair).toBeNull();
    expect(r2.stores[0].months[1].marketing).toBe(1500);
  });

  it('(c) 必要列（處方箋慢箋）整列不見 → block，訊息指出找不到哪一項', () => {
    const r = parseOne(deleteRow(templateSheet(), 19));
    expect(r.stores).toEqual([]);
    const b = blocks(r);
    expect(b).toHaveLength(1);
    expect(b[0].code).toBe('LABEL_MISMATCH');
    expect(b[0].message).toContain('找不到');
    expect(b[0].message).toContain('處方箋張數 (慢箋)');
  });

  it('(d) 混淆列不會誤抓：門市淨毛利率插在第 8 列上方；藥師人數列與薪資單價列', () => {
    const r = parseOne(insertRow(templateSheet(), 8, ['', '門市淨毛利率']));
    expect(blocks(r)).toEqual([]);
    expect(r.stores).toEqual(base.stores);
    // 第 7 列仍是營業毛利（日均），不會被「淨毛利率」搶走
    expect(r.stores[0].months[1].daily_gp).toBe(18000);
    // 人數列被刪掉時不會改抓薪資單價列（藥師／非藥師）
    const ws = templateSheet();
    ws.B27 = { t: 's', v: '藥師' };
    ws.C27 = { t: 'n', v: 99 };
    const r2 = parseOne(deleteRow(ws, 22));
    expect(r2.stores).toEqual([]);
    expect(blocks(r2)[0].message).toContain('藥師-人數');
  });

  it('搜尋範圍上限：同名列離太遠不抓', () => {
    const ws = templateSheet();
    let w = deleteRow(ws, 36); // 管理費列消失
    w = deleteRow(w, 41); w = deleteRow(w, 41); w = deleteRow(w, 41); w = deleteRow(w, 41);
    const r = parseOne(w);
    expect(blocks(r).some((b) => b.message.includes('租金支出-其他'))).toBe(true);
  });

  const realFile = '葉宸延';
  it.skipIf(!available(realFile))('(e) 真檔（葉宸延）每張月表在第 10 列插一列後，讀值與原檔完全相同', () => {
    const wb = XLSX.readFile(file(realFile), { cellFormula: true }) as unknown as WorkbookLike;
    const orig = parseSupervisorWorkbook(wb, { year: 2027, fileName: `督導-門市管理報表-${realFile}.xlsx` });
    const shifted: WorkbookLike = { SheetNames: wb.SheetNames, Sheets: { ...wb.Sheets } };
    for (const n of wb.SheetNames) {
      if (/^\d{6}管報$/.test(n.trim())) shifted.Sheets[n] = insertRow(wb.Sheets[n], 10, ['', '門市淨毛利率']);
    }
    const r = parseSupervisorWorkbook(shifted, { year: 2027, fileName: `督導-門市管理報表-${realFile}.xlsx` });
    expect(r.stores).toEqual(orig.stores);
    expect(r.issues.filter((i) => i.code === 'ROW_SHIFTED').length).toBeGreaterThan(0);
    expect(orig.issues.some((i) => i.code === 'ROW_SHIFTED')).toBe(false);
  });
});
