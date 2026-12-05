<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import HandoverCreateDialog from "../../components/ga/HandoverCreateDialog.vue";
import HandoverStatusBadge from "../../components/ga/HandoverStatusBadge.vue";
import { openGaPage, useDebounced, useGaGuard, useLatest, useRefreshOnActivate } from "../../lib/ga";
import { formatDateTime } from "../../lib/ga-transfers";
import type { HandoverRow } from "../../lib/ga-handovers";
import type { WorkTab } from "../../stores";

// 店長交接單（第三批）：總務建單、兩位店長在這裡看到自己的單；單上 QR 開手機簽收頁，逐項點收並電子簽名，雙方簽完由總務結案。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);

const TABS = [
  { key: "todo", label: "進行中" },
  { key: "closed", label: "已結案／取消" },
  { key: "all", label: "全部" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
const rows = ref<HandoverRow[]>([]);
const total = ref(0);
const openCount = ref(0);
const perms = ref({ create: false, sign: false });
const view = ref<TabKey>("todo");
const search = ref("");
const debounced = useDebounced(search, 300);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);
const error = ref("");
const notice = ref("");
const creating = ref(false);
const latest = useLatest();
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

async function load() {
  if (!allowed.value) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const q = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize), view: view.value });
    if (debounced.value.trim()) q.set("q", debounced.value.trim());
    const res = await api<{ data: HandoverRow[]; total: number; openCount: number; permissions: typeof perms.value }>("general-affairs/handovers?" + q);
    if (!latest.isLatest(n)) return;
    rows.value = res.data;
    total.value = res.total;
    openCount.value = res.openCount;
    perms.value = res.permissions;
  } catch (e) {
    if (latest.isLatest(n)) { rows.value = []; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
watch([view, debounced], () => { page.value = 1; load(); });
watch(page, load);
// 從盤點差異報告開「建立店長交接單」：payload.storeId 帶門市，載入後（確認有建單權限）自動開建單視窗。
const presetStore = computed(() => (props.tab.payload as { storeId?: string } | undefined)?.storeId || "");
const wantCreate = ref(false);
function openPreset() { if (presetStore.value && perms.value.create) { creating.value = true; wantCreate.value = false; } }
watch(() => props.tab.payload, () => { if (presetStore.value) { wantCreate.value = true; openPreset(); } });
onMounted(async () => { if (presetStore.value) wantCreate.value = true; await load(); if (wantCreate.value) openPreset(); });
useRefreshOnActivate(props.tab, load);

function saved(info: { id: string; handover_no: string; item_count: number }) {
  creating.value = false;
  notice.value = `已建立交接單 ${info.handover_no}，帶出 ${info.item_count} 件設備。請通知兩位店長掃單上的 QR 點收簽名。`;
  load();
  openGaPage("ga-handover-detail", info.id);
}
const openDetail = (r: HandoverRow) => openGaPage("ga-handover-detail", r.id);
const openSign = (r: HandoverRow) => openGaPage("ga-handover-sign", r.id);
const emptyText = computed(() => (error.value ? "資料載入失敗" : view.value === "todo" ? "目前沒有進行中的交接單" : "沒有符合的交接單"));
const partyText = (r: HandoverRow) => (r.party === "OUT" ? "你是交出店長" : r.party === "IN" ? "你是接收店長" : "");
const signState = (r: HandoverRow) => `${r.out_signed_at ? "交出已簽" : "交出未簽"}／${r.in_signed_at ? "接收已簽" : "接收未簽"}`;
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 交接作業</p>
      <h1>店長交接單</h1>
      <p class="muted">店長異動時，總務建單帶出該店設備清單；交出與接收的店長各自用手機逐項點收、電子簽名，雙方簽完由總務結案。全程不用紙本。</p>
    </div>
    <button v-if="perms.create" type="button" class="primary" data-testid="handover-create" @click="creating = true">建立交接單</button>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '交接作業', '店長交接單']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice success" role="status" data-testid="handover-notice">{{ notice }}</p>
      <div class="tabs" role="tablist" aria-label="交接單分類">
        <button v-for="t in TABS" :key="t.key" type="button" role="tab" :aria-selected="view === t.key" :class="{ on: view === t.key }" :data-testid="`handover-tab-${t.key}`" @click="view = t.key">
          {{ t.label }}<span v-if="t.key === 'todo' && openCount" class="count">{{ openCount }}</span>
        </button>
      </div>
      <div class="filter-bar">
        <label class="grow">搜尋<input v-model="search" type="search" placeholder="單號或店長姓名" aria-label="搜尋交接單" data-testid="handover-search" /></label>
      </div>
      <div class="list-meta"><span>共 {{ total }} 張</span><span v-if="loading" role="status">載入中…</span></div>

      <div class="table-wrap h-table">
        <table class="grid-table">
          <caption class="sr-only">店長交接單清單</caption>
          <thead><tr><th>單號</th><th>門市</th><th>交出店長</th><th>接收店長</th><th>狀態</th><th>簽名</th><th>建立</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" data-testid="handover-row">
              <td>{{ r.handover_no }}</td>
              <td>{{ r.store_name || "—" }}</td>
              <td>{{ r.out_name }}</td>
              <td>{{ r.in_name }}</td>
              <td><HandoverStatusBadge :status="r.status" /></td>
              <td><small>{{ signState(r) }}</small></td>
              <td>{{ formatDateTime(r.created_at) }}<br /><small class="muted">{{ r.created_by_name }}</small></td>
              <td class="ops">
                <button v-if="r.canSign" type="button" class="primary" data-testid="handover-row-sign" @click="openSign(r)">點收並簽名</button>
                <button v-if="r.canClose" type="button" class="primary" @click="openDetail(r)">結案</button>
                <button type="button" data-testid="handover-row-open" @click="openDetail(r)">查看</button>
              </td>
            </tr>
            <tr v-if="!rows.length && !loading"><td colspan="8" class="empty">{{ emptyText }}</td></tr>
          </tbody>
        </table>
      </div>
      <ul class="h-cards" aria-label="店長交接單清單（卡片）">
        <li v-for="r in rows" :key="r.id" class="h-card" data-testid="handover-card">
          <div class="card-head"><strong>{{ r.store_name }}</strong><HandoverStatusBadge :status="r.status" /></div>
          <p class="line muted">{{ r.handover_no }} · {{ formatDateTime(r.created_at) }}</p>
          <p>{{ r.out_name }} → {{ r.in_name }}</p>
          <p class="muted"><small>{{ signState(r) }}<template v-if="partyText(r)"> · {{ partyText(r) }}</template></small></p>
          <button v-if="r.canSign" type="button" class="primary big" @click="openSign(r)">點收並簽名</button>
          <button v-if="r.canClose" type="button" class="primary big" @click="openDetail(r)">結案</button>
          <button type="button" class="big" @click="openDetail(r)">查看詳情</button>
        </li>
        <li v-if="!rows.length && !loading" class="empty">{{ emptyText }}</li>
      </ul>
      <footer class="pagination">
        <span>第 {{ page }} / {{ pages }} 頁</span>
        <button :disabled="page <= 1 || loading" @click="page--">上一頁</button>
        <button :disabled="page >= pages || loading" @click="page++">下一頁</button>
      </footer>
      <HandoverCreateDialog v-if="creating" :key="presetStore" :preset-store-id="presetStore" @close="creating = false" @saved="saved" />
    </template>
  </GaShell>
</template>

<style scoped>
.tabs { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.tabs button { min-height: 44px; padding: 6px 14px; display: inline-flex; align-items: center; gap: 6px; }
.tabs button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.count { background: var(--danger); color: #fff; border-radius: 10px; padding: 0 7px; font-size: 12px; font-weight: 700; }
.ops { display: flex; gap: 6px; flex-wrap: wrap; }
.ops button { min-height: 32px; padding: 3px 12px; font-size: 13px; }
.h-cards { display: none; list-style: none; margin: 0; padding: 0; gap: 12px; }
.h-card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 14px; display: grid; gap: 8px; min-width: 0; }
.h-card p { margin: 0; }
.card-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.card-head strong { overflow-wrap: anywhere; }
.big { min-height: 46px; width: 100%; font-weight: 700; }
.empty { text-align: center; color: var(--muted); padding: 20px; }
@media (max-width: 700px) {
  .h-table { display: none; }
  .h-cards { display: grid; }
}
</style>
