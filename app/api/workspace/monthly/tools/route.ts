import { NextRequest } from 'next/server';
import { checked, checkOrigin, failed, respond, uuid, WorkspaceError } from '@/lib/workspace/server';
import { moduleContext, requireStore, monthValue } from '@/lib/workspace/modules';
import { buildMonthlyMeta, fetchMonthlyRx, monthInitFlags } from '@/lib/workspace/monthly-meta';
import { isMonthInitialized, NOT_INITIALIZED_MESSAGE } from '@/lib/monthly-staff/init-gate';
import { monthlyTools, toolFor, permit, editableMonth, validateAllowance, validateTransportPending, normalizePendingExpected, allowanceRoster } from '@/lib/workspace/monthly-tools';
import { getStoreMonthlySummary, exportMonthlyStatusForBonus } from '@/app/store/actions';
import { POST as pdfData } from '@/app/api/export-single-item-bonus-pdf/route';
import { GET as bonusDetails } from '@/app/api/monthly-status/bonus-details/route';
import { GET as quarterBonuses } from '@/app/api/monthly-status/bonus-quarter-summary/route';
import { monthlyQuarterSummary } from '@/lib/workspace/monthly-quarter';
import { checkEmployeeId, employmentTypeForEmployeeId } from '@/lib/workspace/employee-id-rule';
import { MONTHLY_THRESHOLDS, QUARTERLY_THRESHOLDS } from '@/lib/performance/bonus-calc';
import { GET as performanceData } from '@/app/api/performance-data/route';
import { activityDetailResponse, activityListResponse } from '@/lib/workspace/activity-view';
import { POST as importPerformance } from '@/app/api/import-performance/route';
import { GET as importStatsLogs, POST as importStats } from '@/app/api/import-store-stats/route';
import { canDoMonthlyAction, monthlyActionBlockedMessage, summaryStatusToMonthly } from '@/lib/workspace/monthly-status-rules';
import { checkEventDate, checkReasonStatus, expectedStatusForReason, reasonRequiresEventDate } from '@/lib/monthly-staff/reason-status';
import { MONTHLY_STATUS_OPTIONS, POSITION_OPTIONS, SPECIAL_ROLE_OPTIONS, NEWBIE_LEVEL_OPTIONS, ADMIN_LEVEL_OPTIONS } from '@/types/workflow';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(request: Request) {
  try {
    const ctx = await moduleContext('monthly', { profile: false, prefetchStores: true });
    const p = new URL(request.url).searchParams;
    const month = monthValue(p.get('month')), store = p.get('store') || '', op = p.get('op') || 'meta';
    // 匯入紀錄是跨門市的整月資料，權限與匯入門市統計相同。
    if (op === 'importLogs') {
      permit(ctx, 'monthly.import.store_stats'); permit(ctx, 'monthly.status.view_all');
      const url = new URL(request.url); url.searchParams.set('yearMonth', month);
      return importStatsLogs(new NextRequest(url));
    }
    const storeRow = await requireStore(ctx, 'monthly', store);
    if (op === 'meta') {
      // 統計與處方箋連動並行讀取；處方箋讀取失敗只標 meta.rx.failed。
      const [summary, rx, initFlags] = await Promise.all([
        getStoreMonthlySummary(month, store, { user: ctx.user, supabase: ctx.auth }),
        fetchMonthlyRx(ctx, { storeId: store, storeCode: storeRow.store_code, month }),
        monthInitFlags(ctx, store, month),
      ]);
      if (!summary.success) throw new WorkspaceError(503, '門市統計讀取失敗');
      return respond(await buildMonthlyMeta(ctx, summary.data, rx, initFlags));
    }
    if (op === 'employees') {
      if (!ctx.has('monthly.status.add_employee', 'monthly.status.edit', ...Object.values(monthlyTools).map(t=>t.permission))) throw new WorkspaceError(403, '沒有選擇人員權限');
      const storeOnly = p.get('scope') === 'store', includeHq = p.get('scope') === 'all';
      if (includeHq) permit(ctx, monthlyTools.support.permission);
      const q = (p.get('q') || '').trim().slice(0,60).replace(/[%_,().]/g, '');
      if (!q) return respond({ records: [] });
      // Only a temporary, minimal picker; never expose the personnel master record.
      // scope=store（交通費暫存挑人）：只列本店人員（依主檔門市）；手動新增列不含在內。
      // scope=all（單品獎金、育才、春節、誤餐費挑人）：含總部人員（例如督導），只限有獎金編輯權限的人。
      // 不帶 scope（手動新增員工）：排除總部人員，避免誤加進門市名單。
      let recordsQuery = ctx.admin.from('store_employees').select('employee_code,employee_name,position,is_pharmacist').or(`employee_code.ilike.%${q}%,employee_name.ilike.%${q}%`);
      if (!includeHq) recordsQuery = recordsQuery.neq('staff_type','hq');
      if (storeOnly) recordsQuery = recordsQuery.eq('store_id', store);
      const records = checked(await recordsQuery.order('employee_code').limit(30));
      if (storeOnly) return respond({ records: records || [] });
      const manual = checked(await ctx.admin.from('monthly_staff_status').select('employee_code,employee_name,position,is_pharmacist').eq('is_manually_added',true).or(`employee_code.ilike.%${q}%,employee_name.ilike.%${q}%`).limit(30)) || [];
      // 總部人員（staff_type='hq'）不進月結手動加人：手動列若員編屬於總部主檔、且沒有門市主檔列，一併排除（scope=all 不排除）。
      const manualCodes = includeHq ? [] : (manual as any[]).map(r => r.employee_code).filter(Boolean);
      const hqCodes = new Set<string>(manualCodes.length ? (checked(await ctx.admin.from('store_employees').select('employee_code').eq('staff_type','hq').in('employee_code',manualCodes)) || []).map((r:any)=>r.employee_code) : []);
      const storeCodes = new Set<string>((records || []).map((r:any)=>r.employee_code));
      const byCode = new Map(); for (const r of [...(records || []),...(manual as any[]).filter(r => !hqCodes.has(r.employee_code) || storeCodes.has(r.employee_code))]) if(r.employee_code && !byCode.has(r.employee_code)) byCode.set(r.employee_code,r);
      return respond({ records: Array.from(byCode.values()).slice(0,30) });
    }
    if (op === 'allowance') {
      const kind = p.get('kind') || '', tool = toolFor(kind); permit(ctx, tool.permission);
      const records = checked(await ctx.admin.from(tool.table).select('*').eq('store_id',store).eq('year_month',month).order('id')) || [];
      if (kind === 'transport') {
        // 名單未初始化時交通費存在暫存表；名冊已建但暫存仍未併入的是「未對應」。rosterExists＝本店本月有沒有名冊列。
        const pending = checked(await ctx.admin.from('monthly_transport_pending').select('employee_code,employee_name,monthly_transport_expense,transport_expense_notes').eq('store_id',store).eq('year_month',month).is('merged_at',null).order('employee_code')) || [];
        return respond({ records, expected: records, rosterExists: records.length > 0, pending, ...(records.length ? {} : await allowanceRoster(ctx, store, month, kind)) });
      }
      return respond({ records, expected: records, ...(await allowanceRoster(ctx, store, month, kind)) });
    }
    const url = new URL(request.url);
    url.searchParams.set('year_month', month); url.searchParams.set('store_id', store);
    if (op === 'bonuses') { permit(ctx, 'monthly.status.bonus_detail.view'); return bonusDetails(new NextRequest(url)); }
    if (op === 'quarterBonuses') { permit(ctx,'monthly.status.bonus_detail.view'); return quarterBonuses(new NextRequest(url)); }
    if (op === 'quarterPerformance') {
      permit(ctx,'monthly.status.view_performance');
      url.searchParams.set('year',month.slice(0,4)); url.searchParams.delete('month');
      const response=await performanceData(new NextRequest(url));
      if (!response.ok) return response;
      const data=await response.json();
      if (!data.success) throw new WorkspaceError(503,data.error || '讀取季度業績失敗');
      const saved=checked(await ctx.auth.from('store_performance_thresholds').select('period_type,threshold_level,base_amount').eq('store_id',store)) || [];
      const thresholds=(type:string,defaults:typeof MONTHLY_THRESHOLDS)=>defaults.map((d,i)=>{
        const row=saved.find(r=>r.period_type===type && r.threshold_level===i+1);
        return {...d,baseAmount:row?Number(row.base_amount):d.baseAmount};
      });
      return respond(monthlyQuarterSummary(month,data.records || [],thresholds('monthly',MONTHLY_THRESHOLDS),thresholds('quarterly',QUARTERLY_THRESHOLDS)));
    }
    if (op === 'performance') {
      permit(ctx, 'monthly.status.view_performance');
      url.searchParams.set('year', month.slice(0,4)); url.searchParams.set('month', String(Number(month.slice(5))));
      return performanceData(new NextRequest(url));
    }
    if (op === 'activity') return await activityListResponse(ctx);
    if (op === 'excel') {
      permit(ctx, 'monthly.export.download');
      const result = await exportMonthlyStatusForBonus(month,store,true);
      if (!result.success) throw new WorkspaceError(400,result.error || '匯出失敗');
      return respond(result);
    }
    if (op === 'activityDetail') return await activityDetailResponse(ctx, url, p.get('id') || '');
    throw new WorkspaceError(400, '不支援的操作');
  } catch (e) { return failed(e); }
}
// M1-x1：新增人員的狀態判斷走規則表（任一列或門市摘要不允許 add 即 409），不再只靠資料庫函式拋 locked。
async function guardManualAdd(ctx: any, store: string, month: string) {
  const summary = checked(await ctx.admin.from('monthly_store_summary').select('store_status').eq('store_id', store).eq('year_month', month).maybeSingle());
  const rows = (checked(await ctx.admin.from('monthly_staff_status').select('status').eq('store_id', store).eq('year_month', month)) || []) as { status: string }[];
  const states: unknown[] = rows.map((r) => r.status);
  const summaryState = summaryStatusToMonthly((summary as any)?.store_status);
  if (summaryState) states.push(summaryState);
  const blocked = states.find((st) => !canDoMonthlyAction(st, 'add'));
  if (blocked !== undefined) throw new WorkspaceError(409, monthlyActionBlockedMessage(blocked, 'add'));
}
// 補丁 188：名單未初始化不可手動新增、填門市月摘要（統計、支援時數）；獎金津貼與交通費暫存照常。欄位檢查之後、寫入之前呼叫。
async function requireInitialized(ctx: any, store: string, month: string) {
  if (!(await isMonthInitialized(ctx.admin, store, month))) throw new WorkspaceError(409, NOT_INITIALIZED_MESSAGE);
}
export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const ctx = await moduleContext('monthly', { profile: false });
    if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      const form = await request.formData(), kind = String(form.get('kind')), month = monthValue(form.get('month'));
      if (!['performance','stats'].includes(kind)) throw new WorkspaceError(400,'匯入類型錯誤');
      permit(ctx, kind === 'performance' ? 'monthly.import.performance' : 'monthly.import.store_stats');
      permit(ctx, 'monthly.status.view_all');
      // These original importers are monthly/global, never pretend they are single-store imports.
      const files = kind === 'performance' ? ['file1','file2'] : ['file'];
      for (const key of files) {
        const file = form.get(key);
        if (!file && key === 'file2') continue;
        if (!(file instanceof File) || !/\.xlsx?$/i.test(file.name) || !file.size || file.size > 20*1024*1024) throw new WorkspaceError(400,'請選擇 20MB 以內的 Excel 檔案');
      }
      form.set('year_month', month); form.set('yearMonth', month);
      const forwarded = new NextRequest(request.url, { method: 'POST', body: form });
      return kind === 'performance' ? importPerformance(forwarded) : importStats(forwarded);
    }
    const b = await request.json(), month = monthValue(b.month), store = b.store;
    await requireStore(ctx, 'monthly', store);
    if (b.op === 'pdf') {
      permit(ctx, 'monthly.export.download');
      return pdfData(new NextRequest(request.url, { method:'POST', body:JSON.stringify({year_month:month, store_id:store}), headers:{'Content-Type':'application/json'} }));
    }
    if (b.op === 'manual') await guardManualAdd(ctx, store, month);
    else await editableMonth(ctx, store, month);
    if (b.op === 'allowance') {
      const tool = toolFor(b.kind); permit(ctx, tool.permission);
      const records = validateAllowance(b.kind, b.records, month);
      if (!Array.isArray(b.expected)) throw new WorkspaceError(400,'缺少原始版本，請重新載入');
      const result = await ctx.admin.rpc('workspace_save_monthly_allowance', {p_actor:ctx.user.id, p_store:store, p_month:month, p_kind:b.kind, p_rows:records, p_expected:b.expected});
      if (result.error) throw new WorkspaceError(result.error.message.includes('changed') || result.error.message.includes('locked') ? 409 : 400, result.error.message.includes('changed') ? '資料已由其他頁面更新。草稿已保留，請關閉後重新載入核對。' : result.error.message.includes('locked') ? '此月份已送審或確認，無法修改' : '儲存失敗，資料未變更，請確認員工及金額');
      return respond({ success:true, count:records.length });
    }
    if (b.op === 'transportPending') {
      permit(ctx, monthlyTools.transport.permission);
      const records = validateTransportPending(b.records);
      if (!Array.isArray(b.expected)) throw new WorkspaceError(400,'缺少原始版本，請重新載入');
      // 員編必須存在於人員主檔且屬於本店；姓名一律取主檔，不信任前端。
      const codes = records.map(r => r.employee_code);
      const master = codes.length ? (checked(await ctx.admin.from('store_employees').select('employee_code,employee_name').eq('store_id',store).neq('staff_type','hq').in('employee_code',codes)) || []) as { employee_code: string; employee_name: string }[] : [];
      const names = new Map(master.map(m => [String(m.employee_code).toUpperCase(), m.employee_name || '']));
      for (const r of records) {
        if (!names.has(r.employee_code)) throw new WorkspaceError(400, `${r.employee_code} 不在本店人員名單，無法登記交通費`);
        r.employee_name = names.get(r.employee_code) || '';
      }
      const result = await ctx.admin.rpc('workspace_save_monthly_transport_pending', {p_actor:ctx.user.id, p_store:store, p_month:month, p_rows:records, p_expected:normalizePendingExpected(b.expected)});
      if (result.error) {
        const m = result.error.message;
        if (m.includes('on roster')) throw new WorkspaceError(409, '此員工已在本月名冊，請重新開啟視窗，改在名冊上登記交通費');
        throw new WorkspaceError(m.includes('changed') || m.includes('locked') ? 409 : 400, m.includes('changed') ? '資料已由其他頁面更新。草稿已保留，請關閉後重新載入再核對。' : m.includes('locked') ? '此月份已確認，請先取消確認再修改' : '儲存失敗，請確認內容後再試');
      }
      return respond({ success:true, count:records.length });
    }
    if (b.op === 'stats' || b.op === 'supportHours') {
      permit(ctx, b.op === 'stats' ? 'monthly.status.edit' : 'monthly.allowance.edit_support_hours');
      if (b.op === 'stats') permit(ctx, 'monthly.status.view_stats');
      const keys = b.op === 'stats' ? ['total_staff_count','admin_staff_count','newbie_count','business_days','total_gross_profit','total_customer_count','prescription_addon_only_count'] : ['support_to_other_stores_hours','support_from_other_stores_hours'];
      // 一般箋、慢箋張數改由業績管理處方箋提供：舊分頁或舊程式多送的兩欄直接忽略（不報錯、不寫入）；迴圈只讀 keys 內的鍵。
      const updates: Record<string, number> = {};
      for (const key of keys) {
        const n = b.updates?.[key];
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > (key === 'business_days' ? new Date(Number(month.slice(0,4)), Number(month.slice(5)),0).getDate() : 100000000)) throw new WorkspaceError(400,'統計數字不正確');
        updates[key] = n;
      }
      await requireInitialized(ctx, store, month);
      const result = await ctx.admin.rpc('workspace_save_monthly_summary', {p_store:store,p_month:month,p_updates:updates,p_version:b.version || null});
      if (result.error) throw new WorkspaceError(409,'統計已變更或月份已送審。草稿保留，請重新載入核對。');
      return respond({success:true});
    }
    if (b.op === 'manual') {
      permit(ctx,'monthly.status.add_employee');
      const d = b.employee || {};
      if (typeof d.employee_name !== 'string' || !d.employee_name.trim() || d.employee_name.length > 100 || ![...POSITION_OPTIONS,...SPECIAL_ROLE_OPTIONS].includes(d.position) || !MONTHLY_STATUS_OPTIONS.some(o=>o.value===d.monthly_status)) throw new WorkspaceError(400,'請填完整姓名、職位與本月狀態');
      if (d.newbie_level && ![...NEWBIE_LEVEL_OPTIONS,...ADMIN_LEVEL_OPTIONS].some(o=>o.value===d.newbie_level)) throw new WorkspaceError(400,'人員階段不正確');
      for (const [key,max] of [['work_days',31],['work_hours',744]] as const) if (typeof d[key] !== 'number' || !Number.isFinite(d[key]) || d[key]<0 || d[key]>max) throw new WorkspaceError(400,'工作天數／時數不正確');
      if (!uuid(b.requestId)) throw new WorkspaceError(400,'缺少新增識別，請重新開啟視窗');
      // E.1／H.2：手動新增的員編必填且符合員編規則（FKI 一律拒絕，不再有「留空加實習生」入口）；H.8：僱用類型一律依員編（FKPT 兼職、其餘正職），不再讓人選。
      const employeeId = checkEmployeeId(d.employee_code); if (!employeeId.ok) throw new WorkspaceError(400,employeeId.message);
      if(d.position==='行政' && !ADMIN_LEVEL_OPTIONS.some(o=>o.value===d.newbie_level)) throw new WorkspaceError(400,'行政人員須選擇行政階段');
      // R6／X8：非整月原因（選填）。選了原因就必填異動日期，且狀態要符合規則（規格第 1 節）；說明開頭的 MM/DD 由資料庫函式自動補。
      const reason = typeof d.partial_month_reason === 'string' ? d.partial_month_reason.trim() : '';
      const employmentType = employmentTypeForEmployeeId(employeeId.code);
      if (reason) {
        if (!expectedStatusForReason(reason)) throw new WorkspaceError(400,'非整月原因不正確');
        const eventRow = { year_month: month, employment_type: employmentType, monthly_status: d.monthly_status, partial_month_reason: reason, partial_month_event_date: typeof d.partial_month_event_date === 'string' ? d.partial_month_event_date : null, work_days: d.work_days, total_days_in_month: new Date(Number(month.slice(0,4)), Number(month.slice(5,7)), 0).getDate() };
        const dateCheck = checkEventDate(eventRow); if (!dateCheck.ok) throw new WorkspaceError(400,dateCheck.message);
        const reasonCheck = checkReasonStatus(eventRow); if (!reasonCheck.ok) throw new WorkspaceError(400,reasonCheck.message);
        if (typeof d.partial_month_notes === 'string' && d.partial_month_notes.length > 1000) throw new WorkspaceError(400,'說明最多 1000 字');
      }
      const reasonFields = reason ? { partial_month_reason: reason, partial_month_event_date: reasonRequiresEventDate(reason) ? d.partial_month_event_date : '', partial_month_notes: typeof d.partial_month_notes === 'string' ? d.partial_month_notes.trim() : '' } : {};
      await requireInitialized(ctx, store, month);
      const result = await ctx.admin.rpc('workspace_add_monthly_employee',{p_store:store,p_month:month,p_id:b.requestId,p_employee:{employee_name:d.employee_name.trim(),employee_code:employeeId.code,position:d.position,employment_type:employmentType,monthly_status:d.monthly_status,is_pharmacist:!!d.is_pharmacist,work_days:d.work_days,work_hours:d.work_hours,newbie_level:d.newbie_level || undefined,notes:String(d.notes||'').slice(0,2000),...reasonFields}});
      if (result.error) throw new WorkspaceError(/invalid reason|event date|invalid event date/.test(result.error.message)?400:409,result.error.message.includes('duplicated')?'此員工已在本月名冊，請編輯原有人員資料':/invalid reason|event date|invalid event date/.test(result.error.message)?'非整月原因或異動日期不正確':'新增未完成，請重新查詢月份狀態後再試');
      return respond({success:true,data:result.data});
    }
    throw new WorkspaceError(400,'不支援的操作');
  } catch(e) { return failed(e); }
}
