import {NextRequest} from 'next/server';
import {context,checkOrigin,requireCapability,respond,failed,WorkspaceError,CAMPAIGN_READ_CODES,checked,uuid} from '@/lib/workspace/server';
import * as schedules from '@/app/api/campaign-schedules/route';
import * as settings from '@/app/api/store-activity-settings/route';
import * as events from '@/app/api/event-dates/route';
import * as stores from '@/app/api/stores-with-supervisors/route';
import * as details from '@/app/api/campaign-store-details/route';
import * as ownStaff from '@/app/api/campaign-store-own-staff/route';
import * as requests from '@/app/api/campaign-support-requests/route';
import * as supportStaff from '@/app/api/campaign-support-staff/route';
import * as headcount from '@/app/api/campaign-store-headcount/route';
import * as checklist from '@/app/api/campaign-checklist-items/route';
import * as completions from '@/app/api/campaign-checklist-completions/route';
import * as trips from '@/app/api/campaign-equipment-trips/route';
import * as departments from '@/app/api/campaign-department-publish/route';
import * as assets from '@/app/api/campaign-department-assets/route';
import * as publish from '@/app/api/campaigns/publish/route';
import * as employees from '@/app/api/monthly-staff-by-store/route';
import * as search from '@/app/api/monthly-staff-by-store/search/route';
import {authorizeCampaignStoreWrite,CAMPAIGN_PERM} from '@/lib/campaign-access';
import {CAMPAIGN_INACTIVE_VISIBLE_CODES,validateActivityDates,normalizeActivityDates} from '@/lib/workspace/campaign-rules';
import {assertCampaignNotHidden,bodyCampaignId} from '@/lib/workspace/campaign-guard';
import {crossWarningsGet} from '@/lib/workspace/campaign-cross-warnings';
export const dynamic='force-dynamic';
const handlers:Record<string,any>={schedules,settings,events,stores,details,ownStaff,requests,supportStaff,headcount,checklist,completions,trips,departments,assets,publish,employees,search};
const edits:Record<string,string[]>={schedules:['activity.campaign.edit','activity.manage'],settings:['activity.campaign.edit','activity.manage'],events:['activity.campaign.edit','activity.manage'],details:['activity.store_detail.edit'],ownStaff:['activity.support_assign.edit','activity.manage'],requests:['activity.support_request.edit'],supportStaff:['activity.support_assign.edit','activity.manage'],headcount:['activity.store_detail.edit'],'checklist-order':['activity.checklist.edit'],checklist:['activity.checklist.edit'],completions:['activity.checklist.edit','activity.store_detail.edit'],trips:['activity.equipment_trip.edit'],departments:['activity.marketing.publish','activity.merchandise.publish','activity.checklist.edit'],assets:['activity.marketing.publish','activity.checklist.edit'],publish:['activity.campaign.edit','activity.manage']};
const readCodes=[...CAMPAIGN_READ_CODES,...Object.values(edits).flat(),'activity.staff_overview.view'];
async function handle(request:NextRequest){try{
 const ctx=await context();requireCapability(ctx,readCodes);
 const resource=request.nextUrl.searchParams.get('resource')||'';
 if(resource==='permissions'&&request.method==='GET')return respond({permissions:Object.fromEntries(Object.entries(edits).map(([k,v])=>[k,ctx.has(...v)])),marketing:ctx.has('activity.marketing.publish','activity.checklist.edit'),merchandise:ctx.has('activity.merchandise.publish','activity.checklist.edit')});
 // M5 Q2：停用的活動對督導／店長等沒有編輯或發布權限的人一律隱藏（連直接帶活動編號讀取也一樣）。
 const readCampaign=request.nextUrl.searchParams.get('campaign_id');
 if(request.method==='GET'&&uuid(readCampaign)&&!ctx.has(...CAMPAIGN_INACTIVE_VISIBLE_CODES)){const row=checked(await ctx.admin.from('campaigns').select('is_active').eq('id',readCampaign).maybeSingle()) as any;if(row&&row.is_active===false)throw new WorkspaceError(404,'找不到此活動，或活動已停用');}
 // 開幕活動跨活動衝突提醒（只讀；授權在 crossWarningsGet 內與整批 PUT 相同）。
 if(resource==='crossWarnings'&&request.method==='GET')return respond(await crossWarningsGet(ctx,request.nextUrl.searchParams));
 const handler=handlers[resource]?.[request.method];if(!handler&&!(request.method==='PUT'&&['schedules','ownStaff','supportStaff','checklist-order'].includes(resource)))throw new WorkspaceError(404,'找不到活動操作');
 // 這五項寫入的權限與門市範圍由舊 API（lib/campaign-access.ts authorizeCampaignStoreWrite）判斷：
 // 持 edit 權者寫全部；店長只寫被任命門市、督導依活動檢視範圍。這裡不再另加「必須持 edit 權」的前置閘門，
 // 否則只有 view_own 的店長（舊版可寫自己門市）在新版會被擋。整批 PUT（RPC）仍只開放 edit 權。
 const legacyScopedWrite=request.method!=='PUT'&&['headcount','completions','ownStaff','supportStaff','requests'].includes(resource);
 // 整批 PUT（ownStaff／supportStaff）走 service role RPC，必須先套用與舊 POST 相同的授權與任命門市範圍。
 const scopedBatch=request.method==='PUT'&&['ownStaff','supportStaff'].includes(resource);
 if(request.method!=='GET'){checkOrigin(request);if(!legacyScopedWrite&&!scopedBatch)requireCapability(ctx,edits[resource]||[]);}
 // M5 Q2：停用等於下架，填報寫入（body 帶 campaign_id）也不給沒有編輯／發布權限的人寫。
 if(request.method!=='GET'&&resource!=='assets')await assertCampaignNotHidden(ctx,await bodyCampaignId(request));
 if(resource==='checklist-order'&&request.method==='PUT'){const b=await request.json();if(!uuid(b.campaign_id)||!Array.isArray(b.ids)||b.ids.some((id:any)=>!uuid(id)))throw new WorkspaceError(400,'排序格式不正確');return respond(checked(await ctx.admin.rpc('workspace_campaign_checklist_order',{p_actor:ctx.user.id,p_campaign:b.campaign_id,p_ids:b.ids})));}
 if(resource==='details'&&request.method==='POST'){
  const b=await request.json();if(!uuid(b.campaign_id)||!uuid(b.store_id))throw new WorkspaceError(400,'活動或門市識別不正確');
  const allowed=['outdoor_vendor','red_bean_cake','circulation','quantum','bone_density','supervisor','manager','tasting','activity_team','sales1','sales2','sales3','sales4','sales5','sales6','indoor_pt1','indoor_pt2','notes','has_external_inventory_company','planned_inventory_time','inventory_staff'];
  const values:Record<string,any>={campaign_id:b.campaign_id,store_id:b.store_id,updated_by:ctx.user.id};
  for(const key of allowed)if(key in b){if(b[key]!==null&&(typeof b[key]!=='string'||b[key].length>10000))throw new WorkspaceError(400,'配置欄位格式不正確');values[key]=b[key]||null;}
  return respond({success:true,data:checked(await ctx.admin.from('campaign_store_details').upsert(values,{onConflict:'campaign_id,store_id'}).select().single())});
 }
 if(resource==='assets'&&request.method==='POST'){const b=await request.clone().formData();const files=b.getAll('files');if(!files.length||files.length>8||files.some(f=>!(f instanceof File)||f.size>5*1024*1024||!['image/png','image/jpeg','image/webp'].includes(f.type)))throw new WorkspaceError(400,'請選擇最多 8 張、每張 5MB 以下的 PNG、JPEG 或 WebP 圖片');}
 if(resource==='settings'&&request.method==='POST'){
  const b=await request.json(),days=(v:any)=>Array.isArray(v)&&v.every(d=>Number.isInteger(d)&&d>=1&&d<=7);
  if(!uuid(b.store_id)||!days(b.allowed_days)||!days(b.forbidden_days)||b.allowed_days.some((d:number)=>b.forbidden_days.includes(d))||typeof b.notes!=='string'||b.notes.length>5000)throw new WorkspaceError(400,'請確認門市、星期限制及備註');
  return respond({success:true,setting:checked(await ctx.admin.from('store_activity_settings').upsert({store_id:b.store_id,allowed_days:b.allowed_days,forbidden_days:b.forbidden_days,notes:b.notes},{onConflict:'store_id'}).select().single())});
 }
 if(resource==='events'&&request.method==='POST'){
  const b=await request.json();if(typeof b.event_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.event_date)||!Number.isFinite(Date.parse(b.event_date))||new Date(b.event_date).toISOString().slice(0,10)!==b.event_date||!['holiday','company_event','other'].includes(b.event_type)||typeof b.is_blocked!=='boolean'||typeof b.description!=='string'||b.description.length>1000)throw new WorkspaceError(400,'請確認特殊日期與說明');
  return respond({success:true,event:checked(await ctx.admin.from('event_dates').upsert({event_date:b.event_date,description:b.description,event_type:b.event_type,is_blocked:b.is_blocked},{onConflict:'event_date'}).select().single())});
 }
 if(resource==='events'&&request.method==='DELETE'){const id=request.nextUrl.searchParams.get('id');if(!uuid(id))throw new WorkspaceError(400,'日期識別不正確');checked(await ctx.admin.from('event_dates').delete().eq('id',id));return respond({success:true});}
 const atomic=['schedules','ownStaff','supportStaff'].includes(resource);
 const p=request.nextUrl.searchParams;
 if(atomic&&request.method==='PUT'){
  const b=await request.json(),scope=resource==='schedules'?null:b.scope;
  if(!uuid(b.campaign_id)||!uuid(b.requestId)||scope!==null&&!uuid(scope)||!Array.isArray(b.rows)||b.rows.length>1000)throw new WorkspaceError(400,'提交格式不正確');
  if(resource==='ownStaff'||resource==='supportStaff'){
   let storeIds:string[]=[scope as string];
   if(resource==='supportStaff'){
    const sr=checked(await ctx.admin.from('campaign_support_requests').select('campaign_id,requesting_store_id,supporting_store_id').eq('id',scope).maybeSingle()) as any;
    if(!sr||sr.campaign_id!==b.campaign_id)throw new WorkspaceError(404,'找不到支援需求');
    storeIds=[sr.supporting_store_id,sr.requesting_store_id];
   }
   // 與舊版相同：RLS 寫入碼為 support_assign.edit；支援人員的請求門市或支援門市任一為任命門市即可
   let auth:any={ok:false,status:403,error:'權限不足'};
   for(const sid of storeIds){auth=await authorizeCampaignStoreWrite(ctx.auth,ctx.user.id,b.campaign_id,[sid],[],[],[CAMPAIGN_PERM.supportAssignEdit]);if(auth.ok)break;}
   if(!auth.ok)throw new WorkspaceError(auth.status,auth.error);
  }
  let rows:any[]=b.rows;
  if(resource==='schedules'){
   // 開幕可多天（1～7 天）、其他類型只能一天；舊格式只有 activity_date 也接受。資料庫與 RPC 會再驗一次。
   const camp=checked(await ctx.admin.from('campaigns').select('campaign_type').eq('id',b.campaign_id).maybeSingle()) as any;
   if(!camp)throw new WorkspaceError(404,'找不到此活動');
   rows=b.rows.map((row:any)=>{
    const list=Array.isArray(row?.activity_dates)?row.activity_dates:[row?.activity_date];
    const bad=validateActivityDates(list,camp.campaign_type);if(bad)throw new WorkspaceError(400,bad);
    return {store_id:row.store_id,activity_dates:normalizeActivityDates(list)};
   });
  }else if(resource==='supportStaff'){
   rows=b.rows.map((row:any)=>{
    if(row?.support_dates===undefined||row?.support_dates===null){const {support_dates:_s,...rest}=row||{};return rest;}
    if(!Array.isArray(row.support_dates)||!row.support_dates.length||row.support_dates.length>7||validateActivityDates(row.support_dates,'opening'))throw new WorkspaceError(400,'支援日至少要選 1 天，且日期格式要正確');
    return {...row,support_dates:normalizeActivityDates(row.support_dates)};
   });
  }
  const r=await ctx.admin.rpc('workspace_campaign_replace',{p_actor:ctx.user.id,p_request:b.requestId,p_kind:resource,p_campaign:b.campaign_id,p_scope:scope,p_rows:rows,p_version:b.version});
  if(r.error){
   const m=r.error.message||'',d=(r.error as any).details||'';
   if(m.includes('WORKSPACE_STALE'))throw new WorkspaceError(409,'資料已變更，草稿保留，請重新讀取核對。');
   if(m.includes('WORKSPACE_MULTIDAY_NOT_ALLOWED'))throw new WorkspaceError(409,'只有開幕活動可以排多天，促銷與盤點活動一間門市只能一天。');
   if(m.includes('WORKSPACE_DATES_INVALID'))throw new WorkspaceError(409,'活動日期須為 1～7 天，且日期格式要正確。');
   if(m.includes('WORKSPACE_SUPPORT_DATES_INVALID'))throw new WorkspaceError(409,'支援日必須是該門市活動日期的其中幾天，且至少 1 天。');
   if(m.includes('WORKSPACE_SUPPORT_CONFLICT'))throw new WorkspaceError(409,`同一人同一天不能支援兩間門市：${d||'請檢查支援日'}`);
   throw new WorkspaceError(409,'儲存未完成，請核對門市、人員及日期。整批資料未部分更新。');
  }
  return respond(r.data);
 }
 let version:string|null=null;
 if(atomic&&request.method==='GET'&&uuid(p.get('campaign_id'))&&(resource==='schedules'||uuid(p.get(resource==='ownStaff'?'store_id':'support_request_id'))))version=checked(await ctx.admin.rpc('workspace_campaign_state',{p_kind:resource,p_campaign:p.get('campaign_id'),p_scope:resource==='schedules'?null:p.get(resource==='ownStaff'?'store_id':'support_request_id')}));
 // Retain each established handler's audience/RBAC and business validation.
 const response=await handler(request);if(version&&response.ok)return respond({...await response.json(),version});return response;
}catch(e){return failed(e);}}
export const GET=handle,POST=handle,PUT=handle,PATCH=handle,DELETE=handle;
