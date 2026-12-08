<script setup lang="ts">
import { computed } from "vue";
import { USAGE_NOTE_MAX, USAGE_UNIT_TYPE_LABELS, type UsageUnitType } from "../../lib/ga-payments";
import { useDimOptions } from "../../lib/ga-dims";

// 第一期 C 組：一列請款明細的「使用單位」（門市或總部部門，單一；要分攤就拆列）、備註（≤ 40 字）與「費用類別」。
// 宿舍資料結構預留，選項不出現。唯讀時只顯示文字（使用單位用送簽時快照的名稱）。
// 改動以 change 事件回傳這一列的四個欄位（同一個物件），由父層合併。
type Dims = { usage_unit_type: UsageUnitType | null; usage_unit_id: string | null; usage_note: string | null; expense_category_id: string | null };
const props = defineProps<{
  unitType?: UsageUnitType | null; unitId?: string | null; unitLabel?: string | null; note?: string | null; categoryId?: string | null; categoryName?: string | null;
  disabled?: boolean; testPrefix: string; required?: boolean;
}>();
const emit = defineEmits<{ change: [v: Dims] }>();
const { units, categories } = useDimOptions();

const unitValue = computed(() => (props.unitType && props.unitId ? `${props.unitType}:${props.unitId}` : ""));
// 目前選的單位不在選項內（例如部門已停用）時補一個選項，避免下拉顯示成空白。
const orphanUnit = computed(() => {
  if (!props.unitType || !props.unitId) return null;
  const inList = props.unitType === "STORE" ? units.value.stores.some((s) => s.id === props.unitId) : units.value.departments.some((d) => d.id === props.unitId);
  return inList ? null : { value: unitValue.value, label: props.unitLabel || "（已不在清單）" };
});
const categoryOptions = computed(() => categories.value.filter((c) => c.is_active || c.id === props.categoryId));
const unitText = computed(() => (props.unitLabel ? `${props.unitLabel}${props.unitType ? `（${USAGE_UNIT_TYPE_LABELS[props.unitType]}）` : ""}` : ""));
const catText = computed(() => props.categoryName || categories.value.find((c) => c.id === props.categoryId)?.name || "");

function emitChange(patch: Partial<Dims>) {
  emit("change", { usage_unit_type: props.unitType ?? null, usage_unit_id: props.unitId ?? null, usage_note: props.note ?? null, expense_category_id: props.categoryId ?? null, ...patch });
}
function onUnit(v: string) {
  if (!v) return emitChange({ usage_unit_type: null, usage_unit_id: null });
  const [type, ...rest] = v.split(":");
  emitChange({ usage_unit_type: type as UsageUnitType, usage_unit_id: rest.join(":") });
}
</script>

<template>
  <div v-if="disabled" class="dims dims-read" :data-testid="testPrefix + '-dims'">
    <span :class="{ miss: !unitText }" :data-testid="testPrefix + '-dims-unit'">使用單位：{{ unitText || "（未填）" }}<template v-if="note">　備註：{{ note }}</template></span>
    <span :class="{ miss: !catText }" :data-testid="testPrefix + '-dims-cat'">費用類別：{{ catText || "（未填）" }}</span>
  </div>
  <div v-else class="dims" :data-testid="testPrefix + '-dims'">
    <label>使用單位{{ required ? "（必選）" : "" }}
      <select :value="unitValue" :data-testid="testPrefix + '-unit'" @change="onUnit(($event.target as HTMLSelectElement).value)">
        <option value="">（請選擇門市或部門）</option>
        <option v-if="orphanUnit" :value="orphanUnit.value">{{ orphanUnit.label }}</option>
        <optgroup label="總部部門"><option v-for="d in units.departments" :key="d.id" :value="'DEPARTMENT:' + d.id">{{ d.label }}</option></optgroup>
        <optgroup label="門市"><option v-for="s in units.stores" :key="s.id" :value="'STORE:' + s.id">{{ s.label }}{{ s.closed ? "（已閉店）" : "" }}</option></optgroup>
      </select>
    </label>
    <label>使用單位備註（選填，{{ USAGE_NOTE_MAX }} 字內）<input :value="note ?? ''" :maxlength="USAGE_NOTE_MAX" :data-testid="testPrefix + '-unit-note'" @input="emitChange({ usage_note: ($event.target as HTMLInputElement).value || null })" /></label>
    <label>費用類別{{ required ? "（必選）" : "" }}
      <select :value="categoryId ?? ''" :data-testid="testPrefix + '-category'" @change="emitChange({ expense_category_id: ($event.target as HTMLSelectElement).value || null })">
        <option value="">（請選擇費用類別）</option>
        <option v-for="c in categoryOptions" :key="c.id" :value="c.id">{{ c.name }}{{ c.is_active ? "" : "（已停用）" }}</option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.dims { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; min-width: 0; }
.dims label { display: grid; gap: 4px; min-width: 0; }
.dims-read { display: flex; flex-wrap: wrap; gap: 4px 18px; font-size: 14px; }
.dims-read .miss { color: #a24100; }
</style>
