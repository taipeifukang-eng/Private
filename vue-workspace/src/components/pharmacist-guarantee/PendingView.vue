<script setup lang="ts">
import { computed, ref } from "vue";
import EndDialog from "./EndDialog.vue";
import AdjustDialog from "./AdjustDialog.vue";
import { PENDING_LABEL, dateInMessage, isFranchisePharmacist, money, pendingActions, type EndKind, type PendingAction } from "../../lib/pharmacist-guarantee-view";
import type { PgOverview, PgPending } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{ overview: PgOverview }>();
const emit = defineEmits<{ changed: [string]; stale: []; view: [string] }>();
const ending = ref<{ contractId: string; type: EndKind; date: string } | null>(null);
const adjusting = ref<{ contract_id: string; target_month: string } | null>(null);
const contract = computed(() => props.overview.contracts.find((c) => c.id === ending.value?.contractId));
function act(p: PgPending, key: PendingAction) {
  if (key === "view") emit("view", p.contract_id);
  else if (key === "adjust") adjusting.value = { contract_id: p.contract_id, target_month: p.month };
  else ending.value = { contractId: p.contract_id, type: key, date: key === "resigned" ? dateInMessage(p.message) : "" };
}
function done(text: string) {
  ending.value = null;
  adjusting.value = null;
  emit("changed", text);
}
</script>
<template>
  <section data-pg-pending>
    <p class="pg-hint">「要先處理」的項目沒處理完，該月名單不能確認；其他是提醒。</p>
    <div class="module-table">
      <table>
        <thead><tr><th>類別</th><th>藥師</th><th>月份</th><th>說明</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="(p, i) in overview.pending" :key="i">
            <td><span class="pg-tag">{{ p.blocking ? "要先處理" : "提示" }}</span>{{ PENDING_LABEL[p.type] }}</td>
            <td>{{ p.employee_name }}<span v-if="isFranchisePharmacist(p.employee_code)" class="pg-tag" data-franchise-tag>加盟店</span><small>{{ p.employee_code }}</small></td>
            <td>{{ p.month }}</td>
            <td>{{ p.message }}<small v-if="p.refund_amount">試算退款 {{ money(p.refund_amount) }} 元</small></td>
            <td>
              <div class="pg-row">
                <button v-for="a in pendingActions(p, overview.caps)" :key="a.key" type="button" :data-action="a.key" @click="act(p, a.key)">{{ a.label }}</button>
              </div>
            </td>
          </tr>
          <tr v-if="!overview.pending.length"><td colspan="5">目前沒有待處理項目</td></tr>
        </tbody>
      </table>
    </div>
    <EndDialog
      v-if="ending && contract"
      :contract="contract"
      :version="overview.version"
      :initial-type="ending.type"
      :initial-date="ending.date"
      @close="ending = null"
      @done="done('合約已終止')"
      @stale="emit('stale')"
    />
    <AdjustDialog v-if="adjusting" :overview="overview" :preset="adjusting" @close="adjusting = null" @done="done('已儲存補發扣回')" @stale="emit('stale')" />
  </section>
</template>
