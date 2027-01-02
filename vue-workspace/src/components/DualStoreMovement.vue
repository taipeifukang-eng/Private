<script setup lang="ts">
import {ref,computed,watch,onMounted,onBeforeUnmount} from 'vue';
import {api} from '../api';
import Modal from './Modal.vue';
import type {WorkTab} from '../stores';
// 雙店長異動：擔任、取消、同日改組（取消留 A ＋ 擔任 A＋C）、作廢最新一筆。
// 權限同批次異動（employee.promotion.batch）。登記寫入走 /api/workspace/dual-store。
type Mode='assign'|'end'|'regroup';
type StoreRow={store_id:string;role:'manager'|'acting_manager'};
const props=defineProps<{tab:WorkTab}>();
const ROLE_LABEL:Record<string,string>={manager:'店長',acting_manager:'代理店長'};
const catalog=ref<any>(null),loading=ref(false),error=ref(''),statusLoading=ref(false);
const search=ref(''),person=ref<{code:string;name:string;active:boolean}|null>(null),status=ref<any>(null);
const mode=ref<Mode>('assign');
const blankRows=():StoreRow[]=>[{store_id:'',role:'manager'},{store_id:'',role:'manager'}];
const form=ref({date:'',notes:'',rows:blankRows(),keep:'',keepRole:'manager' as StoreRow['role']});
const review=ref(false),submitError=ref(''),receipt=ref<any>(null),voiding=ref(false),voidReason=ref(''),voidError=ref(''),voidReceipt=ref<any>(null),switching=ref(false);
let requestId='';
const snapshot=()=>JSON.stringify([person.value?.code||'',mode.value,form.value]);
let baseline=snapshot();
const stores=computed<any[]>(()=>catalog.value?.stores||[]);
const storeName=(id:string)=>{const s=stores.value.find((x:any)=>x.id===id);return s?`${s.store_code} ${s.store_name}`:'未選擇';};
const candidates=computed(()=>{const q=search.value.trim().toLowerCase();return q?(catalog.value?.employees||[]).filter((e:any)=>[e.employee_code,e.employee_name].join(' ').toLowerCase().includes(q)).slice(0,30):[];});
const active=computed(()=>status.value?.active||null);
const activeStores=computed<any[]>(()=>active.value?.stores||[]);
const modes=computed(()=>active.value?[{key:'end' as Mode,label:'取消雙店長'},{key:'regroup' as Mode,label:'同日改組（A＋B 改 A＋C）'}]:[{key:'assign' as Mode,label:'擔任雙店長'}]);
const dateTail=(v:string)=>String(v||'').slice(0,10);
const latest=computed(()=>status.value?.latest_action||null);
const latestLabel=computed(()=>latest.value?.action==='assign'?'擔任雙店長':latest.value?.action==='end'?'取消雙店長':'');
// 同日改組：留任的 A 店之外，要再加入的新店。
const extraRows=computed(()=>form.value.rows);
watch([form,mode],()=>{props.tab.dirty=!receipt.value&&snapshot()!==baseline;requestId='';submitError.value='';},{deep:true,flush:'sync'});
async function load(){loading.value=true;error.value='';try{catalog.value=await api('movement-validation');}catch(e){catalog.value=null;error.value=(e as Error).message;}finally{loading.value=false;}}
async function loadStatus(){if(!person.value)return;statusLoading.value=true;error.value='';try{const r=await api('dual-store?code='+encodeURIComponent(person.value.code));status.value=r;}catch(e){status.value=null;error.value=(e as Error).message;}finally{statusLoading.value=false;}}
function resetForm(){form.value={date:'',notes:'',rows:blankRows(),keep:'',keepRole:'manager'};mode.value=active.value?'end':'assign';baseline=snapshot();props.tab.dirty=false;requestId='';submitError.value='';}
async function pick(e:any){
 person.value={code:e.employee_code,name:e.employee_name,active:e.is_active!==false};search.value='';receipt.value=null;voidReceipt.value=null;status.value=null;
 await loadStatus();resetForm();
}
function clearPerson(){person.value=null;status.value=null;receipt.value=null;voidReceipt.value=null;error.value='';switching.value=false;form.value={date:'',notes:'',rows:blankRows(),keep:'',keepRole:'manager'};mode.value='assign';baseline=snapshot();props.tab.dirty=false;requestId='';}
function askSwitch(){if(props.tab.dirty)switching.value=true;else clearPerson();}
function addRow(){if(form.value.rows.length<20)form.value.rows.push({store_id:'',role:'manager'});}
function removeRow(i:number){form.value.rows.splice(i,1);}
function takenByOthers(i:number,id:string){return form.value.rows.some((r,j)=>j!==i&&r.store_id===id)||(mode.value==='regroup'&&form.value.keep===id);}
// 本表單檢查（與伺服端同規則；日期先後等其餘規則由資料庫把關）。
const problems=computed<string[]>(()=>{
 const list:string[]=[],f=form.value;
 if(!person.value)return ['請先選擇員工'];
 if(!f.date)list.push('請填生效日期');
 if(mode.value==='assign'){
  const ids=f.rows.map(r=>r.store_id);
  if(f.rows.length<2)list.push('擔任雙店長至少要 2 間門市');
  if(ids.some(x=>!x))list.push('每一列都要選門市');
  if(new Set(ids.filter(Boolean)).size!==ids.filter(Boolean).length)list.push('同一間門市不能重複');
 }else if(mode.value==='end'){
  if(!f.keep)list.push('請選擇留任的門市');
 }else{
  if(!f.keep)list.push('請選擇留任的門市（A 店）');
  const ids=f.rows.map(r=>r.store_id);
  if(!f.rows.length)list.push('請至少加入 1 間新門市（C 店）');
  if(ids.some(x=>!x))list.push('每一列新門市都要選');
  if(new Set(ids.filter(Boolean)).size!==ids.filter(Boolean).length)list.push('新門市不能重複');
  if(f.keep&&ids.includes(f.keep))list.push('新門市不能與留任門市相同');
 }
 return list;
});
function buildOps(){
 const p=person.value!,f=form.value,base={employee_code:p.code,employee_name:p.name,effective_date:f.date};
 if(mode.value==='assign')return [{action:'assign',...base,stores:f.rows.map(r=>({store_id:r.store_id,role:r.role})),notes:f.notes.trim()}];
 if(mode.value==='end')return [{action:'end',...base,keep_store_id:f.keep,notes:f.notes.trim()}];
 return [{action:'end',...base,keep_store_id:f.keep,notes:f.notes.trim()},{action:'assign',...base,stores:[{store_id:f.keep,role:f.keepRole},...f.rows.map(r=>({store_id:r.store_id,role:r.role}))],notes:f.notes.trim()}];
}
const summary=computed(()=>{
 if(!person.value)return [] as string[];
 const f=form.value;
 if(mode.value==='assign')return [`擔任雙店長：${f.rows.map(r=>`${storeName(r.store_id)}（${ROLE_LABEL[r.role]}）`).join('、')}`];
 if(mode.value==='end')return [`取消雙店長：留任 ${storeName(f.keep)}，其他門市次月起不列名單`];
 return [`取消雙店長：留任 ${storeName(f.keep)}`,`再擔任雙店長：${[{store_id:f.keep,role:f.keepRole},...f.rows].map(r=>`${storeName(r.store_id)}（${ROLE_LABEL[r.role]}）`).join('、')}`];
});
function openReview(){if(problems.value.length||props.tab.busy)return;submitError.value='';review.value=true;}
async function submit(){
 if(props.tab.busy||receipt.value||problems.value.length)return;
 props.tab.busy=true;submitError.value='';
 if(!requestId)requestId=crypto.randomUUID();
 try{
  const result=await api('dual-store',{method:'POST',body:JSON.stringify({requestId,ops:buildOps()})});
  receipt.value={...result,summary:summary.value,date:form.value.date,mode:mode.value};
  review.value=false;baseline=snapshot();props.tab.dirty=false;
  await loadStatus();
 }catch(e){submitError.value=(e as Error).message;}finally{props.tab.busy=false;}
}
function another(){receipt.value=null;voidReceipt.value=null;resetForm();}
function openVoid(){voidError.value='';voidReason.value='';voiding.value=true;}
async function confirmVoid(){
 const h=latest.value?.history_ids?.[0];if(!h||props.tab.busy)return;
 props.tab.busy=true;voidError.value='';
 try{
  const r=await api('dual-store',{method:'POST',body:JSON.stringify({action:'void',historyId:h,reason:voidReason.value.trim()||undefined})});
  voidReceipt.value=r;voiding.value=false;receipt.value=null;await loadStatus();resetForm();
 }catch(e){voidError.value=(e as Error).message;}finally{props.tab.busy=false;}
}
onMounted(load);
onBeforeUnmount(()=>{props.tab.dirty=false;});
</script>
<template>
<section class="dual" data-testid="dual-store-panel">
 <header class="page-heading"><div><p>登記擔任或取消雙店長。生效當月起，列出的每間門市名單會標示「擔任雙店長」，之後每月沿用，直到取消。</p></div><button :disabled="loading||tab.busy" @click="load">重新載入門市與員工</button></header>
 <p v-if="error" role="alert" class="notice error" data-testid="dual-error">{{error}}</p><p v-if="loading" role="status">正在載入門市與員工…</p><p v-if="tab.busy" role="status">正在處理，請稍候…</p>
 <template v-if="catalog">
  <div v-if="!person" class="picker">
   <label>查找員工<input v-model="search" placeholder="輸入員編或姓名" data-testid="dual-search" aria-label="查找員工"></label>
   <div v-if="search" class="candidates"><button v-for="e in candidates" :key="e.id||e.employee_code" :data-testid="'dual-pick-'+e.employee_code" @click="pick(e)">{{e.employee_code}} {{e.employee_name}} · {{storeName(e.store_id)}}{{e.is_active===false?'（離職）':''}}</button><p v-if="!candidates.length">沒有符合的員工。</p><p v-if="candidates.length===30">顯示前 30 筆，請縮小搜尋條件。</p></div>
  </div>
  <template v-else>
   <div class="person" data-testid="dual-person"><strong>{{person.code}} {{person.name}}</strong><span v-if="!person.active" class="warn">（已離職）</span><button :disabled="tab.busy" data-testid="dual-change-person" @click="askSwitch">更換員工</button></div>
   <p v-if="statusLoading" role="status">正在查詢目前的雙店長狀態…</p>
   <div v-if="status" class="status" data-testid="dual-status" :data-state="active?'active':'none'">
    <template v-if="active"><h3>目前是雙店長（{{dateTail(active.start_date)}} 起）</h3><ul><li v-for="s in activeStores" :key="s.store_id">{{s.store_code}} {{s.store_name}} · {{ROLE_LABEL[s.role]||s.role}}</li></ul><p v-if="active.notes" class="hint">備註：{{active.notes}}</p></template>
    <template v-else><h3>目前不是雙店長</h3><p v-if="status.last_end_date" class="hint">最近一次取消日期：{{dateTail(status.last_end_date)}}</p></template>
    <p v-if="latest" class="latest" data-testid="dual-latest">最新一筆雙店長異動：{{latestLabel}}（{{dateTail(latest.date)}}）<button :disabled="tab.busy" data-testid="dual-void" @click="openVoid">作廢這一筆</button></p>
    <p v-if="latest" class="hint">登記錯誤時可作廢最新一筆；作廢後會重算草稿月份，已送審或已確認的月份不會被改動，只會列入「需重新確認」。</p>
   </div>
   <p v-if="voidReceipt" class="notice" role="status" data-testid="dual-void-receipt">已作廢「{{voidReceipt.action==='assign'?'擔任雙店長':'取消雙店長'}}」（生效 {{dateTail(voidReceipt.effective_date)}}），受影響月份已重算。</p>
   <div v-if="receipt" class="notice receipt" role="status" data-testid="dual-receipt"><strong>已登記完成</strong><p v-for="(l,i) in receipt.summary" :key="i">{{l}}（生效 {{receipt.date}}）</p><p v-if="receipt.initNotice" data-testid="dual-init-notice">{{receipt.initNotice}}</p><p>提交編號：{{receipt.requestId}}</p><button data-testid="dual-another" @click="another">繼續登記</button></div>
   <fieldset v-if="status&&!receipt" :disabled="tab.busy||statusLoading">
    <nav v-if="modes.length>1" class="modes" aria-label="雙店長動作"><button v-for="m in modes" :key="m.key" :aria-pressed="mode===m.key" :data-testid="'dual-mode-'+m.key" @click="mode=m.key">{{m.label}}</button></nav>
    <h3 v-else>{{modes[0].label}}</h3>
    <div class="fields">
     <label>生效日期<input type="date" min="1912-01-01" v-model="form.date" data-testid="dual-date" aria-label="生效日期"></label>
     <template v-if="mode!=='assign'">
      <label>留任門市{{mode==='regroup'?'（A 店）':''}}<select v-model="form.keep" data-testid="dual-keep" aria-label="留任門市"><option value="">請選擇</option><option v-for="s in activeStores" :key="s.store_id" :value="s.store_id">{{s.store_code}} {{s.store_name}}（{{ROLE_LABEL[s.role]||s.role}}）</option></select></label>
      <label v-if="mode==='regroup'">A 店新的身分<select v-model="form.keepRole" data-testid="dual-keep-role" aria-label="A 店新的身分"><option value="manager">店長</option><option value="acting_manager">代理店長</option></select></label>
     </template>
    </div>
    <p v-if="mode==='end'" class="hint">取消生效當月仍算雙店長；次月起只留在留任門市（整月在職、取消雙職務），其他門市次月起不列名單。</p>
    <div v-if="mode!=='end'" class="rows">
     <h4>{{mode==='regroup'?'要新加入的門市（C 店）':'雙店長門市（至少 2 間）'}}</h4>
     <div v-for="(r,i) in extraRows" :key="i" class="row">
      <select v-model="r.store_id" :data-testid="'dual-store-'+i" :aria-label="'門市 '+(i+1)"><option value="">請選擇門市</option><option v-for="s in stores" :key="s.id" :value="s.id" :disabled="takenByOthers(i,s.id)">{{s.store_code}} {{s.store_name}}</option></select>
      <select v-model="r.role" :data-testid="'dual-role-'+i" :aria-label="'身分 '+(i+1)"><option value="manager">店長</option><option value="acting_manager">代理店長</option></select>
      <button type="button" :disabled="mode==='assign'?form.rows.length<=2:form.rows.length<=1" :data-testid="'dual-remove-'+i" @click="removeRow(i)">移除</button>
     </div>
     <button type="button" :disabled="form.rows.length>=20" data-testid="dual-add-store" @click="addRow">新增一間門市</button>
     <p class="hint">選「代理店長」時，會同時勾選該員在該店的代理店長註記；取消時一併取消。</p>
    </div>
    <label class="wide">備註<textarea v-model="form.notes" rows="3" maxlength="5000" data-testid="dual-notes" aria-label="備註"></textarea></label>
    <ul v-if="problems.length&&(form.date||form.keep||form.rows.some(r=>r.store_id))" class="problems" data-testid="dual-problems"><li v-for="p in problems" :key="p">{{p}}</li></ul>
    <div class="actions"><button class="primary" :disabled="!!problems.length||tab.busy" data-testid="dual-review" @click="openReview">核對並登記</button></div>
   </fieldset>
  </template>
 </template>
 <Modal v-if="review" title="確認登記雙店長異動" :busy="tab.busy" @cancel="review=false">
  <p>{{person?.code}} {{person?.name}}，生效日期 {{form.date}}</p>
  <ul data-testid="dual-review-summary"><li v-for="(l,i) in summary" :key="i">{{l}}</li></ul>
  <p v-if="form.notes.trim()">備註：{{form.notes.trim()}}</p>
  <p class="hint">登記後會寫入異動歷史，並依生效月重算相關門市的每月人員狀態；已送審或已確認的月份不會被改動，只列入「需重新確認」。登記錯誤可在此頁作廢最新一筆。</p>
  <p v-if="submitError" role="alert" class="notice error" data-testid="dual-submit-error">{{submitError}}</p>
  <div class="dialog-actions"><button :disabled="tab.busy" @click="review=false">返回修改</button><button class="primary" :disabled="tab.busy" data-testid="dual-confirm" @click="submit">{{tab.busy?'正在登記…':submitError?'重試登記':'確認登記'}}</button></div>
 </Modal>
 <Modal v-if="voiding" title="作廢最新一筆雙店長異動" :busy="tab.busy" @cancel="voiding=false">
  <p>確定作廢 {{person?.code}} {{person?.name}} 的「{{latestLabel}}」（生效 {{dateTail(latest?.date)}}）？</p>
  <p class="hint">只能作廢最新一筆。同日改組要先作廢新的「擔任」，才能作廢前一筆「取消」。作廢後會從受影響月份重算草稿，已送審或已確認的月份只列入「需重新確認」。</p>
  <label>作廢原因（選填）<input v-model="voidReason" maxlength="500" data-testid="dual-void-reason" aria-label="作廢原因"></label>
  <p v-if="voidError" role="alert" class="notice error" data-testid="dual-void-error">{{voidError}}</p>
  <div class="dialog-actions"><button :disabled="tab.busy" @click="voiding=false">保留</button><button class="danger" :disabled="tab.busy" data-testid="dual-void-confirm" @click="confirmVoid">{{tab.busy?'作廢中…':'確認作廢'}}</button></div>
 </Modal>
 <Modal v-if="switching" title="更換員工" @cancel="switching=false"><p>目前填寫的內容尚未登記，更換員工會捨棄這些內容。</p><div class="dialog-actions"><button @click="switching=false">繼續填寫</button><button class="primary" data-testid="dual-switch-confirm" @click="clearPerson">捨棄並更換</button></div></Modal>
</section>
</template>
<style scoped>fieldset{border:0;padding:0;min-width:0;margin:16px 0 0}.picker{max-width:560px}.candidates{max-height:260px;overflow:auto}.candidates button{display:block;width:100%;text-align:left;white-space:normal;margin-top:6px}.person{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:16px 0}.warn{color:var(--danger,#b42318)}.status{border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin:12px 0}.status h3{margin:0 0 8px;font-size:16px}.status ul{margin:0 0 8px;padding-left:20px}.latest{margin:8px 0 4px}.latest button{margin-left:12px}.hint{display:block;font-size:12px;color:var(--muted);margin:6px 0}.modes{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}.modes button[aria-pressed=true]{background:var(--primary);color:var(--primary-text,#fff)}.fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin-top:12px}label{display:grid;gap:8px}input,select,textarea{width:100%;min-width:0}.wide{grid-column:1/-1;margin-top:16px}.rows{margin-top:16px}.rows h4{margin:0 0 8px}.row{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;gap:8px;margin-bottom:8px}.problems{color:var(--danger,#b42318);margin:12px 0;padding-left:20px}.actions{margin-top:16px}.receipt p{margin:4px 0}.page-heading{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}@media(max-width:600px){.fields{grid-template-columns:1fr}.row{grid-template-columns:1fr}}</style>
