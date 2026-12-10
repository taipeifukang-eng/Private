# 員工管理拆分「門市人員／總部人員」規格（2026-12-10 定案）

問卷：https://claude.ai/artifact/JddPfDm4QghPea74W1bKfC（2026-12-10 16:27 送出）

## 0. 正式區實況（2026-12-10 唯讀查詢）

- 總部人員實際掛在 `stores.store_code='0000'`「富康活力醫藥股份有限公司」：在職 81 筆。0000 的異動照常進行（最新 2026-12-06），門市↔總部調動就是一般調店（`store_transfer_requests`，0000 有 3 筆 `store_managers`）。
- 0000 的 `monthly_staff_status` 只到 2026-03（3 個月、最新 10 人），之後沒有再產生。
- `store_id IS NULL` 的列只有 12 筆（7 個員編）。只有 FK1289（異動備註「任職組織:FA01002 門市會計組」）是真正的總部入職，其餘 6 人有月結、是門市人員的殘留列。
- 4 位督導（FK0195、FK0199、FK0359、FK0385）在 0000 有一筆很舊的「新人」在職列，另有一筆在職的「督導」列（store_id 為 NULL 或 0014）。屬於資料異常，回填時列給使用者確認。
- 正式區組織樹沒有 `type='headquarters'` 節點，部門與組直接掛在公司 FK001 底下，共 39 個單位。`organization_memberships` 只有 2 筆有效。`profiles.department` 是自由文字，0000 在職者只有 7 人的部門名稱能對到組織單位名稱。

## 1. 決定

| # | 題目 | 決定 |
|---|---|---|
| 1 | 分類依據 | 方案 A：`store_employees` 新增 `staff_type`（`store`／`hq`）欄位 |
| 2 | 回填 | 先列名單給使用者確認，確認後才寫入正式區 |
| 3 | 所屬單位 | 要記，從組織架構選（新增 `store_employees.org_unit_id`，可空白） |
| 4 | 登入帳號 | 不強制（維持補丁 97） |
| 5 | 誰能看總部名冊 | 維持現狀：看權限代碼與現有 `canReadStorePersonnel`，不新增權限。看得到員工管理的人兩類都看得到 |
| 6 | 權限拆分 | 不拆，`employee.manage` 管全部 |
| 7 | 督導等職位歸類 | 看 `staff_type`，不看職位。類別在編輯頁可以改，由編輯者決定 |
| 8 | 總部人員出現在哪些功能 | 都不用：月結手動加人、督導紀錄人員清單、首頁生日都排除 `hq` |
| 9 | 批次匯入 | 另做總部範本 |
| 10 | 介面 | 同一頁加頁籤：全部／門市人員／總部人員 |
| 11 | 門市↔總部調動 | 沿用現有調店流程（調入／調出 0000），由資料庫自動同步類別 |

## 2. 資料層

- `store_employees.staff_type text NOT NULL DEFAULT 'store' CHECK (staff_type IN ('store','hq'))`
- `store_employees.org_unit_id uuid NULL REFERENCES organization_units(id) ON DELETE SET NULL`
- **總部門市**：`stores.store_code='0000'`。DEV 若沒有 0000，要用 DEV 專用遷移補一間測試用 0000（不可動正式區）。
- **觸發器 A**：`store_employees` BEFORE INSERT，或 UPDATE OF `store_id` 且 `store_id` 真的有變時：
  - 新 `store_id` 是 0000 → `staff_type='hq'`
  - 新 `store_id` 是其他門市 → `staff_type='store'`，`org_unit_id=NULL`
  - 新 `store_id` 為 NULL → 保留寫入值（預設 `store`）
  - 只改其他欄位時不動，所以編輯頁手動改的類別會保留。
- **觸發器 B**：`employee_movement_history` AFTER INSERT，`movement_type='onboarding'` 且備註含「任職組織:<代碼> <名稱>」時，把同員編、`store_id IS NULL` 的 `store_employees` 列設成 `staff_type='hq'`，`org_unit_id` 設為該代碼的單位。這樣不必替換 `workspace_movement_save`（補丁 97 的 md5 守衛維持不動）。
- **回填規則**（DEV 遷移直接跑；正式區補丁 126 也包含同一套規則，但要等使用者確認名單後才套用）：
  1. 掛在 0000 的列 → `hq`
  2. `store_id IS NULL`，且該員編有「任職組織:」入職備註 → `hq`，並帶入 `org_unit_id`
  3. 其餘一律 → `store`
  4. `hq` 列的 `org_unit_id` 依序找：有效的 primary `organization_memberships` → 備註裡的單位代碼 → `profiles.department` 完全等於某個有效單位名稱 → 留空
- **`workspace_employee_create`**：新增類別與單位參數。
  - 門市：寫法與現在相同（`store_id=NULL`、`staff_type='store'`）
  - 總部：`store_id` 為 0000（找不到就 NULL）、`staff_type='hq'`、帶入 `org_unit_id`（可空白，要驗證是有效且非公司層的單位）
- **`workspace_employee_edit`**：可以改 `staff_type` 與 `org_unit_id`。
  - 改成門市時清空 `org_unit_id`
  - 不動 `store_id`，換門市仍要走人員異動
- **匯入**：`workspace_employee_import_check/save` 支援總部範本，同一交易內寫入 `org_unit_id`。
  - 總部範本的列放在 0000
  - 單位代碼可空白；有填就必須是有效單位，否則該列報錯
- 每月人員狀態、獎金、roster recompute 不改。

## 3. API 與共用邏輯

- `GET /api/workspace/employees`：主檔多選 `store_id, staff_type, org_unit_id`，關聯讀門市名稱與單位代碼、名稱。
  - 每位員工多回：`staff_type: 'store'|'hq'`、`store_name: string|null`、`org_unit_id`、`org_unit_label`（例如「HR01004 總務組」）
  - 同員編有多列時，類別取 directory 現在用來決定那位員工的那一列。若邏輯不明確：在職列優先，再取 `last_movement_date` 最新的一列。
  - 回應另加 `orgUnits: [{id, code, name, label}]`：有效、非 company 的單位，依代碼排序。
- `POST /api/workspace/employees`：`data.staff_type`（預設 `store`）、`data.org_unit_id`（只在 `hq` 時有效）。
- `/api/workspace/employees/edit`：可讀寫 `staff_type`、`org_unit_id`。
- 下游排除 `staff_type='hq'`：
  - `app/api/workspace/monthly/tools/route.ts` 的手動加人搜尋
  - `lib/workspace/supervisor-voice.ts` 的人員清單
  - `lib/supervisor-management-log/voice.ts` 的人員清單
  - `lib/workspace/home.ts` 的首頁生日
- **不排除**：
  - 調店選單 `transfers/create`：總部人員要能調回門市
  - 總務交接、保管、財產人員搜尋
- 權限與 `canReadStorePersonnel` 不改。

## 4. 畫面（vue-workspace）

- **`Employees.vue`**
  - 篩選列上方加頁籤：全部／門市人員／總部人員，各頁籤顯示人數。
  - 統計（總數、在職、離職）跟著頁籤算。
  - 表格多一欄「單位」：門市人員顯示門市名稱，沒有門市顯示「未分店」；總部人員顯示所屬單位，沒有就顯示「未設定」。
  - 「全部」頁籤另加一欄「類別」小標籤。
  - 匯出多「類別」「門市／單位」兩欄，檔名帶頁籤名稱。
- **新增員工**：加「人員類別」單選（門市／總部，預設門市）。選總部時出現「所屬單位」下拉，可留空。
- **編輯員工**：加「人員類別」與「所屬單位」，並附提示：「類別只影響員工管理分類與月結搜尋；要換門市請用人員異動」。
- **批次匯入**：可選「門市人員範本」或「總部人員範本」。
  - 總部範本欄位：員編、姓名、職位、到職日期、單位代碼（選填）
  - 預覽表顯示單位
  - 門市範本完全不變

## 4.5 使用者補充決定（2026-12-10）

- 4 位督導（FK0195 王建貴、FK0199 藍喬怡、FK0359 王郁捷、FK0385 郭穎榛）都是督導，算門市人員。他們在 0000、職位「新人」的舊在職列不應存在：補丁 126 把這 4 列改成停用（`is_active=false`），不刪除。只動「員編在這 4 個之中、store 為 0000、職位為新人」的列。他們「督導」那一列保留。
- 0000 的 77 位在職者加上 FK1289，共 78 人，所屬單位由使用者在確認頁逐人指定：https://claude.ai/artifact/6g7ctbzx3dSBnc7k6cu79R（資料庫 `assign/v1`）。補丁 126 的單位回填以這份指定為準；留空的人 `org_unit_id` 維持 NULL。2026-12-10 已取得：76 人有單位、2 人留空（FK0001；FK1275 林孟樺屬新部門「稽核室」，組織樹尚未建立，之後由使用者在系統補）；FK1289 由使用者改指定為 FA01003。已寫入補丁 126 第 4.6 段。

## 5. 正式區

- 補丁 `docs/vue-workspace/parity-plan/m9-sql/126_employee_staff_type.sql`（含 `.rollback.sql`、`.verify.sql`），並在 README 標記「只寫未套用」。
- 套用前的回填名單用唯讀查詢產出，給使用者確認。

## 6. 測試

- 單元：directory 回傳類別、類別取列邏輯、匯入總部範本解析、單位驗證。
- DEV 資料庫：
  - 觸發器 A：進 0000、離開 0000、只改其他欄位
  - 觸發器 B：組織入職
  - 新增總部員工、編輯類別、總部匯入
  - rollback 後可以重套
- 多角色劇本（e2e）：
  1. 人資新增總部員工 → 總部頁籤看得到、單位正確
  2. 編輯改類別
  3. 匯入總部範本
  4. 店長在月結手動加人時搜尋不到總部人員
  5. 調店：總部 → 門市後類別自動變成門市
- 舊的 W05 員工管理測試照樣通過。
