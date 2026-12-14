<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { Download } from "lucide-vue-next";
import AssetSitePicker from "../../components/ga/AssetSitePicker.vue";
import DueNoteDialog from "../../components/ga/DueNoteDialog.vue";
import DueStatusDialog from "../../components/ga/DueStatusDialog.vue";
import GaShell from "../../components/ga/GaShell.vue";
import { useDebounced, useGaGuard, useLatest, useRefreshOnActivate } from "../../lib/ga";
import {
  DUE_MESSAGES, DUE_SOURCES, DUE_SOURCE_TAB_LABELS, DUE_SOURCE_LABELS, DUE_STATUS_LABELS, DUE_TABS, DUE_TAB_LABELS, LIFE_UNSET_LABELS, daysLeftText, downloadDueRoster,
  DUE_SELECT_ALL_MAX, loadDueBoard, loadDueMatching, loadDueUnset, loadDueWarrantyUnset, WARRANTY_UNSET_LABEL, type DueBoard, type DueRow, type DueSource, type DueStatus, type DueStatusFilter, type DueStatusResult, type DueTabFilter, type DueUnsetRow,
} from "../../lib/ga-due-board";
import type { WorkTab } from "../../stores";

// 到期提醒看板（第二批 E 組）：廠商合約、設備保固、設備年限三種來源統一在這裡看，分頁籤（已逾期、30、60、90 天內）。
// 一台一列；總務可勾選多筆批次標處理狀態，店長只能留備註。已退役、已報廢的設備不列入；到期日當天結束才算逾期。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const payload = (props.tab.payload || {}) as { source?: string; range?: string };

const source = ref<DueSource | "">(DUE_SOURCES.includes(payload.source as DueSource) ? (payload.source as DueSource) : "");
const tabFilter = ref<DueTabFilter>(payload.range === "within30" ? "within30" : "all");
const status = ref<DueStatusFilter>("open");
const storeId = ref("");
const search = ref("");
const debounced = useDebounced(search, 300);
const page = ref(1);
const pageSize = ref(20);

const data = ref<DueBoard | null>(null);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const latest = useLatest();
const rows = computed(() => data.value?.data || []);
const total = computed(() => data.value?.total || 0);
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));
const sources = computed<DueSource[]>(() => data.value?.sources || []);
const canManage = computed(() => !!data.value?.canManage);
const counts = computed(() => data.value?.counts || { overdue: 0, d30: 0, d60: 0, d90: 0, within30: 0, all: 0 });

const key = (r: { source: string; ref_id: string; due_date: string }) => `${r.source}|${r.ref_id}|${r.due_date}`;
// 選取可以跨頁保留（Map 記住整列）；換篩選條件或標完狀態後清空。
const selected = ref<Map<string, DueRow>>(new Map());
const selectedRows = computed(() => [...selected.value.values()]);
const overLimit = computed(() => selectedRows.value.length > DUE_SELECT_ALL_MAX);
const allOnPage = computed(() => rows.value.length > 0 && rows.value.every((r) => selected.value.has(key(r))));
function toggle(r: DueRow) {
  const next = new Map(selected.value);
  if (next.has(key(r))) next.delete(key(r)); else next.set(key(r), r);
  selected.value = next;
}
function toggleAll() {
  const next = new Map(selected.value);
  if (allOnPage.value) rows.value.forEach((r) => next.delete(key(r))); else rows.value.forEach((r) => next.set(key(r), r));
  selected.value = next;
}
// 「選取符合篩選的全部」：依目前篩選條件取回項目（上限 200 筆，與批次上限相同）。
const selectingAll = ref(false);
async function selectAllMatching() {
  if (selectingAll.value) return;
  selectingAll.value = true;
  error.value = "";
  try {
    const res = await loadDueMatching({ source: source.value, tab: tabFilter.value, status: status.value, storeId: storeId.value, q: debounced.value });
    selected.value = new Map(res.rows.map((r) => [key(r), r] as [string, DueRow]));
    notice.value = res.truncated ? `符合條件共 ${res.total} 筆，已先選前 ${DUE_SELECT_ALL_MAX} 筆（批次一次最多 ${DUE_SELECT_ALL_MAX} 筆），處理完再選下一批。` : `已選取符合條件的全部 ${res.rows.length} 筆。`;
  } catch (e) { error.value = (e as Error).message; } finally { selectingAll.value = false; }
}

async function load() {
  if (!allowed.value) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const res = await loadDueBoard({ source: source.value, tab: tabFilter.value, status: status.value, storeId: storeId.value, q: debounced.value, page: page.value, pageSize: pageSize.value });
    if (!latest.isLatest(n)) return;
    data.value = res;
    // 目前選的來源沒有權限時（例如店長沒有合約），退回第一個可看的來源。
    if (source.value && !res.sources.includes(source.value)) source.value = "";
  } catch (e) {
    if (latest.isLatest(n)) { data.value = null; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
watch([source, tabFilter, status, storeId, debounced, pageSize], () => { page.value = 1; selected.value = new Map(); load(); });
watch(page, load);
onMounted(load);
useRefreshOnActivate(props.tab, load);

// ------------------------------------------------------------------------------------------ 批次標狀態與備註
const statusDialog = ref<{ status: DueStatus } | null>(null);
const noteRow = ref<DueRow | null>(null);
function afterStatus(r: DueStatusResult) {
  notice.value = `已更新 ${r.updated} 筆${r.skipped.length ? `，${r.skipped.length} 筆略過` : ""}。`;
  selected.value = new Map();
  void load();
}

// ------------------------------------------------------------------------------------------ 未設年限清單與清冊
const unsetOpen = ref(false);
const unsetRows = ref<DueUnsetRow[]>([]);
const unsetTotal = ref(0);
const unsetPage = ref(1);
const unsetReason = ref("");
const unsetBusy = ref(false);
const unsetError = ref("");
const unsetPages = computed(() => Math.max(1, Math.ceil(unsetTotal.value / 20)));
const unsetCounts = ref({ all: 0, NO_LIFE: 0, NO_PURCHASED_AT: 0 });
const unsetKind = ref<"life" | "warranty">("life");
async function loadUnset() {
  unsetBusy.value = true;
  unsetError.value = "";
  try {
    if (unsetKind.value === "warranty") {
      const res = await loadDueWarrantyUnset(unsetPage.value, 20, storeId.value);
      unsetRows.value = res.data;
      unsetTotal.value = res.total;
    } else {
      const res = await loadDueUnset(unsetPage.value, 20, unsetReason.value, storeId.value);
      unsetRows.value = res.data;
      unsetTotal.value = res.total;
      unsetCounts.value = res.counts;
    }
  } catch (e) { unsetError.value = (e as Error).message; } finally { unsetBusy.value = false; }
}
function toggleUnset(kind: "life" | "warranty") {
  if (unsetOpen.value && unsetKind.value === kind) { unsetOpen.value = false; return; }
  unsetKind.value = kind;
  unsetOpen.value = true;
  unsetPage.value = 1;
  void loadUnset();
}
watch([unsetReason, storeId], () => { if (unsetOpen.value) { unsetPage.value = 1; void loadUnset(); } });
watch(unsetPage, () => { if (unsetOpen.value) void loadUnset(); });

const exporting = ref(false);
async function exportRoster() {
  if (exporting.value) return;
  exporting.value = true;
  error.value = "";
  const msg = await downloadDueRoster({ storeId: storeId.value || undefined });
  if (msg) error.value = msg; else notice.value = "已匯出到期清冊（含未設年限工作表，不含任何金額）。";
  exporting.value = false;
}

// ------------------------------------------------------------------------------------------ 顯示
const TAB_OPTIONS = computed(() => [
  { key: "all" as DueTabFilter, label: "全部（90 天內）", count: counts.value.all },
  ...DUE_TABS.map((t) => ({ key: t as DueTabFilter, label: DUE_TAB_LABELS[t], count: counts.value[t] })),
  ...(tabFilter.value === "within30" ? [{ key: "within30" as DueTabFilter, label: "逾期＋30 天內", count: counts.value.within30 }] : []),
]);
const STATUS_OPTIONS: { key: DueStatusFilter; label: string }[] = [
  { key: "open", label: "待處理與處理中" }, { key: "all", label: "全部（含已處理）" }, { key: "DONE", label: "已完成" }, { key: "NOT_NEEDED", label: "不需處理" },
];
const tone = (r: DueRow) => (r.days_left < 0 ? "red" : r.days_left <= 30 ? "amber" : "slate");
const showWarrantyLink = computed(() => (data.value?.unsetWarrantyCount || 0) > 0 && sources.value.includes("EQUIPMENT_WARRANTY"));
const showLifeLink = computed(() => (source.value === "EQUIPMENT_LIFE" || source.value === "") && (data.value?.unsetLifeCount || 0) > 0 && sources.value.includes("EQUIPMENT_LIFE"));
const emptyText = computed(() => (error.value ? "資料載入失敗" : "目前沒有符合條件的到期提醒。"));
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 作業管理</p>
      <h1>到期提醒</h1>
      <p class="muted" data-testid="due-help">{{ DUE_MESSAGES.boardHelp }}</p>
    </div>
    <button v-if="data?.canExport" type="button" class="primary" :disabled="exporting" data-testid="due-export" @click="exportRoster"><Download :size="15" /> {{ exporting ? "匯出中…" : "匯出到期清冊" }}</button>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '作業管理', '到期提醒']">
    <p v-if="error" class="notice error" role="alert" data-testid="due-error">{{ error }}</p>
    <p v-if="notice" class="notice success" role="status" data-testid="due-notice">{{ notice }}</p>

    <div v-if="sources.length > 1" class="tabs src-tabs" role="tablist" aria-label="提醒來源">
      <button type="button" role="tab" :aria-selected="source === ''" :class="{ on: source === '' }" data-testid="due-src-all" @click="source = ''">全部來源</button>
      <button v-for="s in sources" :key="s" type="button" role="tab" :aria-selected="source === s" :class="{ on: source === s }" :data-testid="`due-src-${s}`" @click="source = s">{{ DUE_SOURCE_TAB_LABELS[s] }}</button>
    </div>
    <div class="tabs" role="tablist" aria-label="到期範圍">
      <button v-for="t in TAB_OPTIONS" :key="t.key" type="button" role="tab" :aria-selected="tabFilter === t.key" :class="{ on: tabFilter === t.key }" :data-testid="`due-tab-${t.key}`" @click="tabFilter = t.key">{{ t.label }}<span class="count" :data-testid="`due-count-${t.key}`">{{ t.count }}</span></button>
    </div>
    <p v-if="showLifeLink" class="unset-link"><button type="button" class="link" data-testid="due-unset-link" @click="toggleUnset('life')">未設年限（資料不全）{{ data?.unsetLifeCount }} 台</button><small class="muted">　沒有耐用年數或取得日的設備不會出現在年限提醒，請補資料。</small></p>
    <p v-if="showWarrantyLink" class="unset-link"><button type="button" class="link" data-testid="due-warranty-unset-link" @click="toggleUnset('warranty')">保固日未填 {{ data?.unsetWarrantyCount }} 台</button><small class="muted">　已勾選有保固、但沒填保固到期日的設備不會出現在保固提醒，請補保固到期日。</small></p>

    <section v-if="unsetOpen" class="unset-box" data-testid="due-unset-box" aria-label="未設年限清單">
      <h2>{{ unsetKind === "warranty" ? "保固日未填（資料不全）" : "未設年限（資料不全）" }}</h2>
      <div v-if="unsetKind === 'life'" class="filter-bar">
        <label>缺少<select v-model="unsetReason" data-testid="due-unset-reason"><option value="">全部（{{ unsetCounts.all }}）</option><option value="NO_LIFE">{{ LIFE_UNSET_LABELS.NO_LIFE }}（{{ unsetCounts.NO_LIFE }}）</option><option value="NO_PURCHASED_AT">{{ LIFE_UNSET_LABELS.NO_PURCHASED_AT }}（{{ unsetCounts.NO_PURCHASED_AT }}）</option></select></label>
      </div>
      <p v-if="unsetError" class="notice error" role="alert">{{ unsetError }}</p>
      <div class="table-scroll">
        <table>
          <thead><tr><th>設備</th><th>設備卡號</th><th>門市</th><th>品類</th><th>取得日</th><th>耐用年數</th><th>缺少</th></tr></thead>
          <tbody>
            <tr v-for="u in unsetRows" :key="u.equipment_id" data-testid="due-unset-row">
              <td>{{ u.name }}</td><td>{{ u.asset_code || "—" }}</td><td>{{ u.store_label || "總部／倉庫" }}</td><td>{{ u.category || "—" }}</td><td>{{ u.purchased_at || "—" }}</td><td>{{ u.life_years ?? "—" }}</td>
              <td><span class="tag tone-amber">{{ u.reason === "NO_WARRANTY_END" ? WARRANTY_UNSET_LABEL : LIFE_UNSET_LABELS[u.reason] }}</span></td>
            </tr>
            <tr v-if="!unsetRows.length && !unsetBusy"><td colspan="7" class="empty">沒有資料不全的設備。</td></tr>
          </tbody>
        </table>
      </div>
      <footer class="pagination">
        <span>第 {{ unsetPage }} / {{ unsetPages }} 頁</span>
        <button :disabled="unsetPage <= 1 || unsetBusy" @click="unsetPage--">上一頁</button>
        <button :disabled="unsetPage >= unsetPages || unsetBusy" @click="unsetPage++">下一頁</button>
      </footer>
    </section>

    <div class="filter-bar">
      <label class="grow">搜尋<input v-model="search" type="search" placeholder="名稱、設備卡號、品牌型號、門市" data-testid="due-search" /></label>
      <div v-if="sources.some((s) => s !== 'VENDOR_CONTRACT') && sources.length" class="filter-pick"><AssetSitePicker v-model="storeId" label="門市" /></div>
      <label>處理狀態<select v-model="status" data-testid="due-status-filter"><option v-for="o in STATUS_OPTIONS" :key="o.key" :value="o.key">{{ o.label }}</option></select></label>
    </div>

    <div v-if="canManage && selectedRows.length" class="batch" role="toolbar" aria-label="批次處理" data-testid="due-batch">
      <strong>已選 {{ selectedRows.length }} 筆</strong>
      <span v-if="overLimit" class="warn" role="alert" data-testid="due-over-limit">一次最多 {{ DUE_SELECT_ALL_MAX }} 筆，請取消一部分。</span>
      <button type="button" :disabled="overLimit" data-testid="due-batch-progress" @click="statusDialog = { status: 'IN_PROGRESS' }">標處理中</button>
      <button type="button" :disabled="overLimit" data-testid="due-batch-done" @click="statusDialog = { status: 'DONE' }">標已完成</button>
      <button type="button" :disabled="overLimit" data-testid="due-batch-notneeded" @click="statusDialog = { status: 'NOT_NEEDED' }">標不需處理</button>
      <button type="button" :disabled="overLimit" data-testid="due-batch-pending" @click="statusDialog = { status: 'PENDING' }">改回待處理</button>
      <button type="button" class="link" data-testid="due-batch-clear" @click="selected = new Map()">清除選取</button>
    </div>

    <div class="list-meta"><span data-testid="due-total">共 {{ total }} 筆</span><button v-if="canManage && total > rows.length" type="button" class="link" :disabled="selectingAll" data-testid="due-select-matching" @click="selectAllMatching">{{ selectingAll ? "選取中…" : `選取符合篩選的全部（最多 ${DUE_SELECT_ALL_MAX} 筆）` }}</button><span v-if="loading" role="status">載入中…</span></div>
    <div class="table-scroll due-table">
      <table>
        <thead><tr><th v-if="canManage" class="chk"><input type="checkbox" :checked="allOnPage" :disabled="!rows.length" aria-label="選取本頁全部" data-testid="due-select-all" @change="toggleAll" /></th><th>來源</th><th>項目</th><th>門市</th><th>到期日</th><th>剩餘</th><th>處理狀態</th><th>備註</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="key(r)" :data-testid="`due-row`" :data-ref="r.ref_id">
            <td v-if="canManage" class="chk"><input type="checkbox" :checked="selected.has(key(r))" :aria-label="`選取 ${r.title}`" data-testid="due-select" @change="toggle(r)" /></td>
            <td>{{ DUE_SOURCE_LABELS[r.source] }}</td>
            <td><strong>{{ r.title }}</strong><small v-if="r.sub" class="sub">{{ r.sub }}</small></td>
            <td>{{ r.store_label || (r.source === "VENDOR_CONTRACT" ? "—" : "總部／倉庫") }}</td>
            <td>{{ r.due_date }}</td>
            <td><span class="tag" :class="'tone-' + tone(r)" data-testid="due-days">{{ daysLeftText(r.days_left) }}</span></td>
            <td><span class="tag" :class="'st-' + r.handled_status" data-testid="due-status">{{ DUE_STATUS_LABELS[r.handled_status] }}</span></td>
            <td><button v-if="r.can_note || r.note_count" type="button" class="row-btn" data-testid="due-note-btn" @click="noteRow = r">備註<template v-if="r.note_count">（{{ r.note_count }}）</template></button></td>
          </tr>
          <tr v-if="!rows.length && !loading"><td :colspan="canManage ? 8 : 7" class="empty">{{ emptyText }}</td></tr>
        </tbody>
      </table>
    </div>
    <ul class="due-cards" aria-label="到期提醒清單">
      <li v-for="r in rows" :key="key(r)" class="due-card" data-testid="due-card">
        <div class="card-head">
          <label v-if="canManage" class="card-chk"><input type="checkbox" :checked="selected.has(key(r))" :aria-label="`選取 ${r.title}`" @change="toggle(r)" /></label>
          <div class="card-title"><strong>{{ r.title }}</strong><small v-if="r.sub">{{ r.sub }}</small><small>{{ DUE_SOURCE_LABELS[r.source] }} · {{ r.store_label || (r.source === "VENDOR_CONTRACT" ? "—" : "總部／倉庫") }}</small></div>
        </div>
        <div class="card-tags">
          <span class="tag" :class="'tone-' + tone(r)">{{ daysLeftText(r.days_left) }}</span>
          <span class="tag" :class="'st-' + r.handled_status">{{ DUE_STATUS_LABELS[r.handled_status] }}</span>
          <small class="muted">到期 {{ r.due_date }}</small>
        </div>
        <button v-if="r.can_note || r.note_count" type="button" class="row-btn" @click="noteRow = r">備註<template v-if="r.note_count">（{{ r.note_count }}）</template></button>
      </li>
      <li v-if="!rows.length && !loading" class="empty">{{ emptyText }}</li>
    </ul>
    <footer class="pagination">
      <span>第 {{ page }} / {{ pages }} 頁</span>
      <label class="size">每頁<select v-model.number="pageSize" aria-label="每頁筆數"><option :value="20">20</option><option :value="50">50</option><option :value="100">100</option></select></label>
      <button :disabled="page <= 1 || loading" @click="page--">上一頁</button>
      <button :disabled="page >= pages || loading" @click="page++">下一頁</button>
    </footer>

    <DueStatusDialog v-if="statusDialog" :items="selectedRows.map((r) => ({ source: r.source, ref_id: r.ref_id, due_date: r.due_date }))" :status="statusDialog.status" @close="statusDialog = null" @done="afterStatus" />
    <DueNoteDialog v-if="noteRow" :row="noteRow" @close="noteRow = null" @changed="load" />
  </GaShell>
</template>

<style scoped>
.tabs { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.tabs button { min-height: 44px; padding: 6px 14px; display: inline-flex; align-items: center; gap: 6px; }
.tabs button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.src-tabs button { min-height: 40px; }
.count { background: var(--line); border-radius: 10px; padding: 0 7px; font-size: 12px; font-weight: 600; color: var(--text); }
.tabs button.on .count { background: var(--primary); color: var(--surface); }
.unset-link { margin: 0 0 12px; }
.link { border: 0; background: none; padding: 0; color: var(--primary); text-decoration: underline; min-height: 32px; }
.unset-box { border: 1px solid var(--line); border-radius: 8px; padding: 12px; margin-bottom: 14px; background: var(--surface); }
.unset-box h2 { font-size: 14px; margin: 0 0 8px; }
.filter-pick { min-width: 220px; flex: 1; }
.batch { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 12px; border: 1px solid var(--primary); border-radius: 8px; background: var(--soft); margin-bottom: 10px; }
.batch button { min-height: 40px; }
.warn { color: var(--danger); font-weight: 600; }
.sub { display: block; color: var(--muted); }
.chk { width: 36px; text-align: center; }
.tag { display: inline-block; border-radius: 10px; padding: 1px 9px; font-size: 12px; font-weight: 600; border: 1px solid var(--line); white-space: nowrap; }
.tone-amber { background: #fff3d6; color: #7a5300; border-color: #ecd391; }
.tone-red { background: #fde3df; color: var(--danger); border-color: #f0b6ae; }
.tone-slate { color: var(--muted); }
.st-IN_PROGRESS { background: var(--soft); color: var(--primary); }
.st-DONE { color: var(--primary); }
.st-NOT_NEEDED { color: var(--muted); }
:root[data-theme="dark"] .tone-amber { background: #4a3d16; color: #f4d98a; border-color: #6b5a24; }
:root[data-theme="dark"] .tone-red { background: #4d2420; color: #ffb4a9; border-color: #7a3a33; }
.due-cards { display: none; list-style: none; margin: 0; padding: 0; gap: 12px; }
.due-card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 12px; display: grid; gap: 8px; min-width: 0; }
.card-head { display: flex; gap: 10px; align-items: flex-start; }
.card-chk { min-width: 44px; min-height: 44px; display: inline-flex; align-items: center; justify-content: center; }
.card-title { display: grid; gap: 2px; overflow-wrap: anywhere; min-width: 0; }
.card-title small { color: var(--muted); }
.card-tags { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.empty { text-align: center; color: var(--muted); padding: 20px; }
.pagination .size { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.pagination .size select { min-width: 72px; }
@media (max-width: 700px) {
  .due-table { display: none; }
  .due-cards { display: grid; }
  .filter-pick { min-width: 0; flex-basis: 100%; }
  .batch button { flex: 1 1 40%; }
}
</style>
