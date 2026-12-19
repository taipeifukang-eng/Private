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
