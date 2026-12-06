<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api, ApiError } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import Modal from "../../components/Modal.vue";
import StocktakeReviewDialog from "../../components/ga/StocktakeReviewDialog.vue";
import StocktakeCardTodos from "../../components/ga/StocktakeCardTodos.vue";
import StocktakePrintSheet from "../../components/ga/StocktakePrintSheet.vue";
import EquipmentScrapDetailDialog from "../../components/ga/EquipmentScrapDetailDialog.vue";
import ScrapStatusBadge from "../../components/ga/ScrapStatusBadge.vue";
import { openGaPage, useDebounced, useGaGuard, useLatest, useRefreshOnActivate } from "../../lib/ga";
import {
  DIFF_TAGS, DIFF_TAG_LABEL, EVENT_LABEL, STOCKTAKE_ACTION_LABEL, STOCKTAKE_DISPOSITION_LABEL, STOCKTAKE_ITEM_KIND_LABEL, STOCKTAKE_STATUS_LABEL, STOCKTAKE_TRANSITIONS, STOCKTAKE_TYPE_LABEL, STOCKTAKE_UNIT_KIND_LABEL,
  flagsText, quantityDiff, resultText, statusClass, type DiffTag, type PlanDetail, type StocktakeAction, type StocktakeItem, type Summary,
} from "../../lib/ga-stocktakes";
import { formatDateTime } from "../../lib/ga-transfers";
import { useSession, type WorkTab } from "../../stores";

// 盤點計畫內容：進度、各單位狀態、差異報告（盤盈／盤虧／資料不符／閒置／毀損）、複盤、送審與核准。tab.recordId 是計畫 id。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const planId = computed(() => props.tab.recordId || "");
// 保管人不符提示的交接單連結依權限顯示；店長交接單用該項目所屬單位的門市預填。
const session = useSession();
const caps = computed(() => session.data?.capabilities);
const unitStoreId = (i: StocktakeItem) => plan.value?.units.find((u) => u.id === i.unit_id)?.store_id || undefined;

const plan = ref<PlanDetail | null>(null);
const error = ref("");
const notice = ref("");
const loading = ref(false);

async function loadPlan() {
  if (!allowed.value || !planId.value) return;
  loading.value = true;
  error.value = "";
  try {
    plan.value = (await api<{ data: PlanDetail }>(`general-affairs/stocktakes/${planId.value}`)).data;
    props.tab.title = `盤點：${plan.value.name}`;
  } catch (e) {
    plan.value = null;
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

// ----- 差異報告
const items = ref<StocktakeItem[]>([]);
const summary = ref<Summary | null>(null);
const tag = ref<"" | DiffTag>("");
const unitFilter = ref("");
const search = ref("");
const diffOnly = ref(true);
const debounced = useDebounced(search, 300);
const reportLoading = ref(false);
const latest = useLatest();
const canViewReport = computed(() => !!plan.value?.permissions.view);

async function loadReport() {
  if (!allowed.value || !planId.value || !canViewReport.value) return;
  const n = latest.next();
  reportLoading.value = true;
  try {
    const q = new URLSearchParams();
    if (tag.value) q.set("tag", tag.value);
    if (unitFilter.value) q.set("unitId", unitFilter.value);
    if (debounced.value.trim()) q.set("q", debounced.value.trim());
    if (!diffOnly.value) q.set("diffOnly", "0");
    const res = await api<{ data: StocktakeItem[]; summary: Summary }>(`general-affairs/stocktakes/${planId.value}/report?${q}`);
    if (!latest.isLatest(n)) return;
    items.value = res.data;
    summary.value = res.summary;
  } catch (e) {
    if (latest.isLatest(n)) { items.value = []; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) reportLoading.value = false;
  }
}
async function reload() {
  await loadPlan();
  await loadReport();
}
onMounted(reload);
useRefreshOnActivate(props.tab, reload);
watch([tag, unitFilter, debounced, diffOnly], loadReport);

const pctOf = (p: { total: number; counted: number }) => (p.total ? Math.round((p.counted / p.total) * 100) : 0);
const showSummary = computed(() => summary.value || plan.value?.summary || null);

// ----- 狀態流轉
const acting = ref<StocktakeAction | null>(null);
const actNote = ref("");
const actForce = ref(false);
const actError = ref("");
const needForce = ref(false);
const actBusy = ref(false);
const ACTIONS: { action: StocktakeAction; flag: keyof PlanDetail; primary?: boolean; danger?: boolean }[] = [
  { action: "start_recount", flag: "can_start_recount", primary: true },
  { action: "submit", flag: "can_submit", primary: true },
  { action: "approve", flag: "can_approve", primary: true },
  { action: "reject", flag: "can_reject", danger: true },
  { action: "reopen", flag: "can_reopen" },
  { action: "cancel", flag: "can_cancel", danger: true },
];
const visibleActions = computed(() => ACTIONS.filter((a) => plan.value && plan.value[a.flag]));
function startAct(a: StocktakeAction) {
  acting.value = a;
  actNote.value = "";
  actForce.value = false;
  actError.value = "";
  needForce.value = false;
}
const actHint = computed(() => {
  switch (acting.value) {
    case "start_recount": return "結束初盤後，店長就不能再修改初盤結果，總務開始複盤與抽盤。";
    case "reopen": return "退回初盤後，店長可以再修改初盤結果。";
    case "submit": return "送審後交主管核准；核准前可以被駁回。";
    case "approve": return "核准後會依各項目的處理方式更新設備資料（位置、狀態），數量差異會用庫存調整過帳，且無法復原。";
    case "reject": return "駁回後回到複盤中，請寫明原因。";
    case "cancel": return "取消後這份盤點不能再使用，請寫明原因。";
    default: return "";
  }
});
async function doAct() {
  const a = acting.value;
  if (!a) return;
  if (STOCKTAKE_TRANSITIONS[a].noteRequired && !actNote.value.trim()) { actError.value = "請填寫原因"; return; }
  actBusy.value = true;
  actError.value = "";
  try {
    const res = await api<{ data: Record<string, any> }>(`general-affairs/stocktakes/${planId.value}/actions`, { method: "POST", body: JSON.stringify({ action: a, note: actNote.value.trim() || null, force: actForce.value }) });
    notice.value = a === "approve" ? `已核准並套用：更新 ${res.data.items_applied} 項處理結果、庫存調整 ${res.data.stock_adjusted} 筆${res.data.scrap_drafts ? `；已建立 ${res.data.scrap_drafts} 張報廢單草稿，請到下方確認` : ""}${res.data.scrap_skipped ? `；${res.data.scrap_skipped} 件設備因已報廢、非使用中或已有報廢單而沒有建草稿` : ""}${res.data.card_todos ? `；${res.data.card_todos} 筆盤盈物品列入補建卡待辦` : ""}${res.data.follow_investigate ? `；${res.data.follow_investigate} 件待查` : ""}` : `${STOCKTAKE_ACTION_LABEL[a]}完成`;
    acting.value = null;
    await reload();
  } catch (e) {
    const err = e as ApiError;
    actError.value = err.message;
    needForce.value = err.data?.code === "UNCOUNTED_ITEMS";
  } finally {
    actBusy.value = false;
  }
}

async function reopenUnit(unitId: string) {
  try {
    await api(`general-affairs/stocktakes/units/${unitId}/done`, { method: "POST", body: JSON.stringify({ done: false }) });
    await reload();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

// ----- 複盤
const reviewing = ref<StocktakeItem | null>(null);
function reviewed(updated: StocktakeItem) {
  const i = items.value.findIndex((x) => x.id === updated.id);
  reviewing.value = null;
  notice.value = "已儲存複盤結果";
  if (i >= 0) items.value[i] = { ...updated, unit_label: items.value[i].unit_label };
  loadReport();
}

const diffText = (i: StocktakeItem) => {
  const d = quantityDiff(i);
  return d === null ? "" : d > 0 ? `+${d}` : String(d);
};

const exporting = ref(false);
/** 匯出 Excel：呼叫伺服端匯出（完整三個分頁，不受畫面篩選與分頁影響）。 */
async function exportXlsx() {
  if (exporting.value || !plan.value) return;
  exporting.value = true;
  error.value = "";
  try {
    const res = await fetch(`/api/workspace/general-affairs/stocktakes/${plan.value.id}/report/export`, { credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error || "匯出失敗，請稍後重試");
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `盤點差異報告_${plan.value.plan_no || ""}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    notice.value = res.headers.get("X-Export-Truncated") === "true" ? "項目很多，只匯出前 10,000 筆。" : "已匯出完整差異報告（摘要、差異明細、全部盤點明細）。";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    exporting.value = false;
  }
}

// ----- 盤虧自動建立的報廢單草稿：點開看詳情（確認後才送出，由報廢單流程處理）
const scrapId = ref("");
const canOpenScrap = computed(() => !!caps.value?.gaEquipmentScraps);
function scrapEdit() {
  scrapId.value = "";
  openGaPage("ga-equipment-scraps");
}
function appliedText(i: StocktakeItem) {
  const a = i.apply_result?.after || {};
  if (a.scrap_drafts?.length) return `已建立報廢單草稿 ${a.scrap_drafts.map((x: { scrap_no: string }) => x.scrap_no).join("、")}`;
  if (a.scrap_skipped?.length) return `沒有建報廢單草稿：${a.scrap_skipped.map((x: { reason: string }) => x.reason).join("；")}`;
  if (a.card_todo) return "已列入補建卡待辦";
  if (a.transaction_no) return `庫存調整 ${a.transaction_no}（${a.delta > 0 ? "+" : ""}${a.delta}）`;
  return "設備資料已更新";
}
const detailEvents = computed(() => plan.value?.events || []);
function eventText(e: PlanDetail["events"][number]) {
  const base = EVENT_LABEL[e.event_type] || e.event_type;
  if (e.event_type === "UNIT_DONE" || e.event_type === "UNIT_REOPENED") return `${base}：${e.payload?.label || ""}`;
  if (e.event_type === "CREATED") return `${base}（設備 ${e.payload?.equipment ?? 0}、數量品項 ${e.payload?.quantity ?? 0}）`;
  return base;
}
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 盤點作業</p>
      <h1>{{ plan?.name || "盤點計畫內容" }}</h1>
      <p v-if="plan" class="muted">{{ plan.plan_no }} · 基準日 {{ plan.base_date }} · {{ STOCKTAKE_TYPE_LABEL[plan.stocktake_type] }}<template v-if="plan.sample_percent">（{{ plan.sample_percent }}%）</template> · 建立 {{ formatDateTime(plan.created_at) }} {{ plan.created_by_name }}</p>
    </div>
    <span v-if="plan" class="tag big-tag" :class="statusClass(plan.status)" data-testid="stocktake-detail-status">{{ STOCKTAKE_STATUS_LABEL[plan.status] }}</span>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '盤點作業', '盤點計畫內容']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice success" role="status" data-testid="stocktake-detail-notice">{{ notice }}</p>
      <p v-if="loading && !plan" class="muted" role="status">載入中…</p>
      <template v-if="plan">
        <p v-if="plan.status === 'RECOUNTING' && plan.last_reject_reason" class="notice warn" role="status" data-testid="stocktake-reject-note">主管 {{ plan.last_reject_by_name }} 駁回：{{ plan.last_reject_reason }}</p>
        <p v-if="plan.status === 'CANCELED'" class="notice warn" role="status">已取消（{{ plan.canceled_by_name }}）：{{ plan.canceled_reason }}</p>
        <p v-if="plan.status === 'CLOSED'" class="notice success" role="status">{{ plan.approved_by_name }} 已於 {{ formatDateTime(plan.approved_at) }} 核准<template v-if="plan.approved_note">：{{ plan.approved_note }}</template></p>
        <p v-if="plan.note" class="muted">備註：{{ plan.note }}</p>

        <div class="actions" data-testid="stocktake-actions">
          <button v-for="a in visibleActions" :key="a.action" type="button" :class="{ primary: a.primary, danger: a.danger }" :data-testid="`stocktake-act-${a.action}`" @click="startAct(a.action)">{{ STOCKTAKE_ACTION_LABEL[a.action] }}</button>
          <button v-if="plan.can_count" type="button" data-testid="stocktake-go-count" @click="openGaPage('ga-stocktake-count', plan.id)">進入初盤</button>
          <StocktakePrintSheet v-if="plan.permissions.view" :plan="plan" />
        </div>

        <section class="block">
          <h2>各單位初盤進度</h2>
          <ul class="units">
            <li v-for="u in plan.units" :key="u.id" class="unit" data-testid="stocktake-unit">
              <div class="head"><strong>{{ u.label }}</strong><small class="muted">{{ STOCKTAKE_UNIT_KIND_LABEL[u.unit_kind] }}</small></div>
              <div class="bar" role="progressbar" :aria-valuenow="pctOf(u.progress)" aria-valuemin="0" aria-valuemax="100" :aria-label="`${u.label} 初盤進度`"><span :style="{ width: pctOf(u.progress) + '%' }"></span></div>
              <p class="line">{{ u.progress.counted }} / {{ u.progress.total }}<template v-if="u.progress.surplus">，盤盈 {{ u.progress.surplus }}</template> ·
                <span v-if="u.count_done_at" class="done">已回報完成（{{ u.count_done_by_name }}）</span><span v-else class="muted">尚未回報完成</span></p>
              <div class="ops">
                <button v-if="u.can_count" type="button" @click="openGaPage('ga-stocktake-count', plan.id, { unitId: u.id })">進入初盤</button>
                <button v-if="plan.permissions.manage && plan.status === 'COUNTING' && u.count_done_at" type="button" @click="reopenUnit(u.id)">重新開放</button>
              </div>
            </li>
          </ul>
        </section>

        <section v-if="canViewReport" class="block">
          <h2>差異報告</h2>
          <div v-if="showSummary" class="cards" data-testid="stocktake-summary">
            <button type="button" class="card" :class="{ on: !tag }" @click="tag = ''"><b>{{ showSummary.withDiff }}</b><span>有差異</span></button>
            <button v-for="t in DIFF_TAGS" :key="t" type="button" class="card" :class="{ on: tag === t }" :data-testid="`stocktake-tag-${t}`" @click="tag = tag === t ? '' : t"><b>{{ showSummary.byTag[t] }}</b><span>{{ DIFF_TAG_LABEL[t] }}</span></button>
            <div class="card static"><b>{{ showSummary.ok }}</b><span>無差異</span></div>
          </div>
          <div class="filter-bar">
            <label class="grow">搜尋<input v-model="search" type="search" placeholder="名稱、設備卡號、財產編號、位置" aria-label="搜尋盤點項目" /></label>
            <label>單位<select v-model="unitFilter" aria-label="單位篩選"><option value="">全部</option><option v-for="u in plan.units" :key="u.id" :value="u.id">{{ u.label }}</option></select></label>
            <label class="check"><input v-model="diffOnly" type="checkbox" :disabled="!!tag" /> 只看有差異</label>
            <button type="button" data-testid="stocktake-export" :disabled="exporting" @click="exportXlsx">匯出 Excel</button>
          </div>
          <div class="list-meta"><span>共 {{ items.length }} 項</span><span v-if="reportLoading" role="status">載入中…</span></div>
          <ul class="items" aria-label="盤點差異項目">
            <li v-for="i in items" :key="i.id" class="item" data-testid="stocktake-item">
              <div class="head">
                <strong>{{ i.item_name }}</strong>
                <span class="tags"><span v-for="t in i.tags" :key="t" class="tag" :class="'tg-' + t">{{ DIFF_TAG_LABEL[t] }}</span><span v-if="!i.tags.length" class="tag tg-OK">無差異</span></span>
              </div>
              <p class="line muted">{{ STOCKTAKE_ITEM_KIND_LABEL[i.item_kind] }} · {{ i.asset_code || i.part_code || "無編號" }}<template v-if="i.property_no"> · {{ i.property_no }}</template> · {{ i.unit_label }}</p>
              <p class="line">清冊：{{ i.snap_location || "—" }}<template v-if="i.item_kind === 'QUANTITY'">，帳面 {{ i.system_qty }} {{ i.base_unit }}</template></p>
              <p class="line">盤點：<b>{{ resultText(i) }}</b><template v-if="diffText(i)">（差異 {{ diffText(i) }}）</template><template v-if="flagsText(i)"> · {{ flagsText(i) }}</template><template v-if="i.recounted_by_name"> · 已複盤（{{ i.recounted_by_name }}）</template></p>
              <p v-if="i.custodian_mismatch" class="line custody-hint" data-testid="stocktake-custodian-hint">保管人不符：盤點不會自動更改保管人，請用交接單更改。
                <button v-if="caps?.gaHandoverManage" type="button" class="link" data-testid="stocktake-custody-handover" @click="openGaPage('ga-custody-handovers', undefined, { employeeCode: i.snap_custodian || undefined })">建立人員設備交接單</button>
                <button v-if="caps?.gaHandoverManage" type="button" class="link" data-testid="stocktake-store-handover" @click="openGaPage('ga-handovers', undefined, { storeId: unitStoreId(i) })">建立店長交接單</button></p>
              <p v-if="i.count_note || i.recount_note" class="line muted">註記：{{ [i.count_note, i.recount_note].filter(Boolean).join("；") }}</p>
              <p class="line">處理：{{ STOCKTAKE_DISPOSITION_LABEL[i.effective_disposition] }}<template v-if="!i.disposition"> <small class="muted">（預設）</small></template><template v-if="i.review_note"> · {{ i.review_note }}</template></p>
              <p v-if="i.applied_at && i.apply_result?.after" class="line applied">已套用：{{ appliedText(i) }}</p>
              <div v-if="plan.can_review" class="ops"><button type="button" data-testid="stocktake-review" @click="reviewing = i">複盤／設定處理</button></div>
            </li>
            <li v-if="!items.length && !reportLoading" class="empty">{{ tag || diffOnly ? "沒有符合的差異項目" : "沒有項目" }}</li>
          </ul>
        </section>

        <section v-if="plan.scrap_orders?.length" class="block" data-testid="stocktake-scrap-drafts">
          <h2>盤虧產生的報廢單</h2>
          <p class="muted">核准時，判定不在或轉報廢的設備會自動建立報廢單草稿，原因已帶入這份盤點的計畫號。請總務確認內容後再送出。</p>
          <ul class="items" aria-label="報廢單草稿">
            <li v-for="o in plan.scrap_orders" :key="o.id" class="item" data-testid="stocktake-scrap-row">
              <div class="head"><strong>{{ o.scrap_no }}</strong><ScrapStatusBadge :status="o.status" /></div>
              <p class="line">{{ o.equipment_name }}（{{ o.equipment_code || "尚無編號" }}）</p>
              <div v-if="canOpenScrap" class="ops"><button type="button" data-testid="stocktake-scrap-open" @click="scrapId = o.id">查看報廢單</button></div>
            </li>
          </ul>
        </section>

        <StocktakeCardTodos v-if="plan.status === 'CLOSED'" :tab="tab" :plan-id="plan.id" />

        <section v-if="detailEvents.length" class="block">
          <h2>處理紀錄</h2>
          <ol class="events">
            <li v-for="e in detailEvents" :key="e.id"><b>{{ eventText(e) }}</b><small class="muted"> {{ formatDateTime(e.created_at) }} {{ e.actor_name }}</small><span v-if="e.note" class="muted">：{{ e.note }}</span></li>
          </ol>
        </section>
      </template>

      <EquipmentScrapDetailDialog v-if="scrapId" :id="scrapId" @close="scrapId = ''" @changed="reload" @edit="scrapEdit" />
      <StocktakeReviewDialog v-if="reviewing" :item="reviewing" @close="reviewing = null" @saved="reviewed" />
      <Modal v-if="acting" :title="STOCKTAKE_ACTION_LABEL[acting]" :busy="actBusy" @cancel="acting = null">
        <p class="muted">{{ actHint }}</p>
        <p v-if="actError" class="notice error" role="alert" data-testid="stocktake-act-error">{{ actError }}</p>
        <label class="field">{{ STOCKTAKE_TRANSITIONS[acting].noteRequired ? "原因（必填）" : "說明（選填）" }}<textarea v-model="actNote" rows="3" maxlength="300" data-testid="stocktake-act-note" /></label>
        <label v-if="needForce" class="check"><input v-model="actForce" type="checkbox" data-testid="stocktake-act-force" /> 仍要繼續（未盤的項目不會做任何處理）</label>
        <div class="dialog-actions">
          <button type="button" :disabled="actBusy" @click="acting = null">取消</button>
          <button type="button" class="primary" :disabled="actBusy || (needForce && !actForce)" data-testid="stocktake-act-confirm" @click="doAct">{{ actBusy ? "處理中…" : "確定" }}</button>
        </div>
      </Modal>
    </template>
  </GaShell>
</template>

<style scoped>
.big-tag { align-self: flex-start; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
.actions button { min-height: 44px; }
.block { margin: 20px 0; }
.block h2 { font-size: 17px; margin: 0 0 10px; }
.units, .items { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.unit, .item { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 12px; display: grid; gap: 6px; min-width: 0; }
.unit p, .item p { margin: 0; }
.head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.head strong { overflow-wrap: anywhere; }
.line { overflow-wrap: anywhere; }
.bar { height: 8px; background: var(--soft); border-radius: 4px; overflow: hidden; }
.bar span { display: block; height: 100%; background: var(--primary); }
.done { color: #166534; font-weight: 600; }
.ops { display: flex; gap: 8px; flex-wrap: wrap; }
.ops button { min-height: 36px; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(92px, 1fr)); gap: 8px; margin-bottom: 12px; }
.card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 8px; display: grid; justify-items: center; gap: 2px; min-height: 64px; }
.card b { font-size: 20px; }
.card.on { border-color: var(--primary); background: var(--soft); }
.card.static { cursor: default; }
.filter-bar { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; margin-bottom: 8px; }
.filter-bar .grow { flex: 1 1 220px; }
.check { display: inline-flex; gap: 6px; align-items: center; min-height: 40px; }
.tags { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
.tg-SURPLUS { background: #dbeafe; color: #1e40af; }
.tg-MISSING { background: #fee2e2; color: #991b1b; }
.custody-hint { background: #fef3c7; color: #92400e; border-radius: 6px; padding: 4px 8px; }
.custody-hint .link { background: none; border: 0; padding: 0 4px; color: #1d4ed8; text-decoration: underline; cursor: pointer; font: inherit; }
.tg-MISMATCH { background: #fef3c7; color: #92400e; }
.tg-IDLE { background: #e0e7ff; color: #3730a3; }
.tg-DAMAGED { background: #ffedd5; color: #9a3412; }
.tg-UNCOUNTED { background: #f3f4f6; color: #4b5563; }
.tg-OK { background: #dcfce7; color: #166534; }
.applied { color: #166534; }
.events { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
.field { display: grid; gap: 6px; margin: 12px 0; }
.field textarea { width: 100%; }
.empty { text-align: center; color: var(--muted); padding: 24px; border: 1px dashed var(--line); border-radius: 10px; }
.st-COUNTING { background: #dbeafe; color: #1e40af; }
.st-RECOUNTING { background: #fef3c7; color: #92400e; }
.st-PENDING_APPROVAL { background: #ede9fe; color: #5b21b6; }
.st-CLOSED { background: #dcfce7; color: #166534; }
.st-CANCELED { background: #f3f4f6; color: #4b5563; }
</style>
