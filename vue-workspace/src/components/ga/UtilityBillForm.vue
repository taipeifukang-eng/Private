<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import TaxRegistryHint from "./TaxRegistryHint.vue";
import type { RegistryLookup } from "../../lib/ga-tax-registry";
import { TAX_ACK_LABEL, TAX_DISSOLVED_MESSAGE } from "../../../../lib/workspace/general-affairs/store-tax-rules";
import { PR_STATUS_LABELS, type PrStatus } from "../../../../lib/workspace/general-affairs/payment-request-rules";
import {
  EXPENSE_TYPES, EXPENSE_TYPE_LABELS, PAID_FIELD_LABELS, errorCodeOf, errorDataOf, errorText, emptyBillForm, formFromBill, formProblem, identifierLabel, money, monthText, payloadFromForm, storeLabel, storeOptionLabel,
  isPeriodRequired, type Anomaly, type Bill, type BillForm, type BuyerOption, type StoreOption,
} from "../../lib/ga-utility-bills";
import {
  applyIdentifierPayee, applyLastPayee, filterIdentifiers, identifierHint, mergeAutoField, payeeLabel, providerNameFor,
  type AutofillData, type AutofillIdentifier, type PayeeSource,
} from "../../../../lib/workspace/general-affairs/utility-autofill-rules";
import {
  FRANCHISE_UNMAPPED_WARN, applyBaseBuyer, applyIdentifierBuyer, buyerHint, buyerLabel, draftBuyerLockedText, identStoreMismatchText, type BuyerLite, type BuyerSource,
} from "../../../../lib/workspace/general-affairs/utility-buyer-rules";
import { addDays, gapNote, isLongPeriod, longPeriodMessage, periodDays, slashDate } from "../../../../lib/workspace/general-affairs/utility-period-rules";

// G23 水電帳單新增與編輯。
// 送出前先做金額異常檢查（V7：與近三筆同據點、同類型、同識別號碼的平均比，顯示基準與明細，仍可儲存）；已繳帳單改金額或識別欄位要二次確認並顯示原值（V6）；重複帳單用白話指出既有那一筆。
// 供應商欄已拿掉：送出時供應商名稱＝所選繳費單位的名稱（B）。
// 新增時選好據點與費用類型，依「同據點、同類型最近一筆帳單」自動帶繳費單位（C1）；識別號碼是可輸入也可選的清單（C3），選了號碼帶出繳費單位與帳號等欄位；衝突規則見 utility-autofill-rules（C4）。
// 買受人（拆單）：新增時依「同號碼上一筆帳單 → 門市預設買受人 → 公司預設」自動帶入，可手動更換，手動改過的不再被覆蓋（規則見 utility-buyer-rules）；編輯時視為手動。
// 新增後由頁面接著開詳情，附件（掃描檔、照片）在詳情上傳；上傳失敗也留在詳情可補傳。
const props = defineProps<{ bill: Bill | null; stores: StoreOption[] }>();
const emit = defineEmits<{ close: []; saved: [Bill, Anomaly | null]; "open-existing": [string] }>();
const isNew = !props.bill;
const form = reactive<BillForm>(props.bill ? formFromBill(props.bill) : emptyBillForm());
const initialKey = JSON.stringify(keyOf(form));
const busy = ref(false);
const error = ref("");
const existing = ref<{ id: string; amount: number; billing_month: string; due_date: string | null } | null>(null);
const anomaly = ref<Anomaly | null>(null);
const paidConfirm = ref<{ original: Record<string, any>; fields: string[] } | null>(null);
const wasPaid = !!props.bill?.paid_at;
// 電費度數必填：編輯一筆原本沒填度數的舊電費帳單要求補填並事先提示。
const kwhLegacyEdit = computed(() => !isNew && props.bill?.expense_type === "ELECTRICITY" && form.expense_type === "ELECTRICITY" && (props.bill?.electricity_kwh ?? null) === null);
const kwhOpts = computed(() => ({ isLegacyEdit: kwhLegacyEdit.value }));
// 計費期間：水費、電費必填；舊帳單（水電、沒有期間）編輯時要求補填；超過 70 天先確認；新增時依上一期自動帶入起日。
const periodRequired = computed(() => isPeriodRequired(form.expense_type));
// 編輯時：原本沒有期間、而目前選的類型（含由電話費改成水費這種）必填，就要求補填並事先提示。
const legacyEdit = computed(() => !isNew && periodRequired.value && !props.bill?.service_period_start);
const days = computed(() => periodDays(form.service_period_start, form.service_period_end));
const periodLong = ref(false);
const periodAcked = ref(false);
const prev = ref<{ end: string; month: string } | null>(null);
const startAuto = ref(false);
const gap = computed(() => (prev.value && form.service_period_start ? gapNote(form.service_period_start, prev.value.end) : null));
let prevTimer: ReturnType<typeof setTimeout> | null = null;
let prevSeq = 0;
async function loadPrev() {
  if (!isNew) return;
  const n = (prevSeq += 1);
  const q = new URLSearchParams({ expense_type: form.expense_type });
  if (form.store_id) q.set("store_id", form.store_id);
  else if (form.location_name.trim()) q.set("location_name", form.location_name.trim());
  for (const k of ["service_identifier", "equipment_serial", "account_number"] as const) if (form[k].trim()) q.set(k, form[k].trim());
  if (!(form.store_id || form.location_name.trim()) || !(form.service_identifier.trim() || form.equipment_serial.trim() || form.account_number.trim())) { prev.value = null; return; }
  try {
    const r = await api<{ data: { found: boolean; service_period_end?: string; billing_month?: string } }>("general-affairs/utility-bills/prev-period?" + q);
    if (n !== prevSeq) return;
    if (r.data.found && r.data.service_period_end) {
      prev.value = { end: String(r.data.service_period_end).slice(0, 10), month: String(r.data.billing_month || "").slice(0, 7) };
      // 起日還沒填、或還是上一次自動帶入的值才自動帶入（不覆蓋使用者自己填的）。
      // 電話、網路的期間是選填：只顯示「上一期迄…」提示，不自動填起日（否則起日有、迄日空，會被「要一起填」擋下）。
      if (isPeriodRequired(form.expense_type)) {
        if (!form.service_period_start || startAuto.value) { form.service_period_start = addDays(prev.value.end, 1); startAuto.value = true; }
      } else if (startAuto.value) { form.service_period_start = ""; startAuto.value = false; }
    } else {
      prev.value = null;
      if (startAuto.value) { form.service_period_start = ""; startAuto.value = false; }
    }
  } catch {
    if (n === prevSeq) prev.value = null;
  }
}
if (isNew) {
  watch(() => [form.store_id, form.location_name, form.expense_type, form.service_identifier, form.equipment_serial, form.account_number], () => {
    if (prevTimer) clearTimeout(prevTimer);
    prevTimer = setTimeout(() => { void loadPrev(); }, 350);
  });
}
onBeforeUnmount(() => { if (prevTimer) clearTimeout(prevTimer); });
watch(() => [form.service_period_start, form.service_period_end], () => { periodAcked.value = false; periodLong.value = false; });
function onStartInput() { startAuto.value = false; }
// G46 繳費單位（公用事業分類且合作中的廠商）；帳單已在待送簽、已送財會或已付款的請款單內時，金額、繳費單位、月份、類型、據點、識別號碼鎖定（勾自動標記者繳費日期也鎖定）。
type Payee = { id: string; name: string; tax_id?: string | null };
const payees = ref<Payee[]>([]);
const payeeError = ref("");
const locked = computed(() => props.bill?.locked ?? []);
const isLocked = (k: string) => locked.value.includes(k);
const anyLocked = computed(() => locked.value.length > 0);
// 買受人清單（啟用中的公司）與門市的加盟店／門市預設資訊（只用來提醒，載入失敗不擋表單）。
const buyers = ref<BuyerOption[]>([]);
const defaultBuyerId = ref<string | null>(null);
const storeMap = ref<Record<string, { is_franchise: boolean; buyer_company_id: string | null }>>({});
const buyerError = ref("");
onMounted(async () => {
  try { payees.value = (await api<{ data: Payee[] }>("general-affairs/utility-bills/payees")).data; } catch (e) { payeeError.value = errorText(e); }
  try {
    const r = await api<{ data: BuyerOption[]; default_id: string | null }>("general-affairs/utility-bills/buyers");
    buyers.value = r.data;
    defaultBuyerId.value = r.default_id;
  } catch (e) { buyerError.value = errorText(e); }
  try {
    const r = await api<{ data: Array<{ store_id: string; is_franchise: boolean; buyer_company_id: string | null }> }>("general-affairs/buyer-companies/stores");
    const m: Record<string, { is_franchise: boolean; buyer_company_id: string | null }> = {};
    for (const x of r.data) m[x.store_id] = { is_franchise: !!x.is_franchise, buyer_company_id: x.buyer_company_id };
    storeMap.value = m;
  } catch { /* 提醒用，失敗就不提醒 */ }
  if (autofill.value) applyAutofill(); else applyBuyerBase();
});
const payeeOptions = computed(() => {
  const list = [...payees.value];
  const own = props.bill;
  if (own?.payee_vendor_id && !list.some((p) => p.id === own.payee_vendor_id)) list.unshift({ id: own.payee_vendor_id, name: own.payee_vendor_name || "（原繳費單位）" });
  return list;
});
const payeeIds = computed(() => payees.value.map((p) => p.id));
// 繳費單位來源：編輯時的原值視為手動（不自動覆蓋）；新增時一開始是 none。
const payeeSource = ref<PayeeSource>(isNew ? "none" : "manual");
const payeeHint = computed(() => ((payeeSource.value === "last" || payeeSource.value === "ident") && form.payee_vendor_id ? (payeeSource.value === "last" ? "依上一筆帳單帶入，可更換" : "依所選號碼的最近一筆帳單帶入，可更換") : ""));
function pickPayee() { payeeSource.value = "manual"; }

// 買受人：選項＝啟用中的公司；編輯時原本的買受人已停用要留在選單裡；沒指定（舊帳單 NULL）顯示「沿用公司預設」。
const buyerSource = ref<BuyerSource>(isNew ? "none" : "manual");
const buyerIds = computed(() => buyers.value.map((b) => b.id));
const defaultBuyer = computed<BuyerLite | null>(() => {
  const d = autofill.value?.default_buyer;
  if (d) return d;
  const b = buyers.value.find((x) => x.id === defaultBuyerId.value);
  return b ? { company_id: b.id, name: b.name, tax_id: b.tax_id } : null;
});
const storeBuyer = computed<BuyerLite | null>(() => autofill.value?.store_buyer ?? null);
const buyerOptions = computed(() => {
  const list = closedStore.value ? [...(storeTax.value?.companies ?? [])] : [...buyers.value];
  const own = props.bill;
  if (own?.buyer_company_id && !list.some((b) => b.id === own.buyer_company_id)) list.unshift({ id: own.buyer_company_id, name: `【已停用】${own.buyer_name || "（原買受人）"}`, tax_id: own.buyer_tax_id || "", is_default: false });
  return list;
});
const buyerEmptyLabel = computed(() => (defaultBuyer.value ? `（沿用公司預設：${defaultBuyer.value.name}）` : "（未指定）"));
const buyerPicked = computed(() => buyerOptions.value.find((b) => b.id === form.buyer_company_id) ?? null);
const buyerText = computed(() => buyerLabel(buyerPicked.value ?? (form.buyer_company_id ? null : defaultBuyer.value)));
const buyerHintText = computed(() => buyerHint(buyerSource.value));
// 加盟店尚未設定門市買受人：只在目前買受人其實就是公司預設（或還沒選）時提醒；已帶出或選了別家（例如同號碼上一筆）就不再說「將使用公司預設」。
const franchiseUnmapped = computed(() => {
  const s = form.store_id ? storeMap.value[form.store_id] : null;
  if (!s || !s.is_franchise || s.buyer_company_id) return false;
  return !form.buyer_company_id || form.buyer_company_id === (defaultBuyer.value?.company_id ?? "");
});
// 同號碼上一筆帳單的買受人 ≠ 門市設定的買受人（規格是號碼優先，所以照號碼帶入並提醒，讓使用者一鍵改成門市設定的）。
const identStoreMismatch = computed(() => {
  if (!isNew || buyerSource.value !== "ident") return null;
  const sb = storeBuyer.value;
  if (!sb || !buyerIds.value.includes(sb.company_id) || form.buyer_company_id === sb.company_id) return null;
  return identStoreMismatchText(sb.name, buyerPicked.value?.name || "別家公司");
});
function useStoreBuyer() {
  const sb = storeBuyer.value;
  if (!sb) return;
  form.buyer_company_id = sb.company_id;
  buyerSource.value = "store";
}
// 草稿請款單內的帳單買受人要和請款單一致，所以直接鎖住（要改請先把帳單移出請款單）。
const inDraftRequest = computed(() => !isNew && props.bill?.payment_request?.in_request === true && props.bill.payment_request.status === "DRAFT");
const draftBuyerNote = computed(() => (inDraftRequest.value ? draftBuyerLockedText(props.bill?.payment_request?.pr_no || "") : ""));
// 空白選項（沿用公司預設）只給「原本就沒指定買受人的舊帳單」編輯時用；新增一律是明確的公司，手動選的才不會被伺服端依別的規則改掉。沒有任何公司可選時也要有一個空白選項。
const showEmptyBuyer = computed(() => (!isNew && !props.bill?.buyer_company_id) || !buyerOptions.value.length || (isNew && !form.buyer_company_id && !defaultBuyer.value));
function pickBuyer() { buyerSource.value = "manual"; }
function applyBuyerBase() {
  if (!isNew || closedStore.value) return;
  const next = applyBaseBuyer({ value: form.buyer_company_id, source: buyerSource.value }, storeBuyer.value, defaultBuyer.value, buyerIds.value);
  form.buyer_company_id = next.value;
  buyerSource.value = next.source;
}

// C1/C3：同據點、同費用類型的自動帶入資料（上一筆繳費單位、曾填過的號碼清單）。
const autofill = ref<AutofillData | null>(null);
const identifiers = computed<AutofillIdentifier[]>(() => autofill.value?.identifiers ?? []);
// 清單只在「正在輸入」時依文字篩選；剛點進欄位或剛選完號碼時列全部（才能換選別的號碼）。
const identFilter = ref("");
const shownIdentifiers = computed(() => filterIdentifiers(identifiers.value, identFilter.value));
const identOpen = ref(false);
let identCloseTimer: ReturnType<typeof setTimeout> | null = null;
function cancelIdentClose() { if (identCloseTimer) { clearTimeout(identCloseTimer); identCloseTimer = null; } }
function openIdent() { cancelIdentClose(); identFilter.value = ""; identOpen.value = true; }
function typeIdent() { cancelIdentClose(); identFilter.value = form.service_identifier; identOpen.value = true; }
const autoApplied = reactive<{ account_number: string; service_label: string; equipment_serial: string }>({ account_number: "", service_label: "", equipment_serial: "" });
let afTimer: ReturnType<typeof setTimeout> | null = null;
let afSeq = 0;
function currentIdent(): AutofillIdentifier | null {
  const v = form.service_identifier.trim().toLowerCase();
  if (!v) return null;
  return identifiers.value.find((i) => i.service_identifier.trim().toLowerCase() === v) ?? null;
}
function applyAutofill() {
  if (!isNew || !autofill.value) return;
  // 先帶上一筆的繳費單位（手動選過或已由號碼帶出的不覆蓋）；已選的號碼若不在新清單裡，視為不再有效，回到上一筆的預設。
  if (payeeSource.value === "ident" && !currentIdent()) payeeSource.value = "last";
  const next = applyLastPayee({ value: form.payee_vendor_id, source: payeeSource.value }, autofill.value.last_payee, payeeIds.value);
  form.payee_vendor_id = next.value;
  payeeSource.value = next.source;
  // 買受人：已由號碼帶出的，號碼不在新清單裡就退回門市預設或公司預設；其餘依門市預設、公司預設（手動選過的不動）。
  if (closedStore.value) applyClosedBuyer();
  else if (buyerSource.value === "ident") {
    const nb = applyIdentifierBuyer({ value: form.buyer_company_id, source: buyerSource.value }, currentIdent(), storeBuyer.value, defaultBuyer.value, buyerIds.value);
    form.buyer_company_id = nb.value;
    buyerSource.value = nb.source;
  } else applyBuyerBase();
}
async function loadAutofill() {
  // 序號在 watch 觸發當下就已遞增（含清掉舊資料），這裡只取目前序號，回應回來時若條件又變了就丟棄。
  const n = afSeq;
  if (!(form.store_id || form.location_name.trim())) { autofill.value = null; return; }
  const q = new URLSearchParams({ expense_type: form.expense_type });
  if (form.store_id) q.set("store_id", form.store_id); else q.set("location_name", form.location_name.trim());
  if (props.bill) q.set("exclude_id", props.bill.id);
  try {
    const r = await api<{ data: AutofillData }>("general-affairs/utility-bills/autofill?" + q);
    if (n !== afSeq) return;
    autofill.value = r.data;
    applyAutofill();
  } catch {
    // 帶入只是輔助：失敗時不擋表單，清單維持空白。
    if (n === afSeq) autofill.value = null;
  }
}
watch(() => [form.store_id, form.location_name, form.expense_type], () => {
  // 條件一變就讓還在路上的舊回應作廢，並先清掉舊據點的號碼清單，避免等計時結束前被點到。
  afSeq += 1;
  autofill.value = null;
  if (afTimer) clearTimeout(afTimer);
  afTimer = setTimeout(() => { void loadAutofill(); }, 300);
}, { immediate: true });
onBeforeUnmount(() => { if (afTimer) clearTimeout(afTimer); if (identCloseTimer) clearTimeout(identCloseTimer); });
// C3/C4：選了某個號碼，帶出繳費單位（編輯時不動繳費單位）與帳號、線路名稱、設備序號（只在空白或仍是自動帶入值時才填）。
function pickIdentifier(i: AutofillIdentifier) {
  form.service_identifier = i.service_identifier;
  identFilter.value = "";
  identOpen.value = false;
  if (isNew) {
    const next = applyIdentifierPayee({ value: form.payee_vendor_id, source: payeeSource.value }, i, payeeIds.value);
    form.payee_vendor_id = next.value;
    payeeSource.value = next.source;
    if (!closedStore.value) {
      const nb = applyIdentifierBuyer({ value: form.buyer_company_id, source: buyerSource.value }, i, storeBuyer.value, defaultBuyer.value, buyerIds.value);
      form.buyer_company_id = nb.value;
      buyerSource.value = nb.source;
    }
  }
  if (!isLocked("identifier")) {
    const acc = mergeAutoField(form.account_number, autoApplied.account_number, i.account_number);
    form.account_number = acc.value; autoApplied.account_number = acc.applied;
    if (form.expense_type === "INTERNET") {
      const lab = mergeAutoField(form.service_label, autoApplied.service_label, i.service_label);
      form.service_label = lab.value; autoApplied.service_label = lab.applied;
      const ser = mergeAutoField(form.equipment_serial, autoApplied.equipment_serial, i.equipment_serial);
      form.equipment_serial = ser.value; autoApplied.equipment_serial = ser.applied;
    }
  }
}
// 離開欄位稍等一下才收起清單（讓點選清單項目有時間完成）；重新點進欄位時要取消這個計時，否則剛開的清單會被舊計時收掉。
function closeIdentSoon() { cancelIdentClose(); identCloseTimer = setTimeout(() => { identOpen.value = false; identCloseTimer = null; }, 120); }

function keyOf(f: BillForm) {
  return [f.amount, f.store_id, f.location_name, f.expense_type, f.billing_month, f.service_identifier, f.equipment_serial, f.account_number];
}
// 編輯時，原本的門市即使已停用也要留在選單裡（保留原門市）。
const storeOptions = computed(() => {
  const list = [...props.stores];
  const own = props.bill?.store;
  if (own && !list.some((s) => s.id === own.id)) list.unshift({ id: own.id, store_code: own.store_code, store_name: own.store_name, short_name: own.short_name, is_active: own.is_active });
  return list;
});
const ownInactive = computed(() => !!props.bill?.store && props.bill.store.is_active === false);
// P1D 已閉店（停用）門市：可以登錄帳單；買受人只能選這間門市統編歷史對應的公司，儲存時伺服端查統編是否歇業，歇業要勾「我已評估」才存。
type StoreTax = { rows: Array<{ tax_id: string; buyer_company_id: string | null; company_name: string | null; is_current: boolean }>; companies: BuyerOption[] };
const storeTax = ref<StoreTax | null>(null);
const storeTaxError = ref("");
const closedStore = computed(() => storeOptions.value.find((s) => s.id === form.store_id)?.is_active === false);
let taxSeq = 0;
function applyClosedBuyer() {
  const cs = storeTax.value?.companies ?? [];
  if (!cs.length) { if (isNew) form.buyer_company_id = ""; return; }
  if (cs.some((c) => c.id === form.buyer_company_id)) return;
  if (!isNew && props.bill?.buyer_company_id && form.buyer_company_id === props.bill.buyer_company_id) return; // 編輯時保留原買受人（沒換門市、沒換買受人伺服端不重查）
  const cur = storeTax.value?.rows.find((r) => r.is_current && r.buyer_company_id && cs.some((c) => c.id === r.buyer_company_id));
  form.buyer_company_id = cur?.buyer_company_id ?? cs[0].id;
  buyerSource.value = "store";
}
watch(() => form.store_id, async () => {
  const n = (taxSeq += 1);
  storeTax.value = null;
  storeTaxError.value = "";
  if (!closedStore.value) return;
  try {
    const r = await api<{ data: StoreTax }>(`general-affairs/utility-bills/store-tax/${form.store_id}`);
    if (n !== taxSeq) return;
    storeTax.value = r.data;
    applyClosedBuyer();
  } catch (e) {
    if (n === taxSeq) storeTaxError.value = errorText(e);
  }
}, { immediate: true });
// 歇業提醒：伺服端查到統編歇業會回 TAX_ID_DISSOLVED；使用者要勾「我已評估」才能儲存（記錄勾選人與時間）。
const dissolved = ref<{ tax_id: string; summary: string | null; lookup: RegistryLookup | null } | null>(null);
const dissolvedAck = ref(false);
let lastConfirm = false;
function confirmDissolved() {
  if (!dissolvedAck.value) return;
  dissolved.value = null;
  void save(true, lastConfirm, true);
}
function pickStore() {
  const s = storeOptions.value.find((x) => x.id === form.store_id);
  if (s) form.location_name = storeLabel(s);
  else if (!form.store_id && (props.bill?.store_id || storeOptions.value.some((x) => storeLabel(x) === form.location_name))) form.location_name = "";
}
const origText = (k: string, o: Record<string, any>) => {
  if (k === "amount") return money(o.amount);
  if (k === "location") return o.location_name;
  if (k === "expense_type") return EXPENSE_TYPE_LABELS[o.expense_type as keyof typeof EXPENSE_TYPE_LABELS] || o.expense_type;
  if (k === "billing_month") return monthText(o.billing_month);
  if (k === "provider_name") return o.provider_name || "（空白）";
  if (k === "identifier") return [o.service_identifier, o.equipment_serial, o.account_number].filter(Boolean).join(" / ") || "（空白）";
  return "";
};

async function save(ack = false, confirm = false, dissolvedOk = false) {
  if (busy.value) return;
  lastConfirm = confirm;
  error.value = "";
  existing.value = null;
  const p = formProblem(form, legacyEdit.value, kwhOpts.value);
  if (p) { error.value = p; return; }
  if (!periodAcked.value && isLongPeriod(days.value)) { periodLong.value = true; return; }
  periodLong.value = false;
  busy.value = true;
  try {
    form.provider_name = providerNameFor({ payeeId: form.payee_vendor_id, payeeName: payeeOptions.value.find((x) => x.id === form.payee_vendor_id)?.name ?? null, isNew, originalPayeeId: props.bill?.payee_vendor_id ?? null, originalProvider: props.bill?.provider_name ?? null });
    const payload = { ...payloadFromForm(form), ...(dissolvedOk ? { dissolved_ack: true } : {}) };
    if (!ack && (isNew || JSON.stringify(keyOf(form)) !== initialKey)) {
      const chk = await api<{ data: Anomaly }>("general-affairs/utility-bills/anomaly-check", { method: "POST", body: JSON.stringify({ ...payload, exclude_id: props.bill?.id }) });
      if (chk.data.warn) { anomaly.value = chk.data; return; }
    }
    anomaly.value = null;
    const res = props.bill
      ? await api<{ data: Bill; anomaly: Anomaly | null }>(`general-affairs/utility-bills/${props.bill.id}`, { method: "PATCH", body: JSON.stringify({ ...payload, expected_updated_at: props.bill.updated_at, confirm_paid_change: confirm }) })
      : await api<{ data: Bill; anomaly: Anomaly | null }>("general-affairs/utility-bills", { method: "POST", body: JSON.stringify(payload) });
    emit("saved", res.data, res.anomaly?.warn ? res.anomaly : null);
  } catch (e) {
    const code = errorCodeOf(e);
    const d = errorDataOf(e);
    if (code === "TAX_ID_DISSOLVED") { dissolved.value = { tax_id: String(d.tax_id || ""), summary: d.summary ?? null, lookup: d.lookup ?? null }; dissolvedAck.value = false; return; }
    if (code === "PAID_CHANGE_CONFIRM_REQUIRED") { paidConfirm.value = { original: d.original || {}, fields: d.changed_fields || [] }; return; }
    error.value = errorText(e);
    if (code === "DUPLICATE_BILL" && d.existing?.id) existing.value = d.existing;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal :title="bill ? '編輯費用' : '新增費用'" wide :busy="busy" @cancel="emit('close')">
    <form class="uf" novalidate data-testid="utility-form" @submit.prevent="save()">
      <p v-if="error" class="notice error" role="alert" data-testid="uf-error">{{ error }}</p>
      <p v-if="existing" class="notice" data-testid="uf-existing">已有的那一筆：{{ monthText(existing.billing_month) }}、{{ money(existing.amount) }}。<button type="button" data-testid="uf-open-existing" @click="emit('open-existing', existing.id)">查看並編輯那一筆</button></p>
      <p v-if="anyLocked" class="notice" role="status" data-testid="uf-locked-note">這筆帳單已在請款單 {{ bill?.payment_request?.pr_no || "" }} 內（{{ PR_STATUS_LABELS[bill?.payment_request?.status as PrStatus] || "請款中" }}），金額、繳費單位、帳單月份、費用類型、據點與識別號碼已鎖定<template v-if="isLocked('paid_at')">，繳費狀態由請款單管理</template>；備註與繳費期限仍可修改。要改鎖定的欄位請先把請款單退回或作廢。</p>
      <p v-if="legacyEdit" class="notice" role="status" data-testid="uf-period-legacy">這筆舊帳單沒有計費期間。水費、電費現在必須填計費起日與迄日，儲存前請一併補上。</p>
      <p v-if="kwhLegacyEdit" class="notice" role="status" data-testid="uf-kwh-legacy">這筆舊電費帳單沒有填用電度數。電費現在必須填用電度數，儲存前請一併補上。</p>
      <p v-if="wasPaid" class="notice" data-testid="uf-paid-note">這筆帳單已在 {{ bill?.paid_at?.slice(0, 10) }} 繳費；改金額、據點、類型、月份、繳費單位或識別號碼時會再請你確認一次。</p>

      <div class="uf-grid">
        <label>據點
          <select v-model="form.store_id" :disabled="isLocked('location')" data-testid="uf-store" @change="pickStore">
            <option value="">其他據點（自行輸入名稱）</option>
            <option v-for="s in storeOptions" :key="s.id" :value="s.id">{{ storeOptionLabel(s) }}</option>
          </select>
          <small v-if="closedStore || ownInactive" class="muted" data-testid="uf-closed-store">這間門市已閉店（停用）；仍可登錄帳單，但買受人的統一編號要是這間門市用過的。</small>
        </label>
        <label v-if="!form.store_id">據點名稱（必填）<input v-model="form.location_name" maxlength="120" :readonly="isLocked('location')" placeholder="其他據點的名稱" data-testid="uf-location" /></label>
        <label>費用類型<select v-model="form.expense_type" :disabled="isLocked('expense_type')" data-testid="uf-type"><option v-for="t in EXPENSE_TYPES" :key="t" :value="t">{{ EXPENSE_TYPE_LABELS[t] }}</option></select></label>
        <label>帳單月份<input v-model="form.billing_month" type="month" :disabled="isLocked('billing_month')" data-testid="uf-month" /></label>
        <label>繳費單位（請款對象，選填）
          <select v-model="form.payee_vendor_id" :disabled="isLocked('payee_vendor_id')" data-testid="uf-payee" @change="pickPayee">
            <option value="">未指定（請款前要補填）</option>
            <option v-for="p in payeeOptions" :key="p.id" :value="p.id">{{ payeeLabel(p) }}</option>
          </select>
          <small v-if="payeeHint" class="muted" data-testid="uf-payee-hint">{{ payeeHint }}</small>
          <small class="muted">只列「公用事業」分類且合作中的廠商。請款時帳單必須指定繳費單位。</small>
          <small v-if="payeeError" class="field-error" role="alert">{{ payeeError }}</small>
        </label>
        <label>買受人（請款抬頭）
          <select v-model="form.buyer_company_id" :disabled="isLocked('buyer_company_id') || inDraftRequest" data-testid="uf-buyer" @change="pickBuyer">
            <option v-if="showEmptyBuyer" value="">{{ buyerEmptyLabel }}</option>
            <option v-for="b in buyerOptions" :key="b.id" :value="b.id">{{ buyerLabel(b) }}</option>
          </select>
          <small v-if="buyerText" class="muted" data-testid="uf-buyer-hint">買受人：{{ buyerText }}<template v-if="buyerHintText">　{{ buyerHintText }}</template></small>
          <small v-if="draftBuyerNote" class="muted" role="status" data-testid="uf-buyer-draft-note">{{ draftBuyerNote }}</small>
          <small v-if="identStoreMismatch" class="warn" role="status" data-testid="uf-buyer-ident-mismatch">{{ identStoreMismatch }}<button type="button" class="uf-inline-btn" data-testid="uf-buyer-use-store" @click="useStoreBuyer">改用門市設定的買受人</button></small>
          <small v-if="franchiseUnmapped" class="warn" role="status" data-testid="uf-buyer-franchise-warn">{{ FRANCHISE_UNMAPPED_WARN }}</small>
          <small v-if="closedStore && storeTax && !storeTax.companies.length" class="warn" role="alert" data-testid="uf-closed-no-buyer">這間已閉店門市的統一編號歷史（{{ storeTax.rows.map((r) => r.tax_id).join("、") || "沒有紀錄" }}）沒有對應的買受人公司。請先到「組織與門市 → 門市沿革」補登舊統編，或到請款設定新增該統編的買受人公司。</small>
          <small v-if="closedStore" class="muted" data-testid="uf-closed-tax-note">已閉店門市：儲存時會自動查核這個統一編號是否歇業。</small>
          <small v-if="storeTaxError" class="field-error" role="alert">{{ storeTaxError }}</small>
          <small v-if="buyerError" class="field-error" role="alert">{{ buyerError }}</small>
        </label>
        <label v-if="form.expense_type === 'INTERNET'">線路／數據機名稱<input v-model="form.service_label" maxlength="120" placeholder="例如：POS 主線、監視器網路" data-testid="uf-label" /></label>
        <label class="uf-combo">{{ identifierLabel(form.expense_type) }}
          <input v-model="form.service_identifier" maxlength="200" autocomplete="off" role="combobox" aria-autocomplete="list" :aria-expanded="identOpen && shownIdentifiers.length > 0" :readonly="isLocked('identifier')" data-testid="uf-ident" @focus="openIdent" @click="openIdent" @input="typeIdent" @blur="closeIdentSoon" />
          <ul v-if="identOpen && !isLocked('identifier') && shownIdentifiers.length" class="uf-ident-list" role="listbox" data-testid="uf-ident-list">
            <li v-for="i in shownIdentifiers" :key="i.service_identifier" role="option" tabindex="-1" data-testid="uf-ident-opt" :data-value="i.service_identifier" @mousedown.prevent @click.stop.prevent="pickIdentifier(i)"><strong>{{ i.service_identifier }}</strong><small>{{ identifierHint(i) }}</small></li>
          </ul>
          <small v-if="identifiers.length" class="muted" data-testid="uf-ident-hint">可直接輸入新號碼，或點選曾填過的號碼（同據點、同費用類型）。</small>
        </label>
        <label>客戶／帳單帳號（選填）<input v-model="form.account_number" maxlength="200" :readonly="isLocked('identifier')" data-testid="uf-account" /></label>
        <label v-if="form.expense_type === 'INTERNET'">網路設備序號<input v-model="form.equipment_serial" maxlength="200" :readonly="isLocked('identifier')" data-testid="uf-serial" /><small class="muted">電路編號與設備序號至少填一項。</small></label>
        <label>金額<input v-model="form.amount" type="number" min="0" step="0.01" inputmode="decimal" :readonly="isLocked('amount')" data-testid="uf-amount" /></label>
        <label v-if="form.expense_type === 'ELECTRICITY'">用電度數（kWh，必填）<input v-model="form.electricity_kwh" type="number" min="0" step="0.01" data-testid="uf-kwh" /></label>
        <label>計費起日{{ periodRequired ? "（必填）" : "（選填）" }}<input v-model="form.service_period_start" type="date" :required="periodRequired" data-testid="uf-period-start" @input="onStartInput" />
          <small v-if="prev && startAuto" class="muted" data-testid="uf-period-prev">依上一期（迄 {{ slashDate(prev.end) }}）帶入，可修改。</small>
          <small v-else-if="prev" class="muted" data-testid="uf-period-prev">上一期迄 {{ slashDate(prev.end) }}（帳單月份 {{ prev.month }}）。</small>
          <small v-if="gap && gap.kind !== 'ok'" class="warn" role="status" data-testid="uf-period-gap">{{ gap.message }}</small>
        </label>
        <label>計費迄日{{ periodRequired ? "（必填）" : "（選填）" }}<input v-model="form.service_period_end" type="date" :required="periodRequired" data-testid="uf-period-end" /><small v-if="days !== null" class="muted" data-testid="uf-period-days">共 {{ days }} 天</small></label>
        <label>繳費期限<input v-model="form.due_date" type="date" data-testid="uf-due" /></label>
        <label>繳費日期（已繳才填）<input v-model="form.paid_at" type="date" :disabled="isLocked('paid_at')" data-testid="uf-paid" /></label>
        <label>本期帳單／銷帳編號（選填）<input v-model="form.reference_no" maxlength="200" data-testid="uf-ref" /></label>
        <label class="wide">備註<textarea v-model="form.notes" rows="2" maxlength="1000" data-testid="uf-notes" /></label>
      </div>
      <p v-if="isNew" class="muted">儲存後會開啟這筆帳單，可以直接上傳掃描檔或照片。</p>

      <section v-if="anomaly" class="uf-panel" role="alert" data-testid="uf-anomaly">
        <strong>金額異常提醒</strong>
        <p data-testid="uf-anomaly-message">{{ anomaly.message }}</p>
        <p v-if="anomaly.baseline !== null" data-testid="uf-anomaly-baseline">基準金額（近 {{ anomaly.sample_count }} 筆平均）：{{ money(anomaly.baseline) }}<template v-if="anomaly.partial">（僅 {{ anomaly.sample_count }} 筆參考）</template></p>
        <ul v-if="anomaly.samples.length" class="uf-samples" data-testid="uf-anomaly-samples"><li v-for="(s, i) in anomaly.samples" :key="i">{{ monthText(s.billing_month) }}　{{ money(s.amount) }}</li></ul>
        <div class="uf-row"><button type="button" data-testid="uf-back" :disabled="busy" @click="anomaly = null">返回修改</button><button type="button" class="primary" data-testid="uf-save-anyway" :disabled="busy" @click="save(true)">金額沒錯，仍要儲存</button></div>
      </section>

      <section v-if="periodLong" class="uf-panel" role="alertdialog" aria-label="計費期間過長提醒" data-testid="uf-period-long">
        <strong>計費期間超過 70 天</strong>
        <p data-testid="uf-period-long-message">{{ longPeriodMessage(days || 0) }}（{{ slashDate(form.service_period_start) }}～{{ slashDate(form.service_period_end) }}）</p>
        <div class="uf-row"><button type="button" data-testid="uf-period-long-back" :disabled="busy" @click="periodLong = false">返回修改</button><button type="button" class="primary" data-testid="uf-period-long-ok" :disabled="busy" @click="periodAcked = true; periodLong = false; save()">日期沒錯，仍要儲存</button></div>
      </section>

      <section v-if="paidConfirm" class="uf-panel" role="alertdialog" aria-label="已繳帳單修改確認" data-testid="uf-paid-confirm">
        <strong>這筆帳單已繳費，確認要修改嗎？</strong>
        <p>被修改的欄位與原本的值：</p>
        <ul class="uf-samples"><li v-for="k in paidConfirm.fields" :key="k" :data-testid="'uf-orig-' + k">{{ PAID_FIELD_LABELS[k] || k }}：原本是 {{ origText(k, paidConfirm.original) }}</li></ul>
        <div class="uf-row"><button type="button" data-testid="uf-paid-confirm-cancel" :disabled="busy" @click="paidConfirm = null">先不要</button><button type="button" class="primary" data-testid="uf-paid-confirm-ok" :disabled="busy" @click="paidConfirm = null; save(true, true)">確認修改</button></div>
      </section>

      <section v-if="dissolved" class="uf-panel" role="alertdialog" aria-label="統一編號歇業提醒" data-testid="uf-dissolved">
        <strong data-testid="uf-dissolved-message">{{ TAX_DISSOLVED_MESSAGE }}</strong>
        <p>統一編號：{{ dissolved.tax_id }}</p>
        <TaxRegistryHint v-if="dissolved.lookup" :state="{ phase: 'done', lookup: dissolved.lookup, ban: dissolved.tax_id }" testid="uf-dissolved-hint" />
        <p v-else-if="dissolved.summary">{{ dissolved.summary }}</p>
        <label class="uf-check"><input v-model="dissolvedAck" type="checkbox" data-testid="uf-dissolved-ack" /> {{ TAX_ACK_LABEL }}</label>
        <div class="uf-row"><button type="button" data-testid="uf-dissolved-back" :disabled="busy" @click="dissolved = null; dissolvedAck = false">返回修改</button><button type="button" class="primary" data-testid="uf-dissolved-ok" :disabled="busy || !dissolvedAck" @click="confirmDissolved">我已評估，仍要儲存</button></div>
      </section>

      <div class="dialog-actions">
        <button type="button" data-testid="uf-cancel" :disabled="busy" @click="emit('close')">取消</button>
        <button type="submit" class="primary" data-testid="uf-save" :disabled="busy || !!anomaly || !!paidConfirm || periodLong || !!dissolved">{{ busy ? "儲存中…" : isNew ? "儲存" : "儲存變更" }}</button>
      </div>
    </form>
  </Modal>
</template>

<style scoped>
.uf { display: grid; gap: 12px; min-width: 0; }
.uf-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
.uf-grid label { display: grid; gap: 4px; min-width: 0; align-content: start; }
.uf-grid .wide { grid-column: 1 / -1; }
.uf-panel { border: 1px solid #d9a3a0; border-radius: 8px; background: var(--soft); padding: 10px 14px; display: grid; gap: 6px; }
.uf-panel p { margin: 0; }
.uf-samples { margin: 0; padding-left: 18px; }
.uf-combo { position: relative; }
.uf-ident-list { position: absolute; left: 0; right: 0; top: 100%; z-index: 20; margin: 2px 0 0; padding: 4px; list-style: none; max-height: 240px; overflow-y: auto; background: var(--surface, #fff); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.14); }
.uf-ident-list li { display: grid; gap: 1px; padding: 8px 10px; min-height: 44px; border-radius: 6px; cursor: pointer; align-content: center; }
.uf-ident-list li:hover { background: var(--soft); }
.uf-ident-list small { color: var(--muted); }
.warn { color: #b3261e; font-weight: 600; }
.uf-inline-btn { margin-left: 8px; min-height: 32px; font-weight: 400; }
.uf-check { display: flex !important; grid-auto-flow: column; align-items: center; gap: 8px; min-height: 36px; }
.uf-row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }
@media (max-width: 700px) {
  .uf-grid { grid-template-columns: minmax(0, 1fr); }
  .dialog-actions button, .uf-row button { min-height: 44px; }
}
</style>
