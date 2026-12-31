<script setup lang="ts">
// 每月名單：草稿即時計算，確認後鎖定快照；補發扣回在同頁新增。
// franchise＝「加盟店藥師」分頁：只列 FKF 人員；確認、匯出、解除鎖定只在「每月名單」做（全月一起）。
import { computed, ref, watch } from "vue";
import PgDialog from "./PgDialog.vue";
import ReasonDialog from "./ReasonDialog.vue";
import AdjustDialog from "./AdjustDialog.vue";
import { useSubmit } from "./submit";
import { pgApi, pgErrorText } from "../../lib/pharmacist-guarantee-api";
import { downloadSheetsXlsx } from "../../lib/xlsx";
import {
  ADJUST_KIND, MONTH_STATE, TERM_LABEL, addMonths, byFranchise, exportAoa, exportBlockReason, exportName, fmtTime, isFranchiseBlocker, lineSummary, lineTags,
  money, monthHeading,
} from "../../lib/pharmacist-guarantee-view";
import type { PgAdjustment, PgOverview } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{ overview: PgOverview; loading?: boolean; franchise?: boolean }>();
const emit = defineEmits<{ month: [string]; changed: [string]; stale: []; view: [string] }>();
const m = computed(() => props.overview.month);
const caps = computed(() => props.overview.caps);
const confirmed = computed(() => m.value.state === "confirmed");
const lines = computed(() => byFranchise(m.value.lines, !!props.franchise));
const summary = computed(() => lineSummary(lines.value));
const renewed = computed(() => byFranchise(m.value.renewed, !!props.franchise));
// 確認鎖定是全月一起：m.people／m.total 含加盟，這裡只是分列給人核對
const franchiseLines = computed(() => byFranchise(m.value.lines, true));
const franchiseSum = computed(() => lineSummary(franchiseLines.value));
const directSum = computed(() => lineSummary(byFranchise(m.value.lines, false)));
const adjustments = computed(() => byFranchise(props.overview.adjustments, !!props.franchise).filter((a) => a.pay_month === m.value.month));
const exportReason = computed(() => exportBlockReason(m.value));
// 加盟分頁只列自己人造成的原因；每月名單列全部（確認是全月一起）
const blockers = computed(() => (props.franchise ? m.value.blockers.filter(isFranchiseBlocker) : m.value.blockers));

const dialog = ref<"" | "confirm" | "unlock" | "adjust" | "delete">("");
const editing = ref<PgAdjustment | null>(null);
// 確認／解鎖對話框只對開啟時的月份有效：版本衝突或月份換了就關閉，避免誤按到下一個月
const dialogMonth = ref("");
const closedNotice = ref("");
const monthBound = () => dialog.value === "confirm" || dialog.value === "unlock";
function closeBound(reason: string) {
  dialog.value = "";
  closedNotice.value = `${reason}\n對話框已關閉，目前顯示 ${m.value.month}，請核對月份與金額後再操作。`;
}
const { busy, error, run } = useSubmit(() => {
  if (monthBound()) closeBound(error.value);
  emit("stale");
});
watch(() => m.value.month, (month) => {
  if (monthBound() && month !== dialogMonth.value) closeBound(`${dialogMonth.value} 的名單狀態已變更。`);
  else if (closedNotice.value) closedNotice.value = closedNotice.value.replace(/目前顯示 \d{4}-\d{2}/, `目前顯示 ${month}`);
});
function done(text: string) {
  dialog.value = "";
  emit("changed", text);
}
function open(kind: "confirm" | "unlock" | "adjust" | "delete", adjustment: PgAdjustment | null = null) {
  error.value = "";
  closedNotice.value = "";
  dialogMonth.value = m.value.month;
  editing.value = adjustment;
  dialog.value = kind;
}
async function confirmMonth() {
  const ok = await run(async () => {
    await pgApi.confirm(m.value.month, { version: props.overview.version, expectedTotal: m.value.total, expectedPeople: m.value.people });
  });
  if (ok) done(`${m.value.month} 名單已確認鎖定`);
}
async function removeAdjustment() {
  const target = editing.value;
  if (!target) return;
  if (await run(async () => void (await pgApi.deleteAdjustment(target.id, props.overview.version)))) done("已刪除補發扣回");
}
const exporting = ref(false);
const exportError = ref("");
async function doExport() {
  if (exportReason.value) return;
  exporting.value = true;
  exportError.value = "";
  try {
    const res = await pgApi.exportRows(m.value.month);
    await downloadSheetsXlsx([{ name: "藥師服務年限保證金", aoa: exportAoa(res.rows) }], exportName(res.month));
  } catch (e) {
    exportError.value = pgErrorText(e);
  } finally {
    exporting.value = false;
  }
}
function pickMonth(value: string) {
  if (/^\d{4}-\d{2}$/.test(value)) emit("month", value);
}
</script>
<template>
  <section data-pg-month>
    <div class="pg-row pg-toolbar">
      <div class="pg-monthnav">
        <button type="button" :disabled="loading" @click="pickMonth(addMonths(m.month, -1))">上個月</button>
        <input type="month" data-month aria-label="服務月份" title="服務月份" :value="m.month" :disabled="loading" @change="pickMonth(($event.target as HTMLInputElement).value)" />
        <button type="button" :disabled="loading" @click="pickMonth(addMonths(m.month, 1))">下個月</button>
        <button v-if="m.month !== overview.nextMonth" type="button" :disabled="loading" @click="pickMonth(overview.nextMonth)">回到待確認月份</button>
      </div>
      <h2 data-heading>{{ monthHeading(m.month) }}</h2>
      <div class="pg-summary">
        <span>人數 <strong data-people>{{ summary.people }}</strong> 人</span>
        <span>總額 <strong data-total>{{ money(summary.total) }}</strong> 元</span>
        <span>狀態 <strong data-state>{{ MONTH_STATE[m.state] }}</strong></span>
      </div>
      <div class="pg-actions">
        <button v-if="!franchise && caps.confirm && !confirmed" type="button" class="primary" data-confirm :disabled="loading || !m.canConfirm" @click="open('confirm')">確認本月名單</button>
        <button v-if="!franchise" type="button" data-export :disabled="loading || exporting || !!exportReason" @click="doExport">{{ exporting ? "匯出中…" : "匯出 Excel" }}</button>
        <button v-if="caps.edit" type="button" data-add-adjust @click="open('adjust')">新增補發扣回</button>
        <button v-if="!franchise && caps.admin && confirmed && m.canUnlock" type="button" class="danger" data-unlock @click="open('unlock')">解除鎖定</button>
      </div>
    </div>
    <div class="pg-status">
      <p v-if="confirmed && m.run" class="pg-hint" data-run-info>
        {{ m.run.source === "import" ? "匯入的歷史月份（不可解除鎖定）。" : "" }}由 {{ m.run.confirmed_by_name || "系統" }} 於 {{ fmtTime(m.run.confirmed_at) }} 確認。
      </p>
      <div v-if="!confirmed && blockers.length" class="notice pg-blockers" data-blockers>
        <strong>目前不能確認：</strong>
        <span v-for="b in blockers" :key="b">{{ b }}{{ !franchise && isFranchiseBlocker(b) ? "（加盟店藥師，列在「加盟店藥師」分頁）" : "" }}</span>
      </div>
      <p v-if="franchise" class="pg-hint" data-franchise-note>確認本月名單請到「每月名單」分頁一起做；這裡的人不列入匯出。</p>
      <template v-else>
        <p v-if="exportReason" class="pg-hint" data-export-reason>{{ exportReason }}</p>
        <p v-if="franchiseLines.length" class="pg-hint" data-franchise-hint>
          另有加盟店藥師 {{ franchiseSum.people }} 人、{{ money(franchiseSum.total) }} 元，列在「加盟店藥師」分頁，不列入匯出。
        </p>
      </template>
    </div>
    <p v-if="exportError" class="notice error" role="alert">{{ exportError }}</p>
    <p v-if="closedNotice" class="notice error pg-notice" role="alert" data-dialog-closed>{{ closedNotice }}</p>

    <div v-if="renewed.length" class="notice" data-renewed>
      <strong>本月自動續約（{{ renewed.length }} 人）：</strong>
      {{ renewed.map((l) => `${l.employee_name}（${l.employee_code}）`).join("、") }}
    </div>

    <div class="module-table">
      <table class="pg-nowrap">
        <thead>
          <tr>
            <th>門市</th><th>員編</th><th>姓名</th><th>年限</th><th>第幾期第幾月</th>
            <th class="pg-num">本月金額</th><th class="pg-num">補扣</th><th class="pg-num">實發</th><th>備註</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="l in lines" :key="l.contract_id">
            <td><span class="pg-store" :title="`${l.store_code} ${l.store_name}`">{{ l.store_code }} {{ l.store_name }}</span></td>
            <td>{{ l.employee_code }}</td>
            <td><button type="button" @click="emit('view', l.contract_id)">{{ l.employee_name }}</button></td>
            <td>{{ TERM_LABEL(l.term_years) }}</td>
            <td>第 {{ l.term_no }} 期第 {{ l.term_month_no }} 月</td>
            <td class="pg-num">{{ money(l.base) }}</td>
            <td class="pg-num">{{ money(l.adjust) }}</td>
            <td class="pg-num"><strong>{{ money(l.amount) }}</strong></td>
            <td><span v-for="t in lineTags(l)" :key="t" class="pg-tag">{{ t }}</span>{{ l.note }}</td>
          </tr>
          <tr v-if="!lines.length"><td colspan="9">{{ franchise ? "這個月份沒有加盟店藥師要發放" : "這個月份沒有人要發放" }}</td></tr>
        </tbody>
      </table>
    </div>

    <template v-if="adjustments.length">
      <h3>本月併入的補發扣回</h3>
      <div class="module-table">
        <table class="pg-nowrap">
          <thead><tr><th>員編／姓名</th><th>類型</th><th>服務月份</th><th class="pg-num">金額</th><th>原因</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="a in adjustments" :key="a.id">
              <td>{{ a.employee_code }} {{ a.employee_name }}</td>
              <td>{{ ADJUST_KIND[a.kind] }}</td>
              <td>{{ a.target_month }}</td>
              <td class="pg-num">{{ money(a.amount) }}</td>
              <td>{{ a.reason }}<small>{{ a.created_by_name || "" }}</small></td>
              <td>
                <template v-if="caps.edit && !a.locked">
                  <button type="button" data-edit-adjust @click="open('adjust', a)">修改</button>
                  <button type="button" class="danger" data-delete-adjust @click="open('delete', a)">刪除</button>
                </template>
                <span v-else>—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <PgDialog v-if="dialog === 'confirm'" title="確認本月名單" :busy="busy" :error="error" @close="dialog = ''">
      <div v-if="franchiseLines.length" data-confirm-text>
        <p>{{ monthHeading(m.month) }}：</p>
        <p>直營 <strong>{{ directSum.people }}</strong> 人，金額 <strong>{{ money(directSum.total) }}</strong> 元</p>
        <p>加盟店藥師 <strong>{{ franchiseSum.people }}</strong> 人，金額 <strong>{{ money(franchiseSum.total) }}</strong> 元（不列入匯出）</p>
        <p>合計共 <strong>{{ m.people }}</strong> 人，總額 <strong>{{ money(m.total) }}</strong> 元。</p>
      </div>
      <p v-else data-confirm-text>{{ monthHeading(m.month) }}：共 <strong>{{ m.people }}</strong> 人，總額 <strong>{{ money(m.total) }}</strong> 元。</p>
      <p>確認後名單會鎖定並保存快照，請先核對人數與金額。</p>
      <template #actions>
        <button type="button" class="primary" data-submit :disabled="busy || !m.canConfirm" @click="confirmMonth">{{ busy ? "處理中…" : "確認鎖定" }}</button>
      </template>
    </PgDialog>
    <ReasonDialog
      v-if="dialog === 'unlock'"
      title="解除鎖定"
      :message="`解除 ${dialogMonth} 的鎖定後，名單會回到草稿並重新計算。`"
      confirm-text="解除鎖定"
      :action="(reason: string) => pgApi.unlock(dialogMonth, { version: overview.version, reason })"
      @close="dialog = ''"
      @done="done(`${dialogMonth} 已解除鎖定`)"
      @stale="closeBound('資料已被其他人更新。'); emit('stale')"
    />
    <AdjustDialog
      v-if="dialog === 'adjust'"
      :overview="overview"
      :adjustment="editing"
      :only="franchise ? 'franchise' : 'direct'"
      @close="dialog = ''"
      @done="done('已儲存補發扣回')"
      @stale="emit('stale')"
    />
    <PgDialog v-if="dialog === 'delete' && editing" title="刪除補發扣回" :busy="busy" :error="error" @close="dialog = ''">
      <p>確認刪除 {{ editing.employee_name }} 的{{ ADJUST_KIND[editing.kind] }} {{ money(editing.amount) }} 元？</p>
      <template #actions>
        <button type="button" class="primary danger" data-submit :disabled="busy" @click="removeAdjustment">確認刪除</button>
      </template>
    </PgDialog>
  </section>
</template>
