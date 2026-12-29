<script setup lang="ts">
// 終止合約：先選原因，再填資料並看退款逐月明細；送出的內容必須與試算時相同。
import { computed, ref } from "vue";
import PgDialog from "./PgDialog.vue";
import ApprovalFields from "./ApprovalFields.vue";
import { useSubmit } from "./submit";
import { pgApi } from "../../lib/pharmacist-guarantee-api";
import {
  END_CHOICES, buildEndRequest, emptyEndForm, isLateNotice, money, noticeDeadline, type EndKind,
} from "../../lib/pharmacist-guarantee-view";
import type { PgContractItem, PgEndPreview } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{ contract: PgContractItem; version: number; initialType?: EndKind | ""; initialDate?: string }>();
const emit = defineEmits<{ close: []; done: []; stale: [] }>();
const form = ref(emptyEndForm());
form.value.type = props.initialType ?? "";
form.value.endDate = props.initialDate ?? "";
const baseline = JSON.stringify(form.value);
const dirty = computed(() => JSON.stringify(form.value) !== baseline);
const built = computed(() => buildEndRequest(form.value, props.contract));
const requestKey = computed(() => JSON.stringify(built.value.request));
const preview = ref<PgEndPreview | null>(null);
const previewKey = ref("");
const fresh = computed(() => !!preview.value && previewKey.value === requestKey.value);
const late = computed(() => form.value.type === "expired" && isLateNotice(form.value.noticeDate, props.contract.due_month));
const withNew = computed(() => form.value.type === "converted" || (form.value.type === "expired" && form.value.changeTerm));
const canSubmit = computed(() => fresh.value && !preview.value!.errors.length);

const { busy, error, run } = useSubmit(() => {
  preview.value = null;
  emit("stale");
});
async function doPreview() {
  const request = built.value.request;
  if (!request) return;
  const key = requestKey.value;
  await run(async () => {
    preview.value = await pgApi.endPreview(props.contract.id, request);
    previewKey.value = key;
  });
}
async function submit() {
  const request = built.value.request;
  if (!request || !canSubmit.value) return;
  const ok = await run(async () => {
    await pgApi.end(props.contract.id, { ...request, version: props.version, expectedRefund: preview.value!.preview.refund_amount });
  });
  if (ok) emit("done");
}
</script>
<template>
  <PgDialog :title="`終止合約：${contract.employee_name}（${contract.employee_code}）`" wide :dirty="dirty" :busy="busy" :error="error" @close="emit('close')">
    <div class="pg-form">
      <label>終止原因
        <select v-model="form.type" data-end-type>
          <option value="">請選擇</option>
          <option v-for="c in END_CHOICES" :key="c.value" :value="c.value">{{ c.label }}</option>
        </select>
      </label>
      <template v-if="form.type">
        <p class="pg-hint">{{ END_CHOICES.find((c) => c.value === form.type)?.hint }}</p>
        <label v-if="form.type !== 'expired'">
          {{ form.type === "resigned" ? "離職日（最後上班日，要與人員異動相同）" : form.type === "breach" ? "違約終止日" : "改約簽約日（新約起算月依此日期）" }}
          <input v-model="form.endDate" type="date" data-end-date />
        </label>
        <template v-else>
          <label>通知日<input v-model="form.noticeDate" type="date" data-notice-date /></label>
          <p class="pg-hint">本期到期月 {{ contract.due_month }}，通知期限 {{ noticeDeadline(contract.due_month) }}{{ late ? "（已逾期，要經理同意）" : "" }}</p>
          <label class="pg-check"><input v-model="form.changeTerm" type="checkbox" data-change-term />改年限（期滿次月起建立新約）</label>
        </template>
        <label v-if="withNew">新約年限<select v-model.number="form.newTerm" data-new-term><option :value="2">2 年</option><option :value="1">1 年</option></select></label>
        <label v-if="form.type === 'converted'" class="pg-check"><input v-model="form.newException" type="checkbox" data-new-exception />新約破例從簽約當月起算</label>
        <ApprovalFields v-if="form.type === 'converted' && form.newException" :model-value="form.exception" title="破例起算同意" />
        <ApprovalFields v-if="form.type === 'converted' || late" :model-value="form.approval" :title="form.type === 'converted' ? '改約同意' : '逾期通知同意'" />
        <template v-if="form.type === 'resigned' || form.type === 'breach'">
          <label class="pg-check"><input v-model="form.waive" type="checkbox" data-waive />免退（需經理同意）</label>
          <ApprovalFields v-if="form.waive" :model-value="form.waiveApproval" title="免退同意" />
        </template>
        <label>說明（選填）<textarea v-model="form.note" rows="2" maxlength="1000"></textarea></label>
        <p v-if="built.problem" class="pg-hint" data-problem>{{ built.problem }}</p>
        <div><button type="button" data-preview :disabled="busy || !built.request" @click="doPreview">試算</button></div>
      </template>
    </div>
    <div v-if="preview && form.type" data-preview-result>
      <p v-if="!fresh" class="notice">內容已變更，請重新試算。</p>
      <div v-for="e in preview.errors" :key="e" class="notice error">{{ e }}</div>
      <p>
        第 {{ preview.preview.term_no }} 期（{{ preview.preview.term_start }}～{{ preview.preview.term_end }}）{{ preview.preview.completed ? "已做滿" : "未做滿" }}；
        最後服務月 {{ preview.preview.last_month }}，終止日 {{ preview.end_date }}。
      </p>
      <p data-refund>
        <template v-if="form.waive">本期已發 {{ money(preview.preview.refund_amount) }} 元，經理同意免退。</template>
        <template v-else-if="preview.refund_required">應退款 <strong>{{ money(preview.preview.refund_amount) }}</strong> 元（建立後為「待確認」）。</template>
        <template v-else>不用退款。</template>
      </p>
      <div v-if="preview.preview.detail.length" class="module-table">
        <table>
          <thead><tr><th>服務月份</th><th class="pg-num">本期已發淨額</th></tr></thead>
          <tbody><tr v-for="d in preview.preview.detail" :key="d.month"><td>{{ d.month }}</td><td class="pg-num">{{ money(d.amount) }}</td></tr></tbody>
        </table>
      </div>
      <p v-if="preview.newContract" class="notice">
        新約：{{ preview.newContract.store_name }}，{{ preview.newContract.start_month }}～{{ preview.newContract.end_month }}，每月
        {{ money(preview.newContract.monthly_amount) }} 元。
      </p>
    </div>
    <template #actions>
      <button type="button" class="primary danger" data-submit :disabled="busy || !canSubmit" @click="submit">確認終止</button>
    </template>
  </PgDialog>
</template>
