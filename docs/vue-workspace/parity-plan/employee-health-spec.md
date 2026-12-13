# 員工主檔健檢頁：規格（2026-12-13 使用者問卷定案）

問卷：https://claude.ai/artifact/MEn616pzajAj5VQjo1qN2f（12 題，除第 10 題外都照建議）

## 目的

一頁列出員工主檔（`store_employees`）和每月名單（`monthly_staff_status`）、人員異動（`employee_movement_history`）對不上的地方，讓總部在月初初始化前先處理。

## 決定表

| # | 題目 | 定案 |
|---|---|---|
| 1 | 頁面位置 | 員工管理頁（`Employees.vue`）新增「主檔健檢」分頁 |
| 2 | 權限 | 新權限 `employees.health_check`（權限勾選頁指派），附 DEV 遷移與正式區授權 SQL |
| 3 | 檢查項目 | 下表 16 項全做 |
| 4 | 比對月份 | 預設「最近一個已建立名單的月份」（≤ 本月，台北時間），可切換月份 |
| 5 | 職位／正兼職／藥師不一致 | 以比對月份**已確認**名單為準，可勾選後批次更新主檔；名單未確認的只列出、不提供更新 |
| 6 | 其他問題 | 每筆附「去處理」連結：沒主檔 → 開新增員工並帶入名單資料；重複／狀態矛盾等 → 開員工編輯。頁面不直接改這類資料 |
| 7 | 不再提醒 | 可標記，必填原因，記錄標記人與時間；該筆比對內容（指紋）改變就自動恢復提醒；可取消標記 |
| 8 | 畫面 | 上方每項一張卡片顯示筆數，點卡片篩選；下方表格可依門市、項目篩選；可匯出 Excel；可切換「顯示已標記不再提醒」 |
| 9 | 其他提示 | 全門市初始化彈窗顯示「員工主檔健檢還有 N 項」並可開啟健檢頁；沒有權限就不顯示 |
| 10 | 範圍 | **只檢查門市人員（直營＋加盟）**；總部人員（`staff_type='hq'` 或掛 0000 門市）完全不檢查 |
| 11 | 正式區現有問題 | 頁面上線後在頁面處理；1/1 初始化前，另做「沒主檔、重複主檔」勾選清單給使用者決定 |
| 12 | 上線 | DEV 開發＋多角色劇本測試 → 正式區補丁（附 rollback、verify），套用前問使用者 |

## 檢查項目

「名單」指比對月份 M 的名單；「在職主檔」指 `is_active=true`。範圍內的人：主檔 `staff_type` 不是 `hq`，且門市不是 0000；只出現在名單、異動而沒有主檔的人，若出現的門市不是 0000，也算在範圍內。

| 代碼 | 名稱 | 判定 | 去處理 |
|---|---|---|---|
| A | 名單有員編但沒主檔 | 近 12 個月（M-11～M）名單出現、`store_employees` 完全沒有這個員編 | 新增員工（帶入最近一筆名單的姓名、門市、職位、正兼職、藥師、到職日） |
| B | 異動有員編但沒主檔 | 異動表有、主檔完全沒有 | 新增員工（帶入異動資料） |
| C | 同員編多筆在職主檔 | 同員編 `is_active` 主檔 > 1 筆 | 員工編輯（每筆都列） |
| D | 在職主檔但名單沒有 | 在職、狀態 active 的門市人員，M 月名單沒有任何一列；排除到職日 > M 月底的人，以及門市在 M 月沒有任何名單的情況（例如新店） | 員工編輯 |
| E | 名單有但主檔已離職或停用 | M 月名單有，主檔存在但沒有任何在職主檔 | 員工編輯 |
| F | 主檔門市和名單門市不同 | 在職主檔的門市，不在這個人 M 月名單的門市之中 | 員工編輯 |
| G | 姓名不同 | 在職主檔姓名 ≠ M 月名單姓名（含異體字，顯示哪一個字不同） | 員工編輯 |
| H | 職位不同 | 同店在職主檔 `coalesce(current_position, position)` ≠ 名單 `position` | 名單已確認時可批次更新，否則員工編輯 |
| I | 正兼職不同 | 同店 `employment_type` 不同 | 同 H |
| N | 藥師身分不同 | 同店 `is_pharmacist` 不同 | 同 H |
| J | 門市人員主檔沒有門市 | 在職、`staff_type` 不是 hq、`store_id` 為空 | 員工編輯 |
| K | 狀態矛盾 | (`is_active` 且 `employment_status='resigned'`) 或 (非 `is_active` 且 `employment_status='active'`) | 員工編輯 |
| M | 最後異動是離職，主檔仍在職 | 這個員編最新一筆異動（依 `movement_date`、`created_at`）是 resignation，卻仍有在職主檔 | 員工編輯 |
| Q | 在職沒有到職日 | 在職且 `start_date` 為空 | 員工編輯 |
| O | 員編格式異常 | 員編不符合 `^FK[A-Z]*[0-9]+$` | 員工編輯 |
| R | 停用門市上的在職主檔 | 在職主檔所在門市 `is_active=false` | 員工編輯 |

上線時正式區的筆數（2026-12-13，M=2026-11）：A2、B2、C7、D13、E5、F5、G0、H63、I24、N3、J5、K7、M1、Q43、O0、R0。

## 不再提醒

- 新表 `employee_health_acks`：`item`（代碼）、`employee_code`、`store_id`（可空）、`fingerprint`（該筆比對值組成的字串雜湊）、`reason`（必填）、`created_by`、`created_at`。唯一鍵是 (item, employee_code, store_id)。
- 列表時，若同 item、員編、門市已有標記且指紋相同，就算「已標記」，預設隱藏；指紋不同就照常列出，並顯示「內容已變更，恢復提醒」。
- 可以取消標記，取消就是刪除那筆標記。

## 批次更新（H、I、N）

- 只限 M 月該店名單 `status='confirmed'` 的列。
- 勾選後確認，用名單值更新同店在職主檔：H 更新 `position` 和 `current_position`；I 更新 `employment_type`；N 更新 `is_pharmacist`。
- 每筆寫入 `employee_health_fix_log`：item、員編、主檔 id、欄位、舊值、新值、名單列 id、執行人、時間。
- 更新前重新比對；如果值已經不同，就跳過該筆並回報，不覆蓋。

## 技術方向

- DB 函式（只授權 `service_role`）：
  - `workspace_employee_health(p_month text)`：回傳 JSON，含月份清單、每項筆數、每筆明細（含 fingerprint 與是否已標記）。
  - `workspace_employee_health_fix(p_actor uuid, p_month text, p_items jsonb)`：批次更新，回傳逐筆結果。
  - 標記、取消標記可以由 API 直接寫入表，或另寫函式。
- API：新增 `app/api/workspace/employee-health/route.ts`，GET 取得健檢結果（`?month=`、`?summary=1` 只回筆數）；POST 的 action 有 `ack`、`unack`、`fix`。權限依 `employees.health_check`，沒有權限一律回 403。
- 前端：`Employees.vue` 新增「主檔健檢」分頁，元件拆成 `vue-workspace/src/components/EmployeeHealth.vue`。分頁是否顯示，依 `employee-health?summary=1` 是否回 200 決定。全門市初始化彈窗（`Monthly.vue`）也呼叫 summary 顯示提示與連結。
- 上線時正式區補丁編號從 150 起，實際使用前要再確認沒有被占用。
