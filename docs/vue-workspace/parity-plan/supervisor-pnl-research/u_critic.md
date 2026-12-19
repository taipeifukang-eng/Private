【補查結論】三路盤點大致可靠，但有 5 個會讓開發卡住或做錯的缺口。本次只讀檔，沒有連資料庫，也沒有改任何檔案。

一、既有規劃書與本任務衝突（最大缺口）
- 工作區未追蹤的 docs/vue-workspace/parity-plan/supervisor-budget-plan.md（344 行）是舊版規劃，範圍是「督導填報加送審核定」，與本任務不同。
  - 它有 5 個權限碼 supervisor_pnl.budget.view_own／view_all／edit／approve／manage，第 238-250 行。
  - 它有 draft／submitted／approved 狀態機、budget_area_plans／budget_area_assignments 等表、以及 supervisor-budget/ 下多支 API，第 191-306 行。
  - 本任務要的是「單一權限碼、上傳比對、整年鎖定」。
- 盤點三路都把它當起點，但沒有指出兩者衝突。開發前要先決定：
  - 這份規劃書是作廢，還是縮成第一期？
  - 權限碼是 1 個，還是沿用 5 碼中的 view 加 manage？
  - 它的「督導歸屬年度快照」與「不用 assignSupervisorsToStores，改取 store_managers 的 is_primary 主責」兩項決定，本任務應沿用。

二、導覽 href 與 Vue 頁面掛載路徑（DB 路與 FE 路建議不一致，已查證）
- 掛載機制：
  - Vue 是 hash SPA，網址形式為 /workspace/index.html#/open/<kind>。
  - 不需要 app/ 下的 page.tsx。
  - 該網址由 lib/workspace/legacy-menu.ts:54 的 newHrefForKind 產生。
  - 該函式只作用於 LEGACY_HREF_KIND 內登錄的舊路徑。
- navigation.ts 的 item(label, href, codes, kind) 所有現有項目都用「舊版路徑」當 href，例如 "/admin/stores"（約第 76-100 行）。
- 新頁沒有舊版路徑。建議：
  - href 填 "/admin/supervisor-pnl"，kind 填 "supervisor-pnl"，與 DB 路建議一致。
  - 這個 href 只是 Vue 內部識別鍵，在舊 Next 站不會有頁面，所以不要加進 LEGACY_HREF_KIND。
  - 不要照 FE 路說的填 #/open 網址，那會與其他項目的慣例不一致。
- 驗證：navigation-map 的 parity 比對會把它視為 only-native。tests/parity/allowlist.json 要新增一筆，格式照現有 only-native 條目：mechanism=navigation、kind=only-native、key=/admin/supervisor-pnl。
- LEGACY_ROUTE_MAP 與 NO_LEGACY_REASON 要成對補（tests/unit/M9-F01S/legacy-routes.test.ts:30-37）。
  - 第 36 行要求 NO_LEGACY_REASON 的鍵集合「剛好等於」所有 null 的 kind，不能多也不能少。
  - 原因文字長度要大於 5。
- 需改動的檔（比盤點多列出核對過的）：
  - lib/workspace/page-kinds.ts
  - vue-workspace/src/workspace-page-meta.ts（約第 93 行 pharmacists 旁）
  - vue-workspace/src/workspace-pages.ts（約第 208 行）
  - vue-workspace/src/stores.ts（約第 25 行 capabilities 型別）
  - app/api/workspace/session/route.ts（約第 99 行）
  - lib/workspace/navigation.ts（「組織與門市」群組）
  - lib/workspace/legacy-routes.ts
  - tests/parity/allowlist.json
  - tests/fixtures/role-matrix.json

三、權限碼在 DEV 能不能測（流程缺口）
- 專案沒有 TS 權限碼常數檔。權限碼只存在於資料庫 permissions 表，加上 API 與 session 內的字串。
- DEV 要能測，必須：
  1. 在 supabase/workspace-dev/ 寫遷移，插入 permissions 並授權給 admin 角色。範本是 20261217100000_roster_preview_permission.sql。
  2. 用 scripts/apply-workspace-*-dev.cjs 套用。
- 注意，admin 帳號即使沒授權，ctx.has 也會因 isAdmin 通過（lib/workspace/permission-semantics.ts:39-65）。
  - isAdmin 的條件是 profiles.role==='admin'，或持有 ADMIN_LIKE_ROLE_CODES 之一。
  - ADMIN_LIKE_ROLE_CODES 包含 admin／system_admin／full_admin／owner／dev_full_admin 等。
  - 因此「只給使用者與指定高層」做不到。所有管理員類角色都會通過 ctx.has 和 ctx.isAdmin。
- 若要真的只有使用者能看、能解鎖，需要另一套判斷：
  - 方案 A：API 與 session 都改用 ctx.permissions.has(碼)，不走 isAdmin 保底。
    - session 的 capability 也要用同一判斷，否則管理員選單會顯示但 API 回 403。
    - 前端選單的 allowed 在 navigation.ts 內用的是 has()，同樣會讓管理員看到。需另寫判斷或接受管理員可見、API 擋。
  - 方案 B：解鎖用 user id 白名單，存設定表或環境變數。
- 這是需要使用者決定的規格題，不是實作細節。
- role-matrix 的 capabilities 是 toEqual 全等（tests/integration/role-matrix.spec.ts:45）。新增 supervisorPnl 鍵會讓所有帳號比對失敗，必須全部補上。
  - admin 帳號有一個檢查：除 NOT_GRANTED_BY_DESIGN 外所有 capability 必須為 true（第 52 行）。
  - 因此若用方案 A，admin 的 supervisorPnl 為 false，必須把它列入 NOT_GRANTED_BY_DESIGN，否則 admin 帳號測試會失敗。
- e2e 的有權限角色要自建臨時角色。代碼不可與 role-matrix／roles 撞名（記憶有記錄）。

四、store_managers.is_active 不存在，且 JSON 門市識別缺口
- 基線 schema 中 store_managers 沒有 is_active 欄（盤點屬實；我在基線檔中只找到 stores.is_active，第 1777 行）。
- 查 store_managers 時只取 role_type='supervisor' 加 is_primary。stores 側過濾 is_active=true 且 store_code<>'0000'。
- 總部是 store_code '0000'（正式區）。
- JSON 只有門市簡稱 name，沒有 store_code，對應 stores.short_name。
  - 專案現有查 short_name 的範例：lib/workspace/modules.ts:50、lib/workspace/activity-view.ts:57。
  - 目前沒有任何現成的簡稱比對函式，要新寫純函式，輸入 stores 清單與名稱，輸出對應與未對應清單。
  - 比對順序：精確等於 short_name，其次去 3 碼前綴與尾端單一個「店」，最後是 store_name 包含。
  - 未對應的項目（千鎂、新店店）由使用者在畫面上指定，對照結果要存進資料庫，下次上傳重用。
  - 我沒連資料庫，所以 short_name 實值無法驗證。
- 簡稱可能在 DB 中重複或為 null，比對函式要處理。

五、Excel 每份檔的特例規則（data 路已非常細，補上漏掉的決策與實作缺口）
- 解析規則要以「第 2 列店名」為準，不要寫死 C～L。已知特例：
  - 王郁捷檔：整份是 2026 年實績，要整檔拒收。合計欄在 L，202610 的合計在 N。
  - 葉宸延 202702 整排右移。
  - 王秉翔工作表名有尾端空白。
  - 藍喬怡店名帶 3 碼前綴。
  - 蔡佳妤的日均放在第 1 列。
  - 南港在王雅璇與郭穎榛兩份檔都有。
  - 郭穎榛有外部連結公式（讀快取值）。
- 規則優先序要寫成可單元測試的表，否則兩位開發者會各自解讀。
- 盤點沒回答、需要使用者拍板的點：
  - 兩種毛利率的營收口徑：各檔營收是以假設毛利率反推（/28%、×2.96 等），與總部「營收毛利率 = 毛利額 / 營業額」直接比較會失真。
  - 要不要在畫面標示「營收為推算值」。
  - 王雅璇南港一次性加項（+250000、+300000）是否計入毛利額。
  - 活動月的營業額加成是否同步加進毛利額。
  - 葉宸延漏交建恭、正言與千鎂對應。
  - 南港歸屬哪位督導（建議跟 store_managers 的 is_primary 走）。
  - 租金缺漏（藍喬怡、葉宸延）是否一鍵沿用前一月。
- 上傳大小：
  - 8 份檔 × 12 張月表，單檔可能超過 4MB（那是照片附件限制，非 route handler 限制）。
  - Vercel 函式請求本體約 4.5MB 上限。
  - 建議前端用 vue-workspace/src/lib/xlsx.ts 的 loadXlsx 解析成 JSON，再上傳結構化資料。解析純函式放 lib/，前後端與 Vitest 共用。
  - 缺點是「重交保留歷史版本」就只保存解析後的資料，不保存原檔。若要保存原檔需另設儲存，要與使用者確認。
- 讀快取值：SheetJS 0.18.5 預設就是讀快取值，用 cell.t==='e' 判斷錯誤格。
- 注意 data 路實測「輸入列沒有錯誤格」，與原本研讀報告說的 161 個錯誤格不同。原本報告的數字不可信，以 data 路實測為準，但錯誤格檢查仍要保留。

六、其他補充
- 補丁號 169 起：權限碼（169）與資料表／RPC（170）拆開，範本是 162 與 164。DEV 時間戳從 20261219100000 起。
- 本任務的「整年鎖定、解鎖保留每次版本、版本覆蓋」都應是 SECURITY DEFINER 的 RPC，並做版本比對。範本是 164 的 workspace_save_monthly_transport_pending。
- 正式區 authenticator statement_timeout 8 秒（補丁 165 的教訓）：
  - 8 位督導 × 12 月 × 約 58 店 × 約 50 科目 ≈ 35 萬格。
  - 套用範本到所有門市與整年鎖定不可用單次逐格寫入。
  - 要用批次 INSERT，或每月一批。
  - 資料表設計建議用「門市 × 月 × 科目」的長表，或「門市 × 月」一列加 jsonb 科目欄。後者較省行數且利於整列版本化。需在規格中決定。
- sweep：新表要登記到 tests/support/sweep-targets.cjs。
- 現有工作區未提交修改的檔（hooks/useNavbarPermissions.ts、tests/parity/allowlist.json 等）不要覆寫，只在其上疊加。其中 tests/parity/allowlist.json 本身已有未提交修改，加條目時要看清現狀。

## 建議
- 開工前先請使用者決定 supervisor-budget-plan.md 的去留：本任務是單碼加上傳比對加整年鎖定，與該規劃書的 5 碼加送審核定狀態機不同。建議在問卷第一題處理，並沿用它『用 store_managers.is_primary 主責督導存年度快照、不用 assignSupervisorsToStores』這一項。
- 權限題要列進問卷：『只有使用者能看／解鎖』在現有 ctx.has／isAdmin 機制下做不到，因為所有 admin 類角色自動通過。選項：A 用 ctx.permissions.has(碼) 取代 isAdmin 保底（session capability、navigation allowed、API 三處要一致，role-matrix 要把 supervisorPnl 列入 NOT_GRANTED_BY_DESIGN）；B 解鎖另設 user id 白名單。建議 A 加 B：看用 A，解鎖用白名單。
- 導覽項照 pharmacists 寫法：item('各督導損益表','/admin/supervisor-pnl',[碼],'supervisor-pnl')，href 只是鍵，不進 LEGACY_HREF_KIND；legacy-routes.ts 填 null 並補 NO_LEGACY_REASON（鍵集合要剛好等於所有 null 的 kind）；allowlist.json 加 only-native 條目，key 為 /admin/supervisor-pnl。
- 一次改完這些檔再跑單元測試：page-kinds.ts、workspace-page-meta.ts、workspace-pages.ts、stores.ts、session/route.ts、navigation.ts、legacy-routes.ts、allowlist.json、tests/fixtures/role-matrix.json（所有帳號補 supervisorPnl）。跑 tests/unit/M9-F01S/legacy-routes.test.ts、T02、T03、T01 與 role-matrix.spec.ts。
- DEV 先寫 supabase/workspace-dev 遷移（插入 permissions 加授權 admin 角色）與 apply 腳本，才能在 DEV 測；正式區補丁 169 只建碼不授權。DEV 與正式區檔案要分開，不能把授權 admin 那段帶進正式區。
- Excel 解析寫成 lib/workspace/ 下的純函式（輸入 ArrayBuffer，輸出格子加問題清單），用第 2 列店名定位店欄，並把 data 路列出的 24 種問題代碼寫成單元測試案例，用 8 份真檔的快取值做驗收，每個特例（王郁捷年份、葉宸延位移、蔡佳妤第 1 列日均、南港重複、千鎂、郭穎榛外部連結）一個案例。
- 上傳策略：前端先解析成 JSON 再傳，避開 Vercel 本體上限。需向使用者確認是否要保存原始 Excel；若要，另走儲存桶且須分檔上傳。
- 新寫一個門市簡稱比對純函式（精確、去前綴與單一尾『店』、包含 store_name），並把使用者的手動對照存進資料庫，下次上傳自動套用。
- 寫入 RPC 設計成批次（每月一批或每店一批）以避開正式區 8 秒逾時；整年鎖定用單一旗標加版本快照表，不要逐格複製。
- 資料表建議：門市年度主檔（含督導快照）、月資料（門市 × 月一列，科目放 jsonb 並含來源與問題標記）、上傳版本表（保留歷史）、範本表（含門市例外）、鎖定與解鎖記錄表（含原因）。全部 RLS 開、無 policy、只給 service_role，並登記 sweep-targets。

## 風險
- supervisor-budget-plan.md 與本任務範圍與權限設計衝突（5 碼加審核狀態機 vs 單碼加整年鎖定）。若不先釐清，會在兩套設計間返工。
- ctx.has 與 ctx.isAdmin 對所有 admin 類角色都回真，『只有使用者能解鎖／指定高層才看到』無法只靠權限碼勾選達成。若採 ctx.permissions.has，則 session capability、選單 allowed、API 必須一致，且 role-matrix 的 admin 帳號斷言（admin 除 NOT_GRANTED_BY_DESIGN 外全為 true）要同步調整，否則 role-matrix 測試失敗。
- role-matrix.spec.ts:45 對 capabilities 做 toEqual 全等，新增 supervisorPnl 鍵若漏改 fixture，全部帳號紅。
- legacy-routes 測試要求 NO_LEGACY_REASON 鍵集合剛好等於 null 的 kind，多填或漏填都會失敗。
- DEV 要先有權限碼才能測，若沒寫 workspace-dev 遷移就無法在 DEV 驗證；正式區補丁不得授權任何角色，兩份檔不可混用。
- 營收欄是各督導以假設毛利率反推的數字（隱含毛利率 22% 到 35%），與總部目標直接比較會誤導；兩種毛利率跨督導不可直接比。需在畫面標示來源。
- 王郁捷整份檔是 2026 年實績（工作表名 2026，標題寫 2027），若只看標題會誤收；葉宸延 202702 位移與缺店；南港重複計算。解析器必須用工作表名年份、第 2 列店名、store_managers 主責三道檢查。
- JSON 沒有 store_code，只有簡稱；千鎂與新店店對不到，DB short_name 實值未驗證（我沒連資料庫）。比對結果若沒存起來，每次上傳都要重新手動對照。
- 正式區 8 秒語句逾時與大量鎖會造成寫入失敗，全區 12 月資料與範本套用需分批。
- 單檔 Excel 大小可能超過 Vercel 本體上限，若直接 multipart 上傳會失敗；改前端解析則無法保存原檔。
- 工作區有他人未提交修改（含 tests/parity/allowlist.json、hooks/useNavbarPermissions.ts），編輯時要用最小差異疊加，不可整檔覆寫。
- 我沒有實測 role-matrix 或單元測試是否通過（本任務唯讀），上述測試連動只是由讀碼推得。