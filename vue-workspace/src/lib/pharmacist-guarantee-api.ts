// 藥師服務年限保證金：API 呼叫包裝（回傳型別在 lib/workspace/pharmacist-guarantee/wire.ts）。
import { api, ApiError } from "../api";
import type {
  PgAdjustmentBody, PgConfirmBody, PgContractDetail, PgContractInput, PgContractPatch, PgEmployees, PgEndCommit,
  PgEndPreview, PgEndRequest, PgEndResult, PgExport, PgFileUrl, PgImportOptions, PgImportPreview, PgImportResult,
  PgOverview, PgQuote, PgRateBody, PgReasonBody, PgRefundStepBody, PgUpload, PgUploadTicket, PgWriteResult,
} from "../../../lib/workspace/pharmacist-guarantee/wire";

const BASE = "pharmacist-guarantee";
const id = encodeURIComponent;
const send = <T = PgWriteResult>(path: string, body: unknown, method = "POST") =>
  api<T>(`${BASE}/${path}`, { method, body: JSON.stringify(body) });
const EXT_TYPE: Record<string, string> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic" };
// 解析整份 Excel 可能超過預設的 30 秒
const long = () => AbortSignal.timeout(120000);

function importForm(file: File, options: PgImportOptions, version?: number) {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("options", JSON.stringify(options));
  if (version !== undefined) fd.append("version", String(version));
  return fd;
}

export const pgApi = {
  overview: (month?: string) => api<PgOverview>(month ? `${BASE}?month=${id(month)}` : BASE),
  detail: (contractId: string) => api<PgContractDetail>(`${BASE}/contracts/${id(contractId)}`),
  employees: (q: string) => api<PgEmployees>(`${BASE}/employees?q=${id(q)}`),
  quote: (body: PgContractInput) => send<PgQuote>("quote", body),
  createContract: (body: PgContractInput & { version: number }) => send("contracts", body),
  patchContract: (contractId: string, body: PgContractPatch) => send(`contracts/${id(contractId)}`, body, "PATCH"),
  endPreview: (contractId: string, body: PgEndRequest) => send<PgEndPreview>(`contracts/${id(contractId)}/end-preview`, body),
  end: (contractId: string, body: PgEndCommit) => send<PgEndResult>(`contracts/${id(contractId)}/end`, body),
  reopen: (contractId: string, body: PgReasonBody) => send(`contracts/${id(contractId)}/reopen`, body),
  voidContract: (contractId: string, body: PgReasonBody) => send(`contracts/${id(contractId)}/void`, body),
  saveAdjustment: (body: PgAdjustmentBody) => send("adjustments", body),
  deleteAdjustment: (adjustmentId: string, version: number) => send(`adjustments/${id(adjustmentId)}`, { version }, "DELETE"),
  confirm: (month: string, body: PgConfirmBody) => send(`months/${id(month)}/confirm`, body),
  unlock: (month: string, body: PgReasonBody) => send(`months/${id(month)}/unlock`, body),
  exportRows: (month: string) => api<PgExport>(`${BASE}/months/${id(month)}/export`),
  refundStep: (refundId: string, body: PgRefundStepBody) => send(`refunds/${id(refundId)}/step`, body),
  saveRate: (body: PgRateBody) => send("rates", body),
  deleteRate: (rateId: string, version: number) => send(`rates/${id(rateId)}`, { version }, "DELETE"),
  // 檔案直接傳到儲存桶：主機單次請求約 4.5MB 上限，經 API 中轉傳不了 10MB
  upload: async (file: File): Promise<PgUpload> => {
    const type = file.type || EXT_TYPE[file.name.split(".").pop()?.toLowerCase() ?? ""] || "";
    const { path, url } = await send<PgUploadTicket>("files", { type, size: file.size });
    const res = await fetch(url, { method: "PUT", headers: { "content-type": type }, body: file, signal: long() });
    if (!res.ok) throw new Error(res.status === 413 ? "檔案太大，請壓縮或分頁掃描後再上傳。" : "檔案上傳失敗，請稍後再試一次。");
    return { path };
  },
  fileUrl: (path: string) => api<PgFileUrl>(`${BASE}/files?path=${id(path)}`),
  importPreview: (file: File, options: PgImportOptions) =>
    api<PgImportPreview>(`${BASE}/import/preview`, { method: "POST", body: importForm(file, options), signal: long() }),
  importCommit: (file: File, options: PgImportOptions, version: number) =>
    api<PgImportResult>(`${BASE}/import/commit`, { method: "POST", body: importForm(file, options, version), signal: long() }),
};

/** 錯誤訊息（要說明怎麼處理） */
export function pgErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 409) return `${e.message}\n已重新讀取最新資料，請確認內容後再送一次。`;
    if (e.status === 413) return "檔案太大，請壓縮或分頁掃描後再上傳。";
    if (e.status === 403) return `${e.message}\n如需開通權限，請聯絡系統管理員。`;
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
export const isStale = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
