# 補丁 161：開幕活動多天排程（2026-12-16）

規格：使用者問卷 a4783858（S1～S11）。**2026-12-17 已套用到正式區（agent 執行，使用者同意）：precheck 4 項全 true，套用成功，verify 13 項全 true；套用前正式區 6 個活動（促銷 4、盤點 2）、176 筆排程、214 位支援人員已回填。** DEV 已套用並驗證（`supabase/workspace-dev/20261216100000_campaign_opening_multiday.sql`，`node scripts/apply-workspace-campaign-opening-dev.cjs`，加 `--rollback` 還原）。

## 這個補丁做什麼

1. **活動類型**：`campaigns.campaign_type` 的 CHECK 改成 `promotion`、`inventory`、`opening`（以 `pg_constraint` 定義查找舊 CHECK，不寫死名稱）。
2. **排程日期清單**：`campaign_schedules` 加 `activity_dates date[]`（NOT NULL、1～7 天、`activity_date = activity_dates[1]`），既有資料全部回填成 `ARRAY[activity_date]`。`UNIQUE(campaign_id, store_id)` 不變，仍是一間門市一筆；門市規劃、人力、本店人員、支援需求都維持一間門市一份、多天共用。
3. **支援日**：`campaign_support_staff` 加 `support_dates date[]`，回填為前往門市的排程日期。
4. **觸發器**（都是 SECURITY INVOKER）
   - `trg_campaign_schedules_dates_sync`：排序去重、`activity_date` 設為最早日；非開幕活動超過 1 天就拒絕（`CAMPAIGN_MULTIDAY_NOT_ALLOWED`，S4 的資料庫層）；**舊版只改 `activity_date` 時整組日期平移、保持間隔**（單日就等於改成新日期）。
   - `trg_campaign_schedules_trim_support`：排程日期變動後修剪該門市支援人員的支援日（整組平移時支援日跟著平移同樣天數；原本是「全部日期」的跟著新日期；否則取交集，交集為空就移除該指派）。
   - `trg_campaign_schedules_resync_support_insert`：舊版「先刪全部再插入」流程重新插入排程後，不在新日期內的支援日改成新排程的全部日期（人不會消失）。
   - `trg_campaign_support_staff_dates_sync`：沒給支援日就預設為前往門市全部日期；給了就必須是排程日期的子集、至少 1 天（`SUPPORT_DATES_NOT_SUBSET`／`SUPPORT_DATES_INVALID`）。
   - `trg_campaigns_type_guard`：開幕改成其他類型前，不能還有多天排程。
5. **函式**
   - `workspace_campaign_replace`（以補丁 40 版為底重寫）：schedules 分支吃 `activity_dates`（也相容舊格式 `activity_date`）；開幕不要求日期落在活動期間內（S6 只提醒）、其他類型維持原檢查並限一天；supportStaff 分支驗證 `support_dates` 並做**開幕活動的逐日同人衝突檢查**。錯誤碼 `WORKSPACE_DATES_INVALID`、`WORKSPACE_MULTIDAY_NOT_ALLOWED`、`WORKSPACE_SUPPORT_DATES_INVALID`、`WORKSPACE_SUPPORT_CONFLICT`（DETAIL 帶員工、日期、已支援的門市）。
   - 新增 `workspace_campaign_support_conflicts(campaign, request, rows)`（只給 service_role）：衝突查詢，非開幕活動一律回 0 列（單日活動的支援行為不變）。
6. 索引：`campaign_schedules` GIN(activity_dates)、`campaign_support_staff(campaign_id, employee_code)`。

衝突規則（最小範圍）：同一活動內，同一員編（忽略大小寫與空白）、不同前往門市、支援日有交集即拒絕。**不**比對本店人員與跨活動同日（規格只講「同一人同一天不能在兩間門市」，其他範圍需另問使用者）。

## 前置與套用順序

1. 前置：補丁 40（活動營運 3 個函式）已套用。
2. 跑 `161_campaign_opening_multiday.precheck.readonly.sql`（唯讀），第 1 段 ok 全為 true。
3. 套用 `161_campaign_opening_multiday.sql`（一個交易：`BEGIN; SET LOCAL lock_timeout = '10s'; … COMMIT;`），可重複執行。
4. 跑 `161_campaign_opening_multiday.verify.sql`（唯讀），每列 `{item, ok}` 全為 true。
5. **先套用補丁，再部署程式**：新版 API 會寫 `activity_dates`／`support_dates`，欄位還沒建會失敗。舊版程式在補丁套用後仍可運作（觸發器補欄位）。

## 守衛與備份

- `workspace_campaign_replace` 本文 md5（去掉 CR）必須是補丁 40 版（`02b9613de5b3f62e08d715654cc4b00a`）或本版（`9f820db91e387fa71f363a28f4e6c143`），否則整批中止、不改任何東西。
- 函式原文備份在 `public._m9_backup_161_fn`（只在目前是 40 版時備份、已有就不覆蓋）。欄位、觸發器、索引是新增，不需資料備份。

## 還原

`161_campaign_opening_multiday.rollback.sql`：已有開幕活動就拒絕（先刪除或改類型）；函式依備份換回補丁 40 版並檢查 md5；刪除觸發器、函式、索引與兩個新欄位（多天日期與支援日會一併消失，`activity_date` 仍保留最早日）；CHECK 換回兩種類型。

## 風險

- `to_jsonb(row)` 算版本，新欄位會改變版本雜湊：套用瞬間已開啟的排程編輯頁會被視為過期（一次性，重新整理即可）。
- 排程重新儲存會修剪支援日；支援人員的日期被改走時，沒有交集的指派會被移除（畫面要提醒店長）。
- 套用鎖定：`lock_timeout = 10s`，拿不到鎖就中止。
- 舊版 Next.js 頁面只保證不壞：可顯示日期清單；舊版只改 `activity_date` 時，多天開幕整組平移。
- `docs/vue-workspace/parity-plan/m5-sql/w19_q4_out_of_range_schedules.sql`、`w19_q5_schedules_on_blocked_days.sql` 與 m9-sql `00c` 唯讀清單仍只看 `activity_date`（最早日），多天排程的後幾天不在其檢查內。
