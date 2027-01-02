# 初始化前不寫入每月名單：最終規格（2027-01-01）

問卷：https://claude.ai/artifact/AEVYDWMrhpyENzQJwJE8s2 （使用者 2027-01-01 11:26 送出）。

## 起因
12 月尚未由總部初始化，就有 6 家店 17 筆名單：12/21 匯入門市統計建立了 `monthly_store_summary`，而 `workspace_roster_recompute` 把「有名單列或有月摘要」當成已初始化，之後登錄的異動直接建列；店長也能手動新增、送審，送審後初始化會跳過該店。

## 決定
1. 已初始化＝總部「執行初始化」（或管理員單店初始化）成功處理過那家店那個月。2026-11（含）以前一律視為已初始化，沿用原本行為。
2. 初始化前手動新增人員：全部擋下，包含系統管理員。
3. 初始化前送審：擋下，顯示「本月名單尚未初始化，請等總部於次月 1 號建立」。
4. 初始化前匯入門市統計、填寫門市月摘要：擋下，初始化後才能匯入（與建議不同，使用者指定）。
5. 異動登錄照常成功並更新主檔，但不寫未初始化月份的名單；存檔後提示「YYYY-MM 名單尚未初始化，這筆異動會在初始化時自動帶入」。
6. 2026-12 已有的 17 筆全部刪掉（與建議不同，使用者指定），0019、0064 退回未送審，之後由初始化重建。統計數字與支援時數保留。

## 不變
- 名單預覽（員工管理）、獎金津貼視窗未初始化時帶上月名冊、交通費暫存照常。
- 已初始化月份：異動回寫、手動新增、編輯、送審照舊。初始化後才開的店，由總部再執行一次初始化補上。

## 技術方向
- 新表 `monthly_store_initializations(store_id, year_month, initialized_at, actor)`，主鍵 (store_id, year_month)，RLS 開、只給 service_role；函式 `workspace_month_initialized(store, month)`：month <= '2026-11' 為 true，其餘查表。
- `workspace_roster_init_month` 在每家店的子交易一開始寫標記（預覽與失敗會跟著子交易復原）；`workspace_roster_recompute` 的 init／cand 只留已初始化的 (門市, 月份)。
- `monthly_staff_status`、`monthly_store_summary` 加 BEFORE INSERT 防護觸發器作最後防線，未初始化時 RAISE `WORKSPACE_NOT_INITIALIZED`；送審由 API 與函式層擋。名單預覽函式（批次種子、整月連推）在會復原的子交易裡先寫標記。
- 補丁 187＝刪 17 筆；補丁 188＝防護。兩者都要使用者同意才套正式區。
