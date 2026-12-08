import {checked,checkOrigin,context,failed,requireCapability,respond,uuid,WorkspaceError} from '@/lib/workspace/server';
import {canReadStorePersonnel} from '@/lib/workspace/store-personnel';
import {checkTaxIdInput} from '@/lib/workspace/general-affairs/store-tax-rules';
export const dynamic='force-dynamic';
const readCodes=['store.store.view','store.store.view_inactive','store.store.create','store.store.edit','store.store.clone','store.manage'];
export async function GET(request:Request){try{const ctx=await context();requireCapability(ctx,readCodes);const query=new URL(request.url).searchParams,id=query.get('id');
// P1D：搬遷視窗輸入新統編時，查該統編有沒有對應的啟用中買受人公司（沒有的話要同時填新公司名稱）。
if(query.get('buyerTax')!==null){requireCapability(ctx,['store.store.clone','store.manage']);const tax=checkTaxIdInput(query.get('buyerTax'));if(tax.problem||!tax.value)throw new WorkspaceError(400,tax.problem||'請填寫統一編號');return respond({buyer:checked(await ctx.admin.rpc('workspace_store_buyer_by_tax',{p_tax:tax.value}))});}if(id&&!uuid(id))throw new WorkspaceError(400,'門市 ID 不正確');const canInactive=ctx.has('store.store.view_inactive','store.manage');const includeInactive=id?canInactive||ctx.has('store.store.edit','store.store.clone'):canInactive&&query.get('inactive')==='true';const stores=checked(await ctx.admin.rpc('workspace_store_catalog',{p_inactive:includeInactive,p_id:id||null}));if(id&&!stores?.length)throw new WorkspaceError(404,'找不到可查看的門市');const history=id&&ctx.has('store.store.clone','store.manage')?checked(await ctx.admin.rpc('workspace_store_history',{p_id:id})):[];const taxIds=id&&ctx.has('store.store.clone','store.manage')?checked(await ctx.admin.rpc('workspace_store_tax_ids',{p_id:id})):[];const personnel=await canReadStorePersonnel(ctx);
// F.3：補回「已停止數量」（舊版『顯示已停止 (N)』與表尾統計）；只有可查看已停止門市者才提供。
const inactiveCount=!id&&canInactive?((await ctx.admin.from('stores').select('id',{count:'exact',head:true}).eq('is_active',false)).count??0):null;return respond({stores,inactiveCount,history,taxIds,capabilities:{map:ctx.has('store.store.view','store.store.view_inactive','store.manage'),promotions:ctx.has('employee.promotion.batch')&&personnel,personnel,inactive:canInactive,create:ctx.has('store.store.create','store.manage'),edit:ctx.has('store.store.edit','store.manage'),relocate:ctx.has('store.store.clone','store.manage')}});}catch(e){return failed(e);}}
export async function POST(request:Request){try{checkOrigin(request);const ctx=await context();const body=await request.json(),op=body.operation;
if(!['create','edit','relocate','history-add','history-delete','tax-add','tax-delete'].includes(op))throw new WorkspaceError(400,'門市操作不正確');requireCapability(ctx,[op==='create'?'store.store.create':op==='edit'?'store.store.edit':'store.store.clone','store.manage']);
if(!uuid(body.requestId)||!body.data||typeof body.data!=='object'||Array.isArray(body.data))throw new WorkspaceError(400,'請求格式不正確');const input=body.data,data:Record<string,any>={};
if(op!=='create'){if(!uuid(input.id)||typeof body.expected!=='string'||!/^[a-f0-9]{32}$/.test(body.expected))throw new WorkspaceError(400,'缺少門市版本，請重新載入');data.id=input.id;}
const field=(name:string,max:number,required=false)=>{const raw=input[name];if(raw!=null&&typeof raw!=='string')throw new WorkspaceError(400,'欄位格式不正確');const val=(raw||'').trim();if(val.length>max||(required&&!val))throw new WorkspaceError(400,`${name} 必填或長度超過限制`);data[name]=val||null;};
if(op==='history-delete'){if(!uuid(input.history_id))throw new WorkspaceError(400,'沿革 ID 不正確');data.history_id=input.history_id;}
else if(op==='tax-delete'){if(!uuid(input.tax_row_id))throw new WorkspaceError(400,'統編紀錄 ID 不正確');data.tax_row_id=input.tax_row_id;}
else if(op==='tax-add'){
 const tax=checkTaxIdInput(input.tax_id,'統一編號');if(tax.problem||!tax.value)throw new WorkspaceError(400,tax.problem||'請填寫統一編號');data.tax_id=tax.value;
 const day=(name:string)=>{const v=input[name];if(v==null||v==='')return null;if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||new Date(v).toISOString().slice(0,10)!==v)throw new WorkspaceError(400,'日期不正確');return v;};
 data.effective_from=day('effective_from');data.effective_to=day('effective_to');field('note',500);
}
else if(op==='create'||op==='edit'){
 if(op==='create')field('store_code',20,true);field('store_name',100,true);for(const name of ['short_name','hr_store_code','manager_name'])field(name,200);field('address',2000);field('phone',20);
 if(typeof input.is_franchise!=='boolean'||(op==='edit'&&typeof input.is_active!=='boolean'))throw new WorkspaceError(400,'營運／加盟狀態不正確');data.is_franchise=input.is_franchise;if(op==='edit')data.is_active=input.is_active;
 const lat=input.gps_latitude??null,lng=input.gps_longitude??null;if((lat===null)!==(lng===null)||(lat!==null&&(typeof lat!=='number'||typeof lng!=='number'||!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)))throw new WorkspaceError(400,'GPS 緯度與經度須成對且範圍正確');data.gps_latitude=lat;data.gps_longitude=lng;
}else{
 const date=input.relocation_date;if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw new WorkspaceError(400,'搬遷日期不正確');data.relocation_date=date;field('note',5000);
 for(const prefix of op==='history-add'?['old_','new_']:['new_']){field(prefix+'store_code',20,true);field(prefix+'store_name',100,true);for(const name of ['short_name','hr_store_code','manager_name'])field(prefix+name,200);}
 // P1D：統一編號（選填）。搬遷填新統編＝同步門市統編歷史與買受人對照；新統編沒有對應公司時要同時填新公司名稱。補建沿革可補舊／新統編（只補歷史，不改主檔與對照）。
 for(const prefix of op==='history-add'?['old_','new_']:['new_']){const tax=checkTaxIdInput(input[prefix+'tax_id'],prefix==='old_'?'舊統一編號':'新統一編號');if(tax.problem)throw new WorkspaceError(400,tax.problem);data[prefix+'tax_id']=tax.value;}
 if(op==='relocate')field('new_company_name',100);
}
const result=await ctx.admin.rpc('workspace_store_mutate',{p_actor:ctx.user.id,p_request:body.requestId,p_operation:op,p_data:data,p_expected:op==='create'?null:body.expected});
if(result.error){const msg=result.error.message;if(result.error.code==='GA001'){let parsed:any=null;try{parsed=JSON.parse(msg);}catch{}if(parsed?.error)throw new WorkspaceError(Number(parsed.status)||400,String(parsed.error));}if(msg.includes('WORKSPACE_CONFLICT'))throw new WorkspaceError(409,'門市或沿革已被其他人更新，請重新載入並核對草稿');if(msg.includes('WORKSPACE_REQUEST_REUSED'))throw new WorkspaceError(409,'請求識別已使用於其他內容，請重新儲存');if(msg.includes('WORKSPACE_NOT_FOUND'))throw new WorkspaceError(404,'門市或沿革已不存在');if(msg.includes('WORKSPACE_INACTIVE'))throw new WorkspaceError(400,'已停止門市不可搬遷');if(msg.includes('WORKSPACE_NO_CHANGE'))throw new WorkspaceError(400,'搬遷資料沒有任何變更');if(result.error.code==='23505')throw new WorkspaceError(409,'門市代碼已存在，請更換代碼');throw new WorkspaceError(503,'儲存未完成，資料未變更，請稍後重試');}return respond(result.data);
}catch(e){return failed(e);}}
