# 總務整併第二批：分工開發計畫

狀態：**定稿（2026-12-06）**，使用者決定見第 7 節（優先於第 4 節的建議）。本計畫依據 5 組唯讀盤點（卡號與設備分類、型號範本與相容性、設施、入庫建卡與出庫轉卡、資料清理與示範資料）整合而成。盤點時沒有改檔、沒有寫 DEV、沒有連正式區；正式區筆數（設備、設施、料件皆 0 筆）引用 `ga-consolidation-spec.md`，套用前必須由補丁的前置查核重新確認。

相關規格：`ga-consolidation-spec.md`、`ga-item-master-spec.md`。

---

## 1. 目標與範圍

### 1.1 第二批要做的事（對照規格第二批）

| # | 項目 | 一句話 |
|---|---|---|
| 1 | 卡號改品類編號 | 設備卡號從「設備分類 2 英文 2 數字＋日期＋流水」改成「品類 4 碼大寫英文＋日期 8 碼＋流水 3 碼」，長度仍 15 碼 |
| 2 | 刪設備分類 | 移除 `ga_equipment_categories`、`ga_equipment.category_id`、分類頁、分類權限碼 |
| 3 | 必填旗標搬到品類 | `requires_brand / model / serial_number / warranty` 加在 `ga_item_categories` |
| 4 | 型號範本併入品號 | 品牌、型號、保固月數、貼標位置說明與範例圖改放品號（`ga_parts`）；範本表退場 |
| 5 | 料件分類與相容性收掉 | 舊 `ga_part_categories` 退場；相容性只留「主設備品號 -> 適用耗材品號」 |
| 6 | 設施併入 07 | 新增管理分類 07 設施與 4 個品類（SIGN、AIRC、CNTR、RENO），設施一律是設備卡 |
| 7 | 入庫即建卡＋需求單出庫轉卡 | 要建卡的品項驗收就建卡掛倉庫（狀態 `IN_STOCK`），需求單出庫改選卡轉到門市；不需建卡品項維持數量庫存 |
| 8 | DEV 清空重建示範資料 | 清掉沒有品號的設備、料件、設施與其連帶資料，用新規則重建 |
| 9 | 手冊更新 | 三份手冊全部重拍，新增商品主檔、設施建卡、入庫建卡、出庫轉卡章節 |
| 10 | 第一批留下：全域選單「庫存管理」 | 改指新版 `ga-inventory` |
| 11 | 第一批留下：「轉移單」用語 | 頁面內文統一成「設備轉移單」 |

### 1.2 不在這一批

- 「新設備必有品號」關卡（批次 3）；本批觸發器對 `part_id` 為空的卡只略過檢查、不取號。
- 維修結案寫入設備卡事件（批次 3）。
- 工單領料對卡品號的處理（批次 3，本批只擋並提示）。
- 舊設施三張表（`ga_facilities`、`ga_facility_categories`、`ga_facility_templates`）的 DROP（批次 3，本批只清資料、停寫入）。
- DB 函式內「轉移單」訊息字串改名（建議下一次遷移順帶，見決定 D20）。

### 1.3 成功標準

1. 新建任何設備卡（採購入庫、期初建檔、手動新增）卡號都是「品類碼＋YYYYMMDD＋3 碼流水」。
2. DEV 與正式區補丁後 `ga_equipment.category_id`、`template_id` 欄位不存在；設備分類與型號範本頁、API、權限碼全數移除。
3. 01、02、06、07 管理分類的品項每件一卡；03、04、05 依單價（品項含稅單價對照列帳／列管門檻）判斷，價差大的同品號可以「數量」與「卡」並存。
4. 需求單可以「選卡出庫」，卡轉到門市且卡號、財產編號不變；門市退回走設備轉移單回倉，不回數量庫存。
5. 新增的 GAC2 多角色劇本與既有劇本（見第 6 節）全數通過。

---

## 2. DB 變更清單與順序

### 2.1 總原則

- DEV 遷移放 `supabase/workspace-dev/`，時間戳從 `20261207100000` 起，每支附 rollback；改函式前先把 DEV 現行定義備份進 `ga_m7m8_function_backups`（比照 b3 做法）。
- 正式區補丁放 `docs/vue-workspace/parity-plan/m9-sql/`，編號從 112 起，每號三件組 `.sql / .rollback.sql / .verify.sql`，並更新 `README.md` 與 `99-106_precheck.readonly.sql` 的版本清單。補丁只寫、不套用，套用需使用者逐次同意。
- 改函式一律「整函式替換＋md5 守衛」，不用字串取代；基礎版本取 DEV 目前的 `pg_get_functiondef`（不是舊遷移檔，避免蓋掉後來的守衛，例如 `20261205100000` 的總部轉移、`20261128100000` 的 `reported_on`）。守衛要同時接受「前一版」md5，讓補丁可重跑。
- 不碰歷史 `.verify.sql`（99、101、105、107 內有 `ga_next_equipment_asset_code(NEW.category_id, NEW.purc` 之類字串檢查，新版後重跑會失敗；README 註明「歷史驗證檔只適用於當時版本」）。
- 本批的「刪除」全部集中在最後一支（M8 / 119），其餘遷移只做新增與替換，過程中舊欄位、舊表仍在（`ga_equipment.category_id` 先 DROP NOT NULL），所以每一步都可回復、每一步後測試都能跑。

### 2.2 遷移與補丁對照

| 階段 | DEV 遷移（`supabase/workspace-dev/`） | 正式區補丁 | 內容 | 需 md5 守衛的既有函式 |
|---|---|---|---|---|
| 地基 | **M1** `20261207100000_ga_b2_foundation.sql` | **112** `ga_b2_foundation` | 加法為主：(a) `ga_item_categories` 加 4 個 `requires_*`（預設 false）；(b) `ga_item_mgmt_categories` 加 `('07','設施',7)`，4 個品類 SIGN、AIRC、CNTR、RENO（label 預設 BIG、耐用年數預設 3，資產分類碼 51/31/51/21）；(c) `ga_item_needs_card` 納入 07；(d) 新表 `ga_card_no_seq`＋新函式 `ga_next_card_no(item_category_id, acquired_on)`（advisory lock、掃現有最大值、超過 999 報錯、台北日）；(e) `ga_parts` 加 `default_warranty_months`、`label_position_note`；新表 `ga_part_label_images` 與 RPC `ga_ws_part_label_note_set/image_set/image_clear`；(f) `ga_equipment_status_check` 加 `IN_STOCK`；(g) `ga_asset_events.event_type` CHECK 加 `CARD_CREATED`、`CARD_ISSUED`；(h) `ga_equipment.category_id` DROP NOT NULL；(i) 新函式 `ga_part_needs_card(part_id, price_gross)`；(j) 新權限碼不新增 | `ga_ws_item_category_save`、`ga_item_needs_card`、`ga_item_mgmt_guard`（錯誤訊息「固定 6 筆」改 7，用整函式替換） |
| 地基 | **M2** `20261207110000_ga_b2_card_from_part.sql` | **113** `ga_b2_card_from_part` | 建卡改由品號帶出：(a) 重寫 `ga_validate_equipment`（整支，不用字串取代）：以 `part_id -> ga_parts -> ga_item_categories` 取旗標；品牌型號先 `COALESCE(NEW.brand, part.brand)` 再檢查；INSERT 且卡號空且有品類時，用 `COALESCE(purchased_at, 台北今日)` 呼叫 `ga_next_card_no`；`part_id` 為空先略過；(b) 新 `ga_po_make_card`（以品號建卡，財產編號判斷用 PO 原品項含稅單價＋實收品品類，批次鍵仍是 `PO_ITEM`）；(c) 改寫 `ga_po_check_ready`（刪 `TEMPLATE_*`，序號必填改查品類旗標）、`ga_po_items_apply`、`ga_po_data`、`ga_po_dispatch_data`、`ga_ws_po_receipts_get`、`ga_po_serial_conflict`（同品號，或同品牌＋型號）；(d) 重寫 `ga_ws_po_receive`（要建卡的行建卡掛倉庫位置、狀態 `IN_STOCK`、不入數量庫存；其餘行維持數量入庫；DIRECT_ASSET 改義為「到貨直送門市」只許卡品項，新錯誤碼 `DIRECT_NOT_CARD`；替代品放寬到卡品項；寫 `CARD_CREATED` 事件）；(e) `ga_ws_po_dispatch` 改成固定回 409 `DISPATCH_RETIRED`（保留簽章）；(f) `ga_ws_po_receipt_void` 維持「建卡行一律不可作廢」並調整訊息（見決定 D12）；(g) `ga_ws_inv_post` 加護欄：01/02/06/07 料件 `RECEIPT` 擋 `CARD_PART_NO_QTY`；`ga_ws_inv_add_location_parts` 同擋；(h) `ga_ws_transfer_confirm_receive`：轉到倉庫 -> `IN_STOCK`，從 `IN_STOCK` 轉到門市或部門 -> `ACTIVE`；(i) 盤點核准（`20261205120000` 的狀態轉換）保證 `IN_STOCK` 不被改成 `SPARE` | `ga_validate_equipment`（目前版是 b3 加 foundation 字串取代後的合成版，守衛接受兩種）、`ga_po_make_equipment`（暫留，M8 刪）、`ga_po_check_ready`、`ga_po_items_apply`、`ga_po_data`、`ga_po_dispatch_data`、`ga_ws_po_receipts_get`、`ga_po_serial_conflict`、`ga_ws_po_receive`、`ga_ws_po_dispatch`、`ga_ws_po_receipt_void`、`ga_ws_inv_post`、`ga_ws_inv_add_location_parts`、`ga_ws_transfer_confirm_receive`、盤點核准函式 |
| 地基 | **M3** `20261207120000_ga_b2_req_card_issue.sql` | **114** `ga_b2_req_card_issue` | 出庫轉卡：新表 `ga_card_issues`、`ga_card_issue_items`；新 RPC `ga_ws_req_issuable_cards`、`ga_ws_req_card_issue`（沿用 `ga_part_fulfillment_documents.document_type='STOCK_ISSUE'`，故 `ga_ful_recompute` 與 TS `request-rules.ts` 不動；一次 UPDATE `store_id、inventory_location_id=NULL、status='ACTIVE'、source_request_id`；冪等鍵）；`ga_ws_req_stock_issue` 加守衛：卡品號回 `USE_CARD_ISSUE`；新 GET `issue-pools` 所需的查詢函式 | `ga_ws_req_stock_issue` |
| 地基 | **M4** `20261207130000_ga_b2_opening_import_v3.sql` | **115** `ga_b2_opening_import_v3` | 期初建檔：整函式重寫 `ga_ws_property_opening_import`——拿掉 `equipment_category_code`、`part_category_code`、`OPENING-EQUIP` 預設分類；新品號 `category_id` 寫 NULL；卡號用 `ga_next_card_no`（含 999 件容量預檢改讀 `ga_card_no_seq`＋現有最大值）；允許 07；狀態可填 `IN_STOCK`；舊欄位「有填就忽略、不報錯」過渡一版。`ga_ws_import_assets` 改成全部拒收（設施與設備都不收，提示改用期初建檔） | `ga_ws_property_opening_import`（接受 107 版）、`ga_ws_import_assets`（接受 111 版） |
| 地基 | **M5** `20261207140000_ga_b2_facility_merge.sql` | **116** `ga_b2_facility_merge` | 設施併入：移除 `ga_service_requests.facility_id` 與 FK；`resource_type` 去 FACILITY；`ga_service_requests_repair_optional_resource_check`、`ga_asset_events / ga_asset_transfers / ga_asset_transfer_moved_requests / ga_resource_attachments` 的 type CHECK 收緊；移除 `ga_asset_transfers_facility_store_only`；`ga_part_target_compatibilities.target_type` 只留 `PART`（見 M6）；移除設施專屬觸發器對外行為（`trg_ga_resource_attachments_facility_onboarding_sync`）；以下 25 個函式去除 FACILITY 分支（整函式替換）：`ga_category_before_write`、`ga_category_table_name`、`ga_resource_attachment_can_read/can_manage`、`ga_revoke_asset_qr_on_terminal_status`、`ga_wo_row`、`ga_ws_asset_maintenance_history`、`ga_ws_asset_move_open_requests`、`ga_ws_asset_move_preview`、`ga_ws_asset_repair_summary`、`ga_ws_asset_unlinked_work_orders`、`ga_ws_category_usage`、`ga_ws_correct_asset_store`、`ga_ws_lock_asset`、`ga_ws_onboarding_list`、`ga_ws_onboarding_progress`、`ga_ws_open_order_count`、`ga_ws_req_create`、`ga_ws_restore_asset`、`ga_ws_review_onboarding`、`ga_ws_submit_onboarding_photo`、`ga_ws_transfer_confirm_receive`（與 M2 合併，同一版）、`ga_ws_save_template / ga_ws_delete_template`（併入 M6 一併下線）、`ga_validate_part_target_compatibility`（M6）；舊設施三表：移除 INSERT 政策＋`ga_validate_facility` 直接拒絕新增（表與既有資料保留，批次 3 再 DROP） | 以上每個函式（逐一核對 md5，用 DEV `pg_get_functiondef` 當基礎）；`ga_validate_facility` |
| 地基 | **M6** `20261207150000_ga_b2_compat_to_part.sql` | **117** `ga_b2_compat_to_part` | 型號範本與相容性：`ga_part_target_compatibilities` 只留 `PART`（`target_id` = 主設備品號、`part_id` = 適用耗材品號）；重寫 `ga_validate_part_target_compatibility`、`ga_ws_replace_target_compat`、`ga_ws_target_compat_version`；`ga_soft_delete_part`、`ga_ws_delete_part`（去掉刪舊相容性段落，注意回傳含 `deleted_compatibilities`）；`ga_ws_update_part_guarded`（可改欄位拿掉 `equipment_template_id`、加 `default_warranty_months`、`label_position_note`，並校驗「品類勾保固 -> 保固月數必填」，見 D7）；`ga_validate_part`（`category_id` 檢查拿掉）；`ga_ws_save_template / delete_template / link_equipment_to_template / ga_soft_delete_equipment_template / template_label_*` 全部改成回「已停用」（待 M8 DROP） | `ga_validate_part`（接受 109 版）、`ga_ws_update_part_guarded`（接受 99、B4 版）、`ga_soft_delete_part`、`ga_ws_delete_part`、`ga_ws_replace_target_compat`、`ga_ws_target_compat_version`、`ga_validate_part_target_compatibility` |
| 清理 | **M7**（腳本，非遷移）`scripts/reset-ga-nopart-dev.cjs` | **118** `ga_b2_cleanup_testdata`（只含正式區 11/28 印表機測試資料；先備份、交易內刪、逐表驗證；前置查核筆數與規格不符就停） | DEV 清空，順序見 5.3 節。**必須在 M1–M6 都完成、地基測試通過後執行，且在 M8 之前** | 無（資料操作） |
| 收尾 | **M8** `20261207160000_ga_b2_drop_legacy.sql` | **119** `ga_b2_drop_legacy` | 最後才跑，等所有開發組切完、全劇本通過：DROP `idx_ga_equipment_category`、`ga_equipment.category_id`、`ga_equipment.template_id`、`ga_parts.equipment_template_id`（連 `trg_ga_parts_check_equipment_template`）、`ga_parts.category_id`、`ga_purchase_order_items.equipment_template_id`、`ga_stock_dispatches.equipment_template_id`、`ga_facilities.facility_template_id` 不動（設施表保留）；DROP 表 `ga_equipment_template_label_images`、`ga_equipment_templates`、`ga_equipment_categories`、`ga_part_categories`、`ga_part_compatibilities`、`ga_asset_code_sequences`；DROP 函式 `ga_next_equipment_asset_code`、`ga_equipment_level2_category_code`、`ga_po_make_equipment`、`ga_validate_equipment_template`、`ga_parts_check_equipment_template`、`ga_is_active_equipment_category`、`ga_is_active_part_category`、`ga_validate_part_compatibility`、`ga_soft_delete_part_compatibility`、範本相關 RPC；`ga_dev_cleanup_m7m8_purchasing` 改用 `ga_card_no_seq`；刪除 `OPENING-EQUIP` 種子分類（隨 `ga_part_categories` 消失）；權限碼清理（`equipment_category.*`、`equipment_template.*`、`part_category.*`、`facility_category.*` 併入 `item_master.*`），確認無 RLS 政策仍引用；`ga_category_kind` 列舉不動。rollback 能重建空表與函式，但資料無法還原，檔頭註明 | `ga_dev_cleanup_m7m8_purchasing`、`ga_ws_set_category_active`、`ga_ws_delete_category`、`ga_category_before_write`（M5 版）、`ga_ws_category_usage`（M5 版） |

說明：
- 盤點中「設施」提議用 112 當設施補丁，「型號範本」提議用 112–115，這裡已統一重編成 112–119，不重號。
- M5 與 M2 都動 `ga_ws_transfer_confirm_receive`：定為 M2 先改狀態、M5 再去 FACILITY 分支；補丁 116 的 md5 守衛要接受 113 版。（若要省一次替換，可把此函式整個只放 M5，並在 M5 內同時加狀態切換；見 3.1 的「DB 地基」第 4 點）
- M2、M3 的 `ga_ws_po_receive` / `ga_ws_po_dispatch` 是 12/04 規格寫「不要改（s2 守衛）」的函式，這次必須動，需使用者確認放寬（決定 D13）。

### 2.3 順序與平行

```
M1 -> M2 -> M3 ---> (地基完成檢查點 A：DEV 這 3 支已套用，新舊欄位並存)
        \-> M4 -> M5 -> M6 ---> (檢查點 B：地基全完成)
                                   |
        開發組 G1~G6 在 A、B 之後平行（看下節的依賴）
                                   |
              G7 的夾具要在 B 之後最先完成（檢查點 C）
                                   |
        M7 清空（DEV）-> 開發組測試全跑 -> 重建示範資料 -> M8 DROP -> 回歸 -> 手冊重拍
```

必須先做（地基，依序）：M1 -> M2 -> M3 -> M4 -> M5 -> M6。M1 是所有人的前提（旗標、07、卡號函式）。M2 是「入庫建卡」與「卡號」的前提。M3 是出庫轉卡前提，與 M4 沒有相依，只是為了單一代理依序做才排序。

可以平行（地基之後）：
- 5 個開發組各自改程式與測試，只讀 DB（不再新增遷移）。若某組發現需要補 DB，回報給「地基代理」統一加一支 `M2b` 之類的追加遷移（編號 `20261207105000` 等插號），不自行加。
- DEV 同時只有一份資料庫，e2e 與整合測試不能多組同時跑：由主迴圈排時段（每組寫好、單元測試過，再輪流跑整合與 e2e；沿用既有 `GAJ_KEEP` 之類的前綴與清理規則）。

---

## 3. 分工

### 3.0 通用規則

- 每個檔案只有一個擁有者。不在表內的檔案，要改請先找擁有者。
- 共用檔案（登記表、夾具、共用元件）的唯一擁有者見 3.8；其他組要改就把「要加／要刪的項目」寫在回報裡，由擁有者統一處理，避免衝突。
- 開發、審查、測試一律交給 Sonnet 子代理（使用者全域規則）；Opus 只做主迴圈。
- 每組完成要附：改了哪些檔、單元測試結果、需要別組配合的事項。

### 3.1 地基組（DB，一個代理依序做）

負責：第 2.2 節 M1–M6 的 DEV 遷移＋rollback＋函式備份＋正式區補丁 112–117 三件組＋README 與 precheck 更新。M7、M8 的腳本與補丁也由同一代理撰寫（M7 要等檢查點後才執行）。

擁有的檔案：`supabase/workspace-dev/20261207*`、`docs/vue-workspace/parity-plan/m9-sql/112–119*`、`m9-sql/README.md`、`99-106_precheck.readonly.sql`、`scripts/apply-workspace-ga-b2-*-dev.cjs`（比照既有 apply 腳本）、`scripts/reset-ga-nopart-dev.cjs`。

要做的事與注意：
1. 每支遷移套 DEV 後用唯讀查詢驗證（函式存在、約束、舊函式 md5 備份、筆數）。
2. 單元層檔案測試（`sql-files.test.ts` 系列）：新增 `tests/unit/GAB2/sql-files.test.ts`（檔案存在、守衛字串、rollback 成對）；既有 `GAIM`、`GAIMA`、`GAST`、`GASTF`、`GAHQT`、`GAHO`、`GAS2/f3` 的 `sql-files.test.ts` 內「`ga_validate_equipment` 含 `ga_next_equipment_asset_code(NEW.category_id, NEW.purc`」的字串斷言，改成對新版的斷言（這幾支檔案的擁有者是地基組，因為它們只測 SQL 檔）。`GAS2/f3-sql-files.test.ts` 檢查 `20261128120000_ga_s2_template_label_hint*`，歷史檔保留不刪就不會失敗，維持不動並確認。
3. 整合層 SQL 檢查檔：`tests/integration/GAIM.opening-import.sql`、`GAHQT.hq-transfer-scrap.sql`、`GASTF.stocktake-followup.sql`、`GAXC.cross-features.sql`（讀 `level2_category_code`、建分類等處）歸地基組改；新增 `tests/integration/GAB2.card-no.sql`（卡號格式、999 上限、同日同品類流水、台北日、`ga_part_needs_card` 與 TS 等價資料點）。
4. `ga_ws_transfer_confirm_receive` 的處理方式二選一（地基組自行定，在回報說明）：與 M2 合併成最終版放 M5，或 M2、M5 各一版。
5. 完成後先給出「檢查點 A、B」通知，列出新增的 RPC 簽章與錯誤碼表，供各組接線。

### 3.2 G1 商品主檔與品號組（含型號範本、料件分類、相容性退場）

要做的事：
- 品類管理加 4 個必填旗標（勾選與列表欄位）；07 設施品類可選；品號表單：移除「對應設備型號」，新增「預設保固月數」「貼標位置說明與範例圖」，品類勾保固時保固月數必填；相容性改放品號編輯頁（「適用料件」區塊，`targetType` 固定 `PART`，保留 `expectedVersion` 版本衝突）。
- 退場：設備分類、料件分類、設施分類、型號與架型頁；舊 `compat` 路由。
- `label-hints.ts` 改成依 `ga_equipment.part_id -> ga_parts.label_position_note / ga_part_label_images` 取貼標說明；`qr.ts`、`onboarding.ts` 的呼叫點不動。
- 卡號顯示與規則：`splitCode` 正則改 `[A-Z]{4}`；淘汰 `asset-code-hint.ts`。

擁有的檔案：
- 後端 `lib/workspace/general-affairs/`：`item-categories.ts`、`item-master.ts`、`item-master-rules.ts`、`parts.ts`、`rules.ts`、`templates.ts`（刪除；若保留相容性 API 則併入 `parts.ts` 或新檔 `part-compat.ts`）、`label-hints.ts`、`label-hint-rules.ts`、`categories.ts`、`asset-code-hint.ts`（刪除）、`property-register-rules.ts` 的 `splitCode` 一處（此檔其他部分歸 G5，只改 `splitCode`，見 3.8 備註）。
- 前端 `vue-workspace/src/`：`pages/ga/ItemMaster.vue`、`pages/ga/AssetCategories.vue`（刪除或縮成只剩必要的）、`pages/ga/AssetTemplates.vue`（刪）、`pages/ga/PartCompatibilities.vue`（刪或併入品號頁）、`components/ga/PartForm.vue`、`components/ga/AssetCategoryPicker.vue`、`components/ga/PartMultiPicker.vue`、`components/ga/LabelHintBlock.vue`（不改，確認即可）、`lib/ga-parts.ts`、`lib/ga-labels.ts` 的 `splitCode`。
- 舊版 Next：`app/api/general-affairs/equipment/templates*`、`parts/[id]/compatibilities*`、`parts/target-compatibilities`、`parts/categories` 頁與 API、`lib/general-affairs/categories/*`、`lib/general-affairs/parts/validation.ts`、`components/general-affairs/equipment/EquipmentTemplatesClient.tsx`、`components/general-affairs/parts/PartCompatibilityManagementClient.tsx`（照決定 D2：設備分類、範本、相容性、料件分類相關舊版路由與元件整批刪除）。

要改的測試（G1 為擁有者）：
- 單元：`tests/unit/GAS2/f3-label-hint-rules.test.ts`、`f5-asset-code-hint.test.ts`（刪）、`GAPR/register-rules.test.ts`（`splitCode`）。
- 整合：`tests/integration/G01.ga-base.spec.ts`（最重：型號 CRUD、歸戶、料件分類全部移除或改寫成「品號保固與適用料件」；設施段落由 G2 提供要刪的清單，G1 一併刪，因為同檔）、`G06C.category-keep-inactive.spec.ts`（整支刪）。
- e2e：`GAS2.f2-f3-hints.e2e.spec.ts`（整份改成品號版）、`G06C.category-keep-inactive.e2e.spec.ts`（刪）。
- parity：`tests/parity/G01.ga-assets.spec.ts` 的型號、料件分類、相容性段落。
- 舊版 scripts 回歸（`scripts/test-general-affairs-part-compatibilities-ui.js`、`part-form-ui`、`part-master`、`categories`）：標記停用或刪除，不再維護。
- 新增：`tests/unit/GAB2/part-fields.test.ts`、`tests/integration/GAB2.part-compat-api.spec.ts`。

### 3.3 G2 設備卡與設施併入組

要做的事：
- 設備清冊：去掉設備分類欄位與篩選；列表與詳情「分類」改顯示品類，「型號（公司設備）」改顯示品號與品名；篩選加品類與管理分類（`part:ga_parts(item_category:ga_item_categories(mgmt_code))` join，不加冗餘欄位，D24）。
- 設施清冊：路由保留名稱，改開設備清冊並預帶 `mgmt_code=07`；新增設施改走期初建檔單筆新增（限 07）；設施保固、QR 標籤、維修紀錄併入設備；設施專用頁淘汰：`Facilities.vue`、`FacilityCreate.vue`、`FacilityFormFields.vue`。
- 設備表單：移除設備分類必選、`template_id`、`facility_template_id`；卡號由系統產生，不再手填「資產編號」。
- 掃碼、QR、轉移、報修、保固、維修紀錄、待辦與進度頁：移除 FACILITY 分支與設施／設備雙分欄統計；報修標的改 `EQUIPMENT / UNKNOWN`，07 的卡在下拉標示「設施」。
- 狀態：`IN_STOCK`「庫存中」標籤、狀態下拉與篩選。
- 用語：「轉移單」統一成「設備轉移單」（畫面、Vue 內文、前後端共用字串與 API TS 錯誤訊息；DB 訊息不動）。
- 舊版 Next 設施頁與 API 改「已停用」說明頁與 410（D2）。

擁有的檔案：
- 後端 `lib/workspace/general-affairs/`：`assets.ts`、`asset-fields.ts`、`scan.ts`、`qr.ts`、`qr-url.ts`、`onboarding.ts`、`history.ts`、`transfers.ts`、`transfer-rules.ts`、`asset-move.ts`、`home-rules.ts`、`upload-rules.ts`、`members.ts`、`asset-import.ts`、`import-columns.ts`、`import-duplicates.ts`、`request-rules.ts`（只改 FACILITY 型別）、`lib/general-affairs/facilities/*`。
- 前端：`pages/ga/Equipment.vue`、`Facilities.vue`（刪）、`FacilityCreate.vue`（刪）、`AssetScan.vue`、`AssetTransfers.vue`、`AssetWarranties.vue`、`AssetLabels.vue`、`AssetMaintenanceHistory.vue`、`AssetImport.vue`、`OnboardingTasks.vue`、`OnboardingReview.vue`、`OnboardingProgress.vue`、`ReportCreate.vue`、`components/ga/EquipmentFormFields.vue`、`FacilityFormFields.vue`（刪）、`TransferCreateDialog.vue`、`EquipmentScrapDialog.vue`、`PlaceTargetPicker.vue`、`MovedRequestsList.vue`、`AssetOnboardingBar.vue`、`WorkOrderDetail.vue`（只改設施一行 276）、`lib/ga-assets.ts`、`lib/ga.ts`、`lib/ga-requests.ts`（只改設施型別）、`lib/ga-transfers.ts`、`lib/ga-work-orders.ts`（只改設施型別）。
- 舊版 Next：`app/general-affairs/facilities/*`、`components/general-affairs/facilities/*`、`app/api/general-affairs/facilities*`、`app/api/general-affairs/equipment/**`（不含 templates，已歸 G1）、`lib/general-affairs/equipment/validation.ts`、`components/general-affairs/equipment/*`（不含範本）。
- 與 G6 分界：`stores.ts` 的 7 個 `gaFacility*` 旗標與登記表歸 G6。

要改的測試（G2 為擁有者）：
- 單元：`G06/asset-fields.test.ts`、`G08/facility-form.test.ts`（刪）、`G07/import-columns.test.ts`、`import-access.test.ts`、`import-duplicates.test.ts`（精確比對 `openTransferBlockMessage`，改字就改）、`G09/history-pages.test.ts`、`G10/labels-print.test.ts`、`G10/qr-url.test.ts`、`G10/transfers.test.ts`、`G27/asset-move.test.ts`、`GAHQT/transfer-rules.test.ts`、`GAC1/equipment-entry-closed.test.ts`（第 25 行斷言 `.from("ga_facilities").insert(payload)`，一定要改）。
- 整合：`G06.asset-db.spec.ts`、`G06.assets-api.spec.ts`、`G08.facilities-api.spec.ts`（70 處，整支重寫為 07 設備卡）、`G07.import-api`、`G06.onboarding-api`、`G10.qr-api`、`G09.history-api`、`G10.transfers-api`、`G27.asset-transfer-follow-api`、`G14-G17.requests-api`（設施段）、`G13.center-roster-api`（設施段）。
- e2e：`G06.equipment`、`G08.facilities`（整支改）、`G07.import`、`G09.warranty-history`、`G10.journey-onboarding`、`G10.journey-transfer`、`G10.progress`、`G10.qr`、`G10.transfers`、`G27.journey-transfer-follow`（「轉移單」用語斷言，例如 `getByRole('button',{name:'發起轉移單'})` 要改為「發起設備轉移單」）、`G01.ga-assets`、`GAC1.consolidation-batch1`（第 117、129、236–241 行）。
- parity／smoke：`G06.ga-equipment`、`G08.ga-facilities`（81 處）、`G09`、`G10`、`G11.ga-inventory-locations`、`tests/parity/map/ga-facilities.json`、`ga-assets.json`、`ga-asset-history.json`、`ga-asset-import.json`、`allowlist.json` 的設施項；`tests/smoke/G06.screens`、`G08.facilities`、`G10.qr`、`G10.progress`、`G07.import`、`G10.transfers`、`G27.transfer-follow`。
- 新增：`tests/integration/GAB2.facility-07.spec.ts`（07 品類建卡、轉移可跨總部、`ga_item_needs_card` 納入 07）。

### 3.4 G3 採購入庫建卡組

要做的事：
- 採購單與驗收改成「入庫即建卡」：預覽（`po-card.ts`、`po-card-rules.ts`）、品項模式選單（STOCK、DIRECT_ASSET「到貨直送門市」、NO_STOCK）、非卡品項選 DIRECT_ASSET 在前端也擋、驗收視窗的位置與替代品欄位對卡品項也顯示、驗收完成頁顯示「已建 N 張卡、財產編號」。
- 配發：`PoDispatchDialog.vue` 移除或改為舊單唯讀檢視；`PoDetailDialog.vue` 去 `canDispatch`；`purchase-orders.ts` 的 dispatch 路由改回唯讀提示。
- 移除所有設備型號選擇與提示（`DIRECT_ASSET` 選型號、`needsEquipmentModeHint`、`part_has_equipment_template`）；單價判斷與財產編號預覽依品號品類。

擁有的檔案：`lib/workspace/general-affairs/purchase-orders.ts`、`purchase-order-rules.ts`、`purchase-receipt-rules.ts`、`po-card.ts`、`po-card-rules.ts`、`property-rules.ts`（`needsEquipmentCard` 納入 07，與 SQL 等價）、`property.ts`、`inventory-locations.ts`（只改 45 行 `ga_part_categories` 內嵌，改用品類）；前端 `pages/ga/PurchaseOrderEdit.vue`、`PurchaseOrders*.vue`、`components/ga/PoReceiptDialog.vue`、`PoDetailDialog.vue`、`PoDispatchDialog.vue`、`PoPicker.vue`（移除 `kind="template"`）、`lib/ga-purchase.ts`。

要改的測試：
- 單元：`GAIM/property-rules.test.ts`（加 07）、`GAIMA/po-card-rules.test.ts`、`G25-db/purchase-order-rules.test.ts`、`G26-db/purchase-receipt-rules.test.ts`、`G25-ui/purchase-ui.test.ts`、`GAS2/f2-purchase-hint-rules.test.ts`（提示文案改變）。
- 整合：`G25-db.purchase-orders-rpc.spec.ts`（`TEMPLATE_*` 消失、新增 `DIRECT_NOT_CARD`）、`G26-db.receipt-dispatch-rpc.spec.ts`（953 行，大改：函式存在清單、配發案例改斷言 `DISPATCH_RETIRED`、卡號格式 `^IC02…` 改品類碼）、`G25-ui.purchase-orders-api.spec.ts`、`B4-REVIEW.fixes-rpc.spec.ts`、`G45-void-stat.receipt-void-api.spec.ts`、`GAIMA.po-card-rpc.spec.ts`。
- e2e：`G16.journey-equipment-purchase`、`G25.journey-printers`、`GAS2.printer-journey`（整份重寫成「入庫建卡 -> 倉庫貼標 -> 需求單轉卡到門市」，併入 GAC2 的一段）、`M9-GAJ.printer-journey`、`GAJ1.property-journey`、`GAIMA.item-master-journey`、`G45-e2e.journey-full-chain`、`G25-ui.layout`；回歸（不改只跑）：`G21.journey-vendor-chain`、`M9-GK1.ga-improve-b1-journey`、`GAIB1.journey-ui`。
- smoke：`G45-void-stat.pages`、`GAIB1.pages`。
- 新增：`tests/integration/GAB2.po-receive-card.spec.ts`（A 批單價 300 數量庫存、B 批單價 25,000 建卡並給財產編號、替代品、200 件上限、非整數數量、`CARD_PART_NO_QTY`、作廢進貨被擋）。

### 3.5 G4 需求單出庫轉卡與庫存組

要做的事：`requests.ts` 增加 `cardIssuable()`、`cardIssue()` 與 `issue-pools`；`RequestStockIssue.vue` 改成兩個分頁「選卡出庫」「數量出庫」（卡品號只顯示選卡；03/04/05 可兩者並存）、選卡表（卡號、財產編號、序號、入庫日、含稅單價、標籤狀態）、「自動選最舊 N 張」、不足時顯示「只能先出 M 張，其餘請走採購單」並連到採購評估；手動入出庫視窗對卡品號擋入庫並提示；移除 `RequestPurchaseReview.vue` 的「這個品號有設備型號」提醒（改成「該品號需要建卡」或直接拿掉）。

擁有的檔案：`lib/workspace/general-affairs/requests.ts`、`request-rules.ts`（只改邏輯，FACILITY 型別行歸 G2，改動極小，可由 G4 一次處理：見 3.8 備註）、`router.ts` 裡 `requests/:id/card-issue`、`issue-pools` 兩條路由（`router.ts` 唯一擁有者是 G6，G4 提交兩行路由給 G6），`vue-workspace/src/components/ga/RequestStockIssue.vue`、`RequestDetail.vue`、`RequestPurchaseReview.vue`、`InventoryPostDialog.vue`、`lib/ga-requests.ts`（庫存與出庫部分）、`lib/ga-inventory*.ts`。

要改的測試：
- 整合：`G18-db.work-orders-rpc.spec.ts`（第 647 行呼叫 `ga_ws_req_stock_issue`，料件不能是 01/02/06/07，否則被 `USE_CARD_ISSUE` 擋）、`G14-G17.requests-api`（出庫段，與 G2 的設施段同檔：擁有者 G4，G2 把設施段改動清單交給 G4）。
- e2e：`G17.journey-part-replenish`（確認熱感紙品類是 03 維持數量，並加一條 01/02 品號選卡出庫）。
- 新增：`tests/integration/GAB2.req-card-issue.spec.ts`（冪等、超量 `OVER_REQUEST`、跨位置、有進行中轉移單或報廢單的卡不可出、替代品需原因、`USE_CARD_ISSUE`）、`tests/e2e/GAB2.card-issue.e2e.spec.ts`。

### 3.6 G5 期初建檔與匯入組

要做的事：期初建檔 Excel 範本、說明、示範資料拿掉「設備分類代碼」「料件分類代碼」欄與代碼對照分頁；欄位「有填就忽略」過渡一版；`PropertyOpening.vue` 拿掉「設備分類（用來產生設備卡號）」輸入與 datalist；允許 07；狀態可選 `IN_STOCK`；`property-register-rules.ts` 其餘部分（`splitCode` 一處由 G1 改，G5 避開該函式區段，或乾脆 G5 擁有整檔、G1 把 `splitCode` 改動交給 G5，見 3.8）。

擁有的檔案：`lib/workspace/general-affairs/property-import.ts`、`property-import-columns.ts`、`property-opening-template.ts`、`property-register-rules.ts`（整檔，G1 只交付 `splitCode` 要求）、`property-register.ts`、`vue-workspace/src/pages/ga/PropertyOpening.vue`、`scripts/generate-ga-opening-template-dev.cjs`。

要改的測試：`GAPR/opening-columns.test.ts`、`register-rules.test.ts`、`sql-files.test.ts`、`none-void-sql.test.ts`、`GAIM/opening-template.test.ts`、`opening-limits.test.ts`、`GAIMA.po-card-rpc.spec.ts` 中期初建檔段（與 G3 同檔，擁有者 G3，G5 把清單交給 G3）、`GAPS`（e2e）、`GAQR`（e2e）、`GAIM` 整合、`scripts/perf-ga-opening-import-dev.cjs`（第 62 行 `NOPCAT`）、`GASTX`（測試；若引用分類則改）、`GAIM.opening-import.sql`（歸地基組，G5 提需求）。

### 3.7 G6 導覽、權限與登記組（唯一擁有登記表）

要做的事：
- 全域選單「庫存管理」改指新版：`lib/workspace/navigation.ts` 第 246–252 行補第 4 個參數 `"ga-inventory"`；`lib/workspace/page-kinds.ts` 把 `ga-inventory` 從 `WORKSPACE_DETAIL_KINDS` 搬到 `WORKSPACE_NAV_KINDS`（放 `ga-center` 之後）；`lib/workspace/legacy-menu.ts` 的 `LEGACY_HREF_KIND` 補 `"/general-affairs/inventory": "ga-inventory"`；選單放行的權限碼拿掉只有轉移權限的 `inventory_transfer.view/manage`（選單看得到但頁面進不去的問題，D21）；`legacy-routes.ts` 預設不鎖定。
- 移除頁面登記：`ga-equipment-templates`、`ga-facility-templates`、`ga-part-compat`、`ga-part-categories`、`ga-equipment-categories`、`ga-facility-categories`、`ga-facility*`（清冊／建立／保固／標籤／維修紀錄）等，涵蓋 `nav.ts`（`GA_PAGE_BY_HREF`、`GA_NAV_REMOVED_IDS`、201–223 行補入口）、`page-kinds.ts`、`legacy-routes.ts`、`workspace-page-meta.ts`、`workspace-pages.ts`、`stores.ts`（7 個 `gaFacility*` 旗標）、`access.ts`（旗標與權限常數；`facility.*` 保留為「只能看／管 07」，D11）、`components/general-affairs/navigation.tsx`、`features.ts`。
- 權限：`general_affairs.equipment_category.*`、`equipment_template.*`、`part_category.*`、`facility_category.*` 從權限表、角色矩陣、權限勾選頁、角色說明頁移除（`facility_category.*` 併入 `item_master.*`）；`tests/fixtures/role-matrix.json` 的更新。
- 注意：移除項目由各組提交清單，G6 在各組完成後統一收斂，避免登記表多人同時改。

擁有的檔案：`lib/workspace/navigation.ts`、`page-kinds.ts`、`legacy-menu.ts`、`legacy-routes.ts`、`lib/workspace/general-affairs/nav.ts`、`access.ts`、`router.ts`（含 G4 的兩條新路由、G1 的 templates/compat 路由移除）、`vue-workspace/src/workspace-pages.ts`、`workspace-page-meta.ts`、`stores.ts`、`components/general-affairs/navigation.tsx`、`features.ts`、`tests/fixtures/role-matrix.json`、權限勾選頁與角色說明頁相關檔。

要改的測試：`G01/access.test.ts`、`G06/access-flags.test.ts`、`G08/access-flags.test.ts`、`G13/ga-center-roster.test.ts`（加一條 kind 為 `ga-inventory` 的斷言）、`T03/page-registry.test.ts`、`M9-F01S/legacy-routes.test.ts`、`GAF1/nav-tidy.test.ts`、`M9-RUNBOOK/build.test.ts`、`coverage-query.test.ts`、`tests/integration/M9-F01S.page-fallbacks.spec.ts`、`tests/e2e/M9-F01S.fallback-journey.e2e.spec.ts`（頁面清單多一個 kind）、`G13.center-roster.e2e.spec.ts`、`tests/e2e/GAC1.consolidation-batch1` 的導覽斷言（第 236–241 行，與 G2 共用檔，擁有者 G2；G6 提供導覽斷言內容）。新增：名單身分點全域選單「庫存管理」開新版頁籤的 e2e（`tests/e2e/GAB2.inventory-menu.e2e.spec.ts`）。

### 3.8 共用檔案唯一擁有者與備註

| 共用檔案 | 唯一擁有者 | 其他組怎麼做 |
|---|---|---|
| `router.ts`、`nav.ts`、`access.ts`、`page-kinds.ts`、`legacy-routes.ts`、`workspace-pages.ts`、`workspace-page-meta.ts`、`stores.ts` | G6 | 把要加／刪的項目寫在回報，G6 統一改 |
| `property-register-rules.ts` | G5（G1 只要求 `splitCode` 正則改成 `[A-Z]{4}`，由 G5 一併做；若時程衝突，由 G1 先改該一個函式並在回報註明，G5 之後 rebase） | |
| `tests/support/m7m8-fixtures.ts`、`m7m8-po-fixtures.ts`、`m9-gaj-fixtures.ts`、`m9-gk1-fixtures.ts`、`m9-gup-fixtures.ts`、`m7m8-ga6-home-fixtures.ts`、`m7m8-import.ts`、`sweep-targets.cjs`、`gaj-sweep.ts` | G7（見下） | 不得自行改，缺 helper 回報給 G7 |
| `tests/integration/G01.ga-base.spec.ts` | G1 | G2 提供設施段刪除清單 |
| `tests/integration/G14-G17.requests-api.spec.ts` | G4 | G2 提供設施段 |
| `tests/integration/GAIMA.po-card-rpc.spec.ts` | G3 | G5 提供期初建檔段 |
| `tests/e2e/GAC1.consolidation-batch1.e2e.spec.ts` | G2 | G3、G6 提供自己的段落 |
| `AssetCategories.vue` | G1 | G2 提供設施分支刪除清單 |
| `purchase-order-rules.ts` 的 `needsEquipmentModeHint` | G3，但 G4 先移除 `RequestPurchaseReview.vue` 與 `requests.ts` 的使用處，G3 再刪函式 | |

### 3.9 G7 測試夾具、清空與示範資料、手冊組（分兩階段）

階段一（地基完成後最先做，產出「檢查點 C」，其他組寫測試之前要有）：
- `tests/support/m7m8-fixtures.ts`：`seedEquipment` 改成以 `part_id`（品號）建卡（新增 `seedItemCategory`、`seedPartWithCategory` helper，品類用 40 筆既有品類之一，不再建分類）；移除 `seedCategory` 的設備／料件／設施分類、`seedEquipmentTemplate`、`seedFacilityTemplate`、`seedFacility`（改用 07 設備卡 helper）；`cleanupM7M8` 去掉三種分類與範本表；`assertGaBaseline` 的門檻（`ga_part_categories` ≥ 50、`ga_equipment_categories` ≥ 50、`ga_facility_categories` ≥ 30）改為檢查 `ga_item_categories` ≥ 40 與管理分類 7 筆（166 個 spec 會用，一改全部生效，所以務必先出）。
- `m9-gaj-fixtures.ts`（第 101–107 行）、`m9-gk1-fixtures.ts`（第 127–133 行）：不再找 `IC0202` 設備分類＋建範本，改用品號。
- `sweep-targets.cjs` 第 45–73 行：移除三種分類表與範本表的掃描；加入 `ga_card_no_seq`、`ga_card_issues`、`ga_part_label_images`。
- 提供「相容舊 helper 名稱的薄包裝」一個版本，讓各組先不用同時全改（用完後在階段二移除）。

階段二（等所有組完成、準備清空後）：
- `scripts/reset-ga-nopart-dev.cjs`（預設 `--dry-run`，`--apply`、`--verify`；全部放一個交易；範圍用「`part_id IS NULL` 或其料件 `part_code IS NULL`」判斷；順序見 5.3；前後快照存 `.tmp-check/ga-reset-snapshot.json`）。實際執行（M7）要主迴圈核准並先過 D19。
- 示範資料：`seed-ga-stocktake-demo-dev.cjs`、`seed-ga-demo-hr-role-dev.cjs`、`make-demo-xlsx.cjs`（21 列、33 件，改只填 `item_category_code`；新增 3 組出庫情境示範：02 剪刀 10 把各建卡、03 影印紙只數量、04 HDMI A 批 300 元數量＋B 批 25,000 元建卡給財產編號；新增 07 設施示範 SIGN、AIRC、CNTR、RENO 各 1–2 件）；`shoot-all.cjs` 加「先 reset」一步；`seed-ga-stocktake-demo-dev.cjs` 的新增品號步驟。
- 手冊：`docs/vue-workspace/manuals/ga-stocktake/{ga,hr,store}/index.html` 與三份 PDF、`ga/期初建檔填寫範本.xlsx`、`期初建檔填寫說明.html`、`期初建檔示範資料.xlsx`、`scripts/manuals/ga-stocktake/shoot-ga-1..5.cjs`、`build-manuals.cjs`。章節：「開始前先看」數字、1 欄位表去分類欄、4 卡號格式改 `MONI20261206001` 樣式、5 標籤規格改由品類決定、13 權限表；新增章節：商品主檔設定、設施建卡（07）、採購入庫建卡、需求單出庫轉卡。截圖一次用 `shoot-all.cjs` 全部重拍（總務版 55、人資版 13、店長版 9，另補約 4–6 張新畫面）。
- 其他腳本：`scripts/perf-m7m8-b6-dev.cjs`、`ga-improve-b1-cleanup.cjs`、`m9-gaj-cleanup.cjs`、`scripts/m9-coverage/markers.data.cjs`（215–229 行 `ga_facilities` QR 欄位檢查；表保留就不會掛，若之後 DROP 表再改）。
- 新增：多角色劇本 e2e `GAC2`（見第 6 節）。

---

## 4. 需要主迴圈（使用者）決定的事項

每項附建議與理由。標 * 的是會卡住地基組開工的項目（請優先回覆）。

| 編號 | 題目 | 選項 | 建議 | 理由 |
|---|---|---|---|---|
| D1 * | 設備分類表與 `ga_equipment.category_id` 怎麼處理 | A 本批直接 DROP；B 本批先放寬可空＋停用，批次 3 再 DROP | A，但 DROP 排在 M8（最後一支），M1 先放寬可空 | 正式區與 DEV 都沒有真資料；先放寬可空讓各組測試與夾具可逐步切換，最後一次 DROP 避免半途壞掉 |
| D2 * | 舊版 Next 頁面與 API 怎麼處理 | A 整批刪；B 保留並凍結；C 設備相關刪、設施相關改「已停用」 | C：設備分類、型號範本、相容性、料件分類相關舊版整批刪（無入口、表要 DROP）；設施頁與 `app/api/general-affairs/facilities*` 保留網址改顯示「已停用」說明、API 回 410 | 設施表本批保留（D3），但寫入已被擋，舊頁面留著只會失敗，不如明確停用；設備相關表要 DROP，舊程式留著會 500 |
| D3 * | 舊設施三張表（`ga_facilities`、`ga_facility_categories`、`ga_facility_templates`）本批刪還是留 | A 本批 DROP；B 本批只清資料＋停寫入（移除 INSERT 政策、`ga_validate_facility` 拒絕新增），批次 3 DROP | B | 補丁 99～111 沒有 DROP 表的先例；舊 Next 還有網址；`ga_service_requests.facility_id` 與表要分兩步拆開風險較小。代價：要同批加「停寫入」守衛，並讓 `markers.data.cjs` 不掛 |
| D4 * | 型號範本表（`ga_equipment_templates` 等）與 `ga_equipment.template_id` | A 本批 DROP；B 保留至批次 3 | A，排在 M8 | 範本已被品號取代，所有寫入路徑（歸戶、配發、建卡）都在 M2、M6 改掉；留著會讓「兩個真相」並存 |
| D5 * | `ga_part_categories`（舊料件分類）與系統分類「期初建檔設備」（`OPENING-EQUIP`）怎麼處理 | A 隨表 DROP，並先把 `ga_parts.category_id` DROP COLUMN；B 保留表只當歷史 | A（M8），M4 先讓期初建檔不再使用預設分類（`category_id` 寫 NULL）；補丁 119 前置查核：`OPENING-EQUIP` 被引用數為 0、`ga_parts` 筆數為 0，不為 0 就停；rollback 可重建該筆種子（沿用 101 的描述） | 第一批已把 `category_id` 改可空，品類（`ga_item_categories`）是唯一分類；留著會混淆 |
| D6 * | 卡號流水表怎麼遷移 | A 新建 `ga_card_no_seq`，最後 DROP 舊 `ga_asset_code_sequences`；B 原地改舊表 | A | 原地改要先清光舊資料才能改 CHECK、欄位名也不對（`level2_category_code`），且 `ga_dev_cleanup_m7m8_purchasing` 與 GAIM 測試用舊欄位名；新建只多改一次清理函式與測試。取號函式用新名字 `ga_next_card_no`（舊簽章 `(uuid,date)` 語意會悄悄變成品類 id，容易誤用） |
| D7 * | `requires_warranty` 要不要真的擋 | A 不擋（維持現況）；B 品號層必填保固月數；C 連卡也強制 `has_warranty=true` | B | 這個旗標過去從沒生效；保固月數搬到品號後，在品號儲存與建卡時檢查最直接，卡片由品號帶入不用另外擋；比 C 影響面小 |
| D8 | 品牌、型號必填看哪裡 | A 看卡的欄位；B 先用品號值帶入卡再用品類旗標檢查 | B | 品牌、型號存在品號，卡的欄位可空，A 會讓「品號有但卡沒填」誤擋 |
| D9 | 07 設施卡的狀態用哪組 | A 沿用設備狀態（加 `IN_STOCK`）；B 保留設施原 5 態 | A，「整修中」對應 `TEMPORARILY_STOPPED`；不另增狀態 | 盤點、報廢、轉移、標籤都以設備狀態運作；兩組狀態並存要多寫分支 |
| D10 | 設施「只能轉到門市」限制 | A 取消，與設備一致；B 保留 | A | 07 的卡也會入總部倉或總務暫管，限制與「設施併入設備」衝突 |
| D11 | 權限碼處理 | A 全部舊碼退役；B `facility.view/manage` 保留並對應「只能看／管 07」，其餘退役，`facility_category.*` 併入 `item_master.*` | B | 專屬角色 `vue_workspace_ga_facility_view/edit` 才不會突然什麼都看不到；設備權限者看全部 |
| D12 | 作廢進貨（建卡行）可否作廢 | A 一律擋；B 卡仍在原倉庫、狀態 `IN_STOCK`、財產 `DRAFT` 時允許作廢（軟刪卡、作廢已給財產編號） | A，B 列批次 3 | 本批已很大；先維持既有「建卡行不可作廢」語意只換訊息，風險最小 |
| D13 * | 同意放寬 12/04 規格「不要改 `ga_ws_po_receive`、`ga_ws_po_dispatch`（s2 守衛）」 | 是／否 | 是 | 拿掉型號、改成入庫建卡必然要整包重寫這兩支；與出庫轉卡一起做（M2）避免改兩次；同步更新 md5 守衛與 precheck 清單 |
| D14 | 工單領料（`ga_ws_wo_issue_part`）遇到卡品號 | A 先擋並提示「請先把卡轉到門市」；B 本批支援 | A，B 列批次 3 | 工單與卡的連動屬批次 3 |
| D15 | `ga_ws_po_dispatch` 簽章 | A 保留並固定回 `DISPATCH_RETIRED`；B 整支刪除 | A，批次 3 刪 | 權限與舊測試呼叫穩定 |
| D16 | 出庫單是否新增 `ga_card_issues`、`ga_card_issue_items` 兩張表 | 是／否（只寫事件＋履行文件） | 是 | 才有出庫單號可列印簽收、追溯；成本只是兩張小表 |
| D17 | 倉庫卡的貼標待辦歸誰 | A 總務處理，轉到門市後未完成的變店長待辦；B 店長也看得到倉庫卡 | A | 現行 `ga_resource_attachment_can_manage` 店長只能管自己門市的卡；維持不動 |
| D18 | 貼標位置說明與範例圖放哪 | A 品號；B 品類 | A | 同品類的不同品號貼標位置可能不同；品類層共用說明可日後再加 |
| D19 * | DEV 清空前要確認的三件事 | (1) 那張「智慧遙控連續供墨印表機」`IC0220261102001` 是否可刪；(2) `ZTJ-`、`ZTK-` 劇本保留資料是否可清；(3) 廠商 `test`、`ZTJ-MOMO`、`ZTK-MOMO` 是否保留 | (1) 可刪；(2) 可清，劇本會自行重建；(3) 保留廠商（請款單 3 筆明細可能連到，不連鎖刪請款資料）；`ZTU-*` 水電廠商絕不動 | 保留劇本入口與已有請款資料，風險最小；若採購單有請款連結，清空腳本要停下來問 |
| D20 | 「轉移單」->「設備轉移單」範圍 | A 全改（畫面、API TS 訊息、DB 訊息）；B 畫面＋Vue 內文＋TS 訊息改，DB 訊息下一次遷移順帶 | B | DB 訊息改要新遷移＋補丁；e2e 多處以子字串比對（`G10.transfers`、`G10.journey-transfer`、`G27.journey-transfer-follow`、`G06.equipment`、`G08.facilities`），分步較易檢查；改字時同步改 `tests/unit/G07/import-duplicates.test.ts` 精確比對 |
| D21 | 「庫存管理」選單權限碼與備援開關 | A 拿掉 `inventory_transfer.*` 並不鎖定備援；B 鎖定不得切回舊版 | A | 修掉「看得到選單卻進不了頁面」；與其他新版頁一致可切回 |
| D22 | 舊 `ga_ws_import_assets`（Excel 匯入）怎麼處理 | A 全部拒收提示改用期初建檔；B 整支 DROP | A（M4），批次 3 再刪 | 設備分支已被批次 1 擋掉，設施併入後也沒用 |
| D23 | 相容性方向與保留範圍 | A 只保留 `PART`（主設備品號 -> 適用耗材品號）；B 另保留 `EQUIPMENT`（某台設備卡對應零件） | A | 目前沒有任何下游流程（採購、維修、需求單）用相容性；`EQUIPMENT`、`FACILITY` 目標型別沒人用 |
| D24 | 設備清冊篩品類／管理分類的做法 | A join 品號到品類；B 設備卡加冗餘欄位 | A（跟 `property.ts` 一致） | 不用維護冗餘欄位與同步 |
| D25 | 設施原有的 `last_renovated_at` | A 放 `specs.last_renovated_at`；B 設備卡加欄位 | A | 設施 0 筆，欄位只是少數使用；不為它改表結構 |
| D26 | `IN_STOCK` 狀態 | A 新增；B 重用 `SPARE` | A | `SPARE` 已代表盤點發現的備品／閒置，兩者語意不同 |
| D27 | 正式區套用時機 | A 112–119 一次全套；B 分段 | A，且須在 DEV 劇本全過之後，由使用者逐次同意；套用前先各補丁前置唯讀查核（筆數為 0 才繼續），112–117 與 118 之間先備份 | 正式區無真資料，一次套可避免中間態；但每號都有 verify，任何一步失敗就停 |
| D28 | 正式區 `ga_asset_code_sequences` 約 2 筆測試流水 | 清理步驟處理（補丁 118／119） | 同意 | 由清理步驟統一處理，不必另外補丁 |

---

## 5. 細部流程補充

### 5.1 卡號與取號（M1）

- 格式：`品類碼(4 碼大寫)＋YYYYMMDD＋流水 3 碼`，例 `MONI20261206001`。
- `ga_next_card_no`：`pg_advisory_xact_lock(hashtextextended('ga_card:'||code||date,0))`；掃 `ga_equipment` 找 `asset_code ~ ('^'||code||to_char(date,'YYYYMMDD')||'[0-9]{3}$')` 的目前最大值；`INSERT … ON CONFLICT DO UPDATE SET last_value = GREATEST(last_value+1, existing_max+1)`；超過 999 報錯。日期取台北日 `(now() AT TIME ZONE 'Asia/Taipei')::date`。
- 唯一索引 `uq_ga_equipment_asset_code_active`（`upper(btrim(asset_code))`、未刪）不用改。
- `ga_validate_equipment`：先讀品類旗標；`part_id` 為空時略過分類檢查（本批維持沒卡號，批次 3 加「新設備必有品號」關卡）。

### 5.2 入庫即建卡行為表（M2）

| 品項 | 條件 | 驗收結果 |
|---|---|---|
| 01、02、06、07 品類 | 一律 | 每件一張卡，掛倉庫位置，`IN_STOCK`，不入數量庫存；寫 `CARD_CREATED` |
| 03、04、05 品類 | 用 PO 原品項含稅單價對照列帳／列管門檻（20000／80000／2 年，存 `ga_workflow_settings`）；達標 | 同上；財產編號批次鍵 `PO_ITEM`、數量 = 原品項訂購數量，分批到貨與替代品共用同一批流水 |
| 03、04、05 品類 | 未達標 | 數量入庫（沿用 `ga_ws_inv_post('RECEIPT')`） |
| `NO_STOCK` | — | 不變 |
| `DIRECT_ASSET`（到貨直送門市） | 只許卡品項 | 卡直接掛門市、`ACTIVE`；非卡品項在 `ga_po_items_apply` 擋 `DIRECT_NOT_CARD` |

退回：門市退回走設備轉移單 `to_kind='WAREHOUSE'`，確認收貨時狀態轉 `IN_STOCK`，卡號與財產編號不變。

### 5.3 DEV 清空順序（M7，來自清理盤點）

盤點／交接／暫管／報廢 -> 轉移與事件（不可改刪的事件表只在同一交易內暫停觸發器並立刻恢復）-> 需求單與附件（`ga_resource_attachments` 只刪 EQUIPMENT／FACILITY／PART，不碰 `UTILITY_BILL` 13 筆與 `PURCHASE_INVOICE` 1 筆）-> 設備與設施（先把 `installed_in_equipment_id` 設 NULL）-> 採購鏈（先確認沒連到 `ga_payment_request_lines`、`ga_purchase_invoice_receipts`，有就停）-> 庫存 -> 料件 -> 型號 -> 財產編號殘留（`ga_property_batches` 190、`ga_property_import_batches` 7、`ga_property_serials` 歸零）與舊卡號流水 9 列 -> `ZTJ-HQ-WH`、`ZTK-HQ-WH` 位置（重建一個標準「總部中央倉」）。系統設定（`ga_item_*`、`ga_workflow_settings` 13 筆、廠商 7、買受人 28 等）筆數必須與快照相同。腳本預設 dry-run，可重跑，第二次每表為 0。

---

## 6. 風險與測試計畫

### 6.1 風險

| 風險 | 嚴重度 | 對策 |
|---|---|---|
| 函式整包重寫量大（約 40 個函式），可能蓋掉後來的守衛 | 高 | 以 DEV `pg_get_functiondef` 為基礎；每個函式先備份；md5 守衛；precheck 清單同步更新；地基組單一代理依序做 |
| `ga_validate_equipment` 是新舊共用入口 | 高 | 整支重寫但只依 `part_id` 分支；`part_id` 空時行為與現況一致（略過、不取號）；`GAB2.card-no.sql` 專測 |
| 全部 e2e 夾具依賴 `assertGaBaseline`、`seedEquipment` | 高 | G7 階段一最先完成（檢查點 C）；提供薄包裝過渡版本 |
| 多組同時跑整合與 e2e 會互踩 DEV 資料 | 中 | 主迴圈排時段；每組先單元測試過；沿用前綴與清理規則 |
| 12/04 守衛 `ga_ws_po_receive / dispatch` 被改 | 中 | D13 確認；md5 守衛接受舊版 |
| 歷史 `.verify.sql` 字串檢查在新版後會失敗 | 低 | 不改歷史檔，README 註明適用版本 |
| 舊版 Next 路由在 M8 後 500 | 中 | D2：M8 前先停用或刪除；M8 排最後 |
| DB 訊息「轉移單」未改（D20 選 B）造成 UI 用語不一致 | 低 | 登記為下一批順帶；e2e 斷言以前端為主 |
| 正式區筆數只引用規格，未實測 | 中 | 補丁前置查核：筆數不符就停；verify 檢查新函式存在、舊函式已不在、欄位已消失 |
| 兩份盤點對 `ga_ws_transfer_confirm_receive` 都要改 | 低 | 3.1 第 4 點由地基組決定單一最終版 |

### 6.2 測試計畫

1. 單元（每組自己跑，必須全綠才進整合）：新增 `tests/unit/GAB2/`（`sql-files`、`part-fields`、`card-rules`、`property-rules` 07 等價、登記頁面）。
2. 整合（打 DEV，輪流跑）：`GAB2.card-no.sql`、`GAB2.po-receive-card`、`GAB2.req-card-issue`、`GAB2.facility-07`、`GAB2.part-compat-api`，加第 3 節各組列出的受影響整合測試。
3. e2e 劇本（主要驗收）：
   - 既有：`G16.journey-equipment-purchase`、`G17.journey-part-replenish`、`G25.journey-printers`、`GAJ1`、`GAJ2`（新增盤點倉庫 `IN_STOCK` 卡案例）、`GAJ3`、`GAJ4`（涵蓋入庫建卡 -> 出庫轉卡 -> 退回）、`GAIMA.item-master-journey`、`GAC1`、`GAS2.printer-journey`（改寫）、`G45-e2e.journey-full-chain`、`G10.journey-onboarding`、`G10.journey-transfer`、`G27.journey-transfer-follow`。
   - 回歸：`G21.journey-vendor-chain`、`M9-GK1.ga-improve-b1-journey`、`GAIB1.journey-ui`。
4. **新增 GAC2 多角色劇本** `tests/e2e/GAC2.consolidation-batch2.e2e.spec.ts`（第二批整合驗收，取代 `GAS2.printer-journey` 與 `M9-GAJ.printer-journey` 的範圍）：
   - 角色：總務（ga 全權）、店長、倉管或總務助理（只有部分權限）、人資主管（唯讀，確認看不到寫入）。
   - 劇本：
     1. 總務在商品主檔設品類旗標（印表機品類要序號與保固）；建品號 EPSON 印表機（品牌、型號、保固月數 12、貼標位置說明＋範例圖）；建適用耗材（墨水）相容性。
     2. 總務開採購單：印表機（單價 8,500 含稅，02 或 04 看列帳／列管）、剪刀 10 把（02，單價 150）、影印紙（03，單價低）、HDMI 線兩批（A 批 300 元、B 批 25,000 元）。
     3. 驗收：印表機與剪刀建卡掛總部倉（狀態「庫存中」、卡號 `品類碼＋日期＋流水`、財產編號正確）；影印紙與 A 批 HDMI 只數量；B 批 HDMI 建卡並給財產編號；替代品號需填原因；超過 200 件被擋。
     4. 店長提需求單要印表機 2 台、剪刀 3 把、影印紙 5 包；總務出庫：卡品號只能選卡（數量出庫被擋 `USE_CARD_ISSUE`）、不足時只能出可用張數並出現「請走採購單」提示、影印紙數量出庫。
     5. 卡轉到門市後變 `ACTIVE`，店長在貼標待辦看到「貼標位置說明與範例圖」（來自品號）。
     6. 設施：總務以期初建檔新增 07 設施卡（招牌）；店長報修選到該卡（下拉標示「設施」）；盤點、轉移（可轉總部或倉庫，驗證 D10）、報廢整條跑通。
     7. 退回：店長用設備轉移單把一張卡退回倉庫，卡號與財產編號不變、狀態回「庫存中」、數量庫存不增加。
     8. 用語：全程介面看不到「設備分類」「型號」「架型」「料件分類」，轉移用語為「設備轉移單」。
     9. 全域選單「庫存管理」開啟新版頁籤。
     10. 結束清除所有資料（用前綴，如 `GAC2-`，沿用 `sweep` 規則）。
   - 劇本逐條先與使用者討論後再實作（比照既有劇本慣例；正式區劇本仍需另行授權，本批只在 DEV）。
5. parity／smoke：移除設施與型號、分類項目後的 `tests/parity/*`、`tests/smoke/*` 更新與重跑。
6. 最後：M8 DROP 後再整體回歸一次（單元 -> 整合 -> 上述 e2e -> 手冊重拍），並確認 `scripts/m9-coverage/markers.data.cjs` 不掛。

### 6.3 建議執行順序（給主迴圈排程）

1. 使用者回答標 * 的決定（D1–D7、D13、D19）。
2. 地基組做 M1 -> M6（含補丁草稿），檢查點 A／B。
3. G7 階段一夾具（檢查點 C）；同時 G1–G6 開工寫程式與單元測試。
4. 各組單元測試通過後，輪流跑整合與 e2e。
5. 清空（M7，要使用者核准）-> 重建示範資料 -> M8 DROP -> GAC2 與全回歸。
6. G7 階段二：手冊重拍、PDF。
7. 使用者同意後，逐號套用正式區補丁 112–119，各自跑 verify。


---

## 7. 使用者決定（2026-12-06 問卷 survey/ga_batch2，定稿）

問卷：https://claude.ai/artifact/WCSGBrcUNmdK6vJRHNqZth 。14 題中 13 題照建議，**只有 D10 不同**；其餘技術項（D6、D8、D13、D15、D16、D18 之外的 D20–D26、D28）照第 4 節建議。

| 編號 | 決定 |
|---|---|
| D1、D4、D5 | 設備分類、型號範本、舊料件分類（含 OPENING-EQUIP）本批刪除，集中在最後一支遷移（M8） |
| D3 | 舊設施三表本批停用（清資料＋禁止新增），批次 3 再 DROP |
| D2 | 舊版 Next：設備分類、範本、相容性、料件分類相關頁與 API 刪除；設施舊頁保留網址改顯示「已停用，請改用新版設施清冊」、API 回 410 |
| D9 | 設施卡沿用設備狀態（整修中＝TEMPORARILY_STOPPED） |
| **D10** | **保留「設施只能轉到門市」**（使用者補充：設施不太可能放回總部倉庫，頂多轉到其他門市使用）。做法：設備轉移單的目的地，若卡的品號屬管理分類 07，只能是門市（`to_kind='STORE'`）；DB 與 TS 兩層都擋，錯誤訊息白話（例如「設施只能轉到門市」）。入庫建卡掛倉庫、需求單出庫轉到門市不受此限（出庫不是設備轉移單）。M5 原計畫「移除 `ga_asset_transfers_facility_store_only`」改成「改寫為依 07 判斷」。GAC2 劇本第 6 步改驗：設施卡可轉到另一家門市、轉到倉庫或總部被擋 |
| D11 | facility.view/manage 保留，對應「只能看／管 07 設施卡」 |
| D7 | 品類勾「必填保固」時，品號必須填保固月數（品號層檢查） |
| D16 | 出庫有正式出庫單號（ga_card_issues／ga_card_issue_items），可列印簽收 |
| D12 | 已建卡的進貨本批不能作廢，「卡沒動過可作廢」排第三批 |
| D14 | 工單領料遇卡品號本批先擋，提示改用設備轉移單；第三批支援 |
| D17、D18 | 倉庫卡由總務貼標，轉到門市後未完成變店長待辦；貼標位置說明與範例圖放品號。D17 補充（2026-12-07 定案）：期初建檔的倉庫卡不出貼標待辦、入庫建卡會出 |
| D20 | 「設備轉移單」：畫面與後端 TS 訊息全改，DB 訊息下次遷移順便改 |
| D19 | DEV 清空：印表機卡 IC0220261102001、ZTJ／ZTK 劇本資料可清；廠商 test、ZTJ-MOMO、ZTK-MOMO 保留；ZTU-* 水電廠商、水電與請款資料絕不動 |
| D27 | 正式區補丁 109–111 與第二批補丁，等 DEV 全部劇本通過、使用者同意後一次套用 |

**正式區清理已完成（2026-12-06）**：印表機測試資料（含請款單 PY-20261129-001）已備份到 `m9-sql/backups/20261206_prod_printer_test_cleanup.backup.json` 並刪除，逐表驗證通過；正式區 `ga_asset_code_sequences`、`ga_equipment_categories`、`ga_equipment_templates` 現在都是 0 筆，`ga_part_categories` 只剩 OPENING-EQUIP 1 筆。**所以補丁 118（正式區清理）取消，原 M8 的補丁改編號為 118**；M8 補丁前置查核改成「上述各表為 0 筆、OPENING-EQUIP 未被引用」。


## 審查修正紀錄（2026-12-07，兩份審查後的修正代理）

- **追加補丁 117b**（DEV `20261207155000_ga_b2_review_fixes.sql`）：D11 設施權限落到資料庫（只能看／管 07）、序號放寬與預檢、卡品號 `ADJUST_IN` 護欄、選卡出庫冪等衝突、`CARD_NO_LIMIT` 白話訊息、驗收建卡預先取鎖、卡號前綴索引、07 品類名稱對齊規格。編號用 117b 的理由：118 已定為最後一支 M8，順序 116 → 117 → 117b → 118。
- **D17 倉庫卡貼標待辦的機制**（審查提問的回答）：沒有新增待辦表，沿用既有貼標狀態 `onboarding_status`。入庫建卡的倉庫卡預設 `NEEDS_EQUIPMENT_PHOTO`；總務（設備查看或管理）在 `ga_ws_onboarding_list` 看得到全部卡，所以倉庫卡由總務貼標；卡轉到門市後狀態不變，該店店長（`store_managers` 名單）在同一份待辦就看得到「還沒完成」的卡。期初建檔對「標籤規格 NONE 或沒有門市」的卡直接寫 `COMPLETED`（倉庫卡不出貼標待辦），與入庫建卡路徑不同；**2026-12-07 使用者已定案（照建議）**：期初建檔的倉庫卡維持「不出貼標待辦」（2,000 件大量匯入會一次灌爆待辦），入庫建卡維持會出。**【2026-12-10 使用者改決定，推翻此項】期初匯入的倉庫卡也要出貼標待辦**：規則改為標籤規格 NONE → COMPLETED；保管在庫存位置（倉庫）或有門市 → NEEDS_EQUIPMENT_PHOTO；總部使用單位等其餘 → COMPLETED。總務在 `ga_ws_onboarding_list` 看得到全部卡，轉到門市後店長也看得到。補丁 128（`m9-sql/128_ga_b2_opening_label_todo.sql`，DEV `20261210100000_ga_b2_opening_label_todo.sql`）以字串替換套用，不改 115／120 檔案。另確認庫存位置（倉庫）上的卡預設狀態為「庫存中」IN_STOCK：期初建檔（未填狀態且保管在庫存位置時自動 IN_STOCK）、入庫建卡、轉移到倉庫皆一致，DEV 實查 33 張倉庫卡全為 IN_STOCK，不需新遷移。
- **序號例外**（補進計畫）：品類要求序號時，庫存中（`IN_STOCK`，掛倉庫）的卡可先不填；離開倉庫轉門市或部門前必須補（轉移單建立、確認收到、選卡出庫都會預檢並回 `SERIAL_REQUIRED`）；報廢、停用不要求序號。
- **設施清冊**：新版只剩一個設施入口 `gaFacilities`（設施清冊），它就是設備清冊預帶管理分類 07 的篩選，不是另一套資料；手冊要寫明這點。
- **D11 權限範圍**：資料庫認 `facility.view／manage` 只對 07 卡（讀、改、轉移、取消、確認、預覽）；設施權限不再放行貼標待辦／複核、維修紀錄、掃描「看全部」這類整份設備範圍（TS 已同步收窄），這些仍需設備權限。
- **M8 前置**：`node scripts/check-ga-b2-m8-readiness.cjs`；parts／inventory API 已改用 `item_category_id` 與 `ga_item_categories`；舊 `app/general-affairs/equipment/page.tsx` 改為停用頁（`EquipmentManagementClient`、`EquipmentCreatePageClient`、`FacilitiesClient`、`FacilityCreatePageClient` 已無頁面使用，第三批刪除）。
