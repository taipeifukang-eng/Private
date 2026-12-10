<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { api, ApiError } from "../../api";
import Modal from "../Modal.vue";
import TaxRegistryHint from "./TaxRegistryHint.vue";
import BuyerStoreMapDialog from "./BuyerStoreMapDialog.vue";
import { errorText, money, newKey, timeText, type ExpenseCategory } from "../../lib/ga-payments";
import { reloadDims } from "../../lib/ga-dims";
import { useTaxRegistryCheck } from "../../lib/ga-tax-registry";
import { buyerTaxBlocked, buyerTaxChecksumMessage, validateBuyerCompanyPayload, type BuyerCompany } from "../../../../lib/workspace/general-affairs/buyer-company-rules";
import type { RegistryLookup } from "../../../../lib/workspace/general-affairs/tax-registry-rules";

// 請款設定：尾差金額（0 至 100 的整數，預設 5 元）、買受人抬頭與統編（三聯式發票統編核對與請款單列印抬頭用）。檢視者唯讀，管理者可儲存；每次調整留紀錄。
// ga-improve-b1 G11：買受人可以有多家公司（名稱＋統編）。上面兩欄是「預設公司」的抬頭與統編（沒有預設公司就建立一家並設為預設）；下面的清單可新增其他公司、改名、設預設、停用。
// 每張採購單與請款單可選抬頭；請款單送出時凍結抬頭快照，公司之後改名不影響已送出的單據；三聯式發票統編可以是任一啟用公司的統編。
// 第一期 C 組：「費用類別」分頁——總務可增修停用請款明細的費用類別；系統預設 9 項可改名、停用、不可刪；已被請款明細使用的類別只能停用。需請款管理權限，檢視者唯讀。
const emit = defineEmits<{ close: [] }>();
const section = ref<"settings" | "categories">("settings");
const cats = ref<ExpenseCategory[]>([]);
const catsEdit = ref(false);
const catsBusy = ref(false);
const catsError = ref("");
const catsNotice = ref("");
const newCat = ref("");
const editCatId = ref("");
const editCatName = ref("");
const showOffCats = ref(true);
const shownCats = computed(() => cats.value.filter((c) => c.is_active || showOffCats.value));
async function loadCats() {
  try {
    const res = await api<{ data: ExpenseCategory[]; permissions: { canEdit?: boolean } }>("general-affairs/payment-requests/expense-categories");
    cats.value = res.data;
    catsEdit.value = !!res.permissions?.canEdit;
  } catch (e) {
    catsError.value = errorText(e);
  }
}
async function catCall(path: string, body: Record<string, unknown>, ok: string) {
  if (catsBusy.value) return false;
  catsBusy.value = true; catsError.value = ""; catsNotice.value = "";
  try {
    const res = await api<{ data: ExpenseCategory[] }>(`general-affairs/payment-requests/expense-categories${path}`, { method: "POST", body: JSON.stringify(body) });
    cats.value = res.data;
    catsNotice.value = ok;
    void reloadDims();
    return true;
  } catch (e) {
    catsError.value = errorText(e);
    return false;
  } finally {
    catsBusy.value = false;
  }
}
async function addCat() {
  const name = newCat.value.trim();
  if (!name) { catsError.value = "請填寫類別名稱。"; return; }
  if (await catCall("", { name }, "已新增費用類別。")) newCat.value = "";
}
function startEditCat(c: ExpenseCategory) { editCatId.value = c.id; editCatName.value = c.name; catsError.value = ""; }
async function saveCat(c: ExpenseCategory) {
  const name = editCatName.value.trim();
  if (!name) { catsError.value = "請填寫類別名稱。"; return; }
  if (await catCall("", { id: c.id, name }, "已更新類別名稱（代碼不變，歷史單據的類別不受影響）。")) editCatId.value = "";
}
const toggleCat = (c: ExpenseCategory) => catCall(`/${c.id}/active`, { is_active: !c.is_active }, c.is_active ? `已停用「${c.name}」（已用過的單據仍顯示）。` : `已啟用「${c.name}」。`);
const deleteCat = (c: ExpenseCategory) => catCall(`/${c.id}/delete`, {}, `已刪除「${c.name}」。`);
type Settings = {
  tolerance_amount: number; buyer_title: string | null; buyer_tax_id: string | null; updated_at: string | null; can_edit: boolean;
  history: Array<{ setting_key: string; old_value: number | null; new_value: number | null; note: string | null; actor_name: string | null; created_at: string }>;
};
const data = ref<Settings | null>(null);
const f = reactive({ tolerance_amount: "5", buyer_title: "", buyer_tax_id: "" });
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const notice = ref("");
const companies = ref<BuyerCompany[]>([]);
const companiesUpdatedAt = ref<string | null>(null);
// 審查：已停用的公司會一直堆積，預設收起來，需要時再勾選顯示
const showInactive = ref(false);
const inactiveCount = computed(() => companies.value.filter((c) => !c.is_active).length);
const shownCompanies = computed(() => companies.value.filter((c) => c.is_active || showInactive.value || editId.value === c.id));
const canEditCompanies = ref(false);
const cBusy = ref(false);
const cError = ref("");
const newName = ref("");
const newTax = ref("");
const editId = ref("");
const editName = ref("");
const editTax = ref("");
// 統編官方查核：輸入滿 8 碼自動查；官方有登記且名稱欄空白時帶入官方名稱（不覆蓋已填的）；名稱不同只提示，由使用者按「改用官方名稱」。
const hasOfficial = (l: RegistryLookup) => (l.status === "FOUND" || l.status === "DISSOLVED") && !!l.name;
// changed＝統編和原本存的不同：開啟既有資料（統編沒改）只顯示提示，不自動帶入。
const newReg = useTaxRegistryCheck(computed(() => newTax.value), { enabled: () => canEditCompanies.value, onResult: (l, changed) => { if (changed && hasOfficial(l) && !newName.value.trim()) newName.value = l.name as string; } });
const editReg = useTaxRegistryCheck(computed(() => editTax.value), { enabled: () => canEditCompanies.value && !!editId.value, baseline: () => companies.value.find((c) => c.id === editId.value)?.tax_id, onResult: (l, changed) => { if (changed && hasOfficial(l) && !editName.value.trim()) editName.value = l.name as string; } });
const defReg = useTaxRegistryCheck(computed(() => f.buyer_tax_id), { enabled: () => !!data.value?.can_edit, baseline: () => data.value?.buyer_tax_id, onResult: (l, changed) => { if (changed && hasOfficial(l) && !f.buyer_title.trim()) f.buyer_title = l.name as string; } });
// 適用門市（門市預設買受人）：每家公司對應幾間門市、加盟店尚未設定的提醒；按鈕開啟 BuyerStoreMapDialog。
const storeCounts = ref<Record<string, number>>({});
const storeCountsOk = ref(false);
const unmappedFranchise = ref(0);
const storeCompany = ref<BuyerCompany | null>(null);
async function loadStoreCounts() {
  try {
    const r = await api<{ data: Array<{ buyer_company_id: string | null }>; unmapped_franchise_count: number }>("general-affairs/buyer-companies/stores");
    const m: Record<string, number> = {};
    for (const s of r.data) if (s.buyer_company_id) m[s.buyer_company_id] = (m[s.buyer_company_id] || 0) + 1;
    storeCounts.value = m;
    unmappedFranchise.value = r.unmapped_franchise_count || 0;
    storeCountsOk.value = true;
  } catch { storeCountsOk.value = false; /* 只是提示用；取不到（沒權限、網路錯誤）就只顯示「適用門市」，不顯示 0 間以免誤以為沒設定 */ }
}
async function loadCompanies() {
  try {
    const res = await api<{ data: BuyerCompany[]; updated_at: string | null; permissions: { canEdit: boolean } }>("general-affairs/buyer-companies");
    companies.value = res.data;
    companiesUpdatedAt.value = res.updated_at;
    canEditCompanies.value = !!res.permissions?.canEdit;
  } catch (e) {
    cError.value = errorText(e);
  }
}
async function companyCall(path: string, body?: Record<string, unknown>) {
  if (cBusy.value) return false;
  cError.value = "";
  cBusy.value = true;
  try {
    await api(`general-affairs/buyer-companies${path}`, { method: "POST", body: JSON.stringify(body ?? {}) });
    await Promise.all([loadCompanies(), load()]);
    return true;
  } catch (e) {
    cError.value = errorText(e);
    return false;
  } finally {
    cBusy.value = false;
  }
}
async function addCompany() {
  try { validateBuyerCompanyPayload({ name: newName.value, tax_id: newTax.value }); } catch (e) { cError.value = (e as Error).message; return; }
  if (buyerTaxBlocked(newTax.value)) { cError.value = buyerTaxChecksumMessage(newTax.value); return; }
  if (await companyCall("", { name: newName.value.trim(), tax_id: newTax.value.trim(), idempotency_key: newKey() })) { newName.value = ""; newTax.value = ""; notice.value = "已新增買受人公司。"; }
}
function startEdit(c: BuyerCompany) { editId.value = c.id; editName.value = c.name; editTax.value = c.tax_id; cError.value = ""; }
async function saveEdit(c: BuyerCompany) {
  try { validateBuyerCompanyPayload({ id: c.id, name: editName.value, tax_id: editTax.value }); } catch (e) { cError.value = (e as Error).message; return; }
  if (buyerTaxBlocked(editTax.value, c.tax_id)) { cError.value = buyerTaxChecksumMessage(editTax.value); return; }
  if (await companyCall("", { id: c.id, name: editName.value.trim(), tax_id: editTax.value.trim(), expected_updated_at: c.updated_at, idempotency_key: newKey() })) { editId.value = ""; notice.value = "已更新買受人公司。"; }
}
async function setDefault(c: BuyerCompany) { if (await companyCall(`/${c.id}/default`)) notice.value = `已將「${c.name}」設為預設公司。`; }
async function deactivate(c: BuyerCompany) { if (await companyCall(`/${c.id}/deactivate`)) notice.value = `已停用「${c.name}」；已選用它的單據仍顯示。`; }
function fill(s: Settings) {
  data.value = s;
  f.tolerance_amount = String(s.tolerance_amount);
  f.buyer_title = s.buyer_title ?? "";
  f.buyer_tax_id = s.buyer_tax_id ?? "";
}
async function load() {
  loading.value = true;
  try {
    fill((await api<{ data: Settings }>("general-affairs/payment-settings")).data);
  } catch (e) {
    error.value = errorText(e);
  } finally {
    loading.value = false;
  }
}
onMounted(() => { void load(); void loadCompanies(); void loadStoreCounts(); void loadCats(); });
async function save() {
  if (busy.value || !data.value) return;
  error.value = "";
  notice.value = "";
  if (f.buyer_tax_id.trim() && buyerTaxBlocked(f.buyer_tax_id, data.value.buyer_tax_id)) { error.value = buyerTaxChecksumMessage(f.buyer_tax_id); return; }
  busy.value = true;
  try {
    await api("general-affairs/payment-settings", {
      method: "PUT",
      body: JSON.stringify({ tolerance_amount: f.tolerance_amount, buyer_title: f.buyer_title.trim() || null, buyer_tax_id: f.buyer_tax_id.trim() || null, expected_updated_at: data.value.updated_at }),
    });
    await Promise.all([load(), loadCompanies()]);
    notice.value = "設定已儲存。";
  } catch (e) {
    error.value = errorText(e);
    if (e instanceof ApiError && e.data?.code === "STALE") await load();
  } finally {
    busy.value = false;
  }
}
const KEY: Record<string, string> = { pay_tolerance_amount: "尾差金額", pay_buyer_title: "買受人抬頭", pay_buyer_tax_id: "買受人統編" };
</script>

<template>
  <Modal title="請款設定" :busy="busy" @cancel="emit('close')">
    <div class="ps-tabs" role="tablist">
      <button type="button" role="tab" :aria-selected="section === 'settings'" :class="{ on: section === 'settings' }" data-testid="ps-tab-settings" @click="section = 'settings'">尾差與買受人</button>
      <button type="button" role="tab" :aria-selected="section === 'categories'" :class="{ on: section === 'categories' }" data-testid="ps-tab-categories" @click="section = 'categories'">費用類別</button>
    </div>
    <section v-show="section === 'categories'" class="ps" data-testid="ps-categories">
      <p class="muted">請款明細每一列都要選一個費用類別（水電帳單依費用類型自動帶入，採購預設「設備採購」）。系統預設的類別可以改名、停用，不能刪除；新增的類別可以停用；已被請款明細使用的類別只能停用。類別以代碼為穩定鍵，改名只改顯示。</p>
      <p v-if="!catsEdit" class="notice" role="status" data-testid="ps-cats-readonly">你只有查看權限，不能調整費用類別。</p>
      <label class="ps-inactive-toggle"><input v-model="showOffCats" type="checkbox" data-testid="ps-cats-show-off" /> 顯示已停用的類別</label>
      <ul class="ps-clist" data-testid="ps-cats">
        <li v-for="c in shownCats" :key="c.id" :class="{ off: !c.is_active }" data-testid="ps-cat">
          <template v-if="editCatId === c.id">
            <label>類別名稱<input v-model="editCatName" maxlength="30" data-testid="ps-cat-edit-name" /></label>
            <div class="ps-row"><button type="button" :disabled="catsBusy" data-testid="ps-cat-edit-save" @click="saveCat(c)">儲存</button><button type="button" :disabled="catsBusy" @click="editCatId = ''">取消</button></div>
          </template>
          <template v-else>
            <span class="ps-cname"><strong data-testid="ps-cat-name">{{ c.name }}</strong>　<small class="muted">{{ c.code }}</small><span v-if="c.is_system" class="tag" data-testid="ps-cat-system">系統預設</span><span v-if="!c.is_active" class="tag off" data-testid="ps-cat-off">已停用</span><small class="muted">　已用於 {{ c.in_use }} 列明細</small></span>
            <span v-if="catsEdit" class="ps-row">
              <button type="button" :disabled="catsBusy" :data-testid="'ps-cat-edit-' + c.code" @click="startEditCat(c)">改名</button>
              <button type="button" :disabled="catsBusy" :data-testid="'ps-cat-toggle-' + c.code" @click="toggleCat(c)">{{ c.is_active ? "停用" : "啟用" }}</button>
              <button v-if="!c.is_system && !c.in_use" type="button" :disabled="catsBusy" :data-testid="'ps-cat-delete-' + c.code" @click="deleteCat(c)">刪除</button>
            </span>
          </template>
        </li>
      </ul>
      <div v-if="catsEdit" class="ps-add">
        <label>新增費用類別（30 字內）<input v-model="newCat" maxlength="30" data-testid="ps-cat-new-name" @keydown.enter.prevent="addCat" /></label>
        <button type="button" :disabled="catsBusy" data-testid="ps-cat-add" @click="addCat">新增類別</button>
      </div>
      <p v-if="catsNotice" class="notice success" role="status" data-testid="ps-cats-notice">{{ catsNotice }}</p>
      <p v-if="catsError" class="field-error" role="alert" data-testid="ps-cats-error">{{ catsError }}</p>
      <div class="dialog-actions"><button type="button" data-testid="ps-cats-close" @click="emit('close')">關閉</button></div>
    </section>
    <form v-show="section === 'settings'" class="ps" data-testid="pay-settings-form" @submit.prevent="save">
      <p v-if="loading" role="status">載入中…</p>
      <template v-if="data">
        <p class="muted">請款與發票金額相差在尾差內（含）視為尾差，免填原因；超過要填原因但仍可送出。累計請款超過累計進貨含稅額加尾差會直接擋下。目前尾差 {{ money(data.tolerance_amount) }}。</p>
        <p v-if="!data.can_edit" class="notice" role="status" data-testid="ps-readonly">你只有查看權限，不能調整設定。</p>
        <label>尾差金額（元，0 到 100 的整數）<input v-model="f.tolerance_amount" inputmode="numeric" :disabled="!data.can_edit" data-testid="ps-tol" /></label>
        <p class="muted" data-testid="ps-tol-hint">調低尾差後，尚未送簽的草稿（含退回補件）在送簽或補完送回時會用新的尾差重新檢查；已送簽、已送財會、已付款的請款單不受影響。</p>
        <label>預設買受人抬頭<input v-model="f.buyer_title" maxlength="100" :disabled="!data.can_edit" data-testid="ps-title" /></label>
        <label>預設買受人統一編號（8 碼數字）<input v-model="f.buyer_tax_id" inputmode="numeric" maxlength="8" :disabled="!data.can_edit" data-testid="ps-tax" /></label>
        <TaxRegistryHint v-if="data.can_edit" :state="defReg.state" :name="f.buyer_title" name-label="預設買受人抬頭" testid="ps-tax-reg" @use-name="f.buyer_title = $event" />
        <section class="ps-companies" data-testid="ps-companies">
          <h4>買受人公司清單</h4>
          <p class="muted">可以有多家公司（名稱＋統編）。採購單與請款單各自選抬頭，不選就用預設公司；請款單列印印出所選抬頭。上面兩欄是預設公司的抬頭與統編。</p>
          <p v-if="unmappedFranchise" class="notice" role="status" data-testid="ps-unmapped-note">加盟店 {{ unmappedFranchise }} 間尚未設定買受人（登錄帳單會用公司預設）；請在加盟店的買受人公司按「適用門市」勾選。</p>
          <label v-if="inactiveCount" class="ps-inactive-toggle"><input v-model="showInactive" type="checkbox" data-testid="ps-show-inactive" /> 顯示已停用的公司（{{ inactiveCount }} 家）</label>
          <ul class="ps-clist">
            <li v-for="c in shownCompanies" :key="c.id" :class="{ off: !c.is_active }" data-testid="ps-company">
              <template v-if="editId === c.id">
                <label>公司名稱<input v-model="editName" maxlength="100" data-testid="ps-company-edit-name" /></label>
                <label>統一編號<input v-model="editTax" inputmode="numeric" maxlength="8" data-testid="ps-company-edit-tax" /></label>
                <TaxRegistryHint :state="editReg.state" :name="editName" name-label="公司名稱" testid="ps-company-edit-reg" @use-name="editName = $event" />
                <div class="ps-row"><button type="button" :disabled="cBusy" data-testid="ps-company-edit-save" @click="saveEdit(c)">儲存</button><button type="button" :disabled="cBusy" @click="editId = ''">取消</button></div>
              </template>
              <template v-else>
                <span class="ps-cname"><strong data-testid="ps-company-name">{{ c.name }}</strong>　{{ c.tax_id }}<span v-if="c.is_default" class="tag" data-testid="ps-company-default">預設</span><span v-if="!c.is_active" class="tag off" data-testid="ps-company-off">已停用</span><small v-if="c.usage_count" class="muted">　已有 {{ c.usage_count }} 張單據使用</small></span>
                <span v-if="c.is_active" class="ps-row"><button type="button" :disabled="cBusy" data-testid="ps-company-stores" :data-tax="c.tax_id" @click="storeCompany = c">適用門市<template v-if="storeCountsOk">（{{ storeCounts[c.id] || 0 }} 間）</template></button></span>
                <span v-if="canEditCompanies && c.is_active" class="ps-row">
                  <button type="button" :disabled="cBusy" :data-testid="'ps-company-edit-' + c.tax_id" @click="startEdit(c)">編輯</button>
                  <button v-if="!c.is_default" type="button" :disabled="cBusy" :data-testid="'ps-company-default-' + c.tax_id" @click="setDefault(c)">設為預設</button>
                  <button v-if="!c.is_default" type="button" :disabled="cBusy" :data-testid="'ps-company-deactivate-' + c.tax_id" @click="deactivate(c)">停用</button>
                </span>
              </template>
            </li>
            <li v-if="!companies.length" class="muted" data-testid="ps-company-empty">還沒有買受人公司。在上面填預設抬頭與統編後儲存，或在下面新增。</li>
          </ul>
          <div v-if="canEditCompanies" class="ps-add">
            <label>新增公司名稱<input v-model="newName" maxlength="100" data-testid="ps-company-new-name" /></label>
            <label>統一編號（8 碼數字）<input v-model="newTax" inputmode="numeric" maxlength="8" data-testid="ps-company-new-tax" /></label>
            <TaxRegistryHint class="ps-add-hint" :state="newReg.state" :name="newName" name-label="公司名稱" testid="ps-company-new-reg" @use-name="newName = $event" />
            <button type="button" :disabled="cBusy" data-testid="ps-company-add" @click="addCompany">新增公司</button>
          </div>
          <p v-if="cError" class="field-error" role="alert" data-testid="ps-company-error">{{ cError }}</p>
        </section>
        <p v-if="notice" class="notice success" role="status" data-testid="ps-notice">{{ notice }}</p>
        <p v-if="error" class="field-error" role="alert" data-testid="ps-error">{{ error }}</p>
        <h4>最近調整紀錄</h4>
        <ul class="ps-hist" data-testid="ps-history">
          <li v-for="(h, i) in data.history" :key="i">{{ KEY[h.setting_key] || h.setting_key }}<template v-if="h.new_value !== null">：{{ h.old_value ?? "（預設）" }} → {{ h.new_value }}</template>　{{ h.actor_name || "" }} {{ timeText(h.created_at) }}</li>
          <li v-if="!data.history.length" class="muted">還沒有調整紀錄</li>
        </ul>
      </template>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" data-testid="ps-close" @click="emit('close')">關閉</button>
        <button v-if="data?.can_edit" type="submit" class="primary" :disabled="busy" data-testid="ps-save">{{ busy ? "儲存中…" : "儲存設定" }}</button>
      </div>
    </form>
    <BuyerStoreMapDialog v-if="storeCompany" :company="storeCompany" @close="storeCompany = null; void loadStoreCounts()" @changed="loadStoreCounts" />
  </Modal>
</template>

<style scoped>
.ps { display: grid; gap: 10px; min-width: 0; }
.ps-tabs { display: flex; gap: 6px; margin-bottom: 10px; }
.ps-tabs button { border: 1px solid var(--line); background: var(--surface); border-radius: 8px; padding: 6px 14px; min-height: 36px; }
.ps-tabs button.on { background: var(--primary); color: #fff; border-color: var(--primary); }
.ps label { display: grid; gap: 4px; }
.ps-hist { margin: 0; padding-left: 18px; font-size: 13px; }
.ps-companies { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; display: grid; gap: 8px; min-width: 0; }
.ps-companies h4 { margin: 0; }
.ps-companies p { margin: 0; overflow-wrap: anywhere; }
.ps-clist { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.ps-clist li { border-bottom: 1px solid var(--line); padding-bottom: 8px; display: grid; gap: 6px; min-width: 0; }
.ps-clist li.off { opacity: 0.7; }
.ps-cname { overflow-wrap: anywhere; }
.ps-row { display: flex; flex-wrap: wrap; gap: 6px; }
.ps-add-hint { grid-column: 1 / -1; }
.ps-add { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; align-items: end; }
.tag { margin-left: 8px; border-radius: 6px; padding: 0 8px; font-size: 12px; border: 1px solid var(--line); background: var(--soft); }
.tag.off { color: var(--muted); }
@media (max-width: 700px) { .dialog-actions button, .ps-row button, .ps-add button { min-height: 44px; } }
</style>
