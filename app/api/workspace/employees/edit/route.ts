import { checked, checkOrigin, context, failed, requireCapability, respond, uuid, WorkspaceError } from '@/lib/workspace/server';
import { canReadStorePersonnel } from '@/lib/workspace/store-personnel';
import { employeeDirectory } from '@/lib/workspace/employee-directory';
import { normalizeBirthday } from '@/lib/workspace/employee-birthdays';
import { POSITION_OPTIONS } from '@/types/workflow';
import { employeeOrgUnits, parseStaffType } from '@/lib/workspace/employee-org-units';
export const dynamic='force-dynamic';
async function authorized(){const ctx=await context();requireCapability(ctx,['employee.manage']);requireCapability(ctx,['employee.employee.edit']);if(!await canReadStorePersonnel(ctx))throw new WorkspaceError(403,'目前職務沒有全域員工管理權限');return ctx;}
function code(value:any){if(typeof value!=='string'||! /^[A-Z0-9_-]{1,30}$/.test(value))throw new WorkspaceError(400,'員編不正確');return value;}
export async function GET(request:Request){try{
 const ctx=await authorized(), employeeCode=code(new URL(request.url).searchParams.get('employee'));
 const snapshot=checked(await ctx.admin.rpc('workspace_employee_edit_state',{p_code:employeeCode}));
 // H.4：階段（員工主檔 newbie_level）另外讀取，不放進核對用的 expected 快照。
 const stages=checked(await ctx.admin.from('store_employees').select('id,newbie_level,is_active,last_movement_date,store:stores(store_name),org_unit:organization_units(code,name)').eq('employee_code',employeeCode).order('is_active',{ascending:false}).order('last_movement_date',{ascending:false,nullsFirst:false}));
 const masters=(snapshot.masters||[]).map((m:any)=>{const x=(stages||[]).find((s:any)=>s.id===m.id);return {...m,newbie_level:x?.newbie_level??null,store:x?.store??null,org_unit:x?.org_unit??null};});
 const employee=employeeDirectory(masters,snapshot.statuses,snapshot.movements)[0];
 if(!employee)throw new WorkspaceError(404,'找不到員工');
 return respond({employee,expected:snapshot,positions:POSITION_OPTIONS,orgUnits:await employeeOrgUnits(ctx.admin),monthlyCount:snapshot.statuses.length,masterCount:snapshot.masters.length});
}catch(e){return failed(e);}}
export async function PUT(request:Request){try{
 checkOrigin(request);const ctx=await authorized(),b=await request.json(),d=b?.data;
 const employeeCode=code(d?.employee_code);
 if(!uuid(b.requestId)||!b.expected||typeof d.employee_name!=='string'||!d.employee_name.trim()||d.employee_name.trim().length>100)throw new WorkspaceError(400,'請填寫姓名');
 const position=d.current_position || '';
 // Preserve a historical position option if it was already present, without accepting arbitrary new values.
 const original=employeeDirectory(b.expected.masters || [],b.expected.statuses || [],b.expected.movements || [])[0];
 if(typeof position!=='string'||(position&&!POSITION_OPTIONS.includes(position)&&position!==original?.current_position))throw new WorkspaceError(400,'職位不正確');
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const date=(v:any,limit:string)=>{if(v===''||v==null)return null;if(typeof v!=='string')throw new WorkspaceError(400,'日期格式不正確');const result=normalizeBirthday(v,limit);if(!result)throw new WorkspaceError(400,'請填寫有效日期，生日不可晚於今天');return result;};
 const staffType=parseStaffType(d.staff_type);if(staffType===null)throw new WorkspaceError(400,'人員類別不正確');
 // 只有明確帶 staff_type／org_unit_id 才修改；空字串或 null 代表清空單位；改成門市由資料庫一律清空單位。
 const extra:Record<string,any>={};if(staffType!==undefined)extra.staff_type=staffType;
 if('org_unit_id' in d){const u=d.org_unit_id;if(u!=null&&u!==''&&!uuid(u))throw new WorkspaceError(400,'所屬單位不正確');extra.org_unit_id=u||null;}
 const birthday=date(d.birthday,today),start_date=date(d.start_date,'9999-12-31');
 if(birthday&&start_date&&birthday>start_date)throw new WorkspaceError(400,'生日不可晚於到職日');
 const r=await ctx.admin.rpc('workspace_employee_edit',{p_actor:ctx.user.id,p_request:b.requestId,p_expected:b.expected,p_data:{employee_code:employeeCode,employee_name:d.employee_name.trim(),current_position:position,birthday,start_date,...extra}});
 if(r.error&&r.error.message.includes('WORKSPACE_ORGANIZATION'))throw new WorkspaceError(400,'所屬單位不存在、已停用或是公司層級');
 if(r.error&&r.error.message.includes('WORKSPACE_INVALID'))throw new WorkspaceError(400,'人員類別不正確');
 if(r.error)throw new WorkspaceError(r.error.message.includes('WORKSPACE_CHANGED')?409:503,r.error.message.includes('WORKSPACE_CHANGED')?'員工資料已變更，草稿已保留。請關閉後重新開啟核對。':'儲存未完成，請稍後重試；資料未部分寫入。');
 // 需重新確認清單補上門市名稱（同月份多家門市時看得出是哪一家要重新確認）。
 const data:any=r.data;
 if(Array.isArray(data?.recheck)&&data.recheck.length){const ids=Array.from(new Set(data.recheck.map((x:any)=>x.store_id).filter(Boolean)));const st=await ctx.admin.from('stores').select('id,store_code,store_name').in('id',ids as string[]);const byId=new Map((st.data||[]).map((x:any)=>[x.id,x]));data.recheck=data.recheck.map((x:any)=>({...x,store_code:byId.get(x.store_id)?.store_code??null,store_name:byId.get(x.store_id)?.store_name??null}));}
 return respond(data);
}catch(e){return failed(e);}}
