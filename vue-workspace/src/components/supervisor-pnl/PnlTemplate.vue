<script setup lang="ts">
// 統一費用範本：每店每月固定費用、暫時空白的科目、計算參數（單價、稅率）。
// 範本是整年共用的，儲存後所有門市立即套用；門市例外不會被覆蓋，列在下方可逐筆取消。
import { computed, reactive, ref, watch } from "vue";
import { DEFAULT_TEMPLATE } from "../../../../lib/workspace/supervisor-pnl/calc";
import type { StoreMonthRow, TemplateValues } from "../../../../lib/workspace/supervisor-pnl/types";
import { OVERRIDE_FIELDS, listExceptions, parseNumberInput, type PnlStoreInfo, type WireOp } from "../../lib/supervisor-pnl-view";

const props = defineProps<{
  template: TemplateValues;
  rows: StoreMonthRow[];
  stores: PnlStoreInfo[];
  editable: boolean;
  busy: boolean;
}>();
const emit = defineEmits<{ save: [values: Partial<TemplateValues>]; ops: [ops: WireOp[]] }>();

type Key = keyof TemplateValues;
const BLANKABLE: Key[] = ["repair", "marketing", "entertainment", "stationery"];
const form = reactive<Record<string, string>>({});
const error = ref("");

function fill(t: TemplateValues) {
  for (const k of Object.keys(DEFAULT_TEMPLATE) as Key[]) form[k] = t[k] == null ? "" : String(t[k]);
}
fill(props.template);
watch(() => props.template, fill);

const fixedFields: Array<[Key, string]> = [
  ["amortization", "各項攤提"],
  ["utilities", "水電費用"],
  ["telecom", "電信網路"],
  ["misc", "雜項費用"],
];
const blankFields: Array<[Key, string]> = [
  ["repair", "修繕費"],
  ["marketing", "行銷費"],
  ["entertainment", "交際費"],
  ["stationery", "文具用品"],
];
const unitFields: Array<[Key, string]> = [
  ["unit_pharmacist", "藥師單價"],
  ["unit_staff", "非藥師單價"],
  ["unit_admin", "行政單價"],
  ["unit_parttime", "工讀單價"],
];

function submit() {
  const out: Record<string, number | null> = {};
  for (const k of Object.keys(DEFAULT_TEMPLATE) as Key[]) {
    const v = parseNumberInput(form[k]);
    const label = [...fixedFields, ...blankFields, ...unitFields, ["tax_rate", "稅率"]].find((x) => x[0] === k)?.[1] ?? k;
    if (v === undefined) return void (error.value = `「${label}」不是數字`);
    if (v == null && !BLANKABLE.includes(k)) return void (error.value = `「${label}」不可空白`);
    if (v != null && v < 0) return void (error.value = `「${label}」不可為負數`);
    if (k === "tax_rate" && v != null && v > 100) return void (error.value = "稅率請填百分比（0～100）");
    out[k] = v;
  }
  error.value = "";
  emit("save", out as Partial<TemplateValues>);
}
function reset() {
  fill({ ...DEFAULT_TEMPLATE });
}

const names = computed(() => new Map(props.stores.map((s) => [s.id, s.shortName])));
const labelOf = (key: string) => OVERRIDE_FIELDS.find((f) => f.key === key)?.label ?? key;
const exceptions = computed(() => listExceptions(props.rows));
function clearException(e: { store_id: string; month: number; keys: string[] }) {
  emit(
    "ops",
    e.keys.map((key) => ({ type: "fixed_override" as const, store_id: e.store_id, month: e.month, key, value: null })),
  );
}
const storeCount = computed(() => props.stores.length);
</script>

<template>
  <section class="tpl-wrap">
    <p class="muted-note">
      由總部維護。整年共用，儲存後全部 {{ storeCount }} 家門市每月的其他費用一起更新；已設定的門市例外不會被覆蓋。
      修繕、行銷、交際、文具暫時空白時，顯示空白、加總視為 0。
    </p>
    <div class="tpl">
      <fieldset :disabled="!editable">
        <legend>每店每月固定費用</legend>
        <label v-for="[k, l] in fixedFields" :key="k" class="row"><span>{{ l }}</span><input v-model="form[k]" inputmode="numeric" /></label>
      </fieldset>
      <fieldset :disabled="!editable">
        <legend>暫時空白的科目</legend>
        <label v-for="[k, l] in blankFields" :key="k" class="row"><span>{{ l }}</span><input v-model="form[k]" inputmode="numeric" placeholder="空白" /></label>
      </fieldset>
      <fieldset :disabled="!editable">
        <legend>計算參數</legend>
        <label v-for="[k, l] in unitFields" :key="k" class="row"><span>{{ l }}（每人每月）</span><input v-model="form[k]" inputmode="numeric" /></label>
        <label class="row"><span>稅率（%，× 營收毛利額）</span><input v-model="form.tax_rate" inputmode="decimal" /></label>
        <div class="row fixed"><span>健保 一般箋 點值／毛利</span><span>150／70</span></div>
        <div class="row fixed"><span>健保 慢箋 點值／毛利</span><span>850／120</span></div>
      </fieldset>
    </div>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <div v-if="editable" class="tpl-actions">
      <button type="button" class="primary" :disabled="busy" @click="submit">{{ busy ? "儲存中…" : `儲存並套用到所有門市（${storeCount} 家）` }}</button>
      <button type="button" :disabled="busy" @click="reset">還原預設值（尚未儲存）</button>
    </div>

    <h3>門市例外（{{ exceptions.length }} 筆）</h3>
    <p v-if="!exceptions.length" class="muted-note">目前沒有門市例外。要設定例外，到「損益表」月份檢視，點門市欄位的「補改」。</p>
    <ul v-else class="exc">
      <li v-for="e in exceptions" :key="`${e.store_id}-${e.month}`">
        <span>{{ names.get(e.store_id) ?? e.store_id }}　{{ e.month }} 月：{{ e.keys.map(labelOf).join("、") }}</span>
        <button v-if="editable" type="button" :disabled="busy" @click="clearException(e)">取消例外</button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.tpl-wrap {
  max-width: 1100px;
}
.muted-note {
  color: var(--muted);
  font-size: 13px;
}
.tpl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
  margin: 10px 0;
}
fieldset {
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 10px 12px;
  margin: 0;
}
legend {
  font-weight: 600;
  padding: 0 4px;
}
.row {
  display: grid;
  grid-template-columns: 1fr 140px;
  gap: 8px;
  align-items: center;
  margin: 6px 0;
}
.row input {
  text-align: right;
  width: 100%;
}
.row.fixed span:last-child {
  text-align: right;
  color: var(--muted);
}
.tpl-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 12px 0 20px;
}
.exc {
  list-style: none;
  margin: 0;
  padding: 0;
}
.exc li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
</style>
