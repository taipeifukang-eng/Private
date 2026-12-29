<script setup lang="ts">
// 主管工作安排：工作月表、專案甘特圖、我的工作、工作量。
// 資料與寫入動作在 lib/work-planner-store.ts；規格：docs/vue-workspace/parity-plan/work-planner-spec.md。
import { computed, onBeforeUnmount, onMounted, provide, ref } from "vue";
import PlannerAdminDialog from "../components/work-planner/PlannerAdminDialog.vue";
import PlannerAssignDialog from "../components/work-planner/PlannerAssignDialog.vue";
import PlannerGantt from "../components/work-planner/PlannerGantt.vue";
import PlannerLoad from "../components/work-planner/PlannerLoad.vue";
import PlannerMine from "../components/work-planner/PlannerMine.vue";
import PlannerMonth from "../components/work-planner/PlannerMonth.vue";
import PlannerReasonDialog from "../components/work-planner/PlannerReasonDialog.vue";
import PlannerTaskDialog from "../components/work-planner/PlannerTaskDialog.vue";
import PlannerTrash from "../components/work-planner/PlannerTrash.vue";
import { createPlanner, PLANNER } from "../lib/work-planner-store";
import type { WorkTab } from "../stores";

defineProps<{ tab: WorkTab }>();

const planner = createPlanner();
provide(PLANNER, planner);
const { board, loading, error, busy, narrow, dialog, reasonAsk, toast } = planner;

const VIEWS = [["month", "工作月表"], ["gantt", "專案甘特圖"], ["mine", "我的工作"], ["load", "工作量"]] as const;
type View = (typeof VIEWS)[number][0];
const VIEW_KEY = "workPlannerView";
function storedView(): View | null {
  try {
    const value = localStorage.getItem(VIEW_KEY);
    return VIEWS.some(([key]) => key === value) ? (value as View) : null;
  } catch {
    return null;
  }
}
const chosen = ref<View | null>(storedView());
const view = computed<View>(() => chosen.value || (narrow.value ? "mine" : "month"));
function choose(next: View) {
  chosen.value = next;
  try {
    localStorage.setItem(VIEW_KEY, next);
  } catch {
    // 存不了就不記，不影響使用
  }
}

const members = computed(() => board.value?.members.filter((m) => m.isActive) || []);
const archived = computed(() => board.value?.projects.filter((p) => p.archived) || []);
const project = computed(() => (dialog.value?.kind === "project" ? dialog.value.project : null));

async function saveProject(name: string) {
  if (await planner.saveProject(project.value?.id || null, name, dialog.value?.circleId)) planner.closeDialog();
}
async function archive(id: string, value: boolean) {
  if (await planner.archiveProject(id, value)) planner.closeDialog();
}
async function runUndo() {
  const undo = toast.value?.undo;
  planner.closeToast();
  await undo?.();
}

// 回到視窗且超過 30 秒就安靜重新載入；編輯視窗開著或拖拉中不要
let pointerDown = false;
const press = () => (pointerDown = true);
const release = () => (pointerDown = false);
function refocus() {
  if (document.visibilityState === "hidden" || dialog.value || reasonAsk.value || pointerDown || busy.value || loading.value) return;
  if (Date.now() - planner.lastLoad.value > 30000) planner.reload();
}
const listeners: [EventTarget, string, () => void][] = [
  [window, "focus", refocus],
  [document, "visibilitychange", refocus],
  [window, "pointerdown", press],
  [window, "pointerup", release],
  [window, "pointercancel", release],
];
onMounted(() => {
  listeners.forEach(([target, type, fn]) => target.addEventListener(type, fn, true));
  planner.reload();
});
onBeforeUnmount(() => {
  listeners.forEach(([target, type, fn]) => target.removeEventListener(type, fn, true));
  planner.closeToast();
});
</script>

<template>
  <div class="planner">
    <header class="planner-head">
      <div>
        <div class="title-row">
          <h1>工作安排</h1>
          <label v-if="board?.circle" class="circle">工作圈
            <select name="circle" :value="board.circle.id" :disabled="loading || busy" @change="planner.switchCircle(($event.target as HTMLSelectElement).value)">
              <option v-for="c in board.circles" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
        </div>
        <p class="subtitle">同一個工作圈的工作彼此看得到；勾「私人」的，只有負責人與交辦人看得到。</p>
      </div>
      <div class="planner-inline">
        <button type="button" :disabled="loading" @click="planner.reload()">{{ loading ? "載入中…" : "重新整理" }}</button>
        <button v-if="board?.caps.manage" type="button" @click="planner.openAdmin()">管理工作圈</button>
        <button v-if="board?.circle && board.caps.edit" type="button" class="primary" data-testid="planner-new" @click="planner.newTask()">新增工作</button>
      </div>
    </header>

    <div v-if="error" class="notice error" role="alert">{{ error }}<button type="button" @click="planner.reload()">重試</button></div>
    <div v-if="!board" class="planner-empty" role="status">{{ loading ? "載入中…" : "" }}</div>
    <div v-else-if="!board.circle" class="planner-empty">
      <p>你還沒有加入工作圈，請管理者把你加入</p>
      <button v-if="board.caps.manage" type="button" class="primary" @click="planner.openAdmin()">管理工作圈</button>
    </div>
    <template v-else>
      <nav class="views" aria-label="檢視方式">
        <button v-for="[key, label] in VIEWS" :key="key" type="button" :data-view="key" :aria-current="view === key ? 'page' : undefined" @click="choose(key)">{{ label }}</button>
      </nav>
      <KeepAlive :key="board.circle.id">
        <PlannerMonth v-if="view === 'month'" />
        <PlannerGantt v-else-if="view === 'gantt'" />
        <PlannerMine v-else-if="view === 'mine'" />
        <PlannerLoad v-else />
      </KeepAlive>
    </template>

    <template v-if="board">
      <PlannerTaskDialog v-if="dialog?.kind === 'task'" :key="dialog.id || 'new'" :planner="planner" :task-id="dialog.id" :preset="dialog.preset" />
      <PlannerAssignDialog v-else-if="dialog?.kind === 'assign'" :planner="planner" :owner-id="members.some((m) => m.id === (dialog as any).ownerId) ? dialog.ownerId : ''" />
      <PlannerTrash v-else-if="dialog?.kind === 'trash'" :planner="planner" />
      <PlannerAdminDialog v-else-if="dialog?.kind === 'admin'" :planner="planner" />
      <PlannerReasonDialog v-else-if="dialog?.kind === 'project'" :key="project?.id || 'new'" :title="project ? '編輯專案' : '新增專案'"
        label="專案名稱" placeholder="例如：三重店改裝" :confirm-text="project ? '儲存名稱' : '新增專案'" :initial="project?.name" single-line
        :busy="busy" :error="planner.failure.value" @confirm="saveProject" @cancel="planner.closeDialog()">
        <button v-if="project" type="button" :disabled="busy" @click="archive(project.id, !project.archived)">
          {{ project.archived ? "取消封存" : "封存專案" }}
        </button>
        <details v-else-if="archived.length">
          <summary>已封存的專案（{{ archived.length }}）</summary>
          <ul class="planner-list">
            <li v-for="p in archived" :key="p.id"><span>{{ p.name }}</span><button type="button" :disabled="busy" @click="archive(p.id, false)">取消封存</button></li>
          </ul>
        </details>
      </PlannerReasonDialog>
    </template>
    <PlannerReasonDialog v-if="reasonAsk" :title="reasonAsk.title" :message="reasonAsk.message" :label="reasonAsk.label"
      :placeholder="reasonAsk.placeholder" :confirm-text="reasonAsk.confirmText" :busy="busy" :error="planner.failure.value"
      @confirm="reasonAsk.submit($event)" @cancel="reasonAsk.cancel()" />

    <div v-if="toast" class="planner-toast" role="status">
      <span>{{ toast.message }}</span>
      <button v-if="toast.undo" type="button" data-testid="planner-undo" @click="runUndo">復原</button>
      <button type="button" aria-label="關閉提示" @click="planner.closeToast()">知道了</button>
    </div>
  </div>
</template>

<!-- 工作安排各元件共用的樣式（含前端二的分頁）；對話框會 Teleport 到 body，所以另外套 .planner-dialog。 -->
<style>
.planner,
.planner-dialog {
  --danger-bg: #fbeeec; --warn: #85591a; --warn-line: #b18b42; --warn-bg: #f8f0dc; --off: #ecebe5; --today: #fdf6e0; --today-line: #b18b42;
}
:root[data-theme="dark"] .planner,
:root[data-theme="dark"] .planner-dialog {
  --danger-bg: #46302b; --warn: #ecca88; --warn-line: #b18b42; --warn-bg: #423a27; --off: #20261f; --today: #3b3a28; --today-line: #d5ac5c;
}
.dialog.planner-dialog { width: 680px; }
.planner textarea,
.planner-dialog textarea {
  display: block; width: 100%; min-height: 76px; resize: vertical; margin-top: 7px; padding: 8px 10px;
  border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--ink); font: inherit;
}
.planner input:disabled, .planner-dialog input:disabled, .planner-dialog select:disabled, .planner-dialog textarea:disabled { background: var(--canvas); color: var(--muted); }
.planner-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
.planner-head .title-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.planner-head h1 { margin: 0; }
.planner-head .circle { display: flex; align-items: center; gap: 8px; color: var(--muted); }
.planner-head .circle select { width: auto; margin: 0; font-weight: 600; }
.planner-head .subtitle { margin: 4px 0 0; color: var(--muted); }
.planner .views { display: flex; gap: 4px; border-bottom: 1px solid var(--line); margin: 14px 0; overflow-x: auto; }
.planner .views button { border: 0; border-bottom: 3px solid transparent; border-radius: 0; background: transparent; color: var(--muted); min-height: 44px; padding: 10px 18px; }
.planner .views button[aria-current="page"] { color: var(--ink); border-bottom-color: var(--primary); }
.planner-toolbar { display: flex; align-items: center; gap: 12px 18px; flex-wrap: wrap; margin-bottom: 12px; }
.planner-inline { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.planner-check, .planner-dialog label.planner-check { display: flex; align-items: center; gap: 7px; min-height: 36px; cursor: pointer; }
.planner-check.done span { text-decoration: line-through; color: var(--muted); }
.planner-checkrow { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.planner-chips { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
.planner-chips button { font-weight: 500; border-radius: 999px; }
.planner-chips button[aria-pressed="true"] { background: var(--primary); border-color: var(--primary); color: var(--surface); }
.planner-note { display: block; font-size: 13px; font-weight: 400; color: var(--muted); }
.planner-error { color: var(--danger); font-size: 14px; }
.planner-dialog p.planner-error { color: var(--danger); }
.planner-reason { font-size: 13px; color: var(--warn); }
.planner-empty { padding: 28px 16px; text-align: center; color: var(--muted); }
.planner-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.planner-fields > * { min-width: 0; }
.planner-fields .wide { grid-column: 1 / -1; }
.planner-dialog .planner-inline { margin: 8px 0; }
.planner-dialog .planner-inline input { flex: 1; width: auto; min-width: 160px; }
.planner-dialog .dialog-actions .left { margin-right: auto; }
.planner-list { list-style: none; margin: 0; padding: 0; }
.planner-list li { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 0; border-bottom: 1px solid var(--line); }
.planner-log { list-style: none; margin: 6px 0 0; padding: 0; }
.planner-log li { border-left: 2px solid var(--line); padding: 2px 0 8px 12px; overflow-wrap: anywhere; }
.planner-badge { display: inline-flex; align-items: center; font-size: 13px; line-height: 1.3; padding: 1px 7px; border-radius: 4px; border: 1px solid var(--line); white-space: nowrap; font-weight: 500; }
.planner-badge.s-todo { background: var(--surface); color: var(--muted); }
.planner-badge.s-doing { background: var(--soft); border-color: var(--primary); color: var(--primary); }
.planner-badge.s-done { background: var(--off); color: var(--muted); }
.planner-badge.s-blocked { background: var(--warn-bg); border-color: var(--warn-line); color: var(--warn); }
.planner-badge.late { background: var(--danger-bg); border-color: var(--danger); color: var(--danger); font-weight: 700; }
.planner-badge.private { border-style: dotted; border-color: var(--muted); color: var(--muted); }
.planner .planner-card { display: block; width: 100%; text-align: left; white-space: normal; padding: 5px 8px; margin-bottom: 5px; min-height: 0; font-weight: 400; border-radius: 4px; border-left: 3px solid var(--line); line-height: 1.4; }
.planner-card .t { display: block; font-weight: 600; overflow-wrap: anywhere; }
.planner-card .m { display: flex; flex-wrap: wrap; gap: 3px 5px; align-items: center; margin-top: 3px; min-width: 0; }
.planner-card .p { display: block; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.planner .planner-card.doing { border-left-color: var(--primary); }
.planner .planner-card.blocked { border-left-color: var(--warn-line); }
.planner-card.done .t { color: var(--muted); font-weight: 500; }
.planner .planner-card.late { background: var(--danger-bg); border-color: var(--danger); }
.planner-card.late .t { color: var(--danger); }
.planner .planner-card.start { border-style: dashed; background: transparent; color: var(--muted); }
.planner-card.start .t { font-weight: 400; }
.planner-quick { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.planner-toast {
  position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 70; display: flex; gap: 12px; align-items: center;
  width: max-content; max-width: calc(100vw - 24px); padding: 8px 10px 8px 16px; border: 1px solid #66705f; border-radius: 6px;
  background: var(--sidebar); color: #f1f4ee; box-shadow: 0 8px 24px #0004;
}
.planner .planner-toast button { background: transparent; color: #fff; border-color: #8f9b86; }
@media (max-width: 760px) {
  .planner button, .planner input, .planner select, .planner-dialog button, .planner-dialog input:not([type="checkbox"]), .planner-dialog select { min-height: 44px; }
  .planner .planner-card { min-height: 44px; padding: 7px 10px; }
  .planner-head .subtitle { display: none; }
  .planner .views { gap: 0; }
  .planner .views button { flex: 1; padding: 10px 0; }
  .planner-fields { grid-template-columns: minmax(0, 1fr); }
  .planner-check, .planner-dialog label.planner-check { min-height: 44px; }
  .planner-toast { width: calc(100vw - 20px); bottom: 10px; }
  .planner-toast span { flex: 1; }
}
</style>
