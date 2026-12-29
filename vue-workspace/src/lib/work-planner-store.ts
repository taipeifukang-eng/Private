// 主管工作安排：頁面與各元件共用的狀態與寫入動作（規格第 5、6 節）。
// 前端二只用 Planner 型別列出的成員；ui 與其餘動作是頁面與前端一的對話框使用。
import { ref, shallowRef, type InjectionKey, type Ref, type ShallowRef } from "vue";
import { api, ApiError } from "../api";
import { errorText, needsDueReason, canUndoDue, inDateRange, STATUS_LABEL, formatDate } from "../../../lib/workspace/work-planner/rules";
import type { PlannerBoard, PlannerProject, PlannerStatus, PlannerTask, PlannerTaskInput } from "../../../lib/workspace/work-planner/types";

export type Planner = {
  board: Ref<PlannerBoard | null>; loading: Ref<boolean>; error: Ref<string>; busy: Ref<boolean>; narrow: Ref<boolean>;
  reload(): Promise<void>;
  memberName(id: string): string;
  setStatus(task: PlannerTask, status: PlannerStatus): Promise<void>; // blocked 會自己跳原因視窗；含提示與復原
  setDates(task: PlannerTask, start: string | null, due: string | null): Promise<boolean>; // 需要原因會自己跳視窗；取消或失敗回 false
  returnTask(task: PlannerTask): Promise<void>; // 自己跳原因視窗
  openTask(id: string): void;
  newTask(preset?: PlannerTaskInput): void;
  assign(ownerId?: string): void; // 一次交辦多件
  newProject(): void; editProject(project: PlannerProject): void; openTrash(): void;
};

export type PlannerDialog = { circleId?: string } & (
  | { kind: "task"; id: string | null; preset?: PlannerTaskInput }
  | { kind: "assign"; ownerId?: string }
  | { kind: "project"; project: PlannerProject | null }
  | { kind: "trash" }
  | { kind: "admin" });
export type ReasonAsk = {
  title: string; message: string; label: string; placeholder: string; confirmText: string;
  submit(value: string): Promise<void>; // 寫入成功才關閉視窗
  cancel(): void;
};
export type PlannerToast = { message: string; undo?: () => unknown };

export type PlannerStore = Planner & {
  dialog: ShallowRef<PlannerDialog | null>;
  reasonAsk: ShallowRef<ReasonAsk | null>;
  toast: ShallowRef<PlannerToast | null>;
  /** 最近一次寫入失敗的原因（對話框開著時顯示在對話框內，提示會被對話框蓋住）。 */
  failure: Ref<string>;
  failureCode: Ref<string>;
  lastLoad: Ref<number>;
  switchCircle(id: string): Promise<void>;
  notify(message: string, undo?: () => unknown): void;
  closeToast(): void;
  closeDialog(): void;
  openAdmin(): void;
  /** circleId：開視窗時的工作圈；中途被移出而換圈時，不可把內容建到另一個圈 */
  createTasks(tasks: PlannerTaskInput[], message: string, circleId?: string): Promise<boolean>;
  updateTask(id: string, version: number, patch: PlannerTaskInput, reason?: string): Promise<number | null>;
  changeStatus(id: string, version: number, status: PlannerStatus, reason?: string): Promise<number | null>;
  deleteTask(task: PlannerTask): Promise<boolean>;
  restoreTask(id: string, title: string): Promise<boolean>;
  saveProject(id: string | null, name: string, circleId?: string): Promise<boolean>;
  archiveProject(id: string, archived: boolean): Promise<boolean>;
};

export const PLANNER: InjectionKey<Planner> = Symbol("work-planner");

const UNDO_REASON = "復原剛才的修改";
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const errorCode = (e: unknown): string => (e instanceof ApiError ? e.data?.code || "" : "");
const errorMessage = (e: unknown): string => (e instanceof Error && e.message ? e.message : errorText(""));

export function createPlanner(): PlannerStore {
  const board = shallowRef<PlannerBoard | null>(null);
  const loading = ref(false);
  const error = ref("");
  const busy = ref(false);
  const media = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(max-width: 760px)") : null;
  const narrow = ref(!!media?.matches);
  media?.addEventListener?.("change", (e) => (narrow.value = e.matches));
  const dialog = shallowRef<PlannerDialog | null>(null);
  const reasonAsk = shallowRef<ReasonAsk | null>(null);
  const toast = shallowRef<PlannerToast | null>(null);
  const failure = ref("");
  const failureCode = ref("");
  const lastLoad = ref(0);
  let circleId = "";
  let sequence = 0;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function closeToast() {
    clearTimeout(toastTimer);
    toast.value = null;
  }
  function notify(message: string, undo?: () => unknown) {
    clearTimeout(toastTimer);
    toast.value = { message, undo };
    toastTimer = setTimeout(() => (toast.value = null), undo ? 12000 : 7000);
  }

  async function reload(): Promise<void> {
    const n = ++sequence;
    loading.value = true;
    error.value = "";
    try {
      let next: PlannerBoard;
      try {
        next = await api<PlannerBoard>("work-planner" + (circleId ? `?circle=${encodeURIComponent(circleId)}` : ""));
      } catch (e) {
        // 已被移出原本看的工作圈：改看自己的第一個圈
        if (!circleId || errorCode(e) !== "not_found") throw e;
        circleId = "";
        next = await api<PlannerBoard>("work-planner");
      }
      if (n !== sequence) return;
      board.value = next;
      circleId = next.circle?.id || "";
      lastLoad.value = Date.now();
    } catch (e) {
      if (n === sequence) error.value = errorMessage(e);
    } finally {
      if (n === sequence) loading.value = false;
    }
  }
  async function switchCircle(id: string) {
    circleId = id;
    board.value = null;
    closeToast();
    await reload();
  }

  /** 所有寫入走這裡：送出中不重複送；成功後重新載入；失敗時畫面維持原狀並顯示原因。 */
  async function send<T = any>(path: string, options: RequestInit): Promise<T | null> {
    if (busy.value) return null;
    busy.value = true;
    failure.value = "";
    failureCode.value = "";
    try {
      const result = await api<T>(`work-planner/${path}`, options);
      await reload();
      return result ?? ({} as T);
    } catch (e) {
      failureCode.value = errorCode(e);
      failure.value = failureCode.value === "conflict" ? errorText("conflict") : errorMessage(e);
      notify(failure.value);
      if (failureCode.value === "conflict" || failureCode.value === "not_found") await reload();
      return null;
    } finally {
      busy.value = false;
    }
  }

  const memberName = (id: string) => board.value?.members.find((m) => m.id === id)?.name || "已移出的成員";

  async function updateTask(id: string, version: number, patch: PlannerTaskInput, reason?: string) {
    const result = await send<{ version?: number }>(`tasks/${id}`, json("PATCH", { version, patch, reason }));
    return result ? (result.version ?? version + 1) : null;
  }
  async function changeStatus(id: string, version: number, status: PlannerStatus, reason?: string) {
    const result = await send<{ version?: number }>(`tasks/${id}/status`, json("POST", { version, status, reason }));
    return result ? (result.version ?? version + 1) : null;
  }

  /** 跳原因視窗並在視窗內送出；失敗時視窗與內容保留。回傳寫入結果，取消回 null。 */
  function askReason<T>(options: Omit<ReasonAsk, "submit" | "cancel">, run: (reason: string) => Promise<T | null>): Promise<T | null> {
    reasonAsk.value?.cancel();
    failure.value = "";
    failureCode.value = "";
    return new Promise((resolve) => {
      const ask: ReasonAsk = {
        ...options,
        async submit(value) {
          const result = await run(value);
          if (result === null) return;
          if (reasonAsk.value === ask) reasonAsk.value = null;
          resolve(result);
        },
        cancel() {
          reasonAsk.value = null;
          resolve(null);
        },
      };
      reasonAsk.value = ask;
    });
  }
  /** 原因視窗用：409 之後畫面已提示並重新載入，再按一次就用最新版本送出 */
  function retrying<T>(task: PlannerTask, write: (version: number, reason: string) => Promise<T | null>) {
    let version = task.version;
    return async (reason: string) => {
      const result = await write(version, reason);
      if (result === null && failureCode.value === "conflict") version = board.value?.tasks.find((t) => t.id === task.id)?.version ?? version;
      return result;
    };
  }

  async function setStatus(task: PlannerTask, status: PlannerStatus) {
    if (task.status === status || busy.value) return;
    const version = status === "blocked"
      ? await askReason(
          { title: "標記為卡住", message: task.title, label: "卡在哪裡（必填）", placeholder: "例如：等廠商回覆", confirmText: "標記為卡住" },
          retrying(task, (v, reason) => changeStatus(task.id, v, status, reason)),
        )
      : await changeStatus(task.id, task.version, status);
    if (version === null) return;
    notify(`「${task.title}」改為「${STATUS_LABEL[status]}」`, async () => {
      const back = task.status === "blocked" ? task.blockReason || UNDO_REASON : UNDO_REASON;
      if ((await changeStatus(task.id, version, task.status, back)) !== null) notify("已復原");
    });
  }

  async function setDates(task: PlannerTask, start: string | null, due: string | null): Promise<boolean> {
    start = start || null;
    due = due || null;
    if (start === task.startDate && due === task.dueDate) return true;
    if (busy.value) return false;
    if ((start && (!due || start > due || !inDateRange(start))) || (due && !inDateRange(due))) {
      notify(errorText("invalid_dates"));
      return false;
    }
    // 只送有改的日期，409 後重送才不會蓋掉別人改的另一個日期
    const patch: PlannerTaskInput = {};
    if (start !== task.startDate) patch.startDate = start;
    if (due !== task.dueDate) patch.dueDate = due;
    const me = board.value?.me || "";
    const version = needsDueReason(task, me, due)
      ? await askReason(
          {
            title: "改截止日的原因",
            message: `「${task.title}」由${memberName(task.requesterId)}交辦。截止日要從 ${formatDate(task.dueDate)} 改為 ${formatDate(due)}。`,
            label: "原因（必填，交辦人看得到）", placeholder: "例如：廠商報價還沒回，需要多兩天", confirmText: "確定改日期",
          },
          retrying(task, (v, reason) => updateTask(task.id, v, patch, reason)),
        )
      : await updateTask(task.id, task.version, patch);
    if (version === null) return false;
    const message = due === task.dueDate ? `「${task.title}」開始日改為 ${formatDate(start)}` : `「${task.title}」截止日改為 ${formatDate(due)}`;
    notify(message, canUndoDue(task, me, due)
      ? async () => {
          if ((await updateTask(task.id, version, { startDate: task.startDate, dueDate: task.dueDate }, UNDO_REASON)) !== null) notify("已復原");
        }
      : undefined);
    return true;
  }

  async function returnTask(task: PlannerTask) {
    const done = await askReason(
      {
        title: "退回工作",
        message: `「${task.title}」會回到進行中，${memberName(task.ownerId)}看得到退回原因。`,
        label: "退回原因（必填）", placeholder: "例如：缺少第二家廠商的報價", confirmText: "退回",
      },
      retrying(task, (version, reason) => send(`tasks/${task.id}/return`, json("POST", { version, reason }))),
    );
    if (done) notify(`已退回「${task.title}」`);
  }

  async function createTasks(tasks: PlannerTaskInput[], message: string, circleId = board.value?.circle?.id) {
    if (!circleId || !(await send("tasks", json("POST", { circleId, tasks })))) return false;
    notify(message);
    return true;
  }
  async function restoreTask(id: string, title: string) {
    if (!(await send(`tasks/${id}/restore`, { method: "POST" }))) return false;
    notify(`已救回「${title}」`);
    return true;
  }
  async function deleteTask(task: PlannerTask) {
    if (!(await send(`tasks/${task.id}`, json("DELETE", { version: task.version })))) return false;
    notify(`已刪除「${task.title}」`, () => restoreTask(task.id, task.title));
    return true;
  }
  async function saveProject(id: string | null, name: string, circle = board.value?.circle?.id) {
    const done = id ? await send(`projects/${id}`, json("PATCH", { name })) : await send("projects", json("POST", { circleId: circle, name }));
    if (done) notify(id ? `專案已改名為「${name}」` : `已新增專案「${name}」`);
    return !!done;
  }
  async function archiveProject(id: string, archived: boolean) {
    const done = await send(`projects/${id}`, json("PATCH", { archived }));
    if (done) notify(archived ? "專案已封存" : "專案已取消封存", async () => void (await archiveProject(id, !archived)));
    return !!done;
  }

  function show(next: PlannerDialog) {
    closeToast();
    failure.value = "";
    failureCode.value = "";
    dialog.value = { ...next, circleId: board.value?.circle?.id };
  }

  return {
    board, loading, error, busy, narrow, dialog, reasonAsk, toast, failure, failureCode, lastLoad,
    reload, switchCircle, notify, closeToast, memberName,
    setStatus, setDates, returnTask,
    createTasks, updateTask, changeStatus, deleteTask, restoreTask, saveProject, archiveProject,
    openTask: (id) => show({ kind: "task", id }),
    newTask: (preset) => show({ kind: "task", id: null, preset }),
    assign: (ownerId) => show({ kind: "assign", ownerId }),
    newProject: () => show({ kind: "project", project: null }),
    editProject: (project) => show({ kind: "project", project }),
    openTrash: () => show({ kind: "trash" }),
    openAdmin: () => show({ kind: "admin" }),
    closeDialog: () => (dialog.value = null),
  };
}
