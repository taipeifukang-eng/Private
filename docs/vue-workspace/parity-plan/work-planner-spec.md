# 主管工作安排（工作月表、專案甘特圖、我的工作、工作量）規格與介面約定

2026-12-28～29 使用者定案（「都照建議」兩次）。畫面以已核可的樣稿為準：`work-planner-mock.html`（同資料夾，可直接用瀏覽器開）。
第一批使用者：總經理、副總經理、三位經理，共 5 人。之後可另開「督導」工作圈。不做 Google 日曆、範本、推播、團購等。

## 1. 使用規則（定案）

1. **工作圈**：每個圈只有成員看得到內容。要同時具備「權限碼」與「是該圈的有效成員」才能看工作。有管理權限但不是成員的人只能管理成員與圈名，**看不到工作**。
2. 圈內工作預設互相看得到。**私人**工作只有負責人（owner）與交辦人（requester）看得到；其他人（含系統管理員、管理權限者）在清單、件數、專案進度、錯誤訊息都不能察覺它存在，一律當作「找不到」。
3. 可互相交辦：`requester_id <> owner_id` 即為交辦，畫面顯示「由○○交辦」。
4. 狀態：`todo` 未開始、`doing` 進行中、`done` 完成、`blocked` 卡住（必填原因）。逾期由系統算（截止日 < 台北今天且未完成）。專案進度＝看得到的完成件數／總件數。
5. **狀態只有負責人能改**。交辦人對別人負責、已完成的工作可以「**退回**」：必填原因，狀態回到進行中，負責人看到「被退回」與原因；負責人再次按完成時清掉退回標記（紀錄保留）。
6. 負責人與交辦人都可改名稱、專案、說明、檢查清單、開始日、截止日。**負責人改別人交辦工作的截止日，必填原因**（原本沒有截止日、第一次填上不用原因）。交辦人自己改不用原因。
7. 「日期改過」＝截止日與「約定截止日」(`agreed_due`) 不同。`agreed_due` 在建立時、交辦人改截止日時、第一次填上截止日時更新；負責人改期不更新，所以改回原日期標記會自動消失。
8. **改負責人、設私人、刪除只有交辦人可以**。無關的成員只能看。
9. 刪除後 **30 天內交辦人可以自己救回**（「已刪除」清單只列自己是交辦人的）；超過 30 天不再列出也不能救回。
10. 甘特圖只放專案的工作；日常工作（沒有專案）只在月表與我的工作。
11. 專案：有編輯權的成員都可新增、改名、封存與取消封存；封存後甘特圖不顯示、不能再把工作放進去，原有工作不受影響。
12. 移出成員：若對方還有未完成工作，必須指定一位接手的有效成員。非私人的未完成工作，負責人與交辦人是他的都改為接手人。私人工作：負責人被移出→改由交辦人負責；交辦人被移出→交辦人改為負責人；兩者都是他本人→不動（他不在就沒有人看得到，**不可**在回應中透露件數）。已完成的工作不動。每件異動都留紀錄。
    移出時若只剩私人工作、沒有非私人未完成工作，接手人可不填。
13. 國定假日用現有 `organization_calendar_holidays`（只取 `published` 的匯入）；`makeup_workday` 是補班日，不算假日。

## 2. 權限

- 權限碼 `work_planner.board.view`（檢視）、`work_planner.board.edit`（新增、編輯、交辦；含檢視）、`work_planner.board.manage`（管理工作圈與成員；**含檢視、不含編輯**）。
- 資料庫語意（只看 `ctx.permissions`），系統管理員沒勾也看不到。不自動授權給任何既有角色，由使用者在權限勾選頁勾。
- DEV 測試角色：`vue_workspace_planner_view`、`vue_workspace_planner_edit`、`vue_workspace_planner_manage`（各只勾一個碼）。建立前要確認不在 `tests/fixtures/role-matrix.json` 與 roles 既有代碼內。
- 交辦對象只能是該圈有效成員。

## 3. 資料庫（DEV：`supabase/workspace-dev/20261229110000_work_planner.sql` 與 `.rollback.sql`）

全部表啟用 RLS、不建政策、撤掉 anon／authenticated；函式 `SECURITY DEFINER SET search_path = public, pg_temp`，只給 service_role。可重複執行。不改既有物件。

- `work_planner_circles`(id, name 1～30 字且唯一, is_active, created_by, created_at)。補丁內建一個「高階主管」（沒有成員；固定用名稱 ON CONFLICT DO NOTHING）。
- `work_planner_members`(circle_id, user_id, PK 兩者, sort_order int, is_active, added_by, added_at, removed_at)。移出＝is_active false，不刪列。user_id 不做會擋住刪除帳號的外鍵。
- `work_planner_projects`(id, circle_id, name 1～60, created_by, created_at, archived_at)。同圈未封存的名稱不可重複。
- `work_planner_tasks`(id, circle_id, project_id null, title 1～60, description ≤2000, owner_id, requester_id, start_date, due_date, agreed_due, status, block_reason, return_reason, last_move_reason, done_at timestamptz, is_private, checks jsonb, version int default 1, created_at, updated_at, deleted_at, deleted_by)。CHECK：start_date<=due_date；有 start_date 就要有 due_date；status 合法；blocked 時 block_reason 必有值。`checks` 是 `[{t:string 1～100, done:boolean}]` 最多 30 項。
- `work_planner_events`(id, task_id, circle_id, actor_id, action, changes jsonb, reason, created_at)。`action`：`create`、`update`、`status`、`due`、`return`、`reassign`、`delete`、`restore`、`handover`。成員與圈的異動也留一筆（task_id null，`member_add`、`member_remove`、`circle_create`、`circle_rename`）。`changes` 形如 `{"due_date":{"from":"2026-12-28","to":"2026-12-31"}}`；說明與檢查清單只記 `{"description":true}`／`{"checks":true}`。

索引只建查詢會用到的（circle_id 未刪除、owner、requester、events.task_id）。

### 函式（回傳 jsonb；業務拒絕一律 `{ok:false, code}`，成功 `{ok:true, ...}`）

共同規則：每個函式第一個參數 `p_actor uuid`；函式內驗證 actor 是該圈有效成員（circle／member 管理函式除外）；工作列 `FOR UPDATE`；看不到的工作回 `not_found`；`p_version` 不符回 `conflict`。權限碼由 API 檢查，資料庫檢查身分規則。

- `work_planner_task_create(p_actor, p_circle, p_tasks jsonb)`：陣列 1～20 件，全部成功或全部不建；回 `{ok, ids:[...]}`（順序同輸入）。每件欄位 `title, project_id, owner_id, start_date, due_date, description, checks, is_private`；requester＝actor。
- `work_planner_task_update(p_actor, p_id, p_version, p_patch jsonb, p_reason text)`：patch 只收 `title, project_id, owner_id, start_date, due_date, description, checks, is_private`；有出現的鍵才改，沒有實際變動不加版本、不留紀錄。
- `work_planner_task_status(p_actor, p_id, p_version, p_status, p_reason)`：只有負責人。`done` 設 done_at、清 return_reason 與 block_reason；離開 done 清 done_at；離開 blocked 清 block_reason。
- `work_planner_task_return(p_actor, p_id, p_version, p_reason)`：只有交辦人、且負責人是別人、且狀態 done。
- `work_planner_task_delete(p_actor, p_id, p_version)`、`work_planner_task_restore(p_actor, p_id)`。
- `work_planner_project_save(p_actor, p_circle, p_id null=新增, p_name)`、`work_planner_project_archive(p_actor, p_id, p_archived boolean)`。
- `work_planner_circle_save(p_actor, p_id null=新增, p_name)`、`work_planner_member_add(p_actor, p_circle, p_user)`（已移出者重新加入＝恢復）、`work_planner_member_remove(p_actor, p_circle, p_user, p_successor)`、`work_planner_member_sort(p_actor, p_circle, p_user_ids uuid[])`。
- 更新類成功回 `{ok:true, version:<新版本>}`。

code：`not_found`、`forbidden`、`conflict`、`reason_required`、`invalid_title`、`invalid_dates`、`invalid_owner`、`invalid_project`、`invalid_checks`、`invalid_status`、`invalid_name`、`duplicate_name`、`invalid_input`、`successor_required`、`invalid_successor`、`already_member`、`expired`。

「台北今天」一律 `(now() at time zone 'Asia/Taipei')::date`。

## 4. API（`app/api/workspace/work-planner/[[...path]]/route.ts`）

照 `supervisor-pnl` 路由寫法（context、checkOrigin、respond、failed、`{error}` 中文訊息＋`code`）。conflict＝409，not_found＝404，forbidden＝403，其餘驗證＝400。

- `GET ?circle=<id>`（view 以上）→ `PlannerBoard`。沒帶 circle 用自己所屬的第一個圈；帶了不屬於自己的圈＝404。不屬於任何圈：200 且 `circle:null`。伺服器過濾私人工作。
- `GET /tasks/:id/events` → `{events: PlannerEvent[]}`；看不到的工作 404。
- `GET /trash?circle=` → `{tasks: PlannerTask[]}`（30 天內、自己是交辦人；含 deletedAt）。
- `POST /tasks {circleId, tasks:[...]}` → `{ids}`；`PATCH /tasks/:id {version, patch, reason?}`；`POST /tasks/:id/status {version,status,reason?}`；`POST /tasks/:id/return {version,reason}`；`DELETE /tasks/:id {version}`；`POST /tasks/:id/restore`（edit）。
- `POST /projects {circleId,name}`、`PATCH /projects/:id {name}` 或 `{archived}`（edit）。
- 管理（manage）：`GET /admin` → `{circles:[{id,name,members:[{id,name,title,isActive}]}]}`；`GET /admin/people?q=`（姓名或員編，至少 2 字；排除停用與離職，沿用行事曆 people 搜尋的判斷，抽成共用函式而不是複製）；`POST /admin/circles {name}`、`PATCH /admin/circles/:id {name}`；`POST /admin/circles/:id/members {userId}`；`DELETE /admin/circles/:id/members/:userId {successorId?}`；`PUT /admin/circles/:id/members {userIds}`（排序）。

對外欄位 camelCase，日期 `YYYY-MM-DD`，沒有就 `null`。型別放 `lib/workspace/work-planner/types.ts`，前後端共用：

```ts
export type PlannerStatus = "todo" | "doing" | "done" | "blocked";
export type PlannerCheck = { t: string; done: boolean };
export type PlannerMember = { id: string; name: string; title: string | null; isActive: boolean };
export type PlannerProject = { id: string; name: string; archived: boolean };
export type PlannerTask = {
  id: string; projectId: string | null; title: string; description: string;
  ownerId: string; requesterId: string;
  startDate: string | null; dueDate: string | null; agreedDue: string | null;
  status: PlannerStatus; blockReason: string | null; returnReason: string | null; lastMoveReason: string | null;
  doneDate: string | null; // 台北日期
  isPrivate: boolean; checks: PlannerCheck[]; version: number; deletedAt?: string | null;
};
export type PlannerEvent = { id: string; at: string; actorName: string; action: string; changes: Record<string, any>; reason: string | null };
export type PlannerHoliday = { date: string; name: string; type: "national_holiday" | "substitute_holiday" | "makeup_workday" };
export type PlannerBoard = {
  me: string; today: string;
  caps: { edit: boolean; manage: boolean };
  circles: { id: string; name: string }[]; // 自己所屬
  circle: { id: string; name: string } | null;
  members: PlannerMember[]; // 有效成員依 sort_order；另含工作裡出現過的已移出者（isActive=false）
  projects: PlannerProject[]; tasks: PlannerTask[]; holidays: PlannerHoliday[];
};
export type PlannerTaskInput = Partial<Pick<PlannerTask, "title" | "projectId" | "ownerId" | "startDate" | "dueDate" | "description" | "checks" | "isPrivate">>;
```

共用純函式放 `lib/workspace/work-planner/rules.ts`（API 與前端都用，附單元測試）：`plannerCaps(permissions)`、`isLate(task,today)`、`isMoved(task)`、`canEditTask`、`canChangeStatus`、`canReturn`、`canAdminTask`（改負責人／私人／刪除）、`needsDueReason(task, me, newDue)`、`weekRange(today)`（週一到週日）、`isOffDay(date, holidayMap)`、日期加減與格式（`12/28（一）`）、`STATUS_LABEL`、`errorText(code)`。

## 5. 畫面

- 頁面 kind `work-planner`、網址 `/work-planner`、標題「工作安排」，選單放「派發任務」群組、儀表板之後；`capabilities.workPlanner` 與 `workPlannerEdit`、`workPlannerManage`。新功能，`legacy-routes` 為 null。
- 使用菁英網現有外框、色彩變數、元件（`Modal.vue` 等）與字型，**不要**帶入樣稿的側欄、樣稿列、身分切換、主題按鈕。版面、文字、互動照樣稿。
- 四個分頁：工作月表、專案甘特圖、我的工作、工作量。電腦預設月表、手機（≤760px）預設我的工作；記住上次分頁（localStorage，讀寫失敗不影響使用）。
- 欄位標題顯示「姓名」與職稱小字；不要寫死五人，1～10 人都要能用（超過就橫向捲動，日期欄固定）。
- 所有寫入：立即送出、送出中防重複；失敗時畫面回到原狀並顯示原因；409 顯示「這件工作剛被別人改過，已重新載入」並重新載入，但開著的編輯視窗內容要保留讓使用者對照。
- 視窗重新取得焦點且距上次載入超過 30 秒就安靜重新載入（編輯視窗開著或拖拉中不要）。另有「重新整理」按鈕。
- 改狀態、拖拉、刪除後的提示有「復原」（改狀態與日期＝送反向修改，原因帶「復原剛才的修改」；刪除＝restore）。
- 「已刪除」入口放在我的工作頁；列出可救回的工作、刪除日與剩餘天數。
- 「退回」按鈕出現在交辦人看到的已完成工作（清單列與工作視窗）。
- 管理視窗（manage 才有按鈕）：工作圈新增與改名、成員加入／移出／上下移、移出時選接手人。
- 只有檢視權：看不到任何新增、編輯、拖拉入口。沒有工作圈：說明「你還沒有加入工作圈，請管理者把你加入」；有 manage 時直接給「管理工作圈」按鈕。
- 儲存中、載入中、載入失敗（可重試）、沒有資料都要有清楚畫面。
- 深色與淺色都要可讀；觸控目標 ≥44px（手機）；鍵盤可操作；中文輸入法組字中的 Enter 不可送出（檢查 `event.isComposing`）。

## 6. 檔案分工

| 工作 | 檔案 |
|---|---|
| 資料庫 | `supabase/workspace-dev/20261229110000_work_planner*.sql`、`scripts/apply-workspace-work-planner-dev.cjs`、`tests/unit/WP01/`、`tests/integration/WP01.work-planner-db.spec.ts`、`tests/support/wp-fixtures.ts`、`tests/support/sweep-targets.cjs` |
| 共用規則與 API | `lib/workspace/work-planner/**`、`app/api/workspace/work-planner/**`、導覽／session／page-kinds／legacy-routes／stores.ts capabilities／page-meta、role-matrix 與 parity 相關檔、`tests/unit/WP02/`、`tests/integration/WP02.work-planner-api.spec.ts` |
| 前端一 | `vue-workspace/src/pages/WorkPlanner.vue`、`workspace-pages.ts` 登錄、`vue-workspace/src/lib/work-planner-store.ts`、`components/work-planner/{PlannerMonth,PlannerTaskDialog,PlannerReasonDialog,PlannerAssignDialog,PlannerAdminDialog,PlannerTrash}.vue`、`tests/unit/WP03/` |
| 前端二 | `components/work-planner/{PlannerGantt,PlannerMine,PlannerLoad,PlannerTaskRow}.vue`、`vue-workspace/src/lib/work-planner-gantt.ts`、`tests/unit/WP04/` |

### 前端兩部分的接點（`work-planner-store.ts` 由前端一建立，前端二只用不改）

```ts
export type Planner = {
  board: Ref<PlannerBoard | null>; loading: Ref<boolean>; error: Ref<string>; busy: Ref<boolean>; narrow: Ref<boolean>;
  reload(): Promise<void>;
  memberName(id: string): string;
  setStatus(task: PlannerTask, status: PlannerStatus): Promise<void>;           // blocked 會自己跳原因視窗；含提示與復原
  setDates(task: PlannerTask, start: string | null, due: string | null): Promise<boolean>; // 需要原因會自己跳視窗；取消或失敗回 false
  returnTask(task: PlannerTask): Promise<void>;                                   // 自己跳原因視窗
  openTask(id: string): void;
  newTask(preset?: PlannerTaskInput): void;
  assign(ownerId?: string): void;      // 一次交辦多件
  newProject(): void; editProject(project: PlannerProject): void; openTrash(): void;
};
export const PLANNER: InjectionKey<Planner>; // 元件以 inject(PLANNER)! 取得
```
頁面（前端一）provide 並以 `<PlannerGantt/>`、`<PlannerMine/>`、`<PlannerLoad/>` 無 props 掛上。

## 7. 不做

Google 日曆、推播通知、附件、留言、重複工作、範本、匯出。
