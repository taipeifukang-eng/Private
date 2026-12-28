# 各督導損益表（第一期：年度營業預算比對與定案）最終規格與設計

> 2026-12-19 定稿。來源：兩輪規格問卷（https://claude.ai/artifact/PoRhdospYrJa15XEYsQRFP）、模擬畫面（本資料夾 `supervisor-pnl-mock.html`，使用者已確認）、開發前盤點（`supervisor-pnl-research/u_db.md`、`u_fe.md`、`u_data.md`、`u_critic.md`）。
> 舊的 `supervisor-budget-plan.md`（5 碼＋送審核定狀態機）已作廢，不要參考。
> 正式區補丁 169、170 只寫不套用；套用要使用者逐次同意。DEV 用 `supabase/workspace-dev/` 遷移與 `scripts/apply-workspace-supervisor-pnl-dev.cjs`。

## 1. 用途
使用者（總部）手上有隔年各門市目標（年度目標設定網頁工具匯出的 JSON），督導會交回隔年預算管報 Excel。本模組把兩者放在同一張損益表上比對，由使用者逐店逐月點選營業額、毛利額要採用「總部」還是「督導」，產生定案版損益表，整年一次鎖定，之後再跟高層討論。

## 2. 已定案的規格（兩輪問卷）
| # | 項目 | 定案 |
|---|---|---|
| 1 | 總部目標來源 | 使用者上傳年度目標 JSON（以 `stores[].name` 簡稱為鍵）。重傳覆蓋，保留上傳紀錄 |
| 2 | 督導預算來源 | 使用者上傳督導 Excel；**瀏覽器端用 SheetJS 解析**，只上傳解析後的數字，不存原檔。解析問題列出，可在系統內補改 |
| 3 | 營業天數 | 兩邊都用總部 JSON 的天數：`adjustedMonthDays`（缺則 `monthDays`）。新店開幕當月只算開幕日之後的天數；開幕前月份不顯示該店 |
| 4 | 營收毛利率 | 營收毛利額 ÷ 營收營業額 |
| 5 | 營業毛利率 | (營收毛利額 + 一般箋×70 + 慢箋×120) ÷ (營收營業額 + 一般箋×150 + 慢箋×850) |
| 6 | 人事費用 | 系統重算：藥師人數×110,000 + 非藥師×55,000 + 行政×48,500 + 工讀×21,000（單價在統一範本可改）＋督導填的加班費＋獎金 |
| 7 | 租金 | 督導填的（房屋＋管理費）。缺漏月份**匯入時自動沿用前一個有填的月份並標「沿用」**；1 月就缺則維持缺漏 |
| 8 | 其他費用 | 統一範本：攤提 98,000、水電 20,000、電信 3,500、雜項 4,000。修繕、行銷、交際、文具先空白（顯示空白、加總視為 0）。範本可一鍵套用所有門市；個別門市可單獨改，重新套用**不覆蓋例外**，畫面標示例外 |
| 9 | 稅費 | 營收毛利額 × 稅率（範本，預設 5%） |
| 10 | 處方箋 | 第一期用督導的張數；總部處方箋目標之後才匯入（資料表預留欄位，點選 `rx` 第二期） |
| 11 | 總部活動月 | 總部毛利額 = 日均 × 天數（不加活動）；營業額照 JSON（含活動）；活動月（`nextEventRevenueTarget[m] > 0`）總部欄標「含活動」 |
| 12 | 督導營業額 | 照檔案匯入，推算來的標「推算」；空白的列缺漏，暫用總部毛利率推算並標「暫估」 |
| 13 | 一次性加項 | 毛利額公式尾端 `+數字`（王雅璇南港 5 月 +250,000、12 月 +300,000）計入督導毛利額，另列「一次性加項」一列 |
| 14 | 點選定案 | 營業額、毛利額**分開**逐店逐月點選 `hq`／`sup`；點區小計＝整區；季／年檢視點一格＝該期各月；批次整區全採總部／督導、清除；批次範圍「目前期間／全年」 |
| 15 | 鎖定 | 整年一次鎖定（全部門市、12 個月）；鎖定前列出未點選格提醒（可仍鎖定，未點選格以督導值定案）。鎖定後所有寫入拒絕（409）。只有管理碼持有人能解鎖，需填原因；每次鎖定存一份完整定案快照 |
| 16 | 權限 | 兩個碼，**不讓管理員自動通過**（仿總務 `dbHas`，見 `lib/workspace/general-affairs/access.ts`）：`organization.supervisor_pnl.view`（看、匯出）、`organization.supervisor_pnl.manage`（上傳、補改、範本、點選、鎖定、解鎖；含檢視）。正式區不授權任何角色，使用者自己勾；DEV 遷移可授權給 DEV 測試角色 |
| 17 | 督導分組 | 依菁英網 `store_managers`（`role_type='supervisor'`，只算職稱含「督導」者，與督導指派頁一致，經理等管理職不分組；同店多位取主責督導 is_primary，沒有主責再取最早 created_at）即時取得；沒有督導的門市放「未指派」區。整年同一督導。鎖定快照保存當時的督導名稱 |
| 18 | 門市範圍 | `stores.is_active = true` 且 `store_code <> '0000'`；加盟店照列（若 JSON 與 Excel 都沒有該店，就不顯示）。只顯示「JSON 或督導資料至少有一邊」的門市 |
| 19 | 督導重交 | 新版覆蓋該督導檔內門市的督導資料；舊版解析結果存在上傳紀錄（可查前後差）；已點選不動，但若被點選為 `sup` 的格子數字變了，標「督導數字已變更」 |
| 20 | 匯出 | Excel：每月一張＋年度彙總（＋可選各季），可選對照版或定案版，格式與畫面一致 |
| 21 | 千鎂 | ＝芊美（別名對照預設寫入；對照表可在畫面維護，存 DB 下次重用） |

## 3. 資料表（全部 RLS 開、無 policy、REVOKE PUBLIC/anon/authenticated、只 GRANT service_role；登記 `tests/support/sweep-targets.cjs`）
1. `supervisor_pnl_years`：`year int PK`、`locked boolean default false`、`locked_at`、`locked_by uuid`、`row_version int not null default 1`（每次點選／覆寫／範本／匯入都 +1，用於樂觀鎖）、`hq_source jsonb`（檔名、exportDate、上傳者、時間）、`updated_at`、`updated_by`。
2. `supervisor_pnl_template`：`year int PK`、`values jsonb`（`amortization, utilities, telecom, misc, tax_rate, unit_pharmacist, unit_staff, unit_admin, unit_parttime`；`repair, marketing, entertainment, stationery` 為 null）、`updated_at/by`。
3. `supervisor_pnl_store_months`：PK `(year, store_id, month)`；
   - `hq jsonb`：`{daily_gp, revenue_json, days, gross_margin_pct, event_revenue, opening_date, is_new}`（存原值，計算在 TS）
   - `sup jsonb`：`{supervisor_label, daily_gp, gp_file, file_days, one_off, revenue_file, revenue_source('file'|'derived'|'estimated'), implied_margin, rx_general, rx_chronic, hc_pharmacist, hc_staff, hc_admin, hc_parttime, overtime, bonus, rent_house, rent_other, rent_source('file'|'carried'|'missing'), repair, marketing, entertainment, stationery, issues: string[]}`
   - `manual jsonb`：使用者在系統內補改的督導欄值（覆蓋 `sup` 同名鍵；重交時保留並標示）
   - `fixed_override jsonb`：範本科目的門市例外（`amortization` 等）
   - `pick_revenue text check in ('hq','sup')`、`pick_gp text`、`pick_rx text`（第二期）
   - `sup_changed_after_pick boolean default false`、`updated_at/by`
4. `supervisor_pnl_uploads`：`id uuid PK`、`year`、`kind ('hq_json'|'sup_excel')`、`supervisor_label text`、`file_name`、`uploaded_by`、`uploaded_at`、`summary jsonb`（門市數、問題數）、`parsed jsonb`（該次解析結果，供查歷史與前後差）。
5. `supervisor_pnl_locks`：`id uuid PK`、`year`、`action ('lock'|'unlock')`、`reason text`（unlock 必填）、`actor`、`at`、`snapshot jsonb`（lock 時：每店每月定案損益全部科目＋督導名稱＋範本值）。
6. `supervisor_pnl_store_aliases`：`alias text PK`、`store_id uuid`、`created_by/at`。預設種子：`千鎂 → 芊美 的 store_id`（以 short_name 查，查不到不插）。

寫入一律走 SECURITY DEFINER RPC（`SET search_path TO 'public','pg_temp'`、`p_actor uuid` 第一參數、`p_expected_version` 比對、`RAISE EXCEPTION 'WORKSPACE_CONFLICT'/'WORKSPACE_LOCKED'/'WORKSPACE_INVALID'`），範本為 164 `workspace_save_monthly_transport_pending`：
- `workspace_supervisor_pnl_import_hq(p_actor, p_year, p_file jsonb, p_rows jsonb)`：整批 upsert `hq`，寫 uploads；不動 sup/pick。
- `workspace_supervisor_pnl_import_sup(p_actor, p_year, p_label, p_file jsonb, p_rows jsonb)`：upsert 檔內門市的 `sup`；若 `pick_* = 'sup'` 且相關值改變 → `sup_changed_after_pick = true`；寫 uploads（含 parsed）。
- `workspace_supervisor_pnl_save(p_actor, p_year, p_expected_version, p_ops jsonb)`：一次處理多筆 `{type:'pick'|'manual'|'fixed_override', store_id, month, key, value}`；點選會清 `sup_changed_after_pick`。
- `workspace_supervisor_pnl_template(p_actor, p_year, p_expected_version, p_values jsonb)`。
- `workspace_supervisor_pnl_lock(p_actor, p_year, p_expected_version, p_snapshot jsonb)`、`workspace_supervisor_pnl_unlock(p_actor, p_year, p_reason text)`。
- `workspace_supervisor_pnl_alias(p_actor, p_alias, p_store_id)`。
全部在 year 已鎖定時（unlock 除外）拒絕。正式區 statement_timeout 8 秒：單次 RPC 處理 ≤ 1 年 × 60 店 × 12 月，用集合式 INSERT … SELECT FROM jsonb_to_recordset，不得逐列迴圈呼叫。

補丁：`169_supervisor_pnl_permissions.sql`（只建兩個碼、不授權）、`170_supervisor_pnl_tables.sql`（表＋RPC＋別名種子），各附 `.precheck.readonly.sql`、`.rollback.sql`、`.verify.sql`，README 登記「DEV 已套用；正式區未套用」。DEV 遷移時間戳從 `20261219100000` 起。

## 4. 計算（純函式 `lib/workspace/supervisor-pnl/`，前後端與 Vitest 共用，Vue 以相對路徑 `../../../lib/workspace/...` 匯入）
符號：D = 當月營業天數（JSON `adjustedMonthDays[m]`，缺則 `monthDays[m]`；開幕月 = D × (當月日曆天數 − 開幕日 + 1) ÷ 當月日曆天數，四捨五入到 0.5）；`mt` 日均毛利；`R` 月營業額；`gm` 毛利率/100；`md` JSON 天數。
- **總部**：毛利額 = `mt × D`；營業額 = `mt × D ÷ gm + (R − mt × md ÷ gm)`（D = md 時恰為 R）；活動旗標 = `nextEventRevenueTarget[m] > 0`。總部欄只顯示：營收營業額、營收毛利額、營收毛利率、營業天數、日均毛利，其餘空白。
- **督導**（先套 `manual` 覆蓋）：
  - 日均：第 7 列數字 → 第 1 列數字（蔡佳妤）→ 第 7 列文字 `/日均\s*([\d,]+)/` → 第 8 列 ÷ 檔內天數。檔內天數：第 8 列公式乘數 → C1（王秉翔）→ 日曆天數。
  - 毛利額 = 日均 × D + 一次性加項（第 8 列公式尾端 `+數字`）。
  - **只填整月毛利額**（沒有任何日均來源：第 7 列數字、第 1 列數字、第 7 列文字都沒有，解析器標 `GP_ONLY`）：督導毛利額直接用檔內整月毛利額 `gp_file`（已含一次性加項），**不再除以檔內天數再乘 D**（東科、遠東 D 為 15～22 天、怡仁 26～28 天，舊算法會把數字縮到約 65%）。有日均來源者維持「日均 × D ＋ 一次性加項」。系統內補改語意不變（補改日均即視為有日均來源；補改 `gp_file` 優先；補改 `revenue_file` 為當月絕對值）。單店單月「日均毛利」顯示 =（毛利額 − 一次性加項）÷ D。
  - 營業額：第 4 列數字 → 有日均來源的店月依天數比例 `revenue_file × D ÷ file_days`（只填整月毛利額的店月不縮放，直接用檔內整月營業額；其推算 derived＝未縮放整月毛利額 ÷ 隱含毛利率，暫估 estimated＝未縮放整月毛利額 ÷ 總部 gm）（`revenue_source` 依公式判斷：寫死數字＝file，`/x%`、`/0.33`、`*2.96`、`/C3` 等＝derived，記 implied_margin）；第 4 列空、第 3 列有毛利率 → 毛利額 ÷ 毛利率（derived）；都沒有 → 毛利額 ÷ 總部 gm（estimated，問題 REVENUE_MISSING）。
- 人事 = Σ人數×單價 + 加班 + 獎金；租金 = 房屋 + 管理費；其他 = 範本（或例外）攤提＋水電＋電信＋雜項＋修繕＋行銷＋交際＋文具。
- 處方箋張數先各自四捨五入成整數（督導 Excel 常是公式算出的小數，原始值照存）；健保點值 = 一般×150 + 慢×850；健保毛利 = 一般×70 + 慢×120；營業收入合計 = 營業額 + 健保點值；營業毛利 = 毛利額 + 健保毛利。
- 營業費用 = 人事＋租金＋其他；費用率 = 營業費用 ÷ 營業收入合計；營業淨利 = 營業毛利 − 營業費用；淨利率 = 淨利 ÷ 營業收入合計；稅 = 毛利額 × 稅率；稅後 = 淨利 − 稅。
- **定案欄**：營業額、毛利額依 pick（未點選＝督導值，標未定）；其餘同督導。
- 季／年：金額相加、比率重算、天數相加、日均 = 毛利額 ÷ 天數。區小計、全區合計同理。
- 科目列順序與樣式照模擬頁 `AC` 陣列，另加「一次性加項」列（毛利額下方）。

## 5. Excel 解析器（`lib/workspace/supervisor-pnl/excel-parse.ts`，輸入 SheetJS workbook，輸出 `{supervisorLabel, year, stores:[{rawName, matchedStoreId|null, months:{1..12: SupMonth}}], issues:[{code, level:'block'|'warn'|'info', sheet, cell, store, month, message}]}`）
- 只認工作表名（trim 後）`^${year}(0[1-9]|1[0-2])管報$`；其他表略過。A1 標題年月必須與工作表一致，否則 `SHEET_YEAR_MISMATCH`（block，整檔拒收：王郁捷）。
- 店欄：第 2 列有文字且 ≠「合計」的欄（C 起至 M），不寫死 C～L（葉宸延 202702 右移；王郁捷合計在 L）。沒有店名的欄略過。
- 讀快取值（SheetJS 預設）；公式字串（`cell.f`）用來判斷來源與一次性加項；`cell.t==='e'` → `ERROR_CELL`。
- **依標籤找列（不用固定列號）**：每張月表先依範本順序逐項往下找，每一項從「上一個找到的列的下一列」開始，用各項自己的標籤規則比對 A|B 兩欄文字，最多往後找 15 列；之後所有讀值、問題訊息的儲存格位置都用檔案實際列號。
  - 容易混淆的列：「門市毛利」不可抓到「門市毛利率」「門市淨毛利率」；「藥師-人數」「非藥師-人數」「行政-人數」「工讀生-人數」要含「人數」，不會抓到下方薪資單價列；「非藥師」不被「藥師」規則搶走。
  - 第 4 列＝「銷貨收入-門市」（舊範本退而求其次抓「銷貨收入」）；第 3 列＝第 4 列正上方的「營業收入／銷貨收入」標題列（毛利率備援，找不到當空）；第 7 列＝第 4 列與第 8 列之間含「營業毛利／日均」且不含「率」的列（選用）。
  - 必要列（第 2、4、8、18、19、22～25、31、32、35、36 列）找不到 → `LABEL_MISMATCH`（block，訊息指出找不到哪一項，整張表不讀）；選用列（第 7、41～44 列）找不到 → `LABEL_MISMATCH`（warn，該列略過）。
  - 只要有任何一項的實際列號與範本不同（督導多插或刪掉列），每張表報一次 `ROW_SHIFTED`（info）；被略過、不在範本裡的額外列不逐列報。
- 門市比對（`store-match.ts`）：別名表 → 精確 short_name → 去 3 碼數字前綴與尾端單一「店」→ store_name 包含；比不到 `STORE_UNMAPPED`（block，可在畫面指定並存別名）；同店出現在兩份不同督導檔：以 store_managers 的督導為準，另一份該店略過並 `STORE_DUPLICATE`（warn）。
- 租金缺漏：依月份順序沿用前一個有填的月份，`rent_source='carried'`，問題 `RENT_CARRIED`（info）；`RENT_JUMP`（≥3 倍，warn）。
- 問題代碼至少包含 `u_data.md` 第 (3) 節的 24 種。
- 驗收：用 `督導2027管報/` 8 份真檔（讀取路徑寫在測試裡，檔案不存在則 skip）各寫案例：王郁捷整檔拒收、葉宸延 202702 位移、蔡佳妤第 1 列日均、王秉翔 C1 天數與空欄略過、王雅璇一次性加項與 7 月 30 天、藍喬怡代碼前綴與租金沿用、郭穎榛外部連結、南港重複、千鎂→芊美。

JSON 解析（`hq-json-parse.ts`）：`stores[]` → `{name, daily[12], revenue[12], days[12], gm, event[12], openingDateTW}`；`openingDate` +8 小時換台灣日期；不用 `nextProfit` 等欄。

## 6. API（`app/api/workspace/supervisor-pnl/[[...path]]/route.ts`，照 `roster-preview/route.ts` 寫法：`context`、`checkOrigin`、`WorkspaceError`、`respond/failed`、手寫驗證；權限用 strict `ctx.permissions.has`）
- `GET ?year=2027`（view）→ `{year, locked, lockedAt, lockedBy, version, template, stores:[{id, code, shortName, name, supervisorId, supervisorName, openingDate}], rows:[store_months], uploads:[不含 parsed], locks:[不含 snapshot], aliases, caps:{manage}}`
- `GET /uploads/:id`（view）→ 含 parsed，用於前後差。`GET /locks/:id`（view）→ 含 snapshot。
- `POST /hq`、`POST /sup`、`PUT /save`、`PUT /template`、`POST /lock`、`POST /unlock`、`POST /alias`（manage）。鎖定時 server 端用同一套計算函式重算快照，不信任前端。
- session capability：`supervisorPnl`（view 或 manage）、`supervisorPnlManage`；兩者列入 role-matrix 的 `NOT_GRANTED_BY_DESIGN`。

## 7. 前端（Vue 頁 `vue-workspace/src/pages/SupervisorPnl.vue` 等，kind `supervisor-pnl`，選單「組織與門市 → 各督導損益表」，href `/admin/supervisor-pnl`）
照模擬頁：年度、範圍（全區／各督導區）、期間（月／季／年）、檢視（對照＋點選／定案版）、差異欄、字級、滿版檢視（Esc 退出）、表格高度撐滿、sticky 科目欄與兩列表頭；點選互動與批次、定案進度；分頁「損益表」「匯入」「統一費用範本」「上傳與鎖定紀錄」。標示：推算、暫估、沿用、含活動、例外、督導數字已變更、未定案（灰斜體）。
- 匯入頁：選 JSON／選督導 Excel（可多檔）→ 前端解析 → 預覽問題清單（block 未解決不能送出）、未對應門市下拉指定 → 送出。
- 沒有 manage 碼：唯讀，不顯示匯入／範本／點選／鎖定。
- 鎖定後：全部唯讀，只顯示「解鎖」（需原因）。
- 桌機 1920／1440 與手機 390 都要能用（手機可只看單店縱向卡片或橫向捲動）。
- 匯出 Excel：前端用 `vue-workspace/src/lib/xlsx.ts`。

## 8. 登錄與測試
- 改動檔清單見 `supervisor-pnl-research/u_critic.md` 第二節（page-kinds、page-meta、workspace-pages、stores.ts、session route、navigation、legacy-routes＋NO_LEGACY_REASON、parity allowlist only-native、role-matrix fixture）。導覽項的顯示要用 strict 判斷（仿總務 nav flags），不能讓管理員看到。
- 測試：unit（解析器 8 檔驗收、計算、比對、補丁靜態檢查）、integration（RPC：匯入、點選、樂觀鎖、鎖定拒寫、解鎖、別名；保留年份 2099、測後清除）、e2e（多角色：manage 者匯入→點選→鎖定→解鎖；view 者唯讀；admin 無碼看不到選單且 API 403；1440 與 390）。
- 工作區有其他未提交修改（`tests/parity/allowlist.json`、`hooks/useNavbarPermissions.ts` 等），只能最小差異疊加，不可整檔覆寫，不可 commit。

## 9. 修正：點選改為毛利額與營收毛利率，營業額反推（2026-12-20 兩輪問卷定案，取代第 2 節第 14 點的營業額點選與批次點選、第 4 節定案欄的營業額算法）

### 9.1 點選
- 可點選的只有兩項：**營收毛利額**（`pick_gp`）與**營收毛利率**（沿用資料庫欄位 `pick_revenue`，意思改為「營收毛利率採用哪一邊」；不改資料庫、正式區不套補丁）。API 的點選項目名稱改為 `margin`（對應 `pick_revenue`），不再接受 `revenue`；`gp` 不變。
- 營收營業額**不能點**，一律反推。對照版營業額列照舊並排顯示督導、總部兩邊數字，但不可點。
- **移除**整區、季、年的整批點選按鈕（全採總部／督導、清除、範圍目前期間／全年），也移除點區小計＝整區的點選。單店欄的點選保留：月檢視點一格＝該店月；季、年檢視點單店的一格＝該店該期各月（照現行）。
- 某一邊沒有可用的毛利率（`null`、`≤ 0`，例如督導沒資料、督導營業額為 0、總部 JSON 毛利率 ≤ 0），那一邊的毛利率格不能點，顯示「—」。
- 督導重交後提醒（`sup_changed_after_pick`）沿用原本 `pick_revenue` 的判斷欄位（營業額與毛利額相關欄位），剛好就是毛利率會變的情況，不用改。

### 9.2 兩邊的毛利率
- **總部毛利率** = JSON 設定的毛利率 `hq.gross_margin_pct ÷ 100`（不含活動，例如惠國 34%）。對照版總部欄的「營收毛利率」格顯示這個數字。總部欄的營業額、毛利額照舊。
- **督導毛利率** = 畫面上督導欄的毛利率 =「督導毛利額（含一次性加項）÷ 督導營業額」（督導營業額是推算或暫估的，毛利率格同樣加註「推算」「暫估」）。
- 用完整精確度計算，畫面顯示到小數點後 2 位。
- 多店或多月的彙總欄（區小計、季、年）中，可點選用的毛利率顯示為「Σ毛利額 ÷ Σ(各店月毛利額 ÷ 各自毛利率)」；督導欄即 Σ毛利額 ÷ Σ營業額。

### 9.3 活動加成 E（每店每月，從 JSON 讀）
- 只有活動月（`hq.event_revenue > 0`）才有：`E = hq.revenue_json − hq.daily_gp × hq.days ÷ (hq.gross_margin_pct ÷ 100)`；不依營業天數縮放（與 `hqRevenue` 的殘差相同）。非活動月 E = 0；JSON 毛利率 ≤ 0 時 E = 0。
- 例：惠國 4 月 382,941、12 月 384,118；南港 4 月 488,190、11 月 588,190。每家店的金額不同，都從該店該月的 JSON 值計算。

### 9.4 定案（final）的營業額
- 採用毛利額 G：`pick_gp`；未點選時督導有資料用督導，沒有用總部（照舊）。
- 採用毛利率 M：`pick_revenue`；未點選時督導有可用毛利率用督導，否則用總部。點選的那一邊之後變成沒有可用毛利率（例如督導重交後營業額變 0）時，改用另一邊並視為未定案（灰斜體）。
- **兩項都採總部**（含未點選但兩邊都落到總部）：營業額 = 總部營業額目標 `hqRevenue(hq, D)`（等於 JSON 目標，含活動；營業天數縮放照舊）。
- 其他組合：營業額 = `round(G ÷ M + E)`，四捨五入到元。兩邊都沒有可用毛利率：營業額 0。
- 稅、營業毛利率（含處方箋）、其餘科目都用反推後的營業額計算（照現行 `fillLine`）。
- 驗收數字（惠國店，D = 天數）：
  - 4 月，毛利額督導 660,000 ＋ 毛利率總部 34%：660,000 ÷ 0.34 ＋ 382,941.18 = **2,324,118**
  - 4 月，兩項都採總部：**2,280,000**
  - 4 月，毛利額總部 645,000 ＋ 毛利率督導 33%：645,000 ÷ 0.33 ＋ 382,941.18 = **2,337,487**
  - 4 月，兩項都採督導：2,000,000 ＋ 382,941.18 = **2,382,941**
  - 1 月，兩項都採總部：**1,820,000**（不是 1,823,529）
  - 1 月，毛利額督導 635,500 ＋ 毛利率總部 34%：**1,869,118**

### 9.5 畫面
- 對照版：營業額列下方新增一列「採用後營業額（反推）」，每店督導、總部兩欄合併顯示定案營業額；活動月且不是兩項都採總部時，加註「含活動 +382,941」（E 四捨五入到元）。區小計欄顯示加總。未定案（任一項未點選）用灰斜體。
- 可點選的列改為「營收毛利額」「營收毛利率」，點選提示文字跟著改。
- 定案版：營業額標「反推」；兩項都採總部時標「總部目標」。
- 定案進度、未點選清單、鎖定前提醒：項目改為毛利額、毛利率。
- 鎖定快照與匯出 Excel：記錄 `pick_margin`（值取自 `pick_revenue`）、`pick_gp` 與定案營業額；舊快照照原樣顯示，不轉換。

## 10. 圖表分頁：督導圓餅圖（2026-12-23 問卷定案）
- 新分頁「圖表」：營業額、毛利、淨利三張圓餅＋數字表，月／季／年可切、預設全年，可下載 PNG。
- 口徑含健保：營業收入合計（`opRevenue`）、營業毛利合計（`opGp`）、營業淨利（`net`，稅前）。
- 範圍選全區時每片是一個督導區，選某督導區時每片是一家門市；圖上同時標百分比與金額。
- 淨利為負的不畫入圓餅，用紅字列在圓餅下方並寫金額；百分比為「占獲利合計」。
- 已鎖定：讀最近一次鎖定的快照（`GET /locks/:id`），鎖定後督導換區不影響。未鎖定：只有 manage 看得到預覽並標「尚未鎖定」，view 只看到「尚未鎖定」說明（畫面層級的限制；view 原本就能在損益表看到數字）。
- 顏色與順序固定依全年營業額由大到小，切換期間不變色。計算在 `vue-workspace/src/lib/supervisor-pnl-chart.ts`，不新增權限、不改 API 與資料庫。
- 2026-12-27 追加第二排四張「營收與健保分開看」：營收營業額（`revenue`）、營收毛利額（`gp`）、健保營業額（`nhPoints`）、健保毛利額（`nhGp`）。營收＋健保＝第一排的營業額／毛利；數字表與下載圖同步增加。快照原本就有這四項，已鎖定年度也適用。
- 2026-12-27 數字表與下載圖在「淨利／占獲利」之後加三欄：營業毛利率（`opGp ÷ opRevenue`）、營業費用率（`(opGp − net) ÷ opRevenue`）、淨利率（`net ÷ opRevenue`）；合計列用合計金額重算，營業額不大於 0 顯示「—」。下載圖寬度改為 2240。
