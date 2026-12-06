<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import SignatureInput from "../SignatureInput.vue";
import EmployeePicker from "./EmployeePicker.vue";
import CustodyPrintSheet from "./CustodyPrintSheet.vue";
import HandoverStatusBadge from "./HandoverStatusBadge.vue";
import { openGaPage } from "../../lib/ga";
import { formatDateTime } from "../../lib/ga-transfers";
import { HANDOVER_EVENT_LABEL, CUSTODY_EVENT_LABEL, SIGN_METHOD_LABEL, itemSpec, type CustodyDetail, type EmployeeOption } from "../../lib/ga-handovers";

// 人員設備交接單：設備清單、接手人、列印（含簽名欄）或電子簽名／登記紙本已簽、結案（有接手人轉保管人；沒有則轉總務暫管清單）、取消。
const props = defineProps<{ id: string }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const d = ref<CustodyDetail | null>(null);
const loading = ref(true);
const error = ref("");
const busy = ref(false);
const receiver = ref<EmployeeOption | null>(null);
const itemNotes = ref<Record<string, string>>({});
const note = ref("");
const dirty = ref(false);
const signature = ref("");
const mode = ref<"view" | "close" | "cancel" | "sign">("view");
const reason = ref("");
const notice = ref("");

async function load() {
  loading.value = true;
  try {
    const r = (await api<{ data: CustodyDetail }>(`general-affairs/custody-handovers/${props.id}`)).data;
    d.value = r;
    receiver.value = r.receiver_employee_id ? { id: r.receiver_employee_id, employee_code: null, employee_name: r.receiver_name || "", position: null } : null;
    itemNotes.value = Object.fromEntries(r.items.map((i) => [i.id, i.note || ""]));
    note.value = r.note || "";
    dirty.value = false;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const outcomeText = computed(() => (receiver.value ? `結案時，這些設備的保管人會轉給 ${receiver.value.employee_name}。` : "沒有接手人：結案時設備會轉成一份「總務暫管清單」（保留原部門、職位與原保管人），新人到職時再整份轉給他。"));
const savedReceiverDiffers = computed(() => (d.value?.receiver_employee_id || null) !== (receiver.value?.id || null));

async function run<T>(fn: () => Promise<T>, after?: () => void) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await fn();
    after?.();
    emit("changed");
    await load();
  } catch (e) {
    error.value = (e as Error).message;
    if ((e as { status?: number }).status === 409) { emit("changed"); await load(); }
  } finally {
    busy.value = false;
  }
}
const post = (path: string, payload: unknown) => api(`general-affairs/custody-handovers/${props.id}${path}`, { method: "POST", body: JSON.stringify(payload) });
function save() {
  return run(() => api(`general-affairs/custody-handovers/${props.id}`, {
    method: "PATCH",
    body: JSON.stringify({ receiver_employee_id: receiver.value?.id || null, note: note.value.trim() || null, item_notes: d.value!.items.map((i) => ({ item_id: i.id, note: itemNotes.value[i.id] || "" })) }),
  }), () => { notice.value = "已儲存"; });
}
const signElectronic = () => run(() => post("/sign", { method: "ELECTRONIC", signature: signature.value }), () => { mode.value = "view"; notice.value = "已完成電子簽名，可以結案了"; });
const signPaper = () => run(() => post("/sign", { method: "PAPER" }), () => { mode.value = "view"; notice.value = "已登記紙本簽名，可以結案了"; });
const closeOrder = () => run(() => post("/close", {}), () => { mode.value = "view"; notice.value = "已結案"; });
function cancelOrder() {
  if (!reason.value.trim()) { error.value = "取消交接單必須寫明原因"; return; }
  return run(() => post("/cancel", { reason: reason.value.trim() }), () => { mode.value = "view"; });
}
async function doClose() {
  // 先把畫面上改過的接手人存起來，再結案（避免結案用到舊的接手人）。
  if (dirty.value || savedReceiverDiffers.value) {
    try {
      await api(`general-affairs/custody-handovers/${props.id}`, { method: "PATCH", body: JSON.stringify({ receiver_employee_id: receiver.value?.id || null, note: note.value.trim() || null, item_notes: d.value!.items.map((i) => ({ item_id: i.id, note: itemNotes.value[i.id] || "" })) }) });
    } catch (e) {
      error.value = (e as Error).message;
      return;
    }
  }
  await closeOrder();
}
function print() { window.print(); }
function openHolding() {
  if (d.value?.holding) { emit("close"); openGaPage("ga-custody-holding", undefined, { holdingId: d.value.holding.id }); }
}
</script>

<template>
  <Modal title="人員設備交接單" wide :busy="busy" @cancel="emit('close')">
    <p v-if="loading && !d" class="muted" role="status">載入中…</p>
    <p v-if="error" class="notice error" role="alert" data-testid="custody-error">{{ error }}</p>
    <p v-if="notice" class="notice success" role="status" data-testid="custody-notice">{{ notice }}</p>
    <template v-if="d">
      <dl class="info" data-testid="custody-detail">
        <div><dt>單號</dt><dd>{{ d.handover_no }}</dd></div>
        <div><dt>狀態</dt><dd><HandoverStatusBadge :status="d.status" /></dd></div>
        <div><dt>交出人員</dt><dd>{{ d.employee_name }} <small class="muted">{{ d.employee_code || "" }}</small></dd></div>
        <div><dt>原部門／職位</dt><dd>{{ d.department_name || "—" }} ／ {{ d.position || "—" }}</dd></div>
        <div><dt>交接原因</dt><dd>{{ d.reason_label }}</dd></div>
        <div><dt>簽名</dt><dd>{{ d.signed_at ? SIGN_METHOD_LABEL[d.sign_method || ""] + "（" + formatDateTime(d.signed_at) + "）" : "尚未簽名" }}</dd></div>
        <div v-if="d.status === 'CLOSED'" class="wide"><dt>結果</dt><dd>{{ d.outcome_label }}（轉移 {{ d.moved_count ?? 0 }} 件<template v-if="d.skipped_count">，略過 {{ d.skipped_count }} 件（保管人已被其他流程變更）</template>）<template v-if="d.receiver_name">　接手人：{{ d.receiver_name }}</template>
          <button v-if="d.holding" type="button" class="link" data-testid="custody-open-holding" @click="openHolding">到總務暫管清單 {{ d.holding.holding_no }}</button></dd></div>
        <div v-if="d.status === 'CANCELED'" class="wide"><dt>取消</dt><dd>{{ d.canceled_by_name }} · {{ formatDateTime(d.canceled_at) }}　原因：{{ d.canceled_reason }}</dd></div>
      </dl>

      <section v-if="d.canEdit" class="block">
        <EmployeePicker v-model="receiver" label="接手人（選填）" :exclude="d.employee_id" @update:model-value="dirty = true" />
        <p class="muted" role="note">{{ outcomeText }}</p>
        <label class="field">備註<textarea v-model="note" rows="2" maxlength="500" @input="dirty = true" /></label>
      </section>
      <p v-else-if="d.receiver_name && d.status !== 'CLOSED'" class="muted">接手人：{{ d.receiver_name }}</p>

      <h4>保管中的設備（{{ d.items.length }} 件）</h4>
      <div class="table-wrap">
        <table class="grid-table">
          <caption class="sr-only">交接設備清單</caption>
          <thead><tr><th>設備</th><th>設備卡號／財產編號</th><th>使用單位／位置</th><th>註記</th></tr></thead>
          <tbody>
            <tr v-for="i in d.items" :key="i.id" data-testid="custody-item">
              <td><strong>{{ i.name }}</strong><br /><small class="muted">{{ itemSpec(i) }}</small></td>
              <td>{{ i.asset_code || "尚無編號" }}<br /><small class="muted">{{ i.property_no || "" }}</small></td>
              <td>{{ i.use_department_name || i.location_name || "—" }}</td>
              <td><input v-if="d.canEdit" v-model="itemNotes[i.id]" maxlength="300" placeholder="例如：配件不齊" :aria-label="i.name + '註記'" @input="dirty = true" /><template v-else>{{ i.note || "" }}</template></td>
            </tr>
          </tbody>
        </table>
      </div>

      <section v-if="d.signature" class="sig"><h4>簽名</h4><img :src="d.signature" alt="交出人簽名" /></section>

      <p v-if="d.closeProblem && d.status === 'OPEN'" class="notice" role="note" data-testid="custody-close-problem">{{ d.closeProblem }}</p>

      <ol class="events"><li v-for="e in d.events" :key="e.id"><strong>{{ HANDOVER_EVENT_LABEL[e.event_type] || CUSTODY_EVENT_LABEL[e.event_type] || e.event_type }}</strong> · {{ e.actor_name || "系統" }} · {{ formatDateTime(e.created_at) }}<template v-if="e.note"> · <small class="muted">{{ e.note }}</small></template></li></ol>

      <div class="dialog-actions">
        <button type="button" @click="emit('close')">關閉</button>
        <button type="button" data-testid="custody-print" @click="print">列印（含簽名欄）</button>
        <button v-if="d.canEdit" type="button" :disabled="busy || (!dirty && !savedReceiverDiffers)" data-testid="custody-save" @click="save">儲存修改</button>
        <button v-if="d.canCancel" type="button" data-testid="custody-cancel" @click="mode = 'cancel'; reason = ''; error = ''">取消交接單</button>
        <button v-if="d.canSign" type="button" data-testid="custody-sign" @click="mode = 'sign'; signature = ''; error = ''">簽名</button>
        <button v-if="d.canClose" type="button" class="primary" :disabled="busy" data-testid="custody-close" @click="mode = 'close'; error = ''">結案</button>
      </div>
    </template>

    <Modal v-if="mode === 'sign'" title="交出人簽名" :busy="busy" @cancel="mode = 'view'">
      <p class="muted">請交出設備的人員直接在這個畫面簽名；如果已經列印紙本請對方簽好，改按「登記紙本已簽」。</p>
      <SignatureInput v-model="signature" label="交出人簽名" :disabled="busy" />
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="mode = 'view'">返回</button>
        <button type="button" :disabled="busy" data-testid="custody-sign-paper" @click="signPaper">登記紙本已簽</button>
        <button type="button" class="primary" :disabled="busy || !signature" data-testid="custody-sign-electronic" @click="signElectronic">確認電子簽名</button>
      </div>
    </Modal>
    <Modal v-if="mode === 'close'" title="確認結案" :busy="busy" @cancel="mode = 'view'">
      <p>{{ outcomeText }}</p>
      <p class="muted">結案後不能修改；設備的保管人立即更新並留下紀錄。</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="mode = 'view'">返回</button>
        <button type="button" class="primary" :disabled="busy" data-testid="custody-close-ok" @click="doClose">{{ busy ? "處理中…" : "確認結案" }}</button>
      </div>
    </Modal>
    <Modal v-if="mode === 'cancel'" title="取消交接單" :busy="busy" @cancel="mode = 'view'">
      <label class="field">取消原因（必填）<textarea v-model="reason" rows="3" maxlength="500" data-testid="custody-cancel-reason" /></label>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="mode = 'view'">返回</button>
        <button type="button" class="primary" :disabled="busy" data-testid="custody-cancel-ok" @click="cancelOrder">確認取消</button>
      </div>
    </Modal>
  </Modal>
  <Teleport to="body"><div v-if="d" class="wo-print-output" data-testid="custody-print-output"><CustodyPrintSheet :d="d" /></div></Teleport>
</template>

<style scoped>
.info { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 18px; margin: 0 0 12px; }
.info dt { color: var(--muted); font-size: 13px; }
.info dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.info .wide { grid-column: 1 / -1; }
.block { display: grid; gap: 10px; margin-bottom: 12px; }
.field { display: grid; gap: 6px; }
h4 { margin: 14px 0 6px; }
input { width: 100%; min-width: 0; }
.sig img { max-width: 320px; width: 100%; background: #fff; border: 1px solid var(--line); border-radius: 6px; }
.events { margin: 12px 0; padding-left: 18px; display: grid; gap: 4px; font-size: 13px; }
.link { border: 0; background: transparent; color: var(--primary); text-decoration: underline; min-height: 32px; }
</style>
