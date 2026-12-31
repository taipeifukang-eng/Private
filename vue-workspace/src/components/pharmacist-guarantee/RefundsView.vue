<script setup lang="ts">
// 退款：待確認 → 已確認 → 已收回（不可分次）；另有免退；退回上一步要寫原因。
import { computed, ref } from "vue";
import PgDialog from "./PgDialog.vue";
import ApprovalFields from "./ApprovalFields.vue";
import { useSubmit } from "./submit";
import { pgApi } from "../../lib/pharmacist-guarantee-api";
import {
  END_TYPE, REFUND_STATUS, approvalProblem, dash, emptyApproval, isFranchisePharmacist, money, refundActions, type RefundAction,
} from "../../lib/pharmacist-guarantee-view";
import type { PgOverview, PgRefund } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{ overview: PgOverview }>();
const emit = defineEmits<{ changed: [string]; stale: []; view: [string] }>();
const status = ref("");
const list = computed(() => props.overview.refunds.filter((r) => !status.value || r.status === status.value));
const open = ref<{ refund: PgRefund; action: RefundAction } | null>(null);
const date = ref("");
const reason = ref("");
const waiver = ref(emptyApproval());
const dirty = computed(() => !!(reason.value || waiver.value.approver || waiver.value.reason || waiver.value.approved_on));
const ready = computed(() => {
  const need = open.value?.action.needs;
  return need === "date" ? !!date.value : need === "reason" ? !!reason.value.trim() : need === "waiver" && !approvalProblem(waiver.value);
});
const { busy, error, run } = useSubmit(() => emit("stale"));
function start(refund: PgRefund, action: RefundAction) {
  open.value = { refund, action };
  date.value = action.needs === "date" ? props.overview.today : "";
  reason.value = "";
  waiver.value = emptyApproval();
  error.value = "";
}
async function submit() {
  const current = open.value;
  if (!current || !ready.value) return;
  const ok = await run(async () => {
    await pgApi.refundStep(current.refund.id, {
      version: props.overview.version,
      to: current.action.to,
      ...(current.action.needs === "date" ? { date: date.value } : {}),
      ...(current.action.needs === "reason" ? { reason: reason.value.trim() } : {}),
      ...(current.action.needs === "waiver" ? { waiver: { ...waiver.value } } : {}),
    });
  });
  if (ok) {
    open.value = null;
    emit("changed", "退款狀態已更新");
  }
}
</script>
<template>
  <section data-pg-refunds>
    <div class="pg-row pg-toolbar">
      <label>狀態<select v-model="status"><option value="">全部</option><option v-for="(label, key) in REFUND_STATUS" :key="key" :value="key">{{ label }}</option></select></label>
    </div>
    <div class="module-table">
      <table>
        <thead><tr><th>藥師</th><th>門市</th><th>終止原因／日期</th><th class="pg-num">退款金額</th><th>逐月明細</th><th>狀態</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="r in list" :key="r.id">
            <td><button type="button" @click="emit('view', r.contract_id)">{{ r.employee_name }}</button><span v-if="isFranchisePharmacist(r.employee_code)" class="pg-tag" data-franchise-tag>加盟店</span><small>{{ r.employee_code }}</small></td>
            <td>{{ r.store_code }} {{ r.store_name }}</td>
            <td>{{ r.end_type ? END_TYPE[r.end_type] : "—" }}<small>{{ dash(r.end_date) }}</small></td>
            <td class="pg-num">{{ money(r.amount) }}<small>第 {{ r.term_no }} 期</small></td>
            <td>
              <details><summary>{{ r.detail.length }} 個月</summary><div v-for="d in r.detail" :key="d.month">{{ d.month }}：{{ money(d.amount) }}</div></details>
            </td>
            <td>
              {{ REFUND_STATUS[r.status] }}
              <small v-if="r.confirmed_on || r.confirmed_by_name">確認 {{ dash(r.confirmed_on) }} {{ r.confirmed_by_name }}</small>
              <small v-if="r.collected_on || r.collected_by_name">收回 {{ dash(r.collected_on) }} {{ r.collected_by_name }}</small>
              <small v-if="r.waiver">免退：{{ r.waiver.approver }}（{{ r.waiver.reason }}）</small>
              <small v-if="r.note">{{ r.note }}</small>
            </td>
            <td>
              <div v-if="overview.caps.edit" class="pg-row">
                <button v-for="a in refundActions(r.status)" :key="a.to" type="button" :data-step="a.to" @click="start(r, a)">{{ a.label }}</button>
              </div>
              <span v-else>—</span>
            </td>
          </tr>
          <tr v-if="!list.length"><td colspan="7">沒有退款紀錄</td></tr>
        </tbody>
      </table>
    </div>
    <PgDialog v-if="open" :title="`${open.action.label}：${open.refund.employee_name}`" :dirty="dirty" :busy="busy" :error="error" @close="open = null">
      <p>退款金額 {{ money(open.refund.amount) }} 元（系統計算，不可修改，不可分次）。</p>
      <div class="pg-form">
        <label v-if="open.action.needs === 'date'">日期<input v-model="date" type="date" data-date :max="overview.today" /></label>
        <label v-if="open.action.needs === 'reason'">退回原因<textarea v-model="reason" data-reason rows="2" maxlength="500"></textarea></label>
        <ApprovalFields v-if="open.action.needs === 'waiver'" :model-value="waiver" title="免退同意" />
      </div>
      <template #actions>
        <button type="button" class="primary" data-submit :disabled="busy || !ready" @click="submit">{{ open.action.label }}</button>
      </template>
    </PgDialog>
  </section>
</template>
