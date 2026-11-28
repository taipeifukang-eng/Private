<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import EquipmentScrapDialog from "../../components/ga/EquipmentScrapDialog.vue";
import EquipmentScrapDetailDialog from "../../components/ga/EquipmentScrapDetailDialog.vue";
import ScrapStatusBadge from "../../components/ga/ScrapStatusBadge.vue";
import { useDebounced, useGaGuard, useLatest, useRefreshOnActivate } from "../../lib/ga";
import { formatDateTime } from "../../lib/ga-transfers";
import type { ScrapDetail, ScrapRow } from "../../lib/ga-scraps";
import type { WorkTab } from "../../stores";

// ga-s2 F4 設備報廢單：總務建立並送出 → 主管在「待我確認」確認（設備立即報廢、QR 作廢）→ 門市店長拍照回報已處理（總務可代報）→ 結案。
// 三種人各看各的分頁：主管預設停在「待我確認」、店長與總務看「待門市處理」。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);

const TABS = [
  { key: "pending", label: "待我確認", view: "pending" },
  { key: "todo", label: "待門市處理", view: "todo" },
  { key: "all", label: "全部", view: "all" },
  { key: "mine", label: "我提出的", view: "mine" },
  { key: "closed", label: "已結案", view: "closed" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
const rows = ref<ScrapRow[]>([]);
const total = ref(0);
const pendingCount = ref(0);
const todoCount = ref(0);
const perms = ref({ create: false, approve: false, isStoreMember: false });
const view = ref<TabKey>("all");
const search = ref("");
const debounced = useDebounced(search, 300);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);
const error = ref("");
const notice = ref("");
const latest = useLatest();
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
const tabs = computed(() => TABS.filter((t) => (t.key === "pending" ? perms.value.approve : t.key === "mine" ? perms.value.create : true)));
let firstLoad = true;

async function load() {
  if (!allowed.value) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const q = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize), view: TABS.find((t) => t.key === view.value)!.view });
    if (view.value === "todo" && perms.value.isStoreMember && !perms.value.create) q.set("mine", "1");
    if (debounced.value.trim()) q.set("q", debounced.value.trim());
    const res = await api<{ data: ScrapRow[]; total: number; pendingCount: number; todoCount: number; permissions: typeof perms.value }>("general-affairs/equipment-scraps?" + q);
    if (!latest.isLatest(n)) return;
    rows.value = res.data;
    total.value = res.total;
    pendingCount.value = res.pendingCount;
    todoCount.value = res.todoCount;
    perms.value = res.permissions;
    // 第一次進來：主管有待確認的單就直接停在「待我確認」；店長（非總務）有待處理就停在「待門市處理」。
    if (firstLoad) {
      firstLoad = false;
      if (res.permissions.approve && res.pendingCount > 0 && view.value === "all") view.value = "pending";
      else if (!res.permissions.create && res.permissions.isStoreMember && view.value === "all") view.value = "todo";
    }
  } catch (e) {
    if (latest.isLatest(n)) {
      rows.value = [];
      error.value = (e as Error).message;
    }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
watch([view, debounced], () => { page.value = 1; load(); });
watch(page, load);
onMounted(load);
useRefreshOnActivate(props.tab, load);

const creating = ref(false);
const editing = ref<ScrapDetail | null>(null);
const detailId = ref("");

function saved(info: { scrap_no: string; submitted: boolean }) {
  creating.value = false;
  editing.value = null;
  notice.value = info.submitted ? `已送出報廢單 ${info.scrap_no}，等主管確認` : `已儲存報廢單 ${info.scrap_no}（草稿）`;
  load();
}
function startEdit(d: ScrapDetail) {
  detailId.value = "";
  editing.value = d;
}
async function changed() {
  await load();
}
const emptyText = computed(() => (error.value ? "資料載入失敗" : view.value === "pending" ? "目前沒有等你確認的報廢單" : view.value === "todo" ? "目前沒有待門市處理的報廢單" : "沒有符合的報廢單"));
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 設備與設施</p>
      <h1>設備報廢</h1>
      <p class="muted">設備要淘汰，請開報廢單：總務建立送出 → 主管確認（設備立即變成報廢、QR 作廢）→ 門市店長拍照回報已處理 → 結案。全程留紀錄，報廢的設備不會刪除、可以查詢。</p>
    </div>
    <button v-if="perms.create" type="button" class="primary" data-testid="scrap-create" @click="creating = true">新增報廢單</button>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '設備與設施', '設備報廢']">
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice success" role="status" data-testid="scrap-notice">{{ notice }}</p>
    <div class="tabs" role="tablist" aria-label="報廢單分類" data-testid="scrap-tabs">
      <button v-for="t in tabs" :key="t.key" type="button" role="tab" :aria-selected="view === t.key" :class="{ on: view === t.key }" :data-testid="`scrap-tab-${t.key}`" @click="view = t.key">
        {{ t.label }}<span v-if="t.key === 'pending' && pendingCount" class="count" data-testid="scrap-pending-count">{{ pendingCount }}</span><span v-if="t.key === 'todo' && todoCount" class="count" data-testid="scrap-todo-count">{{ todoCount }}</span>
      </button>
    </div>
    <div class="filter-bar">
      <label class="grow">搜尋<input v-model="search" type="search" placeholder="報廢單號、設備名稱或編號" aria-label="搜尋報廢單" data-testid="scrap-search" /></label>
    </div>
    <div class="list-meta"><span>共 {{ total }} 張</span><span v-if="loading" role="status">載入中…</span></div>

    <div class="table-wrap scrap-table">
      <table class="grid-table">
        <caption class="sr-only">設備報廢單清單</caption>
        <thead><tr><th>報廢單號</th><th>設備</th><th>門市</th><th>處置</th><th>狀態</th><th>建立</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" data-testid="scrap-row">
            <td>{{ r.scrap_no }}</td>
            <td><strong>{{ r.equipment_name }}</strong><br /><small class="muted">{{ r.equipment_code || "尚無編號" }}</small></td>
            <td>{{ r.store_name || "—" }}</td>
            <td>{{ r.disposal_method_label }}</td>
            <td><ScrapStatusBadge :status="r.status" /></td>
            <td>{{ formatDateTime(r.created_at) }}<br /><small class="muted">{{ r.created_by_name }}</small></td>
            <td class="ops">
              <button v-if="r.canApprove" type="button" class="primary" data-testid="scrap-row-approve" @click="detailId = r.id">確認</button>
              <button v-if="r.canDispose" type="button" class="primary" @click="detailId = r.id">回報處理</button>
              <button type="button" data-testid="scrap-row-open" @click="detailId = r.id">查看</button>
            </td>
          </tr>
          <tr v-if="!rows.length && !loading"><td colspan="7" class="empty">{{ emptyText }}</td></tr>
        </tbody>
      </table>
    </div>
    <ul class="scrap-cards" aria-label="設備報廢單清單（卡片）">
      <li v-for="r in rows" :key="r.id" class="scrap-card" data-testid="scrap-card">
        <div class="card-head"><strong>{{ r.equipment_name }}</strong><ScrapStatusBadge :status="r.status" /></div>
        <p class="line muted">{{ r.scrap_no }} · {{ r.equipment_code || "尚無編號" }} · {{ r.store_name }}</p>
        <p>處置：{{ r.disposal_method_label }}</p>
        <button v-if="r.canApprove" type="button" class="primary big" @click="detailId = r.id">確認報廢</button>
        <button v-if="r.canDispose" type="button" class="primary big" @click="detailId = r.id">回報已處理</button>
        <button type="button" class="big" @click="detailId = r.id">查看詳情</button>
      </li>
      <li v-if="!rows.length && !loading" class="empty">{{ emptyText }}</li>
    </ul>
    <footer class="pagination">
      <span>第 {{ page }} / {{ pages }} 頁</span>
      <button :disabled="page <= 1 || loading" @click="page--">上一頁</button>
      <button :disabled="page >= pages || loading" @click="page++">下一頁</button>
    </footer>

    <EquipmentScrapDialog v-if="creating" @close="creating = false" @saved="saved" />
    <EquipmentScrapDialog v-if="editing" :draft="editing" @close="editing = null" @saved="saved" />
    <EquipmentScrapDetailDialog v-if="detailId" :id="detailId" @close="detailId = ''" @changed="changed" @edit="startEdit" />
  </GaShell>
</template>

<style scoped>
.tabs { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.tabs button { min-height: 44px; padding: 6px 14px; display: inline-flex; align-items: center; gap: 6px; }
.tabs button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.count { background: var(--danger); color: #fff; border-radius: 10px; padding: 0 7px; font-size: 12px; font-weight: 700; }
.ops { display: flex; gap: 6px; flex-wrap: wrap; }
.ops button { min-height: 32px; padding: 3px 12px; font-size: 13px; }
.scrap-cards { display: none; list-style: none; margin: 0; padding: 0; gap: 12px; }
.scrap-card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 14px; display: grid; gap: 8px; min-width: 0; }
.scrap-card p { margin: 0; }
.card-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.card-head strong { overflow-wrap: anywhere; }
.big { min-height: 46px; width: 100%; font-weight: 700; }
.empty { text-align: center; color: var(--muted); padding: 20px; }
@media (max-width: 700px) {
  .scrap-table { display: none; }
  .scrap-cards { display: grid; }
}
</style>
