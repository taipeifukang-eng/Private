// 盤點輪盤 API 呼叫包裝（施工規格第 4 節）。
import { api, ApiError } from "../../api";
import type {
  RotationCandidate,
  RotationImportPreview,
  RotationImportResult,
  RotationImportSummary,
  RotationLocationItems,
  RotationOverview,
  RotationStoreMap,
  RotationStoreProgress,
} from "../../../../lib/workspace/inventory-rotation/types";

const BASE = "inventory-rotation";
const id = encodeURIComponent;
/** 匯入要解析整份檔案，給較長的逾時。 */
const upload = <T>(path: string, body: FormData) => api<T>(`${BASE}/${path}`, { method: "POST", body, signal: AbortSignal.timeout(90_000) });
const send = <T = any>(path: string, method: string, body: unknown) => api<T>(`${BASE}/${path}`, { method, body: JSON.stringify(body) });

export const rotationApi = {
  overview: (month: string) => api<RotationOverview>(`${BASE}?month=${month}`),
  candidates: (q: string) => api<{ items: RotationCandidate[] }>(`${BASE}/candidates?q=${encodeURIComponent(q)}`),
  saveMember: (body: unknown) => send("members", "PUT", body),
  saveAssignments: (body: unknown) => send("assignments", "PUT", body),
  saveTarget: (body: unknown) => send("targets", "PUT", body),
  addSupport: (body: unknown) => send("support-days", "POST", body),
  decideSupport: (id: string, body: unknown) => send(`support-days/${encodeURIComponent(id)}`, "PATCH", body),
  addSession: (body: unknown) => send("sessions", "POST", body),
  changeSession: (id: string, body: unknown) => send(`sessions/${encodeURIComponent(id)}`, "PATCH", body),
  saveDayNote: (body: unknown) => send("day-notes", "PUT", body),
  progress: (storeId: string) => api<RotationStoreProgress>(`${BASE}/stores/${id(storeId)}/progress`),
  items: (storeId: string, key: string) => api<RotationLocationItems>(`${BASE}/stores/${id(storeId)}/items?key=${id(key)}`),
  map: (storeId: string) => api<RotationStoreMap>(`${BASE}/stores/${id(storeId)}/map`),
  saveScope: (storeId: string, body: unknown) => send(`stores/${id(storeId)}/scope`, "PUT", body),
  restart: (storeId: string, body: unknown) => send(`stores/${id(storeId)}/restart`, "POST", body),
  saveMilestone: (body: unknown) => send("milestones", "PUT", body),
  saveSlots: (sessionId: string, body: unknown) => send(`sessions/${id(sessionId)}/slots`, "PUT", body),
  previewImport: (sessionId: string, body: FormData) => upload<RotationImportPreview>(`sessions/${id(sessionId)}/import/preview`, body),
  commitImport: (sessionId: string, body: FormData) => upload<RotationImportResult>(`sessions/${id(sessionId)}/import`, body),
  voidImport: (sessionId: string, body: unknown) => send(`sessions/${id(sessionId)}/import/void`, "POST", body),
  importSummary: (sessionId: string) => api<RotationImportSummary>(`${BASE}/sessions/${id(sessionId)}/import`),
};

/** 寫入包裝：成功後重抓 overview；失敗回傳錯誤給呼叫的畫面顯示。 */
export type RunWrite = (write: () => Promise<unknown>, success: string) => Promise<ApiError | Error | null>;
