<script setup lang="ts">
// 工作月表：電腦是日期×成員的表格，手機（≤760px）是逐日清單。
import { computed, inject, nextTick, onActivated, onMounted, ref, watch } from "vue";
import { PLANNER, type PlannerStore } from "../../lib/work-planner-store";
import { STATUS_LABEL, addDays, formatDate, isLate, isOffDay } from "../../../../lib/workspace/work-planner/rules";
import type { PlannerTask } from "../../../../lib/workspace/work-planner/types";

const planner = inject(PLANNER)! as PlannerStore;
const board = computed(() => planner.board.value!);
const today = computed(() => board.value.today);
const month = ref(today.value.slice(0, 7));
const stat = ref<"" | "done" | "open" | "late">("");
const onlyMine = ref(false);
const hideDone = ref(false);
const person = ref("");
const showPast = ref(false);
const quick = ref<{ date: string; owner: string; text: string } | null>(null);
const narrow = computed(() => planner.narrow.value);
const canAdd = computed(() => board.value.caps.edit);

const holidays = computed(() => new Map(board.value.holidays.map((h) => [h.date, h])));
const days = computed(() => {
  const [y, m] = month.value.split("-").map(Number);
  return Array.from({ length: new Date(Date.UTC(y, m, 0)).getUTCDate() }, (_, i) => `${month.value}-${String(i + 1).padStart(2, "0")}`);
});
const monthLabel = computed(() => `${Number(month.value.slice(0, 4))} 年 ${Number(month.value.slice(5))} 月`);
const projectNames = computed(() => new Map(board.value.projects.map((p) => [p.id, p.name])));
// 有效成員之外，這個月還有工作的已移出者也要有欄位，工作才不會消失
const people = computed(() =>
  board.value.members.filter((m) => m.isActive || board.value.tasks.some((t) => t.ownerId === m.id && t.dueDate?.startsWith(month.value))),
);
const only = computed(() => (narrow.value ? person.value : onlyMine.value ? board.value.me : ""));
const columns = computed(() => (only.value ? people.value.filter((m) => m.id === only.value) : people.value));

const inMonth = computed(() => board.value.tasks.filter((t) => t.dueDate?.startsWith(month.value) && (!only.value || t.ownerId === only.value)));
const stats = computed(() => [
  { key: "" as const, label: "本月總數", count: inMonth.value.length },
  { key: "done" as const, label: "完成", count: inMonth.value.filter((t) => t.status === "done").length },
  { key: "open" as const, label: "未完成", count: inMonth.value.filter((t) => t.status !== "done").length },
  { key: "late" as const, label: "逾期", count: inMonth.value.filter((t) => isLate(t, today.value)).length },
]);

type Card = { task: PlannerTask; start: boolean };
const cards = computed(() => {
  const map = new Map<string, Card[]>();
  const put = (date: string, task: PlannerTask, start: boolean) => {
    const key = `${date}|${task.ownerId}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push({ task, start });
  };
  const s = stat.value;
  const pass = (t: PlannerTask) => !s || (s === "done" ? t.status === "done" : s === "open" ? t.status !== "done" : isLate(t, today.value));
  const hidden = (t: PlannerTask) => hideDone.value && s !== "done" && t.status === "done";
  for (const t of board.value.tasks) if (t.dueDate && pass(t) && !hidden(t)) put(t.dueDate, t, false);
  if (!s)
    for (const t of board.value.tasks)
      if (t.startDate && t.dueDate && t.startDate !== t.dueDate && !hidden(t)) put(t.startDate, t, true);
  return map;
});
const cell = (date: string, owner: string): Card[] => cards.value.get(`${date}|${owner}`) || [];
const hasCards = (date: string) => columns.value.some((m) => cell(date, m.id).length);

const off = (date: string) => isOffDay(date, holidays.value);
const dayNote = (date: string) => holidays.value.get(date)?.name || (off(date) ? "週末" : "");
const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
const hidesPast = computed(() => narrow.value && month.value === today.value.slice(0, 7) && !stat.value);
const listDays = computed(() =>
  days.value.filter(
    (d) => (!hidesPast.value || showPast.value || d >= today.value) && (!stat.value || hasCards(d) || quick.value?.date === d),
  ),
);

const wrap = ref<HTMLElement>();
function placeToday() {
  const box = wrap.value;
  if (!box) return;
  let row = box.querySelector<HTMLElement>("tr.today");
  for (let i = 0; row?.previousElementSibling && i < 4; i++) row = row.previousElementSibling as HTMLElement;
  box.scrollTop = row ? Math.max(0, row.offsetTop - (box.querySelector("thead")?.offsetHeight || 0)) : 0;
}
let scroll = 0;
const keepScroll = () => (scroll = wrap.value?.scrollTop || 0);
onMounted(placeToday);
onActivated(() => wrap.value && scroll && (wrap.value.scrollTop = scroll));
watch([month, narrow], () => nextTick(placeToday));
watch([month, stat, onlyMine, person, narrow], () => (quick.value = null));

function goMonth(step: number) {
  if (!step) month.value = today.value.slice(0, 7);
  else {
    const [y, m] = month.value.split("-").map(Number);
    month.value = new Date(Date.UTC(y, m - 1 + step, 1)).toISOString().slice(0, 7);
  }
}

async function openQuick(date: string, owner: string) {
  stat.value = "";
  await nextTick(); // 等清除篩選的 watch 跑完再開輸入框
  quick.value = { date, owner, text: "" };
  await nextTick();
  focusQuick();
}
const root = ref<HTMLElement>();
const focusQuick = () => root.value?.querySelector<HTMLInputElement>(".planner-quick input")?.focus();
async function submitQuick() {
  const q = quick.value;
  if (!q || planner.busy.value) return;
  const title = q.text.trim();
  if (!title) {
    planner.notify("請先輸入工作名稱。");
    return;
  }
  const message = q.owner === board.value.me ? `已新增「${title}」` : `已交辦「${title}」給${planner.memberName(q.owner)}`;
  // 送出時先清空，接著打的下一件才不會被成功後的清空蓋掉；失敗且還沒打字就放回去
  q.text = "";
  if (!(await planner.createTasks([{ title, ownerId: q.owner, dueDate: q.date }], message)) && !q.text) q.text = title;
  await nextTick();
  focusQuick();
}
function onQuickEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  submitQuick();
}
function onQuickEsc(event: KeyboardEvent) {
  if (!event.isComposing) quick.value = null;
}
const activeMembers = computed(() => board.value.members.filter((m) => m.isActive));
const isMe = (id: string) => (id === board.value.me ? "（我）" : "");
const isActiveMember = (id: string) => activeMembers.value.some((m) => m.id === id);
</script>

<template>
  <div ref="root" class="planner-month">
    <div class="planner-toolbar">
      <div class="planner-inline">
        <button type="button" @click="goMonth(-1)">上月</button>
        <button type="button" @click="goMonth(0)">本月</button>
        <button type="button" @click="goMonth(1)">下月</button>
        <strong class="period">{{ monthLabel }}</strong>
      </div>
      <div class="stats">
        <button v-for="s in stats" :key="s.key" type="button" class="stat" :class="{ late: s.key === 'late' }" :data-stat="s.key || 'all'"
          :aria-pressed="stat === s.key" @click="stat = stat === s.key ? '' : s.key">{{ s.label }} <b>{{ s.count }}</b></button>
      </div>
      <label v-if="!narrow" class="planner-check"><input v-model="onlyMine" type="checkbox" name="onlyMine" />只看我的</label>
      <label class="planner-check"><input v-model="hideDone" type="checkbox" name="hideDone" />隱藏已完成</label>
    </div>

    <template v-if="narrow">
      <div class="planner-chips" role="group" aria-label="看誰的工作">
        <button type="button" :aria-pressed="person === ''" @click="person = ''">全部</button>
        <button v-for="m in people" :key="m.id" type="button" :aria-pressed="person === m.id" @click="person = m.id">{{ m.name }}{{ isMe(m.id) }}</button>
      </div>
      <div class="days">
        <button v-if="hidesPast && today.slice(8) !== '01'" type="button" :aria-expanded="showPast" @click="showPast = !showPast">
          {{ showPast ? "收起今天以前的日期" : `看 ${short(month + "-01")} 到 ${short(addDays(today, -1))}` }}
        </button>
        <section v-for="d in listDays" :key="d" class="day" :class="{ off: off(d), today: d === today }" :data-day="d">
          <div class="day-head">
            <h3>{{ formatDate(d) }}{{ d === today ? " 今天" : "" }} <span class="planner-note">{{ dayNote(d) || (hasCards(d) ? "" : "沒有工作") }}</span></h3>
            <button v-if="canAdd" type="button" :aria-label="`在 ${short(d)} 新增工作`"
              @click="openQuick(d, person && isActiveMember(person) ? person : board.me)">＋</button>
          </div>
          <template v-for="m in columns" :key="m.id">
            <template v-if="cell(d, m.id).length">
              <div class="person">{{ m.name }}</div>
              <button v-for="c in cell(d, m.id)" :key="c.task.id + c.start" type="button" class="planner-card" :data-task="c.task.id"
                :class="c.start ? 'start' : [c.task.status, { late: isLate(c.task, today) }]" @click="planner.openTask(c.task.id)">
                <span class="t">{{ c.start ? "開始：" : "" }}{{ c.task.title }}</span>
                <span class="m">
                  <span v-if="c.start" class="p">{{ short(c.task.dueDate!) }} 截止</span>
                  <template v-else>
                    <span v-if="isLate(c.task, today)" class="planner-badge late">逾期</span>
                    <span class="planner-badge" :class="'s-' + c.task.status">{{ STATUS_LABEL[c.task.status] }}</span>
                    <span v-if="c.task.returnReason" class="planner-badge late">被退回</span>
                    <span v-if="c.task.isPrivate" class="planner-badge private">私人</span>
                  </template>
                  <span v-if="c.task.projectId" class="p">{{ projectNames.get(c.task.projectId) }}</span>
                </span>
                <span v-if="!c.start && c.task.requesterId !== c.task.ownerId" class="p">由{{ planner.memberName(c.task.requesterId) }}交辦</span>
              </button>
            </template>
          </template>
          <form v-if="quick && quick.date === d" class="planner-quick" @submit.prevent="submitQuick">
            <select v-model="quick.owner" name="quickOwner" aria-label="負責人">
              <option v-for="m in activeMembers" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select>
            <input v-model="quick.text" name="quickTitle" maxlength="60" autocomplete="off" :aria-label="`${short(d)} 的新工作名稱`"
              placeholder="工作名稱，按 Enter 新增" @keydown.enter.prevent="onQuickEnter" @keydown.esc.prevent="onQuickEsc" />
            <div class="planner-inline">
              <button type="submit" class="primary" :disabled="planner.busy.value">{{ planner.busy.value ? "送出中…" : "新增" }}</button>
              <button type="button" @click="quick = null">完成輸入</button>
            </div>
          </form>
        </section>
        <div v-if="!listDays.length" class="planner-empty">這個月沒有符合的工作。</div>
      </div>
    </template>

    <div v-else ref="wrap" class="month-wrap" @scroll="keepScroll">
      <table :class="{ solo: onlyMine }" :style="{ minWidth: onlyMine ? '0' : `${112 + columns.length * 170}px` }">
        <thead>
          <tr>
            <th scope="col">日期</th>
            <th v-for="m in columns" :key="m.id" scope="col">
              {{ m.name }}{{ isMe(m.id) }}<small>{{ m.isActive ? m.title : "已移出" }}</small>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in days" :key="d" :class="{ off: off(d), today: d === today }" :data-day="d">
            <th scope="row">{{ formatDate(d) }}<small v-if="d === today || dayNote(d)">{{ d === today ? "今天" : dayNote(d) }}</small></th>
            <td v-for="m in columns" :key="m.id" :data-owner="m.id">
              <button v-for="c in cell(d, m.id)" :key="c.task.id + c.start" type="button" class="planner-card" :data-task="c.task.id"
                :class="c.start ? 'start' : [c.task.status, { late: isLate(c.task, today) }]" @click="planner.openTask(c.task.id)">
                <span class="t">{{ c.start ? "開始：" : "" }}{{ c.task.title }}</span>
                <span class="m">
                  <span v-if="c.start" class="p">{{ short(c.task.dueDate!) }} 截止</span>
                  <template v-else>
                    <span v-if="isLate(c.task, today)" class="planner-badge late">逾期</span>
                    <span class="planner-badge" :class="'s-' + c.task.status">{{ STATUS_LABEL[c.task.status] }}</span>
                    <span v-if="c.task.returnReason" class="planner-badge late">被退回</span>
                    <span v-if="c.task.isPrivate" class="planner-badge private">私人</span>
                  </template>
                  <span v-if="c.task.projectId" class="p">{{ projectNames.get(c.task.projectId) }}</span>
                </span>
                <span v-if="!c.start && c.task.requesterId !== c.task.ownerId" class="p">由{{ planner.memberName(c.task.requesterId) }}交辦</span>
              </button>
              <form v-if="quick && quick.date === d && quick.owner === m.id" class="planner-quick" @submit.prevent="submitQuick">
                <input v-model="quick.text" name="quickTitle" maxlength="60" autocomplete="off" :aria-label="`${short(d)} 給${m.name}的新工作名稱`"
                  placeholder="工作名稱，按 Enter 新增" @keydown.enter.prevent="onQuickEnter" @keydown.esc.prevent="onQuickEsc" />
                <span class="planner-note">Enter 連續新增，Esc 結束</span>
              </form>
              <button v-else-if="canAdd && m.isActive" type="button" class="add" :aria-label="`在 ${short(d)} 幫${m.name}新增工作`" @click="openQuick(d, m.id)">＋</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.period { font-size: 18px; min-width: 128px; margin-left: 8px; }
.stats { display: flex; gap: 8px; }
.stat { display: flex; align-items: baseline; gap: 8px; font-weight: 500; padding: 4px 14px; }
.stat b { font-size: 20px; }
.stat[aria-pressed="true"] { border-color: var(--primary); background: var(--soft); box-shadow: inset 0 -3px var(--primary); }
.stat.late b { color: var(--danger); }
.month-wrap { position: relative; overflow: auto; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); height: max(420px, calc(100dvh - 380px)); }
table { border-collapse: separate; border-spacing: 0; width: 100%; table-layout: fixed; }
th, td { border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); vertical-align: top; text-align: left; }
thead th { position: sticky; top: 0; z-index: 3; background: var(--soft); padding: 9px 10px; font-size: 14px; white-space: normal; overflow-wrap: anywhere; }
thead th:first-child { left: 0; z-index: 4; width: 112px; }
tbody th { position: sticky; left: 0; z-index: 2; background: var(--surface); padding: 8px 10px; font-weight: 600; font-size: 14px; }
th small { display: block; font-size: 13px; font-weight: 400; color: var(--muted); }
td { padding: 5px; height: 52px; }
tr.off td, tr.off th { background: var(--off); color: var(--muted); }
tr.today td, tr.today th { background: var(--today); border-bottom: 2px solid var(--today-line); }
tr.today th { box-shadow: inset 4px 0 var(--today-line); }
.add { display: block; width: 100%; min-height: 24px; padding: 0; border: 1px dashed transparent; background: transparent; color: var(--muted); opacity: 0; }
td:hover .add, .add:focus-visible, tr.today .add { opacity: 1; border-color: var(--line); }
@media (hover: none) { .add { opacity: 1; } }
.days { display: flex; flex-direction: column; gap: 8px; }
.day { border: 1px solid var(--line); border-radius: 6px; background: var(--surface); padding: 8px 10px; }
.day.off { background: var(--off); }
.day.today { border: 2px solid var(--today-line); background: var(--today); }
.day-head { display: flex; align-items: center; gap: 8px; }
.day-head h3 { flex: 1; font-size: 15px; margin: 0; }
.day-head button { min-width: 44px; }
.person { font-size: 13px; color: var(--muted); font-weight: 700; margin: 8px 0 3px; }
@media (max-width: 760px) {
  .period { min-width: 0; flex: 1; font-size: 16px; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); width: 100%; gap: 6px; }
  .stat { flex-direction: column; align-items: center; gap: 0; padding: 4px 2px; font-size: 13px; }
}
</style>
