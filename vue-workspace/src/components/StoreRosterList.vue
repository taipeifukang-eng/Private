<script setup lang="ts">
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount } from "vue";
import { api } from "../api";
import { advanceRun, newRun, type RunState } from "../../../lib/workspace/roster-preview";
import { HQ_ESTIMATE_NOTE, LIST_HEADERS, exportRows, filterSections, listCells, previewOutcome, sectionTitle, type ListMonth, type ListSection, type ListStore, type PreviewFailure } from "../../../lib/workspace/store-roster-list";

// 名單預覽「門市人員列表」檢視（規格 store-roster-list-spec.md）。只讀；未初始化月份沿用分批預覽推算。
const props = defineProps<{ meta: any | null }>();
const months = ref<ListMonth[]>([]);
const stores = ref<ListStore[]>([]);
const month = ref("");
const storeSel = ref("");
const query = ref("");
const sections = shallowRef<ListSection[] | null>(null);
const runState = shallowRef<RunState | null>(null);
// 沒算成功的門市；與 sections 一起更新，畫面不會出現「新的失敗清單配舊的名單」
const failed = shallowRef<PreviewFailure[]>([]);
const loading = ref(false);
const progress = ref("");
const error = ref("");
const exporting = ref(false);
let token = 0;

const current = computed(() => months.value.find((m) => m.month === month.value) || null);
// 預覽月份要靠 meta 的門市清單與兩個月模式旗標，沒載入就不能算
const previewMeta = computed(() => {
  const m = props.meta?.months?.find((x: any) => x.month === month.value);
  const list = (props.meta?.stores || []) as { id: string; store_code: string; store_name: string }[];
  return m && list.length ? { chain: !!m.chain, stores: list } : null;
});
const failedCodes = computed(() => failed.value.map((f) => f.code));
const failedMessages = computed(() => Array.from(new Set(failed.value.map((f) => f.error))));
const stageOneStuck = computed(() => runState.value?.phase === "stage1" && failed.value.length > 0);
// 計算失敗的門市不列段落，避免被看成「0 人」
const shown = computed(() => {
  const ids = new Set(failed.value.map((f) => f.id));
  return filterSections((sections.value || []).filter((s) => !ids.has(s.store_id)), query.value);
});
const emptyText = (s: { hq: boolean }) => (current.value?.initialized && !s.hq ? "本月尚無名單（這家門市這個月還沒初始化或沒有資料）。" : "沒有人員。");

const post = (body: unknown) => api("roster-preview", { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(125000) });

async function loadMonths() {
  error.value = "";
  loading.value = true;
  try {
    const res = await post({ action: "store_list_months" });
    months.value = res.months;
    stores.value = res.stores;
    month.value = months.value.find((m) => m.initialized)?.month || months.value[0]?.month || "";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

// retry：預覽月份只重跑失敗的門市
async function load(retry = false) {
  if (!month.value || !current.value) return;
  const t = ++token;
  loading.value = true;
  error.value = "";
  progress.value = `讀取 ${month.value} 的門市人員…`;
  if (!retry) {
    sections.value = null;
    runState.value = null;
    failed.value = [];
  }
  try {
    let rows: unknown[] | undefined;
    let nextFailed: PreviewFailure[] = [];
    if (!current.value.initialized) {
      const meta = previewMeta.value;
      if (!meta) throw new Error("可預覽的門市資料還沒載入，請稍候再按一次，或重新整理頁面。");
      // 只看總部時不必跑門市預覽
      const hqOnly = stores.value.find((s) => s.id === storeSel.value)?.store_code === "0000";
      const selected = storeSel.value ? meta.stores.filter((s) => s.id === storeSel.value) : meta.stores;
      if (!selected.length && !hqOnly) throw new Error("門市清單已變動，請重新整理頁面。");
      rows = [];
      if (selected.length) {
        const state = await advanceRun((retry && runState.value) || newRun({ month: month.value, chain: meta.chain, all: meta.stores, selected }), {
          call: (req) => api("roster-preview", { method: "POST", body: JSON.stringify({ action: "run_batch", ...req }), signal: AbortSignal.timeout(60000) }),
          onProgress: (p) => { if (t === token) progress.value = `模擬 ${p.month}，第 ${p.batch}／${p.total} 批（門市 ${p.codes.join("、")}）`; },
          shouldStop: () => t !== token,
        });
        if (t !== token) return;
        runState.value = state;
        const outcome = previewOutcome(state);
        nextFailed = outcome.failed;
        // 兩個月模式第一階段沒跑完：沒有名單可列，只顯示失敗門市與重試
        if (!outcome.rows) {
          sections.value = null;
          failed.value = nextFailed;
          return;
        }
        rows = outcome.rows;
      }
      progress.value = "整理門市人員列表…";
    }
    const res = await post({ action: "store_list", month: month.value, store: storeSel.value || null, rows });
    if (t === token) {
      sections.value = res.sections;
      failed.value = nextFailed;
    }
  } catch (e) {
    if (t === token) error.value = (e as Error).message;
  } finally {
    if (t === token) loading.value = false;
  }
}

// 換月份或門市就重抓。已初始化月份直接讀；預覽月份要算很久，按鈕才開始。
watch([month, storeSel], () => {
  token++;
  loading.value = false;
  sections.value = null;
  runState.value = null;
  failed.value = [];
  error.value = "";
  if (current.value?.initialized) void load();
});
onMounted(loadMonths);
onBeforeUnmount(() => { token++; });

async function download() {
  if (exporting.value || !shown.value.length) return;
  if (failedCodes.value.length && !window.confirm(`有 ${failedCodes.value.length} 家門市計算失敗（${failedCodes.value.join("、")}），匯出檔不含這幾家。仍要匯出嗎？`)) return;
  exporting.value = true;
  error.value = "";
  try {
    const { rows, titleRows } = exportRows(shown.value);
    const { storeRosterWorkbook } = await import("../employee-export");
    const url = URL.createObjectURL(new Blob([storeRosterWorkbook(rows, titleRows, [14, 16, 18, 14, 10, 8, 14, 60])], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `門市人員列表_${month.value}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    error.value = "Excel 匯出失敗，請重試。";
  } finally {
    exporting.value = false;
  }
}
</script>
<template>
  <div class="srl" data-testid="store-roster-list">
    <p class="muted">已初始化月份是正式名單；未初始化月份是依目前已登錄的人員異動推算，不會存任何資料。灰色列是當月離職或調出。</p>
    <div class="filters srl-filters">
      <label>月份
        <select v-model="month" aria-label="列表月份" data-testid="srl-month">
          <option v-for="m in months" :key="m.month" :value="m.month">{{ m.month }}{{ m.initialized ? "" : "（預覽）" }}</option>
        </select>
      </label>
      <label>門市
        <select v-model="storeSel" aria-label="列表門市" data-testid="srl-store">
          <option value="">全部門市</option>
          <option v-for="s in stores" :key="s.id" :value="s.id">{{ s.store_code }} {{ s.short_name || s.store_name }}</option>
        </select>
      </label>
      <label>搜尋
        <input v-model="query" aria-label="搜尋員編或姓名" data-testid="srl-search" placeholder="員編或姓名" />
      </label>
      <button v-if="current && !current.initialized" type="button" class="primary" data-testid="srl-run" :disabled="loading || !previewMeta" @click="load()">{{ loading ? "產生中…" : "產生預覽" }}</button>
      <button type="button" data-testid="srl-export" :disabled="exporting || loading || !shown.length" @click="download">{{ exporting ? "匯出中…" : "匯出 Excel" }}</button>
    </div>
    <p v-if="loading" role="status" data-testid="srl-progress">{{ progress || "載入中…" }}</p>
    <p v-if="error" class="notice error" role="alert" data-testid="srl-error">{{ error }}　<button type="button" @click="months.length ? load(!!runState) : loadMonths()">重試</button></p>
    <div v-if="!loading && failedCodes.length" class="notice error" role="alert" data-testid="srl-failed">
      <p v-if="stageOneStuck">第一階段（模擬 {{ runState?.stage1_month }}）有 {{ failedCodes.length }} 家門市失敗（{{ failedCodes.join("、") }}），要先完整算完才能產生 {{ month }} 的列表。</p>
      <p v-else>有 {{ failedCodes.length }} 家門市計算失敗（{{ failedCodes.join("、") }}），下面沒有列出。</p>
      <p v-for="m in failedMessages" :key="m" class="muted">{{ m }}</p>
      <button type="button" class="primary" @click="load(true)">重試失敗的門市</button>
    </div>
    <p v-if="current && !current.initialized && !sections && !loading && !runState" class="muted">{{ month }} 還沒初始化，按「產生預覽」開始推算。<span v-if="!previewMeta">（可預覽的門市資料載入中；一直沒有出現請重新整理頁面。）</span></p>
    <template v-if="sections">
      <p v-if="!shown.length" role="status" data-testid="srl-empty">沒有符合條件的人員。</p>
      <section v-for="s in shown" :key="s.store_id" class="srl-section" data-testid="srl-section" :data-store="s.store_code">
        <h3 data-testid="srl-title">{{ sectionTitle(s) }}</h3>
        <p v-if="s.hq && s.estimated" class="notice" data-testid="srl-hq-note">{{ HQ_ESTIMATE_NOTE }}</p>
        <div class="module-table">
          <table>
            <thead><tr><th v-for="h in LIST_HEADERS" :key="h">{{ h }}</th></tr></thead>
            <tbody>
              <tr v-for="r in s.rows" :key="r.employee_code" data-testid="srl-row" :class="{ left: r.left }">
                <td v-for="(v, i) in listCells(r)" :key="i">{{ v }}</td>
              </tr>
              <tr v-if="!s.rows.length"><td :colspan="LIST_HEADERS.length">{{ emptyText(s) }}</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </div>
</template>
<style scoped>
.srl-filters{display:flex;gap:12px 16px;margin:12px 0;align-items:end;flex-wrap:wrap}.srl-filters>label{min-width:160px}.srl-filters select,.srl-filters input{width:100%}
.srl-section{margin-top:20px}.srl-section h3{margin:0 0 6px;font-size:16px}
.srl-section table{table-layout:fixed;width:100%;min-width:860px}.srl-section th:nth-child(8){width:32%}.srl-section td{overflow-wrap:anywhere}
.left td{color:var(--muted);opacity:.6}
</style>
