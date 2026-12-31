<script setup lang="ts">
// 新簽：選人 → 年限 → 簽約日 → 即時試算；勾破例才出現經理欄位。
import { computed, onBeforeUnmount, ref, watch } from "vue";
import PgDialog from "./PgDialog.vue";
import ApprovalFields from "./ApprovalFields.vue";
import { useSubmit } from "./submit";
import { pgApi, pgErrorText } from "../../lib/pharmacist-guarantee-api";
import { compressImageForMobile } from "../../pharmacist-proof";
import { approvalProblem, emptyApproval, money } from "../../lib/pharmacist-guarantee-view";
import type { PgContractInput, PgEmployee, PgQuote } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const MAX_BYTES = 10 * 1024 * 1024;
const props = defineProps<{ version: number }>();
const emit = defineEmits<{ close: []; done: [string]; stale: [] }>();

const q = ref("");
const results = ref<PgEmployee[]>([]);
const searched = ref(false);
const searching = ref(false);
const searchError = ref("");
async function search() {
  if (q.value.trim().length < 2 || searching.value) return;
  searching.value = true;
  searchError.value = "";
  try {
    results.value = (await pgApi.employees(q.value.trim())).employees;
    searched.value = true;
  } catch (e) {
    searchError.value = pgErrorText(e);
  } finally {
    searching.value = false;
  }
}

const picked = ref<PgEmployee | null>(null);
const term = ref<1 | 2>(2);
const signDate = ref("");
const exceptionOn = ref(false);
const exception = ref(emptyApproval());
const note = ref("");
const file = ref<File | null>(null);
const uploaded = ref("");
const fileError = ref("");

const input = computed<PgContractInput | null>(() => {
  if (!picked.value || !signDate.value) return null;
  if (exceptionOn.value && approvalProblem(exception.value)) return null;
  return {
    employee_code: picked.value.employee_code,
    store_id: picked.value.store_id,
    term_years: term.value,
    sign_date: signDate.value,
    exception: exceptionOn.value ? { ...exception.value } : null,
  };
});
const inputKey = computed(() => JSON.stringify(input.value));
const quote = ref<PgQuote | null>(null);
const quoteKey = ref("");
const quoteError = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
watch(inputKey, (key) => {
  clearTimeout(timer);
  quote.value = null;
  quoteError.value = "";
  const body = input.value;
  if (!body) return;
  timer = setTimeout(async () => {
    try {
      const res = await pgApi.quote(body);
      if (key !== inputKey.value) return;
      quote.value = res;
      quoteKey.value = key;
    } catch (e) {
      if (key === inputKey.value) quoteError.value = pgErrorText(e);
    }
  }, 300);
});
onBeforeUnmount(() => clearTimeout(timer));

const ready = computed(() => !!quote.value?.ok && quoteKey.value === inputKey.value && !fileError.value);
const dirty = computed(() => !!(picked.value || signDate.value || note.value || file.value || exceptionOn.value));
async function chooseFile(e: Event) {
  const chosen = (e.target as HTMLInputElement).files?.[0] ?? null;
  uploaded.value = "";
  fileError.value = "";
  file.value = chosen && (await compressImageForMobile(chosen));
  if (file.value && file.value.size > MAX_BYTES) fileError.value = "檔案超過 10 MB，請壓縮後再選一次";
}
const { busy, error, run } = useSubmit(() => emit("stale"));
async function submit() {
  const body = input.value;
  if (!body || !ready.value) return;
  const ok = await run(async () => {
    if (file.value && !uploaded.value) uploaded.value = (await pgApi.upload(file.value)).path;
    await pgApi.createContract({ ...body, file_path: uploaded.value || null, note: note.value.trim() || null, version: props.version });
  });
  if (ok) emit("done", body.employee_code);
}
</script>
<template>
  <PgDialog title="新增合約" wide :dirty="dirty" :busy="busy" :error="error" @close="emit('close')">
    <div class="pg-form">
      <form class="pg-row" @submit.prevent="search">
        <label class="pg-grow">搜尋在職藥師（員編或姓名，至少兩字）<input v-model="q" data-employee-q /></label>
        <button :disabled="q.trim().length < 2 || searching">{{ searching ? "搜尋中…" : "搜尋" }}</button>
      </form>
      <p v-if="searchError" class="notice error" role="alert">{{ searchError }}</p>
      <div v-if="results.length" class="pg-list">
        <button
          v-for="p in results"
          :key="p.employee_code + p.store_id"
          type="button"
          data-employee
          :disabled="!p.eligible"
          :aria-pressed="picked?.employee_code === p.employee_code && picked?.store_id === p.store_id"
          @click="picked = p"
        >
          {{ p.employee_code }} {{ p.employee_name }}｜{{ p.store_code }} {{ p.store_name }}｜{{ p.county || "縣市不明" }} {{ p.region_name || "" }}
          <span v-if="!p.eligible">｜不能簽：{{ p.reason }}</span>
        </button>
      </div>
      <p v-else-if="searched" class="pg-hint">找不到在職藥師，請確認員編或姓名。</p>
      <p v-if="picked" data-picked>已選擇：<strong>{{ picked.employee_code }} {{ picked.employee_name }}</strong>（{{ picked.store_name }}）</p>
      <label>年限<select v-model.number="term" data-term><option :value="2">2 年</option><option :value="1">1 年</option></select></label>
      <label>簽約日<input v-model="signDate" type="date" data-sign-date /></label>
      <label class="pg-check"><input v-model="exceptionOn" type="checkbox" data-exception />破例：從簽約當月起算（需經理同意）</label>
      <ApprovalFields v-if="exceptionOn" :model-value="exception" title="破例起算同意" />
      <div v-if="quote" class="notice pg-notice" :class="{ error: !quote.ok }" data-quote>
        <template v-if="quote.ok">
          <div>簽約門市：{{ quote.store_code }} {{ quote.store_name }}（{{ quote.county }}，{{ quote.region_name }}）</div>
          <div>起算月：{{ quote.start_month }}　期滿月：{{ quote.end_month }}</div>
          <div>每月 {{ money(quote.monthly_amount) }} 元，整期 {{ money(quote.total) }} 元</div>
        </template>
        <div v-for="e in quote.errors" :key="e">{{ e }}</div>
        <div v-for="w in quote.warnings" :key="w">提醒：{{ w }}</div>
      </div>
      <p v-else-if="quoteError" class="notice error pg-notice" role="alert">{{ quoteError }}</p>
      <p v-else class="pg-hint">{{ input ? "試算中…" : "選好藥師、簽約日（破例要填完同意資料）後會自動試算。" }}</p>
      <label>合約檔案（選填，PDF 或圖片，10 MB 以內）<input type="file" accept="image/*,.pdf" @change="chooseFile" /></label>
      <p v-if="fileError" class="notice error" role="alert">{{ fileError }}</p>
      <label>備註<textarea v-model="note" rows="2" maxlength="1000"></textarea></label>
    </div>
    <template #actions>
      <button type="button" class="primary" data-submit :disabled="busy || !ready" @click="submit">{{ busy ? "處理中…" : "建立合約" }}</button>
    </template>
  </PgDialog>
</template>
