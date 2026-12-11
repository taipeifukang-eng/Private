# 月結「本月狀態」規則與雙店長異動規格（2026-12-11 使用者定案）

來源：兩份勾選清單（第一份 https://claude.ai/artifact/BBQdThDKb7tGorjNBf8KSR 、第二份 https://claude.ai/artifact/FokCP1Xvmn9Gducs8LBLQH ）與對話確認。資料修正已完成：補丁 138（兼職到職沿用 36 筆）、139（正職到職依原因 20 筆）、140（一致性 30 筆），正式區皆已套用。

## 1. 原因與狀態對應（規則 R2、R3）

| 非整月原因 | 對應狀態 | 中文 |
|---|---|---|
| 入職 | new_hire | 到職 |
| 復職 | leave_return | 留停復職（R1：不再用 full_month＋復職） |
| 調入店 | transferred_in | 調入 |
| 調出店 | transferred_out | 調出 |
| 離職 | resigned | 離職 |
| 留職停薪 | leave_of_absence | 留停 |
| 店長-雙、代理店長-雙 | dual_store_manager | 擔任雙店長 |

- **天數不滿月**（正職 work_days < total_days_in_month；兼職以事件日不是 1 號／月底判斷，無法判斷時以使用者選的為準）：有原因時，狀態必須等於對應狀態。
  - 畫面：選原因時自動帶出對應狀態；狀態和原因不符時顯示提示。
  - 存檔與送審：不符就擋下，訊息說明「原因 X 應搭配狀態 Y」。
- **天數滿月**：允許 `full_month`＋原因（原因當註記，例如 1 號調入、月底最後一天離職），也允許對應狀態。
- 狀態不是整月在職、原因空白：允許（例如依異動自動產生的到職，原因空白、備註寫「MM/DD到職」）。
- 「跨月更正保留」等系統內部原因不在對應表內，維持現行處理，不受此檢查擋下。

## 2. 初始化沿用（R5、138 修正延伸）

- 沿用上月時：`dual_store_manager` 連同原因（店長-雙／代理店長-雙）與 `is_dual_position` 一起沿用，直到取消雙店長。
- 其他狀態：一次性狀態（到職、調入、復職、升職）與區塊 3 的非整月一律改回 `full_month`；**沿用成 `full_month` 的列一律清掉原因、天數、備註**（第二份清單發現兼職「入職」原因殘留）。
- 留停（leave_of_absence）依補丁 135 規則（留停未復職不列名單）。

## 3. 新狀態「跨店支援」cross_store_support

- 正職同一個月分在兩家店上班、但不是雙店長時，主店與支援店兩列都用此狀態，獎金區塊 3（calculate_bonus_block 對正職非 full_month 已回 3，不需改函式；兼職仍是 5／6）。
- 需要：資料表 CHECK 加值、types／選項／各處中文標籤「跨店支援」、人數計算（position-headcount、actual-staff-points）比照 support_rotation 的處理。
- 資料：王品涵 FK0855 2026-01 的 0048（目前 full_month、區塊 1）與 0019（support_rotation）兩列改為 cross_store_support；0048 區塊 1→3，使用者已同意改變已確認月份的獎金區塊。

## 4. 其他

- R4：舊版個人編輯頁（app/monthly-status/edit/[id]/page.tsx）拿掉「天數不滿月自動改成到職」，改成提示「請確認本月狀態」。
- R6：新版手動新增人員加「非整月原因」欄，套用第 1 節規則（Vue MonthlyTools＋tools route＋SQL workspace_add_monthly_employee）。

## 5. 雙店長人員異動（新功能，只做 Vue 新版，D9）

- D1：新增兩種異動「擔任雙店長」（dual_store_assign）、「取消雙店長」（dual_store_end）。
- D2：擔任：生效日＋2 間以上門市，每間選「店長」或「代理店長」（決定原因 店長-雙／代理店長-雙）＋備註。
- D3：生效那個月起，列出的每間門市名單：狀態 dual_store_manager、原因依角色、勾 is_dual_position；名單沒有此人就自動加入。之後每月初始化沿用，直到取消。生效當月天數由店長填。
- D4：取消：生效日＋留任門市 1 間（店長或代理店長）。生效當月仍算雙店長；次月起只留在留任門市（full_month、取消雙職務、清原因），其他門市次月起不列名單。
- D5：A＋B 改成 A＋C：記成「取消（留 A）」＋「擔任（A＋C）」兩筆，可同日生效；同一人不可同時有兩段未結束的雙店長（系統擋下）。
- D6：選「代理店長」時連動 is_acting_manager：擔任時勾、取消時一併取消。
- D7：權限同其他人員異動，不另設新權限。
- D8：不補建歷史雙店長異動，從上線起記錄。
- 異動要出現在點人員姓名看到的「人員異動歷史」。
