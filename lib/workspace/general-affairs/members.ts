// 店長名單身分（store_managers，任何 role_type）：資料庫端資產讀取（RLS）與貼標待辦用的「門市負責人」判斷。
// 導覽旗標原本只認角色代碼 store_manager；測試與少數正式帳號的角色代碼不同但在名單內，所以設備與貼標入口另外認名單身分。
import { adminClient, type Context } from "../server";
import { GA, isStoreManagerRole } from "./access";

/**
 * 2026-12-01 入口總開關：店長角色與門市名單身分（店長、督導、區經理）帶來的唯讀存取，都要有「進入總務服務中心」才算數。
 * API 端凡是「因為在名單上就放行」的地方都先問這裡；只用名單縮小已有權限者範圍的地方（例如報修的自己門市）不受影響。
 */
export function hasGaCenterSwitch(ctx: Pick<Context, "has">): boolean {
  return ctx.has(GA.serviceAccess);
}

/** 已經因為角色或權限能進設備／貼標頁的人不需要再查名單（省一次查詢）。 */
export async function isStoreMember(ctx: Context): Promise<boolean> {
  if (isStoreManagerRole(ctx.roleCodes)) return true;
  if (ctx.has(GA.equipmentView, GA.equipmentManage, GA.facilityView, GA.facilityManage)) return false;
  const { data, error } = await (adminClient() as any).from("store_managers").select("id").eq("user_id", ctx.user.id).limit(1);
  return !error && (data || []).length > 0;
}

/**
 * 第二批 G：登入者是不是「待收貨」的確認人（門市名單的店長身分，或部門主管、部門收貨人）。用登入者自己的身分呼叫資料庫函式；沒有入口開關就不用查。
 * 督導與區經理不算（確認收貨只給店長，超過 5 個工作天由總務代確認）。
 */
export async function isPoConfirmer(ctx: Context): Promise<boolean> {
  if (!hasGaCenterSwitch(ctx)) return false;
  const { data, error } = await (ctx.auth as any).rpc("ga_ws_po_is_confirmer");
  return !error && data === true;
}

/** 登入者是否在門市名單（store_managers）上，任何身分都算（C12：庫存唯讀入口）。每次都查，不因角色或權限略過。 */
export async function isRosterMember(ctx: Context): Promise<boolean> {
  const { data, error } = await (adminClient() as any).from("store_managers").select("id").eq("user_id", ctx.user.id).limit(1);
  return !error && (data || []).length > 0;
}
