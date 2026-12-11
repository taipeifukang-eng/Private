import { randomUUID } from 'node:crypto';
import { adminDb, adminUserId, insertHistory, purgeW06, registerW06, seedMaster, w06Code } from './w06-fixtures';
import { ztStores, type ZtStore } from './w06-bulk-init-fixtures';

// 雙店長人員異動（補丁 143）DB 測試共用工具。
// 資料原則：員編只用 W06 保留範圍 FKF7xxxx、流水 4～10、13、14（其他 W06 測試沒用）；月份只用保留月份 2099-07～2099-09；門市只用 DEV 測試門市 ZT01～ZT05。
// 清除順序：先清異動歷史（歷史列指向雙店長段），再清雙店長段與門市明細，最後清重送回條；只刪測試員編與本測試建立的回條。

export const DUAL_TYPES = ['dual_store_assign', 'dual_store_end'] as const;
export const dc = (n: 4 | 5 | 6 | 7 | 8 | 9 | 10 | 13 | 14) => w06Code('FKF', n);
export const dualName = (code: string) => `DL ${code.slice(-4)}`;
export { adminDb, adminUserId, ztStores, type ZtStore };

export type RpcResult<T = any> = { data: T | null; error: { message: string; details?: string } | null };

export type StoreRole = 'manager' | 'acting_manager';
export type AssignOpInput = { code: string; date: string; stores: { store_id: string; role: StoreRole }[]; notes?: string; name?: string };
export type EndOpInput = { code: string; date: string; keep: string; notes?: string; name?: string };
export const assignOp = (o: AssignOpInput) => ({ action: 'assign', employee_code: o.code, employee_name: o.name ?? dualName(o.code), effective_date: o.date, stores: o.stores, notes: o.notes ?? '' });
export const endOp = (o: EndOpInput) => ({ action: 'end', employee_code: o.code, employee_name: o.name ?? dualName(o.code), effective_date: o.date, keep_store_id: o.keep, notes: o.notes ?? '' });

const usedRequests: string[] = [];
/** 呼叫 workspace_dual_store_save（service role）；回傳 data／error，並登記回條以便清除。 */
export async function dualSave(ops: unknown, o: { request?: string; actor?: string | null } = {}): Promise<RpcResult & { request: string }> {
  const request = o.request ?? randomUUID();
  usedRequests.push(request);
  const r = await adminDb().rpc('workspace_dual_store_save', { p_actor: o.actor === undefined ? adminUserId() : o.actor, p_request: request, p_ops: ops });
  return { data: r.data, error: r.error, request };
}
export async function dualSaveOk(ops: unknown, o: { request?: string } = {}) {
  const r = await dualSave(ops, o);
  if (r.error) throw new Error(`workspace_dual_store_save 失敗：${r.error.message}`);
  return r.data as { created: number; requestId: string; ops: { op: number; action: string; assignment_id: string; employee_code: string; effective_date: string; history_ids: string[]; roster: Record<string, number> }[] };
}
export async function dualVoid(historyId: string, o: { reason?: string | null; actor?: string | null } = {}): Promise<RpcResult> {
  const r = await adminDb().rpc('workspace_dual_store_void', { p_actor: o.actor === undefined ? adminUserId() : o.actor, p_history_id: historyId, p_reason: o.reason ?? null });
  return { data: r.data, error: r.error };
}
export async function dualVoidOk(historyId: string, reason?: string) {
  const r = await dualVoid(historyId, { reason });
  if (r.error) throw new Error(`workspace_dual_store_void 失敗：${r.error.message}`);
  return r.data as { action: 'assign' | 'end'; assignment_id: string; employee_code: string; effective_date: string; deleted: number; fromMonth: string; roster: Record<string, number> };
}

export async function dualState(code: string, store: string, ym: string): Promise<string | null> {
  const r = await adminDb().rpc('workspace_dual_state', { p_code: code, p_store: store, p_ym: ym });
  if (r.error) throw new Error(`workspace_dual_state 失敗：${r.error.message}`);
  return r.data;
}
export async function dualRole(code: string, store: string, ym: string): Promise<string | null> {
  const r = await adminDb().rpc('workspace_dual_role', { p_code: code, p_store: store, p_ym: ym });
  if (r.error) throw new Error(`workspace_dual_role 失敗：${r.error.message}`);
  return r.data;
}
export async function dualActiveOn(code: string, date: string): Promise<boolean> {
  const r = await adminDb().rpc('workspace_dual_active_on', { p_code: code, p_date: date });
  if (r.error) throw new Error(`workspace_dual_active_on 失敗：${r.error.message}`);
  return r.data;
}
export async function dualStatus(code: string): Promise<any> {
  const r = await adminDb().rpc('workspace_dual_status', { p_code: code });
  if (r.error) throw new Error(`workspace_dual_status 失敗：${r.error.message}`);
  return r.data;
}

export async function assignmentsOf(code: string): Promise<Record<string, any>[]> {
  const { data, error } = await adminDb().from('employee_dual_store_assignments').select('*').eq('employee_code', code).order('start_date').order('created_at');
  if (error) throw new Error(`讀取雙店長段失敗：${error.message}`);
  return data || [];
}
export async function assignmentStores(assignmentId: string): Promise<{ store_id: string; role: string }[]> {
  const { data, error } = await adminDb().from('employee_dual_store_assignment_stores').select('store_id,role').eq('assignment_id', assignmentId);
  if (error) throw new Error(`讀取雙店長門市失敗：${error.message}`);
  return data || [];
}
export async function dualHistory(code: string): Promise<Record<string, any>[]> {
  const { data, error } = await adminDb().from('employee_movement_history').select('*').eq('employee_code', code).in('movement_type', [...DUAL_TYPES]).order('movement_date').order('created_at');
  if (error) throw new Error(`讀取雙店長歷史失敗：${error.message}`);
  return data || [];
}

/** 建立在職員工：主檔（挂在 store）＋入職異動（讓名單重算有明確的起點），入職日 2099-06-01。 */
export async function seedDualEmployee(code: string, store: ZtStore, o: { name?: string; onboardDate?: string } = {}) {
  await seedMaster(code, o.name ?? dualName(code), store.id);
  return insertHistory({ code, name: o.name ?? dualName(code), store: store.id, type: 'onboarding', date: o.onboardDate ?? '2099-06-01', pharmacist: false });
}

export async function purgeDual(codes: string[], stores: string[] = []) {
  const safe = Array.from(new Set(codes));
  const db = adminDb();
  if (safe.length) {
    await purgeW06(safe, stores); // 先清歷史列（含雙店長歷史）、主檔、需重新確認、調整紀錄、2099 月份名單
    const { error } = await db.from('employee_dual_store_assignments').delete().in('employee_code', safe); // 門市明細 ON DELETE CASCADE
    if (error) throw new Error(`清除雙店長段失敗：${error.message}`);
  }
  if (usedRequests.length) {
    await db.from('workspace_movement_requests').delete().in('request_id', usedRequests.splice(0));
  }
}
export { registerW06 };
