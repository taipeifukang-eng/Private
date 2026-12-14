// QR 標籤列印文件（60 x 25 mm，一張一頁，沿用舊版版型）。獨立列印視窗，不受工作台版面（捲動容器、頁籤）影響。
export type LabelItem = { id: string; type: "EQUIPMENT" | "FACILITY"; name: string; code: string | null; storeCode: string | null; storeName: string | null; qrUrl: string; svg: string; warnings: string[];
  /** F3 型號貼標位置說明與範例圖（只用在畫面，不進列印文件） */
  label_hint?: { note: string | null; image: { url: string | null; file_name: string } | null } | null;
  /** 品類標籤規格 BIG 大標／SMALL 小標／NONE 存放處標籤；沒有（尚未指定品類的舊設備）維持舊式 60 x 25 mm。 */
  labelSpec?: string | null;
  /** 財產編號（只印在大標上）、品類名稱、放置處文字（存放處標籤與大標用）。 */
  propertyNo?: string | null; categoryName?: string | null; place?: string;
  /** 設備卡還在等門市確認收貨（只能印標籤；畫面標「待門市確認」，不印在標籤上）。 */
  pendingConfirm?: boolean };

export const EXCLUDE_TEXT: Record<string, string> = {
  SCRAPPED: "已報廢，QR 已作廢", RETIRED: "已退役，QR 已作廢", DELETED: "已刪除，QR 已作廢", REVOKED: "QR 已作廢", NO_TOKEN: "沒有 QR 代碼", NOT_FOUND: "找不到這筆資料",
};

export const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export function buildPrintDocument(items: LabelItem[], opts: { watermark: boolean; noun: string }) {
  const cards = items
    .map((item) => {
      const hasCode = !!item.code;
      const note = hasCode ? "掃描查看門市、位置、照片、維修入口與保固狀態" : `此標籤可掃描，但建議先補上正式${opts.noun}編號再貼標`;
      return `<article class="label" data-testid="print-label"><div class="row"><div class="qr">${item.svg}</div><div class="txt"><div class="cap">${escapeHtml(opts.noun)}編號</div><div class="code${hasCode ? "" : " missing"}">${escapeHtml(item.code || "尚未設定編號")}</div><div class="nm">${escapeHtml(item.name)}</div></div></div><div class="note">${escapeHtml(note)}</div>${opts.watermark ? '<span class="wm">測試</span>' : ""}</article>`;
    })
    .join("");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${escapeHtml(opts.noun)} QR 標籤列印</title><style>
@page { size: 60mm 25mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; font-family: "Noto Sans TC", "Microsoft JhengHei", sans-serif; color: #111; }
.label { position: relative; width: 60mm; height: 25mm; padding: 2mm; overflow: hidden; page-break-after: always; break-after: page; page-break-inside: avoid; }
.label:last-child { page-break-after: auto; break-after: auto; }
.row { display: flex; gap: 2mm; }
.qr { width: 19mm; height: 19mm; flex: none; }
.qr svg { width: 100%; height: 100%; display: block; }
.txt { min-width: 0; flex: 1; }
.cap { font-size: 6pt; color: #555; }
.code { font-size: 10pt; font-weight: 800; line-height: 1.1; overflow-wrap: anywhere; }
.code.missing { color: #c00; }
.nm { margin-top: 1mm; font-size: 7pt; font-weight: 700; line-height: 1.2; max-height: 2.4em; overflow: hidden; }
.note { margin-top: 0.8mm; font-size: 5.5pt; line-height: 1.15; color: #555; }
.wm { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 26pt; font-weight: 900; color: rgba(210, 0, 0, 0.3); transform: rotate(-18deg); letter-spacing: 3pt; }
@media screen { body { padding: 8px; background: #eee; } .label { background: #fff; margin: 0 0 8px; border: 1px solid #ccc; } }
</style></head><body>${cards}</body></html>`;
}

export type SpecLabelGroup = "BIG" | "SMALL" | "NONE";
const SPEC_PAGE: Record<SpecLabelGroup, string> = { BIG: "100mm 40mm", SMALL: "25mm 15mm", NONE: "60mm 25mm" };
/** 設備卡號（品類 4 碼＋取得日期 8 碼＋流水 3 碼，例 MONI20261206001）拆成三行（小標寬度只有 25 mm）；格式不符就一行。 */
export function splitCode(code: string | null | undefined): string[] {
  const c = (code || "").trim();
  const m = /^([A-Z]{4})([0-9]{8})([0-9]{3})$/.exec(c);
  return m ? [m[1], m[2], m[3]] : c ? [c] : [];
}

/**
 * 依品類標籤規格列印（一次只能列印同一種尺寸，不同尺寸要分開列印）：
 * BIG 大標 100 x 40 mm（QR、設備卡號、財產編號、名稱、品類與放置處）；SMALL 小標 25 x 15 mm（只印 QR 與設備卡號）；
 * NONE 存放處標籤 60 x 25 mm（貼在存放處、不貼在物品上：QR、設備卡號、名稱、存放處）。
 */
export function buildSpecPrintDocument(items: LabelItem[], spec: SpecLabelGroup, opts: { watermark: boolean }) {
  const wm = opts.watermark ? '<span class="wm">測試</span>' : "";
  const cards = items.map((item) => {
    const code = item.code ? escapeHtml(item.code) : '<span class="missing">尚未設定編號</span>';
    if (spec === "SMALL") {
      const lines = splitCode(item.code).map((l) => escapeHtml(l)).join("<br>");
      return `<article class="label small" data-testid="print-label" data-spec="SMALL"><div class="qr">${item.svg}</div><div class="codes${item.code ? "" : " missing"}">${lines || "無編號"}</div>${wm}</article>`;
    }
    if (spec === "BIG") {
      const pno = item.propertyNo ? `<div class="cap">財產編號</div><div class="pno">${escapeHtml(item.propertyNo)}</div>` : "";
      const where = [item.categoryName, item.place || [item.storeCode, item.storeName].filter(Boolean).join(" ")].filter(Boolean).map((v) => escapeHtml(v)).join("　");
      return `<article class="label big" data-testid="print-label" data-spec="BIG"><div class="qr">${item.svg}</div><div class="txt">${pno}<div class="cap">設備卡號</div><div class="code${item.code ? "" : " missing"}">${code}</div><div class="nm">${escapeHtml(item.name)}</div><div class="meta">${where}</div></div>${wm}</article>`;
    }
    const where = escapeHtml(item.place || [item.storeCode, item.storeName].filter(Boolean).join(" "));
    return `<article class="label store" data-testid="print-label" data-spec="NONE"><div class="qr">${item.svg}</div><div class="txt"><div class="cap">存放處標籤（貼在存放處）</div><div class="code${item.code ? "" : " missing"}">${code}</div><div class="nm">${escapeHtml(item.name)}</div><div class="meta">${where}</div></div>${wm}</article>`;
  }).join("");
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>設備標籤列印（${spec === "BIG" ? "大標" : spec === "SMALL" ? "小標" : "存放處標籤"}）</title><style>
@page { size: ${SPEC_PAGE[spec]}; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; font-family: "Noto Sans TC", "Microsoft JhengHei", sans-serif; color: #111; }
.label { position: relative; overflow: hidden; page-break-after: always; break-after: page; page-break-inside: avoid; display: flex; }
.label:last-child { page-break-after: auto; break-after: auto; }
.qr svg { width: 100%; height: 100%; display: block; }
.missing { color: #c00; }
.cap { color: #555; }
.wm { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-weight: 900; color: rgba(210, 0, 0, 0.3); transform: rotate(-18deg); letter-spacing: 3pt; }
.big { width: 100mm; height: 40mm; padding: 3mm; gap: 4mm; }
.big .qr { width: 32mm; height: 32mm; flex: none; }
.big .txt { min-width: 0; flex: 1; display: flex; flex-direction: column; justify-content: center; }
.big .cap { font-size: 7pt; }
.big .pno { font-size: 14pt; font-weight: 800; line-height: 1.1; letter-spacing: 0.3pt; margin-bottom: 1.5mm; overflow-wrap: anywhere; }
.big .code { font-size: 11pt; font-weight: 700; line-height: 1.1; overflow-wrap: anywhere; }
.big .nm { margin-top: 1.5mm; font-size: 10pt; font-weight: 700; line-height: 1.2; max-height: 2.4em; overflow: hidden; }
.big .meta { margin-top: 1mm; font-size: 7.5pt; color: #444; line-height: 1.2; max-height: 2.4em; overflow: hidden; }
.big .wm { font-size: 40pt; }
.small { width: 25mm; height: 15mm; padding: 1.2mm; gap: 1mm; align-items: center; }
.small .qr { width: 12mm; height: 12mm; flex: none; }
.small .codes { font-size: 4.6pt; font-weight: 700; line-height: 1.25; letter-spacing: 0; overflow-wrap: anywhere; }
.small .wm { font-size: 12pt; }
.store { width: 60mm; height: 25mm; padding: 2mm; gap: 2mm; }
.store .qr { width: 19mm; height: 19mm; flex: none; }
.store .txt { min-width: 0; flex: 1; }
.store .cap { font-size: 6pt; }
.store .code { font-size: 10pt; font-weight: 800; line-height: 1.1; overflow-wrap: anywhere; }
.store .nm { margin-top: 1mm; font-size: 7pt; font-weight: 700; line-height: 1.2; max-height: 2.4em; overflow: hidden; }
.store .meta { margin-top: 0.8mm; font-size: 6pt; color: #444; line-height: 1.15; max-height: 2.4em; overflow: hidden; }
.store .wm { font-size: 26pt; }
@media screen { body { padding: 8px; background: #eee; } .label { background: #fff; margin: 0 0 8px; border: 1px solid #ccc; } }
</style></head><body>${cards}</body></html>`;
}
