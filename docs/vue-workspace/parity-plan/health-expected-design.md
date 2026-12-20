# 員工健檢「主檔應有值」詳細設計（補丁 166 / 167 / 168）

依據：`health-expected-spec.md`（2026-12-18 定案）加上三份現況盤點（升職時點、健檢函式、調店主檔）。
本文件只是設計，未改任何程式、未寫入任何資料庫。

## 0. 總覽、相依與套用順序

| 補丁 | 內容 | 性質 |
|---|---|---|
| 167 | 調店新建主檔帶到職日等欄位（舊觸發器、`workspace_transfer_confirm`）＋補回在職無到職日者（今天 46 人） | 流程修正＋一次性寫入（補回需使用者同意） |
| 168 | 升職更新主檔時點改為基準日 D：新函式 `workspace_master_position_cutoff()`、同步函式改寫、舊觸發器升職分支、初始化後同步、回補 | 函式改寫＋一次性回補（需使用者同意） |
| 166 | 健檢函式改寫：以異動推算主檔應有值、新類別 S、修正函式改為「依異動更新主檔」、前端調整 | 函式＋前端 |

相依（重要）：
- 166 依賴 168 的 `workspace_master_position_cutoff()` 與 `workspace_employee_master_position_sync(p_code)`（健檢不得自己重寫一份規則）。
- 168 的舊觸發器函式 `auto_handle_employee_movement()` 以 167 改完的版本為底（兩補丁都要改同一支函式，見第 4 節分工）。
- 因此**實際套用順序（DEV 與正式區）：167 → 168 → 166**，補丁編號不等於套用順序。DEV migration 時間戳依此排列（見各節）。
- 三個補丁各自都要有 `.precheck.readonly.sql`、`.rollback.sql`、`.verify.sql`（比照既有補丁），並登錄到 README 與 runbook（第 4 節指定由誰改）。

通用名詞：
- M：最後一個已初始化月份 = `monthly_staff_status` 中 `year_month <= to_char(台北今天,'YYYY-MM')` 的最大值。今天 12/18，M = 2026-11。
- D：M 月月底（2026-11-30）。沒有任何月份時 D = NULL，所有依 D 的邏輯一律「不動、不報」。
- T：台北時區的今天，用於門市、在職狀態、到職日（規格「實作者補充決定」：這三類不依 D）。

---

## 1. 補丁 166：健檢改寫

### 1.1 檔案與命名
- 正式區：`docs/vue-workspace/parity-plan/m9-sql/166_employee_health_expected.sql`，另 `.precheck.readonly.sql`、`.rollback.sql`、`.verify.sql`。
- DEV migration：`supabase/workspace-dev/20261218120000_employee_health_expected.sql` 與 `20261218120000_employee_health_expected.rollback.sql`。
- 備份：rollback 用的舊函式定義存進 `_m9_backup_166_fn`（欄位 fn_name、definition），套用前寫入；補丁 151 檔頭的 md5 是過期的，166 的 verify 以正式區現行為準（`workspace_employee_health` c09157e4…、`workspace_employee_health_fix` f79a7875…）作為套用前檢查，套用後改驗新 md5。
- 函式皆 SECURITY DEFINER、`GRANT EXECUTE ... TO service_role`，`REVOKE ... FROM PUBLIC, anon, authenticated`（比照 151）。

### 1.2 基準月與基準日
- `workspace_employee_health(p_month text)`：
  - p_month 為空：M = 預設月（`default_month`，即上述 M）。
  - p_month 有值（使用者在畫面選舊月份）：名單比對月 = p_month，但「應有值」只在 p_month = M 時才可一鍵修正（其餘月份只列出，`fixable=false`，說明加註「非最新已初始化月份，只供查看」）。這避免用舊月份的名單去改現在的主檔。
  - 職位基準日 D = `workspace_master_position_cutoff()`（M 月底）；若 p_month ≠ M，仍以全域 D 推算職位（主檔反映的是 D，不是選的月份）。
  - 門市、狀態、到職日基準 = T（今天）。
- 回傳 jsonb 新增欄位：`cutoff_date`（D）、`default_month`（M）、`is_latest_month`（bool）。前端顯示「判斷基準：職位以 {D} 為準，其他以今天為準」。

### 1.3 內部函式：應有值（單一真相來源）
新增 `workspace_employee_expected(p_month text)`（SECURITY DEFINER、只給 service_role），回傳 setof record，每個「範圍內員編」一列，欄位如下。健檢與修正函式都呼叫它，確保兩邊算出的值一致。

| 欄位 | 說明 |
|---|---|
| employee_code | 員編 |
| exp_position, exp_pos_source, exp_pos_date | 應有職位、來源（`promotion`／`revert`／`part_time`／`roster_history`／`none`）、對應升職生效日 |
| exp_acting | 目前是否代理店長（`workspace_acting_active(code, 門市, T)`） |
| exp_store_ids uuid[] | 應在的門市集合 |
| exp_status | `active`／`leave_without_pay`／`resigned`／NULL（沒有任何狀態類異動可推算） |
| exp_status_date | 該狀態的異動日 |
| exp_start_date | 最早一筆「onboarding 且 store_id 不為 NULL」的 movement_date；沒有則 NULL |

各欄位規則：

**職位（q1=A、q5）**，依序判斷，第一個成立者為準：
1. **兼職**：M 月名單（同員編、同主檔門市）`employment_type='part_time'` 或名單職稱在 {兼職助理、兼職專員、兼職藥師}。應有值 = 名單職稱（btrim）；source=`part_time`。
2. **有升職紀錄且 ≤ D**：`workspace_effective_promotion(code, D)`（已排除「代理店長」、同日比職等）的 new_value；source=`promotion`，exp_pos_date = 該筆 movement_date。副店長加代理店長的人，因為代理異動不是升職，結果自然是「副店長」。
3. **沒有 ≤ D 的升職，但有 > D 的升職**（例如 12/1 升職、12 月尚未初始化）：取其中最早一筆（movement_date 最小，同日 created_at 最小）的 `old_value`；old_value 為空或「代理店長」則視為無法推算，往下走。source=`revert`。
4. **完全沒有升職紀錄**：取近 12 個月名單中「最新一個職位不是代理店長」的月份之職位；source=`roster_history`。這類只比對、**不提供一鍵修正**（異動推算不出來）。
5. 都沒有：exp_position=NULL，source=`none`。只有在主檔職位為「代理店長」時才報（說明「主檔職位不可為代理店長，且沒有異動可推算，請人工指定」，不可修正）。

主檔實際值取 `btrim(coalesce(current_position, position))`。

**門市**：到今天（≤ T）為止，最新一筆 onboarding／store_transfer 的 `store_id`（store_transfer 的 old/new_value 是門市名稱，**一律用 store_id 比，不比名稱**；未來日期如 2027-01-01 不計）。再加上「尚未結束的雙店任職」（`dual_store_assign` 的門市，且同 `dual_assignment_id` 沒有 `dual_store_end`）。沒有 onboarding／調店異動者（系統上線前的資深員工）exp_store_ids=NULL，不比對。

**狀態**：≤ T 的最新一筆狀態類異動：onboarding／store_transfer／return_to_work → `active`；leave_without_pay → `leave_without_pay`；resignation → `resigned`（邏輯與 `workspace_employee_master_resync` 一致，實作者以它為準對照；return_to_work 的 active→active 異常資料照常視為 active）。排序 movement_date DESC、created_at DESC、id。

**到職日**：最早的 onboarding（排除 store_id 為 NULL 者，如 new_value='FA01002 門市會計組' 那筆）。

**代理店長**：不比對主檔（主檔沒有該欄位、職位不可為代理店長），只在 S 類比對 M 月名單的 `is_acting_manager`。

### 1.4 類別規則（`workspace_employee_health`）
沿用 A～R 代碼，新增 `S`。顯示順序：A,B,C,D,E,F,G,H,I,N,S,J,K,M,Q,O,R。每個 (item, 員編, store_id) 仍只留一列；ack 機制不變（指紋改變 = 恢復提醒）。

| 代碼 | 新名稱 | 規則 | fixable | 修正寫入欄位 | 指紋 |
|---|---|---|---|---|---|
| A | 名單有員編但沒主檔 | 不變 | 否 | — | 不變 |
| B | 異動有員編但沒主檔 | 不變 | 否 | — | 不變 |
| C | 同員編多筆在職主檔 | 不變 | 否 | — | 不變 |
| D | 在職主檔但名單沒有 | 不變，到職日基準維持 v_last | 否 | — | 不變 |
| E | 名單有但主檔已離職或停用 | 不變（以 M 月名單為準） | 否 | — | 不變 |
| F | 主檔門市與異動不同 | 在職主檔門市不在 exp_store_ids（exp 非 NULL 才比）。**取代原本「與名單門市比」**，改為與異動比 | 否 | — | md5(id\|store_id\|exp_store_ids 排序後) |
| G | 姓名不同 | 不變（與名單比） | 否 | — | 不變 |
| H | 職位與異動不一致 | 見 1.3 職位規則。比對 `btrim(coalesce(current_position,position))` 與 exp_position | 見下 | 見下 | md5(mid\|主檔職位\|應有職位\|source) |
| I | 正兼職不同 | 不變（以 M 月名單為準） | 已確認且名單值有效 | employment_type | 不變 |
| N | 藥師身分不同 | 不變（以 M 月名單為準） | 已確認 | is_pharmacist | 不變 |
| S（新） | 名單與異動不一致 | 只比 M 月名單（rm）與異動，見 1.5 | 否（只給「去處理」） | — | md5(roster_id\|原因碼排序串\|名單值串) |
| J | 門市人員主檔沒有門市 | 不變 | 否 | — | 不變 |
| K | 狀態旗標矛盾 | 不變（旗標與 employment_status 互相矛盾） | 否 | — | 不變 |
| M | 狀態與異動不一致 | **取代原「最新異動是離職但主檔仍在職」**。exp_status=resigned 但任一列仍在職；exp_status=leave_without_pay 但在職列 employment_status='active'；exp_status=active 但該員編全部主檔列都已離職或停用（與 E 可能同人，兩邊各報一次，說明不同） | 否 | — | md5(code\|exp_status\|exp_status_date\|各列 id+act+status) |
| Q | 到職日缺漏或與異動不同 | 在職且 start_date 為 NULL（data.reason='missing'）；或 exp_start_date 非 NULL 且 ≠ start_date（reason='differs'） | 否（缺漏者由補丁 167 補回；之後新增者靠去處理） | — | md5(id\|start_date\|exp_start_date) |
| O | 員編格式異常 | 不變 | 否 | — | 不變 |
| R | 停用門市上的在職主檔 | 不變 | 否 | — | 不變 |

**H 的 fixable 與修正寫入欄位**
- source=`promotion` 或 `revert`：fixable=true。修正 = 「依異動更新主檔」，寫入 position、current_position、last_promotion_date、newbie_level（由 `workspace_employee_master_position_sync(code)` 負責，見 1.6）。
- source=`part_time`：fixable=true，但前提是 M 月名單 status='confirmed' 且職稱非空（沿用舊 H 的名單確認條件）；寫入 position、current_position（同為名單職稱）。顯示按鈕為「依名單更新主檔」。
- source=`roster_history` 或 `none`：fixable=false。
- p_month ≠ M：全部 fixable=false。
- 主檔職位是「代理店長」：一律列出（不論 source），若 source 為 promotion／revert 則可修正（修成副店長等）。

**H 的說明文字範例（detail）**
- promotion：`職位：主檔「主任」→ 依異動應為「店長」（2026-11-15 升職，基準日 2026-11-30）`
- revert：`職位：主檔「店長」→ 依異動應維持「主任」（2026-12-01 升職尚未初始化，12 月名單建立後才更新主檔）`
- 代理店長：`職位：主檔寫成「代理店長」→ 依異動應為「副店長」（代理店長不是職稱，只記代理身分）`
- part_time：`兼職職稱：主檔「新人」→ 名單為「兼職助理」`
- roster_history：`職位：主檔「專員」，名單最近為「組長」，沒有升職異動可推算，請補登異動或到員工管理確認`
- none＋代理店長：`主檔職位為「代理店長」，沒有異動可推算，請人工指定`

**其他類別說明文字範例**
- F：`門市：主檔在「永和店」→ 依最新調店異動應在「詠峰店」（2026-11-20 調店）`
- M：`狀態：異動顯示 2026-11-22 已離職，主檔仍是在職`
- Q：`到職日：主檔空白，到職異動為 2023-05-01` ／ `到職日：主檔 2024-01-01，到職異動為 2023-05-01`
- S：見 1.5。

### 1.5 新類別 S「名單與異動不一致」
對象：範圍內員編在 M 月名單（rm）的每一列。原因碼（可同列多個，detail 以「；」串接）：
- `pos`：名單職位 ≠ 異動推算職位（以 `workspace_effective_promotion(code, D)`；名單職位為「代理店長」也算不一致，因為代理店長不是職稱）。兼職（名單 part_time 或兼職職稱）不比。
- `acting`：名單 `is_acting_manager` ≠ `workspace_acting_active(code, 名單門市, D)`。
- `store`：名單門市不在「D 當天的應在門市」（用 ≤ D 的最新 onboarding／調店，其餘同 1.3；沒有異動則不比）。
- `start`：名單 start_date 與 exp_start_date 不同（雙方皆非 NULL 才比）。
- `gone`：離職異動日 < M 月月初，但仍在 M 月名單。
- 不動主檔、不給一鍵修正；「去處理」導向月度名單（員工名冊該員工，沿用既有 goHandle 的找不到時提示）。
- 範例：`名單職位「專員」，依異動應為「主任」；名單未標代理店長，異動顯示 2026-11-01 起代理` 。
- 預計初期筆數可能不少（名單 62 列職位為「代理店長」是舊資料）：166 的 precheck 要在正式區唯讀預估各原因碼筆數，結果貼進回報。

### 1.6 修正函式 `workspace_employee_health_fix(p_actor uuid, p_month text, p_items jsonb)`
簽名不變。items 每筆：`{item, employee_code, master_id, roster_id?, old, new}`；`roster_id` 現在只有 I、N、H(part_time) 需要，其餘可為 null。上限仍 500 筆。

流程（沿用 151 的 advisory lock、逐筆鎖列、逐筆回報）：
1. 共通檢查：invalid_item、master_missing、mismatch（員編不符）、out_of_scope、master_inactive、master_changed（主檔現值 ≠ old）。新增 `not_latest_month`（p_month ≠ M）、`not_fixable`（伺服器重算該列 fixable=false）。
2. **H 且 source=promotion／revert**：
   - 伺服器呼叫 `workspace_employee_expected(p_month)` 重算該員編的應有職位；與前端送的 new 不同 → `expected_changed`。
   - 記錄修正前快照（position、current_position、last_promotion_date、newbie_level）。
   - 呼叫 `PERFORM workspace_employee_master_position_sync(code)`（168）。
   - 重讀主檔；主檔職位仍 ≠ 應有值 → 回滾該筆（使用 subtransaction／EXCEPTION 區塊）並回 `sync_no_effect`。
   - 成功則逐欄寫 `employee_health_fix_log`（item='H'；欄位 position、current_position、last_promotion_date、newbie_level 的 old/new，只記有變動者；year_month、actor；roster_id 為 NULL）。
3. **H 且 source=part_time、I、N**：沿用 151 原邏輯（roster_missing、mismatch、not_confirmed、roster_changed、already_same、empty_value），寫入對應欄位並寫 log。
4. fix_log 的 `item` CHECK 維持 H、I、N，不需放寬；`employee_health_acks.item` 的 CHECK 要加入 `S`（先 DROP 舊 constraint 再 ADD，rollback 還原；若表內已有 S 紀錄，rollback 要先刪）。
5. 回傳格式不變 `{month, updated, skipped, results[...]}`，新增 skip reason：`not_latest_month`、`not_fixable`、`expected_changed`、`sync_no_effect`。

### 1.7 API 與共用常數（`app/api/workspace/employee-health/route.ts`、`lib/workspace/employee-health.ts`）
- `HEALTH_ITEMS` 加入 `S`；`HEALTH_ITEM_LABELS` 依 1.4 改名；`FIX_ITEMS` 維持 H、I、N；`FIX_SKIP_LABELS` 加四個新原因白話：
  - not_latest_month：「這不是最新已初始化月份，不能更新」
  - not_fixable：「這一筆沒有可依據的異動，請到員工管理處理」
  - expected_changed：「異動資料在你檢視後有變動，請重新整理」
  - sync_no_effect：「同步後職位仍不符，請檢查升職異動」
- route `fix` 驗證：`roster_id` 改為選填（有值必須是 uuid）；其餘不變。伺服器端仍不信任前端值，以函式重算為準。
- ack：S 類同樣可「不再提醒」，指紋由伺服器端即時重算（既有機制）。

### 1.8 前端（`vue-workspace/src/components/EmployeeHealth.vue`、`vue-workspace/src/employee-export.ts`）
- 類別卡片與表格：名稱用新標籤（資料驅動自動帶出，S 卡片自動出現）。
- 頂部提示列：`判斷基準：職位以 {cutoff_date} 為準（最後初始化月份 {M}），門市、狀態、到職日以今天為準。`；`is_latest_month=false` 時加橘字「目前選的不是最新月份，只供查看，不能更新」。
- 按鈕與文字：
  - 原「依名單更新主檔（N）」拆成兩顆：「依異動更新主檔（N）」（H 且 source 為 promotion／revert）與「依名單更新主檔（N）」（I、N、H 的 part_time）。各自只計算自己可勾選的列；全選只選目前篩選下可更新者。
  - 確認視窗列出「職位：舊 → 新」；依異動者加一行小字「來源：2026-12-01 升職尚未初始化，維持舊職位」之類（取 data.source／data.exp_pos_date）。
  - H 不可修正時的提示文字：source=roster_history／none：`沒有異動可推算，請補登異動或到員工管理處理`；非最新月份：見上；名單未確認（part_time）：沿用「名單未確認，只列出、不提供更新」。
- S 類：不顯示勾選框；操作欄「去處理」按鈕（開員工名冊該員工）；說明欄顯示各原因碼。
- `fixLabel` 要認得 H(source)；`goHandle` 對 S、M、Q、F 走「去處理」。
- 匯出 Excel：說明欄沿用；新增一欄「依據」（source 白話：升職異動／尚未初始化的升職／名單職稱／名單歷史／無）。`healthWorkbook` 欄位同步。

### 1.9 舊標記（acks）影響
H 的指紋公式改變，舊的 H ack 會一律變成「內容已變更，恢復提醒」。正式區目前只有 1 筆 C 標記（C 公式不變），實際無影響；套用前 precheck 確認 H、I、N、F、M、Q 的 ack 筆數並回報。

---

## 2. 補丁 167：調店帶到職日＋補回

### 2.1 檔案
- 正式區：`m9-sql/167_transfer_start_date_backfill.sql`（流程修正，無需使用者同意即可上，因為只改函式）與 `167b_transfer_start_date_backfill_data.sql`（補回資料，**需使用者明示同意才可套用正式區**）。兩者各自附 `.precheck.readonly.sql`、`.rollback.sql`、`.verify.sql`。
- DEV migration：`supabase/workspace-dev/20261218100000_transfer_start_date.sql`（含 rollback）。DEV 若沒有舊觸發器（盤點時 workspace-dev 內無定義），migration 先以 `CREATE OR REPLACE` 補建與正式區現行版本一致的 `auto_handle_employee_movement()` 與兩個觸發器，使 DEV 測試具代表性；precheck 要先查 DEV 現況並記錄。

### 2.2 流程修改點
1. **`auto_handle_employee_movement()` 的 store_transfer 分支**（本補丁擁有整支函式的 CREATE OR REPLACE，其他分支原樣保留，補丁 168 在此基礎上再改升職分支）：
   - 新店沒有列時，INSERT 從「同員編、非在職、last_movement_date 最新」的舊列複製：employee_code、employee_name、position、current_position、is_pharmacist、employment_type（COALESCE full_time）、**user_id、birthday、newbie_level、last_promotion_date**，以及 **start_date = 同員編所有列中非空 start_date 的最小值；全部為空則退取 onboarding 異動（store_id 非 NULL）最早日**。
   - 新店已有列（ELSE 分支）：除既有狀態更新外，`start_date`、`birthday`、`user_id`、`newbie_level`、`last_promotion_date` 只在新店列為空時補值（`COALESCE(e.col, 來源值)`），不覆蓋既有資料。
   - 其他分支一字不改（盤點明確：onboarding 分支覆蓋兼職資料的問題另列未決問題 U1，預設在本補丁處理，見 2.5）。
2. **`workspace_transfer_confirm`**：寫完 `employee_movement_history` 之後（觸發器此時已可能建好新列），**重新查 target**；target 存在 → 只對空欄位 UPDATE 補齊（start_date、birthday、user_id、newbie_level、last_promotion_date，來源取 source 列）；不存在 → INSERT（維持現有帶全欄位的版本）。原因：盤點發現正式區新列呈觸發器形狀，但 confirm 的 INSERT 理論上帶到職日，兩邊對不上，因為 confirm 的 target 是在寫異動前查的過期值。實作者先在 DEV 實測確認真正原因（調店確認後查新列），結果寫入 verify 註解。
3. 兩個重複觸發器**本補丁不處理**（由 168 刪除重複者）；167 的函式必須冪等，即使跑兩次也不出錯。
4. 舊版路由 `app/api/employee-movements/batch/route.ts`、`app/api/store-transfer-requests/[id]/confirm/route.ts` 都靠觸發器，所以只修 DB 端，**不改 Next 程式**。

### 2.3 補回 SQL（167b，寫入，需同意）
```sql
-- 1) 備份
CREATE TABLE _m9_backup_167_employee AS
SELECT e.* FROM store_employees e
WHERE e.is_active AND e.start_date IS NULL AND e.staff_type='store';
ALTER TABLE _m9_backup_167_employee ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON _m9_backup_167_employee FROM PUBLIC, anon, authenticated;

-- 2) 守衛與計算（DO 區塊）
-- v_expected 於套用當下填入 precheck 顯示的人數（今天為 46；之後新增的調店會讓人數變多）
-- 候選 = is_active AND start_date IS NULL AND staff_type='store'
-- o = 每個候選對應的「同員編、id<>自己、非在職、start_date 非空」舊列：
--   sd = min(old.start_date)，並要求 count(distinct old.start_date) <= 1
-- 檢查：候選數 = v_expected；o 的列數 = 候選數；任何一項不符 RAISE EXCEPTION 中止
-- 3) UPDATE store_employees e SET start_date = o.sd FROM o
--    WHERE e.id = o.id AND e.start_date IS NULL;
--    GET DIAGNOSTICS 後 ROW_COUNT 必須 = v_expected，否則 RAISE EXCEPTION
```
- 3 位有兩筆舊列且較新舊列到職日也是空的人（FK0654、FK0673、FK1128）：取非空最小值，不可只看最新舊列。
- 只補空值，不覆蓋；不動名冊、不動異動。
- 是否一併補 birthday：未決問題 U4，預設**只補 start_date**；使用者同意時同一個 UPDATE 加 `birthday = COALESCE(e.birthday, o.bd)`，備份表已含全欄位可還原。last_promotion_date、newbie_level 不在 167 補（職位相關欄位由 168 的同步負責）。

### 2.4 precheck／verify／rollback
**precheck（唯讀）**
- 候選人數（目前 46）、staff_type 分布、每人舊列到職日個數與是否矛盾（必須 ≤1）、有 onboarding 異動者數（18）與日期是否等於舊列、`monthly_staff_status.start_date` 是否一致。
- `auto_handle_employee_movement` 現行 md5、`workspace_transfer_confirm` 現行 md5、employee_movement_history 上的觸發器清單。
- 輸出「補回清單」（員編、姓名、門市、將補入的到職日），供使用者逐筆確認。

**verify**
- 函式：167 版 `auto_handle_employee_movement` 的 store_transfer 分支含 `start_date`、`birthday`、`newbie_level`；`workspace_transfer_confirm` 含「重新查 target」邏輯（以 md5 或 `pg_get_functiondef` 關鍵字檢查）。
- 資料（167b）：備份表筆數 = 補回筆數；補回後候選列的 `start_date` 全非空（除非本來就沒有舊列來源者，列出清單）；補回值 = 舊列到職日；18 人 = onboarding 日期；46 人 = 名冊 `monthly_staff_status.start_date`；與備份表逐欄比對，除 start_date（若同意則含 birthday）外所有欄位未變。
- 行為（DEV 測試，不在正式區做）：見第 5 節。

**rollback**
- 資料：以備份表 id 為鍵，把 start_date（及 birthday）還原為 NULL，條件為「目前值仍等於補丁補入的值」（避免覆蓋之後人工改的）。
- 函式：由 `_m9_backup_167_fn` 還原兩支函式舊定義。

### 2.5 順帶（預設做，見 U1）：onboarding 分支不覆蓋兼職
盤點發現觸發器 onboarding 分支在新路徑已建好列之後，又把 position 改為「新人」、employment_type 改為 full_time、start_date 改為異動日（FKPT 員編 30 列職位「新人」＋full_time、2 列兼職助理卻 full_time）。本補丁預設一併修：onboarding 分支對「已存在列」不再覆蓋 position／employment_type／start_date（只補空值）；對「新建列」FKPT% 員編建為「兼職助理／part_time」（與 `workspace_movement_save` 一致）。既有那 32 列由健檢 H（part_time，依名單更新）與 I 一鍵修正，不在 167 補回範圍。

---

## 3. 補丁 168：升職更新主檔時點

### 3.1 檔案
- 正式區：`m9-sql/168_master_position_cutoff.sql`（函式與觸發器改寫）、`168b_master_position_cutoff_backfill.sql`（回補，**需使用者同意**），各附 `.precheck.readonly.sql`、`.rollback.sql`、`.verify.sql`。
- DEV migration：`supabase/workspace-dev/20261218110000_master_position_cutoff.sql`（含 rollback）。DEV 觸發器現況先 precheck；如果 DEV 沒有舊觸發器，沿用 167 的補建作法（以 167 版函式為底）。
- 不新增 cron job（正式區現有 `workspace-promotion-activation` 每天台北 00:05 即可）；注意正式區是每天一次、DEV 與補丁 30 原檔是每分鐘，測試不可假設每分鐘執行。

### 3.2 每條路徑的改法
| # | 路徑 | 現行 | 改法 |
|---|---|---|---|
| 1 | `workspace_master_position_cutoff()`（新） | 無 | 回傳 M 月月底 date；M 見第 0 節；無月份回 NULL。STABLE、SECURITY DEFINER、只給 service_role |
| 2 | `workspace_employee_master_position_sync(p_code)` | 以今天為基準，D 以前沒有升職就放棄 | 基準改 D；D 為 NULL 直接 `RETURN false`；有 ≤D 升職 → 更新該員編所有主檔列 position、current_position、last_promotion_date、newbie_level（新人／行政才有階段；升職紀錄沒寫階段時保留原階段），含把「代理店長」覆蓋為有效職位；**新增退回分支**：沒有 ≤D 升職、有 >D 升職，且主檔 current_position 等於其中最早一筆的 new_value → 退回該筆 old_value（old_value 為空或「代理店長」不動），last_promotion_date=NULL，**newbie_level 保留原值不清空**（使用者決定：新人階段要保留）；前進分支新人／行政的階段取 coalesce(有效升職紀錄的階段, 原值)，升職紀錄沒寫階段時不清空，其他職位仍為 NULL。**不處理 employment_type='part_time' 的列**（兼職職稱以名單為準，由健檢處理） |
| 3 | `workspace_employee_master_position_sync_all()`（新） | 無 | 只處理候選人：有非代理升職史，且 (a) 最新 ≤D 升職日 ≠ 主檔 last_promotion_date，或 (b) 有 >D 升職且主檔 current_position = 該升職 new_value，或 (c) 主檔職位 =「代理店長」且有 ≤D 升職。回傳更新員編數。條件外的人不碰（保護員工管理手動改過的職位，`workspace_employee_edit` 不動 last_promotion_date） |
| 4 | 舊觸發器 `auto_handle_employee_movement()` 升職分支 | 無日期保護、整批覆蓋名冊、連「代理店長」也寫、寫 last_movement_* | 升職分支改為 `PERFORM workspace_employee_master_position_sync(NEW.employee_code)`，移除對名冊的整批 UPDATE（新路徑 promotion_save／roster_recompute 與舊路由的 `syncPromotionPositionToMonthlyStaffStatus` 自己處理名冊）與 last_movement_* 寫入。其他分支以 167 版為底原樣保留 |
| 5 | 重複觸發器 | `trg_auto_handle_employee_movement`、`trigger_auto_handle_movement` 指向同一函式 | `DROP TRIGGER trigger_auto_handle_movement`，保留前者。DEV 先查是否也有兩個；禁止停用函式本身（舊版調店確認與批次路由靠它） |
| 6 | `workspace_promotion_save` 結尾 | 「生效日 ≤ 今天」直接 UPDATE 主檔 | 改為 `PERFORM workspace_employee_master_position_sync(code)`，移除 today 判斷；名冊重算段維持（以月份為單位，與 D 無關）。順帶：position='代理店長' 的升職列在函式開頭轉成 `acting_manager` 型異動（資料乾淨；所有函式本來就兩種寫法都認，不轉也不壞，所以此項為可選，預設做） |
| 7 | `workspace_apply_due_promotions(p_as_of)` | 只處理佇列 | 函式最前面（early return 之前）加 `PERFORM workspace_employee_master_position_sync_all()`；佇列流程（名冊補算、processed 標記）不變，註解更正「主檔由 sync 依 D 決定，p_as_of 不再決定主檔」 |
| 8 | `workspace_movement_delete` | `effective_promotion(code, today)`、退回條件 `movement_date<=today` | 兩處 today 改為 `workspace_master_position_cutoff()`；退回段可保留，或簡化為直接呼叫 sync |
| 9 | `workspace_movement_update`、`workspace_movement_save`（acting_manager／pass_probation） | 呼叫 sync | 不改邏輯。確認改日期跨過 D 時能靠新退回分支退回 |
| 10 | `workspace_roster_init_month` | 非預覽先呼叫 `apply_due_promotions`，之後無主檔同步 | 非預覽成功路徑、寫 `monthly_init_runs` 之前加 `BEGIN PERFORM sync_all …; EXCEPTION WHEN OTHERS THEN 記 warn; END;`，筆數放 `summary.master_position_sync`；失敗不使初始化失敗 |
| 11 | 初始化 API `app/api/workspace/monthly/route.ts`（約 337～352 行） | 無同步 | 非預覽且 `res.error` 為空後，再呼叫 `ctx.admin.rpc('workspace_employee_master_position_sync_all')`（規格要求；冪等），失敗只記錄；回應加 `master_position_sync`。注意名冊成功但同步失敗時不回滾（所以 SQL 內那次是主要的、API 這次是補充） |
| 12 | 不改的路徑 | — | `workspace_effective_promotion`（本來就排除代理店長）、`workspace_roster_recompute`、`workspace_transfer_confirm`／`dual_store_save`、`workspace_employee_edit`（人工覆蓋）、舊版 Next 路由（PATCH/DELETE `/api/employee-movements/[id]` 不同步主檔，靠每日排程與初始化後同步兜底，屬舊版維護範圍不動） |

**代理店長**：代理異動（acting_manager，或舊寫法 promotion 且 new_value='代理店長'）不改主檔職位；代理身分只靠異動推算（`workspace_acting_active`）與名冊 `is_acting_manager`。不新增主檔欄位。

**說明文字**：`vue-workspace/src/pages/StorePromotions.vue` 第 29 行「未來職位會在生效日自動更新員工主檔」改為「升職生效後，要等該月名單初始化才會更新員工主檔」；同頁選單的 `positions:[...POSITION_OPTIONS,'代理店長']`（`app/api/workspace/store-promotions/route.ts:21`）保留，登錄「代理店長」時提示「代理店長只記代理身分，不會改職位」。`Monthly.vue` 顯示初始化結果處（約 433～451 行）加一行「主檔職位同步：N 人」。

### 3.3 舊觸發器處理與等價測試計畫
原則：不整支停用，只改升職分支＋刪重複觸發器。等價測試證明「非升職分支行為完全不變」，並列舉升職分支的刻意差異。

1. 在 DEV 建 `_old_auto_handle_employee_movement()`（正式區現行版本原文，測試期間存在、測試後刪除，或只存在測試 schema）。
2. 測試腳本在每個案例中以交易包起來、最後 ROLLBACK：
   - 對同一份起始資料，分別以「舊函式」與「新函式」處理同一筆異動，比對 `store_employees`（全欄位）與 `monthly_staff_status`（職位欄）。
   - 案例（movement_type × 情境）：onboarding（新員編／已存在）、store_transfer（新店無列／新店已有列／三店連續調）、leave_without_pay、return_to_work、resignation、pass_probation、acting_manager（ELSE 只 NOTICE）、dual_store_assign／dual_store_end（ELSE）。
   - 預期：除 167 刻意新增的帶欄位行為外，結果逐欄相同。
3. 升職分支刻意差異（寫成「預期不同」的斷言）：
   - 生效日 ≤ D：新舊都更新主檔職位。
   - 生效日 > D（含 12/1 未初始化）：舊版立刻改主檔；新版主檔維持舊職位，`last_promotion_date` 不變。
   - new_value='代理店長'：舊版寫入主檔；新版主檔職位不變。
   - 名冊：舊版整批覆蓋該月以後；新版不動名冊（由 promotion_save／roster_recompute 負責，測試以 `workspace_promotion_save` 全流程驗名冊結果）。
   - 觸發器數量：新版每筆異動只執行一次（驗 history INSERT 後某計數欄位只加一次，或查 `pg_trigger` 數量 = 1）。
4. 舊版 Next 路由情境（DEV 以 SQL 模擬其 INSERT 異動歷史）：調店確認後新店列建立並帶到職日（167）；升職登錄後主檔遵守 D。

### 3.4 回補（168b，寫入，需同意）與對正式區既有資料的影響
流程：備份表 `_m9_backup_168_employee`（受影響員編的所有主檔列，RLS＋REVOKE）→ 守衛（候選人數與 precheck 一致，不符中止）→ 對所有候選人執行 `workspace_employee_master_position_sync_all()` → verify。

**套正式區前必須先告知使用者的事項（逐條）**
1. 12/1 生效的升職約 26 筆（回報的人數可能因一人多筆而不同：6 店長、2 副店長、14 主任、4 專員；使用者先前提到 27 人，以 precheck 實測為準）目前已被舊觸發器提前寫進主檔。套用回補後，主檔會**退回 11 月職位**，`last_promotion_date` 清空；要等 12 月名單初始化後（同時每日排程 00:05 與初始化 API 都會補做）才改成新職位。期間員工管理頁、依主檔職位判斷的功能看到的是舊職位。
2. 3 位主檔寫成「代理店長」但有升職異動的（FK0463、FK0527、FK0838）會改回「副店長」（依異動）。
3. 7 位主檔是「代理店長」但完全沒有升職或代理異動史（FK0218、FK0245、FK0264、FK0273、FK0387、FK0557、FK0593）：函式推算不出職位，**回補不會改他們**；請使用者提供正確職位，或同意沿用名冊最近一個非代理職位（健檢 H 類會以 `roster_history` 列出但不可一鍵修）。FK0278 有 2 列（調店舊列）一併檢視。
4. 兼職員編（FKPT）主檔「新人／full_time」的 32 列不在 168 處理，由健檢 H（part_time）與 I 類一鍵修正（需人資在健檢頁操作）。
5. 行為改變：之後登錄的升職，不會立刻出現在主檔；要等該月份名單初始化。舊版頁面登錄的升職也一樣。
6. D 是全公司共用的「最大名冊月份」：如果管理員用單店初始化先建了下個月，或舊版 /monthly-status 頁讓某店先建下月名單，全公司 D 會提前移到下月底，其他門市的升職會被提前同步。見未決問題 U2。
7. 舊版路由 PATCH/DELETE 異動不會同步主檔，之後由每日排程補齊，中間最多相差一天。
8. 回補與 167b 都是寫入正式區：套用順序 167 → 168 → 166，每個寫入都要使用者在當次明確同意（目前尚未取得）。

**precheck**：D 與 M、候選人清單（員編、現職位、last_promotion_date、有效升職日、>D 升職、預期結果）、15 列主檔「代理店長」分類、舊觸發器與兩個觸發器現況、cron job 現況（`5 16 * * *`）。
**verify**：新函式存在與權限（僅 service_role）；舊觸發器升職分支含 sync 呼叫；`trigger_auto_handle_movement` 已不存在；候選人回補後主檔職位 = 預期；26 筆退回者 last_promotion_date 為 NULL；主檔不再有因升職而為「代理店長」者（除第 3 點 7 人）；備份表筆數 = 變動筆數；未被點名的員工主檔欄位無變動（逐欄與備份比對，抽全表 md5 差異列表只含候選人）。
**rollback**：還原函式（`_m9_backup_168_fn`）、重建 `trigger_auto_handle_movement`、以備份表還原主檔欄位（條件為目前值仍等於補丁寫入值）。

---

## 4. 檔案分工（避免撞檔）

| 檔案 | 擁有者 | 備註 |
|---|---|---|
| `m9-sql/167_*`、`167b_*`、DEV `20261218100000_transfer_start_date*.sql` | 167 | 同時擁有 `auto_handle_employee_movement()` 的第一版 CREATE OR REPLACE 與 `workspace_transfer_confirm` |
| `m9-sql/168_*`、`168b_*`、DEV `20261218110000_master_position_cutoff*.sql` | 168 | 觸發器函式以 167 檔案內的函式本文為底，只改升職分支＋DROP 重複觸發器。168 實作者先做其他項，最後才寫此函式，待 167 檔案合併後複製其本文 |
| `m9-sql/166_*`、DEV `20261218120000_employee_health_expected*.sql` | 166 | 不可重寫職位規則，只呼叫 168 函式 |
| `app/api/workspace/employee-health/route.ts`、`lib/workspace/employee-health.ts`、`vue-workspace/src/components/EmployeeHealth.vue`、`vue-workspace/src/employee-export.ts` | 166 | |
| `app/api/workspace/monthly/route.ts`、`vue-workspace/src/pages/Monthly.vue`（或其所在檔）、`vue-workspace/src/pages/StorePromotions.vue`、`app/api/workspace/store-promotions/route.ts` | 168 | |
| `docs/.../m9-sql/README.md`、`scripts/m9-runbook/build.cjs`、`tests/unit/M9-RUNBOOK/build.test.ts` | **168 實作者統一登錄 166/167/168 三個補丁**（名稱依本文件，套用順序 167→168→166，並註明 167b、168b 寫入需同意） | 其他兩位不要碰，把要登錄的檔名與一句說明寫在回報裡 |
| 既有 W06 測試與腳本（`tests/integration/W06.movement-sync.spec.ts`、`W06.movement-edit-delete.spec.ts`、`W06.followup-h.spec.ts`、`W06.monthly-bulk-init-db.spec.ts`、`P02.stores-people.spec.ts`、`tests/unit/W06/roster-sync.test.ts`、`monthly-bulk-init.test.ts`、`movement-edit-delete.test.ts`、`scripts/sql/test-workspace-promotion-activation.sql`、`test-workspace-promotions-transaction.sql`、`scripts/test-workspace-promotions-concurrency.cjs`） | 168 | 預設「今天 ≥ 生效日 → 主檔立刻更新」的斷言要改成依 D |
| 既有 EH01 測試與 `tests/support/eh-fixtures.ts` | 166 | 新測試放新檔，舊檔只改被規則改變的斷言 |
| 新增 fixtures：`tests/support/eh2-fixtures.ts` | 166 | |
| 新增 fixtures：`tests/support/w21-fixtures.ts` | 167 | |
| 新增 fixtures：`tests/support/w22-fixtures.ts` | 168；166 與 167 的測試需要「已初始化月份」時，直接 import 168 的 helper（`seedInitializedMonth`），168 實作者先交付 helper 檔 | |
| `tests/parity/allowlist.json`、`tests/unit/T02/parity-framework.test.ts`（工作樹已有他人修改） | 不動；若 parity 測試因健檢新類別失敗，由 166 在回報中提出，不自行改 | |

工作樹目前有未提交變更（員工管理、活動排程等），三個實作者都不得改這些檔，也不 `git add -A`。

---

## 5. 測試計畫

### 5.1 單元（不需資料庫）
- `tests/unit/EH01/employee-health.test.ts`（更新）：HEALTH_ITEMS 含 S、順序、標籤、FIX_SKIP_LABELS 新增項目、route 驗證（roster_id 選填）、`cleanReason` 等既有。
- `tests/unit/EH02/health-expected-ui.test.ts`（新）：按鈕計算（兩顆按鈕各自可勾選列、非最新月份全不可勾）、fixLabel／提示文字依 source、S 類不顯示勾選框、匯出欄位含「依據」。
- `tests/unit/EH02/health-sql-static.test.ts`（新）：166 SQL 與 DEV migration 內容一致（去 CR 後比對函式本文 md5）、acks CHECK 含 S、verify 檔不再硬寫 16 項。
- `tests/unit/W21/transfer-start-date-static.test.ts`（新）：167 SQL 的 store_transfer 分支含 start_date／birthday／newbie_level／last_promotion_date／user_id；confirm 有重新查 target；補回腳本含守衛、備份表、RLS。
- `tests/unit/W22/cutoff-static.test.ts`（新）：168 SQL 含 cutoff、sync_all、升職分支呼叫 sync、DROP 重複觸發器；`init_month` 含 `master_position_sync`；`tests/unit/M9-RUNBOOK/build.test.ts` 更新補丁清單。

### 5.2 整合（DEV 資料庫，皆交易內 ROLLBACK 或測試資料清理）
- `tests/integration/W22.promotion-cutoff-db.spec.ts`：D 邊界案例——D=11/30 時 11/30 升職生效、12/1 升職不生效；登錄 12/1 升職後主檔維持舊職位；初始化 12 月後（`workspace_roster_init_month` 非預覽）主檔更新並出現 `summary.master_position_sync`；跨 D 改日期（11/20 改 12/05 → 退回；12/05 改 11/20 → 前進）；刪除升職；代理店長異動不改主檔職位、「新人 → 代理店長」寫法不寫入主檔；主檔手動改過職位且不在候選條件者 `sync_all` 不碰；D 為 NULL 不動；兼職列不被 sync 覆蓋；`apply_due_promotions` 在無佇列時仍執行 `sync_all`。
- `tests/integration/W22.old-trigger-equivalence.spec.ts`：第 3.3 節等價測試。
- `tests/integration/W21.transfer-start-date-db.spec.ts`：調店確認（`workspace_transfer_confirm`）後新列 start_date、birthday、newbie_level、last_promotion_date、user_id 等於舊列；舊版路徑（直接 INSERT store_transfer 異動，不經 confirm）同樣帶齊；已有新店列時只補空值不覆蓋；舊列到職日多筆時取非空最小；三連續調店；補回腳本在 DEV 造 N 筆缺到職日資料，驗守衛（人數不符中止）、補回後值、rollback 還原。
- `tests/integration/EH02.health-expected-db.spec.ts`：每類至少一組命中與一組不命中——H 的五種 source（promotion、revert、代理店長副店長、part_time、roster_history／none）、F（用 store_id 不用名稱、未來調店不計、雙店不誤報）、M 三種情況、Q 兩種原因、S 五個原因碼、非最新月份不可修；修正函式：H（promotion／revert）呼叫 sync 後主檔等於應有值並寫 fix_log、`expected_changed`、`master_changed`、`not_fixable`、`not_latest_month`、`sync_no_effect`；I、N、part_time 沿用舊驗證；ack 的指紋變動後恢復提醒；S 的 ack。

### 5.3 e2e（Playwright；多角色劇本，記憶中的規範）
- `tests/e2e/EH02.health-expected.e2e.spec.ts`：人資角色（持有 `employees.health_check`）與總部角色登入開健檢頁。劇本：(1) 看到判斷基準提示列；(2) H 類出現「依異動」的職位列，勾選後按「依異動更新主檔」，確認視窗顯示舊→新與來源小字，送出後該列消失；(3) 兼職職稱列按「依名單更新主檔」；(4) S 類只有「去處理」，無勾選框；(5) 沒有權限的角色看不到頁面；(6) 不再提醒與取消。
- `tests/e2e/W22.promotion-cutoff.e2e.spec.ts`：店長／總務（或總部）角色在升職頁登錄 12/1 升職 → 員工管理看主檔職位仍為舊職位 → 管理員初始化下月名單 → 主檔職位更新；代理店長登錄不改主檔職位。
- `tests/e2e/W21.transfer-start-date.e2e.spec.ts`：店長申請調店、總部／總務確認 → 員工管理（新店）該員工到職日有值；健檢頁不出現該員工的 Q 類。
- 角色代碼不可與角色矩陣撞名（先查 role-matrix 與 roles 表）。DEV 預覽有 SSO 保護，e2e 走本機。
- 正式區不做任何寫入測試，除非使用者另行授權。

---

## 6. 未決問題（最少化；每題附預設）

- **U1 兼職被觸發器改成新人／full_time**：是否在 167 一併修觸發器 onboarding 分支（預設：**是**，只防止之後再發生；既有 32 列由健檢一鍵修）。
- **U2 D 的定義**：預設照規格（M = 最大已有名單月份）。若不想被單店先初始化影響，改為「該月份全部營業中門市都有名單才算」（預設：**維持規格**，上線後觀察）。
- **U3 7 位主檔為代理店長且無異動史的人**：職位由使用者提供，或同意沿用名冊最近一個非代理職位（預設：先不動，健檢列出請人資處理）。
- **U4 167 補回是否同時補 birthday**（預設：只補到職日，birthday 與其他欄位另議）。

### 6.1 使用者決定（2026-12-18，覆蓋上面預設）
- **U1：是**，167 一併修觸發器 onboarding 分支（照 2.5）。
- **U2：改成「所有營業門市都建了才算」**。新函式 `workspace_last_initialized_month()` 回傳 M：`year_month <= 台北本月` 中最大的 m，且「m-1 月名單有列的每一家門市（store_code<>'0000'、stores.is_active）在 m 月也都有名單列」；第一個有名單的月份沒有上月可比，視為成立。`workspace_master_position_cutoff()` 回傳此 M 的月底。健檢 166 的預設月份 `default_month` 也改用這個函式（同一個 M，避免兩套）。初始化 API 的同步因此只有在全部門市都初始化後才會讓 D 前進；單店先初始化不會提前改主檔。整合測試要涵蓋「只有部分門市建了 m 月 → M 仍是 m-1」。
- **U3：用名單上的職位**。主檔職位為「代理店長」且 source=`roster_history` 時（名冊近 12 個月最新一個非代理職位，且該月名單 status='confirmed'），H 類 fixable=true，按鈕歸「依名單更新主檔」，寫 position、current_position 並寫 fix_log。其他 roster_history 情況仍不可修。168b 回補不處理這 7 人。
- **U4：空的欄位一起補**。167b 對候選列只補空值：start_date、birthday、newbie_level、user_id（user_id 只在沒有其他在職主檔列已用同一 user_id 時才補；precheck 列出衝突者）。來源同 2.3（同員編非在職舊列；多筆取非空值，start_date 取最小、其餘取 last_movement_date 最新的舊列非空值）。last_promotion_date 不補（由 168 同步負責）。verify 與 rollback 對四欄同樣處理。

### 6.2 使用者決定（2026-12-20，補丁 171）

- **E**：離職落在名單月份內（含）或之後者不列 E（異動 `resignation`，或主檔離職狀態且最後異動日在名單月份內／之後）；E 只留名單月份前就已離職或停用者。
- **S 加原因碼 `resign`**：該月有離職異動、名單 `monthly_status` 不是 `resigned`（取代原本被 E 誤抓的情形）。
- **F**：主檔門市等於已確認、生效日在 D 之後的調店目的門市時不列；F「去處理」改導到人員異動紀錄。
- 實作：m9-sql/171_employee_health_e_f.sql，新 md5 `b799bc0d5be327c600a5fa41bb8be419`（上表 E／F／S 列的規則以本節為準）。

其餘細節（補丁編號、檔名、套用順序、前端文字）已在本文件定案，實作者不需再問。
