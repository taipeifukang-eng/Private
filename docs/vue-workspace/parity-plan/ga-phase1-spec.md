# 總務第一期最終規格

狀態：**定稿（2026-12-07）**。依據：使用者 2026-12-07 回覆的問卷（db 文件 `survey/ga_phase1`，48 題全部照建議、無補充）、定案 15 項（記憶 `ga-spec-v1-conflict-decisions`）、比對報告第六節、5 組唯讀研究。

本文件是第一期開發的唯一依據：衝突時以本文件為準，其次是定案 15 項，再其次才是人資主管《規劃書 V1.0》原文。

相關文件：`ga-consolidation-batch2-plan.md`（整併第二批，檔案擁有權與補丁慣例的參考做法）、`ga-utility-payment-design.md`（水電請款，第 5 行「工單維修費不做」已被定案 #8 翻案）、`m9-sql/README.md`。

---

## 0. 總覽與開工條件

### 0.1 第一期 10 項與分批（問卷 g1：分兩批）

| 項目 | 內容 | 批次 | 組 | 工作量 |
|---|---|---|---|---|
| 1 | 成本欄位遮罩＋店長欄位白名單 | 第一批 | A | 中 |
| 2 | DPOS 貨號欄位 | 第一批 | B | 小 |
| 8 | 歷史價含稅別、3 筆、採購列表請款燈號 | 第一批 | B | 小 |
| 9 | 請款六狀態（定案 #6） | 第一批 | C | 小（牽動大） |
| 7 | 請款明細「使用單位」「費用類別」結構化 | 第一批 | C | 中 |
| 10 | 閉店門市帳單不擋、門市統編歷史、歇業提醒（定案 #7） | 第一批 | D | 中 |
| 3 | 統一到期提醒看板 | 第二批 | E | 中 |
| 4 | 年限到期日＋到期清冊 | 第二批 | E | 中 |
| 5 | 工單維修金額＋轉請款（定案 #8） | 第二批 | F | 大 |
| 6 | 採購直送門市確認收貨＋代確認（定案 #4） | 第二批 | G | 大 |

第一批先把請款底層（狀態、使用單位、費用類別）改好，第二批的工單轉請款直接接上。第一批結束時使用者可先驗收一部分，再開第二批。

### 0.2 開工前條件（問卷 g2：先收尾第二批再開第一期）

1. 整併第二批（DEV 遷移 `20261207100000`～`20261207160000`、正式區補丁 112～118）目前仍有大量未 commit 的變更。**第一批開工前由主迴圈先把第二批收尾**：3 件小事（期初建檔倉庫卡要不要出貼標待辦、庫存位置卡預設狀態、側欄差異白名單）照建議處理、跑完測試後 commit。
2. 第二批 118（刪舊表）DEV 尚未執行；第一批各組的遷移都不得依賴 118 之後才存在的狀態，也不得引用 118 要刪的表、欄位、函式（`ga_equipment_categories`、`ga_part_categories`、`ga_equipment_templates`、`ga_equipment.category_id` 等）。
3. 基準固定後，各組在自己的遷移開頭用 `pg_get_functiondef` 取 **DEV 現行定義**當基礎（不是舊遷移檔），整函式替換加 md5 守衛，守衛同時接受「前一版」讓補丁可重跑。

### 0.3 通用規則（沿用既有慣例）

- **DB**：先在 DEV 做；DEV 遷移放 `supabase/workspace-dev/`，用 `scripts/apply-workspace-ga-p1<組>-<名稱>-dev.cjs` 套用（支援 `--rollback`），每支遷移附 `.rollback.sql`；改函式前先備份現行定義到 `ga_m7m8_function_backups`（鍵 `ga_p1<組>:<簽章>`）。
- **正式區補丁**：放 `docs/vue-workspace/parity-plan/m9-sql/`，每號三件組 `.sql`、`.rollback.sql`、`.verify.sql`，並更新 `README.md` 與 `99-106_precheck.readonly.sql` 的版本清單。**只寫、絕對不套用、不連正式區**（不得讀取或使用任何正式區連線檔）；套用要使用者逐次同意，套用前先跑唯讀核對。
- **正式區語意**：`has_permission` 在正式區與 DEV 不同（不檢查 `roles.is_active`），凡改到權限判斷的函式或政策，都要以正式區語意另做等價測試（記憶 `prod-has-permission-differs-from-dev`）。
- **使用者可見文字**一律繁體中文、台灣用語（畫面、錯誤訊息、文件）。
- **舊版不能弄壞**：舊 Next 頁面 `app/general-affairs` 與 `app/api/general-affairs` 是 M9「回舊版」退路。新增資料庫欄位一律加法；舊 API 若寫入請款狀態，要一併改用新狀態碼或明確擋下（見 C 組）。
- **不 push、不 commit**（除非主迴圈另行指示）。
- **開發、審查、測試交給 Sonnet 子代理**（問卷 g3）；主迴圈 Opus 規劃與整合；每批結束跑多角色劇本走到結案。不要把子代理升級成 Opus，除非使用者明講。
- **背景任務／Workflow／Agent 的清單名稱用繁中白話**（記憶 `task-labels-in-chinese`）。
- **DEV 專用測試角色代碼不可與角色矩陣撞名**：新增前先查 `tests/fixtures/role-matrix.json` 與 `roles` 表，一律加前綴 `gap1_`（記憶 `dev-role-code-collision`）。
- **手冊與教學**：依功能更新，每個流程只放一個範例（記憶 `tutorial-one-example-per-flow`）；各組只在手冊的自己段落附加文字，截圖由主迴圈在第一批全部合併後統一重拍。

---

## 1. 跨組約定（避免平行開發衝突）

### 1.1 編號

| 組 | 項目 | DEV 遷移（時間戳；各組可再往後加分秒） | 正式區補丁 |
|---|---|---|---|
| A | 成本遮罩 | `20261208100000_ga_p1a_cost_mask.sql` | **119** `ga_p1a_cost_mask` |
| B | DPOS＋歷史價＋燈號 | `20261208110000_ga_p1b_dpos_price_light.sql` | **120** `ga_p1b_dpos_price_light` |
| C | 請款六狀態＋使用單位＋費用類別 | `20261208120000_ga_p1c_payment_six_status.sql` | **121** `ga_p1c_payment_six_status` |
| D | 閉店帳單＋統編歷史＋歇業提醒 | `20261208130000_ga_p1d_store_tax_history.sql` | **122** `ga_p1d_store_tax_history` |
| 第二批（預留，另行定稿） | E 到期看板與年限／F 工單金額轉請款／G 直送確認 | `20261209100000` 起 | 123 起（E=123、F=124、G=125，開工時再核對） |

- 套用順序：119 → 120 → 121 → 122（各補丁彼此無資料依賴，但請款相關的函式只有 C 會替換，見 1.5）。
- 補丁編號延續第二批的 112～118（含 117b）；若第二批尚有新增補丁，第一批順延前先核對 `m9-sql/` 目錄。
- 每組的 apply 腳本：`scripts/apply-workspace-ga-p1a-cost-mask-dev.cjs`、`…-p1b-dpos-price-light-dev.cjs`、`…-p1c-payment-six-status-dev.cjs`、`…-p1d-store-tax-history-dev.cjs`。
- 各組 verify 檔格式比照 112～118（每列一個檢查、`ok` 全 true），並寫明列數。

### 1.2 請款六狀態（C 組實作，其他組只使用，不得自行寫狀態字串）

| 代碼 | 中文 | 說明 |
|---|---|---|
| `DRAFT` | 草稿 | 可編輯 |
| `PENDING_SIGN` | 待送簽 | 舊「已送出」轉來；內容鎖定 |
| `SENT_TO_FINANCE` | 已送財會 | 紙本已送財會；內容鎖定 |
| `RETURNED` | 退回補件 | 必填原因；可編輯內容，補完送回待送簽 |
| `PAID` | 已付款 | 內容鎖定，只能備註與作廢 |
| `VOID` | 已作廢 | 終態，釋放額度 |

**流程（不可跳步）**：`DRAFT → PENDING_SIGN → SENT_TO_FINANCE → PAID`；`PENDING_SIGN` 或 `SENT_TO_FINANCE` 可退到 `RETURNED`（原因必填）；`RETURNED` 補完再送回 `PENDING_SIGN`（不能直接回 `SENT_TO_FINANCE`）。

**動作（PR_ACTIONS）**：

| 動作 | 中文 | 起始狀態 | 結果 | 備註 |
|---|---|---|---|---|
| `submit` | 送簽 | DRAFT | PENDING_SIGN | 沿用現有送出檢查（水電送出前檢查、使用單位與費用類別每列必填） |
| `send_finance` | 送財會 | PENDING_SIGN | SENT_TO_FINANCE | 新增 |
| `return` | 退回補件 | PENDING_SIGN、SENT_TO_FINANCE | RETURNED | 原因必填；原「退回草稿」改義 |
| `resubmit` | 補完送回待送簽 | RETURNED | PENDING_SIGN | 新增；重跑送出前檢查（水電帳單金額快照比對等） |
| `mark_paid` | 標記已付款 | SENT_TO_FINANCE | PAID | 起始狀態由原 SUBMITTED 改為已送財會，不能從待送簽直接標已付款 |
| `void` | 作廢 | DRAFT、PENDING_SIGN、SENT_TO_FINANCE、RETURNED、PAID | VOID | 原因必填（草稿除外）；規則沿用 |
| `note` | 加備註 | 除 VOID 外皆可 | 不變 | |
| `refresh_bank` | 重抓廠商帳號 | DRAFT、RETURNED | 不變 | 原只有草稿；退回補件也要能重抓 |

- **不加雙人覆核**：這只是追蹤紙本流程（記憶 `ga-payout-no-dual-control`）。權限沿用現行請款管理權限（`general_affairs.purchase_payment.manage`；水電單另需水電相關權限，與現行一致）；總務、會計都能推進所有狀態；每次狀態變更寫事件（誰、何時、原因），退回補件原因必填且在時間軸可見。申請人可自己標已付款的現行規則（P4）與「付款對象本人不可標已付款」（`SELF_PAYEE`）維持。
- **舊資料轉換**：`DRAFT→DRAFT`、`SUBMITTED→PENDING_SIGN`、`PAID→PAID`、`VOID→VOID`；上線後由人手動推進到已送財會。轉換前後的筆數、金額、額度占用必須相等，verify 要核對。
- **可編輯狀態**：`DRAFT`、`RETURNED`（`isEditable`）。**鎖定狀態**：`PAID`、`VOID`（`isLocked`）。`PENDING_SIGN`、`SENT_TO_FINANCE` 內容鎖定但可退回。

**佔用請款額度（`holdsQuota`）與「有效請款累計」**（已查 `payment-request-rules.ts` 現況：`holdsQuota = s !== "VOID"`，DB 的 `ga_pay_po_claimed`、`ga_ws_pay_*` 一律以 `status <> 'VOID'` 計）：

| 狀態 | 佔用 | 理由 |
|---|---|---|
| DRAFT | 佔用（依現況） | 現行草稿就占額度，避免同時開兩張超額 |
| PENDING_SIGN | 佔用 | |
| SENT_TO_FINANCE | 佔用 | |
| RETURNED | 佔用 | 還會回到流程，不能讓別張請款單搶走額度 |
| PAID | 佔用 | |
| VOID | 釋放 | |

- 所以 `holdsQuota(s) = s !== "VOID"` 語意不變，DB 端 `ga_pay_po_claimed(p_po, p_exclude, p_status)` **不修改**。
- **「有效請款累計」＝狀態不是 `VOID` 的請款明細 `claim_total` 加總**，唯一實作是 DB 函式 `ga_pay_po_claimed`。以下全部必須呼叫它（或同一條件），不得另寫：採購單累計請款上限（`OVER_CLAIM` 檢查）、採購列表「待請款」篩選、首頁待請款數字、**B 組採購列表請款燈號**。
- 發票、進貨單層級的 `status <> 'VOID'` 條件同理不動。
- 水電帳單「送出時標已繳」的時點改為**進入 `PENDING_SIGN`**（原 `DRAFT→SUBMITTED`）；`RETURNED` 與 `VOID` 依現行「退回只回復自動標記者」釋放：只回復 `paid_by_pr_id = 該請款單` 的帳單，手動標記或手動改過的不動；`resubmit` 回 `PENDING_SIGN` 時重新標記（重跑送出前檢查與金額快照比對）。帳單鎖定（`ga_pay_ub_bill_lock_check`，原 `IN ('SUBMITTED','PAID')`）改為 `PENDING_SIGN`、`SENT_TO_FINANCE`、`PAID` 鎖定；`RETURNED` 與草稿一樣不鎖（帳單已被釋放）。
- 所有 C 組以外的程式碼**不得寫狀態字串字面值**，一律用 `payment-request-rules.ts` 匯出的常數與函式（`PR_STATUSES`、`PR_STATUS_LABELS`、`holdsQuota`、`isEditable`、`isLocked`）；C 組合併後 grep 殘留的 `SUBMITTED` 並收斂。

### 1.3 費用類別與使用單位（C 組建資料結構，其他組只讀；第二批 F 組的工單請款沿用）

**費用類別**：新表 `ga_expense_categories`（`id`、`code`、`name`、`sort_order`、`is_active`、`is_system`、審計欄位）。初始清單（`is_system = true`，不可刪、可停用、可改名）：

| 排序 | 代碼 | 名稱 |
|---|---|---|
| 1 | RENT | 房租 |
| 2 | WATER | 水費 |
| 3 | ELECTRIC | 電費 |
| 4 | GAS | 瓦斯 |
| 5 | TELECOM | 電話網路 |
| 6 | EQUIPMENT | 設備採購 |
| 7 | REPAIR | 維修 |
| 8 | SUPPLIES | 耗材 |
| 9 | OTHER | 其他 |

總務可在設定頁增修停用（新增的類別 `is_system = false`，可停用；已被請款明細使用的類別只能停用、不能刪）。水電帳單依費用類型（水／電／瓦斯／電話／網路）自動帶入類別；採購預設「設備採購」（可改）；工單維修費（第二批）預設「維修」。

**使用單位**：每列請款明細各選一個（問卷 pr5：單一，要分攤就拆列）。欄位：

- `usage_unit_type text`：`STORE`（門市）、`DEPARTMENT`（總部部門）、`DORM`（宿舍，**資料結構預留**：CHECK 允許，但第一批選項清單不出現；宿舍據點類型屬定案 #14 第二期）。
- `usage_unit_id uuid`：對應 `stores.id` 或組織部門主檔 id（宿舍日後對應新據點表，因此不加外鍵，改由 RPC 驗證）。
- `usage_unit_label text`：送簽時快照的名稱（門市「代碼 簡稱」、部門名稱），讓之後門市改名、閉店、搬遷後歷史單據顯示穩定。
- `usage_note text`：自由備註一欄（≤ 40 字）。保留現行 `print_units` 列印覆寫文字不動（兩者獨立）。
- `expense_category_id uuid`：外鍵 `ga_expense_categories`。

以上欄位加在**所有請款明細表**：`ga_payment_request_lines`（採購）、`ga_payment_request_bill_lines`（水電），第二批工單請款的明細表同樣沿用。選項來源 RPC：`ga_ws_pay_usage_units()`（門市含已閉店者並標「已閉店」＋部門；不含宿舍）。

規則：
- 新單在 `submit`（草稿→待送簽）與 `resubmit` 時，每列使用單位與費用類別必填（DB 檢查＋API＋畫面三處一致）。
- 舊單（欄位為 NULL）畫面顯示空白；可編輯狀態（草稿、退回補件）直接補選；已鎖定的舊單，請款管理者可用 `set_dimensions` 動作補填（只能補 NULL 欄位、不改金額、寫事件）。
- 水電：使用單位自動帶明細的門市；門市為 NULL（據點非門市）時，必須手選。
- 採購：預設帶採購單的直送門市／申請門市（若有），否則手選。
- 列表（`PaymentRequests.vue`）加依六狀態、使用單位、費用類別的篩選；統計報表（使用單位／請款單位雙維度）屬第二期，第一期只把欄位做好。

### 1.4 成本權限碼（A 組定義，B、C、F 組使用）

新增權限碼 **`general_affairs.asset_cost.view`**，顯示名稱「看設備與財產購入／取得金額」（問卷 mask1：只拆設備與財產）。採購、請款、水電、廠商帳務仍維持各自既有的整頁權限，不疊這個碼。第一批新增的欄位若涉及設備或財產金額，用這個碼；請款相關金額用 `purchase_payment.view`；第二批工單金額另設專屬碼（F 組定義）。

### 1.5 共用函式與檔案的單一擁有者

下列 DB 函式／檔案**同一時間只有一個組可以整函式替換**：

| 函式／檔案 | 唯一擁有者 | 其他組怎麼做 |
|---|---|---|
| `ga_ws_pay_request_action`、`ga_ws_pay_request_create/update/get/list`、`ga_pay_apply_lines`、`ga_pay_check_live`、`ga_pay_ub_submit_check`、`ga_pay_ub_sync`、`ga_pay_ub_bill_lock_check`、水電請款建立函式、`ga_ws_home_summary` 的待請款段 | C | 不替換；需要請款狀態一律用 `holdsQuota` 與 `ga_pay_po_claimed` |
| `ga_pay_po_claimed`、`ga_pay_po_received` | 無人修改（唯一的「有效請款累計」定義） | B 只呼叫 |
| `ga_ws_po_list`、`ga_ws_po_price_history`、`ga_ws_property_opening_import`（DPOS 欄位）、料件列表／搜尋函式 | B | A 若要遮設備金額，不碰採購函式 |
| 設備／財產相關讀取函式與政策（`ga_equipment` 政策、設備清單、財產目錄、盤點匯出） | A | B 的期初建檔匯入只加 DPOS，不動金額相關 |
| `ga_ws_ub_save`、`ga_ws_ub_stores`、水電帳單門市檢核、`store_relocation_history`、搬遷函式（`relocate`／`history-add`）、`ga_buyer_company_stores` 寫入 | D | C 水電請款自動帶使用單位時只讀帳單的 `store_id` |

---

## 2. 第一批

### 2.1 A 組：成本欄位遮罩與店長欄位白名單（項目 1）

**決定（照問卷選項）**
- 新增「看設備與財產購入／取得金額」權限（mask1），採購、請款、水電維持現有權限。
- 店長看自己門市的設備：只看品號、DPOS 貨號、品名、規格、單位、圖片，加上卡號、狀態、放置處；**不能看購入金額**（mask2）。
- **定案（第一批驗收）：DPOS 貨號不算敏感資訊**。店長名單身分查庫存餘額時看得到 DPOS 貨號，可以接受，不另加遮罩。
- 督導、區經理與店長同一規則，不能看金額；真要給某人，在角色權限頁勾「看設備與財產購入／取得金額」（mask3）。
- 遮罩範圍只鎖設備與財產金額；採購、請款、水電維持「沒權限整頁看不到」（mask4）。第一期新增的工單維修金額另照 wo8 處理（第二批 F 組）。
- Excel／CSV 匯出與列印和畫面同一套遮罩：沒有該權限的人，匯出與列印檔也不含金額欄（mask5）。
- 沒權限時欄位直接拿掉，**伺服器根本不送出這個欄位**（mask6）。

**預設做法**（問卷預設）
- 補舊版設備 API（清單與單筆）：沒有設備權限就只給基本欄位，和新版一致。
- 資料庫端也把設備金額欄位鎖成只有有權限者可讀，不只靠 API 擋。
- 舊版 `app/general-affairs` 頁面補上「進入總務服務中心」入口開關檢查（`general_affairs.service_center.access`，記憶 `ga-center-master-switch`）。
- 上線前先列出要勾的角色給使用者確認，避免總務突然看不到金額。

**現況漏洞（讀程式推得，A 組開工第一件事是用店長帳號實測確認）**
1. 舊 API `app/api/general-affairs/equipment/route.ts` 讀取只檢查登入、回傳 `purchase_amount`，且資料庫規則讓店長可讀自己門市整列設備，店長直接呼叫會拿到購入金額。
2. 舊頁面沒有入口開關檢查，直接輸入網址就進得去。
3. 有「設備查看」者一律看得到購入與取得金額；匯出各看各的功能權限。
4. 正式區目前沒有任何角色勾入口開關，所以店長實際還進不去（風險是潛在、不是現況外洩，但上線後會出現）。

**資料模型變更**（遷移 `20261208100000_ga_p1a_cost_mask.sql`，補丁 119）
- 在權限表新增 `general_affairs.asset_cost.view`（比照既有權限碼的登錄方式）。
- 資料庫端鎖欄位：`ga_equipment` 的金額欄（`purchase_amount` 及財產取得金額欄，欄名以 DEV 實際為準）改為「只有 `has_permission('general_affairs.asset_cost.view')` 才讀得到」。實作首選：對 `authenticated` 與 `anon` 欄位層級 `REVOKE SELECT`，再提供 `SECURITY DEFINER` 取值函式（例如 `ga_ws_equipment_cost(p_ids uuid[])`，內部檢查權限、依可見範圍回傳）。**開工第一步**盤點所有 `select('*')` 或明列金額欄的設備表讀取點（API、Vue、腳本、測試夾具），若欄位層級 REVOKE 影響面過大，改為「金額搬到有 RLS 的側表（1:1，主鍵同設備 id）＋ 取值函式」，並在回報說明取捨。兩種做法都要：不得影響第二批整併已改好的設備寫入觸發器與建卡流程。
- 資料回填：DEV 遷移把新權限碼補給**目前持有 `equipment.manage` 或 `property.manage` 的角色**（總務、盤點管理者），**不補**只有 view 的角色（督導、人資主管唯讀、店長）；正式區補丁 119 同樣只寫這個補法，並在補丁說明列出「套用時會被勾到的角色清單」查詢（唯讀），套用前讓使用者確認。
- 新增 `119_ga_p1a_cost_mask.verify.sql`：權限碼存在、欄位鎖定生效（以無權限身分查不到金額欄）、補給角色數量等。

**要改的畫面／API／函式**
- 新版：`lib/workspace/general-affairs` 的設備與財產讀取（`assets.ts`、`property.ts`、`property-register-rules.ts`、`stocktake-export.ts`、`equipment-scraps.ts`、`handovers.ts` 等凡輸出金額者）；`vue-workspace/src/pages/ga/Equipment.vue`、`PropertyCatalog.vue`、`EquipmentCreate.vue`、`AssetLabels.vue`、`StocktakeDetail.vue`、`CustodyHolding.vue` 等顯示金額處改為「欄位不存在就不顯示欄位與表頭」，**不是顯示 ＊＊＊**。
- 匯出與列印：設備清冊、財產目錄、盤點差異報告 Excel（摘要／差異明細／全部明細）、盤點表、交接單、設備卡、貼標清單——沒有權限者不含金額欄；`GaPrintOutput.vue` 與各 `*PrintSheet.vue` 同步。
- 舊版：`app/api/general-affairs/equipment/route.ts`、`equipment/[id]/route.ts`、`assets/scan/[token]/route.ts`（掃 QR）、`requests`（需求單帶設備資訊處）補權限判斷並回基本欄位；`app/general-affairs/**` 補入口開關檢查（以 layout 或共用 guard 一處完成，不要逐頁複製）。
- 權限登記（`access.ts`、權限勾選頁、角色說明頁、`tests/fixtures/role-matrix.json`）：A 組把要加的項目寫在回報，由權限清單的共用檔規則處理（見 3.2）。

**權限**：`general_affairs.asset_cost.view`（新增）；入口開關 `general_affairs.service_center.access` 不變。

**審查補充**：(a) 店長即使被勾了金額權限，API 與資料庫函式 `ga_ws_equipment_cost` 都不回金額（店長一律只給白名單欄位）；(b) 建檔確認（onboarding-review）複核後回傳的整列不含金額，有金額權限的複核者要看金額請回設備詳情，沒有舊畫面依賴該欄位；(c) 切換當天要同日勾 `service_center.access`，見補丁 README 的 119 段落。

**A 組實作結果與上線前建議勾選角色（2026-12-08，DEV 已套用、正式區補丁 119 只寫未套用）**
- 實作做法：資料庫對 `anon`／`authenticated` 撤銷 `ga_equipment` 三個金額欄（`purchase_amount`、`acquisition_amount_gross`、`acquisition_amount_net`）的讀取（撤整表 SELECT、逐欄授權其餘欄位），金額由 `ga_ws_equipment_cost(uuid[])` 取值；沒有改成側表（盤點結果：讀這張表的資料庫函式全是 SECURITY DEFINER，只有舊版 `select *` 的 API 需要改，影響面小）。新增欄位必須在遷移最後呼叫 `ga_equipment_sync_select_grants()`（跨組規則，整合測試會抓漏授權）。
- 建議勾選（套用 119 時自動勾）：`admin` 角色，加上持有 `equipment.manage` 或 `property.manage` 的角色（總務、盤點管理者）。
- **需要使用者決定**：只有 `property.view`（財產目錄，例如會計）、只有 `equipment.view`／`facility.*` 的角色**不會**被自動勾到，財產目錄會看不到含稅／未稅金額；要讓會計看金額，請在權限勾選頁替會計角色勾「看設備與財產購入／取得金額」。名單查詢見 `m9-sql/99-106_precheck.readonly.sql` 檔尾 `==== 119（A 組）====` 區塊（「會被勾到」「不會被勾到」兩列）。
- 店長、督導、人資主管唯讀：不給（店長即使被勾了這個權限也只給基本欄位白名單）。
- 其他沒列入範圍的金額（採購、請款、水電、廠商帳務）維持各自既有的整頁權限，不疊這個碼；期初建檔匯入是寫入，不回讀金額。

**測試與劇本**
- 單元：`tests/unit/GAP1A/`：欄位白名單函式、匯出欄位表（有／無權限）、權限碼登記、sql 檔存在性與回滾對稱。
- 整合（打 DEV）：`tests/integration/GAP1A.cost-mask.spec.ts`：店長、督導、總務、會計、人資主管五種身分打新舊兩版設備清單、單筆、掃 QR、需求單 API，確認店長與督導拿不到任何金額欄位（連 key 都沒有）；總務與會計該看的沒被誤鎖；資料庫直接以店長 JWT 查設備表拿不到金額欄；以**正式區 `has_permission` 語意**重跑一次等價測試。
- e2e 劇本（併入 2.5 的 GAP1 批次劇本）：店長打新舊兩版 API、掃 QR、看需求單，確認拿不到金額；總務、會計確認沒被誤鎖；督導匯出清冊不含金額欄。

**風險**
- 資料庫欄位鎖定可能讓既有 `select('*')` 的程式（含舊版、腳本、測試夾具）報錯，開工先盤點，這是 A 組最大的風險。
- 匯出入口很多，漏一個就是旁門；用「匯出欄位表集中定義＋測試逐一覆蓋」降低風險。
- 權限補給漏掉某個總務角色會讓他突然看不到金額；以 verify 列出補給名單、並讓使用者確認。
- 舊版頁面補入口檢查可能擋到目前實際在用的角色；先查正式區已勾入口開關的角色（現為 0），再上。
- 正式區 `has_permission` 與 DEV 不同（不檢查 `roles.is_active`），政策與取值函式要兩種語意都測。
- 整併第二批尚未 commit，A 組要改的舊版 API 檔案目前就在變更清單裡，開工前先確認基準，Edit 失敗要重讀再改。

---

### 2.2 B 組：DPOS 貨號、歷史價含稅別與 3 筆、採購列表請款燈號（項目 2、8）

**決定（照問卷選項）**
- DPOS 貨號**不限制唯一**，重複時只提示「已有某品號用了這個貨號」，仍可存（dpos1）。
- 一個品號**只有一格**，一個品號一個 DPOS 貨號（dpos2）。
- **選填**，空白也能存檔；之後在主檔列表加「缺 DPOS」篩選讓總務慢慢補（dpos3）。
- 出現位置：主檔表單與列表、搜尋、期初建檔匯入範本、採購明細與採購詳情、庫存匯出（dpos4）；**不放**設備列表與貼紙（貼紙已定案不印多餘資訊）。
- 歷史價**同時顯示未稅與含稅兩個欄位**，換算用該單當時的稅率（price1）。
- 歷史價顯示筆數預設改 **3**，保留採購設定視窗可調整；已改過設定的不覆蓋（price2）。
- 請款燈號：**未請款（灰）**＝已請款金額為 0；**部分請款（黃）**＝有請款但未達驗入含稅額；**已請款（綠）**＝已請款金額達驗入含稅額（含尾差）；尚未驗入的單顯示「尚無可請款」（light1）。
- 列表**只顯示三態燈號**，點開詳情再看各請款單的六狀態；有「退回補件」的請款單，以橘色小點提醒，詳情裡直接看到（light2）。
- **定案（第一批驗收）：採購列表滑過不看各請款單的六狀態**，一律「點開詳情看」（詳情「發票與請款」頁籤）；列表滑過只有燈號文字與橘點的提示。
- **定案（第一批驗收）：燈號語意**：請款單**一建立（含草稿）燈號即為「已請款」**（只要累計有效請款達驗入含稅額）；之後送簽、送財會、標已付款，燈號**都不再改變**。只有「已作廢」會釋放額度、燈號才會退回。退回補件仍占額度，所以燈號維持，另以橘點提醒。（與 1.2「有效請款累計＝狀態不是 VOID」一致。）

**預設做法**
- 欄位名稱 `dpos_code`，加在 `ga_parts`，文字、去除前後空白、上限 60 字、空白視為沒填（存 NULL）。
- 搜尋：主檔列表與採購選料件輸入 DPOS 也找得到（與品號、舊代碼同樣模糊比對）。
- 期初建檔匯入範本新增選填欄「DPOS 貨號」，放在「品號」之後；新建品號時一併寫入；已有品號且範本有填 DPOS 時，只在主檔該欄為空時補上、不覆蓋既有值，欄位不同時列入預檢警告。
- 採購明細、採購詳情、列印與匯出，品號旁小字顯示 DPOS 貨號（有才顯示）。
- 歷史價仍只算「已下訂以上」（已下訂、部分到貨、已到貨、已結案），草稿、待核准、已取消不算；排序由新到舊。
- 歷史價每列補回傳該單的 `price_mode` 與稅率；舊資料沒有記錄的以該單目前的開關為準。
- 採購列表燈號只新增顯示，**不改變**現有「待請款」「已預付」篩選的條件。
- 請款燈號只對有檢視請款權限者（`purchase_payment.view`）顯示；沒權限者看不到金額相關資訊。

**資料模型變更**（遷移 `20261208110000_ga_p1b_dpos_price_light.sql`，補丁 120）
- `ga_parts.dpos_code text`（CHECK：NULL，或去空白後長度 1～60）；非唯一索引（支援模糊搜尋，沿用專案已啟用的擴充，B 組先查 `pg_trgm` 是否在，沒有就用一般索引＋ `ILIKE`）；列表「缺 DPOS」篩選用 `dpos_code IS NULL`。
- 重複提示：RPC `ga_ws_part_dpos_dup(p_dpos text, p_exclude_part uuid)` 回傳已使用該貨號的品號清單（品號、名稱），不擋存。
- 歷史價：`ga_ws_po_price_history` 回傳補 `price_mode`、`tax_rate`、`unit_price_untaxed`、`unit_price_gross`。**先查 DEV 的採購單表是否已存 `price_mode` 與稅率**（研究指出若舊採購單沒存，要在補丁回填）：已存就不加欄位；沒存才加並以目前開關回填，回填結果寫進 verify。
- 筆數預設：設定值 `po_price_history_limit` 預設改 3。只更新「沒被人改過的預設值」（值為 5 且無修改人／修改時間等於建立時間者），已被改過的不動；函式內 `COALESCE` 預設同步改 3。補丁 120 同樣只動沒被改過的設定，並在 verify 列出被保留的設定筆數。
- 採購列表燈號：`ga_ws_po_list` 每列新增 `pay_light`（`NONE_RECEIVED`／`UNCLAIMED`／`PARTIAL`／`CLAIMED`）與 `has_returned_request boolean`。**一次彙總計算**（以整批採購單 id 做 set-based 彙總，不得每列各自再查一次請款）；累計請款一律用 `ga_pay_po_claimed`（見 1.2「有效請款累計」），驗入含稅額用 `ga_pay_po_received`，尾差用現行設定。
- 判斷：驗入含稅額 ≤ 0 → `NONE_RECEIVED`；累計請款 = 0 → `UNCLAIMED`；`驗入含稅額 − 累計請款 > 尾差` → `PARTIAL`；否則 `CLAIMED`。（與「待請款」篩選的條件 `驗入含稅額 − 有效請款累計 > 尾差` 同一式，所以首頁數字、篩選、燈號三者永遠一致。）
- 詳情：新增（或沿用）取得該採購單各請款單清單（單號、六狀態、金額）的函式，供詳情使用（列表滑過不顯示，見 light2 定案）。

**要改的畫面／API／函式**
- `vue-workspace/src/pages/ga/Parts.vue`、`components/ga/PartForm.vue`、`PartCreate.vue`：DPOS 欄位、重複提示、列表欄與搜尋、「缺 DPOS」篩選。
- `lib/workspace/general-affairs/parts.ts`、`item-master-rules.ts`：驗證（去空白、60 字）、搜尋條件。
- `lib/workspace/general-affairs/property-import-columns.ts`、`property-import.ts`、`property-opening-template.ts`：新增欄「DPOS 貨號」；**匯入端用欄名辨識，不依欄位順序**（舊版範本仍可用）；下載範本、填寫說明與示範資料同步更新；預檢與寫入規則如上。`ga_ws_property_opening_import` 替換以第二批 115 版（含 117b 若有改動）為基礎，md5 守衛接受前一版。
- `vue-workspace/src/pages/ga/PurchaseOrderEdit.vue`：選料件可用 DPOS 搜尋、明細品號旁小字；歷史價區塊顯示未稅與含稅兩欄與含稅別標註。
- `vue-workspace/src/pages/ga/PurchaseOrders.vue`：請款燈號欄與橘點、點開詳情看六狀態；沿用現有篩選。
- `components/ga/PoDetailDialog.vue`、`PoSettingsDialog.vue`（說明文字更新為預設 3）、列印與匯出：DPOS 小字。**PoDetailDialog.vue 由 B 組擁有**；其中請款單狀態一律用 C 組匯出的常數與函式，不寫字串字面值。
- 庫存匯出：品號旁加 DPOS（`inventory*.ts` 匯出處）。
- 說明文字：本期不做 DPOS 系統自動對帳；DPOS 不唯一，日後對帳會一對多（寫在補丁說明與手冊）。

**權限**：DPOS 沿用品號主檔權限（`item_master.view/manage`、`part.*`）；燈號沿用 `purchase_payment.view`；不新增權限碼。

**測試與劇本**
- 單元 `tests/unit/GAP1B/`：DPOS 驗證與去空白、重複提示、匯入欄位辨識（新舊範本）、燈號判斷表（四態＋尾差邊界）、歷史價含稅別換算、sql 檔檢查。
- 整合：`GAP1B.dpos-price-light.spec.ts`：搜尋命中 DPOS、匯入範本（空白不覆蓋既有、不同值列警告）、歷史價回 3 筆且標含稅別、燈號四態、**燈號與「待請款」篩選、首頁待請款數字等價**（同一批資料三處比對）、作廢請款單後燈號回復。
- e2e：併入 GAP1 批次劇本：總務建品號填 DPOS（再建一個重複 DPOS 看到提示仍可存）→開採購單看歷史價 3 筆含稅別→到貨→請款一部分看黃燈→請款完成看綠燈→退回補件看橘點。

**風險**
- 舊採購單若沒存含稅別，歷史價可能標錯；先查、必要時回填並在 verify 驗證。
- 匯入範本加欄位使舊範本錯位；必須用欄名辨識，並更新下載範本。
- 燈號逐列計算影響列表效能；一次彙總，並用大量資料量測。
- 燈號的「六狀態」與額度占用必須對齊 1.2；若 C 組日後改動額度規則，必須連同 `ga_pay_po_claimed` 一併處理，不能只改燈號。
- 同一貨號掛在多個品號時日後 DPOS 對帳會一對多；本期不做對帳。
- 第二批整併未 commit，`PurchaseOrderEdit.vue`、`PoReceiptDialog.vue`、採購 RPC 可能同時被改，B 組要先重讀再改。

---

### 2.3 C 組：請款六狀態、使用單位與費用類別結構化（項目 9、7）

**決定（照問卷選項）**
- 請款六狀態依序走：草稿→待送簽→已送財會→已付款；退回補件可從待送簽或已送財會退出，補完回到待送簽；**不能跳步**（pr1）。
- 沿用現行請款管理權限：總務、會計都能推進所有狀態，每次留紀錄（誰、何時、原因）（pr2）。
- 舊單對應：草稿→草稿、已送出→待送簽、已付款→已付款、已作廢→已作廢；上線後再由人手動推進到已送財會（pr3）。
- **批次送財會（第一批驗收新增）**：請款單列表（新版，需請款管理）可勾選多張「待送簽」請款單，按「批次送財會」一次推進到「已送財會」。權限與單張「送財會」完全相同；後端逐張套用與單張相同的狀態檢查與副作用（含事件紀錄），每張各自一個交易（自身原子），版本衝突（STALE）或狀態不符的單略過並回報原因，其餘照做，**不因一張失敗而整批回滾**；一次上限 200 張；按下前有確認視窗寫出張數，完成後結果視窗顯示成功／略過張數與各自原因。主要用途：正式區上線當天把舊「已送出」轉成的待送簽單一次推進（m9-sql/README.md 補丁 121 段落的上線 SOP）。實作為 API 迴圈呼叫既有單張動作函式 `ga_ws_pay_request_action`，**不新增資料庫物件**（不需補丁 123）。
- 使用單位為結構化下拉：門市＋部門（總部各部門）＋宿舍（沿用已定案的據點類型擴充）；可保留一欄自由備註（pr4）。**第一批先支援門市與總部部門，宿舍資料結構預留**（見 1.3）。
- 每列明細各選一個使用單位（單一），要分攤就拆成多列（pr5）。
- 費用類別先內建固定清單，總務可在設定頁增修停用；水電單自動帶入類別（pr6）。初始清單見 1.3。

**預設做法**（問卷預設）
- 待送簽、已送財會、退回補件只追蹤紙本，不加雙人覆核；每次狀態變更留事件，退回補件必須填原因。
- 已付款、已作廢行為不變：付款後內容鎖定、作廢釋放額度；水電帳單「送出時標已繳」改以進入待送簽為時點，退回與作廢依「只回復自動標記者」釋放。
- 補丁寫成可重複執行並附還原 SQL；DEV 先上，正式區用 m9-sql 逐步補丁。
- 使用單位與費用類別存成請款明細的結構化欄位，保留 `print_units` 不動；舊單無結構化資料顯示空白並可補選。
- 列表加六狀態、使用單位、費用類別篩選；統計報表留到下一個項目。

**資料模型變更**（遷移 `20261208120000_ga_p1c_payment_six_status.sql`，補丁 121）
1. **狀態**：`ga_payment_requests_status_check` 改為六狀態；舊 `SUBMITTED` 資料轉 `PENDING_SIGN`。轉換順序：先替換觸發器（使新觸發條件不再依賴 `SUBMITTED`，並加交易內旗標 `ga.pr_status_migrate` 讓轉換更新不觸發水電帳單同步）→ 放寬 CHECK → `UPDATE` 轉換 → 收緊 CHECK。轉換前後筆數、金額合計、水電已標已繳帳單數必須相等（verify 核對）。事件表 `ga_payment_request_events.event_type` CHECK 加入 `send_finance`、`resubmit`、`set_dimensions`。
2. **時間欄**（供紙本追蹤與報表）：`pending_sign_at`、`sent_finance_at`、`sent_finance_by`、`returned_at`、`return_reason`（最後一次退回，完整歷史看事件）；舊資料 `PENDING_SIGN` 的 `pending_sign_at` 以原送出時間回填。
3. **觸發器與守衛函式整函式替換**（以 DEV 現行定義為基礎＋md5 守衛）：`ga_pay_ub_submit_check`（`DRAFT→PENDING_SIGN` 與 `RETURNED→PENDING_SIGN` 都要跑）、`ga_pay_ub_sync`（見 1.2 的釋放與重標規則；`RETURNED` 與 `VOID` 釋放）、`ga_pay_ub_bill_lock_check`、`trg_ga_pay_ub_submit_check` 的 `WHEN` 條件、`trg_ga_pay_ub_sync`、帳單側 `20261124110000_ga_utility_payment_bill_side.sql` 內三處 `IN ('SUBMITTED','PAID')`、自動繳費到期相關（`20261127100000_ga_auto_pay_due.sql`）、分析函式（`20261119160000_m7m8_b45_analysis.sql`）與列表／摘要的狀態篩選。
4. **動作函式**：`ga_ws_pay_request_action` 依 1.2 的動作表重寫（新增 `send_finance`、`resubmit`、`set_dimensions`；`return` 改義；`mark_paid` 起始改 `SENT_TO_FINANCE`；`void` 起始加 `RETURNED`）。冪等鍵、樂觀鎖（`p_expected_updated_at`）、`SELF_PAYEE` 等既有守衛原樣保留。
5. **費用類別與使用單位**：新表 `ga_expense_categories`（初始 9 筆，見 1.3）；兩張明細表加 `usage_unit_type`、`usage_unit_id`、`usage_unit_label`、`usage_note`、`expense_category_id`；`submit`／`resubmit` 檢查每列必填；RPC `ga_ws_pay_usage_units()`；類別管理 RPC `ga_ws_expense_category_list/save/set_active`（權限 `purchase_payment.manage`）；水電明細建立時依 `expense_type` 與帳單門市自動帶入；`ga_ws_pay_request_get/list` 回傳新欄位並支援篩選（狀態、使用單位、費用類別）。
6. 錯誤碼新增：`BAD_TRANSITION`（不可跳步，附目前狀態與允許動作）、`RETURN_REASON_REQUIRED`、`DIMENSION_REQUIRED`（列出缺的行）、`CATEGORY_IN_USE`。

**要改的畫面／API／函式**
- `lib/workspace/general-affairs/payment-request-rules.ts`：`PR_STATUSES`、`PR_STATUS_LABELS`、`PR_ACTIONS`、`PR_ACTION_LABELS`、`ACTION_FROM`、`nextStatus`、`isEditable`、`isLocked`、`voidReasonRequired`、`holdsQuota`、`availableActions`、`validateActionPayload`、明細驗證（新欄位）、對帳 CSV 的狀態欄（防公式注入維持）。對應單元測試 `tests/unit/G45-pay/payment-request-rules.test.ts` 同步更新。
- `utility-payment-rules.ts`、`auto-pay-rules.ts`、`home-rules.ts`、`payment-requests.ts`、`payment-print-rules.ts`：凡用到 `SUBMITTED` 者改用新常數；首頁待辦「待付款」計數涵蓋哪些狀態（待送簽＋已送財會＋退回補件）在 `home-rules.ts` 明確寫出並與 `ga_ws_home_summary` 對齊。
- `vue-workspace/src/lib/ga-payments.ts`、`pages/ga/PaymentRequests.vue`（六狀態標籤與篩選、使用單位與費用類別篩選）、`PaymentRequestEdit.vue`（按鈕依動作表；退回補件視窗必填原因；每列使用單位與費用類別選單；時間軸顯示六狀態事件）、`PaymentRequestPrint.vue`（列印顯示類別與使用單位，`print_units` 覆寫優先）、`components/ga/PaymentRequestUtility.vue`、`AutoPayBox.vue`、`PoPaymentPanel.vue`、`UtilityBillDetail.vue`：狀態文字與提示更新。`PoDetailDialog.vue` 的請款狀態字串由 B 組擁有的檔案內改用 C 匯出的常數（C 組只提供常數，不改該檔）。
- 費用類別設定頁：放在請款相關設定視窗（`PaymentSettingsDialog.vue`）內新增「費用類別」分頁，不另開頁；增修停用，系統預設項目不可刪。
- **舊版 API**：`app/api/general-affairs/` 下凡寫入請款狀態者（若有），改用新狀態碼或明確回 409「請使用新版」；不得因 CHECK 變更而 500。C 組先 grep 確認舊版是否真有請款寫入（舊版若無請款功能則只需確認讀取不壞）。
- 時間軸：事件類型的中文標籤（送簽、送財會、退回補件〔含原因〕、補完送回待送簽、標已付款、作廢、補填分類）。

**權限**：沿用 `general_affairs.purchase_payment.view/manage`（水電請款另需水電對應權限，與現行一致）；費用類別設定用 `purchase_payment.manage`；不新增權限碼。

**測試與劇本**
- 單元 `tests/unit/GAP1C/`：狀態機全轉換矩陣（含所有非法跳步）、`holdsQuota` 與額度、動作可用性、舊→新對應、水電帳單釋放規則（純函式部分）、使用單位與類別驗證、sql 檔檢查；更新 `G45-pay`、`G46`、`GAAUTOPAY` 既有期望值。
- 整合（打 DEV）：`GAP1C.payment-six-status.spec.ts`：全狀態流程；退回補件（待送簽退、已送財會退）→補完→回待送簽；跳步被擋；`PENDING_SIGN` 時水電帳單標已繳、`RETURNED`／`VOID` 只釋放自動標記者（手動標記者不動）；`resubmit` 重新標記且金額快照不符時擋下；額度占用（RETURNED 仍占、VOID 釋放）；採購超額請款仍擋；舊單轉換等價（筆數、金額、已標已繳數）；補填分類只補 NULL。
- e2e 劇本（GAP1 批次劇本，見 2.5）：總務開採購請款單與水電請款單→送簽→送財會→會計退回補件（填原因）→總務補件送回待送簽→再送財會→會計標已付款→作廢另一張驗證釋放。
- 既有測試受影響：凡斷言「已送出」「SUBMITTED」者逐一更新（`G45*`、`G46`、`GAAUTOPAY`、`GAUB*`、手冊與截圖腳本）。

**風險**
- 改狀態牽動 `trg_ga_pay_ub_submit_check`、`trg_ga_pay_ub_sync`、`ga_pay_ub_bill_lock_check` 與額度規則；一不小心水電帳單就不會標已繳或額度不釋放，必須先在 DEV 實測並跑完整多角色劇本。
- 舊 `SUBMITTED` 資料轉換若觸發器仍用舊條件，會誤釋放帳單；用「先換觸發器、旗標跳過同步」處理並以 verify 核對已標已繳帳單數不變。
- 所有列表、教學手冊、截圖、測試期望值都要同步改（工作量常被低估）。
- 費用類別被誤改名會讓歷史報表語意改變：以 `code` 為穩定鍵，改名只改顯示。
- 宿舍資料結構預留但第一批不出現在選項；日後第二期據點類型落地時，`ga_ws_pay_usage_units()` 加一段即可，不需再動明細表。
- 第二批 F 組（工單請款）依賴本組的明細欄位與六狀態，C 組合併後要通知 F 組（寫在回報）。

---

### 2.4 D 組：閉店門市帳單不擋、門市統編歷史、歇業提醒（項目 10）

**決定（照問卷選項）**
- 搬遷時一併填「新統編」：存進搬遷紀錄，並**自動更新該門市的買受人公司對照**；歷史統編＝搬遷紀錄＋對照的變更紀錄，舊的可補登（pr7a）。
- 兩者並用：搬遷時新增統編欄位並留歷史；登錄閉店門市帳單時，用該統編去財政部／經濟部自動查，查得歇業就跳提醒；查不到網路時顯示「暫時無法查核」並讓使用者自己決定（pr7）。
- 歇業提醒出現後，**必須勾選「我已評估」才能存檔**，並記錄是誰勾的（pr8）。提醒文字照定案：「**此統一編號已經歇業，請評估是否使用**」。
- 已閉店門市可以登錄水電帳單，不再因為門市停用被擋；只對統編做歇業查核提醒，帳單其他檢核（異常金額、重複、附件）照舊。
- 歇業查核重用 `lib/workspace/general-affairs/tax-registry-lookup.ts`（財政部稅籍＋經濟部商工登記），不另找來源；查詢結果以 24 小時快取為準；60 秒斷路機制維持，連不上時不拖慢存檔。
- 搬遷紀錄新增統一編號欄位，並讓歷史沿革可補登舊統編；沒有統編歷史的舊門市不影響原有功能。

**判斷規則（D 組要寫成純函式並測試）**
1. 帳單的門市是**已閉店（`stores.is_active` 為 false）**時：允許新選與儲存；畫面以「已閉店」標示。
2. 帳單要使用的統編＝該帳單的買受人（`buyer_company_id` 有效買受人）的統編。已閉店門市的「統編必須是該門市過去用過的」：統編須出現在該門市的**統編歷史**（`ga_store_tax_ids`）中，否則擋下（錯誤碼 `TAX_ID_NOT_STORE_HISTORY`，白話：「這個統一編號不是這間門市用過的，請改選，或先到門市沿革補登」）。使用中的門市不做這個檢查（維持現行）。
3. 通過後對該統編做歇業查核：結果 `DISSOLVED`（財政部／經濟部判為註銷、撤銷、歇業、停業、解散；**「撤銷歇業」「復業」要排除**）→ 回 `TAX_ID_DISSOLVED` 警示，畫面跳出提醒與「我已評估」勾選；勾選後才能存，並在帳單寫入 `dissolved_ack_by`、`dissolved_ack_at`、`dissolved_ack_tax_id`（以及當時查核結果摘要）。查得「營業中」→ 不提醒；**查無資料**（舊組織已不存在也可能發生）與「暫時無法查核」→ 顯示「暫時無法查核／查無資料」，**不擋**，使用者自行決定（可選填備註）。
4. 帳單其他檢核（異常金額、重複、附件）照舊。

**資料模型變更**（遷移 `20261208130000_ga_p1d_store_tax_history.sql`，補丁 122）
- `store_relocation_history` 加 `old_tax_id text`、`new_tax_id text`（CHECK：NULL 或 8 碼數字，且通過統編檢查碼 `taxIdChecksumOk`，用函式驗證）。
- 新表 **`ga_store_tax_ids`**（門市統編歷史）：`id`、`store_id`、`tax_id`、`buyer_company_id`（可空）、`effective_from date`、`effective_to date`（NULL＝目前使用）、`source`（`RELOCATION` 搬遷填寫、`BUYER_MAP` 由現行買受人對照回填、`MANUAL` 補登）、`note`、審計欄位；同一門市同一統編只留一筆有效區間；同一門市最多一筆 `effective_to IS NULL`。RLS：有 `general_affairs.utility_bill.view` 或組織管理權限者可讀，寫入走 RPC。
- 回填：DEV 遷移與補丁 122 把現行 `ga_buyer_company_stores`（門市↔買受人公司）對照回填為 `source = BUYER_MAP`、`effective_to IS NULL` 的目前統編；`ga_buyer_company_store_events` 的歷史變更回填為已結束區間（可回填者才回填，不足者留待人工補登，verify 列出筆數）。沒有統編歷史的舊門市不影響原有功能。
- 搬遷函式（`vue_stores` 內的 `relocate`；`history-add` 補建沿革同理）：若填新統編 → 同一交易內：(1) 結束該門市目前統編區間（`effective_to = 搬遷日`）；(2) 新增 `RELOCATION` 區間；(3) 以該統編找買受人公司，找到就更新 `ga_buyer_company_stores` 對照（寫對照變更事件），**找不到時，搬遷視窗要求同時填「新公司名稱」並新增買受人公司**（統編檢查碼驗證、重複統編擋下）；(4) 搬遷紀錄存 `old_tax_id`、`new_tax_id`。沒填新統編則不動對照。`history-add`（補建）可只補登歷史統編區間，**不改目前門市主檔與對照**。
- 水電帳單：`ga_utility_bills` 加 `dissolved_ack_by uuid`、`dissolved_ack_at timestamptz`、`dissolved_ack_tax_id text`、`dissolved_check_status text`（`ACTIVE`／`DISSOLVED`／`UNKNOWN`／`NOT_FOUND`／NULL）；事件表留一筆「已看到歇業提醒」類事件（沿用帳單既有事件機制）。`ga_ws_ub_save` 替換：拿掉對已停用門市的 `STORE_INACTIVE` 阻擋（改為上述規則 2、3）；`ga_ws_ub_stores()` 回傳含已閉店門市並標 `is_active=false`。
- RPC：`ga_ws_store_tax_history(p_store_id)`、`ga_ws_store_tax_add(...)`（補登，權限：組織管理的門市沿革維護權限）。

**要改的畫面／API／函式**
- `vue-workspace/src/pages/StoreRelocation.vue`（組織管理搬遷頁，D 組擁有；因它不在 `pages/ga`，須在回報註明）：搬遷與補建沿革表單加「統一編號（舊／新）」欄；新統編不在買受人清單時出現「新公司名稱」欄；歷史清單顯示統編欄；補登舊統編入口；統編檢查碼即時提示。對應 `app/store/actions.ts` 與 `lib/store/historical.ts` 補欄位。
- `vue-workspace/src/pages/ga/UtilityBills.vue`、`components/ga/UtilityBillForm.vue`、`UtilityBillDetail.vue`：門市下拉含已閉店者（標「已閉店」）；選到閉店門市後，買受人下拉只列該門市統編歷史對應的公司；儲存時取得歇業查核結果→顯示提醒與「我已評估」勾選；詳情顯示「已評估歇業提醒：誰、何時」。`components/ga/TaxRegistryHint.vue` 重用於提醒呈現。
- `lib/workspace/general-affairs/utility-bills.ts`、`utility-bill-rules.ts`、`utility-bill-messages.ts`（新增 `TAX_ID_DISSOLVED`、`TAX_ID_NOT_STORE_HISTORY`、`TAX_CHECK_UNAVAILABLE` 白話訊息並保留 `STORE_INACTIVE` 給「新選已閉店門市以外的停用情境」——已閉店門市不再用它）；`tax-registry.ts` 的 API 權限（`canUseTaxRegistry`）若不含水電登錄者，要加（水電管理者可用，且每人節流 `throttle` 仍適用）。
- 舊版 `app/api/general-affairs/utility-bills/route.ts`（`.eq('is_active', true)` 的門市清單）：M9 退路，維持現狀不破壞；舊版不支援閉店帳單，於回報註明。
- 水電報表／矩陣：門市已閉店者仍要出現在有帳單的月份（`ga_ws_ub_*` 報表函式原本只取 `is_active IS TRUE` 的門市，D 組檢查並補，否則閉店門市帳單在報表消失）。

**權限**：登錄帳單沿用 `general_affairs.utility_bill.manage`；統編歷史補登沿用組織管理（門市沿革）既有維護權限，查看歷史統編沿用 `utility_bill.view`；歇業查核入口沿用 `canUseTaxRegistry`。不新增權限碼。

**測試與劇本**
- 單元 `tests/unit/GAP1D/`：判斷規則純函式（閉店＋統編歷史＋查核結果的所有組合）、統編檢查碼、撤銷歇業排除、訊息文字、sql 檔檢查；`lookupTaxRegistry` 以假 fetch 測試降級與快取。
- 整合：`GAP1D.store-tax-history.spec.ts`：搬遷填新統編→歷史與對照同步更新；找不到買受人時新增公司；補登舊統編；閉店門市登錄帳單（統編在歷史內通過、不在歷史內被擋）；歇業（假回應）未勾「我已評估」被擋、勾選後存成並記錄人員時間；暫時無法查核不擋；使用中門市行為不變；水電報表仍出現閉店門市。**測試不得依賴真實政府站**（以注入的假 `fetchImpl`）；另做一次 DEV 實測紀錄政府站是否擋 Vercel 境外連線（已知風險：主機在印度），結果寫進回報。
- e2e 劇本（GAP1 批次劇本）：人資／組織管理者搬遷一間門市填新統編→總務將該門市標閉店→總務為閉店門市登錄舊統編的水電帳單→（假回應）歇業提醒→勾「我已評估」才能存→帳單進請款流程。

**風險**
- 搬遷紀錄原本完全沒有統編，歷史統編要靠補登；舊門市查不到過去統編時，閉店帳單會被規則 2 擋住——要提供補登入口並在手冊寫明。
- 政府站可能擋 Vercel 印度主機；降級為「暫時無法查核」且不擋，必須在 DEV 部署後實測。
- 查核只認公開資料的歇業字樣；「撤銷歇業」「復業」要排除；統編屬已不存在的舊組織時可能查無資料，已決定為「顯示、不擋」。
- 搬遷自動改買受人對照會影響水電拆單與請款抬頭：改對照前提示影響（只影響之後新建的帳單／請款單，已建立的不回頭改）。
- 搬遷函式在 `20261028140000_vue_stores.sql` 內，屬組織模組，改動要保持舊資料與 M9 退路不壞，並補組織模組的既有測試。

---

### 2.5 第一批整合驗收（多角色劇本）

`tests/e2e/GAP1.phase1-batch1.e2e.spec.ts`（比照 `GAC2`、`GAJ4`），角色用前綴 `gap1_`：總務（ga 全權）、會計（請款管理）、店長、督導（唯讀）、人資主管（唯讀）、組織管理者（搬遷）。資料前綴 `GAP1-`，結束清除（沿用 sweep 規則）。劇本逐條先與使用者討論後再實作（記憶 `multi-role-journey-tests`）；正式區劇本需另行授權，本批只在 DEV。

1. 店長：新舊兩版 API、掃 QR、需求單都拿不到金額；督導匯出清冊不含金額欄；總務、會計該看的沒被誤鎖（A）。
2. 總務：建品號填 DPOS（重複提示）→採購單看歷史價 3 筆含稅別（B）。
3. 總務：採購單到貨→請款部分→黃燈→請款完成→綠燈（B、C）。
4. 總務送簽→送財會；會計退回補件（填原因）→總務補件→送回待送簽→送財會→會計標已付款（C）。
5. 水電請款單同上流程，確認帳單在進入待送簽時標已繳、退回時釋放、補件後重標（C）。
6. 每列選使用單位與費用類別；篩選與列印顯示（C）。
7. 搬遷門市填新統編→閉店→閉店門市登錄水電帳單→歇業提醒與「我已評估」（D）。
8. 作廢請款單釋放額度與帳單；全程介面看不到「已送出」舊用語（C）。
9. 結束清除所有資料。

---

## 3. 檔案擁有權與共用檔規則

### 3.1 各組擁有的主要檔案

> 原則：每個檔案只有一個擁有者；不在表內的檔案，要改請先找擁有者或把要改的項目寫在回報。

| 組 | 擁有的主要檔案 |
|---|---|
| **A 成本遮罩** | DB：`20261208100000_ga_p1a_cost_mask(.rollback).sql`、`scripts/apply-workspace-ga-p1a-cost-mask-dev.cjs`、`m9-sql/119_*`。程式：`app/api/general-affairs/equipment/route.ts`、`equipment/[id]/route.ts`、`assets/scan/[token]/route.ts`、`app/general-affairs/**` 入口檢查（layout 或共用 guard）、`lib/workspace/general-affairs/assets.ts`、`property.ts`、`property-register-rules.ts`、`stocktake-export.ts`、`equipment-scraps.ts`、`handovers.ts`（僅金額欄輸出處）；`vue-workspace/src/pages/ga/Equipment.vue`、`EquipmentCreate.vue`、`PropertyCatalog.vue`、`AssetLabels.vue`、`StocktakeDetail.vue`、`CustodyHolding.vue`、`components/ga/EquipmentFormFields.vue`、`EquipmentPropertyPanel.vue`、`GaPrintOutput.vue` 及各 `*PrintSheet.vue`（僅金額欄）；`vue-workspace/src/lib/ga-assets.ts`、`ga-property.ts`、`ga-stocktakes.ts`、`ga-print.ts`；測試 `tests/unit/GAP1A/`、`tests/integration/GAP1A.*`。 |
| **B DPOS／歷史價／燈號** | DB：`20261208110000_ga_p1b_dpos_price_light(.rollback).sql`、`scripts/apply-workspace-ga-p1b-dpos-price-light-dev.cjs`、`m9-sql/120_*`。程式：`lib/workspace/general-affairs/parts.ts`、`item-master-rules.ts`、`property-import-columns.ts`、`property-import.ts`、`property-opening-template.ts`、`purchase-orders.ts`、`purchase-order-rules.ts`（燈號與歷史價部分）、庫存匯出（`inventory*.ts` 匯出函式）；`vue-workspace/src/pages/ga/Parts.vue`、`PartCreate.vue`、`PurchaseOrderEdit.vue`、`PurchaseOrders.vue`、`components/ga/PartForm.vue`、`PoDetailDialog.vue`、`PoSettingsDialog.vue`、`PartMultiPicker.vue`、`PoPicker.vue`；`vue-workspace/src/lib/ga-parts.ts`、`ga-purchase.ts`；匯入範本與說明檔；測試 `GAP1B`。 |
| **C 請款六狀態等** | DB：`20261208120000_ga_p1c_payment_six_status(.rollback).sql`、`scripts/apply-workspace-ga-p1c-payment-six-status-dev.cjs`、`m9-sql/121_*`。程式：`lib/workspace/general-affairs/payment-request-rules.ts`、`payment-requests.ts`、`payment-rules.ts`、`payment-print-rules.ts`、`utility-payment-rules.ts`、`auto-pay-rules.ts`、`home-rules.ts`（待請款段）、`payment-settings` 相關；`vue-workspace/src/pages/ga/PaymentRequests.vue`、`PaymentRequestEdit.vue`、`PaymentRequestPrint.vue`、`components/ga/PaymentRequestUtility.vue`、`PaymentSettingsDialog.vue`、`AutoPayBox.vue`、`PoPaymentPanel.vue`、`PaidFields.vue`、`PayeeBuyerFields.vue`；`vue-workspace/src/lib/ga-payments.ts`；測試 `GAP1C`，既有 `G45-pay`、`G46`、`GAAUTOPAY` 期望值更新。`UtilityBillDetail.vue` 內的請款狀態文字由 C 改，但整檔擁有者是 D（見下，C 只在請款狀態段落改、先重讀）。 |
| **D 閉店帳單／統編歷史** | DB：`20261208130000_ga_p1d_store_tax_history(.rollback).sql`、`scripts/apply-workspace-ga-p1d-store-tax-history-dev.cjs`、`m9-sql/122_*`。程式：`lib/workspace/general-affairs/utility-bills.ts`、`utility-bill-rules.ts`、`utility-bill-messages.ts`、`utility-buyer-rules.ts`、`buyer-store-rules.ts`、`tax-registry.ts`（權限）；`vue-workspace/src/pages/StoreRelocation.vue`、`pages/ga/UtilityBills.vue`、`UtilityBillsReport.vue`、`components/ga/UtilityBillForm.vue`、`UtilityBillDetail.vue`、`TaxRegistryHint.vue`、`BuyerStoreMapDialog.vue`；`vue-workspace/src/lib/ga-utility-bills.ts`、`ga-tax-registry.ts`；`app/store/actions.ts`、`lib/store/historical.ts`（統編欄）；測試 `GAP1D`。 |
| **整合與劇本（主迴圈）** | `tests/e2e/GAP1.phase1-batch1.e2e.spec.ts`、`tests/support/gap1-fixtures.ts`（新檔，各組缺 helper 回報給主迴圈統一加）、手冊重拍腳本、第二批規格定稿。 |

### 3.2 共用檔規則：只在各自段落附加

下列共用檔**不得整檔重寫**，每組只在檔案內「自己的段落」附加（用 Edit 做小範圍、附加式修改；Edit 失敗因別人改過就重讀再改；不得 `git stash`／`reset`／`checkout`）：

| 共用檔 | 規則 |
|---|---|
| `docs/vue-workspace/parity-plan/m9-sql/README.md` | 每組在檔尾附加自己的一段「第一期第一批 119」「120」「121」「122」（編號、DEV 遷移名、apply 指令、前置、verify 列數、風險）；不改別組段落與第二批段落 |
| `docs/vue-workspace/parity-plan/m9-sql/99-106_precheck.readonly.sql` | 只在檔尾附加自己補丁的「版本清單」區塊（現行函式 md5、前置筆數、尚未套用檢查），以 `-- ==== 119（A 組）====` 這種標頭分隔；`BEGIN READ ONLY … ROLLBACK` 的框架不動 |
| 權限清單與角色矩陣（`lib/workspace/general-affairs/access.ts`、權限勾選頁、角色說明頁、`tests/fixtures/role-matrix.json`、`nav.ts`、`router.ts`） | 第一批只有 A 組新增一個權限碼 `asset_cost.view`，由 A 組在這些檔案附加該一項；B、C、D 不新增權限碼；若各組發現需要，寫在回報由主迴圈裁決 |
| 手冊與教學（`docs/vue-workspace/manuals/ga-stocktake/**`、PDF、重拍腳本） | 各組只在自己功能的章節附加文字（每個流程一個範例），不重拍截圖；截圖與 PDF 由主迴圈在第一批合併後統一重拍 |
| `ga_m7m8_function_backups`（備份鍵） | 各組用自己的鍵前綴 `ga_p1a:`、`ga_p1b:`、`ga_p1c:`、`ga_p1d:` |
| 測試夾具（`tests/support/*-fixtures.ts`） | 不改既有夾具；新 helper 放各組自己的新檔或回報主迴圈；測試資料前綴 `GAP1-`，清除沿用 sweep 規則 |

### 3.3 已知的跨組重疊點（逐一處理）

- `PoDetailDialog.vue`：B 擁有；請款狀態用 C 的常數（見 2.3）。
- `UtilityBillDetail.vue`：D 擁有；C 只動請款狀態段落。
- `ga_ws_home_summary`：C 改待請款段；**第二批 E 組**會把「廠商合約到期」改接新到期引擎，兩者在不同段落，E 組開工時以最新定義為基礎。
- 請款頁面、請款函式第二批 F 組（工單請款）會再改：F 組開工前必須在 C 組合併後取最新定義。

---

## 4. 第二批規格（決定已定稿；實作細節待第一批完成後再補）

第二批各項的決定以問卷答案為準（全部照建議）。第二批開工前，由主迴圈根據第一批合併後的基準補寫「資料模型、檔案擁有權、補丁編號」（預留 123 起）。

### 4.1 E 組：統一到期提醒看板（項目 3）與年限到期日＋清冊（項目 4）

**決定**
- 處理狀態四種：**待處理、處理中、已完成、不需處理（附原因）**；備註欄一律可填，已完成與不需處理才移出看板（due1）。
- 誰能標：**總務能標；店長只能留備註，不能標完成**（due2）。
- 標「已完成」或「不需處理」後不再提醒；**到期日改變（如續約、展延保固）就視為新一筆重新提醒**（due3）。
- 看板位置：**首頁放摘要計數，另開獨立「到期提醒」頁**放完整頁籤（已逾期／30／60／90），**不發 LINE**（due4）。
- 年限到期日＝**取得日（`purchased_at`）＋耐用年數**（due5），不新增啟用日。
- 沒設耐用年數的設備：**不算到期日，看板不列；清冊另附「未設年限」清單供總務補**（due6）。
- 清冊 Excel 欄位：財編、品號、名稱、品類、使用單位、保管人、位置、取得日、耐用年數、年限到期日、剩餘天數、狀態、處理狀態（due7）；**不含取得金額**（成本資訊，另受 `asset_cost.view` 管制）。

**預設做法**
- 首批來源三種：廠商合約到期、設備保固到期、年限到期；之後新來源只要提供「到期日」就能接入。
- 頁籤已逾期／30／60／90 天內，同一筆只出現在最接近的一個頁籤，依到期日由近到遠。
- 處理紀錄以（來源＋資料編號＋到期日）為鍵，新建處理狀態表（處理人、時間、備註）；來源資料本身不動。
- 看板可見範圍沿用現行首頁（同權限者共同看、店長只看自己門市），不另做權限。
- 日期一律台北時間，到期日當天結束才算逾期（與保固頁一致）；保固頁現行 30 天分界與新看板統一。
- 耐用年數：單件覆寫優先、否則品類預設；年限到期日做成唯讀計算欄，設備清單可篩選「即將到期」。
- 廠商合約只認「啟用中＋需簽約＋有到期日」，沿用 `ga_vd_contract_due`，不處理通知期限（合約主檔屬第二期）。
- 已報廢／已除帳設備不進年限與保固提醒。
- 清冊用現有 xlsx 工具、與看板共用同一個計算函式、套用 CSV 防公式注入；首頁「30 天內合約到期」待辦改接新引擎，計數保持一致。

**主要風險**：期初匯入的大批設備缺耐用年數，上線初期「未設年限」會很多；首頁計數改接新引擎需等價測試；每次即時推算要在資料庫端計算並加索引；保固頁與新看板分界要統一。

### 4.2 F 組：工單維修金額與轉請款（項目 5，定案 #8）

**決定**
- 維修金額分兩欄：**報價金額**（先報價）與**實際金額**（完工後填）（wo1）。
- 一張工單可有**多筆費用明細**（每筆填廠商、項目、金額、含稅別），合計當工單總額（wo2）。
- 保固內：金額**預設 0**，要填非 0 必須勾「保固內仍收費」並寫原因，並留紀錄（wo3）。保固內外判定以工單綁定設備的保固到期日對比「提出日」，只是提示。
- 急迫程度：**維持工單現行四級**（低／一般／高／緊急）；門市送單只能選一般／緊急，總務可再調成低／高；緊急單置頂標紅（wo4）。
- 預計完工日：總務受理後填；**逾期的工單在工單中心標紅並出現在首頁待辦，不發 LINE**（wo5）。
- 轉請款：可選多張「已完工、有金額、尚未請款」的工單，**同一廠商＋同一請款單位才能合併成一張請款單**；同一筆費用不能重複請款（wo6）。
- 請款單位（買受人）：**沿用水電做法**：預設帶該門市（或使用單位）的預設買受人，找不到就帶公司預設，請款時可手動改，送出後抬頭凍結（wo7）。
- 門市：**看得到「保固內／外」與「預計完工日」，不顯示金額與廠商**；API 回傳與匯出一併遮蔽（wo8）。

**預設做法**：新增請款來源「工單維修費」（與採購、水電並列，請款頁第三種來源，獨立元件，不塞進 `PaymentRequestEdit.vue`）；走**第一批的六狀態**；已轉請款的工單費用鎖定防重複，請款單作廢或退回補件釋放，做法比照水電帳單；請款明細存工單單號與廠商；工單列表與詳情加「請款狀態」燈號（未請款／已進請款單／已付款，多筆明細時含部分）；設備維修履歷加「累計維修金額」（只計已完工工單）；金額整數新台幣，含稅別沿用請款單「未稅＋稅額＝總額」；金額檢視另設專屬權限勾選（預設只有總務與請款承辦）；需求單與工單的急迫程度、預計完工日、金額欄位保留給第二期「建議分派承辦單位」與「申請端時間軸只顯示單位」，不先實作；需求單「報價」金額暫不納入請款；使用單位與費用類別沿用 C 組欄位（費用類別預設「維修」）。

**主要風險**：請款明細目前綁採購單、進貨單、發票，新來源要新增明細關聯並改守衛觸發器與額度防重複，屬跨模組大改；四級優先順序現況需檢查篩選、排序、列印；申請端金額與廠商遮蔽要涵蓋需求單 API、工單 API、設備 GET API 與匯出（與 A 組一致）；舊設備缺保固日，提示會常顯示「未填保固」；LINE 通知本期不承諾。

### 4.3 G 組：採購直送門市確認收貨＋代確認（項目 6，定案 #4）

**決定**
- 出貨對象：**單頭有預設出貨對象（總部倉庫／總部部門／指定門市），品項可個別覆蓋**，兩邊相容、不用拆單（po1）。
- 建卡時機：總務登錄到貨時**先建卡但標為「待門市確認」**，確認後才變使用中；確認前門市看得到但不能用，退回也有地方標註（po2）。
- 請款：**不擋**，維持現行，只在請款畫面提醒「門市尚未確認」（po3）。
- 分批到貨：**每次到貨一筆待確認，但門市可以一次勾選多筆批次確認**，各自計算 5 個工作天（po4）。
- 5 個工作天：週一至週五，**扣除組織年曆已發布的政府假日與補班日（補班日算上班）**；該年度尚未匯入假日就退回只扣週六日並在畫面提醒（po5）。
- 門市確認：**最小版**——該門市店長（或同門市被授權的人）按「確認收貨」可填備註；有短少破損改按「回報異常」並必填說明，不拍照；到貨時用系統內待辦通知店長，不發 LINE（po6）。
- 出貨對象是總部部門：**該部門主管確認，並可在組織設定指定一位代理人／收貨人**；沒指定回到主管，再不行才走 5 工作天總務代確認（po7）。

**預設做法**：只有出貨對象是門市或總部部門的單才需要確認收貨；總部倉庫的單維持現行；超過 5 個工作天尚未確認，總務可「代確認」，原因必填，寫入操作紀錄，門市端顯示「總務代確認」；門市只看得到自己門市的待收貨清單（單號、品名、數量、到貨日、剩餘工作天）；確認收貨與總務登錄到貨是兩件事，登錄到貨照舊；印表機決定維持（走總部庫存再配發轉設備不受影響，記憶 `printer-purchase-both`）；門市回報異常不自動修改驗入數量，只通知總務由現有流程更正或退貨。

**主要風險**：現有資料模型是品項層級的 `DIRECT_ASSET`＋`target_store_id`，舊單回填與相容；「待門市確認」會動到已上線的驗入即建卡流程與測試（`GAB2`、`GAIMA` 系列），風險較高；總部部門沒有收貨人欄位，需補組織資料；組織年曆每年要有人匯入發布；現有總務模組沒有現成待辦通知可套用，需確認用現有待辦或新做；與第二批整併的 `PurchaseOrderEdit.vue`、`PoReceiptDialog.vue`、採購 RPC 可能衝突。

---

## 5. 附：問卷 48 題回答對照（全部照建議）

| 組 | 題號與選項 |
|---|---|
| 開工 | g1 分兩批、g2 先收尾第二批再開第一期、g3 主流程 Opus、開發審查測試交 Sonnet、每批跑多角色劇本 |
| 遮罩 | mask1 只拆設備與財產看金額權限、mask2 店長不能看購入金額、mask3 督導與店長同規則、mask4 只鎖設備與財產、mask5 匯出列印同一套遮罩、mask6 欄位直接拿掉 |
| DPOS／歷史價 | dpos1 不限制只提示、dpos2 一格、dpos3 選填、dpos4 主檔／搜尋／匯入範本／採購明細詳情／庫存匯出、price1 同時顯示未稅與含稅、price2 預設 3 保留可調不覆蓋已改過、light1 三態燈號（驗入為準）、light2 列表只三態詳情看六狀態 |
| 到期 | due1 四種狀態、due2 總務能標店長只留備註、due3 不再提醒但到期日改變視為新一筆、due4 首頁摘要＋獨立頁不發 LINE、due5 取得日＋耐用年數、due6 未設年限不列另附清單、due7 基本欄（不含金額） |
| 工單 | wo1 報價與實際兩欄、wo2 多筆費用明細、wo3 保固內預設 0 勾選＋原因、wo4 維持四級門市兩選項、wo5 逾期標紅＋首頁待辦不發 LINE、wo6 同廠商同請款單位可合併、wo7 沿用水電預設買受人、wo8 門市看保固內外與預計完工日不看金額廠商 |
| 直送確認 | po1 單頭預設品項可覆蓋、po2 先建卡標待門市確認、po3 不擋只提醒、po4 逐筆待確認可批次勾選、po5 組織年曆工作天、po6 最小版系統內待辦、po7 部門主管確認可指定代理人 |
| 請款 | pr1 依序不跳步、pr2 沿用請款管理權限、pr3 草稿→草稿／已送出→待送簽／已付款／已作廢不變、pr4 結構化下拉（門市＋部門＋宿舍）、pr5 每列單一單位、pr6 內建清單總務可增修停用、pr7a 搬遷填新統編並更新買受人對照、pr7 搬遷新增統編＋自動查歇業（無法查核不擋）、pr8 必須勾「我已評估」 |

**與問卷文字的微調（使用者交辦的跨組約定優先）**：費用類別清單加入「瓦斯」（問卷清單無，與使用者約定一致）；宿舍使用單位第一批僅預留資料結構。
