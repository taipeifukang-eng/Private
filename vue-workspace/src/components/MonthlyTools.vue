<script setup lang="ts">
import { computed, nextTick, ref, watch, onBeforeUnmount } from 'vue';
import { api, ApiError } from '../api';
import { SAME_AS_PREVIOUS_CODE, checkImportMonth, monthLabel } from '../../../lib/monthly-stats/import-guard';
import { useWorkspace, type WorkTab } from '../stores';
import Modal from './Modal.vue';
import MonthlyQuarter from './MonthlyQuarter.vue';
import { checkEmployeeId, employmentTypeForEmployeeId, isValidEmployeeId, EMPLOYMENT_TYPE_BY_CODE_LABEL } from '../../../lib/workspace/employee-id-rule';
import { addMealRow, assignMealPerson, groupMeal, hasContent, isSkipped, mealCards, mealError, nameRowInError, newMealPerson, removeMealRow, springCategory, toSave, withPrefill } from '../allowance-prefill';
import ActivityPlan from './ActivityPlan.vue';
import { checkEventDate, checkReasonStatus, expectedStatusForReason, notesPlaceholderForReason, reasonRequiresEventDate, suggestReasonForStatus, withEventDatePrefix } from '../../../lib/monthly-staff/reason-status';
const quarterMode=ref<'quarterBonuses'|'quarterPerformance'|''>('');
const quarterNumber=computed(()=>Math.ceil(Number(props.tab.month.slice(5))/3));
const props = defineProps<{ tab: WorkTab; monthState: string; rows: any[]; options: any; revision: number; meta?: any; loadingRoster?: boolean; disabled: boolean; globalTarget?:HTMLElement; storeTarget?:HTMLElement }>();
const emit = defineEmits<{ refresh: [] }>();
const work = useWorkspace(), meta = ref<any>({capabilities:{},stats:{}}), loading = ref(false), error = ref(''), message = ref('');
const mode = ref(''), entries = ref<any[]>([]), form = ref<any>({}), expected = ref<any[]>([]), readRows = ref<any[]>([]), dialogLoading = ref(false), dialogError = ref(''), discard = ref(false), query = ref(''), candidates = ref<any[]>([]), selectedIndex = ref(-1);
const activityDetail = ref<any>(null), activityYear = ref('');
const visibleActivities = computed(()=>readRows.value.filter(r=>!activityYear.value || (r.start_date <= activityYear.value+'-12-31' && r.end_date >= activityYear.value+'-01-01')));
const ready = ref(false);
// 處方箋連動（一般箋、慢箋、健保總點值）：唯讀，來自 meta.rx；切換門市或月份先清空，避免閃現上一家的數字；切回分頁時自動重讀。
const rx = ref<any>(null), rxLoading = ref(false);
let rxSequence = 0;
const RX_CELLS:[string,string][] = [['regular','一般箋張數'],['chronic','慢箋張數'],['totalPoint','健保總點值']];
const rxFailed = computed(()=>!!rx.value?.failed);
const rxText = (key:string)=>rx.value?.[key]?.text ?? '暫無資料';
const rxLegacy = (key:string)=>!!rx.value?.[key]?.legacy;
const file1 = ref<File>(), file2 = ref<File>(), importResult = ref<any>(null);
// 門市統計匯入防呆：選檔後先核對檔名月份；與上月大量相同時需確認；視窗下方列最近 5 次匯入紀錄。
const importCheck = computed(()=>mode.value==='importStats'&&file1.value?checkImportMonth(file1.value.name,context.month,new Date()):null);
const sameConfirm = ref<any>(null), importLogs = ref<any[]>([]), logsLoading = ref(false), logsError = ref('');
const LOG_STATUS:Record<string,string> = {in_progress:'進行中或未完成',completed:'已匯入',failed:'失敗'};
const logTime = (v:string)=>new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
let logSequence = 0;
async function loadImportLogs() {
 const sequence=++logSequence; logsLoading.value=true; logsError.value='';
 try { const r=await read('importLogs'); if(sequence===logSequence) importLogs.value=r.logs || []; }
 catch(e){ if(sequence===logSequence) logsError.value=(e as Error).message; }
 finally { if(sequence===logSequence) logsLoading.value=false; }
}
function pickImportFile(event:Event) { file1.value=(event.target as HTMLInputElement).files?.[0]; sameConfirm.value=null; importResult.value=null; dialogError.value=''; }
let requestId = '', baseline = '', context = {store:'',month:''}, searchSequence = 0, openSequence = 0;
const titles:Record<string,string> = { support:'上個月單品獎金',transport:'交通費用',talent:'育才獎金',spring:'春節出勤獎金',meal:'誤餐費登記',preview:'本月獎金／津貼填寫預覽',stats:'門市每月統計資料',supportHours:'本月門市支援時數',manual:'手動新增員工',activity:'活動檢視',bonuses:'每月人員各式獎金明細',performance:'該月業績狀況',importPerformance:'匯入業績資料',importStats:'匯入門市統計' };
const fields:Record<string,[string,string,string][]> = {
 support:[['bonus_amount','單品獎金','number']], transport:[['monthly_transport_expense','交通費','number'],['transport_expense_notes','原因','text']],
 talent:[['cultivation_bonus','育才獎金','number'],['cultivation_target','育才對象','text']], spring:[['attendance_date','出勤日期','date'],['category','對象分類','category'],['bonus_amount','出勤獎金','number']],
 meal:[['record_date','日期（MM/DD）','text'],['work_hours','上班區間（HH:MM-HH:MM）','text'],['meal_period','誤餐時段','period'],['employee_type','身分','employeeType']],
};
const statsFields:[string,string][] = [['total_staff_count','門市人數'],['admin_staff_count','行政人數'],['newbie_count','新人人數'],['business_days','營業天數'],['total_gross_profit','毛利'],['total_customer_count','總來客數'],['prescription_addon_only_count','單純處方加購']];
const supportFields:[string,string][] = [['support_to_other_stores_hours','支援分店時數'],['support_from_other_stores_hours','分店支援時數']];
const bonusFields:[string,string][] = [['employee_code','員編'],['employee_name','姓名'],['group_bonus','團體獎金'],['single_item_bonus','單品獎金'],['hr_subsidy_bonus','人資補貼'],['brand_bonus','品牌獎金'],['talent_bonus','育才獎金'],['transport_fee','交通費'],['meal_allowance','誤餐費'],['spring_festival_bonus','春節出勤獎金'],['inventory_bonus','盤點獎金'],['rx_incentive_bonus','處方獎金'],['inventory_diff_penalty','盤差承擔'],['quarterly_makeup_bonus','季回補'],['pharmacist_guarantee','藥師保證金'],['owner_rx_makeup','負責人處方回補'],['sales_competition_bonus','銷售競賽'],['owner_signing_bonus','負責人簽約金'],['long_term_care_bonus','長照獎金'],['manager_supervisor_quarterly_bonus','經理／督導季獎金'],['opening_abnormal_responsibility_amount','開店異常責任金額'],['bonus_difference_adjustment','獎金差額調整'],['other_bonus','其他獎金'],['source_store_name','來源門市'],['total','合計']];
const performanceFields:[string,string][] = [['business_days','營業天數'],['monthly_gross_profit_target','毛利目標'],['monthly_gross_profit_actual','實際毛利'],['activity_day_gross_profit','活動當日毛利'],['monthly_revenue_target','營收目標'],['monthly_revenue_actual','實際營收'],['monthly_customer_count_target','來客目標'],['monthly_customer_count_actual','實際來客'],['last_month_rx_target','慢箋目標'],['last_month_rx_actual','慢箋實際']];
const caps = computed(()=>meta.value.capabilities || {});
// 補丁 188：未初始化時停用手動新增、月摘要與匯入（匯入是整個月跨門市，整月都沒初始化才停用）。
const uninitialized = computed(()=>meta.value.initialized===false), monthUninitialized = computed(()=>meta.value.monthInitialized===false);
const uninitializedTitle = (off:boolean)=>off?'本月名單尚未初始化，請等總部於次月 1 號建立':undefined;
// 2026-12-01 照舊版：已送審到確認前仍可補登與編輯統計、支援時數；只有已確認才鎖。
const locked = computed(()=>props.monthState==='confirmed');
const submittedHint = computed(()=>props.monthState==='submitted');
const writable = computed(()=>!!fields[mode.value] || ['stats','supportHours','manual'].includes(mode.value));
const snapshot = ()=>JSON.stringify({entries:entries.value,form:form.value});
watch([entries,form],()=>{ if(writable.value && ready.value && !dialogLoading.value) props.tab.dirty = snapshot() !== baseline; },{deep:true,flush:'sync'});
const fmt = (n:any)=>n === null || n === undefined ? '—' : Number(n).toLocaleString('zh-TW',{maximumFractionDigits:1});
const derived = computed(()=>{
 const s=meta.value.stats, customers=Number(s.total_customer_count)-Number(s.prescription_addon_only_count);
 return [['人力點值',s.total_staff_count == null ? null : Number(s.total_staff_count)+Number(s.admin_staff_count)*.5+Number(s.newbie_count)*.3],['日毛利',s.business_days>0 ? Math.round(s.total_gross_profit/s.business_days):null],['客毛利',customers>0?Math.round(s.total_gross_profit/customers):null],['日來客數',s.business_days>0?Math.round(customers/s.business_days*10)/10:null]];
});
async function load() {
 if (!props.tab.store || props.disabled) return;
 loading.value=true; error.value='';
 try { meta.value=await api(`monthly/tools?${new URLSearchParams({store:props.tab.store,month:props.tab.month})}`); rx.value=meta.value.rx ?? null; rxLoading.value=false; }
 catch(e){ error.value=(e as Error).message; meta.value={capabilities:{},stats:{}}; rx.value=null; rxLoading.value=false; }
 finally {loading.value=false;}
}
// 項目 A：名冊回應已附上 meta（統計、capabilities、version），開頁時直接使用，不再另打 op=meta；
// 沒有附 meta（舊回應或非有效門市）時維持原本的 load()。存檔後 emit('refresh') 會重新讀名冊，meta 隨之更新。
watch(()=>props.revision,()=>{ if(props.meta && !props.disabled){ meta.value=props.meta; rx.value=props.meta.rx ?? null; rxLoading.value=false; ++rxSequence; error.value=''; loading.value=false; } else void load(); },{immediate:true});
// 切換門市或月份（名冊開始重新載入）：先清空 rx 並顯示讀取中，避免閃現上一家的數字；載入完成（revision 變動）再帶入新值。
watch(()=>props.loadingRoster,(v)=>{ if(v){ ++rxSequence; rx.value=null; rxLoading.value=!!caps.value.viewStats; } else if(rxLoading.value && !props.meta) rxLoading.value=false; },{immediate:true});
// 切回此分頁（例如在業績管理處方箋分頁改完資料）：只重讀處方箋連動，不動名冊與編輯中的內容。
async function refreshRx() {
 if(!props.tab.store||props.disabled||props.loadingRoster||!caps.value.viewStats||mode.value)return;
 const sequence=++rxSequence, ctx={store:props.tab.store,month:props.tab.month}; rxLoading.value=true;
 try { const r=await api(`monthly/tools?${new URLSearchParams(ctx)}`); if(sequence===rxSequence&&ctx.store===props.tab.store&&ctx.month===props.tab.month) rx.value=r.rx ?? null; }
 catch { if(sequence===rxSequence) rx.value={failed:true}; }
 finally { if(sequence===rxSequence) rxLoading.value=false; }
}
watch(()=>work.active,(id,old)=>{ if(id===props.tab.id && old!==id) void refreshRx(); });
async function read(op:string, extra:Record<string,string>={}) { return api(`monthly/tools?${new URLSearchParams({...context,op,...extra})}`); }
async function open(kind:string) {
 const sequence=++openSequence; requestId=crypto.randomUUID();
 context={store:props.tab.store,month:props.tab.month};
 mode.value=kind; activityDetail.value=null; activityYear.value=context.month.slice(0,4); ready.value=false; dialogError.value=''; dialogLoading.value=true; query.value=''; candidates.value=[]; selectedIndex.value=-1; importResult.value=null; file1.value=undefined; file2.value=undefined; sameConfirm.value=null; importLogs.value=[]; logsError.value='';
  if(kind==='importStats') void loadImportLogs();
 entries.value=[]; form.value={}; readRows.value=[];
 try {
  if(kind==='preview') {
   // 填寫預覽：把五種獎金／津貼的已儲存內容併成一張人員別表格；只讀各項既有的 allowance 資料，不依賴名冊是否已初始化（交通費除外）。
   const kinds=Object.keys(fields).filter(k=>caps.value[k]);
   const results=await Promise.all(kinds.map(k=>read('allowance',{kind:k}))); if(sequence!==openSequence)return;
   previewData.value=Object.fromEntries(kinds.map((k,i)=>[k,results[i].records || []]));
   // 暫存的交通費（名冊未建或找不到對應名冊的人）一併列入預覽；名冊已建且有暫存＝未對應。
   const ti=kinds.indexOf('transport'); previewPendingTransport.value=ti>=0?(results[ti].pending||[]).map((x:any)=>({...x,unmapped:results[ti].rosterExists!==false})):[];
  } else if(fields[kind]) {
   const r=await read('allowance',{kind}); if(sequence!==openSequence)return; expected.value=r.expected; entries.value=r.records.map((x:any)=>({...x}));
   // 2026-12-01 照舊版交通費視窗：只列有填金額的人，用「新增一列」從本月名冊挑人；存檔時把整份名冊送回（移除的人歸零）。
   // 2026-12-17 名單還沒建（本店本月沒有名冊列）：交通費改存「暫存」，依員編新增，名冊初始化時自動帶入；名冊已建但暫存裡有找不到對應名冊的人，列在下方提醒。
   if(kind==='transport'){ pendingMode.value=r.rosterExists===false; unmapped.value=(r.pending||[]).map((x:any)=>({...x}));
    if(pendingMode.value){ expected.value=(r.pending||[]).map((x:any)=>({...x})); entries.value=(r.pending||[]).map((x:any)=>({...x,monthly_transport_expense:Number(x.monthly_transport_expense)||0,transport_expense_notes:x.transport_expense_notes||''})); unmapped.value=[]; transportRoster.value=[]; }
    else { unmappedExpected.value=unmapped.value.map(x=>({...x})); }
   }
   if(kind==='transport'&&!pendingMode.value){ transportRoster.value=entries.value.map(r=>({...r})); entries.value=entries.value.filter(r=>Number(r.monthly_transport_expense)>0).map(r=>({...r,monthly_transport_expense:Number(r.monthly_transport_expense)||0,transport_expense_notes:r.transport_expense_notes || ''})); }
   // 2026-12-23 自動列出名單（本月名冊未初始化時用上個月的）；沒填的列不會存。名冊已建的交通費列出本月名冊。
   const roster=kind==='transport'&&!pendingMode.value?transportRoster.value:r.roster||[];
   prefillMonth.value=roster.length?(r.rosterMonth||context.month):''; entries.value=withPrefill(kind,entries.value,roster);
   if(kind==='meal') entries.value=groupMeal(entries.value);
  } else if(kind==='stats'||kind==='supportHours') {
   const r=await read('meta'); if(sequence!==openSequence)return; meta.value=r;
   for(const [key] of kind==='stats'?statsFields:supportFields) form.value[key]=r.stats[key] ?? 0;
  } else if(kind==='manual') form.value={employee_code:'',employee_name:'',position:'專員',employment_type:'full_time',monthly_status:'full_month',work_days:new Date(Number(context.month.slice(0,4)),Number(context.month.slice(5)),0).getDate(),work_hours:0,is_pharmacist:false,newbie_level:'',notes:'',partial_month_reason:'',partial_month_event_date:''};
  else if(['activity','bonuses','performance'].includes(kind)) { const r=await read(kind); if(sequence!==openSequence)return; readRows.value=kind==='bonuses' ? (r.data || []).flatMap((person:any)=>(person.entries || []).map((entry:any)=>({...entry,employee_code:person.employee_code,employee_name:person.employee_name}))) : r.data || r.records || []; }
  ready.value=true;
 } catch(e){dialogError.value=(e as Error).message;}
 finally { if(sequence===openSequence){baseline=snapshot(); props.tab.dirty=false; dialogLoading.value=false;} }
}
function close(force=false) { if(props.tab.busy)return; if(props.tab.dirty&&!force){discard.value=true;return;} ++openSequence; ++searchSequence; mode.value='';discard.value=false;props.tab.dirty=false; }
// 填寫預覽：員編 → 各項金額。誤餐費金額照匯出規則（藥師 200、非藥師 100）。
const previewData = ref<Record<string,any[]>>({}), previewPendingTransport = ref<any[]>([]);
const previewAvailable = computed(()=>Object.keys(fields).some(k=>caps.value[k]));
const previewRows = computed(()=>{
 const by=new Map<string,any>(); const row=(code:string,name:string)=>{ if(!by.has(code)) by.set(code,{employee_code:code,employee_name:name,support:0,talent:0,talentTarget:'',spring:0,mealCount:0,meal:0,transport:0,transportNote:''}); const r=by.get(code); if(!r.employee_name&&name) r.employee_name=name; return r; };
 for(const x of previewData.value.support||[]) row(x.employee_code,x.employee_name).support+=Number(x.bonus_amount)||0;
 for(const x of previewData.value.talent||[]){ const r=row(x.employee_code,x.employee_name); r.talent+=Number(x.cultivation_bonus)||0; if(x.cultivation_target) r.talentTarget=r.talentTarget?r.talentTarget+'、'+x.cultivation_target:x.cultivation_target; }
 for(const x of previewData.value.spring||[]) row(x.employee_code,x.employee_name).spring+=Number(x.bonus_amount)||0;
 for(const x of previewData.value.meal||[]){ const r=row(x.employee_code,x.employee_name); r.mealCount+=1; r.meal+=x.employee_type==='藥師'?200:100; }
 for(const x of previewData.value.transport||[]){ if(Number(x.monthly_transport_expense)>0){ const r=row(x.employee_code,x.employee_name); r.transport+=Number(x.monthly_transport_expense)||0; r.transportNote=x.transport_expense_notes||''; } }
 for(const x of previewPendingTransport.value){ if(Number(x.monthly_transport_expense)>0){ const r=row(x.employee_code,x.employee_name); r.transport+=Number(x.monthly_transport_expense)||0; r.transportNote=x.transport_expense_notes||''; r.transportPending=x.unmapped?'未對應名冊':'待併入名冊'; } }
 return [...by.values()].map(r=>({...r,total:r.support+r.talent+r.spring+r.meal+r.transport})).filter(r=>r.total>0||r.mealCount>0).sort((a,b)=>a.employee_code.localeCompare(b.employee_code));
});
const previewTotal = computed(()=>previewRows.value.reduce((n,r)=>n+r.total,0));
const transportRoster = ref<any[]>([]);
const prefillMonth = ref('');
// 自動帶出的列沒填內容時不檢查必填，讓只填幾個人也能存檔。
const need = (r:any)=>!isSkipped(mode.value,r);
// 同一人多天出勤：在該列下面再加一筆，不用重新找人。
function repeat(index:number){ const r=entries.value[index]; entries.value.splice(index+1,0,{employee_code:r.employee_code,employee_name:r.employee_name,attendance_date:'',category:r.category,bonus_amount:SPRING_AMOUNT[r.category]}); selectedIndex.value=-1; }
// 誤餐費照舊版：一人一張卡，卡內可加好幾列日期。列的位置一變動就收起人員搜尋，避免選到別張卡。
const mealList = ref<HTMLElement>(), errorBox = ref<HTMLElement>();
const cards = computed(()=>mode.value==='meal'?mealCards(entries.value):[]);
const mealCount = computed(()=>entries.value.filter(r=>hasContent('meal',r)).length);
const mealEl = (group:string, selector:string)=>mealList.value?.querySelector<HTMLElement>(`[data-group="${group}"] ${selector}`);
function resetPicker(){ selectedIndex.value=-1; query.value=''; candidates.value=[]; }
async function addRow(group:string){ resetPicker(); entries.value=addMealRow(entries.value,group); await nextTick(); mealEl(group,'[data-testid="meal-row"]:last-of-type input')?.focus(); }
function removeRow(index:number){ resetPicker(); entries.value=removeMealRow(entries.value,index); }
async function addPerson(){ resetPicker(); const r=newMealPerson(); entries.value.push(r); await nextTick(); mealEl(r.group,'.meal-pick')?.focus(); }
// 卡裡有填寫或已存的紀錄時，先確認再整張移除；空白卡直接移除。
const removing = ref<{group:string;label:string;count:number}|null>(null);
function removePerson(group:string){ resetPicker(); const card=cards.value.find(c=>c.group===group)!, count=card.rows.filter(x=>!isSkipped('meal',x.row)).length; if(count) removing.value={group,count,label:card.code?`${card.code} ${card.name}`:'尚未選擇人員'}; else dropPerson(group); }
function dropPerson(group:string){ removing.value=null; entries.value=entries.value.filter(r=>r.group!==group); }
async function pickMeal(group:string){ resetPicker(); selectedIndex.value=entries.value.findIndex(r=>r.group===group); await nextTick(); mealEl(group,'.meal-picker input')?.focus(); }
function setMealType(group:string, type:string){ for(const r of entries.value) if(r.group===group) r.employee_type=type; }
function onDate(r:any){ if(mode.value!=='spring')return; if(!r.attendance_date&&r.auto) r.bonus_amount=0; else if(r.attendance_date&&!Number(r.bonus_amount)) category(r); }
// 交通費暫存：pendingMode＝本店本月沒有名冊列，視窗直接編輯暫存；unmapped＝名冊已建但仍未併入的暫存（找不到對應的人）。
const pendingMode = ref(false), unmapped = ref<any[]>([]), unmappedExpected = ref<any[]>([]);
async function removeUnmapped(code:string){
 if(props.tab.busy)return; props.tab.busy=true; dialogError.value='';
 try {
  const keep=unmapped.value.filter(x=>x.employee_code!==code).map(x=>({employee_code:x.employee_code,employee_name:x.employee_name,monthly_transport_expense:Number(x.monthly_transport_expense)||0,transport_expense_notes:x.transport_expense_notes||''}));
  await api('monthly/tools',{method:'POST',body:JSON.stringify({...context,op:'transportPending',records:keep,expected:unmappedExpected.value})});
  unmapped.value=unmapped.value.filter(x=>x.employee_code!==code); unmappedExpected.value=unmapped.value.map(x=>({...x}));
 } catch(e){ dialogError.value=(e as Error).message; }
 finally { props.tab.busy=false; }
}
const transportChoices = (current:string)=>transportRoster.value.filter(r=>r.employee_code===current || !entries.value.some(e=>e.employee_code===r.employee_code));
function pickTransport(r:any){ const hit=transportRoster.value.find(x=>x.employee_code===r.employee_code); r.employee_name=hit?.employee_name || ''; }
function transportRecords(){
 const byCode=new Map(entries.value.filter(e=>e.employee_code).map(e=>[e.employee_code,e]));
 return transportRoster.value.map(r=>{ const e=byCode.get(r.employee_code); return {employee_code:r.employee_code,employee_name:r.employee_name,monthly_transport_expense:e?Number(e.monthly_transport_expense)||0:0,transport_expense_notes:e?(e.transport_expense_notes||''):''}; });
}
function add() { const r:any={employee_code:'',employee_name:''}; for(const [key,,type] of fields[mode.value]) r[key]=type==='number'?0:''; if(mode.value==='spring'){r.category='專員';r.bonus_amount=1500;} entries.value.push(r); }
async function search(index:number) {
 selectedIndex.value=index; const seq=++searchSequence; candidates.value=[];
 if(!query.value.trim())return;
 try {const r=await read('employees',mode.value==='transport'?{q:query.value,scope:'store'}:mode.value==='manual'?{q:query.value}:{q:query.value,scope:'all'}); if(seq===searchSequence)candidates.value=r.records;}catch(e){dialogError.value=(e as Error).message;}
}
// 手動新增：非整月原因（8 種）、異動日期（選了原因就必填）、狀態與原因要對得上（規格第 1 節、R6、X8）。
const manualRow = computed(()=>({year_month:props.tab.month,employment_type:isValidEmployeeId(form.value?.employee_code)?employmentTypeForEmployeeId(form.value.employee_code):'full_time',monthly_status:form.value?.monthly_status,partial_month_reason:form.value?.partial_month_reason,partial_month_event_date:form.value?.partial_month_event_date,work_days:Number(form.value?.work_days)}));
const manualLast = computed(()=>props.tab.month+'-'+String(new Date(Number(props.tab.month.slice(0,4)),Number(props.tab.month.slice(5)),0).getDate()).padStart(2,'0'));
const manualReasonKnown = computed(()=>reasonRequiresEventDate(form.value?.partial_month_reason));
const manualReasonIssue = computed(()=>mode.value==='manual'?checkReasonStatus(manualRow.value):{ok:true,message:''});
const manualDateIssue = computed(()=>mode.value==='manual'&&manualReasonKnown.value?checkEventDate(manualRow.value):{ok:true,message:''});
function onManualReason(){const s=expectedStatusForReason(form.value.partial_month_reason);if(s)form.value.monthly_status=s;if(!reasonRequiresEventDate(form.value.partial_month_reason))form.value.partial_month_event_date='';}
function onManualStatus(){const r=suggestReasonForStatus(form.value.monthly_status,form.value.partial_month_reason);if(r)form.value.partial_month_reason=r;}
function onManualDate(){if(form.value.partial_month_event_date)form.value.notes=withEventDatePrefix(form.value.notes,form.value.partial_month_event_date);}
const manualTypeText = computed(() => isValidEmployeeId(form.value?.employee_code) ? (employmentTypeForEmployeeId(form.value.employee_code)==='part_time' ? EMPLOYMENT_TYPE_BY_CODE_LABEL : '正職（依員編）') : '依員編判斷（請先填寫正確員編）');
async function choose(e:any) {
 if(mode.value==='meal'){
  const result=assignMealPerson(entries.value,entries.value[selectedIndex.value].group,e);
  entries.value=result.rows; resetPicker(); await nextTick(); mealEl(result.group,'.meal-pick')?.focus(); return;
 }
 const r=mode.value==='manual'?form.value:entries.value[selectedIndex.value];
 r.employee_code=e.employee_code; r.employee_name=e.employee_name; delete r.auto;
 if(mode.value==='manual'){r.is_pharmacist=!!e.is_pharmacist; if(props.options.positions?.includes(e.position))r.position=e.position;}
 if(mode.value==='spring'){r.category=springCategory(e);category(r);}
 candidates.value=[];query.value='';selectedIndex.value=-1;
}
const SPRING_AMOUNT:Record<string,number>={藥師:2500,主管:2000,專員:1500};
function category(r:any){r.bonus_amount=SPRING_AMOUNT[r.category];}
async function save() {
 if(!writable.value||dialogLoading.value||!ready.value)return false;
 props.tab.busy=true; dialogError.value=''; let sent:any[]=[];
 try {
  const body:any={...context,op:fields[mode.value]?(mode.value==='transport'&&pendingMode.value?'transportPending':'allowance'):mode.value};
  if(mode.value==='meal'){ const problem=mealError(entries.value); if(problem) throw Error(problem); }
  if(fields[mode.value]){ if(mode.value==='transport'&&entries.value.some(e=>!e.employee_code)) throw Error('請為每一列選擇人員，或移除空白列'); if(!(mode.value==='transport'&&pendingMode.value))body.kind=mode.value;body.records=mode.value==='transport'&&!pendingMode.value?transportRecords():toSave(mode.value,entries.value);body.expected=expected.value;sent=body.records;}
  else if(mode.value==='manual'){const id=checkEmployeeId(form.value.employee_code);if(!id.ok)throw Error(id.message);if(!manualReasonIssue.value.ok)throw Error(manualReasonIssue.value.message);if(!manualDateIssue.value.ok)throw Error(manualDateIssue.value.message);form.value.employee_code=id.code;form.value.employment_type=employmentTypeForEmployeeId(id.code);body.employee=form.value;body.requestId=requestId;}
  else {body.updates=form.value;body.version=meta.value.version;}
  await api('monthly/tools',{method:'POST',body:JSON.stringify(body)});
  props.tab.dirty=false;baseline=snapshot();message.value=`${titles[mode.value]}已儲存`;mode.value='';emit('refresh');return true;
 }catch(e){dialogError.value=nameRowInError((e as Error).message,sent); if(mode.value==='meal') void nextTick(()=>errorBox.value?.scrollIntoView({block:'nearest'})); return false;}
 finally {props.tab.busy=false;}
}
props.tab.save=save;
onBeforeUnmount(()=>{delete props.tab.save;});
async function importFile(confirmSame=false) {
 props.tab.busy=true;dialogError.value='';importResult.value=null;sameConfirm.value=null;
 try {
  if(!file1.value)throw Error('請先選擇 Excel 檔案');
  const data=new FormData();const performance=mode.value==='importPerformance';
  // 選檔後檔案又被存檔時，瀏覽器會拒絕上傳且只回「連線中斷」，先讀一次給明確提示。
  if(!performance)await file1.value.arrayBuffer().catch(()=>{throw Error('檔案在選取後有變動或無法讀取，請重新選擇檔案');});
  data.set('kind',performance?'performance':'stats');data.set('month',context.month);data.set(performance?'file1':'file',file1.value);
  if(performance&&file2.value)data.set('file2',file2.value);
  if(!performance&&confirmSame)data.set('confirmSame','1');
  importResult.value=await api('monthly/tools',{method:'POST',body:data,signal:AbortSignal.timeout(150000)});
  emit('refresh');
 }catch(e){ if(e instanceof ApiError && e.data?.code===SAME_AS_PREVIOUS_CODE) sameConfirm.value=e.data; else dialogError.value=(e as Error).message; }
 finally {props.tab.busy=false; if(mode.value==='importStats') void loadImportLogs();}
}
async function excel() {
 props.tab.busy=true;error.value='';
 try {
  const r=await api(`monthly/tools?${new URLSearchParams({op:'excel',store:props.tab.store,month:props.tab.month})}`);
  if(!r.data?.length)throw Error('沒有可匯出的已送審或已確認人員資料');
  const XLSX=await import('xlsx');const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(r.data),'人員狀態');XLSX.writeFile(book,`人員狀態_${props.tab.month}.xlsx`);
  message.value='人員狀態 Excel 已產生';
 }catch(e){error.value=(e as Error).message;}finally{props.tab.busy=false;}
}
async function pdf() {
 props.tab.busy=true;error.value='';
 try {
  const r=await api('monthly/tools',{method:'POST',body:JSON.stringify({op:'pdf',store:props.tab.store,month:props.tab.month})});
  const { generateSingleItemBonusPDF }=await import('../../../lib/reports/single-item-bonus-pdf');
  await generateSingleItemBonusPDF(r.staff,r.store_code,r.store_name,props.tab.month,r.visible_columns);
  message.value='獎金／津貼 PDF 已產生';
 }catch(e){error.value=(e as Error).message;}finally{props.tab.busy=false;}
}
async function activity(r:any){const sequence=++openSequence;dialogLoading.value=true;dialogError.value='';try{const data=await read('activityDetail',{id:r.id});if(sequence===openSequence)activityDetail.value=data;}catch(e){if(sequence===openSequence)dialogError.value=(e as Error).message;}finally{if(sequence===openSequence)dialogLoading.value=false;}}
</script>
<template>
 <p v-if="loading" role="status">載入門市統計與作業權限…</p>
 <div v-if="error" class="notice error" role="alert">{{error}} <button @click="load">重試</button></div>
 <p v-if="message" role="status" class="notice">{{message}}</p>
 <section v-if="caps.viewStats || caps.viewSupport" class="monthly-overview">
  <div v-if="caps.viewStats">
   <div class="monthly-section-title"><h2>門市每月統計資料</h2></div>
   <dl class="monthly-stats"><div v-for="[key,label] in statsFields" :key="key"><dt>{{label}}</dt><dd>{{fmt(meta.stats[key])}}</dd></div><div v-for="[label,value] in derived" :key="String(label)"><dt>{{label}}</dt><dd>{{fmt(value)}}</dd></div></dl>
   <dl class="monthly-stats monthly-rx" data-testid="monthly-rx" aria-label="處方箋連動">
    <div v-for="[key,label] in RX_CELLS" :key="key" :data-testid="'rx-'+key"><dt>{{label}}</dt><dd><template v-if="rxLoading&&!rx">讀取中…</template><template v-else-if="rxFailed">讀取失敗</template><template v-else>{{rxText(key)}}<small v-if="rxLegacy(key)" class="muted" data-testid="rx-legacy"> 舊匯入</small></template></dd></div>
   </dl>
   <p class="muted" data-testid="rx-hint">資料來自業績管理處方箋，如需修改請至業績管理處方箋頁<button v-if="rxFailed" type="button" @click="refreshRx"> 重試</button></p>
  </div>
  <div v-if="caps.viewSupport" class="monthly-support"><div class="monthly-section-title"><h2>本月門市支援時數</h2></div><dl class="monthly-stats"><div v-for="[key,label] in supportFields" :key="key"><dt>{{label}}</dt><dd>{{fmt(meta.stats[key])}} 小時</dd></div></dl></div>
 </section>
 <p v-if="locked" class="muted">本月已確認；如需修改填寫內容，請先使用「取消確認」。</p>
 <Teleport v-if="globalTarget" :to="globalTarget"> <div class="module-actions monthly-tools" aria-label="跨門市作業">
  <button v-if="caps.activity" :disabled="disabled||loading" @click="open('activity')">活動檢視</button>
  <button v-if="caps.importPerformance" :disabled="disabled||loading" @click="open('importPerformance')">匯入業績資料</button>
  <button v-if="caps.importStats" :disabled="disabled||loading||monthUninitialized" :title="uninitializedTitle(monthUninitialized)" @click="open('importStats')">匯入門市統計</button>
</div></Teleport>
<Teleport v-if="storeTarget" :to="storeTarget"><div class="module-actions monthly-tools" aria-label="每月人員作業">
<button v-if="caps.editStats && !locked" :disabled="disabled||locked||loading||uninitialized" :title="uninitializedTitle(uninitialized)" @click="open('stats')">編輯統計</button><button v-if="caps.editSupport && !locked" :disabled="disabled||locked||loading||uninitialized" :title="uninitializedTitle(uninitialized)" @click="open('supportHours')">編輯支援時數</button>
  <button v-if="caps.manual && !locked" :disabled="disabled||locked||loading||uninitialized" :title="uninitializedTitle(uninitialized)" @click="open('manual')">手動新增員工</button>
  <template v-for="kind in Object.keys(fields)" :key="kind"><button v-if="caps[kind] && !locked" :disabled="disabled||loading" @click="open(kind)">{{titles[kind]}}</button></template>
  <button v-if="previewAvailable" :disabled="disabled||loading" data-testid="open-allowance-preview" @click="open('preview')">預覽填寫結果</button>
  <button v-if="caps.bonusDetails" :disabled="disabled||loading" @click="open('bonuses')">每月人員各式獎金明細</button>
  <button v-if="caps.performance" :disabled="disabled||loading" @click="open('performance')">該月業績狀況</button>
  <button v-if="caps.pdf" :disabled="disabled||loading||tab.busy" @click="excel">匯出 Excel</button>
  <button v-if="caps.pdf && !locked" :disabled="disabled||loading||tab.busy" @click="pdf">匯出當月獎金／津貼 PDF</button>
 </div>
</Teleport>
 <Modal v-if="mode" wide :title="titles[mode]" :busy="tab.busy" @cancel="close()">
  <div class="monthly-dialog">
   <p class="muted">{{tab.title}} · {{context.month}}</p>
   <p v-if="dialogLoading" role="status">載入中…</p>
   <p v-if="dialogError" ref="errorBox" class="notice error" role="alert">{{dialogError}}</p>
   <p v-if="locked && writable" class="notice">此月份已確認，目前僅供查看。請先取消確認再修改。</p>
   <p v-if="submittedHint && writable && !locked" class="notice" data-testid="submitted-hint">本月已送審，修改後審核者會看到最新資料。</p>
   <form v-if="!dialogLoading && writable" @submit.prevent="save">
    <fieldset :disabled="tab.busy||locked||!ready" class="monthly-fieldset">
     <p v-if="mode==='stats'" class="muted" data-testid="stats-rx-hint">一般箋、慢箋張數改由業績管理處方箋提供</p>
     <template v-if="fields[mode]">
      <p v-if="mode==='support'" class="muted">此處登記額外單品獎金；人員原有的上月單品獎金仍保留，匯出時依舊版規則合併。</p>
      <p v-if="prefillMonth" class="notice" data-testid="allowance-prefilled">已自動列出 {{prefillMonth}} 的人員名單，只要填有{{titles[mode].replace('上個月','').replace('登記','')}}的人；沒填的人不會存。人員有異動時，可新增或移除。</p>
      <p v-else class="muted" data-testid="allowance-no-roster">本月和上個月都沒有人員名單可以帶入，請自行新增。</p>
      <div v-if="mode==='meal'" ref="mealList" class="meal-list">
       <div v-for="card in cards" :key="card.group" class="meal-card" role="group" :aria-label="card.code?`${card.code} ${card.name}`:'尚未選擇人員'" data-testid="meal-person" :data-group="card.group">
        <div class="meal-head">
         <strong>{{card.code?`${card.code} ${card.name}`:'尚未選擇人員'}}</strong>
         <label class="meal-type">身分<select :value="card.type" aria-label="身分" @change="setMealType(card.group,($event.target as HTMLSelectElement).value)"><option v-if="!card.type" value="">請選擇</option><option v-if="card.type==='mixed'" value="mixed" disabled>各筆不同</option><option>藥師</option><option>非藥師</option></select></label>
         <button type="button" class="meal-pick" @click="pickMeal(card.group)">{{card.code?'更換人員':'選擇人員'}}</button>
         <button type="button" @click="removePerson(card.group)">移除此人</button>
        </div>
        <div class="meal-rows">
         <div v-for="{row:r,index} in card.rows" :key="index" class="meal-row" data-testid="meal-row">
          <input v-model="r.record_date" @keydown.enter.prevent aria-label="日期（MM/DD）" placeholder="日期 MM/DD" />
          <input v-model="r.work_hours" @keydown.enter.prevent aria-label="上班區間（HH:MM-HH:MM）" placeholder="上班區間 09:00-18:00" />
          <select v-model="r.meal_period" aria-label="誤餐時段"><option value="">誤餐時段</option><option>中餐</option><option>晚餐</option><option>晚晚餐</option></select>
          <button type="button" @click="removeRow(index)">移除此列</button>
          <small v-if="card.type==='mixed'" class="muted">此筆身分：{{r.employee_type}}</small>
         </div>
         <button type="button" class="meal-add" @click="addRow(card.group)">新增日期列</button>
        </div>
        <section v-if="selectedIndex>=0 && entries[selectedIndex]?.group===card.group" class="monthly-picker meal-picker"><label>搜尋員編或姓名<input v-model="query" @keydown.enter.prevent @input="search(selectedIndex)" placeholder="輸入後顯示暫時候選名單" /></label><div class="monthly-candidates"><button v-for="e in candidates" type="button" @click="choose(e)">{{e.employee_code}} {{e.employee_name}}</button><p v-if="query&&!candidates.length">尚無搜尋結果</p></div><button type="button" @click="resetPicker">關閉搜尋</button></section>
       </div>
       <p v-if="!cards.length">尚無紀錄。</p>
      </div>
      <div v-else class="module-table"><table><thead><tr><th>員編／姓名</th><th v-for="[,label] in fields[mode]">{{label}}</th><th>操作</th></tr></thead><tbody>
       <tr v-for="(r,index) in entries" :key="index"><td><select v-if="mode==='transport'&&!pendingMode" v-model="r.employee_code" aria-label="選擇人員" required @change="pickTransport(r)"><option value="">請選擇本月名冊人員</option><option v-for="p in transportChoices(r.employee_code)" :key="p.employee_code" :value="p.employee_code">{{p.employee_code}} {{p.employee_name}}</option></select><template v-else><span>{{r.employee_code}} {{r.employee_name}}</span><button type="button" @click="selectedIndex=index;query='';candidates=[]">{{r.employee_name?'更換人員':'選擇人員'}}</button></template></td>
        <td v-for="[key,label,type] in fields[mode]" :key="key">
         <select v-if="type==='category'" v-model="r[key]" :aria-label="label" @change="(!r.auto||r.attendance_date)&&category(r)"><option>藥師</option><option>主管</option><option>專員</option></select>
         <input v-else-if="type==='number'" v-model.number="r[key]" type="number" min="0" step="any" :required="need(r)" :aria-label="label" />
         <input v-else v-model="r[key]" :type="type" :aria-label="label" :required="need(r)&&(key!=='transport_expense_notes'||Number(r.monthly_transport_expense)>0)" @change="onDate(r)" />
        </td><td><button v-if="mode==='spring'&&r.employee_code" type="button" @click="repeat(index)">再加一筆</button> <button type="button" @click="entries.splice(index,1)">移除此列</button></td></tr>
       <tr v-if="!entries.length"><td :colspan="fields[mode].length+2">尚無紀錄。</td></tr>
      </tbody></table></div>
      <p v-if="mode==='transport'&&!pendingMode" class="muted">移除的人員存檔後交通費歸零；要加回來請按「新增一列」從本月名冊挑人。</p>
      <p v-if="mode==='transport'&&pendingMode" class="notice" data-testid="transport-pending-mode">本月名冊還沒初始化，這裡填的交通費會先暫存（只限本店人員，依員編對應）；名冊初始化時會自動帶入，不需要再填一次。</p>
      <p v-else-if="mode==='transport'&&!transportChoices('').length" class="muted" data-testid="transport-all-listed">本月名冊的人員都已列出，直接修改上方金額即可。</p>
      <button v-if="mode==='meal'" type="button" @click="addPerson">新增人員</button>
      <button v-else type="button" :disabled="mode==='transport'&&!pendingMode&&!transportChoices('').length" @click="add">{{mode==='transport'&&!pendingMode?'新增一列':'新增一筆'}}</button>
      <div v-if="mode==='transport'&&!pendingMode&&unmapped.length" class="notice" data-testid="transport-unmapped"><strong>未對應名冊的暫存交通費（{{unmapped.length}} 筆）</strong>：下列人員先前在名冊建立前填過交通費，但初始化後不在本月名冊上，所以沒有帶入。可到「手動新增員工」把人加進名冊（會自動帶入），或移除。<ul><li v-for="u in unmapped" :key="u.employee_code">{{u.employee_code}} {{u.employee_name}}　{{fmt(u.monthly_transport_expense)}} 元　{{u.transport_expense_notes}}　<button type="button" :disabled="tab.busy||locked" @click="removeUnmapped(u.employee_code)">移除</button></li></ul></div>
     </template>
     <div v-else-if="mode==='stats'||mode==='supportHours'" class="monthly-form-grid"><label v-for="[key,label] in mode==='stats'?statsFields:supportFields">{{label}}<input type="number" min="0" step="any" v-model.number="form[key]" required /></label></div>
     <div v-else-if="mode==='manual'" class="monthly-form-grid">
      <label>員工代號<input v-model="form.employee_code" required autocomplete="off" aria-label="員工代號" placeholder="FK1234／FKF12345／FKPT123" /><small>必填。格式：FK+4碼、FKF+5碼、FKPT+3碼數字</small></label><label>姓名<input v-model="form.employee_name" required maxlength="100" /></label><button type="button" @click="selectedIndex=0">搜尋既有人員</button>
      <label>職位<select v-model="form.position"><option v-for="p in options.positions" :value="p">{{p}}</option></select></label><p class="monthly-readonly" data-testid="manual-employment-type" aria-label="僱用類型">類型：{{manualTypeText}}</p>
      <label>本月狀態<select v-model="form.monthly_status" @change="onManualStatus"><option v-for="s in options.statuses" :value="s.value">{{s.label}}</option></select></label>
      <label>非整月原因<select name="partial_month_reason" v-model="form.partial_month_reason" @change="onManualReason"><option value="">請選擇原因</option><option v-for="r in options.reasons" :value="r.value">{{r.label}}</option></select></label>
      <label v-if="manualReasonKnown">異動日期（必填）<input name="partial_month_event_date" type="date" :min="tab.month+'-01'" :max="manualLast" v-model="form.partial_month_event_date" @change="onManualDate" /></label>
      <p v-if="!manualReasonIssue.ok" class="field-error" role="alert" data-reason-status-error>{{manualReasonIssue.message}}</p><p v-if="!manualDateIssue.ok" class="field-error" role="alert" data-event-date-error>{{manualDateIssue.message}}</p>
      <label>階段<select v-model="form.newbie_level"><option value="">不適用</option><option v-for="s in options.levels" :value="s.value">{{s.label}}</option></select></label>
      <label>工作天數<input type="number" min="0" max="31" step="0.5" v-model.number="form.work_days" required /></label><label>工作時數<input type="number" min="0" max="744" step="0.5" v-model.number="form.work_hours" required /></label>
      <label class="monthly-check"><input type="checkbox" v-model="form.is_pharmacist" /> 藥師</label><label>備註<input v-model="form.notes" maxlength="2000" :placeholder="notesPlaceholderForReason(form.partial_month_reason,'')" /></label>
     </div>
     <section v-if="selectedIndex>=0 && mode!=='meal'" class="monthly-picker"><label>搜尋員編或姓名<input v-model="query" @input="search(selectedIndex)" placeholder="輸入後顯示暫時候選名單" /></label><div class="monthly-candidates"><button v-for="e in candidates" type="button" @click="choose(e)">{{e.employee_code}} {{e.employee_name}}</button><p v-if="query&&!candidates.length">尚無搜尋結果</p></div><button type="button" @click="selectedIndex=-1">關閉搜尋</button></section>
    </fieldset>
    <div class="dialog-actions"><span v-if="mode==='meal'" class="meal-count" data-testid="meal-count">共 {{mealCount}} 筆</span><button type="button" @click="close()" :disabled="tab.busy">關閉</button><button v-if="!locked" class="primary" type="submit" :disabled="tab.busy||!ready">{{tab.busy?'儲存中…':'儲存'}}</button></div>
   </form>
   <template v-if="mode==='preview'&&!dialogLoading">
    <template v-if="!dialogError">
    <p class="notice" v-if="!rows.length" data-testid="preview-uninit">本月人員名冊尚未初始化。單品獎金、育才、春節、誤餐費可以先填，資料會依員編先存著，名冊初始化後直接生效；交通費也可以先填，會暫存起來，名冊初始化時自動帶入。</p>
    <p class="muted">以下為本店已儲存的內容（不含他店支援填寫的部分）；各欄位請用上方對應按鈕修改。</p>
    <div class="module-table"><table data-testid="allowance-preview"><thead><tr><th>員編</th><th>姓名</th><th>上月單品獎金</th><th>育才獎金</th><th>春節出勤獎金</th><th>誤餐費</th><th>交通費</th><th>合計</th></tr></thead><tbody>
     <tr v-for="r in previewRows" :key="r.employee_code"><td>{{r.employee_code}}</td><td>{{r.employee_name}}</td><td>{{fmt(r.support||null)}}</td><td>{{fmt(r.talent||null)}}<small v-if="r.talentTarget" class="muted"> {{r.talentTarget}}</small></td><td>{{fmt(r.spring||null)}}</td><td>{{fmt(r.meal||null)}}<small v-if="r.mealCount" class="muted"> {{r.mealCount}} 次</small></td><td>{{fmt(r.transport||null)}}<small v-if="r.transportNote" class="muted"> {{r.transportNote}}</small><small v-if="r.transportPending" class="muted" :data-testid="'preview-transport-pending'"> （{{r.transportPending}}）</small></td><td><strong>{{fmt(r.total)}}</strong></td></tr>
     <tr v-if="previewRows.length"><td colspan="7">合計</td><td><strong data-testid="preview-total">{{fmt(previewTotal)}}</strong></td></tr>
    </tbody></table></div>
    <p v-if="!previewRows.length" data-testid="preview-empty">本月尚未填寫任何獎金或津貼。</p>
    </template>
    <div class="dialog-actions"><button @click="close()">關閉</button></div>
   </template>
   <template v-if="mode.startsWith('import')">
    <p class="notice">匯入月份：{{context.month}}。依檔案中的門市與員編更新該月份資料，範圍包含檔案內所有門市。</p>
    <p v-if="mode==='importStats'" class="muted" data-testid="import-rx-hint">一般箋、慢箋張數與健保總點值改由業績管理處方箋提供，不需在此匯入。</p>
    <label>{{mode==='importPerformance'?'業績毛利檔（必填）':'門市統計 Excel'}}<input type="file" accept=".xls,.xlsx" :disabled="tab.busy" @change="pickImportFile" /></label>
    <template v-if="mode==='importStats'">
     <p class="muted">檔名開頭須為「民國年.月」，例如 115.11月匯入業務營業資訊.xlsx；該月結束後（次月 1 號起）才可匯入。</p>
     <dl v-if="importCheck" class="import-check" data-testid="import-check"><div><dt>檔案月份</dt><dd>{{importCheck.fileMonth?monthLabel(importCheck.fileMonth):'檔名看不出月份'}}</dd></div><div><dt>匯入到</dt><dd>{{monthLabel(context.month)}}</dd></div></dl>
     <p v-if="importCheck?.message" class="notice error" role="alert" data-testid="import-blocked">{{importCheck.message}}</p>
     <section v-if="sameConfirm" class="notice import-same" role="alert" data-testid="import-same"><p><strong>{{sameConfirm.error}}</strong></p><ul><li v-for="s in sameConfirm.stores" :key="s.storeCode">{{s.storeCode}} {{s.storeName}}：毛利 {{fmt(s.gross)}}、總來客數 {{fmt(s.customers)}}</li></ul><button type="button" data-testid="import-confirm-same" :disabled="tab.busy||!!importCheck?.message" @click="importFile(true)">確認無誤，仍要匯入</button></section>
    </template>
    <label v-if="mode==='importPerformance'">銷售毛利檔（選填）<input type="file" accept=".xls,.xlsx" :disabled="tab.busy" @change="file2=($event.target as HTMLInputElement).files?.[0]" /></label>
    <div v-if="importResult" role="status"><p>{{importResult.message || '匯入處理完成'}}</p><p v-if="importResult.updated!==undefined">更新 {{importResult.updated}} 筆；略過 {{importResult.skipped}} 筆。</p><p v-if="importResult.details">成功 {{importResult.details.success}} 筆；失敗 {{importResult.details.failed}} 筆。</p><ul><li v-for="e in importResult.errors || importResult.details?.errors || []">{{e}}</li><li v-for="s in importResult.skippedDetails || []">{{s.employeeCode}} {{s.employeeName}}：{{s.reason}}</li></ul></div>
    <section v-if="mode==='importStats'" class="import-logs" data-testid="import-logs"><h3>{{context.month}} 最近 5 次匯入紀錄</h3>
     <p v-if="logsLoading&&!importLogs.length" role="status">載入中…</p>
     <p v-else-if="logsError" class="notice error" role="alert">匯入紀錄讀取失敗：{{logsError}} <button type="button" @click="loadImportLogs">重試</button></p>
     <p v-else-if="!importLogs.length" class="muted">這個月還沒有匯入紀錄。</p>
     <ul v-else><li v-for="l in importLogs" :key="l.id"><span class="import-file">{{l.file_name}}</span><span class="muted import-meta"><span>{{logTime(l.started_at)}}</span><span>{{l.actor_name}}</span><span>{{LOG_STATUS[l.status]||l.status}}</span><span v-if="l.status!=='in_progress'">成功 {{l.success_count}} 家／失敗 {{l.failed_count}} 家</span><span v-if="l.same_as_previous_confirmed">已確認與上月相同</span></span></li></ul>
    </section>
    <div class="dialog-actions"><button @click="close()" :disabled="tab.busy">關閉</button><button v-if="!sameConfirm" class="primary" @click="importFile()" :disabled="tab.busy||!file1||!!importCheck?.message">{{tab.busy?'匯入中…':'確認匯入'}}</button></div>
   </template>
   <template v-if="['activity','bonuses','performance'].includes(mode)">
    <div class="module-actions" v-if="mode==='bonuses'||mode==='performance'">
     <button v-if="mode==='bonuses' && caps.bonusDetails" @click="quarterMode='quarterBonuses'">查看 Q{{quarterNumber}} 各式獎金總額</button>
     <button v-if="mode==='performance' && caps.performance" @click="quarterMode='quarterPerformance'">該季業績狀況</button>
    </div>
    <template v-if="mode==='activity'">
     <template v-if="!activityDetail"><label>活動年度<input type="number" min="2000" max="2099" v-model="activityYear" /></label><div class="module-table"><table><thead><tr><th>活動</th><th>期間</th><th>操作</th></tr></thead><tbody><tr v-for="r in visibleActivities"><td>{{r.name}}</td><td>{{r.start_date}}～{{r.end_date}}</td><td><button @click="activity(r)" :disabled="dialogLoading">查看活動規劃</button></td></tr></tbody></table></div></template>
     <ActivityPlan v-else :key="activityDetail.campaign.id" :data="activityDetail" :store="context.store" :viewer="activityDetail.viewer" :tab="tab" :total-stores="activityDetail.totalStores" @back="activityDetail=null" @retry="activity(activityDetail.campaign)" />
    </template>
    <div v-else class="module-table"><table><thead><tr><th v-for="[,label] in mode==='bonuses'?bonusFields:performanceFields">{{label}}</th></tr></thead><tbody><tr v-for="r in readRows"><td v-for="[key] in mode==='bonuses'?bonusFields:performanceFields">{{key.startsWith('employee_')||key==='source_store_name'?r[key]:fmt(r[key])}}</td></tr></tbody></table></div>
    <p v-if="mode==='activity'&&!activityDetail&&!visibleActivities.length&&!dialogLoading">此年度尚無可查看的活動。</p><p v-else-if="mode!=='activity'&&!readRows.length&&!dialogLoading">此月份尚無資料。</p><div class="dialog-actions"><button @click="close()">關閉</button></div>
   </template>
   <div v-if="dialogLoading" class="dialog-actions"><button @click="close()">關閉</button></div>
  </div>
 </Modal>
 <MonthlyQuarter v-if="quarterMode" :kind="quarterMode" :store="context.store" :month="context.month" :store-label="tab.title" :bonus-fields="bonusFields" @close="quarterMode=''" />
 <Modal v-if="removing" title="移除此人？" @cancel="removing=null"><p>{{removing.label}} 有 {{removing.count}} 筆誤餐費紀錄，移除後按「儲存」就會刪掉。</p><div class="dialog-actions"><button @click="removing=null">取消</button><button @click="dropPerson(removing.group)">確定移除</button></div></Modal>
 <Modal v-if="discard" title="放棄尚未儲存的內容？" @cancel="discard=false"><p>目前填寫的內容尚未儲存。</p><div class="dialog-actions"><button @click="discard=false">繼續編輯</button><button @click="close(true)">放棄並關閉</button></div></Modal>
</template>
<style scoped>
.monthly-check{display:flex!important;align-items:center;gap:8px}.monthly-check input{width:18px!important;height:18px;min-height:18px;padding:0;flex:0 0 18px}.monthly-dialog .dialog-actions{position:sticky;bottom:-28px;background:var(--surface,#fff);padding:12px 0;margin-top:16px;border-top:1px solid var(--line,#d8dfd1)}.monthly-overview{border-block:1px solid var(--border,#d8dfd1);padding:20px 0;margin-bottom:16px;display:grid;grid-template-columns:minmax(0,3fr) minmax(250px,1fr);gap:28px}.monthly-section-title{display:flex;align-items:center;justify-content:space-between;gap:12px}.monthly-section-title h2{font-size:15px;margin:0}.monthly-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin:18px 0 0}.monthly-stats dt{font-size:12px;color:var(--muted,#616d5a)}.monthly-stats dd{margin:5px 0 0;font-variant-numeric:tabular-nums;font-weight:600}.monthly-support .monthly-stats{grid-template-columns:1fr 1fr}.monthly-tools{flex-wrap:wrap}.monthly-dialog{width:min(1100px,calc(100vw - 100px));max-width:100%}.monthly-fieldset{border:0;padding:0;min-width:0}.monthly-form-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.monthly-form-grid label{display:grid;gap:6px}.monthly-picker{border-block:1px solid #d8dfd1;padding:16px 0;margin-top:16px}.monthly-candidates{display:flex;flex-wrap:wrap;gap:8px;max-height:200px;overflow:auto;margin-block:12px}.monthly-dialog td input{min-width:100px;width:100%;max-width:250px}.monthly-dialog td{vertical-align:top}.monthly-dialog td button{display:block;margin-top:6px}.monthly-dialog label>input[type=file]{display:block;margin-block:12px}.monthly-dialog .module-table{margin-block:16px;max-height:55vh}.monthly-dialog input[type=checkbox]{width:auto}.meal-list{display:grid;gap:8px;margin-block:12px}.meal-card{display:grid;grid-template-columns:330px minmax(0,1fr);gap:8px 16px;border:1px solid var(--line);border-radius:6px;padding:10px 12px}.meal-head{display:flex;flex-wrap:wrap;align-content:flex-start;align-items:center;gap:8px}.meal-head strong{flex:1 1 140px}.meal-type{display:flex;align-items:center;gap:6px;white-space:nowrap}.meal-type select{margin:0;width:112px}.meal-rows{display:grid;gap:6px;align-content:start;min-width:0}.meal-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.5fr) minmax(0,1fr) auto;gap:8px}.meal-row input,.meal-row select{min-width:0}.meal-row small{grid-column:1/-1}.meal-add{justify-self:start}.meal-picker{grid-column:1/-1;margin:0}.meal-count{margin-right:auto;align-self:center}.import-check{display:flex;flex-wrap:wrap;gap:12px 40px;margin:12px 0}.import-check dt{font-size:12px;color:var(--muted,#616d5a)}.import-check dd{margin:4px 0 0;font-weight:600;font-variant-numeric:tabular-nums}.import-same ul{max-height:200px;overflow:auto}.import-logs{margin-top:28px}.import-logs h3{font-size:15px;margin:0}.import-logs ul{list-style:none;padding:0;margin:10px 0 0}.import-logs li{padding:8px 0;border-top:1px solid var(--line,#d8dfd1)}.import-file{display:block;overflow-wrap:anywhere}.import-meta{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:13px;font-variant-numeric:tabular-nums}@media(max-width:900px){.monthly-overview{grid-template-columns:1fr}.monthly-stats{grid-template-columns:repeat(3,minmax(0,1fr))}.monthly-form-grid{grid-template-columns:1fr 1fr}.meal-card{grid-template-columns:minmax(0,1fr);padding:10px}.meal-list button{min-height:40px}}@media(max-width:600px){.monthly-stats,.monthly-form-grid{grid-template-columns:1fr 1fr}.monthly-dialog{width:100%}.monthly-section-title{align-items:flex-start}.monthly-dialog .dialog-actions{flex-wrap:wrap}.meal-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
</style>
