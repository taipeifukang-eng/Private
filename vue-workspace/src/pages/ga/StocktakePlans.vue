<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import StocktakeCardTodos from "../../components/ga/StocktakeCardTodos.vue";
import StocktakeCreateDialog from "../../components/ga/StocktakeCreateDialog.vue";
import { openGaPage, useGaGuard, useRefreshOnActivate } from "../../lib/ga";
import { STOCKTAKE_STATUS_LABEL, STOCKTAKE_TYPE_LABEL, statusClass, type PlanRow } from "../../lib/ga-stocktakes";
import { formatDateTime } from "../../lib/ga-transfers";
import type { WorkTab } from "../../stores";

// 盤點計畫：列出所有盤點、建立計畫（產生清冊快照）、點進去看進度與差異報告。
// 流程：初盤（店長手機掃 QR）→ 總務複盤／抽盤 → 差異報告 → 主管核准 → 套用結果。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);

const rows = ref<PlanRow[]>([]);
const perms = ref({ create: false, approve: false, manage: false, count: false });
const view = ref<"active" | "all" | "closed">("active");
const loading = ref(false);
const error = ref("");
const notice = ref("");
const creating = ref(false);

async function load() {
  if (!allowed.value) return;
  loading.value = true;
  error.value = "";
  try {
    const res = await api<{ data: PlanRow[]; permissions: typeof perms.value }>("general-affairs/stocktakes");
    rows.value = res.data;
    perms.value = res.permissions;
  } catch (e) {
    rows.value = [];
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
useRefreshOnActivate(props.tab, load);

const shown = computed(() => rows.value.filter((r) => (view.value === "all" ? true : view.value === "closed" ? r.status === "CLOSED" || r.status === "CANCELED" : r.status !== "CLOSED" && r.status !== "CANCELED")));
const pendingCount = computed(() => rows.value.filter((r) => r.status === "PENDING_APPROVAL").length);
const pct = (r: PlanRow) => (r.progress.total ? Math.round((r.progress.counted / r.progress.total) * 100) : 0);
function open(r: PlanRow) {
  openGaPage("ga-stocktake-detail", r.id);
}
function saved(info: { id: string; plan_no: string; equipment_count: number; quantity_count: number }) {
  creating.value = false;
  notice.value = `已建立盤點 ${info.plan_no}：清冊共 ${info.equipment_count} 件設備、${info.quantity_count} 個數量品項`;
  load();
  openGaPage("ga-stocktake-detail", info.id);
}
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 盤點作業</p>
      <h1>盤點計畫</h1>
      <p class="muted">建立盤點（選門市、部門、倉庫；全盤或抽盤）後，系統產生清冊快照。各單位店長用手機掃設備 QR 初盤，總務複盤，差異報告送主管核准後才更新設備資料與庫存。</p>
    </div>
    <button v-if="perms.create" type="button" class="primary" data-testid="stocktake-create" @click="creating = true">新增盤點計畫</button>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '盤點作業', '盤點計畫']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice success" role="status" data-testid="stocktake-notice">{{ notice }}</p>
      <p v-if="perms.approve && pendingCount" class="notice warn" role="status" data-testid="stocktake-pending-note">有 {{ pendingCount }} 份盤點等你核准。</p>
      <div class="tabs" role="tablist" aria-label="盤點分類">
        <button type="button" role="tab" :aria-selected="view === 'active'" :class="{ on: view === 'active' }" @click="view = 'active'">進行中</button>
        <button type="button" role="tab" :aria-selected="view === 'closed'" :class="{ on: view === 'closed' }" @click="view = 'closed'">已結案／取消</button>
        <button type="button" role="tab" :aria-selected="view === 'all'" :class="{ on: view === 'all' }" @click="view = 'all'">全部</button>
      </div>
      <div class="list-meta"><span>共 {{ shown.length }} 份</span><span v-if="loading" role="status">載入中…</span></div>
      <ul class="plans" aria-label="盤點計畫清單">
        <li v-for="r in shown" :key="r.id" class="plan" data-testid="stocktake-row">
          <div class="head">
            <strong>{{ r.name }}</strong>
            <span class="tag" :class="statusClass(r.status)" data-testid="stocktake-status">{{ STOCKTAKE_STATUS_LABEL[r.status] }}</span>
          </div>
          <p class="muted line">{{ r.plan_no }} · 基準日 {{ r.base_date }} · {{ STOCKTAKE_TYPE_LABEL[r.stocktake_type] }}<template v-if="r.sample_percent">（{{ r.sample_percent }}%）</template> · 建立 {{ formatDateTime(r.created_at) }} {{ r.created_by_name }}</p>
          <div class="bar" role="progressbar" :aria-valuenow="pct(r)" aria-valuemin="0" aria-valuemax="100" :aria-label="`初盤進度 ${pct(r)}%`"><span :style="{ width: pct(r) + '%' }"></span></div>
          <p class="line">初盤進度 {{ r.progress.counted }} / {{ r.progress.total }}（{{ pct(r) }}%）<template v-if="r.progress.surplus">，清冊外盤盈 {{ r.progress.surplus }} 筆</template></p>
          <div class="ops">
            <button type="button" class="primary" data-testid="stocktake-open" @click="open(r)">{{ r.can_approve ? "查看並核准" : "查看" }}</button>
            <button v-if="r.can_count" type="button" @click="openGaPage('ga-stocktake-count', r.id)">進入初盤</button>
          </div>
        </li>
        <li v-if="!shown.length && !loading" class="empty">{{ error ? "資料載入失敗" : "目前沒有盤點計畫" }}</li>
      </ul>
      <StocktakeCardTodos :tab="tab" />
      <StocktakeCreateDialog v-if="creating" @close="creating = false" @saved="saved" />
    </template>
  </GaShell>
</template>

<style scoped>
.tabs { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.tabs button { min-height: 44px; padding: 6px 14px; }
.tabs button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.plans { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.plan { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 14px; display: grid; gap: 8px; min-width: 0; }
.plan p { margin: 0; }
.head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.head strong { overflow-wrap: anywhere; }
.line { overflow-wrap: anywhere; }
.bar { height: 8px; background: var(--soft); border-radius: 4px; overflow: hidden; }
.bar span { display: block; height: 100%; background: var(--primary); }
.ops { display: flex; gap: 8px; flex-wrap: wrap; }
.ops button { min-height: 40px; }
.empty { text-align: center; color: var(--muted); padding: 24px; border: 1px dashed var(--line); border-radius: 10px; }
.st-COUNTING { background: #dbeafe; color: #1e40af; }
.st-RECOUNTING { background: #fef3c7; color: #92400e; }
.st-PENDING_APPROVAL { background: #ede9fe; color: #5b21b6; }
.st-CLOSED { background: #dcfce7; color: #166534; }
.st-CANCELED { background: #f3f4f6; color: #4b5563; }
</style>
