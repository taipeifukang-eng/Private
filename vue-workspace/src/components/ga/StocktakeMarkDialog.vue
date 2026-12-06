<script setup lang="ts">
import { ref } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import { STOCKTAKE_CONDITIONS, STOCKTAKE_CONDITION_LABEL, validateMarkPayload, type StocktakeItem } from "../../lib/ga-stocktakes";

// 初盤逐件標記：設備選「在／不在」，在的話可註記狀況（毀損、閒置）、保管人不符、地點不符、標籤脫落與備註；數量品項輸入實盤數。
const props = defineProps<{ item: StocktakeItem }>();
const emit = defineEmits<{ close: []; saved: [item: StocktakeItem] }>();
const it = props.item;
const isQty = it.item_kind === "QUANTITY";
const result = ref<"" | "PRESENT" | "ABSENT">(it.count_result || "");
const qty = ref<string>(it.counted_qty !== null && it.counted_qty !== undefined ? String(it.counted_qty) : "");
const condition = ref(it.condition || "GOOD");
const custodianMismatch = ref(!!it.custodian_mismatch);
const locationMismatch = ref(!!it.location_mismatch);
const labelMissing = ref(!!it.label_missing);
const actualLocation = ref(it.actual_location_text || "");
const actualCustodian = ref(it.actual_custodian_text || "");
const note = ref(it.count_note || "");
const busy = ref(false);
const error = ref("");

async function save(forced?: "PRESENT" | "ABSENT") {
  error.value = "";
  const r = forced || result.value;
  const v = validateMarkPayload({
    result: r || undefined, counted_qty: qty.value, condition: condition.value, custodian_mismatch: custodianMismatch.value, location_mismatch: locationMismatch.value,
    label_missing: labelMissing.value, actual_location_text: actualLocation.value, actual_custodian_text: actualCustodian.value, note: note.value,
  }, it.item_kind);
  if (!v.ok) { error.value = v.message; return; }
  busy.value = true;
  try {
    const res = await api<{ data: StocktakeItem }>(`general-affairs/stocktakes/items/${it.id}/mark`, { method: "POST", body: JSON.stringify(v.value) });
    emit("saved", res.data);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal :title="it.item_name" :busy="busy" @cancel="emit('close')">
    <p class="muted info">{{ it.asset_code || it.part_code || "無編號" }}<template v-if="it.brand_model"> · {{ it.brand_model }}</template><template v-if="it.serial_number"> · 序號 {{ it.serial_number }}</template></p>
    <p class="muted info">清冊位置：{{ it.snap_location || "—" }}<template v-if="it.snap_custodian"> · 保管：{{ it.snap_custodian }}</template></p>
    <p v-if="error" class="notice error" role="alert" data-testid="mark-error">{{ error }}</p>

    <template v-if="isQty">
      <p class="info">帳面數量：<b>{{ it.system_qty }} {{ it.base_unit }}</b>（請數實際有幾個，再輸入）</p>
      <label class="field">實盤數量（{{ it.base_unit || "單位" }}）<input v-model="qty" type="number" min="0" step="any" inputmode="decimal" data-testid="mark-qty" autofocus /></label>
    </template>
    <template v-else>
      <div class="pick">
        <button type="button" class="present" :class="{ on: result === 'PRESENT' }" data-testid="mark-present" @click="result = 'PRESENT'">在</button>
        <button type="button" class="absent" :class="{ on: result === 'ABSENT' }" data-testid="mark-absent" @click="result = 'ABSENT'">不在</button>
      </div>
      <template v-if="result === 'PRESENT'">
        <label class="field">設備狀況
          <select v-model="condition" data-testid="mark-condition"><option v-for="c in STOCKTAKE_CONDITIONS" :key="c" :value="c">{{ STOCKTAKE_CONDITION_LABEL[c] }}</option></select>
        </label>
        <label class="check"><input v-model="custodianMismatch" type="checkbox" data-testid="mark-custodian" /> 保管人不符</label>
        <label v-if="custodianMismatch" class="field">實際保管人<input v-model="actualCustodian" maxlength="100" /></label>
        <label class="check"><input v-model="locationMismatch" type="checkbox" data-testid="mark-location" /> 地點不符</label>
        <label v-if="locationMismatch" class="field">實際放在哪裡<input v-model="actualLocation" maxlength="200" data-testid="mark-actual-location" /></label>
        <label class="check"><input v-model="labelMissing" type="checkbox" data-testid="mark-label" /> 標籤脫落（請通知總務補貼）</label>
      </template>
    </template>
    <label class="field">備註（選填）<textarea v-model="note" rows="2" maxlength="300" data-testid="mark-note" /></label>
    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button type="button" class="primary" :disabled="busy || (!isQty && !result)" data-testid="mark-save" @click="save()">{{ busy ? "儲存中…" : "儲存" }}</button>
    </div>
  </Modal>
</template>

<style scoped>
.info { margin: 4px 0; overflow-wrap: anywhere; }
.field { display: grid; gap: 6px; margin: 12px 0; min-width: 0; }
.field input, .field select, .field textarea { width: 100%; }
.check { display: flex; gap: 8px; align-items: center; margin: 8px 0; min-height: 40px; }
.pick { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 14px 0; }
.pick button { min-height: 56px; font-size: 18px; font-weight: 700; }
.pick .present.on { background: #dcfce7; border-color: #16a34a; color: #166534; }
.pick .absent.on { background: #fee2e2; border-color: #dc2626; color: #991b1b; }
</style>
