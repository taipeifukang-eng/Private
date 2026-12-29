<script setup lang="ts">
import { computed, inject } from "vue";
import { PLANNER } from "../../lib/work-planner-store";
import {
  STATUS_LABEL, canChangeStatus, canReturn, diffDays, formatDate, isLate, isMoved,
} from "../../../../lib/workspace/work-planner/rules";
import type { PlannerStatus, PlannerTask } from "../../../../lib/workspace/work-planner/types";

const props = defineProps<{ task: PlannerTask; mode: "todo" | "given" | "out" | "view" }>();
const planner = inject(PLANNER)!;
const statuses = Object.entries(STATUS_LABEL) as [PlannerStatus, string][];

const me = computed(() => planner.board.value!.me);
const edit = computed(() => planner.board.value!.caps.edit);
const today = computed(() => planner.board.value!.today);
const late = computed(() => isLate(props.task, today.value));
const projectName = computed(() => planner.board.value!.projects.find((p) => p.id === props.task.projectId)?.name ?? "日常工作");

function pick(status: PlannerStatus) {
  if (status !== props.task.status) void planner.setStatus(props.task, status);
}
</script>

<template>
  <div class="row" :class="{ late }" :data-task="task.id">
    <div class="info">
      <button type="button" class="name" @click="planner.openTask(task.id)">{{ task.title }}</button>
      <div class="meta">
        <span>{{ projectName }}</span>
        <span v-if="mode === 'out' || mode === 'view'">負責人：{{ planner.memberName(task.ownerId) }}</span>
        <span v-if="mode !== 'out' && task.requesterId !== task.ownerId">由{{ planner.memberName(task.requesterId) }}交辦</span>
        <span v-if="task.isPrivate" class="badge private">私人</span>
        <span v-if="isMoved(task)" class="badge moved">日期改過</span>
        <span v-if="task.returnReason" class="badge returned">被退回</span>
      </div>
      <div v-if="task.returnReason" class="reason">退回原因：{{ task.returnReason }}</div>
      <div v-if="task.status === 'blocked' && task.blockReason" class="reason">卡住原因：{{ task.blockReason }}</div>
      <div v-if="mode === 'out' && isMoved(task) && task.lastMoveReason" class="reason">改期原因：{{ task.lastMoveReason }}</div>
    </div>
    <div class="due" :class="{ late }">
      <template v-if="task.dueDate">{{ formatDate(task.dueDate) }}<template v-if="late"> 逾期 {{ diffDays(task.dueDate, today) }} 天</template></template>
      <span v-else class="muted">未排日期</span>
    </div>
    <div class="right">
      <div v-if="edit && canChangeStatus(task, me)" class="seg" role="group" :aria-label="`${task.title} 的狀態`">
        <button
          v-for="[key, label] in statuses" :key="key" type="button" :data-status="key"
          :aria-pressed="task.status === key" :disabled="planner.busy.value" @click="pick(key)"
        >{{ label }}</button>
      </div>
      <template v-else>
        <span v-if="late" class="badge is-late">逾期</span>
        <span class="badge" :class="`s-${task.status}`">{{ STATUS_LABEL[task.status] }}</span>
      </template>
      <button v-if="edit && canReturn(task, me)" type="button" class="send-back" :disabled="planner.busy.value" @click="planner.returnTask(task)">退回</button>
    </div>
  </div>
</template>

<style scoped>
.row { --warn: #85591a; --warn-line: #b18b42; --warn-bg: #f8f0dc; --danger-bg: #fbeeec; --off: #ecebe5;
  display: grid; grid-template-columns: minmax(0, 1fr) 150px auto; gap: 14px; align-items: center; padding: 10px 14px; border-bottom: 1px solid var(--line); }
:root[data-theme="dark"] .row { --warn: #ecca88; --warn-bg: #423a27; --danger-bg: #46302b; --off: #20261f; }
.row:last-child { border-bottom: 0; }
.row.late { box-shadow: inset 4px 0 var(--danger); }
.name { border: 0; background: transparent; padding: 0; min-height: 0; text-align: left; white-space: normal; font-weight: 600; overflow-wrap: anywhere; }
.name:hover:not(:disabled) { background: transparent; text-decoration: underline; }
.meta { display: flex; gap: 6px 10px; flex-wrap: wrap; font-size: 13px; color: var(--muted); margin-top: 3px; align-items: center; }
.due { font-size: 14px; }
.due.late { color: var(--danger); font-weight: 700; }
.right { display: flex; justify-content: flex-end; gap: 8px; align-items: center; flex-wrap: wrap; }
.reason { font-size: 13px; color: var(--warn); overflow-wrap: anywhere; }
.seg { display: inline-flex; }
.seg button { border-radius: 0; margin-left: -1px; font-weight: 500; padding: 4px 12px; min-height: 34px; }
.seg button:first-child { border-radius: 5px 0 0 5px; margin-left: 0; }
.seg button:last-child { border-radius: 0 5px 5px 0; }
.seg button[aria-pressed="true"] { background: var(--primary); border-color: var(--primary); color: var(--surface); font-weight: 700; }
.badge { display: inline-flex; align-items: center; font-size: 13px; line-height: 1.3; padding: 1px 7px; border-radius: 4px; border: 1px solid var(--line); white-space: nowrap; font-weight: 500; }
.s-todo { color: var(--muted); }
.s-doing { background: var(--soft); border-color: var(--primary); color: var(--primary); }
.s-done { background: var(--off); color: var(--muted); }
.s-blocked { background: var(--warn-bg); border-color: var(--warn-line); color: var(--warn); }
.is-late, .returned { background: var(--danger-bg); border-color: var(--danger); color: var(--danger); font-weight: 700; }
.moved { border-style: dashed; border-color: var(--warn-line); color: var(--warn); }
.private { border-style: dotted; border-color: var(--muted); color: var(--muted); }
@media (max-width: 1100px) {
  .row { grid-template-columns: minmax(0, 1fr) auto; }
  .right { grid-column: 1 / -1; justify-content: flex-start; }
}
@media (max-width: 760px) {
  .row { grid-template-columns: minmax(0, 1fr); gap: 6px; padding: 12px; }
  .right { grid-column: auto; }
  .name { min-height: 44px; display: flex; align-items: center; }
  .seg { width: 100%; }
  .seg button { flex: 1; min-height: 44px; padding: 4px; }
  .send-back { min-height: 44px; }
}
</style>
