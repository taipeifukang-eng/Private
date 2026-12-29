<script setup lang="ts">
// 沿用 Modal.vue：加上錯誤區與「放棄未儲存內容」確認，並回報頁籤 dirty。
import { inject, onBeforeUnmount, ref, watch } from "vue";
import Modal from "../Modal.vue";
import { PG_BUSY, PG_DIRTY } from "./dirty";

const props = defineProps<{ title: string; dirty?: boolean; busy?: boolean; wide?: boolean; error?: string }>();
const emit = defineEmits<{ close: [] }>();
const report = inject(PG_DIRTY, () => {});
const reportBusy = inject(PG_BUSY, () => {});
const key = Symbol();
const discard = ref(false);
watch(() => !!props.dirty, (v) => report(key, v), { immediate: true });
watch(() => !!props.busy, (v) => reportBusy(key, v));
onBeforeUnmount(() => {
  report(key, false);
  reportBusy(key, false);
});
function requestClose() {
  if (props.busy) return;
  if (props.dirty) discard.value = true;
  else emit("close");
}
</script>
<template>
  <Modal :title="title" :busy="busy" :wide="wide" @cancel="requestClose">
    <p v-if="error" class="notice error pg-notice" role="alert">{{ error }}</p>
    <slot />
    <div class="dialog-actions">
      <button type="button" data-close :disabled="busy" @click="requestClose">關閉</button>
      <slot name="actions" />
    </div>
  </Modal>
  <Modal v-if="discard" title="放棄未儲存內容？" @cancel="discard = false">
    <p>尚未儲存的內容將被放棄。</p>
    <div class="dialog-actions">
      <button type="button" @click="discard = false">繼續填寫</button>
      <button type="button" class="danger" data-discard @click="emit('close')">放棄變更</button>
    </div>
  </Modal>
</template>
