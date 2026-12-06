<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import HandoverStatusBadge from "../../components/ga/HandoverStatusBadge.vue";
import HoldingDetailDialog from "../../components/ga/HoldingDetailDialog.vue";
import { useDebounced, useGaGuard, useLatest, useRefreshOnActivate } from "../../lib/ga";
import { formatDateTime } from "../../lib/ga-transfers";
import type { HoldingRow } from "../../lib/ga-handovers";
import type { WorkTab } from "../../stores";

// 總務暫管清單：沒有接手人的離職／異動人員，設備轉成一份清單由總務暫管（每份分開，保留原部門、職位、原保管人）；新人到職時整份轉給新人。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const TABS = [
  { key: "HOLDING", label: "暫管中" },
  { key: "TRANSFERRED", label: "已轉給新人" },
  { key: "all", label: "全部" },
] as const;
const rows = ref<HoldingRow[]>([]);
const total = ref(0);
const status = ref<string>("HOLDING");
const search = ref("");
const debounced = useDebounced(search, 300);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);
const error = ref("");
const detailId = ref("");
const latest = useLatest();
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

async function load() {
  if (!allowed.value) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const q = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize), status: status.value });
    if (debounced.value.trim()) q.set("q", debounced.value.trim());
    const res = await api<{ data: HoldingRow[]; total: number }>("general-affairs/custody-holding?" + q);
    if (!latest.isLatest(n)) return;
    rows.value = res.data;
    total.value = res.total;
  } catch (e) {
    if (latest.isLatest(n)) { rows.value = []; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
watch([status, debounced], () => { page.value = 1; load(); });
watch(page, load);
onMounted(() => {
  load();
  const preset = (props.tab.payload as { holdingId?: string } | undefined)?.holdingId;
  if (preset) detailId.value = preset;
});
useRefreshOnActivate(props.tab, load);
const emptyText = computed(() => (error.value ? "資料載入失敗" : status.value === "HOLDING" ? "目前沒有暫管中的清單" : "沒有符合的清單"));
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 交接作業</p>
      <h1>總務暫管清單</h1>
      <p class="muted">沒有接手人的人員設備交接，設備會轉成一份清單由總務暫管，每份分開、保留原部門、職位與原保管人。新人到職時，整份一次轉給新人。</p>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '交接作業', '總務暫管清單']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <div class="tabs" role="tablist" aria-label="暫管清單分類">
        <button v-for="t in TABS" :key="t.key" type="button" role="tab" :aria-selected="status === t.key" :class="{ on: status === t.key }" :data-testid="`holding-tab-${t.key}`" @click="status = t.key">{{ t.label }}</button>
      </div>
      <div class="filter-bar"><label class="grow">搜尋<input v-model="search" type="search" placeholder="清單編號、原保管人或原部門" aria-label="搜尋暫管清單" data-testid="holding-search" /></label></div>
      <div class="list-meta"><span>共 {{ total }} 份</span><span v-if="loading" role="status">載入中…</span></div>
      <div class="table-wrap hd-table">
        <table class="grid-table">
          <caption class="sr-only">總務暫管清單</caption>
          <thead><tr><th>清單編號</th><th>原保管人</th><th>原部門／職位</th><th>設備</th><th>狀態</th><th>轉入時間</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" data-testid="holding-row">
              <td>{{ r.holding_no }}</td>
              <td><strong>{{ r.origin_employee_name }}</strong><br /><small class="muted">{{ r.origin_employee_code }}</small></td>
              <td>{{ r.origin_department_name || "—" }}<br /><small class="muted">{{ r.origin_position || "" }}</small></td>
              <td>{{ r.item_count }} 件</td>
              <td><HandoverStatusBadge :status="r.status" /><br v-if="r.transferred_to_name" /><small v-if="r.transferred_to_name" class="muted">→ {{ r.transferred_to_name }}</small></td>
              <td>{{ formatDateTime(r.created_at) }}</td>
              <td><button type="button" :class="{ primary: r.canTransfer }" data-testid="holding-row-open" @click="detailId = r.id">{{ r.canTransfer ? "轉給新人" : "查看" }}</button></td>
            </tr>
            <tr v-if="!rows.length && !loading"><td colspan="7" class="empty">{{ emptyText }}</td></tr>
          </tbody>
        </table>
      </div>
      <ul class="hd-cards" aria-label="總務暫管清單（卡片）">
        <li v-for="r in rows" :key="r.id" class="hd-card" data-testid="holding-card">
          <div class="card-head"><strong>{{ r.origin_employee_name }}</strong><HandoverStatusBadge :status="r.status" /></div>
          <p class="muted">{{ r.holding_no }} · {{ r.item_count }} 件 · {{ formatDateTime(r.created_at) }}</p>
          <p>{{ r.origin_department_name || "—" }} {{ r.origin_position || "" }}</p>
          <button type="button" class="big" :class="{ primary: r.canTransfer }" @click="detailId = r.id">{{ r.canTransfer ? "轉給新人" : "查看詳情" }}</button>
        </li>
        <li v-if="!rows.length && !loading" class="empty">{{ emptyText }}</li>
      </ul>
      <footer class="pagination">
        <span>第 {{ page }} / {{ pages }} 頁</span>
        <button :disabled="page <= 1 || loading" @click="page--">上一頁</button>
        <button :disabled="page >= pages || loading" @click="page++">下一頁</button>
      </footer>
      <HoldingDetailDialog v-if="detailId" :id="detailId" @close="detailId = ''" @changed="load" />
    </template>
  </GaShell>
</template>

<style scoped>
.tabs { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.tabs button { min-height: 44px; padding: 6px 14px; }
.tabs button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.hd-cards { display: none; list-style: none; margin: 0; padding: 0; gap: 12px; }
.hd-card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 14px; display: grid; gap: 6px; min-width: 0; }
.hd-card p { margin: 0; }
.card-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.big { min-height: 46px; width: 100%; font-weight: 700; }
.empty { text-align: center; color: var(--muted); padding: 20px; }
@media (max-width: 700px) { .hd-table { display: none; } .hd-cards { display: grid; } }
</style>
