<script lang="ts">
// 所有 Modal 共用：疊開時用計數器，第一個開啟加 modal-open、最後一個關閉才移除
let openCount = 0;
function lockPage() {
  if (openCount++ === 0) document.documentElement.classList.add("modal-open");
}
function unlockPage() {
  if (openCount > 0 && --openCount === 0) document.documentElement.classList.remove("modal-open");
}
</script>
<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from "vue";
const props = defineProps<{ title: string; busy?: boolean; wide?: boolean; dialogClass?: string }>();
const emit = defineEmits<{ cancel: [] }>();
const element = ref<HTMLDialogElement>();
const titleId = `dialog-${crypto.randomUUID()}`;
let previous: HTMLElement | null = null;
onMounted(() => {
  previous = document.activeElement as HTMLElement;
  lockPage();
  element.value?.showModal();
});
onBeforeUnmount(() => {
  element.value?.close();
  unlockPage();
  previous?.focus();
});
</script>
<template>
  <Teleport to="body"
    ><dialog
      ref="element"
      class="dialog"
      :class="dialogClass"
      :style="wide ? { width: '1180px' } : undefined"
      :aria-labelledby="titleId"
      @cancel.prevent="!props.busy && emit('cancel')"
    >
      <h2 :id="titleId">{{ title }}</h2>
      <slot /></dialog
  ></Teleport>
</template>
