<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import GaShell from "../../components/ga/GaShell.vue";
import { useGaGuard, useRefreshOnActivate } from "../../lib/ga";
import { confirmDeliveries, loadDeliveryList, remainingText, reportDelivery, type DeliveryList, type DeliveryRow } from "../../lib/ga-po-delivery";
import type { WorkTab } from "../../stores";

// 待收貨（店長與部門確認人，手機可用）：總務登錄直送門市／部門的到貨後，這裡會出現「待確認」。可一次勾選多筆「確認收貨」（備註選填），
// 有短少或破損改按「回報異常」（說明必填，倒數暫停、總務會處理）。只顯示單號、品名、數量、到貨日與剩餘工作天，不顯示金額與廠商。
// 5 個工作天沒人確認，總務會代確認，這裡會標示「總務代確認」。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const scope = ref<"OPEN" | "DONE">("OPEN");
const data = ref<DeliveryList | null>(null);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const busy = ref(false);
const picked = reactive<Record<string, boolean>>({});
const note = ref("");
const reportFor = ref("");
const reportText = ref("");
const reportError = ref("");
const reportForm = ref<HTMLFormElement[]>([]); // v-for 內的 ref 是陣列；同時最多只有一張表單
let seq = 0;

const rows = computed<DeliveryRow[]>(() => data.value?.rows || []);
const confirmable = computed(() => rows.value.filter((r) => r.can_confirm));
const pickedIds = computed(() => confirmable.value.filter((r) => picked[r.id]).map((r) => r.id));
// 底部確認列是 sticky，回報異常表單展開時會蓋住「送出異常回報」，所以展開時先收起（勾選與備註保留）。
const showBar = computed(() => scope.value === "OPEN" && confirmable.value.length > 0 && !reportFor.value);
// 切換分頁或重載後那一列不見了，要收掉表單狀態，否則底部列會一直不出現。
// 載入失敗（data 為 null）不算，重新載入成功後表單與已打的說明要回來。
watch(rows, (list) => { if (data.value && reportFor.value && !list.some((r) => r.id === reportFor.value && r.can_report)) reportFor.value = ""; });

async function load() {
  if (!allowed.value) return;
  const n = (seq += 1);
  loading.value = true;
  error.value = "";
  try {
    const d = await loadDeliveryList(scope.value);
    if (n !== seq) return;
    data.value = d;
    for (const k of Object.keys(picked)) if (!d.rows.some((r) => r.id === k && r.can_confirm)) delete picked[k];
  } catch (e) {
    if (n === seq) { data.value = null; error.value = (e as Error).message; }
  } finally {
    if (n === seq) loading.value = false;
  }
}
onMounted(() => { void load(); });
onBeforeUnmount(() => { seq += 1; });
useRefreshOnActivate(props.tab, load);
function setScope(s: "OPEN" | "DONE") { scope.value = s; notice.value = ""; void load(); }
function toggleAll(on: boolean) { for (const r of confirmable.value) picked[r.id] = on; }

async function confirm() {
  if (busy.value || !pickedIds.value.length) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const r = await confirmDeliveries(pickedIds.value, note.value);
    const bad = r.results.filter((x) => !x.ok);
    notice.value = `已確認收貨 ${r.confirmed} 筆。` + (bad.length ? `另有 ${bad.length} 筆沒有處理：${bad.map((x) => x.error).join("；")}` : "");
    note.value = "";
    window.dispatchEvent(new Event("ga-data-changed"));
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
async function openReport(id: string) {
  reportFor.value = id;
  reportText.value = "";
  reportError.value = "";
  await nextTick();
  const form = reportForm.value[0];
  form?.querySelector("textarea")?.focus({ preventScroll: true });
  form?.scrollIntoView({ block: "center" });
}
async function submitReport() {
  if (busy.value) return;
  reportError.value = "";
  if (!reportText.value.trim()) { reportError.value = "請寫下短少、破損或其他狀況，總務才知道怎麼處理。"; return; }
  busy.value = true;
  try {
    await reportDelivery(reportFor.value, reportText.value.trim());
    notice.value = "已回報異常，總務會處理；處理完成前這批設備先保留，倒數暫停。";
    reportFor.value = "";
    window.dispatchEvent(new Event("ga-data-changed"));
    await load();
  } catch (e) {
    reportError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const dayText = (s: string) => String(s || "").slice(0, 10);
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 作業管理</p>
      <h1>待收貨</h1>
      <p class="muted">總務登錄到貨後，貨到門市（或部門）要在 5 個工作天內確認。東西都到了就勾選後按「確認收貨」；有短少或破損請按「回報異常」。</p>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '作業管理', '待收貨']">
    <div class="pr-tabs" role="tablist">
      <button type="button" role="tab" :aria-selected="scope === 'OPEN'" :class="{ on: scope === 'OPEN' }" data-testid="pr-tab-open" @click="setScope('OPEN')">待處理</button>
      <button type="button" role="tab" :aria-selected="scope === 'DONE'" :class="{ on: scope === 'DONE' }" data-testid="pr-tab-done" @click="setScope('DONE')">已完成</button>
    </div>
    <p v-if="loading" role="status">載入中…</p>
    <p v-if="error" class="notice error" role="alert" data-testid="pr-error">{{ error }}<button type="button" @click="load">重新載入</button></p>
    <p v-if="notice" class="notice success" role="status" data-testid="pr-notice">{{ notice }}</p>

    <p v-if="!loading && data && !rows.length" class="muted" data-testid="pr-empty">{{ scope === "OPEN" ? "目前沒有待確認的到貨。" : "最近沒有已完成的紀錄。" }}</p>

    <label v-if="scope === 'OPEN' && confirmable.length > 1" class="pr-all"><input type="checkbox" :checked="pickedIds.length === confirmable.length" data-testid="pr-all" @change="toggleAll(($event.target as HTMLInputElement).checked)" /> 全選（{{ confirmable.length }} 筆）</label>
    <ul class="pr-list" :class="{ 'has-bar': showBar }" aria-label="待收貨清單">
      <li v-for="r in rows" :key="r.id" class="pr-row" :class="{ reported: r.status === 'REPORTED' }" data-testid="pr-row">
        <div class="pr-head">
          <label v-if="r.can_confirm" class="pr-pick"><input v-model="picked[r.id]" type="checkbox" :data-testid="'pr-check-' + r.id" /><span class="sr-only">勾選 {{ r.po_no }}</span></label>
          <div class="pr-title">
            <strong class="pr-po" data-testid="pr-po">{{ r.po_no }}</strong>
            <span class="muted pr-dest" data-testid="pr-dest" :title="r.dest_label">送 {{ r.dest_label }}</span>
            <span class="muted pr-arrived">到貨 {{ dayText(r.arrived_on) }}</span>
          </div>
          <span class="pr-status" :data-status="r.status" data-testid="pr-status">{{ r.status_label }}</span>
        </div>
        <p v-if="r.status === 'PENDING' || r.status === 'REPORTED'" class="pr-remain" :class="{ late: r.proxy_due }" data-testid="pr-remaining">{{ remainingText(r) }}<template v-if="r.status === 'PENDING'">（期限 {{ dayText(r.due_on) }}）</template></p>
        <ul class="pr-items">
          <li v-for="(it, i) in r.items" :key="i" data-testid="pr-item">{{ it.item_name }} × {{ it.qty }}<small v-if="it.asset_codes?.length" class="muted">　{{ it.asset_codes.slice(0, 3).join("、") }}{{ it.asset_codes.length > 3 ? "…" : "" }}</small></li>
        </ul>
        <p v-if="r.status === 'REPORTED'" class="muted" data-testid="pr-report-text">異常說明：{{ r.report_text }}</p>
        <p v-if="r.status === 'PROXY_CONFIRMED'" class="muted" data-testid="pr-proxy">總務代確認（{{ r.proxy_by_name || "總務" }}）：{{ r.proxy_reason }}</p>
        <p v-if="r.status === 'CONFIRMED' && r.confirmed_by_name" class="muted">{{ r.confirmed_by_name }} 已確認</p>
        <div v-if="r.can_report" class="pr-actions">
          <button type="button" :disabled="busy" :data-testid="'pr-report-' + r.id" @click="openReport(r.id)">回報異常</button>
        </div>
        <form v-if="reportFor === r.id" ref="reportForm" class="pr-report" :data-testid="'pr-report-form-' + r.id" @submit.prevent="submitReport">
          <label>異常說明（必填）<textarea v-model="reportText" rows="3" maxlength="500" data-testid="pr-report-text-input" placeholder="例如：少 1 台、外箱破損" /></label>
          <p v-if="reportError" class="field-error" role="alert" data-testid="pr-report-error">{{ reportError }}</p>
          <div class="pr-actions">
            <button type="button" :disabled="busy" @click="reportFor = ''">取消</button>
            <button type="submit" class="primary" :disabled="busy" data-testid="pr-report-submit">送出異常回報</button>
          </div>
        </form>
      </li>
    </ul>

    <div v-if="showBar" class="pr-bar" data-testid="pr-bar">
      <label>備註（選填）<input v-model="note" maxlength="200" data-testid="pr-note" placeholder="例如：已貼好標籤" /></label>
      <button type="button" class="primary" :disabled="busy || !pickedIds.length" data-testid="pr-confirm" @click="confirm">{{ busy ? "處理中…" : `確認收貨（已選 ${pickedIds.length} 筆）` }}</button>
    </div>
  </GaShell>
</template>

<style scoped>
.pr-tabs { display: flex; gap: 8px; margin-bottom: 10px; }
.pr-tabs button { min-height: 40px; padding: 0 16px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); }
.pr-tabs button.on { background: var(--primary); color: #fff; border-color: var(--primary); }
.pr-list { list-style: none; margin: 0; padding: 0 0 8px; display: grid; gap: 10px; min-width: 0; }
.pr-row { border: 1px solid var(--line); border-radius: 10px; padding: 12px; display: grid; gap: 8px; background: var(--surface); min-width: 0; }
.pr-row.reported { border-color: #c9892b; }
.pr-head { display: flex; gap: 10px; align-items: center; min-width: 0; }
.pr-title { flex: 1 1 auto; min-width: 0; display: grid; gap: 2px; }
.pr-po { overflow-wrap: anywhere; }
.pr-dest { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.pr-arrived { white-space: nowrap; }
.pr-list.has-bar { padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px)); }
.pr-pick { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; flex: 0 0 auto; }
.pr-pick input { width: 22px; height: 22px; }
.pr-status { font-size: 13px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--line); white-space: nowrap; }
.pr-status[data-status="REPORTED"] { border-color: #c9892b; }
.pr-remain { margin: 0; font-weight: 600; }
.pr-remain.late { color: #b3261e; }
.pr-items { margin: 0; padding-left: 18px; display: grid; gap: 2px; overflow-wrap: anywhere; }
.pr-row p { margin: 0; overflow-wrap: anywhere; }
.pr-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.pr-actions button { min-height: 44px; }
.pr-report { display: grid; gap: 8px; border-top: 1px dashed var(--line); padding-top: 8px; }
.pr-report label, .pr-bar label { display: grid; gap: 4px; min-width: 0; }
.pr-report textarea, .pr-bar input { width: 100%; box-sizing: border-box; }
.pr-all { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; min-height: 44px; }
.pr-bar { position: sticky; bottom: env(safe-area-inset-bottom, 0px); z-index: 2; display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.08); }
.pr-bar button { min-height: 48px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
