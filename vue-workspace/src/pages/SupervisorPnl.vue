<script setup lang="ts">
// 各督導損益表（第一期：年度營業預算比對與定案）。
// 總部目標與督導預算並排比對，逐店逐月點選營業額、毛利額採用哪一邊，產生定案版損益表，整年一次鎖定。
// 計算全在 lib/workspace/supervisor-pnl/（與 API、Vitest 共用）；本頁的前端純邏輯在 lib/supervisor-pnl-view.ts。
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import Modal from "../components/Modal.vue";
import PnlEditDialog from "../components/supervisor-pnl/PnlEditDialog.vue";
import PnlHistory from "../components/supervisor-pnl/PnlHistory.vue";
import PnlImport from "../components/supervisor-pnl/PnlImport.vue";
import PnlMatrix from "../components/supervisor-pnl/PnlMatrix.vue";
import PnlSeg from "../components/supervisor-pnl/PnlSeg.vue";
import PnlTemplate from "../components/supervisor-pnl/PnlTemplate.vue";
import { taiwanMonth } from "../api";
import { useLatest } from "../lib/ga";
import { downloadSheetsXlsx } from "../lib/xlsx";
import { pnlApi, pnlErrorText, type PnlData } from "../lib/supervisor-pnl-api";
import {
  applyOpsToRows,
  bulkSelection,
  buildColumnDefs,
  buildExportSheets,
  chunkOps,
  computeColumns,
  exportFileName,
  groupBySupervisor,
  periodLabel,
  periodMonths,
  scopeStores,
  toWireOps,
  undecidedByStore,
  visibleStores,
  type AnyOp,
  type ExportView,
  type PeriodKind,
  type PickItem,
  type PnlColumn,
  type WireOp,
} from "../lib/supervisor-pnl-view";
import { listUndecided, planBulkPick, planPickToggle, progressStats } from "../../../lib/workspace/supervisor-pnl/calc";
import type { PickSide, TemplateValues } from "../../../lib/workspace/supervisor-pnl/types";
import type { WorkTab } from "../stores";

defineProps<{ tab: WorkTab }>();

const nowTw = taiwanMonth();
const thisYear = Number(nowTw.slice(0, 4));
// 網址帶 ?pnlYear=YYYY 可直接開指定年度（測試與稽核用，限 2000～2100）；沒帶則依月份預設
const urlYear = Number(new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("pnlYear"));
const year = ref(
  Number.isInteger(urlYear) && urlYear >= 2000 && urlYear <= 2100 ? urlYear : Number(nowTw.slice(5, 7)) >= 10 ? thisYear + 1 : thisYear,
);
const yearOptions = computed(() => {
  const set = new Set([thisYear - 1, thisYear, thisYear + 1, thisYear + 2, year.value]);
  return [...set].sort((a, b) => a - b);
});

const data = ref<PnlData | null>(null);
const loading = ref(false);
const error = ref("");
const message = ref("");
const needReload = ref(false);
const saving = ref(false);
const latest = useLatest();

const section = ref<"pl" | "import" | "tpl" | "hist">("pl");
const scope = ref("all");
const per = ref<PeriodKind>("m");
const pick = ref(0);
const view = ref<"cmp" | "final">("cmp");
const diff = ref(false);
const dense = ref(false);
const focus = ref(false);
const bulkRange = ref<"p" | "y">("p");

async function load(keepMessage = false) {
  const n = latest.next();
  loading.value = true;
  error.value = "";
  needReload.value = false;
  if (!keepMessage) message.value = "";
  try {
    const res = await pnlApi.load(year.value);
    if (!latest.isLatest(n)) return;
    data.value = res;
  } catch (e) {
    if (!latest.isLatest(n)) return;
    data.value = null;
    error.value = pnlErrorText(e);
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
onMounted(() => {
  load();
  document.addEventListener("keydown", onKey);
  document.addEventListener("fullscreenchange", onFullscreen);
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKey);
  document.removeEventListener("fullscreenchange", onFullscreen);
});
watch(year, () => {
  if (Number.isInteger(year.value) && year.value >= 2000 && year.value <= 2100) load();
});

const canManage = computed(() => !!data.value?.caps.manage);
const locked = computed(() => !!data.value?.locked);
const canEdit = computed(() => canManage.value && !locked.value);
const ctx = computed(() => ({ year: year.value, template: data.value?.template as TemplateValues }));
const rows = computed(() => data.value?.rows ?? []);
const shown = computed(() => visibleStores(data.value?.stores ?? [], rows.value));
const groups = computed(() => groupBySupervisor(shown.value));
watch(groups, (g) => {
  if (scope.value !== "all" && !g.some((x) => x.key === scope.value)) scope.value = "all";
});
const scopeOptions = computed(() => [
  { value: "all", label: `全區（${groups.value.length} 個督導區）` },
  ...groups.value.map((g) => ({ value: g.key, label: `${g.name}督導區（${g.stores.length} 店）` })),
]);
const scopeIds = computed(() => scopeStores(groups.value, scope.value).map((s) => s.id));
const months = computed(() => periodMonths(per.value, pick.value));
const plabel = computed(() => periodLabel(per.value, pick.value));
const pickOptions = computed(() =>
  per.value === "m"
    ? Array.from({ length: 12 }, (_, i) => ({ value: i, label: `${i + 1} 月` }))
    : Array.from({ length: 4 }, (_, i) => ({ value: i, label: `Q${i + 1}（${i * 3 + 1}～${i * 3 + 3} 月）` })),
);
function setPer(v: string) {
  per.value = v as PeriodKind;
  pick.value = 0;
}

const columns = computed<PnlColumn[]>(() => {
  if (!data.value) return [];
  const defs = buildColumnDefs(groups.value, scope.value);
  return computeColumns(defs, rows.value, months.value, ctx.value, view.value === "cmp" ? ["hq", "sup"] : ["final"]);
});
const progress = computed(() => progressStats(rows.value, year.value, { storeIds: scopeIds.value, months: months.value }));

/* ---------------- 寫入（點選、補改、例外） ---------------- */
async function saveOps(ops: AnyOp[]): Promise<boolean> {
  const d = data.value;
  if (!d || saving.value) return false;
  if (!ops.length) {
    message.value = "沒有需要變更的格子";
    return true;
  }
  saving.value = true;
  error.value = "";
  message.value = "";
  try {
    let version = d.version;
    for (const chunk of chunkOps(toWireOps(ops))) {
      const res = await pnlApi.save({ year: year.value, version, ops: chunk });
      version = res.version ?? version + 1;
    }
    d.rows = applyOpsToRows(d.rows, ops, year.value);
    d.version = version;
    return true;
  } catch (e) {
    error.value = pnlErrorText(e);
    needReload.value = true;
    return false;
  } finally {
    saving.value = false;
  }
}
function onPick(col: PnlColumn, item: PickItem, side: PickSide) {
  if (!canEdit.value) return;
  void saveOps(planPickToggle(rows.value, year.value, { storeIds: col.storeIds, months: months.value }, item, side));
}
async function onBulk(side: PickSide | null) {
  if (!canEdit.value) return;
  const sel = bulkSelection(scopeIds.value, bulkRange.value, months.value);
  const ops = planBulkPick(rows.value, year.value, sel, side);
  if (side === null && ops.length > 0 && !window.confirm(`要清除 ${ops.length} 格的選擇嗎？`)) return;
  await saveOps(ops);
}

/* ---------------- 補改 ---------------- */
const editing = ref<{ storeId: string; name: string } | null>(null);
const editRow = computed(() =>
  editing.value ? (rows.value.find((r) => r.store_id === editing.value!.storeId && r.month === months.value[0]) ?? null) : null,
);
function openEdit(col: PnlColumn) {
  if (col.store) editing.value = { storeId: col.store.id, name: col.store.shortName };
}
async function saveEdit(ops: WireOp[]) {
  if (await saveOps(ops)) editing.value = null;
}

/* ---------------- 範本 ---------------- */
async function saveTemplate(values: Partial<TemplateValues>) {
  const d = data.value;
  if (!d || saving.value) return;
  saving.value = true;
  error.value = "";
  try {
    await pnlApi.saveTemplate(year.value, d.version, values);
    await load();
    message.value = "範本已儲存，所有門市已套用";
  } catch (e) {
    error.value = pnlErrorText(e);
    needReload.value = true;
  } finally {
    saving.value = false;
  }
}

/* ---------------- 鎖定與解鎖 ---------------- */
const lockOpen = ref(false);
const unlockOpen = ref(false);
const unlockReason = ref("");
const undecided = computed(() => listUndecided(rows.value, year.value));
const undecidedSummary = computed(() => undecidedByStore(undecided.value, data.value?.stores ?? []));
async function doLock() {
  const d = data.value;
  if (!d || saving.value) return;
  saving.value = true;
  error.value = "";
  try {
    await pnlApi.lockYear(year.value, d.version);
    lockOpen.value = false;
    await load();
    message.value = "已鎖定本年度，定案快照已保存";
  } catch (e) {
    error.value = pnlErrorText(e);
    lockOpen.value = false;
    needReload.value = true;
  } finally {
    saving.value = false;
  }
}
async function doUnlock() {
  if (saving.value) return;
  if (!unlockReason.value.trim()) {
    error.value = "請填寫解鎖原因";
    return;
  }
  saving.value = true;
  error.value = "";
  try {
    await pnlApi.unlock(year.value, unlockReason.value.trim());
    unlockOpen.value = false;
    unlockReason.value = "";
    await load();
    message.value = "已解鎖";
  } catch (e) {
    error.value = pnlErrorText(e);
  } finally {
    saving.value = false;
  }
}

/* ---------------- 匯出 ---------------- */
const exportOpen = ref(false);
const exportView = ref<ExportView>("cmp");
const exportQuarters = ref(false);
const exporting = ref(false);
async function doExport() {
  const d = data.value;
  if (!d) return;
  exporting.value = true;
  try {
    const sheets = buildExportSheets({
      year: year.value,
      view: exportView.value,
      groups: groups.value,
      rows: d.rows,
      template: d.template,
      withQuarters: exportQuarters.value,
    });
    await downloadSheetsXlsx(sheets, exportFileName(year.value, exportView.value));
    exportOpen.value = false;
  } catch (e) {
    error.value = pnlErrorText(e);
  } finally {
    exporting.value = false;
  }
}

/* ---------------- 滿版 ---------------- */
function toggleFocus() {
  focus.value = !focus.value;
  if (focus.value) document.documentElement.requestFullscreen?.().catch(() => {});
  else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}
function onKey(e: KeyboardEvent) {
  // 補改、鎖定、解鎖、匯出對話框開著時，Esc 留給對話框，不結束滿版
  if (e.key === "Escape" && focus.value && !editing.value && !lockOpen.value && !unlockOpen.value && !exportOpen.value) toggleFocus();
}
function onFullscreen() {
  if (!document.fullscreenElement && focus.value) focus.value = false;
}

function onImported(text: string) {
  message.value = text;
  void load(true);
}
const lockedAtText = computed(() =>
  data.value?.lockedAt ? new Date(data.value.lockedAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false }) : "",
);
const hasData = computed(() => shown.value.length > 0);
</script>

<template>
  <div class="pnl-page" :class="{ focus }">
    <header v-if="!focus" class="pnl-top">
      <span class="crumb">組織與門市 › 各督導損益表</span>
      <h1>{{ year }} 年度營業預算</h1>
      <span v-if="locked" class="badge-lock">已鎖定　{{ lockedAtText }}</span>
      <span v-else-if="data" class="badge-open">未鎖定</span>
      <span class="sp"></span>
      <button v-if="canManage && !locked" type="button" class="primary" :disabled="saving || !hasData" @click="lockOpen = true">鎖定整年</button>
      <button v-if="canManage && locked" type="button" :disabled="saving" @click="unlockOpen = true">解鎖…</button>
    </header>

    <div v-if="error" class="notice error" role="alert">
      {{ error }}
      <button type="button" @click="load()">重新載入</button>
    </div>
    <div v-else-if="needReload" class="notice">資料可能已變動，建議<button type="button" @click="load()">重新載入</button></div>
    <div v-if="message" class="notice success" role="status">{{ message }}</div>

    <div v-if="!focus" class="pnl-bar">
      <label>年度
        <select v-model.number="year" :disabled="loading">
          <option v-for="y in yearOptions" :key="y" :value="y">{{ y }}</option>
        </select>
      </label>
      <label v-if="section === 'pl'">範圍
        <select v-model="scope">
          <option v-for="o in scopeOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
      </label>
      <div v-if="section === 'pl'" class="fld"><span>期間</span>
        <PnlSeg :options="[['m', '月'], ['q', '季'], ['y', '年']]" :model-value="per" label="期間" @update:model-value="setPer" />
      </div>
      <label v-if="section === 'pl' && per !== 'y'">{{ per === "m" ? "月份" : "季度" }}
        <select v-model.number="pick">
          <option v-for="o in pickOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
      </label>
      <div v-if="section === 'pl'" class="fld"><span>檢視</span>
        <PnlSeg :options="[['cmp', canEdit ? '對照＋點選' : '對照'], ['final', '定案版']]" v-model="view" label="檢視" />
      </div>
      <span class="sp"></span>
      <template v-if="section === 'pl'">
        <div class="fld"><span>字級</span>
          <PnlSeg :options="[['n', '標準'], ['d', '緊湊']]" :model-value="dense ? 'd' : 'n'" label="字級" @update:model-value="(v) => (dense = v === 'd')" />
        </div>
        <button type="button" :disabled="!hasData" @click="exportOpen = true">匯出 Excel</button>
        <button type="button" @click="toggleFocus">⤢ 滿版檢視</button>
      </template>
    </div>

    <div v-if="!focus" class="pnl-tabs" role="tablist">
      <button type="button" role="tab" :class="{ on: section === 'pl' }" :aria-selected="section === 'pl'" @click="section = 'pl'">損益表</button>
      <button v-if="canManage" type="button" role="tab" :class="{ on: section === 'import' }" :aria-selected="section === 'import'" @click="section = 'import'">匯入</button>
      <button type="button" role="tab" :class="{ on: section === 'tpl' }" :aria-selected="section === 'tpl'" @click="section = 'tpl'">統一費用範本</button>
      <button type="button" role="tab" :class="{ on: section === 'hist' }" :aria-selected="section === 'hist'" @click="section = 'hist'">上傳與鎖定紀錄</button>
    </div>

    <div class="pnl-panel">
      <p v-if="loading && !data" class="muted">載入中…</p>

      <template v-if="data && section === 'pl'">
        <template v-if="hasData">
          <div class="pnl-tool">
            <template v-if="focus">
              <button type="button" @click="toggleFocus">↙ 結束滿版（Esc）</button>
              <span class="muted">{{ scope === "all" ? "全區" : scope || "未指派" }}・{{ plabel }}・{{ view === "final" ? "定案版" : "對照" }}</span>
            </template>
            <span class="prog">
              {{ view === "final" ? "定案版損益表" : "定案進度" }}（{{ plabel }}）：<b>{{ progress.done }}</b> / {{ progress.total }} 格
              <template v-if="progress.total">（總部 {{ progress.hq }}、督導 {{ progress.sup }}）</template>
            </span>
            <template v-if="view === 'cmp'">
              <template v-if="canEdit">
                <button type="button" :disabled="saving" @click="onBulk('hq')">整區全採總部</button>
                <button type="button" :disabled="saving" @click="onBulk('sup')">整區全採督導</button>
                <button type="button" :disabled="saving" @click="onBulk(null)">清除選擇</button>
                <label class="inline">批次範圍
                  <select v-model="bulkRange">
                    <option value="p">目前期間</option>
                    <option value="y">全年 12 個月</option>
                  </select>
                </label>
              </template>
              <span v-else-if="locked" class="muted">本年度已鎖定，唯讀</span>
              <span v-else class="muted">唯讀（沒有管理權限）</span>
              <label class="inline"><input v-model="diff" type="checkbox" />顯示差異欄</label>
            </template>
            <span v-else class="muted">營業額、毛利額依點選；未選的格子暫用督導數字（灰斜體）。其餘科目用督導填的與統一範本。</span>
            <span v-if="saving" class="muted">儲存中…</span>
          </div>
          <PnlMatrix
            :columns="columns"
            :view="view"
            :diff="diff"
            :period-label="plabel"
            :rows="rows"
            :year="year"
            :months="months"
            :can-pick="canEdit && !saving"
            :can-edit="canEdit"
            :dense="dense"
            :focus="focus"
            @pick="onPick"
            @edit="openEdit"
          />
        </template>
        <div v-else class="empty-box">
          <p>{{ year }} 年度還沒有資料。</p>
          <p v-if="canManage" class="muted">到「匯入」分頁先匯入總部年度目標 JSON 與督導預算 Excel。</p>
          <p v-else class="muted">請聯絡有管理權限的同仁匯入資料。</p>
        </div>
      </template>

      <PnlImport
        v-else-if="data && section === 'import' && canManage"
        :key="year"
        :year="year"
        :stores="data.storeOptions"
        :aliases="data.aliases"
        :locked="locked"
        @done="onImported"
      />
      <PnlTemplate
        v-else-if="data && section === 'tpl'"
        :template="data.template"
        :rows="rows"
        :stores="data.stores"
        :editable="canEdit"
        :busy="saving"
        @save="saveTemplate"
        @ops="saveOps"
      />
      <PnlHistory v-else-if="data && section === 'hist'" :uploads="data.uploads" :locks="data.locks" :stores="data.stores" />
    </div>

    <PnlEditDialog
      v-if="editing"
      :store-id="editing.storeId"
      :store-name="editing.name"
      :month="months[0]"
      :row="editRow"
      :template="data!.template"
      :busy="saving"
      @cancel="editing = null"
      @save="saveEdit"
    />

    <Modal v-if="lockOpen" title="鎖定整年" :busy="saving" @cancel="lockOpen = false">
      <p>鎖定後，{{ year }} 年度全部門市、12 個月的點選、補改、範本與匯入都會拒絕寫入，只有管理權限者能解鎖（需填原因）。系統會保存一份完整的定案快照。</p>
      <p v-if="undecided.length" class="notice">
        還有 <b>{{ undecided.length }}</b> 格營業額／毛利額尚未點選，鎖定時這些格子會以<b>督導數字</b>定案。
        <span class="muted">未點選較多的門市：{{ undecidedSummary.slice(0, 8).map((x) => `${x.name} ${x.count}`).join("、") }}{{ undecidedSummary.length > 8 ? "…" : "" }}</span>
      </p>
      <p v-else class="notice success">所有格子都已點選。</p>
      <div class="dialog-actions">
        <button type="button" :disabled="saving" @click="lockOpen = false">取消</button>
        <button type="button" class="primary" :disabled="saving" @click="doLock">{{ saving ? "鎖定中…" : undecided.length ? "仍要鎖定" : "鎖定" }}</button>
      </div>
    </Modal>

    <Modal v-if="unlockOpen" title="解鎖" :busy="saving" @cancel="unlockOpen = false">
      <label class="block">解鎖原因（必填，會留在紀錄裡）
        <textarea v-model="unlockReason" rows="3" maxlength="300"></textarea>
      </label>
      <div class="dialog-actions">
        <button type="button" :disabled="saving" @click="unlockOpen = false">取消</button>
        <button type="button" class="primary" :disabled="saving || !unlockReason.trim()" @click="doUnlock">{{ saving ? "解鎖中…" : "解鎖" }}</button>
      </div>
    </Modal>

    <Modal v-if="exportOpen" title="匯出 Excel" :busy="exporting" @cancel="exportOpen = false">
      <p class="muted">每月一張工作表，加上「年度彙總」。內容含全部門市與督導小計、全區合計。</p>
      <fieldset class="exp">
        <legend>版本</legend>
        <label><input v-model="exportView" type="radio" value="cmp" />對照版（督導｜總部並排）</label>
        <label><input v-model="exportView" type="radio" value="final" />定案版（依點選結果）</label>
      </fieldset>
      <label class="inline"><input v-model="exportQuarters" type="checkbox" />另外加上各季（Q1～Q4）</label>
      <div class="dialog-actions">
        <button type="button" :disabled="exporting" @click="exportOpen = false">取消</button>
        <button type="button" class="primary" :disabled="exporting" @click="doExport">{{ exporting ? "產生中…" : "匯出" }}</button>
      </div>
    </Modal>
  </div>
</template>

<style scoped>
.pnl-page {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.pnl-page.focus {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--canvas);
  padding: 6px;
  overflow: auto;
}
.pnl-top {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  align-items: baseline;
}
.pnl-top h1 {
  font-size: 22px;
  line-height: 1.15;
  margin: 0;
}
.crumb,
.muted {
  color: var(--muted);
  font-size: 13px;
}
.sp {
  flex: 1;
}
.badge-lock,
.badge-open {
  font-size: 13px;
  font-weight: 600;
  border-radius: 999px;
  padding: 2px 10px;
  border: 1px solid var(--line);
}
.badge-lock {
  background: color-mix(in srgb, var(--danger) 12%, var(--surface));
  border-color: var(--danger);
  color: var(--danger);
}
.badge-open {
  color: var(--primary);
}
.pnl-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  align-items: flex-end;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 8px 12px;
}
.pnl-bar label,
.pnl-bar .fld {
  display: flex;
  flex-direction: column;
  font-size: 12px;
  color: var(--muted);
  gap: 2px;
}
.pnl-bar select {
  min-height: 38px;
}
.pnl-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin-bottom: -9px;
  position: relative;
  z-index: 1;
}
.pnl-tabs button {
  border-bottom: 0;
  border-radius: 9px 9px 0 0;
  background: var(--soft);
  color: var(--muted);
  min-height: 40px;
}
.pnl-tabs button.on {
  background: var(--surface);
  color: var(--ink);
  border-top: 3px solid var(--primary);
}
.pnl-panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 0 10px 10px 10px;
  padding: 8px;
  min-width: 0;
}
.focus .pnl-panel {
  border-radius: 8px;
}
.pnl-tool {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  align-items: center;
  margin-bottom: 6px;
  font-size: 13px;
}
.prog {
  font-weight: 600;
}
.prog b {
  color: var(--primary);
}
label.inline {
  display: inline-flex;
  flex-direction: row;
  gap: 6px;
  align-items: center;
  font-size: 13px;
}
label.inline input[type="checkbox"] {
  width: 16px;
  height: 16px;
  min-height: 0;
}
.empty-box {
  padding: 30px 12px;
  text-align: center;
}
label.block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
label.block textarea {
  width: 100%;
}
.exp {
  border: 1px solid var(--line);
  border-radius: 8px;
  margin: 8px 0;
  display: grid;
  gap: 6px;
}
.exp label {
  display: flex;
  gap: 8px;
  align-items: center;
}
.exp input {
  min-height: 0;
}
@media (max-width: 700px) {
  .pnl-tabs {
    flex-wrap: nowrap;
    overflow-x: auto;
    margin-bottom: 0;
  }
  .pnl-tabs button {
    flex: 0 0 auto;
  }
  .pnl-top h1 {
    font-size: 18px;
  }
  .pnl-bar {
    padding: 8px;
  }
  .pnl-bar label,
.pnl-bar .fld {
    flex: 1 1 140px;
  }
  .pnl-tool button {
    flex: 1 1 auto;
  }
}
</style>
