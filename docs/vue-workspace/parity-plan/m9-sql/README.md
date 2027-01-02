# M9 正式區 SQL 草稿

這個資料夾只放「草稿」，**尚未套用到正式區**。DEV 版在 `supabase/workspace-dev/`（含 `.rollback.sql`），不碰 `supabase/migrations/`。
上線前要轉成正式 migration，並由人確認後才能套用。

## 全部正式區執行順序總表（2026-11-24 審查後）

這是「整個正式區上線」的唯一順序依據：把既有 m2～m8、w03 草稿與 m9 新草稿排在一起。每一步先看「性質」：**唯讀** = 只有 SELECT；**新增** = 只建立新物件、不動既有資料；**新增＋改既有** = 建立新物件，同時覆蓋既有函式／約束／政策，或函式日後會改寫人員資料；**改既有資料** = 會改既有資料、函式或政策。所有 SQL 都由人在正式區 SQL Editor 單獨貼上執行，不由程式自動跑；m9 每份主檔都可重複執行。

順序規則（資料庫相依，不能換）：

- 55 → 90 → 50：55 與 90 都會替換 `update_inspection_bonus_total`，要先 55、再 90（評級改讀 snapshot）；50 的儲存函式會讀 90 建立的設定版本表。檔名序號是依 DEV 時間編的，**實際順序以本表為準**。
- `docs/inspection-gps-exemption-prod.sql` → 50 → 96：96 替換 50 的 `workspace_save_inspection` 讓新版能寫 `gps_exempt`（巡店定位例外）；前置檢查會確認舊版的欄位、函式與兩個 trigger 已在。**96 之後不要重跑 50。**
- 20 → 60：60 要改寫 20 建立的 `workspace_save_task_template`。
- m2 步驟 A → 15：15 開頭檢查 `store_employees.newbie_level` 必須已存在。
- 06（步驟 18）→ 07（步驟 38）→ 督導日誌軟刪除（步驟 39）→ 語音 AI（步驟 40）：07 的前置檢查要求 7 個督導日誌權限碼已由 06 建立；39 與 40 依賴 07 建的資料表（語音 AI 有外鍵參照 supervisor_management_records，所以還原時要先還原語音 AI 再還原 07）。
- 08（步驟 43，QR 作廢觸發器）要在總務第 2 批之前；它刻意不含舊版的回填 UPDATE，先跑 08 的 .preview.sql 看待回填筆數，由老闆決定要不要另外回填。
- 09（步驟 44，舊版庫存與附件補漏）要在總務第 2 批「設施上線貼標」（步驟 48，m7m8 22）之前：22 開頭有 md5 守衛，要求 ga_resource_attachment_can_manage 的內容 md5 = 41a29efc4e62b01a7ce8f7d0fce9eead，也就是 09 建立的版本；正式區現在是更舊的版本，不先做 09，22 會自己中止。庫存過帳函式的 ON CONFLICT 修正也要在總務第 3 批庫存過帳（步驟 54）實際使用之前完成，所以放在總務階段開頭、第 1 批之前。09 重跑時若函式已含後面步驟（22、水電帳單、附件類型）的內容會略過，不會蓋掉它們。
- **2026-11-25 正式區實際執行紀錄（agent 依操作頁執行）**：步驟 18～90、授權步驟、pg_cron 與回舊版開關都已完成；步驟 66（工單權限收緊）依老闆決定跳過、步驟 88（活動改回啟用）選用未做。順序調整：**m7m8 42（廠商 13 欄，步驟 68）提前到總務第 4 批之前**，因為正式區從沒套用舊版 20260724092830（廠商欄位），第 4 批預覽與採購單函式需要 payment_terms 等欄位，41 預覽又需要第 4 批的表，所以 42 改為人工檢查前置（廠商 0 筆、分類／區域 code 無重複、7 個權限碼在）後先套。執行中修正的草稿錯誤：65.backup 最後的筆數對照在表不存在時會整句報錯（改用 query_to_xml 動態查）；26 預覽與 30 的 md5 守衛容許函式本文是 CRLF 換行（正式區 ga_validate_equipment 內容相同、只差換行）；41 預覽第 10 區附件函式結尾比對式少了反斜線（永遠顯示不符）；65.verify、70.verify 的 r.is_active 判斷會誤中 ur.is_active，改成正規式。另外：步驟 34 的預期「00d 的 55 筆不一致應明顯下降」不成立——80 套用本身不重算任何月份，55 筆維持（38 筆在已確認月份、1 筆在已送審、17 筆在草稿月份，等新版重算該店該月時才會更正）；步驟 75（廠商權限收緊）與 66 一樣只新增 p1e_ 政策、舊的「有服務中心入口即可讀寫」政策仍在，正式區目前只有 admin 有入口，所以實際沒有變化。
- 00b、00c、00d（步驟 15、16、17）是唯讀檢查，可以隨時重跑。**07、08、09（步驟 38、43、44）都做完後**再各跑一次，預期結果：00b 只剩選用的 pg_cron（pg_cron 啟用後就是全齊）；00c 的督導日誌（5 支）與 QR 作廢（1 支）整支沒套用的項目消失；00d 的 missing 從 18 項降到只剩 4 項（維修回報 p1e_ 政策 1 項，正式區是全開政策、不屬漏套用，待老闆決定；總務角色矩陣授權 3 項，由權限勾選頁與授權步驟決定），庫存 6 項、附件 2 項、督導日誌 6 項都應消失。00d 是 00c 的補充：00c 只能確認物件存在，查不出「只改函式內容、授權、約束、資料」的 32 支舊版 migration 有沒有套用，00d 對這些逐支挑記號比對；結果的 missing 裡 superseded_by 是 null 的項目才是真的沒套用，有寫 superseded_by 的是後面步驟會蓋掉、缺了無妨。
- 10、15、30、65 → 80：80 的前置檢查會逐一確認；65 在執行調店確認／更正時又會呼叫 80 的名冊重算，所以 65 與 80 要在 API 切到新版前一起套完。重跑 30 會把 `workspace_apply_due_promotions` 蓋回簡化版，重跑後要再跑一次 80。
- 備份檔緊貼著主檔前一刻執行（30、60、65、80 各有 `.backup.sql`；備份表名稱不同，不會互相覆蓋）。預覽檔（`.preview.sql`）同樣在套用前看。
- 還原順序與套用順序相反：80 → 65 → 30 → 15 → 50 → 90 → 55 → 60 → 20 → 40 → 70 → 10 → 備援開關。

| 步驟 | 檔案 | 做什麼 | 性質 | 需備份 | 對應 rollback | 對應 verify／預覽 |
|---|---|---|---|---|---|---|
| **階段 0　上線前唯讀檢查（只有 SELECT，可全部先跑）** | | | | | | |
| 1 | `m9-sql/05_legacy_covered_check.verify.sql` | DEV 有、但由舊版 migration 涵蓋的項目（盤點版本欄位、處方箋月報、獎金欄位、年度行事曆、組織表、權限碼、has_permission 語意）正式區是否都在 | 唯讀 | 否 | - | 本身就是檢查 |
| 2 | `m2-sql/check_position_mismatch.sql` | 員工主檔職位和最新升職異動不一致的名單 | 唯讀 | 否 | - | - |
| 3 | `m3-sql/compare_task_proxy_access.sql` | 開啟他人任務：舊版可、新版不可的人 | 唯讀 | 否 | - | - |
| 4 | `m3-sql/grant_task_view_archived_A_preview.sql` | 哪些主管缺 task.view_archived | 唯讀 | 否 | - | - |
| 5 | `m3-sql/grant_task_manage_A_preview.sql` | 要補 task.manage 的名單預覽（先在檔內填名單） | 唯讀 | 否 | - | - |
| 6 | `m4-sql/w17_A_preview.sql` | 改善回補函式現況與 UTC 少算一天筆數 | 唯讀 | 否 | - | - |
| 7 | `m4-sql/w18_A_preview.sql` | 評級對照與寫死值是否相同、範本總分 | 唯讀 | 否 | - | - |
| 8 | `m4-sql/w17_D_reporter_diff.sql` | 舊版能回報改善、新版不能的人 | 唯讀 | 否 | - | - |
| 9 | `m5-sql/` 15 份：w19_q1、w19_q2_inactive、w19_q4、w19_q5、w20_q7_entry_audit、w20_q7_buttons_preview、w21_q9、w21_q10_q11、p06_q12_q13_q14、w22_q15、w23_calendar_permission_holders、w23_calendar_schema_probe、w23_q21、w24、p06_q15 | 活動排程、活動檢視入口、部門入口、使用者與角色、註冊、年度行事曆與 Google 同步的上線前名單 | 唯讀 | 否 | - | - |
| 10 | `m6-sql/inventory-perm-check.sql` | 盤點各權限持有人數、上線後會失去匯入或刪除的人 | 唯讀 | 否 | - | - |
| 11 | `m7m8-sql/00-readiness-check.sql` | 總務上線準備度（資料表、RLS、函式、儲存空間） | 唯讀 | 否 | - | - |
| 12 | `m7m8-sql/11-g01-preview-before-apply.sql` | 第 1 批套用前現況 | 唯讀 | 否 | - | - |
| 13 | `m7m8-sql/12-g02-disabled-categories-with-active-items.sql` | 已停用但底下仍有啟用項目的分類名單 | 唯讀 | 否 | - | - |
| 14 | `m7m8-sql/13-g03-parts-stock-and-duplicates.sql` | 料件庫存與完全重複名單 | 唯讀 | 否 | - | - |
| 15 | `m9-sql/00b_prod_object_presence.readonly.sql` | 正式區「新版依賴、但步驟自己不會建」的 239 個物件逐一確認有沒有（缺什麼列什麼；pg_cron 為選用）。2026-11-25 老闆已跑過一次，缺 9 項，缺的由 38、43 補建與 pg_cron 啟用步驟處理 | 唯讀 | 否 | - | 本身就是檢查（結果貼回給 Claude） |
| 16 | `m9-sql/00c_prod_legacy_migration_coverage.readonly.sql` | 舊版 supabase/migrations 每一支 migration 建立的東西，正式區有沒有（依 migration 彙總「整支沒套用」或「只缺一部分」） | 唯讀 | 否 | - | 本身就是檢查（結果貼回給 Claude） |
| 17 | `m9-sql/00d_prod_legacy_content_markers.readonly.sql` | 00c 查不出的 32 支舊版 migration（只改函式內容、授權、約束、資料）逐支挑 1～3 個「套用後才會成立」的記號，比對正式區現況（函式內容、EXECUTE 授權、約束、欄位型別與註解、權限授與、種子資料）；缺的標明會被哪個後續步驟蓋掉。純資料修補（20261005120000）無法以唯讀判斷，改列還會被它改動的筆數 | 唯讀 | 否 | - | 本身就是檢查（結果貼回給 Claude） |
| **階段 1　M9 資料庫草稿（工作台新版 RPC）** | | | | | | |
| 18 | `m9-sql/06_missing_permission_codes.sql` | 補建 11 個權限碼（只建立、不授權）：inventory.result_analysis.delete、supervisor.management_log.* 6 碼、supervisor.management_category.manage、activity.support_request.edit、monthly.allowance.view_support_hours、store.clinic_selfpay.mapping.manage。正式區 permissions 表沒有、也沒有其他步驟會建；放在所有授權步驟之前。督導日誌 7 碼對應的資料表由步驟 38（07）補建 | 新增 | 否 | .rollback.sql（只刪本檔建立且沒有任何角色授權的碼） | .verify.sql |
| 19 | `m9-sql/20261123150000_m9_page_fallbacks.sql` | 逐頁「回舊版」備援開關（2 表＋1 函式）。緊接在權限碼補建之後套用，之後任何一頁出問題都能單頁切回舊版 | 新增 | 否 | .rollback.sql（會連稽核紀錄一起刪，要留請先備份稽核表） | .verify.sql（審查時補） |
| 20 | `m2-sql/backfill_employee_stage_A_add_column.sql` | store_employees 加「階段」欄位 newbie_level（可為空） | 新增 | 否 | 無檔（欄位可為空、留著無害；要移除請人工 DROP COLUMN） | 15 的前置檢查會確認欄位存在 |
| 21 | `m2-sql/backfill_employee_stage_B_preview.sql` | 回填階段的預覽 | 唯讀 | 否 | - | - |
| 22 | `m2-sql/backfill_employee_stage_C_backfill.sql` | 依升職異動回填員工階段（只填空值；與 65 的 F 段相同，二擇一即可） | 改既有資料 | 建議（先存 store_employees；可共用 65.backup.sql） | 交易內先 ROLLBACK；COMMIT 後用備份還原 newbie_level | 重跑步驟 B，待回填應為 0 |
| 23 | `m9-sql/10_organization_department.sql` | 組織與部門職掌：2 防重送表＋6 函式 | 新增 | 否 | .rollback.sql | .verify.sql |
| 24 | `m9-sql/70_stores_managers_supervisors.sql` | 門市／店長／督導：5 個 store.store.* 權限碼（只建立、不授權）、1 表、6 函式、停用門市讀取政策 | 新增 | 否 | .rollback.sql（不刪權限碼） | .verify.sql |
| 25 | `m9-sql/40_campaign_version_and_ops.sql` | 活動版本與營運：campaigns 加 2 欄＋版本觸發器、1 表、3 函式、私有 bucket | 新增 | 否 | .rollback.sql（刪欄位前自動備份兩欄；bucket 不用 SQL 刪） | .verify.sql |
| 26 | `m9-sql/20_task_core.sql` | 任務核心：版本欄位／觸發器、5 收據表、5 函式 | 新增 | 否（只加預設 0 的欄位） | .rollback.sql（若已套用 60，先還原 60） | .verify.sql |
| 27 | `m9-sql/60_task_delete_and_proxy.sql` | 任務刪除、協作代理、逐動作代理；字串替換 20 的 workspace_save_task_template（支援人員） | 新增＋改既有 | 是：.backup.sql（備份被改寫函式原文） | .rollback.sql（先把稽核與代做標記複製到備份表） | .verify.sql（前置：20） |
| 28 | `m9-sql/55_improvements_bonus.sql` | 改善加分：替換 5 個函式、重建 5 個觸發器（台灣日期、逾期回補 0、先鎖單、NUMERIC） | 新增＋改既有 | 是：檔內自動備份到 m9_improvements_backup | .rollback.sql（依備份還原） | .verify.sql。取代 m4 w17_B，二擇一 |
| 29 | `m9-sql/90_inspection_settings_grade_snapshot.sql` | 巡店設定版本表、評級門檻 snapshot、替換 update_inspection_bonus_total、回補既有已完成單的 snapshot | 新增＋改既有 | 是：檔內步驟 0 自動備份 | .rollback.sql（優先依備份還原函式；snapshot 會消失） | .verify.sql。取代 m4 w18_B；必須在 55 之後、50 之前 |
| 30 | `m9-sql/50_inspection_write_core.sql` | 巡店寫入核心：inspection_masters／results 加欄位、版本觸發器、workspace_save_inspection | 新增 | 選用（檔頭有備份 SQL） | .rollback.sql（欄位保留；刪欄位的備份與 DROP 以註解提供） | .verify.sql（前置：90） |
| 31 | `m9-sql/15_employee_management.sql` | 員工（生日匯入、新增、編輯、匯入、員編規則、月份需重新確認）：5 表、13 函式、2 個 INSERT 觸發器 | 新增＋改既有 | 否（但先看預覽） | .rollback.sql（空表才刪、共用函式被引用就保留） | .preview.sql（套用前）＋.verify.sql。前置：m2 步驟 A |
| 32 | `m9-sql/30_store_promotions_queue.sql` | 門市升遷申請與生效佇列：2 表、函式、觸發器、pg_cron 排程（有裝才建） | 新增＋改既有 | 是：.backup.sql（3 張人員表整張複製） | .rollback.sql（人員資料用備份手動還原） | .preview.sql（套用前）＋.verify.sql |
| 33 | `m9-sql/65_transfer_confirm_correct_batch.sql` | 調店確認／更正：申請表補欄位、newbie_level、確認紀錄表、更正紀錄表、3 函式、階段回填 | 新增＋改既有 | 是：.backup.sql（整列 jsonb，不覆蓋舊備份） | .rollback.sql（空表才刪；階段欄位依備份還原） | .verify.sql。執行確認／更正時需要 80 的函式 |
| 34 | `m9-sql/80_movement_batch_monthly_roster.sql` | 異動批次與每月人員狀態：月結工具、異動批次、名冊重算（單一真相）、修改刪除異動、名冊頁 RPC；放寬 valid_movement_type | 新增＋改既有 | 是：.backup.sql（4 張人員表＋函式／約束原文） | .rollback.sql（有資料的表與欄位不硬刪） | .preview.sql（套用前現況＋套用後必還原預覽）＋.verify.sql。前置：10、15、30、65 |
| **階段 2　M6（客務／商品／督導日誌／語音）與 W03 處方箋** | | | | | | |
| 35 | `m6-sql/20261121100000_m6_relationship_sales_import.sql` | 關係會員銷售匯入函式（內容相同的明細自動略過） | 新增 | 否 | .rollback.sql | m6 README 注意事項 |
| 36 | `m6-sql/20261122100000_m6_products_master_logs.sql` | 商品主檔操作紀錄表 | 新增 | 否 | .rollback.sql | 同上 |
| 37 | `m6-sql/20261122110000_m6_stockout_rpc.sql` | 缺貨回覆、刪除回報 2 函式 | 新增 | 否 | .rollback.sql | 同上 |
| 38 | `m9-sql/07_legacy_supervisor_management.sql` | 補建舊版督導管理日誌整組（5 支舊 migration 的最終狀態）：6 張表、14 個 supervisor_management_* 函式、5 個驗證觸發器、RLS 政策與 grant。正式區 00b 查出整組沒套用；不建權限碼（步驟 18 的 06 已建）、不授權任何角色。前置：舊版 current_user_has_permission(varchar)、store_managers 等舊表；放在 06 權限碼之後、督導日誌軟刪除與語音 AI 之前 | 新增 | 否（只新增物件，無資料） | .rollback.sql（只有 6 張表都是空的才刪；已套用語音 AI 要先還原語音） | .verify.sql |
| 39 | `m6-sql/20261122130000_m6_supervisor_log_rpc.sql` | 督導日誌軟刪除函式（以呼叫者身分執行，授權 authenticated、service_role） | 新增 | 否 | .rollback.sql | 同上；前置：4 支舊 migration |
| 40 | `m6-sql/20261122133000_m6_voice_ai.sql` | 語音／AI：5 表＋函式（每月上限預設 30 美元） | 新增 | 否 | .rollback.sql | 同上 |
| 41 | `m6-sql/20261123140000_m6_clinic_selfpay_bucket.sql` | 自費診所截圖私有 bucket（同名桶會被改回私有、10MB） | 新增＋改既有 | 先確認既有桶是否私有 | .rollback.sql（注意：用 SQL 刪 bucket 可能被 Storage 保護觸發器擋下，需改走 Dashboard） | 檔尾內建檢查 |
| 42 | `w03-rx-sql/01-prescription-aliases.sql` | 處方箋門市簡稱對照表＋整批匯入函式 | 新增 | 否 | 01-prescription-aliases-rollback.sql | README 套用順序（先套用再部署新版） |
| **階段 3　M7／M8 總務（依該 README 的批次順序；每批先跑預覽，撤回順序相反）** | | | | | | |
| 43 | `m9-sql/08_legacy_qr_revoke_trigger.sql` | 補建舊版「設備報廢／設施退役／刪除時自動作廢 QR」：1 個函式、2 個觸發器（trg_ga_equipment_qr_auto_revoke、trg_ga_facilities_qr_auto_revoke）。刻意不含舊版的回填 UPDATE（會改既有資料），先看預覽再由老闆決定。前置：ga_equipment／ga_facilities 的 status、deleted_at、qr_token_revoked_at 三欄 | 新增 | 否（只新增函式與觸發器） | .rollback.sql | .preview.sql（套用前，看待回填筆數）＋.verify.sql |
| 44 | `m9-sql/09_legacy_inventory_maintenance_attachment.sql` | 補舊版庫存與附件 4 組漏套用（00d 發現、沒有任何步驟會補）：①刪除庫存位置時下層明細原因（20260722055852）；②庫存過帳函式 ON CONFLICT 歧義（20260722094917，不修的話總務第 3 批過帳建第一筆餘額就報錯）；③庫存交易序號與取號、過帳函式的授權收回（20260722091526、20260722092849）；④附件管理判斷函式換成舊版最終版（20260826042500；總務第 2 批（步驟 48，22-b2-onboarding）開頭有 md5 守衛要求這個版本，沒做這步 22 會自己中止）。只改函式與授權，不碰資料、不碰 RLS 政策、不建也不授權權限碼；重跑時若函式已含後面步驟的內容會略過，不會蓋掉。**刻意不補**維修回報 20260727021000 的 p1e_maintenance_requests_read：正式區 maintenance_* 七張表是更早的全開政策（登入者皆可讀寫），改成 p1e_ 政策組會讓沒有總務權限碼的人立刻讀不到，要和授權一起由老闆決定。前置：庫存、設備、設施、需求單、維修回報等舊表（缺就中止） | 改既有資料 | 否（只改函式與授權；正式區現況原文在 .rollback.sql） | .rollback.sql（附件管理判斷只在仍是 09 的版本時才還原；已被後面步驟改過會中止） | .verify.sql |
| 45 | `m7m8-sql/10-g01-catalog-rules.sql` | 第 1 批：11 個 ga_ws_ 函式 | 新增 | 否 | 10-g01-catalog-rules-rollback.sql | 11 預覽＋00 準備度 |
| 46 | `m7m8-sql/20-b2-preview-before-apply.sql` | 第 2 批套用前預覽 | 唯讀 | 否 | - | - |
| 47 | `m7m8-sql/21-b2-asset-events-transfers.sql` | 第 2 批：異動紀錄、轉移單、明細（3 表、1 序號、函式） | 新增 | 否 | 21-…-rollback.sql | 20 預覽 |
| 48 | `m7m8-sql/22-b2-onboarding.sql` | 第 2 批：設施加 6 欄、重定義 1 函式（上線貼標） | 新增＋改既有 | 是（函式原文） | 22-…-rollback.sql | 20 預覽 |
| 49 | `m7m8-sql/23-b2-import-history.sql` | 第 2 批：Excel 匯入批次表與函式 | 新增 | 否 | 23-…-rollback.sql | 20 預覽 |
| 50 | `m7m8-sql/24-b9-block-terminal-with-open-transfer.sql` | 第 2 批：進行中轉移單時擋報廢（1 函式、2 觸發器） | 新增 | 否 | 24-…-rollback.sql | 20 預覽 |
| 51 | `m7m8-sql/25-b6-history-current-store.sql` | 第 2 批：重新定義 2 個函式（簽章不變） | 改既有資料 | 是（函式原文） | 25-…-rollback.sql | 20 預覽 |
| 52 | `m7m8-sql/26-b3-preview-before-apply.sql` | 第 3 批套用前預覽 | 唯讀 | 否 | - | - |
| 53 | `m7m8-sql/27-b3-inventory-rules.sql` | 第 3 批：庫存位置規則函式與觸發器 | 新增 | 否 | 27-…-rollback.sql | 26 預覽 |
| 54 | `m7m8-sql/28-b3-inventory-post.sql` | 第 3 批：過帳 4 函式 | 新增 | 否 | 28-…-rollback.sql | 26 預覽 |
| 55 | `m7m8-sql/29-b3-inventory-transfers.sql` | 第 3 批：調撥（單據加欄、2 表、8 函式） | 新增 | 否 | 29-…-rollback.sql（會刪調撥資料） | 26 預覽 |
| 56 | `m7m8-sql/30-b3-category-keep-inactive.sql` | 第 3 批：重新定義 2 個既有函式 | 改既有資料 | 是（函式原文） | 30-…-rollback.sql | 26 預覽 |
| 57 | `m7m8-sql/31-b4-preview-before-apply.sql` | 第 4 批套用前預覽 | 唯讀 | 否 | - | - |
| 58 | `m7m8-sql/32-b4-request-rules.sql` | 第 4 批：2 表、9 欄；覆蓋既有函式（32 與 33 必須連續套用） | 新增＋改既有 | 是（pg_get_functiondef 備份 4 個被覆蓋函式） | 32-…-rollback.sql | 31 預覽 |
| 59 | `m7m8-sql/33-b4-purchase-orders.sql` | 第 4 批：採購單、核准、11 函式、1 權限碼（只建立、不授權） | 新增 | 同 32 | 33-…-rollback.sql | 31 預覽 |
| 60 | `m7m8-sql/34-b4-receipt-dispatch.sql` | 第 4 批：到貨驗入與配發（4 表、欄位、函式；覆蓋 1 舊函式） | 新增＋改既有 | 是（函式原文） | 34-…-rollback.sql | 31 預覽 |
| 61 | `m7m8-sql/35-b4-asset-transfer-follow.sql` | 第 4 批：資產移轉搬單（1 表、4 函式；覆蓋 2 函式） | 新增＋改既有 | 是（函式原文） | 35-…-rollback.sql | 31 預覽 |
| 62 | `m7m8-sql/36-b5-preview-before-apply.sql` | 第 5 批套用前預覽（第 6、7 區名單要看） | 唯讀 | 否 | - | - |
| 63 | `m7m8-sql/37-b5-work-order-rules.sql` | 第 5 批：工單規則函式（不改表） | 新增 | 否 | 37-…-rollback.sql | 36 預覽 |
| 64 | `m7m8-sql/38-b5-request-supplement-sync.sql` | 第 5 批：覆蓋第 4 批 2 函式（檔頭有 md5 守衛） | 改既有資料 | 是（函式原文） | 38-…-rollback.sql | 36 預覽 |
| 65 | `m7m8-sql/39-b5-work-order-parts.sql` | 第 5 批：領用料件 1 函式 | 新增 | 否 | 39-…-rollback.sql | 36 預覽 |
| 66 | `m7m8-sql/40-b5-work-order-rls.sql` | 第 5 批：收緊 3 條 RLS 政策（驗收並補授權後才執行）。**正式區現況注意（2026-11-25 唯讀查證）**：正式區維修表的政策是更早的全開版（maintenance_requests_read／maintenance_requests_write，登入者皆可讀寫，沒有 p1e_ 前綴），這份只新增 p1e_ 的 update／delete／updates_write 政策，全開的 _write 政策仍在（政策是 OR 關係），所以**這步在正式區不會真的收緊**；要真的收緊，需另做「先授權、再撤掉全開政策」的一份，待老闆決定 | 改既有資料 | 是（先存三條政策現況） | 40-…-rollback.sql | 36 預覽第 6、7 區 |
| 67 | `m7m8-sql/41-b6-preview-before-apply.sql` | 第 6 批套用前預覽 | 唯讀 | 否 | - | - |
| 68 | `m7m8-sql/42-b6-vendor-columns.sql` | 第 6 批：廠商欄位與固定資料（既有廠商 contract_required 一次性改 false） | 新增＋改既有 | 建議（先備份 ga_vendors） | 42-…-rollback.sql | 41 預覽 |
| 69 | `m7m8-sql/44-b6-vendor-functions.sql` | 第 6 批：廠商相關函式（不改表） | 新增 | 否 | 44-…-rollback.sql | 41 預覽 |
| 70 | `m7m8-sql/48-b6-vendor-tax-unique.sql` | 第 6 批：統編唯一索引（有重複會中止） | 新增 | 否 | 48-…-rollback.sql | 41 第 3 區重複須為 0 |
| 71 | `m7m8-sql/47-b6-work-order-vendor-check.sql` | 第 6 批：覆蓋第 5 批 1 個內部函式 | 改既有資料 | 是（函式原文） | 47-…-rollback.sql | 41 預覽 |
| 72 | `m7m8-sql/45-b6-utility-bills.sql` | 第 6 批：水電帳單欄位／索引、改 1 條讀取政策 | 新增＋改既有 | 是（先存 41 第 10 區政策） | 45-…-rollback.sql | 41 預覽 |
| 73 | `m7m8-sql/46-b6-stats-home.sql` | 第 6 批：績效、首頁徽章；文字替換 ga_ws_po_list | 新增＋改既有 | 是（函式原文） | 46-…-rollback.sql | 41 預覽 |
| 74 | `m7m8-sql/49-b6-perf-inline-predicates.sql` | 第 6 批：8 個述詞函式移除 search_path 設定（效能） | 改既有資料 | 否（rollback 設回原值） | 49-…-rollback.sql | 41 預覽 |
| 75 | `m7m8-sql/43-b6-vendor-rls.sql` | 第 6 批：改 3 張表 RLS（最後套用；名單確認前不得套用） | 改既有資料 | 是（先存第 5 區政策） | 43-…-rollback.sql | 41 預覽第 6、7、8 區 |
| 76 | `m7m8-sql/50-b45-preview-before-apply.sql` | 第 4.5 批套用前預覽（沒有 rollback） | 唯讀 | 否 | - | - |
| 77 | `m7m8-sql/51-b45-receipt-voucher.sql` | 第 4.5 批：進貨明細回填未稅金額＋觸發器 | 改既有資料 | 是：zz_bak_b45_receipts／receipt_items（README 有 SQL） | 51-…-rollback.sql | 50 預覽第 2 區 |
| 78 | `m7m8-sql/52-b45-payment-requests.sql` | 第 4.5 批：請款單 3 表、取號函式、1 筆設定 | 新增 | 否 | 52-…-rollback.sql（會刪請款資料） | 50 預覽 |
| 79 | `m7m8-sql/53-b45-vendor-bank.sql` | 第 4.5 批：廠商銀行 4 欄 | 新增 | 否 | 53-…-rollback.sql | 50 預覽 |
| 80 | `m7m8-sql/54-b45-attachment-types.sql` | 第 4.5 批：重建 CHECK、改 2 個共用附件函式 | 改既有資料 | 是（先存 50 第 3 區兩函式全文） | 54-…-rollback.sql | 50 預覽 |
| 81 | `m7m8-sql/55-b45-permissions.sql` | 第 4.5 批：2 個權限碼（只建立、不授權） | 新增 | 否 | 55-…-rollback.sql | 50 預覽第 9 區 |
| 82 | `m7m8-sql/56-b45-functions.sql` | 第 4.5 批：函式（不動資料） | 新增＋改既有 | 否（DEV 已逐字比對） | 56-…-rollback.sql | 50 預覽 |
| 83 | `m7m8-sql/57-b45-analysis.sql` | 第 4.5 批：待請款／分析，文字替換 6 函式 | 新增＋改既有 | 否（rollback 反向替換） | 57-…-rollback.sql | 50 預覽 |
| 84 | `m7m8-sql/58-b45-receipt-void.sql` | 第 4.5 批：作廢進貨（欄位、唯一索引、函式、替換 2 個第 4 批函式） | 新增＋改既有 | 否（rollback 反向替換） | 58-…-rollback.sql | 50 預覽 |
| 85 | `m7m8-sql/59-b45f-vendor-bank-log.sql` | 第 4.5 批追加：廠商銀行異動紀錄（只新增不可改刪） | 新增 | 否 | 59-…-rollback.sql | 50 預覽 |
| 86 | `m7m8-sql/60-b45f-pay-rules.sql` | 第 4.5 批追加：請款規則，文字替換 3 函式 | 改既有資料 | 否（rollback 反向替換） | 60-…-rollback.sql | 50 預覽 |
| 87 | `m7m8-sql/61-b45f-stale-draft.sql` | 第 4.5 批追加：草稿過期，文字替換 3 函式 | 改既有資料 | 否（rollback 反向替換） | 61-…-rollback.sql | 50 預覽 |
| **階段 4　選用／授權類（老闆決定後才做）與「不要執行」的舊草稿** | | | | | | |
| 88 | `m5-sql/w19_q2_B_reactivate.sql` | 把誤停用的活動改回啟用（選用，先填 id；BEGIN 開頭，要另外 COMMIT） | 改既有資料 | 是：檔內備份到 m5_w19_campaign_backup | m5-sql/w19_q2_C_rollback.sql | 檔內最後一段核對 |
| 89 | `m3-sql/grant_task_view_archived_B_grant.sql` | 補授權 task.view_archived（授權類；新規則是授權改用勾選頁，這份由老闆決定要不要用） | 改既有資料 | 是：檔內記錄新增的授權列 | grant_task_view_archived_C_rollback.sql | A 預覽 |
| 90 | `m3-sql/grant_task_manage_B_grant.sql` | 建立 task_proxy_manager 角色並加入名單（授權類，同上） | 改既有資料 | 是：m3_task_manage_grants | grant_task_manage_C_rollback.sql | A 預覽 |
| 91 | `m4-sql/w17_B_apply.sql` | 【不要執行】已被 m9 的 55 取代 | 改既有資料 | - | m4-sql/w17_C_rollback.sql | - |
| 92 | `m4-sql/w18_B_apply.sql` | 【不要執行】已被 m9 的 90 取代 | 改既有資料 | - | m4-sql/w18_C_rollback.sql | - |

合計 **92 步**（唯讀 24、新增 32、改既有資料 18、新增＋改既有 18）。其中階段 1～3 真正會寫入的有 63 步；階段 4 的 5 步是選用或「不要執行」。

---

以下是各組草稿的細節說明。

| 檔案 | 用途 | 對應項目 |
|---|---|---|
| `06_missing_permission_codes.sql` | 補建 11 個權限碼（只 INSERT `permissions`，已存在不動；不授權給任何角色）：`inventory.result_analysis.delete`；督導管理日誌 `supervisor.management_log.{view_own,view_team,create,update_own,follow_up,manage}` 與 `supervisor.management_category.manage`；`activity.support_request.edit`、`monthly.allowance.view_support_hours`、`store.clinic_selfpay.mapping.manage`。這些碼 DEV 有、新版程式會檢查，正式區 permissions 表沒有（2026-11-24 角色盤點），舊版 migration 雖有建但正式區沒套用，總表其他步驟也不會建。督導日誌這 7 碼在舊版與 `supervisor_management_*` 資料表同一支 migration 建立；正式區連資料表都沒有（00b 查出），已由新增的 `07_legacy_supervisor_management.sql`（步驟 38）整組補建，所以步驟 39（督導日誌軟刪除）不會再因缺資料表而報 Missing prerequisite，原本「報錯就停下」的提醒不再需要。 | 2026-11-24 角色盤點補漏 |
| `06_missing_permission_codes.rollback.sql` | 只刪「code 與 description 都和本檔相同、且沒有任何 role_permissions 參照」的碼 | 同上 |
| `06_missing_permission_codes.verify.sql` | 唯讀驗證（只有 SELECT）：11 碼逐一 ok（存在、啟用、module／feature／action 與 DEV 相同） | 同上 |
| `00b_prod_object_presence.readonly.sql` | 上線前唯讀檢查（只有 SELECT）：新版依賴、但步驟自己不會建的 239 個物件（資料表、欄位、函式、觸發器、儲存空間、pg_cron）正式區有沒有。結果是一格 JSON，缺什麼列什麼 | 2026-11-25：老闆在正式區跑過，缺 9 項，查出舊版 migration 有些從沒套用 |
| `00c_prod_legacy_migration_coverage.readonly.sql` | 上線前唯讀檢查（只有 SELECT）：舊版 `supabase/migrations` 每一支建立的物件正式區有沒有，依 migration 彙總「整支沒套用」或「只缺一部分」 | 同上（00b 的延伸） |
| `00d_prod_legacy_content_markers.readonly.sql` | 上線前唯讀檢查（只有 SELECT）：00c 查不出的 32 支舊版 migration（只改函式內容、授權、約束、資料）逐支挑 1～3 個「套用後才會成立」的記號（61 個標記，標記清單人工逐支讀 migration 後寫在 `scripts/m9-coverage/markers.data.cjs`，由 `scripts/m9-coverage/markers.cjs` 產生）。結果列出缺的記號與 superseded_by（後面哪個步驟會蓋掉它）、無法以唯讀判斷的資料修補（20261005120000）及其還會改動的筆數 | 2026-11-25 00c 的延伸（00c 的 unchecked_migrations 32 支） |
| `07_legacy_supervisor_management.sql` | 督導管理日誌整組補建（5 支舊 migration 的最終狀態逐字合併）：6 表（categories、cases、records、followups、case_events、daily_plans）、14 個 `supervisor_management_*` 函式、5 個驗證觸發器、RLS 政策（無 DELETE）、grant。只新增物件、不寫資料；不建權限碼（06 已建）、不授權任何角色。權限語意沿用舊版（放行 admin 與管理員角色碼、檢查 roles.is_active），和正式區 has_permission 不同，需老闆知悉。可重複執行 | 2026-11-25 00b 缺 4 表 3 函式；舊版 20260812093000、153524、154708、155612、20260813063209 |
| `07_legacy_supervisor_management.rollback.sql` | 6 張表都是空的才刪表與 14 個函式，有任何資料就整份中止；已套用語音 AI 要先還原語音 AI | 同上 |
| `07_legacy_supervisor_management.verify.sql` | 唯讀驗證（只有 SELECT）：表、RLS、政策數、索引數、函式與執行權限、觸發器、最終版內容標記逐項 ok | 同上 |
| `08_legacy_qr_revoke_trigger.sql` | QR 作廢觸發器補建：函式 `ga_revoke_asset_qr_on_terminal_status()` 與 `trg_ga_equipment_qr_auto_revoke`、`trg_ga_facilities_qr_auto_revoke`。不含舊版的兩段回填 UPDATE（不改既有資料）；前置檢查 ga_equipment／ga_facilities 與三個欄位。可重複執行 | 2026-11-25 00b 缺 trigger；舊版 20260826030000 |
| `08_legacy_qr_revoke_trigger.preview.sql` | 套用前預覽（唯讀）：設備與設施已報廢、已退役或已刪除但 QR 尚未作廢的筆數；回填 SQL 以註解附在檔尾，由老闆決定 | 同上 |
| `08_legacy_qr_revoke_trigger.rollback.sql` | 移除 2 個觸發器與 1 個函式（不動資料） | 同上 |
| `08_legacy_qr_revoke_trigger.verify.sql` | 唯讀驗證（只有 SELECT）：函式、2 個觸發器（時機、事件、欄位）與前置欄位 | 同上 |
| `09_legacy_inventory_maintenance_attachment.sql` | 舊版庫存與附件補漏（4 組，2026-11-25 正式區 00d 發現沒套用）：刪除庫存位置下層明細原因、過帳函式 ON CONFLICT 改指定約束、庫存交易序號與取號／過帳函式授權收回、附件管理判斷換成舊版最終版（md5 = 41a29efc4e62b01a7ce8f7d0fce9eead，總務第 2 批 22 的守衛要求）。只改函式與授權；不改資料、不碰政策、不建也不授權權限碼；可重複執行，函式已含後面步驟內容時略過。不補維修回報 p1e_ 政策（正式區是全開政策，見步驟 66 的說明） | 2026-11-25 00d；舊版 20260722055852、20260722091526、20260722092849、20260722094917、20260826042500 |
| `09_legacy_inventory_maintenance_attachment.rollback.sql` | 還原成 2026-11-25 正式區唯讀查到的現況原文（函式、序號與函式授權）；附件管理判斷只在仍是 09 版本時才還原，被後面步驟改過會中止 | 同上 |
| `09_legacy_inventory_maintenance_attachment.verify.sql` | 唯讀驗證（只有 SELECT）：12 列（11 項 ok＋1 列參考資訊） | 同上 |
| `20261123150000_m9_page_fallbacks.sql` | 新增 `workspace_page_fallbacks`（逐頁「回舊版」開關，每個頁面種類一列）、`workspace_page_fallback_events`（切換稽核紀錄，只新增）、`workspace_set_page_fallback(text, boolean, text, uuid)`（同一交易寫入目前狀態與稽核紀錄） | M9 F01S，2026-11-23 上線準備問卷 N2 |
| `20261123150000_m9_page_fallbacks.rollback.sql` | 移除上述函式與兩張資料表 | 同上 |
| `20261123150000_m9_page_fallbacks.verify.sql` | 唯讀驗證（只有 SELECT）：RLS、無政策、稽核表只有 SELECT／INSERT、函式只給 service_role（2026-11-24 審查補上，主檔未動） | 同上 |
| `05_legacy_covered_check.verify.sql` | 上線前唯讀檢查：DEV 有、但由舊版 migration 涵蓋而不需新草稿的項目，正式區是否都在（盤點版本欄位、處方箋月報、獎金欄位、年度行事曆八表、組織表與權限碼、`has_permission` 語意） | 2026-11-24 審查補上 |
| `15_employee_management.sql` | 員工（生日匯入、新增、編輯、匯入、員編規則、月份需重新確認）：6 份 DEV 檔合併成最終狀態。新增 4 張請求去重回執表、`monthly_staff_recheck`、13 個函式，以及 `employee_movement_history`、`monthly_staff_status` 上的員編規則觸發器 | 員工群（DEV 20261029090000～20261105200100） |
| `15_employee_management.preview.sql` | 套用前預覽（唯讀）：既有不合規員編、舊版手動新增與入職異動近期受影響筆數、重複員編、同名物件 | 同上 |
| `15_employee_management.rollback.sql` | 移除觸發器與函式；資料表只有空表才移除，被其他函式引用的共用函式會保留 | 同上 |
| `15_employee_management.verify.sql` | 套用後驗證（唯讀） | 同上 |
| `50_inspection_write_core.sql` | 巡店寫入核心：inspection_masters 新增 workspace_version／workspace_write_id／workspace_write_hash、inspection_results 新增 workspace_quantities、版本觸發器 trg_workspace_inspection_version、`workspace_save_inspection(...)`（合併 DEV 20261028010000 與 20261105190000 最終狀態，含設定版本檢查與 GPS 寫入；只授權 service_role） | 巡店新版寫入。前置：20260911093000、20261105180000、巡店設定組（workspace_inspection_settings_revision） |
| `50_inspection_write_core.rollback.sql` | 移除函式與觸發器；欄位預設保留（刪欄位的備份與 DROP 以註解提供） | 同上 |
| `50_inspection_write_core.verify.sql` | 唯讀驗證（只有 SELECT） | 同上 |
| `40_campaign_version_and_ops.sql` | campaigns 加 workspace_version／workspace_request_id、唯一索引、版本觸發器；冪等紀錄表 workspace_campaign_requests；活動營運 3 個函式；私有 bucket campaign-department-assets | 組「活動版本與營運」（DEV：20261027120000 campaigns 部分、20261030000000）。不需備份，不新增也不授權權限碼 |
| `40_campaign_version_and_ops.rollback.sql` | 還原（刪欄位前先備份兩欄與請求表） | 同上 |
| `40_campaign_version_and_ops.verify.sql` | 唯讀驗證（只有 SELECT） | 同上 |

注意事項

- 兩張表都啟用 RLS 且沒有任何政策，`anon`、`authenticated` 不可讀寫；只由 workspace API 以 `service_role` 存取。函式只授權給 `service_role`。
- 新版程式部署時若表還不存在：session 讀不到備援表就視為「沒有任何頁面切回舊版」（選單全部開新版），不會讓整個工作台壞掉；只有「頁面回舊版設定」管理頁的儲存會失敗（503）。所以順序不拘，但要用開關前必須先套用本檔。
- 還原後（執行 rollback）所有頁面回到「開新版」，舊版頁面與資料不受影響。
- 不涉及權限碼：管理頁與 API 只認系統管理員（`profiles.role = 'admin'` 或管理員類角色，應用層判斷，與 AI 用量設定相同），沒有新增 `permissions` 資料。
- 正式區 `has_permission` 語意與 DEV 不同（不檢查 `roles.is_active`），本檔不涉及權限判斷。
- 稽核表 `workspace_page_fallback_events` 在資料庫層只授予 `service_role` 讀取與新增（SELECT、INSERT），沒有 UPDATE、DELETE，API 無法竄改切換歷史。注意：執行 rollback 會連同兩張表（含稽核紀錄）一起移除，還原前若要保留切換歷史，請先備份稽核表。

## 正式區草稿（兩位數序號，依 DEV 時間順序，間隔 10）

| 檔案 | 用途 | 需備份 |
|---|---|---|
| `20_task_core.sql` | 任務核心：assignments／templates 加 `workspace_version`、版本觸發器、5 張重送去重收據表、5 個 workspace_* 任務函式（存檔、複製封存、封存、存範本、派發）。合併 DEV 20261028050000～090000。不授權任何角色，無權限碼 | 否（只新增欄位預設 0，不改既有資料） |
| `20_task_core.rollback.sql` | 移除上述觸發器、函式、收據表、版本欄位 | - |
| `20_task_core.verify.sql` | 唯讀驗證（只有 SELECT） | - |

## 30_store_promotions_queue（門市升遷申請與生效佇列）

合併 DEV `20261028150000_vue_store_promotions` 與 `20261028160000_vue_promotion_activation`。會碰到既有人員資料（函式使用時更新 store_employees、monthly_staff_status），套用前先跑 `.backup.sql` 與 `.preview.sql`。檔案：`30_store_promotions_queue.sql`、`.backup.sql`、`.preview.sql`、`.rollback.sql`、`.verify.sql`。不授權任何角色；排程只在已安裝 pg_cron 時建立。

## 70_stores_managers_supervisors（門市、店長與督導）

合併 DEV `20261028120000_vue_store_managers`、`20261028130000_vue_supervisors`、`20261028140000_vue_stores`、`20261028170000_vue_store_map_inactive`、`20261029160000_vue_supervisor_primary_choice`。只新增物件，不改既有資料，不需備份。

| 檔案 | 用途 |
|---|---|
| `70_stores_managers_supervisors.sql` | 補 5 個 `store.store.*` 權限碼（只建立，不授權任何角色）、`workspace_store_requests` 冪等表、6 個 workspace 函式（門市清單／沿革／異動、店長指派、督導與代理、督導主責選擇）、`workspace_can_read_inactive_store()` 與 stores 的 `workspace_store_inactive_read` 政策 |
| `70_stores_managers_supervisors.rollback.sql` | 移除政策、函式、`workspace_store_requests`；不刪權限碼 |
| `70_stores_managers_supervisors.verify.sql` | 唯讀驗證（只有 SELECT） |

與 DEV 的差異：停用門市讀取只認 `has_permission(store.store.view_inactive)` 或 `store.manage`，不沿用 DEV 的「admin 角色代碼且 roles.is_active」繞過分支（正式區 has_permission 無 admin 繞過、不檢查 roles.is_active）。

## 10 組織與部門職掌（草稿，尚未套用）

| 檔案 | 用途 |
|---|---|
| `10_organization_department.sql` | 新增 `workspace_organization_requests`、`workspace_department_requests` 兩張防重送表（RLS 開、只給 service_role）與 6 個函式：`workspace_organization_snapshot／catalog／save`（save 為 M5 W21 最終版）、`workspace_department_version／catalog／save`。只新增物件，不動既有資料 |
| `10_organization_department.rollback.sql` | 移除上述 6 函式與 2 表（不動舊版組織／work_* 表與權限碼） |
| `10_organization_department.verify.sql` | 唯讀驗證（只有 SELECT） |

- 不需備份（只新增物件）。不新增權限碼（組織 8 碼、部門工作台 2 碼正式區舊版已有），也不授權給任何角色，授權之後用勾選頁決定。
- DEV 的 `workspace_organization_unit_sync_profiles` 觸發器已在 M5 W21 移除，最終狀態不存在，本草稿不建立（僅防禦性 DROP IF EXISTS）。
- 舊版組織／work_* 表在正式區 RLS 關閉、`anon`／`authenticated` 有授權（舊版設定），本草稿不更動；新函式一律只給 `service_role`。

## 60 任務 M3（刪除、協作代理、逐動作代理）

| 檔案 | 用途 | 需備份 |
|---|---|---|
| `60_task_delete_and_proxy.sql` | 任務 M3：刪除稽核表與 `workspace_assignment_progress_complete`／`workspace_delete_assignment`／`workspace_delete_template`；以字串替換方式讓 20_task_core 的 `workspace_save_task_template` 支援 `support_users` 跨部門支援人員；`logs.proxy` 欄位與 `workspace_save_task_v2`（逐動作代理）。合併 DEV 20261107120000～150000 的最終狀態。需先套用 20_task_core。不授權、不建權限碼（task.manage 等正式區已有） | 是（先跑 backup，備份被改寫函式原始碼） |
| `60_task_delete_and_proxy.backup.sql` | 把被改寫函式現行原始碼存入 `m9_backup_m3_functions` | - |
| `60_task_delete_and_proxy.rollback.sql` | 移除上述物件，並先把刪除稽核與代做標記複製到備份表；支援人員改寫還原回僅限所選部門 | - |
| `60_task_delete_and_proxy.verify.sql` | 唯讀驗證（只有 SELECT） | - |

## 55 巡店改善追蹤與加分

| 檔案 | 用途 | 需備份 |
|---|---|---|
| `55_improvements_bonus.sql` | 以正式區現行函式為基礎，替換 `calculate_improvement_bonus`（台灣日期算天數、回報日超過期限回補 0）、`update_inspection_bonus_total`（先鎖單、基礎分改 NUMERIC、門檻維持舊版寫死值），另外 3 個函式只加 `search_path`；5 個觸發器同交易內重建；`inspection_bonus_config` 僅在整張表為空時種入 3 條預設規則。合併 DEV 20261028020000＋20261108100000 的最終狀態，取代 `m4-sql/w17_B_apply.sql`（兩者擇一）。評級 snapshot（DEV 20261107160000）須排在本檔之後。不授權、不建權限碼 | 是（檔內自動備份到 `m9_improvements_backup`） |
| `55_improvements_bonus.rollback.sql` | 依備份還原 5 個函式與 5 個觸發器，刪除本檔當初種入的預設規則 | - |
| `55_improvements_bonus.verify.sql` | 唯讀驗證（只有 SELECT） | - |

## 90 巡店範本與評級設定（含評級門檻 snapshot）

| 檔案 | 用途 | 需備份 |
|---|---|---|
| `90_inspection_settings_grade_snapshot.sql` | 設定版本表與儲存收據表、`workspace_bump_inspection_settings`／`workspace_save_inspection_settings`、三張設定表的版本觸發器；`inspection_masters.grade_thresholds` 欄位與評級 snapshot 函式、兩個 BEFORE 觸發器；替換既有 `update_inspection_bonus_total`（評級改讀 snapshot）；回補既有已完成單的 snapshot；對照表／加分設定為空時才種入預設。合併 DEV 20261028030000、040000（設定版本表部分）、20261107160000。不授權、不建權限碼 | 是（檔內步驟 0 自動備份函式原文與兩張設定表到 `m9_inspection_settings_backup`） |
| `90_inspection_settings_grade_snapshot.rollback.sql` | 移除上述物件、還原舊版 `update_inspection_bonus_total`、移除 `grade_thresholds`（snapshot 會消失） | - |
| `90_inspection_settings_grade_snapshot.verify.sql` | 唯讀驗證（只有 SELECT） | - |

- 套用順序：必須在 `50_inspection_write_core` 之前（50 的儲存函式會讀本檔建立的設定版本表）。檔名序號依 DEV 時間編，實際套用順序請排成 90 -> 50。
- 風險：上線後任何寫入巡店單總分／狀態的路徑（含舊版網站）評級都以資料庫對照表為準；套用前先看 verify 第 6 項。

員工群（15_employee_management）注意事項

- 前置條件：`store_employees.newbie_level` 必須已存在（`m2-sql/backfill_employee_stage_A_add_column.sql`），缺少時主檔直接中止。
- 不需備份：沒有任何既有 `workspace_*` 函式會被覆蓋，也不改既有資料列。
- 風險：兩個觸發器（只管 INSERT）會讓舊版「入職異動」「每月人員狀態手動新增」在員編不合規（含 FKI、留空）時失敗，且手動新增列的 `employment_type` 會被強制依員編。套用前先跑 preview；若要先不擋，可單獨 DROP 兩個觸發器。
- 不新增權限碼、不授權給任何角色。

## 65_transfer_confirm_correct_batch（調店確認、更正與批次調店）

| 檔案 | 用途 | 對應項目 |
|---|---|---|
| `65_transfer_confirm_correct_batch.backup.sql` | 備份 `store_employees`、`store_transfer_requests`、`store_transfer_confirmations`（整列 jsonb，不覆蓋舊備份） | 套用主檔前先跑 |
| `65_transfer_confirm_correct_batch.sql` | 申請表補欄位、`store_employees.newbie_level`、`store_transfer_confirmations`（一申請一筆）、`workspace_transfer_corrections`、`workspace_transfer_snapshot`／`workspace_transfer_confirm`／`workspace_transfer_correct` 最終版、階段回填 | DEV 7 支（20261029110000～20261029220000、20261106200000 調店部分、20261107100000） |
| `65_transfer_confirm_correct_batch.rollback.sql` | 移除 3 支函式、還原階段欄位值、空的新表才移除 | 同上 |
| `65_transfer_confirm_correct_batch.verify.sql` | 唯讀驗證（只有 SELECT） | - |

- 需備份：會刪除（若已存在）重複的確認紀錄、回填 `newbie_level`。
- 權限：依正式區 `has_permission`（不看 `roles.is_active`、DB 端無 admin 放行）；確認／更正都要被授予既有的 `employee.store_transfer.confirm`，本檔不建立也不授權任何權限碼。
- 依賴：`workspace_acting_active`、`workspace_roster_recompute`（名冊重算草稿）須先套用，否則確認／更正執行時失敗。批次調店在 `workspace_movement_save`（異動批次草稿），本檔只提供它需要的欄位。
- 風險：管理員（`profiles.role='admin'`）若未被授予 `employee.store_transfer.confirm` 仍會被擋；不再有 DEV 的角色代碼白名單。

## 80 異動批次與每月人員狀態（草稿，尚未套用）

合併 DEV `20261029180000_vue_monthly_tools`、`20261029230000_vue_movement_batch`（最終版取 `20261106200000_p02_d_batch_transfer`）、`20261103010000_vue_monthly_bonus_block`（正式區已有等價版本，不替換）、`20261106100000_w06_roster_recompute`、`20261106110000_w06_c_movement_edit_delete`、`20261107110000_monthly_roster_page`。會碰到既有人員資料（函式使用時改寫每月人員名冊、員工主檔、異動歷史、調店申請），套用前先跑 `.backup.sql` 與 `.preview.sql`。

| 檔案 | 用途 | 需備份 |
|---|---|---|
| `80_movement_batch_monthly_roster.sql` | 月結工具 3 函式；異動批次（放寬 `valid_movement_type` 加入 `acting_manager`、`workspace_movement_requests`、snapshot／save／preview）；名冊重算（`movement_hint` 欄位、`monthly_staff_adjustment_log`、`workspace_roster_recompute` 等 9 個函式與到期升職套用）；修改／刪除異動 3 函式；名冊頁 RPC（SECURITY INVOKER）。不授權任何角色、不建權限碼 | 是 |
| `80_movement_batch_monthly_roster.backup.sql` | 備份 4 張人員表（＋需重新確認清單）與會被取代函式／約束的原始碼，內含還原範例（註解） | - |
| `80_movement_batch_monthly_roster.preview.sql` | 第一部分套用前現況（唯讀）；第二部分套用後預覽指定月份重算會改什麼（一律 RAISE EXCEPTION 還原，不寫入） | - |
| `80_movement_batch_monthly_roster.rollback.sql` | 移除函式；有資料的表與欄位不硬刪；約束還原成 7 種（已有 acting_manager 資料時保留） | - |
| `80_movement_batch_monthly_roster.verify.sql` | 唯讀驗證：物件與權限，以及逐月檢查（重複列、區塊、離職後仍在名冊、入職缺列、職位不一致） | - |

- 前置：10（組織表）、15（`monthly_staff_recheck`、`workspace_monthly_recheck_add`、`workspace_staff_month_locked`）、30（升遷 snapshot／save、`workspace_promotion_activation`）、65（調店欄位與確認／更正）。缺任何一項，檔首檢查會中止。
- 與其他草稿的重疊：`workspace_apply_due_promotions` 在 30 與 80 都有定義，80 的是最終版（走單一名冊重算），套用順序 30 → 80；重跑 30 後要再跑 80。`workspace_transfer_correct` 由 60 提供，80 不重複定義。
- 區塊計算：正式區 `calculate_bonus_block`（9 參數）、`update_calculated_block`、`trigger_update_calculated_block` 與 DEV 邏輯相同，80 不替換、不動其權限（正式區現行 anon 也有 EXECUTE，DEV 版會 REVOKE anon）。
- 權限語意依正式區 `has_permission`（不檢查 `roles.is_active`、DB 端無 admin 繞過）。所有 `workspace_*` 函式只給 `service_role`，只有 `workspace_monthly_roster_page` 為 SECURITY INVOKER 並給 `authenticated`（沿用呼叫者的 RLS，不放大權限）。

## 2026-11-24 審查紀錄（對照 `supabase/workspace-dev/` 與 `supabase/migrations/`、`schema-intake/production-public.schema-only.sql`）

審查範圍：本資料夾 13 組草稿（10、15、20、30、40、50、55、60、65、70、80、90、備援開關）的主檔、rollback、verify、backup、preview。全程只讀寫檔案，沒有連任何資料庫。

做了哪些比對

- **有沒有漏物件**：用腳本把每組對應的 DEV 檔「最後一次定義」的函式、資料表、索引、觸發器、政策、欄位逐一比對；函式本體標準化空白後逐字比對。結果：15、20、30、40、50、55、80（異動批次）逐字相同；10 只差 DEV 已移除的單位同步觸發器（本來就不該建）；60 的兩個刪除函式是「DEV 用字串替換、草稿直接寫最終版」，內容等價；65、70 只差刻意改成正式區權限語意的那一段。DEV 有而草稿沒有的物件，都已確認是正式區舊版 migration 已有（組織四表、work_* 三表、updated_at／防循環／同步部門觸發器、組織與部門職掌 10 個權限碼、`inspection_no`／`client_request_id` 與唯一索引、`inspection_grade_mapping`、`store.manage`、`employee.store_transfer.confirm`）。這些「前置物件」現在由 `05_legacy_covered_check.verify.sql` 一次檢查。
- **順序相依**：以函式／資料表互相引用做相依分析，只有 5 組跨檔相依（50→90、60→20、65↔80、80→15／30、10→舊版組織表），都已寫進總表的順序規則；另外補查出 55→90 的順序（見下）。
- **可重複執行**：所有頂層 CREATE／ALTER／INSERT 都是 IF NOT EXISTS、CREATE OR REPLACE、ON CONFLICT 或先 DROP 再建；掃描沒有例外。
- **verify 是否只有 SELECT**：所有 `.verify.sql` 與 `.preview.sql` 逐檔檢查，沒有寫入語句（80 的 preview 第二部分一律 RAISE EXCEPTION 還原）。
- **授權**：全部草稿只授權 `service_role`。僅有的例外是為了讓政策或 SECURITY INVOKER 函式能運作而給 `authenticated` 執行權：`workspace_can_read_inactive_store`（70）、`workspace_extract_store_code`、`workspace_monthly_roster_page`（80），都與 DEV 相同、沒有授權任何權限碼給任何角色。沒有任何草稿寫入 `role_permissions`、`roles`、`user_roles`；唯一新增的權限碼是 70 的 5 個 `store.store.*`（只建立）。
- **roles.is_active 與 admin 繞過**：資料庫函式裡沒有檢查 `roles.is_active`，也沒有以角色代碼放行；65 的權限段已改成只認 `employee.store_transfer.confirm`，70 的停用門市讀取已拿掉 DEV 的角色代碼分支。

發現並已修正

1. **40 rollback 會整個失敗**：原本用 `DELETE FROM storage.buckets` 刪 bucket，Supabase 的 Storage 保護觸發器不允許直接刪，整個還原交易會被擋下。已改成不刪 bucket（留著無害，只丟 NOTICE，要刪走 Dashboard／Storage API）。
2. **90 rollback 會洗掉 55 的改善**：原本還原 `update_inspection_bonus_total` 一律寫回「正式區最原始版本」；若照順序先套了 55，還原 90 後等於把 55 一併洗掉。已改成優先用備份表（那是套用 90 之前的版本），找不到備份才退回原始版本。
3. **55 與 90 的順序沒有說清楚**：兩份都會替換同一個函式，若先 90 再 55，評級 snapshot 會被蓋掉。已在 90 檔頭與本檔順序規則寫明 55 → 90 → 50，並註明 90 取代 m4 的 `w18_B_apply.sql`（與 55 取代 `w17_B_apply.sql` 一樣二擇一）。
4. **編號殘留**：80 的檔頭、前置說明、錯誤訊息與 rollback 仍寫「草稿 60」（調店草稿後來改為 65）；15 檔頭寫成「草稿 10」；65 rollback 引用不存在的 `60_..backup.sql`；80 檔頭與 rollback 說 30 會呼叫名冊重算（實際只有 65）；本檔 80 的前置寫「60」。全部改正。
5. **verify 缺漏**：20 的版本觸發器函式 `workspace_task_child_version` 等、80 的 `workspace_extract_store_code` 沒有驗證列；備援開關草稿根本沒有 verify。已補（備援開關主檔與 rollback 內容未動，新增獨立的 `.verify.sql`）。
6. **20 rollback 順序提醒**：若已套用 60，必須先還原 60（60 的 `workspace_save_task_v2` 要寫 20 的收據表）。已在檔頭補上。
7. **補一份前置檢查 `05_legacy_covered_check.verify.sql`**：DEV 有 5 支遷移（盤點再次報表版本、處方箋月報、獎金相容欄位、年度行事曆 W23／W24、個人行程讀取修正）不需新草稿，但要確認正式區真的已有；另外確認 `has_permission` 沒有 admin 繞過、不檢查 `roles.is_active`（草稿的共同假設）。

審查後仍保留、但要老闆知道的行為（不是錯誤）

- 65 的確認／更正：`profiles.role = 'admin'` 若沒被授予 `employee.store_transfer.confirm`，資料庫端會擋（DEV 對 `profiles.role = 'admin'` 是放行的）。通過權限後，管理員仍可「代確認」（留 `is_proxy` 紀錄）；這是範圍判斷，不是權限繞過。
- 15 的兩個 INSERT 觸發器會讓舊版「入職異動」「每月人員狀態手動新增」在員編不合規時失敗（先看 `.preview.sql`）。
- 90 上線後，任何寫入巡店總分／狀態的路徑（含舊版網站）評級都以資料庫對照表為準。
- 55 逾期回報回補 0、改按台灣日期算天數，是新行為。
- 30 的 pg_cron 排程只在已安裝時建立；沒裝就要手動呼叫 `workspace_apply_due_promotions()`。
- 既有 m6 草稿 `20261123140000_m6_clinic_selfpay_bucket.rollback.sql` 也是用 `DELETE FROM storage.buckets` 刪桶，同樣可能被 Storage 保護觸發器擋下（本次審查範圍是 m9，沒有動它；要用時請改走 Dashboard）。

## 需要老闆決定的事

1. **誰能確認／更正調店**：先用權限勾選頁把 `employee.store_transfer.confirm` 授權給管理員角色與督導角色，再開新版調店頁；否則管理員也會被擋（65）。
2. **誰能看停用門市、門市管理**：70 新建的 5 個 `store.store.*` 權限碼沒有授權任何人，要在勾選頁授權；管理員角色已有 `store.manage`，仍讀得到停用門市。
3. **15 的員編規則要不要先擋**：先跑 `.preview.sql`；若舊版近期仍有不合規員編的入職或手動新增，決定要不要先不裝那兩個觸發器。
4. **評級以誰為準（90）與逾期回補 0（55）**：上線當下對照表若與舊版寫死值不同，舊版新單的評級會跟著對照表走；看 90 verify 第 6 項再決定。
5. **要不要安裝 pg_cron（30）**：不裝就沒有自動生效的未來升遷，要人工呼叫。
6. **m3 的兩份補授權草稿**：新規則是「授權由勾選頁決定」，`grant_task_view_archived_B_grant.sql`、`grant_task_manage_B_grant.sql` 是舊的 SQL 補授權，請決定改用勾選頁或照舊執行。
7. **既有 m6 自費診所截圖桶**：套用前確認正式區那個桶是私有；改回私有後，用公開網址讀截圖的地方會失效（新舊版都用簽名網址不受影響）。
8. **維護窗口與備份**：30、65、80 各自備份 `store_employees` 等人員表（備份表不同名）。建議同一個窗口內依序執行，最後一次備份之後不要再有人員異動寫入；上線前確認 `05_legacy_covered_check.verify.sql` 全綠。
9. **舊草稿 w17_B／w18_B 不要再執行**：已由 55、90 取代；若老闆已經在正式區執行過其中一份，請先告知，再決定 55／90 是否要調整備份基準。

## 權限授權（95，2026-11-24 已決定）

- 檔案：`95_role_permission_grants.sql`（只開不關、可重複執行）、`.verify.sql`（33 列 ok 全 true）、`.rollback.sql`（依 `m9_role_grant_log` 只撤本檔新增或打開的列）。由 `scripts/m9-perm-checklist/grant.cjs` 依權限勾選頁答案產生；操作頁放在「切換開新版」前一步。
- 共 33 組：管理員 18、督導角色 7（調店確認、盤點分析看自己門市、督導管理日誌 5 碼含 view_own）、店長角色 1（盤點分析看自己門市）、盤點組 2、業務督導 3（盤點匯入、盤點分析、task.manage）、總務與商品助理 task.view_archived。
- 老闆決定（勾選頁＋對話確認）：**總務服務中心整組先只給管理員**，總務角色與店長角色 12/8 都不授權 `general_affairs.*`，之後要開放再另做授權；請款查看／管理給管理員；`cross_dept.maintenance.update` 只給管理員。
- `store.store.*` 5 碼不授權：選單與停用門市讀取都接受既有的 `store.manage`。
- 2026-11-24 已在 DEV 實跑：授權、重跑（冪等）、檢查、撤回後 `role_permissions` 雜湊與筆數和執行前一致（DEV 只有 admin 角色，其他角色顯示「找不到角色」屬預期）。

## 96 新版巡店定位例外寫入（2026-11-26，DEV 已實跑，正式區尚未套用）

- 檔案：`96_inspection_gps_exempt_save.sql`（只替換一個函式、可重複執行）、`.verify.sql`（6 列 ok 全 true）、`.rollback.sql`（換回 50 的版本）。
- 前置：`docs/inspection-gps-exemption-prod.sql`（舊版定位例外：欄位、`can_use_inspection_gps_exempt()`、兩個 trigger）與 50。順序：定位例外 SQL → 50 → 96。正式區的步驟 50 已在 2026-11-25 執行，所以 96 是它之後的補丁；不要在 96 之後重跑 50。
- 權限在 API 層檢查：新版用 service_role 寫入，`auth.uid()` 為 NULL，trigger 不會擋，所以 `inspection.gps_exempt` 或系統管理員的判斷在 `app/api/workspace/inspection-form`（`ctx.has`，與正式區 `has_permission` 相同、不檢查 `roles.is_active`）。
- 已知差異：新版的「管理員」是 `ctx.isAdmin`（含 owner、full_admin 等管理員類角色）；舊版 DB 的 `can_use_inspection_gps_exempt()` 只看 `profiles.role = 'admin'` 或權限碼。所以 admin-like 角色在新版可用、在舊版不可用。

## 97 總部入職不再要求同員編使用者帳號（2026-11-30，DEV 已實跑，正式區 2026-11-30 已套用）

- 檔案：`97_movement_hq_onboarding_no_profile.sql`（只替換 `workspace_movement_save` 一個函式、可重複執行）、`.verify.sql`（5 列 ok 全 true）、`.rollback.sql`（換回 80 版）。DEV 對應 `supabase/workspace-dev/20261130100000_movement_hq_onboarding_no_profile.sql`。
- 行為：總部入職時 `profiles` 同員編剛好 1 筆，與舊行為完全相同；0 筆或多筆不再報 `WORKSPACE_ORG_PROFILE`，`user_id` 維持 NULL，略過 `organization_memberships` 的更新與新增，「任職組織」備註與異動紀錄照寫，`store_employees.user_id` 為 NULL。其餘與 80 逐字相同；`workspace_movement_preview` 呼叫 save，預覽自動跟著變。
- 守衛：函式本文（忽略 CR）md5 必須是 80 版（`1a9c4986f37442284479920f9283a8d4`）或已是 97 版（`48a7564463ccebbd5dcd5c46ac015ec3`），否則中止、不改任何東西。2026-11-30 以唯讀連線核對：正式區現行函式 md5 即為 80 版。
- 順序：80 之後才可套用；請不要在 97 之後重跑 80（會蓋回舊版）。
- **2026-11-30 正式區實際執行紀錄（agent 執行）**：套用前唯讀核對 md5 為 80 版 → 套用 97 成功 → `.verify.sql` 5 列 ok 全 true。
- 已知：`WORKSPACE_ORG_PROFILE` 的錯誤訊息仍保留在 `lib/workspace/movement-errors.ts`（相容舊版函式與還原情境，新版函式不再丟出）。

## 98 每月人員狀態「已送審」仍可補登與編輯（2026-12-01，DEV 已實跑，正式區 2026-12-01 已套用）

- 檔案：`98_monthly_submitted_editable.sql`（替換三個存檔函式、可重複執行）、`.verify.sql`（6 列 ok 全 true）、`.rollback.sql`（換回原版）。DEV 對應 `supabase/workspace-dev/20261201100000_monthly_submitted_editable.sql`（`scripts/apply-workspace-monthly-submitted-editable-dev.cjs`）。
- 起因：門市回報新版無法新增交通費用。新版一送審就整月鎖定，舊版要到「已確認」才鎖；使用者問卷決定照舊版。
- 行為：`workspace_save_monthly_allowance`（五種補登）、`workspace_save_monthly_summary`（統計、支援時數）、`workspace_add_monthly_employee`（手動新增）的鎖定條件由「已送審或已確認」改為「只有已確認」。手動新增時若門市本月已送審，新列直接是 `submitted`（避免混合狀態讓審核者無法確認）。刪除人員、初始化、依異動重算、異動自動回寫（`workspace_staff_month_locked`）不變，仍只限草稿。
- 守衛：每個函式本文（忽略 CR）md5 必須是原版或 98 版：`workspace_add_monthly_employee` a8805e34… → 7372c578…、`workspace_save_monthly_allowance` f4113e53… → 021cd825…、`workspace_save_monthly_summary` 385e026e… → d1602474…。2026-12-01 唯讀核對 DEV 與正式區原版 md5 相同。
- **2026-12-01 正式區實際執行紀錄（agent 執行，使用者問卷授權「DEV 劇本通過後直接套正式區」）**：套用 98 成功 → `.verify.sql` 6 列 ok 全 true。

## 99 總務商品主檔與財產編號 基礎線（2026-12-04，DEV 已實跑，正式區尚未套用，等使用者同意）

- 檔案：`99_ga_item_master_foundation.sql`（可重複執行；開頭有前置守衛，缺依賴就中止）、`.verify.sql`（唯讀，23 列 ok 全 true）、`.rollback.sql`（若已有 `store_id` 為空的設備會中止，要先處理）。DEV 對應 `supabase/workspace-dev/20261204100000_ga_item_master_foundation.sql`（`scripts/apply-workspace-ga-item-master-foundation-dev.cjs`，加 `--rollback` 還原）。規格：`../ga-item-master-spec.md`。
- 內容：管理分類 6 筆、品類 40 筆種子、資產分類碼 9 筆、品號序號與取號函式；`ga_parts` 加 `item_category_id`／`legacy_part_code`／`part_code_assigned_at`；財產編號序號表、批次表、事件表、產號與判斷函式（門檻 `ga_workflow_settings`：`property_ledger_threshold` 80000、`property_control_threshold` 20000、`property_ledger_min_life_years` 2）；`ga_equipment` 新增 18 個欄位、`store_id` 放寬可空並以 CHECK 保證有放置處；保管人檢視 `ga_equipment_custody_v`；權限碼 11 個並授權給 `admin` 角色。
- 不動：`ga_equipment.asset_code` 產生規則、`ga_asset_code_sequences`、`ga_next_equipment_asset_code`、`ga_ws_po_receive`、`ga_ws_po_dispatch`。只對兩個函式動字串（`ga_validate_equipment` 加 `store_id` 空值分支、`ga_ws_update_part_guarded` 白名單加兩個欄位），預期字串不在就中止。
- 既有設備 `registration_status` 一律補成 `CONFIRMED`（既有資料視為已建檔），之後新建預設 `DRAFT`；`property_type` 預設 `NONE`。
- 已知限制：總部／倉庫設備（`store_id` 為空）目前不能開轉移單與報廢單（兩張表的門市欄位必填），會回白話錯誤 `HQ_EQUIPMENT_UNSUPPORTED`；後續交接與盤點線再決定是否放寬。
- 權限：`has_permission` 在正式區不檢查 `roles.is_active`、沒有 admin 放行，所以本檔明確把 11 個新碼授權給 `admin` 角色；其他角色（會計、總務、店長、人資）要在勾選頁另外授權。
- 正式區現有設備都是測試資料；本檔不刪任何資料。

## 100 採購建卡接上品號與財產編號（A 線，2026-12-04，DEV 已實跑，正式區尚未套用，等使用者同意）

- 前置：99 必須已套用（缺函式就中止）。檔案：`100_ga_item_master_po.sql`（可重複執行）、`.verify.sql`（唯讀，5 列 ok 全 true）、`.rollback.sql`（換回原版並刪除新函式）。DEV 對應 `supabase/workspace-dev/20261204110000_ga_item_master_po.sql`（`scripts/apply-workspace-ga-item-master-po-dev.cjs`，加 `--rollback` 還原）。規格：`../ga-item-master-spec.md`。
- 內容：只替換 `ga_po_make_equipment`（簽章不變；到貨直接建設備與配發兩條路徑共用，所以不動 `ga_ws_po_receive`、`ga_ws_po_dispatch`）。建設備時多寫 `part_id`、`acquisition_amount_net`（未稅單價）、`acquisition_amount_gross`（採購品項換算成每基本單位的含稅單價，不含運費與調整分攤），再呼叫 `ga_assign_equipment_property`：含稅單價 >= 80,000 且耐用 >= 2 年列帳、>= 20,000 列管、資訊儲存設備至少列管、其餘不編財產編號；同一採購品項共用流水，訂購數量（基本單位）>= 2 用 3 碼子編碼。需要財產編號卻沒有資產分類碼時回 422 `ASSET_CLASS_REQUIRED`（中文說明，整張進貨單不寫入）。資產編號 `asset_code` 仍由 `ga_validate_equipment` 觸發器依原規則產生，完全不動；新建設備建檔狀態為 `DRAFT`（到「建檔確認」勾選後才鎖定，確認前可改判斷）。
- 順手修正基礎線一個 bug：`ga_ws_property_change_judgement` 的「只改類別、不重新產號」路徑會報 `record "v_n" is not assigned yet`（99 已含這個錯，99 → 100 套完就是修好的版本；用字串替換，找不到預期字串就中止）。
- 另加一個新函式 `ga_ws_equipment_set_asset_class`（設備詳情「選資產分類碼」；只限 `property.manage`、尚未建檔確認且還沒有財產編號的設備）。
- 審查補強：選資產分類碼會留財產事件 `ASSET_CLASS_SET`（`ga_property_events` 的事件類型 CHECK 約束換成含新類型的版本，可重複執行；rollback 不還原約束，多一種類型無害）；缺分類碼的到貨錯誤訊息在採購品項沒有料件時改成「請改選已指定品類的料件」。採購單送核准、下訂時 API 會先擋「到貨直接建設備、含稅單價達列管門檻、卻沒有料件或料件沒有品類」的品項。
- 守衛：函式本文（忽略 CR）md5 必須是原版（`882da03d24ab79fcfd3fe274c9c45656`，與 34-b4 的版本相同）或已是 100 版（`07a6af9eaf57653ab13c6e0df47a4cd1`），否則中止、不改任何東西。**套用前請先唯讀核對正式區現行 md5 確實是原版**（DEV 已確認相同；正式區本次沒有連線）。
- 上線影響：既有料件都還沒有品類。到貨建卡時，只要含稅單價達列管門檻（或品類為資訊儲存設備），而料件沒有指定品類（或品類沒有預設資產分類碼），就會被擋下並提示先到「商品主檔設定」與料件管理補品類與分類碼；單價低於門檻的設備照舊建卡（只是不編財產編號）。上線前請先把常用設備料件指定品類。

## 102 總務設備盤點（C 線，2026-12-04，DEV 已實跑，正式區尚未套用，等使用者同意）

- 檔案：`102_ga_stocktake.sql`（可重複執行；開頭有前置守衛，缺依賴就中止）、`.verify.sql`（唯讀，10 列 ok 全 true）、`.rollback.sql`（會刪掉盤點資料，已套用到設備與庫存的結果不會還原）。DEV 對應 `supabase/workspace-dev/20261204130000_ga_stocktake.sql`（`scripts/apply-workspace-ga-stocktake-dev.cjs`，加 `--rollback` 還原）。規格第 6、8 節。
- 前置：99（`ga_equipment_custody_v`、設備新欄位、盤點權限碼）；庫存過帳 `ga_post_inventory_transaction`、`ga_inv_map_error` 已存在。
- 內容：盤點計畫／單位／項目／事件四張表（全開 RLS，只有 service_role 可直接存取）；函式 `ga_ws_stocktake_create／mark／add_surplus／unit_done／review／transition`（authenticated，驗權限並在同一交易寫事件）與內部函式（差異標籤、預設處理方式、進度、彙總，只有 service_role）。不新增權限碼，沿用 99 的 `general_affairs.stocktake.view／manage／count／approve`。
- 流程與狀態：初盤中 COUNTING → 複盤中 RECOUNTING → 待核准 PENDING_APPROVAL → 已結案 CLOSED（或 CANCELED）；駁回回複盤。建立計畫時產生清冊快照（設備逐件；門市／倉庫範圍的數量品項依庫存餘額；抽盤依比例隨機抽）。店長（`stocktake.count`）只能初盤自己是名單成員的門市單位；總務（`stocktake.manage`）全部。核准（`stocktake.approve`）時依各項目處理方式套用：更新設備狀態與位置說明、數量差異用 `ga_post_inventory_transaction`（ADJUST_IN／ADJUST_OUT，參考單據 `STOCKTAKE`）；盤虧「轉報廢」與盤盈「補建卡」只記錄待辦，由總務事後走報廢單與設備建立。
- 權限提醒：核准人若有庫存數量要調整，還需要 `inventory_transaction.manage` 與 `part.view`（或 `part.manage`），否則核准時會擋下並說明。正式區 `has_permission` 不檢查 `roles.is_active`、沒有 admin 放行；99 只授權給 `admin` 角色，店長角色要初盤請在權限勾選頁勾 `stocktake.count`、總務勾 `manage`、主管勾 `approve`。
- 已知限制：保管人不符只記錄在報告，不自動改保管人；總部設備的報廢單目前仍不支援（見 99 的 `HQ_EQUIPMENT_UNSUPPORTED`）。

## 101 期初建檔與財產目錄（B 線，2026-12-04，DEV 已實跑，正式區尚未套用，等使用者同意）

- 檔案：`101_ga_property_register.sql`（可重複執行；開頭有前置守衛，缺 99 就中止）、`.verify.sql`（唯讀，10 列 ok 全 true）、`.rollback.sql`。DEV 對應 `supabase/workspace-dev/20261204120000_ga_property_register.sql`（`scripts/apply-workspace-ga-property-register-dev.cjs`，加 `--rollback` 還原）。**前置：99。**
- 內容：`ga_property_import_batches`（匯入批次，防重複送出）；預設料件分類「期初建檔設備」（`OPENING-EQUIP`，期初建檔自動建新品號時放的分類，已存在不動）；`ga_ws_property_opening_import`（整批預檢＋整批寫入，需 `general_affairs.property.manage`：品號／品類、金額、日期、放置處、分類碼、舊財產編號重複逐列檢查，有錯整批不寫；同一列數量 n 為同一批，批次鍵 `OPENING`，n>=2 加子編碼；設備卡號沿用既有觸發器；不需貼標的品類與沒有門市的設備直接標貼標完成，不進貼標待辦）；`ga_ws_property_register_update`（修改草稿設備的建檔欄位，已建檔確認的擋下，已有財產編號時改資產分類碼會在同一交易內作廢舊編號並重新產號、留事件；金額不可為負；放置處改變時同步貼標待辦）。另含基礎線函式修正：`ga_ws_property_change_judgement` 重新產號改用新 uuid 當批次鍵（修掉同一件設備第三次重新產號報 `BATCH_QTY_EXCEEDED`；找不到預期字串會中止，rollback 不還原這項修正）。匯入上限 300 列、全部數量合計 300 件（使用者身分語句逾時 8 秒；DEV 實測 2000 件預檢要 22 秒）；預檢帶識別碼時也會回報「已匯入過」。rollback 只刪描述字串與種子相同的 `OPENING-EQUIP` 分類。
- 不動：`ga_equipment.asset_code` 產生規則、`ga_asset_code_sequences`、`ga_next_equipment_asset_code`、`ga_ws_po_receive`、`ga_ws_po_dispatch`，也不改任何既有觸發器；不新增權限碼。
- 權限提醒：99 只把 11 個新碼授權給 `admin` 角色；會計要在權限勾選頁勾 `general_affairs.property.view`（財產目錄，不需要其他總務權限，也不需要「進入總務服務中心」），總務勾 `general_affairs.property.manage`（期初建檔、建檔確認、改判斷）。
- 前端：期初建檔（Excel 匯入與單筆新增）、建檔確認、財產目錄（篩選與匯出 Excel）、設備標籤依品類標籤規格列印（大標 100x40 mm、小標 25x15 mm、存放處標籤 60x25 mm）。API 掛在 `/api/workspace/general-affairs/property/`。
- 正式區現有設備都是測試資料；本檔不刪任何資料。

## 103 總務交接作業：店長交接單、人員設備交接單、總務暫管清單（2026-12-04，DEV 已實跑，正式區尚未套用，等使用者同意）

- 檔案：`103_ga_handover.sql`（可重複執行；開頭前置守衛：缺 99 的欄位、檢視或權限碼就中止）、`.verify.sql`（唯讀，13 列 ok 全 true）、`.rollback.sql`（還有「總務暫管中」的清單時中止）。DEV 對應 `supabase/workspace-dev/20261204140000_ga_handover.sql`（`scripts/apply-workspace-ga-handover-dev.cjs`，加 `--rollback` 還原）。前置：99。規格第 7 節。
- 內容：8 張新表（店長交接單與設備快照、人員設備交接單與設備快照、總務暫管清單與設備、單據歷程、設備保管人事件；全部開 RLS，只有 service_role 可讀寫，使用者端只能呼叫函式）；11 個函式 `ga_ws_handover_create／check／sign／close／cancel`、`ga_ws_custody_handover_create／update／sign／close／cancel`、`ga_ws_custody_holding_transfer`；內部小工具 `ga_handover_log`、`ga_handover_signature_ok`、`ga_handover_user_can_sign`；3 條單號序列；`ga_equipment_custody_v` 加保管狀態 `GA_HOLDING`（總務暫管中，其餘既有四種狀態與欄位不變）。
- 規則：同一門市同時只能有一張進行中的店長交接單；只有單上的交出店長與接收店長能點收、簽名各自那一欄（總務也不能代簽），兩位都要有 `general_affairs.handover.sign`；每項設備都點收後才能簽名，有差異必須寫說明；雙方簽完才能由總務結案。人員設備交接單：沒有保管設備不能開單；一人同時只有一張進行中；簽名（電子或登記紙本已簽）後才能結案；有接手人就逐台把 `custodian_employee_id` 換成接手人並寫 `ga_custody_events`，沒有接手人就建一份暫管清單並清空保管人（設備仍留在原使用單位）；暫管清單可整份轉給新人（已被刪除、已有保管人或已移到門市的設備略過並記錄）。
- 權限：不新增權限碼、不授權給任何角色。`handover.manage`／`handover.sign` 由 99 建立並授權給 `admin`；總務角色要勾 `handover.manage`、店長角色要勾 `handover.sign`、人資要勾 `custody.view`（人員異動畫面的保管設備提醒），都在權限勾選頁另外授權；正式區 `has_permission` 不檢查 `roles.is_active`、沒有 admin 放行，函式內的權限檢查語意相同。簽名圖存在資料表欄位（PNG／JPEG／WebP data URL，1.5MB 內，與巡店簽名同規格）。
- 前端：店長交接單（列表、內容、單上 QR 開手機簽收頁、逐項點收與電子簽名、總務結案）、人員設備交接單（建單、列印含簽名欄、電子簽名或紙本已簽、結案、取消）、總務暫管清單（整份轉給新人）；人員異動畫面選到有保管設備的人會顯示提醒（不擋作業）。API 掛在 `/api/workspace/general-affairs/handovers`、`custody-handovers`、`custody-holding`、`custody-reminder`。
- 守衛與維護提醒：`103.sql` 與 `.rollback.sql` 開頭都有檢視守衛，`ga_equipment_custody_v` 不是 99 版或 103 版形狀（欄位或定義被別的補丁改過）就中止，不會靜默蓋掉。新增 `ga_custody_held_employees`（建單挑人在資料庫端分組，只給 service_role）。人員交接結案與暫管轉移會略過已報廢的設備並記錄。`GA_HOLDING`（總務暫管中）看的是「設備還在未轉出的暫管清單」，不是即時實況：暫管中的設備若被別處手動指定保管人再清空，會又顯示暫管，所以改保管人請一律走交接流程。
- 已知限制：交接單建好後不會跟著設備異動更新快照（要重來就取消後重建）；店長交接不改設備資料（門市設備的保管人本來就是即時算該店現任店長）。

## 104 總部與倉庫設備的轉移單與報廢單（T1，2026-12-05，DEV 已實跑，正式區尚未套用，等使用者同意）

- 檔案：`104_ga_hq_transfer_scrap.sql`（可重複執行；開頭前置守衛與 9 個函式的 md5 守衛）、`.verify.sql`（唯讀，全部 ok 為 true）、`.rollback.sql`（已有總部或倉庫的轉移單、報廢單、PLACE_TRANSFER 異動紀錄時中止，不刪任何資料）。DEV 對應 `supabase/workspace-dev/20261205100000_ga_hq_transfer_scrap.sql`（`scripts/apply-workspace-ga-hq-transfer-scrap-dev.cjs`，加 `--rollback` 還原）；DEV 整合驗證 `node scripts/check-ga-hq-transfer-scrap-dev.cjs`（交易內 60 項，整筆回滾不留資料）。
- 前置：99（`ga_equipment.store_id` 可空與 `ga_equipment_placement_check`）。**套用前請先唯讀核對正式區 9 個函式現行 md5 確實是原版**（DEV 已確認：`ga_ws_transfer_create` c0895e16…、`ga_ws_transfer_confirm_handover` 1a77fd84…、`ga_ws_transfer_confirm_receive` c9b96e56…、`ga_ws_correct_asset_store` 9f7d5794…、`ga_ws_asset_move_preview` 3777875f…、`ga_ws_scrap_candidates` 8d02a7c9…、`ga_ws_scrap_save` 2fb77730…、`ga_ws_scrap_action` 566a78ce…、`ga_ws_transfer_cancel` ef5a8cba…）；不是原版會整支中止、不做任何修改。
- 轉移單：轉出端與轉入端都可以是「門市」「總部使用單位（可帶保管員工，可空）」「倉庫（庫存位置）」。轉到門市時清空使用單位、庫存位置、保管人；轉到總部要選使用單位；轉到倉庫要選庫存位置；完成時依 `ga_equipment_placement_check` 設定欄位。門市端仍由該店店長確認交出／收到，總部或倉庫端由有 `general_affairs.equipment.manage` 的總務確認（正式區 `has_permission` 不檢查 `roles.is_active`、沒有 admin 放行）。完成事件：門市對門市仍是 `STORE_TRANSFER`（行為不變，仍會把進行中的維修單一起搬走），其餘是新類型 `PLACE_TRANSFER`（不搬維修單）。設施只能在門市之間轉移。
- 資料表變更：`ga_asset_transfers` 的 `from_store_id／to_store_id` 放寬可空，新增 `from_kind／to_kind`（預設 STORE）、`from_department_id／from_location_id／to_department_id／to_location_id／to_custodian_id`、`from_place／to_place`（發起當時的顯示文字）與形狀限制；`ga_asset_events` 新增 `from_place／to_place` 並擴充事件類型限制；`ga_equipment_scrap_orders` 的 `store_id` 放寬可空，新增 `place_label／source_type／source_id`。既有資料列全部維持原樣。
- 報廢單：總部與倉庫設備（`store_id` 為空）也能開單，流程與權限與門市相同（建單／送出／撤回要設備管理權限，確認／駁回要設備報廢確認權限且不可自己確認，回報已處理由總務代報且不算「代報」標記）。候選設備與清單的「門市」欄改顯示放置處文字。
- 內部函式 `ga_scrap_create_draft(p_equipment_ids uuid[], p_reason text, p_actor uuid, p_source text DEFAULT 'MANUAL', p_source_id uuid DEFAULT NULL, p_disposal_method text DEFAULT 'DISCARD', p_replacement_equipment_id uuid DEFAULT NULL, p_request_id uuid DEFAULT NULL) RETURNS jsonb`：建立報廢單草稿（DRAFT），總務手動建單（`ga_ws_scrap_save`）與日後盤點核准後的盤虧共用；只有 service_role 與其他 SECURITY DEFINER 函式可執行。每台設備各自判斷，不合格的略過並回報：`{"created":[{"equipment_id","id","scrap_no"}],"skipped":[{"equipment_id","code","reason"}]}`，code 為 NOT_FOUND／ALREADY_OPEN／EQUIPMENT_NOT_ELIGIBLE；參數不合法直接丟例外；不檢查權限（呼叫端負責）。來源寫進報廢單 `source_type／source_id` 與 CREATED 事件。
- 其他：移除 99 的 `HQ_EQUIPMENT_UNSUPPORTED` 擋板（兩個觸發器與 `ga_hq_equipment_unsupported`）；`ga_ws_correct_asset_store` 遇到總部或倉庫設備回白話提示（要換地點請用轉移單）；`ga_ws_asset_move_preview` 對總部設備回空清單；新增內部函式 `ga_place_label／ga_equipment_place_label`（放置處顯示文字）。不動 `asset_code` 取號、`ga_ws_po_receive`、`ga_ws_po_dispatch`、`ga_validate_equipment`。
- 前端：轉移單頁與發起視窗可選轉入地點類型（門市／總部單位＋保管人／倉庫），總部或倉庫端的單由總務在「待我處理」確認；設備詳情異動紀錄顯示轉出轉入文字；報廢單候選與清單顯示放置處。API：`/api/workspace/general-affairs/transfers/targets`（單位與庫存位置）、`/transfers/targets/employees?q=`（保管人搜尋）。
- 審查補強：發起轉移單時若設備有進行中的報廢單（草稿、待確認、待處理），回 409「這項資產有進行中的報廢單，請先處理」（code OPEN_SCRAP），避免確認收到時被觸發器攔下或總部／倉庫互轉後報廢單的放置處過期；取消轉移單（`ga_ws_transfer_cancel`）的異動事件改帶 `from_place／to_place`，總部或倉庫轉移單被取消後異動紀錄仍看得到轉出轉入。還原檔現在可重複執行（欄位已移除時略過檢查）。
- 提醒：套用 104 之後，99 的「總部設備不能開轉移單／報廢單」擋板消失；舊版 Next.js 沒有轉移單與報廢單的路徑，不受影響。

## 105 判斷改成不編號時作廢舊財產編號（2026-12-05，DEV 已實跑，正式區尚未套用，等使用者同意）

- 檔案：`105_ga_property_none_void.sql`（可重複執行）、`.verify.sql`（唯讀，7 列 ok 全 true）、`.rollback.sql`（換回 101 版函式）。DEV 對應 `supabase/workspace-dev/20261205110000_ga_property_none_void.sql`（`scripts/apply-workspace-ga-property-none-void-dev.cjs`，加 `--rollback` 還原）。前置：99、100、101。規格 `../ga-item-master-spec.md` 第 10 節第 2 點。
- 內容：只替換 `ga_ws_property_change_judgement`（簽章不變；能把 `property_type` 改成 `NONE` 的唯一路徑，期初建檔與到貨建卡只對沒有編號的新設備判斷，草稿修改函式不改類別）。改成不編號時，已有的財產編號在同一交易內作廢（寫 `PROPERTY_NO_VOIDED` 事件）並清空 `property_no／serial／sub／batch`，不用再勾「重新產號」；只限建檔確認前（DRAFT），已確認一律回 `CONFIRMED_LOCKED`。另把現有「DRAFT 且不編號卻有編號」的件整理掉（作廢並留事件；已確認的不動）。前端：改判斷視窗在選不編號時提示「現有編號會一併作廢」。
- 守衛：函式本文（忽略 CR）md5 必須是 101 套用後版本（`f59e10f31595e8b5ec624fe831203fff`）或已是 105 版（`b46606ae6719dfdf39dbe20957a6cd39`），否則中止、不改任何東西。**套用前請先唯讀核對正式區現行 md5**（DEV 已確認；正式區本次沒有連線）。不動 `asset_code` 取號、`ga_ws_po_receive`、`ga_ws_po_dispatch`。

## 106 盤點後續：盤虧報廢草稿與盤盈補建卡待辦（T4，2026-12-05，DEV 已實跑，正式區尚未套用，等使用者同意）

- 檔案：`106_ga_stocktake_followup.sql`（可重複執行；開頭前置守衛與 2 個函式的 md5 守衛）、`.verify.sql`（唯讀，10 列 ok 全 true）、`.rollback.sql`（已有補建卡待辦資料或其事件時中止，不刪任何資料；可重複還原）。DEV 對應 `supabase/workspace-dev/20261205120000_ga_stocktake_followup.sql`（`scripts/apply-workspace-ga-stocktake-followup-dev.cjs`，加 `--rollback` 還原）；DEV 整合驗證 `node scripts/check-ga-stocktake-followup-dev.cjs`（交易內 38 項，整筆回滾不留資料）。前置：102（盤點）與 104（內部函式 `ga_scrap_create_draft`）。規格 `../ga-item-master-spec.md` 第 10 節第 4 點。
- 內容：
  1. 替換 `ga_ws_stocktake_transition`（簽章不變，只動核准）：盤虧（判定不在）或處理方式為「轉報廢」的設備，核准時呼叫 `ga_scrap_create_draft` 建立報廢單草稿（一台一張，來源 `STOCKTAKE`＋計畫 id，原因帶盤點計畫號與計畫名稱，建單人是核准的主管）；已報廢、非使用中或已有進行中報廢單的設備略過，原因記在該項目的 `apply_result` 與核准事件。盤盈且清冊外（沒有設備卡）的項目寫入新表 `ga_stocktake_card_todos`。回傳與 `APPROVED` 事件新增 `scrap_drafts`、`scrap_skipped`、`card_todos`（原有 `follow_scrap` 等欄位照舊）。
  2. 替換 `ga_stocktake_default_disposition`：盤虧設備沒指定處理方式時預設改為「轉報廢」（原本是待查）；複盤時明確選待查或不處理的照選的，不產生草稿。
  3. 新表 `ga_stocktake_card_todos`（補建卡待辦：計畫、盤點項目〔唯一〕、名稱、地點、掃到的資訊 jsonb、狀態 OPEN／DONE／CANCELLED、完成時連結的設備 id、完成與取消人時間原因；RLS 只開 service_role）；兩個使用者函式 `ga_ws_stocktake_card_todo_complete`（結案並連結設備，要財產管理權限，設備必須是待辦建立之後新建且沒連結過別筆）與 `ga_ws_stocktake_card_todo_cancel`（要填原因 300 字內，盤點管理或財產管理權限）；盤點事件類型新增 `CARD_TODO_DONE`、`CARD_TODO_CANCELED`。
  4. 前端：盤點計畫內容頁列出盤虧產生的報廢單與補建卡待辦（盤點計畫清單頁也列所有待處理的待辦）；補建設備卡會開期初建檔單筆新增並帶入名稱、序號與盤點註記，建好後待辦自動結案（單筆新增 API 多收選填的 `stocktakeTodoId`）；報廢單詳情顯示來源是哪一份盤點。
- 守衛：2 個既有函式本文（忽略 CR）md5 必須是原版（`ga_ws_stocktake_transition` 為 `7b0144ca86f85b0db245baa3a0f1de3f`、`ga_stocktake_default_disposition` 為 `c24337f86659c9f14b7afa35a3d8f3b0`，與 102 檔內函式本文相同）或已是 106 版（`d4d0e1146f976bedac5f74bf257c7981`、`075745a307798afc5821621047a4b566`），否則整支中止、不改任何東西。**套用前請先唯讀核對正式區現行 md5**（DEV 已確認；正式區本次沒有連線）。不動 `asset_code` 取號、`ga_ws_po_receive`、`ga_ws_po_dispatch`；不新增權限碼。
- 套用順序：102 → 104 → 106（106 不依賴 105）。
- 補強（整合驗證後）：還原檔加上 md5 守衛（兩個函式現行本文必須是 106 版或原版，否則中止、不改任何東西，可重複還原）；單筆新增帶補建卡待辦時，數量必須為 1（API 與預檢都擋，畫面鎖住數量欄），避免一個待辦連結到多台設備。

## 99～106 整合驗證與上線順序（2026-12-05 整合驗證，DEV 已確認；正式區尚未套用，等使用者同意）

- **套用順序（不能換）：99 → 100 → 101 → 102 → 103 → 104 → 105 → 106。** 各檔前置：100 需要 99；101 需要 99、100（101 會用字串替換改寫 99 的 `ga_ws_property_change_judgement`，檔內有預期字串檢查）；102、103 需要 99～101 的設備與財產欄位；104 需要 99（`ga_equipment_placement_check`）與既有轉移單、報廢單；105 需要 99、100、101；106 需要 102 與 104（`ga_scrap_create_draft`）。每份都可重複執行，套用後各自跑 `.verify.sql`（全部 ok 為 true）。
- **同一函式被多份檔案替換的對照（沒有互相覆蓋，最後一版為準）**：
  - `ga_ws_property_change_judgement`：99 建立 → 101 字串替換 → 105 整支替換。105 守衛接受 101 版 `f59e10f3…` 或 105 版 `b46606ae…`；不要在 105 之後重跑 99 或 101（101 重跑時預期字串已不存在，會中止，不會蓋回）。
  - `ga_ws_stocktake_transition`、`ga_stocktake_default_disposition`：102 建立 → 106 替換。106 守衛接受 102 版（`7b0144ca…`、`c24337f8…`）或 106 版（`d4d0e114…`、`075745a3…`）；不要在 106 之後重跑 102（會蓋回舊版）。
  - 104 替換的 9 個轉移單與報廢單函式：原版來自 M7/M8 與 ga-s2 的舊檔，104 之後沒有其他檔案再替換。`ga_ws_transfer_create` 在 104 改成 9 個參數的新簽章（舊簽章保留不動，守衛分別檢查）。
  - 不動項目在 99～106 全部一致：`asset_code` 取號、`ga_ws_po_receive`、`ga_ws_po_dispatch`、`ga_next_equipment_asset_code`。
- **DEV 現行版本核對（2026-12-05 唯讀查詢）**：12 個被替換的函式現行本文 md5 都等於最後一版（105：`b46606ae…`；106：`d4d0e114…`、`075745a3…`；104：`ga_ws_transfer_create` 為 `6aa1a78c…`、`ga_ws_transfer_cancel` 為 `8a208fe7…`，其餘 7 個為各自的 104 版）。
- **正式區套用前必做**：唯讀核對正式區上述函式現行 md5 是否為各檔守衛接受的「原版」（104 的 9 個原版值、105 的 101 版、106 的 102 版）；不符時該檔會整支中止、不改任何東西。另外唯讀查「已確認且不編號卻有編號」的設備筆數（105 只整理草稿，已確認的要走異動流程個案處理）。
- **跨功能整合驗證**：`node scripts/check-ga-cross-features-dev.cjs`（`tests/integration/GAXC.cross-features.sql`，交易內 19 項，整筆回滾）：總部設備轉門市、再轉回倉庫、倉庫設備報廢（含報廢中不能發起轉移）、草稿件改成不編號後財產編號作廢清空並留事件。
- **2026-12-05 正式區唯讀核對（agent 執行，`99-106_precheck.readonly.sql`，BEGIN READ ONLY…ROLLBACK）**：全部 ok 為 true。100 與 104 守衛檢查的 10 個函式現行 md5 都是原版；99 的兩段預期字串都在；前置資料表與函式齊全；新表、新欄位、新權限碼、門檻 key 都還不存在（不會撞名）；`admin` 角色存在。現況：設備 2 筆（同一門市的兩台印表機，測試資料）、料件 0 筆、報廢單 1 筆、轉移單 0 筆、到貨直接建設備的採購品項 1 筆、組織單位 39 個、總部員工（store_id 為空）12 人。105、106 守衛檢查的是 101、102 套用後的版本，依序套用即符合。
- **2026-12-05 正式區套用 99 → 100 → 101（agent 執行，使用者同意）**：三份都成功，各自 `.verify.sql` 全部 ok 為 true（99：23 項、100：7 項、101：10 項）。套用前先經使用者同意刪除測試資料：設備 2 筆（PR0120261120001、PR0120190315001）、報廢單 1 筆（連帶 6 筆報廢事件、2 筆照片紀錄）、設備附件 2 筆，刪後設備與報廢單皆為 0。報廢照片與設備附件在 Storage 的實體檔未刪。採購單上 EPSON L6490 那一筆 DIRECT_ASSET 品項保留。102～106 尚未套用。權限只給了 admin，其他角色等使用者要開放時再到勾選頁勾。
- **2026-12-05 正式區套用 102 → 103 → 104 → 105 → 106（agent 執行，使用者同意）**：五份都成功，各自 `.verify.sql` 全部 ok 為 true（102：10 項、103：14 項、104：21 項、105：7 項、106：10 項）。99～106 至此全部套用完畢。
- **107 期初建檔匯入上限 2,000 列（DEV 已實跑；正式區 2026-12-06 經使用者同意已套用：套用前唯讀核對 md5 為 101 原版 ffba5a91…、無匯入批次、無設備，套用後 verify 10 項全 ok）**：`107_ga_opening_import_2000.sql` 只替換 `ga_ws_property_opening_import`（簽章、回傳格式、錯誤訊息、權限判斷都不變），把單次上限由 300 列／300 件提高到 2,000 列／2,000 件；單列數量上限 999（財產子編碼 3 碼）。舊版逐列迴圈每件約 11～20 毫秒、2,000 件預檢要 35 秒以上，超過使用者身分的 8 秒語句逾時；新版改成整批集合運算（暫存表＋逐項 UPDATE 檢查＋一次鎖定並計算品號、財產流水碼、設備卡號＋設備與財產事件各一個 INSERT），DEV 實測 2,000 件（每列新品號、混合舊品號補品類）預檢與寫入約 4～6.5 秒（使用者身分、8 秒語句逾時下）；仍是「有錯整批不寫」、預檢仍真的寫入再整段撤回，使用者身分的權限檢查不變。前置：99、101 已套用（不依賴 102～106，可在 106 之後套用）。守衛接受 101 套用後的原版（md5 `ffba5a91305bd7ab906ae2e0e60194b1`）或 107 版（`f02654efd316ea5161fa69dbe276a6d9`），否則整支中止、不改任何東西；**107 之後不要重跑 101（會把函式蓋回 300 列版）**。還原：`107_ga_opening_import_2000.rollback.sql`（換回 101 的 300 列版）；驗證：`107_ga_opening_import_2000.verify.sql`（唯讀，全部 ok 為 true）。套用前必做：唯讀核對正式區 `ga_ws_property_opening_import` 現行 md5 是否為 `ffba5a91…`。DEV 現行函式 md5 已核對與 101 原版相同（套用前）、與 107 版相同（套用後）。**審查後修正（已含在目前的 107）**：(1) 修正品號流水撞號（同檔同時有「舊品號補品類」與「同品類新品號」時會 23505）；(2) 暫存表一律 `pg_temp.` 明確 schema、建立前先 DROP，同交易可連續呼叫；(3) 全域匯入鎖改 `pg_try_advisory_xact_lock`：預檢取不到回 409「有人正在匯入，請稍後再預檢」，正式匯入最多等 3 秒再回 409「有人正在匯入，請稍後再按匯入」（不用阻塞鎖，避免被 8 秒語句逾時打斷）；同識別碼同時送出也是最多等 3 秒回 409；(4) 序號列不存在時先 `INSERT … ON CONFLICT DO NOTHING`（last_value 0，與既有取號函式的 upsert 語意相同）再 `FOR UPDATE`，併發取號會在同一列排隊；(5) 寫入階段整批 INSERT 失敗時，從錯誤細節對回列號（「可能是第 N 列」），對不到請重新預檢；資產分類碼不存在改成預檢就報在該列；(6) **日期格式比舊版嚴格：只收 `YYYY-MM-DD`、年份 1900–2099**。整合測試（以使用者身分、整筆回滾）：`node scripts/check-ga-opening-import-dev.cjs`（`tests/integration/GAIM.opening-import.sql`，30 項）；混合檔速度：`node scripts/perf-ga-opening-import-dev.cjs --rows=2000 --names=unique --timeout=8s --mixed-legacy`。既有限制不變：同一個第二層設備分類、同一個取得日期一天最多 999 件設備卡號；每個品類新品號最多 999 個（舊版超過時錯誤訊息是「欄位值不在允許的範圍」，新版會明確說明）。速度實測腳本：`node scripts/perf-ga-opening-import-dev.cjs --rows=2000 --names=unique --timeout=8s`（交易內撤回，不留資料；`--uncap` 量舊版、`--prof` 看各段耗時、`--fingerprint` 比對新舊寫入結果一致）。
- **108 交接唯讀權限（2026-12-06 決定；DEV 已實跑；正式區 2026-12-06 經使用者同意已套用：套用前唯讀核對 handover.manage、sign 存在、view 尚未存在，套用後 verify 6 項全 ok；套用順序在 107 之後）**：`108_ga_handover_view.sql` 新增權限碼 `general_affairs.handover.view`（白話：可查看店長交接單、人員設備交接單與總務暫管清單，不能建單、簽名登記、結案或轉給新人），預設只給 `admin` 角色（同 99 的做法），其他角色（例如人資主管）要用權限勾選頁自己勾。讀取（清單、內容、列印、選人員）在 Next API 層接受 view 或 manage；建單、編輯、簽名登記、結案、取消、整份轉給新人仍只認 `handover.manage`（店長點收簽名仍是 `handover.sign`）。資料庫的 `ga_ws_*` 交接函式全是寫入類、仍只認 manage，所以 **108 沒有替換任何函式、沒有 md5 守衛要比對**（也因此不需要 103 原版 md5）；前置只要 99 已套用。可重複執行。還原：`108_ga_handover_view.rollback.sql`（刪 role_permissions 與權限碼；**注意 rollback 會清掉所有角色的 handover.view 授權，不只 admin；rollback 前先記下哪些角色勾過，必要時改勾 handover.manage，但 manage 含建單、簽名登記、結案等寫入能力**）；驗證：`108_ga_handover_view.verify.sql`（唯讀，權限存在、只有 admin 有、103 的建單與轉移函式仍由 manage 守門，全部 ok 為 true）。正式區 has_permission 語意（不檢查 roles.is_active、沒有 admin 放行）不受影響：本補丁只加權限碼與 admin 角色授權。

- **109 料件分類非必填（總務整併 A3，2026-12-06；DEV 已實跑，正式區只寫未套用，等使用者同意）**：`109_ga_part_category_optional.sql` 把 `ga_parts.category_id`（舊料件分類）放寬可空，並用字串替換改 `ga_validate_part`：分類有值才檢查有效（簽章不變）。新增料件改由 API 強制選品類（品號依品類自動產生，不能手打），不再要求舊料件分類；欄位先保留，第二批才刪。守衛：`ga_validate_part` 本文（忽略 CR）md5 必須是原版 `fdc6e61ce7c85b4652cba5eeb70334a1` 或 109 版 `0f93817339fc1c643debb0355601cbd2`，否則中止、不改任何東西；**套用前請先唯讀核對正式區現行 md5**（DEV 已確認原版；正式區本次沒有連線）。還原：`109_ga_part_category_optional.rollback.sql`（有沒有分類的料件時中止）；驗證：`109_ga_part_category_optional.verify.sql`（3 列 ok 全 true）。DEV 對應 `supabase/workspace-dev/20261206130000_ga_part_category_optional.sql`（`scripts/apply-workspace-ga-part-category-optional-dev.cjs`，加 `--rollback` 還原）。本補丁不呼叫 has_permission，不受正式區語意差異影響。

- **110 採購品項必須選品號（總務整併 A4，2026-12-06；DEV 已實跑，正式區只寫未套用，等使用者同意）**：`110_ga_po_item_part_required.sql` 用字串替換改兩個函式（簽章不變）：(1) `ga_po_items_apply`：到貨方式為「入總部庫存」或「到貨直接建設備」的品項沒有品號就擋（錯誤碼 `PART_REQUIRED`，白話訊息；原本只擋入庫）；只有「只登錄到貨」可以只填自由品名（運費、安裝費）。(2) `ga_po_make_equipment`：驗收／配發建設備卡時採購品項沒有品號就擋（舊資料保護）。守衛：`ga_po_items_apply` 本文（忽略 CR）md5 必須是原版 `501cc400ec825ae3ba547b1350c76e25`（含 B1 含稅版）或 110 版 `4e39e6aa6a90bb36db342dc35005a8f1`；`ga_po_make_equipment` 必須是 100 版 `07a6af9eaf57653ab13c6e0df47a4cd1` 或 110 版 `e0e56e3e2cbc914f979fb49bf2bbdabd`，否則中止。**套用前請先唯讀核對正式區現行 md5**（DEV 已確認，正式區本次沒有連線）。前置：100 已套用；套用後不要重跑 100。還原：`110_ga_po_item_part_required.rollback.sql`；驗證：`110_ga_po_item_part_required.verify.sql`（4 列 ok 全 true）。注意：正式區採購單上既有一筆 DIRECT_ASSET 無品號的品項（EPSON L6490），再編輯該採購單儲存時會被要求補選品號，到貨建卡也會被擋，套用前請先處理或補品號。　**正式區套用 110 前要先處理**：正式區有一筆舊採購單（EPSON L6490）的品項是「自由品名＋到貨直接建設備」，110 之後這種品項儲存會被擋（編輯畫面已用紅字提示改選料件）；套用前先請使用者決定改選料件或結案。

- **111 舊 Excel 匯入只收設施（總務整併第一批 A2，2026-12-06；DEV 已實跑，正式區只寫未套用，等使用者同意）**：`111_ga_import_assets_facility_only.sql` 只替換 `ga_ws_import_assets`（簽章、回傳格式、設施處理、防重複識別碼都不變）：類型填「設備」的列在預檢與寫入都逐列報錯「設備請改用期初建檔匯入」，整批不寫入；不再檢查設備管理權限。畫面（`AssetImport.vue`）與 API（`asset-import.ts` 預檢）同步擋設備列，標題改「設施 Excel 匯入（暫時）」，設施併入商品主檔（第二批）後再整個關閉。原預留編號 109 已被 109（料件分類非必填）、110（採購品項必須選品號）使用，所以本檔是 111。守衛：函式本文（忽略 CR）md5 必須是原版（`m7m8-sql/23-b2-import-history.sql`，`7fc7299dcd2e2f7acc1f74adc009cbc6`）或 111 版（`bf9705a97af961975f2401f668553d35`），否則中止、不改任何東西；套用前請先唯讀核對正式區現行 md5。檔案：`.sql`（可重複執行）、`.verify.sql`（唯讀，6 列 ok 全 true）、`.rollback.sql`（換回原版，守衛同）。DEV 對應 `supabase/workspace-dev/20261206140000_ga_import_assets_facility_only.sql`（`node scripts/apply-workspace-ga-import-facility-only-dev.cjs`，加 `--rollback` 還原）。不依賴其他補丁編號。　109、110、111 三份互相獨立（109 改 `ga_validate_part`、110 改兩個採購函式、111 改匯入函式），可任意順序套用，各自的 md5 守衛獨立檢查。

## 第二批 112～113（總務整併第二批地基，2026-12-06；DEV 已實跑，正式區只寫未套用，等使用者同意；計畫 `../ga-consolidation-batch2-plan.md`，使用者定稿決定第 7 節）

- **套用順序：112 → 113**（之後還有 114～119，另行撰寫；118 是最後一支 M8 DROP，原「正式區清理」補丁已取消）。前置：99～111 已套用。各自可重複執行，套用後各跑 `.verify.sql`（112 共 20 列、113 共 30 列，ok 全 true）。**套用前請先唯讀核對**：`112-113_precheck.readonly.sql`（`BEGIN READ ONLY … ROLLBACK` 包起來執行；21 個被替換函式的現行 md5 是否為預期的前一版、新物件尚未存在、07 品類代碼沒被佔用、設備筆數）。DEV 在套用 112 前實測：46 列全 ok。
- **112 `ga_b2_foundation`**（DEV `20261207100000_ga_b2_foundation.sql`，`node scripts/apply-workspace-ga-b2-foundation-dev.cjs`，加 `--rollback` 還原）：品類加 4 個必填旗標 `requires_brand／requires_model／requires_serial_number／requires_warranty`（預設 false，`ga_ws_item_category_save` 收這 4 個 payload 欄位）；管理分類 `07 設施`＋品類 SIGN 招牌／AIRC 空調／CNTR 櫃台／RENO 裝潢整修（標籤 BIG、耐用年數 3、資產分類碼 51／31／51／21）；`ga_item_needs_card`（4 參數版）納入 07；新表 `ga_card_no_seq`＋`ga_next_card_no(品類 id, 取得日期)`（只有 service_role 可執行；格式 `MONI20261206001`；同品類同日 advisory lock、掃現有最大值、超過 999 報 `CARD_NO_LIMIT`、沒給日期用台北今日）；新函式 `ga_part_needs_card(品號 id, 含稅單價)`（01、02、06、07 一律 true，03/04/05 單價≥列管門檻或資訊儲存才 true；登入者可呼叫）；`ga_parts` 加 `default_warranty_months`（0～120）與 `label_position_note`（≤200 字）；新表 `ga_part_label_images`＋3 個 RPC `ga_ws_part_label_note_set／ga_ws_part_label_image_set／ga_ws_part_label_image_clear`（權限 `general_affairs.item_master.manage`，圖片路徑必須在 `parts/{品號 id}/label-position/` 底下）；設備狀態新增 `IN_STOCK`；`ga_asset_events` 事件類型新增 `CARD_CREATED`、`CARD_ISSUED`；`ga_equipment.category_id` 放寬可空。守衛 3 個函式：`ga_ws_item_category_save`（前一版 `08003a74…`）、`ga_item_needs_card` 4 參數版（`367aaf32…`）、`ga_item_mgmt_guard`（`52b9eae9…`）。
- **113 `ga_b2_card_from_part`**（DEV `20261207110000_ga_b2_card_from_part.sql`，`node scripts/apply-workspace-ga-b2-card-from-part-dev.cjs`，加 `--rollback` 還原）：18 個函式整支替換、3 個新函式。重點：`ga_validate_equipment` 改由品號帶出品類與旗標、新卡號（`part_id` 為空只略過、不取號；序號必填對 `IN_STOCK` 的卡放寬）；新 `ga_po_make_card`；`ga_ws_po_receive` 入庫即建卡（錯誤碼 `DIRECT_NOT_CARD`、`SERIAL_REQUIRED`、`SERIAL_DUPLICATE`、`SERIALS_INVALID`、`TOO_MANY_SERIALS`、`ASSET_QUANTITY_INTEGER`、`ASSET_QUANTITY_LIMIT`；到貨列新增選填 `serials`；回傳 `cards_created`）；`ga_ws_po_dispatch` 固定回 409 `DISPATCH_RETIRED`；`ga_ws_po_receipt_void` 建卡行一律 `RECEIPT_ASSET_CREATED`；`ga_ws_inv_post`／`ga_ws_inv_add_location_parts` 擋 01/02/06/07 品號 `CARD_PART_NO_QTY`；`ga_ws_transfer_confirm_receive` 轉到倉庫 ACTIVE→IN_STOCK、離開倉庫 IN_STOCK→ACTIVE；**D10：設施（管理分類 07）設備卡的轉移單目的地只能是門市**（`ga_ws_transfer_create` 回 400 `FACILITY_STORE_ONLY`「設施只能轉到門市」，另有觸發器 `trg_ga_asset_transfers_facility_card_store_only` 當最後防線）；`ga_scrap_equipment_problem`、`ga_ws_scrap_candidates` 讓 `IN_STOCK` 的卡也能報廢；`ga_po_serial_conflict` 參數改品號 id（先 DROP 再建）、`ga_ws_onboarding_set_serial` 同步。守衛 18 個既有函式的前一版 md5 見檔內與 `112-113_precheck.readonly.sql`。不動 `ga_po_make_equipment`（M8 才刪）、`ga_next_equipment_asset_code`、舊設備分類／範本表。
- **函式備份與還原**：兩支都把前一版函式定義備份在 `ga_m7m8_function_backups`（鍵 `ga_b2:<簽章>`，已有備份就保留最初那份）；`.rollback.sql` 依備份換回前一版（DEV 已實測 113→112 依序還原後 precheck 46 列全 ok，再套回 112→113 verify 全 ok）。已有 `IN_STOCK` 的卡、建卡事件、卡號流水、範例圖、勾了旗標、使用 07 的品號時還原會中止，不刪任何資料。
- **歷史 `.verify.sql` 只適用於當時版本**：99、101、105、107 的 verify 內有 `ga_next_equipment_asset_code(NEW.category_id, NEW.purc` 之類字串或舊函式 md5 檢查，113 之後重跑會失敗（不是壞掉，是函式已換新版）；113 之後請改看 113 的 verify。
- DEV 整合驗證（交易內、整筆回滾、95 項）：`node scripts/check-ga-b2-card-no-dev.cjs`（`tests/integration/GAB2.card-no.sql`）：卡號格式／999 上限／台北日、驗證器旗標、`ga_part_needs_card` 資料點、驗收建卡（卡與數量並存、替代品、序號、200 張上限、直送只許卡品項）、庫存護欄、轉移狀態切換與 D10、貼標說明與範例圖、品類旗標。

- **114 `ga_b2_req_card_issue`**（總務整併第二批 M3，2026-12-06；DEV `20261207120000_ga_b2_req_card_issue.sql`，`node scripts/apply-workspace-ga-b2-req-card-issue-dev.cjs`，加 `--rollback` 還原；正式區只寫未套用，等使用者同意；前置 112、113）：需求單「選卡出庫」。新表 `ga_card_issues`（出庫單，單號 `CIS-YYYYMMDD-NNN` 台北日；唯一鍵 `(request_id, idempotency_key)`）、`ga_card_issue_items`（單上每張卡的卡號、財產編號、序號、來源位置快照）；只給 SELECT（料件處理查看／管理或該門市成員）。RPC：`ga_ws_req_card_issue(需求單 id, 卡 id 陣列 jsonb, 替代原因, 備註, 防重複識別碼)`（一次最多 200 張；同一交易內卡轉到需求單門市：`store_id`＝需求單門市、清掉倉庫位置、`IN_STOCK`→`ACTIVE`、卡號與財產編號不變、`source_request_id`＝需求單；寫 `CARD_ISSUED` 事件；沿用 `ga_part_fulfillment_documents`（`STOCK_ISSUE`，`document_id`＝出庫單 id、`document_no`＝出庫單號），所以 `ga_ful_recompute` 與 TS 履行規則不動）、`ga_ws_req_issuable_cards(需求單 id, 品號 id, 位置 id, 上限)`（可選的卡，最舊在前，附能不能出與被擋原因）、`ga_ws_req_issue_pools(需求單 id, 品號 id)`（卡池與數量池、剩餘需求量、`card_only`）。錯誤碼：`CARDS_REQUIRED`、`TOO_MANY_CARDS`、`CARDS_INVALID`、`CARDS_DUPLICATED`、`CARD_NOT_FOUND`、`CARD_NOT_IN_STOCK`、`CARD_NO_PART`、`CARD_BLOCKED`（有進行中的設備轉移單或報廢單）、`SERIAL_REQUIRED`、`SUBSTITUTE_REASON_REQUIRED`、`OVER_REQUEST`、`INVALID_STATE`、`NOT_PART_STOCK`、`STORE_INACTIVE`、`IDEMPOTENCY_KEY_REQUIRED`。`ga_ws_req_stock_issue`：01、02、06、07 的卡品號回 409 `USE_CARD_ISSUE`（請改用選卡出庫；03、04、05 維持可數量出庫；重送舊流水不擋）；`ga_ws_wo_issue_part`（工單領料）遇卡品號回 409 `USE_CARD_TRANSFER`（請改用設備轉移單；工單領卡第三批才支援）。守衛 2 個函式：`ga_ws_req_stock_issue`（前一版 `398f5f8d…`）、`ga_ws_wo_issue_part`（前一版 `b8d25b6c…`）。驗證：`114_ga_b2_req_card_issue.verify.sql`（13 列 ok 全 true）；DEV 整合驗證（交易內、整筆回滾、39 項）：`node scripts/check-ga-b2-card-no-dev.cjs GAB2.card-issue.sql`。還原：`114_ga_b2_req_card_issue.rollback.sql`（已有出庫單或 `CARD_ISSUED` 事件就中止）。
- **115 `ga_b2_opening_import_v3`**（總務整併第二批 M4，2026-12-06；DEV `20261207130000_ga_b2_opening_import_v3.sql`，`node scripts/apply-workspace-ga-b2-opening-import-v3-dev.cjs`，加 `--rollback` 還原；正式區只寫未套用，等使用者同意；前置 112、113）：`ga_ws_property_opening_import` 整支改寫（簽章、回傳格式、2000 列與 999 件上限、冪等、財產編號規則都不變）：卡號改品類碼（4 碼）＋取得日期＋當天流水 3 碼，與 `ga_next_card_no` 共用流水表 `ga_card_no_seq`（預檢時算現有最大值、鎖流水列，超過 999 回報「已達上限 999」）；新品號 `category_id` 寫空（不再用「期初建檔設備」預設分類）；舊欄位 `equipment_category_code`、`part_category_code` 有填也忽略、不報錯（過渡一版）；品牌／型號／序號必填改看品類旗標（品牌型號本列沒填就看品號；序號對庫存中的卡放寬）；允許 07 設施品類；狀態新增 `IN_STOCK`：庫存位置的卡沒填狀態時預設「庫存中」，庫存中只能放庫存位置。`ga_ws_import_assets`（舊 Excel 匯入）改成全部拒收（設備、設施都不收，每列回「Excel 匯入已停用」）。守衛：`ga_ws_property_opening_import`（107 版 `f02654ef…`）、`ga_ws_import_assets`（111 版 `bf9705a9…`）。驗證：`115_ga_b2_opening_import_v3.verify.sql`（6 列 ok 全 true）；DEV 整合驗證：`node scripts/check-ga-opening-import-dev.cjs`（`GAIM.opening-import.sql`，45 項）。還原：`115_ga_b2_opening_import_v3.rollback.sql`（M8 刪掉舊設備分類表之後就不能還原）。
- **114～115 套用前唯讀核對**：`114-115_precheck.readonly.sql`（`BEGIN READ ONLY … ROLLBACK` 包起來執行；4 個被替換函式的現行 md5、112／113 已套用、新物件尚未存在）。套用順序：112 → 113 → 114 → 115（之後還有 116～118，另行撰寫）。

## 第二批 116～118（總務整併第二批：設施併入、型號範本與相容性併入品號、刪舊表；2026-12-06 寫好；116、117、117b DEV 已實跑，118 DEV 於 2026-12-09 M7 清空後演練完成（apply → verify 全 true → rollback → 再 apply → verify 全 true）；正式區全部只寫未套用，等使用者同意；計畫 `../ga-consolidation-batch2-plan.md`，使用者定稿決定第 7 節）

- **編號說明**：原計畫的 118 是「正式區印表機測試資料清理」，**正式區清理已手動完成**（2026-12-06；備份在 `backups/20261206_prod_printer_test_cleanup.backup.json`，逐表驗證通過；正式區 `ga_asset_code_sequences`、`ga_equipment_categories`、`ga_equipment_templates` 現在都是 0 筆，`ga_part_categories` 只剩 OPENING-EQUIP 1 筆），所以該補丁取消，**原 119（刪舊表）改編號為 118**。**主順序：112 → 113 → 114 → 115 → 116 → 117 → 117b → 118**（117b 必須在 118 之前；118 前置守衛會檢查 `ga_part_is_facility` 與 `idx_ga_equipment_asset_code_prefix` 存在，沒套 117b 就中止；`116-118_precheck.readonly.sql` 也有「117b 已套用」前置列）。前置：99～111 已套用。每號套用前先看 `116-118_precheck.readonly.sql`，套用後跑 `.verify.sql`（ok 全 true：116 共 35 列、117 共 24 列、117b 共 14 列、118 共 18 列）。
- **116 `ga_b2_facility_merge`**（總務整併第二批 M5；DEV `20261207140000_ga_b2_facility_merge.sql`，`node scripts/apply-workspace-ga-b2-facility-merge-dev.cjs`，加 `--rollback` 還原；前置 112、113）：設施併入設備卡（管理分類 07）後把「設施」資產類型從資料庫收掉。`ga_service_requests.facility_id` 欄位（連外鍵與索引）移除、需求單 `resource_type` 不再允許 FACILITY、報修標的約束只認設備卡；`ga_asset_events`、`ga_asset_transfers`、`ga_asset_transfer_moved_requests` 的 `asset_type` 只剩 EQUIPMENT，`ga_resource_attachments` 的 `resource_type` 拿掉 FACILITY；移除 `ga_asset_transfers_facility_store_only` 約束與設施附件觸發器 `trg_ga_resource_attachments_facility_onboarding_sync`；舊設施三表（`ga_facilities`、`ga_facility_categories`、`ga_facility_templates`）保留表與資料、停止新增（移除 3 個新增政策、`ga_validate_facility` 拒絕 INSERT、分類觸發器與分類函式不再支援 facility，批次 3 才 DROP）。24 個函式整支替換去除 FACILITY 分支（資產類型參數傳 FACILITY 回 400「資產類型錯誤」；`ga_wo_row` 的 `facility_id`／`facility_name` 仍回 null、`ga_ws_onboarding_progress` 的 `facility` 區塊仍回 0，方便前端過渡；`ga_ws_req_create` 傳 FACILITY 回 400 `FACILITY_RETIRED`；`ga_ws_category_usage` 傳 facility 回 410 `FACILITY_CATEGORY_RETIRED`）。**D10（使用者定稿，與原計畫不同）：不移除「設施只能轉門市」**——原「`asset_type = FACILITY` 只能門市對門市」的約束改由 113 的 `trg_ga_asset_transfers_facility_card_store_only` 觸發器與 `ga_ws_transfer_create` 依「卡的品號屬管理分類 07」判斷：設備轉移單 `to_kind` 必須是 STORE，否則 400 `FACILITY_STORE_ONLY`「設施只能轉到門市」；入庫建卡掛倉庫、需求單出庫轉門市不受此限。資料守衛：還有 FACILITY 的需求單、事件、轉移單、搬移紀錄、附件就整支中止。
- **117 `ga_b2_compat_to_part`**（總務整併第二批 M6；DEV `20261207150000_ga_b2_compat_to_part.sql`，`node scripts/apply-workspace-ga-b2-compat-to-part-dev.cjs`，加 `--rollback` 還原；前置 112）：型號範本與相容性併入品號。`ga_part_target_compatibilities.target_type` 只剩 `PART`（`target_id` = 主設備品號、`part_id` = 適用耗材品號），`ga_validate_part_target_compatibility` 重寫；`ga_ws_replace_target_compat('PART', 主設備品號, 耗材品號[], 版本)` 先檢查主設備品號、耗材清單，權限 `general_affairs.part.manage` 或 `general_affairs.item_master.manage`；刪品號（`ga_soft_delete_part`、`ga_ws_delete_part`）改連帶軟刪新相容性；`ga_validate_part` 不再查舊料件分類、新增 **D7：品類勾「必填保固」則品號必須填預設保固月數**（錯誤訊息 `WARRANTY_REQUIRED:` 開頭、SQLSTATE 23514）；`ga_ws_update_part_guarded` 可改欄位拿掉 `category_id`、`equipment_template_id`、加 `default_warranty_months`、`label_position_note`，錯誤碼 `WARRANTY_REQUIRED`／`PART_INVALID`（原 `TEMPLATE_INVALID`）；7 個範本 RPC（`ga_ws_save_template`、`ga_ws_delete_template`、`ga_ws_link_equipment_to_template`、`ga_soft_delete_equipment_template`、`ga_ws_template_label_note_set／image_set／image_clear`）簽章與授權不變，一律回 410 `TEMPLATE_RETIRED`。資料守衛：相容性表有 PART 以外的資料就中止。
- **118 `ga_b2_drop_legacy`**（總務整併第二批 M8，原計畫 119；DEV `20261207160000_ga_b2_drop_legacy.sql`，`node scripts/apply-workspace-ga-b2-drop-legacy-dev.cjs`，加 `--rollback` 還原、`--verify` 跑驗證；**DEV 2026-12-09 已演練：apply → verify 18 列全 true → rollback（舊表、欄位、8 個權限碼、52 筆角色授權、`ga_po_make_card` 全部回來）→ 再 apply → verify 全 true**；正式區 `118_ga_b2_drop_legacy.sql` 只寫未套用；前置 112～117 與 117b）：刪 `ga_equipment.category_id／template_id`、`ga_parts.equipment_template_id／category_id`、`ga_purchase_order_items.equipment_template_id`、`ga_stock_dispatches.equipment_template_id`；刪 6 張表（子表先刪：`ga_equipment_template_label_images`、`ga_part_compatibilities`（外鍵指向型號範本，所以排在範本前）、`ga_equipment_templates`、`ga_equipment_categories`、`ga_part_categories`（含 OPENING-EQUIP）、`ga_asset_code_sequences`）；刪 16 個函式（`ga_next_equipment_asset_code`、`ga_equipment_level2_category_code`、`ga_po_make_equipment`、`ga_validate_equipment_template`、`ga_parts_check_equipment_template`、`ga_is_active_equipment_category`、`ga_is_active_part_category`、`ga_validate_part_compatibility`、`ga_soft_delete_part_compatibility` 與 7 個範本 RPC）；整函式替換：`ga_category_table_name`／`ga_category_before_write` 一律拒絕、`ga_ws_category_usage`／`ga_ws_set_category_active`／`ga_ws_delete_category` 回 410 `CATEGORY_RETIRED`、`ga_po_make_card` 不再寫 `category_id`（**同時處理 10 參數版與第一期 G 組 125 之後的 12 參數版（加部門、確認單）**：10 參數版存在才替換；12 參數版以「取代兩處字串」改寫現行定義，md5 守衛接受 125 版 `0959146a…` 或改寫後 `d6193e3e…`）；DEV 專用函式 `ga_dev_cleanup_m7m8_purchasing` 只在 DEV 版替換成改用 `ga_card_no_seq`，**正式區版完全不碰（正式區沒有這支；verify、precheck 沒有這支也算 ok）**；刪 8 個舊權限碼（`equipment_category.*`、`equipment_template.*`、`part_category.*`、`facility_category.*`），**刪除前先把「角色代碼、權限碼、is_allowed」備份到 `ga_m7m8_role_permission_backups`（已有備份保留最初那份）**；`ga_category_kind` 列舉與舊設施三表不動（批次 3）。**rollback 只還原結構（空的舊表、欄位、外鍵、索引、觸發器、政策、函式從 `ga_m7m8_function_backups` 換回、8 個權限碼）與角色授權（依 `ga_m7m8_role_permission_backups` 補回），不還原舊表資料（舊分類、型號、相容性、舊卡號流水）**。**正式區前置查核（使用者決定，不符就整支中止）**：`ga_equipment_categories`、`ga_equipment_templates`、`ga_asset_code_sequences` 都是 0 筆、`ga_part_categories` 只剩 OPENING-EQUIP 且未被引用、設備卡／品號／採購品項／配發單沒有舊分類或舊型號值；**不再要求 `ga_parts` 為 0 筆（使用者 2026-12-09 決定）**；DEV 版放寬為「範本、範例圖、舊相容性、舊卡號流水必須 0 筆，沒有未刪除的設備卡、品號、採購品項、配發單還指著舊分類或舊型號」（舊三種分類是 DEV 系統種子，隨表移除）。DEV 演練時修掉兩個遷移 bug：刪表順序（舊相容性要先於型號範本）與 125 之後 `ga_po_make_card` 簽章不同。**注意：125（P1G）的守衛只接受 10 參數版 `0ed2ec94…`；若正式區先套 118 再套 125，125 要改成也接受 118 改寫後的 10 參數版 `b3134fca…`，或改成 125 先於 118。**
- **117b `ga_b2_review_fixes`**（總務整併第二批審查修正；DEV `20261207155000_ga_b2_review_fixes.sql`，`node scripts/apply-workspace-ga-b2-review-fixes-dev.cjs`，加 `--rollback` 還原；正式區 `117b_ga_b2_review_fixes.sql`，只寫未套用；**編號用 117b**：118 已定為最後一支 M8 刪除補丁，這包必須排在 117 之後、118 之前；**順序 116 → 117 → 117b → 118**）：(1) D11 設施權限落到資料庫：新 4 支判斷函式（`ga_part_is_facility`、`ga_ws_facility_ok`、`ga_ws_equipment_manage_ok`、`ga_equipment_facility_rls`）、`ga_equipment` 兩條政策（設施查看／管理者讀、改管理分類 07 的卡，WITH CHECK 擋改成非 07 品號）、設備轉移單建立／取消／確認交出／確認收到改認「設備管理，或設施管理且是 07 卡」、轉移預覽與未結單預覽設施查看者可看 07 卡；其他卡仍只認設備權限。(2) 序號：驗證器對 SCRAPPED／RETIRED 不再要求序號；`ga_ws_transfer_create`、`ga_ws_transfer_confirm_receive` 對「庫存中卡轉門市／部門」預檢序號，缺就回 422 `SERIAL_REQUIRED`。(3) `ga_ws_inv_post` 的 `CARD_PART_NO_QTY` 護欄擴大到 `ADJUST_IN`。(4) `ga_ws_req_card_issue` 同識別碼不同卡清單回 409 `IDEMPOTENCY_CONFLICT`。(5) `ga_po_catch` 認得 `CARD_NO_LIMIT`（409 白話訊息）。(6) `ga_ws_po_receive` 建卡前依品類＋取得日期排序預先取鎖（防死結）。(7) `ga_equipment.asset_code` 加 `text_pattern_ops` 索引。(8) 07 設施品類名稱對齊規格（冷氣空調、櫃台貨架、裝潢工程）。11 支函式先備份在 `ga_m7m8_function_backups`（鍵 `ga_b2f:<簽章>`）；用「唯一位置字串取代」，找不到或出現多次就整支中止。DEV 已實跑、重跑一次不報錯，`117b.verify.sql` 14 列全 true，112～117 verify 重跑全 true；交易內整筆回滾實測：設施專屬使用者只看得到／改得動 07 卡、改成非 07 品號被擋、轉移 07 卡成功而非 07 卡 403、倉庫無序號卡轉門市回 `SERIAL_REQUIRED`、卡品號 `ADJUST_IN` 被擋、無序號倉庫卡可改 RETIRED。
- **117b verify 14 列說明**（`117b_ga_b2_review_fixes.verify.sql`，ok 全 true）：1 判斷函式 4 支存在；2 `ga_equipment` 設施讀取與更新兩條政策存在；3 `ga_equipment_facility_rls` 只授權 authenticated、service_role；4 `ga_ws_transfer_create` 用設備管理或設施管理判斷並預檢序號；5 `ga_ws_transfer_confirm_receive` 預檢序號且認設施管理；6 交出確認與取消認設施管理；7 轉移預覽與未結單預覽認設施查看；8 `ga_validate_equipment` 報廢、停用不要求序號；9 `ga_ws_inv_post` 護欄含 `ADJUST_IN`；10 `ga_ws_req_card_issue` 有 `IDEMPOTENCY_CONFLICT`；11 `ga_po_catch` 認得 `CARD_NO_LIMIT`；12 `ga_ws_po_receive` 建卡前預先取鎖；13 卡號前綴索引 `idx_ga_equipment_asset_code_prefix` 存在；14 函式備份 11 筆（`ga_b2f:`）。其中第 13 列與 `ga_part_is_facility`（第 1 列的判斷函式之一）就是 118 的 117b 前置條件。
- **M8（118）審查修正**：不再自動把 `item_master.view／manage` 補給持有 `facility_category.*` 的角色（那會把設施分類管理升級成整個商品主檔，也不在使用者決定範圍）；`116-118_precheck.readonly.sql` 多一列列出持有者名單，由使用者決定要不要另外給。M8 套用前先跑 `node scripts/check-ga-b2-m8-readiness.cjs`（只讀檔：app、lib、components、vue-workspace/src 不能再引用要刪的表或函式，不通過就不要跑 M8；腳本與測試只列警告）。
- **113／114／116 verify 的 md5 列**：被 116 或 117b 再替換的函式（`ga_validate_equipment`、`ga_ws_po_receive`、`ga_ws_inv_post`、`ga_ws_transfer_create`、`ga_ws_transfer_confirm_receive`、`ga_ws_req_card_issue`、`ga_ws_asset_move_preview`），比對列已改成同時接受本版與後續版本，一次全套 112～118 後逐號跑 verify 不會誤報。
- **M7 DEV 清空腳本 `scripts/reset-ga-nopart-dev.cjs`**（**DEV 於 2026-12-09 已執行一次**，見下）：預設 `--dry-run`（交易最後一定回滾，列出每一步會刪幾筆，前後快照寫 `.tmp-check/ga-reset-snapshot.json`）、`--apply --yes` 才真的刪（**刪之前自動先把範圍內所有會被刪的資料列備份成 `backups/<時間戳>_dev_ga_b2_reset_full_<雜湊>.backup.json`**，備份失敗就不刪；請款備份 `backups/<時間戳>_dev_ga_b2_reset_payments_<PO 清單雜湊>.backup.json`，檔名帶時間戳與雜湊不會互相覆寫）、`--verify` 唯讀驗證。選項：`--include-payments-for=PO-…,PO-…`（指定採購單連請款一起刪）、`--include-script-residue`（把劇本倉庫 ZTJ-HQ-WH／ZTK-HQ-WH 底下的新模型殘料也納入：收貨倉是劇本倉庫的採購單、這些採購單產生的設備卡、掛在劇本倉庫的設備卡、劇本倉庫的庫存餘額／位置料件／庫存交易；品號本身不刪）、`--skip-script-warehouse-if-referenced`（劇本倉庫清完仍被引用時不停下，改成保留劇本倉庫與引用它的資料、其餘照刪）。範圍＝`part_id` 為空或其品號 `part_code` 為空的設備卡與料件、舊設施資料、型號範本與範例圖、舊卡號流水、財產編號殘留（剩下的設備都沒有財產編號才清）與連帶資料（盤點、交接、暫管、報廢、轉移與事件、選卡出庫單、採購鏈、需求單與工單、庫存、附件紀錄），順序依計畫 5.3 並照外鍵調整；D19 保留：商品主檔、系統設定、廠商（test、ZTJ-MOMO、ZTK-MOMO 保留，ZTU-* 水電廠商絕不動）、買受人、水電帳單與 UTILITY_BILL 附件、請款與發票與 PURCHASE_INVOICE 附件、員工匯款帳號；受保護資料前後筆數在交易內比對，不同就整筆回滾；範圍內的採購單連到請款單／預付款／發票驗收、採購單含範圍外品項等情況會停下來問（`GARESET_STOP`）；劇本倉庫沒被引用才刪並重建標準「總部中央倉」。必須在 112～117 完成之後、M8（118）之前執行。**2026-12-09 執行紀錄**：PO-20261130-001～005 與 PRNT20261207* 在執行前就已不存在（DEV 現況只剩當天的 PO-20261209-001、PRNT20261209001～010、PY-20261209-001 與劇本倉庫 ZTJ-HQ-WH，不在決定列舉的編號內，已保留等使用者確認）；用 `--apply --yes --skip-script-warehouse-if-referenced` 清掉舊設備卡 IC0220261102001、型號範本 3、舊設施範本 1、舊卡號流水 9、`ga_card_no_seq` 50、財產編號殘留（批次 426、匯入批次 19、流水 2）後，M8 前置條件（範本、舊相容性、舊卡號流水為 0，沒有設備卡帶舊分類或型號）成立；另清掉 10 筆設備已不存在的孤兒設備附件紀錄（備份 `backups/20261209_dev_orphan_equipment_attachments.backup.json`）。受保護資料前後筆數相同，防刪觸發器全部是 `tgenabled='O'`。
- **歷史 `.verify.sql` 只適用於當時版本**（同 112～113 段落）：116 之後，`ga_ws_transfer_create`、`ga_ws_transfer_confirm_receive`、`ga_validate_part`、`ga_ws_update_part_guarded` 等函式已是新版；117 之後範本相關 RPC 已停用，舊 verify／測試對這些函式的 md5 或字串檢查會失敗（不是壞掉，是函式已換新版）。
- **M7 新選項 `--include-payments-for=PO-…,PO-…`**（使用者 2026-12-07 授權，只限 DEV）：指定採購單「連請款一起刪」——只刪這些採購單範圍內的請款單（含明細、事件）、預付款帳與發票驗收連結，刪前先把這些列備份成 `backups/20261207_dev_ga_b2_reset_payments.backup.json`；請款單若還連到範圍外採購單、水電帳單或水電明細、或有未列入的採購單連到請款，一律停下（`GARESET_STOP`），不擴大範圍；受保護表筆數比對會扣掉這次刪的筆數。`check-ga-b2-m8-readiness.cjs` 現在涵蓋 scripts、tests 並直接擋（exit 1）。
- **116～118 套用前唯讀核對**：`116-118_precheck.readonly.sql`（`BEGIN READ ONLY … ROLLBACK` 包起來執行；24＋13＋23 個函式的現行 md5、112～115 已套用、116／117 尚未套用、各資料前置筆數）。118 的 `ga_category_table_name`／`ga_category_before_write`／`ga_ws_category_usage` 預期是 116 套用後的版本、7 個範本 RPC 預期是 117 停用版，所以 116、117 還沒套用時那幾列 ok=false 是正常的。
- **DEV 驗證（116、117）**：兩支各自 apply → rollback → apply → 重跑一次（可重複執行）後，verify 116 共 35 列、117 共 24 列全 true；`node scripts/check-ga-b2-card-no-dev.cjs`（95 項）與 `GAB2.card-issue.sql`（39 項）在 116、117 套用後仍全過；新增 `tests/integration/GAB2.facility-merge.sql`（46 項，交易內整筆回滾：`node scripts/check-ga-b2-card-no-dev.cjs GAB2.facility-merge.sql`）。

## 第一期第一批 120（B 組：DPOS 貨號、歷史價含稅別與 3 筆、採購列表請款燈號；2026-12-08；DEV 已實跑，正式區只寫未套用，等使用者逐次同意；規格 `../ga-phase1-spec.md` 第 2.2 節）

- **套用順序與前置（2026-12-10 相容調整）**：前置為 112～118、128 已套用；正式區順序 109→…→117→117b→118→128→119→120→121→122→123→124→125。 本補丁的 `ga_ws_property_opening_import` 本文已含 128 的貼標規則（`label_spec=NONE`→完成；倉庫卡或有門市→待拍設備照；其餘總部使用單位→完成），本版 md5 `f5b8bb8e75acad5c8b0541fc10841621`（＝DEV 現況）；md5 守衛接受 115 版 `b7260399…`、115 版套 128 後 `d135c2bf…`、120 舊版 `26a843e6…`、本版 `f5b8bb8e…`；備份在現行是 `b7260399…`／`d135c2bf…` 時才做。verify 的本版 md5 已改 `f5b8bb8e…`。

- **120 `ga_p1b_dpos_price_light`**（DEV `20261208110000_ga_p1b_dpos_price_light.sql`，`node scripts/apply-workspace-ga-p1b-dpos-price-light-dev.cjs`，加 `--rollback` 還原；正式區 `120_ga_p1b_dpos_price_light.sql／.rollback.sql／.verify.sql`；前置：第二批 112～117b 已套用，套用順序 119 → 120 → 121 → 122，各補丁彼此無資料依賴）。
  - **DPOS 貨號**：`ga_parts.dpos_code`（選填、不唯一；空白存 NULL，有值去前後空白、1～60 字的檢查條件）＋非唯一索引（專案沒有 `pg_trgm`，搜尋用 ILIKE）。新函式 `ga_ws_part_dpos_dup(p_dpos, p_exclude_part)`：回傳已使用同一貨號的品號（只提示、不擋存）。`ga_ws_update_part_guarded` 白名單加 `dpos_code`。
  - **歷史價**：`ga_ws_po_price_history` 每筆多回傳 `price_mode`、`tax_rate`、`unit_price_untaxed`、`unit_price_gross`（採購單本來就存計價方式與稅率，**不加欄位、不回填**；含稅單價在含稅計價單用已存的、未稅計價單用「未稅 × (1＋該單稅率)」）。顯示筆數預設 3：`ga_ws_po_price_history`、`ga_ws_po_settings_get` 的 COALESCE 預設由 5 改 3；設定值 `po_price_history_limit` **只在「值是 5、沒有修改人、沒有任何修改紀錄」時改成 3**，已調整過的不動（`.rollback.sql` 同樣只動沒被改過的）。
  - **採購列表請款燈號**：內部函式 `ga_pay_po_light_map(uuid[], 尾差)`（一次彙總本頁所有採購單，不逐列查請款）；`ga_ws_po_list` 每列多 `pay_light`（`NONE_RECEIVED`／`UNCLAIMED`／`PARTIAL`／`CLAIMED`）與 `has_returned_request`，只有請款檢視／管理權限者才有這兩個欄位，搜尋也找得到品號的 DPOS 貨號；「待請款」「已預付」篩選條件沒動。有效請款累計＝狀態不是 `VOID` 的請款明細 `claim_total` ＋預付核銷（與 `ga_pay_po_claimed`、`ga_pay_unclaimed_po_ids` 同一條件，`ga_pay_po_claimed` 本身不改）；驗入含稅額與 `ga_pay_po_received` 同一個來源。新 RPC `ga_ws_po_pay_light(uuid)` 給詳情用。`has_returned_request` 用字面值 `RETURNED`（請款六狀態由 121 新增，121 之前永遠是 false）。
  - **採購明細與詳情**：`ga_po_data` 的品項多 `part_code`、`dpos_code`。
  - **期初建檔匯入**：`ga_ws_property_opening_import` 認得選填欄 `dpos_code`（匯入端以欄名辨識，舊範本沒有這欄照常可用）。新品號一併寫入；已有品號且主檔 DPOS 為空 → 補上、不覆蓋；與主檔不同 → 維持原值並在回傳多一個 `warnings`（每列 `dpos_warning`）；超過 60 字該列報錯。
  - **函式備份與還原**：6 個被替換的函式前一版備份在 `ga_m7m8_function_backups`（鍵 `ga_p1b:<簽章>`）；`.rollback.sql` 依備份換回、刪新函式與索引；`ga_parts.dpos_code` 欄位**沒有任何資料才刪**，已有資料就保留欄位（只印提示，避免遺失使用者填的貨號）。
  - **verify**：`120_ga_p1b_dpos_price_light.verify.sql` 共 24 列（ok 全 true），含「每張採購單的燈號累計請款＝`ga_pay_po_claimed`」與「燈號與待請款篩選一致」兩條資料一致性檢查。
  - **套用前唯讀核對**：`99-106_precheck.readonly.sql` 檔尾新增 `==== 120 ====` 區塊（6 個被替換函式的現行 md5、前置、尚未套用、歷史價設定現況）。預期 md5 取自 DEV 在 112～117b 之後的值；若正式區某列不符先查原因，補丁的 md5 守衛也會整支中止。
  - **本期不做** DPOS 系統自動對帳；DPOS 不唯一，日後對帳會一對多（寫在補丁說明與手冊）。
  - **風險**：舊 `price_history_limit` 若有人在 DEV 手動改回 5 但沒走設定視窗（沒有修改人），套用時會被改成 3（正式區請先看核對區塊的「歷史價筆數設定」那一列）；列表燈號只新增欄位，不改既有篩選；C 組日後若改動額度規則，必須連同 `ga_pay_po_claimed` 與 `ga_pay_po_light_map` 一併處理。

## 第一期第一批 119（A 組：設備與財產購入／取得金額遮罩；2026-12-08；DEV 已實跑，正式區只寫未套用，等使用者逐次同意；規格 `../ga-phase1-spec.md` 第 2.1 節）

- **套用順序與前置（2026-12-10 相容調整）**：前置為 112～118、128 已套用；正式區順序 109→…→117→117b→118→128→119→120→121→122→123→124→125。 119 不碰 118 刪除的欄位或表，也不與 118／128 改寫的函式重疊，無需調整。

- **119 `ga_p1a_cost_mask`**（DEV `20261208100000_ga_p1a_cost_mask.sql`，`node scripts/apply-workspace-ga-p1a-cost-mask-dev.cjs`，加 `--rollback` 還原；前置：整併第二批 112～117b 已套用，118 前後皆可）：
  - **新權限碼** `general_affairs.asset_cost.view`（顯示名稱「看設備與財產購入／取得金額」）。沒有這個權限，新舊版設備清冊與詳情、財產目錄與匯出、建檔確認、需求單選卡出庫的金額欄位，由伺服器連鍵都不送出；畫面看不到欄位就不顯示欄位與表頭。
  - **資料庫端鎖欄位**：`ga_equipment` 的 `purchase_amount`、`acquisition_amount_gross`、`acquisition_amount_net` 對 `anon`、`authenticated` 撤銷讀取（撤銷整表 SELECT，再逐欄授權其餘欄位；寫入授權不變）。金額改由 `ga_ws_equipment_cost(uuid[])`（SECURITY DEFINER、內部檢查權限與可見範圍）取值。**盤點結果**：資料庫內讀 `ga_equipment` 的函式全是 SECURITY DEFINER（只有 `ga_custody_held_employees`、`ga_revoke_asset_qr_on_terminal_status` 是 INVOKER，且不碰金額欄），所以不受影響；唯一會出現 `select *` 問題的是舊版 Next 的 `app/api/general-affairs/equipment/**` 與新版 `assets.ts` 的詳情／編輯回傳，已改成「先用使用者身分確認看得到，再用服務端身分讀整列並拿掉金額欄」。
  - **兩個回傳金額的函式**：`ga_ws_req_issuable_cards`（`cards[].price_gross`）、`ga_po_dispatch_data`（`equipment[].purchase_amount`）改成沒有權限就不放這個鍵（字串替換，找不到預期字串就整個中止；備份鍵 `ga_p1a:<簽章>`；還原用反向字串替換）。
  - **跨組規則**：之後任何補丁替 `ga_equipment` 新增欄位，最後必須呼叫 `SELECT public.ga_equipment_sync_select_grants()`，否則 `authenticated` 讀不到新欄位（單元測試與 verify 第 10 列會抓到漏授權）。
  - **授權（套用前請使用者確認名單）**：admin 角色，加上套用當下持有 `equipment.manage` 或 `property.manage` 的角色；**不補**只有 view 的角色（督導、人資主管唯讀、店長；以及只有 `property.view` 的會計）。**要看金額的會計／總務角色若只有 view，請使用者在權限勾選頁自行補勾**。名單查詢在 `99-106_precheck.readonly.sql` 檔尾 `==== 119（A 組）====` 區塊（會被勾到／不會被勾到兩列）。DEV 實際結果：會被勾到的是 `dev_full_admin`、`dev_ga_category_manage`、`ga_demo_buyer`、`ga_demo_ga_staff`、`manager`、`vue_workspace_admin`、`vue_workspace_ga_equipment_edit`、`vue_workspace_ga_staff`、`vue_workspace_ga_works`、`vue_workspace_ga6_ga_all` 與 `admin`。
  - **正式區語意**：`has_permission` 不檢查 `roles.is_active`、沒有 admin 放行；本補丁明確把權限寫進 admin 角色與上列角色，伺服器端也以「資料庫語意」判斷（無管理員後備）。
  - **套用前加查（審查補）**：precheck 119 區塊另有 4 列風險核對——(1) 非 SECURITY DEFINER 且原始碼引用金額欄的函式，預期 0 個（有就會在鎖欄位後 permission denied，先改再套用）；(2) 引用 ga_equipment 的檢視表且含金額欄，預期沒有（DEV 只有 `ga_equipment_custody_v`，不含金額、以擁有者權限執行）；(3) 持有管理員類角色代碼（`system_admin` 等）但不是 `admin` 的角色，不會被自動勾選；(4) `profiles.role = admin` 但沒有 admin 角色指派的人數。(3)(4) 因資料庫端 `has_permission` 沒有管理員後備，套用後金額會消失，請使用者決定是否補勾或指派。
  - **RPC 範圍**：`ga_ws_equipment_cost` 只對「有金額權限，且有設備／財產查看管理或設施權限」者回金額；只靠店長身分（`store_managers`）的人即使被勾金額權限也拿不到（店長只給白名單欄位）。
  - **切換 SOP（同日完成）**：119 套用當天，必須同時由使用者在權限勾選頁把 `general_affairs.service_center.access`（進入總務服務中心）勾給需要的角色（含店長身分的角色）。舊版 `/general-affairs/*` 整個（含店長用的需求單、掃 QR 頁）都會檢查這個入口開關；正式區目前沒有任何角色勾，沒勾的話「回舊版」退路對只靠店長身分的人會被擋。
  - **verify**：`119_ga_p1a_cost_mask.verify.sql` 共 17 列（ok 全 true；第 4 列比對套用當下的授權名單，套用後請立即執行）。
  - **套用前唯讀核對**：`99-106_precheck.readonly.sql` 檔尾新增 `==== 119（A 組）====` 區塊（前置、尚未套用、會被勾到／不會被勾到的角色名單）。
  - **舊版入口**：`app/general-affairs/layout.tsx` 補「進入總務服務中心」入口檢查（有 `service_center.access` 或任一服務中心入口權限，管理員類角色放行）；只靠店長／名單身分進來、又沒勾入口開關的人會被擋下。**正式區目前沒有任何角色勾入口開關**，所以只靠店長身分的人本來就進不去新版，舊版現在也一樣；原本就有總務權限的人不受影響。
  - **風險**：欄位層級鎖定後，任何用登入身分直接 `select('*')` 讀 `ga_equipment` 的程式（含腳本、測試夾具）會得到「permission denied」，請改用服務端身分或明列欄位；漏補授權的總務角色會突然看不到金額。

## 第一期第一批 122（D 組：閉店門市帳單不擋、門市統編歷史、歇業提醒；2026-12-08；DEV 已實跑，正式區只寫未套用，等使用者逐次同意；規格 `../ga-phase1-spec.md` 第 2.4 節）

- **套用順序與前置（2026-12-10 相容調整）**：前置為 112～118、128 已套用；正式區順序 109→…→117→117b→118→128→119→120→121→122→123→124→125。 不引用 118 刪除的欄位或表，也不與 118／128 改寫的函式重疊，無需調整。

- **122 `ga_p1d_store_tax_history`**（DEV `20261208130000_ga_p1d_store_tax_history.sql`，`node scripts/apply-workspace-ga-p1d-store-tax-history-dev.cjs`，加 `--rollback` 還原；正式區 `122_ga_p1d_store_tax_history.sql／.rollback.sql／.verify.sql`；前置：水電帳單、買受人拆單（`ga_ub_buyer_split`）、組織門市（`vue_stores`）已套用；**不依賴也不引用第二批 118 刪的舊表**；與 119～121 彼此無資料依賴）：
  - **門市統編歷史**：新表 `ga_store_tax_ids`（一間門市同一統編一筆區間、一間門市最多一筆「使用中」；來源 `RELOCATION`／`BUYER_MAP`／`MANUAL`；RLS：水電檢視／管理或組織管理者可讀，寫入走函式）。**回填**：現行 `ga_buyer_company_stores` → 使用中的區間；`ga_buyer_company_store_events` 的移轉／清除事件 → 已結束區間（事件記錄不到的舊統編，verify 的 info 列列出「已閉店且沒有統編歷史的門市數」，要人工補登）；回填只在表是空的時候做一次。之後買受人對照有任何異動，由觸發器 `trg_ga_store_tax_sync` 自動同步（不必改對照儲存函式）。
  - **搬遷（`workspace_store_mutate` 整函式替換）**：搬遷紀錄新增 `old_tax_id`、`new_tax_id`（8 碼數字＋檢查碼）。`relocate` 填新統編 → 同一交易內結束目前統編區間、新增新統編區間、依統編找啟用中的買受人公司（找不到要同時填新公司名稱，系統新增公司並留公司事件）、更新門市預設買受人對照（寫對照變更事件）；沒填新統編就完全不動統編與對照；只改統編不改門市資料也算有變更。`history-add`（補建沿革）可補舊／新統編，**只補歷史區間，不改目前門市主檔與對照**。新增 `tax-add`（補登舊統編）與 `tax-delete`（只能刪手動補登的）。**更新對照只影響之後新建的帳單與請款單，已建立的不回頭改**（畫面有提示）。
  - **水電帳單（`ga_ws_ub_save` 整函式替換）**：拿掉「已停用門市不能新選」。已閉店門市在「新增、換門市、換買受人」時：買受人統編必須在該門市統編歷史內（`TAX_ID_NOT_STORE_HISTORY`）；伺服端 API 先送一次、資料庫回 `TAX_CHECK_NEEDED`（不寫入）才呼叫 `lookupTaxRegistry` 查歇業，再帶 `tax_check` 送第二次；查得歇業且沒勾評估回 `TAX_ID_DISSOLVED`「此統一編號已經歇業，請評估是否使用」；勾了才存並記錄 `dissolved_ack_by／at／tax_id` 與 `dissolved_check_status／summary／checked_at`；查無資料或暫時無法查核只回提醒、不擋。使用中門市、其他據點完全不變；原本就存在的閉店帳單改其他欄位不重查。`ga_ws_ub_stores` 回傳含已閉店門市（附 `is_active`）；`ga_ub_json` 附歇業評估欄位；新函式 `ga_ws_store_tax_history`、`ga_ws_store_tax_add`。水電報表／矩陣原本就會顯示有帳單的已閉店門市（停用門市只是不補「沒帳單的列」），不需修改（測試已涵蓋）。
  - **函式備份與還原**：4 個被替換的函式（`ga_ws_ub_save`、`ga_ws_ub_stores`、`ga_ub_json`、`workspace_store_mutate`）前一版備份在 `ga_m7m8_function_backups`（鍵 `ga_p1d:<簽章>`）；`.rollback.sql` 依備份換回、刪新物件；已有歇業評估或統編歷史資料時預設中止（`SET LOCAL ga.p1d_force_rollback = 'on'` 才丟）。md5 守衛接受「前一版」與「本版」，可重複套用。
  - **verify**：`122_ga_p1d_store_tax_history.verify.sql` 共 19 列檢查（ok 全 true）＋4 列 info。
  - **套用前唯讀核對**：`99-106_precheck.readonly.sql` 檔尾新增「==== 122（D 組）====」區塊（4 個被替換函式的現行 md5＝DEV 前一版值、前置、尚未套用、現況筆數）。
  - **權限**：不新增權限碼。登錄帳單沿用 `utility_bill.manage`；查看統編歷史沿用 `utility_bill.view`（或組織管理）；補登舊統編沿用組織管理門市沿革維護權限（`store.store.clone`／`store.manage`）；`canUseTaxRegistry` 加入水電話網費管理者（仍受每人每分鐘 30 次節流，節流或政府站連不上都當作「暫時無法查核」不擋存檔）。
  - **舊版（M9 退路）**：舊 Next 頁面與 `app/api/general-affairs/utility-bills` 的門市清單仍只列啟用中門市，**不支援閉店門市帳單**；舊版組織管理的搬遷與補建沿革只多接兩個選填欄位（有帶才寫入），不同步統編歷史與買受人對照。
  - **風險**：舊門市查不到過去統編時，閉店帳單會被「統編不在歷史」擋住，要先在組織管理的門市沿革補登舊統編（手冊已寫明）；政府站可能擋 Vercel 印度主機，降級為「暫時無法查核」不擋；搬遷自動改買受人對照會影響之後新建的水電拆單與請款抬頭。
  - **審查後修正（同號 122，DEV 已重套）**：`tax-delete` 除手動補登外，補建沿革補上、已有結束日的歷史區間（`RELOCATION`）填錯時也可刪（使用中區間與買受人對照產生的不能刪）；補建沿革的新統編一律記成「沿革日結束」的歷史區間，不再可能變成使用中；搬遷時統編沒變，搬遷紀錄的舊／新統編都留空。`workspace_store_mutate` 守衛新增本版 md5 `0b758088b672daaa66ca0228101d65b0`（仍接受第一版 `f6e1af05...`），verify 改比對新值。
  - **已知偏離規格 2.4（請知悉）**：①「已看到歇業提醒」事件改記在帳單欄位（`dissolved_ack_by／at／tax_id`），因為帳單目前沒有事件表；②`lib/store/historical.ts` 沒有補統編欄位，因為目前沒有用到統編的需求。
  - **軟提醒說明**：`ga_ws_ub_save` 對登入者開放，有水電管理權限的人若直接呼叫資料庫函式，可自行帶 `tax_check` 略過歇業查核；因為「我已評估」本來就由使用者自行勾選，視為軟提醒，不是安全邊界。日後若要鎖死，改成只開給 `service_role`、由 API 轉呼叫。

## 第一期第一批 121（C 組：請款單六狀態、使用單位與費用類別；2026-12-08；DEV 已實跑，正式區只寫未套用，等使用者逐次同意；規格 `../ga-phase1-spec.md` 第 1.2、1.3、2.3 節）

- **套用順序與前置（2026-12-10 相容調整）**：前置為 112～118、128 已套用；正式區順序 109→…→117→117b→118→128→119→120→121→122→123→124→125。 不引用 118 刪除的欄位或表，也不與 118／128 改寫的函式重疊，無需調整。

- **121 `ga_p1c_payment_six_status`**（DEV `20261208120000_ga_p1c_payment_six_status.sql`，`node scripts/apply-workspace-ga-p1c-payment-six-status-dev.cjs`，加 `--rollback` 還原；正式區 `121_ga_p1c_payment_six_status.sql／.rollback.sql／.verify.sql`；前置：第二批 112～118 已套用；套用順序 119 → 120 → 121 → 122，彼此無資料相依，但請款相關函式只有 121 會替換）
  - **六狀態**：草稿 `DRAFT`、待送簽 `PENDING_SIGN`、已送財會 `SENT_TO_FINANCE`、退回補件 `RETURNED`、已付款 `PAID`、已作廢 `VOID`。流程不可跳步：`DRAFT→PENDING_SIGN→SENT_TO_FINANCE→PAID`；待送簽、已送財會可退回補件（原因必填）；補完送回待送簽（不能直接回已送財會）；除已作廢外都可作廢（草稿以外必填原因）。守衛函式 `ga_pay_request_guard` 內建轉換表，直接改資料庫的跳步一樣被擋。新動作 `send_finance`、`resubmit`、`set_dimensions`；`return` 改義為退回補件；`mark_paid` 只能從已送財會；錯誤碼 `BAD_TRANSITION`（附目前狀態與可做的動作）、`RETURN_REASON_REQUIRED`、`DIMENSION_REQUIRED`、`DIMENSION_LOCKED`、`CATEGORY_IN_USE`。每次狀態變更寫不可修改的事件（誰、何時、原因）。
  - **舊資料轉換**：`SUBMITTED → PENDING_SIGN`（`DRAFT／PAID／VOID` 不變）。順序：先替換守衛與觸發器 → 放寬檢查 → 暫停使用者觸發器並以交易內旗標 `ga.pr_status_migrate` 轉換 → 恢復觸發器 → 收緊檢查。轉換前後的請款單筆數、金額合計、水電已標已繳帳單數必須相等，不相等整支中止。上線後由人手動把待送簽推進到已送財會（自動付款只處理已送財會）。
  - **額度占用**：語意不變，只有已作廢釋放；草稿、待送簽、已送財會、退回補件、已付款都占用。`ga_pay_po_claimed`（唯一的「有效請款累計」）**沒有修改**。預付款「已送出」的範圍改為待送簽、已送財會、已付款（退回補件與草稿一樣不算，沿用原本「退回草稿釋放核銷」的行為）。
  - **水電帳單**：送出時標已繳的時點改為進入待送簽（`trg_ga_pay_ub_submit_check` 改在「草稿或退回補件 → 待送簽」執行；`ga_pay_ub_sync` 重寫）；退回補件與作廢只回復 `paid_by_pr_id` = 該請款單的帳單，手動標記或手動改過的不動；補完送回待送簽時重跑送出前檢查（帳單金額快照、附件、可請款）並重新標記。帳單鎖定（`ga_pay_ub_bill_lock_check`、最後附件、掃描狀態、買受人重算等）改為待送簽、已送財會、已付款；退回補件與草稿一樣不鎖。
  - **自動付款**：`ga_apply_due_payment_requests` 只處理已送財會；取消自動付款改回已送財會。
  - **使用單位與費用類別**：新表 `ga_expense_categories`（9 筆系統預設：房租、水費、電費、瓦斯、電話網路、設備採購、維修、耗材、其他；可增修停用，系統預設不可刪，已被使用的只能停用；以 `code` 為穩定鍵，改名只改顯示；RLS 開啟、只走 RPC）。兩張請款明細表（`ga_payment_request_lines`、`ga_payment_request_bill_lines`）加 `usage_unit_type`（STORE／DEPARTMENT／DORM 預留）、`usage_unit_id`、`usage_unit_label`（送簽時快照）、`usage_note`（≤ 40 字）、`expense_category_id`；`print_units` 列印覆寫保留不動。水電明細建立時自動帶帳單門市與費用類別（水→水費、電→電費、電話／網路→電話網路）；採購預設「設備採購」、直送同一間門市時自動帶門市。送簽與補完送回時每列必填（守衛觸發器、動作函式、API、畫面各檢查一次）；舊單鎖定時用 `set_dimensions` 只補空白欄位、不改金額、寫事件。
  - **新增 RPC**：`ga_ws_pay_usage_units`（門市含已閉店者標已閉店＋總部部門，不含宿舍）、`ga_ws_expense_category_list／save／set_active／delete`（權限沿用請款檢視／管理）。`ga_ws_pay_request_list` 支援 `status=UNPAID`（待送簽＋已送財會＋退回補件）與使用單位、費用類別篩選，統計改回 `unpaid_count／unpaid_amount／pending_sign_count／sent_finance_count／returned_count`；首頁「待付款請款單」涵蓋待送簽＋已送財會＋退回補件。
  - **函式備份與還原**：40 個被替換的函式（清單見檔頭 md5 守衛）前一版備份在 `ga_m7m8_function_backups`（鍵 `ga_p1c:<簽章>`）；`.rollback.sql` 把狀態轉回舊四種（待送簽、已送財會→SUBMITTED，退回補件→DRAFT）、依備份換回函式與觸發器、移除新欄位與費用類別表（費用類別與使用單位資料會消失；事件表不可改刪，新事件類型保留、舊檢查以 NOT VALID 還原）。md5 守衛接受「前一版」與「本版」，可重複套用；正式區若函式與 DEV 不同會整支中止並指出是哪一支。
  - **verify**：`121_ga_p1c_payment_six_status.verify.sql` 共 23 列檢查（ok 全 true，含 public 內舊 SUBMITTED 字面值盲點掃描）＋2 列資訊。
  - **套用前唯讀核對**：`99-106_precheck.readonly.sql` 檔尾新增「==== 121（第一期 C 組…）====」區塊（40 個被替換函式的現行 md5＝DEV 前一版值、前置、尚未套用，以及各狀態筆數、總筆數與金額、已標已繳帳單數等轉換前基準）。
  - **權限**：不新增權限碼；沿用 `purchase_payment.view／manage`（水電請款另需水電話網費管理，與現行一致）。申請人可自己標已付款（P4）與「付款對象本人不可標已付款」（`SELF_PAYEE`）維持；不加雙人覆核。
  - **舊版（M9 退路）**：舊 Next 頁面與 `app/api/general-affairs` 沒有請款功能（已確認沒有請款狀態寫入），不受影響。
  - **風險**：舊請款單的使用單位與費用類別是空白（畫面顯示空白，可編輯狀態直接補選，鎖定的舊單用「補填」）；上線當天所有「已送出」變成待送簽，需要人手動推進到已送財會，推進前不會自動付款；所有列表、手冊、截圖、測試期望值要同步改（已更新）；第二批 F 組（工單請款）要在本補丁之後取最新函式定義，並沿用兩張明細表的新欄位與六狀態。
  - **審查後追加（121 同檔修正）**：(1) 多替換 `ga_ws_pay_my_reimbursements`（我的代墊款不列退回補件的單，與草稿一致；共 40 個函式）；(2) 退回補件不再清掉 `auto_pay_off`，先前人工取消自動付款的決定會保留；(3) 修改採購明細換發票時，使用單位與費用類別退回以驗入單比對沿用，不會被重設；(4) verify 的額度檢查改為語意檢查（只排除 VOID、不含 SUBMITTED），並加 public 盲點掃描；precheck 同步加 `ga_ws_pay_my_reimbursements`、`ga_pay_po_claimed` 的 md5 與盲點掃描列。
  - **上線當天推進 SOP（負責人：總務；用「批次送財會」按鈕）**：所有舊「已送出」會轉成待送簽，自動付款只處理「已送財會」，推進前不會自動付款。步驟：①先跑 precheck 的「待自動付款的 SUBMITTED 單」筆數，記下預期張數；②補丁 121 套用後，總務登入新版 →「請款單」列表 → 切到「全部」並把狀態篩選設為「待送簽」；③核對畫面「共 N 張」與步驟 ① 的張數一致（含不要推進的單先確認或退回）；④勾選要推進的請款單（本頁全選或逐張勾；一次最多 200 張，超過就分批，每頁 20 張，可翻頁後繼續勾選）；⑤按「批次送財會」，確認視窗會寫出張數，確認後逐張處理（與單張「送財會」相同的狀態檢查與事件紀錄，每張各自一個交易）；⑥結果視窗會列出成功與略過張數及各自原因（例如別人剛改過、狀態已不是待送簽），略過的單重新整理後再按一次；⑦完成後列表「待送簽」應為 0 張（或只剩刻意保留的單）。此功能是 API 迴圈呼叫既有單張動作，**不需要新增資料庫補丁（沒有補丁 123）**。

---

## 第二批 123（E 組）：到期提醒看板與耐用年限（2026-12-09 寫好；**2026-12-17 使用者同意後已套用正式區，verify 全 true**）

- **套用順序與前置（2026-12-10 相容調整）**：前置為 112～118、128 已套用；正式區順序 109→…→117→117b→118→128→119→120→121→122→123→124→125。 不引用 118 刪除的欄位或表，也不與 118／128 改寫的函式重疊，無需調整。

- **檔案**：`123_ga_p1e_due_board.sql`／`.rollback.sql`／`.verify.sql`（verify 共 21 列檢查＋3 列資訊，`ok` 應全為 true）。DEV 遷移 `supabase/workspace-dev/20261209100000_ga_p1e_due_board.sql`（已套用到 DEV；DEV 另有 `20261209100500_ga_p1e_dev_cleanup.sql` 只放測試清理函式，不寫正式區補丁）。DEV 套用／還原指令 `node scripts/apply-workspace-ga-p1e-due-board-dev.cjs [--rollback]`。（補丁 121 段落裡的「沒有補丁 123」是指批次送財會功能不需新補丁；123 號現在由 E 組使用。）
- **內容**：新權限 `general_affairs.due_board.view`（看到期提醒）、`general_affairs.due_board.manage`（標示處理狀態）；新表 `ga_due_reminder_states`（處理狀態，鍵＝來源＋資料編號＋到期日）、`ga_due_reminder_notes`（備註，只增不改）、`ga_due_reminder_events`（處理紀錄，只增不改）、`ga_due_life_default_log`（品類預設年數套用紀錄，供還原），四張表都只開給資料庫函式；共用計算函式 `ga_due_items`（合約、保固、年限三來源，看板／清冊／首頁摘要只呼叫它）與看板、摘要、批次標狀態（上限 200，逐筆各自成敗）、備註、清冊（不含金額）、未設年限、設備清單年限欄與篩選、批次填品類預設耐用年數等函式；`ga_vd_contract_due_within`（舊 `ga_vd_contract_due` 不替換）；保固與年限兩個部分索引。
- **沒有替換任何既有函式**（所以沒有函式備份與 md5 守衛；首頁摘要 `ga_hm_counts`、`ga_ws_home_summary` 由後面的首頁整合階段統一處理）。沒有改 `ga_equipment` 欄位或欄位授權。
- **前置**：整併第二批 112～118、第一期 119～122 已套用。
- **套用前**：先跑 `99-106_precheck.readonly.sql` 檔尾「==== 123（E 組）====」區塊：確認前置、尚未套用，並看清楚 ①「套用時會被勾到的角色清單」（看＝持有廠商或設備查看／管理；標＝持有廠商或設備管理；admin 一律勾）；② 上線初期資料量（已逾期合約、已能算出年限的設備、未設年限台數）；③「依建議年限填入後會立刻變成已逾期的台數」。**套用同日提醒確認各角色已勾入口開關（`service_center.access`）**：店長路徑（只看自己門市的保固與年限、只能留備註）要有名單身分加入口開關。
- **品類預設耐用年數建議值已確認套用（使用者 2026-12-14）**：補丁檔尾的 DO 區塊 `v_apply` 已改為 `true`（02 的 TRAY／SPON／BOXS／BINS 各 3 年、05 的 ARCH 5 年；只填空值，01 冰箱、收銀機、印表機維持 3 年不改，01／07 已填者不動；還原靠 `ga_due_life_default_log`，既有 rollback 已涵蓋）。DEV 只執行該區塊，不整份重跑。原規劃：使用者確認建議年限後，把它改成 `true` 再執行（只填 `default_useful_life_years` 為空的品類，已填者不動，並寫套用紀錄供還原），或改在畫面「商品主檔設定 → 批次填預設耐用年數」操作。DEV 現況 01 電腦與電器、07 設施已有 3 年預設，不屬「只填空值」，是否改成更貼近實際壽命需另行決定。
- **風險**：①上線初期「未設年限」會很多（預期，不是錯）；②不設逾期下限：第一天可能有很多逾期項目，總務需批次標「不需處理」（上限 200 筆，可多次）；③保固管理頁的統計不排除已退役、已報廢設備，與看板筆數可能不同（已在頁面說明）；④設備清單的「年限到期」篩選用 id 名單，上限 5000，超過回「範圍太大，請先選門市」；⑤還原會刪掉處理狀態、備註與處理紀錄（資料表整個移除）。
- **正式區 has_permission 語意**：新函式用 `has_permission(auth.uid(), 碼)`，沒有檢查 `roles.is_active` 的差異點只在「角色已停用」；DEV 已用等價測試（正式區語意：不檢查 is_active、不放行 admin 以外的後備）驗證。
- **審查修正（2026-12-09）**：①新增「保固日未填」附表（`ga_due_warranty_unset`、`ga_ws_due_warranty_unset`，看板回傳 `unset_warranty_count`；verify 第 9 列函式數 10 → 12，rollback 已加 DROP）；②`ga_ws_due_set_status` 改成依鍵排序逐筆處理並對每一筆取交易層級諮詢鎖，處理紀錄的 from_status 取鎖後最新值；③兩段授權的 `ON CONFLICT` 改成 `DO NOTHING`（重跑不會把人工撤掉的 due_board 授權勾回來）；④店長入口旗標改以名單身分（store_managers）判斷，與資料庫一致；⑤xlsx 清冊不再補單引號（字串儲存格是純文字），CSV 維持。停用角色在 DEV 被擋、正式區放行，是兩邊語意差異，已有等價測試明寫。

---

## 第二批 124（F 組）：工單維修金額與轉請款（2026-12-09 寫好；**2026-12-17 已套用正式區，verify 全 true**）

- **套用順序與前置（2026-12-10 相容調整）**：前置為 112～118、128 已套用；正式區順序 109→…→117→117b→118→128→119→120→121→122→123→124→125。 不引用 118 刪除的欄位或表，也不與 118／128 改寫的函式重疊，無需調整。

- **檔案**：`124_ga_p1f_work_order_cost.sql`／`.rollback.sql`／`.verify.sql`（verify 共 28 列檢查＋4 列資訊，`ok` 應全為 true）。DEV 遷移 `supabase/workspace-dev/20261209110000_ga_p1f_work_order_cost.sql`（已套用到 DEV；DEV 另有 `20261209110500_ga_p1f_dev_cleanup.sql` 只放測試資料清除函式，不寫正式區補丁），`node scripts/apply-workspace-ga-p1f-work-order-cost-dev.cjs`，加 `--rollback` 還原。
- **內容**：新權限 `general_affairs.work_order_cost.view`（看工單維修金額與廠商）、`.manage`（填金額）；`maintenance_requests` 新增 `expected_done_date`、`urgent_reason`、`priority_changed_by／at`、`cost_claim_locked`（套用當下已完成的工單一律鎖定：只能補金額供統計、不能轉請款），`ga_service_requests` 新增 `priority`、`urgent_reason`；新表 `ga_work_order_cost_heads／ga_work_order_fees／ga_work_order_cost_events（只增不改）／ga_payment_request_wo_lines`（不給 anon／authenticated 任何權限，只能走資料庫函式）；請款來源約束加 `WORK_ORDER`；10 個對外 RPC、24 個內部函式、8 個觸發器。
- **被替換的函式（19 個，備份鍵 `ga_p1f:<名稱>`，md5 守衛見檔頭與 precheck）**：工單列／列表／詳情（`ga_wo_row／ga_ws_wo_list／ga_ws_wo_get`，整函式替換）；需求單建立與受理、舊式回報、設備維修履歷（局部字串替換）；請款單修改／動作／列表／JSON（局部字串替換，掛上工單來源）；C 組七個使用單位函式與一個明細來源守衛（整函式替換，加入工單明細）。**沒有改**：`ga_hm_counts／ga_ws_home_summary`（首頁整合階段處理）、`ga_pay_po_claimed`、`ga_ws_wo_transition`、請款事件類型約束（現有 13 種保留）。
- **前置**：第一批 119～122 已套用。順序 123 → 124 → 125；**回滾順序相反：125（G）→ 124（F）→ 123（E）**（F 的 rollback 依備份還原共用函式，若 E、G 之後也改過同一批函式，單獨先回滾 F 會連它們的改動一起還原）。
- **可重複執行**：舊工單鎖定（已完成工單標為不可轉請款）只在「第一次套用」（工單費用頭表尚不存在）時執行，補丁重跑不會再鎖新完成的工單；所有被替換函式都有 md5 守衛，每組字串替換都確認替換前後字串不同。
- **廠商欄位**：沒有金額權限的總務端（例如只有工單更新的工務）看不到廠商，但會拿到「已指派廠商」的布林提示（`has_vendor`），畫面據此顯示。
- **套用前**：先跑 `99-106_precheck.readonly.sql` 檔尾「==== 124（F 組）====」區塊：確認 19 個函式的現行 md5（去掉 CR 後再算）＝DEV 前一版（整函式與局部替換一律守衛，不符會中止）、前置、尚未套用，並看清楚 ①「套用時會被勾到的角色清單」（admin 與持有 `work_order.manage` 或 `purchase_payment.manage` 的角色；店長、督導、只有工單更新者、只讀會計不補）；② 套用前的請款單筆數與金額基準（套用後 verify 資訊列對照，必須相同）。
- **重要行為**：①工單的**廠商欄位**（`vendor_id`）原本總務端都看得到，套用後改跟「看工單維修金額」權限走，只有工單更新權限而沒有金額權限的人不再看到廠商；②保固內外只是提示（設備沒填保固到期日、舊式回報一律「無法判斷」）；③費用占用到作廢才釋放，退回補件仍占用；④門市送單急迫程度只能一般／緊急，緊急必填原因。
- **還原**：`.rollback.sql` 依備份換回函式、刪觸發器、新函式、新表、新欄位、權限碼；若已有「工單維修費」請款單會先檢查並中止（請款單與事件不可刪，需先處理）。
- **舊版（M9 退路）**：舊 Next 頁面沒有這項功能，不受影響（舊版工單頁看不到金額、急迫程度仍可選四級）；舊版直接寫 `maintenance_requests`、`ga_service_requests` 的程式不認識新欄位，欄位都是加法。
- **風險**：①上線當天所有已完成舊工單鎖定，總務可能誤以為壞了（畫面已寫明原因）；②遮蔽範圍廣，任何旁門都是缺口（已用「遮蔽點清單＋逐項測試」）；③請款函式與 C 組函式剛改過，開工第一件事重新取最新定義並跑 G45-pay、G46、GAAUTOPAY、GAP1C 回歸；④舊版（M9 退路）直接寫 `maintenance_requests.priority = 'urgent'` 不會有緊急原因，資料庫沒有 CHECK 約束，退路不受「緊急必填原因」保護；⑤`maintenance_requests.vendor_id` 欄位本身仍可被舊版程式直接讀（資料表層級沒有欄位授權鎖，只有資料庫函式層遮蔽）。

---

## 第二批 125（G 組）：採購直送門市／部門確認收貨＋總務代確認（2026-12-09 寫好；**2026-12-17 已套用正式區，verify 全 true；不要重跑**）

- **套用順序與前置（2026-12-10 相容調整）**：前置為 112～118、128 已套用；正式區順序 109→…→117→117b→118→128→119→120→121→122→123→124→125。 118 已把 10 參數版 `ga_po_make_card` 改寫成 `b3134fca…`（不再寫 `category_id`），所以 125 的 md5 守衛與備份都接受 `0ed2ec94…` 與 `b3134fca…`；125 新建的 12 參數版本文已拿掉 `category_id`，md5 `d6193e3e331f82c2f6f91363c09e107e`（與 118 `$mk12$` 改寫結果一致；verify 已改成這個值）。還原檔加守衛：`ga_equipment` 已無 `category_id` 而備份是會寫 `category_id` 的舊版 → 中止，不會建出壞函式。

- **檔案**：`125_ga_p1g_direct_receive.sql`／`.rollback.sql`／`.verify.sql`（verify 共 30 列檢查＋5 列資訊，`ok` 應全為 true）。DEV 遷移 `supabase/workspace-dev/20261209120000_ga_p1g_direct_receive.sql`（已套用到 DEV 並實跑 verify 全 true；另有 DEV 專用清除函式 `20261209120500_ga_p1g_dev_cleanup.sql`，**不寫正式區補丁**）。
- **內容**：採購單單頭與品項新增出貨對象（`dest_type／dest_store_id／dest_unit_id`，品項空＝沿用單頭；舊直送品項回填成指定門市；直送限制放寬成「有門市、沿用單頭或指定部門」）；新表 `ga_po_delivery_confirmations`（每次到貨每個對象一筆：待確認／已確認／異常保留／總務代確認）、`ga_dept_receivers`（部門收貨人，獨立小表，不動組織主管表）；設備卡新增 `confirm_id`（空＝已確認，舊卡不追溯，並同步欄位授權）；
  工作天函式 `ga_is_workday／ga_add_workdays／ga_workdays_between／ga_workdays_left／ga_calendar_missing`（扣已發布年曆假日、補班日算上班、未匯入退回只扣週六日）；待確認卡守衛（七張動作資料表的觸發器＋轉移、報廢、盤點、交接的友善訊息）；對登入者開放的函式：待確認清單、確認（可批次、逐筆成敗）、回報異常、代確認、放行／退貨、到貨預覽、首頁待收貨計數、請款單提醒 `ga_pay_po_unconfirmed`、部門確認人與收貨人設定、部門選單、收貨人搜尋。
- **被替換的既有函式（12 個，備份鍵 `ga_p1g:<簽章>`，md5 守衛見檔頭與 precheck）**：`ga_ws_po_receive`（保留 `ga_ib1_receive_ext` 掛勾）、`ga_po_make_card`（簽章由 10 參數改 12 參數，加部門與確認單，**會先刪舊簽章**）、`ga_po_items_apply`、`ga_po_header_apply`、`ga_po_check_ready`、`ga_po_data`、`ga_po_receipt_data`、`ga_ws_transfer_create`、`ga_scrap_equipment_problem`、`ga_ws_stocktake_create`、`ga_ws_handover_create`（轉移、報廢、盤點、交接四處只加「待確認的卡不納入或擋下」）、`ga_p1c_line_dims`（採購請款的使用單位預設改依品項實際出貨對象：門市帶門市、部門帶部門）。**首頁摘要 `ga_ws_home_summary／ga_hm_counts` 不動**（待收貨、可代確認、異常保留三項由首頁整合階段疊加）。
- **前置**：整併第二批 112～118、第一批 119～122、第二批 123、124 已套用；順序固定 123 → 124 → 125。
- **套用前**：先跑 `99-106_precheck.readonly.sql` 檔尾「==== 125（G 組）====」區塊：確認 12 個函式的現行 md5 ＝ DEV 前一版、前置、尚未套用；並看清楚 ①門市名單店長數與其中有「進入總務服務中心」開關的帳號數（**沒勾的店長套用後看不到待收貨**）、②已發布的假日年曆年度。
- **套用後的人工事項（務必）**：①請總務到組織行事曆匯入並發布 **2027 年假日**（沒匯入時 5 個工作天只扣週六日，畫面會提醒）；②決定哪些店長要勾「進入總務服務中心」（記憶 ga-center-master-switch：正式區目前都不勾）；③部門收貨人由總務在「待門市確認」頁的「部門收貨人設定」指定（沒指定就由部門主管確認；都沒有就只能總務代確認）。
- **行為重點**：①登錄到貨後，直送門市／部門的設備卡**先暫掛庫存中並標待門市確認**（不是使用中），確認後才轉使用中；既有流程與測試中「直送卡直接使用中」的假設都已改；②**閉店門市**的待收貨只有總務能代確認，卡維持庫存中（觸發器不允許卡掛在已閉店門市變使用中），請總務之後轉移；③異常「退貨」只記錄處理方式、此筆維持異常不再列入待處理，實際退貨請接著作廢進貨或更正驗入；④代確認與放行需要「採購評估管理」。
- **還原**：`.rollback.sql` 依備份換回函式、刪觸發器與新函式、設備卡 `confirm_id`、兩張新表與採購單出貨對象欄位；待確認的卡先轉使用中；若有送往總部部門的品項會中止（請先改成門市或總部倉庫）。確認紀錄仍留在採購單操作紀錄事件。
- **舊版（M9 退路）**：舊 Next 頁面不認識「總部部門」出貨對象（`target_store_id` 為空）；直送門市的舊單回填成指定門市舊頁看得到；舊頁建的直送卡一樣進待確認（資料庫統一行為，舊頁沒有確認畫面，要到新版「待收貨」或由總務代確認）。
- **風險**：①驗入即建卡是已上線流程，改動最容易回歸（已重跑 GAB2、GAIMA、G25、G26、G45、B4-REVIEW、G16、GAC1／2、GAJ，並更新既有測試中「直送卡 ACTIVE」的斷言）；②待確認卡守衛靠資料表觸發器，之後新增「動作資料表」要記得掛同一個觸發器；③年曆每年要有人匯入；④店長沒勾入口開關就看不到待收貨（5 個工作天後總務代確認）。

- **審查修正（2026-12-11）**：①退貨處理（`release_action='RETURN'`）後的卡不再算待確認，可轉回倉庫或報廢（原本會卡死）；②設備卡新增編輯守衛觸發器 `trg_ga_p1g_guard_edit`（待確認期間不能直接改狀態、門市、使用部門；放行不受影響），rollback 先拿掉它再放行卡；③品項沒有出貨對象時到貨回 `TARGET_STORE_REQUIRED`；④單頭改預設出貨對象時，沿用單頭的品項同步刷新 `target_store_id`；⑤回報異常也擋閉店門市；⑥對外函式 13 個（原檔頭誤寫 8 個）。
- **不要重跑 125**：md5 守衛只認「本文含 `/* GAP1G */` 標記」就放行，若之後別組又替換了同一批函式（例如 `ga_p1c_line_dims`），重跑 125 會把它們蓋回 125 版；rollback 還原備份也一樣。套用一次即可；要重套先重新比對各函式現行 md5。

## 126：員工管理「門市人員／總部人員」分類（2026-12-10 寫好；**2026-12-10 使用者確認回填名單後已套用到正式區，verify 全 true**：總部 83 列（在職 79）、門市 593 列，在職總部人員除 FK1275（稽核室待建）外都有單位；FK0001 於套用後單獨補為 GM01；規格 `../employee-staff-type-spec.md`）

| 步驟 | 檔案 | 做什麼 | 性質 | 需備份 | 對應 rollback | 對應 verify／預覽 |
|---|---|---|---|---|---|---|
| 126 | `m9-sql/126_employee_staff_type.sql` | `store_employees` 新增 `staff_type`（store／hq）與 `org_unit_id`；觸發器 A（依門市同步類別）、B（組織入職→總部）；依規則回填；替換 5 個員工函式（簽章不變，新欄位走 JSON） | 新增＋改既有（回填會改現有列的類別與單位） | 函式自動備份到 `ga_m7m8_function_backups`（鍵 `staff_type:`） | `m9-sql/126_employee_staff_type.rollback.sql` | `m9-sql/126_employee_staff_type.verify.sql`、`m9-sql/126_employee_staff_type.backfill-preview.readonly.sql` |

- **126 只寫未套用，需使用者確認回填名單**：套用前先跑 `126_employee_staff_type.backfill-preview.readonly.sql`（唯讀，不需要新欄位），把「回填名單、同員編多筆在職列、hq 但無單位」交給使用者確認；確認後才套用 126，再跑 `.verify.sql`（`ok` 應全為 true，`info` 列只供參考）。
- **126 已含規格 4.5 的第 1 項**：4 位督導（FK0195／FK0199／FK0359／FK0385）在 0000、職位「新人」的舊在職列改停用（只動這幾列，不刪除；rollback 不會把它們改回在職）。**第 2 項已補（4.6 段）**：0000 的 77 人＋FK1289 共 78 人的所屬單位，以使用者 2026-12-10 在確認頁（artifact 資料庫 `assign/v1`）逐人指定的為準（76 人有單位、2 人留空：FK0001 與 FK1275 林孟樺：新部門稽核室，組織樹建好後再到員工編輯頁補）；26 個單位代碼 2026-12-10 已在正式區唯讀確認都存在，找不到會整支中止。回填只在欄位剛新增的那一次執行，重跑不會蓋掉人工改過的類別與單位。
- **前置**：補丁 15 已套用（5 個函式的現行 md5 必須是補丁 15 版或 DEV 版，已是本版會略過）。不替換 `workspace_movement_save`（補丁 97 的 md5 守衛維持不動）。順序上要在新版員工管理 API／畫面切換前套用（API 會送 `staff_type`、`org_unit_id`）。
- **注意**：匯入函式基底取 DEV 現行版（P02-D，完全重複列自動略過並回報 `duplicates`／`skipped`）；若正式區目前是補丁 15 的舊匯入函式，會一併換成新版。DEV 專用的測試用 0000 seed（`20261210100500`）**不可**套正式區（正式區本來就有 0000）。
- **還原**：`.rollback.sql` 把 5 個函式換回備份、刪觸發器與兩個欄位（欄位內資料會消失）；請先切回舊版 API 再還原。

## 127：周伊黛（FK0309）員工主檔修正（2026-12-10 使用者確認後已套用到正式區）

- `m9-sql/127_fk0309_record_fix.sql`：停用沒有門市的舊「督導」列；0044B 通河那筆職位從「新人」改為「店長」（她 2026-10-01 起任 0044B 店長）。以 id 指定並守衛原狀態，還原敘述寫在檔頭。只改資料，不動結構。

## 128：期初建檔匯入的倉庫卡也出貼標待辦（2026-12-10 使用者決定，推翻 D17 補充「期初倉庫卡不出待辦」；DEV 已套用，正式區未套用）

- 檔案：`m9-sql/128_ga_b2_opening_label_todo.sql`、`.rollback.sql`、`.verify.sql`；DEV `supabase/workspace-dev/20261210100000_ga_b2_opening_label_todo.sql`（含 rollback）；套用腳本 `node scripts/apply-workspace-ga-b2-opening-label-todo-dev.cjs [--rollback|--verify]`。
- 規則：`ga_ws_property_opening_import` 的初始貼標狀態——標籤規格 NONE → COMPLETED；保管在庫存位置（holder = WAREHOUSE）或有門市 → NEEDS_EQUIPMENT_PHOTO；總部使用單位等其餘 → COMPLETED。
- 做法：字串替換，不整支重寫。讀 `pg_get_functiondef`，舊片段必須恰好出現一次才替換，已含新片段就不動（可重複執行），兩者都不是就中止；替換前備份到 `ga_m7m8_function_backups`（鍵 `ga_b2_128:<簽章>`）；rollback 用反向字串替換並清掉備份。
- 前置：115 已套用。與 120 的關係：115 版與 120 版都含這一段，所以 128 可在 120 之前或之後套；**若在 128 之後才套 120，120 必須已改成含同樣規則**（否則 120 會蓋回舊規則，且 120 的 md5 守衛會因本文不同而中止），下一階段處理。128 套用後函式本文 md5 會變：115 版 → `d135c2bfa5465be0ec80e284978407b4`；120 版 → `f5b8bb8e75acad5c8b0541fc10841621`（120 verify 與 115 verify 的「是本版」md5 列需接受這兩個新值）。
- **正式區套用紀錄（2026-12-10～11，使用者同意「照建議套、可配合 125」並選擇往前部署）**：依序套用 109→110→111→112→113→114→115→116→117→117b→118→128→119→120→121→122，每支套完跑 verify 全 true；分段核對（112-113、114-115、116-118、99-106 內 119～122 段）。116 套用前發現正式區 `ga_resource_attachment_can_read／can_manage` 只差空白行（md5 cafff944…／9fed2ce6…），已讓 116 守衛與備份接受；121 前後請款單 4 筆、合計 36,420、狀態 DRAFT=2／PAID=2、被請款單標已繳的水電帳單 4 筆皆不變；套完確認總務防刪觸發器都是啟用（O）。123～125 仍未套用。

## 129：4 位門市人員主檔補門市（2026-12-11 使用者確認後已套用到正式區）

- `m9-sql/129_employee_master_store_fill.sql`：FK0307 蔡宜臻 → 0008、FKF01501 郭政峰／FKF01502 陳妤甄 → 0015B、FKPT066 林倩衣 → 0023B。原因：主檔唯一在職列門市空白（員工管理顯示「未分店」），但月結到 2026-11 都在這些門市。FKF03402 文馨、FKF05003 蕭雅文月結只到 2026-08，待確認現況，未改。

## 130：2 位門市人員主檔補門市（2026-12-11 使用者確認後已套用到正式區）

- `m9-sql/130_employee_master_store_fill_2.sql`：FKF03402 文馨 → 0034、FKF05003 蕭雅文 → 0050（使用者確認兩位仍在原門市）。注意：兩位的每月人員狀態只到 2026-08，0034／0050 的 9、10 月月結沒有她們，需由門市補登。

## 131：2026 年月結人員名單修正（2026-12-11 使用者逐筆勾選後同意，已套用到正式區）

- 檔案：`m9-sql/131_roster_fix_2026.sql`、`.rollback.sql`、`.verify.sql`；套用前本機備份 `backups/20261211_prod_131_roster_fix.backup.json`；正式區備份表 `_m9_backup_131_pairs／_mss／_summary／_movement／_employee`（rollback 用，還原後會刪除）。
- 原因：25 家門市有月份在「上月名單未建」時先按初始化，系統改從員工主檔建名單，造成漏人、多人、新人等級與代理店長／藥師／店長加給標記遺失。比對 76 筆經複核後由使用者逐筆決定（勾選頁 https://claude.ai/artifact/EtBibuLrXBf6jF2ah6aKgk）：照建議 60、不修 7、自訂 9。
- 內容：`monthly_staff_status` 136 條（逐列 expect 守衛，現況不符整支中止），84 個門市月份；主檔：FKPT094 黃昭儒設為藥師、FK0278 劉欣儀（0014）代理店長→副店長、FKPT073 童沛婕 full_time→part_time、FK0409 林琬淳 0062B 主檔改離職；異動：FKPT094 入職備註改「是否藥師:是」、FKF04507 李怡靜補 2026-06-01 入職（觸發器自動建出的在職主檔同交易刪除）；受影響月份 `monthly_store_summary.total_employees` 依實際列數重算，已確認月份同步 confirmed_count，0056B 2026-07 補彙總列。
- 使用者規則：留停未復職者只列留停起始月，之後不列（王毓喬只補 1、2 月；江昀希 9～11 月不補；楊詠晴 0017 2026-10 刪除）。不動任何 2026-12 資料（12 月名單應於 2027/1/1 才初始化）。
- 已確認月份 32 個：直接修改名單列，不退回月結狀態；新增列沿用同店同月其他列的送審／確認欄位。
- 正式區套用前以「整筆執行後 ROLLBACK」試跑，並驗證「套用＋還原」後名單、彙總、主檔、異動與原本 md5 相同。套用後 verify：重複列 0、彙總不符 0、列數 481→509、12 月 0、FKF04507 主檔 0、FKPT094 藥師 1。

## 132：全門市初始化權限碼 monthly.status.init_all（2026-12-11 使用者同意，已套用到正式區；verify 1 項全 true）
- 檔案：目前放在 `../m9-sql/132_monthly_init_all_permission.sql`、`.rollback.sql`、`.verify.sql`、`.precheck.readonly.sql`（尚未搬進 m9-sql；套用前建議搬進本目錄，與其他補丁同處）。
- 內容：只新增 `permissions` 一筆權限碼 `monthly.status.init_all`，**不授權給任何角色**；套用後由使用者在權限勾選頁指派（例如總部人資）。133 的前置檢查會確認它存在，所以必須先套 132。
- 預檢（唯讀）：`132_monthly_init_all_permission.precheck.readonly.sql` 是查 monthly_staff_status 重複列，與 133 的重複列檢查同一件事。

## 133：全門市一鍵初始化資料層（2026-12-11 使用者同意，已套用到正式區，verify 18 項全 true；規格 `../monthly-bulk-init-spec.md`）
- 檔案：`m9-sql/133_monthly_bulk_init.sql`、`.rollback.sql`、`.verify.sql`、`.precheck.readonly.sql`。
- 內容：先清掉 0020 2025-12 FK0842 謝秉睿的重複列；`monthly_staff_status` 加唯一索引 `monthly_staff_status_store_month_code_type_uk (store_id,year_month,employee_code,employment_type) WHERE employee_code IS NOT NULL`（同人同月正職、兼職各一列允許）；新增 `monthly_init_runs` 執行紀錄表（RLS：service_role 或有 `monthly.status.init_all` 的人可讀）；新增 `workspace_roster_init_month`（次月 1 號台北時間後才能建、預覽／執行、建立／補漏人／已送審跳過／新開門市需人工、同月 advisory lock）與 `workspace_roster_recompute_month_all`（全門市依異動重算，只動草稿），兩支函式只授權 service_role。函式本文與 DEV 遷移 `20261211100000_monthly_bulk_init.sql` 逐字相同（函式以員編判斷「已存在」，同人兩列不會被當成缺人，也不會複製出衝突）。
- 使用者規則：留停未復職者只列留停起始月，之後不複製。
- **會改資料（使用者 2026-12-11 決定）**：兩組重複列的處理方式——0020 2025-12 FK0842 謝秉睿兩列完全相同，刪 `c57537d0-368e-40c5-8f4a-b5a765c7e587`、保留 `63fd1e83-76b2-45df-b69c-74a563eed06d`（守衛：兩列都在、除 id／created_at／updated_at 外 to_jsonb 完全相同，否則中止；刪前整列備份到 `public._m9_backup_133_dup`、月摘要備份到 `public._m9_backup_133_dup_summary`，皆開 RLS 並 REVOKE anon／authenticated；刪後若該月 `monthly_store_summary` 的 total_employees／confirmed_count 與實際列數不符，依實際列數更正，預期 9→8）；0025 2026-03 FK1006 羅玉涵是月中轉兼職各一列，**不刪**，由新索引含 employment_type 放行。
- 前置檢查（不符就 RAISE EXCEPTION 中止）：補丁 15／98 的 `workspace_staff_month_locked`、補丁 30／80 的 `workspace_apply_due_promotions`、`workspace_roster_apply_store_month`、`workspace_roster_recompute`（簽章、回傳型別、本文 md5）、`stores.source_store_id` 等欄位、補丁 132 的權限碼、`monthly_staff_status` 以新鍵（含 employment_type 與 upper(btrim)）沒有重複列（待刪的 c57537d0 不算）。
- 套用順序：132（權限碼）→ 133（含刪重複列）→ 到權限頁勾 `monthly.status.init_all`。套用前請先跑 `133_monthly_bulk_init.precheck.readonly.sql`（ok 全為 true）；套用後跑 `.verify.sql`。還原：rollback 會把 c57537d0 放回、還原月摘要人數、刪備份表與新舊兩個名稱的索引。

## 134：FK0391 林品妤補員工主檔與 2025-12-01 留停（2026-12-11 使用者同意，已套用到正式區）

- `m9-sql/134_fk0391_master_and_leave.sql`（含 `.rollback.sql`、`.verify.sql`）。原因：她在正式區沒有任何主檔，只有 2026-05-31 0019 的離職異動，異動頁「找不到可查看的員工主檔」擋下補留停。
- 內容：建 0019 門市人員主檔（店長、已離職、停用）；補 2025-12-01 留職停薪異動；異動觸發器把主檔改成留停後，同交易改回離職（5/31 已離職）。不動月結名單（使用者：1 號就留停的當月本來就不列）。

## 135：留停日是 1 號、當月不列月結名單（2026-12-11 使用者同意，於 133 之後套用到正式區，verify 5 項全 true）

- `m9-sql/135_roster_leave_first_day.sql`（含 `.rollback.sql`、`.verify.sql`）。使用者定案規則：留停且未復職的人不列在名單；留停起始月當月有上班日才列（12/5 留停列 4 天）；1 號留停當月不列；之後月份都不列；復職月由復職異動建列。
- 內容：只改 `workspace_roster_recompute` 一處，留停標記要排除留停日是 1 號的情況（原本會列成「留停 0 天」）。對應 DEV 遷移 `20261211120000_roster_leave_first_day.sql`，DEV 已套用。
- 前置檢查：recompute 本文 md5 必須是補丁 80 版（75a567e4da17618b44c8487dc9530a3d），不符就中止；新版 md5 = 49664794c27169a92b9f27d3137510ee。rollback 內嵌補丁 80 版原函式。
- **套用順序：133 先、135 後**。133 的前置檢查比對 recompute 是補丁 80 版，135 先套會讓 133 中止。133 已併入「1 號留停的人不複製」（init_month 本文 md5 改為 c5136606c8d70e5ac584fc666e1b95ff）。
- 正式區既有資料不在本補丁範圍（唯讀查詢）：1 號留停且名單仍有列 0 筆（FK0391 林品妤 2025-12-01 名單上沒有列）；留停未復職但起始月之後仍有列 0 筆。另有 3 筆已確認的 `leave_of_absence` 列沒有對應留停異動（2026-01 FK1067、FK0409、FK0378），待另案問使用者。

## 136：停用 0050 兩筆重複在職主檔（2026-12-11 使用者同意，已套用到正式區）

- `m9-sql/136_duplicate_master_deactivate.sql`：FK0888 蕭雅文（0050，名單已統一用 FKF05003）、FK1293 胡仕杰 0050 那筆（10/8 多建，實際在 0062B）設 is_active=false。還原語句寫在檔頭。

## 137：FK0956 陸芷妍 12/1 升職異動姓名異體字更正（2026-12-11 使用者同意，已套用到正式區）

- `m9-sql/137_fk0956_movement_name_fix.sql`：舊版介面匯入時 Excel 用了異體字「姸」（U+59F8），主檔與其他異動是「妍」（U+598D），只改這筆異動的 employee_name。還原語句在檔頭。新版異動頁的姓名不符訊息同步改成直接顯示主檔姓名。

## 138：兼職「到職」狀態被沿用到之後月份的修正（2026-12-11 使用者同意「全部都修正」，已套用到正式區，verify 6 項全 true）

- 原因：舊版「初始化本月人員」照抄上月狀態，只有區塊 3 會重設成整月在職；兼職是區塊 5／6，所以到職那個月的 `new_hire` 一路沿用。程式已改用 `lib/monthly-staff/carry-forward.ts`（到職、調入、復職、升職等一次性狀態沿用時一律改回整月在職並清掉原因）。
- 資料：符合「兼職、狀態 new_hire、到職月早於該月、該月沒有到職異動、更早月份有到職異動」的 36 筆（13 人，含已確認月份）改為 `full_month`，13 筆清除「入職」原因；區塊不變（5 區 14 筆、6 區 22 筆），獎金不受影響。
- 備份在 `monthly_status_fix_backups`（patch='138'），每筆都寫了 `monthly_staff_adjustment_log`（標記「補丁138：兼職到職狀態沿用修正（2026-12-11）」）。
- 回滾：`138_monthly_parttime_newhire_carry_fix.rollback.sql` 會用備份值蓋回，套用後若有人再改過這些列，回滾會一併蓋掉。
- 未處理：正職歷史月份標成 `new_hire` 但原因是調入／調出／離職／復職／留停／雙店長的 21 筆，等使用者逐筆決定。

## 139：正職歷史月份「到職」狀態依原因更正（2026-12-11 使用者在勾選清單逐筆確認，已套用到正式區，verify 4 項全 true）

- 原因：舊版個人編輯頁天數不滿月時自動把狀態改成 new_hire，使用者再選原因卻沒改狀態，造成「狀態到職、原因是調入店／調出店／離職／復職／留職停薪／店長-雙」。
- 資料：20 筆照勾選結果更正（19 個狀態、5 個補原因），全部是非整月狀態，獎金區塊不變；FK0668 2026-02 確認維持留停復職，不在補丁內。
- 備份在 `monthly_status_fix_backups`（patch='139'），調整紀錄標記「補丁139：正職到職狀態依原因更正（2026-12-11 使用者逐筆勾選）」；rollback 依備份還原。
- 使用者同時定的規則：復職當月用留停復職；天數不滿月時原因與狀態強制對應（選原因自動帶狀態、存檔送審不符就擋）；天數滿月可標整月在職、原因當註記；舊版編輯頁拿掉自動改到職；雙店長沿用；新版手動新增加原因欄；依規則再掃其他月份（第二份清單）。

## 140：月結狀態與原因一致性更正（2026-12-11 使用者第二份勾選清單確認，已套用到正式區，verify 4 項全 true）

- 依補丁 139 時定的規則掃全部月份，30 筆照勾選更正（16 個狀態、26 個原因）：正職零星原因選錯、兼職沿用下來的「入職／調入店」原因清掉、有勾雙職務但狀態整月在職的改成擔任雙店長並補原因；獎金區塊全部不變。
- 1 號或月底發生的 3 筆（6/1 到職、9/1 調入、11/30 離職）確認維持整月在職＋原因當註記，不在補丁內。
- 王品涵 FK0855 2026-01（0048 上 25 天、0019 支援 6 天）使用者決定新增狀態「跨店支援」（區塊 3），兩列等新狀態上線後另案處理。


## 141～144：月結狀態與原因規則、跨店支援、雙店長人員異動（2026-12-11 使用者同意，已依序套用到正式區，各自 verify 全 true）

- 詳細說明：`141-144_monthly_status_rules.md`；規格 `../monthly-status-rules-spec.md`、設計 `../monthly-status-rules-design.md`。套用順序 141→142→143→144，回滾順序相反。
- 141：monthly_status CHECK 加 `cross_store_support`（跨店支援）；新增 `partial_month_event_date`（異動日期）；`workspace_add_monthly_employee` 可帶非整月原因、說明、異動日期。
- 142：王品涵 FK0855 2026-01 兩列（0048、0019）改為跨店支援，0048 區塊 1→3。
- 143：雙店長資料表 `employee_dual_store_assignments`／`_stores` 與函式（save、void、state、active_on）；異動歷史新增 `dual_store_assign`／`dual_store_end`。
- 144：名單初始化與重算納入原因↔狀態規則、雙店長、跨店支援（X2、X3、X7）；預檢 `144_precheck.readonly.sql`。
- 套用前以 141→144 整段執行後 ROLLBACK 試跑兩次（32 項全過）；程式同日合併 main（46c0e17e）部署。

## 145：郭巧萱補名單、陳若詠／王冠真補留停復職異動、刪 0 天留停名單（2026-12-11 使用者確認，已套用到正式區）

- FK1256 郭巧萱（0032）補 2026-07（入職 12 天，07/20到職）、2026-09（整月 30 天）兩列，等級沿用 8 月「未過階行政」，同月份其他列已確認，補的列也標已確認。
- 補異動：FK1067 陳若詠 2025-12-22 留停（0017）；FK0378 王冠真 2025-11-23 留停、2026-01-19 復職（0041B）。觸發器改到的主檔狀態在同交易內依備份還原。
- 刪除 0 天留停名單：陳若詠 0017 2026-01、王冠真 0041B 2025-12（留停未復職不列名單）。四個門市月份的人數與已確認數依實際列數重算（0017 2026-01 原本人數 12 與實際 11 不符，一併改成 10）。
- 備份 `_m9_backup_145_mss`、`_employee`、`_summary`；rollback 依備份還原。

## 146：郭巧萱 2026-11 等級更正（2026-12-11 使用者確認，已套用到正式區）

- FK1256 郭巧萱 0032 2026-11 名單等級「一階新人」改「過階行政」（10/17 已過階，10 月已是過階行政）；只改等級欄，區塊維持 1。


## 147：第二批首頁整合——到期提醒三格、工單三項、收貨確認三項（2026-12-12 寫好；**2026-12-17 已套用正式區，verify 全 true**）

- **正式區套用紀錄（2026-12-17，上線問卷 survey/ga_phase1b_golive 全照建議）**：套用前重跑 99-106 檔尾 123～147 唯讀核對，md5 全相符；依序 123→124→125→147，每支 verify 全 true（24／32／37／10 列）。123 填入 5 個品類預設耐用年數。新權限 due_board.view／manage、work_order_cost.view／manage 只勾 admin、ga_journey_test；店長角色不勾 service_center.access。請款單 4 筆、狀態 DRAFT=2／PAID=2 套用前後不變。前端已於 12/14 隨 b6ee1736 合併 main 部署。

- 檔案：`147_ga_p1_home_due_wo_po.sql`／`.rollback.sql`／`.verify.sql`（10 項檢查）；DEV 對應 `supabase/workspace-dev/20261209130000_ga_p1_home_due_wo_po.sql`（可重複套用）。唯讀核對在 `99-106_precheck.readonly.sql` 檔尾「147」段。
- **套用順序**：先 123（E）、124（F）、125（G，且 125 前須先套 118、128、119～122），**最後才是 147**；沒套完前置，147 會在前置檢查中止、不改任何東西。編號 146 已被郭巧萱等級更正使用，所以首頁整合用 147。
- 內容：只替換三支函式，不動資料表。`ga_hm_counts`（徽章與首頁數字）加九個鍵；`ga_ws_home_summary`（首頁清單）加九個項目；`ga_ws_home_badges`（導覽徽章）合計不重複計合約格，並多回三個選單徽章。
  - E：`due_contract`／`due_warranty`／`due_life`＝到期提醒的「待處理＋處理中」且逾期或 30 天內；需到期提醒檢視／管理，另需廠商（合約）或設備（保固、年限）查看。有到期提醒權限者，首頁的「30 天內到期合約」舊項目由「合約到期」取代（沒有人標處理狀態時兩者數字相同；標了之後合約格會比舊數字少，這是刻意的）；沒有到期提醒權限者仍看舊項目，`contract_due` 鍵與廠商選單徽章維持原樣。
  - F：`wo_overdue`（逾期未完工工單，能更新工單者）、`wo_cost_missing`（待補金額工單，需工單維修金額管理）、`wo_pay_pending`（待轉請款工單，需金額檢視＋請款管理，最多比對 1000 筆費用）。top 只有工單號、標題、門市、日期，沒有金額與廠商。
  - G：`store_receive`（待收貨：名單內店長或部門確認人，且已勾「進入總務服務中心」；閉店門市不列）、`receive_proxy_due`（可代確認）、`receive_reported`（異常保留待處理），後兩者需採購評估管理。top 只有單號、去向、到貨日、剩餘工作天或確認期限。
- **md5 守衛**：三支函式的現行本文（去掉 CR）必須是第一批補丁 121 寫入的版本（ga_hm_counts `3925e012…`、ga_ws_home_summary `3be7801c…`、ga_ws_home_badges `91217bdc…`）；已含 GAP1H 者略過（可重複套用）。套用前先跑唯讀核對；備份鍵 `ga_p1h:`，rollback 用備份還原。
- 驗證（DEV）：以備份的舊函式與新函式對 32 位持總務權限的帳號比對，既有鍵與既有項目逐一相同、合計一致；整合測試 `tests/integration/GAP1H.home-integration.spec.ts`。
- 上線前提醒：店長要看到「待收貨」必須已勾 `service_center.access`（正式區目前都不勾）；到期提醒首頁格要有 `due_board.view`（店長路徑不出現首頁格，只能從選單進）。


## 148：雙店長上線補登、刪除提早建立的 2026-12 名單（2026-12-13 使用者勾選清單確認，已套用到正式區，verify 17 項全 true）

- 編號說明：147 已被總務第二批首頁整合使用，本補丁用 148。
- 補登「擔任雙店長」（只寫紀錄，不重算名單）：FK0482 陳寬祐 0017＋0047 店長，生效 2025-12-01；FK0389 蔡佳妤 0048 店長＋0019 代理店長，生效 2026-09-01。異動歷史 4 筆。
- 刪除 8 家門市（0004、0017、0021、0024B、0029B、0030、0049、0053）舊版提早初始化的 2026-12 名單 46 列、彙總 8 列、調整記錄 2 列；使用者選擇全部刪除，1/1 由總部一鍵初始化重建。0030 FK0972、FK1025 交通費 40 需重填。
- 守衛：鎖表、列數與門市集合、全部草稿且無業績、備份 id 雙向比對；備份 `_m9_backup_148_*`；套用前以「套用＋驗證＋還原」後 ROLLBACK 試跑，還原後名單、彙總、主檔雜湊與原狀相同。

## 149：FKF01509 蘇毓陵補員工主檔（2026-12-13 使用者確認，已套用到正式區）

- 她 2026-08 起都在 0015B 百福新豐活力藥局（加盟店）名單上、也有 10/1 升一階新人異動，但沒有員工主檔。依名單補一筆 0015B 門市人員主檔：在職、新人、正職、到職 2026-08-11、一階新人；不動名單與異動。
- 以 2027-01-01 試算 0015B 12 月初始化：複製 11 月 6 人＋12/7 到職李怡萱（FKF01510）＝ 7 人，沒有提醒。
- 同日使用者已手動刪除 0015B 2026-11 誤加的 FK0303、FK0313、FK0435 三列（業績會重複計算）。


## 150、151：員工主檔健檢（2026-12-13 寫好，DEV 已套用；2026-12-14 使用者同意，已套用到正式區）

- 規格：`docs/vue-workspace/parity-plan/employee-health-spec.md`（使用者 2026-12-13 問卷定案）。員工管理頁新增「主檔健檢」分頁：16 項檢查、卡片篩選、不再提醒、H／I／N 依已確認名單批次更新主檔、匯出 Excel；全門市初始化彈窗顯示「員工主檔健檢還有 N 項」。只檢查門市人員，總部人員（`staff_type='hq'`）與 0000 門市完全排除。
- **150**（權限碼，先套）：`150_employee_health_permission.sql`／`.rollback.sql`／`.verify.sql`／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261213110000_employee_health_permission.sql`。新增 `employees.health_check`，**不授權給任何角色**，套用後由使用者在權限勾選頁勾給總部人資等角色（DEV 只給 admin 測試）。
- **151**（資料層）：`151_employee_health.sql`／`.rollback.sql`／`.verify.sql`（10 項檢查）／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261213100000_employee_health.sql`。新增 `employee_health_acks`（不再提醒標記）、`employee_health_fix_log`（批次更新逐欄紀錄），兩表啟用 RLS 並 REVOKE anon／authenticated；新增 `workspace_employee_health(text)`、`workspace_employee_health_fix(uuid,text,jsonb)`，只授權 `service_role`。函式本文與 DEV 逐字相同（verify 以 md5 比對）。
- 編號說明：150、151 套用前請再 `ls` 確認沒被占用；套用順序 150 → 151。本補丁只新增表與函式、不改既有資料，所以不需要備份表；套用後函式日後「依名單更新主檔」才會改 `store_employees`（每筆都寫 `employee_health_fix_log`，rollback 不會還原這些已改的值）。
- 前置檢查：151 會確認 `stores`、`store_employees`（含 `staff_type`）、`monthly_staff_status`、`employee_movement_history`、`profiles` 的相關欄位都在，缺了就中止、不改任何東西。
- 驗證：DEV 已用「套用＋ROLLBACK 試跑」與 verify 全數通過；整合測試 `tests/integration/EH01.employee-health-db.spec.ts`。上線後頁面可直接處理的現況筆數（2026-12-13，M=2026-11）：A2、B2、C7、D13、E5、F5、G0、H63、I24、N3、J5、K7、M1、Q43、O0、R0。
- **2026-12-14 正式區套用 150 → 151（agent 執行，使用者同意）**：先跑兩份唯讀預檢（權限碼與表、函式都還不存在，相依欄位齊全），再把 150＋151＋兩份 verify 合併試跑並 ROLLBACK，全數通過後正式套用；150 verify：權限碼啟用、持有角色 0；151 verify 10 項全 true。套用後 2026-11 筆數：A0、B0、C1、D9、E5、F1、G0、H63、I24、N3、J0、K1、M1、Q42、O0、R0（A、B、C 等比 12-13 少，是補丁 155 修掉的；J、K 少是排除總部人員）。C 項唯一一筆 FK0482 陳寬祐（雙店長）已直接寫入 `employee_health_acks` 標記不再提醒，原因「雙店長，兩筆在職主檔都保留」。權限 `employees.health_check` 尚未勾給任何角色，等使用者在權限勾選頁指派。

## 155：補兩位已離職者主檔、停用重複主檔（2026-12-13 使用者在勾選清單逐筆確認，已套用到正式區）

- 補已離職主檔：FKF01505 楊易（0015B 兼職助理，4/7 到職、6/23 離職）、FKF04507 李怡靜（0045 新人，6/1 到職、6/20 離職）。
- 停用重複主檔（比照調店：停用＋狀態離職）：FK1289 蔡燕芬兩筆一模一樣的總部主檔停用一筆；FK1143 江昀希 0057B（8/1 已調 0055B，並補 0055B 到職日 5/1）；FK0425 王秉翔 0020；FK0855 王品涵 0019。
- 補丁 136 停用的 0050 FK0888 蕭雅文、FK1293 胡仕杰兩筆，狀態由 active 改 resigned。
- FK0482 陳寬祐雙店長兩筆保留。清單：https://claude.ai/artifact/Ld1WqnXCwCWG44staay5xs；備份 `_m9_backup_155_employee`。
- 150、151 已被員工主檔健檢頁的補丁草稿占用，所以這次往後跳到 155。

## 補丁 161：開幕活動多天排程（2026-12-16；2026-12-17 已套用正式區，verify 13 項全 true）

活動類型加「開幕」；`campaign_schedules.activity_dates`（1～7 天，`activity_date` 永遠是最早日）、`campaign_support_staff.support_dates`；觸發器（日期整理、非開幕不得多天、舊版只改 activity_date 時整組平移、支援日修剪與子集檢查、開幕改類型保護）；重寫 `workspace_campaign_replace` 並新增 `workspace_campaign_support_conflicts`（開幕活動逐日同人衝突）。以補丁 40 版函式為底，md5 守衛。檔案：`161_campaign_opening_multiday.md`、`.precheck.readonly.sql`、`.sql`、`.verify.sql`、`.rollback.sql`。先套補丁、再部署程式。DEV 遷移 `supabase/workspace-dev/20261216100000_campaign_opening_multiday.sql`。

## 162、163：員工管理名單預覽（2026-12-17 寫好，DEV 已套用；**2026-12-17 經使用者同意已套用正式區**（precheck：初始化函式 md5 與 144 相符；verify：162 權限碼存在、holder_roles=0；163 security definer、只開 service_role、fn_md5 2ba1c79b…）；權限由使用者自行勾給總部角色）

規格：`docs/vue-workspace/parity-plan/roster-preview-spec.md`（決定表第 1、2、3、10、17 題）。161 已被開幕活動多天排程占用，所以這組用 162、163；套用順序 162 → 163。

- **162**（權限碼，先套）：`162_roster_preview_permission.sql`／`.rollback.sql`／`.verify.sql`／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261217100000_roster_preview_permission.sql`。新增 `employees.roster_preview`（module `employee`、feature `roster_preview`、action `view`），**不授權給任何角色**，套用後由使用者在權限勾選頁自行勾給指定角色（管理員由 API 判斷自動可看；DEV 只給 admin 測試）。
- **163**（預覽函式）：`163_roster_preview.sql`／`.rollback.sql`／`.verify.sql`／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261217110000_roster_preview.sql`（函式本文逐字相同，本文 md5 `2ba1c79b20b57940c510ed7d045874e6`）。新增 `workspace_roster_preview_month(uuid,text,uuid,boolean)`：在子交易裡以 `p_dry_run=false` 呼叫正式的 `workspace_roster_init_month`（`p_now` 傳該月次月 1 號 00:00 台北，不受時間限制；`p_chain=true` 時先對全門市跑上個月），抄出名單、上月名單、異動後丟 `RP001` 例外整筆復原，不留任何資料。**不修改 `workspace_roster_init_month`**；只授權 `service_role`。
- 前置檢查：163 會確認 `workspace_roster_init_month` 存在且本文（忽略 CR）md5 ＝ 補丁 144 版 `24696fce644e3fac6b30f421343aab78`，不符就中止、不改任何東西。本補丁只新增權限碼與函式、不改既有資料，所以不需要備份表。
- 提醒：預覽執行期間（幾十秒）異動存檔會稍等（與「預覽初始化」相同的鎖）；同月份有人在初始化時回 `WORKSPACE_BUSY`。
- 測試：`tests/integration/RP01.roster-preview-db.spec.ts`（7 項）；DEV 套用腳本 `scripts/apply-workspace-roster-preview-dev.cjs`（加 `--rollback` 還原）。

## 164：名單未初始化月份先填交通費（2026-12-17 寫好，DEV 已套用；**2026-12-17 經使用者同意已套用正式區（含下方修訂版）**，verify 全 true）
使用者決定：名單還沒初始化的月份（M 月名單 M+1 月 1 號才建），店長也要能先填交通費。新增暫存表 `monthly_transport_pending`（門市＋年月＋員編唯一；RLS 開、無 policy、只有 service_role）、儲存函式 `workspace_save_monthly_transport_pending`（整份取代、版本比對、已確認擋、已送審仍可存、已在名冊的人擋）、`monthly_staff_status` 的 BEFORE／AFTER INSERT 觸發器（名冊列建立時帶入交通費並標記已併入；不改補丁 144 的 `workspace_roster_init_month`；名單預覽函式（163）子交易復原時標記一起復原）。名冊裡沒有的人暫存留著，交通費視窗顯示「未對應名冊」可移除。
- 檔案：`164_monthly_transport_pending.sql`／`.rollback.sql`／`.verify.sql`／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261217120000_monthly_transport_pending.sql`（本文逐字相同）與 `.rollback.sql`，`node scripts/apply-workspace-monthly-transport-pending-dev.cjs`（加 `--rollback` 還原）。
- 不依賴 163／162，可獨立套用；套用前跑 precheck，套用後跑 verify（全部應為 true）。
- **164 修訂（2026-12-17，正式區仍未套用，直接改本檔，未另開 165）**：暫存改為名冊交通費的「最新值」來源。BEFORE INSERT 觸發器不再限定未併入，名冊列被重建（刪掉再補漏、重算）時一律用暫存最新值補回（含 0）；舊的 `workspace_pending_transport_mark` 換成 `workspace_pending_transport_sync`（AFTER INSERT 與 AFTER UPDATE OF 交通費欄位，兩個觸發器 `_sync_ins`／`_sync_upd`）：名冊上改交通費（含改成 0、清空；名冊建立後才第一次填也會建暫存）由資料庫同步寫回暫存並維持已併入；沒有暫存且金額為 0 不建。名單預覽（163）子交易復原，同步一起復原。DEV 已重新套用，verify 多了 `after_update_trigger_ok`、`old_mark_trigger_gone`。另：交通費挑人只列本店人員（`op=employees&scope=store`），API 的本店檢查保留。

## 165：名單預覽改分批執行（2026-12-18 寫好，DEV 已套用；**2026-12-18 經使用者同意已套用正式區**（precheck：初始化函式仍為 144 版；verify 全 true、fn_md5 f352b3ca…；正式區試跑每批 6 家、各批 ROLLBACK：2026-12 共 11 批最慢 2.7 秒、合計 373 列＝整批結果、0 失敗；2027-01 兩階段 22 批最慢 2.0 秒、370 列、0 失敗））

原因：163 的 `workspace_roster_preview_month` 一次跑完全部門市，正式區 authenticator 的 `statement_timeout` 是 8 秒；2026-12 全門市單月實測 10.1 秒會被中斷（結果本身正確：61 店、373 列），兩個月模式（`p_chain`）全門市要 11～16 秒，而且 61 家裡 57 家出現 `out of shared memory`（兩輪全門市子交易塞在同一筆交易，鎖表空間被用光）。

- 新增 `workspace_roster_preview_batch(p_actor uuid, p_month text, p_stores uuid[], p_seed jsonb DEFAULT NULL, p_full_rows boolean DEFAULT false) RETURNS jsonb`（SECURITY DEFINER、search_path 固定、只授權 `service_role`）。一次只做 1～12 家在職非 0000 門市（超過或不合格回 `WORKSPACE_INVALID`／`WORKSPACE_NOT_FOUND`），重複的門市只做一次、依傳入順序逐店呼叫 `workspace_roster_init_month(p_dry_run=false, p_now=該月次月 1 號 00:00 台北)`，抄出名單、上月名單（這批門市＋搬遷來源門市）、相關異動後丟 `RP001` 整筆復原，不留痕。
- `p_seed`：兩個月模式第二階段帶「上個月（L+1）模擬名單列」。只接受 `year_month`＝上個月的列，以「門市＋員編（upper/btrim）」為單位插入：該店上個月原本沒有這個人的列才插（上月已部分初始化的門市，補人補進來的列也會帶進去；排除 generated／identity 欄位與 id，欄位清單查 `information_schema`），月摘要只補原本沒有摘要的門市（pending）；已存在的列以資料庫為準。`p_full_rows=true` 時另回 `full_rows`（這批門市本月完整列，給下一階段當種子）。另回 `pre_existing`（這批門市本月初始化前就有的列）與 `xs_prev`（上月跨店支援兩家以上的員編），給前端補算跨批提醒用。
- **不修改補丁 144 的 `workspace_roster_init_month`**（前置檢查 md5 必須是 `24696fce644e3fac6b30f421343aab78`，不符就中止），**也不修改 163 的函式**（163 仍保留、可單獨回復）。
- 檔案：`165_roster_preview_batch.sql`／`.rollback.sql`／`.verify.sql`／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261218100000_roster_preview_batch.sql`（函式本文逐字相同）與 `.rollback.sql`；`node scripts/apply-workspace-roster-preview-batch-dev.cjs`（加 `--rollback` 還原）。函式本文 md5（忽略 CR）`3094864babcd83972d9d62cdd7d63f49`。
- 程式：API `POST /api/workspace/roster-preview` 新增 `action: 'run_batch'`（`{month, stores, seed?, full_rows?}`，一批最多 12 家；舊的 `run` 只剩總部）；畫面前端依序分批呼叫（`ROSTER_PREVIEW_BATCH_SIZE`＝8，不並行）、顯示「第 n／N 批」、失敗的門市標「失敗」可重試、兩個月模式分兩階段；跨批「同月在多家門市有列」提醒由 `lib/workspace/roster-preview.ts` 合併時補算。**部署順序：先套 165，再部署程式**（程式只呼叫新函式；沒套 165 時門市預覽會失敗）。
- 套用前跑 precheck、套用後跑 verify（`security_definer`、`service_role_ok` 為 true；`authenticated_ok`、`anon_ok` 為 false；`init_fn_still_144`、`preview_month_fn_still_there` 為 true）。
- 測試：`tests/integration/RP01.roster-preview-db.spec.ts`（分批＝整批單月／兩個月、不留痕、種子列、守衛）、`tests/e2e/RP01.roster-preview.e2e.spec.ts`（3b、3c 分批進度與重試）、`tests/unit/RP01/roster-preview.test.ts`。

## 166、167、168：員工主檔職位改以「M 月底」為界（2026-12-18 寫好；DEV 已套用 167、168；**2026-12-20 經使用者同意已依序套用正式區 167 → 167b → 168 → 168b → 166**）

**正式區套用紀錄（2026-12-20）**：167 verify 8 項全 true；167b 補 46 位到職日與生日、3 位新人階段（user_id 0），verify 10 項全 true；168 verify 18 項全 true；168b 候選 50（代理店長 3、升職日不一致 38、退回 9），回補後候選 0、全員同步開關已打開，verify 6 項全 true（原驗證第 5 項漏了只看在職列，已補 `e.is_active`；另有杜佩樺、丹奕莛已離職舊店列仍為代理店長，依設計不動）；166 verify 15 項全 true（健檢函式 166 版 md5 更正為實際值 `011937e8dfa259c9025ac776fe42c21b`，與 DEV 相同）。

**套用順序：167 → 168 → 166。** 167b、168b 會改資料，**必須使用者當次明確同意**才能執行；本組不做任何正式區寫入，檔案只是備好。

- **167**（調店生效日補洞）：`167_transfer_start_date_backfill.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`；167b 資料回填：`167b_transfer_start_date_backfill_data.sql`／`.rollback.sql`／`.verify.sql`（共用 167 的 precheck）。DEV 腳本 `scripts/apply-workspace-transfer-start-date-dev.cjs`。
- **168**（職位切點）：`168_master_position_cutoff.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`；DEV 對應 `supabase/workspace-dev/20261218110000_master_position_cutoff.sql` 與 `.rollback.sql`，`node scripts/apply-workspace-master-position-cutoff-dev.cjs`（加 `--rollback` 還原）。
  - **新人階段保留（使用者決定）**：sync 前進分支新人／行政的 `newbie_level` ＝ coalesce(升職紀錄的階段, 原值)，其他職位為 NULL；退回分支與 `workspace_movement_delete` 的主檔退回都不再清空 `newbie_level`（名冊 `monthly_staff_status` 的退回清空是正式區原本就有的行為，不動）。對應 md5：sync `5fc34c223bef4794b5a34b780d3bafe8`、movement_delete `207c3f98796e194ecb3c975288938fa8`。
  - 定義：M ＝「所有營業門市（非 0000、啟用中）都建了名單」的最新月份（上月有列的門市，該月也要有列；沒有上一個月視為已建），不超過台北當月；D ＝ M 月底。沒有任何月份時 D 為空，相關邏輯一律不動。
  - 新增 `workspace_last_initialized_month()`、`workspace_master_position_cutoff()`、`workspace_employee_master_position_sync(code)`（依 D；兼職列略過；只有 D 之後的升職且主檔已被提前寫入時退回舊職位）、`workspace_employee_master_position_candidates()`（只列候選、不寫入）、`workspace_employee_master_position_sync_all()`。
  - 改寫：舊觸發器函式 `auto_handle_employee_movement()` 的升職分支改為只呼叫 sync（其他分支與 167 版逐字相同）並刪除重複觸發器 `trigger_auto_handle_movement`（保留 `trg_auto_handle_employee_movement`）；`workspace_apply_due_promotions`（先跑 sync_all）、`workspace_roster_init_month`（非試跑先跑 sync_all，summary 多 `master_position_sync`）、`workspace_movement_delete`（`today` 改切點）；正式區另改 `workspace_promotion_save`（尾端改呼叫 sync；DEV 的 p02 版本本來就呼叫 sync，DEV 遷移不動它）。
  - 前置守衛：6 個舊函式本文 md5（忽略 CR）必須符合（auto 為 167 版 `0881497951b27535771aee98f50cd7b2`），不符中止；備份舊定義到 `_m9_backup_168_fn`。
  - 程式：初始化 API（全門市／單店）成功後呼叫 sync_all，回傳 `master_position_sync`；`Monthly.vue` 顯示「主檔職位同步：N 人」；`StorePromotions.vue` 文字改為「要等該月名單初始化才會更新員工主檔；代理店長只標示暫代，不取代正式職位」。
  - **168b**（資料回填）：`168b_master_position_cutoff_backfill.sql`／`.rollback.sql`／`.verify.sql`；備份 `_m9_backup_168_employee`；`v_expected` 寫死 50（2026-12-18 正式區唯讀量測，只算在職主檔列）：代理店長改回正式職位 3、升職日不一致 38（其中 17 位職位也會改、21 位只補升職日，可能蓋掉人工修改，套用前請逐人看 precheck 第 7 段清單）、退回提前寫入的未來升職 9。**168 套用後 sync_all 開關預設關閉（`_m9_flags.master_position_sync_all`），168b 備份後才打開；開關關閉期間排程與初始化不會批次改主檔。**套用前務必重跑 precheck 確認數字，不符就調整後再同意。
  - **DEV 與正式區的 `workspace_promotion_save` 版本不同**：正式區是舊的補丁 30 版（會報重複），DEV 是 p02 版（重複會略過）；168 只改正式區版的尾端（改呼叫 sync），DEV 遷移不動它，所以 DEV 測試不能代表正式區 promotion_save 的行為，正式區只靠唯讀預檢與 md5 守衛把關。
  - M（最後初始化月份）的門市要求：m-1 月有名單、且主檔仍有在職員工的營業門市，m 月也要有名單；主檔已沒有在職員工的門市（初始化不會替 0 人門市建列）不納入，避免 M 永遠卡住。新開門市的第一個月沒有上月可比，不納入要求；之後下個月起才納入。
  - 9 筆主檔是「代理店長」但沒有升職紀錄的人（FK0218、FK0245、FK0264、FK0273、FK0278 ×2、FK0387、FK0557、FK0593）不在 168b 範圍，留給 166。
  - 測試：`tests/unit/W22/cutoff-static.test.ts`、`tests/integration/W22.promotion-cutoff-db.spec.ts`、`tests/integration/W22.old-trigger-equivalence.spec.ts`（舊觸發器逐欄等價，只差 167／168 刻意的差異）、`tests/support/w22-fixtures.ts`（`seedInitializedMonth` 供 166 使用）。
- **166**（員工健檢預期）：`166_employee_health_expected.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`；DEV 對應 `20261218120000_employee_health_expected(.rollback).sql`；由 166 的負責人提供，本段只登記順序。
- 備註：逐步操作頁（`scripts/m9-runbook/build.cjs`）只吃「總表」92 步，補丁 126 之後（含 160～165）一向未納入，本組比照，未改 build.cjs 與其單元測試。

## 171：健檢 E／F 假警報修正＋S 加「離職但名單狀態不是離職」（2026-12-20 寫好，DEV 已套用；**2026-12-20 經使用者同意已套用正式區，verify 6 項全 true**）

使用者 2026-12-20 決定兩項修正。只換 `workspace_employee_health` 一支函式（不改資料、不改其他三支函式與資料表），前置是補丁 166 已套（目前正式區 health md5 = `011937e8dfa259c9025ac776fe42c21b`）；套用後新 md5 = `b799bc0d5be327c600a5fa41bb8be419`。
- **E**（名單有但主檔已離職或停用）：離職異動（`resignation`）或主檔「離職＋最後異動日」落在名單月份內（含）或之後的人不再列 E（FK0401、FK0837、FK1297 這類當月離職本來就該在當月名單）；E 只留名單月份開始前就已離職或停用、卻還在名單上的人。
- **S**（名單與異動不一致）新增原因碼 `resign`：該月內有離職異動，但名單 `monthly_status` 不是 `resigned`（例：FK1197 11/7 離職、11 月名單仍整月；FKPT095 11/30 離職、名單 full_month）。原有 `gone`（月份前就離職仍在名單）不變。S 的指紋加入名單狀態。
- **F**（主檔門市與異動不同）：主檔門市等於「已確認、生效日在基準日 D 之後」的調店目的門市時不列（`employee_movement_history` 的 `store_transfer`，或 `store_transfer_requests` status=confirmed 且 effective_date > D；例：FK0751 賴佳珮 2027-01-01 詠峰→永和）。pending、已過期、目的地是別家的仍列。前端 F「去處理」改開「人員異動紀錄」並提示員編與應在門市（原本開編輯員工視窗，不能改門市）。
- 檔案：`171_employee_health_e_f.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`；DEV 遷移 `supabase/workspace-dev/20261220100000_employee_health_e_f(.rollback).sql`（函式本文逐字相同、DEV 無 md5 守衛）；`node scripts/apply-workspace-employee-health-e-f-dev.cjs`（加 `--rollback` 還原）。守衛只認 166 版或 171 版 md5，只在 166 版時備份到 `_m9_backup_171_fn`，可重複執行。
- 套用後注意：**166 的 verify 第 4 項（health 本文 md5 = 166 版）會變 false**，改看 171 verify。
- 測試：`tests/unit/EH03/health-e-f-static.test.ts`、`tests/integration/EH03.health-e-f.spec.ts`（員編 FKF5 0250～0261）。

## 169、170：各督導損益表（2026-12-19 寫好，DEV 已套用；**2026-12-19 經使用者同意已套用正式區**（precheck：兩碼與 6 表皆未存在、芊美店 0063C 查得到；verify：169 兩碼 is_active、holder_roles=0；170 六表 RLS 開無 policy、只 service_role，9 支函式 anon／authenticated 不可執行，別名「千鎂→芊美店」已寫入）；權限由使用者自行勾給指定角色）
規格：`docs/vue-workspace/parity-plan/supervisor-pnl-spec.md`（第 3 節資料表與函式、第 2 節第 16 項權限）。**套用順序 169 → 170**；兩支都只新增、不改任何既有資料表與函式，也不授權任何角色（含管理員）。
- **169**（權限碼，先套）：`169_supervisor_pnl_permissions.sql`／`.rollback.sql`／`.verify.sql`／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261219100000_supervisor_pnl_permissions.sql`（權限碼段落逐字相同）。新增 `organization.supervisor_pnl.view`（看、匯出）與 `organization.supervisor_pnl.manage`（上傳、補改、範本、點選、鎖定、解鎖；含檢視），**正式區不授權任何角色**，套用後由使用者在權限勾選頁自行勾；管理員不會自動通過。DEV 版另建兩個測試角色 `vue_workspace_sppnl_manage`（只勾 manage）、`vue_workspace_sppnl_view`（只勾 view），正式區不建。
- **170**（資料表與函式）：`170_supervisor_pnl_tables.sql`／`.rollback.sql`／`.verify.sql`／`.precheck.readonly.sql`；DEV 對應 `supabase/workspace-dev/20261219110000_supervisor_pnl_tables.sql`（本文逐字相同；檔頭註解有各函式的參數格式）。新增 6 張表（`supervisor_pnl_years`、`_template`、`_store_months`、`_uploads`、`_locks`、`_store_aliases`；RLS 開、無 policy、只授權 `service_role`）、7 支寫入函式（`workspace_supervisor_pnl_import_hq`／`import_sup`／`save`／`template`／`lock`／`unlock`／`alias`；SECURITY DEFINER、只授權 `service_role`、樂觀鎖 `row_version`、例外 `WORKSPACE_LOCKED`／`WORKSPACE_CONFLICT`／`WORKSPACE_INVALID`、集合式寫入）與 2 支內部輔助函式（`_open_year`、`_sig`）、別名種子「千鎂→芊美」（以 `stores.short_name` 為「芊美」或「芊美店」查，查不到不插）。
- 檔案與測試：`node scripts/apply-workspace-supervisor-pnl-dev.cjs`（加 `--rollback` 還原；套用後自動跑兩支 verify）；`tests/integration/SP01.supervisor-pnl-db.spec.ts`（`tests/support/sp-fixtures.ts`，年度用保留年份 2099、門市用 ZT01～ZT03）；`tests/unit/SP01/supervisor-pnl-sql-static.test.ts`。正式區套用前跑兩支 precheck，套用後跑兩支 verify（全部應為 true、`holder_roles` 應為 0）。

## 172：總務店名改用簡稱＋期初建檔單位依品類（2026-12-22 寫好，DEV 已套用；**2026-12-23 經使用者同意已套用正式區**，verify 8 項全 true）
- 店名：`ga_wo_row`（工單列表／詳情／列印）、`ga_ws_wo_summary`（各門市摘要）、`ga_po_data`（採購單明細 `target_store_name`）改用 `COALESCE(NULLIF(s.short_name,''), s.store_name)`（`store_name` 是公司抬頭，`short_name` 才是店名）。`ga_ws_wo_list` 關鍵字搜尋加比對 `short_name`（公司抬頭照舊可搜）。
- 單位：`ga_item_categories` 新增 `default_unit text NOT NULL DEFAULT '台'`，依單位表填值（表外維持「台」；欄位已存在時不重填）；`ga_ws_property_opening_import` 新建料件改用品類的 `default_unit`。既有料件與品號不改，沒有維護畫面。
- 做法：以目前本文為底做字串替換，md5 守衛只認前一版（`75a267a6…`、`bd012a25…`、`4c23dd43…`、`c46acc11…`、`f5b8bb8e…`）或 172 版，不符整支中止；舊定義備份到 `ga_m7m8_function_backups`（鍵 `ga_172:`），可重複執行。`ga_ws_wo_summary` 的前一版 md5 取自 DEV 與 `37-b5-work-order-rules.sql`，`ga_ws_wo_list` 的前一版 md5 取自 DEV 與 `124_ga_p1f_work_order_cost.sql`；這兩支的正式區值以 precheck 結果為準。
- 檔案：`172_ga_store_name_and_units.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`；DEV 遷移 `supabase/workspace-dev/20261222100000_ga_store_name_and_units(.rollback).sql`（程式碼相同）；`node scripts/apply-workspace-ga-store-name-units-dev.cjs`（加 `--rollback` 還原）。
- 套用後注意：`120`、`124`、`125` 的 verify 中比對這幾支函式本文 md5 的項目會變 false，改看 172 verify；之後不要重跑 120／124／125（md5 守衛會中止）。
- 驗證：`node scripts/check-ga-store-name-units-dev.cjs`（`tests/integration/GA172.store-name-units.sql`，25 項，整筆回滾）。

## 173：離職前員購權限碼（2026-12-23 寫好，DEV 已套用；**2026-12-23 經使用者同意已套用正式區**，verify：啟用、holder_roles=0）
- 新增 `employee_purchase.leavers`（員工購物「離職前員購」分頁：查看、明細、匯出），**不授權任何角色，管理員不自動通過**，套用後由使用者在權限設定勾選；使用者另需有 `employee_purchase.view` 或 `.import` 才進得了員工購物頁。只新增權限碼，不改資料表與函式。
- 檔案：`173_purchase_leavers_permission.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`；DEV 遷移 `supabase/workspace-dev/20261223100000_purchase_leavers_permission(.rollback).sql`；`node scripts/apply-workspace-purchase-leavers-dev.cjs`（加 `--rollback` 還原）。
- 程式先部署也安全：權限碼不存在時沒有人看得到分頁。
- 測試：`tests/unit/PL01/purchase-leavers.test.ts`、`tests/e2e/PL01.purchase-leavers.e2e.spec.ts`（年份 2099、員編 FKF5 9901～9903）。

## 174：員購親屬卡歸戶、關係戶分類、安全匯入（2026-12-23 寫好，DEV 已套用；2026-12-23 使用者同意後已套用正式區，verify 4 欄全 true）
- 只新增兩支函式，不改資料、資料表與舊函式：`employee_purchase_month_groups(text)`（查詢當下依卡號分成本人／親屬／親屬（找不到員工）／關係戶；登入者可呼叫，函式內檢查員購查看或匯入權限）、`employee_purchase_replace_month(jsonb, jsonb)`（同一交易換掉整月並核對筆數與金額，不符就整筆取消；只有 service_role 能呼叫）。
- **要先套用補丁再部署程式**（新版頁面與匯入都會呼叫這兩支函式）。還原時相反：先退程式再跑 rollback。
- 卡號規則：親屬卡＝員編數字前插入 `FP`（`FKFP1178`→`FK1178`），關係戶＝`FKRS`＋數字；與 `lib/purchase-card.ts` 相同，要一起改（`tests/unit/PL02` 會檢查）。
- 檔案：`174_purchase_family_cards_and_safe_import.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`（4 欄全 true）；DEV 遷移 `supabase/workspace-dev/20261223110000_purchase_family_cards_and_safe_import(.rollback).sql`；`node scripts/apply-workspace-purchase-family-cards-dev.cjs`（加 `--rollback` 還原）。
- 測試：`tests/unit/PL02/purchase-month.test.ts`、`tests/e2e/PL02.purchase-family-import.e2e.spec.ts`。

## 175：員購匯入放寬時間上限（2026-12-27 寫好，DEV 已套用；**2026-12-27 經使用者同意已套用正式區**，verify 3 欄全 true）
- 原因：網站連線（authenticator）單次最多 8 秒；DEV 以 5,025 筆走網站路徑實測最久 5.9 秒，正式區 2026-01 匯入失敗、原資料不變（研判為超時，未取得正式區錯誤代碼）。
- 只對 `employee_purchase_replace_month(jsonb, jsonb)` 設 `statement_timeout = '60s'`，不改資料與函式內容。**之後若重跑 174，要再跑一次 175**（重建函式會清掉設定）。
- 補丁與程式先後都可以；程式另把超時、同時匯入與錯誤代碼顯示在失敗訊息。
- 檔案：`175_purchase_import_timeout.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`（3 欄全 true）；DEV 遷移 `supabase/workspace-dev/20261227100000_purchase_import_timeout(.rollback).sql`；`node scripts/apply-workspace-purchase-import-timeout-dev.cjs`（加 `--rollback` 還原）。

## 178、179：藥師服務年限保證金（2026-12-28 寫好，DEV 已套用；**2026-12-29 經使用者同意已套用正式區**，178 verify holder_roles 全 0、179 verify 30 列全 true）
規格：`docs/vue-workspace/parity-plan/pharmacist-guarantee-spec.md`。**套用順序 178 → 179**；只新增，不改既有資料表與函式，不授權任何角色（含管理員）。
- **套用步驟（依序，每一步通過才做下一步）**：178 precheck → 178 → 178 verify → 179 precheck → 179 → 179 verify（30 列全 `ok=true`）→ 部署程式 → 最後才到權限勾選頁勾權限。
- **還原步驟**：先取消權限授權或把程式還原，再跑 179 rollback、最後 178 rollback。
- **178**（權限碼）：`pharmacist.guarantee.view`／`edit`／`confirm`／`admin`（後三者各含檢視、彼此不互含）。DEV 版另建測試角色 `vue_workspace_pg_view|edit|confirm|admin`。
- **179**（資料表與函式）：8 張 `pharmacist_guarantee_` 表（RLS 開、無 policy、只授權 `service_role`）、13 支寫入函式與 6 支內部函式（只授權 `service_role`）、金額表種子（2025-05-01）、私有儲存桶 `pharmacist-guarantee-files`。函式參數與回傳格式寫在檔頭。
- 檔案：`178_pharmacist_guarantee_permissions`、`179_pharmacist_guarantee_core` 各有 `.sql`／`.precheck.readonly.sql`／`.verify.sql`／`.rollback.sql`（rollback 會刪表內所有資料；儲存桶內有檔案時保留）；DEV 遷移 `supabase/workspace-dev/20261228130000_pharmacist_guarantee_permissions(.rollback).sql`、`20261228140000_pharmacist_guarantee_core(.rollback).sql`。179 verify 應 30 列全 `ok=true`。
- 套用／還原 DEV：`node scripts/apply-workspace-pharmacist-guarantee-dev.cjs`（加 `--rollback`）。測試：`tests/unit/PG01`、`tests/integration/PG01.pharmacist-guarantee-db.spec.ts`（`tests/support/pg-fixtures.ts`，會整組清空本模組表）。

## 180：補登過去的人員異動不得改壞員工主檔（2026-12-28 寫好，DEV 未套用；**2026-12-28 使用者已在正式區執行**，verify 8 項全 true）
- 問題：`auto_handle_employee_movement()` 不看日期就改主檔，例如離職後補登較早的調店，新店會多一筆在職主檔列。
- **觸發器**（以 168 版為底）：入職、調店、留停、復職、離職若已有日期更晚的同類異動，只寫歷史，主檔狀態、門市、最後異動不變（完全沒有主檔列的入職仍建列）；最新狀態是離職時停用該員所有在職列。過試用期不再寫回較舊的最後異動日。
- **`workspace_movement_update()`**（以 143 版為底）：編輯最新一筆離職（只改備註也算）時，停用該員所有在職列。
- **舊版「人員異動管理」**（`app/api/employee-movements/batch/route.ts`）存檔後會自己再寫主檔，已改用同一規則（`lib/employee-movement-backfill.ts`）；補登入職已有較晚異動時只寫生日，不改到職日、姓名與藥師身分。
- 不修正已經錯掉的主檔（預檢會列人數）。之後若重跑 143、167、168，要再跑一次 180。
- 檔案：`180_movement_backfill_master_guard` 有 `.sql`／`.precheck.readonly.sql`／`.verify.sql`（8 列全 true）／`.rollback.sql`；DEV 遷移 `supabase/workspace-dev/20261228120000_movement_backfill_master_guard(.rollback).sql`。測試：`tests/unit/MV180`。

## 181：LINE 登入資料庫（2026-12-28 寫好；DEV 已有同一版本；**2026-12-28 經使用者同意已套用正式區**，verify 125 項全 true；LINE_LOGIN_ENABLED 由使用者自行開啟）
- 只新增四張表（`line_login_accounts`、`_invites`、`_states`、`_events`；RLS 開、無 policy、只有 `service_role`）與 18 支 `line_login_*` 函式；不改任何既有資料、資料表、函式與權限，不新增權限碼。
- 套用後網站行為不變；要設定好環境變數且 `LINE_LOGIN_ENABLED="true"` 才會用到（規格見 `docs/vue-workspace/parity-plan/line-login-design.md`）。順序：precheck → 補丁 → verify → 部署程式與開關。
- 前置守衛：函式讀寫的既有欄位（`auth.users` 的 `id`、`banned_until`；`profiles` 的 `id`、`role`、`employee_code`、`full_name`；`roles` 的 `id`、`code`；`user_roles` 的 `user_id`、`role_id`、`is_active`、`expires_at`）缺少或型別不符，或已有同名但不是本補丁的資料表、索引、函式，整批中止。
- precheck（唯讀，只回代碼與人數）要人工看：「角色代碼」各列的啟用人數與是否被函式視為管理員等級；`ok=false` 代表代碼或名稱像管理員但不在函式清單內。清單寫死在函式與 `lib/workspace/user-management-rules.ts` 的 `ADMIN_LEVEL_ROLE_CODES`，要改兩邊一起改，並另出新版補丁。另看有登入帳號、無員編、無有效角色、員編重複的人數。
- 出問題先關 `LINE_LOGIN_ENABLED`（資料保留），**不要直接跑 rollback**：rollback 會刪掉所有綁定、邀請與操作紀錄，沒有 Email 只用 LINE 的帳號會無法登入。
- 檔案：`181_line_login.sql`／`.precheck.readonly.sql`／`.verify.sql`（全部 true）／`.rollback.sql`；DEV 遷移 `supabase/workspace-dev/20261229100000_line_login(.rollback).sql`。測試：`tests/unit/LL01/prod-patch.test.ts`（DEV 遷移若改動，本補丁要一起改，守衛與 verify 內的函式 md5 也要更新）。
- DEV 驗證（2026-12-28，全部在會還原的交易裡）：主檔跑兩次與「先 rollback 再全新安裝」後 verify 125 項全過；rollback 跑兩次後物件歸零；缺欄位、外來函式、函式本文不同、資料表結構不同四種情況守衛都有擋下；測前測後四張表筆數與內容雜湊相同。

## 182：FKPT 主檔存成正職改兼職（**2026-12-29 經使用者同意已套用正式區**，verify 4 項全 true）
- 補丁 167 之前，入職異動觸發器一律建成「新人／正職」；本補丁把 23 筆 FKPT 主檔（在職 5、離職 18）的 `employment_type` 改為 `part_time`，並把 FKPT102 的職位由「新人」改為「兼職助理」。不動每月名單與異動紀錄。
- 備份 `public._m9_backup_182_employee`；檔案：`182_fkpt_master_part_time` 有 `.sql`／`.verify.sql`／`.rollback.sql`。一次性資料修正，不可重複執行，DEV 不需套用。

## 183：主管工作安排資料庫（2026-12-29 寫好；DEV 已有同一版本；**2026-12-29 經使用者同意已套用正式區**，verify 162 項全 true）
- 只新增五張表（`work_planner_circles`、`_members`、`_projects`、`_tasks`、`_events`；RLS 開、無 policy、只有 `service_role`）、20 支 `work_planner_*` 函式、三個權限碼 `work_planner.board.view`／`.edit`／`.manage`，以及內建工作圈「高階主管」（只在完全沒有工作圈時新增）；不改任何既有物件。
- 與 DEV 的差別：不建 DEV 測試角色、不授權給任何角色、不加任何成員。套用後沒有人看得到入口；要使用者自己在角色權限畫面勾權限，再到管理畫面加成員（規格見 `docs/vue-workspace/parity-plan/work-planner-spec.md`）。
- 順序：precheck → 補丁 → verify → 部署程式 → 勾權限、加成員。**不先套補丁就部署程式**：權限碼不存在、沒有角色勾得到，一般看不到入口，API 一律拒絕；若有人先手動建了權限碼並勾選，因為沒有資料表，畫面會出現「資料讀取或寫入失敗」。
- 前置守衛：實際讀寫的既有欄位（`profiles.id`；`roles` 的 `id`、`code`；`permissions` 的 `id`、`code`、`module`、`feature`、`action`、`description`、`is_active`；`role_permissions` 的 `role_id`、`permission_id`、`is_allowed`）缺少或型別不符、`permissions.code` 沒有唯一索引、三個權限碼已存在但用途不同、或已有同名但不是本補丁的資料表、索引、函式，整批中止。
- precheck（唯讀，只回代碼與計數）要人工看：「網站程式依賴欄位（要確認）」（`profiles` 姓名／職稱／員編、`store_employees` 在職狀態、行事曆假日兩張表，`ok=false` 代表部署後畫面會出錯）、三個權限碼現況（已存在但停用會是 `ok=false`，補丁不會自動啟用）、已拿到授權的筆數（應為 0）、`permissions`／`role_permissions` 上的觸發器名稱（確認不會自動授權）。
- verify 要在套用或重跑後立刻跑，`ok` 全部 true。重跑補丁不會修回被改掉的欄位預設值、外鍵、CHECK（日期範圍除外）或多出的 policy，只有 verify 抓得到。
- 出問題先取消勾選三個權限（資料保留），**不要直接跑 rollback**。rollback 只要已有工作（含已刪除）或成員就中止，確認要刪時照檔頭說明打開 `work_planner.confirm_rollback`；會刪掉全部工作資料、三個權限碼與勾過的授權。
- 檔案：`183_work_planner.sql`／`.precheck.readonly.sql`／`.verify.sql`／`.rollback.sql`；DEV 遷移 `supabase/workspace-dev/20261229110000_work_planner(.rollback).sql`。測試：`tests/unit/WP05-prod-patch/prod-patch.test.ts`（DEV 遷移若改動，本補丁要一起改，守衛與 verify 內的函式 md5 也要更新）。

## 186：每月人員名單初始化／重算放寬時間上限（2027-01-01 寫好；DEV 已套用；**2027-01-01 經使用者同意已套用正式區**，verify 兩列各欄全 true）
- 起因：網站呼叫資料庫單次最多 8 秒（`authenticator` 的 `statement_timeout`），全門市初始化實測約 10.1 秒被中斷，整筆取消、沒有寫入。
- 只用 `ALTER FUNCTION` 把 `workspace_roster_init_month`、`workspace_roster_recompute_month_all` 設 `statement_timeout = '110s'`（小於路由 `maxDuration` 120），不改資料、函式內容、`search_path` 與權限。**之後若重建這兩支函式（重跑 133、144、168 等），要再跑一次 186**（重建函式會清掉設定）。
- 順序：precheck → 補丁 → verify（兩列、各欄全 true）。還原用 `.rollback.sql`。
- 檔案：`186_monthly_init_timeout.sql`／`.precheck.readonly.sql`／`.rollback.sql`／`.verify.sql`；DEV 遷移 `supabase/workspace-dev/20270101100000_monthly_init_timeout(.rollback).sql`；`node scripts/apply-workspace-monthly-init-timeout-dev.cjs`（加 `--rollback` 還原）。

## 187：清除 2026-12 提早建立的月名單（2027-01-01 寫好；**2027-01-01 經使用者同意已套用正式區**，verify 8 項全 true；之後總部已執行 12 月初始化，rollback 與重跑都會中止，屬正常）
- 規格：`docs/vue-workspace/parity-plan/roster-init-gate-spec.md` 決定 6。刪 `monthly_staff_status` 2026-12 指定的 17 列，0019、0064 的月摘要退回未送審（統計數字與支援時數不動）；相依的員購配對、覆核、調整記錄、交通費暫存照檔頭說明處理，備份在 `_m9_backup_187_*`。一次性資料修正，DEV 不需套用。
- 任一前置條件不符就整批中止。建議與 188 同一時段套用：未套防護前，異動登錄仍可能再建列。
- 2026-12 已於 2027-01-01 11:56、12:02 由總部初始化（第一次 0063C 因 `out of shared memory` 失敗，第二次補上；共 60 店 371 列）。
- 順序：precheck（`ok` 全部 true）→ 主檔 → verify。還原用 `.rollback.sql`（之後已初始化或已重新送審就會中止）。套用要使用者逐次同意。
- 檔案：`187_dec_2026_early_roster_cleanup.sql`／`.precheck.readonly.sql`／`.verify.sql`／`.rollback.sql`。

## 188：初始化前不寫入每月名單（2027-01-01 寫好；DEV 已套用；**2027-01-02 經使用者同意已套用正式區**，verify 15 項全 true；precheck 只剩 0015B 2027-01 的 6 筆手動名單為 false，使用者決定保留並照樣套用）
- 新表 `monthly_store_initializations`（RLS 開、只給 `service_role`）、函式 `workspace_month_initialized`、兩張表（`monthly_staff_status`、`monthly_store_summary`）的 BEFORE INSERT 防護觸發器；改寫 `workspace_roster_init_month`、`workspace_roster_recompute`、`workspace_add_monthly_employee`、`workspace_save_monthly_summary`、分批預覽函式。2026-11（含）以前一律視為已初始化。不刪改名單資料。
- 併入暫存表修正：`workspace_roster_init_month`（`wi_cand`）與 `workspace_roster_recompute`（`wr_seg`、`wr_mark`、`wr_tin`、`wr_off`）改成 `CREATE TEMP TABLE IF NOT EXISTS` 後 `TRUNCATE` 重用，結果不變。原本每店、每人 DROP＋CREATE，鎖累積到交易結束（2027-01-01 正式區 12 月初始化第 59 家起 `out of shared memory`）；全門市依異動重算與分批預覽同樣受惠。
- DEV 量測（交易全部回滾，61 間模擬門市、468 列上月名單）：舊版初始化後持有 7868 個鎖，接著逐人重算到第 145 次 `out of shared memory`；新版初始化後 147 個、重算 600 次後 154 個。12 間門市的新舊版比對，名單、調整紀錄、需重新確認、月摘要與預覽結果相同（隨機編號與時間除外）。
- 依 `monthly_init_runs` 已成功的初始化紀錄回填標記（含單店初始化；預覽與失敗的門市不算）。
- 保留補丁 186 的 `statement_timeout = '110s'`（verify 有檢查）。**之後若重建上述函式（重跑 133、144、165、168 等），防護會消失、逾時設定會被清掉**；且 `workspace_roster_init_month` 的本文 md5 已改變，引用舊 md5 的前置檢查（如 165）會中止。
- precheck 的「沒有成功初始化紀錄卻已有名單」若為 false，先查清楚那些門市月份再決定，不要直接套用。
- 順序：precheck → 主檔 → verify → **才能部署程式**（程式會讀新表，沒有表時讀取失敗，相關寫入一律擋下）。套用要使用者逐次同意。
- 還原：`.rollback.sql` 會刪掉標記表與觸發器、函式還原；重新套用時再從 `monthly_init_runs` 回填。還原前要先退回程式。
- 檔案：`188_roster_init_gate.sql`／`.precheck.readonly.sql`／`.verify.sql`／`.rollback.sql`；DEV 遷移 `supabase/workspace-dev/20270101110000_roster_init_gate(.rollback).sql`；`node scripts/apply-workspace-roster-init-gate-dev.cjs`（加 `--rollback` 還原）。

## 189：門市統計匯入紀錄（2027-01-01 寫好；DEV 已套用；**2027-01-02 經使用者同意已套用正式區**，verify 5 項全 true）
- 規格：`docs/vue-workspace/parity-plan/store-stats-import-guard-spec.md`。只新增 `store_stats_import_logs` 表與一個索引（RLS 開、無 policy、`anon`／`authenticated` 無權限、只給 `service_role`），不改任何既有物件與資料。
- 順序：precheck（`ok` 全部 true）→ 主檔 → verify（全部 true）→ **才能部署程式**。**必須先套用再部署**：程式寫入統計前要先建一筆紀錄，建不起來就整批不匯入。套用要使用者逐次同意。
- 還原：`.rollback.sql` 會刪掉紀錄表（紀錄一併刪除），不影響門市統計資料；要先退回程式。
- 檔案：`189_store_stats_import_logs.sql`／`.precheck.readonly.sql`／`.verify.sql`／`.rollback.sql`；DEV 遷移 `supabase/workspace-dev/20270101120000_store_stats_import_logs(.rollback).sql`；`node scripts/apply-workspace-store-stats-import-logs-dev.cjs`（加 `--rollback` 還原）。

## 190：刪除 0062B 2027-01 提早手動新增的 1 列（FK1164；**2027-01-02 經使用者同意已套用正式區**，在 188 之前執行）

- 備份表 `_m9_backup_190_mss`（1 列）。沒有其他資料參照這一列。
- 0015B 2027-01 同樣有 6 列手動名單，使用者決定保留：初始化前不會依異動重算，2 月 1 號初始化時只補缺少的人。

