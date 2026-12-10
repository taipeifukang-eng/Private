<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api, ApiError } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import Modal from "../../components/Modal.vue";
import { useDebounced, useGaGuard, useLatest, useRefreshOnActivate, openGaPage } from "../../lib/ga";
import { HOLDER_LABELS, brandSerialText, money, onboardingStatusText, ONBOARDING_LABEL, ONBOARDING_STATUSES, propertyTypeText, specModelText, storeText, type CatalogRow, type PropertyRef } from "../../lib/ga-property";
import type { WorkTab } from "../../stores";

// 建檔確認（總務，權限 general_affairs.property.manage）：只列「草稿」設備（期初建檔匯入或新增後、尚未確認的件），
// 可篩選、修改、改列帳或列管判斷（原因必填），勾選後確認 -> 鎖定；確認後只能走異動流程修改。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);

type Page = { rows: CatalogRow[]; page: number; pageSize: number; total: number; totalPages: number; draftTotal: number; missingNoTotal: number; seeCost?: boolean };
const ref0 = ref<PropertyRef | null>(null);
const data = ref<Page | null>(null);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const latest = useLatest();
const batchId = ref(typeof (props.tab.payload as { importBatchId?: string } | undefined)?.importBatchId === "string" ? (props.tab.payload as { importBatchId: string }).importBatchId : "");

const q = ref("");
const debouncedQ = useDebounced(q, 300);
const f = ref({ type: "", assetClass: "", holder: "", storeId: "", onboarding: "", needsNo: false });
const page = ref(1);
const selected = ref<Set<string>>(new Set());

function params() {
  const p = new URLSearchParams({ page: String(page.value) });
  if (f.value.type) p.set("type", f.value.type);
  if (f.value.assetClass) p.set("assetClass", f.value.assetClass);
  if (f.value.holder) p.set("holder", f.value.holder);
  if (f.value.storeId) p.set("storeId", f.value.storeId);
  if (f.value.onboarding) p.set("onboarding", f.value.onboarding);
  if (f.value.needsNo) p.set("needsNo", "1");
  if (batchId.value) p.set("importBatchId", batchId.value);
  if (debouncedQ.value.trim()) p.set("q", debouncedQ.value.trim());
  return p;
}
async function load() {
  if (!allowed.value) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const res = await api<Page>("general-affairs/property/confirm?" + params());
    if (!latest.isLatest(n)) return;
    data.value = res;
    // 換頁或重載後，只保留還在畫面上的勾選
    const ids = new Set(res.rows.map((r) => r.id));
    selected.value = new Set([...selected.value].filter((id) => ids.has(id)));
  } catch (e) {
    if (latest.isLatest(n)) { data.value = null; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
async function loadRef() {
  try { ref0.value = await api<PropertyRef>("general-affairs/property/filters"); } catch (e) { error.value = (e as Error).message; }
}
watch([f, debouncedQ, batchId], () => { page.value = 1; void load(); }, { deep: true });
watch(page, load);
watch(() => (props.tab.payload as { importBatchId?: string } | undefined)?.importBatchId, (v) => { if (typeof v === "string") batchId.value = v; });
useRefreshOnActivate(props.tab, load);
onMounted(() => { void loadRef(); void load(); });

const rows = computed(() => data.value?.rows || []);
// 第一期 A 組：沒有「看設備與財產購入／取得金額」權限時，伺服器不送金額；含稅欄、含稅／未稅輸入框一起拿掉，也不送出金額。
const seeCost = computed(() => data.value?.seeCost === true);
const allOnPage = computed(() => rows.value.length > 0 && rows.value.every((r) => selected.value.has(r.id)));
function toggle(id: string) {
  const s = new Set(selected.value);
  if (s.has(id)) s.delete(id); else s.add(id);
  selected.value = s;
}
function toggleAll() {
  selected.value = allOnPage.value ? new Set() : new Set(rows.value.map((r) => r.id));
}
const needsNo = (r: CatalogRow) => r.propertyType !== "NONE" && !r.propertyNo;

// ---- 確認
const confirming = ref(false);
const busy = ref(false);
const result = ref<{ confirmed: number; skipped: { id: string; reason: string }[] } | null>(null);
async function doConfirm() {
  if (busy.value || !selected.value.size) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    const res = await api<{ data: { confirmed: number; skipped: { id: string; reason: string }[] } }>("general-affairs/property/confirm/confirm", { method: "POST", body: JSON.stringify({ ids: [...selected.value] }) });
    result.value = res.data;
    confirming.value = false;
    selected.value = new Set();
    await load();
  } catch (e) {
    confirming.value = false;
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const nameOf = (id: string) => rows.value.find((r) => r.id === id)?.name || id;

// ---- 編輯草稿
type Emp = { id: string; code: string | null; name: string | null; position: string | null };
const editing = ref<CatalogRow | null>(null);
const form = ref({ name: "", brand: "", model: "", serial_number: "", spec: "", purchased_at: "", gross: "", net: "", life: "", asset_class_code: "", legacy_property_no: "", notes: "", location_detail: "" });
const holderEdit = ref(false);
const holder = ref({ kind: "STORE" as "STORE" | "DEPARTMENT" | "WAREHOUSE", storeId: "", departmentId: "", locationId: "", custodianId: "", custodianLabel: "" });
const empQuery = ref("");
const empResults = ref<Emp[]>([]);
const formError = ref("");
const stale = ref(false);

function openEdit(r: CatalogRow) {
  editing.value = r;
  form.value = {
    name: r.name, brand: r.brand || "", model: r.model || "", serial_number: r.serialNumber || "", spec: r.spec || "", purchased_at: r.acquiredAt || "",
    gross: r.grossAmount == null ? "" : String(r.grossAmount), net: r.netAmount == null ? "" : String(r.netAmount), life: r.usefulLifeYears === null ? "" : String(r.usefulLifeYears),
    asset_class_code: r.assetClassCode || "", legacy_property_no: r.legacyPropertyNo || "", notes: r.notes || "", location_detail: r.locationDetail || "",
  };
  holderEdit.value = false;
  holder.value = { kind: r.holderKind, storeId: "", departmentId: "", locationId: "", custodianId: "", custodianLabel: "" };
  empQuery.value = "";
  empResults.value = [];
  formError.value = "";
  stale.value = false;
}
async function searchEmployees() {
  const t = empQuery.value.trim();
  if (!t) { empResults.value = []; return; }
  try {
    empResults.value = (await api<{ rows: Emp[] }>("general-affairs/property/employees?q=" + encodeURIComponent(t))).rows;
  } catch (e) {
    formError.value = (e as Error).message;
  }
}
function pickEmployee(e: Emp) {
  holder.value.custodianId = e.id;
  holder.value.custodianLabel = `${e.name || ""}${e.code ? `（${e.code}）` : ""}`;
  empResults.value = [];
}
const locked = computed(() => !!editing.value?.propertyNo);
async function saveEdit() {
  const r = editing.value;
  if (!r || busy.value) return;
  formError.value = "";
  const patch: Record<string, unknown> = {
    name: form.value.name, brand: form.value.brand, model: form.value.model, serial_number: form.value.serial_number, spec: form.value.spec,
    purchased_at: form.value.purchased_at, useful_life_years: form.value.life,
    legacy_property_no: form.value.legacy_property_no, notes: form.value.notes, location_detail: form.value.location_detail,
  };
  if (seeCost.value) { patch.acquisition_amount_gross = form.value.gross; patch.acquisition_amount_net = form.value.net; }
  patch.asset_class_code = form.value.asset_class_code;
  if (holderEdit.value) {
    patch.holder = { kind: holder.value.kind, storeId: holder.value.storeId, departmentId: holder.value.departmentId, locationId: holder.value.locationId, custodianEmployeeId: holder.value.custodianId };
  }
  busy.value = true;
  try {
    await api("general-affairs/property/confirm/items/" + r.id, { method: "PATCH", body: JSON.stringify({ patch, expectedUpdatedAt: r.updatedAt }) });
    editing.value = null;
    notice.value = `已儲存「${form.value.name}」。`;
    await load();
  } catch (e) {
    formError.value = (e as Error).message;
    stale.value = e instanceof ApiError && (e.data as { code?: string } | undefined)?.code === "STALE";
  } finally {
    busy.value = false;
  }
}
async function reloadEditing() {
  const id = editing.value?.id;
  await load();
  const fresh = rows.value.find((r) => r.id === id);
  if (fresh) openEdit(fresh); else editing.value = null;
}

// ---- 改判斷
const judging = ref<CatalogRow | null>(null);
const judge = ref({ type: "CONTROL", reason: "", regenerate: false, assetClass: "" });
const judgeError = ref("");
function openJudge(r: CatalogRow) {
  judging.value = r;
  judge.value = { type: r.propertyType === "LEDGER" ? "CONTROL" : "LEDGER", reason: "", regenerate: false, assetClass: r.assetClassCode || "" };
  judgeError.value = "";
}
const needClass = computed(() => !!judging.value && !judging.value.assetClassCode && judge.value.type !== "NONE");
async function saveJudge() {
  const r = judging.value;
  if (!r || busy.value) return;
  judgeError.value = "";
  if (!judge.value.reason.trim()) { judgeError.value = "請填寫改判斷的原因。"; return; }
  if (judge.value.type === r.propertyType && !((judge.value.regenerate || judge.value.type === "NONE") && r.propertyNo)) { judgeError.value = "判斷結果沒有變。"; return; }
  if (needClass.value && !judge.value.assetClass) { judgeError.value = "改成列帳或列管需要資產分類碼，請先選一個。"; return; }
  busy.value = true;
  try {
    let updatedAt = r.updatedAt;
    if (needClass.value) {
      const res = await api<{ data: { updated_at: string } }>("general-affairs/property/confirm/items/" + r.id, { method: "PATCH", body: JSON.stringify({ patch: { asset_class_code: judge.value.assetClass }, expectedUpdatedAt: updatedAt }) });
      updatedAt = res.data.updated_at;
    }
    await api("general-affairs/property/confirm/judgement", { method: "POST", body: JSON.stringify({ id: r.id, newType: judge.value.type, reason: judge.value.reason, regenerate: judge.value.regenerate, expectedUpdatedAt: updatedAt }) });
    judging.value = null;
    notice.value = `已把「${r.name}」改成${propertyTypeText(judge.value.type)}。`;
    await load();
  } catch (e) {
    judgeError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const typeChoices = [["LEDGER", "列帳"], ["CONTROL", "列管"], ["NONE", "不編財產編號"]];
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 商品與財產</p>
      <h1>建檔確認</h1>
      <p class="muted">檢查期初建檔後的草稿設備：可修改欄位、改列帳或列管判斷（要填原因），沒問題就勾選後確認。確認後財產欄位鎖定，之後只能走異動流程修改。</p>
    </div>
    <div class="actions">
      <button type="button" @click="openGaPage('ga-property-opening')">去期初建檔</button>
      <button type="button" class="primary" :disabled="!selected.size || busy" data-testid="confirm-open" @click="confirming = true">確認選取的 {{ selected.size }} 件</button>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '商品與財產', '建檔確認']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="notice" class="notice success" role="status">{{ notice }}</p>
      <section v-if="result" class="notice" :class="result.skipped.length ? 'warn' : 'success'" role="status" data-testid="confirm-result">
        <strong>已確認 {{ result.confirmed }} 件。</strong>
        <template v-if="result.skipped.length">
          <p>有 {{ result.skipped.length }} 件沒有確認：</p>
          <ul><li v-for="s in result.skipped" :key="s.id">{{ nameOf(s.id) }}：{{ s.reason }}</li></ul>
        </template>
        <button type="button" @click="result = null">知道了</button>
      </section>

      <div class="summary" data-testid="confirm-summary">
        <div><span class="muted">待確認（草稿）</span><strong>{{ data?.draftTotal ?? 0 }}</strong></div>
        <div :class="{ bad: (data?.missingNoTotal ?? 0) > 0 }"><span class="muted">需要編號卻沒有編號</span><strong data-testid="missing-no">{{ data?.missingNoTotal ?? 0 }}</strong></div>
        <div><span class="muted">目前篩選結果</span><strong>{{ data?.total ?? 0 }}</strong></div>
      </div>
      <p v-if="batchId" class="notice" role="status" data-testid="batch-note">目前只顯示剛匯入的這一批。<button type="button" @click="batchId = ''">改看全部草稿</button></p>

      <div class="filter-bar">
        <label class="grow">搜尋<input v-model="q" type="search" placeholder="財產編號、設備卡號、品號、名稱、型號、序號" /></label>
        <label>財產類別<select v-model="f.type"><option value="">全部</option><option value="LEDGER">列帳</option><option value="CONTROL">列管</option><option value="NONE">不編財產編號</option></select></label>
        <label>資產分類碼<select v-model="f.assetClass"><option value="">全部</option><option v-for="c in ref0?.assetClasses || []" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select></label>
        <label>放在哪裡<select v-model="f.holder"><option value="">全部</option><option v-for="(t, k) in HOLDER_LABELS" :key="k" :value="k">{{ t }}</option></select></label>
        <label>門市<select v-model="f.storeId"><option value="">全部</option><option v-for="s in ref0?.stores || []" :key="s.id" :value="s.id">{{ storeText(s) }}</option></select></label>
        <label>貼標狀態<select v-model="f.onboarding" data-testid="filter-onboarding"><option value="">全部</option><option v-for="s in ONBOARDING_STATUSES" :key="s" :value="s">{{ ONBOARDING_LABEL[s].equipment }}</option></select></label>
        <label class="check"><input v-model="f.needsNo" type="checkbox" /> 只看缺財產編號的</label>
      </div>

      <div class="list-meta"><span>共 {{ data?.total ?? 0 }} 件</span><span v-if="loading" role="status">載入中…</span></div>
      <div class="table-wrap">
        <table class="grid-table" data-testid="confirm-table">
          <caption class="sr-only">待確認的草稿設備</caption>
          <thead><tr>
            <th><input type="checkbox" :checked="allOnPage" aria-label="全選本頁" @change="toggleAll" /></th>
            <th>設備卡號</th><th>財產編號</th><th>品號</th><th>名稱</th><th>規格型號</th><th>取得日期</th><th v-if="seeCost" class="num">含稅</th><th>判斷</th><th>分類碼</th><th>放在哪裡</th><th>貼標狀態</th><th>廠牌序號</th><th>舊編號</th><th>操作</th>
          </tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" :class="{ warn: needsNo(r) }" data-testid="confirm-row">
              <td><input type="checkbox" :checked="selected.has(r.id)" :aria-label="`選取 ${r.name}`" @change="toggle(r.id)" /></td>
              <td class="mono">{{ r.assetCode || "—" }}</td>
              <td class="mono"><strong>{{ r.propertyNo || "—" }}</strong><span v-if="needsNo(r)" class="flag">缺編號</span></td>
              <td class="mono">{{ r.partCode || "—" }}</td>
              <td>{{ r.name }}</td>
              <td>{{ specModelText(r.model, r.spec) || "—" }}</td>
              <td>{{ r.acquiredAt || "—" }}</td>
              <td v-if="seeCost" class="num">{{ money(r.grossAmount) }}</td>
              <td>{{ propertyTypeText(r.propertyType) }}</td>
              <td>{{ r.assetClassCode || "—" }}</td>
              <td>{{ r.useUnit }}<template v-if="r.custodian">／{{ r.custodian }}</template><template v-if="r.location"><br /><span class="muted">{{ r.location }}</span></template></td>
              <td data-testid="onboarding-cell">{{ onboardingStatusText(r.onboardingStatus) }}</td>
              <td>{{ brandSerialText(r.brand, r.serialNumber) || "—" }}</td>
              <td class="mono">{{ r.legacyPropertyNo || "—" }}</td>
              <td class="ops"><button type="button" :aria-label="`編輯 ${r.name}`" @click="openEdit(r)">編輯</button><button type="button" :aria-label="`改判斷 ${r.name}`" @click="openJudge(r)">改判斷</button></td>
            </tr>
            <tr v-if="!rows.length && !loading"><td :colspan="seeCost ? 15 : 14" class="empty">{{ error ? "資料載入失敗" : "目前沒有待確認的草稿設備" }}</td></tr>
          </tbody>
        </table>
      </div>
      <footer v-if="data && data.totalPages > 1" class="pager">
        <span>第 {{ data.page }} / {{ data.totalPages }} 頁</span>
        <button type="button" :disabled="page <= 1 || loading" @click="page--">上一頁</button>
        <button type="button" :disabled="page >= data.totalPages || loading" @click="page++">下一頁</button>
      </footer>
    </template>

    <Modal v-if="confirming" title="確認建檔" :busy="busy" @cancel="confirming = false">
      <p>要確認選取的 <strong>{{ selected.size }}</strong> 件設備嗎？</p>
      <p class="notice warn" role="note">確認後財產欄位（判斷、財產編號、資產分類碼、金額、耐用年數、舊編號）就鎖定，不能直接修改，只能走異動流程。</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="confirming = false">取消</button>
        <button type="button" class="primary" :disabled="busy" data-testid="confirm-ok" @click="doConfirm">{{ busy ? "處理中…" : "確認" }}</button>
      </div>
    </Modal>

    <Modal v-if="editing" :title="`編輯：${editing.name}`" wide :busy="busy" @cancel="editing = null">
      <form class="form" @submit.prevent="saveEdit">
        <p v-if="locked" class="notice" role="note">這件設備已有財產編號 {{ editing.propertyNo }}。改資產分類碼時，原財產編號會作廢（留紀錄），並依新分類碼重新產生新編號。</p>
        <div class="grid">
          <label>名稱<input v-model="form.name" maxlength="200" required /></label>
          <label>規格<input v-model="form.spec" maxlength="200" /></label>
          <label>廠牌<input v-model="form.brand" maxlength="100" /></label>
          <label>型號<input v-model="form.model" maxlength="100" /></label>
          <label>序號<input v-model="form.serial_number" maxlength="100" /></label>
          <label>取得日期<input v-model="form.purchased_at" type="date" /></label>
          <label v-if="seeCost">含稅金額（單件）<input v-model="form.gross" inputmode="decimal" /></label>
          <label v-if="seeCost">未稅金額（單件）<input v-model="form.net" inputmode="decimal" /></label>
          <label>耐用年數<input v-model="form.life" inputmode="decimal" /></label>
          <label>資產分類碼<select v-model="form.asset_class_code"><option value="">（未指定）</option><option v-for="c in ref0?.assetClasses || []" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select></label>
          <label>舊財產編號<input v-model="form.legacy_property_no" maxlength="60" /></label>
          <label>位置說明<input v-model="form.location_detail" maxlength="200" placeholder="例如 3 樓財務部靠窗座位" /></label>
          <label class="wide">備註<input v-model="form.notes" maxlength="1000" /></label>
        </div>
        <p class="muted">目前放在：{{ editing.useUnit }}<template v-if="editing.custodian">／{{ editing.custodian }}</template><template v-if="editing.location">（{{ editing.location }}）</template>。修改金額不會自動重新判斷列帳或列管，要改請按「改判斷」。</p>
        <label class="check"><input v-model="holderEdit" type="checkbox" /> 修改設備放在哪裡</label>
        <fieldset v-if="holderEdit" class="holder">
          <legend>放在哪裡</legend>
          <label v-for="(t, k) in HOLDER_LABELS" :key="k" class="radio"><input v-model="holder.kind" type="radio" :value="k" /> {{ t }}</label>
          <label v-if="holder.kind === 'STORE'">門市<select v-model="holder.storeId"><option value="">請選擇</option><option v-for="s in ref0?.stores || []" :key="s.id" :value="s.id">{{ storeText(s) }}</option></select></label>
          <template v-if="holder.kind === 'DEPARTMENT'">
            <label>使用單位<select v-model="holder.departmentId"><option value="">請選擇</option><option v-for="d in ref0?.departments || []" :key="d.id" :value="d.id">{{ d.name }}</option></select></label>
            <div class="emp">
              <label>保管人（員工編號或姓名）<input v-model="empQuery" @keydown.enter.prevent="searchEmployees" /></label>
              <button type="button" @click="searchEmployees">搜尋</button>
              <span v-if="holder.custodianLabel" class="muted">已選：{{ holder.custodianLabel }}</span>
              <ul v-if="empResults.length" class="emp-list"><li v-for="e in empResults" :key="e.id"><button type="button" @click="pickEmployee(e)">{{ e.name }}（{{ e.code || "無編號" }}）{{ e.position || "" }}</button></li></ul>
            </div>
          </template>
          <label v-if="holder.kind === 'WAREHOUSE'">庫存位置<select v-model="holder.locationId"><option value="">請選擇</option><option v-for="l in ref0?.locations || []" :key="l.id" :value="l.id">{{ l.code ? `${l.code} ` : "" }}{{ l.name }}</option></select></label>
        </fieldset>
        <p v-if="formError" class="notice error" role="alert">{{ formError }}</p>
        <p v-if="stale"><button type="button" @click="reloadEditing">重新載入這一件</button></p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="editing = null">取消</button>
          <button type="submit" class="primary" :disabled="busy">{{ busy ? "儲存中…" : "儲存" }}</button>
        </div>
      </form>
    </Modal>

    <Modal v-if="judging" :title="`改判斷：${judging.name}`" :busy="busy" @cancel="judging = null">
      <form class="form" @submit.prevent="saveJudge">
        <p>目前：<strong>{{ propertyTypeText(judging.propertyType) }}</strong><template v-if="judging.propertyNo">，財產編號 <span class="mono">{{ judging.propertyNo }}</span></template><template v-if="seeCost">；含稅金額 {{ money(judging.grossAmount) }}</template>。</p>
        <label>改成<select v-model="judge.type" data-testid="judge-type"><option v-for="c in typeChoices" :key="c[0]" :value="c[0]">{{ c[1] }}</option></select></label>
        <label v-if="needClass">資產分類碼（改成列帳或列管需要）<select v-model="judge.assetClass" data-testid="judge-class"><option value="">請選擇</option><option v-for="c in ref0?.assetClasses || []" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select></label>
        <label>原因（必填）<textarea v-model="judge.reason" rows="3" maxlength="200" required data-testid="judge-reason" /></label>
        <label v-if="judging.propertyNo && judge.type !== 'NONE'" class="check"><input v-model="judge.regenerate" type="checkbox" /> 依新類別重新產生財產編號（原編號 {{ judging.propertyNo }} 作廢並留紀錄）</label>
        <p v-else-if="judging.propertyNo" class="notice" data-testid="judge-void-note">改成「不編財產編號」時，現有財產編號 <span class="mono">{{ judging.propertyNo }}</span> 會一併作廢並留紀錄。</p>
        <p v-if="judgeError" class="notice error" role="alert">{{ judgeError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="judging = null">取消</button>
          <button type="submit" class="primary" :disabled="busy" data-testid="judge-ok">{{ busy ? "儲存中…" : "確定改判斷" }}</button>
        </div>
      </form>
    </Modal>
  </GaShell>
</template>

<style scoped>
.page-heading { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
.actions { display: flex; gap: 10px; flex-wrap: wrap; }
.actions button { min-height: 44px; }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; margin-bottom: 10px; }
.summary div { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 8px 12px; display: grid; gap: 2px; }
.summary strong { font-size: 20px; }
.summary .bad { border-color: var(--danger); }
.check { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; }
.mono { font-variant-numeric: tabular-nums; white-space: nowrap; }
.num { text-align: right; white-space: nowrap; }
.empty { text-align: center; color: var(--muted); padding: 24px; }
tr.warn { background: #fefce8; }
:root[data-theme="dark"] tr.warn { background: #422006; }
.flag { margin-left: 6px; font-size: 12px; color: var(--danger); }
.ops { white-space: nowrap; display: flex; gap: 6px; }
.pager { display: flex; gap: 10px; align-items: center; justify-content: flex-end; margin-top: 10px; }
.form { display: grid; gap: 12px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 14px; }
.grid label, .form > label { display: grid; gap: 4px; }
.grid .wide { grid-column: 1 / -1; }
.holder { border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; display: grid; gap: 8px; }
.radio { display: inline-flex; gap: 6px; align-items: center; margin-right: 12px; }
.emp { display: grid; gap: 6px; }
.emp-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
</style>
