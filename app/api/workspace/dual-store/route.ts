import {checkOrigin,checked,context,failed,requireCapability,respond,uuid,WorkspaceError} from '@/lib/workspace/server';
import {dualErrorOf,dualErrors,dualOpNumber,dualOpStoreIds,validateDualOps} from '@/lib/workspace/dual-store';
import {movementInitNotice} from '@/lib/monthly-staff/init-gate';
export const dynamic='force-dynamic';
type Ctx=Awaited<ReturnType<typeof context>>;
const CODE=/^[A-Za-z0-9_-]{1,20}$/;
// 權限同其他人員異動（D7）：批次異動權限 employee.promotion.batch。門市一律用登入者的可見範圍（RLS）核對。
async function requireVisibleStores(ctx:Ctx,ids:string[]){
 for(let i=0;i<ids.length;i+=100){const chunk=ids.slice(i,i+100),r=await ctx.auth.from('stores').select('id').in('id',chunk);if(r.error)throw new WorkspaceError(503,'門市讀取失敗，請重試');if(r.data?.length!==chunk.length)throw new WorkspaceError(403,'有門市不在你的查看範圍，請重新選擇');}
}
async function requireVisibleEmployee(ctx:Ctx,code:string){
 const r=await ctx.auth.from('store_employees').select('id').eq('employee_code',code).limit(1);
 if(r.error)throw new WorkspaceError(503,'員工讀取失敗，請重試');
 if(!r.data?.length)throw new WorkspaceError(404,'找不到可查看的員工，請核對員編');
}
function rpcFailure(error:{message:string;details?:string}):never{
 const key=dualErrorOf(error.message),op=dualOpNumber(error.details);
 if(key){const e=dualErrors[key];throw new WorkspaceError(e.status,`${op?`第 ${op} 個動作：`:''}${e.message}`);}
 throw new WorkspaceError(503,'尚無法確認登記結果，請重新整理後再確認；同一次登記重送不會重複。');
}
/** 查某員工目前的雙店長狀態：進行中的一段（各門市與角色）、最近取消日、可作廢的最新一筆（含歷史列 id）。 */
export async function GET(request:Request){try{
 const ctx=await context();requireCapability(ctx,['employee.promotion.batch']);
 const code=(new URL(request.url).searchParams.get('code')||'').trim().toUpperCase();
 if(!CODE.test(code))throw new WorkspaceError(400,'員編格式不正確');
 await requireVisibleEmployee(ctx,code);
 return respond({code,...checked(await ctx.admin.rpc('workspace_dual_status',{p_code:code}))});
}catch(e){return failed(e);}}
/**
 * 寫入：
 *  - 擔任／取消（含同日改組＝取消＋擔任）：{requestId, ops:[{action:'assign'|'end',...}]}（欄位見 lib/workspace/dual-store.ts validateDualOps）。
 *  - 作廢最新一筆（X4）：{action:'void', historyId, reason?}。historyId 是該次登記任一店的歷史列 id。
 */
export async function POST(request:Request){try{
 checkOrigin(request);const ctx=await context();requireCapability(ctx,['employee.promotion.batch']);
 let b:any;try{b=await request.json();}catch{throw new WorkspaceError(400,'請提供登記內容');}
 if(!b||typeof b!=='object'||Array.isArray(b))throw new WorkspaceError(400,'請提供登記內容');
 if(b.action==='void'){
  if(!uuid(b.historyId))throw new WorkspaceError(400,'請選擇要作廢的雙店長異動');
  if(b.reason!=null&&(typeof b.reason!=='string'||b.reason.length>500))throw new WorkspaceError(400,'作廢原因請在 500 字內');
  const h=checked(await ctx.admin.from('employee_movement_history').select('id,employee_code,store_id,movement_type,dual_assignment_id').eq('id',b.historyId).maybeSingle());
  if(!h||!['dual_store_assign','dual_store_end'].includes(h.movement_type))throw new WorkspaceError(404,dualErrors.WORKSPACE_NOT_FOUND.message);
  // 一次登記涉及多間門市：該段的所有門市（段內門市＋同段所有歷史列的門市）都要在你的查看範圍內才能作廢。
  const storeIds=new Set<string>([h.store_id]);
  if(h.dual_assignment_id){
   const segStores=checked(await ctx.admin.from('employee_dual_store_assignment_stores').select('store_id').eq('assignment_id',h.dual_assignment_id)) as any[]|null;
   for(const s of segStores||[])if(s.store_id)storeIds.add(s.store_id);
   const segHist=checked(await ctx.admin.from('employee_movement_history').select('store_id').eq('dual_assignment_id',h.dual_assignment_id)) as any[]|null;
   for(const s of segHist||[])if(s.store_id)storeIds.add(s.store_id);
  }
  await requireVisibleStores(ctx,Array.from(storeIds));
  const r=await ctx.admin.rpc('workspace_dual_store_void',{p_actor:ctx.user.id,p_history_id:b.historyId,p_reason:typeof b.reason==='string'&&b.reason.trim()?b.reason.trim():null});
  if(r.error)rpcFailure(r.error);
  return respond({success:true,...r.data});
 }
 if(!uuid(b.requestId))throw new WorkspaceError(400,'請提供提交識別碼');
 const v=validateDualOps(b.ops);
 if(!v.valid)throw new WorkspaceError(400,v.errors.map(e=>`${e.op?`第 ${e.op} 個動作：`:''}${e.message}`).join('；'));
 await requireVisibleStores(ctx,dualOpStoreIds(v.ops));
 await requireVisibleEmployee(ctx,v.ops[0].employee_code);
 const r=await ctx.admin.rpc('workspace_dual_store_save',{p_actor:ctx.user.id,p_request:b.requestId,p_ops:v.ops});
 if(r.error)rpcFailure(r.error);
 const initNotice=await movementInitNotice(ctx.admin,v.ops.map(o=>({storeIds:dualOpStoreIds([o]),date:o.effective_date})));
 return respond({success:true,...r.data,...(initNotice?{initNotice}:{})});
}catch(e){return failed(e);}}
