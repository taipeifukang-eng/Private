<script setup lang="ts">
import { computed, ref } from "vue";
import Modal from "../Modal.vue";
import { DUE_REASON_MAX, DUE_NOTE_MAX, DUE_STATUS_LABELS, setDueStatus, type DueStatus, type DueStatusResult } from "../../lib/ga-due-board";
import type { DueItemRef } from "../../../../lib/workspace/general-affairs/due-board-rules";

// 批次標示到期提醒的處理狀態：預先選好目標狀態；「不需處理」必須填原因。伺服端逐筆各自成敗，略過的項目在結果裡列出原因。
const props = defineProps<{ items: DueItemRef[]; status: DueStatus }>();
const emit = defineEmits<{ close: []; done: [result: DueStatusResult] }>();
const status = ref<DueStatus>(props.status);
const reason = ref("");
const note = ref("");
const busy = ref(false);
const error = ref("");
const result = ref<DueStatusResult | null>(null);
const needReason = computed(() => status.value === "NOT_NEEDED");
const OPTIONS: DueStatus[] = ["PENDING", "IN_PROGRESS", "DONE", "NOT_NEEDED"];

async function submit() {
  if (busy.value) return;
  error.value = "";
  if (needReason.value && !reason.value.trim()) { error.value = "標示「不需處理」必須填寫原因"; return; }
  busy.value = true;
  try {
    result.value = (await setDueStatus(props.items, status.value, needReason.value ? reason.value.trim() : "", note.value.trim())).data;
    emit("done", result.value);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal title="標示處理狀態" :busy="busy" @cancel="emit('close')">
    <template v-if="!result">
      <p>已選 <strong data-testid="due-status-count">{{ items.length }}</strong> 筆提醒。標成「已完成」或「不需處理」後，會從看板移出；到期日改變（例如續約、展延保固）會重新提醒。</p>
      <fieldset class="opts">
        <legend>處理狀態</legend>
        <label v-for="o in OPTIONS" :key="o"><input v-model="status" type="radio" name="due-status" :value="o" :data-testid="`due-status-${o}`" />{{ DUE_STATUS_LABELS[o] }}</label>
      </fieldset>
      <label v-if="needReason" class="field">不需處理的原因（必填）<textarea v-model="reason" rows="2" :maxlength="DUE_REASON_MAX" data-testid="due-status-reason" placeholder="例如：設備已汰換、合約已改為自動續約" /></label>
      <label class="field">備註（選填）<textarea v-model="note" rows="2" :maxlength="DUE_NOTE_MAX" data-testid="due-status-note" /></label>
      <p v-if="error" class="notice error" role="alert" data-testid="due-status-error">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button type="button" class="primary" :disabled="busy" data-testid="due-status-ok" @click="submit">{{ busy ? "處理中…" : "確認標示" }}</button>
      </div>
    </template>
    <template v-else>
      <p class="notice success" role="status" data-testid="due-status-result">已更新 {{ result.updated }} 筆<template v-if="result.unchanged">，{{ result.unchanged }} 筆狀態本來就是這樣</template><template v-if="result.skipped.length">，{{ result.skipped.length }} 筆略過</template>。</p>
      <ul v-if="result.skipped.length" class="skipped" data-testid="due-status-skipped">
        <li v-for="(s, i) in result.skipped" :key="i">{{ s.reason }}</li>
      </ul>
      <div class="dialog-actions"><button type="button" class="primary" data-testid="due-status-close" @click="emit('close')">關閉</button></div>
    </template>
  </Modal>
</template>

<style scoped>
.opts { display: flex; flex-wrap: wrap; gap: 14px; border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin: 0 0 12px; }
.opts label { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; }
.field { display: grid; gap: 6px; margin-bottom: 12px; }
.skipped { margin: 0 0 12px; padding-left: 18px; font-size: 13px; color: var(--muted); }
</style>
