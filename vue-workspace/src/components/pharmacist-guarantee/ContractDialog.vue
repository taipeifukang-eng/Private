<script setup lang="ts">
// 合約明細：各期、逐月時間軸、補扣、退款、稽核，以及終止／撤銷／作廢／改檔案備註。
import { computed, onMounted, ref, watch } from "vue";
import PgDialog from "./PgDialog.vue";
import EndDialog from "./EndDialog.vue";
import ReasonDialog from "./ReasonDialog.vue";
import { useSubmit } from "./submit";
import { pgApi, pgErrorText } from "../../lib/pharmacist-guarantee-api";
import { compressImageForMobile } from "../../pharmacist-proof";
import {
  ADJUST_KIND, END_TYPE, EVENT_LABEL, ORIGIN, REFUND_STATUS, TERM_LABEL, contractStatusText, dash, fmtTime, money,
} from "../../lib/pharmacist-guarantee-view";
import type { PgCaps, PgContractDetail } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{ contractId: string; caps: PgCaps; version: number }>();
const emit = defineEmits<{ close: []; changed: [string]; stale: [] }>();
const detail = ref<PgContractDetail | null>(null);
const loadError = ref("");
async function load() {
  loadError.value = "";
  try {
    detail.value = await pgApi.detail(props.contractId);
  } catch (e) {
    loadError.value = pgErrorText(e);
  }
}
onMounted(load);
watch(() => props.version, load);

const c = computed(() => detail.value?.contract);
const action = ref<"" | "end" | "reopen" | "void">("");
function done(text: string) {
  action.value = "";
  emit("changed", text);
}

const editing = ref(false);
const note = ref("");
const endDate = ref("");
const file = ref<File | null>(null);
const dirty = computed(() => editing.value && (note.value !== (c.value?.note ?? "") || !!file.value || !!endDate.value));
function startEdit() {
  note.value = c.value?.note ?? "";
  endDate.value = "";
  file.value = null;
  editing.value = true;
}
const { busy, error, run } = useSubmit(() => emit("stale"));
async function saveEdit() {
  const ok = await run(async () => {
    let path: string | undefined;
    if (file.value) {
      const upload = await compressImageForMobile(file.value);
      if (upload.size > 10 * 1024 * 1024) throw new Error("檔案超過 10 MB，請壓縮後再選一次");
      path = (await pgApi.upload(upload)).path;
    }
    await pgApi.patchContract(props.contractId, {
      version: props.version,
      ...(note.value !== (c.value?.note ?? "") ? { note: note.value } : {}),
      ...(path ? { file_path: path } : {}),
      ...(endDate.value ? { end_date: endDate.value } : {}),
    });
  });
  if (ok) {
    editing.value = false;
    emit("changed", "已儲存合約資料");
  }
}
async function openFile() {
  const path = c.value?.file_path;
  if (!path) return;
  await run(async () => {
    const { url } = await pgApi.fileUrl(path);
    window.open(url, "_blank", "noopener");
  });
}
</script>
<template>
  <PgDialog title="合約明細" wide :dirty="dirty" :busy="busy" :error="error || loadError" @close="emit('close')">
    <p v-if="!detail && !loadError" role="status">載入中…</p>
    <template v-if="detail && c">
      <h3>{{ c.employee_code }} {{ c.employee_name }}</h3>
      <dl class="pg-summary">
        <div><dt>狀態</dt><dd data-status>{{ contractStatusText(c) }}</dd></div>
        <div><dt>年限／區</dt><dd>{{ TERM_LABEL(c.term_years) }}／{{ c.region_name }}</dd></div>
        <div><dt>簽約日／起算月</dt><dd>{{ dash(c.sign_date) }}／{{ c.start_month }}</dd></div>
        <div><dt>簽約門市</dt><dd>{{ c.store_code }} {{ c.store_name }}</dd></div>
        <div><dt>月額</dt><dd>{{ money(c.current_amount) }}</dd></div>
        <div><dt>已發累計</dt><dd>{{ money(c.paid_total) }}</dd></div>
        <div><dt>來源</dt><dd>{{ ORIGIN[c.origin] }}</dd></div>
        <div v-if="c.end_type"><dt>終止</dt><dd>{{ END_TYPE[c.end_type] }}，終止日 {{ dash(c.end_date) }}，最後服務月 {{ dash(c.last_month) }}</dd></div>
      </dl>
      <p v-if="c.exception" class="pg-hint">破例起算：{{ c.exception.approver }} 於 {{ c.exception.approved_on }} 同意（{{ c.exception.reason }}）</p>
      <p v-if="c.approval" class="pg-hint">改約同意：{{ c.approval.approver }} 於 {{ c.approval.approved_on }}（{{ c.approval.reason }}）</p>
      <p v-if="c.note" class="pg-hint">備註：{{ c.note }}</p>
      <div class="pg-row">
        <button v-if="c.file_path" type="button" :disabled="busy" @click="openFile">查看合約檔案</button>
        <template v-if="caps.edit">
          <button type="button" data-edit @click="startEdit">{{ c.needs_end_date ? "補填離職日／改檔案備註" : "改檔案／備註" }}</button>
          <button v-if="!c.end_type" type="button" data-end @click="action = 'end'">終止／改約</button>
          <button v-if="c.end_type && c.end_type !== 'void'" type="button" data-reopen @click="action = 'reopen'">撤銷終止</button>
          <button v-if="c.end_type !== 'void'" type="button" class="danger" data-void @click="action = 'void'">作廢</button>
        </template>
      </div>
      <div v-if="editing" class="pg-form">
        <label v-if="c.needs_end_date">離職日（補填，不影響金額與最後服務月）<input v-model="endDate" type="date" data-fill-end-date /></label>
        <label>備註<textarea v-model="note" rows="2" maxlength="1000"></textarea></label>
        <label>換合約檔案（PDF 或圖片，10 MB 以內）<input type="file" accept="image/*,.pdf" @change="file = ($event.target as HTMLInputElement).files?.[0] ?? null" /></label>
        <div class="pg-row">
          <button type="button" class="primary" data-save-edit :disabled="busy || !dirty" @click="saveEdit">儲存</button>
          <button type="button" :disabled="busy" @click="editing = false">取消</button>
        </div>
      </div>

      <h3>各期</h3>
      <div class="module-table">
        <table>
          <thead><tr><th>期別</th><th>起訖</th><th class="pg-num">月額</th><th>備註</th></tr></thead>
          <tbody>
            <tr v-for="t in detail.terms" :key="t.term_no">
              <td>第 {{ t.term_no }} 期</td><td>{{ t.start_month }}～{{ t.end_month }}</td><td class="pg-num">{{ money(t.monthly_amount) }}</td>
              <td>{{ t.auto_renewed ? "自動續約" : "" }} {{ t.paused_months.length ? `留停順延：${t.paused_months.join("、")}` : "" }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <h3>逐月時間軸</h3>
      <div class="module-table">
        <table>
          <thead><tr><th>服務月份</th><th>期</th><th>狀態</th><th class="pg-num">金額</th><th class="pg-num">補扣</th><th class="pg-num">實發</th></tr></thead>
          <tbody>
            <tr v-for="s in detail.schedule" :key="s.month">
              <td>{{ s.month }}</td><td>{{ s.term_no }}</td>
              <td>{{ s.confirmed ? "已確認" : "預排" }}{{ s.status === "paused" ? "（留停）" : "" }}</td>
              <td class="pg-num">{{ money(s.base) }}</td><td class="pg-num">{{ money(s.adjust) }}</td><td class="pg-num">{{ money(s.amount) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <template v-if="detail.adjustments.length">
        <h3>補發扣回</h3>
        <ul>
          <li v-for="a in detail.adjustments" :key="a.id">{{ a.pay_month }} 併入：{{ ADJUST_KIND[a.kind] }} {{ a.target_month }} {{ money(a.amount) }} 元（{{ a.reason }}）</li>
        </ul>
      </template>
      <template v-if="detail.refund">
        <h3>退款</h3>
        <p>第 {{ detail.refund.term_no }} 期 {{ money(detail.refund.amount) }} 元，{{ REFUND_STATUS[detail.refund.status] }}</p>
      </template>
      <h3>歷史紀錄</h3>
      <ul>
        <li v-for="e in detail.events" :key="e.id">{{ fmtTime(e.at) }} {{ e.actor_name || "系統" }}：{{ EVENT_LABEL[e.action] || e.action }}{{ e.month ? `（${e.month}）` : "" }}</li>
        <li v-if="!detail.events.length">尚無紀錄</li>
      </ul>
    </template>
  </PgDialog>
  <EndDialog v-if="action === 'end' && c" :contract="c" :version="version" @close="action = ''" @done="done('合約已終止')" @stale="emit('stale')" />
  <ReasonDialog
    v-if="action === 'reopen'"
    title="撤銷終止"
    message="撤銷後合約回到進行中。已有新約或退款已確認時無法撤銷。"
    confirm-text="撤銷終止"
    :action="(reason: string) => pgApi.reopen(contractId, { version, reason })"
    @close="action = ''"
    @done="done('已撤銷終止')"
    @stale="emit('stale')"
  />
  <ReasonDialog
    v-if="action === 'void'"
    title="作廢合約"
    message="只有登錄錯誤、且沒有任何已確認月份的合約可以作廢。"
    confirm-text="確認作廢"
    :action="(reason: string) => pgApi.voidContract(contractId, { version, reason })"
    @close="action = ''"
    @done="done('合約已作廢')"
    @stale="emit('stale')"
  />
</template>
