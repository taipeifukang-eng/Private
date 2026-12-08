<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import { openGaPage } from "../../lib/ga";
import { formatMoney } from "../../lib/ga-assets";
import { ASSET_CLASSES, PROPERTY_TYPE_LABELS, type PropertyType } from "../../../../lib/workspace/general-affairs/property-rules";

// 設備詳情的「財產與保管」區塊（商品主檔，規格第 0、3、4 節）：品號、財產編號、列帳／列管、資產分類、取得金額、保管人與放置處、安裝於；
// 以及「改判斷」（必填原因、留紀錄；已建檔確認的設備不能改，要走異動流程）與「安裝於」（加購零件換裝，財產編號不變，留事件）。
const props = defineProps<{ asset: Record<string, any>; canProperty: boolean; canManage: boolean; /** 沒有金額權限時傳 false：不顯示取得金額（預設顯示；伺服器沒送金額欄位時也自動不顯示） */ showCost?: boolean }>();
const emit = defineEmits<{ changed: [] }>();

const a = computed(() => props.asset);
const confirmed = computed(() => a.value.registration_status === "CONFIRMED");
const typeLabel = computed(() => PROPERTY_TYPE_LABELS[(a.value.property_type || "NONE") as PropertyType] || "—");
const holder = computed(() => {
  const c = a.value.custody;
  if (!c) return "—";
  if (c.holder_kind === "STORE") return "門市（保管人為現任店長）";
  return [c.use_department_name, c.location_name].filter(Boolean).join(" / ") || "—";
});
const custodian = computed(() => {
  const c = a.value.custody;
  if (!c) return "—";
  if (c.custodian_kind === "UNASSIGNED") return "尚未指定";
  return c.custodian_name || "—";
});
const notice = ref("");

// ---- 財產事件與安裝在它身上的零件
const events = ref<any[] | null>(null);
const installedHere = ref<any[]>([]);
const eventsError = ref("");
const EVENT_LABEL: Record<string, string> = {
  JUDGEMENT_CHANGED: "改判斷", PROPERTY_NO_VOIDED: "財產編號作廢", PROPERTY_NO_ISSUED: "產生財產編號", INSTALL_CHANGED: "安裝位置變更", REGISTRATION_CONFIRMED: "建檔確認", ASSET_CLASS_SET: "選資產分類碼",
};
async function loadEvents() {
  eventsError.value = "";
  try {
    const r = await api<{ data: any[]; installed_here: any[] }>(`general-affairs/equipment/${a.value.id}/property-events`);
    events.value = r.data;
    installedHere.value = r.installed_here;
  } catch (e) {
    eventsError.value = (e as Error).message;
  }
}
watch(() => a.value.id, () => { events.value = null; installedHere.value = []; notice.value = ""; });
const typeText = (v: string | null) => (v && PROPERTY_TYPE_LABELS[v as PropertyType]) || v || "—";
function eventText(e: any) {
  if (e.event_type === "JUDGEMENT_CHANGED") return `${typeText(e.from_value)} → ${typeText(e.to_value)}`;
  if (e.event_type === "PROPERTY_NO_VOIDED") return `作廢 ${e.voided_property_no}`;
  if (e.event_type === "PROPERTY_NO_ISSUED") return `${e.new_property_no}（${typeText(e.to_value)}）`;
  if (e.event_type === "ASSET_CLASS_SET") return `${e.from_value ? e.from_value + " → " : ""}${e.to_value}`;
  return "";
}

// ---- 改判斷
const judging = ref(false);
const jType = ref<PropertyType>("CONTROL");
const jReason = ref("");
const jRegen = ref(false);
const jClass = ref("");
const jBusy = ref(false);
const jError = ref("");
// 兩步送出的第一步（選分類碼）成功後記下新的更新時間與分類碼，第二步失敗再按一次就不會拿舊時間重打第一步而卡在 STALE。
const classDone = ref<{ stamp: string; code: string } | null>(null);
function openJudge() {
  classDone.value = null;
  const cur = (a.value.property_type || "NONE") as PropertyType;
  jType.value = cur === "LEDGER" ? "CONTROL" : cur === "CONTROL" ? "LEDGER" : "CONTROL";
  jReason.value = "";
  jRegen.value = false;
  jClass.value = a.value.asset_class_code || "";
  jError.value = "";
  judging.value = true;
}
const needClass = computed(() => jType.value !== "NONE" && !a.value.asset_class_code && !classDone.value && (!a.value.property_no || jRegen.value));
async function submitJudge() {
  if (jBusy.value) return;
  if (!jReason.value.trim()) { jError.value = "請填寫改判斷原因"; return; }
  if (needClass.value && !jClass.value) { jError.value = "需要財產編號，請先選擇資產分類碼"; return; }
  jBusy.value = true;
  jError.value = "";
  try {
    let stamp = (classDone.value?.stamp ?? a.value.updated_at) as string;
    if (needClass.value) {
      const r = await api<{ data: { updated_at: string } }>(`general-affairs/equipment/${a.value.id}/asset-class`, { method: "POST", body: JSON.stringify({ asset_class_code: jClass.value, expected_updated_at: stamp }) });
      stamp = r.data.updated_at;
      classDone.value = { stamp, code: jClass.value };
    }
    await api(`general-affairs/equipment/${a.value.id}/judgement`, { method: "POST", body: JSON.stringify({ new_type: jType.value, reason: jReason.value.trim(), regenerate: jRegen.value, expected_updated_at: stamp }) });
    judging.value = false;
    notice.value = `已把判斷改為「${PROPERTY_TYPE_LABELS[jType.value]}」並留下紀錄`;
    events.value = null;
    emit("changed");
  } catch (e) {
    jError.value = (e as Error).message;
    if (classDone.value) { events.value = null; emit("changed"); }
  } finally {
    jBusy.value = false;
  }
}

// ---- 安裝於
const installing = ref(false);
const iSearch = ref("");
const iResults = ref<any[]>([]);
const iPick = ref<{ id: string; name: string; asset_code: string | null } | null>(null);
const iNote = ref("");
const iBusy = ref(false);
const iError = ref("");
function openInstall() { installing.value = true; iSearch.value = ""; iResults.value = []; iPick.value = null; iNote.value = ""; iError.value = ""; }
async function searchHost() {
  iError.value = "";
  const q = iSearch.value.trim();
  if (!q) { iResults.value = []; return; }
  try {
    const r = await api<{ data: any[] }>(`general-affairs/equipment?pageSize=8&search=${encodeURIComponent(q)}`);
    iResults.value = r.data.filter((x) => x.id !== a.value.id);
  } catch (e) {
    iError.value = (e as Error).message;
  }
}
async function submitInstall(detach: boolean) {
  if (iBusy.value) return;
  if (!detach && !iPick.value) { iError.value = "請先搜尋並選擇要安裝在哪一台設備"; return; }
  iBusy.value = true;
  iError.value = "";
  try {
    await api(`general-affairs/equipment/${a.value.id}/install`, { method: "POST", body: JSON.stringify({ installed_in: detach ? null : iPick.value!.id, note: iNote.value.trim() }) });
    installing.value = false;
    notice.value = detach ? "已記錄拆下，這件設備目前不裝在任何主機上" : `已記錄安裝在「${iPick.value!.name}」，財產編號不變`;
    events.value = null;
    emit("changed");
  } catch (e) {
    iError.value = (e as Error).message;
  } finally {
    iBusy.value = false;
  }
}
</script>

<template>
  <section class="pp" aria-label="財產與保管" data-testid="eq-property-panel">
    <h4>財產與保管</h4>
    <p v-if="notice" class="notice success" role="status">{{ notice }}</p>
    <dl class="pp-info">
      <div><dt>品號</dt><dd data-testid="eq-part-code">{{ a.part?.part_code || "—" }}<small v-if="a.part?.legacy_part_code" class="muted">　舊代碼 {{ a.part.legacy_part_code }}</small></dd></div>
      <div><dt>財產編號</dt><dd data-testid="eq-property-no">{{ a.property_no || (a.property_type === "NONE" ? "不編財產編號" : "尚未產生") }}</dd></div>
      <div><dt>財產類別</dt><dd data-testid="eq-property-type">{{ typeLabel }}</dd></div>
      <div><dt>資產分類</dt><dd>{{ a.asset_class ? `${a.asset_class.code} ${a.asset_class.name}` : "—" }}</dd></div>
      <div v-if="showCost !== false && 'acquisition_amount_gross' in a" data-testid="eq-acq-cost"><dt>取得金額（含稅／未稅）</dt><dd>{{ formatMoney(a.acquisition_amount_gross) }} / {{ formatMoney(a.acquisition_amount_net) }}</dd></div>
      <div><dt>耐用年數</dt><dd>{{ a.useful_life_years == null ? "—" : `${Number(a.useful_life_years)} 年` }}</dd></div>
      <div><dt>建檔狀態</dt><dd data-testid="eq-registration">{{ confirmed ? "已建檔確認" : "草稿（確認前可改判斷）" }}</dd></div>
      <div><dt>舊財產編號</dt><dd>{{ a.legacy_property_no || "—" }}</dd></div>
      <div><dt>放置處</dt><dd>{{ holder }}</dd></div>
      <div><dt>保管人</dt><dd data-testid="eq-custodian">{{ custodian }}</dd></div>
      <div class="wide"><dt>安裝於</dt><dd data-testid="eq-installed-in">
        <template v-if="a.installed_in"><a href="#" @click.prevent="openGaPage('ga-equipment', undefined, { search: a.installed_in.asset_code || a.installed_in.name })">{{ a.installed_in.name }}（{{ a.installed_in.asset_code || "尚無資產編號" }}）</a></template>
        <template v-else>未安裝在其他設備上</template>
      </dd></div>
    </dl>
    <div class="pp-actions">
      <button v-if="canProperty && !confirmed" type="button" data-testid="eq-judge-open" @click="openJudge">改判斷</button>
      <button v-if="canManage" type="button" data-testid="eq-install-open" @click="openInstall">安裝於…</button>
    </div>
    <p v-if="canProperty && confirmed" class="muted">這件設備已建檔確認，財產欄位已鎖定；要修改請走異動流程。</p>
    <div class="pp-events">
      <button v-if="events === null" type="button" data-testid="eq-prop-events-load" @click="loadEvents">查看財產紀錄與安裝零件</button>
      <template v-else>
        <h5>財產紀錄</h5>
        <p v-if="!events.length" class="muted">還沒有財產紀錄。</p>
        <ul v-else class="pp-list"><li v-for="e in events" :key="e.id"><strong>{{ EVENT_LABEL[e.event_type] || e.event_type }}</strong> {{ eventText(e) }}　{{ String(e.created_at).slice(0, 10) }} · {{ e.actor_name || "系統" }}<template v-if="e.reason">　原因：{{ e.reason }}</template></li></ul>
        <template v-if="installedHere.length">
          <h5>目前安裝在這台設備上的零件</h5>
          <ul class="pp-list"><li v-for="x in installedHere" :key="x.id">{{ x.name }}（{{ x.asset_code || "尚無資產編號" }}<template v-if="x.property_no">，財產 {{ x.property_no }}</template>）</li></ul>
        </template>
      </template>
      <p v-if="eventsError" class="field-error" role="alert">{{ eventsError }}</p>
    </div>

    <Modal v-if="judging" title="改列帳／列管判斷" :busy="jBusy" @cancel="judging = false">
      <form class="pp-form" @submit.prevent="submitJudge">
        <p>目前：<strong>{{ typeLabel }}</strong>　財產編號：{{ a.property_no || "尚未產生" }}</p>
        <label>改成
          <select v-model="jType" :disabled="jBusy" data-testid="eq-judge-type"><option v-for="(l, k) in PROPERTY_TYPE_LABELS" :key="k" :value="k">{{ l }}</option></select>
        </label>
        <label>原因（必填）<input v-model="jReason" maxlength="200" :disabled="jBusy" data-testid="eq-judge-reason" /></label>
        <p v-if="a.property_no && jType === 'NONE'" class="notice" data-testid="eq-judge-void-note">改成「不編財產編號」時，現有財產編號 {{ a.property_no }} 會一併作廢並留紀錄，設備只保留設備卡號。</p>
        <label v-else-if="a.property_no" class="check-row"><input v-model="jRegen" type="checkbox" :disabled="jBusy" data-testid="eq-judge-regen" /> 重新產生財產編號（舊編號作廢並留紀錄）</label>
        <p v-if="a.property_no && jType !== 'NONE' && !jRegen" class="muted">沒有勾選時，財產編號維持不變，只改類別。</p>
        <label v-if="needClass">資產分類碼（需要財產編號，但這件設備還沒有分類碼）
          <select v-model="jClass" :disabled="jBusy" data-testid="eq-judge-class"><option value="">請選擇</option><option v-for="c in ASSET_CLASSES" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select>
        </label>
        <p v-if="jError" class="field-error" role="alert" data-testid="eq-judge-error">{{ jError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="jBusy" @click="judging = false">取消</button>
          <button type="submit" class="primary" :disabled="jBusy" data-testid="eq-judge-save">{{ jBusy ? "儲存中…" : "確認修改" }}</button>
        </div>
      </form>
    </Modal>

    <Modal v-if="installing" title="安裝於（加購零件換裝）" :busy="iBusy" @cancel="installing = false">
      <form class="pp-form" @submit.prevent="submitInstall(false)">
        <p class="muted">整台電腦算一筆資產，零件不拆開編號。加購的硬碟、SSD 等自己有編號，換裝只記錄「目前裝在哪一台」，財產編號不變。</p>
        <p>目前：{{ a.installed_in ? `${a.installed_in.name}（${a.installed_in.asset_code || "尚無資產編號"}）` : "未安裝在其他設備上" }}</p>
        <div class="pp-search">
          <label class="grow">搜尋主機設備<input v-model="iSearch" type="search" placeholder="名稱、資產編號、財產編號" :disabled="iBusy" data-testid="eq-install-search" @keydown.enter.prevent="searchHost" /></label>
          <button type="button" :disabled="iBusy" @click="searchHost">搜尋</button>
        </div>
        <ul v-if="iResults.length" class="pp-results">
          <li v-for="r in iResults" :key="r.id"><button type="button" :class="{ on: iPick?.id === r.id }" :data-testid="'eq-install-pick-' + r.id" @click="iPick = { id: r.id, name: r.name, asset_code: r.asset_code }">{{ r.name }}（{{ r.asset_code || "尚無資產編號" }}）</button></li>
        </ul>
        <p v-if="iPick" class="notice" role="status">要安裝在：<strong>{{ iPick.name }}</strong></p>
        <label>備註（選填）<input v-model="iNote" maxlength="200" :disabled="iBusy" /></label>
        <p v-if="iError" class="field-error" role="alert" data-testid="eq-install-error">{{ iError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="iBusy" @click="installing = false">取消</button>
          <button v-if="a.installed_in" type="button" :disabled="iBusy" data-testid="eq-install-detach" @click="submitInstall(true)">拆下（不裝在任何設備）</button>
          <button type="submit" class="primary" :disabled="iBusy || !iPick" data-testid="eq-install-save">{{ iBusy ? "儲存中…" : "確認安裝" }}</button>
        </div>
      </form>
    </Modal>
  </section>
</template>

<style scoped>
.pp { margin: 14px 0; padding: 12px; border: 1px solid var(--line); border-radius: 6px; display: grid; gap: 10px; }
.pp h4, .pp h5 { margin: 0; }
.pp-info { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 20px; margin: 0; }
.pp-info div { display: grid; gap: 2px; min-width: 0; }
.pp-info .wide { grid-column: 1 / -1; }
.pp-info dt { font-size: 12px; color: var(--muted); }
.pp-info dd { margin: 0; overflow-wrap: anywhere; }
.pp-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.pp-list { margin: 4px 0 0; padding-left: 18px; display: grid; gap: 6px; font-size: 13px; }
.pp-form { display: grid; gap: 12px; }
.pp-form label { display: grid; gap: 4px; }
.pp-form .check-row { display: flex; align-items: center; gap: 8px; }
.pp-form .check-row input { width: auto; }
.pp-search { display: flex; gap: 8px; align-items: end; }
.pp-results { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.pp-results button { width: 100%; text-align: left; }
.pp-results button.on { border-color: var(--primary); font-weight: 700; }
@media (max-width: 700px) { .pp-info { grid-template-columns: 1fr; } }
</style>
