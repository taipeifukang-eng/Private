<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import CustodyCreateDialog from "../../components/ga/CustodyCreateDialog.vue";
import CustodyHandoverDialog from "../../components/ga/CustodyHandoverDialog.vue";
import HandoverStatusBadge from "../../components/ga/HandoverStatusBadge.vue";
import { useDebounced, useGaGuard, useLatest, useRefreshOnActivate } from "../../lib/ga";
import { formatDateTime } from "../../lib/ga-transfers";
import type { CustodyRow } from "../../lib/ga-handovers";
import { useSession, type WorkTab } from "../../stores";

// 人員設備交接單（總部）：離職或異動人員保管中的設備，總務建單 → 列印或電子簽名 → 結案（有接手人轉保管人，沒有轉總務暫管清單）。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
// 只有「交接唯讀」的人（人資主管）只能看清單與內容，不能建單；寫入權限以 gaHandoverManage 為準（API 也會擋）。
const session = useSession();
const canManage = computed(() => !!(session.data?.capabilities as Record<string, boolean> | undefined)?.gaHandoverManage);
const TABS = [
  { key: "OPEN", label: "進行中" },
  { key: "CLOSED", label: "已結案" },
  { key: "CANCELED", label: "已取消" },
  { key: "", label: "全部" },
] as const;
const rows = ref<CustodyRow[]>([]);
const total = ref(0);
const status = ref<string>("OPEN");
const search = ref("");
const debounced = useDebounced(search, 300);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);
const error = ref("");
const notice = ref("");
const creating = ref(false);
const detailId = ref("");
const latest = useLatest();
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
const preset = computed(() => (props.tab.payload as { employeeCode?: string } | undefined)?.employeeCode || "");

async function load() {
  if (!allowed.value) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const q = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) });
    if (status.value) q.set("status", status.value);
    if (debounced.value.trim()) q.set("q", debounced.value.trim());
    const res = await api<{ data: CustodyRow[]; total: number }>("general-affairs/custody-handovers?" + q);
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
onMounted(() => { load(); if (preset.value && canManage.value) creating.value = true; });
// 頁籤已開著時從別處再點「建立交接單」連結：payload 更新後也要開建單視窗（key 讓預設搜尋重新生效）。
watch(() => props.tab.payload, () => { if (preset.value && canManage.value) creating.value = true; });
useRefreshOnActivate(props.tab, load);

function saved(info: { id: string; handover_no: string; item_count: number }) {
  creating.value = false;
  notice.value = `已建立交接單 ${info.handover_no}，帶出 ${info.item_count} 件設備。`;
  load();
  detailId.value = info.id;
}
const emptyText = computed(() => (error.value ? "資料載入失敗" : "沒有符合的交接單"));
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 交接作業</p>
      <h1>人員設備交接單</h1>
      <p class="muted">人員離職或異動時，把他保管中的設備交接出去。可列印給他簽名，或在總務的手機、平板直接電子簽名；有接手人就轉給接手人，沒有就轉成「總務暫管清單」。</p>
    </div>
    <button v-if="allowed && canManage" type="button" class="primary" data-testid="custody-create" @click="creating = true">建立交接單</button>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '交接作業', '人員設備交接單']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice success" role="status" data-testid="custody-page-notice">{{ notice }}</p>
      <div class="tabs" role="tablist" aria-label="交接單分類">
        <button v-for="t in TABS" :key="t.key" type="button" role="tab" :aria-selected="status === t.key" :class="{ on: status === t.key }" :data-testid="`custody-tab-${t.key || 'all'}`" @click="status = t.key">{{ t.label }}</button>
      </div>
      <div class="filter-bar"><label class="grow">搜尋<input v-model="search" type="search" placeholder="單號、姓名或員編" aria-label="搜尋人員設備交接單" data-testid="custody-search" /></label></div>
      <div class="list-meta"><span>共 {{ total }} 張</span><span v-if="loading" role="status">載入中…</span></div>
      <div class="table-wrap c-table">
        <table class="grid-table">
          <caption class="sr-only">人員設備交接單清單</caption>
          <thead><tr><th>單號</th><th>人員</th><th>原部門／職位</th><th>設備</th><th>接手人</th><th>狀態</th><th>簽名</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" data-testid="custody-row">
              <td>{{ r.handover_no }}<br /><small class="muted">{{ formatDateTime(r.created_at) }}</small></td>
              <td><strong>{{ r.employee_name }}</strong><br /><small class="muted">{{ r.employee_code }} · {{ r.reason_label }}</small></td>
              <td>{{ r.department_name || "—" }}<br /><small class="muted">{{ r.position || "" }}</small></td>
              <td>{{ r.item_count }} 件</td>
              <td>{{ r.receiver_name || "（無，轉暫管）" }}</td>
              <td><HandoverStatusBadge :status="r.status" /><br v-if="r.outcome_label" /><small v-if="r.outcome_label" class="muted">{{ r.outcome_label }}</small></td>
              <td>{{ r.signed_at ? "已簽" : "未簽" }}</td>
              <td><button type="button" :class="{ primary: r.status === 'OPEN' }" data-testid="custody-row-open" @click="detailId = r.id">{{ r.status === "OPEN" && canManage ? "處理" : "查看" }}</button></td>
            </tr>
            <tr v-if="!rows.length && !loading"><td colspan="8" class="empty">{{ emptyText }}</td></tr>
          </tbody>
        </table>
      </div>
      <ul class="c-cards" aria-label="人員設備交接單清單（卡片）">
        <li v-for="r in rows" :key="r.id" class="c-card" data-testid="custody-card">
          <div class="card-head"><strong>{{ r.employee_name }}</strong><HandoverStatusBadge :status="r.status" /></div>
          <p class="muted">{{ r.handover_no }} · {{ r.reason_label }} · {{ r.item_count }} 件</p>
          <p>{{ r.department_name || "—" }} {{ r.position || "" }}</p>
          <p class="muted">接手人：{{ r.receiver_name || "（無，轉暫管）" }}　{{ r.signed_at ? "已簽名" : "未簽名" }}</p>
          <button type="button" class="big" :class="{ primary: r.status === 'OPEN' }" @click="detailId = r.id">{{ r.status === "OPEN" && canManage ? "處理" : "查看詳情" }}</button>
        </li>
        <li v-if="!rows.length && !loading" class="empty">{{ emptyText }}</li>
      </ul>
      <footer class="pagination">
        <span>第 {{ page }} / {{ pages }} 頁</span>
        <button :disabled="page <= 1 || loading" @click="page--">上一頁</button>
        <button :disabled="page >= pages || loading" @click="page++">下一頁</button>
      </footer>
      <CustodyCreateDialog v-if="creating && canManage" :key="preset" :preset-code="preset" @close="creating = false" @saved="saved" />
      <CustodyHandoverDialog v-if="detailId" :id="detailId" @close="detailId = ''" @changed="load" />
    </template>
  </GaShell>
</template>

<style scoped>
.tabs { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.tabs button { min-height: 44px; padding: 6px 14px; }
.tabs button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.c-cards { display: none; list-style: none; margin: 0; padding: 0; gap: 12px; }
.c-card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 14px; display: grid; gap: 6px; min-width: 0; }
.c-card p { margin: 0; }
.card-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.big { min-height: 46px; width: 100%; font-weight: 700; }
.empty { text-align: center; color: var(--muted); padding: 20px; }
@media (max-width: 700px) { .c-table { display: none; } .c-cards { display: grid; } }
</style>
