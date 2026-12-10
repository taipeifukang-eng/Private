<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api, ApiError } from "../../api";
import Modal from "../Modal.vue";
import InventoryPicker from "./InventoryPicker.vue";
import CardIssuePrintSheet from "./CardIssuePrintSheet.vue";
import {
  labelStatusText, money, newKey, num, pickOldestCards, shortageHint,
  type CardIssue, type CardIssueRequestInfo, type IssueCard, type IssuePools, type RequestRow,
} from "../../lib/ga-requests";

// 需求單庫存出庫（Q18）：兩個分頁。
//  選卡出庫：每件都有設備卡的品號（01／02／06／07）只能選卡；選好卡後一次轉到需求單門市，產生出庫單號，可列印簽收。
//  數量出庫：沒有設備卡的料件（和 03／04／05 的數量庫存）照舊扣庫存。
// 出庫量不得超過剩餘需求量；料件要和需求單相同，替代品須填原因。同一個畫面開啟期間用同一個固定識別，連點或重送不會重複出庫。
const props = defineProps<{ request: RequestRow; canPurchase?: boolean }>();
const emit = defineEmits<{ close: []; done: []; purchase: [] }>();

const requestPartId = props.request.part?.id || "";
const partId = ref(requestPartId);
const useSubstitute = ref(false);
const substituteId = ref("");
const substitute = ref("");
const notes = ref("");
const pools = ref<IssuePools | null>(null);
const loadingPools = ref(true);
const tab = ref<"card" | "qty">("card");
const busy = ref(false);
const error = ref("");

const isSubstitute = computed(() => !!partId.value && !!requestPartId && partId.value !== requestPartId);
const cardOnly = computed(() => !!pools.value?.card_only);
const remaining = computed(() => pools.value?.remaining ?? null);
const unit = computed(() => pools.value?.requested_unit || props.request.desired_unit || "");
const partName = computed(() => pools.value?.part?.name || props.request.part?.name || "");

async function loadPools() {
  loadingPools.value = true;
  error.value = "";
  try {
    const res = await api<{ data: IssuePools }>(`general-affairs/requests/${props.request.id}/issue-pools?partId=${encodeURIComponent(partId.value)}`);
    pools.value = res.data;
    const cardCount = res.data.card_pools.reduce((n, p) => n + p.available, 0);
    tab.value = res.data.card_only || cardCount > 0 ? "card" : "qty";
    await loadCards();
  } catch (e) {
    pools.value = null;
    error.value = (e as Error).message;
  } finally {
    loadingPools.value = false;
  }
}
onMounted(() => void loadPools());

// 換品號（替代品）：重新取庫存來源，清掉選擇。
watch(partId, () => { selected.value = []; qtyLocation.value = ""; cardLocation.value = ""; if (partId.value) void loadPools(); });
watch(useSubstitute, (on) => { if (!on) { substituteId.value = ""; partId.value = requestPartId; substitute.value = ""; } });
watch(substituteId, (id) => { if (id) partId.value = id; });

// ---------------------------------------------------------------- 選卡出庫
const cards = ref<IssueCard[]>([]);
const cardLocation = ref("");
const loadingCards = ref(false);
const cardsTotal = ref(0);
const cardsTruncated = ref(false);
const selected = ref<string[]>([]);
const autoN = ref("");
const cardKey = ref(newKey());
// 第一期 A 組：沒有「看設備與財產購入／取得金額」權限時，資料庫不放 price_gross；沒有這個鍵就不顯示單價欄與表頭。
const showPrice = computed(() => cards.value.some((c) => Object.prototype.hasOwnProperty.call(c, "price_gross")));
const available = computed(() => cards.value.filter((c) => c.can_issue).length);
const totalAvailable = computed(() => (pools.value?.card_pools || []).reduce((n, p) => n + (cardLocation.value && p.location_id !== cardLocation.value ? 0 : p.available), 0));
const shortage = computed(() => shortageHint(totalAvailable.value, remaining.value));

async function loadCards() {
  if (!partId.value) return;
  loadingCards.value = true;
  try {
    const qs = new URLSearchParams({ partId: partId.value });
    if (cardLocation.value) qs.set("locationId", cardLocation.value);
    const res = await api<{ data: { cards: IssueCard[]; total: number; truncated: boolean } }>(`general-affairs/requests/${props.request.id}/card-issue?${qs}`);
    cards.value = res.data.cards || [];
    cardsTotal.value = res.data.total || 0;
    cardsTruncated.value = !!res.data.truncated;
    const ok = new Set(cards.value.filter((c) => c.can_issue).map((c) => c.id));
    selected.value = selected.value.filter((id) => ok.has(id));
    if (!autoN.value) autoN.value = String(Math.max(1, Math.min(Math.floor(remaining.value ?? 1) || 1, available.value || 1)));
  } catch (e) {
    cards.value = [];
    error.value = (e as Error).message;
  } finally {
    loadingCards.value = false;
  }
}
watch(cardLocation, () => { selected.value = []; void loadCards(); });
watch([selected, substitute, notes], () => { cardKey.value = newKey(); }, { deep: true });
function toggle(c: IssueCard) {
  if (!c.can_issue) return;
  selected.value = selected.value.includes(c.id) ? selected.value.filter((x) => x !== c.id) : [...selected.value, c.id];
}
function autoPick() {
  selected.value = pickOldestCards(cards.value, Number(autoN.value));
}
function clearPick() { selected.value = []; }

const result = ref<{ issue: CardIssue; request: CardIssueRequestInfo } | null>(null);
const resultNo = ref("");
const resultCount = ref(0);

async function submitCards() {
  if (busy.value) return;
  error.value = "";
  if (!selected.value.length) { error.value = "請先選擇要出庫的設備卡"; return; }
  if (isSubstitute.value && !substitute.value.trim()) { error.value = "出庫的料件和需求單的料件不同，請填寫替代原因"; return; }
  busy.value = true;
  try {
    const res = await api<{ data: any }>(`general-affairs/requests/${props.request.id}/card-issue`, {
      method: "POST",
      body: JSON.stringify({ equipment_ids: selected.value, substitute_reason: isSubstitute.value ? substitute.value.trim() : undefined, notes: notes.value.trim() || undefined, idempotency_key: cardKey.value }),
    });
    resultNo.value = res.data.issue_no;
    resultCount.value = res.data.card_count;
    // 取回完整出庫單（含建單人與時間）供列印；取不到不影響出庫結果。
    try {
      const doc = await api<{ data: { request: CardIssueRequestInfo; issues: CardIssue[] } }>(`general-affairs/requests/${props.request.id}/card-issues`);
      const hit = doc.data.issues.find((i) => i.issue_no === res.data.issue_no);
      if (hit) result.value = { issue: hit, request: doc.data.request };
    } catch { /* 之後可在需求單詳情重新列印 */ }
    if (!result.value) emit("done");
  } catch (e) {
    handleError(e, "card");
  } finally {
    busy.value = false;
  }
}

// ---------------------------------------------------------------- 數量出庫
const qtyLocation = ref("");
const quantity = ref(props.request.desired_quantity ? String(props.request.desired_quantity) : "");
const unitType = ref<"BASE" | "PURCHASE">("BASE");
const reason = ref("");
const qtyKey = ref(newKey());
const qtyPoolsView = computed(() => pools.value?.qty_pools || []);
watch([qtyLocation, partId, quantity, unitType, reason, notes, substitute], () => { qtyKey.value = newKey(); });

async function submitQty() {
  if (busy.value) return;
  error.value = "";
  const q = Number(quantity.value);
  if (!qtyLocation.value) { error.value = "請選擇出庫位置"; return; }
  if (!partId.value) { error.value = "請選擇料件"; return; }
  if (!Number.isFinite(q) || q <= 0) { error.value = "數量必須大於 0"; return; }
  if (isSubstitute.value && !substitute.value.trim()) { error.value = "出庫的料件和需求單的料件不同，請填寫替代原因"; return; }
  busy.value = true;
  try {
    await api(`general-affairs/requests/${props.request.id}/stock-issue`, {
      method: "POST",
      body: JSON.stringify({
        location_id: qtyLocation.value, part_id: partId.value, quantity: q, input_unit_type: unitType.value, reason: reason.value.trim() || undefined,
        notes: notes.value.trim() || undefined, substitute_reason: isSubstitute.value ? substitute.value.trim() : undefined, idempotency_key: qtyKey.value,
      }),
    });
    emit("done");
  } catch (e) {
    handleError(e, "qty");
  } finally {
    busy.value = false;
  }
}

function handleError(e: unknown, from: "card" | "qty") {
  const code = e instanceof ApiError ? (e as any).data?.code : "";
  if (code === "IDEMPOTENCY_CONFLICT") { cardKey.value = newKey(); qtyKey.value = newKey(); }
  if (code === "USE_CARD_ISSUE") { tab.value = "card"; error.value = "這個品號每件都有設備卡，請用「選卡出庫」。"; return; }
  if (from === "card" && ["CARD_NOT_IN_STOCK", "CARD_BLOCKED", "NOT_FOUND", "CARD_NOT_FOUND"].includes(code)) void loadCards();
  error.value = e instanceof ApiError ? e.message : "出庫失敗，請稍後重試";
}

function close() {
  if (busy.value) return;
  if (resultNo.value) emit("done");
  else emit("close");
}
const fmtDate = (v: string | null) => (v ? String(v).slice(0, 10) : "—");
</script>

<template>
  <Modal title="需求單庫存出庫" wide :busy="busy" @cancel="close">
    <div v-if="resultNo" class="si" data-testid="issue-result">
      <p class="notice success" role="status">已出庫 <strong data-testid="issue-result-no">{{ resultNo }}</strong>，共 {{ resultCount }} 張設備卡轉到 {{ request.store?.short_name || request.store?.store_name || "門市" }}，狀態改為使用中。請列印出庫單給門市簽收。</p>
      <div class="dialog-actions">
        <CardIssuePrintSheet v-if="result" :issue="result.issue" :request="result.request" />
        <button type="button" class="primary" data-testid="issue-result-done" @click="emit('done')">完成</button>
      </div>
    </div>
    <div v-else class="si" data-testid="stock-issue-form">
      <p class="muted">需求單 {{ request.request_no }}：{{ request.part?.name }} × {{ num(request.desired_quantity) }} {{ request.desired_unit }}。<template v-if="remaining !== null">剩餘需求量 <strong data-testid="si-remaining">{{ num(remaining) }}</strong> {{ unit }}。</template>出庫量不能超過剩餘需求量。</p>
      <label class="inline"><input v-model="useSubstitute" type="checkbox" data-testid="si-use-substitute" :disabled="busy" />改用替代品號出庫</label>
      <InventoryPicker v-if="useSubstitute" v-model="substituteId" kind="parts" label="替代品號" required :disabled="busy" placeholder="搜尋要出庫的替代品號" />
      <p v-if="loadingPools" role="status">載入庫存來源…</p>

      <div v-if="pools" class="si-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="tab === 'card'" :class="{ on: tab === 'card' }" data-testid="si-tab-card" @click="tab = 'card'">選卡出庫</button>
        <button v-if="!cardOnly" type="button" role="tab" :aria-selected="tab === 'qty'" :class="{ on: tab === 'qty' }" data-testid="si-tab-qty" @click="tab = 'qty'">數量出庫</button>
      </div>
      <p v-if="pools && cardOnly" class="muted" data-testid="si-card-only">「{{ partName }}」每件都有設備卡，只能選卡出庫。</p>

      <form v-if="pools && tab === 'card'" class="si" novalidate data-testid="si-card-form" @submit.prevent="submitCards">
        <div class="si-bar">
          <label>出庫位置<select v-model="cardLocation" data-testid="si-card-location" :disabled="busy"><option value="">全部位置</option><option v-for="p in pools.card_pools" :key="p.location_id" :value="p.location_id">{{ p.location_name }}（可出 {{ p.available }} 張<template v-if="p.blocked">，{{ p.blocked }} 張暫不能出</template>）</option></select></label>
          <label>自動選最舊幾張<input v-model="autoN" inputmode="numeric" data-testid="si-auto-n" :disabled="busy" /></label>
          <button type="button" data-testid="si-auto-pick" :disabled="busy || !available" @click="autoPick">自動選最舊 {{ autoN || "N" }} 張</button>
          <button type="button" :disabled="busy || !selected.length" @click="clearPick">清除選擇</button>
        </div>
        <p v-if="shortage" class="notice warn" role="note" data-testid="si-shortage">{{ shortage }}<button v-if="canPurchase" type="button" data-testid="si-to-purchase" @click="emit('purchase')">前往採購評估</button></p>
        <p v-if="loadingCards" role="status">載入設備卡…</p>
        <p v-else-if="!cards.length" class="muted" data-testid="si-no-cards">倉庫目前沒有「{{ partName }}」的庫存設備卡。<template v-if="canPurchase">請先走採購單，到貨驗收時系統會自動建卡入庫。</template></p>
        <div v-else class="table-wrap">
          <table class="grid-table">
            <caption class="sr-only">可出庫的設備卡</caption>
            <thead><tr><th>選</th><th>設備卡號</th><th>財產編號</th><th>序號</th><th>入庫日</th><th v-if="showPrice">含稅單價</th><th>位置</th><th>標籤狀態</th></tr></thead>
            <tbody>
              <tr v-for="c in cards" :key="c.id" :class="{ blocked: !c.can_issue }" data-testid="si-card-row">
                <td><input type="checkbox" :checked="selected.includes(c.id)" :disabled="busy || !c.can_issue" :aria-label="'選取 ' + (c.asset_code || c.id)" @change="toggle(c)" /></td>
                <td>{{ c.asset_code || "—" }}<br v-if="c.blocked_reason" /><small v-if="c.blocked_reason" class="field-error">{{ c.blocked_reason }}</small></td>
                <td>{{ c.property_no || "—" }}</td>
                <td>{{ c.serial_number || "—" }}</td>
                <td>{{ fmtDate(c.in_date) }}</td>
                <td v-if="showPrice">{{ c.price_gross == null ? "—" : money(c.price_gross) }}</td>
                <td>{{ c.location_name || "—" }}</td>
                <td>{{ labelStatusText(c.label_status) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="cardsTruncated" class="muted">只列出最舊的 {{ cards.length }} 張（共 {{ cardsTotal }} 張），請用「自動選最舊 N 張」或縮小位置。</p>
        <p class="si-count" data-testid="si-selected">已選 <strong>{{ selected.length }}</strong> 張<template v-if="remaining !== null">（剩餘需求量 {{ num(remaining) }} {{ unit }}）</template></p>
        <label v-if="isSubstitute">替代原因（必填）<input v-model="substitute" maxlength="200" data-testid="si-substitute" /></label>
        <label>備註（選填）<textarea v-model="notes" rows="2" maxlength="500" /></label>
        <p v-if="error" class="field-error" role="alert" data-testid="si-error">{{ error }}</p>
        <div class="dialog-actions"><button type="button" :disabled="busy" @click="close">取消</button><button type="submit" class="primary" :disabled="busy || !selected.length" data-testid="si-card-submit">{{ busy ? "出庫中…" : `確定出庫 ${selected.length} 張` }}</button></div>
      </form>

      <form v-else-if="pools && tab === 'qty'" class="si" novalidate data-testid="si-qty-form" @submit.prevent="submitQty">
        <label>出庫位置<select v-model="qtyLocation" data-testid="si-location" :disabled="busy"><option value="">請選擇</option><option v-for="p in qtyPoolsView" :key="p.location_id" :value="p.location_id">{{ p.location_name }}（帳面 {{ num(p.quantity_base) }} {{ pools.part.base_unit }}）</option></select></label>
        <p v-if="!qtyPoolsView.length" class="muted" data-testid="si-no-qty">這個料件目前沒有數量庫存可出。</p>
        <label>數量<input v-model="quantity" inputmode="decimal" data-testid="si-qty" aria-label="出庫數量" /></label>
        <label>單位<select v-model="unitType" data-testid="si-unit"><option value="BASE">基本單位</option><option value="PURCHASE">採購單位</option></select></label>
        <label v-if="isSubstitute">替代原因（必填）<input v-model="substitute" maxlength="200" data-testid="si-substitute" /></label>
        <label>出庫原因（選填）<input v-model="reason" maxlength="200" /></label>
        <label>備註（選填）<textarea v-model="notes" rows="2" maxlength="500" /></label>
        <p v-if="error" class="field-error" role="alert" data-testid="si-error">{{ error }}</p>
        <div class="dialog-actions"><button type="button" :disabled="busy" @click="close">取消</button><button type="submit" class="primary" :disabled="busy" data-testid="si-submit">{{ busy ? "出庫中…" : "確定出庫" }}</button></div>
      </form>
      <p v-else-if="error" class="field-error" role="alert" data-testid="si-error">{{ error }}</p>
    </div>
  </Modal>
</template>

<style scoped>
.si { display: grid; gap: 10px; min-width: 0; }
.si label { display: grid; gap: 4px; }
.si label.inline { display: flex; gap: 8px; align-items: center; }
.si-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--line); }
.si-tabs button { border: 1px solid var(--line); border-bottom: 0; border-radius: 8px 8px 0 0; padding: 8px 16px; min-height: 40px; background: transparent; cursor: pointer; }
.si-tabs button.on { background: var(--soft); font-weight: 600; border-color: var(--primary); }
.si-bar { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: end; }
.si-bar label { min-width: 160px; }
.si-count { margin: 0; }
tr.blocked { opacity: 0.65; }
</style>
