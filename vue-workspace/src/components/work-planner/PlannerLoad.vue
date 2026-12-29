<script setup lang="ts">
import { computed, inject, ref } from "vue";
import { PLANNER } from "../../lib/work-planner-store";
import { formatDate, isLate, weekRange } from "../../../../lib/workspace/work-planner/rules";
import PlannerTaskRow from "./PlannerTaskRow.vue";

const planner = inject(PLANNER)!;
const expanded = ref(planner.board.value?.me ?? "");

const week = computed(() => weekRange(planner.board.value!.today));
const cards = computed(() => {
  const { members, tasks, today } = planner.board.value!;
  const { start, end } = week.value;
  const inWeek = (date: string | null) => !!date && date >= start && date <= end;
  return members
    .map((member) => {
      const mine = tasks.filter((t) => t.ownerId === member.id && !t.deletedAt);
      const open = mine.filter((t) => t.status !== "done");
      return {
        member,
        open: [...open].sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999")),
        nums: [
          { label: "未完成", n: open.length, tone: "" },
          { label: "逾期", n: mine.filter((t) => isLate(t, today)).length, tone: "late" },
          { label: "卡住", n: mine.filter((t) => t.status === "blocked").length, tone: "warn" },
          { label: "本週到期", n: open.filter((t) => inWeek(t.dueDate)).length, tone: "" },
          { label: "本週完成", n: mine.filter((t) => t.status === "done" && inWeek(t.doneDate)).length, tone: "" },
        ],
      };
    })
    // 已移出的人只有還掛著未完成工作時才列出
    .filter((c) => c.member.isActive || c.open.length);
});
const current = computed(() => cards.value.find((c) => c.member.id === expanded.value));
const toggle = (id: string) => (expanded.value = expanded.value === id ? "" : id);
</script>

<template>
  <div v-if="planner.board.value" class="load">
    <div class="bar-top">
      <button v-if="planner.board.value.caps.edit" type="button" class="primary assign-all" @click="planner.assign()">交辦工作</button>
      <span class="note">本週是 {{ formatDate(week.start) }} 到 {{ formatDate(week.end) }}。點主管名稱看他的工作。看不到的私人工作不列入件數。</span>
    </div>
    <div class="people">
      <template v-for="c in cards" :key="c.member.id">
        <article class="panel pcard" :class="{ open: expanded === c.member.id }" :data-member="c.member.id">
          <button type="button" class="pname" :aria-expanded="expanded === c.member.id" @click="toggle(c.member.id)">
            <span class="who">
              {{ c.member.name }}{{ c.member.id === planner.board.value.me ? "（我）" : "" }}
              <small v-if="c.member.title || !c.member.isActive">{{ c.member.title }}{{ c.member.isActive ? "" : "（已移出）" }}</small>
            </span>
            <small>{{ expanded === c.member.id ? "收起" : "看工作" }}</small>
          </button>
          <dl>
            <div v-for="x in c.nums" :key="x.label"><dt>{{ x.label }}</dt><dd :class="x.n ? x.tone : 'zero'">{{ x.n }}</dd></div>
          </dl>
          <button v-if="planner.board.value.caps.edit && c.member.isActive" type="button" class="assign" @click="planner.assign(c.member.id)">交辦工作</button>
        </article>
        <!-- 手機：清單接在該人卡片下面；電腦：排在全部卡片之後 -->
        <section v-if="planner.narrow.value && expanded === c.member.id" class="expanded">
          <h2>{{ c.member.name }}未完成的工作</h2>
          <div class="panel">
            <PlannerTaskRow v-for="t in c.open" :key="t.id" :task="t" mode="view" />
            <div v-if="!c.open.length" class="nothing">沒有未完成的工作。</div>
          </div>
        </section>
      </template>
    </div>
    <section v-if="!planner.narrow.value && current" class="expanded">
      <h2>{{ current.member.name }}未完成的工作</h2>
      <div class="panel">
        <PlannerTaskRow v-for="t in current.open" :key="t.id" :task="t" mode="view" />
        <div v-if="!current.open.length" class="nothing">沒有未完成的工作。</div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.load { --warn: #85591a; }
:root[data-theme="dark"] .load { --warn: #ecca88; }
.bar-top { display: flex; align-items: center; gap: 12px 18px; flex-wrap: wrap; margin-bottom: 12px; }
.note { font-size: 13px; color: var(--muted); }
.people { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 14px; }
.panel { border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
.pcard { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.pcard.open { border-color: var(--primary); box-shadow: inset 0 3px var(--primary); }
.pname { border: 0; background: transparent; text-align: left; padding: 0; display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 17px; width: 100%; white-space: normal; }
.pname small { font-size: 13px; color: var(--muted); font-weight: 400; }
.pname > small { flex: none; }
.who small { display: block; }
dl { margin: 0; }
dl div { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid var(--line); padding: 4px 0; }
dt { color: var(--muted); font-size: 14px; }
dd { margin: 0; font-size: 19px; font-weight: 700; }
dd.late { color: var(--danger); }
dd.warn { color: var(--warn); }
dd.zero { color: var(--muted); font-weight: 400; }
.expanded { margin-top: 18px; }
.expanded h2 { margin-bottom: 8px; }
.nothing { padding: 28px 16px; text-align: center; color: var(--muted); }
@media (max-width: 760px) {
  .people { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .pcard { padding: 10px 12px; gap: 6px; }
  .pname, .assign, .assign-all { min-height: 44px; }
  dl { display: grid; grid-template-columns: repeat(5, 1fr); }
  dl div { flex-direction: column-reverse; align-items: center; border: 0; padding: 0; }
  dt { font-size: 13px; white-space: nowrap; }
  .expanded { margin-top: 0; }
}
</style>
