<script setup lang="ts">
import { onMounted, ref } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import EmployeePicker from "./EmployeePicker.vue";
import HandoverStatusBadge from "./HandoverStatusBadge.vue";
import { formatDateTime } from "../../lib/ga-transfers";
import { CUSTODY_EVENT_LABEL, HANDOVER_EVENT_LABEL, itemSpec, type EmployeeOption, type HoldingDetail } from "../../lib/ga-handovers";

// 總務暫管清單詳情：原部門、職位、原保管人與當時設備內容；新人到職時「整份轉給新人」。
const props = defineProps<{ id: string }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const d = ref<HoldingDetail | null>(null);
const loading = ref(true);
const error = ref("");
const notice = ref("");
const busy = ref(false);
const receiver = ref<EmployeeOption | null>(null);
const note = ref("");
const confirming = ref(false);

async function load() {
  loading.value = true;
  try {
    d.value = (await api<{ data: HoldingDetail }>(`general-affairs/custody-holding/${props.id}`)).data;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function transfer() {
  if (!receiver.value || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const res = await api<{ data: { moved: number; skipped: number } }>(`general-affairs/custody-holding/${props.id}/transfer`, { method: "POST", body: JSON.stringify({ receiver_employee_id: receiver.value.id, note: note.value.trim() || null }) });
    notice.value = `已整份轉給 ${receiver.value.employee_name}：轉移 ${res.data.moved} 件${res.data.skipped ? `，略過 ${res.data.skipped} 件（設備已被刪除、已有保管人或已移到門市）` : ""}`;
    confirming.value = false;
    emit("changed");
    await load();
  } catch (e) {
    error.value = (e as Error).message;
    if ((e as { status?: number }).status === 409) { emit("changed"); await load(); }
  } finally {
    busy.value = false;
  }
}
const resultText = (r: string | null) => (r === "TRANSFERRED" ? "已轉移" : r === "SKIPPED" ? "略過" : "暫管中");
</script>

<template>
  <Modal title="總務暫管清單" wide :busy="busy" @cancel="emit('close')">
    <p v-if="loading && !d" class="muted" role="status">載入中…</p>
    <p v-if="error" class="notice error" role="alert" data-testid="holding-error">{{ error }}</p>
    <p v-if="notice" class="notice success" role="status" data-testid="holding-notice">{{ notice }}</p>
    <template v-if="d">
      <dl class="info" data-testid="holding-detail">
        <div><dt>清單編號</dt><dd>{{ d.holding_no }}</dd></div>
        <div><dt>狀態</dt><dd><HandoverStatusBadge :status="d.status" /></dd></div>
        <div><dt>原保管人</dt><dd>{{ d.origin_employee_name }} <small class="muted">{{ d.origin_employee_code || "" }}</small></dd></div>
        <div><dt>原部門／職位</dt><dd>{{ d.origin_department_name || "—" }} ／ {{ d.origin_position || "—" }}</dd></div>
        <div><dt>轉入時間</dt><dd>{{ formatDateTime(d.created_at) }}</dd></div>
        <div v-if="d.status === 'TRANSFERRED'"><dt>已轉給</dt><dd>{{ d.transferred_to_name }}（{{ formatDateTime(d.transferred_at) }}，{{ d.transferred_by_name }}）</dd></div>
      </dl>
      <p v-if="d.status === 'HOLDING'" class="muted" role="note">設備實體預設仍在原部門座位，保管人暫由總務管理。新人到職時按下方「整份轉給新人」，一次轉移整份清單。</p>
      <div class="table-wrap">
        <table class="grid-table">
          <caption class="sr-only">暫管設備清單</caption>
          <thead><tr><th>設備</th><th>設備卡號／財產編號</th><th>使用單位／位置</th><th>狀態</th></tr></thead>
          <tbody>
            <tr v-for="i in d.items" :key="i.id" data-testid="holding-item">
              <td><strong>{{ i.name }}</strong><br /><small class="muted">{{ itemSpec(i) }}</small></td>
              <td>{{ i.asset_code || "尚無編號" }}<br /><small class="muted">{{ i.property_no || "" }}</small></td>
              <td>{{ i.use_department_name || i.location_name || "—" }}</td>
              <td>{{ resultText(i.result) }}<br v-if="i.result_note" /><small v-if="i.result_note" class="muted">{{ i.result_note }}</small></td>
            </tr>
          </tbody>
        </table>
      </div>
      <section v-if="d.canTransfer" class="transfer">
        <h4>整份轉給新人</h4>
        <EmployeePicker v-model="receiver" label="接手的新人" :exclude="d.origin_employee_id" />
        <label class="field">備註（選填）<textarea v-model="note" rows="2" maxlength="500" /></label>
        <button type="button" class="primary" :disabled="!receiver || busy" data-testid="holding-transfer" @click="confirming = true">整份轉給新人</button>
      </section>
      <ol class="events"><li v-for="e in d.events" :key="e.id"><strong>{{ HANDOVER_EVENT_LABEL[e.event_type] || CUSTODY_EVENT_LABEL[e.event_type] || e.event_type }}</strong> · {{ e.actor_name || "系統" }} · {{ formatDateTime(e.created_at) }}<template v-if="e.note"> · <small class="muted">{{ e.note }}</small></template></li></ol>
      <div class="dialog-actions"><button type="button" @click="emit('close')">關閉</button></div>
    </template>
    <Modal v-if="confirming && receiver && d" title="確認整份轉移" :busy="busy" @cancel="confirming = false">
      <p>把「{{ d.origin_employee_name }}」留下的 {{ d.items.length }} 件設備，整份轉給 <strong>{{ receiver.employee_name }}</strong>？轉移後保管人立即更新並留下紀錄。</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="confirming = false">返回</button>
        <button type="button" class="primary" :disabled="busy" data-testid="holding-transfer-ok" @click="transfer">{{ busy ? "轉移中…" : "確認轉移" }}</button>
      </div>
    </Modal>
  </Modal>
</template>

<style scoped>
.info { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 18px; margin: 0 0 12px; }
.info dt { color: var(--muted); font-size: 13px; }
.info dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.transfer { display: grid; gap: 10px; margin: 16px 0; padding: 12px; border: 1px solid var(--line); border-radius: 8px; }
.transfer h4 { margin: 0; }
.field { display: grid; gap: 6px; }
.events { margin: 12px 0; padding-left: 18px; display: grid; gap: 4px; font-size: 13px; }
</style>
