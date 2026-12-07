// 設備轉移單規則（前後端同一份）：轉出／轉入可以是門市、總部使用單位或倉庫（庫存位置）。
// 對應資料庫：supabase/workspace-dev/20261205100000_ga_hq_transfer_scrap.sql（正式區 104）。最終仍由資料庫函式 ga_ws_transfer_* 判斷，這裡只做預檢與畫面文字。
export const PLACE_KINDS = ["STORE", "DEPARTMENT", "WAREHOUSE"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
export const PLACE_KIND_LABEL: Record<PlaceKind, string> = { STORE: "門市", DEPARTMENT: "總部使用單位", WAREHOUSE: "倉庫（庫存位置）" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPlaceKind = (v: unknown): v is PlaceKind => typeof v === "string" && (PLACE_KINDS as readonly string[]).includes(v);
const asKind = (v: unknown): PlaceKind => (isPlaceKind(v) ? v : "STORE");

export type TransferTargetArgs = {
  p_to_kind: PlaceKind;
  p_to_store_id: string | null;
  p_to_department_id: string | null;
  p_to_custodian_id: string | null;
  p_to_location_id: string | null;
};

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * 發起設備轉移單的轉入地點。沒有指定 toKind 時，有 toStoreId 就當作門市（舊版呼叫方式）。
 * 轉到門市：要門市；轉到總部：要使用單位（保管員工可空）；轉到倉庫：要庫存位置。
 * 設施（卡的品號屬管理分類 07）只能轉到門市（D10）：isFacility 為 true 時，目的地不是門市就擋。資料庫另有同一道防線（FACILITY_STORE_ONLY）。
 */
export const FACILITY_STORE_ONLY_MESSAGE = "設施只能轉到門市";
export function parseTransferTarget(input: Record<string, unknown>, isFacility = false): { ok: true; value: TransferTargetArgs } | { ok: false; message: string } {
  const rawKind = text(input.toKind);
  if (rawKind && !isPlaceKind(rawKind)) return { ok: false, message: "轉入地點類型錯誤" };
  const kind: PlaceKind = rawKind ? (rawKind as PlaceKind) : "STORE";
  if (isFacility && kind !== "STORE") return { ok: false, message: FACILITY_STORE_ONLY_MESSAGE };
  const storeId = text(input.toStoreId);
  const dept = text(input.toDepartmentId);
  const cust = text(input.toCustodianId);
  const loc = text(input.toLocationId);
  if (kind === "STORE") {
    if (!storeId) return { ok: false, message: "請選擇轉入門市" };
    if (!UUID.test(storeId)) return { ok: false, message: "轉入門市格式錯誤" };
    return { ok: true, value: { p_to_kind: "STORE", p_to_store_id: storeId, p_to_department_id: null, p_to_custodian_id: null, p_to_location_id: null } };
  }
  if (kind === "DEPARTMENT") {
    if (!dept) return { ok: false, message: "請選擇轉入的總部使用單位" };
    if (!UUID.test(dept)) return { ok: false, message: "使用單位格式錯誤" };
    if (cust && !UUID.test(cust)) return { ok: false, message: "保管人格式錯誤" };
    return { ok: true, value: { p_to_kind: "DEPARTMENT", p_to_store_id: null, p_to_department_id: dept, p_to_custodian_id: cust || null, p_to_location_id: null } };
  }
  if (!loc) return { ok: false, message: "請選擇轉入的庫存位置" };
  if (!UUID.test(loc)) return { ok: false, message: "庫存位置格式錯誤" };
  return { ok: true, value: { p_to_kind: "WAREHOUSE", p_to_store_id: null, p_to_department_id: null, p_to_custodian_id: null, p_to_location_id: loc } };
}

/** 轉出／轉入端由誰確認：門市是店長，總部與倉庫是總務。 */
export const transferSideLabel = (kind: unknown): string => (asKind(kind) === "STORE" ? "門市" : "總務");

export function transferStatusLabel(status: string, fromKind?: unknown, toKind?: unknown): string {
  if (status === "PENDING_HANDOVER") return asKind(fromKind) === "STORE" ? "等轉出門市確認交出" : "等總務確認交出";
  if (status === "PENDING_RECEIVE") return asKind(toKind) === "STORE" ? "等轉入門市確認收到" : "等總務確認收到";
  if (status === "COMPLETED") return "已完成";
  if (status === "CANCELLED") return "已取消";
  return status;
}

export type TransferLike = {
  status: string;
  asset_type?: string;
  from_kind?: string | null;
  to_kind?: string | null;
  from_store_id?: string | null;
  to_store_id?: string | null;
};
export type TransferWho = {
  /** 登入者是店長（role_type = store_manager）的門市 */
  mine: readonly string[];
  /** 持有設備管理權限（設施管理者只能管 07 設施卡，由後端另外檢查） */
  manage: boolean;
};

/** 每張單「我能做什麼」：門市端認該店店長；總部或倉庫端認有管理權限的總務；取消只認管理權限。前端按鈕與 API 預檢共用。 */
export function transferAbilities(t: TransferLike, who: TransferWho) {
  const open = t.status === "PENDING_HANDOVER" || t.status === "PENDING_RECEIVE";
  const sideOk = (kind: unknown, storeId: string | null | undefined) => (asKind(kind) === "STORE" ? !!storeId && who.mine.includes(storeId) : who.manage);
  return {
    canHandover: t.status === "PENDING_HANDOVER" && sideOk(t.from_kind, t.from_store_id),
    canReceive: t.status === "PENDING_RECEIVE" && sideOk(t.to_kind, t.to_store_id),
    canCancel: open && who.manage,
  };
}

/** 「待我處理」的 PostgREST or 條件：店長看自己門市那一端；有管理權限的總務另外看總部／倉庫那一端。沒有任何身分回 null。 */
export function transferTodoFilter(mine: readonly string[], manage: boolean): string | null {
  const parts: string[] = [];
  if (mine.length) {
    const list = mine.join(",");
    parts.push(`and(status.eq.PENDING_HANDOVER,from_kind.eq.STORE,from_store_id.in.(${list}))`, `and(status.eq.PENDING_RECEIVE,to_kind.eq.STORE,to_store_id.in.(${list}))`);
  }
  if (manage) parts.push("and(status.eq.PENDING_HANDOVER,from_kind.neq.STORE)", "and(status.eq.PENDING_RECEIVE,to_kind.neq.STORE)");
  return parts.length ? parts.join(",") : null;
}

/** 完成轉移後設備會被設成什麼（對應 ga_equipment_placement_check）：給畫面確認文字與測試用。 */
export function placementAfterTransfer(target: TransferTargetArgs) {
  if (target.p_to_kind === "STORE") return { store_id: target.p_to_store_id, use_department_id: null, inventory_location_id: null, custodian_employee_id: null };
  if (target.p_to_kind === "DEPARTMENT") return { store_id: null, use_department_id: target.p_to_department_id, inventory_location_id: null, custodian_employee_id: target.p_to_custodian_id };
  return { store_id: null, use_department_id: null, inventory_location_id: target.p_to_location_id, custodian_employee_id: null };
}

/** 設備轉移單上要顯示的轉出／轉入文字：新單有 from_place／to_place；舊單退回門市名稱。 */
export const transferPlaceText = (place: string | null | undefined, storeName: string | null | undefined): string => place || storeName || "—";
