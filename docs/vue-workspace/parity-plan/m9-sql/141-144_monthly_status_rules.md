# 補丁 141～144：月結狀態規則與雙店長異動（2026-12-11 使用者規格）

規格：`../monthly-status-rules-spec.md`；技術設計：`../monthly-status-rules-design.md`。**2026-12-11 使用者同意，141→144 已依序套用到正式區，各自 verify 全過。**本檔只記補丁清單與套用順序（README.md 不在本批修改範圍）。

| 補丁 | 內容 | 檔案 | 狀態 |
|---|---|---|---|
| 141 | monthly_status CHECK 加 `cross_store_support`；新增欄位 `monthly_staff_status.partial_month_event_date`（date、可 NULL）；`workspace_add_monthly_employee` 接受非整月原因、說明、異動日期 | `141_monthly_status_cross_store.sql` / `.rollback.sql` / `.verify.sql` | **正式區 2026-12-11 已套用並驗證**（試跑 32 項全過） |
| 142 | 王品涵 FK0855 2026-01 兩列（門市 0048 full_month 區塊 1、門市 0019 support_rotation）改為 `cross_store_support`，0048 區塊 1 變 3（使用者同意） | `142_wang_pinhan_cross_store_fix.sql` / `.rollback.sql` / `.verify.sql` | **正式區 2026-12-11 已套用並驗證**（試跑 32 項全過） |
| 143 | 雙店長資料表與函式（dualdb 單位） | `143_dual_store_movement.*` | **正式區 2026-12-11 已套用並驗證**（試跑 32 項全過） |
| 144 | 名單函式：原因狀態規則與雙店長整合（rosterdb 單位） | `144_roster_status_rules_dual.*` | **正式區 2026-12-11 已套用並驗證**（試跑 32 項全過） |

## 套用順序與守衛

1. 141 必須先於 142、144。142 開頭會檢查 CHECK 已含 `cross_store_support`，否則中止。
2. 141 守衛：
   - 目前 monthly_status CHECK 的值集合必須剛好是 10 值（原版）或 11 值（已套用過）。
   - `workspace_add_monthly_employee` 本文（忽略 CR）md5 必須是補丁 98 版 `7372c5785d3da55b03d0491a13b45a45` 或本版 `ae9c3d5bbe558018b83b995828789d2a`。
   - 不符就整批中止、不改任何東西。可重複執行。
3. 142 守衛：以「員編＋月份＋門市代碼＋目前狀態（＋0048 的區塊 1）」找列，筆數必須剛好 2；已套用過（備份 2 筆且都已是跨店支援）就不動。
   改動前整列備份到 `monthly_status_fix_backups`（patch='142'；若 138 尚未建立此表，142 會自行建立）；每列寫一筆 `monthly_staff_adjustment_log`（標籤「補丁142：王品涵跨店支援更正（2026-12-11 規格 X1）」）。
   直接以列 id 更新，不經依異動重算；區塊由 `trigger_update_calculated_block` 重算（`calculate_bonus_block` 對正職非整月回 3，不需改函式），套用後檢查 0048 區塊 1→3、0019 不變。
4. 還原順序：先 142 rollback，再 141 rollback（141 rollback 偵測到仍有 `cross_store_support` 列會中止）。

## 手動新增人員（workspace_add_monthly_employee）新增的輸入欄位

`p_employee` jsonb 增加：

- `partial_month_reason`：只接受 8 種規則表內原因：入職、復職、調入店、調出店、離職、留職停薪、店長-雙、代理店長-雙；其他值回 `invalid reason`。空白視為沒有原因。
- `partial_month_event_date`：`YYYY-MM-DD`。選了原因就必填（缺少回 `event date required`），必須落在 `p_month` 當月（否則 `event date out of month`、格式錯誤回 `invalid event date`）。沒選原因時此欄會被忽略並存成 NULL。
- `notes`（說明）、`partial_month_notes`：有原因時，系統自動在開頭補 `MM/DD `（已經以同一個 MM/DD 開頭就不重複；沒有說明時 notes 只存 `MM/DD`）。`partial_month_notes` 只在有原因時才寫入。
- 函式不檢查「狀態與原因是否對應」，也不判斷天數是否滿月；這兩項由伺服端 API（server 單位）依 `lib/monthly-staff/reason-status.ts` 驗證。

## DEV 套用方式

`node scripts/apply-workspace-monthly-status-cross-store-dev.cjs`（加 `--rollback` 還原）；對應遷移檔 `supabase/workspace-dev/20261212100000_monthly_status_cross_store.sql`。

## 還原順序（審查補充）

還原一律照 **144、143、142、141** 的順序。141 與 143 的還原檔開頭都會檢查：只要 `workspace_roster_recompute` 還是 144 新版（md5 `fa42a903ba96ee1ac6075314a9a4bb63`）或 `workspace_roster_init_month` 還是 144 新版（md5 `24696fce644e3fac6b30f421343aab78`），就直接中止並要求先還原 144，避免欄位或函式被刪掉後依異動重算、全門市初始化到執行時才出錯。

## 補丁 144 函式本文更新（審查補充）

取消雙店長後的留任店（`ended_keep`）原本沒有結束日，員工之後從留任店調出時，調出後月份的殘留草稿列走不到「移出名單」。現在留任店只在「本店還沒有已結束的上班區段」時才維持在名單內，調出後月份會走原本的移出流程。因此 `workspace_roster_recompute` 新版 md5 由 `de807cd59be077a199471858ed503c80` 改為 `fa42a903ba96ee1ac6075314a9a4bb63`（144 從未套用到正式區，守衛只接受補丁 135 版與新版）。DEV 已套用新版。

## 已知限制：X5 守衛只在 API 層（審查補充）

雙店長期間不可登記調店、離職、留職停薪（X5）目前由應用層擋：Vue 版 `movement-validation`、`movement-submit`、`transfers/confirm`，舊版 `store-transfer-requests/[id]/confirm` 與 `employee-movements/batch`，都會呼叫 `workspace_dual_active_on`。SQL 的 `workspace_movement_save`、`workspace_transfer_confirm` 本次沒有替換、沒有守衛；直接以 service role 呼叫這兩支 RPC，或日後新增不走上述 API 的入口，可以繞過。若要補齊，需在下一個補丁整支替換這兩支函式（以 m9-sql 裡最後一次定義它們的補丁內容為準）並加上 `workspace_dual_active_on` 檢查，143 還原檔與守衛要同步處理。調店申請「建立」與預覽也不擋，要等到確認才被拒絕。
