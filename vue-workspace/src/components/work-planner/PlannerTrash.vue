<script setup lang="ts">
// 已刪除：只列自己是交辦人、30 天內的工作。
import { computed, onMounted, ref } from "vue";
import Modal from "../Modal.vue";
import { api } from "../../api";
import type { PlannerStore } from "../../lib/work-planner-store";
import { diffDays, formatDate } from "../../../../lib/workspace/work-planner/rules";
import type { PlannerTask } from "../../../../lib/workspace/work-planner/types";

const props = defineProps<{ planner: PlannerStore }>();
const tasks = ref<PlannerTask[]>([]);
const loading = ref(true);
const error = ref("");
const today = computed(() => props.planner.board.value?.today || "");

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const circle = props.planner.board.value?.circle?.id || "";
    tasks.value = (await api<{ tasks: PlannerTask[] }>(`work-planner/trash?circle=${encodeURIComponent(circle)}`)).tasks;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const taipeiDate = (value: string) =>
  value.length === 10 ? value : new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date(value));
const deletedOn = (task: PlannerTask) => (task.deletedAt ? taipeiDate(task.deletedAt) : "");
const daysLeft = (task: PlannerTask) => Math.max(0, 30 - diffDays(deletedOn(task) || today.value, today.value));

async function restore(task: PlannerTask) {
  if (await props.planner.restoreTask(task.id, task.title)) await load();
}
</script>

<template>
  <Modal title="已刪除" :busy="planner.busy.value" dialog-class="planner-dialog" @cancel="planner.closeDialog()">
    <p class="planner-note">這裡列出你交辦、30 天內刪除的工作。超過 30 天就不能救回。</p>
    <p v-if="planner.failure.value" class="planner-error" role="alert">{{ planner.failure.value }}</p>
    <div v-if="loading" class="planner-empty" role="status">載入中…</div>
    <div v-else-if="error" class="notice error" role="alert">{{ error }}<button type="button" @click="load">重試</button></div>
    <div v-else-if="!tasks.length" class="planner-empty">沒有可以救回的工作。</div>
    <ul v-else class="planner-list">
      <li v-for="t in tasks" :key="t.id">
        <div>
          <strong>{{ t.title }}</strong>
          <span class="planner-note">負責人：{{ planner.memberName(t.ownerId) }}・{{ formatDate(deletedOn(t) || null) }} 刪除・剩 {{ daysLeft(t) }} 天</span>
        </div>
        <button type="button" :disabled="planner.busy.value" @click="restore(t)">救回</button>
      </li>
    </ul>
    <div class="dialog-actions"><button type="button" @click="planner.closeDialog()">關閉</button></div>
  </Modal>
</template>
