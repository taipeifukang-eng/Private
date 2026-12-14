<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { api, ApiError } from "../../api";
import GaShell from "./GaShell.vue";
import LineDimsFields from "./LineDimsFields.vue";
import PaidFields from "./PaidFields.vue";
import Modal from "../Modal.vue";
import { openGaPage, useGaGuard } from "../../lib/ga";
import { loadDims } from "../../lib/ga-dims";
import { fmtTime } from "../../lib/ga-inventory-stock";
import {
  EVENT_LABELS, PAID_BACKDATE_DAYS, PR_STATUSES, PAY_METHOD_LABELS, PR_ACTION_LABELS, PR_STATUS_CLASS, PR_STATUS_LABELS, availableActions, bankText, dateText, errorCodeOf, errorText, isEditable, money, newKey,
  paidDateProblem, paidDateRange, voidReasonRequired, missingDimensionLines, missingDimensionsMessage, type PaymentRequest, type PrAction, type UsageUnitType, type UtilityAbilities, type WoPayLine,
} from "../../lib/ga-payments";
import { taipeiToday } from "../../lib/ga-invoices";
import { groupClaimRows, type ClaimableFee, type PreviewGroup, workOrderCostErrorMessage } from "../../lib/ga-work-order-costs";
import { LEGACY_LOCK_HINT, WORK_ORDER_SOURCE_LABEL } from "../../../../lib/workspace/general-affairs/work-order-cost-rules";
import { buyerBlankLabel, selectableCompanies, type BuyerCompany } from "../../../../lib/workspace/general-affairs/buyer-company-rules";
import { useWorkspace, type WorkTab } from "../../stores";

// 第二批 F 組：請款第三種來源「工單維修費」（獨立元件，不塞進採購請款頁）。
// 建立：挑「已完成、有實際金額、非舊工單、尚未被請款單占用」的工單費用 → 依「廠商＋買受人」自動分組預覽（沿用水電拆單做法）→ 每列選使用單位與費用類別（預設工單門市與「維修」）→ 一個交易建立多張草稿。
//   買受人預設帶該門市的預設買受人，找不到就帶公司預設，預覽時可手動改（改成相同的兩組會合併成一張）；送簽時抬頭凍結。
// 既有工單請款單：沿用六狀態（草稿→待送簽→已送財會→已付款，可退回補件、補完送回待送簽、作廢）。同一筆費用不能重複請款，作廢才釋放（退回補件仍占用）；
//   草稿與退回補件期間費用金額被改了，要按「重新帶入」，不然送簽會被金額快照比對擋下。
// 狀態一律用規則檔的常數，不寫字面值
const S = Object.fromEntries(PR_STATUSES.map((x) => [x, x])) as { [K in (typeof PR_STATUSES)[number]]: K };
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const work = useWorkspace();
const prId = computed(() => props.tab.recordId || "");
const creating = computed(() => !prId.value);
const loading = ref(true);
const error = ref("");
const saved = ref("");
const companies = ref<BuyerCompany[]>([]);
const activeCompanies = computed(() => companies.value.filter((c) => c.is_active));
const createKey = ref(newKey());

// ---------------------------------------------------------------- 建立：挑費用
const fees = ref<ClaimableFee[]>([]);
const legacyLocked = ref(0);
const costMissing = ref(0);
const q = ref("");
const selected = ref<Set<string>>(new Set());
const canClaim = ref(true);
const claimMsg = ref("");
const selectedFees = computed(() => fees.value.filter((f) => selected.value.has(f.fee_id)));
const selectedTotal = computed(() => selectedFees.value.reduce((s, f) => s + Number(f.amount_total || 0), 0));
const vendorGroups = computed(() => groupClaimRows(selectedFees.value.map((f) => ({ ...f, buyer_company_id: null }))));
async function loadFees() {
  error.value = "";
  try {
    const qs = new URLSearchParams();
    if (q.value.trim()) qs.set("q", q.value.trim());
    const res = await api<{ data: ClaimableFee[]; legacy_locked_count: number; cost_missing_count: number }>("general-affairs/work-order-costs/claimable?" + qs);
    fees.value = res.data;
    legacyLocked.value = res.legacy_locked_count;
    costMissing.value = res.cost_missing_count;
    selected.value = new Set([...selected.value].filter((id) => res.data.some((f) => f.fee_id === id)));
    canClaim.value = true;
  } catch (e) {
    fees.value = [];
    if (e instanceof ApiError && e.status === 403) { canClaim.value = false; claimMsg.value = e.message; } else error.value = errorText(e);
  }
}
function toggle(id: string) {
  const s = new Set(selected.value);
  if (s.has(id)) s.delete(id); else s.add(id);
  selected.value = s;
  preview.value = null;
}
const allOn = computed(() => fees.value.length > 0 && fees.value.every((f) => selected.value.has(f.fee_id)));
function toggleAll() { selected.value = allOn.value ? new Set() : new Set(fees.value.map((f) => f.fee_id)); preview.value = null; }

// ---------------------------------------------------------------- 建立：預覽分組、選使用單位與費用類別
type Dims = { usage_unit_type: UsageUnitType | null; usage_unit_id: string | null; usage_note: string | null; expense_category_id: string | null };
type PGroup = PreviewGroup & { buyerId: string; expectedPayDate: string; notes: string };
const preview = ref<PGroup[] | null>(null);
const dims = reactive<Record<string, Dims>>({});
const busy = ref(false);
const createdBatch = ref<PaymentRequest[] | null>(null);
async function doPreview() {
  if (busy.value) return;
  error.value = "";
  if (!selected.value.size) { error.value = "請至少選擇一筆工單費用。"; return; }
  busy.value = true;
  try {
    const res = await api<{ data: { groups: PreviewGroup[] } }>("general-affairs/work-order-costs/payment-preview", { method: "POST", body: JSON.stringify({ fee_ids: [...selected.value] }) });
    preview.value = res.data.groups.map((g) => ({ ...g, buyerId: g.buyer_company_id || "", expectedPayDate: "", notes: "" }));
    for (const g of res.data.groups) for (const l of g.lines) dims[l.fee_id] = { usage_unit_type: l.default_unit_type, usage_unit_id: l.default_unit_id, usage_note: null, expense_category_id: l.default_category_id };
  } catch (e) {
    error.value = workOrderCostErrorMessage(errorCodeOf(e), errorText(e));
  } finally {
    busy.value = false;
  }
}
const mergedHint = computed(() => {
  if (!preview.value) return "";
  const seen = new Map<string, number>();
  for (const g of preview.value) { const k = `${g.vendor_id}|${g.buyerId}`; seen.set(k, (seen.get(k) || 0) + 1); }
  return [...seen.values()].some((n) => n > 1) ? "有兩組的廠商與買受人相同，建立時會合併成一張請款單。" : "";
});
const previewMissing = computed(() => {
  if (!preview.value) return [] as string[];
  const out: string[] = [];
  for (const g of preview.value) for (const l of g.lines) { const d = dims[l.fee_id]; if (!d?.usage_unit_id || !d?.expense_category_id) out.push(`${l.wo_no} ${l.item_name}`); }
  return out;
});
async function doCreate() {
  if (busy.value || !preview.value) return;
  error.value = "";
  if (previewMissing.value.length) { error.value = `還有 ${previewMissing.value.length} 列沒選使用單位或費用類別：${previewMissing.value.slice(0, 3).join("、")}${previewMissing.value.length > 3 ? " 等" : ""}`; return; }
  busy.value = true;
  try {
    const groups = preview.value.map((g) => ({
      vendor_id: g.vendor_id, buyer_company_id: g.buyerId || null, ...(g.expectedPayDate ? { expected_pay_date: g.expectedPayDate } : {}), ...(g.notes.trim() ? { notes: g.notes.trim() } : {}),
      lines: g.lines.map((l) => ({ fee_id: l.fee_id, ...dims[l.fee_id] })),
    }));
    const res = await api<{ data: { count: number; requests: PaymentRequest[] } }>("general-affairs/work-order-costs/payment-create", { method: "POST", body: JSON.stringify({ groups, idempotency_key: createKey.value }) });
    props.tab.dirty = false;
    if (res.data.count === 1 && res.data.requests[0]) { openGaPage("ga-payment-request-edit", res.data.requests[0].id); work.remove([props.tab.id]); } else createdBatch.value = res.data.requests;
  } catch (e) {
    error.value = workOrderCostErrorMessage(errorCodeOf(e), errorText(e));
    if (["FEE_CLAIMED", "WO_NOT_COMPLETED", "WO_LEGACY_LOCKED", "OVER_QUOTE_REASON_REQUIRED"].includes(errorCodeOf(e))) { preview.value = null; await loadFees(); }
  } finally {
    busy.value = false;
  }
}

// ---------------------------------------------------------------- 既有請款單
const pr = ref<PaymentRequest | null>(null);
const abilities = ref<UtilityAbilities | null>(null);
const canManage = computed(() => !!abilities.value?.canManage && !!abilities.value?.wo?.canClaim);
const status = computed(() => pr.value?.status ?? "DRAFT");
const editing = computed(() => !!pr.value && canManage.value && isEditable(status.value));
const actions = computed(() => (pr.value ? availableActions(status.value, !!abilities.value?.canManage) : []));
const lines = computed<WoPayLine[]>(() => (pr.value?.wo_lines || []).filter((l) => l.active !== false));
const masked = computed(() => !!pr.value?.wo_lines_masked);
const changedLines = computed(() => lines.value.filter((l) => l.fee_changed));
const dimEdits = ref<Record<string, Dims>>({});
const dimOf = (l: WoPayLine, f: keyof Dims) => (dimEdits.value[l.id] ? dimEdits.value[l.id][f] : (l as unknown as Record<string, unknown>)[f]) as never;
const dimMissing = computed(() => missingDimensionLines(lines.value.map((l) => ({ line_no: l.line_no, usage_unit_id: dimOf(l, "usage_unit_id"), expense_category_id: dimOf(l, "expense_category_id") }))));
const fillMode = computed(() => !!pr.value && !!abilities.value?.canManage && !editing.value && actions.value.includes("set_dimensions") && lines.value.some((l) => !l.usage_unit_id || !l.expense_category_id));
const buyerId = ref("");
const expectedPay = ref("");
const notes = ref("");
const buyerText = computed(() => (pr.value?.buyer_title_snapshot ? `${pr.value.buyer_title_snapshot}${pr.value.buyer_tax_id_snapshot ? "（" + pr.value.buyer_tax_id_snapshot + "）" : ""}` : ""));
function fillFrom(r: PaymentRequest) {
  pr.value = r;
  buyerId.value = r.buyer_company_id || "";
  expectedPay.value = r.expected_pay_date ? dateText(r.expected_pay_date) : "";
  notes.value = r.notes || "";
  props.tab.title = r.pr_no;
}
async function loadRequest() {
  const res = await api<{ data: PaymentRequest; permissions: UtilityAbilities }>(`general-affairs/payment-requests/${prId.value}`);
  abilities.value = res.permissions;
  fillFrom(res.data);
}
const dirty = () => { props.tab.dirty = true; };
function setDim(l: WoPayLine, v: Dims) { dimEdits.value = { ...dimEdits.value, [l.id]: v }; if (editing.value) dirty(); }
async function patch(body: Record<string, unknown>, msg: string) {
  if (!pr.value || busy.value) return;
  busy.value = true; error.value = ""; saved.value = "";
  try {
    const res = await api<{ data: PaymentRequest }>(`general-affairs/payment-requests/${pr.value.id}`, { method: "PATCH", body: JSON.stringify({ ...body, expected_updated_at: pr.value.updated_at }) });
    fillFrom(res.data);
    dimEdits.value = {};
    props.tab.dirty = false;
    saved.value = msg;
  } catch (e) {
    error.value = workOrderCostErrorMessage(errorCodeOf(e), errorText(e));
    if (errorCodeOf(e) === "STALE") await loadRequest().catch(() => {});
  } finally {
    busy.value = false;
  }
}
const saveInfo = () => patch({ expected_pay_date: expectedPay.value || null, notes: notes.value.trim() || null, ...(buyerId.value && buyerId.value !== pr.value?.buyer_company_id ? { buyer_company_id: buyerId.value } : {}) }, "已儲存。");
const refresh = () => patch({ refresh: true }, "已重新帶入費用目前的金額。");
async function saveDims(locked: boolean) {
  if (!pr.value || busy.value) return;
  const payload = Object.entries(dimEdits.value).map(([line_id, v]) => ({ line_id, ...v }));
  if (!payload.length) { error.value = "請先選好要設定的使用單位或費用類別。"; return; }
  if (!locked) return patch({ dims: payload }, "已儲存使用單位與費用類別。");
  busy.value = true; error.value = ""; saved.value = "";
  try {
    const res = await api<{ data: PaymentRequest }>(`general-affairs/payment-requests/${pr.value.id}/actions`, { method: "POST", body: JSON.stringify({ action: "set_dimensions", lines: payload, expected_updated_at: pr.value.updated_at, idempotency_key: newKey() }) });
    fillFrom(res.data); dimEdits.value = {}; saved.value = "已補填使用單位與費用類別。";
  } catch (e) { error.value = errorText(e); } finally { busy.value = false; }
}

// 動作
const acting = ref<PrAction | null>(null);
const actReason = ref("");
const actMethod = ref("TRANSFER");
const actDate = ref(taipeiToday());
const actRef = ref("");
const actCard = ref("");
const actPlatform = ref("");
const actError = ref("");
const actKey = ref(newKey());
const createdDay = computed(() => (pr.value?.created_at ? taipeiToday(new Date(pr.value.created_at)) : taipeiToday()));
const paidRange = computed(() => paidDateRange(createdDay.value, taipeiToday()));
const reasonNeeded = computed(() => acting.value === "return" || acting.value === "note" || (acting.value === "void" && voidReasonRequired(status.value)));
function ask(a: PrAction) {
  if ((a === "submit" || a === "resubmit") && dimMissing.value.length) { error.value = missingDimensionsMessage(dimMissing.value); return; }
  if ((a === "submit" || a === "resubmit") && Object.keys(dimEdits.value).length) { error.value = "使用單位或費用類別有修改還沒儲存，請先按「儲存使用單位與費用類別」。"; return; }
  if ((a === "submit" || a === "resubmit") && changedLines.value.length) { error.value = `有 ${changedLines.value.length} 筆費用的金額已被修改，請先按「重新帶入」再送出。`; return; }
  error.value = ""; saved.value = "";
  acting.value = a; actReason.value = ""; actRef.value = ""; actCard.value = ""; actPlatform.value = ""; actError.value = ""; actDate.value = taipeiToday(); actMethod.value = "TRANSFER"; actKey.value = newKey();
}
async function confirmAct() {
  if (!acting.value || !pr.value || busy.value) return;
  actError.value = "";
  const a = acting.value;
  const body: Record<string, unknown> = { action: a, expected_updated_at: pr.value.updated_at, idempotency_key: actKey.value };
  if (a === "return" || a === "void") body.reason = actReason.value.trim() || null;
  if (a === "note") body.note = actReason.value.trim() || null;
  if (a === "mark_paid") {
    body.pay_method = actMethod.value; body.paid_date = actDate.value || null; body.paid_ref = actRef.value.trim() || null;
    if (actMethod.value === "CREDIT_CARD" && actCard.value.trim()) body.card_last4 = actCard.value.trim();
    if (actMethod.value === "ONLINE_PLATFORM" && actPlatform.value.trim()) body.platform = actPlatform.value.trim();
    const prob = paidDateProblem(actDate.value, createdDay.value, taipeiToday());
    if (prob) { actError.value = prob; return; }
  }
  if (reasonNeeded.value && !actReason.value.trim()) { actError.value = a === "note" ? "請填寫備註內容。" : a === "return" ? "退回補件必須填寫原因，才能讓承辦人知道要補什麼。" : "已送簽、已送財會、退回補件或已付款的請款單作廢必須填寫原因。"; return; }
  busy.value = true;
  try {
    const res = await api<{ data: PaymentRequest }>(`general-affairs/payment-requests/${pr.value.id}/actions`, { method: "POST", body: JSON.stringify(body) });
    fillFrom(res.data);
    acting.value = null;
    saved.value = `已${PR_ACTION_LABELS[a]}。`;
  } catch (e) {
    const code = errorCodeOf(e);
    const msg = workOrderCostErrorMessage(code, errorText(e));
    if (["FEE_CHANGED", "WO_NOT_COMPLETED", "WO_LEGACY_LOCKED", "OVER_QUOTE_REASON_REQUIRED", "FEE_NOT_FOUND", "DIMENSION_REQUIRED"].includes(code)) { acting.value = null; error.value = msg; await loadRequest().catch(() => {}); } else actError.value = msg;
    if (code === "STALE") await loadRequest().catch(() => {});
  } finally {
    busy.value = false;
  }
}
const printPage = () => pr.value && openGaPage("ga-payment-request-print", pr.value.id, { layout: "paper" });
const printDetailPage = () => pr.value && openGaPage("ga-payment-request-print", pr.value.id, { layout: "detail" });
const backToList = () => { openGaPage("ga-payment-requests"); work.remove([props.tab.id]); };
const openWo = (l: WoPayLine) => openGaPage("ga-work-orders", undefined, { workOrderId: l.wo_id });

onMounted(async () => {
  if (!allowed.value) { loading.value = false; return; }
  void loadDims();
  try {
    companies.value = (await api<{ data: BuyerCompany[] }>("general-affairs/buyer-companies").catch(() => ({ data: [] as BuyerCompany[] }))).data;
    if (prId.value) await loadRequest(); else await loadFees();
  } catch (e) {
    error.value = errorText(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 作業管理</p>
      <h1>{{ creating ? "建立工單維修費請款單" : pr ? `請款單 ${pr.pr_no}` : "請款單" }}<span v-if="pr" class="st" :class="PR_STATUS_CLASS[pr.status]" data-testid="wp-status">{{ PR_STATUS_LABELS[pr.status] }}</span><span class="src" data-testid="wp-source">{{ WORK_ORDER_SOURCE_LABEL }}</span></h1>
      <p v-if="creating" class="muted" data-testid="wp-subtitle">只列「已完成（門市確認或總務強制結案）、有實際金額、尚未請款」的工單費用。同一廠商＋同一買受人才會合併成一張請款單；同一筆費用不能重複請款。上線前已完成的舊工單只能補金額供統計，不能轉請款。</p>
      <p v-else-if="pr" class="muted" data-testid="wp-subtitle">{{ pr.status === S.DRAFT ? "草稿可以重新帶入費用、補選使用單位與費用類別後送簽；送簽後內容鎖定，要改請先退回補件。" : pr.status === S.PENDING_SIGN ? "待送簽：內容已鎖定；紙本送到財會後按「送財會」，有問題可「退回補件」。" : pr.status === S.SENT_TO_FINANCE ? "已送財會，等待付款；付款後按「標記已付款」，有問題可「退回補件」。" : pr.status === S.RETURNED ? "退回補件：這些費用仍被這張請款單占用，補完後按「補完送回待送簽」。" : pr.status === S.PAID ? "已付款，內容已鎖定，只能加備註、補填分類或作廢。" : "已作廢，工單費用已釋放，可以重新請款。" }}</p>
    </div>
    <div class="head-actions">
      <button v-if="pr" type="button" data-testid="wp-print" @click="printPage">列印請款單</button>
      <button v-if="pr" type="button" data-testid="wp-print-detail" @click="printDetailPage">列印明細版</button>
      <button type="button" data-testid="wp-back" @click="backToList">回請款單清單</button>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '作業管理', '請款單']">
    <p v-if="loading" role="status">載入中…</p>
    <p v-if="error" class="notice error pre" role="alert" data-testid="wp-error">{{ error }}</p>
    <p v-if="saved" class="notice success" role="status" data-testid="wp-saved">{{ saved }}</p>

    <!-- ===== 建立 ===== -->
    <template v-if="creating && !loading">
      <p v-if="!canClaim" class="notice" role="status" data-testid="wp-need-perm">{{ claimMsg || "沒有把工單費用轉成請款單的權限（需要看工單維修金額與請款管理兩個權限）。" }}</p>
      <section v-if="canClaim && !createdBatch" class="box" data-testid="wp-pick">
        <h2>1. 選工單費用</h2>
        <div class="tools">
          <label class="grow">搜尋<input v-model="q" type="search" placeholder="工單編號、標題、廠商、項目" data-testid="wp-search" @keyup.enter="loadFees" /></label>
          <button type="button" data-testid="wp-search-btn" @click="loadFees">搜尋</button>
        </div>
        <p v-if="legacyLocked" class="muted small" data-testid="wp-legacy-note">另有 {{ legacyLocked }} 張上線前已完成的舊工單有金額：{{ LEGACY_LOCK_HINT }}。</p>
        <p v-if="costMissing" class="muted small" data-testid="wp-missing-note">另有 {{ costMissing }} 張已完成的工單還沒填實際金額（待補金額），補完才可轉請款。</p>
        <div v-if="fees.length" class="table-scroll">
          <table class="tbl" data-testid="wp-fees">
            <thead><tr><th><input type="checkbox" :checked="allOn" aria-label="全選" data-testid="wp-all" @change="toggleAll" /></th><th>工單</th><th>門市</th><th>廠商</th><th>項目</th><th class="r">總額</th></tr></thead>
            <tbody>
              <tr v-for="f in fees" :key="f.fee_id" data-testid="wp-fee">
                <td data-label="選"><input type="checkbox" :checked="selected.has(f.fee_id)" :aria-label="'選擇 ' + f.wo_no + ' ' + f.item_name" data-testid="wp-check" @change="toggle(f.fee_id)" /></td>
                <td data-label="工單"><strong>{{ f.wo_no }}</strong><small class="sub">{{ f.title }}</small></td>
                <td data-label="門市">{{ f.store_label }}<span v-if="f.store_closed" class="tag"> 已閉店</span></td>
                <td data-label="廠商">{{ f.vendor_name || "—" }}</td>
                <td data-label="項目">{{ f.item_name }}</td>
                <td data-label="總額" class="r">{{ money(f.amount_total) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else-if="!error" class="muted" data-testid="wp-empty">目前沒有可以請款的工單費用。</p>
        <p v-if="selected.size" class="sum" data-testid="wp-sum">已選 {{ selected.size }} 筆，合計 {{ money(selectedTotal) }}；依廠商會分成 {{ vendorGroups.length }} 組（買受人不同還會再分）。</p>
        <button type="button" class="primary" :disabled="busy || !selected.size" data-testid="wp-preview" @click="doPreview">預覽請款單（依廠商＋買受人分組）</button>
      </section>

      <section v-if="preview && !createdBatch" class="box" data-testid="wp-preview-box">
        <h2>2. 確認分組、使用單位與費用類別</h2>
        <p class="notice" role="status" data-testid="wp-will-create">按「建立草稿」後會產生 {{ new Set(preview.map((g) => g.vendor_id + "|" + g.buyerId)).size }} 張請款單草稿。使用單位預設是工單的門市，費用類別預設「維修」，可以改（總部維修可改選部門）。</p>
        <p v-if="mergedHint" class="notice" role="status" data-testid="wp-merged">{{ mergedHint }}</p>
        <article v-for="(g, gi) in preview" :key="g.vendor_id + gi" class="grp" data-testid="wp-group">
          <h3>{{ g.vendor_name || "廠商" }}　<span class="muted">{{ g.fee_count }} 筆，{{ money(g.amount_total) }}</span></h3>
          <label>買受人（請款單抬頭）
            <select v-model="g.buyerId" :data-testid="'wp-buyer-' + gi">
              <option value="" data-testid="wp-buyer-blank">{{ buyerBlankLabel(companies) }}</option>
              <option v-for="c in activeCompanies" :key="c.id" :value="c.id">{{ c.name }}（{{ c.tax_id }}）{{ c.is_default ? "　公司預設" : "" }}</option>
            </select>
            <small class="muted">{{ g.buyer_from_store ? "依門市預設買受人帶入" : "這些門市沒有設定預設買受人，帶公司預設" }}；送簽時抬頭凍結。</small>
          </label>
          <ul class="lines">
            <li v-for="l in g.lines" :key="l.fee_id" data-testid="wp-line">
              <p><strong>{{ l.wo_no }}</strong>　{{ l.item_name }}　<span class="muted">{{ l.store_label }}</span>　<strong>{{ money(l.amount_total) }}</strong></p>
              <LineDimsFields :unit-type="dims[l.fee_id]?.usage_unit_type" :unit-id="dims[l.fee_id]?.usage_unit_id" :unit-label="l.default_unit_label" :note="dims[l.fee_id]?.usage_note" :category-id="dims[l.fee_id]?.expense_category_id" required :test-prefix="'wp-l' + l.fee_id.slice(0, 6)" @change="(v) => (dims[l.fee_id] = v)" />
            </li>
          </ul>
          <div class="two"><label>預計付款日（選填）<input v-model="g.expectedPayDate" type="date" /></label><label>備註（選填）<input v-model="g.notes" maxlength="500" /></label></div>
        </article>
        <button type="button" class="primary" :disabled="busy" data-testid="wp-create" @click="doCreate">{{ busy ? "建立中…" : "建立草稿請款單" }}</button>
      </section>

      <section v-if="createdBatch" class="box" data-testid="wp-batch">
        <h2>已建立 {{ createdBatch.length }} 張請款單草稿</h2>
        <ul class="lines"><li v-for="r in createdBatch" :key="r.id" data-testid="wp-batch-item"><button type="button" class="link" @click="openGaPage('ga-payment-request-edit', r.id)">{{ r.pr_no }}</button>　{{ r.vendor_name_snapshot }}　{{ money(r.amount_total) }}</li></ul>
      </section>
    </template>

    <!-- ===== 既有請款單 ===== -->
    <template v-if="!creating && pr && !loading">
      <p v-if="pr.status === S.RETURNED" class="notice warn" role="status" data-testid="wp-returned">退回補件原因：{{ pr.return_reason || pr.last_return_reason || "（未填）" }}。補完內容後按「補完送回待送簽」，系統會重新比對費用金額。</p>
      <p v-if="pr.status === S.VOID" class="notice" role="status" data-testid="wp-void">已作廢（{{ fmtTime(pr.voided_at) }}，{{ pr.voided_by_name || "—" }}）：{{ pr.void_reason || "未填原因" }}。工單費用已釋放，可以重新請款。</p>
      <section class="box" data-testid="wp-info">
        <h2>基本資料</h2>
        <p>廠商：<strong data-testid="wp-vendor">{{ pr.vendor_name_snapshot || "—" }}</strong>　合計 <strong data-testid="wp-total">{{ money(pr.amount_total) }}</strong>（未稅 {{ money(pr.amount_untaxed) }}、稅額 {{ money(pr.tax_amount) }}）</p>
        <p v-if="buyerText" data-testid="wp-buyer-text">買受人抬頭：{{ buyerText }}（已凍結）</p>
        <p v-if="pr.split_siblings?.length" data-testid="wp-siblings">同批建立的其他請款單：<template v-for="(s, i) in pr.split_siblings" :key="s.id"><template v-if="i">、</template><button type="button" class="link" @click="openGaPage('ga-payment-request-edit', s.id)">{{ s.pr_no }}（{{ s.buyer_name || "—" }}，{{ money(s.amount_total) }}）</button></template></p>
        <p v-if="pr.vendor_masked" class="muted">廠商統編與銀行帳號屬帳務機密，你沒有廠商查看權限，不顯示。</p>
        <p v-else class="muted" data-testid="wp-bank">統一編號 {{ pr.vendor_tax_id_snapshot || "—" }}；收款帳號（建立時快照）：{{ bankText(pr.bank_snapshot) || "廠商未填寫銀行資料" }}</p>
        <p class="muted">建立 {{ pr.created_by_name || "—" }} {{ fmtTime(pr.created_at) }}<template v-if="pr.sent_finance_at">；送財會 {{ pr.sent_finance_by_name || "—" }} {{ fmtTime(pr.sent_finance_at) }}</template><template v-if="pr.paid_at">；付款 {{ pr.paid_by_name || "—" }} {{ fmtTime(pr.paid_at) }}</template></p>
        <p v-if="pr.status === S.PAID" data-testid="wp-paid">付款方式 {{ PAY_METHOD_LABELS[pr.pay_method as keyof typeof PAY_METHOD_LABELS] || pr.pay_method }}，付款日 {{ dateText(pr.paid_date) }}<template v-if="pr.paid_ref">，參考號 {{ pr.paid_ref }}</template></p>
        <div class="two">
          <label v-if="editing">買受人（草稿與退回補件可改）
            <select v-model="buyerId" data-testid="wp-edit-buyer" @change="dirty"><option value="">{{ buyerBlankLabel(companies) }}</option><option v-for="c in selectableCompanies(companies, buyerId)" :key="c.id" :value="c.id">{{ c.name }}（{{ c.tax_id }}）</option></select>
          </label>
          <label>預計付款日<input v-model="expectedPay" type="date" :disabled="!editing" data-testid="wp-pay-date" @input="dirty" /></label>
          <label>備註<input v-model="notes" maxlength="500" :disabled="!editing" data-testid="wp-notes" @input="dirty" /></label>
        </div>
        <button v-if="editing" type="button" :disabled="busy" data-testid="wp-save-info" @click="saveInfo">儲存</button>
      </section>

      <section class="box" data-testid="wp-lines-box">
        <h2>工單費用明細</h2>
        <p v-if="masked" class="notice" role="status" data-testid="wp-masked">明細需要「看工單維修金額」權限（目前只看得到筆數 {{ pr.line_count ?? 0 }} 筆與合計）。</p>
        <p v-if="changedLines.length && !masked" class="notice warn" role="alert" data-testid="wp-changed">有 {{ changedLines.length }} 筆費用的金額在請款後被修改了（請款單與費用不一致）。<button v-if="editing" type="button" :disabled="busy" data-testid="wp-refresh" @click="refresh">重新帶入費用目前的金額</button><template v-else>（請款單內容已鎖定；要更正請先退回補件。）</template></p>
        <div v-if="lines.length" class="table-scroll">
          <table class="tbl" data-testid="wp-wo-lines">
            <thead><tr><th>#</th><th>工單</th><th>項目</th><th class="r">未稅</th><th class="r">稅額</th><th class="r">請款金額</th><th>使用單位／費用類別</th></tr></thead>
            <tbody>
              <tr v-for="l in lines" :key="l.id" data-testid="wp-wo-line">
                <td data-label="#">{{ l.line_no }}</td>
                <td data-label="工單"><button type="button" class="link" data-testid="wp-open-wo" @click="openWo(l)">{{ l.wo_no }}</button><small class="sub">{{ l.wo_title }}</small></td>
                <td data-label="項目">{{ l.item_name }}</td>
                <td data-label="未稅" class="r">{{ money(l.claim_untaxed) }}</td><td data-label="稅額" class="r">{{ money(l.claim_tax) }}</td>
                <td data-label="請款金額" class="r"><strong>{{ money(l.claim_total) }}</strong><small v-if="l.fee_changed" class="chg" data-testid="wp-fee-changed">費用現在是 {{ money(l.fee_total ?? 0) }}</small></td>
                <td data-label="使用單位／費用類別">
                  <LineDimsFields :unit-type="dimOf(l, 'usage_unit_type')" :unit-id="dimOf(l, 'usage_unit_id')" :unit-label="l.usage_unit_label" :note="dimOf(l, 'usage_note')" :category-id="dimOf(l, 'expense_category_id')" :category-name="l.expense_category_name"
                    :disabled="!(editing || fillMode)" :required="editing" :test-prefix="'wp-ln' + l.line_no" @change="(v) => setDim(l, v)" />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="editing || fillMode" class="row"><button type="button" :disabled="busy || !Object.keys(dimEdits).length" data-testid="wp-save-dims" @click="saveDims(fillMode)">{{ fillMode ? "補填使用單位與費用類別" : "儲存使用單位與費用類別" }}</button></div>
      </section>

      <section v-if="canManage || abilities?.canManage" class="box" data-testid="wp-actions-box">
        <h2>動作</h2>
        <div class="row">
          <button v-for="a in actions.filter((x) => x !== 'refresh_bank' && x !== 'set_dimensions')" :key="a" type="button" :class="a === 'void' ? 'danger' : 'primary'" :disabled="busy" :data-testid="'wp-act-' + a" @click="ask(a)">{{ PR_ACTION_LABELS[a] }}</button>
          <button v-if="actions.includes('refresh_bank')" type="button" :disabled="busy" data-testid="wp-act-refresh-bank" @click="ask('refresh_bank')">重抓廠商帳號</button>
        </div>
        <p v-if="!actions.length" class="muted">這張請款單目前沒有可以做的動作。</p>
      </section>

      <section class="box" data-testid="wp-events-box">
        <h2>操作紀錄</h2>
        <ol class="events" data-testid="wp-events"><li v-for="e in pr.events || []" :key="e.id"><strong>{{ EVENT_LABELS[e.event_type] || e.event_type }}</strong>　<span class="muted">{{ fmtTime(e.created_at) }}　{{ e.actor_name || "—" }}</span><template v-if="e.reason">　{{ e.reason }}</template></li></ol>
      </section>
    </template>

    <Modal v-if="acting && pr" :title="PR_ACTION_LABELS[acting]" :busy="busy" @cancel="acting = null">
      <form class="actform" novalidate :data-testid="'wp-form-' + acting" @submit.prevent="confirmAct">
        <template v-if="acting === 'mark_paid'">
          <PaidFields v-model:method="actMethod" v-model:card="actCard" v-model:platform="actPlatform" />
          <label>付款日期<input v-model="actDate" type="date" :min="paidRange.min" :max="paidRange.max" data-testid="act-date" /><small class="muted">可補登最多 {{ PAID_BACKDATE_DAYS }} 天前（不能是未來）。</small></label>
          <label>付款參考號（選填）<input v-model="actRef" maxlength="60" data-testid="act-ref" /></label>
        </template>
        <label v-else-if="reasonNeeded || acting === 'void'">{{ acting === "note" ? "備註內容" : acting === "return" ? "退回補件原因（必填）" : "作廢原因" + (voidReasonRequired(status) ? "（必填）" : "（選填）") }}<textarea v-model="actReason" rows="3" maxlength="500" data-testid="act-reason" /></label>
        <p v-else class="muted">確定要{{ PR_ACTION_LABELS[acting] }}嗎？</p>
        <p v-if="acting === 'void'" class="muted">作廢後，這些工單費用會釋放，可以重新請款。</p>
        <p v-if="actError" class="field-error" role="alert" data-testid="wp-act-error">{{ actError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="acting = null">取消</button>
          <button type="submit" :class="acting === 'void' ? 'danger' : 'primary'" :disabled="busy" data-testid="wp-act-confirm">{{ busy ? "處理中…" : "確定" }}</button>
        </div>
      </form>
    </Modal>
  </GaShell>
</template>

<style scoped>
.head-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.box { display: grid; gap: 10px; border: 1px solid var(--line); border-radius: 10px; padding: 14px; margin-bottom: 14px; background: var(--surface); min-width: 0; }
.box h2 { margin: 0; font-size: 16px; }
.box p { margin: 0; overflow-wrap: anywhere; }
.small { font-size: 13px; }
.tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
.tools .grow { flex: 1 1 220px; }
.tools label { display: grid; gap: 4px; }
.tbl { width: 100%; border-collapse: collapse; }
.tbl th, .tbl td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
.tbl .r { text-align: right; white-space: nowrap; }
.sub { display: block; color: var(--muted); font-size: 12px; }
.chg { display: block; color: #8c1d18; font-size: 12px; }
.tag { display: inline-block; padding: 0 8px; border-radius: 8px; font-size: 12px; background: var(--soft); border: 1px solid var(--line); }
.sum { font-weight: 600; }
.src { display: inline-block; margin-left: 8px; padding: 1px 10px; border-radius: 10px; font-size: 12px; font-weight: 600; border: 1px solid var(--line); background: var(--soft); vertical-align: middle; }
.st { display: inline-block; margin-left: 8px; padding: 1px 10px; border-radius: 10px; font-size: 12px; font-weight: 600; border: 1px solid var(--line); background: var(--soft); vertical-align: middle; }
.grp { display: grid; gap: 10px; border: 1px solid var(--line); border-radius: 8px; padding: 10px; }
.grp h3 { margin: 0; font-size: 15px; }
.grp label, .actform label, .two label { display: grid; gap: 4px; }
.lines { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.lines li { display: grid; gap: 6px; border-top: 1px dashed var(--line); padding-top: 8px; }
.two { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; }
.events { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 14px; }
.actform { display: grid; gap: 10px; min-width: 0; }
.danger { color: #8c1d18; border-color: #e5a9a5; }
:root[data-theme="dark"] .danger, :root[data-theme="dark"] .chg { color: #f6b8b3; }
.link { background: none; border: 0; padding: 0; color: var(--primary); text-decoration: underline; cursor: pointer; min-height: 0; }
@media (max-width: 700px) {
  .tbl thead { display: none; }
  .tbl, .tbl tbody, .tbl tr, .tbl td { display: block; width: 100%; }
  .tbl tr { border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; margin-bottom: 8px; }
  .tbl td { border: 0; padding: 2px 0; text-align: left !important; }
  .tbl td[data-label]::before { content: attr(data-label) "　"; color: var(--muted); font-size: 12px; }
}
</style>
