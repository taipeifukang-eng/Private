import { calendarDays } from './calendar';
import type { Issue, IssueLevel, ParsedSupFile, ParsedSupStore, SupMonth } from './types';

/**
 * 督導預算管報 Excel 解析器。
 * 輸入是 SheetJS 讀出的 workbook 物件（要用 cellFormula: true 讀，才有 cell.f），本檔不讀檔、不依賴 Node API。
 */

export interface WorkbookLike {
  SheetNames: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Sheets: Record<string, any>;
}

export interface ParseExcelOptions {
  year: number;
  /** 檔名，用來取督導名稱（督導-門市管理報表-王建貴.xlsx → 王建貴） */
  fileName?: string | null;
  /** 直接指定督導名稱（優先於檔名） */
  supervisorLabel?: string | null;
  /** 系統登記的督導名稱；與檔案督導不同時加 FILE_SUPERVISOR_MISMATCH */
  expectedSupervisorLabel?: string | null;
}

interface CellLike {
  t?: string;
  v?: unknown;
  f?: string;
  w?: string;
}

const SHEET_RE = /^(\d{4})(0[1-9]|1[0-2])管報$/;
const TITLE_RE = /管理報表\s*(\d{4})\s*年\s*(\d{1,2})\s*月/;

/** 0 起算欄索引 → 欄名（A、B…Z、AA…） */
export function colName(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export { calendarDays };

export function supervisorLabelFromFileName(fileName: string | null | undefined): string | null {
  if (!fileName) return null;
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.xlsx?m?$/i, '');
  const m = /管理報表[\s\-－_]*(.+)$/.exec(base);
  const label = (m ? m[1] : '').trim();
  return label || null;
}

/** 每列的標籤驗證：[列號, 標籤規則, 是否必要（不符就整張表不讀）] */
const LABEL_CHECKS: Array<[number, RegExp, boolean]> = [
  [2, /科目名稱/, true],
  [4, /銷貨收入/, true],
  [7, /毛利|日均/, false],
  [8, /門市毛利/, true],
  [18, /處方箋.*一般/, true],
  [19, /處方箋.*慢/, true],
  [22, /藥師/, true],
  [23, /非藥師/, true],
  [24, /行政/, true],
  [25, /工讀/, true],
  [31, /加班/, true],
  [32, /獎金/, true],
  [35, /房屋/, true],
  [36, /管理費|其他/, true],
  [41, /修繕/, false],
  [42, /行銷/, false],
  [43, /交際/, false],
  [44, /文具/, false],
];

const FIRST_STORE_COL = 2; // C
const LAST_STORE_COL = 12; // M

function textOf(c: CellLike | undefined): string {
  if (!c || c.v === undefined || c.v === null) return '';
  return String(c.v).trim();
}

function stripRef(s: string): string {
  return s.replace(/\$/g, '').replace(/\s+/g, '');
}

/** 解析第 8 列公式：回傳乘的天數（數字或第 1 列儲存格）與尾端一次性加項 */
export function parseGpFormula(
  f: string | undefined,
  rowOneValue: (ref: string) => number | null,
): { days: number | null; oneOff: number } {
  if (!f) return { days: null, oneOff: 0 };
  const s = stripRef(f.replace(/^=/, ''));
  const m = /^([A-Z]+\d+|\d+(?:\.\d+)?)\*([A-Z]+\d+|\d+(?:\.\d+)?)((?:[+-]\d+(?:\.\d+)?)?)$/.exec(s);
  if (!m) return { days: null, oneOff: 0 };
  const oneOff = m[3] ? Number(m[3]) : 0;
  const tokens = [m[1], m[2]];
  let days: number | null = null;
  for (const t of tokens) {
    if (/^\d+(?:\.\d+)?$/.test(t)) {
      days = Number(t);
      break;
    }
  }
  if (days == null) {
    for (const t of tokens) {
      if (/^[A-Z]+1$/.test(t)) {
        const v = rowOneValue(t);
        if (v != null && v > 0 && v <= 31) {
          days = v;
          break;
        }
      }
    }
  }
  return { days, oneOff };
}

/** 第 4 列公式是否由第 8 列推算（C8/0.33、C8/28%、C8*2.96、C8/C3 …） */
export function isDerivedRevenueFormula(f: string | undefined): boolean {
  if (!f) return false;
  return /^[A-Z]+8[*/]/.test(stripRef(f.replace(/^=/, '')));
}

function emptySup(label: string | null): SupMonth {
  return {
    supervisor_label: label,
    daily_gp: null,
    gp_file: null,
    file_days: null,
    one_off: 0,
    revenue_file: null,
    revenue_source: 'estimated',
    implied_margin: null,
    rx_general: null,
    rx_chronic: null,
    hc_pharmacist: 0,
    hc_staff: 0,
    hc_admin: 0,
    hc_parttime: 0,
    overtime: 0,
    bonus: 0,
    rent_house: null,
    rent_other: null,
    rent_source: 'missing',
    repair: null,
    marketing: null,
    entertainment: null,
    stationery: null,
    issues: [],
  };
}

export function parseSupervisorWorkbook(wb: WorkbookLike, opts: ParseExcelOptions): ParsedSupFile {
  const year = opts.year;
  const label = opts.supervisorLabel ?? supervisorLabelFromFileName(opts.fileName);
  const issues: Issue[] = [];
  const result: ParsedSupFile = { supervisorLabel: label, year, stores: [], issues };

  const push = (
    code: string,
    level: IssueLevel,
    message: string,
    ctx: { sheet?: string | null; cell?: string | null; store?: string | null; month?: number | null } = {},
  ) => {
    issues.push({
      code,
      level,
      sheet: ctx.sheet ?? null,
      cell: ctx.cell ?? null,
      store: ctx.store ?? null,
      month: ctx.month ?? null,
      message,
    });
  };

  if (opts.expectedSupervisorLabel && label && opts.expectedSupervisorLabel !== label) {
    push(
      'FILE_SUPERVISOR_MISMATCH',
      'warn',
      `檔名督導「${label}」與系統登記的督導「${opts.expectedSupervisorLabel}」不同`,
    );
  }

  // 1. 找月表：名稱 trim 後比對；順便偵測「名稱年份與標題年份不一致」
  const monthSheets = new Map<number, string>(); // month → 原始工作表名
  let mismatch = false;
  const candidates: Array<{ name: string; sy: number; sm: number }> = [];
  for (const rawName of wb.SheetNames) {
    const name = rawName.trim();
    const m = SHEET_RE.exec(name);
    if (!m) continue;
    const sy = Number(m[1]);
    const sm = Number(m[2]);
    const ws = wb.Sheets[rawName];
    const title = textOf(ws?.A1);
    const tm = TITLE_RE.exec(title);
    const ty = tm ? Number(tm[1]) : null;
    const tmo = tm ? Number(tm[2]) : null;
    if (sy === year) {
      if (tm && (ty !== year || tmo !== sm)) {
        mismatch = true;
        push(
          'SHEET_YEAR_MISMATCH',
          'block',
          `工作表「${name}」的標題寫「${ty}年${tmo}月」，與工作表名稱不一致`,
          { sheet: name, cell: 'A1', month: sm },
        );
        continue;
      }
      monthSheets.set(sm, rawName);
    } else if (ty === year) {
      // 工作表名稱是別的年度，標題卻寫目標年度（例如王郁捷：名稱 2026、標題 2027）。
      // 基準月表（如 202611管報，標題常沿用新年度）只有零星幾張，所以要等確定「完全沒有目標年度的月表」才算整檔拒收。
      candidates.push({ name, sy, sm });
    }
  }
  if (monthSheets.size === 0 && candidates.length > 0) {
    mismatch = true;
    for (const c of candidates) {
      push(
        'SHEET_YEAR_MISMATCH',
        'block',
        `工作表「${c.name}」的名稱是 ${c.sy} 年，但標題寫 ${year} 年，疑似是舊年度資料，整檔拒收，請督導重交 ${year} 年預算`,
        { sheet: c.name, cell: 'A1', month: c.sm },
      );
    }
  }
  if (mismatch) return result;

  for (let m = 1; m <= 12; m++) {
    if (!monthSheets.has(m)) {
      push('SHEET_MISSING', 'block', `缺少工作表「${year}${String(m).padStart(2, '0')}管報」`, { month: m });
    }
  }

  const stores = new Map<string, ParsedSupStore>();

  for (let month = 1; month <= 12; month++) {
    const rawSheet = monthSheets.get(month);
    if (!rawSheet) continue;
    const sheet = rawSheet.trim();
    const ws = wb.Sheets[rawSheet];
    if (!ws) continue;
    const cell = (col: number, row: number): CellLike | undefined => ws[`${colName(col)}${row}`];
    const rowText = (row: number) => `${textOf(ws[`A${row}`])}|${textOf(ws[`B${row}`])}`;

    // 列號＋標籤雙重驗證
    let sheetOk = true;
    const skipRows = new Set<number>();
    for (const [row, re, required] of LABEL_CHECKS) {
      if (!re.test(rowText(row))) {
        if (required) {
          sheetOk = false;
          push('LABEL_MISMATCH', 'block', `第 ${row} 列標籤不符（讀到「${rowText(row).replace('|', ' ')}」），這張表不讀`, {
            sheet,
            cell: `A${row}`,
            month,
          });
        } else {
          skipRows.add(row);
          push('LABEL_MISMATCH', 'warn', `第 ${row} 列標籤不符（讀到「${rowText(row).replace('|', ' ')}」），該列略過`, {
            sheet,
            cell: `A${row}`,
            month,
          });
        }
      }
    }
    if (!sheetOk) continue;

    // 店欄：第 2 列有文字且不是「合計」的欄（C～M）
    const storeCols: Array<{ col: number; raw: string }> = [];
    for (let c = FIRST_STORE_COL; c <= LAST_STORE_COL; c++) {
      const cc = cell(c, 2);
      let t = textOf(cc);
      if (!t && cc?.f && /!/.test(cc.f)) {
        // 王建貴：='2027年報'!C2，快取為空時退而讀年報表同欄
        const fallback = wb.Sheets[`${year}年報`] ?? wb.Sheets[`${year}年報 `];
        t = textOf(fallback?.[`${colName(c)}2`]);
      }
      if (!t || t === '合計') continue;
      storeCols.push({ col: c, raw: t });
    }
    if (storeCols.length > 0 && storeCols[0].col !== FIRST_STORE_COL) {
      push(
        'COLUMN_SHIFT',
        'warn',
        `店名不是從 C 欄開始（第一家店在 ${colName(storeCols[0].col)} 欄），已依第 2 列自動定位`,
        { sheet, month },
      );
    }

    const cols = ws['!cols'] as Array<{ hidden?: boolean } | undefined> | undefined;
    const days = calendarDays(year, month);

    for (const { col, raw } of storeCols) {
      let st = stores.get(raw);
      if (!st) {
        st = { rawName: raw, matchedStoreId: null, months: {} };
        stores.set(raw, st);
      }
      const sup = emptySup(label);
      st.months[month] = sup;
      const seenCodes = new Set<string>();
      const note = (code: string, level: IssueLevel, message: string, row: number | null) => {
        push(code, level, message, {
          sheet,
          cell: row ? `${colName(col)}${row}` : null,
          store: raw,
          month,
        });
        if (!seenCodes.has(code)) {
          seenCodes.add(code);
          sup.issues.push(code);
        }
      };

      if (cols && cols[col]?.hidden) {
        note('HIDDEN_COLUMN', 'info', `「${raw}」所在的 ${colName(col)} 欄是隱藏欄，仍照常讀取`, 2);
      }

      /** 讀數字：空白回 null；錯誤格、文字、公式無快取各自報問題 */
      const readNum = (row: number): number | null => {
        const c = cell(col, row);
        if (!c) return null;
        const addr = `${colName(col)}${row}`;
        if (c.t === 'e') {
          note('ERROR_CELL', 'warn', `${addr} 是錯誤值（${c.w ?? '#ERR'}），已視為空白`, row);
          return null;
        }
        if (c.v === undefined || c.v === null) {
          if (c.f) note('FORMULA_NO_CACHE', 'warn', `${addr} 是公式但沒有計算結果（檔案沒重算過），已視為空白`, row);
          return null;
        }
        if (c.f && (row === 18 || row === 19)) {
          if (c.f.includes('[')) note('EXTERNAL_LINK', 'info', `${addr} 引用外部檔案，改用檔內快取值`, row);
          else if (c.f.includes('!')) note('CROSS_SHEET_FORMULA', 'info', `${addr} 引用其他工作表，改用快取值`, row);
        }
        if (typeof c.v === 'number') return Number.isFinite(c.v) ? c.v : null;
        if (typeof c.v === 'string') {
          const t = c.v.trim();
          if (!t) {
            note('TEXT_IN_NUMBER', 'info', `${addr} 是空白字元，已視為空白`, row);
            return null;
          }
          const n = Number(t.replace(/,/g, ''));
          note('TEXT_IN_NUMBER', 'warn', `${addr} 是文字「${t}」`, row);
          return Number.isFinite(n) ? n : null;
        }
        return null;
      };
      const pos = (v: number | null) => (v != null && v !== 0 ? v : null);

      // 日均、毛利額
      const rowOne = (ref: string): number | null => {
        const c = ws[ref];
        return c && typeof c.v === 'number' ? c.v : null;
      };
      const gpCell = cell(col, 8);
      const gpFile = pos(readNum(8));
      const { days: formulaDays, oneOff } = parseGpFormula(gpCell?.f, rowOne);
      const row7Cell = cell(col, 7);
      let row7Div: number | null = null;
      if (row7Cell?.f) {
        const dm = /^[A-Z]+\d+\/(\d+(?:\.\d+)?)$/.exec(stripRef(row7Cell.f));
        if (dm) row7Div = Number(dm[1]);
      }
      const c1 = rowOne('C1');
      const c1Days = c1 != null && c1 > 0 && c1 <= 31 ? c1 : null;
      const fileDays = formulaDays ?? row7Div ?? c1Days ?? days;
      const calendarMismatch = formulaDays ?? row7Div;

      let daily: number | null = null;
      let dailyIndependent = false;
      // 順序（規格第 4 節）：第 7 列數字 → 第 1 列數字 → 第 7 列文字 → 第 8 列 ÷ 檔內天數
      const row7IsText = !!row7Cell && typeof row7Cell.v === 'string';
      if (!skipRows.has(7) && !row7IsText) {
        daily = pos(readNum(7));
        if (daily != null) dailyIndependent = true;
      }
      if (daily == null) {
        const r1 = rowOne(`${colName(col)}1`);
        if (r1 != null && r1 > 31) {
          daily = r1;
          dailyIndependent = true;
        }
      }
      if (daily == null && !skipRows.has(7) && row7IsText && row7Cell) {
        const t = String(row7Cell.v).trim();
        const tm = /日均\s*([\d,]+(?:\.\d+)?)/.exec(t);
        if (tm) {
          daily = Number(tm[1].replace(/,/g, ''));
          dailyIndependent = true;
          note('GP_TEXT', 'warn', `${colName(col)}7 是文字「${t}」，已取出日均 ${daily}`, 7);
        } else if (t) {
          note('TEXT_IN_NUMBER', 'warn', `${colName(col)}7 是文字「${t}」，無法取出日均`, 7);
        }
      }
      if (daily == null && gpFile != null && fileDays > 0) {
        daily = (gpFile - oneOff) / fileDays;
        note('GP_ONLY', 'info', `只有毛利額沒有日均，以 ${fileDays} 天反推日均`, 8);
      }
      if (gpFile == null && daily == null) {
        note('GP_MISSING', 'warn', '毛利額與日均都沒有', 8);
      }
      if (oneOff !== 0) {
        note('GP_ONE_OFF', 'info', `毛利額公式尾端有一次性加項 ${oneOff}，另列計入督導毛利額`, 8);
      }
      if (calendarMismatch != null && calendarMismatch !== days) {
        note(
          'GP_NOT_DAILY_TIMES_DAYS',
          'warn',
          `毛利額用 ${calendarMismatch} 天計算，當月日曆天數是 ${days} 天`,
          8,
        );
      } else if (calendarMismatch == null && dailyIndependent && gpFile != null && daily != null) {
        if (Math.abs(gpFile - oneOff - daily * fileDays) > Math.max(1, daily * 0.005)) {
          note(
            'GP_NOT_DAILY_TIMES_DAYS',
            'warn',
            `毛利額 ${gpFile} 不等於日均 ${daily} × ${fileDays} 天`,
            8,
          );
        }
      }

      sup.daily_gp = daily;
      sup.gp_file = gpFile;
      sup.file_days = fileDays;
      sup.one_off = oneOff;

      // 營業額
      const row3 = pos(readNum(3));
      const revCell = cell(col, 4);
      const revFile = pos(readNum(4));
      if (revFile != null) {
        sup.revenue_file = revFile;
        sup.revenue_source = isDerivedRevenueFormula(revCell?.f) ? 'derived' : 'file';
        if (gpFile != null) sup.implied_margin = gpFile / revFile;
        if (sup.revenue_source === 'derived') {
          note(
            'REVENUE_DERIVED',
            'info',
            `營業額是由毛利額推算（公式 ${revCell?.f ?? ''}），隱含毛利率 ${
              sup.implied_margin != null ? (sup.implied_margin * 100).toFixed(1) + '%' : '—'
            }`,
            4,
          );
        }
      } else {
        let margin = row3;
        if (margin != null && margin > 1) margin = margin / 100;
        if (margin != null && margin > 0 && margin <= 1) {
          sup.revenue_file = null;
          sup.revenue_source = 'derived';
          sup.implied_margin = margin;
          note('REVENUE_DERIVED', 'info', `營業額空白，以第 3 列毛利率 ${(margin * 100).toFixed(1)}% 推算`, 3);
        } else {
          sup.revenue_source = 'estimated';
          if (gpFile != null || daily != null) {
            note('REVENUE_MISSING', 'warn', '營業額空白，暫用總部毛利率推算（暫估）', 4);
          }
        }
      }

      // 處方箋
      sup.rx_general = readNum(18);
      sup.rx_chronic = readNum(19);
      if (sup.rx_general == null || sup.rx_chronic == null) {
        note('RX_MISSING', 'warn', '一般箋或慢箋張數空白（不自動補 0）', sup.rx_general == null ? 18 : 19);
      }

      // 人數
      sup.hc_pharmacist = readNum(22) ?? 0;
      sup.hc_staff = readNum(23) ?? 0;
      sup.hc_admin = readNum(24) ?? 0;
      sup.hc_parttime = readNum(25) ?? 0;
      const hcSum = sup.hc_pharmacist + sup.hc_staff + sup.hc_admin + sup.hc_parttime;
      if (hcSum === 0) note('HEADCOUNT_MISSING', 'warn', '四種人數都是空白或 0', 22);
      else if (sup.hc_pharmacist === 0) note('NO_PHARMACIST', 'info', '藥師人數是 0', 22);

      sup.overtime = readNum(31) ?? 0;
      sup.bonus = readNum(32) ?? 0;

      // 租金（缺漏沿用在全部月份讀完後處理）
      // 0 是「確實填 0」（例如自有店面），不算缺漏；只有空白或負數才視為缺漏
      const nonNeg = (v: number | null): number | null => (v != null && v >= 0 ? v : null);
      sup.rent_house = nonNeg(readNum(35));
      sup.rent_other = nonNeg(readNum(36));
      sup.rent_source = sup.rent_house != null ? 'file' : 'missing';

      // 其他費用（範本以外的科目）
      sup.repair = skipRows.has(41) ? null : pos(readNum(41));
      sup.marketing = skipRows.has(42) ? null : pos(readNum(42));
      sup.entertainment = skipRows.has(43) ? null : pos(readNum(43));
      sup.stationery = skipRows.has(44) ? null : pos(readNum(44));
    }
  }

  // 租金缺漏沿用、跳變檢查
  for (const st of Array.from(stores.values())) {
    let last: { house: number; other: number | null } | null = null;
    for (let m = 1; m <= 12; m++) {
      const sup = st.months[m];
      if (!sup) continue;
      const ctx = { store: st.rawName, month: m };
      const addIssue = (code: string, level: IssueLevel, message: string) => {
        push(code, level, message, ctx);
        if (!sup.issues.includes(code)) sup.issues.push(code);
      };
      if (sup.rent_house == null) {
        if (last) {
          sup.rent_house = last.house;
          if (sup.rent_other == null) sup.rent_other = last.other;
          sup.rent_source = 'carried';
          addIssue('RENT_CARRIED', 'info', `租金空白，沿用前一個有填的月份（房屋 ${last.house}）`);
        } else {
          sup.rent_source = 'missing';
          addIssue('RENT_MISSING', 'warn', '租金空白，且前面沒有可沿用的月份');
        }
      } else {
        if (last && last.house > 0 && sup.rent_house >= last.house * 3) {
          addIssue('RENT_JUMP', 'warn', `房屋租金由 ${last.house} 跳到 ${sup.rent_house}（3 倍以上），請確認有沒有打錯`);
        }
        last = { house: sup.rent_house, other: sup.rent_other };
      }
    }
  }

  result.stores = Array.from(stores.values());
  return result;
}
