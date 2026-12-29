<script setup lang="ts">
// 必填原因的確認（解除鎖定、撤銷終止、作廢）。
import { ref } from "vue";
import PgDialog from "./PgDialog.vue";
import { useSubmit } from "./submit";

const props = defineProps<{ title: string; message: string; confirmText: string; action: (reason: string) => Promise<unknown> }>();
const emit = defineEmits<{ close: []; done: []; stale: [] }>();
const reason = ref("");
const { busy, error, run } = useSubmit(() => emit("stale"));
async function submit() {
  if (!reason.value.trim()) return;
  if (await run(async () => void (await props.action(reason.value.trim())))) emit("done");
}
</script>
<template>
  <PgDialog :title="title" :dirty="!!reason" :busy="busy" :error="error" @close="emit('close')">
    <p>{{ message }}</p>
    <div class="pg-form">
      <label>原因（必填）<textarea v-model="reason" data-reason rows="3" maxlength="500"></textarea></label>
    </div>
    <template #actions>
      <button type="button" class="primary danger" data-submit :disabled="busy || !reason.trim()" @click="submit">{{ confirmText }}</button>
    </template>
  </PgDialog>
</template>
