// 總務交接作業（第三批）的純規則：店長交接單、人員設備交接單、總務暫管清單。
// 前後端與單元測試共用；資料庫函式（ga_ws_handover_* / ga_ws_custody_*）用同一套規則，這裡是「畫面該顯示哪些按鈕」與「送出前先擋」的版本。
// 規格：docs/vue-workspace/parity-plan/ga-item-master-spec.md 第 7 節。無相依。
import { getQrBaseUrl } from "./qr-url";

// --------------------------------------------------------------------------- 店長交接單
export const HANDOVER_STATUSES = ["PENDING_SIGN", "WAITING_CLOSE", "CLOSED", "CANCELED"] as const;
export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];
export const HANDOVER_STATUS_LABEL: Record<HandoverStatus, string> = {
  PENDING_SIGN: "待店長簽收",
  WAITING_CLOSE: "待總務結案",
  CLOSED: "已結案",
  CANCELED: "已取消",
};
/** 狀態流轉：建單 → 待店長簽收 → （雙方簽完）待總務結案 → 已結案；簽收中或待結案都可由總務取消。 */
export const HANDOVER_TRANSITIONS: Record<HandoverStatus, readonly HandoverStatus[]> = {
  PENDING_SIGN: ["WAITING_CLOSE", "CANCELED"],
  WAITING_CLOSE: ["CLOSED", "CANCELED"],
  CLOSED: [],
  CANCELED: [],
};
export const canTransitionHandover = (from: HandoverStatus, to: HandoverStatus) => HANDOVER_TRANSITIONS[from]?.includes(to) ?? false;

export type HandoverParty = "OUT" | "IN";
export const HANDOVER_PARTY_LABEL: Record<HandoverParty, string> = { OUT: "交出店長", IN: "接收店長" };
export const CHECK_STATUSES = ["PENDING", "OK", "DIFF"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];
export const CHECK_STATUS_LABEL: Record<CheckStatus, string> = { PENDING: "未點收", OK: "無誤", DIFF: "有差異" };
export const DIFF_NOTE_MAX = 300;
export const HANDOVER_NOTE_MAX = 500;

export type HandoverOrderLike = {
  status: string;
  out_user_id: string;
  in_user_id: string;
  out_signed_at?: string | null;
  in_signed_at?: string | null;
};
/** read：交接唯讀（handover.view）；只能看，不含任何寫入能力。 */
export type HandoverWho = { userId: string; manage: boolean; sign: boolean; read?: boolean };

/** 這個人在單上是哪一位：只有單上登記的兩位店長才有身分，其他人（含總務）都是 null。 */
export function handoverPartyOf(order: Pick<HandoverOrderLike, "out_user_id" | "in_user_id">, userId: string): HandoverParty | null {
  if (!userId) return null;
  if (userId === order.out_user_id) return "OUT";
  if (userId === order.in_user_id) return "IN";
  return null;
}
export const partySigned = (order: HandoverOrderLike, party: HandoverParty) => !!(party === "OUT" ? order.out_signed_at : order.in_signed_at);

export type HandoverAbilities = {
  party: HandoverParty | null;
  /** 看得到這張單：總務（manage）與交接唯讀（view）看全部；店長只看自己是交出或接收的單。 */
  canView: boolean;
  /** 能逐項點收：自己是單上店長、有簽收權限、單還在簽收中、自己那一欄還沒簽。 */
  canCheck: boolean;
  canSign: boolean;
  canClose: boolean;
  canCancel: boolean;
  /** 白話說明為什麼目前不能簽（畫面顯示在簽名區）。 */
  signProblem: string | null;
};

export function handoverAbilities(order: HandoverOrderLike, who: HandoverWho): HandoverAbilities {
  const party = handoverPartyOf(order, who.userId);
  const open = order.status === "PENDING_SIGN";
  const mySignDone = party ? partySigned(order, party) : false;
  const canCheck = !!party && who.sign && open && !mySignDone;
  let signProblem: string | null = null;
  if (!party) signProblem = "只有這張交接單上的交出店長與接收店長可以簽名";
  else if (!who.sign) signProblem = "你還沒有「店長交接點收簽名」權限，請聯絡管理員開通";
  else if (order.status === "CLOSED") signProblem = "這張交接單已結案";
  else if (order.status === "CANCELED") signProblem = "這張交接單已取消";
  else if (mySignDone) signProblem = "你已經簽過名了";
  else if (!open) signProblem = "這張交接單目前不能簽名";
  return {
    party,
    canView: who.manage || !!who.read || !!party,
    canCheck,
    canSign: canCheck,
    canClose: who.manage && order.status === "WAITING_CLOSE" && !!order.out_signed_at && !!order.in_signed_at,
    canCancel: who.manage && (order.status === "PENDING_SIGN" || order.status === "WAITING_CLOSE"),
    signProblem,
  };
}

/** 簽名後單的新狀態：雙方都簽完才進「待總務結案」。 */
export function statusAfterSign(order: HandoverOrderLike, party: HandoverParty): HandoverStatus {
  const otherSigned = party === "OUT" ? !!order.in_signed_at : !!order.out_signed_at;
  return otherSigned ? "WAITING_CLOSE" : "PENDING_SIGN";
}

export type HandoverCheckInput = { item_id: string; status: string; note?: string | null };
export type HandoverItemLike = { id: string; out_status: string; in_status: string };

/** 送出點收前先擋：狀態只能是無誤／有差異；有差異必須寫說明。 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validateChecks(checks: unknown): { ok: true; value: { item_id: string; status: "OK" | "DIFF"; note: string | null }[] } | { ok: false; message: string } {
  if (!Array.isArray(checks) || checks.length < 1 || checks.length > 1000) return { ok: false, message: "點收內容格式錯誤" };
  const out: { item_id: string; status: "OK" | "DIFF"; note: string | null }[] = [];
  for (const raw of checks) {
    const c = (raw || {}) as HandoverCheckInput;
    if (typeof c.item_id !== "string" || !UUID.test(c.item_id)) return { ok: false, message: "點收內容格式錯誤" };
    if (c.status !== "OK" && c.status !== "DIFF") return { ok: false, message: "點收結果只能是「無誤」或「有差異」" };
    const note = typeof c.note === "string" ? c.note.trim() : "";
    if (c.status === "DIFF" && !note) return { ok: false, message: "有差異的項目請寫明差異原因" };
    if (note.length > DIFF_NOTE_MAX) return { ok: false, message: `差異說明最多 ${DIFF_NOTE_MAX} 字` };
    out.push({ item_id: c.item_id, status: c.status, note: c.status === "DIFF" ? note : null });
  }
  return { ok: true, value: out };
}

/** 簽名前檢查：自己那一欄還有幾項沒點收。 */
export function pendingCheckCount(items: HandoverItemLike[], party: HandoverParty) {
  return items.filter((i) => (party === "OUT" ? i.out_status : i.in_status) === "PENDING").length;
}

/** 簽名圖檔格式（與巡店簽名、資料庫函式相同）：PNG／JPEG／WebP 的 data URL，1.5MB 內。 */
export const SIGNATURE_MAX_CHARS = 1_500_000;
export function validateSignature(value: unknown): string | null {
  if (typeof value !== "string" || !value) return "請先簽名";
  if (value.length > SIGNATURE_MAX_CHARS || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) return "簽名格式不正確，請重新簽名";
  return null;
}

export type HandoverCreateInput = { store_id: string; out_user_id: string; in_user_id: string; note: string | null };
export function validateHandoverCreate(b: Record<string, unknown>): { ok: true; value: HandoverCreateInput } | { ok: false; message: string } {
  const s = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
  if (!UUID.test(s("store_id")) || !UUID.test(s("out_user_id")) || !UUID.test(s("in_user_id"))) return { ok: false, message: "請選擇門市、交出店長與接收店長" };
  if (s("out_user_id") === s("in_user_id")) return { ok: false, message: "交出店長與接收店長不能是同一個人" };
  const note = s("note");
  if (note.length > HANDOVER_NOTE_MAX) return { ok: false, message: `備註最多 ${HANDOVER_NOTE_MAX} 字` };
  return { ok: true, value: { store_id: s("store_id"), out_user_id: s("out_user_id"), in_user_id: s("in_user_id"), note: note || null } };
}

/** 單上 QR 開啟的手機簽收頁網址（新版工作台 hash 路由；未登入時工作台先登入再開同一頁）。 */
export function handoverSignPath(orderId: string) {
  return `/workspace/index.html#/open/ga-handover-sign/${encodeURIComponent(orderId)}`;
}
export function handoverSignUrl(orderId: string, env: Record<string, string | undefined> = process.env) {
  return `${getQrBaseUrl(env)}${handoverSignPath(orderId)}`;
}

export const HANDOVER_EVENT_LABEL: Record<string, string> = {
  CREATED: "建立交接單",
  OUT_SIGNED: "交出店長簽名",
  IN_SIGNED: "接收店長簽名",
  CLOSED: "總務結案",
  CANCELED: "取消交接單",
  UPDATED: "修改交接單",
  SIGNED_ELECTRONIC: "電子簽名",
  SIGNED_PAPER: "登記紙本已簽",
  TRANSFERRED: "整份轉給新人",
};

// --------------------------------------------------------------------------- 人員設備交接單
export const CUSTODY_STATUSES = ["OPEN", "CLOSED", "CANCELED"] as const;
export type CustodyStatus = (typeof CUSTODY_STATUSES)[number];
export const CUSTODY_STATUS_LABEL: Record<CustodyStatus, string> = { OPEN: "進行中", CLOSED: "已結案", CANCELED: "已取消" };
export const CUSTODY_REASONS = ["RESIGNATION", "MOVEMENT", "OTHER"] as const;
export type CustodyReason = (typeof CUSTODY_REASONS)[number];
export const CUSTODY_REASON_LABEL: Record<CustodyReason, string> = { RESIGNATION: "離職", MOVEMENT: "人員異動", OTHER: "其他" };
export const SIGN_METHOD_LABEL: Record<string, string> = { ELECTRONIC: "電子簽名", PAPER: "紙本簽名" };
export const CUSTODY_OUTCOME_LABEL: Record<string, string> = { TRANSFERRED: "已轉給接手人", HOLDING: "已轉總務暫管清單", NOTHING: "沒有可轉移的設備" };

export type CustodyOrderLike = { status: string; signed_at?: string | null; receiver_employee_id?: string | null };
export type CustodyAbilities = {
  canEdit: boolean;
  /** 電子簽名或登記紙本已簽：進行中且還沒簽。 */
  canSign: boolean;
  canClose: boolean;
  canCancel: boolean;
  /** 結案後設備怎麼處理：有接手人→轉保管人；沒有→暫管清單。 */
  closeOutcome: "TRANSFER" | "HOLDING";
  closeProblem: string | null;
};
export function custodyAbilities(order: CustodyOrderLike, who: { manage: boolean }): CustodyAbilities {
  const open = order.status === "OPEN";
  const signed = !!order.signed_at;
  return {
    canEdit: who.manage && open,
    canSign: who.manage && open && !signed,
    canClose: who.manage && open && signed,
    canCancel: who.manage && open,
    closeOutcome: order.receiver_employee_id ? "TRANSFER" : "HOLDING",
    closeProblem: !open ? "這張交接單已經結案或取消" : !signed ? "請先完成簽名（電子簽名，或列印簽名後登記紙本已簽）再結案" : null,
  };
}

/** 簽名送出前先擋：電子簽名要有簽名圖；紙本不用。 */
export function validateCustodySign(method: unknown, signature: unknown): { ok: true; method: "ELECTRONIC" | "PAPER"; signature: string | null } | { ok: false; message: string } {
  if (method !== "ELECTRONIC" && method !== "PAPER") return { ok: false, message: "簽名方式不正確" };
  if (method === "PAPER") return { ok: true, method, signature: null };
  const problem = validateSignature(signature);
  return problem ? { ok: false, message: problem } : { ok: true, method, signature: signature as string };
}

// --------------------------------------------------------------------------- 總務暫管清單
export const HOLDING_STATUSES = ["HOLDING", "TRANSFERRED"] as const;
export type HoldingStatus = (typeof HOLDING_STATUSES)[number];
export const HOLDING_STATUS_LABEL: Record<HoldingStatus, string> = { HOLDING: "暫管中", TRANSFERRED: "已轉給新人" };
export function holdingAbilities(holding: { status: string }, who: { manage: boolean }) {
  return { canTransfer: who.manage && holding.status === "HOLDING" };
}
export const CUSTODY_EVENT_LABEL: Record<string, string> = {
  CUSTODY_TRANSFERRED: "保管人轉給接手人",
  CUSTODY_TO_HOLDING: "轉入總務暫管",
  HOLDING_TRANSFERRED: "暫管清單轉給新人",
};
