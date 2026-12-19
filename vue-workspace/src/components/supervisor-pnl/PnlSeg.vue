<script setup lang="ts">
// 分段按鈕（月／季／年、檢視、字級）：單選，鍵盤可用。
defineProps<{ options: Array<[string, string]>; modelValue: string; label?: string }>();
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
</script>
<template>
  <span class="pnl-seg" role="group" :aria-label="label">
    <button
      v-for="[value, text] in options"
      :key="value"
      type="button"
      :class="{ on: modelValue === value }"
      :aria-pressed="modelValue === value"
      @click="emit('update:modelValue', value)"
    >
      {{ text }}
    </button>
  </span>
</template>
<style scoped>
.pnl-seg {
  display: inline-flex;
  border: 1px solid var(--line);
  border-radius: 6px;
  overflow: hidden;
}
.pnl-seg button {
  border: 0;
  border-radius: 0;
  border-right: 1px solid var(--line);
  min-height: 36px;
  padding: 6px 12px;
  font-weight: 500;
}
.pnl-seg button:last-child {
  border-right: 0;
}
.pnl-seg button.on {
  background: var(--primary);
  color: var(--surface);
}
</style>
