<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../../api";

// 品類選擇器（第二批：設備分類、設施分類、料件分類都由「品類」取代；modelValue 是品類 id）。
// 只列啟用中的品類，依管理分類分組。type="facility" 只列 07 設施；type="equipment" 不列 07；其他或不傳列全部。
// 元件名稱沿用 AssetCategoryPicker，讓設備清冊等既有畫面不用同時改檔；之後建議改名 ItemCategoryPicker。
type Option = { id: string; mgmt_code: string; code: string; name: string; is_active: boolean };
type MgmtCat = { code: string; name: string };
const props = withDefaults(defineProps<{ type?: "equipment" | "facility" | "part"; modelValue: string; label?: string; disabled?: boolean; required?: boolean; error?: string }>(), { type: "part", label: "品類", disabled: false, required: false });
const emit = defineEmits<{ "update:modelValue": [id: string]; select: [option: Option | null] }>();
const options = ref<Option[]>([]);
const mgmts = ref<MgmtCat[]>([]);
const loading = ref(false);
const error = ref("");
const inputId = `cat-${crypto.randomUUID()}`;

const inScope = (c: Option) => (props.type === "facility" ? c.mgmt_code === "07" : props.type === "equipment" ? c.mgmt_code !== "07" : true);
const grouped = computed(() => mgmts.value
  .map((m) => ({ ...m, items: options.value.filter((c) => c.mgmt_code === m.code && inScope(c) && (c.is_active || c.id === props.modelValue)) }))
  .filter((g) => g.items.length));

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const [c, m] = await Promise.all([
      api<{ data: Option[] }>("general-affairs/item-categories"),
      api<{ data: MgmtCat[] }>("general-affairs/item-mgmt-categories"),
    ]);
    options.value = c.data || [];
    mgmts.value = m.data || [];
  } catch (e) {
    error.value = (e as Error).message || "品類清單暫時讀不到";
  } finally {
    loading.value = false;
  }
}
onMounted(load);
function onChange(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  emit("update:modelValue", id);
  emit("select", options.value.find((c) => c.id === id) || null);
}
</script>

<template>
  <label class="cat-picker" :for="inputId">
    <span>{{ label }}<span v-if="required" class="required"> 必填</span></span>
    <select :id="inputId" :value="modelValue" :disabled="disabled || loading" data-testid="item-category-picker" @change="onChange">
      <option value="">{{ loading ? "載入中…" : "全部／未選" }}</option>
      <optgroup v-for="g in grouped" :key="g.code" :label="`${g.code} ${g.name}`">
        <option v-for="c in g.items" :key="c.id" :value="c.id">{{ c.name }}（{{ c.code }}）{{ c.is_active ? "" : "【已停用】" }}</option>
      </optgroup>
    </select>
    <span v-if="error" class="field-error" role="alert">{{ error }}</span>
    <span v-else-if="props.error" class="field-error" role="alert">{{ props.error }}</span>
  </label>
</template>

<style scoped>
.cat-picker { display: grid; gap: 4px; }
</style>
