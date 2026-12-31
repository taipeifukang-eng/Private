<script setup lang="ts">
import { computed, ref } from "vue";
import PgDialog from "./PgDialog.vue";
import { useSubmit } from "./submit";
import { pgApi } from "../../lib/pharmacist-guarantee-api";
import { ADJUST_KIND, TERM_LABEL, buildAdjustment, isFranchisePharmacist, type AdjustForm } from "../../lib/pharmacist-guarantee-view";
import type { PgAdjustment, PgOverview } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{
  overview: PgOverview;
  adjustment?: PgAdjustment | null;
  /** 從待處理帶入 */
  preset?: { contract_id: string; target_month: string } | null;
  /** 只列直營或加盟店藥師的合約（依開啟的分頁）；不給就全部 */
  only?: "direct" | "franchise";
}>();
const emit = defineEmits<{ close: []; done: []; stale: [] }>();

// 併入月份預設：畫面上的月份若還沒確認就用它，否則用下一個要確認的月份
const defaultPay = props.overview.month.state === "confirmed" ? props.overview.nextMonth : props.overview.month.month;
const a = props.adjustment;
const form = ref<AdjustForm>({
  id: a?.id ?? "",
  contract_id: a?.contract_id ?? props.preset?.contract_id ?? "",
  kind: a?.kind ?? "makeup",
  pay_month: a?.pay_month ?? defaultPay,
  target_month: a?.target_month ?? props.preset?.target_month ?? "",
  amount: a ? Math.abs(a.amount) : "",
  reason: a?.reason ?? "",
});
const baseline = JSON.stringify(form.value);
const dirty = computed(() => JSON.stringify(form.value) !== baseline);
const search = ref("");
const contracts = computed(() => {
  const q = search.value.trim().toLowerCase();
  return props.overview.contracts.filter(
    (c) => c.end_type !== "void" && (!props.only || isFranchisePharmacist(c.employee_code) === (props.only === "franchise")) && (!q || c.id === form.value.contract_id || `${c.employee_code} ${c.employee_name}`.toLowerCase().includes(q)),
  );
});
const built = computed(() => buildAdjustment(form.value, props.overview.version));
const { busy, error, run } = useSubmit(() => emit("stale"));
async function submit() {
  const body = built.value.body;
  if (body && (await run(async () => void (await pgApi.saveAdjustment(body))))) emit("done");
}
</script>
<template>
  <PgDialog :title="adjustment ? '修改補發扣回' : '新增補發扣回'" :dirty="dirty" :busy="busy" :error="error" @close="emit('close')">
    <div class="pg-form">
      <label>搜尋藥師<input v-model="search" type="search" placeholder="員編或姓名" /></label>
      <label>合約（已離職或已結束也可以補發）
        <select v-model="form.contract_id" data-contract>
          <option value="">請選擇</option>
          <option v-for="c in contracts" :key="c.id" :value="c.id">{{ c.employee_code }} {{ c.employee_name }}（{{ TERM_LABEL(c.term_years) }}，{{ c.start_month }} 起）</option>
        </select>
      </label>
      <label>類型
        <select v-model="form.kind" data-kind>
          <option v-for="(label, key) in ADJUST_KIND" :key="key" :value="key">{{ label }}</option>
        </select>
      </label>
      <p v-if="form.kind === 'leave_clawback'" class="pg-hint">事後才登錄的留停用這個：扣回該服務月份，並把該月視為留停（期滿順延）。</p>
      <label>併入哪個月份發放<input v-model="form.pay_month" type="month" data-pay-month /></label>
      <label>對應的服務月份<input v-model="form.target_month" type="month" data-target-month /></label>
      <label>金額（填正數）<input v-model.number="form.amount" type="number" min="1" step="1" data-amount /></label>
      <label>原因<textarea v-model="form.reason" data-reason rows="2" maxlength="500"></textarea></label>
    </div>
    <p v-if="dirty && built.problem" class="pg-hint" data-problem>{{ built.problem }}</p>
    <template #actions>
      <button type="button" class="primary" data-submit :disabled="busy || !built.body" @click="submit">儲存</button>
    </template>
  </PgDialog>
</template>
