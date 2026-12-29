<script setup lang="ts">
import { computed, inject, ref } from "vue";
import { PLANNER } from "../../lib/work-planner-store";
import { isLate, weekRange } from "../../../../lib/workspace/work-planner/rules";
import type { PlannerTask } from "../../../../lib/workspace/work-planner/types";
import PlannerTaskRow from "./PlannerTaskRow.vue";

type Tab = "todo" | "given" | "out";
const planner = inject(PLANNER)!;
const tab = ref<Tab>("todo");
const HINT: Record<Tab, string> = {
  todo: "所有由你負責、還沒完成的工作。",
  given: "其中由別人交辦給你的部分。改截止日需要填原因。",
  out: "你交辦給別人的工作。狀態由負責人更新。",
};

const byDue = (a: PlannerTask, b: PlannerTask) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
const open = (list: PlannerTask[]) => list.filter((t) => t.status !== "done");
const lists = computed(() => {
  const { tasks, me } = planner.board.value!;
  const live = tasks.filter((t) => !t.deletedAt);
  const todo = live.filter((t) => t.ownerId === me);
  return { todo, given: todo.filter((t) => t.requesterId !== me), out: live.filter((t) => t.requesterId === me && t.ownerId !== me) };
});
const tabs = computed(() =>
  ([["todo", "我要做的"], ["given", "別人交辦給我的"], ["out", "我交辦出去的"]] as [Tab, string][])
    .map(([key, label]) => ({ key, label, count: open(lists.value[key]).length })));
const done = computed(() => lists.value[tab.value].filter((t) => t.status === "done").sort(byDue));
const groups = computed(() => {
  const { today } = planner.board.value!;
  const end = weekRange(today).end;
  const active = open(lists.value[tab.value]).sort(byDue);
  return [
    { title: "逾期", late: true, items: active.filter((t) => isLate(t, today)) },
    { title: "今天與本週", late: false, items: active.filter((t) => !!t.dueDate && t.dueDate >= today && t.dueDate <= end) },
    { title: "之後", late: false, items: active.filter((t) => !!t.dueDate && t.dueDate > end) },
    { title: "未排日期", late: false, items: active.filter((t) => !t.dueDate) },
  ].filter((g) => g.items.length);
});
</script>

<template>
  <div v-if="planner.board.value" class="mine">
    <div class="bar-top">
      <div class="chips" role="group" aria-label="我的工作分類">
        <button v-for="x in tabs" :key="x.key" type="button" :data-tab="x.key" :aria-pressed="tab === x.key" @click="tab = x.key">{{ x.label }} {{ x.count }}</button>
      </div>
      <span class="note">{{ HINT[tab] }}</span>
      <button v-if="planner.board.value.caps.edit" type="button" class="trash" @click="planner.openTrash()">已刪除</button>
    </div>
    <section v-for="g in groups" :key="g.title" class="sect">
      <h2 :class="{ late: g.late }">{{ g.title }}<span class="count">{{ g.items.length }} 件</span></h2>
      <div class="panel"><PlannerTaskRow v-for="t in g.items" :key="t.id" :task="t" :mode="tab" /></div>
    </section>
    <div v-if="!groups.length" class="panel nothing">
      {{ tab === "out" ? "目前沒有交辦中的工作。新增工作時負責人選別人，就是交辦。" : "目前沒有未完成的工作。" }}
    </div>
    <details v-if="done.length">
      <summary>已完成 {{ done.length }} 件</summary>
      <div class="panel"><PlannerTaskRow v-for="t in done" :key="t.id" :task="t" :mode="tab" /></div>
    </details>
  </div>
</template>

<style scoped>
.mine { max-width: 1200px; }
.bar-top { display: flex; align-items: center; gap: 12px 18px; flex-wrap: wrap; margin-bottom: 12px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chips button { font-weight: 500; border-radius: 999px; }
.chips button[aria-pressed="true"] { background: var(--primary); border-color: var(--primary); color: var(--surface); }
.note, .count { font-size: 13px; color: var(--muted); font-weight: 400; }
.trash { margin-left: auto; }
.sect { margin-bottom: 18px; }
.sect h2 { font-size: 15px; margin-bottom: 6px; display: flex; gap: 8px; align-items: center; }
.sect h2.late { color: var(--danger); }
.panel { border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
.nothing { padding: 28px 16px; text-align: center; color: var(--muted); margin-bottom: 18px; }
summary { min-height: 44px; display: flex; align-items: center; font-weight: 600; color: var(--muted); cursor: pointer; }
@media (max-width: 760px) {
  .chips button, .trash { min-height: 44px; padding: 6px 9px; }
}
</style>
