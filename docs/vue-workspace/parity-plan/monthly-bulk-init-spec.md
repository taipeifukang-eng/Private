# 全門市一鍵初始化：最終規格

- 問卷：https://claude.ai/artifact/VfWP1Uk7EGweqyvESVJ2Tp（2026-12-11 送出）
- 調查報告：三份唯讀調查整合（初始化與名單計算邏輯、權限與畫面、排程與資料庫）

## 0. 背景與根因

- 現在每月人員初始化由各店店長在 `Monthly.vue` 自行按下，流程是 `app/api/workspace/monthly/route.ts` 的 `initialize`，呼叫 `app/store/actions.ts` 的 `initializeMonthlyStatus`，再呼叫 `workspace_roster_apply_store_month`。
- 根因 1：上月沒名單時，系統改從員工主檔建名單。結果新人等級、代理店長、雙職、督導欄位都遺失，主檔沒掛門市的人也漏掉。
- 根因 2：本月已有名單時，只同步調店，不補人。
- 根因 3：名單骨架由 TS 程式產生，異動規則由 SQL 處理，兩套邏輯並存。
- 根因 4：沒有防呆。不擋提早建立；沒有唯一鍵，重複按會多出重複列；沒有執行紀錄。

## 1. 決定表

| # | 題目 | 決定 | 補充 |
|---|---|---|---|
| 1 | 觸發方式 | 先做總部手動（預覽→執行）；第二階段再加每月自動排程（共用同一支函式） | |
| 2 | 時間限制 | **M 月名單只能在 M+1 月 1 號（台北時間）之後建立**；太早按就擋住 | 例：11 月名單要 12/1 之後才能按 |
| 3 | 店長初始化 | 停用店長的「初始化本月人員」；店長保留「依異動重算」、編輯、送審 | |
| 4 | 已被提早初始化的門市 | 只補漏掉的人（以員編比對，不動既有列）；已送審或已確認的店跳過，只出差異報表 | |
| 5 | 上月未確認 | 上月有名單就可以建，報表標註「依未確認的上月資料」；上月完全沒名單就不建 | |
| 6 | 新開門市 | 不從主檔建；本月有入職、調入異動的人，由異動建列；其他人列入「需人工」；搬遷門市可用原店上月名單並標示 | 使用者：新開門市應該都有人員異動單的調店異動 |
| 7 | 結果呈現 | 先預覽再執行；逐店列出新建人數、補人數、跳過原因、需人工；保存歷史紀錄 | |
| 8 | 權限 | 新增權限碼 `monthly.status.init_all`（全門市初始化），在權限勾選頁指派；補正式區授權 SQL | |
| 9 | 覆蓋重建 | 不做覆蓋；**依異動重算必須保留並補強**：總部頁加「全門市依異動重算」（只動草稿），單店的依異動重算照舊 | 使用者：可能按完才發現該月漏登異動 |
| 10 | 等級與標記 | 沿用上月值；有升遷、代理結束等異動時以異動為準；不做新人自動升階 | |
| 11 | 提醒清單 | 要列：待處理調店、雙店長或卡班、同店同時有店長與代理店長、藥師職位不一致、手動加入的人、留停中的人 | |
| 12 | 範圍 | 排除 0000 總部與停用門市；加盟店照常處理；停用店本月若還有離職或調出，只列在報告 | |
| 13 | 上線方式 | **直接上正式區**：在 DEV 完成並跑測試後，直接整理成正式區補丁套用（不另外安排 DEV 試用期）；正式區寫入仍逐次經使用者同意 | |
| 14 | 首次使用 | 2027/1/1 用新功能建立 12 月名單；已提早建 12 月名單的店，依第 4 題只補漏掉的人 | |

## 2. 資料層

### 2.1 唯一鍵
- 先查 `monthly_staff_status` 的重複列（同 `store_id`、`year_month`、`employee_code`），有重複要先回報處理。
- 之後加唯一索引：`(store_id, year_month, employee_code) WHERE employee_code IS NOT NULL`。

### 2.2 新資料表 `monthly_init_runs`
- 欄位：id、actor、year_month、mode（`init` 或 `recompute`）、trigger（`manual` 或 `cron`）、dry_run、started_at、finished_at、result jsonb（逐店結果）、summary jsonb。

### 2.3 新函式 `workspace_roster_init_month(p_actor uuid, p_month text, p_store uuid default null, p_dry_run boolean default true)`
- 以 `SECURITY DEFINER` 執行。函式內部檢查權限，或只授權給 service role，由 API 檢查權限後呼叫。
- **時間檢查**：`now() at time zone 'Asia/Taipei'` 必須大於等於 M+1 月 1 號，否則報錯。
- **前置**：先跑 `workspace_apply_due_promotions`，確保已生效的升遷都已入歷史。
- **門市範圍**：`is_active` 的門市，且 `store_code <> '0000'`；`p_store` 有值時只處理該店。
- **逐店分類**
  - `create`：本月無列，上月有列。
  - `fill`：本月已有列且全部是草稿，只補漏掉的人。
  - `skip_locked`：本月含已送審或已確認的列，只列差異。
  - `manual`：上月無列，而且找不到搬遷來源。這時只由異動建列，其餘列入需人工。
- **複製規則**
  - 複製來源是上月名單，排除以下的人：上月為離職；月初前最後一筆異動是離職或留停；已調出本店。
  - 沿用 position、newbie_level、employment_type、is_pharmacist、is_acting_manager、has_manager_bonus、is_dual_position、督導欄位、extra_tasks、is_manually_added。
  - monthly_status 一律重設為 `full_month`；work_days 與 partial 欄位改成本月值；兼職與督導卡班時數歸 0。
  - **留停規則（使用者 2026-12-11 定案）**：留停開始的那個月，當月有上班日才列在名單上（留停日前一天的日數為上班天數，例 12/5 留停列 4 天）；留停日是 1 號（例 12/1）當月不列；之後只要還沒復職，就不列在名單上，也就是不複製上月狀態為留停的人。復職時由復職異動建列。
- **異動套用**：建完後呼叫 `workspace_roster_apply_store_month(p_log=true, label='全門市初始化')`，套用本月的入職、離職、調店、升遷、留停、復職。
- **防重複**：`INSERT ... ON CONFLICT DO NOTHING`。
- **容錯**：逐店使用 `BEGIN ... EXCEPTION`，單店失敗不影響其他店，錯誤寫進結果。
- **預覽模式**：`p_dry_run=true` 時，結構與正式執行完全相同，但最後不留下任何資料（在 savepoint 中執行後回滾，或只計算不寫入）。
- **紀錄**：正式執行寫入 `monthly_init_runs`；每新建或補一列，寫一筆 `monthly_staff_adjustment_log`（`field='roster_row'`）；同步 `monthly_store_summary.total_employees`，但不把既有狀態蓋回 pending。
- **提醒清單**：依第 11 題，逐店產出。

### 2.4 全門市依異動重算 `workspace_roster_recompute_month_all(p_actor, p_month, p_dry_run)`
- 對範圍內每一店呼叫 `workspace_roster_apply_store_month(p_log=true, p_apply_locked=false, label='全門市依異動重算')`，只處理草稿月份，逐店回報結果。
- 結果寫入 `monthly_init_runs`，mode 記為 `recompute`。

## 3. API

在 `app/api/workspace/monthly/route.ts` 新增或修改以下 action：
- `init_all_preview`、`init_all_run`、`recompute_all_preview`、`recompute_all_run`：需要 `monthly.status.init_all`。用 service role 呼叫上述函式，並帶入 actor。
- `init_runs`：列出歷史紀錄，需要 `monthly.status.init_all`。
- 原本的單店 `initialize`：改為回 403，訊息為「每月名單改由總部統一初始化」。管理員仍可呼叫，但同樣走新函式（`p_store`），也受時間檢查限制。
- `app/store/actions.ts` 的主檔備援路徑改成報錯，不再從主檔建名單。

## 4. 畫面

- `Monthly.vue`
  - 有 `monthly.status.init_all` 的人，看得到「全門市初始化」區塊：選月份、預覽、執行，以及「全門市依異動重算」。
  - 預覽與執行結果都逐店列表：分類、建立人數、補人數、跳過原因、提醒清單。
  - 下方顯示歷史紀錄。
- 店長原本的「初始化本月人員」按鈕移除，改成說明文字：名單由總部於次月 1 號統一建立。
- 「依異動重算」保留。

## 5. 權限

- `lib/workspace/modules.ts` 新增 `monthly.status.init_all`，並加入權限勾選頁與角色說明。
- 正式區授權 SQL 參考 `m9-sql/95_role_permission_grants.sql`。預設不授予任何角色，由使用者在權限頁勾選。
- 測試時要用正式區的 `has_permission` 語意（它不檢查 `roles.is_active`）。

## 6. 測試

- **資料庫層**
  - 上月有名單、本月無異動：等級與標記都保留。
  - 上月離職、月前離職、留停：依規則處理。
  - 各類異動各一例：入職、離職、留停、復職、調入、調出、升遷、代理結束。
  - 冪等：重複執行不產生重複列。
  - 鎖定月不動。
  - 預覽模式不寫入任何資料。
  - 時間檢查：未到次月 1 號會被擋。
  - 新開門市由異動建列。
  - 已提早建立的店只補漏掉的人。
- **多角色劇本**
  1. 總部預覽、執行並查看紀錄。
  2. 店長的初始化被擋，但仍可依異動重算、編輯、送審。
  3. 總部補漏掉的人。
  4. 無權限者看不到區塊，API 回 403。
  5. 新開門市與搬遷門市的處理。
  6. 跨月調店。
  7. 走到店長送審、總部確認。

## 7. 第二階段（本次不做）

- pg_cron 每月 1 號自動呼叫 `workspace_roster_init_month(trigger=cron)`。
