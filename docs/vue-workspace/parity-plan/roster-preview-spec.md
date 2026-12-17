# 員工管理「名單預覽」分頁：規格（2026-12-17 使用者問卷定案）

問卷：https://claude.ai/artifact/Ssh3468SaS1DEhYsnjuCkT（slug d18853e3-a18e-4e19-8c1e-47fb28c25444，答案 db answers/latest，2026/12/17 20:50 送出）。17 題除第 6 題不勾「代理店長、雙職／雙店長標記」外，全部照建議。

## 目的

在員工管理頁新增「名單預覽」分頁，讓總部在每月 1 號初始化之前，先看到還沒初始化月份的人員名單（門市＋總部各部門），套用目前已登錄的人員異動推算，並標出與上月的差異、差異是哪筆異動造成。

## 決定表

| # | 題目 | 定案 | 實作 |
|---|---|---|---|
| 1 | 推算方式 | 包裝現有初始化 | 新 SQL 函式 `workspace_roster_preview_month` 在子交易裡以 `p_dry_run=false` 呼叫正式的 `workspace_roster_init_month`，抄出結果後丟 `RP001` 例外整筆復原。初始化函式一字不改 |
| 2 | 可預覽月份 | 最早未初始化月份＋下一個月 | 「基準月 L」＝各在職門市（不含 0000）最新名單月份的眾數（同票取較晚）；可預覽 L+1、L+2。L+2 時 `p_chain=true`：先模擬全門市 L+1 再推 L+2 |
| 3 | 時間限制 | 預覽不受次月 1 號限制 | 呼叫初始化時 `p_now` 傳該月次月 1 號 00:00（台北） |
| 4 | 總部 | 簡易版 | TS 純函式：以主檔總部人員為底套用新進、離職、調入／調出 0000、留停、復職；部門取主檔目前值，畫面註明不追溯；不算天數與獎金欄位 |
| 5 | 範圍選擇 | 總表＋展開 | 上方切換「門市／總部」；門市可選「全部門市」或單店；全部門市先出總表（每店預覽人數、新增、移除、狀態變更、職位變更、提醒數），點門市展開名單；總部可選部門 |
| 6 | 欄位 | 員編姓名、職位正兼職藥師、本月狀態天數原因、新人階段、差異、造成的異動 | **不顯示**代理店長、雙職／雙店長標記，也不顯示時數、督導、到職日、額外任務 |
| 7 | 差異 | 新增、移除、狀態變更、職位變更、附來源、沒變化也列 | 沒對應異動的差異寫「沿用規則」；預設列出全部，可切「只看有變化」 |
| 8 | 初始化提醒 | 顯示 | 照 `init.stores[].reminders`、`missing`、`manual`、`based_on_unconfirmed_prev` 顯示在該門市名單上方 |
| 9 | 待審核調店 | 不算進名單，只列提醒 | 與初始化一致（初始化本來就只列在 `pending_transfers`） |
| 10 | 權限 | 新權限碼 `employees.roster_preview` | 管理員自動可看；其他角色由使用者自己在權限勾選頁勾。補丁不授權任何角色 |
| 11 | 店長 | 不開放 | API 只認管理員或 `employees.roster_preview` |
| 12 | 匯出 | 彙總＋明細兩張表 | 檔名 `人員名單預覽_{月份}_{門市|總部}_{產生時間}.xlsx` |
| 13 | 直接初始化 | 不能 | 只放「前往每月人員狀態」連結；到了次月 1 號（台北）註明「可以去全門市初始化了」 |
| 14 | 每月人員狀態「預覽初始化」 | 保留，加「看名單明細」 | 結果旁加連結開員工管理名單預覽分頁並帶月份 |
| 15 | 與健檢連結 | 單向 | 預覽名單上某人在健檢有未處理項目就標小記號，點了切到健檢分頁並篩出這個人；健檢頁不改。沒健檢權限就不標 |
| 16 | 何時算 | 按「產生預覽」才算 | 顯示產生時間，不自動、不存結果；遇到有人在初始化回「忙碌中，請稍後再試」 |
| 17 | 補丁 | 權限碼與函式分開 | 161 已被開幕活動多天占用，改用 **162 權限碼、163 預覽函式**；DEV 遷移 `20261217100000_roster_preview_permission`、`20261217110000_roster_preview`。正式區未套用 |

## 資料庫函式契約（補丁 163）

`public.workspace_roster_preview_month(p_actor uuid, p_month text, p_store uuid DEFAULT NULL, p_chain boolean DEFAULT false) RETURNS jsonb`，SECURITY DEFINER，只授權 service_role（權限在 API 檢查）。

回傳：
- `month`、`prev_month`、`chained`、`generated_at`
- `init`：`workspace_roster_init_month` 對 `p_month` 的原樣回傳（`stores[]` 含 class、source、source_store_id、based_on_unconfirmed_prev、reminders、missing、manual、error）
- `chain_summary`：p_chain 時 L+1 那次的 `summary`，否則 null
- `rows`：模擬後 `p_month` 的名單（有 p_store 只取該店）
- `prev_rows`：同一交易內 `p_month` 上個月的名單（含模擬出來的 L+1），範圍＝選取門市與其 `source_store_id`
- `movements`：上個月 1 號到本月月底、員編出現在 rows 或 prev_rows 的異動
- `stores`：在職、非 0000 門市 id／代碼／名稱／source_store_id
- 錯誤碼沿用初始化（WORKSPACE_BUSY、WORKSPACE_INVALID、WORKSPACE_NOT_FOUND）
- 跑完不留任何資料（名單、月摘要、調整紀錄、待重新確認、執行紀錄、升遷生效都復原）

注意：重算期間 `workspace_roster_recompute` 會對 `monthly_staff_status`、`employee_movement_history` 上 SHARE ROW EXCLUSIVE 鎖，預覽執行的幾十秒內異動存檔會稍等，與現有「預覽初始化」相同。

## 總部簡易規則（TS，`lib/workspace/roster-preview.ts`）

候選人：主檔 `staff_type='hq'` 或掛 0000 門市；加上異動中調入／新進／復職到 0000 的人。依異動時間軸（onboarding、resignation、leave_without_pay、return_to_work、store_transfer；同日依 created_at、id）：
- 月初是否在總部：最後一筆早於 1 號的事件決定（新進／復職／調入 0000 → 在；離職、留停、調到其他店 → 不在）；1 號留停視為月初不在。沒有事件時：主檔是總部且到職日早於 1 號（或空白）就算在。
- 當月事件：新進到 0000 → 到職；調入 0000 → 調入；復職到 0000 → 留停復職；離職 → 離職（列）；調出 0000 → 調出（列）；2 號以後留停 → 留停（列）。沒有事件 → 整月在職。
- 欄位：員編、姓名、部門（主檔目前值）、職位（主檔目前值）、狀態、事件日期、差異、造成的異動。上月也用同一規則算，再比較差異。
