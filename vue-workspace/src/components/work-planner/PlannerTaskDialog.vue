<script setup lang="ts">
// 新增與檢視／編輯一件工作。只送出使用者實際改過的欄位；
// 409 之後保留已填內容，另外列出目前的內容讓使用者對照。
import { computed, onMounted, reactive, ref } from "vue";
import Modal from "../Modal.vue";
import { api } from "../../api";
import type { PlannerStore } from "../../lib/work-planner-store";
import {
  STATUS_LABEL, canAdminTask, canChangeStatus, canEditTask, canReturn, errorText, formatDate, isMoved, needsDueReason,
  DATE_MAX, DATE_MIN, canUndoDue, inDateRange,
} from "../../../../lib/workspace/work-planner/rules";
import type { PlannerEvent, PlannerStatus, PlannerTask, PlannerTaskInput } from "../../../../lib/workspace/work-planner/types";

const props = defineProps<{ planner: PlannerStore; taskId: string | null; preset?: PlannerTaskInput }>();
const board = computed(() => props.planner.board.value!);
const current = computed(() => board.value.tasks.find((t) => t.id === props.taskId));
const isNew = !props.taskId;
const gone = computed(() => !isNew && !current.value);
// 開著視窗時被移出工作圈，畫面會換到另一個圈；新內容不可送到那一圈
const openedIn = board.value.circle?.id;
const moved = computed(() => isNew && board.value.circle?.id !== openedIn);

const blank: PlannerTask = {
  id: "", projectId: null, title: "", description: "", ownerId: board.value.me, requesterId: board.value.me,
  startDate: null, dueDate: board.value.today, agreedDue: null, status: "todo", blockReason: null, returnReason: null,
  lastMoveReason: null, doneDate: null, isPrivate: false, checks: [], version: 0,
};
const initial: PlannerTask = current.value || { ...blank, ...props.preset };
// base 是使用者開始編輯時的內容：只有和它不同的欄位才送出，避免蓋掉別人剛改的。
const base = ref<PlannerTask>(initial);
const seenVersion = ref(initial.version);
const form = reactive({
  title: initial.title, ownerId: initial.ownerId, projectId: initial.projectId || "", startDate: initial.startDate || "",
  dueDate: initial.dueDate || "", status: initial.status, blockReason: initial.blockReason || "", description: initial.description,
  checks: initial.checks.map((c) => ({ ...c })), isPrivate: initial.isPrivate,
});
const newCheck = ref("");
const reason = ref("");
const problem = ref("");
const askDelete = ref(false);

const task = computed(() => current.value || base.value);
const caps = computed(() => board.value.caps);
const edit = computed(() => caps.value.edit && !gone.value && (isNew || canEditTask(task.value, board.value.me)));
const isRequester = computed(() => edit.value && (isNew || canAdminTask(task.value, board.value.me)));
const statusEditable = computed(() => edit.value && !isNew && canChangeStatus(task.value, board.value.me));
const returnable = computed(() => !isNew && caps.value.edit && !!current.value && canReturn(current.value, board.value.me));
const members = computed(() => board.value.members.filter((m) => m.isActive || m.id === form.ownerId));
const projects = computed(() => board.value.projects.filter((p) => !p.archived || p.id === form.projectId));
const reasonNeeded = computed(
  () => !isNew && !!current.value && form.dueDate !== (base.value.dueDate || "") && needsDueReason(current.value, board.value.me, form.dueDate || null),
);
const changedElsewhere = computed(() => !isNew && !!current.value && current.value.version !== seenVersion.value);
const name = (id: string) => props.planner.memberName(id);
const projectName = (id: string | null) => (id ? board.value.projects.find((p) => p.id === id)?.name || "（看不到的專案）" : "日常工作");
const tip = computed(() => {
  if (isNew || gone.value) return "";
  const t = task.value;
  if (!caps.value.edit) return "你只有檢視權限。";
  if (!edit.value) return `你不是這件工作的負責人或交辦人，只能查看。要修改請找${name(t.ownerId)}${t.requesterId !== t.ownerId ? "或" + name(t.requesterId) : ""}。`;
  if (!isRequester.value) return `這件由${name(t.requesterId)}交辦給你。改截止日要填原因；改負責人、私人設定與刪除只有交辦人可以做。`;
  if (!statusEditable.value) return `你是交辦人。狀態由負責人（${name(t.ownerId)}）更新。`;
  return "";
});

const titleInput = ref<HTMLInputElement>();
const startInput = ref<HTMLInputElement>();
const dueInput = ref<HTMLInputElement>();
const events = ref<PlannerEvent[] | null>(null);
const eventsError = ref("");
async function loadEvents() {
  eventsError.value = "";
  try {
    events.value = (await api<{ events: PlannerEvent[] }>(`work-planner/tasks/${props.taskId}/events`)).events;
  } catch (e) {
    eventsError.value = (e as Error).message;
  }
}
onMounted(() => {
  if (isNew) titleInput.value?.focus();
  else loadEvents();
});

const ACTION: Record<string, string> = {
  create: "建立工作", update: "修改內容", status: "更新狀態", due: "改日期", return: "退回", reassign: "改負責人",
  delete: "刪除工作", restore: "救回工作", handover: "成員移出，改由他人接手",
};
const FIELD: Record<string, string> = {
  title: "名稱", project_id: "所屬專案", owner_id: "負責人", requester_id: "交辦人", start_date: "開始日", due_date: "截止日",
  status: "狀態", is_private: "私人", description: "說明", checks: "檢查清單",
};
function show(key: string, value: any): string {
  if (key === "owner_id" || key === "requester_id") return name(value);
  if (key === "project_id") return projectName(value);
  if (key === "status") return STATUS_LABEL[value as PlannerStatus] || String(value);
  if (key === "start_date" || key === "due_date") return formatDate(value);
  if (key === "is_private") return value ? "是" : "否";
  return value == null ? "（空白）" : String(value);
}
const changeLines = (event: PlannerEvent) =>
  Object.entries(event.changes || {})
    .filter(([key]) => FIELD[key])
    .map(([key, change]: [string, any]) =>
      change && typeof change === "object" && "to" in change ? `${FIELD[key]}：${show(key, change.from)} 改為 ${show(key, change.to)}` : `修改${FIELD[key]}`,
    );
const when = (at: string) =>
  new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at));

function addCheck() {
  const t = newCheck.value.trim();
  if (!t) return;
  if (form.checks.length >= 30) {
    problem.value = "檢查清單最多 30 項。";
    return;
  }
  form.checks.push({ t, done: false });
  newCheck.value = "";
}
// 中文輸入法選字時的 Enter 不送出
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault();
}

function changes(): PlannerTaskInput {
  const b = base.value;
  const next = {
    title: form.title.trim(), ownerId: form.ownerId, projectId: form.projectId || null, startDate: form.startDate || null,
    dueDate: form.dueDate || null, description: form.description.trim(), checks: form.checks.map((c) => ({ ...c })), isPrivate: form.isPrivate,
  };
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(b[key as keyof PlannerTask])),
  ) as PlannerTaskInput;
}

async function save() {
  const fail = (message: string, element?: HTMLElement | null) => {
    problem.value = message;
    element?.focus();
  };
  if (!edit.value || moved.value || props.planner.busy.value) return;
  addCheck();
  if (!form.title.trim()) return fail("請填工作名稱，例如「整理 1 月營運月報」。", titleInput.value);
  for (const input of [startInput.value, dueInput.value])
    if (input?.validity.badInput) return fail("日期沒有填完整。請把年、月、日都填好，或整欄清空。", input);
  if (form.startDate && (!form.dueDate || form.startDate > form.dueDate)) return fail(errorText("invalid_dates"), startInput.value);
  if (form.startDate && !inDateRange(form.startDate)) return fail(errorText("invalid_dates"), startInput.value);
  if (form.dueDate && !inDateRange(form.dueDate)) return fail(errorText("invalid_dates"), dueInput.value);
  if (reasonNeeded.value && !reason.value.trim()) return fail("這件是別人交辦的，改截止日請填原因。");
  const statusChanged = statusEditable.value && (form.status !== base.value.status
    || (form.status === "blocked" && form.blockReason.trim() !== (base.value.blockReason || "")));
  if (statusChanged && form.status === "blocked" && !form.blockReason.trim()) return fail("標記為卡住要填原因。");
  problem.value = "";
  const patch = changes();

  if (isNew) {
    if (await props.planner.createTasks([patchForCreate()], form.ownerId === board.value.me ? `已新增「${form.title.trim()}」` : `已交辦「${form.title.trim()}」給${name(form.ownerId)}`, openedIn))
      props.planner.closeDialog();
    return;
  }
  const before = base.value;
  let version = current.value!.version;
  // 狀態先送：同一次若也改了負責人，改完就不能再改狀態了
  if (statusChanged) {
    const next = await props.planner.changeStatus(before.id, version, form.status, form.status === "blocked" ? form.blockReason.trim() : undefined);
    if (next === null) return;
    version = seenVersion.value = next;
    base.value = { ...base.value, status: form.status, blockReason: form.status === "blocked" ? form.blockReason.trim() : null };
  }
  if (Object.keys(patch).length) {
    const next = await props.planner.updateTask(before.id, version, patch, reasonNeeded.value ? reason.value.trim() : undefined);
    if (next === null) return;
    version = next;
  }
  props.planner.closeDialog();
  if (!statusChanged && !Object.keys(patch).length) return;
  const datesChanged = "startDate" in patch || "dueDate" in patch;
  const undoable = !datesChanged || canUndoDue(before, board.value.me, form.dueDate || null);
  const planner = props.planner;
  const statusBack = before.status;
  const blockBack = before.blockReason;
  const undo = async () => {
    let v = version;
    if (datesChanged) {
      const next = await planner.updateTask(before.id, v, { startDate: before.startDate, dueDate: before.dueDate }, "復原剛才的修改");
      if (next === null) return;
      v = next;
    }
    if (statusChanged && (await planner.changeStatus(before.id, v, statusBack, statusBack === "blocked" ? blockBack || "復原剛才的修改" : "復原剛才的修改")) === null) return;
    planner.notify("已復原");
  };
  planner.notify(`已儲存「${form.title.trim()}」`, (statusChanged || datesChanged) && undoable ? undo : undefined);
}
function patchForCreate(): PlannerTaskInput {
  return {
    title: form.title.trim(), ownerId: form.ownerId, projectId: form.projectId || null, startDate: form.startDate || null,
    dueDate: form.dueDate || null, description: form.description.trim(), checks: form.checks, isPrivate: form.isPrivate,
  };
}

async function remove() {
  if (current.value && (await props.planner.deleteTask(current.value))) props.planner.closeDialog();
}
function sendBack() {
  const t = current.value!;
  props.planner.closeDialog();
  props.planner.returnTask(t);
}
</script>

<template>
  <Modal :title="isNew ? '新增工作' : edit ? '工作內容' : '工作內容（只能查看）'" :busy="planner.busy.value" dialog-class="planner-dialog" @cancel="planner.closeDialog()">
    <form novalidate @submit.prevent="save" @keydown="onKeydown">
      <p v-if="gone" class="notice error" role="alert">找不到這件工作，可能已被刪除或改為私人。以下是你原本看到的內容。</p>
      <p v-else-if="moved" class="notice error" role="alert">你已不在原本的工作圈，這些內容沒有送出。請先複製需要的文字，再關閉視窗。</p>
      <p v-else-if="tip" class="notice">{{ tip }}</p>
      <div v-if="changedElsewhere" class="notice" role="status" data-testid="planner-current">
        {{ errorText("conflict") }}。下面保留你剛才填的內容，請對照目前的內容後再儲存：
        <ul>
          <li>名稱：{{ current!.title }}</li>
          <li>負責人：{{ name(current!.ownerId) }}</li>
          <li>專案：{{ projectName(current!.projectId) }}</li>
          <li>日期：{{ formatDate(current!.startDate) }} 到 {{ formatDate(current!.dueDate) }}</li>
          <li>狀態：{{ STATUS_LABEL[current!.status] }}</li>
          <li v-if="current!.description">說明：{{ current!.description }}</li>
          <li v-if="current!.checks.length">檢查清單：{{ current!.checks.map((c) => (c.done ? "（已勾）" : "") + c.t).join("、") }}</li>
        </ul>
      </div>
      <p v-if="!isNew && task.returnReason" class="notice error">被退回：{{ task.returnReason }}</p>
      <p v-if="!isNew && isMoved(task)" class="planner-note">
        日期改過：原本約定 {{ formatDate(task.agreedDue) }}<template v-if="task.lastMoveReason">，原因：{{ task.lastMoveReason }}</template>
      </p>
      <div class="planner-fields">
        <label class="wide">名稱<input ref="titleInput" v-model="form.title" name="title" maxlength="60" :disabled="!edit" /></label>
        <label>負責人
          <select v-model="form.ownerId" name="owner" :disabled="!isRequester">
            <option v-for="m in members" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
        </label>
        <label>交辦人<input :value="name(task.requesterId)" name="requester" disabled /></label>
        <label class="wide">所屬專案
          <select v-model="form.projectId" name="project" :disabled="!edit">
            <option value="">不屬於專案（日常工作）</option>
            <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}{{ p.archived ? "（已封存）" : "" }}</option>
          </select>
        </label>
        <label>開始日（可不填）<input ref="startInput" v-model="form.startDate" type="date" name="start" :min="DATE_MIN" :max="DATE_MAX" :disabled="!edit" /></label>
        <label>截止日<input ref="dueInput" v-model="form.dueDate" type="date" name="due" :min="DATE_MIN" :max="DATE_MAX" :disabled="!edit" /></label>
        <label v-if="reasonNeeded" class="wide">改截止日的原因（必填，交辦人看得到）
          <textarea v-model="reason" name="reason" maxlength="500" placeholder="例如：廠商報價還沒回，需要多兩天"></textarea>
        </label>
        <template v-if="!isNew">
          <label>狀態
            <select v-model="form.status" name="status" :disabled="!statusEditable">
              <option v-for="(label, key) in STATUS_LABEL" :key="key" :value="key">{{ label }}</option>
            </select>
          </label>
          <label v-if="form.status === 'blocked'">卡住原因（必填）<input v-model="form.blockReason" name="block" maxlength="200" :disabled="!statusEditable" /></label>
        </template>
        <label class="wide">說明<textarea v-model="form.description" name="description" maxlength="2000" :disabled="!edit"></textarea></label>
        <div class="wide">
          <strong>檢查清單</strong>
          <div v-if="!form.checks.length" class="planner-note">還沒有清單項目</div>
          <div v-for="(c, i) in form.checks" :key="i" class="planner-checkrow">
            <label class="planner-check" :class="{ done: c.done }"><input v-model="c.done" type="checkbox" :disabled="!edit" /><span>{{ c.t }}</span></label>
            <button v-if="edit" type="button" :aria-label="`移除 ${c.t}`" @click="form.checks.splice(i, 1)">移除</button>
          </div>
          <div v-if="edit" class="planner-inline">
            <input v-model="newCheck" name="newCheck" maxlength="100" aria-label="新的清單項目" placeholder="輸入一個步驟"
              @keydown.enter.prevent="!$event.isComposing && $event.keyCode !== 229 && addCheck()" />
            <button type="button" @click="addCheck">加入清單</button>
          </div>
        </div>
        <label class="planner-check wide"><input v-model="form.isPrivate" type="checkbox" name="private" :disabled="!isRequester" />私人（只有負責人與交辦人看得到）</label>
        <div v-if="!isNew" class="wide">
          <strong>異動紀錄</strong>
          <p v-if="eventsError" class="planner-error">{{ eventsError }} <button type="button" @click="loadEvents">重試</button></p>
          <p v-else-if="!events" class="planner-note">載入中…</p>
          <ul v-else class="planner-log">
            <li v-for="e in events" :key="e.id">
              <span class="planner-note">{{ when(e.at) }}・{{ e.actorName }}</span>
              <div>{{ ACTION[e.action] || e.action }}</div>
              <div v-for="line in changeLines(e)" :key="line">{{ line }}</div>
              <div v-if="e.reason" class="planner-reason">原因：{{ e.reason }}</div>
            </li>
          </ul>
        </div>
      </div>
      <p v-if="problem || planner.failure.value" class="planner-error" role="alert">{{ problem || planner.failure.value }}</p>
      <div class="dialog-actions">
        <template v-if="!isNew && isRequester">
          <span v-if="askDelete" class="planner-inline left">
            <span class="planner-error">確定刪除這件工作？30 天內可以救回。</span>
            <button type="button" class="primary danger" :disabled="planner.busy.value" @click="remove">確定刪除</button>
            <button type="button" @click="askDelete = false">先不要</button>
          </span>
          <button v-else type="button" class="danger left" @click="askDelete = true">刪除工作</button>
        </template>
        <button v-if="returnable" type="button" :disabled="planner.busy.value" @click="sendBack">退回</button>
        <button type="button" @click="planner.closeDialog()">{{ edit ? "取消" : "關閉" }}</button>
        <button v-if="edit" type="submit" class="primary" :disabled="planner.busy.value || moved">
          {{ planner.busy.value ? "儲存中…" : isNew ? "新增工作" : "儲存變更" }}
        </button>
      </div>
    </form>
  </Modal>
</template>
