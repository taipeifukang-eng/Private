import {getMovementDateError} from '../employee-movement-date';
// 雙店長人員異動（規格第 5 節、X4、X5、X9）：輸入驗證、錯誤碼對照與「進行中不可調店／離職／留停」判斷。純函式，不連資料庫。
export const DUAL_TYPES=['dual_store_assign','dual_store_end'] as const;
export type DualType=typeof DUAL_TYPES[number];
export const isDualType=(type:unknown):type is DualType=>typeof type==='string'&&(DUAL_TYPES as readonly string[]).includes(type);
export const DUAL_TYPE_LABELS:Record<DualType,string>={dual_store_assign:'擔任雙店長',dual_store_end:'取消雙店長'};
export const DUAL_ROLES=['manager','acting_manager'] as const;
export type DualRole=typeof DUAL_ROLES[number];
export const DUAL_ROLE_LABELS:Record<DualRole,string>={manager:'店長',acting_manager:'代理店長'};
export const MAX_DUAL_OPS=10;
export type DualOp=
 |{action:'assign';employee_code:string;employee_name:string;effective_date:string;stores:{store_id:string;role:DualRole}[];notes:string}
 |{action:'end';employee_code:string;employee_name:string;effective_date:string;keep_store_id:string;notes:string};
export type DualIssue={op:number;field:string;message:string};
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const isUuid=uuid;

/** 驗證「擔任／取消雙店長」輸入。只做欄位格式；員工、門市、重疊、日期先後由資料庫函式驗證。 */
export function validateDualOps(input:unknown):{valid:boolean;ops:DualOp[];errors:DualIssue[]}{
 const errors:DualIssue[]=[];
 if(!Array.isArray(input)||!input.length||input.length>MAX_DUAL_OPS)return {valid:false,ops:[],errors:[{op:0,field:'ops',message:`請提供 1 至 ${MAX_DUAL_OPS} 個動作`}]};
 const ops:DualOp[]=[];
 input.forEach((source,i)=>{
  const n=i+1,raw=source&&typeof source==='object'&&!Array.isArray(source)?source as Record<string,unknown>:{};
  const add=(field:string,message:string)=>errors.push({op:n,field,message});
  const text=(f:string)=>typeof raw[f]==='string'?(raw[f] as string).trim():'';
  for(const f of ['employee_code','employee_name','effective_date','notes','keep_store_id'])if(raw[f]!=null&&typeof raw[f]!=='string')add(f,'欄位格式須為文字');
  const action=raw.action,code=text('employee_code').toUpperCase(),name=text('employee_name'),date=text('effective_date'),notes=text('notes');
  if(action!=='assign'&&action!=='end')add('action','動作須為擔任或取消雙店長');
  if(!/^[A-Z0-9_-]{1,20}$/.test(code))add('employee_code','員編必填，限 20 字內的英數字、底線或連字號');
  if(!name||name.length>100)add('employee_name','姓名必填且不得超過 100 字');
  const dateError=getMovementDateError(date);if(dateError)add('effective_date',dateError);
  if(notes.length>5000)add('notes','備註不得超過 5000 字');
  if(action==='assign'){
   const list=Array.isArray(raw.stores)?raw.stores as unknown[]:[],seen=new Set<string>(),stores:{store_id:string;role:DualRole}[]=[];
   if(!Array.isArray(raw.stores)||list.length<2)add('stores','擔任雙店長至少要選 2 間門市');
   if(list.length>20)add('stores','門市數量過多');
   for(const item of list.slice(0,20)){
    const s=item&&typeof item==='object'&&!Array.isArray(item)?item as Record<string,unknown>:{},id=typeof s.store_id==='string'?s.store_id.trim().toLowerCase():'';
    if(!uuid(id)){add('stores','請選擇有效的門市');continue;}
    if(seen.has(id)){add('stores','同一間門市不能重複選');continue;}
    seen.add(id);
    if(!(DUAL_ROLES as readonly string[]).includes(s.role as string)){add('stores','每間門市都要選店長或代理店長');continue;}
    stores.push({store_id:id,role:s.role as DualRole});
   }
   ops.push({action:'assign',employee_code:code,employee_name:name,effective_date:date,stores,notes});
  }else if(action==='end'){
   const keep=text('keep_store_id').toLowerCase();
   if(!uuid(keep))add('keep_store_id','請選擇留任的門市');
   ops.push({action:'end',employee_code:code,employee_name:name,effective_date:date,keep_store_id:keep,notes});
  }
 });
 // 同一次送出的動作須是同一位員工（同日改組＝取消＋擔任）。
 const codes=new Set(ops.map(o=>o.employee_code));
 if(codes.size>1)errors.push({op:0,field:'employee_code',message:'同一次登記只能處理同一位員工'});
 return {valid:errors.length===0,ops,errors};
}

/** 門市範圍檢查用：列出所有動作用到的門市 id。 */
export function dualOpStoreIds(ops:DualOp[]):string[]{
 return Array.from(new Set(ops.flatMap(o=>o.action==='assign'?o.stores.map(s=>s.store_id):[o.keep_store_id])));
}

export const dualErrors:Record<string,{status:number;message:string}>={
 WORKSPACE_INVALID:{status:400,message:'欄位不正確，請重新確認。'},
 WORKSPACE_FORBIDDEN:{status:403,message:'沒有此功能的操作權限。'},
 WORKSPACE_REQUEST_REUSED:{status:409,message:'提交識別碼與內容不符，請重新整理後再登記。'},
 WORKSPACE_EMPLOYEE:{status:409,message:'找不到唯一的員工主檔，請核對員編。'},
 WORKSPACE_EMPLOYEE_CHANGED:{status:409,message:'員工姓名與主檔不符，請核對後重試。'},
 WORKSPACE_STORE_CHANGED:{status:409,message:'有門市已停用或不存在，請重新選擇。'},
 WORKSPACE_NOT_FOUND:{status:404,message:'找不到這筆雙店長異動，可能已被作廢，請重新整理。'},
 WORKSPACE_NOT_LATEST:{status:409,message:'只能作廢這位員工最新一筆雙店長異動，請先作廢較新的那一筆。'},
 WORKSPACE_DUAL_STORES:{status:409,message:'擔任雙店長至少要 2 間不同的門市。'},
 WORKSPACE_DUAL_OVERLAP:{status:409,message:'這位員工目前已是雙店長，請先登記取消雙店長，再重新擔任。'},
 WORKSPACE_DUAL_NOT_ACTIVE:{status:409,message:'這位員工目前不是雙店長，沒有可取消的紀錄。'},
 WORKSPACE_DUAL_KEEP_INVALID:{status:409,message:'留任門市必須是目前雙店長的其中一間。'},
 WORKSPACE_DUAL_DATE:{status:409,message:'生效日期不正確：不可早於上一段的取消日，取消日也不可早於擔任日。'},
 WORKSPACE_DUAL_MOVEMENT:{status:409,message:'雙店長異動不能直接修改或刪除，請改用「作廢」。'},
};
/** 由資料庫錯誤訊息找出對應的錯誤碼；找不到回 null。 */
export function dualErrorOf(message:string|undefined|null):string|null{
 const m=message||'';
 return Object.keys(dualErrors).find(k=>m===k||m.includes(k))||null;
}
/** 錯誤碼 DETAIL 帶 op=第幾個動作。 */
export function dualOpNumber(details:string|undefined|null):number|null{
 const n=/op=(\d+)/.exec(details||'')?.[1];return n?Number(n):null;
}

// ===== X5：擔任雙店長期間，調店、離職、留停一律擋下 =====
export const DUAL_BLOCKED_MOVEMENTS=['store_transfer','resignation','leave_without_pay'] as const;
export const DUAL_BLOCK_HINT='請先登記取消雙店長';
export const isDualBlockedMovement=(type:string)=>(DUAL_BLOCKED_MOVEMENTS as readonly string[]).includes(type);
export const dualActiveKey=(code:string,date:string)=>`${code.trim().toUpperCase()}|${date}`;
export function dualBlockMessage(typeLabel:string,date?:string){
 return `此員工${date?`在 ${date} `:''}為雙店長，不能登記${typeLabel}，${DUAL_BLOCK_HINT}。`;
}
/** 需要向資料庫查「某日是否在雙店長期間」的 (員編, 日期) 清單（去重）。 */
export function dualCheckTargets(rows:{employee_code:string;effective_date:string;movement_type:string}[]):{code:string;date:string}[]{
 const seen=new Set<string>(),out:{code:string;date:string}[]=[];
 for(const r of rows){
  if(!isDualBlockedMovement(r.movement_type))continue;
  const key=dualActiveKey(r.employee_code,r.effective_date);if(seen.has(key))continue;seen.add(key);
  out.push({code:r.employee_code.trim().toUpperCase(),date:r.effective_date});
 }
 return out;
}
const blockedLabels:Record<string,string>={store_transfer:'調店',resignation:'離職',leave_without_pay:'留職停薪'};
/** 逐列比對：回傳被擋的列（第幾列、訊息）。active 為「進行中雙店長」的 (員編|日期) 集合。 */
export function dualBlockedRows(rows:{employee_code:string;effective_date:string;movement_type:string}[],active:ReadonlySet<string>):{row:number;message:string}[]{
 const out:{row:number;message:string}[]=[];
 rows.forEach((r,i)=>{if(isDualBlockedMovement(r.movement_type)&&active.has(dualActiveKey(r.employee_code,r.effective_date)))out.push({row:i+1,message:dualBlockMessage(blockedLabels[r.movement_type]||r.movement_type,r.effective_date)});});
 return out;
}
