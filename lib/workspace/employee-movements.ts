import {checked,type Context} from './server';
import {movementTypes} from './movement-fields';
import {DUAL_TYPES,DUAL_TYPE_LABELS} from './dual-store';
export {movementTypes};
// 異動歷史頁的類型：批次輸入的 8 種＋雙店長 2 種（雙店長只能在雙店長分頁登記，歷史頁僅顯示與篩選）。
export const historyMovementTypes=[...movementTypes,...DUAL_TYPES.map(value=>({value,label:DUAL_TYPE_LABELS[value]}))] as readonly {value:string;label:string}[];
// C.2（M2 規格）：批次升遷權限者可看歷史頁；舊版管理員仍可查看。
export async function canReadMovementHistory(ctx:Context) {
 const profile=checked(await ctx.auth.from('profiles').select('role').eq('id',ctx.user.id).maybeSingle());
 return profile?.role==='admin'||canEditMovement(ctx)||ctx.has('employee.promotion.batch');
}
// 修改：異動管理、員工管理、批次升遷任一；刪除：刪除異動權限（與舊版 /api/employee-movements/[id] 相同）。
export const MOVEMENT_EDIT_CODES=['employee.movement.manage','employee.manage','employee.promotion.batch'] as const;
export const MOVEMENT_DELETE_CODES=['employee.promotion.delete'] as const;
export function canEditMovement(ctx:Pick<Context,'has'>){return ctx.has(...MOVEMENT_EDIT_CODES);}
export function canDeleteMovement(ctx:Pick<Context,'has'>){return ctx.has(...MOVEMENT_DELETE_CODES);}
