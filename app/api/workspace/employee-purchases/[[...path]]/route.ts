import { NextRequest } from 'next/server';
import * as listing from '@/app/api/employee-purchases/route';
import * as details from '@/app/api/employee-purchases/employee-details/route';
import * as importing from '@/app/api/employee-purchases/import/route';
import { context,checkOrigin,requireCapability,failed,WorkspaceError } from '@/lib/workspace/server';
import { canViewLeavers,leaverDetail,listLeavers } from '@/lib/workspace/purchase-leavers-query';
export const dynamic='force-dynamic';
type C={params:{path?:string[]}};
export async function GET(r:NextRequest,c:C){try{
 const ctx=await context();requireCapability(ctx,['employee_purchase.view','employee_purchase.import']);
 const path=(c.params.path||[]).join('/');
 // 離職前員購：另需獨立權限（lib/workspace/purchase-leavers-query.ts 內檢查）。
 if(path==='leavers')return Response.json(await listLeavers(ctx,r.nextUrl.searchParams));
 if(path==='leavers/detail')return Response.json(await leaverDetail(ctx,r.nextUrl.searchParams));
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.nextUrl.searchParams.get('year_month')||''))throw new WorkspaceError(400,'月份格式錯誤');
 if(path==='employee-details')return details.GET(r);
 if(path)throw new WorkspaceError(404,'找不到此操作');
 const response=await listing.GET(r);if(!response.ok)return response;
 return Response.json({...await response.json(),capabilities:{import:ctx.has('employee_purchase.import'),leavers:canViewLeavers(ctx)}});
}catch(e){return failed(e)}}
export async function POST(r:NextRequest,c:C){try{
 const ctx=await context();checkOrigin(r);requireCapability(ctx,['employee_purchase.import']);
 if((c.params.path||[]).join('/')!=='import')throw new WorkspaceError(404,'找不到此操作');
 return importing.POST(r);
}catch(e){return failed(e)}}
