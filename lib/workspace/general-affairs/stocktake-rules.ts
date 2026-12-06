// 設備盤點規則（純函式，前後端共用）：狀態流轉、差異計算、處理方式預設、輸入驗證。
// 與資料庫函式 ga_stocktake_item_tags／ga_stocktake_default_disposition／ga_ws_stocktake_transition 等價（supabase/workspace-dev/20261204130000_ga_stocktake.sql）。

export const STOCKTAKE_STATUSES = ["COUNTING", "RECOUNTING", "PENDING_APPROVAL", "CLOSED", "CANCELED"] as const;
export type StocktakeStatus = (typeof STOCKTAKE_STATUSES)[number];
export const STOCKTAKE_STATUS_LABEL: Record<StocktakeStatus, string> = {
  COUNTING: "初盤中",
  RECOUNTING: "複盤中",
  PENDING_APPROVAL: "待核准",
  CLOSED: "已結案",
  CANCELED: "已取消",
};

export const STOCKTAKE_TYPES = ["FULL", "SAMPLE"] as const;
export type StocktakeType = (typeof STOCKTAKE_TYPES)[number];
export const STOCKTAKE_TYPE_LABEL: Record<StocktakeType, string> = { FULL: "全盤", SAMPLE: "抽盤" };

export const STOCKTAKE_UNIT_KINDS = ["STORE", "DEPARTMENT", "LOCATION"] as const;
export type StocktakeUnitKind = (typeof STOCKTAKE_UNIT_KINDS)[number];
export const STOCKTAKE_UNIT_KIND_LABEL: Record<StocktakeUnitKind, string> = { STORE: "門市", DEPARTMENT: "部門", LOCATION: "倉庫" };

export type StocktakeItemKind = "EQUIPMENT" | "QUANTITY" | "SURPLUS";
export const STOCKTAKE_ITEM_KIND_LABEL: Record<StocktakeItemKind, string> = { EQUIPMENT: "設備", QUANTITY: "數量品項", SURPLUS: "清冊外（盤盈）" };

export const STOCKTAKE_CONDITIONS = ["GOOD", "DAMAGED", "IDLE"] as const;
export type StocktakeCondition = (typeof STOCKTAKE_CONDITIONS)[number];
export const STOCKTAKE_CONDITION_LABEL: Record<StocktakeCondition, string> = { GOOD: "正常", DAMAGED: "毀損", IDLE: "閒置" };

/** 差異標籤：盤盈、盤虧、資料不符、閒置、毀損、未盤。 */
export type DiffTag = "SURPLUS" | "MISSING" | "MISMATCH" | "IDLE" | "DAMAGED" | "UNCOUNTED";
export const DIFF_TAG_LABEL: Record<DiffTag, string> = { SURPLUS: "盤盈", MISSING: "盤虧", MISMATCH: "資料不符", IDLE: "閒置", DAMAGED: "毀損", UNCOUNTED: "未盤" };
export const DIFF_TAGS: readonly DiffTag[] = ["SURPLUS", "MISSING", "MISMATCH", "IDLE", "DAMAGED", "UNCOUNTED"];

export const STOCKTAKE_DISPOSITIONS = ["NONE", "UPDATE_RECORD", "INVESTIGATE", "SCRAP", "ADD_CARD", "ADJUST_QTY"] as const;
export type StocktakeDisposition = (typeof STOCKTAKE_DISPOSITIONS)[number];
export const STOCKTAKE_DISPOSITION_LABEL: Record<StocktakeDisposition, string> = {
  NONE: "不處理",
  UPDATE_RECORD: "依盤點結果更新設備資料",
  INVESTIGATE: "待查（先不變動資料）",
  SCRAP: "轉報廢（核准後自動建立報廢單草稿）",
  ADD_CARD: "補建設備卡（核准後列入補建卡待辦）",
  ADJUST_QTY: "調整庫存數量",
};

/** 這個項目種類可以選哪些處理方式。 */
export function dispositionOptions(kind: StocktakeItemKind): StocktakeDisposition[] {
  if (kind === "QUANTITY") return ["ADJUST_QTY", "NONE"];
  if (kind === "SURPLUS") return ["ADD_CARD", "NONE"];
  return ["UPDATE_RECORD", "INVESTIGATE", "SCRAP", "NONE"];
}

export type StocktakeItemLike = {
  item_kind: StocktakeItemKind;
  equipment_id?: string | null;
  system_qty?: number | string | null;
  count_result?: "PRESENT" | "ABSENT" | null;
  counted_qty?: number | string | null;
  recount_result?: "PRESENT" | "ABSENT" | null;
  recount_qty?: number | string | null;
  condition?: StocktakeCondition | null;
  custodian_mismatch?: boolean | null;
  location_mismatch?: boolean | null;
  label_missing?: boolean | null;
  disposition?: StocktakeDisposition | null;
};

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** 最終的實盤數量：複盤優先，其次初盤。 */
export const finalQty = (i: StocktakeItemLike) => num(i.recount_qty) ?? num(i.counted_qty);
/** 最終的在／不在：複盤優先，其次初盤。 */
export const finalResult = (i: StocktakeItemLike) => i.recount_result ?? i.count_result ?? null;

/** 這個項目有沒有初盤結果（清冊外的盤盈一建立就算已盤）。 */
export function isCounted(i: StocktakeItemLike): boolean {
  if (i.item_kind === "QUANTITY") return num(i.counted_qty) !== null;
  if (i.item_kind === "SURPLUS") return true;
  return !!i.count_result;
}

/** 數量差異：實盤 - 帳面（沒盤回 null）。 */
export function quantityDiff(i: StocktakeItemLike): number | null {
  const q = finalQty(i);
  if (q === null) return null;
  return Math.round((q - (num(i.system_qty) ?? 0)) * 10000) / 10000;
}

/** 差異判斷（與資料庫 ga_stocktake_item_tags 等價）。 */
export function classifyItem(i: StocktakeItemLike): DiffTag[] {
  if (i.item_kind === "QUANTITY") {
    const d = quantityDiff(i);
    if (d === null) return ["UNCOUNTED"];
    return d > 0 ? ["SURPLUS"] : d < 0 ? ["MISSING"] : [];
  }
  const tags: DiffTag[] = [];
  if (i.item_kind === "SURPLUS") tags.push("SURPLUS");
  else {
    const r = finalResult(i);
    if (!r) return ["UNCOUNTED"];
    if (r === "ABSENT") return ["MISSING"];
  }
  if (i.location_mismatch || i.custodian_mismatch || i.label_missing) tags.push("MISMATCH");
  if (i.condition === "IDLE") tags.push("IDLE");
  if (i.condition === "DAMAGED") tags.push("DAMAGED");
  return tags;
}

/** 沒有人指定處理方式時的預設（與資料庫 ga_stocktake_default_disposition 等價）。 */
export function defaultDisposition(kind: StocktakeItemKind, hasEquipment: boolean, tags: DiffTag[]): StocktakeDisposition {
  if (tags.includes("UNCOUNTED")) return "NONE";
  if (kind === "QUANTITY") return tags.length ? "ADJUST_QTY" : "NONE";
  if (kind === "SURPLUS") return hasEquipment ? "NONE" : "ADD_CARD";
  if (tags.includes("MISSING")) return "SCRAP";
  if (tags.some((t) => t === "MISMATCH" || t === "IDLE" || t === "DAMAGED")) return "UPDATE_RECORD";
  return "NONE";
}

export function effectiveDisposition(i: StocktakeItemLike): StocktakeDisposition {
  return i.disposition || defaultDisposition(i.item_kind, !!i.equipment_id, classifyItem(i));
}

export type DiffSummary = {
  total: number;
  counted: number;
  uncounted: number;
  ok: number;
  byTag: Record<DiffTag, number>;
  /** 有任何差異（不含未盤）的項目數。 */
  withDiff: number;
};

export function summarizeItems(items: StocktakeItemLike[]): DiffSummary {
  const byTag = { SURPLUS: 0, MISSING: 0, MISMATCH: 0, IDLE: 0, DAMAGED: 0, UNCOUNTED: 0 } as Record<DiffTag, number>;
  let counted = 0;
  let ok = 0;
  let withDiff = 0;
  for (const i of items) {
    if (isCounted(i)) counted++;
    const tags = classifyItem(i);
    for (const t of tags) byTag[t]++;
    if (!tags.length) ok++;
    else if (!tags.includes("UNCOUNTED")) withDiff++;
  }
  return { total: items.length, counted, uncounted: items.length - counted, ok, byTag, withDiff };
}

/** 抽盤要抽幾筆（與資料庫 ceil(total * pct / 100) 一致）。 */
export function sampleSize(total: number, percent: number): number {
  return Math.max(0, Math.min(total, Math.ceil((total * percent) / 100 - 1e-9)));
}

// --------------------------------------------------------------------------- 狀態流轉與權限
export const STOCKTAKE_ACTIONS = ["start_recount", "reopen", "submit", "approve", "reject", "cancel"] as const;
export type StocktakeAction = (typeof STOCKTAKE_ACTIONS)[number];

export const STOCKTAKE_ACTION_LABEL: Record<StocktakeAction, string> = {
  start_recount: "結束初盤，進入複盤",
  reopen: "退回初盤",
  submit: "送審",
  approve: "核准並套用",
  reject: "駁回",
  cancel: "取消盤點",
};

/** 每個動作從哪個狀態到哪個狀態、需要哪個權限、是否要填說明。 */
export const STOCKTAKE_TRANSITIONS: Record<StocktakeAction, { from: readonly StocktakeStatus[]; to: StocktakeStatus; perm: "manage" | "approve"; noteRequired: boolean }> = {
  start_recount: { from: ["COUNTING"], to: "RECOUNTING", perm: "manage", noteRequired: false },
  reopen: { from: ["RECOUNTING"], to: "COUNTING", perm: "manage", noteRequired: false },
  submit: { from: ["RECOUNTING"], to: "PENDING_APPROVAL", perm: "manage", noteRequired: false },
  approve: { from: ["PENDING_APPROVAL"], to: "CLOSED", perm: "approve", noteRequired: false },
  reject: { from: ["PENDING_APPROVAL"], to: "RECOUNTING", perm: "approve", noteRequired: true },
  cancel: { from: ["COUNTING", "RECOUNTING", "PENDING_APPROVAL"], to: "CANCELED", perm: "manage", noteRequired: true },
};

export type StocktakeWho = { manage: boolean; approve: boolean };

export function canTransition(status: string, action: StocktakeAction, who: StocktakeWho): boolean {
  const t = STOCKTAKE_TRANSITIONS[action];
  if (!t || !(t.from as readonly string[]).includes(status)) return false;
  return t.perm === "manage" ? who.manage : who.approve;
}

export type StocktakeAbilities = Record<`can_${StocktakeAction}`, boolean> & { can_review: boolean; can_count: boolean };

export function stocktakeAbilities(status: string, who: StocktakeWho & { countUnits?: boolean }): StocktakeAbilities {
  return {
    can_start_recount: canTransition(status, "start_recount", who),
    can_reopen: canTransition(status, "reopen", who),
    can_submit: canTransition(status, "submit", who),
    can_approve: canTransition(status, "approve", who),
    can_reject: canTransition(status, "reject", who),
    can_cancel: canTransition(status, "cancel", who),
    can_review: who.manage && status === "RECOUNTING",
    can_count: status === "COUNTING" && (who.manage || !!who.countUnits),
  };
}

export const STOCKTAKE_MESSAGES = {
  noView: "沒有盤點的查看權限",
  noManage: "沒有盤點管理權限",
  noCount: "沒有初盤權限，或這個單位不是您的門市",
  notFound: "找不到這份盤點，或不是您可以查看的盤點",
} as const;

// --------------------------------------------------------------------------- 輸入驗證
export type StocktakeScopeInput = { kind: StocktakeUnitKind; id: string };
export type CreatePayload = { name: string; base_date: string; stocktake_type: StocktakeType; sample_percent: number | null; note: string | null; scopes: StocktakeScopeInput[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

export function validateCreatePayload(raw: unknown): Checked<CreatePayload> {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 80) return { ok: false, message: "請填寫盤點名稱（80 字內）" };
  const type = (typeof b.stocktake_type === "string" && b.stocktake_type) || "FULL";
  if (!(STOCKTAKE_TYPES as readonly string[]).includes(type)) return { ok: false, message: "盤點類型只能是全盤或抽盤" };
  let percent: number | null = null;
  if (type === "SAMPLE") {
    percent = Number(b.sample_percent);
    if (!Number.isInteger(percent) || percent < 1 || percent > 99) return { ok: false, message: "抽盤比例請填 1 到 99 的整數" };
  }
  const base = typeof b.base_date === "string" && b.base_date ? b.base_date : "";
  if (!DATE_RE.test(base) || Number.isNaN(Date.parse(base))) return { ok: false, message: "請選擇基準日" };
  const note = typeof b.note === "string" && b.note.trim() ? b.note.trim() : null;
  if (note && note.length > 500) return { ok: false, message: "備註請在 500 字內" };
  if (!Array.isArray(b.scopes) || b.scopes.length < 1 || b.scopes.length > 100) return { ok: false, message: "請至少選一個盤點範圍（門市、部門或倉庫）" };
  const scopes: StocktakeScopeInput[] = [];
  for (const s of b.scopes as Record<string, unknown>[]) {
    const kind = s?.kind as string;
    if (!(STOCKTAKE_UNIT_KINDS as readonly string[]).includes(kind) || typeof s?.id !== "string" || !UUID_RE.test(s.id)) return { ok: false, message: "盤點範圍格式錯誤" };
    scopes.push({ kind: kind as StocktakeUnitKind, id: s.id });
  }
  return { ok: true, value: { name, base_date: base, stocktake_type: type as StocktakeType, sample_percent: percent, note, scopes } };
}

export type MarkPayload = {
  result?: "PRESENT" | "ABSENT";
  counted_qty?: number;
  condition: StocktakeCondition;
  custodian_mismatch: boolean;
  location_mismatch: boolean;
  label_missing: boolean;
  actual_location_text: string | null;
  actual_custodian_text: string | null;
  note: string | null;
};

/** 初盤輸入驗證：設備要選在／不在；數量品項要有 0 以上的實盤數（最多 4 位小數）。 */
export function validateMarkPayload(raw: unknown, kind: StocktakeItemKind): Checked<MarkPayload> {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max + 1) : null);
  const note = text(b.note, 300);
  const aloc = text(b.actual_location_text, 200);
  const acus = text(b.actual_custodian_text, 100);
  if ((note && note.length > 300) || (aloc && aloc.length > 200) || (acus && acus.length > 100)) return { ok: false, message: "備註或實際地點、保管人文字太長" };
  const condition = (typeof b.condition === "string" && b.condition) || "GOOD";
  if (!(STOCKTAKE_CONDITIONS as readonly string[]).includes(condition)) return { ok: false, message: "設備狀況只能是正常、毀損或閒置" };
  const out: MarkPayload = {
    condition: condition as StocktakeCondition,
    custodian_mismatch: b.custodian_mismatch === true,
    location_mismatch: b.location_mismatch === true,
    label_missing: b.label_missing === true,
    actual_location_text: aloc,
    actual_custodian_text: acus,
    note,
  };
  if (kind === "QUANTITY") {
    const q = b.counted_qty === "" || b.counted_qty === null || b.counted_qty === undefined ? NaN : Number(b.counted_qty);
    if (!Number.isFinite(q) || q < 0 || Math.round(q * 10000) / 10000 !== q) return { ok: false, message: "請輸入 0 以上的實盤數（最多 4 位小數）" };
    out.counted_qty = q;
  } else {
    if (b.result !== "PRESENT" && b.result !== "ABSENT") return { ok: false, message: "請選擇「在」或「不在」" };
    out.result = b.result;
  }
  return { ok: true, value: out };
}

// --------------------------------------------------------------------------- QR／編號辨識
const TOKEN_IN_URL = /\/assets\/scan\/([a-z0-9]{24,64})(?:[/?#]|$)/i;
const BARE_TOKEN = /^[a-z0-9]{24,64}$/;

/** 從掃到的內容取出設備 QR token（永久網址或單純的 token）；不是 QR 內容時回 null（改當設備卡號找）。 */
export function extractQrToken(input: string): string | null {
  const s = String(input || "").trim();
  const m = TOKEN_IN_URL.exec(s);
  if (m) return m[1].toLowerCase();
  const lower = s.toLowerCase();
  return BARE_TOKEN.test(lower) ? lower : null;
}
