// 水電請款買受人不同（BILL_BUYER_MISMATCH）的訊息與提示（資料庫與 TS 同字；獨立成檔避免規則檔互相引用）。
export const BILL_BUYER_MISMATCH_HINT = "把這張帳單從請款單移除，再用「建立水電話費請款單」重新建立（系統會依買受人自動分單）";
/** 與資料庫 ga_pay_ub_eligible 的訊息同字。 */
export const buyerMismatchMessage = (billName: string | null | undefined, requestName: string | null | undefined) =>
  `買受人不同：這筆帳單是「${billName || "未指定"}」，這張請款單是「${requestName || "未指定"}」（請款時系統會依買受人分成不同請款單）`;
