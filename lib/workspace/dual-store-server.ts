import {checked,type Context} from './server';
import {dualActiveKey,dualCheckTargets,dualBlockedRows} from './dual-store';
type Row={employee_code:string;effective_date:string;movement_type:string};
/** X5：查出批次裡哪些列（調店／離職／留停）發生在雙店長期間。回傳被擋的列與訊息。 */
export async function dualBlockedBatch(ctx:Pick<Context,'admin'>,rows:Row[]):Promise<{row:number;message:string}[]>{
 const targets=dualCheckTargets(rows),active=new Set<string>();
 for(const t of targets){
  const on=checked(await ctx.admin.rpc('workspace_dual_active_on',{p_code:t.code,p_date:t.date}));
  if(on===true)active.add(dualActiveKey(t.code,t.date));
 }
 return dualBlockedRows(rows,active);
}
