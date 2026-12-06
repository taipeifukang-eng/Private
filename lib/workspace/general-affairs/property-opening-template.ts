// 期初建檔 Excel 填寫範本（規格第 5 節）：系統匯入頁「下載範本」與靜態檔 docs/vue-workspace/manuals/ga-stocktake/ga/期初建檔填寫範本.xlsx 用的是同一份產生邏輯。
// 內容：第 1 頁「說明」（白話填寫說明）、第 2 頁「填寫」（表頭標必填／條件必填、凍結表頭、範例列、下拉選單與數字檢查）、第 3 頁「代碼對照」（管理分類→品類等代碼表）、隱藏的「清單」（下拉選單來源範圍）。
// 純函式、不碰資料庫：呼叫端把參考資料（loadReference）傳進來。檔案用 xlsx-writer 直接組 OOXML 後打包，不新增套件。
import {
  MAX_OPENING_BYTES, MAX_OPENING_QUANTITY, MAX_OPENING_ROW_QUANTITY, MAX_OPENING_ROWS, OPENING_COLUMNS, OPENING_EXAMPLE_MARK,
  OPENING_GUIDE_SHEET_NAME, OPENING_SHEET_NAME, openingHeaderLabel, OPENING_STATUS_BY_LABEL, type OpeningColumn,
} from "./property-import-columns";
import { buildXlsx, colName, type Cell, type SheetDef, type Validation, xmlEscape } from "./xlsx-writer";

export type OpeningTemplateReference = {
  stores: Array<{ store_code: string; store_name?: string | null; short_name?: string | null }>;
  equipmentCategories: Array<{ code: string; name: string }>;
  itemCategories: Array<{ code: string; name: string; mgmt_code: string; default_asset_class_code?: string | null; default_useful_life_years?: number | string | null; is_info_storage?: boolean | null; label_spec?: string | null }>;
  locations: Array<{ code?: string | null; name: string }>;
  departments: Array<{ code?: string | null; name: string }>;
  assetClasses: ReadonlyArray<{ code: string; name: string }>;
  mgmtCategories: Array<{ code: string; name: string }>;
  partCategories?: Array<{ code: string; name: string }>;
};

export const OPENING_LIST_SHEET_NAME = "清單";
export const OPENING_CODES_SHEET_NAME = "代碼對照";
const LABEL_TEXT: Record<string, string> = { BIG: "大標", SMALL: "小標", NONE: "不貼標" };
const fmt = (n: number) => n.toLocaleString("en-US");

// ---------------------------------------------------------------- 說明內容（Excel 說明頁與 HTML 共用）
export type GuideTable = { head: string[]; rows: string[][]; widths?: number[] };
export type GuideSection = { title: string; paragraphs?: string[]; bullets?: string[]; table?: GuideTable };

const RULE_TEXT: Record<string, string> = {
  name: "必填", acquired_at: "必填",
  part_code: "二擇一（與品類代碼）", item_category_code: "二擇一（沒填品號時必填）",
  store_code: "三選一（門市設備）", department: "三選一（總部設備）", location: "三選一（倉庫設備）",
  custodian: "選填（要搭配使用單位）",
};
const EXAMPLE_TEXT: Record<string, string> = {
  part_code: "01MONI001", item_category_code: "MONI", name: "27 吋螢幕", spec: "27 吋 FHD", brand: "華碩", model: "VA27EHE", serial_number: "SN123456（數量 1 才填）",
  acquired_at: "2025-03-15", amount_gross: "25000", amount_net: "23810", quantity: "2", asset_class_code: "71", useful_life_years: "5", equipment_category_code: "IC01",
  store_code: "ZT01", department: "財務部", custodian: "A0123 或 王小明", location: "WH01", location_detail: "收銀台旁", legacy_property_no: "A-0123",
  status: "使用中", part_category_code: "（通常留空）", notes: "舊帳號 12 號",
};

export function openingGuideSections(): GuideSection[] {
  const rowsMax = fmt(MAX_OPENING_ROWS);
  const qtyMax = fmt(MAX_OPENING_QUANTITY);
  return [
    {
      title: "先看這 6 步",
      bullets: [
        `1. 到「${OPENING_SHEET_NAME}」分頁填資料。第一列是欄位名稱，請不要改名、不要刪欄或換欄位順序（名稱後面的「*」「△」符號可以留著）。`,
        `2. 第 2、3 列是範例，名稱開頭有「${OPENING_EXAMPLE_MARK}」，匯入時會自動略過，可以保留也可以刪掉。你的資料從第 4 列開始，一列填一件設備，或一批同款設備（用「數量」欄）。`,
        "3. 欄位名稱後面有「*」的一定要填；有「△」的是「二擇一」或「三選一」，規則在下面「怎麼填才對」。",
        "4. 有下拉選單的欄位（品類代碼、資產分類碼、設備分類代碼、門市代碼、使用單位、庫存位置、狀態、料件分類代碼）可以直接選；選單裡沒有的，請到「代碼對照」分頁確認，或請系統管理員先建立。",
        "5. 存成 .xlsx，回到系統的「期初建檔」頁上傳。系統會先「預檢」（還不會寫入），只要有一列有錯，整批都不會匯入，請依錯誤訊息修正後重傳；全部通過再按「確認匯入」。",
        "6. 匯入後的設備是「草稿」，請到「建檔確認」檢查沒問題再確認；確認後就鎖定，之後只能走異動流程修改。",
      ],
    },
    {
      title: "一次能匯入多少",
      table: {
        head: ["項目", "上限", "說明"],
        widths: [18, 18, 62],
        rows: [
          ["列數", `${rowsMax} 列`, "單次最多這麼多列資料（範例列不算）；超過請分成多個檔案。"],
          ["全檔數量合計", `${qtyMax} 件`, "所有列的「數量」加總不能超過這個數字。"],
          ["單列數量", `${MAX_OPENING_ROW_QUANTITY} 件`, "單一列的數量最多 999 件（財產子編碼只有 3 碼），超過請分成多列；整份檔案合計仍可到 2,000 件。例如要匯入 1,500 件同款，填兩列：999 ＋ 501。"],
          ["檔案大小", `${Math.floor(MAX_OPENING_BYTES / 1024 / 1024)}MB`, "一般 2,000 列的檔案不到 1MB。"],
          ["設備卡號", "同分類同日 999 件", "設備卡號由「設備分類（第二層）＋取得日期＋當天流水 3 碼」組成，同一個設備分類、同一個取得日期一天最多 999 件；同一天取得很多件時請分批或分日期。"],
          ["新品號", "每個品類 999 個", "品號 ＝ 管理分類 2 碼＋品類 4 碼＋流水 3 碼，每個品類最多 999 個新品號；同品類、同名稱、同規格、同廠牌型號的列會共用同一個品號，不會重複建立。"],
        ],
      },
    },
    {
      title: "怎麼填才對",
      bullets: [
        "【品號與品類代碼：二擇一】已經有品號（新品號或舊料號都可以）就填「品號」；沒有品號就填「品類代碼」（4 碼英文，例如 MONI），系統會自動建立新品號。品號還沒有指定品類時，要同時填「品類代碼」，系統會一併改成新品號；品號與品類代碼不一致會報錯。",
        "【放在哪裡：三選一】門市設備填「門市代碼」（保管人由系統帶現任店長，不用填）；總部設備填「使用單位」，可再填「保管人」（員工編號或姓名）；還沒發放、放在倉庫的設備填「庫存位置」（保管人顯示為總務）。三種只能填一種；填了門市代碼就不要再填其他兩種。",
        "【日期】「取得日期」填 YYYY-MM-DD（例如 2025-03-15），或用 Excel 日期格式都可以；系統用它產生設備卡號。",
        `【數量】留空視為 1。同一列填數量 2 以上＝同一批：財產編號共用同一個流水號、每件加 3 碼子編碼（001、002…），並且每件各自建一張設備卡。數量大於 1 時，「序號」與「舊財產編號」要留空（每件不同，請分列填寫）。單一列的數量最多 ${MAX_OPENING_ROW_QUANTITY} 件，超過請分成多列；整份檔案合計仍可到 ${fmt(MAX_OPENING_QUANTITY)} 件。`,
        "【金額：單件、含稅】「含稅金額」填一件的含稅取得金額，不是整列合計；系統用它判斷要列帳、列管或不編號（目前設定：單件含稅 80,000 以上且耐用 2 年以上列帳；20,000 以上列管；資訊儲存設備至少列管；其餘不編財產編號）。「未稅金額」可以空白，填的話不可大於含稅金額。金額不要加幣別符號，千分位逗號可以。",
        "【低價品類】管理分類 03、04、05 的品項，單件含稅未達 20,000 又不是資訊儲存設備，只做數量管理、不需要設備卡，放進這份檔案會報錯，請不要放。管理分類 01、02、06 每件都要建卡。",
        "【資產分類碼與耐用年數】可以留空，系統會帶品類的預設值；需要編財產編號但品類沒有預設資產分類碼時，一定要自己填（11 土地、21 房屋及建物、31 機器設備、41 運輸設備、51 生財器具、61 辦公設備、71 資訊設備、81 租賃資產、91 軟體及資訊系統）。",
        "【設備分類代碼】用來產生設備卡號，要選到「第二層」或其下層的設備分類（例如 IC01）；品號已經綁定設備型號時可以留空。",
        "【舊財產編號】舊紙本的編號，全公司不可重複，同一份檔案內也不能重複；只屬於一件設備。",
        "【狀態】只能填：使用中、暫停使用、備品、退役；留空視為使用中。報廢的設備請不要匯入。",
        "【空白列】整列沒填的列會被略過；列號對得上 Excel 的列號，錯誤訊息會告訴你是第幾列。",
      ],
    },
    {
      title: "欄位說明",
      table: {
        head: ["欄位", "必填規則", "怎麼填", "範例"],
        widths: [20, 18, 62, 28],
        rows: OPENING_COLUMNS.map((c) => [openingHeaderLabel(c), RULE_TEXT[c.key] || "選填", c.hint, EXAMPLE_TEXT[c.key] || ""]),
      },
    },
    {
      title: "常見錯誤與處理",
      table: {
        head: ["看到的訊息", "怎麼處理"],
        widths: [60, 62],
        rows: [
          ["「名稱」必填／請填取得日期", "名稱與取得日期每一列都要填。"],
          ["「品號」與「品類代碼」至少要填一個", "沒有品號就填品類代碼，系統會建立新品號。"],
          ["找不到品類代碼／找不到品號", "到「代碼對照」確認代碼（品類代碼是 4 碼英文）；舊料號也可以填在「品號」。"],
          ["請填門市代碼、使用單位或庫存位置其中一種", "三種放置處要填一種，而且只能填一種。"],
          ["找不到門市代碼，或該門市已停用／找不到使用單位／找不到庫存位置／找不到保管人", "從下拉選單選，或到「代碼對照」確認；使用單位、庫存位置可以填代碼或名稱，但名稱要剛好符合一個。"],
          ["請填設備分類代碼", "品號沒有綁定設備型號時，要填「設備分類代碼」（用來產生設備卡號）。"],
          ["需要財產編號但沒有資產分類碼", "這個品類沒有預設資產分類碼，請在「資產分類碼」欄填 11～91 其中一個。"],
          ["單價未達列管門檻、也不是資訊儲存設備，只做數量管理，不需要建設備卡", "這個品項不用建設備卡，請從檔案中拿掉；若金額填錯請更正含稅金額。"],
          ["數量大於 1 時序號請留空／舊財產編號只屬於一件設備", "序號與舊財產編號每件不同，數量大於 1 時請改成一件一列。"],
          ["舊財產編號已有設備使用（或同一份檔案重複）", "舊編號全公司不可重複，請確認是否已匯入過，或檔案內有重複。"],
          ["日期格式錯誤", "取得日期請用 YYYY-MM-DD，並確認日期存在（例如沒有 2 月 30 日）。"],
          ["資產編號流水已達上限 999", "同一個設備分類、同一個取得日期一天最多 999 件，請分批或分日期。"],
          ["單一列的數量最多 999 件，超過了", "同款數量超過 999 時，請分成多列填寫（例如 1,500 件填 999 ＋ 501 兩列）；整份檔案合計仍可到 2,000 件。"],
          ["全部列的數量合計超過上限／單次最多匯入 2,000 列", "請分成多個檔案匯入。"],
          ["這個檔案已匯入過", "同一個檔案重複上傳不會再寫入第二次；要再匯入請改檔案內容。"],
        ],
      },
    },
  ];
}

// ---------------------------------------------------------------- 範例列
function pickCategory(ref: OpeningTemplateReference, prefer: string[], mgmt = "01") {
  for (const code of prefer) {
    const hit = ref.itemCategories.find((c) => c.code === code);
    if (hit) return hit;
  }
  return ref.itemCategories.find((c) => c.mgmt_code === mgmt) || ref.itemCategories[0];
}

/** 兩列範例（名稱開頭有範例標記）：1 門市設備、數量 2；2 倉庫設備、單件列帳、有序號與舊財產編號。回傳「欄位 key -> 值」。 */
export function openingExampleRows(ref: OpeningTemplateReference): Array<Record<string, string | number>> {
  const cat1 = pickCategory(ref, ["MONI"]);
  const cat2 = pickCategory(ref, ["SERV", "COMP"]);
  const eq = ref.equipmentCategories.find((c) => /^[A-Z]{2}[0-9]{2}$/.test(c.code))?.code || ref.equipmentCategories[0]?.code || "IC01";
  const store = ref.stores[0]?.store_code || "ZT01";
  const loc = ref.locations[0];
  const date = (y: number, m: number, d: number) => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  return [
    { name: `${OPENING_EXAMPLE_MARK}27 吋螢幕（門市設備、同款 2 台）`, item_category_code: cat1?.code || "MONI", spec: "27 吋 FHD", brand: "華碩", model: "VA27EHE", acquired_at: date(2025, 3, 15),
      amount_gross: 25000, amount_net: 23810, quantity: 2, asset_class_code: cat1?.default_asset_class_code || "71", useful_life_years: Number(cat1?.default_useful_life_years || 5),
      equipment_category_code: eq, store_code: store, location_detail: "收銀台旁", status: "使用中", notes: "範例列，匯入時自動略過" },
    { name: `${OPENING_EXAMPLE_MARK}伺服器（倉庫設備、單件列帳）`, item_category_code: cat2?.code || "COMP", spec: "2U 機架式", brand: "Dell", model: "R750", serial_number: "SN-EXAMPLE-01", acquired_at: date(2024, 11, 2),
      amount_gross: 95000, amount_net: 90476, quantity: 1, asset_class_code: cat2?.default_asset_class_code || "71", useful_life_years: Number(cat2?.default_useful_life_years || 5),
      equipment_category_code: eq, location: loc?.code || loc?.name || "WH01", location_detail: "A 區 3 號櫃", legacy_property_no: "A-0123", status: "使用中", notes: "範例列，匯入時自動略過" },
  ];
}

// ---------------------------------------------------------------- 樣式
const S = {
  hdrRequired: 1, hdrConditional: 2, hdrOptional: 3, colText: 4, colDate: 5, exText: 6, exDate: 7, exGeneral: 8,
  title: 9, section: 10, body: 11, tHead: 12, tCell: 13, tCellBold: 14, callout: 15, subtitle: 16,
} as const;

function stylesXml(): string {
  const font = (extra: string) => `<font>${extra}<name val="微軟正黑體"/><family val="2"/></font>`;
  const fonts = [
    font('<sz val="11"/>'), // 0 一般
    font('<b/><sz val="11"/><color rgb="FFFFFFFF"/>'), // 1 白粗體（表頭）
    font('<b/><sz val="11"/>'), // 2 粗體
    font('<i/><sz val="11"/><color rgb="FF7F6000"/>'), // 3 範例（斜體、深黃）
    font('<b/><sz val="18"/><color rgb="FF1F4E79"/>'), // 4 標題
    font('<sz val="11"/><color rgb="FF595959"/>'), // 5 灰字
  ];
  const solid = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', solid("FFC0392B"), solid("FFD68910"), solid("FF5D6D7E"), solid("FFFFF8DC"), solid("FFDCE6F1"), solid("FFF2F4F4"), solid("FFFFF2CC")];
  const side = (n: string) => `<${n} style="thin"><color rgb="FFBFBFBF"/></${n}>`;
  const borders = ["<border><left/><right/><top/><bottom/><diagonal/></border>", `<border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border>`];
  const xf = (o: { numFmt?: number; font?: number; fill?: number; border?: number; h?: string; v?: string; wrap?: boolean }) => {
    const align = o.h || o.v || o.wrap ? `<alignment${o.h ? ` horizontal="${o.h}"` : ""}${o.v ? ` vertical="${o.v}"` : ""}${o.wrap ? ' wrapText="1"' : ""}/>` : "";
    return `<xf numFmtId="${o.numFmt || 0}" fontId="${o.font || 0}" fillId="${o.fill || 0}" borderId="${o.border || 0}" xfId="0"${o.numFmt ? ' applyNumberFormat="1"' : ""}${o.font ? ' applyFont="1"' : ""}${o.fill ? ' applyFill="1"' : ""}${o.border ? ' applyBorder="1"' : ""}${align ? ' applyAlignment="1"' : ""}>${align}</xf>`;
  };
  const xfs = [
    xf({}), // 0
    xf({ font: 1, fill: 2, border: 1, h: "center", v: "center", wrap: true }), // 1 必填表頭（紅）
    xf({ font: 1, fill: 3, border: 1, h: "center", v: "center", wrap: true }), // 2 條件必填表頭（橘）
    xf({ font: 1, fill: 4, border: 1, h: "center", v: "center", wrap: true }), // 3 選填表頭（灰藍）
    xf({ numFmt: 49 }), // 4 文字欄
    xf({ numFmt: 164 }), // 5 日期欄
    xf({ numFmt: 49, font: 3, fill: 5 }), // 6 範例文字
    xf({ numFmt: 164, font: 3, fill: 5, h: "right" }), // 7 範例日期
    xf({ font: 3, fill: 5 }), // 8 範例一般
    xf({ font: 4, v: "center" }), // 9 標題
    xf({ font: 2, fill: 6, v: "center" }), // 10 章節標題
    xf({ v: "top", wrap: true }), // 11 內文
    xf({ font: 2, fill: 6, border: 1, h: "center", v: "center", wrap: true }), // 12 表格表頭
    xf({ border: 1, v: "top", wrap: true }), // 13 表格儲存格
    xf({ font: 2, border: 1, v: "top", wrap: true }), // 14 表格粗體儲存格
    xf({ fill: 8, v: "center", wrap: true }), // 15 提醒
    xf({ font: 5, v: "top", wrap: true }), // 16 副標
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="${fonts.length}">${fonts.join("")}</fonts><fills count="${fills.length}">${fills.join("")}</fills><borders count="${borders.length}">${borders.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

// ---------------------------------------------------------------- 工作表
/** 估算儲存格需要的列高（點）：全形字算 2 個寬度單位。 */
function neededHeight(texts: Array<{ text: string; width: number }>): number {
  let lines = 1;
  for (const { text, width } of texts) {
    let n = 0;
    for (const para of String(text).split("\n")) {
      let units = 0;
      for (const ch of para) units += /[\u0000-ÿ]/.test(ch) ? 1 : 2;
      n += Math.max(1, Math.ceil(units / Math.max(8, width - 2)));
    }
    lines = Math.max(lines, n);
  }
  return Math.max(20, lines * 17 + 6);
}

const GUIDE_WIDTHS = [20, 18, 62, 28];
function guideSheet(): SheetDef {
  const rows: Cell[][] = [];
  const merges: string[] = [];
  const heights: Record<number, number> = {};
  const totalWidth = GUIDE_WIDTHS.reduce((a, b) => a + b, 0);
  const push = (row: Cell[], h?: number) => {
    rows.push(row);
    if (h) heights[rows.length - 1] = h;
    return rows.length;
  };
  const wide = (text: string, style: number) => {
    const r = push([{ v: text, s: style }, { v: null, s: style }, { v: null, s: style }, { v: null, s: style }], neededHeight([{ text, width: totalWidth }]));
    merges.push(`A${r}:D${r}`);
  };
  push([{ v: "期初建檔 Excel 填寫說明", s: S.title }], 34);
  merges.push("A1:D1");
  wide(`適用：總務／財產管理人員把既有設備一次建進系統。這個檔案有 4 個分頁：${OPENING_GUIDE_SHEET_NAME}（本頁）、${OPENING_SHEET_NAME}（要填的資料）、${OPENING_CODES_SHEET_NAME}（查代碼用）、${OPENING_LIST_SHEET_NAME}（隱藏，下拉選單的來源，請勿刪除）。`, S.subtitle);
  wide(`重要：任何一列有錯，整批都不會匯入；先預檢、修正後再確認。單次最多 ${fmt(MAX_OPENING_ROWS)} 列、全檔數量合計 ${fmt(MAX_OPENING_QUANTITY)} 件、單一列的數量最多 ${MAX_OPENING_ROW_QUANTITY} 件（超過請分成多列）。`, S.callout);
  for (const sec of openingGuideSections()) {
    push([]);
    wide(sec.title, S.section);
    for (const p of sec.paragraphs || []) wide(p, S.body);
    for (const b of sec.bullets || []) wide(b, S.body);
    if (sec.table) {
      const t = sec.table;
      const n = t.head.length;
      // 兩欄表格：第一欄占 A:B、第二欄占 C:D；三欄表格：A、B、C:D；四欄表格：A、B、C、D
      const spans: Array<[number, number]> = n === 2 ? [[0, 1], [2, 3]] : n === 3 ? [[0, 0], [1, 1], [2, 3]] : [[0, 0], [1, 1], [2, 2], [3, 3]];
      const widthOf = (span: [number, number]) => GUIDE_WIDTHS.slice(span[0], span[1] + 1).reduce((a, b) => a + b, 0);
      const emit = (cells: string[], styles: number[]) => {
        const row: Cell[] = [null, null, null, null];
        spans.forEach((sp, i) => {
          for (let c = sp[0]; c <= sp[1]; c++) row[c] = { v: c === sp[0] ? cells[i] : null, s: styles[i] };
        });
        const h = neededHeight(cells.map((text, i) => ({ text, width: widthOf(spans[i]) })));
        const r = push(row, h);
        spans.forEach((sp) => { if (sp[1] > sp[0]) merges.push(`${colName(sp[0])}${r}:${colName(sp[1])}${r}`); });
      };
      emit(t.head, t.head.map(() => S.tHead));
      for (const cells of t.rows) emit(cells, cells.map((_, i) => (i === 0 ? S.tCellBold : S.tCell)));
    }
  }
  push([]);
  wide("資料來源：本檔「代碼對照」「清單」兩頁是下載當下系統裡啟用中的代碼；之後系統新增或停用代碼，請重新下載範本。", S.subtitle);
  return { name: OPENING_GUIDE_SHEET_NAME, rows, merges, rowHeights: heights, columns: GUIDE_WIDTHS.map((width) => ({ width })), tabColor: "FF1F4E79" };
}

const COLUMN_WIDTH: Record<string, number> = { name: 30, spec: 24, brand: 14, model: 16, location_detail: 24, notes: 28, legacy_property_no: 16, serial_number: 16 };

type ListDef = { key: string; head: string; values: string[] };
function listDefs(ref: OpeningTemplateReference): ListDef[] {
  const uniq = (xs: Array<string | null | undefined>) => Array.from(new Set(xs.map((x) => String(x ?? "").trim()).filter(Boolean)));
  return [
    { key: "item_category_code", head: "品類代碼", values: uniq(ref.itemCategories.map((c) => c.code)) },
    { key: "asset_class_code", head: "資產分類碼", values: uniq(ref.assetClasses.map((c) => c.code)) },
    { key: "equipment_category_code", head: "設備分類代碼", values: uniq(ref.equipmentCategories.map((c) => c.code)) },
    { key: "store_code", head: "門市代碼", values: uniq(ref.stores.map((s) => s.store_code)) },
    { key: "department", head: "使用單位", values: uniq(ref.departments.map((d) => d.code || d.name)) },
    { key: "location", head: "庫存位置", values: uniq(ref.locations.map((l) => l.code || l.name)) },
    { key: "status", head: "狀態", values: Object.keys(OPENING_STATUS_BY_LABEL) },
    { key: "part_category_code", head: "料件分類代碼", values: uniq((ref.partCategories || []).map((c) => c.code)) },
  ];
}

function listSheet(lists: ListDef[]): SheetDef {
  const height = Math.max(1, ...lists.map((l) => l.values.length)) + 1;
  const rows: Cell[][] = [];
  for (let r = 0; r < height; r++) rows.push(lists.map((l) => (r === 0 ? { v: l.head, s: S.tHead } : { v: l.values[r - 1] ?? null, s: S.colText })));
  return { name: OPENING_LIST_SHEET_NAME, rows, columns: lists.map(() => ({ width: 18 })), hidden: true };
}

function fillSheet(ref: OpeningTemplateReference, lists: ListDef[]): SheetDef {
  const cols = OPENING_COLUMNS;
  const header: Cell[] = cols.map((c) => ({ v: openingHeaderLabel(c), s: c.required ? S.hdrRequired : openingHeaderLabel(c) !== c.header ? S.hdrConditional : S.hdrOptional }));
  const examples = openingExampleRows(ref).map((ex) => cols.map((c): Cell => {
    const v = ex[c.key];
    if (v === undefined || v === "") return { v: null, s: c.date ? S.exDate : c.text ? S.exText : S.exGeneral };
    return { v, s: c.date ? S.exDate : c.text || typeof v === "string" ? S.exText : S.exGeneral };
  }));
  const rows: Cell[][] = [header, ...examples];
  const lastRow = MAX_OPENING_ROWS + 1 + examples.length; // 資料驗證涵蓋到第 N 列
  const validations: Validation[] = [];
  const colIndex = (key: string) => cols.findIndex((c) => c.key === key);
  for (const l of lists) {
    const i = colIndex(l.key);
    if (i < 0 || !l.values.length) continue;
    const letter = colName(i);
    const col = cols[i] as OpeningColumn;
    validations.push({
      sqref: `${letter}2:${letter}${lastRow}`, type: "list", formula1: `'${OPENING_LIST_SHEET_NAME}'!$${colName(lists.indexOf(l))}$2:$${colName(lists.indexOf(l))}$${l.values.length + 1}`,
      errorStyle: "warning", errorTitle: `${col.header}不在清單中`, error: `「${col.header}」不在下拉選單裡，請對照「${OPENING_CODES_SHEET_NAME}」分頁；確定要用請按「是」，上傳時系統會再檢查。`,
      promptTitle: col.header, prompt: col.hint.slice(0, 200),
    });
  }
  const numeric = (key: string, v: Omit<Validation, "sqref">) => {
    const i = colIndex(key);
    if (i >= 0) validations.push({ sqref: `${colName(i)}2:${colName(i)}${lastRow}`, ...v });
  };
  numeric("quantity", { type: "whole", operator: "between", formula1: "1", formula2: String(MAX_OPENING_ROW_QUANTITY), errorTitle: "數量不正確", error: `數量要是 1 到 ${MAX_OPENING_ROW_QUANTITY} 的整數。`, promptTitle: "數量", prompt: `整數 1 到 ${MAX_OPENING_ROW_QUANTITY}，留空視為 1；全檔合計最多 ${fmt(MAX_OPENING_QUANTITY)} 件。` });
  numeric("amount_gross", { type: "decimal", operator: "greaterThanOrEqual", formula1: "0", errorTitle: "金額不正確", error: "金額要是不小於 0 的數字（單件的含稅金額）。", promptTitle: "含稅金額", prompt: "單件的含稅取得金額，不是整列合計。" });
  numeric("amount_net", { type: "decimal", operator: "greaterThanOrEqual", formula1: "0", errorTitle: "金額不正確", error: "金額要是不小於 0 的數字，且不可大於含稅金額。", promptTitle: "未稅金額", prompt: "單件的未稅取得金額，可空白；不可大於含稅金額。" });
  numeric("useful_life_years", { type: "decimal", operator: "between", formula1: "0", formula2: "99", errorTitle: "耐用年數不正確", error: "耐用年數要在 0 到 99 之間。", promptTitle: "耐用年數", prompt: "單位：年，可空白（帶品類的預設值）。" });
  return {
    name: OPENING_SHEET_NAME, rows, validations, freezeRows: 1, tabColor: "FFC0392B",
    rowHeights: { 0: 36 },
    columns: cols.map((c) => ({ width: COLUMN_WIDTH[c.key] || Math.max(12, c.header.length * 2 + 4), style: c.date ? S.colDate : c.text ? S.colText : undefined })),
  };
}

function codesSheet(ref: OpeningTemplateReference): SheetDef {
  const widths = [16, 24, 16, 28, 16, 16, 16, 16];
  const rows: Cell[][] = [];
  const merges: string[] = [];
  const heights: Record<number, number> = {};
  const n = widths.length;
  const pad = (cells: Cell[]) => cells.concat(Array.from({ length: Math.max(0, n - cells.length) }, () => null));
  rows.push(pad([{ v: "代碼對照（只供查詢，匯入時不讀這一頁）", s: S.title }]));
  heights[0] = 34;
  merges.push(`A1:${colName(n - 1)}1`);
  const section = (title: string, head: string[], data: Array<Array<string | number | null | undefined>>) => {
    rows.push(pad([]));
    rows.push(pad([{ v: title, s: S.section }, ...Array.from({ length: n - 1 }, () => ({ v: null, s: S.section }))]));
    merges.push(`A${rows.length}:${colName(n - 1)}${rows.length}`);
    rows.push(pad(head.map((h) => ({ v: h, s: S.tHead }))));
    if (!data.length) rows.push(pad([{ v: "（沒有資料）", s: S.tCell }]));
    for (const d of data) rows.push(pad(d.map((v, i) => ({ v: v === undefined || v === null || v === "" ? null : typeof v === "number" ? v : String(v), s: i === 0 ? S.tCellBold : S.tCell }))));
  };
  const mgmtName = new Map(ref.mgmtCategories.map((m) => [m.code, m.name]));
  const byMgmt = [...ref.itemCategories].sort((a, b) => a.mgmt_code.localeCompare(b.mgmt_code) || a.code.localeCompare(b.code));
  section("管理分類 → 品類（品號 ＝ 管理分類 2 碼＋品類 4 碼＋流水 3 碼）", ["管理分類碼", "管理分類名稱", "品類代碼", "品類名稱", "預設資產分類碼", "預設耐用年數", "資訊儲存設備", "標籤規格"],
    byMgmt.map((c) => [c.mgmt_code, mgmtName.get(c.mgmt_code) || "", c.code, c.name, c.default_asset_class_code || "", c.default_useful_life_years === null || c.default_useful_life_years === undefined ? "" : Number(c.default_useful_life_years), c.is_info_storage ? "是" : "", LABEL_TEXT[c.label_spec || ""] || c.label_spec || ""]));
  section("資產分類碼", ["資產分類碼", "名稱"], ref.assetClasses.map((c) => [c.code, c.name]));
  section("設備分類代碼（用來產生設備卡號，要選第二層或其下層）", ["設備分類代碼", "名稱"], ref.equipmentCategories.map((c) => [c.code, c.name]));
  section("門市代碼", ["門市代碼", "門市名稱"], ref.stores.map((s) => [s.store_code, s.short_name || s.store_name || ""]));
  section("使用單位（總部設備；可填代碼或名稱）", ["使用單位代碼", "使用單位名稱"], ref.departments.map((d) => [d.code || "", d.name]));
  section("庫存位置（倉庫設備；可填代碼或名稱）", ["庫存位置代碼", "庫存位置名稱"], ref.locations.map((l) => [l.code || "", l.name]));
  section("狀態", ["狀態", "說明"], [["使用中", "預設值，留空就是使用中"], ["暫停使用", "暫時停用，之後可能再用"], ["備品", "備用品"], ["退役", "已不用但保留紀錄；報廢請走報廢單，不要匯入"]]);
  section("料件分類代碼（選填：系統為新品號建立料件時放的分類；沒填就放「期初建檔設備」）", ["料件分類代碼", "名稱"], (ref.partCategories || []).map((c) => [c.code, c.name]));
  return { name: OPENING_CODES_SHEET_NAME, rows, merges, rowHeights: heights, columns: widths.map((width) => ({ width })), tabColor: "FF5D6D7E" };
}

/** 產生期初建檔填寫範本（.xlsx）。 */
export function buildOpeningTemplate(ref: OpeningTemplateReference): Buffer {
  const lists = listDefs(ref);
  return buildXlsx([guideSheet(), fillSheet(ref, lists), codesSheet(ref), listSheet(lists)], stylesXml());
}

// ---------------------------------------------------------------- 填寫說明 HTML（簡潔、可列印、手機可讀）
export function renderOpeningGuideHtml(ref?: OpeningTemplateReference): string {
  const esc = xmlEscape;
  const sections = openingGuideSections();
  const examples = ref ? openingExampleRows(ref) : [];
  const parts: string[] = [];
  for (const sec of sections) {
    parts.push(`<section><h2>${esc(sec.title)}</h2>`);
    for (const p of sec.paragraphs || []) parts.push(`<p>${esc(p)}</p>`);
    if (sec.bullets?.length) parts.push(`<ul>${sec.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`);
    if (sec.table) {
      const t = sec.table;
      parts.push(`<div class="tw"><table><thead><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((c, i) => `<td data-label="${esc(t.head[i] || "")}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    }
    parts.push("</section>");
  }
  if (examples.length) {
    const dateText = (v: string | number | undefined) => {
      if (typeof v !== "number") return v === undefined ? "" : String(v);
      const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
      return d.toISOString().slice(0, 10);
    };
    const rows = OPENING_COLUMNS.map((c) => `<tr><th scope="row">${esc(openingHeaderLabel(c))}</th>${examples.map((ex, i) => `<td data-label="範例 ${i + 1}">${esc(c.date ? dateText(ex[c.key]) : ex[c.key] === undefined ? "" : String(ex[c.key]))}</td>`).join("")}</tr>`).join("");
    parts.push(`<section><h2>範例（範本「${esc(OPENING_SHEET_NAME)}」分頁第 2、3 列）</h2><p>範例列的名稱開頭有「${esc(OPENING_EXAMPLE_MARK)}」，匯入時會自動略過。範例一是門市設備（同款 2 台，財產編號共用流水加 3 碼子編碼），範例二是倉庫設備（單件、列帳、有序號與舊財產編號）。</p><div class="tw"><table class="ex"><thead><tr><th>欄位</th>${examples.map((_, i) => `<th>範例 ${i + 1}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div></section>`);
  }
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>期初建檔填寫說明</title>
<style>
:root { --ink:#1f2933; --muted:#5d6b78; --line:#d5dde5; --accent:#1f4e79; --bg:#ffffff; --soft:#f3f6f9; --warn:#fff6d6; }
* { box-sizing: border-box; }
body { margin:0; font:16px/1.7 "Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif; color:var(--ink); background:var(--bg); }
main { max-width: 980px; margin: 0 auto; padding: 24px 16px 56px; }
h1 { font-size: 26px; margin: 0 0 6px; color: var(--accent); }
h2 { font-size: 19px; margin: 32px 0 10px; padding: 6px 10px; background: var(--soft); border-left: 4px solid var(--accent); }
p, li { margin: 6px 0; }
ul { padding-left: 1.2em; }
.lead { color: var(--muted); margin: 0 0 14px; }
.notice { background: var(--warn); border: 1px solid #ecd98a; border-radius: 6px; padding: 10px 14px; margin: 12px 0; }
.tw { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 15px; }
th, td { border: 1px solid var(--line); padding: 7px 9px; text-align: left; vertical-align: top; }
thead th { background: var(--soft); white-space: nowrap; }
tbody th { background: #fafcfd; white-space: nowrap; font-weight: 600; }
td:first-child { font-weight: 600; }
.ex td:first-child { font-weight: 400; }
footer { margin-top: 36px; color: var(--muted); font-size: 14px; }
@media (max-width: 640px) {
  body { font-size: 15px; }
  table, thead, tbody, tr, th, td { display: block; }
  thead { position: absolute; left: -9999px; }
  tr { border: 1px solid var(--line); border-radius: 6px; margin: 0 0 10px; padding: 4px 0; }
  td, tbody th { border: 0; padding: 4px 10px; }
  td::before { content: attr(data-label) "："; color: var(--muted); font-weight: 400; }
  td:first-child::before { content: ""; }
}
@media print {
  main { max-width: none; padding: 0; }
  h2 { break-after: avoid; }
  tr { break-inside: avoid; }
  .tw { overflow: visible; }
}
</style>
</head>
<body>
<main>
<h1>期初建檔 Excel 填寫說明</h1>
<p class="lead">適用：總務／財產管理人員把既有設備一次建進系統。請先下載「期初建檔填寫範本.xlsx」，依本說明填寫後，到系統「期初建檔」頁上傳。</p>
<div class="notice">任何一列有錯，整批都不會匯入；系統會先預檢（還不會寫入），修正後再確認匯入。單次最多 ${esc(fmt(MAX_OPENING_ROWS))} 列、全檔數量合計 ${esc(fmt(MAX_OPENING_QUANTITY))} 件、單列數量最多 ${MAX_OPENING_ROW_QUANTITY} 件。</div>
${parts.join("\n")}
<footer>範本的「代碼對照」「清單」兩頁是下載當下系統裡啟用中的代碼；系統新增或停用代碼後，請重新下載範本。</footer>
</main>
</body>
</html>
`;
}

