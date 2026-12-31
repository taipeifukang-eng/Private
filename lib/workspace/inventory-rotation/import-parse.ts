// 盤點明細表解析（純函式：工作表 → 結果或錯誤）。欄名與規則沿用 app/api/inventory/result-analysis/route.ts。
import * as XLSX from "xlsx";
import { RotationHttpError } from "./api-rules";
import { isExcludedCode, locationKey, normalizeProductCode } from "./locations";

export const REQUIRED_COLUMNS = ["店號", "店名", "盤點單號", "結案?", "品號", "品名", "單位", "儲位1", "儲位2", "盤差量", "盤差額(會員)", "成本", "單位成本", "庫存量", "庫存額"] as const;
export const MAX_IMPORT_ROWS = 5000;

const NUMBER_COLUMNS = { diffQty: "盤差量", diffMemberAmount: "盤差額(會員)", diffCost: "成本", unitCost: "單位成本", stockQty: "庫存量", stockAmount: "庫存額" } as const;

export type ImportItem = {
  code: string; name: string; unit: string; location1: string; location2: string; locationKey: string;
} & Record<keyof typeof NUMBER_COLUMNS, number>;
export type ParsedImport = {
  storeCode: string; orderNo: string | null; settled: boolean; items: ImportItem[];
  rowCount: number; itemCount: number; excludedCount: number; diffCount: number;
  netAmount: number; grossAmount: number; stockAmount: number; warnings: string[];
};

const bad = (message: string) => new RotationHttpError(400, message);
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function parseImportSheet(sheet: XLSX.WorkSheet): ParsedImport {
  const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null });
  const firstRow = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]).s.r + 1 : 1;
  const headerAt = raw.findIndex((r) => (r || []).map(str).includes("品號"));
  const headers = headerAt < 0 ? [] : raw[headerAt].map(str);
  const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
  if (missing.length) throw bad(`檔案缺少欄位：${missing.join("、")}。請用 DPOS 匯出的盤點明細表`);
  const col = Object.fromEntries(REQUIRED_COLUMNS.map((c) => [c, headers.indexOf(c)])) as Record<(typeof REQUIRED_COLUMNS)[number], number>;

  const items: ImportItem[] = [];
  const seen = new Map<string, number>();
  const orders = new Set<string>();
  const closed = new Set<string>();
  let summary: { member: number; cost: number } | null = null;
  let storeCode = "";

  for (let i = headerAt + 1; i < raw.length; i++) {
    const row = raw[i] || [];
    if (row.every((v) => str(v) === "")) continue;
    const at = `第 ${firstRow + i} 列`;
    const get = (name: (typeof REQUIRED_COLUMNS)[number]) => str(row[col[name]]);
    const num = (name: (typeof REQUIRED_COLUMNS)[number]) => {
      const text = get(name).replace(/,/g, "");
      const n = text === "" ? 0 : Number(text);
      if (!Number.isFinite(n)) throw bad(`${at}的「${name}」不是數字`);
      return n;
    };
    // 合計列：沒有店號、品號、品名、單位、儲位，只有金額
    if (["店號", "品號", "品名", "單位", "儲位1", "儲位2"].every((c) => get(c as "店號") === "")) {
      summary = { member: num("盤差額(會員)"), cost: num("成本") };
      continue;
    }
    let store = get("店號").replace(/\s+/g, "").toUpperCase();
    if (/^\d{1,3}$/.test(store)) store = store.padStart(4, "0");
    if (!store && !storeCode) throw bad(`${at}缺少店號`);
    if (store && storeCode && store !== storeCode) throw bad(`${at}的店號 ${store} 和前面的 ${storeCode} 不同，一個檔案只能有一間門市`);
    storeCode ||= store;
    if (get("盤點單號")) orders.add(get("盤點單號"));
    if (orders.size > 1) throw bad(`${at}的盤點單號和前面不同，一個檔案只能有一張盤點單`);
    closed.add(get("結案?"));

    const code = normalizeProductCode(get("品號"));
    if (!code) throw bad(`${at}缺少品號`);
    if (seen.has(code)) throw bad(`${at}的品號 ${code} 和第 ${seen.get(code)} 列重複`);
    seen.set(code, firstRow + i);
    const item = {
      code, name: get("品名"), unit: get("單位"), location1: get("儲位1"), location2: get("儲位2"), locationKey: locationKey(get("儲位1")),
    } as ImportItem;
    for (const [key, name] of Object.entries(NUMBER_COLUMNS)) item[key as keyof typeof NUMBER_COLUMNS] = num(name);
    items.push(item);
    if (items.length > MAX_IMPORT_ROWS) throw bad(`明細超過 ${MAX_IMPORT_ROWS} 列，請分開匯出`);
  }
  if (!items.length) throw bad("檔案裡沒有任何商品明細");

  const orderNo = Array.from(orders)[0] ?? null;
  const settled = Array.from(closed).every((t) => t !== "" && !t.includes("未"));
  const counted = items.filter((x) => !isExcludedCode(x.code));
  const sum = (list: ImportItem[], pick: (x: ImportItem) => number) => list.reduce((s, x) => s + pick(x), 0);

  const warnings: string[] = [];
  if (!settled) warnings.push("這張盤點單在 DPOS 還沒結案，數字之後可能再變動");
  if (!orderNo) warnings.push("檔案沒有盤點單號（未結案時正常）");
  if (!summary) warnings.push("檔案沒有合計列，無法核對金額是否完整");
  else if (Math.abs(summary.cost - sum(items, (x) => x.diffCost)) >= 1 || Math.abs(summary.member - sum(items, (x) => x.diffMemberAmount)) >= 1) {
    warnings.push("合計列和明細加總不一致，請確認檔案沒有被改過或缺列");
  }

  return {
    storeCode, orderNo, settled, items, warnings,
    rowCount: items.length,
    itemCount: counted.length,
    excludedCount: items.length - counted.length,
    diffCount: counted.filter((x) => x.diffQty !== 0).length,
    netAmount: round2(sum(counted, (x) => x.diffCost)),
    grossAmount: round2(sum(counted, (x) => Math.abs(x.diffCost))),
    stockAmount: round2(sum(counted, (x) => x.stockAmount)),
  };
}
