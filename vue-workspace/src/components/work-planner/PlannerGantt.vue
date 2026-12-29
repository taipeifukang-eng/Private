<script setup lang="ts">
import { computed, inject, nextTick, onActivated, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { PLANNER } from "../../lib/work-planner-store";
import {
  barGeometry, canvasWidth, dayWidth, dragDates, ganttRange, monthSpans, projectRows, todayScrollLeft, type GanttZoom,
} from "../../lib/work-planner-gantt";
import {
  STATUS_LABEL, canEditTask, diffDays, formatDate, isLate, isOffDay,
} from "../../../../lib/workspace/work-planner/rules";
import type { PlannerTask } from "../../../../lib/workspace/work-planner/types";

const planner = inject(PLANNER)!;
const zoom = ref<GanttZoom>("week");
const collapsed = reactive<Record<string, boolean>>({});
const wrap = ref<HTMLElement>();
const available = ref(800);
const tip = ref("");

const board = computed(() => planner.board.value);
const narrow = computed(() => planner.narrow.value);
const edit = computed(() => !!board.value?.caps.edit);
const tasks = computed(() => board.value?.tasks.filter((t) => !t.deletedAt) ?? []);
const rows = computed(() => (board.value ? projectRows(board.value.projects, tasks.value, board.value.today) : []));
const archived = computed(() => board.value?.projects.filter((p) => p.archived) ?? []);
const range = computed(() => ganttRange(tasks.value.filter((t) => t.projectId), board.value!.today));
const dw = computed(() => dayWidth(zoom.value, available.value, range.value.total, narrow.value));
const width = computed(() => canvasWidth(zoom.value, range.value.total, dw.value));
const x = (date: string) => diffDays(range.value.start, date) * dw.value;
const offMap = computed(() => new Map(board.value!.holidays.map((h) => [h.date, h])));
const months = computed(() => monthSpans(range.value.days, dw.value));
const offDays = computed(() => range.value.days.filter((d) => isOffDay(d, offMap.value)));
const ticks = computed(() => {
  const today = board.value!.today;
  const week = zoom.value === "week";
  return range.value.days
    .filter((d) => week || new Date(`${d}T00:00:00Z`).getUTCDay() === 1)
    .map((d) => {
      const day = Number(d.slice(8));
      return {
        date: d,
        now: d === today,
        off: week && isOffDay(d, offMap.value),
        label: week || dw.value * 7 < 44 ? String(day) : shortDate(d),
        width: week ? dw.value : undefined,
      };
    });
});

const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
const name = (id: string) => planner.memberName(id);

// 拖曳改日期。觸控不拖曳（點一下開視窗改），所以只處理滑鼠與觸控筆。
type Drag = { task: PlannerTask; pointerId: number; x: number; resize: boolean; moved: boolean; days: number };
const drag = ref<Drag | null>(null);
/** 已送出、還沒有結果的新日期；成功或失敗後都清掉，失敗時工作條就彈回原位 */
const pending = ref<{ id: string; startDate: string | null; dueDate: string } | null>(null);
let suppressClick = false;

function preview(task: PlannerTask) {
  const d = drag.value;
  if (d?.moved && d.task.id === task.id) return dragDates(d.task, d.days, d.resize, range.value.start);
  return pending.value?.id === task.id ? pending.value : null;
}

const groups = computed(() =>
  rows.value.map((row) => {
    const behind = row.lates.length > 0;
    const message = behind
      ? `落後 ${row.lates.length} 件・完成 ${row.done}／${row.tasks.length}`
      : row.tasks.length ? `進度正常・完成 ${row.done}／${row.tasks.length}` : "還沒有工作";
    const why = behind
      ? `落後 ${row.lates.length} 件：${row.lates.map((t) => `${t.title}（${name(t.ownerId)}，${shortDate(t.dueDate!)} 到期）`).join("、")}`
      : message;
    return {
      ...row,
      behind,
      message,
      why,
      closed: !!collapsed[row.project.id],
      summary: row.span && {
        x: x(row.span.start),
        w: (diffDays(row.span.start, row.span.end) + 1) * dw.value,
        percent: (row.done / row.tasks.length) * 100,
      },
      items: row.tasks.map((task) => bar(task)),
    };
  }));

function bar(task: PlannerTask) {
  const moving = preview(task);
  const shown = moving ? { ...task, startDate: moving.startDate, dueDate: moving.dueDate } : task;
  const geo = barGeometry(shown, range.value.start, dw.value, narrow.value);
  const late = isLate(task, board.value!.today);
  const mine = canEditTask(task, board.value!.me);
  const inside = geo && geo.w >= 52 ? STATUS_LABEL[task.status] : "";
  const span = geo ? `${shortDate(geo.from)} 到 ${shortDate(shown.dueDate!)}` : "";
  return {
    task,
    geo,
    late,
    inside,
    readonly: edit.value && !mine,
    draggable: edit.value && mine,
    dragging: !!drag.value?.moved && drag.value.task.id === task.id,
    aria: `${task.title}，${name(task.ownerId)}，${STATUS_LABEL[task.status]}${late ? "，逾期" : ""}，${span}`,
    title: edit.value && !mine ? readonlyReason(task) : `${task.title}（${span}）`,
    label: moving
      ? `截止 ${formatDate(shown.dueDate)}`
      : `${name(task.ownerId)}${inside ? "" : `・${STATUS_LABEL[task.status]}`}${late ? "・逾期" : ""}`,
    dates: task.dueDate
      ? `${task.startDate && task.startDate < task.dueDate ? `${shortDate(task.startDate)} 到 ` : ""}${shortDate(task.dueDate)}`
      : "未排",
  };
}

function readonlyReason(task: PlannerTask) {
  const other = task.requesterId !== task.ownerId ? `或${name(task.requesterId)}` : "";
  return `你不是這件工作的負責人或交辦人，只能查看。要修改請找${name(task.ownerId)}${other}。`;
}

function down(event: PointerEvent, task: PlannerTask) {
  suppressClick = false;
  tip.value = "";
  if (event.button !== 0 || event.pointerType === "touch" || !edit.value || pending.value || planner.busy.value) return;
  const resize = !!(event.target as HTMLElement).closest("[data-grip]");
  drag.value = { task, pointerId: event.pointerId, x: event.clientX, resize, moved: false, days: 0 };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", cancel);
  event.preventDefault();
}

function move(event: PointerEvent) {
  const d = drag.value;
  if (!d || event.pointerId !== d.pointerId) return;
  const dx = event.clientX - d.x;
  if (!d.moved && Math.abs(dx) <= 4) return;
  if (!canEditTask(d.task, board.value!.me)) {
    tip.value = readonlyReason(d.task);
    suppressClick = true;
    stop();
    return;
  }
  d.moved = true;
  d.days = dragDates(d.task, Math.round(dx / dw.value), d.resize, range.value.start).days;
}

function stop() {
  drag.value = null;
  document.removeEventListener("pointermove", move);
  document.removeEventListener("pointerup", up);
  document.removeEventListener("pointercancel", cancel);
}

async function up(event: PointerEvent) {
  const d = drag.value;
  if (!d || event.pointerId !== d.pointerId) return;
  stop();
  if (!d.moved) return;
  suppressClick = true;
  if (!d.days) return;
  const { startDate, dueDate } = dragDates(d.task, d.days, d.resize, range.value.start);
  pending.value = { id: d.task.id, startDate, dueDate };
  try {
    await planner.setDates(d.task, startDate, dueDate);
  } finally {
    pending.value = null;
  }
}

function cancel(event: PointerEvent) {
  if (!drag.value || event.pointerId !== drag.value.pointerId) return;
  suppressClick = drag.value.moved;
  stop();
}

function clickBar(event: MouseEvent, id: string) {
  // detail 為 0 是鍵盤觸發，一律開啟
  if (event.detail === 0 || !suppressClick) planner.openTask(id);
  suppressClick = false;
}

function goToday() {
  if (wrap.value && board.value) wrap.value.scrollLeft = todayScrollLeft(range.value.start, board.value.today, zoom.value, dw.value, narrow.value);
}
function measure() {
  const clientWidth = wrap.value?.clientWidth;
  if (clientWidth) available.value = clientWidth - (narrow.value ? 148 : 390) - 20;
}
// 工作圈剛載入時畫面還沒長出來，先等一輪再量寬度
async function place() {
  await nextTick();
  measure();
  await nextTick();
  goToday();
}

onMounted(() => {
  window.addEventListener("resize", measure);
  void place();
});
// 頁面用 KeepAlive 保留分頁，切回來時瀏覽器會把捲動位置歸零，要自己放回去
let scrolled: [number, number] | null = null;
const keepScroll = () => { if (wrap.value) scrolled = [wrap.value.scrollLeft, wrap.value.scrollTop]; };
onActivated(() => {
  measure();
  if (wrap.value && scrolled) [wrap.value.scrollLeft, wrap.value.scrollTop] = scrolled;
});
watch([zoom, narrow, () => board.value?.circle?.id], () => void place());
onBeforeUnmount(() => {
  window.removeEventListener("resize", measure);
  stop();
});
</script>

<template>
  <div v-if="board" class="planner-gantt">
    <div class="bar-top">
      <div class="seg" role="group" aria-label="時間軸縮放">
        <button type="button" data-zoom="week" :aria-pressed="zoom === 'week'" @click="zoom = 'week'">週</button>
        <button type="button" data-zoom="month" :aria-pressed="zoom === 'month'" @click="zoom = 'month'">月</button>
      </div>
      <button type="button" @click="goToday">回到今天</button>
      <button v-if="edit" type="button" class="new-project" @click="planner.newProject()">新增專案</button>
      <span v-if="edit" class="note">{{ narrow ? "點工作可改日期。" : "拖曳工作條可移動日期，拖右緣改截止日；也可以點工作開啟後修改。" }}</span>
    </div>
    <p v-if="tip" class="tip" role="status">{{ tip }}</p>

    <div v-if="!groups.length" class="nothing">還沒有進行中的專案。</div>
    <div v-show="groups.length" ref="wrap" class="gantt-wrap" @scroll.passive="keepScroll">
      <div class="gantt">
        <div class="gr ghead">
          <div class="gl">專案與工作</div>
          <div class="gt" :style="{ width: `${width}px` }">
            <span v-for="m in months" :key="m.key" class="mon" :style="{ left: `${m.x}px`, width: `${m.w}px` }"><b>{{ m.label }}</b></span>
            <span
              v-for="t in ticks" :key="t.date" class="tick" :class="{ now: t.now, hol: !t.now && t.off }"
              :style="{ left: `${x(t.date)}px`, width: t.width ? `${t.width}px` : undefined }"
            >{{ t.label }}</span>
          </div>
        </div>

        <template v-for="g in groups" :key="g.project.id">
          <div class="gr proj" :class="{ behind: g.behind }" :data-project="g.project.id">
            <div class="gl">
              <button
                type="button" class="fold" :aria-expanded="!g.closed" :aria-label="`${g.closed ? '展開' : '收合'}${g.project.name}`"
                @click="collapsed[g.project.id] = !g.closed"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path :d="g.closed ? 'M9 5l7 7-7 7' : 'M5 9l7 7 7-7'" /></svg>
              </button>
              <component
                :is="edit ? 'button' : 'span'" :type="edit ? 'button' : undefined" class="gname" :title="g.why"
                @click="edit && planner.editProject(g.project)"
              >
                <span class="t">{{ g.project.name }}</span>
                <span class="s">{{ g.message }}</span>
              </component>
              <template v-if="edit">
                <button type="button" class="mini edit-project" @click="planner.editProject(g.project)">編輯</button>
                <button type="button" class="mini add-task" @click="planner.newTask({ projectId: g.project.id })">新增工作</button>
              </template>
            </div>
            <div class="gt" :style="{ width: `${width}px` }">
              <i v-for="d in offDays" :key="d" class="shade" :style="{ left: `${x(d)}px`, width: `${dw}px` }" />
              <i class="nowline" :style="{ left: `${x(board.today) + dw / 2}px` }" title="今天" />
              <div v-if="g.summary" class="sum" :style="{ left: `${g.summary.x}px`, width: `${g.summary.w}px` }">
                <i :style="{ width: `${g.summary.percent}%` }" /><b>整體完成 {{ g.done }}／{{ g.tasks.length }} 件</b>
              </div>
            </div>
          </div>

          <template v-if="!g.closed">
            <div v-for="item in g.items" :key="item.task.id" class="gr task-row" :data-task="item.task.id">
              <div class="gl">
                <span class="indent" />
                <button type="button" class="gname" :title="item.task.title" @click="planner.openTask(item.task.id)"><span class="t">{{ item.task.title }}</span></button>
                <span v-if="item.task.isPrivate" class="private">私人</span>
                <span class="gdate">{{ item.dates }}</span>
              </div>
              <div class="gt" :style="{ width: `${width}px` }">
                <i v-for="d in offDays" :key="d" class="shade" :style="{ left: `${x(d)}px`, width: `${dw}px` }" />
                <i class="nowline" :style="{ left: `${x(board.today) + dw / 2}px` }" />
                <template v-if="item.geo">
                  <button
                    type="button" class="bar" :data-bar="item.task.id"
                    :class="[item.task.status, { late: item.late, ro: item.readonly, grab: item.draggable, dragging: item.dragging }]"
                    :style="{ left: `${item.geo.x}px`, width: `${item.geo.w}px` }" :aria-label="item.aria" :title="item.title"
                    @pointerdown="down($event, item.task)" @click="clickBar($event, item.task.id)"
                  >
                    <span v-if="item.inside" class="in">{{ item.inside }}</span>
                    <span v-if="item.draggable && item.geo.w >= 24" class="grip" data-grip />
                  </button>
                  <span class="blabel" :class="{ late: item.late }" :style="{ left: `${item.geo.x + item.geo.w + 6}px` }">{{ item.label }}</span>
                </template>
                <span v-else class="blabel" :style="{ left: `${x(board.today) + dw + 4}px` }">{{ name(item.task.ownerId) }}・未排日期</span>
              </div>
            </div>
            <div v-if="!g.tasks.length" class="gr">
              <div class="gl">
                <span class="indent" />
                <button v-if="edit" type="button" class="first-task" @click="planner.newTask({ projectId: g.project.id })">新增第一件工作</button>
                <span v-else class="note">還沒有工作</span>
              </div>
              <div class="gt" :style="{ width: `${width}px` }" />
            </div>
          </template>
        </template>
      </div>
    </div>

    <div class="legend">
      <span v-for="(label, key) in STATUS_LABEL" :key="key" class="bar" :class="key">{{ label }}</span>
      <span class="bar doing late">逾期（紅框）</span>
      <span>灰底是週末與假日，金色直線是今天</span>
    </div>
    <details v-if="edit && archived.length" class="archived">
      <summary>已封存的專案 {{ archived.length }} 個</summary>
      <button v-for="p in archived" :key="p.id" type="button" @click="planner.editProject(p)">{{ p.name }}</button>
    </details>
  </div>
</template>

<style scoped>
.planner-gantt { --warn: #85591a; --warn-line: #b18b42; --warn-bg: #f8f0dc; --danger-bg: #fbeeec; --off: #ecebe5; --today-line: #b18b42; }
:root[data-theme="dark"] .planner-gantt { --warn: #ecca88; --warn-bg: #423a27; --danger-bg: #46302b; --off: #20261f; --today-line: #d5ac5c; }
.bar-top { display: flex; align-items: center; gap: 12px 18px; flex-wrap: wrap; margin-bottom: 12px; }
.note { font-size: 13px; color: var(--muted); }
.tip { border: 1px solid var(--warn-line); background: var(--warn-bg); border-radius: 6px; padding: 9px 12px; margin: 0 0 12px; font-size: 14px; }
.seg { display: inline-flex; }
.seg button { border-radius: 0; margin-left: -1px; font-weight: 500; }
.seg button:first-child { border-radius: 5px 0 0 5px; margin-left: 0; }
.seg button:last-child { border-radius: 0 5px 5px 0; }
.seg button[aria-pressed="true"] { background: var(--primary); border-color: var(--primary); color: var(--surface); font-weight: 700; }
.nothing { border: 1px solid var(--line); border-radius: 6px; background: var(--surface); padding: 28px 16px; text-align: center; color: var(--muted); }

.gantt-wrap { overflow: auto; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); max-height: max(420px, calc(100dvh - 414px)); }
.gantt { position: relative; width: max-content; min-width: 100%; --left: 390px; isolation: isolate; }
.gr { display: flex; border-bottom: 1px solid var(--line); min-height: 42px; position: relative; }
.gl { position: sticky; left: 0; z-index: 4; width: var(--left); flex: none; background: var(--surface); border-right: 1px solid var(--line); display: flex; align-items: center; gap: 8px; padding: 4px 10px; min-width: 0; }
.gt { position: relative; flex: none; }
.ghead { position: sticky; top: 0; z-index: 6; background: var(--soft); min-height: 50px; }
.ghead .gl { background: var(--soft); font-weight: 700; font-size: 14px; }
.ghead span { position: absolute; font-size: 13px; white-space: nowrap; line-height: 24px; }
.ghead .mon { top: 0; font-weight: 700; padding-left: 6px; border-left: 1px solid var(--muted); height: 24px; }
.ghead .mon b { position: sticky; left: calc(var(--left) + 6px); }
.ghead .tick { top: 25px; text-align: center; color: var(--muted); }
.ghead .tick.hol { background: var(--off); }
.ghead .tick.now { background: var(--today-line); color: #1c1c14; font-weight: 700; border-radius: 3px; }
.shade { position: absolute; top: 0; bottom: 0; background: var(--off); z-index: 0; }
.nowline { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--today-line); z-index: 2; pointer-events: none; }
.proj, .proj .gl { background: var(--soft); }
.proj.behind .gl { background: var(--danger-bg); box-shadow: inset 4px 0 var(--danger); }
.gname { flex: 1; min-width: 0; }
.gname .t { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; }
.gname .s { display: block; font-size: 13px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
button.gname { border: 0; background: transparent; text-align: left; padding: 0; min-height: 34px; font-weight: 400; }
.behind .gname .s { color: var(--danger); font-weight: 600; }
.gdate { font-size: 13px; color: var(--muted); white-space: nowrap; }
.private { font-size: 13px; line-height: 1.3; padding: 1px 7px; border: 1px dotted var(--muted); border-radius: 4px; color: var(--muted); white-space: nowrap; }
.fold { border: 0; background: transparent; padding: 0; width: 30px; min-height: 34px; display: grid; place-items: center; flex: none; }
.mini { min-height: 30px; font-size: 13px; padding: 2px 8px; font-weight: 500; }
.indent { width: 14px; flex: none; }
.sum { position: absolute; top: 11px; height: 20px; border: 1px solid var(--primary); border-radius: 3px; background: var(--soft); z-index: 1; overflow: clip; }
.sum i { position: absolute; left: 0; top: 0; bottom: 0; background: var(--primary); }
.sum b { position: sticky; left: calc(var(--left) + 8px); display: inline-block; vertical-align: top; font-size: 13px; line-height: 16px; margin-top: 1px; padding: 0 6px; border-radius: 3px; background: var(--surface); white-space: nowrap; }
.behind .sum { border-color: var(--danger); background: var(--danger-bg); }
.behind .sum i { background: var(--danger); }
.behind .sum b { color: var(--danger); }

.bar { position: absolute; top: 9px; height: 24px; min-height: 0; padding: 0 6px; border: 2px solid var(--line); border-radius: 4px; z-index: 1; font-size: 13px; line-height: 20px; overflow: clip; touch-action: pan-x pan-y; text-align: left; font-weight: 600; white-space: nowrap; }
.bar.grab { cursor: grab; }
.bar .in { position: sticky; left: calc(var(--left) + 8px); display: inline-block; }
.bar.todo, .bar.todo:hover:not(:disabled) { background: var(--surface); border-color: var(--muted); color: var(--muted); }
.bar.doing, .bar.doing:hover:not(:disabled) { background: var(--primary); border-color: var(--primary); color: var(--surface); }
.bar.done, .bar.done:hover:not(:disabled) { background: var(--line); border-color: var(--line); color: var(--ink); }
.bar.blocked, .bar.blocked:hover:not(:disabled) { border: 2px dashed var(--warn-line); color: var(--warn); background: repeating-linear-gradient(135deg, transparent 0 4px, rgb(177 139 66 / 35%) 4px 6px) var(--warn-bg); }
.bar.late, .bar.late:hover:not(:disabled) { border: 2px solid var(--danger); }
.bar.todo.late, .bar.todo.late:hover:not(:disabled) { background: var(--danger-bg); color: var(--danger); }
.bar.ro { cursor: not-allowed; }
.bar.dragging { cursor: grabbing; box-shadow: 0 4px 12px #0004; z-index: 3; }
.grip { position: absolute; right: 0; top: 0; bottom: 0; width: 9px; cursor: ew-resize; border-left: 2px solid currentColor; opacity: 0.6; }
.blabel { position: absolute; top: 11px; font-size: 13px; white-space: nowrap; color: var(--muted); z-index: 1; pointer-events: none; }
.blabel.late { color: var(--danger); font-weight: 600; }
.legend { display: flex; gap: 8px 14px; flex-wrap: wrap; align-items: center; margin-top: 10px; font-size: 13px; color: var(--muted); }
.legend .bar { position: static; display: inline-block; }
.archived summary { min-height: 44px; display: flex; align-items: center; color: var(--muted); cursor: pointer; }
.archived button { margin: 0 6px 6px 0; }

@media (max-width: 760px) {
  .bar-top button, .archived button { min-height: 44px; }
  .gantt { --left: 148px; }
  .gl { padding: 3px 6px; gap: 2px; }
  .gr { min-height: 52px; }
  .gr:not(.ghead) .gname .t { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-size: 13px; line-height: 1.35; }
  .mini, .indent, .private, .gdate { display: none; }
  .fold { width: 44px; min-height: 44px; }
  button.gname, .first-task { min-height: 44px; }
  .gantt .bar { top: 4px; height: 44px; line-height: 40px; }
  .blabel, .sum { top: 16px; }
  .proj .gname .s { white-space: normal; }
  .gantt-wrap { max-height: max(380px, calc(100dvh - 330px)); }
}
</style>
