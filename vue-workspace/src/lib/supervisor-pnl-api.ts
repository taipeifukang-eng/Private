// 各督導損益表：API 型別與呼叫包裝（規格第 6 節）。
// 回應形狀若與後端實作有出入，只需要改這個檔的 normalize 與路徑。
import { api, ApiError } from "../api";
import { normalizeTemplate } from "../../../lib/workspace/supervisor-pnl/calc";
import type { HqMonth, StoreMonthRow, SupMonth, TemplateValues } from "../../../lib/workspace/supervisor-pnl/types";
import type { PnlStoreInfo, WireOp } from "./supervisor-pnl-view";

/** 上傳紀錄（API 用 camelCase；GET /uploads/:id 另含 parsed） */
export interface PnlUploadMeta {
  id: string;
  year: number;
  kind: "hq_json" | "sup_excel";
  supervisorLabel: string | null;
  fileName: string | null;
  uploadedBy?: string | null;
  uploadedByName?: string | null;
  uploadedAt: string;
  summary?: Record<string, unknown> | null;
}
export interface PnlLockMeta {
  id: string;
  year: number;
  action: "lock" | "unlock";
  reason: string | null;
  actor?: string | null;
  actorName?: string | null;
  at: string;
}
/** 匯入對應用的門市（全部啟用門市，含還沒有資料的）。API 沒給督導名稱時為 null。 */
export interface PnlStoreOption {
  id: string;
  code: string | null;
  shortName: string;
  name?: string | null;
  supervisorName?: string | null;
}
export interface PnlData {
  year: number;
  locked: boolean;
  lockedAt: string | null;
  lockedBy: string | null;
  version: number;
  template: TemplateValues;
  stores: PnlStoreInfo[];
  storeOptions: PnlStoreOption[];
  rows: StoreMonthRow[];
  uploads: PnlUploadMeta[];
  locks: PnlLockMeta[];
  aliases: Record<string, string>;
  caps: { manage: boolean };
}

/** 別名表可能是物件或 [{alias, store_id}] 陣列，統一成 alias → store_id。 */
function normalizeAliases(raw: unknown): Record<string, string> {
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const a of raw) if (a && typeof a === "object" && (a as any).alias) out[(a as any).alias] = (a as any).store_id ?? (a as any).storeId;
    return out;
  }
  return raw && typeof raw === "object" ? { ...(raw as Record<string, string>) } : {};
}

function normalizeLoad(res: any, year: number): PnlData {
  // 範本的 tax_rate 由 API 換成百分比（5 = 5%），與計算函式一致
  const tpl = normalizeTemplate((res?.template?.values ?? res?.template) as Partial<TemplateValues> | null);
  const stores: PnlStoreInfo[] = Array.isArray(res?.stores) ? res.stores : [];
  // 匯入對應用門市：優先 storeOptions（全部啟用門市），並補上督導名稱（storeOptions 沒帶時用有資料門市的）
  const supBy = new Map(stores.map((s) => [s.id, s.supervisorName ?? null]));
  const storeOptions: PnlStoreOption[] = (Array.isArray(res?.storeOptions) && res.storeOptions.length ? res.storeOptions : stores).map((s: any) => ({
    id: s.id,
    code: s.code ?? null,
    shortName: s.shortName,
    name: s.name ?? null,
    supervisorName: s.supervisorName ?? supBy.get(s.id) ?? null,
  }));
  return {
    year: Number(res?.year ?? year),
    locked: !!res?.locked,
    lockedAt: res?.lockedAt ?? null,
    lockedBy: res?.lockedBy ?? null,
    version: Number(res?.version ?? 1),
    template: tpl,
    stores,
    storeOptions,
    rows: Array.isArray(res?.rows) ? res.rows : [],
    uploads: Array.isArray(res?.uploads) ? res.uploads : [],
    locks: Array.isArray(res?.locks) ? res.locks : [],
    aliases: normalizeAliases(res?.aliases),
    caps: { manage: !!res?.caps?.manage },
  };
}

const json = (body: unknown) => ({ body: JSON.stringify(body) });

export const pnlApi = {
  async load(year: number, signal?: AbortSignal): Promise<PnlData> {
    const res = await api(`supervisor-pnl?year=${year}`, signal ? { signal } : {});
    return normalizeLoad(res, year);
  },
  /** GET /uploads/:id → 含 parsed */
  upload: (id: string) => api<{ id: string; parsed?: any; [k: string]: any }>(`supervisor-pnl/uploads/${encodeURIComponent(id)}`),
  /** GET /locks/:id → 含 snapshot */
  lock: (id: string) => api<{ id: string; snapshot?: any; [k: string]: any }>(`supervisor-pnl/locks/${encodeURIComponent(id)}`),
  importHq: (body: {
    year: number;
    file: Record<string, unknown>;
    rows: Array<{ store_id: string; month: number; hq: HqMonth }>;
  }) => api<{ version?: number }>("supervisor-pnl/hq", { method: "POST", ...json(body) }),
  importSup: (body: {
    year: number;
    label: string;
    file: Record<string, unknown>;
    rows: Array<{ store_id: string; month: number; sup: SupMonth }>;
  }) => api<{ version?: number; flagged?: number }>("supervisor-pnl/sup", { method: "POST", ...json(body) }),
  // 樂觀鎖的版本欄位叫 version（後端 parseVersion）
  save: (body: { year: number; version: number; ops: WireOp[] }) =>
    api<{ version?: number }>("supervisor-pnl/save", { method: "PUT", ...json(body) }),
  /** values 的 tax_rate 用百分比（5 = 5%），後端會換成小數 */
  saveTemplate: (year: number, version: number, values: Partial<TemplateValues>) =>
    api<{ version?: number }>("supervisor-pnl/template", { method: "PUT", ...json({ year, version, values }) }),
  lockYear: (year: number, version: number) =>
    api<{ version?: number; undecided?: number }>("supervisor-pnl/lock", { method: "POST", ...json({ year, version }) }),
  unlock: (year: number, reason: string) =>
    api<{ version?: number }>("supervisor-pnl/unlock", { method: "POST", ...json({ year, reason }) }),
  /** storeId 為 null 表示刪除該別名 */
  alias: (alias: string, storeId: string | null) =>
    api<unknown>("supervisor-pnl/alias", { method: "POST", ...json({ alias, storeId }) }),
};

/** 錯誤訊息（409 另外處理） */
export function pnlErrorText(e: unknown): string {
  if (e instanceof ApiError) return e.status === 409 ? "資料已被其他人更新，或本年度已鎖定。請按「重新載入」取得最新資料後再操作。" : e.message;
  return e instanceof Error ? e.message : String(e);
}
export const isConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
