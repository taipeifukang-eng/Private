// 設備報廢單規則（ga-s2 F4）：純函式，後端 API、前端畫面與單元測試共用；最終仍以資料庫函式（ga_ws_scrap_*）為準，規則要與它們一致。
// 流程：總務建立並送出（DRAFT → PENDING_APPROVAL）→ 主管確認（設備立即報廢、QR 作廢，→ WAITING_DISPOSAL）→ 門市店長（或總務代報）附照片回報已處理（→ CLOSED）。
// 駁回須填原因並回到 DRAFT；主管確認前總務可撤回（→ CANCELED）。

export const SCRAP_STATUSES = ["DRAFT", "PENDING_APPROVAL", "WAITING_DISPOSAL", "CLOSED", "CANCELED"] as const;
export type ScrapStatus = (typeof SCRAP_STATUSES)[number];

export const SCRAP_STATUS_LABEL: Record<ScrapStatus, string> = {
  DRAFT: "草稿",
  PENDING_APPROVAL: "待主管確認",
  WAITING_DISPOSAL: "待門市處理",
  CLOSED: "已結案",
  CANCELED: "已撤回",
};

export const DISPOSAL_METHODS = ["DISCARD", "RECYCLE", "SELL", "DONATE", "RETURN_VENDOR"] as const;
export type DisposalMethod = (typeof DISPOSAL_METHODS)[number];
export const DISPOSAL_METHOD_LABEL: Record<DisposalMethod, string> = {
  DISCARD: "丟棄",
  RECYCLE: "回收",
  SELL: "變賣",
  DONATE: "捐贈",
  RETURN_VENDOR: "退回廠商",
};

export const SCRAP_EVENT_LABEL: Record<string, string> = {
  CREATED: "建立草稿",
  UPDATED: "修改內容",
  PHOTO_ADDED: "新增提出照片",
  PHOTO_REMOVED: "刪除提出照片",
  SUBMITTED: "送出，等待主管確認",
  WITHDRAWN: "撤回",
  REJECTED: "駁回",
  APPROVED: "主管確認報廢（設備已報廢、QR 已作廢）",
  DISPOSAL_REPORTED: "回報已處理",
  CLOSED: "結案",
};

export const SCRAP_PHOTO_MAX = 3;
export const SCRAP_REASON_MAX = 500;

/** 允許的狀態轉換（動作 → 起訖狀態）。 */
export const SCRAP_TRANSITIONS: Record<string, { from: ScrapStatus[]; to: ScrapStatus }> = {
  submit: { from: ["DRAFT"], to: "PENDING_APPROVAL" },
  cancel: { from: ["DRAFT", "PENDING_APPROVAL"], to: "CANCELED" },
  reject: { from: ["PENDING_APPROVAL"], to: "DRAFT" },
  approve: { from: ["PENDING_APPROVAL"], to: "WAITING_DISPOSAL" },
  report_disposal: { from: ["WAITING_DISPOSAL"], to: "CLOSED" },
};

export const SCRAP_MESSAGES = {
  useScrapOrder: "報廢請改開設備報廢單（總務服務中心「設備報廢」），經主管確認後才會報廢",
  selfApproval: "您是這張單的提出人或最後送出的人，不能自己確認或駁回，請由其他持有「設備報廢確認」權限的人處理",
  rejectReason: "駁回必須填寫原因",
  cancelReason: "撤回已送出的單必須填寫原因",
  needPhoto: "請至少上傳 1 張處理照片",
  stale: "這張單已被其他人處理過，請重新載入",
  reportScope: "只有該門市店長或總務可以回報已處理",
} as const;

export type ScrapOrderLike = {
  status: string;
  created_by?: string | null;
  submitted_by?: string | null;
  store_id?: string | null;
};

export type ScrapWho = {
  userId: string;
  /** 持有 general_affairs.equipment.manage（資料庫語意） */
  manage: boolean;
  /** 持有 general_affairs.equipment_scrap.approve（資料庫語意） */
  approve: boolean;
  /** 該單設備所屬門市的 store_managers 成員（任何身分） */
  storeMember: boolean;
};

/** 提出人或最後送出的人不能自己確認／駁回；管理員不繞過（比照採購單 approverBlock）。回傳 null 表示可以。 */
export function scrapApproverBlock(order: Pick<ScrapOrderLike, "created_by" | "submitted_by">, userId: string): string | null {
  if (userId && (order.created_by === userId || order.submitted_by === userId)) return SCRAP_MESSAGES.selfApproval;
  return null;
}

export type ScrapAbilities = {
  canEdit: boolean;
  canSubmit: boolean;
  canCancel: boolean;
  canApprove: boolean;
  canReject: boolean;
  canDispose: boolean;
  /** 白話說明：為什麼不能確認（例如自己提出的單） */
  problem: string | null;
};

/** 每張單「我能做什麼」：按鈕顯示與 API 預檢共用。 */
export function scrapAbilities(order: ScrapOrderLike, who: ScrapWho): ScrapAbilities {
  const s = order.status;
  const block = who.approve && s === "PENDING_APPROVAL" ? scrapApproverBlock(order, who.userId) : null;
  return {
    canEdit: who.manage && s === "DRAFT",
    canSubmit: who.manage && s === "DRAFT",
    canCancel: who.manage && (s === "DRAFT" || s === "PENDING_APPROVAL"),
    canApprove: who.approve && s === "PENDING_APPROVAL" && !block,
    canReject: who.approve && s === "PENDING_APPROVAL" && !block,
    canDispose: s === "WAITING_DISPOSAL" && (who.storeMember || who.manage),
    problem: block,
  };
}

export function isDisposalMethod(v: unknown): v is DisposalMethod {
  return typeof v === "string" && (DISPOSAL_METHODS as readonly string[]).includes(v);
}

export type ScrapPayload = {
  equipment_id?: string;
  reason: string;
  disposal_method: DisposalMethod;
  replacement_equipment_id?: string | null;
  request_id?: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 建立／修改草稿的欄位檢查（白話訊息）；成功回傳整理過的 payload，失敗回傳錯誤訊息。 */
export function validateScrapPayload(input: Record<string, unknown>, opts: { requireEquipment: boolean }): { ok: true; value: ScrapPayload } | { ok: false; message: string } {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) return { ok: false, message: "請填寫報廢原因" };
  if (reason.length > SCRAP_REASON_MAX) return { ok: false, message: `報廢原因不可超過 ${SCRAP_REASON_MAX} 字` };
  if (!isDisposalMethod(input.disposal_method)) return { ok: false, message: "請選擇處置方式" };
  const eq = typeof input.equipment_id === "string" ? input.equipment_id.trim() : "";
  if (opts.requireEquipment && !eq) return { ok: false, message: "請選擇要報廢的設備" };
  if (eq && !UUID.test(eq)) return { ok: false, message: "設備格式錯誤" };
  const repl = typeof input.replacement_equipment_id === "string" ? input.replacement_equipment_id.trim() : "";
  if (repl && !UUID.test(repl)) return { ok: false, message: "取代設備格式錯誤" };
  if (repl && eq && repl === eq) return { ok: false, message: "取代的新設備不可以是同一台" };
  const req = typeof input.request_id === "string" ? input.request_id.trim() : "";
  if (req && !UUID.test(req)) return { ok: false, message: "需求單格式錯誤" };
  return {
    ok: true,
    value: { ...(eq ? { equipment_id: eq } : {}), reason, disposal_method: input.disposal_method, replacement_equipment_id: repl || null, request_id: req || null },
  };
}

/** 回報已處理：照片至少 1 張、最多 3 張。 */
export function validateDisposalPayload(photoCount: number, note: unknown): { ok: true; note: string | null } | { ok: false; message: string } {
  if (!Number.isFinite(photoCount) || photoCount < 1) return { ok: false, message: SCRAP_MESSAGES.needPhoto };
  if (photoCount > SCRAP_PHOTO_MAX) return { ok: false, message: `照片最多 ${SCRAP_PHOTO_MAX} 張` };
  const n = typeof note === "string" ? note.trim() : "";
  if (n.length > SCRAP_REASON_MAX) return { ok: false, message: `備註不可超過 ${SCRAP_REASON_MAX} 字` };
  return { ok: true, note: n || null };
}

/** 動作需要的原因／備註檢查（與資料庫函式一致）。 */
export function validateActionNote(action: string, status: string, note: unknown): string | null {
  const n = typeof note === "string" ? note.trim() : "";
  if (n.length > SCRAP_REASON_MAX) return `原因或備註不可超過 ${SCRAP_REASON_MAX} 字`;
  if (action === "reject" && !n) return SCRAP_MESSAGES.rejectReason;
  if (action === "cancel" && status === "PENDING_APPROVAL" && !n) return SCRAP_MESSAGES.cancelReason;
  return null;
}
