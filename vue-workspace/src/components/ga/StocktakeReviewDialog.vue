<script setup lang="ts">
import { computed, ref } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import { DIFF_TAG_LABEL, STOCKTAKE_CONDITIONS, STOCKTAKE_CONDITION_LABEL, STOCKTAKE_DISPOSITION_LABEL, defaultDisposition, dispositionOptions, classifyItem, type StocktakeItem } from "../../lib/ga-stocktakes";

// 總務複盤／抽盤與處理方式：可以改在／不在、實盤數量、狀況與註記，並指定核准後的處理方式（不指定就用預設）。
const props = defineProps<{ item: StocktakeItem }>();
const emit = defineEmits<{ close: []; saved: [item: StocktakeItem] }>();
const it = props.item;
const isQty = it.item_kind === "QUANTITY";
const result = ref<"" | "PRESENT" | "ABSENT">(it.recount_result || "");
const qty = ref<string>(it.recount_qty !== null && it.recount_qty !== undefined ? String(it.recount_qty) : "");
const condition = ref(it.condition);
const custodianMismatch = ref(it.custodian_mismatch);
const locationMismatch = ref(it.location_mismatch);
const labelMissing = ref(it.label_missing);
const actualLocation = ref(it.actual_location_text || "");
const actualCustodian = ref(it.actual_custodian_text || "");
const recountNote = ref(it.recount_note || "");
const disposition = ref<string>(it.disposition || "");
const reviewNote = ref(it.review_note || "");
const busy = ref(false);
const error = ref("");

const preview = computed(() => {
  const x = { ...it, recount_result: result.value || null, recount_qty: qty.value === "" ? null : Number(qty.value), condition: condition.value, custodian_mismatch: custodianMismatch.value, location_mismatch: locationMismatch.value, label_missing: labelMissing.value } as StocktakeItem;
  const tags = classifyItem(x);
  return { tags, def: defaultDisposition(x.item_kind, !!x.equipment_id, tags) };
});

async function save() {
  error.value = "";
  const payload: Record<string, unknown> = {
    condition: condition.value, custodian_mismatch: custodianMismatch.value, location_mismatch: locationMismatch.value, label_missing: labelMissing.value,
    actual_location_text: actualLocation.value, actual_custodian_text: actualCustodian.value, recount_note: recountNote.value, review_note: reviewNote.value, disposition: disposition.value,
  };
  if (isQty) {
    if (qty.value !== "" && !(Number(qty.value) >= 0)) { error.value = "請輸入 0 以上的複盤數量"; return; }
    payload.recount_qty = qty.value === "" ? "" : Number(qty.value);
  } else if (it.item_kind === "EQUIPMENT") payload.recount_result = result.value;
  busy.value = true;
  try {
    const res = await api<{ data: StocktakeItem }>(`general-affairs/stocktakes/items/${it.id}/review`, { method: "PATCH", body: JSON.stringify(payload) });
    emit("saved", res.data);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal :title="`複盤：${it.item_name}`" :busy="busy" @cancel="emit('close')">
    <p class="muted info">{{ it.asset_code || it.part_code || "" }}<template v-if="it.snap_location"> · 清冊位置：{{ it.snap_location }}</template><template v-if="isQty"> · 帳面 {{ it.system_qty }} {{ it.base_unit }}</template></p>
    <p class="muted info">初盤：<template v-if="isQty">{{ it.counted_qty ?? "未盤" }}</template><template v-else>{{ it.count_result === "PRESENT" ? "在" : it.count_result === "ABSENT" ? "不在" : it.item_kind === "SURPLUS" ? "在（清冊外）" : "未盤" }}</template><template v-if="it.count_note">，註記：{{ it.count_note }}</template>（{{ it.counted_by_name || "—" }}）</p>
    <p v-if="error" class="notice error" role="alert" data-testid="review-error">{{ error }}</p>

    <fieldset v-if="it.item_kind === 'EQUIPMENT'" class="field"><legend>複盤結果（不填 = 沿用初盤）</legend>
      <label><input v-model="result" type="radio" value="" /> 沿用初盤</label>
      <label><input v-model="result" type="radio" value="PRESENT" data-testid="review-present" /> 在</label>
      <label><input v-model="result" type="radio" value="ABSENT" data-testid="review-absent" /> 不在</label>
    </fieldset>
    <label v-if="isQty" class="field">複盤數量（不填 = 沿用初盤）<input v-model="qty" type="number" min="0" step="any" inputmode="decimal" data-testid="review-qty" /></label>

    <template v-if="!isQty">
      <label class="field">狀況<select v-model="condition"><option v-for="c in STOCKTAKE_CONDITIONS" :key="c" :value="c">{{ STOCKTAKE_CONDITION_LABEL[c] }}</option></select></label>
      <label class="check"><input v-model="custodianMismatch" type="checkbox" /> 保管人不符</label>
      <label v-if="custodianMismatch" class="field">實際保管人<input v-model="actualCustodian" maxlength="100" /></label>
      <label class="check"><input v-model="locationMismatch" type="checkbox" /> 地點不符</label>
      <label v-if="locationMismatch" class="field">實際地點（核准後會更新設備的位置說明）<input v-model="actualLocation" maxlength="200" data-testid="review-actual-location" /></label>
      <label class="check"><input v-model="labelMissing" type="checkbox" /> 標籤脫落</label>
    </template>
    <label class="field">複盤備註<textarea v-model="recountNote" rows="2" maxlength="300" /></label>

    <p class="muted info">目前判斷：<strong>{{ preview.tags.length ? preview.tags.map((t) => DIFF_TAG_LABEL[t]).join("、") : "沒有差異" }}</strong></p>
    <label class="field">核准後的處理方式
      <select v-model="disposition" data-testid="review-disposition">
        <option value="">依預設（{{ STOCKTAKE_DISPOSITION_LABEL[preview.def] }}）</option>
        <option v-for="d in dispositionOptions(it.item_kind)" :key="d" :value="d">{{ STOCKTAKE_DISPOSITION_LABEL[d] }}</option>
      </select>
    </label>
    <label class="field">處理說明（給核准人看）<textarea v-model="reviewNote" rows="2" maxlength="300" data-testid="review-note" /></label>
    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button type="button" class="primary" :disabled="busy" data-testid="review-save" @click="save">{{ busy ? "儲存中…" : "儲存" }}</button>
    </div>
  </Modal>
</template>

<style scoped>
.field { display: grid; gap: 6px; margin: 12px 0; min-width: 0; border: 0; padding: 0; }
.field input[type="number"], .field input:not([type]), .field select, .field textarea { width: 100%; }
.field label { display: inline-flex; gap: 6px; align-items: center; margin-right: 14px; }
.check { display: flex; gap: 8px; align-items: center; margin: 8px 0; min-height: 36px; }
.info { margin: 4px 0; overflow-wrap: anywhere; }
</style>
