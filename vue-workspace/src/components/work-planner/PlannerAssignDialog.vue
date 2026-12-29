<script setup lang="ts">
// 一次交辦多件：一行一件，最多 20 件，全部成功或全部不建。
import { computed, onMounted, ref } from "vue";
import Modal from "../Modal.vue";
import type { PlannerStore } from "../../lib/work-planner-store";
import { DATE_MAX, DATE_MIN, errorText, inDateRange } from "../../../../lib/workspace/work-planner/rules";

const props = defineProps<{ planner: PlannerStore; ownerId?: string }>();
const board = computed(() => props.planner.board.value);
// 開著視窗時被移出工作圈，畫面會換到另一個圈；內容不可送到那一圈
const openedIn = board.value?.circle?.id;
const moved = computed(() => board.value?.circle?.id !== openedIn);
const members = computed(() => board.value?.members.filter((m) => m.isActive) || []);
const projects = computed(() => board.value?.projects.filter((p) => !p.archived) || []);
const owner = ref(props.ownerId || "");
const due = ref("");
const projectId = ref("");
const text = ref("");
const isPrivate = ref(false);
const problem = ref("");
const lines = computed(() => text.value.split("\n").map((s) => s.trim()).filter(Boolean));
const ownerInput = ref<HTMLSelectElement>();
const textInput = ref<HTMLTextAreaElement>();
const dueInput = ref<HTMLInputElement>();
onMounted(() => (owner.value ? textInput.value : ownerInput.value)?.focus());

async function submit() {
  const fail = (message: string, element?: HTMLElement) => {
    problem.value = message;
    element?.focus();
  };
  if (!owner.value) return fail("請先選負責人。", ownerInput.value);
  if (!lines.value.length) return fail("請至少輸入一件工作，一行一件。", textInput.value);
  if (lines.value.length > 20) return fail("一次最多 20 件，請分次交辦。", textInput.value);
  const long = lines.value.findIndex((line) => line.length > 60);
  if (long >= 0) return fail(`第 ${long + 1} 件超過 60 個字，請改短一點。`, textInput.value);
  if (dueInput.value?.validity.badInput) return fail("日期沒有填完整。請把年、月、日都填好，或整欄清空。", dueInput.value);
  if (due.value && !inDateRange(due.value)) return fail(errorText("invalid_dates"), dueInput.value);
  if (moved.value) return;
  problem.value = "";
  const tasks = lines.value.map((title) => ({
    title, ownerId: owner.value, dueDate: due.value || null, projectId: projectId.value || null, isPrivate: isPrivate.value,
  }));
  if (await props.planner.createTasks(tasks, `已交辦 ${tasks.length} 件給${props.planner.memberName(owner.value)}`, openedIn)) props.planner.closeDialog();
}
</script>

<template>
  <Modal title="交辦工作" :busy="planner.busy.value" dialog-class="planner-dialog" @cancel="planner.closeDialog()">
    <form novalidate @submit.prevent="submit">
      <p v-if="moved" class="notice error" role="alert">你已不在原本的工作圈，這些內容沒有送出。請先複製需要的文字，再關閉視窗。</p>
      <div class="planner-fields">
        <label>負責人
          <select ref="ownerInput" v-model="owner" name="owner">
            <option value="">請選擇</option>
            <option v-for="m in members" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
        </label>
        <label>截止日（可不填）<input ref="dueInput" v-model="due" type="date" name="due" :min="DATE_MIN" :max="DATE_MAX" /></label>
        <label class="wide">所屬專案
          <select v-model="projectId" name="project">
            <option value="">不屬於專案（日常工作）</option>
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </label>
        <label class="wide">工作內容（一行一件，可一次派多件）
          <textarea ref="textInput" v-model="text" name="lines" rows="5" placeholder="整理春節班表&#10;確認冷藏設備保固"></textarea>
          <span class="planner-note">目前 {{ lines.length }} 件</span>
        </label>
        <label class="planner-check wide"><input v-model="isPrivate" type="checkbox" />私人（只有負責人與你看得到）</label>
      </div>
      <p v-if="problem || planner.failure.value" class="planner-error" role="alert">{{ problem || planner.failure.value }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="planner.busy.value" @click="planner.closeDialog()">取消</button>
        <button type="submit" class="primary" :disabled="planner.busy.value || moved">{{ planner.busy.value ? "送出中…" : "交辦出去" }}</button>
      </div>
    </form>
  </Modal>
</template>
