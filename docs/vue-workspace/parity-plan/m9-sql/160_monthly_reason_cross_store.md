# 補丁 160：非整月原因加「跨店支援」（2026-12-13）

規格：`../monthly-status-rules-spec.md` 第 7 節（C1～C6，使用者 2026-12-13 問卷，6 題全照建議）。**2026-12-13 已套用到正式區，verify 10 項全 true；王品涵兩列原有原因為調入店（0048）／調出店（0019），使用者確認改為跨店支援（舊值已備份）。**README.md 不在本批修改範圍。

## 這個補丁做什麼

1. **手動新增人員函式** `workspace_add_monthly_employee`：非整月原因白名單由 8 種改為 9 種，多了「跨店支援」。
   - 原因是跨店支援時：**不要求、也不存異動日期**（C2），說明不會自動補 `MM/DD` 開頭。
   - 其他 8 種原因行為完全不變（仍必填異動日期、日期要在該月）。
   - 函式以補丁 141 版（md5 `ae9c3d5bbe558018b83b995828789d2a`）為底，新版 md5 `410e7d860d136a14cb2d5636ca17dbee`。
2. **資料更正 C5**：王品涵 FK0855 2026-01 兩列（門市 0048、0019，狀態都已是跨店支援）補原因為「跨店支援」。
   - 只改 `partial_month_reason` 一個欄位；天數、說明、異動日期、狀態、確認狀態都不動。
   - 獎金區塊由 `trigger_update_calculated_block` 重算，但 `calculate_bonus_block` 不看原因，所以區塊不變（0048 = 3、0019 維持原值）。檔內套用後會自動比對備份，有任何差異就整批中止。

不需要改的地方：`workspace_roster_init_month`、`workspace_roster_recompute`（144 版）沒有寫死會清掉或拒絕「跨店支援」的原因清單。重算只動「有事件的列」和少數舊原因（離職、留職停薪、復職、調出店、調入店）的列；初始化沿用時只有雙店長會帶原因，所以跨店支援的列次月會被改回整月並清掉原因（與狀態一致）。`monthly_staff_status.partial_month_reason` 欄位沒有 CHECK 限制。

## 前置與套用順序

1. 前置：141～144 已套用（本檔會檢查 CHECK 含 `cross_store_support`、欄位 `partial_month_event_date` 存在、函式是 141 或 160 版）。
2. 先跑 `160_monthly_reason_cross_store.precheck.readonly.sql`（唯讀），第 1 段 ok 全為 true。
3. 套用 `160_monthly_reason_cross_store.sql`（一個交易：`BEGIN; SET LOCAL lock_timeout = '10s'; … COMMIT;`）。可重複執行：函式已是本版就不重複備份、資料段備份 2 筆且原因已更正就跳過。
4. 跑 `160_monthly_reason_cross_store.verify.sql`（唯讀），每列 `{item, ok}` 全為 true。
5. 網站程式碼（Vue 與舊版畫面、API 驗證）要和補丁一起上線；程式比資料庫先上線時，選「跨店支援」手動新增會被舊函式擋下（回「非整月原因或異動日期不正確」），所以建議**先套用補丁，再部署程式**。

## 守衛與備份

- 函式本文 md5（去掉 CR）必須是 141 版或 160 版，否則整批中止。
- 資料以「員編＋月份＋門市代碼＋狀態 cross_store_support」找列，必須剛好 2 列、分屬 0048 與 0019；門市 0048 區塊現況必須是 3。
- **2026-12-13 唯讀確認的正式區現況與原規格不同**：兩列的原因不是空白，而是 0048＝「調入店」、0019＝「調出店」（0019 說明是「菁談店支援」，兩列都是已確認、區塊 3、天數 25／6、異動日期空）。因此守衛放行「空白，或該門市既有的舊原因（0048 調入店、0019 調出店）」，其他值一律中止。補丁會把這兩個舊原因改成「跨店支援」（備份與調整紀錄都會留舊值）。
- 備份：函式原文在 `public._m9_backup_160_fn`（只在目前是 141 版時備份）；兩列整列在 `monthly_status_fix_backups`（patch='160'）。調整紀錄標籤：「補丁160：跨店支援補原因（2026-12-13 規格 C5）」，每列一筆。

## 還原

`160_monthly_reason_cross_store.rollback.sql`：兩列原因依備份還原、刪除調整紀錄與資料備份、函式換回 141 版（換回後檢查 md5）。**還原順序：160 → 144 → 143 → 142 → 141**（141 還原檔要求函式是 98 或 141 版）。套用後若有人再改過這兩列的原因，還原會一併蓋掉。

## 風險

- 兩列都在「已確認」的 2026-01：只改原因欄、不經依異動重算，與 142 的做法相同；獎金區塊與金額不變。
- 手動新增函式是 `SECURITY DEFINER`，`CREATE OR REPLACE` 保留原本的執行權限（只有 service_role），verify 會檢查。
- 套用鎖定：`lock_timeout = 10s`，拿不到鎖就中止，不會卡住線上。
- DEV 已驗證：從 141 狀態套用、重複套用（冪等）、verify 10 項、rollback 都通過（測試資料全程在交易內並回滾）；DEV 遷移 `supabase/workspace-dev/20261213200000_monthly_reason_cross_store.sql` 已套用（`node scripts/apply-workspace-monthly-reason-cross-store-dev.cjs`，加 `--rollback` 還原）。
