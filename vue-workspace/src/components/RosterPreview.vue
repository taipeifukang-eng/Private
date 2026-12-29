<script setup lang="ts">
import { ref, shallowRef, computed, watch, onBeforeUnmount } from "vue";
import { api } from "../api";
import { useWorkspace, useSession, type WorkTab } from "../stores";
import StoreRosterList from "./StoreRosterList.vue";
import { DIFF_LABELS, REMINDER_LABELS, advanceRun, assembleRun, failedStoreIds, newRun, statusLabel, type DiffRow, type RunProgress, type RunState } from "../../../lib/workspace/roster-preview";

// 員工管理「名單預覽」分頁：權限 employees.roster_preview（沒有權限時 Employees.vue 不會掛載本元件）。
// 預覽不會存任何資料；按「產生預覽」才計算。規格：docs/vue-workspace/parity-plan/roster-preview-spec.md
const props = defineProps<{ tab: WorkTab; meta: any | null; healthOn?: boolean }>();
const emit = defineEmits<{ "open-health": [code: string] }>();
const work = useWorkspace();
const session = useSession();
// 與每月人員狀態頁入口同一個判斷（capabilities.monthly）；沒有權限就不顯示前往按鈕與初始化提示
const canMonthly = computed(() => !!session.data?.capabilities.monthly);

// 兩個檢視：總表（原有差異預覽）、門市人員列表。列表第一次切過去才掛載，之後保留狀態。
const view = ref<"summary" | "list">("summary");
const listMounted = ref(false);
function showList() {
  view.value = "list";
  listMounted.value = true;
}
const month = ref("");
const scope = ref<"store" | "hq">("store");
const storeSel = ref("");
const dept = ref("");
const onlyChanges = ref(false);
const running = ref(false);
const error = ref("");
const result = ref<any>(null); // 門市預覽結果（分批合併後的總表）
const runState = shallowRef<RunState | null>(null); // 分批進度與各批結果（重試失敗的門市用）
const batchProgress = ref<RunProgress | null>(null);
let runToken = 0;
const hqResult = ref<any>(null); // 總部預覽結果
const expanded = ref<Set<string>>(new Set());
const healthCodes = ref<Set<string>>(new Set());
const exporting = ref(false);

const months = computed<any[]>(() => props.meta?.months || []);
const current = computed(() => months.value.find((m) => m.month === month.value) || null);
watch(
  () => props.meta,
  (m) => {
    if (!m) return;
    const want = props.tab.payload?.month;
    if (!month.value) month.value = m.months?.some((x: any) => x.month === want) ? want : m.months?.[0]?.month || "";
  },
  { immediate: true },
);
// 換條件後舊結果不再對應畫面上的選項，清掉避免誤讀
watch([month, scope, storeSel], () => {
  runToken++;
  running.value = false;
  runState.value = null;
  batchProgress.value = null;
  result.value = null;
  hqResult.value = null;
  expanded.value = new Set();
  error.value = "";
});

const shown = computed(() => (scope.value === "hq" ? hqResult.value : result.value));
const generatedAt = computed(() => {
  const v = shown.value?.generated_at;
  return v ? new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", dateStyle: "medium", timeStyle: "medium" }).format(new Date(v)) : "";
});
const initByStore = computed(() => new Map<string, any>((result.value?.init?.stores || []).map((s: any) => [s.store_id, s])));
const summaryRows = computed<any[]>(() => result.value?.summary || []);
const singleStore = computed(() => summaryRows.value.length === 1);
const typeLabel = (t: string) => (t === "full_time" ? "正職" : t === "part_time" ? "兼職" : t || "—");
const pharm = (r: any) => (r.is_pharmacist ? "藥師" : "—");
const diffText = (r: DiffRow) => (r.changes || []).map((c) => DIFF_LABELS[c] || c).join("、");
const visibleDiffs = (list: DiffRow[]) => (onlyChanges.value ? list.filter((r) => !r.changes.includes("none")) : list);
const reasonText = (r: any) => (r.partial_month_reason ? r.partial_month_reason + (r.partial_month_days != null ? `（${r.partial_month_days} 天）` : "") : "—");
const statusText = (r: DiffRow) => (r.removed ? `${statusLabel(r.prev_status)}（上月）` : statusLabel(r.monthly_status));

function reminderGroups(st: any) {
  return Object.entries(REMINDER_LABELS)
    .map(([key, label]) => ({ key, label, items: (st?.reminders?.[key] || []) as any[] }))
    .filter((g) => g.items.length);
}
function reminderText(key: string, x: any) {
  const who = `${x.code || ""} ${x.name || ""}`.trim();
  if (key === "pending_transfers") return `${who}（${x.direction === "out" ? "調出" : "調入"}，${x.effective_date || "日期未定"}）`;
  return x.note ? `${who}：${x.note}` : who;
}
const hasNotes = (st: any) => !!(st && (st.class === "manual" || reminderGroups(st).length || st.missing?.length || st.manual?.length || st.based_on_unconfirmed_prev || st.error));

const hqRows = computed<DiffRow[]>(() => visibleDiffs((hqResult.value?.rows || []).filter((r: any) => !dept.value || r.department === dept.value)));
const hqDepartments = computed<string[]>(() => hqResult.value?.departments || props.meta?.departments || []);

function toggle(id: string) {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expanded.value = next;
}
const isOpen = (id: string) => singleStore.value || expanded.value.has(id);

const progress = computed(() => {
  if (scope.value === "hq") return `正在推算 ${month.value} 的總部名單…`;
  const p = batchProgress.value;
  if (!p) return `準備分批模擬 ${month.value} 的名單…`;
  const where = `第 ${p.batch}／${p.total} 批（門市 ${p.codes.join("、")}）`;
  if (p.phases === 2) return p.phase === 1 ? `第一階段：模擬 ${p.month}，${where}` : `第二階段：模擬 ${p.month}，${where}`;
  return `模擬 ${p.month}，${where}`;
});
const stageOneStuck = computed(() => runState.value?.phase === "stage1");
const failedCodes = computed<string[]>(() => {
  const st = runState.value;
  if (!st) return [];
  const names = new Map(st.all.map((s) => [s.id, s.store_code]));
  return failedStoreIds(st).map((id) => names.get(id) || id);
});
const failedMessages = computed<string[]>(() => {
  const st = runState.value;
  return st ? Array.from(new Set([...st.stage1_failed, ...st.main_failed].map((f) => f.error))) : [];
});

// 分批執行：每批只做一小批門市（正式區資料庫一次查詢有時間上限），依序送出、不並行（同月份有鎖）。
async function drive(state: RunState) {
  running.value = true;
  error.value = "";
  const token = ++runToken;
  try {
    const next = await advanceRun(state, {
      call: (req) => api("roster-preview", { method: "POST", body: JSON.stringify({ action: "run_batch", ...req }), signal: AbortSignal.timeout(60000) }),
      onProgress: (p) => { if (token === runToken) batchProgress.value = p; },
      shouldStop: () => token !== runToken,
    });
    if (token !== runToken) return;
    runState.value = next;
    result.value = assembleRun(next);
    void loadHealth();
  } catch (e) {
    if (token === runToken) error.value = (e as Error).message;
  } finally {
    // 換條件時 watch 已經放開 running；這一輪沒被取代才在這裡放開
    if (token === runToken) {
      batchProgress.value = null;
      running.value = false;
    }
  }
}
async function run() {
  if (running.value || !month.value) return;
  if (scope.value === "store") {
    const all = (props.meta?.stores || []) as { id: string; store_code: string; store_name: string }[];
    const selected = storeSel.value ? all.filter((s) => s.id === storeSel.value) : all;
    if (!selected.length) {
      error.value = "沒有可預覽的門市";
      return;
    }
    result.value = null;
    await drive(newRun({ month: month.value, chain: !!current.value?.chain, all, selected }));
    return;
  }
  running.value = true;
  error.value = "";
  const token = ++runToken;
  try {
    const res = await api("roster-preview", {
      method: "POST",
      body: JSON.stringify({ action: "run", month: month.value, scope: "hq", store: null }),
      signal: AbortSignal.timeout(125000),
    });
    if (token === runToken) {
      hqResult.value = res;
      void loadHealth();
    }
  } catch (e) {
    if (token === runToken) error.value = (e as Error).message;
  } finally {
    if (token === runToken) running.value = false;
  }
}
async function retryFailed() {
  if (running.value || !runState.value) return;
  await drive(runState.value);
}
onBeforeUnmount(() => { runToken++; });

// 健檢小記號：有健檢權限才查；沒有就不標。
async function loadHealth() {
  if (!props.healthOn || healthCodes.value.size) return;
  try {
    const d = await api("employee-health");
    healthCodes.value = new Set((d.items || []).filter((r: any) => !r.acked).map((r: any) => String(r.employee_code).toUpperCase()));
  } catch {
    healthCodes.value = new Set();
  }
}
const marked = (code: string) => healthCodes.value.has(String(code).toUpperCase());

function goMonthly() {
  work.open("monthly");
}

// ---- 匯出 ----
function stamp() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(shown.value?.generated_at || Date.now()));
  const g = (t: string) => parts.find((p) => p.type === t)?.value || "";
  return `${g("year")}${g("month")}${g("day")}-${g("hour")}${g("minute")}`;
}
async function download() {
  if (exporting.value || !shown.value) return;
  const failedN = scope.value === "store" ? failedCodes.value.length : 0;
  if (failedN && !window.confirm(`有 ${failedN} 家門市計算失敗（${failedCodes.value.join("、")}），匯出的表上這幾家沒有名單與差異。仍要匯出嗎？`)) return;
  exporting.value = true;
  error.value = "";
  try {
    let summary: { headers: string[]; rows: string[][]; widths: number[] };
    let detail: { headers: string[]; rows: string[][]; widths: number[] };
    if (scope.value === "hq") {
      const list = hqRows.value;
      const byDept = new Map<string, DiffRow[]>();
      for (const r of list) byDept.set(r.department || "（未設定）", [...(byDept.get(r.department || "（未設定）") || []), r]);
      const cnt = (l: DiffRow[], k: string) => String(l.filter((r) => r.changes.includes(k as any)).length);
      summary = {
        headers: ["部門", "預覽人數", "新增", "移除", "狀態變更", "職位變更"],
        rows: Array.from(byDept.entries()).map(([d, l]) => [d, String(l.filter((r) => !r.removed).length), cnt(l, "added"), cnt(l, "removed"), cnt(l, "status"), cnt(l, "position")]),
        widths: [24, 12, 8, 8, 12, 12],
      };
      detail = {
        headers: ["員編", "姓名", "部門", "職位", "狀態", "事件日期", "差異", "造成的異動"],
        rows: list.map((r) => [r.employee_code, r.employee_name, r.department || "", r.position || "", statusText(r), r.event_date || "", diffText(r), r.cause_text]),
        widths: [14, 16, 24, 18, 18, 14, 18, 36],
      };
    } else {
      summary = {
        headers: ["門市代號", "門市", "類型", "預覽人數", "新增", "移除", "狀態變更", "職位變更", "提醒數"],
        rows: summaryRows.value.map((s) => [s.store_code, s.store_name, s.class_label, s.count, s.added, s.removed, s.status_changed, s.position_changed, s.reminders].map(String)),
        widths: [12, 24, 14, 10, 8, 8, 12, 12, 10],
      };
      if (failedN) summary.rows.push([`※ 有 ${failedN} 家門市計算失敗（類型欄標「失敗」）：${failedCodes.value.join("、")}，其名單與差異不完整，請重試後再匯出。`, ...Array(8).fill("")]);
      const lines: string[][] = [];
      for (const s of summaryRows.value)
        for (const r of visibleDiffs(result.value.diffs[s.store_id] || []))
          lines.push([s.store_code, s.store_name, r.employee_code, r.employee_name || "", r.position || "", typeLabel(r.employment_type), pharm(r), statusText(r), r.removed || r.work_days == null ? "" : String(r.work_days), r.removed || reasonText(r) === "—" ? "" : reasonText(r), r.newbie_level || "", diffText(r), r.cause_text]);
      detail = {
        headers: ["門市代號", "門市", "員編", "姓名", "職位", "正兼職", "藥師", "本月狀態", "上班天數", "非整月原因", "新人階段", "差異", "造成的異動"],
        rows: lines,
        widths: [12, 24, 14, 16, 18, 10, 8, 18, 10, 20, 14, 18, 36],
      };
    }
    const { rosterPreviewWorkbook } = await import("../employee-export");
    const url = URL.createObjectURL(new Blob([rosterPreviewWorkbook(summary, detail)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `人員名單預覽_${month.value}_${scope.value === "hq" ? "總部" : "門市"}_${stamp()}.xlsx`;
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
  <section class="rp" data-testid="roster-preview" aria-label="名單預覽">
    <div class="view-tabs" role="group" aria-label="名單預覽檢視">
      <button type="button" data-testid="rp-view-summary" :aria-pressed="view === 'summary'" :class="{ active: view === 'summary' }" @click="view = 'summary'">總表</button>
      <button type="button" data-testid="rp-view-list" :aria-pressed="view === 'list'" :class="{ active: view === 'list' }" @click="showList">門市人員列表</button>
    </div>
    <StoreRosterList v-if="listMounted" v-show="view === 'list'" :meta="meta" />
    <div v-show="view === 'summary'">
    <p class="muted">預覽不會存任何資料；待審核的調店不算進名單，只列在提醒。名單是依目前已登錄的人員異動模擬，初始化前還有新異動就會不同。</p>
    <p v-if="!meta" role="status">載入可預覽的月份…</p>
    <p v-else-if="!months.length" class="notice" role="status">目前找不到各門市的最新名單月份，無法預覽。</p>
    <template v-else>
      <div class="filters rp-filters">
        <label>預覽月份
          <select v-model="month" aria-label="預覽月份" data-testid="rp-month" :disabled="running">
            <option v-for="m in months" :key="m.month" :value="m.month">{{ m.month }}{{ m.chain ? "（先模擬上一個月再推算）" : "" }}</option>
          </select>
        </label>
        <label>範圍
          <select v-model="scope" aria-label="範圍" data-testid="rp-scope" :disabled="running">
            <option value="store">門市</option>
            <option value="hq" :disabled="!meta.hq_store">總部</option>
          </select>
        </label>
        <label v-if="scope === 'store'">門市
          <select v-model="storeSel" aria-label="門市" data-testid="rp-store" :disabled="running">
            <option value="">全部門市</option>
            <option v-for="s in meta.stores" :key="s.id" :value="s.id">{{ s.store_code }} {{ s.store_name }}</option>
          </select>
        </label>
        <label v-else>部門
          <select v-model="dept" aria-label="部門" data-testid="rp-dept">
            <option value="">全部部門</option>
            <option v-for="d in hqDepartments" :key="d" :value="d">{{ d }}</option>
          </select>
        </label>
        <button type="button" class="primary" data-testid="rp-run" :disabled="running || !month" @click="run">{{ running ? "產生中…" : "產生預覽" }}</button>
        <label class="check"><input v-model="onlyChanges" type="checkbox" data-testid="rp-only-changes" />只看有變化</label>
        <button type="button" data-testid="rp-export" :disabled="exporting || running || !shown" @click="download">{{ exporting ? "匯出中…" : "匯出 Excel" }}</button>
      </div>
      <p class="rp-links">
        <button v-if="canMonthly" type="button" data-testid="rp-go-monthly" @click="goMonthly">前往每月人員狀態</button>
        <template v-if="canMonthly">
          <strong v-if="current?.can_init" data-testid="rp-can-init">{{ month }} 已到次月 1 號，可以去全門市初始化了。</strong>
          <span v-else class="muted">{{ month }} 還沒到次月 1 號，不能初始化；這裡只能預覽。</span>
        </template>
      </p>
      <p v-if="running" role="status" data-testid="rp-progress">{{ progress }}</p>
      <div v-if="!running && failedCodes.length" class="notice error" role="alert" data-testid="rp-failed-note">
        <p v-if="stageOneStuck"><strong>第一階段（模擬 {{ runState?.stage1_month }}）有 {{ failedCodes.length }} 家門市失敗，第二階段要等第一階段完整才會開始。</strong>請先重試。</p>
        <p v-else><strong>有 {{ failedCodes.length }} 家門市計算失敗，在總表標為「失敗」，不是被移除的人。</strong></p>
        <p>失敗的門市：{{ failedCodes.join("、") }}</p>
        <p v-for="m in failedMessages" :key="m" class="muted">{{ m }}</p>
        <button type="button" class="primary" data-testid="rp-retry" @click="retryFailed">重試失敗的門市</button>
      </div>
      <p v-if="error" class="notice error" role="alert" data-testid="rp-error">{{ error }}</p>
      <p v-if="shown && generatedAt" class="muted" data-testid="rp-generated">產生時間：{{ generatedAt }}（{{ shown.month }}，與 {{ shown.prev_month }} 比較）<template v-if="scope === 'store'">　門市是分批產生的，產生時間是最後一批完成的時間。</template></p>

      <!-- 總部 -->
      <template v-if="scope === 'hq' && hqResult">
        <p class="notice" data-testid="rp-hq-note">總部是簡易推算：以員工主檔的總部人員為底，套用新進、離職、調入或調出總部、留停與復職。部門與職位是員工主檔目前的值，不追溯；不計算天數與獎金。</p>
        <div class="module-table">
          <table>
            <thead><tr><th>員編</th><th>姓名</th><th>部門</th><th>職位</th><th>狀態</th><th>事件日期</th><th>差異</th><th>造成的異動</th></tr></thead>
            <tbody>
              <tr v-for="r in hqRows" :key="r.employee_code" data-testid="rp-detail-row" :class="{ removed: r.removed }">
                <td>{{ r.employee_code }}<button v-if="marked(r.employee_code)" type="button" class="rp-mark" data-testid="rp-health-mark" title="主檔健檢有未處理項目，點了去看" @click="emit('open-health', r.employee_code)">健檢</button></td>
                <td>{{ r.employee_name }}</td><td>{{ r.department || "—" }}</td><td>{{ r.position || "—" }}</td><td>{{ statusText(r) }}</td><td>{{ r.event_date || "—" }}</td>
                <td data-testid="rp-diff"><span v-for="c in r.changes" :key="c" class="tag" :data-diff="c">{{ DIFF_LABELS[c] }}</span></td>
                <td>{{ r.cause_text || "—" }}</td>
              </tr>
              <tr v-if="!hqRows.length"><td colspan="8">沒有符合條件的人員。</td></tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- 門市 -->
      <template v-if="scope === 'store' && result">
        <div v-if="!singleStore" class="module-table">
          <table>
            <thead><tr><th>門市</th><th>類型</th><th>預覽人數</th><th>新增</th><th>移除</th><th>狀態變更</th><th>職位變更</th><th>提醒數</th></tr></thead>
            <tbody>
              <template v-for="s in summaryRows" :key="s.store_id">
                <tr data-testid="rp-summary-row" class="rp-sum" :aria-expanded="isOpen(s.store_id)" tabindex="0" @click="toggle(s.store_id)" @keydown.enter.prevent="toggle(s.store_id)">
                  <td>{{ isOpen(s.store_id) ? "▾" : "▸" }} {{ s.store_code }} {{ s.store_name }}</td>
                  <td><span class="tag" :data-class="s.class">{{ s.class_label }}</span></td>
                  <td>{{ s.count }}</td><td>{{ s.added }}</td><td>{{ s.removed }}</td><td>{{ s.status_changed }}</td><td>{{ s.position_changed }}</td><td>{{ s.reminders }}</td>
                </tr>
                <tr v-if="isOpen(s.store_id)"><td colspan="8" class="rp-detail-cell">
                  <div class="rp-store">
                    <div v-if="hasNotes(initByStore.get(s.store_id))" class="rp-notes" data-testid="rp-reminders">
                      <p v-if="initByStore.get(s.store_id)?.error" class="notice error">錯誤：{{ initByStore.get(s.store_id).error }}</p>
                      <p v-if="s.class === 'manual'" class="notice" data-testid="rp-manual-note">這家門市沒有上月名單，全部標為新增。</p>
                      <p v-if="initByStore.get(s.store_id)?.based_on_unconfirmed_prev" class="notice">上月名單還沒確認，這份預覽依未確認的上月資料推算。</p>
                      <div v-for="g in reminderGroups(initByStore.get(s.store_id))" :key="g.key"><strong>{{ g.label }}</strong><ul><li v-for="(x, i) in g.items" :key="i">{{ reminderText(g.key, x) }}</li></ul></div>
                      <div v-if="initByStore.get(s.store_id)?.missing?.length"><strong>沒補上的人</strong><ul><li v-for="x in initByStore.get(s.store_id).missing" :key="x.code">{{ x.code }} {{ x.name }}</li></ul></div>
                      <div v-if="initByStore.get(s.store_id)?.manual?.length"><strong>需人工確認</strong><ul><li v-for="x in initByStore.get(s.store_id).manual" :key="x.code">{{ x.code }} {{ x.name }}<small v-if="x.note">：{{ x.note }}</small></li></ul></div>
                    </div>
                    <table v-if="s.class !== 'error' && s.class !== 'failed'" class="rp-detail">
                      <thead><tr><th>員編</th><th>姓名</th><th>職位</th><th>正兼職</th><th>藥師</th><th>本月狀態</th><th>上班天數</th><th>非整月原因</th><th>新人階段</th><th>差異</th><th>造成的異動</th></tr></thead>
                      <tbody>
                        <tr v-for="r in visibleDiffs(result.diffs[s.store_id] || [])" :key="r.employee_code" data-testid="rp-detail-row" :class="{ removed: r.removed }">
                          <td>{{ r.employee_code }}<button v-if="marked(r.employee_code)" type="button" class="rp-mark" data-testid="rp-health-mark" title="主檔健檢有未處理項目，點了去看" @click.stop="emit('open-health', r.employee_code)">健檢</button></td>
                          <td>{{ r.employee_name }}</td><td>{{ r.position || "—" }}</td><td>{{ typeLabel(r.employment_type) }}</td><td>{{ pharm(r) }}</td><td>{{ statusText(r) }}</td>
                          <td>{{ r.removed ? "—" : r.work_days ?? "—" }}</td><td>{{ r.removed ? "—" : reasonText(r) }}</td><td>{{ r.newbie_level || "—" }}</td>
                          <td data-testid="rp-diff"><span v-for="c in r.changes" :key="c" class="tag" :data-diff="c">{{ DIFF_LABELS[c] }}</span></td>
                          <td>{{ r.cause_text || "—" }}</td>
                        </tr>
                        <tr v-if="!visibleDiffs(result.diffs[s.store_id] || []).length"><td colspan="11">沒有符合條件的人員。</td></tr>
                      </tbody>
                    </table>
                  </div>
                </td></tr>
              </template>
              <tr v-if="!summaryRows.length"><td colspan="8">沒有可預覽的門市。</td></tr>
            </tbody>
          </table>
        </div>
        <template v-else>
          <p data-testid="rp-summary-row"><strong>{{ summaryRows[0].store_code }} {{ summaryRows[0].store_name }}</strong>　<span class="tag" :data-class="summaryRows[0].class">{{ summaryRows[0].class_label }}</span>　預覽 {{ summaryRows[0].count }} 人，新增 {{ summaryRows[0].added }}、移除 {{ summaryRows[0].removed }}、狀態變更 {{ summaryRows[0].status_changed }}、職位變更 {{ summaryRows[0].position_changed }}、提醒 {{ summaryRows[0].reminders }}</p>
          <div v-if="hasNotes(initByStore.get(summaryRows[0].store_id))" class="rp-notes" data-testid="rp-reminders">
            <p v-if="initByStore.get(summaryRows[0].store_id)?.error" class="notice error">錯誤：{{ initByStore.get(summaryRows[0].store_id).error }}</p>
            <p v-if="summaryRows[0].class === 'manual'" class="notice" data-testid="rp-manual-note">這家門市沒有上月名單，全部標為新增。</p>
            <p v-if="initByStore.get(summaryRows[0].store_id)?.based_on_unconfirmed_prev" class="notice">上月名單還沒確認，這份預覽依未確認的上月資料推算。</p>
            <div v-for="g in reminderGroups(initByStore.get(summaryRows[0].store_id))" :key="g.key"><strong>{{ g.label }}</strong><ul><li v-for="(x, i) in g.items" :key="i">{{ reminderText(g.key, x) }}</li></ul></div>
            <div v-if="initByStore.get(summaryRows[0].store_id)?.missing?.length"><strong>沒補上的人</strong><ul><li v-for="x in initByStore.get(summaryRows[0].store_id).missing" :key="x.code">{{ x.code }} {{ x.name }}</li></ul></div>
            <div v-if="initByStore.get(summaryRows[0].store_id)?.manual?.length"><strong>需人工確認</strong><ul><li v-for="x in initByStore.get(summaryRows[0].store_id).manual" :key="x.code">{{ x.code }} {{ x.name }}<small v-if="x.note">：{{ x.note }}</small></li></ul></div>
          </div>
          <div v-if="summaryRows[0].class !== 'error' && summaryRows[0].class !== 'failed'" class="module-table">
            <table class="rp-detail">
              <thead><tr><th>員編</th><th>姓名</th><th>職位</th><th>正兼職</th><th>藥師</th><th>本月狀態</th><th>上班天數</th><th>非整月原因</th><th>新人階段</th><th>差異</th><th>造成的異動</th></tr></thead>
              <tbody>
                <tr v-for="r in visibleDiffs(result.diffs[summaryRows[0].store_id] || [])" :key="r.employee_code" data-testid="rp-detail-row" :class="{ removed: r.removed }">
                  <td>{{ r.employee_code }}<button v-if="marked(r.employee_code)" type="button" class="rp-mark" data-testid="rp-health-mark" title="主檔健檢有未處理項目，點了去看" @click="emit('open-health', r.employee_code)">健檢</button></td>
                  <td>{{ r.employee_name }}</td><td>{{ r.position || "—" }}</td><td>{{ typeLabel(r.employment_type) }}</td><td>{{ pharm(r) }}</td><td>{{ statusText(r) }}</td>
                  <td>{{ r.removed ? "—" : r.work_days ?? "—" }}</td><td>{{ r.removed ? "—" : reasonText(r) }}</td><td>{{ r.newbie_level || "—" }}</td>
                  <td data-testid="rp-diff"><span v-for="c in r.changes" :key="c" class="tag" :data-diff="c">{{ DIFF_LABELS[c] }}</span></td>
                  <td>{{ r.cause_text || "—" }}</td>
                </tr>
                <tr v-if="!visibleDiffs(result.diffs[summaryRows[0].store_id] || []).length"><td colspan="11">沒有符合條件的人員。</td></tr>
              </tbody>
            </table>
          </div>
        </template>
      </template>
    </template>
    </div>
  </section>
</template>
<style scoped>
.rp{margin-top:20px}.rp-filters{display:flex;gap:12px 16px;margin:12px 0;align-items:end;flex-wrap:wrap}.rp-filters>label:not(.check){min-width:160px}.rp-filters select{width:100%}.rp-filters .check{display:flex;align-items:center;gap:6px}.rp-filters .check input{width:auto}
.rp-links{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.rp-sum{cursor:pointer}.rp-sum:hover{background:var(--line)}.rp-detail-cell{background:var(--surface);padding:8px 12px}.rp-notes{margin:8px 0;padding:8px 12px;border:1px solid #fcd34d;border-radius:6px;background:#fffbeb}.rp-notes ul{margin:4px 0 8px;padding-left:20px}
.removed td{color:var(--muted);text-decoration:line-through}.removed td:last-child,.removed td:nth-last-child(2){text-decoration:none}
.tag{display:inline-block;margin-right:4px;padding:2px 8px;border-radius:10px;font-size:12px;background:var(--line);color:var(--muted)}.tag[data-diff="added"]{background:#dcfce7;color:#166534}.tag[data-diff="removed"]{background:#fee2e2;color:#991b1b}.tag[data-diff="status"]{background:#fef3c7;color:#92400e}.tag[data-diff="position"]{background:#e0ecff;color:#1d4ed8}.tag[data-class="error"],.tag[data-class="failed"]{background:#fee2e2;color:#991b1b}
.rp-mark{margin-left:6px;padding:0 6px;font-size:11px;border:1px solid #d97706;border-radius:10px;background:#fffbeb;color:#92400e;cursor:pointer}
</style>
