<script setup lang="ts">
// 匯入舊 Excel：先預覽（差異、需決定項目），確認後由伺服器重新解析寫入。
import { computed, inject, onBeforeUnmount, ref, watch } from "vue";
import PgDialog from "./PgDialog.vue";
import ApprovalFields from "./ApprovalFields.vue";
import { PG_DIRTY } from "./dirty";
import { useSubmit } from "./submit";
import { pgApi } from "../../lib/pharmacist-guarantee-api";
import {
  REFUND_STATUS, buildImportOptions, decisionForms, groupDifferences, missingRefundStatus, money, type ImportDecisionForm,
} from "../../lib/pharmacist-guarantee-view";
import type { PgImportPreview } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const emit = defineEmits<{ changed: [string]; stale: [] }>();
const file = ref<File | null>(null);
const through = ref("");
const forms = ref<Record<string, ImportDecisionForm>>({});
const preview = ref<PgImportPreview | null>(null);
const previewKey = ref("");
const confirming = ref(false);
const built = computed(() => buildImportOptions(through.value, forms.value));
const currentKey = computed(() => JSON.stringify(built.value.options));
const fresh = computed(() => !!preview.value && previewKey.value === currentKey.value);
const missing = computed(() => missingRefundStatus(preview.value?.decisions ?? [], forms.value));
const groups = computed(() => groupDifferences(preview.value?.differences ?? []));

const report = inject(PG_DIRTY, () => {});
const dirtyKey = Symbol();
watch(file, (f) => report(dirtyKey, !!f));
onBeforeUnmount(() => report(dirtyKey, false));

// 版本衝突：預覽帶的版本已過期，要重新預覽
const { busy, error, run } = useSubmit(() => {
  preview.value = null;
  confirming.value = false;
  emit("stale");
});
function chooseFile(e: Event) {
  file.value = (e.target as HTMLInputElement).files?.[0] ?? null;
  preview.value = null;
  forms.value = {};
  error.value = "";
}
async function doPreview() {
  if (!file.value || built.value.problem) return;
  const options = built.value.options;
  await run(async () => {
    const res = await pgApi.importPreview(file.value!, options);
    forms.value = decisionForms(res, forms.value);
    preview.value = res;
    // 預覽帶回的預設決定不算「改過」
    previewKey.value = currentKey.value;
  });
}
async function commit() {
  if (!file.value || !preview.value || !fresh.value) return;
  const version = preview.value.version;
  const ok = await run(async () => {
    // 寫入預覽看到的那個「已發放到」，不讓伺服器依當天日期重算
    await pgApi.importCommit(file.value!, { ...built.value.options, through: preview.value!.through }, version);
  });
  if (ok) {
    confirming.value = false;
    file.value = null;
    emit("changed", "舊資料匯入完成");
  }
}
</script>
<template>
  <section data-pg-import>
    <p class="pg-hint">只在完全沒有合約與確認月份時可匯入一次。請選「藥師服務年限保證金」Excel。</p>
    <div class="pg-row">
      <label>Excel 檔案<input type="file" accept=".xlsx" data-file :disabled="busy" @change="chooseFile" /></label>
      <label>已發放到（不填用預設）<input v-model="through" type="month" /></label>
      <button type="button" class="primary" data-preview :disabled="busy || !file || !!built.problem" @click="doPreview">{{ busy ? "處理中…" : preview ? "重新預覽" : "預覽" }}</button>
    </div>
    <p v-if="error && !confirming" class="notice error pg-notice" role="alert">{{ error }}</p>
    <p v-if="built.problem" class="pg-hint">{{ built.problem }}</p>
    <template v-if="preview">
      <p v-if="!fresh" class="notice">決定內容已變更，請按「重新預覽」後才能匯入。</p>
      <div class="pg-summary">
        <span>已發放到 <strong>{{ preview.through }}</strong></span>
        <span>合約 <strong>{{ preview.counts.contracts }}</strong> 份</span>
        <span>明細 <strong>{{ preview.counts.lines }}</strong> 筆</span>
        <span>退款 <strong>{{ preview.counts.refunds }}</strong> 筆</span>
        <span>{{ preview.draft.month }} 草稿 <strong>{{ preview.draft.people }}</strong> 人、<strong>{{ money(preview.draft.total) }}</strong> 元</span>
      </div>
      <template v-if="preview.decisions.length">
        <h3>需要你決定</h3>
        <div v-for="d in preview.decisions" :key="d.employee_code" class="pg-form" data-decision>
          <fieldset v-if="forms[d.employee_code]">
            <legend>{{ d.employee_code }} {{ d.employee_name }}</legend>
            <p>{{ d.message }}</p>
            <label>離職日（可先留空，匯入後在合約明細補填）<input v-model="forms[d.employee_code].end_date" type="date" /></label>
            <label v-if="d.refund_amount">退款 {{ money(d.refund_amount) }} 元的狀態
              <select v-model="forms[d.employee_code].refund_status">
                <option value="" disabled>請選擇</option>
                <option v-for="(label, key) in REFUND_STATUS" :key="key" :value="key">{{ label }}</option>
              </select>
            </label>
            <ApprovalFields v-if="forms[d.employee_code].refund_status === 'waived'" :model-value="forms[d.employee_code].waiver" title="免退同意" />
          </fieldset>
        </div>
      </template>
      <h3>每月對照</h3>
      <div class="module-table">
        <table>
          <thead><tr><th>月份</th><th class="pg-num">Excel 人數</th><th class="pg-num">Excel 金額</th><th class="pg-num">系統人數</th><th class="pg-num">系統金額</th></tr></thead>
          <tbody>
            <tr v-for="m in preview.months" :key="m.month">
              <td>{{ m.month }}<small v-if="m.month > preview.through">預排</small></td>
              <td class="pg-num">{{ m.excel_people }}</td><td class="pg-num">{{ money(m.excel_total) }}</td>
              <td class="pg-num">{{ m.people }}</td><td class="pg-num">{{ money(m.total) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <h3 v-if="groups.length">差異（{{ preview.differences.length }} 項）</h3>
      <details v-for="g in groups" :key="g.reason">
        <summary>{{ g.reason }}（{{ g.items.length }}）</summary>
        <ul><li v-for="(d, i) in g.items" :key="i">{{ d.month }} {{ d.employee_code }} {{ d.employee_name }}：Excel {{ money(d.excel) }}／系統 {{ money(d.system) }}</li></ul>
      </details>
      <template v-if="preview.warnings.length">
        <h3>警告（{{ preview.warnings.length }}）</h3>
        <ul><li v-for="(w, i) in preview.warnings" :key="i">{{ w.employee_code }} {{ w.message }}</li></ul>
      </template>
      <div v-if="preview.store_changes.length" data-import-stores>
        <h3>門市改用系統目前門市（{{ preview.store_changes.length }}）</h3>
        <p class="pg-hint">匯入後仍要繼續發的合約，門市改用人員資料的目前門市；「已發放到」之後才調店的人先存調店前的門市，各月依人員異動顯示。區域、金額與已發放明細仍依 Excel。</p>
        <div class="module-table">
          <table>
            <thead><tr><th>員編</th><th>姓名</th><th>Excel 部門</th><th>系統門市</th></tr></thead>
            <tbody>
              <tr v-for="s in preview.store_changes" :key="s.employee_code"><td>{{ s.employee_code }}</td><td>{{ s.employee_name }}</td><td>{{ s.excel_dept }}</td><td>{{ s.system_store }}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <template v-if="preview.cross_region.length">
        <h3>匯入前就調到合約區以外，請確認（{{ preview.cross_region.length }}）</h3>
        <p class="pg-hint">舊表照發，可能是公司已同意，所以系統不會停發。不同意的人請在匯入後改約或違約終止。</p>
        <ul data-import-cross><li v-for="(x, i) in preview.cross_region" :key="i">{{ x.employee_code }} {{ x.employee_name }}：{{ x.message }}</li></ul>
      </template>
      <template v-if="preview.unknown_employees.length">
        <h3>系統查無的員編</h3>
        <ul><li v-for="u in preview.unknown_employees" :key="u.employee_code">{{ u.employee_code }} {{ u.employee_name }}</li></ul>
      </template>
      <p v-if="preview.blockReason" class="notice error">{{ preview.blockReason }}</p>
      <p v-if="missing.length" class="notice error" data-missing-refund>還沒選退款狀態：{{ missing.join("、") }}。請在上方「需要你決定」逐筆選好，再按「重新預覽」。</p>
      <div class="pg-row">
        <button type="button" class="primary" data-commit :disabled="busy || !fresh || !preview.canCommit || missing.length > 0" @click="confirming = true">確認匯入</button>
      </div>
    </template>
    <PgDialog v-if="confirming && preview" title="確認匯入舊資料" :busy="busy" :error="error" @close="confirming = false">
      <p>將匯入 {{ preview.counts.contracts }} 份合約、{{ preview.counts.runs }} 個已確認月份。匯入的歷史月份不可解除鎖定。</p>
      <template #actions><button type="button" class="primary" data-submit :disabled="busy" @click="commit">{{ busy ? "匯入中…" : "匯入" }}</button></template>
    </PgDialog>
  </section>
</template>
