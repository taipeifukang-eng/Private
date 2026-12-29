<script setup lang="ts">
// 單一欄位的小視窗：卡住原因、改期原因、退回原因，以及專案名稱（額外按鈕用 slot）。
import { onMounted, ref } from "vue";
import Modal from "../Modal.vue";

const props = defineProps<{
  title: string; message?: string; label: string; placeholder?: string; confirmText: string;
  initial?: string; maxlength?: number; singleLine?: boolean; busy?: boolean; error?: string;
}>();
const emit = defineEmits<{ confirm: [value: string]; cancel: [] }>();
const value = ref(props.initial || "");
const problem = ref("");
const input = ref<HTMLInputElement | HTMLTextAreaElement>();
onMounted(() => input.value?.focus());

function submit() {
  const text = value.value.trim();
  if (!text) {
    problem.value = "這一欄要填寫。";
    input.value?.focus();
    return;
  }
  problem.value = "";
  emit("confirm", text);
}
// 中文輸入法選字時的 Enter 不送出
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault();
}
</script>

<template>
  <Modal :title="title" :busy="busy" dialog-class="planner-dialog" @cancel="emit('cancel')">
    <form novalidate @submit.prevent="submit" @keydown="onKeydown">
      <p v-if="message">{{ message }}</p>
      <label>
        {{ label }}
        <input v-if="singleLine" ref="input" v-model="value" :maxlength="maxlength || 60" :placeholder="placeholder" :aria-invalid="!!problem" />
        <textarea v-else ref="input" v-model="value" maxlength="500" :placeholder="placeholder" :aria-invalid="!!problem"></textarea>
      </label>
      <p v-if="problem || error" class="planner-error" role="alert">{{ problem || error }}</p>
      <slot />
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('cancel')">取消</button>
        <button type="submit" class="primary" :disabled="busy">{{ busy ? "儲存中…" : confirmText }}</button>
      </div>
    </form>
  </Modal>
</template>
