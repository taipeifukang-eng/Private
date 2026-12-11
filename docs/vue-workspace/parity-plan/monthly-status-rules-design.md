# 月結狀態規則與雙店長異動：技術設計（審查修正版；只讀程式碼，未改檔、未連資料庫）

規格：`docs/vue-workspace/parity-plan/monthly-status-rules-spec.md`。名單函式現況：`workspace_roster_recompute` 最新版為 `supabase/workspace-dev/20261211120000_roster_leave_first_day.sql`（正式區補丁 135，只改了留停起始月是 1 號不列名冊）；`workspace_roster_init_month` 在 `20261211100000_monthly_bulk_init.sql`（補丁 133）；`workspace_roster_apply_store_month` 在 `20261106100000_w06_roster_recompute.sql` 第 337 行，逐員呼叫 recompute（員工來源＝該店有 store_id 的異動歷史列＋該店該月已有列的人），本次不用改。

## 0. 現況與設計前提（已逐點對照程式碼）

1. 初始化現況：`init_month` 沿用上月時狀態一律寫死 `'full_month'`，原因、備註、天數 NULL，`is_dual_position`／`is_acting_manager` 照抄。規格第 2 節「沿用成 full_month 清原因」SQL 已做到，只需補測試鎖住；真正要改的是 `dual_store_manager` 連同原因沿用。
2. `lib/monthly-staff/carry-forward.ts` 僅單元測試使用，是 SQL 的 TS 對照版，要與 SQL 對齊避免測試誤導。
3. 復職現況：`recompute` 的 `e_kind='return'` 寫成 `full_month`＋原因「復職」。`calculate_bonus_block` 對正職非 full_month 回 3，所以改成 `leave_return` 後新建列區塊 1→3（規格 R1 預期，見風險 1）。`leave_return` 已在 CHECK 約束內（`migration_add_dual_store_manager_status.sql`），不用改約束。
4. `sig`（recompute 判斷「這列是異動自動產生、沒有本月事件時要重設回整月」）必須加 `leave_return`，不可加 `dual_store_manager`／`cross_store_support`。
5. recompute 事件迴圈的最後 `ELSE`：未知異動類型、state 為 unknown、有 store_id 時會把 `cur_store` 設成該店並設 state='on'。雙店長兩個類型每店一筆、都有 store_id，必須在 `ELSE` 之前加 `ELSIF kind IN ('dual_store_assign','dual_store_end') THEN NULL;`。
6. recompute 2a：員工在某店該月「不該列名單」且列非手動新增時會被刪。雙店長的非主店列不在時間軸區段內，不處理會被刪掉。
7. `app/api/workspace/monthly/route.ts` 第 168-179 行 `op=movements`（點人員姓名看異動歷程）有 `.not("store_id","is",null)`，所以雙店長歷史列一定要帶 `store_id`（每店一筆的理由之一）。
8. `lib/workspace/movement-fields.ts` 的 `movementTypes` 同時用於批次輸入驗證（第 35 行）與歷史篩選，不能直接加雙店長類型；歷史端另立清單。
9. 【審查新增】「最新一筆才能編輯／刪除」規則：`app/api/workspace/employee-movements/route.ts` 第 18-24 行用「該員時間軸最後一筆」算 `is_latest`；SQL `workspace_movement_delete`／`workspace_movement_update`（`20261106110000_w06_c_movement_edit_delete.sql` 第 120-121 行，後來在 `20261107100000_m2h_stage_and_transfer_confirm.sql` 又重新定義，**現行版以該檔／正式區補丁 80 以後最新定義為準**）若有更新的異動就丟 `WORKSPACE_NOT_LATEST`。雙店長歷史列一寫入，就會成為該員最新一筆，**讓同一人先前真正的入職、調店、留停等異動再也不能編輯或刪除**。處理（納入補丁 143）：整支替換 `workspace_movement_update`／`workspace_movement_delete`，`newer` 查詢加 `AND h.movement_type NOT IN ('dual_store_assign','dual_store_end')`（md5 守衛接受補丁 80／97 後現行版）；`employee-movements/route.ts` 的 `latest` 計算同樣排除雙店長類型。另需確認 `workspace_movement_save`（補丁 97 版）、`workspace_transfer_confirm`、`store-transfer-requests` 是否有「異動日不得早於最後一筆」類檢查而被雙店長列影響（讀 `20261130100000_movement_hq_onboarding_no_profile.sql` 的驗證段落；本函式不寫 `store_employees.last_movement_*`，所以讀 `store_employees.last_movement_date` 的檢查不受影響）。
10. 【審查新增】工作目錄有他人未提交修改：`docs/vue-workspace/parity-plan/m9-sql/README.md`、`99-106_precheck.readonly.sql`、`app/api/workspace/session/route.ts`、`lib/workspace/legacy-routes.ts`、`page-kinds.ts`、`vue-workspace/src/stores.ts`、`workspace-pages.ts`、`tests/fixtures/role-matrix.json` 等屬總務視窗。**本設計一律不編輯 m9-sql/README.md**，補丁說明另寫 `docs/vue-workspace/parity-plan/m9-sql/141-144_monthly_status_rules.md`（新檔），README 索引等總務視窗收尾後由使用者決定何時補一行。`app/store/actions.ts`、`lib/monthly-staff/*`、`vue-workspace/src/pages/Monthly*.vue` 目前沒有他人修改。

## A. 原因與狀態規則（TS／Vue／伺服端）

### A1 共用規則檔 `lib/monthly-staff/reason-status.ts`（新增）
- `REASON_STATUS_MAP`：入職→new_hire、復職→leave_return、調入店→transferred_in、調出店→transferred_out、離職→resigned、留職停薪→leave_of_absence、店長-雙／代理店長-雙→dual_store_manager。`expectedStatusForReason(reason)`：不在表內（含「跨月更正保留」等系統內部原因）回 null＝不檢查。
- `reasonEventDay(row)`：從 `partial_month_notes` 開頭 `MM/DD` 解析（月份須等於 year_month），入職再用 `start_date` 補；解析不到回 null。
- `isFullMonthByDays(row)`：正職看 `work_days >= total_days_in_month`；兼職看事件日（起點類 1 號、終點類月底；留停不整月；找不到回 `'unknown'`）。
- `checkReasonStatus(row)`：原因空白或不在表內 → ok；滿月 → 狀態須是 `full_month` 或對應狀態；不滿月 → 須等於對應狀態；無法判斷 → 放行 `full_month` 或對應狀態，其他仍擋。訊息：`原因「X」應搭配狀態「Y」（目前是「Z」）`。**狀態不是整月且原因空白允許**（規格第 1 節）。
- `suggestStatusForReason`、`reasonStatusMismatches(rows)`（送審前批次檢查）。
- 對齊 recompute 產出：recompute 自己寫的列都必須通過此檢查（入職原因 NULL、復職＝leave_return＋復職、調入/調出/離職/留停＝對應狀態＋原因、雙店長＝dual_store_manager＋店長-雙／代理店長-雙），單元測試要用 SQL 產生的組合驗證。

### A1 其他共用檔
- `types/workflow.ts`（約 150-160、363-374、534 行）：`MonthlyStatusType` 與 `MONTHLY_STATUS_OPTIONS` 加 `cross_store_support`／「跨店支援」；`EmployeeMovementHistory.movement_type` 加兩個雙店長類型。
- `lib/monthly-staff/position-headcount.ts`：註解改 11 個值；`MONTHLY_STATUS_LABELS_ZH` 加標籤；`EXCLUDED_STATUSES` 加 `cross_store_support`（比照 support_rotation，見 open_questions 1）。
- `lib/monthly-staff/actual-staff-points.ts`：`MONTHLY_STATUS_LABELS` 加標籤；約 223 行未知狀態清單納入 `cross_store_support`。
- `lib/monthly-staff/block.ts`：已確認不需改（正職非 full_month 回 3 已涵蓋）；`tests/unit/W01b/block-vs-db.test.ts` 的 STATUSES 加 `cross_store_support` 與 `leave_return`。
- `lib/monthly-staff/carry-forward.ts`：對齊 SQL（dual_store_manager 連同原因沿用，缺原因依 is_acting_manager 補；其他一律 full_month 並清原因、天數、備註）；檔頭註明「SQL 才是營運實作」。
- `lib/monthly-staff/hours.ts` 第 45 行 `PARTIAL_MONTH_POSSIBLE_REASONS`：**常數內容不動**（`tests/unit/W01b/hours.test.ts:96` 以 toEqual 鎖定，且 `tests/e2e/W01b.monthly-edit.spec.ts:87` 引用），只改畫面提示句。
- `lib/workspace/monthly-status-rules.ts`：`PreSubmitStaff` 加 `partial_month_reason, partial_month_notes, work_days, total_days_in_month, year_month`；`PreSubmitReport` 加 `reasonStatusMismatch[]`；`preSubmitReport` 只看草稿列；匯出 `isSubmitBlocked(report)`（有不符就擋，**不受 skipChecks 影響**）；`movementTypeLabel` 加 `dual_store_assign:'擔任雙店長'`、`dual_store_end:'取消雙店長'`。

### A2 Vue 畫面
- `MonthlyEdit.vue`：原因欄顯示條件改為「狀態非整月、或天數不滿月、或已有原因」；原因下拉 `@change` 呼叫 `suggestStatusForReason`；新增 `reasonIssue` 提示；`validate()` 不符回訊息擋存檔；提示句換成「請確認本月狀態＋原因對應表」。
- `Monthly.vue`：狀態標籤加「跨店支援」；送審前檢查視窗加「狀態與原因不符」區塊（附編輯連結），有不符時送審鈕停用、無略過。
- `MonthlyTools.vue`：手動新增加 `partial_month_reason`（下拉）與 `partial_month_notes`，帶狀態並用 `checkReasonStatus` 驗證。
- `Employees.vue`、`StoreEmployees.vue`：加 `cross_store_support` 標籤；Employees 的類型標籤與篩選加兩個雙店長類型。

### A3 伺服端與舊版
- `app/api/workspace/monthly/route.ts`：`STAFF_CHECK_COLUMNS`（第 69 行）加所需欄位；`save` 在欄位驗證後以「合併後的值」呼叫 `checkReasonStatus`，不符 400；快速更新分支（只改天數／備註）也要用 `before` 的狀態原因加新天數檢查；submit（約 604 行）先 `isSubmitBlocked` 擋 409，再走新人檢查。
- `app/api/workspace/monthly/tools/route.ts` `op==='manual'`：原因須在選項內、說明限 1000 字、`checkReasonStatus`、RPC `p_employee` 帶 `partial_month_reason`／`partial_month_notes`。
- `app/store/actions.ts`：標籤加跨店支援；`updateStaffStatus`、`addManualEmployee`、`submitStoreStatus` 加檢查（submit 一律擋、不受 skipNewbieCheck 影響）。舊版頁面直接呼叫這些函式，所以舊版同受保護。
- 舊版 `app/monthly-status/edit/[id]/page.tsx`（R4）：拿掉「不滿天數就自動改 new_hire」，改提示「請確認本月狀態」，原因帶狀態、儲存前檢查；`app/monthly-status/page.tsx` 標籤與新增對話框原因欄檢查。
- 其他標籤處（`app/api/workspace/employees/route.ts:18`、`EmployeeManagementClient.tsx`、`app/admin/stores/[id]/employees/page.tsx`）只加 `cross_store_support`，先 grep 確認有狀態表再改。

## B. 資料庫（DEV 遷移與正式區補丁；下一個編號從 141）

### B1 補丁 141（狀態 CHECK＋手動新增原因）
- DEV `20261212100000_monthly_status_cross_store.sql`（＋`.rollback.sql`）：`DROP CONSTRAINT IF EXISTS monthly_staff_status_monthly_status_check; ADD CONSTRAINT … CHECK (… 原 10 值含 leave_return … ,'cross_store_support')`。
- `workspace_add_monthly_employee(uuid,text,uuid,jsonb)`：以補丁 98 版為底整支替換（md5 守衛接受 98 版兩種已知 md5 或本版），insert 加 `partial_month_reason`（`nullif(…,'')`）、`partial_month_notes`；函式內最小防線：原因不在八個選項就 `RAISE 'invalid reason'`；完整「原因↔狀態」規則放 TS。
- 【審查修正】正式區 `141_*.sql` 以 `docs/vue-workspace/parity-plan/m9-sql/README.md` 慣例撰寫：BEGIN/COMMIT、`SET LOCAL lock_timeout`、md5／現況守衛、可重複執行、CHECK 重建前先確認現行約束值集合是「原 10 值」或「11 值」才動（否則中止，避免蓋掉他人加的值）。rollback：還原 98 版函式；還原 10 值 CHECK 前若有 `cross_store_support` 列則中止。verify：約束含 11 值、函式本文含 `partial_month_reason`。

### B1b 補丁 142（王品涵 FK0855 2026-01 資料修正）
沿用 138-140 的備份表與調整紀錄、守衛（目前值須與預期相符，已套用則不動）。0048 那列（full_month、區塊 1）與 0019 那列（support_rotation）改 `cross_store_support`；0048 區塊 1→3 由觸發器重算（`trigger_update_calculated_block` 是 `BEFORE INSERT OR UPDATE`，不限欄位，會重算）；守衛驗證套用後區塊=3。**該月已確認，使用者已同意改變（規格第 3 節）**；補丁內以列 id 指定，不用 recompute。前置：141。

### B2 補丁 144：名單函式（整支替換 recompute 與 init_month；與雙店長整合為同一單位）
DEV `20261212120000_roster_status_rules_dual.sql`＋rollback（rollback 還原 `20261211120000` 與 `20261211100000` 的本體）。**必須在 143 之後套**。md5 守衛：前一版必須是 135 版 recompute、133 版 init_month（否則中止）。

**(1) `workspace_roster_recompute`（以 135 版為底）**
- 宣告新增：`dual_state text; dual_role text; nd_dual boolean; d_dual_reason text`。
- 【審查修正】**不可用單一標量 `off_date`**（原設計只反映迴圈結束時的終態：6 月離職、9 月再入職的人，3 月的雙店長會被誤判）。改為與 `wr_seg/wr_mark` 同風格的暫存表 `wr_off(f date, t date)`：離職／留停事件開一段「離開區間」起點＝事件日（離職當天算上班、留停日當天已不在，沿用現有區段語意），遇到下一筆入職／復職事件把 t 設為前一天；每個 (門市,月) 判斷「該月第一天落在離開區間內」→ `dual_state:=NULL`（與 135 的 1 號留停規則一致，月中離開的月份仍算雙店長在職）。
- 事件迴圈加 `ELSIF kind IN ('dual_store_assign','dual_store_end') THEN NULL;`（放 `ELSE` 之前）。
- 【審查修正】`cand` 不要對每個 `init` 列呼叫 `workspace_dual_state()`（init 是全公司所有門市×月份，recompute 每員呼叫一次，成本線性放大）。改為：`UNION SELECT s.store_id, 月 FROM （p_code 的 assignments JOIN assignment_stores）× init`，只對該員有雙店長段的門市/月展開（`init.store_id = a_s.store_id AND init.year_month >= 起始月`）；沒有雙店長紀錄的人 UNION 分支為空，行為與現行完全相同。
- 每個 (門市,月) 開頭計算 `dual_state/dual_role`；`present:=present OR dual_state IN ('active','ended_keep')`（在 135 的留停起始月判斷之後，**那段與 `wr_mark` 邏輯一字不動**）。
- 2a：條件改為 `(has_closed OR has_place OR dual_state='ended_drop') AND rw.id IS NOT NULL AND (NOT coalesce(rw.is_manually_added,false) OR dual_state='ended_drop')`，`ended_drop` 時只在該列有雙店長特徵（`monthly_status='dual_store_manager'` 或 `is_dual_position` 或原因為店長-雙／代理店長-雙）才刪。已送審／已確認月份沿用既有 `locked AND NOT p_apply_locked` 分支，只記「需重新確認」。
- 2b：`e_kind='return'` → `d_status:='leave_return'`（原因 `'復職'`、備註 `MM/DD復職`）。
- 2c（新增列）：guard 加 `AND dual_state IS DISTINCT FROM 'active'`；active 時 `monthly_status='dual_store_manager'`、`partial_month_reason`＝依角色（店長-雙／代理店長-雙）、`is_dual_position=true`、`is_acting_manager=(dual_role='acting_manager')`、全職 `work_days` 預設整月、`movement_hint='請填寫本店實際時數'`、備註 `MM/DD擔任雙店長`；insert 內寫死的 `false`（is_dual_position）改 `(dual_state='active')`。
- 2d（既有列）：`sig` 狀態清單加 `'leave_return'`；`nd_dual:=rw.is_dual_position`（預設）；`dual_state='active'` → `nd_status='dual_store_manager'`、`nd_reason`＝角色原因、`nd_dual=true`、代理角色時 `nd_acting=true`、**天數不覆蓋**；同月同店若 e_kind 為離職／留停／調出則 e_kind 優先，其他 e_kind（入職、復職、調入）只覆蓋天數與備註；`dual_state='ended_keep'` 且 `e_kind IS NULL` 且有雙店長特徵 → `full_month`、清原因與備註、`nd_dual=false`、天數全職整月／兼職 NULL、原為代理角色則 `nd_acting` 取消（D6）。
- diffs、UPDATE 的 SET 與 WHERE DISTINCT 清單都加入 `is_dual_position`。
- 回歸承諾：無雙店長紀錄者 `dual_state` 恆 NULL、`wr_off` 不影響，輸出與 135 版相同，唯一例外是「復職→leave_return」。

**(2) `workspace_roster_init_month`（以 133 版為底）**
- `wi_cand` 加 `AND coalesce(workspace_dual_state(p.employee_code, s.id, p_month),'')<>'ended_drop'`（【審查】來源門市搬遷時 base_store≠s.id，以 `s.id` 判斷）。
- INSERT：`monthly_status` 改 `CASE WHEN p.monthly_status='dual_store_manager' THEN 'dual_store_manager' ELSE 'full_month' END`；`partial_month_reason` 在 dual 時 `coalesce(p.partial_month_reason, CASE WHEN p.is_acting_manager THEN '代理店長-雙' ELSE '店長-雙' END)`，其他 NULL；天數、備註維持現狀（全職 dim／兼職 NULL；`partial_month_days`、備註 NULL）。
- `fill` 路徑 `codes` 加「有進行中雙店長段且涵蓋本月、含本店」的員編。`create/manual` 靠 `apply_store_month`（每店一筆 `store_id` 歷史列已涵蓋），不用改。
- 提醒 `dual_conflict`：`dual_store_manager` 列備註「擔任雙店長」，不與「卡班」混。
- `cross_store_support` 沿用同 `support_rotation`（改回 full_month，兩店各抄一列），見 open_questions 2。

### B3 補丁 143（雙店長資料模型）— 見 C1

## C. 雙店長人員異動

### C1 資料模型（DEV `20261212110000_dual_store_movement.sql`＋rollback；正式區補丁 143）
- `employee_movement_history` CHECK `valid_movement_type`（現行為補丁 80 以後版本，守衛先比對現行值集合）加兩個類型；新增 `dual_assignment_id uuid NULL`。確認 `employee_staff_type` 觸發器（只處理 onboarding）與藥師同步觸發器（以 `movement_type IN (...)` 篩選）遇新類型不報錯（已檢視：皆為白名單篩選）。
- 新表 `employee_dual_store_assignments`（id、employee_code、employee_name、start_date、end_date NULL、keep_store_id NULL、notes、voided_at 預留、created_by、ended_by、created_at）與 `employee_dual_store_assignment_stores`（assignment_id、store_id、role CHECK manager/acting_manager、PK）；部分唯一索引 `(employee_code) WHERE end_date IS NULL AND voided_at IS NULL`；RLS 啟用，只授 service_role。
- 輔助函式 `workspace_dual_state(code,store,ym)`（active / ended_keep / ended_drop / NULL）、`workspace_dual_role`（STABLE、SECURITY DEFINER、只授 service_role）。同月「取消（留 A）＋擔任（A＋C）」並存：A 取新段角色、B 因取消月仍 active、之後 ended_drop。
- 【審查新增】同補丁 143 整支替換 `workspace_movement_update`／`workspace_movement_delete`（見 0.9），守衛接受現行已知 md5。

### C2 `workspace_dual_store_save(p_actor, p_request, p_ops jsonb)`
- 單交易、冪等（沿用 `workspace_movement_requests`）、`LOCK TABLE monthly_staff_status, employee_movement_history, employee_dual_store_assignments, employee_dual_store_assignment_stores IN SHARE ROW EXCLUSIVE`（**鎖順序與 recompute 開頭一致：先 monthly_staff_status, employee_movement_history，再新表**，避免死結）。
- 驗證：actor 存在、員編格式、姓名與主檔一致且在職；assign 門市去重後 ≥2、皆啟用、role 合法、生效日 ≥1912-01-01、不得有進行中段（`WORKSPACE_DUAL_OVERLAP`）、不得早於最近一段取消生效日（同日可）；end 須有進行中段（`WORKSPACE_DUAL_NOT_ACTIVE`）、留任門市須在該段內（`WORKSPACE_DUAL_KEEP_INVALID`）、取消日 ≥ 起始日。同日改組＝取消（留 A）＋擔任（A＋C）兩個動作，同交易。
- 寫入：每店一筆歷史列（`store_id`＝該店、`dual_assignment_id`）；每動作後 `workspace_roster_recompute(p_actor,code,生效月,NULL,NULL,true,false,'dual_store',history_id::text,label)`。已送審／已確認月份只記需重新確認（recompute 既有機制，**已確認月份不會被動到**）。
- 【審查新增】**調店／離職／留停與雙店長互斥的 SQL 最終防線缺口**：原設計只在 TS 批次輸入擋；`workspace_movement_save` 等不改。建議在 `workspace_dual_store_save` 與 recompute 兩邊都容錯（離開區間內不套雙店長，已設計）；調店申請確認路徑列 open_questions。

### C3 TS API
- `lib/workspace/dual-store.ts`（純函式驗證）、`app/api/workspace/dual-store/route.ts`（GET/POST；`employee.promotion.batch`；門市可見範圍檢查；RPC；錯誤碼 409）、`lib/workspace/movement-errors.ts` 加錯誤碼。
- `lib/workspace/employee-movements.ts` 新增 `historyMovementTypes`（`movementTypes`＋兩個雙店長），`movementTypes` 保持不變。`employee-movements/route.ts`：類型驗證與回傳 `types` 用 `historyMovementTypes`、`type_label` 的查找也改用它（第 25 行用 `movementTypes.find`，不改會顯示英文代碼）；每列 `is_dual`；`latest` 計算排除雙店長類型。`employee-movements/[id]/route.ts`：PATCH／DELETE 遇雙店長類型 409。
- `lib/workspace/movement-references.ts`：批次列為 store_transfer／resignation／leave_without_pay 且員工有進行中雙店長段時報錯。

### C4 Vue UI
- 新增 `components/DualStoreMovement.vue`、`MovementManagement.vue` 新分頁（同 `movementDraft` 權限）、`MovementHistory.vue` 對 `is_dual` 隱藏編輯／刪除。細節沿原設計（員工搜尋、目前狀態、擔任／取消／同日改組表單、確認視窗、收據、`data-testid`）。

## D. 正式區補丁編號與順序
| 編號 | 內容 | 前置 |
|---|---|---|
| 141 | CHECK 加 cross_store_support；workspace_add_monthly_employee 加原因 | 98 |
| 142 | 王品涵 FK0855 2026-01 兩列改 cross_store_support | 141 |
| 143 | 雙店長兩表、輔助函式、`workspace_dual_store_save`、movement_type CHECK、`dual_assignment_id`、movement_update/delete 排除雙店長 | 80/97 |
| 144 | recompute＋init_month（雙店長整合、復職改 leave_return） | 133、135、143 |
每個補丁附 `.rollback.sql`、`.verify.sql`；144 另附唯讀預檢 `144_precheck.readonly.sql`（現存「full_month＋復職」列數／月份、重算後差異、已送審／已確認月份會新增多少「需重新確認」），**結果給使用者看過再套**。前端上線在 141、143、144 全套用後。補丁說明寫在新檔 `141-144_monthly_status_rules.md`，不動他人修改中的 README.md（見 0.10）。總務視窗若也在領補丁號，套用前再核對 141-144 未被占用。

## E. 受影響的既有測試
沿原設計清單（block-vs-db、carry-forward、hours、monthly-status-rules、rules-usage、monthly-export、W06 全套整合測試的復職斷言改 `leave_return`、W01a/W01b/W02 整合、e2e／parity／allowlist、M9-RUNBOOK markers-query），另補：
- `tests/integration/W06.roster-leave-first-day-db.spec.ts`：留停 1 號不列、月中留停列、同月留停又復職三案全維持，作為 135 回歸。
- 新增「離職後再入職者在離職前月份仍套雙店長」案例（鎖住 `wr_off` 修正）。
- 新增「雙店長歷史列不阻擋同員先前異動的編輯／刪除」案例（鎖住 0.9）。
- 新增已確認月份不被 recompute 動到（只增加需重新確認）的雙店長案例。

## F. 新增測試
沿原設計（reason-status 矩陣、dual-store 驗證、DB 整合 W07、多角色劇本 e2e：異動管理者登記→兩店店長填天數→送審被擋／通過→次月總部初始化沿用→取消留任→次月 A 整月、C 不列→異動歷程兩筆）。

## G. 風險與提醒
1. 復職改 leave_return：正式區現存「full_month＋復職」列，只要對該員重算，草稿列會變 leave_return（區塊 1→3）；已送審／已確認只記需重新確認。144 預檢列出受影響列，由使用者決定是否另做資料補丁。
2. recompute 事件月仍以異動覆蓋（1 號調入若店長已手動寫 full_month＋調入店，重算會改回 transferred_in）；本次維持，列 open_questions。
3. 既有手動雙店長列（FK0129、FK0195、FK0389、FK0425、FK0482）沒有異動紀錄：recompute 不碰（dual_state NULL、sig 假），初始化依新規則沿用；要用新機制取消須先補登記「擔任」。
4. 新舊版並存：舊版靠 `actions.ts` 伺服端檢查。
5. recompute／init_month 整支替換須 md5 守衛；DEV 套用後立刻跑 W06 全套整合測試。
6. 鎖順序一致（見 C2）。
7. 開工前 `git status` 確認不碰總務視窗的檔案（見 0.10）。

## 審查修正
1. 【錯誤】recompute 的 `off_date` 標量只反映事件迴圈終態，會讓「曾離職／留停後再入職者」過去月份的雙店長被誤判；改為 `wr_off` 暫存表（離開區間）逐月判斷，並保持 135 留停起始月（1 號不列）與 `wr_mark` 邏輯不動。
2. 【效能】`cand` 對全公司每個 init 門市×月呼叫 `workspace_dual_state()` 改為只對該員有雙店長段的門市展開；無雙店長者行為與現行完全相同。
3. 【遺漏】雙店長歷史列會成為該員「最新一筆」，使先前異動無法編輯／刪除（`WORKSPACE_NOT_LATEST`、API `is_latest`）；補丁 143 加整支替換 `workspace_movement_update/delete` 排除雙店長類型，API 的 latest 計算同步排除，並要求檢查 `workspace_movement_save`／調店確認是否有類似「最後一筆」檢查。
4. 【遺漏】`employee-movements/route.ts` 的 `type_label` 也用 `movementTypes.find`，需改用 `historyMovementTypes`，否則歷史頁雙店長列顯示英文代碼。
5. 【衝突】`m9-sql/README.md` 目前有總務視窗未提交修改，原 dbstatus 工作單位要編輯它；改為不碰 README，補丁說明寫新檔。其餘檔案經 `git status` 核對無衝突。
6. 【正式區風險】141 的 CHECK 重建加現行值集合守衛（只接受 10 值或 11 值）；142 明確指出以列 id 修改、不經 recompute、觸發器會重算區塊。
7. 【一致性】`hours.ts` 的 `PARTIAL_MONTH_POSSIBLE_REASONS` 常數內容不改（單元測試 `toEqual` 鎖定），只改提示句；`init_month` 的雙店長判斷用 `s.id`（來源門市搬遷情境）；recompute 產出的列須通過 `checkReasonStatus`（列入測試）。
8. 【鎖順序】雙店長函式鎖表順序明定與 recompute 一致，避免死結。
9. 【workstream 切分】`dbstatus` 移除 README.md；`dualdb` 增加 movement_update/delete 替換與其整合測試；`dualapi` 增加 `employee-movements` type_label 與 latest 計算；`server`、`vuemonthly`、`rules`、`rosterdb`、`dualdb`、`dualapi`、`dualui` 的檔案清單經逐檔比對無重疊（`tests/integration/W02.monthly-export.spec.ts` 只在 `server`、`tests/unit/W02/monthly-export.test.ts` 只在 `rules`、`tests/support/*` 的 w06 只在 `rosterdb`、w07 只在 `dualdb`）；`e2e` 需等 `rosterdb`、`dualui` 完成。


## 工作單位（開發切分）

### rules：共用規則檔、型別與人數計算（純 TS）
- 相依：無
- 檔案：`lib/monthly-staff/reason-status.ts`、`types/workflow.ts`、`lib/monthly-staff/position-headcount.ts`、`lib/monthly-staff/actual-staff-points.ts`、`lib/monthly-staff/carry-forward.ts`、`lib/monthly-staff/hours.ts`、`lib/workspace/monthly-status-rules.ts`、`tests/unit/W01b/block-vs-db.test.ts`、`tests/unit/W01b/hours.test.ts`、`tests/unit/W06/carry-forward.test.ts`、`tests/unit/W01a/monthly-status-rules.test.ts`、`tests/unit/W01a/rules-usage.test.ts`、`tests/unit/W02/monthly-export.test.ts`、`tests/unit/W07/reason-status.test.ts`
- 工作：新增 reason-status.ts（原因對照、事件日解析、checkReasonStatus、suggestStatusForReason、reasonStatusMismatches，並以 recompute 會產生的組合驗證必通過）；types 加 cross_store_support 與兩個雙店長異動類型；position-headcount、actual-staff-points 比照 support_rotation；carry-forward 對齊 SQL；hours.ts 常數內容不改、只改提示句；monthly-status-rules 加 reasonStatusMismatch、isSubmitBlocked、雙店長標籤；更新與新增單元測試。

### dbstatus：資料庫：CHECK、手動新增原因、王品涵資料修正（補丁 141、142）
- 相依：無
- 檔案：`supabase/workspace-dev/20261212100000_monthly_status_cross_store.sql`、`supabase/workspace-dev/20261212100000_monthly_status_cross_store.rollback.sql`、`docs/vue-workspace/parity-plan/m9-sql/141_monthly_status_cross_store.sql`、`docs/vue-workspace/parity-plan/m9-sql/141_monthly_status_cross_store.rollback.sql`、`docs/vue-workspace/parity-plan/m9-sql/141_monthly_status_cross_store.verify.sql`、`docs/vue-workspace/parity-plan/m9-sql/142_wang_pinhan_cross_store_fix.sql`、`docs/vue-workspace/parity-plan/m9-sql/142_wang_pinhan_cross_store_fix.rollback.sql`、`docs/vue-workspace/parity-plan/m9-sql/142_wang_pinhan_cross_store_fix.verify.sql`、`docs/vue-workspace/parity-plan/m9-sql/141-144_monthly_status_rules.md`
- 工作：monthly_status CHECK 加 cross_store_support（守衛：現行值集合必須是 10 值或 11 值）；workspace_add_monthly_employee 以補丁 98 版為底加 partial_month_reason／partial_month_notes（md5 守衛、原因白名單）；補丁 141、142（備份表、調整紀錄、以列 id 守衛、可重複執行、區塊 3 驗證）；補丁說明寫新檔 141-144_monthly_status_rules.md，不編輯 README.md（總務視窗有未提交修改）。

### dualdb：資料庫：雙店長資料表、輔助函式、異動函式、編輯刪除函式排除（補丁 143）
- 相依：無
- 檔案：`supabase/workspace-dev/20261212110000_dual_store_movement.sql`、`supabase/workspace-dev/20261212110000_dual_store_movement.rollback.sql`、`docs/vue-workspace/parity-plan/m9-sql/143_dual_store_movement.sql`、`docs/vue-workspace/parity-plan/m9-sql/143_dual_store_movement.rollback.sql`、`docs/vue-workspace/parity-plan/m9-sql/143_dual_store_movement.verify.sql`、`tests/integration/W07.dual-store-db.spec.ts`、`tests/support/w07-dual-fixtures.ts`
- 工作：兩張新表（進行中唯一索引、RLS 只授 service_role）、employee_movement_history 的 CHECK 與 dual_assignment_id、workspace_dual_state／workspace_dual_role、workspace_dual_store_save（驗證、冪等、鎖順序同 recompute、每店歷史列、呼叫 recompute）、整支替換 workspace_movement_update／workspace_movement_delete 讓 newer 檢查排除雙店長類型（md5 守衛，先讀現行最新定義）；補丁 143 與 rollback／verify；DB 整合測試涵蓋驗證、寫入、不阻擋先前異動編輯刪除。

### rosterdb：資料庫：名單函式（原因狀態規則＋雙店長整合，補丁 144）
- 相依：dualdb、dbstatus
- 檔案：`supabase/workspace-dev/20261212120000_roster_status_rules_dual.sql`、`supabase/workspace-dev/20261212120000_roster_status_rules_dual.rollback.sql`、`docs/vue-workspace/parity-plan/m9-sql/144_roster_status_rules_dual.sql`、`docs/vue-workspace/parity-plan/m9-sql/144_roster_status_rules_dual.rollback.sql`、`docs/vue-workspace/parity-plan/m9-sql/144_roster_status_rules_dual.verify.sql`、`docs/vue-workspace/parity-plan/m9-sql/144_precheck.readonly.sql`、`tests/integration/W07.monthly-status-rules-db.spec.ts`、`tests/integration/W06.monthly-bulk-init-db.spec.ts`、`tests/integration/W06.roster-leave-first-day-db.spec.ts`、`tests/integration/W06.movement-sync.spec.ts`、`tests/integration/W06.followup-h.spec.ts`、`tests/integration/W06.movement-fixes.spec.ts`、`tests/integration/W06.movement-edit-delete.spec.ts`、`tests/support/w06-bulk-init-fixtures.ts`、`tests/support/w06-fixtures.ts`
- 工作：以 135 版與 133 版為底整支替換 recompute（復職改 leave_return、sig 加 leave_return、wr_off 離開區間、雙店長 active／ended_keep／ended_drop 的新增、覆蓋、移出、ELSE 略過雙店長類型、cand 只對有雙店長段者展開、is_dual_position 納入差異）與 init_month（dual 連同原因沿用、ended_drop 不抄、fill 補雙店長人員、dual_conflict 備註）；135 留停規則與無雙店長者行為不變、已確認月份只記需重新確認；補丁 144、rollback、verify、唯讀預檢；更新 W06 整合測試復職斷言並新增名單效果與回歸測試。

### vuemonthly：Vue 月結畫面：編輯頁、列表、手動新增、員工標籤
- 相依：rules
- 檔案：`vue-workspace/src/pages/MonthlyEdit.vue`、`vue-workspace/src/pages/Monthly.vue`、`vue-workspace/src/components/MonthlyTools.vue`、`vue-workspace/src/pages/Employees.vue`、`vue-workspace/src/pages/StoreEmployees.vue`
- 工作：MonthlyEdit 原因欄顯示條件、選原因自動帶狀態、不符提示與儲存前阻擋、提示句；Monthly 標籤與送審前檢查「狀態與原因不符」區塊並停用送審；MonthlyTools 手動新增加原因與說明欄並驗證；Employees／StoreEmployees 加跨店支援與雙店長類型標籤與篩選。

### server：伺服端存檔驗證與舊版頁面
- 相依：rules、dbstatus
- 檔案：`app/api/workspace/monthly/route.ts`、`app/api/workspace/monthly/tools/route.ts`、`app/store/actions.ts`、`app/monthly-status/page.tsx`、`app/monthly-status/edit/[id]/page.tsx`、`app/api/workspace/employees/route.ts`、`app/admin/employee-management/EmployeeManagementClient.tsx`、`app/admin/stores/[id]/employees/page.tsx`、`tests/integration/W01b.monthly-edit.spec.ts`、`tests/integration/W01a.monthly-status.spec.ts`、`tests/integration/W02.monthly-export.spec.ts`
- 工作：monthly route：STAFF_CHECK_COLUMNS、save 驗證（完整編輯與快速更新）、submit 前不符一律 409；tools route 手動新增接原因與說明並驗證；actions.ts 的 updateStaffStatus／addManualEmployee／submitStoreStatus 加檢查與標籤；舊版編輯頁拿掉自動改 new_hire 改提示、原因帶狀態與儲存前檢查；舊版新增對話框；各處標籤加跨店支援；更新與新增整合測試。

### dualapi：雙店長 API 與異動歷史伺服端
- 相依：dualdb
- 檔案：`lib/workspace/dual-store.ts`、`app/api/workspace/dual-store/route.ts`、`lib/workspace/movement-errors.ts`、`lib/workspace/employee-movements.ts`、`app/api/workspace/employee-movements/route.ts`、`app/api/workspace/employee-movements/[id]/route.ts`、`lib/workspace/movement-references.ts`、`tests/unit/W07/dual-store.test.ts`、`tests/integration/W07.dual-store-api.spec.ts`
- 工作：dual-store 驗證純函式；dual-store route GET／POST（權限 employee.promotion.batch、門市可見範圍、RPC、錯誤碼 409）；employee-movements 改用 historyMovementTypes（驗證、types、type_label）、回傳 is_dual、latest 計算排除雙店長類型；[id] 路由拒絕雙店長列；批次輸入對進行中雙店長者的調店／離職／留停報錯；單元與 API 整合測試（含權限）。

### dualui：Vue 人員異動頁：雙店長分頁與歷史顯示
- 相依：dualapi
- 檔案：`vue-workspace/src/components/DualStoreMovement.vue`、`vue-workspace/src/pages/MovementManagement.vue`、`vue-workspace/src/pages/MovementHistory.vue`
- 工作：新增 DualStoreMovement 元件（員工搜尋、目前狀態、擔任／取消／同日改組、確認視窗、收據）；MovementManagement 新增分頁並接 dirty／busy；MovementHistory 對雙店長列隱藏編輯刪除並顯示說明、篩選含新類型。

### e2e：端到端、冒煙與 parity 白名單
- 相依：vuemonthly、server、dualui、rosterdb
- 檔案：`tests/e2e/W01b.monthly-edit.spec.ts`、`tests/e2e/W06.monthly-bulk-init.e2e.spec.ts`、`tests/e2e/W07.dual-store-journey.e2e.spec.ts`、`tests/smoke/W06.movement-sync.spec.ts`、`tests/parity/W01b.monthly-edit.spec.ts`、`tests/parity/W06.movement-sync.spec.ts`、`tests/parity/allowlist.json`、`tests/unit/M9-RUNBOOK/markers-query.test.ts`
- 工作：更新受影響的 e2e／冒煙／parity 斷言；新增多角色雙店長劇本 e2e；parity 白名單登記新版差異；確認 M9 操作頁補丁清冊是否需登記 141-144。

## 開發前確認（2026-12-11 使用者第三份問卷，覆蓋上文待決事項）

見 monthly-status-rules-spec.md 第 6 節。