<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { Download } from "lucide-vue-next";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import Modal from "../../components/Modal.vue";
import { catalogExportHeaders, catalogExportRow, type CatalogFilters } from "../../../../lib/workspace/general-affairs/property-register-rules";
import { useDebounced, useGaGuard, useLatest } from "../../lib/ga";
import { EQUIPMENT_STATUS_LABELS, EVENT_LABELS, HOLDER_LABELS, REGISTRATION_LABELS, brandSerialText, dateTime, money, propertyTypeText, specModelText, storeText, type CatalogRow, type PropertyEvent, type PropertyRef } from "../../lib/ga-property";
import { downloadXlsx } from "../../lib/xlsx";
import type { WorkTab } from "../../stores";

// 財產目錄（唯讀，給會計；權限 general_affairs.property.view）：篩選、查看單件與財產事件紀錄、匯出 Excel。
// 預設只列有財產編號的件（列帳、列管）；篩選可改看不編號的設備卡或全部。含稅與未稅金額都列、顯示舊編號。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);

type Page = { rows: CatalogRow[]; page: number; pageSize: number; total: number; totalPages: number; seeCost?: boolean };
const ref0 = ref<PropertyRef | null>(null);
const data = ref<Page | null>(null);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const exporting = ref(false);
const latest = useLatest();

const q = ref("");
const debouncedQ = useDebounced(q, 300);
const f = ref({ type: "TAGGED", assetClass: "", mgmtCode: "", holder: "", storeId: "", departmentId: "", status: "", registration: "" });
const page = ref(1);

function params(extra: Record<string, string> = {}) {
  const p = new URLSearchParams();
  const set = (k: string, v: string) => { if (v) p.set(k, v); };
  set("type", f.value.type); set("assetClass", f.value.assetClass); set("mgmtCode", f.value.mgmtCode); set("holder", f.value.holder);
  set("storeId", f.value.storeId); set("departmentId", f.value.departmentId); set("status", f.value.status); set("registration", f.value.registration);
  set("q", debouncedQ.value.trim());
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p;
}

async function load() {
  if (!allowed.value) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const res = await api<Page>("general-affairs/property/catalog?" + params({ page: String(page.value) }));
    if (!latest.isLatest(n)) return;
    data.value = res;
  } catch (e) {
    if (latest.isLatest(n)) { data.value = null; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
async function loadRef() {
  try {
    ref0.value = await api<PropertyRef>("general-affairs/property/filters");
  } catch (e) {
    error.value = (e as Error).message;
  }
}
watch([f, debouncedQ], () => { page.value = 1; void load(); }, { deep: true });
watch(page, load);
onMounted(() => { void loadRef(); void load(); });

const rows = computed(() => data.value?.rows || []);
// 第一期 A 組：沒有「看設備與財產購入／取得金額」權限時，伺服器不送金額；含稅／未稅欄位與表頭一起拿掉（不是顯示 ＊＊＊）。
const seeCost = computed(() => data.value?.seeCost === true);

async function exportExcel() {
  if (exporting.value) return;
  exporting.value = true;
  notice.value = "";
  error.value = "";
  try {
    const res = await api<{ rows: CatalogRow[]; total: number; truncated: boolean; limit: number; seeCost?: boolean }>("general-affairs/property/catalog/export?" + params());
    if (!res.rows.length) { notice.value = "目前條件下沒有資料可以匯出。"; return; }
    const out = res.rows.map((r) => {
      const row = catalogExportRow(r);
      return Object.fromEntries(catalogExportHeaders(res.seeCost === true).map((h) => [h, (row as Record<string, string | number>)[h]]));
    });
    await downloadXlsx(out, `財產目錄-${new Date().toISOString().slice(0, 10)}`, "財產目錄");
    notice.value = res.truncated ? `符合條件的有 ${res.total} 筆，單次最多匯出 ${res.limit} 筆，只匯出前 ${res.limit} 筆；請縮小篩選範圍後分批匯出。` : `已匯出 ${res.rows.length} 筆。`;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    exporting.value = false;
  }
}

// ---- 單件詳細
const detail = ref<{ item: CatalogRow; events: PropertyEvent[]; seeCost?: boolean } | null>(null);
const detailBusy = ref(false);
async function openDetail(r: CatalogRow) {
  if (detailBusy.value) return;
  detailBusy.value = true;
  error.value = "";
  try {
    detail.value = await api<{ item: CatalogRow; events: PropertyEvent[]; seeCost?: boolean }>(`general-affairs/property/items/${r.id}`);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    detailBusy.value = false;
  }
}
const typeOptions: [CatalogFilters["type"], string][] = [["TAGGED", "列帳＋列管（有財產編號）"], ["LEDGER", "只看列帳"], ["CONTROL", "只看列管"], ["NONE", "不編財產編號（只有設備卡）"], ["ALL", "全部設備"]];
function eventText(e: PropertyEvent) {
  const parts: string[] = [];
  if (e.event_type === "JUDGEMENT_CHANGED") parts.push(`${propertyTypeText(e.from_value)} → ${propertyTypeText(e.to_value)}`);
  if (e.voided_property_no) parts.push(`作廢 ${e.voided_property_no}`);
  if (e.new_property_no) parts.push(`新編號 ${e.new_property_no}`);
  if (e.reason) parts.push(`原因：${e.reason}`);
  return parts.join("；");
}
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 商品與財產</p>
      <h1>財產目錄</h1>
      <p class="muted">唯讀的財產目錄：財產編號、設備卡號、取得金額（含稅與未稅，需有「看設備與財產購入／取得金額」權限）、列帳或列管、使用單位與保管人。可依條件篩選並匯出 Excel。</p>
    </div>
    <div class="actions">
      <button type="button" class="primary" :disabled="exporting || loading || !rows.length" data-testid="catalog-export" @click="exportExcel"><Download :size="16" /> {{ exporting ? "匯出中…" : "匯出 Excel" }}</button>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '商品與財產', '財產目錄']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice" role="status" data-testid="catalog-notice">{{ notice }}</p>
      <div class="filter-bar">
        <label class="grow">搜尋<input v-model="q" type="search" placeholder="財產編號、設備卡號、品號、名稱、型號、序號、舊編號" data-testid="catalog-search" /></label>
        <label>財產類別<select v-model="f.type" data-testid="filter-type"><option v-for="o in typeOptions" :key="o[0]" :value="o[0]">{{ o[1] }}</option></select></label>
        <label>資產分類碼<select v-model="f.assetClass"><option value="">全部</option><option v-for="c in ref0?.assetClasses || []" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select></label>
        <label>管理分類<select v-model="f.mgmtCode"><option value="">全部</option><option v-for="c in ref0?.mgmtCategories || []" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select></label>
        <label>放在哪裡<select v-model="f.holder"><option value="">全部</option><option v-for="(t, k) in HOLDER_LABELS" :key="k" :value="k">{{ t }}</option></select></label>
        <label>門市<select v-model="f.storeId"><option value="">全部</option><option v-for="s in ref0?.stores || []" :key="s.id" :value="s.id">{{ storeText(s) }}</option></select></label>
        <label>使用單位<select v-model="f.departmentId"><option value="">全部</option><option v-for="d in ref0?.departments || []" :key="d.id" :value="d.id">{{ d.name }}</option></select></label>
        <label>使用狀態<select v-model="f.status"><option value="">全部</option><option v-for="(t, k) in EQUIPMENT_STATUS_LABELS" :key="k" :value="k">{{ t }}</option></select></label>
        <label>建檔狀態<select v-model="f.registration"><option value="">全部</option><option v-for="(t, k) in REGISTRATION_LABELS" :key="k" :value="k">{{ t }}</option></select></label>
      </div>

      <div class="list-meta"><span data-testid="catalog-total">共 {{ data?.total ?? 0 }} 筆</span><span v-if="loading" role="status">載入中…</span></div>
      <div class="table-wrap">
        <table class="grid-table" data-testid="catalog-table">
          <caption class="sr-only">財產目錄</caption>
          <thead><tr><th>財產編號</th><th>設備卡號</th><th>品號</th><th>名稱</th><th>規格型號</th><th>取得日期</th><th v-if="seeCost" class="num">含稅金額</th><th v-if="seeCost" class="num">未稅金額</th><th>列帳/列管</th><th>資產分類</th><th>使用單位</th><th>保管人</th><th>存放地點</th><th>廠牌序號</th><th>使用狀態</th><th>舊編號</th><th>建檔</th></tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" class="clickable" data-testid="catalog-row" tabindex="0" @click="openDetail(r)" @keydown.enter="openDetail(r)">
              <td class="mono"><strong>{{ r.propertyNo || "—" }}</strong></td>
              <td class="mono">{{ r.assetCode || "—" }}</td>
              <td class="mono">{{ r.partCode || "—" }}</td>
              <td>{{ r.name }}</td>
              <td>{{ specModelText(r.model, r.spec) || "—" }}</td>
              <td>{{ r.acquiredAt || "—" }}</td>
              <td v-if="seeCost" class="num">{{ money(r.grossAmount) }}</td>
              <td v-if="seeCost" class="num">{{ money(r.netAmount) }}</td>
              <td><span class="pill" :class="r.propertyType.toLowerCase()">{{ propertyTypeText(r.propertyType) }}</span></td>
              <td>{{ r.assetClassCode ? `${r.assetClassCode} ${r.assetClassName || ""}` : "—" }}</td>
              <td>{{ r.useUnit }}</td>
              <td>{{ r.custodian || "—" }}</td>
              <td>{{ r.location || "—" }}</td>
              <td>{{ brandSerialText(r.brand, r.serialNumber) || "—" }}</td>
              <td>{{ EQUIPMENT_STATUS_LABELS[r.status] || r.status }}</td>
              <td class="mono">{{ r.legacyPropertyNo || "—" }}</td>
              <td>{{ r.registrationStatus === "CONFIRMED" ? "已確認" : "草稿" }}</td>
            </tr>
            <tr v-if="!rows.length && !loading"><td :colspan="seeCost ? 17 : 15" class="empty">{{ error ? "資料載入失敗" : "沒有符合條件的資料" }}</td></tr>
          </tbody>
        </table>
      </div>
      <footer v-if="data && data.totalPages > 1" class="pager">
        <span>第 {{ data.page }} / {{ data.totalPages }} 頁</span>
        <button type="button" :disabled="page <= 1 || loading" @click="page--">上一頁</button>
        <button type="button" :disabled="page >= data.totalPages || loading" @click="page++">下一頁</button>
      </footer>
    </template>

    <Modal v-if="detail" title="財產詳細" wide @cancel="detail = null">
      <dl class="detail" data-testid="catalog-detail">
        <div><dt>財產編號</dt><dd class="mono">{{ detail.item.propertyNo || "—" }}</dd></div>
        <div><dt>設備卡號</dt><dd class="mono">{{ detail.item.assetCode || "—" }}</dd></div>
        <div><dt>品號</dt><dd class="mono">{{ detail.item.partCode || "—" }}<template v-if="detail.item.legacyPartCode">（舊料號 {{ detail.item.legacyPartCode }}）</template></dd></div>
        <div><dt>名稱</dt><dd>{{ detail.item.name }}</dd></div>
        <div><dt>品類</dt><dd>{{ detail.item.itemCategoryName || "—" }}</dd></div>
        <div><dt>規格型號</dt><dd>{{ specModelText(detail.item.model, detail.item.spec) || "—" }}</dd></div>
        <div><dt>廠牌序號</dt><dd>{{ brandSerialText(detail.item.brand, detail.item.serialNumber) || "—" }}</dd></div>
        <div><dt>取得日期</dt><dd>{{ detail.item.acquiredAt || "—" }}</dd></div>
        <div v-if="detail.seeCost"><dt>含稅金額</dt><dd>{{ money(detail.item.grossAmount) }}</dd></div>
        <div v-if="detail.seeCost"><dt>未稅金額</dt><dd>{{ money(detail.item.netAmount) }}</dd></div>
        <div><dt>耐用年數</dt><dd>{{ detail.item.usefulLifeYears ?? "—" }}</dd></div>
        <div><dt>列帳/列管</dt><dd>{{ propertyTypeText(detail.item.propertyType) }}</dd></div>
        <div><dt>資產分類</dt><dd>{{ detail.item.assetClassCode ? `${detail.item.assetClassCode} ${detail.item.assetClassName || ""}` : "—" }}</dd></div>
        <div><dt>使用單位</dt><dd>{{ detail.item.useUnit }}</dd></div>
        <div><dt>保管人</dt><dd>{{ detail.item.custodian || "—" }}</dd></div>
        <div><dt>存放地點</dt><dd>{{ detail.item.location || "—" }}</dd></div>
        <div><dt>使用狀態</dt><dd>{{ EQUIPMENT_STATUS_LABELS[detail.item.status] || detail.item.status }}</dd></div>
        <div><dt>舊編號</dt><dd class="mono">{{ detail.item.legacyPropertyNo || "—" }}</dd></div>
        <div><dt>建檔狀態</dt><dd>{{ REGISTRATION_LABELS[detail.item.registrationStatus] }}</dd></div>
        <div v-if="detail.item.notes" class="wide"><dt>備註</dt><dd>{{ detail.item.notes }}</dd></div>
      </dl>
      <h3>財產事件紀錄</h3>
      <ul class="events" data-testid="catalog-events">
        <li v-for="e in detail.events" :key="e.id"><strong>{{ EVENT_LABELS[e.event_type] || e.event_type }}</strong> <span class="muted">{{ dateTime(e.created_at) }}<template v-if="e.actor_name"> · {{ e.actor_name }}</template></span><div v-if="eventText(e)">{{ eventText(e) }}</div></li>
        <li v-if="!detail.events.length" class="muted">沒有紀錄</li>
      </ul>
      <div class="dialog-actions"><button type="button" class="primary" @click="detail = null">關閉</button></div>
    </Modal>
  </GaShell>
</template>

<style scoped>
.page-heading { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
.actions .primary { min-height: 44px; display: inline-flex; gap: 6px; align-items: center; }
.mono { font-variant-numeric: tabular-nums; white-space: nowrap; }
.num { text-align: right; white-space: nowrap; }
.empty { text-align: center; color: var(--muted); padding: 24px; }
tr.clickable { cursor: pointer; }
tr.clickable:focus-visible { outline: 2px solid var(--primary); outline-offset: -2px; }
.pill { display: inline-block; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); font-size: 12px; white-space: nowrap; }
.pill.ledger { border-color: var(--primary); color: var(--primary); }
.pill.control { border-color: #ca8a04; color: #854d0e; }
.pager { display: flex; gap: 10px; align-items: center; justify-content: flex-end; margin-top: 10px; }
.detail { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px 16px; margin: 0 0 12px; }
.detail div { display: grid; gap: 2px; }
.detail .wide { grid-column: 1 / -1; }
.detail dt { color: var(--muted); font-size: 13px; }
.detail dd { margin: 0; overflow-wrap: anywhere; }
.events { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
</style>
