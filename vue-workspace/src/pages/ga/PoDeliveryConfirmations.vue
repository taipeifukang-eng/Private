<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import GaShell from "../../components/ga/GaShell.vue";
import Modal from "../../components/Modal.vue";
import { openGaPage, useDebounced, useGaGuard, useRefreshOnActivate } from "../../lib/ga";
import {
  confirmersText, loadConfirmers, loadDeliveryList, loadUnits, proxyDeliveries, releaseDelivery, remainingText, saveReceivers, searchUsers,
  type Confirmers, type DeliveryList, type DeliveryRow, type UnitOption,
} from "../../lib/ga-po-delivery";
import type { WorkTab } from "../../stores";

// 待門市確認（總務）：直送門市或部門的到貨，每次到貨每個出貨對象一筆。這裡看全部、超過 5 個工作天由總務「代確認」（原因必填，留紀錄）、
// 處理門市回報的異常（放行會重新倒數 5 個工作天；退貨請接著走作廢進貨或更正驗入），並可為部門指定收貨人。不顯示金額與廠商。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const scope = ref<"OPEN" | "DONE" | "ALL">("OPEN");
const search = ref("");
const debounced = useDebounced(search, 300);
const data = ref<DeliveryList | null>(null);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const busy = ref(false);
const picked = reactive<Record<string, boolean>>({});
let seq = 0;

const rows = computed<DeliveryRow[]>(() => data.value?.rows || []);
const proxyable = computed(() => rows.value.filter((r) => r.can_proxy));
const pickedIds = computed(() => proxyable.value.filter((r) => picked[r.id]).map((r) => r.id));
const missingYears = computed(() => data.value?.calendar_years_missing || []);

async function load() {
  if (!allowed.value) return;
  const n = (seq += 1);
  loading.value = true;
  error.value = "";
  try {
    const d = await loadDeliveryList(scope.value, debounced.value.trim());
    if (n !== seq) return;
    data.value = d;
    for (const k of Object.keys(picked)) if (!d.rows.some((r) => r.id === k && r.can_proxy)) delete picked[k];
  } catch (e) {
    if (n === seq) { data.value = null; error.value = (e as Error).message; }
  } finally {
    if (n === seq) loading.value = false;
  }
}
onMounted(() => { void load(); });
onBeforeUnmount(() => { seq += 1; });
useRefreshOnActivate(props.tab, load);
function setScope(s: "OPEN" | "DONE" | "ALL") { scope.value = s; notice.value = ""; void load(); }
let timer: ReturnType<typeof setTimeout> | undefined;
function onSearch() { clearTimeout(timer); timer = setTimeout(() => void load(), 350); }

// ---- 代確認
const proxyOpen = ref(false);
const proxyReason = ref("");
const proxyError = ref("");
function openProxy() { if (!pickedIds.value.length) return; proxyReason.value = ""; proxyError.value = ""; proxyOpen.value = true; }
async function submitProxy() {
  if (busy.value) return;
  proxyError.value = "";
  if (!proxyReason.value.trim()) { proxyError.value = "代確認必須填寫原因（例如：已電話向店長確認貨已收到）。"; return; }
  busy.value = true;
  try {
    const r = await proxyDeliveries(pickedIds.value, proxyReason.value.trim());
    const bad = r.results.filter((x) => !x.ok);
    notice.value = `已代確認 ${r.confirmed} 筆，門市端會顯示「總務代確認」。` + (bad.length ? `另有 ${bad.length} 筆沒有處理：${bad.map((x) => x.error).join("；")}` : "");
    proxyOpen.value = false;
    window.dispatchEvent(new Event("ga-data-changed"));
    await load();
  } catch (e) {
    proxyError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

// ---- 處理異常
const relRow = ref<DeliveryRow | null>(null);
const relAction = ref<"RELEASE" | "RETURN">("RELEASE");
const relNote = ref("");
const relError = ref("");
function openRelease(r: DeliveryRow) { relRow.value = r; relAction.value = "RELEASE"; relNote.value = ""; relError.value = ""; }
async function submitRelease() {
  if (busy.value || !relRow.value) return;
  relError.value = "";
  if (relAction.value === "RETURN" && !relNote.value.trim()) { relError.value = "退貨請寫下處理說明（例如：已通知廠商退貨，待作廢進貨）。"; return; }
  busy.value = true;
  try {
    await releaseDelivery(relRow.value.id, relAction.value, relNote.value);
    notice.value = relAction.value === "RELEASE" ? "已放行，這批回到待確認並重新倒數 5 個工作天。" : "已記錄退貨處理；請接著到採購單作廢進貨或更正驗入。";
    relRow.value = null;
    window.dispatchEvent(new Event("ga-data-changed"));
    await load();
  } catch (e) {
    relError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

// ---- 部門收貨人
const recvOpen = ref(false);
const units = ref<UnitOption[]>([]);
const unitId = ref("");
const confirmers = ref<Confirmers | null>(null);
const recvIds = ref<Array<{ user_id: string; name: string }>>([]);
const userQ = ref("");
const userRows = ref<Array<{ user_id: string; name: string; employee_code: string | null; job_title: string | null }>>([]);
const recvError = ref("");
const recvBusy = ref(false);
const debouncedUser = useDebounced(userQ, 300);
async function openReceivers() {
  recvOpen.value = true; recvError.value = ""; unitId.value = ""; confirmers.value = null; recvIds.value = [];
  try { units.value = await loadUnits(); } catch (e) { recvError.value = (e as Error).message; }
}
async function onUnit() {
  confirmers.value = null; recvIds.value = [];
  if (!unitId.value) return;
  try {
    confirmers.value = await loadConfirmers(unitId.value);
    recvIds.value = confirmers.value.receivers.map((x) => ({ ...x }));
  } catch (e) { recvError.value = (e as Error).message; }
}
let userSeq = 0;
async function findUsers() {
  const q = debouncedUser.value.trim();
  const n = (userSeq += 1);
  if (!q) { userRows.value = []; return; }
  try { const r = await searchUsers(q); if (n === userSeq) userRows.value = r; } catch { if (n === userSeq) userRows.value = []; }
}

watch(debouncedUser, () => void findUsers());
function addUser(u: { user_id: string; name: string }) {
  if (!recvIds.value.some((x) => x.user_id === u.user_id)) recvIds.value.push({ user_id: u.user_id, name: u.name });
  userQ.value = ""; userRows.value = [];
}
async function submitReceivers() {
  if (recvBusy.value || !unitId.value) return;
  recvBusy.value = true; recvError.value = "";
  try {
    confirmers.value = await saveReceivers(unitId.value, recvIds.value.map((x) => x.user_id));
    recvIds.value = confirmers.value.receivers.map((x) => ({ ...x }));
    notice.value = "已更新部門收貨人。";
  } catch (e) { recvError.value = (e as Error).message; } finally { recvBusy.value = false; }
}
const day = (s: string) => String(s || "").slice(0, 10);
const statusClass = (r: DeliveryRow) => (r.status === "REPORTED" ? "warn" : r.proxy_due ? "late" : "");
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 作業管理</p>
      <h1>待門市確認</h1>
      <p class="muted">直送門市或部門的到貨，每次到貨、每個出貨對象一筆。到貨日次一個工作天起算 5 個工作天，超過後可由總務代確認；門市回報異常的，倒數暫停，等總務處理。</p>
    </div>
    <div v-if="data?.can_manage" class="pd-head-actions">
      <button type="button" data-testid="pdc-receivers" @click="openReceivers">部門收貨人設定</button>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '作業管理', '待門市確認']">
    <p v-if="missingYears.length" class="notice warn" role="status" data-testid="pdc-calendar-missing">{{ missingYears.join("、") }} 年的假日年曆還沒匯入並發布，5 個工作天目前只扣週六日，到期日可能偏早。請先到組織行事曆匯入並發布假日。</p>
    <div v-if="data" class="pdc-summary" data-testid="pdc-summary">
      <span>待處理 <strong data-testid="pdc-open">{{ data.summary.open }}</strong></span>
      <span>可代確認 <strong data-testid="pdc-due">{{ data.summary.proxy_due }}</strong></span>
      <span>異常保留 <strong data-testid="pdc-reported">{{ data.summary.reported }}</strong></span>
    </div>
    <div class="pdc-tools">
      <div class="pdc-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="scope === 'OPEN'" :class="{ on: scope === 'OPEN' }" data-testid="pdc-tab-open" @click="setScope('OPEN')">待處理</button>
        <button type="button" role="tab" :aria-selected="scope === 'DONE'" :class="{ on: scope === 'DONE' }" data-testid="pdc-tab-done" @click="setScope('DONE')">已完成</button>
        <button type="button" role="tab" :aria-selected="scope === 'ALL'" :class="{ on: scope === 'ALL' }" data-testid="pdc-tab-all" @click="setScope('ALL')">全部</button>
      </div>
      <input v-model="search" type="search" placeholder="搜尋採購單號" aria-label="搜尋採購單號" data-testid="pdc-search" @input="onSearch" />
      <button v-if="data?.can_manage" type="button" class="primary" :disabled="!pickedIds.length" data-testid="pdc-proxy" @click="openProxy">總務代確認（已選 {{ pickedIds.length }} 筆）</button>
    </div>
    <p v-if="loading" role="status">載入中…</p>
    <p v-if="error" class="notice error" role="alert" data-testid="pdc-error">{{ error }}<button type="button" @click="load">重新載入</button></p>
    <p v-if="notice" class="notice success" role="status" data-testid="pdc-notice">{{ notice }}</p>
    <p v-if="!loading && data && !rows.length" class="muted" data-testid="pdc-empty">沒有符合的資料。</p>

    <div v-if="rows.length" class="table-scroll">
      <table data-testid="pdc-table">
        <thead><tr><th></th><th>狀態</th><th>採購單</th><th>送往</th><th>到貨日</th><th>期限／剩餘</th><th>內容</th><th>處理</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" :class="statusClass(r)" data-testid="pdc-row">
            <td><input v-if="r.can_proxy" v-model="picked[r.id]" type="checkbox" :aria-label="'勾選 ' + r.po_no" :data-testid="'pdc-check-' + r.id" /></td>
            <td data-testid="pdc-status">{{ r.status_label }}<small v-if="r.store_closed" class="muted">　已閉店</small></td>
            <td><button type="button" class="link" :data-testid="'pdc-po-' + r.id" @click="openGaPage('ga-purchase-orders')">{{ r.po_no }}</button></td>
            <td>{{ r.dest_label }}</td>
            <td>{{ day(r.arrived_on) }}</td>
            <td>{{ r.status === "PENDING" ? day(r.due_on) + "：" : "" }}{{ remainingText(r) }}<small v-if="r.calendar_missing && r.status === 'PENDING'" class="muted">　（年曆未匯入）</small></td>
            <td>
              <span v-for="(it, i) in r.items" :key="i">{{ it.item_name }} × {{ it.qty }}{{ i < r.items.length - 1 ? "、" : "" }}</span>
              <p v-if="r.status === 'REPORTED'" class="muted" data-testid="pdc-report-text">異常：{{ r.report_text }}</p>
              <p v-if="r.status === 'PROXY_CONFIRMED'" class="muted">{{ r.proxy_by_name }} 代確認：{{ r.proxy_reason }}</p>
              <p v-else-if="r.status === 'CONFIRMED' && r.confirmed_by_name" class="muted">{{ r.confirmed_by_name }} 確認</p>
            </td>
            <td><button v-if="r.can_release" type="button" :data-testid="'pdc-release-' + r.id" @click="openRelease(r)">處理異常</button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal v-if="proxyOpen" title="總務代確認" :busy="busy" @cancel="proxyOpen = false">
      <form class="pdc-form" data-testid="pdc-proxy-form" @submit.prevent="submitProxy">
        <p>要代 {{ pickedIds.length }} 筆到貨確認收貨。代確認會寫入操作紀錄，門市端會顯示「總務代確認」。</p>
        <label>原因（必填）<textarea v-model="proxyReason" rows="3" maxlength="200" data-testid="pdc-proxy-reason" /></label>
        <p v-if="proxyError" class="field-error" role="alert" data-testid="pdc-proxy-error">{{ proxyError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="proxyOpen = false">取消</button>
          <button type="submit" class="primary" :disabled="busy" data-testid="pdc-proxy-submit">{{ busy ? "處理中…" : "確認代確認" }}</button>
        </div>
      </form>
    </Modal>

    <Modal v-if="relRow" :title="'處理異常　' + relRow.po_no" :busy="busy" @cancel="relRow = null">
      <form class="pdc-form" data-testid="pdc-release-form" @submit.prevent="submitRelease">
        <p><strong>{{ relRow.dest_label }}</strong> 回報：{{ relRow.report_text }}</p>
        <fieldset>
          <legend>處理方式</legend>
          <label class="row"><input v-model="relAction" type="radio" value="RELEASE" data-testid="pdc-rel-release" /> 放行：問題已處理，回到待確認並重新倒數 5 個工作天</label>
          <label class="row"><input v-model="relAction" type="radio" value="RETURN" data-testid="pdc-rel-return" /> 退貨：貨退回廠商（請接著到採購單作廢進貨或更正驗入）</label>
        </fieldset>
        <label>處理說明{{ relAction === "RETURN" ? "（必填）" : "（選填）" }}<textarea v-model="relNote" rows="3" maxlength="200" data-testid="pdc-rel-note" /></label>
        <p v-if="relError" class="field-error" role="alert" data-testid="pdc-rel-error">{{ relError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="relRow = null">取消</button>
          <button type="submit" class="primary" :disabled="busy" data-testid="pdc-rel-submit">{{ busy ? "處理中…" : "送出" }}</button>
        </div>
      </form>
    </Modal>

    <Modal v-if="recvOpen" title="部門收貨人設定" :busy="recvBusy" @cancel="recvOpen = false">
      <div class="pdc-form" data-testid="pdc-recv">
        <p class="muted">送到總部部門的貨，由該部門主管確認；可以另外指定一位或幾位收貨人（代理人）代為確認。沒有主管也沒有收貨人的部門，只能由總務在 5 個工作天後代確認。</p>
        <label>部門
          <select v-model="unitId" data-testid="pdc-recv-unit" @change="onUnit">
            <option value="">（請選擇部門）</option>
            <option v-for="u in units" :key="u.id" :value="u.id">{{ u.name }}</option>
          </select>
        </label>
        <template v-if="unitId && confirmers">
          <p class="muted" data-testid="pdc-recv-now">目前：{{ confirmersText(confirmers) }}</p>
          <label>新增收貨人（輸入姓名或員編）<input v-model="userQ" type="search" data-testid="pdc-recv-search" /></label>
          <ul v-if="userRows.length" class="pdc-users" data-testid="pdc-recv-results">
            <li v-for="u in userRows" :key="u.user_id"><button type="button" class="link" :data-testid="'pdc-recv-add-' + u.user_id" @click="addUser(u)">{{ u.name }}{{ u.employee_code ? `（${u.employee_code}）` : "" }}{{ u.job_title ? " " + u.job_title : "" }}</button></li>
          </ul>
          <ul class="pdc-users" data-testid="pdc-recv-list">
            <li v-for="x in recvIds" :key="x.user_id">{{ x.name }}　<button type="button" class="link" @click="recvIds = recvIds.filter((y) => y.user_id !== x.user_id)">移除</button></li>
            <li v-if="!recvIds.length" class="muted">尚未指定收貨人</li>
          </ul>
        </template>
        <p v-if="recvError" class="field-error" role="alert" data-testid="pdc-recv-error">{{ recvError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="recvBusy" @click="recvOpen = false">關閉</button>
          <button type="button" class="primary" :disabled="recvBusy || !unitId" data-testid="pdc-recv-save" @click="submitReceivers">{{ recvBusy ? "儲存中…" : "儲存收貨人" }}</button>
        </div>
      </div>
    </Modal>
  </GaShell>
</template>

<style scoped>
.pdc-summary { display: flex; flex-wrap: wrap; gap: 16px; margin-bottom: 10px; }
.pdc-tools { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 10px; }
.pdc-tabs { display: flex; gap: 6px; }
.pdc-tabs button { min-height: 36px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); }
.pdc-tabs button.on { background: var(--primary); color: #fff; border-color: var(--primary); }
.pdc-tools input[type="search"] { min-width: 180px; }
tr.warn td { background: rgba(201, 137, 43, 0.12); }
tr.late td { background: rgba(179, 38, 30, 0.08); }
td p { margin: 2px 0 0; overflow-wrap: anywhere; }
.pdc-form { display: grid; gap: 10px; min-width: 0; }
.pdc-form label { display: grid; gap: 4px; min-width: 0; }
.pdc-form label.row { display: flex; gap: 8px; align-items: flex-start; }
.pdc-form textarea { width: 100%; box-sizing: border-box; }
.pdc-form fieldset { border: 1px solid var(--line); border-radius: 8px; display: grid; gap: 6px; }
.pdc-users { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
button.link { border: 0; background: transparent; color: var(--primary); text-decoration: underline; min-height: 30px; padding: 0 6px; text-align: left; }
@media (max-width: 700px) { .dialog-actions button, .pdc-tools button { min-height: 44px; } }
</style>
