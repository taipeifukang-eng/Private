<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api, ApiError } from "../../api";
import Modal from "../Modal.vue";
import { useDebounced } from "../../lib/ga";
import { fmtTime } from "../../lib/ga-inventory-stock";
import { vendorDisplayName } from "../../lib/ga-vendors";
import {
  COST_EVENT_LABELS, FEE_KIND_LABELS, LIGHT_CLASS, TAX_MODE_LABELS, TAX_MODES, costStateLabel, isOverQuote, money, payLightLabel, splitFeeAmount, workOrderCostErrorMessage,
  type FeeKind, type TaxMode, type WoCost, type WoFee,
} from "../../lib/ga-work-order-costs";
import { OVER_QUOTE_HINT, WARRANTY_FREE_HINT, LEGACY_LOCK_HINT } from "../../../../lib/workspace/general-affairs/work-order-cost-rules";

// 第二批 F 組：工單詳情的「維修費用」區塊（只有「看工單維修金額」權限者才會出現；填寫另需「填寫工單維修金額」）。
// 報價與實際金額兩個分頁、多筆費用明細（廠商、項目、含稅別）、合計；保固內預設 0（要填需勾「保固內仍收費」並寫原因）；實際高於報價要寫一句原因（不擋、不需核准）；
// 領用庫存料件不算維修金額（只顯示在用料清單）；舊工單（上線前已完成）可補金額供統計、不可轉請款。金額一律整數新台幣；寫入由資料庫函式再驗一次。
const props = defineProps<{ workOrderId: string; cost: WoCost; canManage: boolean; woStatus: string; defaultVendorId?: string | null }>();
const emit = defineEmits<{ changed: []; updated: [c: WoCost] }>();

const c = ref<WoCost>(props.cost);
watch(() => props.cost, (v) => { c.value = v; });
const tab = ref<FeeKind>(props.cost.fees.some((f) => f.kind === "ACTUAL") || props.woStatus === "COMPLETED" ? "ACTUAL" : "QUOTE");
const busy = ref(false);
const error = ref("");
const notice = ref("");
const base = () => `general-affairs/work-order-costs/${props.workOrderId}`;

const fees = computed(() => c.value.fees.filter((f) => f.kind === tab.value));
const sum = (k: FeeKind) => c.value.fees.filter((f) => f.kind === k).reduce((s, f) => s + Number(f.amount_total || 0), 0);
const actualCount = computed(() => c.value.fees.filter((f) => f.kind === "ACTUAL").length);
const lightClass = computed(() => LIGHT_CLASS[c.value.pay_light] || "none");
const claimed = (f: WoFee) => !!f.pr_id;
const locked = (f: WoFee) => !!f.pr_status && ["PENDING_SIGN", "SENT_TO_FINANCE", "PAID"].includes(f.pr_status);
const isLegacy = computed(() => c.value.cost_claim_locked);
const warrantyFree = computed(() => c.value.warranty_state === "IN" && !c.value.warranty_charge);

function apply(next: WoCost, msg = "") {
  c.value = next;
  emit("updated", next);
  emit("changed");
  if (msg) notice.value = msg;
}
function fail(e: unknown) {
  const code = e instanceof ApiError ? String(e.data?.code ?? "") : "";
  error.value = workOrderCostErrorMessage(code, (e as Error).message);
}

// ---------------------------------------------------------------- 新增／修改費用
const open = ref(false);
const form = ref({ id: "", kind: "ACTUAL" as FeeKind, vendorId: "", item: "", amount: "", mode: "INCLUDED" as TaxMode, note: "", overReason: "" });
const formError = ref("");
const needOverReason = ref(false);
const q = ref("");
const debounced = useDebounced(q, 300);
type VendorOpt = { id: string; name: string; status: string };
const vendors = ref<VendorOpt[]>([]);
const vendorErr = ref("");
async function loadVendors() {
  vendorErr.value = "";
  try {
    const qs = new URLSearchParams({ page: "1", pageSize: "100" });
    if (debounced.value.trim()) qs.set("q", debounced.value.trim());
    const ids = [form.value.vendorId, props.defaultVendorId].filter(Boolean) as string[];
    if (ids.length) qs.set("includeIds", ids.join(","));
    const res = await api<{ data: VendorOpt[] }>("general-affairs/vendor-options?" + qs);
    vendors.value = res.data.filter((v) => v.status === "active" || v.id === form.value.vendorId);
  } catch (e) {
    vendors.value = [];
    vendorErr.value = (e as Error).message;
  }
}
watch(debounced, () => { if (open.value) void loadVendors(); });
const split = computed(() => splitFeeAmount(Number(form.value.amount), form.value.mode));
const amountOk = computed(() => /^\d+$/.test(form.value.amount.trim()) && Number(form.value.amount) > 0);
const projectedActual = computed(() => {
  const others = c.value.fees.filter((f) => f.kind === "ACTUAL" && f.id !== form.value.id).reduce((s, f) => s + Number(f.amount_total || 0), 0);
  return others + (amountOk.value ? split.value.amount_total : 0);
});
const overShown = computed(() => form.value.kind === "ACTUAL" && (needOverReason.value || isOverQuote(c.value.quote_total, projectedActual.value)) && !c.value.over_quote_reason);

function openAdd(kind: FeeKind) {
  error.value = ""; notice.value = ""; formError.value = ""; needOverReason.value = false;
  const last = [...c.value.fees].reverse()[0];
  form.value = { id: "", kind, vendorId: last?.vendor_id || props.defaultVendorId || "", item: "", amount: "", mode: "INCLUDED", note: "", overReason: "" };
  q.value = "";
  open.value = true;
  void loadVendors();
}
function openEdit(f: WoFee) {
  error.value = ""; notice.value = ""; formError.value = ""; needOverReason.value = false;
  // 編輯：金額以「未稅」帶入，含稅別選「未稅（另加稅）」；稅額為 0 時選免稅
  form.value = { id: f.id, kind: f.kind, vendorId: f.vendor_id, item: f.item_name, amount: String(f.amount_untaxed), mode: Number(f.tax_amount) === 0 ? "EXEMPT" : "EXCLUDED", note: f.note || "", overReason: "" };
  q.value = "";
  open.value = true;
  void loadVendors();
}
async function saveFee() {
  if (busy.value) return;
  formError.value = "";
  if (!form.value.vendorId) { formError.value = "請選擇廠商"; return; }
  if (!form.value.item.trim()) { formError.value = "請填寫項目名稱"; return; }
  if (!amountOk.value) { formError.value = "金額必須是大於 0 的整數（新台幣）"; return; }
  if (form.value.kind === "ACTUAL" && warrantyFree.value) { formError.value = WARRANTY_FREE_HINT; return; }
  if (overShown.value && !form.value.overReason.trim()) { formError.value = OVER_QUOTE_HINT; return; }
  busy.value = true;
  try {
    const body: Record<string, unknown> = { vendor_id: form.value.vendorId, item_name: form.value.item.trim(), amount: Number(form.value.amount), tax_mode: form.value.mode };
    if (form.value.id) body.id = form.value.id; else body.kind = form.value.kind;
    if (form.value.note.trim()) body.note = form.value.note.trim();
    if (form.value.overReason.trim()) body.over_quote_reason = form.value.overReason.trim();
    const res = await api<{ data: WoCost }>(`${base()}/fees`, { method: "POST", body: JSON.stringify(body) });
    open.value = false;
    apply(res.data, form.value.id ? "費用已更新。" : "費用已新增。");
  } catch (e) {
    if (e instanceof ApiError && e.data?.code === "OVER_QUOTE_REASON_REQUIRED") needOverReason.value = true;
    const code = e instanceof ApiError ? String(e.data?.code ?? "") : "";
    formError.value = workOrderCostErrorMessage(code, (e as Error).message);
  } finally {
    busy.value = false;
  }
}
const confirmDel = ref<WoFee | null>(null);
async function removeFee() {
  const f = confirmDel.value;
  if (!f || busy.value) return;
  busy.value = true; error.value = "";
  try {
    const res = await api<{ data: WoCost }>(`${base()}/fees/${f.id}`, { method: "DELETE" });
    confirmDel.value = null;
    apply(res.data, "費用已刪除。");
  } catch (e) { confirmDel.value = null; fail(e); } finally { busy.value = false; }
}

// ---------------------------------------------------------------- 費用設定：無對外費用、保固內仍收費、超報價原因
async function setCost(payload: Record<string, unknown>, msg: string) {
  if (busy.value) return;
  busy.value = true; error.value = ""; notice.value = "";
  try {
    const res = await api<{ data: WoCost }>(`${base()}/cost`, { method: "POST", body: JSON.stringify(payload) });
    apply(res.data, msg);
  } catch (e) { fail(e); } finally { busy.value = false; }
}
const chargeOn = ref(false);
const chargeReason = ref("");
watch(() => c.value.warranty_charge, (v) => { chargeOn.value = v; chargeReason.value = c.value.warranty_charge_reason || ""; }, { immediate: true });
function saveCharge() {
  if (chargeOn.value && !chargeReason.value.trim()) { error.value = "保固內仍收費必須寫原因"; return; }
  void setCost({ warranty_charge: chargeOn.value, ...(chargeOn.value ? { warranty_charge_reason: chargeReason.value.trim() } : {}) }, chargeOn.value ? "已標示保固內仍收費，現在可以填實際金額。" : "已取消「保固內仍收費」。");
}
const overReasonText = ref("");
const needReasonBox = computed(() => c.value.over_quote && !c.value.over_quote_reason);
function saveOverReason() {
  if (!overReasonText.value.trim()) { error.value = OVER_QUOTE_HINT; return; }
  void setCost({ over_quote_reason: overReasonText.value.trim() }, "已寫下超過報價的原因。");
}
const feeName = (f: WoFee) => (f.vendor_name ? vendorDisplayName(f.vendor_name, "active") : "—");
const eventText = (e: WoCost["events"][number]) => {
  const m = e.metadata || {};
  const base = COST_EVENT_LABELS[e.event_type] || e.event_type;
  if (["fee_add", "fee_update", "fee_delete", "legacy_backfill"].includes(e.event_type)) return `${base}：${[m.item_name, m.amount_total != null ? money(m.amount_total) : ""].filter(Boolean).join(" ")}`;
  if (e.event_type === "pay_link" || e.event_type === "pay_release") return `${base}：${m.pr_no || ""}`;
  return base;
};
</script>

<template>
  <section class="woc" data-testid="woc" aria-label="維修費用">
    <h3>維修費用</h3>
    <p class="woc-badges">
      <span class="chip" :class="'w-' + c.warranty_state" data-testid="woc-warranty">{{ c.warranty_label }}<template v-if="c.warranty_end_date">（保固到期 {{ c.warranty_end_date }}）</template></span>
      <span class="chip" :class="'s-' + c.cost_state" data-testid="woc-cost-state">{{ costStateLabel(c.cost_state) }}</span>
      <span v-if="c.pay_light !== 'NA'" class="chip" :class="'l-' + lightClass" data-testid="woc-light">{{ payLightLabel(c.pay_light) }}</span>
    </p>
    <p v-if="c.warranty_state === 'UNKNOWN'" class="muted small" data-testid="woc-warranty-hint">「無法判斷」＝這張工單沒有綁設備，或設備沒填保固到期日；保固內外只是提示，不是已過保。</p>
    <p v-if="isLegacy" class="notice" role="status" data-testid="woc-legacy">{{ LEGACY_LOCK_HINT }}。可以補填金額，設備累計維修金額會計入。</p>
    <p v-else-if="woStatus === 'COMPLETED' && c.claim_block_reason" class="notice" role="status" data-testid="woc-block">目前不能轉請款：{{ c.claim_block_reason }}</p>
    <p v-if="notice" class="notice success" role="status" data-testid="woc-notice">{{ notice }}</p>
    <p v-if="error" class="notice error" role="alert" data-testid="woc-error">{{ error }}</p>

    <div class="woc-tabs" role="tablist" aria-label="報價或實際金額">
      <button type="button" role="tab" :aria-selected="tab === 'QUOTE'" :class="{ on: tab === 'QUOTE' }" data-testid="woc-tab-quote" @click="tab = 'QUOTE'">報價（{{ money(sum("QUOTE")) }}）</button>
      <button type="button" role="tab" :aria-selected="tab === 'ACTUAL'" :class="{ on: tab === 'ACTUAL' }" data-testid="woc-tab-actual" @click="tab = 'ACTUAL'">實際金額（{{ money(sum("ACTUAL")) }}）</button>
    </div>

    <div v-if="fees.length" class="table-scroll">
      <table class="woc-table" data-testid="woc-fees">
        <thead><tr><th>廠商</th><th>項目</th><th class="r">未稅</th><th class="r">稅額</th><th class="r">總額</th><th>請款</th><th v-if="canManage" /></tr></thead>
        <tbody>
          <tr v-for="f in fees" :key="f.id" data-testid="woc-fee">
            <td data-label="廠商">{{ feeName(f) }}</td>
            <td data-label="項目">{{ f.item_name }}<small v-if="f.note" class="muted">　{{ f.note }}</small></td>
            <td data-label="未稅" class="r">{{ money(f.amount_untaxed) }}</td>
            <td data-label="稅額" class="r">{{ money(f.tax_amount) }}</td>
            <td data-label="總額" class="r"><strong>{{ money(f.amount_total) }}</strong></td>
            <td data-label="請款"><template v-if="claimed(f)">{{ f.pr_no }}<small class="muted">　{{ f.pr_status === "PAID" ? "已付款" : "已進請款單" }}</small></template><template v-else>—</template></td>
            <td v-if="canManage" class="woc-ops">
              <button type="button" :disabled="locked(f)" :title="locked(f) ? '已在請款單內鎖定，請先把請款單退回補件或作廢' : ''" data-testid="woc-edit" @click="openEdit(f)">修改</button>
              <button type="button" class="danger" :disabled="claimed(f)" :title="claimed(f) ? '已進過請款單，不能刪除' : ''" data-testid="woc-del" @click="confirmDel = f">刪除</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="muted" data-testid="woc-empty">{{ tab === "QUOTE" ? "還沒有報價。" : c.cost_state === "NO_COST" ? "已標示無對外費用。" : warrantyFree ? "保固內預設 0 元，不需要填。" : "還沒有實際金額。" }}</p>

    <p v-if="c.quote_total > 0 || c.actual_total > 0" class="woc-total" data-testid="woc-total">報價合計 {{ money(c.quote_total) }}　實際合計 <strong>{{ money(c.actual_total) }}</strong><span v-if="c.over_quote" class="over">　超過報價 {{ money(c.actual_total - c.quote_total) }}</span></p>
    <div v-if="c.over_quote_reason" class="woc-over" data-testid="woc-over-reason">超過報價的原因：{{ c.over_quote_reason }}</div>
    <div v-else-if="needReasonBox && canManage" class="woc-box" data-testid="woc-over-box">
      <p class="notice" role="status">{{ OVER_QUOTE_HINT }}</p>
      <label>超過報價的原因<input v-model="overReasonText" maxlength="200" data-testid="woc-over-input" /></label>
      <button type="button" class="primary" :disabled="busy" data-testid="woc-over-save" @click="saveOverReason">儲存原因</button>
    </div>

    <div v-if="canManage && tab === 'ACTUAL' && c.warranty_state === 'IN'" class="woc-box" data-testid="woc-warranty-box">
      <p class="muted">這張工單在保固內，實際金額預設 0 元。保固內仍要收費時，請勾選並寫原因（會留下紀錄）。</p>
      <label class="check"><input v-model="chargeOn" type="checkbox" data-testid="woc-charge" />保固內仍收費</label>
      <label v-if="chargeOn">原因（必填）<input v-model="chargeReason" maxlength="200" data-testid="woc-charge-reason" /></label>
      <button type="button" :disabled="busy || (chargeOn === c.warranty_charge && chargeReason === (c.warranty_charge_reason || ''))" data-testid="woc-charge-save" @click="saveCharge">儲存</button>
    </div>

    <div v-if="canManage" class="woc-actions">
      <button type="button" class="primary" data-testid="woc-add" :disabled="busy || (tab === 'ACTUAL' && warrantyFree)" :title="tab === 'ACTUAL' && warrantyFree ? WARRANTY_FREE_HINT : ''" @click="openAdd(tab)">新增{{ FEE_KIND_LABELS[tab] }}</button>
      <button v-if="tab === 'ACTUAL' && !actualCount && c.actual_status !== 'NO_COST' && !warrantyFree" type="button" :disabled="busy" data-testid="woc-no-cost" @click="setCost({ no_cost: true }, '已標示無對外費用。')">標示「無對外費用」</button>
      <button v-if="tab === 'ACTUAL' && c.actual_status === 'NO_COST'" type="button" :disabled="busy" data-testid="woc-cancel-no-cost" @click="setCost({ no_cost: false }, '已取消「無對外費用」。')">取消「無對外費用」</button>
    </div>
    <p v-else class="muted small">你可以查看金額；要填寫金額需要「填寫工單維修金額」權限。</p>
    <p class="muted small">領用庫存料件不算維修金額（只在「用料清單」顯示數量）；維修金額只記對外費用（廠商工資、外購零件）。</p>

    <details v-if="c.events.length" class="woc-events">
      <summary>金額異動紀錄（{{ c.events.length }}）</summary>
      <ol data-testid="woc-events"><li v-for="e in c.events" :key="e.id"><span class="muted">{{ fmtTime(e.at) }}　{{ e.actor_name || "—" }}</span>　{{ eventText(e) }}</li></ol>
    </details>

    <Modal v-if="open" :title="(form.id ? '修改' : '新增') + FEE_KIND_LABELS[form.kind]" :busy="busy" @cancel="open = false">
      <form class="woc-form" novalidate data-testid="woc-form" @submit.prevent="saveFee">
        <label>廠商（必選）
          <input v-model="q" type="search" placeholder="搜尋廠商名稱" data-testid="woc-vendor-search" />
          <select v-model="form.vendorId" data-testid="woc-vendor"><option value="">請選擇廠商</option><option v-for="v in vendors" :key="v.id" :value="v.id">{{ vendorDisplayName(v.name, v.status) }}</option></select>
        </label>
        <p v-if="vendorErr" class="field-error" role="alert">{{ vendorErr }}</p>
        <label>項目（必填）<input v-model="form.item" maxlength="100" placeholder="例如：更換壓縮機、工資" data-testid="woc-item" /></label>
        <div class="woc-two">
          <label>金額（整數新台幣）<input v-model="form.amount" inputmode="numeric" data-testid="woc-amount" /></label>
          <label>含稅別<select v-model="form.mode" data-testid="woc-mode"><option v-for="m in TAX_MODES" :key="m" :value="m">{{ TAX_MODE_LABELS[m] }}</option></select></label>
        </div>
        <p v-if="amountOk" class="muted" data-testid="woc-split">未稅 {{ money(split.amount_untaxed) }}　稅額 {{ money(split.tax_amount) }}　合計 {{ money(split.amount_total) }}</p>
        <label>備註（選填）<input v-model="form.note" maxlength="200" data-testid="woc-note" /></label>
        <template v-if="overShown">
          <p class="notice" role="status" data-testid="woc-over-hint">{{ OVER_QUOTE_HINT }}（報價 {{ money(c.quote_total) }}，這樣實際合計會是 {{ money(projectedActual) }}）</p>
          <label>超過報價的原因（必填）<input v-model="form.overReason" maxlength="200" data-testid="woc-over-field" /></label>
        </template>
        <p v-if="formError" class="field-error" role="alert" data-testid="woc-form-error">{{ formError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" data-testid="woc-cancel" @click="open = false">取消</button>
          <button type="submit" class="primary" :disabled="busy" data-testid="woc-save">{{ busy ? "儲存中…" : "儲存" }}</button>
        </div>
      </form>
    </Modal>
    <Modal v-if="confirmDel" title="刪除費用" :busy="busy" @cancel="confirmDel = null">
      <p>確定要刪除「{{ confirmDel.item_name }}」（{{ money(confirmDel.amount_total) }}）嗎？刪除會留下紀錄。</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="confirmDel = null">取消</button>
        <button type="button" class="danger primary" :disabled="busy" data-testid="woc-del-confirm" @click="removeFee">確定刪除</button>
      </div>
    </Modal>
  </section>
</template>

<style scoped>
.woc { display: grid; gap: 10px; border-top: 1px solid var(--line); padding-top: 10px; min-width: 0; }
.woc h3 { margin: 0; font-size: 15px; }
.woc-badges { margin: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.chip { display: inline-block; border-radius: 10px; padding: 1px 10px; font-size: 12px; font-weight: 600; border: 1px solid var(--line); background: var(--soft); white-space: nowrap; }
.chip.w-IN { background: #e4f4e6; color: #1f5f2b; border-color: #a9d3af; }
.chip.w-OUT { background: #fdf1dc; color: #7a4a00; border-color: #e3c68c; }
.chip.s-UNFILLED { background: #fde7e5; color: #8c1d18; border-color: #e5a9a5; }
.chip.l-ok { background: #e4f4e6; color: #1f5f2b; border-color: #a9d3af; }
.chip.l-info { background: #e3eefc; color: #1a4a8a; border-color: #a8c4ec; }
.chip.l-warn { background: #fdf1dc; color: #7a4a00; border-color: #e3c68c; }
:root[data-theme="dark"] .chip.w-IN, :root[data-theme="dark"] .chip.l-ok { background: #1c3a22; color: #b6e3be; border-color: #2f5a39; }
:root[data-theme="dark"] .chip.w-OUT, :root[data-theme="dark"] .chip.l-warn { background: #3d2e10; color: #f1d18d; border-color: #6b5320; }
:root[data-theme="dark"] .chip.s-UNFILLED { background: #4a1f1d; color: #f6b8b3; border-color: #7a3531; }
:root[data-theme="dark"] .chip.l-info { background: #16304f; color: #b5d1f7; border-color: #2d4f7a; }
.small { font-size: 13px; margin: 0; }
.woc-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
.woc-tabs button { min-height: 40px; }
.woc-tabs button.on { border-color: var(--primary); background: var(--soft); font-weight: 600; }
.woc-table { width: 100%; border-collapse: collapse; }
.woc-table th, .woc-table td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
.woc-table .r { text-align: right; white-space: nowrap; }
.woc-ops { display: flex; gap: 6px; flex-wrap: wrap; }
.woc-total { margin: 0; }
.over { color: #8c1d18; font-weight: 600; }
:root[data-theme="dark"] .over { color: #f6b8b3; }
.woc-over { padding: 8px 12px; border-radius: 8px; background: var(--soft); overflow-wrap: anywhere; }
.woc-box { display: grid; gap: 8px; border: 1px solid var(--line); border-radius: 8px; padding: 10px; }
.woc-box label { display: grid; gap: 4px; }
.check { display: flex !important; grid-auto-flow: column; justify-content: start; align-items: center; gap: 8px !important; }
.woc-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.woc-events summary { cursor: pointer; }
.woc-events ol { margin: 6px 0 0; padding-left: 18px; display: grid; gap: 4px; font-size: 13px; }
.woc-form { display: grid; gap: 10px; min-width: 0; }
.woc-form label { display: grid; gap: 4px; }
.woc-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.danger { color: #8c1d18; border-color: #e5a9a5; }
:root[data-theme="dark"] .danger { color: #f6b8b3; border-color: #7a3531; }
@media (max-width: 700px) {
  .woc-table thead { display: none; }
  .woc-table, .woc-table tbody, .woc-table tr, .woc-table td { display: block; width: 100%; }
  .woc-table tr { border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; margin-bottom: 8px; }
  .woc-table td { border: 0; padding: 2px 0; text-align: left !important; }
  .woc-table td[data-label]::before { content: attr(data-label) "　"; color: var(--muted); font-size: 12px; }
}
</style>
