<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import PoPicker from "./PoPicker.vue";
import { FULFIL_TEXT, newKey, num, orderedDay, taipeiToday, type PoDetail, type Receiving } from "../../lib/ga-purchase";
import { previewReceive, type ReceivePreview } from "../../lib/ga-po-delivery";
import type { CardPreview } from "../../../../lib/workspace/general-affairs/po-card-rules";
import { duplicateSerials, MAX_CARDS_PER_RECEIPT, receiptLineProblem } from "../../../../lib/workspace/general-affairs/purchase-receipt-rules";

// 登錄到貨（D12 到貨與驗入合併一步）：登錄的同時驗入。整併第二批：要建設備卡的品項（依品號品類與單價判斷）驗入即建卡——入庫的卡掛收貨倉庫（庫存中），到貨直送門市的卡掛門市（使用中）；不建卡的入庫品項照舊增加總部倉庫存。
// 到貨量不得超過剩餘可收量（D13）；破損或拒收要填原因（分批到貨不用）；改收貨位置或改收替代料要填變更原因（D3）。送出時帶固定識別，重送不會重複入帳。
const props = defineProps<{ order: PoDetail; receiving: Receiving; cardPreview?: Record<string, CardPreview> }>();
const emit = defineEmits<{ close: []; done: [{ order: PoDetail; receiving: Receiving; replay: boolean; data: any; cards_created: number }] }>();
type Line = { po_item_id: string; on: boolean; delivered: string; accepted: string; reason: string; change: boolean; location_id: string; part_id: string; change_reason: string; serials: string };
const rowsInfo = computed(() => props.receiving.items.filter((i) => i.remaining_qty > 0));
// ga-improve-b1 G3：還沒併入任何進貨單的調整列（運費、折扣等）會由第一張「品項金額加調整列大於 0」的進貨單承接；G1：已預付的採購單，驗入時自動核銷預付款。
const pendingAdj = computed(() => (props.order.adjustments || []).filter((a) => !a.receipt_no));
const adjText = computed(() => pendingAdj.value.map((a) => `${a.label} ${a.amount > 0 ? "+" : "−"}${Math.abs(a.amount).toLocaleString("en-US")}`).join("、"));
const prepayBalance = computed(() => Number(props.order.prepay?.balance || 0));
const lines = reactive<Line[]>(rowsInfo.value.map((i) => ({ po_item_id: i.po_item_id, on: true, delivered: String(i.remaining_qty), accepted: String(i.remaining_qty), reason: "", change: false, location_id: "", part_id: "", change_reason: "", serials: "" })));
const header = reactive({ received_date: taipeiToday(), delivery_note_no: "", notes: "" });
// F1：到貨日不可早於「實際下訂日」（補登的下訂日可早於採購單建立日；舊單退回下訂事件日期）。伺服端與資料庫是最終把關。
const orderDay = computed(() => orderedDay(props.order));
const key = ref(newKey());
const busy = ref(false);
const error = ref("");
const info = (id: string) => props.receiving.items.find((i) => i.po_item_id === id)!;
const poItem = (id: string) => props.order.items.find((i) => i.id === id)!;
function onDelivered(l: Line) { l.accepted = l.delivered; }
const needsCard = (id: string) => !!cardPreview_(id)?.needs_card;
function cardPreview_(id: string) { return props.cardPreview?.[id]; }
/** 這一列驗入後預計建幾張卡（驗入量換算基本單位後的整數；與資料庫相同每個基本單位一張）。 */
function cardCount(l: Line): number {
  if (!needsCard(l.po_item_id)) return 0;
  const it = poItem(l.po_item_id);
  const accepted = l.accepted === "" ? Number(l.delivered) : Number(l.accepted);
  if (!Number.isFinite(accepted) || !(it.quantity > 0)) return 0;
  return Math.floor((accepted * (it.quantity_base / it.quantity)) + 1e-9);
}
const serialList = (l: Line) => l.serials.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
function problem(l: Line): string {
  if (!l.on) return "";
  const i = info(l.po_item_id);
  const it = poItem(l.po_item_id);
  const delivered = Number(l.delivered);
  const accepted = l.accepted === "" ? delivered : Number(l.accepted);
  if (!Number.isFinite(delivered) || !Number.isFinite(accepted)) return `「${i.item_name}」的數量格式不正確`;
  const p = receiptLineProblem(
    { po_item_id: l.po_item_id, delivered_qty: delivered, accepted_qty: accepted, reason: l.reason.trim() || null, location_id: l.change && l.location_id ? l.location_id : null, received_part_id: l.change && l.part_id ? l.part_id : null, change_reason: l.change_reason.trim() || null },
    { item_name: i.item_name, ordered_qty: i.quantity, received_qty: i.received_qty, fulfil_mode: i.fulfil_mode as any, po_location_id: props.order.receiving_location_id, po_part_id: it.part_id },
  );
  if (p) return p.message;
  const n = cardCount(l);
  if (n > MAX_CARDS_PER_RECEIPT) return `「${i.item_name}」一次最多建 ${MAX_CARDS_PER_RECEIPT} 張設備卡，請分批到貨`;
  if (n > 0 && !Number.isInteger(Number(l.accepted === "" ? l.delivered : l.accepted) * (it.quantity_base / it.quantity))) return `「${i.item_name}」要建設備卡，驗入量必須是整數（每張卡一個）`;
  const sl = serialList(l);
  if (sl.length > n) return `「${i.item_name}」序號有 ${sl.length} 個，超過要建的卡數 ${n}`;
  const dup = duplicateSerials(sl);
  if (dup.length) return `「${i.item_name}」序號重複：${dup.join("、")}`;
  return "";
}
const picked = computed(() => lines.filter((l) => l.on));
// 第二批 G：直送門市／部門的品項登錄後會建「待確認」，這裡先預覽會建幾筆、各自到期日；年曆沒匯入時提醒只扣週六日。
const preview = ref<ReceivePreview | null>(null);
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewSeq = 0;
const NUM4 = /^\d+(\.\d{1,4})?$/;
const hasDirect = computed(() => picked.value.some((l) => info(l.po_item_id).fulfil_mode === "DIRECT_ASSET"));
function refreshPreview() {
  if (previewTimer) clearTimeout(previewTimer);
  if (!hasDirect.value) { preview.value = null; return; }
  const seq = ++previewSeq;
  previewTimer = setTimeout(async () => {
    try {
      const ls = picked.value
        .filter((l) => info(l.po_item_id).fulfil_mode === "DIRECT_ASSET" && NUM4.test(l.delivered.trim()) && Number(l.delivered) > 0)
        .map((l) => ({ po_item_id: l.po_item_id, delivered_qty: l.delivered.trim(), accepted_qty: NUM4.test(l.accepted.trim()) ? l.accepted.trim() : null }));
      const r = ls.length ? await previewReceive(props.order.id, header.received_date, ls) : null;
      if (seq === previewSeq) preview.value = r;
    } catch { if (seq === previewSeq) preview.value = null; }
  }, 400);
}
watch(() => [header.received_date, picked.value.map((l) => l.po_item_id + ":" + l.delivered + ":" + l.accepted).join("|")], refreshPreview, { immediate: true });
onBeforeUnmount(() => { if (previewTimer) clearTimeout(previewTimer); });
async function submit() {
  if (busy.value) return;
  error.value = "";
  if (!picked.value.length) { error.value = "請至少勾選一個品項"; return; }
  if (orderDay.value && header.received_date && header.received_date < orderDay.value) { error.value = `到貨日期不可早於下訂日（${orderDay.value}）`; return; }
  for (const l of picked.value) {
    // 品項的問題已顯示在該品項下方，這裡不重複放到表單底部（底部只放非品項的錯誤）。
    if (problem(l)) return;
  }
  busy.value = true;
  try {
    const res = await api<any>(`general-affairs/purchase-orders/${props.order.id}/receipts`, {
      method: "POST",
      body: JSON.stringify({
        header: { received_date: header.received_date || undefined, delivery_note_no: header.delivery_note_no.trim() || undefined, notes: header.notes.trim() || undefined },
        lines: picked.value.map((l) => ({
          po_item_id: l.po_item_id, delivered_qty: Number(l.delivered), accepted_qty: l.accepted === "" ? Number(l.delivered) : Number(l.accepted), reason: l.reason.trim() || undefined,
          location_id: l.change && l.location_id ? l.location_id : undefined, received_part_id: l.change && l.part_id ? l.part_id : undefined, change_reason: l.change && l.change_reason.trim() ? l.change_reason.trim() : undefined,
          serials: needsCard(l.po_item_id) && serialList(l).length ? serialList(l) : undefined,
        })),
        idempotency_key: key.value,
      }),
    });
    emit("done", { order: res.order, receiving: res.receiving, replay: !!res.replay, data: res.data, cards_created: Number(res.cards_created ?? 0) });
  } catch (e) {
    if ((e as any)?.data?.code === "IDEMPOTENCY_CONFLICT") key.value = newKey();
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal :title="`登錄到貨　${order.po_no}`" :busy="busy" wide @cancel="emit('close')">
    <form class="rc" data-testid="receipt-form" @submit.prevent="submit">
      <p class="muted">登錄到貨的同時就是驗入：不建卡的入庫品項會立刻增加總部倉庫存；要建設備卡的品項（例如印表機、電腦）驗入即建卡，每個一張，入庫的卡掛在收貨倉庫、狀態「庫存中」；直送門市或部門的卡會先建好、標「待門市確認」，等店長（或部門主管）確認收貨才變使用中。到貨量不能超過剩餘可收量；有破損或拒收要填原因，分批到貨不用填。</p>
      <p v-if="pendingAdj.length" class="notice" role="status" data-testid="rc-adj-note">本次進貨單會併入調整列：{{ adjText }}（若本次品項金額加調整列合計不大於 0，會延後到下一張進貨單）。</p>
      <p v-if="prepayBalance > 0" class="notice" role="status" data-testid="rc-prepay-note">這張採購單還有預付款餘額 NT$ {{ prepayBalance.toLocaleString("en-US") }}，驗入後系統會自動核銷在這張進貨單上，之後一般請款只請差額。</p>
      <div class="rc-head">
        <label>到貨日期<input v-model="header.received_date" type="date" :min="orderDay || undefined" :max="taipeiToday()" required data-testid="rc-date" /></label>
        <label>廠商送貨單號（選填）<input v-model="header.delivery_note_no" maxlength="60" data-testid="rc-note-no" /></label>
        <label class="grow">備註（選填）<input v-model="header.notes" maxlength="500" data-testid="rc-notes" /></label>
      </div>
      <div v-if="preview && preview.groups.length" class="notice" role="status" data-testid="rc-confirm-preview">
        <p><strong>將建立 {{ preview.groups.length }} 筆「待門市確認」</strong>（每次到貨、每個出貨對象一筆；到貨日次一個工作天起算 5 個工作天，超過後總務才可代確認）：</p>
        <ul>
          <li v-for="g in preview.groups" :key="g.dest_type + g.dest_label" data-testid="rc-confirm-group">{{ g.dest_label }}：{{ g.card_count }} 張設備卡，確認期限 {{ g.due_on }}</li>
        </ul>
        <p v-if="preview.calendar_missing" class="field-error" data-testid="rc-calendar-missing">該年度的假日年曆還沒匯入發布，目前只扣週六日，到期日可能偏早；請先請總務到組織行事曆匯入假日。</p>
      </div>
      <ul class="rc-lines" aria-label="到貨品項">
        <li v-for="(l, idx) in lines" :key="l.po_item_id" class="rc-line" :class="{ off: !l.on }" data-testid="rc-line">
          <label class="rc-pick"><input v-model="l.on" type="checkbox" :data-testid="'rc-on-' + idx" /> <strong>{{ info(l.po_item_id).item_name }}</strong></label>
          <p class="muted">{{ FULFIL_TEXT[info(l.po_item_id).fulfil_mode] }}；訂購 {{ num(info(l.po_item_id).quantity) }} {{ info(l.po_item_id).unit }}，已驗入 {{ num(info(l.po_item_id).received_qty) }}，剩餘可收 <strong data-testid="rc-remaining">{{ num(info(l.po_item_id).remaining_qty) }}</strong></p>
          <p v-if="cardPreview?.[l.po_item_id] && info(l.po_item_id).fulfil_mode !== 'NO_STOCK'" class="muted" :data-testid="'rc-card-hint-' + idx">{{ cardPreview[l.po_item_id].text }}</p>
          <template v-if="l.on">
            <p v-if="needsCard(l.po_item_id)" class="muted" :data-testid="'rc-card-count-' + idx">驗入後預計建立 <strong>{{ cardCount(l) }}</strong> 張設備卡{{ info(l.po_item_id).fulfil_mode === 'DIRECT_ASSET' ? '（掛送往的門市或部門，先標「待門市確認」，確認後才變使用中）' : '（掛收貨倉庫，狀態庫存中，貼標後再由需求單選卡出庫）' }}。</p>
            <div class="rc-nums">
              <label>到貨量<input v-model="l.delivered" inputmode="decimal" :data-testid="'rc-delivered-' + idx" @input="onDelivered(l)" /></label>
              <label>驗入量（破損拒收的不算）<input v-model="l.accepted" inputmode="decimal" :data-testid="'rc-accepted-' + idx" /></label>
              <label class="grow">原因（有破損拒收時必填）<input v-model="l.reason" maxlength="200" :data-testid="'rc-reason-' + idx" /></label>
            </div>
            <template v-if="info(l.po_item_id).fulfil_mode === 'STOCK'">
              <label class="rc-check"><input v-model="l.change" type="checkbox" :data-testid="'rc-change-' + idx" /> 要改收貨位置或改收替代料（須填變更原因）</label>
              <div v-if="l.change" class="rc-change">
                <PoPicker v-model="l.location_id" kind="location" label="改收貨位置（不改就留空）" clearable :testid="'rc-location-' + idx" />
                <PoPicker v-model="l.part_id" kind="part" label="改收替代料（不改就留空）" clearable :testid="'rc-part-' + idx" />
                <label>變更原因（必填）<input v-model="l.change_reason" maxlength="200" :data-testid="'rc-change-reason-' + idx" /></label>
              </div>
            </template>
            <label v-if="needsCard(l.po_item_id)" class="rc-serials">序號（選填，一行一個，依序給各張卡；庫存中的卡可以先不填，直送門市而且品類要序號的必填）
              <textarea v-model="l.serials" rows="3" :data-testid="'rc-serials-' + idx" />
            </label>
            <p v-if="problem(l)" class="field-error" role="alert" :data-testid="'rc-problem-' + idx">{{ problem(l) }}</p>
          </template>
        </li>
      </ul>
      <p v-if="!lines.length" class="muted">這張採購單的品項都已收齊。</p>
      <p v-if="error" class="field-error" role="alert" data-testid="rc-error">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" data-testid="rc-cancel" @click="emit('close')">取消</button>
        <button type="submit" class="primary" :disabled="busy || !lines.length" data-testid="rc-submit">{{ busy ? "登錄中…" : "登錄到貨並驗入" }}</button>
      </div>
    </form>
  </Modal>
</template>

<style scoped>
.rc { display: grid; gap: 12px; min-width: 0; }
.rc-head { display: flex; flex-wrap: wrap; gap: 10px; }
.rc-head label, .rc-nums label, .rc-change label { display: grid; gap: 4px; min-width: 0; }
.rc-head .grow, .rc-nums .grow { flex: 1 1 220px; }
.rc-lines { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.rc-line { border: 1px solid var(--line); border-radius: 8px; padding: 10px; display: grid; gap: 8px; min-width: 0; }
.rc-line.off { opacity: 0.6; }
.rc-line p { margin: 0; overflow-wrap: anywhere; }
.rc-nums { display: flex; flex-wrap: wrap; gap: 10px; }
.rc-nums input { max-width: 140px; }
.rc-nums .grow input { max-width: none; }
.rc-serials { display: grid; gap: 4px; min-width: 0; }
.rc-serials textarea { width: 100%; box-sizing: border-box; }
.rc-pick, .rc-check { display: flex; gap: 8px; align-items: center; }
.rc-change { display: grid; gap: 8px; border-left: 3px solid var(--line); padding-left: 10px; }
@media (max-width: 700px) { .rc-nums input { max-width: none; } .dialog-actions button { min-height: 44px; } }
</style>
