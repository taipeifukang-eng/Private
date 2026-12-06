<script setup lang="ts">
import { ref, watch } from "vue";
import { api } from "../../api";
import { useDebounced, useLatest } from "../../lib/ga";
import type { EmployeeOption } from "../../lib/ga-handovers";

// 人員挑選（接手人、新人）：輸入姓名或員編搜尋在職員工，點選後回傳。
const props = defineProps<{ modelValue: EmployeeOption | null; label: string; exclude?: string; placeholder?: string; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: EmployeeOption | null] }>();
const q = ref("");
const debounced = useDebounced(q, 300);
const rows = ref<EmployeeOption[]>([]);
const loading = ref(false);
const error = ref("");
const latest = useLatest();

watch(debounced, async (term) => {
  const text = term.trim();
  if (!text) { rows.value = []; return; }
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const qs = new URLSearchParams({ q: text });
    if (props.exclude) qs.set("exclude", props.exclude);
    const res = await api<{ data: EmployeeOption[] }>("general-affairs/custody-handovers/receivers?" + qs);
    if (latest.isLatest(n)) rows.value = res.data;
  } catch (e) {
    if (latest.isLatest(n)) { rows.value = []; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
});
function pick(e: EmployeeOption) {
  emit("update:modelValue", e);
  q.value = "";
  rows.value = [];
}
</script>

<template>
  <div class="emp-picker">
    <span class="lbl">{{ label }}</span>
    <p v-if="modelValue" class="chosen" data-testid="emp-chosen">
      <strong>{{ modelValue.employee_name }}</strong><span class="muted"> {{ modelValue.employee_code || "" }}{{ modelValue.position ? " · " + modelValue.position : "" }}</span>
      <button v-if="!disabled" type="button" class="link" @click="emit('update:modelValue', null)">改選</button>
    </p>
    <template v-else>
      <input v-model="q" type="search" :placeholder="placeholder || '輸入姓名或員編搜尋'" :aria-label="label + '搜尋'" :disabled="disabled" data-testid="emp-search" />
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <p v-if="loading" class="muted" role="status">搜尋中…</p>
      <ul v-if="rows.length" class="opts">
        <li v-for="e in rows" :key="e.id"><button type="button" data-testid="emp-option" @click="pick(e)">{{ e.employee_name }}<small class="muted"> {{ e.employee_code || "" }}{{ e.position ? " · " + e.position : "" }}</small></button></li>
      </ul>
      <p v-else-if="debounced.trim() && !loading && !error" class="muted">找不到符合的在職員工</p>
    </template>
  </div>
</template>

<style scoped>
.emp-picker { display: grid; gap: 6px; min-width: 0; }
.lbl { font-weight: 600; }
.chosen { margin: 0; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.link { border: 0; background: transparent; color: var(--primary); text-decoration: underline; min-height: 32px; }
.opts { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; max-height: 220px; overflow: auto; }
.opts button { width: 100%; text-align: left; white-space: normal; min-height: 44px; }
</style>
