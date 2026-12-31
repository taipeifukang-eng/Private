# 輪盤第一批施工規格（規劃、每日同步、匯入、進度條、儲位圖、重新開始一輪、每週 KPI）

> 2026-12-30。業務規則以 `inventory-rotation-spec.md` **最後幾節**為準；本文定技術做法，與舊文件衝突時以本文為準。
> 建在 1A（`inventory-rotation-1a-plan.md`，已在 DEV、未 commit）之上，只加不重寫。
> **不做**：簽名、爭議、最終版、經理核准、承擔金額、門市報表、下次必盤（第二、三批）；改接工具網平面圖（第四批）。
> **門市不可看到**：行程、規劃儲位、進度、待盤清單。所有 API 只認 `inventory.rotation.*` 權限，管理員沒勾碼一樣 403。
> 公司 DPOS 資料庫：只准唯讀 SELECT（經 `dpos_ro.py` 的 check），嚴禁寫入、DDL、EXEC 自訂程序。正式區 Supabase 不碰。

## 0. 名詞與共用規則
- **排除品項**：品號前兩碼 01、97、98、99。品號純數字補滿 8 碼。
- **儲位代碼**（`locationKey(raw)`，TypeScript、Python、測試三處同一規則，共用測試案例檔 `tests/fixtures/inventory-rotation-locations.json`）：去空白、全形轉半形、轉大寫後
  1. 空白 → `''`（未設儲位）
  2. 日期樣 → `''`（效期或誤植條碼），任一符合：三段式 `^\d{2,4}[./-]\d{1,2}[./-]\d{1,4}$`；兩段式且第一段 2～3 碼 `^\d{2,3}[./-]\d{1,2}$`；兩段式且第一段是 2020～2039、第二段是 1～12；純數字 5 位以上。`1018-3` 不是日期
  3. 開頭正好四碼數字（`^\d{4}(?!\d)`）→ 取那四碼（`1018-3`、`1029_1` → `1018`、`1029`）
  4. 其他（`M05`、`D026`、`1W0004`、`01`）→ 原代碼，最長 20 字。這類代碼佔全公司有庫存品項約四分之一，必須各自成為一個儲位，不可併入「未設儲位」。
  - 規則 2 先於 3；`1-1050` 依規則 4（第一段只有一碼，不會被當日期）。只用「儲位1」，**儲位2 多半是效期，不可用來算進度**。
- **應盤品項**：該店 DPOS 庫存 > 0 且非排除品項。
- **進度**：分母 = 目前應盤品項 ∪ 本輪已盤但現在已無庫存的非排除品項；分子 = 其中本輪盤過的。品項歸屬儲位：現在有庫存用同步的儲位，否則用匯入檔的儲位1。所以分子永遠不大於分母。

## 1. 資料庫（DEV `supabase/workspace-dev/20261230100000_inventory_rotation_batch1(.rollback).sql`；正式區 `m9-sql/185_inventory_rotation_batch1` 四件組，只寫不套用）
沿用 1A 慣例：RLS 開、無 policy、REVOKE anon/authenticated/PUBLIC、只 GRANT service_role；函式 SECURITY DEFINER、固定 search_path、`p_actor` 第一參數、錯誤 `代碼|中文`、版本號、寫 events；可重複執行；檔頭寫清楚每支函式的參數與回傳。

權限：新增 `inventory.rotation.import`（匯入盤點明細表）。正式區不授權任何角色；DEV 給 `vue_workspace_invrot_member`。`kpi_manage` 含 import。正式區補丁的權限碼也放在 185 內。

| 表（前綴 `inventory_rotation_`） | 欄位重點 |
|---|---|
| `store_settings` | store_id PK；in_scope boolean；note；row_version；updated_*。**沒有列＝不列入輪盤**。種子依 store_code 只插入以下 46 店 in_scope=true：0002 0003 0004 0005B 0007 0008 0009B 0010 0012 0014 0015B 0017 0018 0019 0020 0021 0022B 0023B 0024B 0025 0026B 0027 0028B 0029B 0030 0031B 0032 0033B 0034 0035 0036 0037B 0038 0039 0040 0041B 0042 0043 0044B 0045 0047 0048 0050 0051 0052 0053；0011、0046、0049 插入 false 並註明原因（中南部／新竹湖口，2026-12-28 決定） |
| `stock` | PK(store_id, product_code)；product_name；unit；location_raw；location_key；qty numeric；只存 qty>0 且非排除品項 |
| `stock_syncs` | store_id PK；row_count；synced_at；run_id。每店最後一次同步 |
| `cycles` | id；store_id；cycle_no；started_on；started_by；ended_at；ended_by；end_total；end_done；note；row_version；每店只有一個 ended_at IS NULL |
| `imports` | id；session_id；version_no；kind（`initial`；`final` 保留給第二批）；is_current；file_name；file_sha256；order_no null；settled；row_count；item_count（非排除）；diff_count；net_amount；gross_amount；stock_amount；imported_by／at。每場每 kind 只有一個 is_current |
| `import_items` | import_id；product_code；PK 兩者；product_name；unit；location1；location2；location_key；diff_qty；diff_member_amount；diff_cost；unit_cost；stock_qty；stock_amount；excluded |
| `session_slots` | session_id；location_key（`''`＝未設儲位）；PK 兩者 |
| `maps` | store_id；page_no；PK 兩者；title；map_year；source；data jsonb |
| `location_links` | store_id；location_key；PK 兩者；cell_code；matched；total。DPOS 現用代碼 → 圖上號碼 |
| `milestones` | month date PK；min_pct；goal_pct；row_version。種子 2027-01～06：16/19、28/33、42/49、57/66、74/86、90/100 |

改既有表：
- `sessions` 加 `cycle_id`；`source` 允許 `import`；`order_no` 在 source='import' 時可空（檔案未結案時沒有單號）。
- `targets`：加 `outing_days_per_week` 預設 4、`daily_min_items` 600、`daily_goal_items` 700；刪 `outing_days`、`avg_items`；`target_save` 換新參數（舊簽名 DROP）。`min_items`（單場 200）、`stores_per_day`、`close_workdays` 保留。

函式（前綴 `workspace_inv_rotation_`）：
- `stock_ingest(p_run uuid, p_store_code text, p_rows jsonb)`：唯一沒有 p_actor 的寫入。單店單一交易取代：新增／更新有變的、刪掉不在清單內的；`p_rows` 空陣列一律拒絕（避免誤清空）；若筆數低於該店上次的 50% 也拒絕（`invalid|`），除非 `p_force`。找不到門市回 `{skipped:true}`。回 `{storeCode,rows,inserted,updated,deleted}`。每店約 2,500 筆，要在 8 秒內。
- `progress_summary()` → 每個列入輪盤門市 `{storeId,total,done,cycleNo,startedOn,syncedAt}`，46 店 10 萬筆要在 3 秒內。
- `store_progress(p_store_id)` → `{cycle, syncedAt, total, done, locations:[{key,total,done,lastCountedOn}]}`。
- `location_items(p_store_id, p_key)` → 商品清單 `{code,name,unit,qty,counted,countedOn}`，未盤在前。
- `scope_save(p_actor, p_store_id, p_in_scope, p_note, p_version)`（manage）。
- `restart_cycle(p_actor, p_store_id, p_cycle_id, p_note)`（manage）：`p_cycle_id` 是畫面看到的現行輪次（沒有則 null），不符回 version_conflict；存舊輪 end_total／end_done；開新輪 started_on＝台北今天。舊紀錄全部保留。
- `slots_save(p_actor, p_session_id, p_keys text[], p_version)`：只限 planned 且是本人或 manage；整組取代。
- `import_save(p_actor, p_session_id, p_version, p_meta jsonb, p_items jsonb)`：需要 import 權限；本人或 manage；plan_date ≤ 今天；status planned 或 counted（counted 且非 manage 只限第一次匯入後 7 天內）；同場新版本取代 is_current，舊版保留；同門市同單號已被別場使用回 duplicate；同一 file_sha256 已在別場使用回 duplicate。寫入後 session 變 counted、source='import'、order_no、started_at、ended_at、total_items＝全部列數、cycle_id，再重算該輪。沒有現行輪次時自動開第 1 輪（started_on＝該場 plan_date）。plan_date 早於現行輪 started_on 的場次歸到涵蓋該日期的舊輪；沒有舊輪可歸（只有第 1 輪）時把第 1 輪 started_on 往前移。
- 重算輪次：`valid_items` ＝該場非排除品項中，本輪依（plan_date、started_at、id）順序**第一次**盤到的不重複品號數。同輪較早的場次後來才匯入，也要得出正確結果。
- `milestone_save(p_actor, p_month, p_min, p_goal, p_version)`（manage）。
- `map_import(p_store_code, p_pages jsonb, p_links jsonb)`：service_role 專用，單店整組取代。
- 1A 的 `session_change` 的 `result`（人工登錄）改成只有 kpi_manage 可用（補登舊資料），已匯入的場次不可再人工登錄；其餘不變。closing 不變。

## 2. 每日同步工具 `tools/inventory-rotation-sync/`（Python，標準庫＋pyodbc）
比照 `f:/Desktop/富康程式開發/富康門市工具系統/tools/derp-training-sync/`（dpos.py、upload.py、main.py、install_task.ps1、tests、README）。
- 唯讀防護：載入 `富康門市工具系統/docs/dpos-db/tools/dpos_ro.py` 的 `check()`；路徑用 `--guard` 或環境變數可改；找不到就停止。autocommit=False、查完 ROLLBACK、READ UNCOMMITTED、NOLOCK、LOCK_TIMEOUT。查詢逐店或一次皆可，要有 TOP 上限，達上限視為錯誤（不可默默少資料）。
- 來源：`Product_Detail`（Stock_Qty、StockPosition1）× `Domain`（ID；停用 `State & 128`）× `Product`（ID、Name、單位欄先查 schema 確認）。
- 命令：`python main.py sync [--dry-run] [--store 0002]`。`--dry-run` 只印每店筆數。上傳用 `stock_ingest`，單店失敗不影響其他店，最後 exit code 非 0 並列出失敗門市；菁英網沒有的門市只計數。
- 設定檔 `%USERPROFILE%\.fukang\inventory-rotation.env`（SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY）。URL 的專案代碼不是 DEV（mjpdfpxqttbhzeimmtqr）時，必須另有 `ALLOW_PRODUCTION=1` 才上傳，否則停止。金鑰不可印出或寫 log。
- 排程腳本每天 06:50；**只寫不註冊**。`.vercelignore` 排除 `tools/inventory-rotation-sync`。

## 3. 儲位圖資料 `tools/inventory-rotation-maps/`
- 來源程式在暫存 `C:/Users/user/AppData/Local/Temp/claude/s/172705203710/scratchpad/plan/`（cmp.py 讀檔配日期、ext.py 取格子、build.py 正規化座標、door.json 門口方向），整理成可重跑的程式；來源檔在 `盤點測試檔/平面儲位圖(外盤公司)/`（git 忽略，不可提交）。
- 輸出 `tools/inventory-rotation-maps/data/<店號>.json`：`{storeCode, mapYear, tableDate, pages:[{title,h,cells:[[code,x0,y0,x1,y1]],labels:[[text,x,y]],lines:[[x0,y0,x1,y1]]}], links:[{key,cell,matched,total}]}`，寬度固定 1000。
- **links**：DPOS 現用儲位代碼 → 圖上號碼。只用非排除、有庫存、有儲位的商品：對每個代碼，看這些商品在同一次大盤商品表的貨架，取最多的。採用條件：`matched ≥ 3` 且 `matched/total ≥ 0.5`（total＝該代碼中在商品表找得到的品項）；代碼與圖上號碼相同且有任一商品吻合時，`matched ≥ 1` 也採用。同一商品在多個貨架時每個貨架各給一票。不符條件的不硬對，畫面列在「圖上還找不到位置」。商品表日期要和圖同一年度，用各店最新且超過 300 筆的表；圖年度與表年度不同要在輸出註明。
- 40 份中排除不列入輪盤的 0049（0046、0011 本來就沒有）。產出統計：每店代碼數、對到數、品項涵蓋率；南港要和 `盤點測試檔/南港店儲位更新對照表_改用外盤號碼_20261228.xlsx` 比對，差異逐一說明。
- `load.cjs`：讀 data 呼叫 `map_import`，只准 DEV（用 `tests/support/env-guard.cjs`）；菁英網沒有的門市跳過。`.vercelignore` 排除整個資料夾。

## 4. 後端 `lib/workspace/inventory-rotation/` 與 API
- `locations.ts`（locationKey、是否排除、品號正規化）、`import-parse.ts`（純函式：工作表 → 結果或錯誤）、`week.ts`（週一起算）、`kpi.ts` 改每週。欄位解析沿用 `app/api/inventory/result-analysis/route.ts` 的欄名與規則，但**不改那支檔案**；輪盤資料存在自己的表，所以舊盤點匯入、再次盤點、刪除都碰不到輪盤資料（取代舊規格的觸發器保護）。
- 解析檢查：缺欄位、多門市、多單號、門市與場次不符、品號重複、數字欄不是數字 → 拒收並用中文指出第幾列；合計列略過並與明細加總核對（差 1 元以上提醒）；未結案、沒有單號 → 只提醒。檔案上限 5 MB、5,000 列、只收 .xlsx/.xls。
- 金額：淨額＝Σ 成本欄（盤差成本）；正負盤差總金額＝Σ|成本欄|；庫存總額＝Σ 庫存額；三者都只算**非排除品項**。南港範例檔應得 291 列、非排除 287 項、淨額 1,855.67、絕對值 3,744.33、庫存額 363,144.45（2026-12-30 重算；該檔 4 項排除品項金額都是 0）。預覽另列排除了幾項。
- 新 API（同一支 route，必要時把處理函式拆到 `lib/workspace/inventory-rotation/server/*.ts`）：
  - `GET /`（overview）加：stores[].inScope、progress（summary）、weeks（該月涵蓋的每一週 KPI）、milestones、syncedAt（最舊與最新）、caps.import；sessions 加 cycleId、slotCount、plannedItems、importVersion。
  - `GET /stores/:id/progress`、`GET /stores/:id/items?key=`（`key=` 空字串代表未設儲位）、`GET /stores/:id/map`
  - `PUT /stores/:id/scope`、`POST /stores/:id/restart`、`PUT /milestones`
  - `PUT /sessions/:id/slots`
  - `POST /sessions/:id/import/preview`（multipart；不寫入）、`POST /sessions/:id/import`（multipart 同檔＋preview 回的 sha256、version、started/ended 時間；伺服器重新解析，不信任前端數字）
  - `GET /sessions/:id/import` → 目前版本摘要、有盤差的品項（依金額絕對值排序）、歷次版本。非 manage 只能看自己的場次。
- 進度與儲位圖：plan、import、manage 看得到全部列入輪盤的門市。金額只給場次本人與 manage。

### 每週 KPI（取代 1A 的月 KPI）
- 週＝週一到週日。該週可工作天＝工作天（年曆）中不在 7～9 月的天數 − 已核可支援日（全天支援但當天仍有有效場次者不扣）。
- 出盤日目標＝min(4, round(4 × 可工作天 ÷ 5))；場次目標＝出盤日目標 × 每日間數。可工作天 0 → 不計。整週都在 7～9 月 → `applicable=false`。
- 有效場次：valid_items ≥ 200 或收尾場；同店同日合併。出盤日：當天至少一場有效。
- 兩間達成率：沿用 1A 規則，以週計。
- 每日品項：分母＝出盤日（排除含收尾場的日子），分子＝這些日子所有已盤場次的 valid_items 合計（未滿 200 的場次，品項仍計入）。≥700「達目標」、≥600「達最低標準」、其他「未達標」。
- 門市完成率（以人）：責任門市中列入輪盤者 Σdone/Σtotal，與當月 milestone 比：≥goal 達目標、≥min 達最低標準、其他落後；沒有同步資料回「尚無資料」。另給全公司合計。進行中的週顯示「目前進度」。結案時效維持「尚無資料」。
- 月檢視＝列出該月涵蓋的每一週，不另算月目標。

## 5. 畫面（`vue-workspace/src/components/inventory-rotation/`）
子分頁順序：**行事曆**、**門市進度**、**KPI**、支援日、設定。沿用既有元件與樣式；桌機 1920 與手機 360 都不溢出；鍵盤可操作；狀態不只靠顏色；文字白話、台灣用語。
1. **行事曆**：每週一列，右側（手機在該週下方）顯示本週小計：「排了 x／8 場、預估 x 項、已盤 x 項」。點場次 → 選儲位、匯入、改期、取消。建議門市只列列入輪盤者，並顯示完成率；排序：直營在前，加盟在 2～3 月以前排後面，其次完成率低、久未到店。
2. **場次視窗**：「選儲位」顯示該店儲位圖或清單，可點選多個儲位，即時合計「已選 n 個儲位，約 x 項還沒盤」；少於 300 提醒「平均每間建議 300～350 項」。「匯入盤點明細表」三步：選檔與填開始／結束時間 → 預覽（門市、單號、總列數、應盤項數、排除、本輪第一次盤到、有盤差項數、盤盈虧金額、正負盤差總金額、庫存總額、各儲位、提醒）→ 確認匯入。匯入後顯示摘要與盤差清單，可重新匯入，看得到第幾版。
3. **門市進度**：上方總進度與里程碑、最後同步時間（超過 2 天標紅提醒）；門市清單每店一條進度條、最近到店日、負責人，可搜尋與篩選（未開始、進行中、已完成）。點門市進入：儲位圖（格子依進度填色並寫數字，圖上顯示 **DPOS 現用代碼**與**外盤號碼**兩個號碼）、儲位進度條清單（依未盤項數排序）、未設儲位一條、「圖上還找不到位置」的代碼；點儲位看未盤商品。沒有圖的店只顯示清單並說明。多個 DPOS 代碼對到同一格時合併計算、列出全部代碼。
4. **重新開始一輪**：只有主管看得到；確認視窗顯示目前完成率，要求輸入門市代碼才能按；說明舊紀錄保留。
5. **KPI**：每人一塊，該月各週一列；目標、實績、狀態文字；下方個人責任門市完成率與里程碑。未達兩間的日子可補原因。
6. **設定**：加「列入輪盤的門市」勾選、KPI 目標新欄位、每月里程碑。

## 6. 測試（DEV、可清除；不可殘留）
- 單元 `tests/unit/IR01/*`（改舊、加新）、整合 IR01／IR02 更新並新增 `IR04.inventory-rotation-import.spec.ts`、e2e IR03 更新成：主管設定列入輪盤與責任門市 → 灌測試庫存 → 盤點人員排場次、選儲位 → 匯入 → 進度條變化 → 重匯 → 主管重新開始一輪 → 進度歸零、舊紀錄仍在；加店長 403。
- 測試只用測試門市（ZT*／VW*），**不可清掉 0002～0004 的示範庫存與圖**。測試檔由程式產生假資料，不可用真實檔案的內容。
- 1A 現有測試因規則改變要改的，逐一說明原因；不可刪測試來過關。
- 跑 Vitest／Playwright 要 `NODE_OPTIONS=--experimental-websocket`；3002 測試站同一時間只能一個，先看是否有人在用；不可對整個 `tests/reports` grep。

## 7. 檔案界線
工作目錄有別人未提交的變更，不可還原、格式化或覆寫；只改本功能的檔案與必要的共用檔（權限碼、role-matrix、sweep-targets、README 185、.vercelignore），共用檔只加自己的行、保留原換行格式。不 commit、不 push。

## 8. 實作結果（2026-12-30；規格沒寫、實作時決定的事）
狀態：DEV 已套用、程式 2027-01-01 提交到 feature/vue-parity；正式區未套用（185 只寫好）；每日同步排程未註冊。

**資料庫**
- 函式只授權 service_role；查詢函式沒有 `p_actor`，權限由 API 檢查。匯入的項數與三個金額由資料庫依非排除品項計算。
- `stock_ingest` 多 `p_force`（略過「少於上次 50%」）；過濾後沒有資料就拒絕。
- 場次歸輪後重匯不換輪；晚匯到已結束的輪次，該輪的結束快照不回頭改。
- 「7 天限制」從第一次匯入起算；過期場次改期時，新場次帶著原本選的儲位。
- 套過 185 後不要單獨重跑 177（會蓋回舊版 `session_change`）。

**後端與畫面**
- 每週目標取「該週週日所在月份」；整週資料含鄰月日子，`workdays` 只有當月；每日品項無條件捨去。
- 「加盟排後面」＝12 月到 3 月。只有匯入權限的人仍須先被設為盤點人員。
- `stores[].ownerName`：有排程或匯入權限的人看得到各店負責人姓名。
- 子分頁：行事曆、門市進度、KPI、支援日、設定；「人工補登」只給主管，已匯入的場次不顯示。
- 多個 DPOS 代碼併成一格時，格內寫第一個代碼加「+n」。
- 上傳上限寫 5 MB，但 Vercel 請求上限約 4.5 MB，正式區接近上限的檔案可能被擋。

**測試**
- `IR03` 改成第一批完整劇本（桌機、手機各一次）：列入輪盤 → 排程／改期／取消 → 選儲位 → 匯入與重匯 → 每週 KPI → 重新開始一輪 → 店長 403 → 只有匯入／排程／KPI 單一權限的人。原本的「人工登錄 200／199」改用匯入 200／199 項驗同一個門檻。
- `tests/parity/allowlist.json` 新增 `admin-inventory-rotation-import-legacy-only`（使用者 2027-01-01 確認管理員不自動取得），並列入 `T02/parity-framework` 的待核可清單。
- 仍會失敗、與輪盤無關：`role-matrix` 的 admin 權限數（預期 258、DEV 253）；`parity/navigation` 的 admin 另有 8 個非輪盤權限碼未列白名單。
- 審查後修正（2026-12-30）：
  - 完成率沒有歷史快照，只有查本月才拿里程碑判斷是否達標；其他月份只顯示目前完成率。
  - 從沒同步過庫存的門市分母＝0（尚無資料），重新開始時結束快照留空；完成率含未同步門市時不判斷。
  - 新增「作廢匯入」（主管；`import_void`、`POST /sessions/:id/import/void`）：場次回到排定中、版本紀錄保留。同檔查重只看目前有效版本。
  - 儲位圖直向拉高 1.5 倍，每格一定寫出兩個號碼與剩幾項；沒對到 DPOS 的格子寫「盤＋號碼」。
  - 只有 KPI 權限的人拿不到門市到店紀錄；排程下拉的未列入輪盤門市只有主管看得到。
- 根目錄沒有安裝 ESLint，lint 沒有跑。
- GA 系列測試共用固定標記的資料，不可和另一個工作區同時跑（會互相清掉資料而失敗）。
