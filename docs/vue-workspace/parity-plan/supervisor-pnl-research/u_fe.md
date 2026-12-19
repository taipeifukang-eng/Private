【盤點結論】新增 Vue 頁面「不需要」在 app/ 底下建 page.tsx。Vue 工作台是單頁應用（SPA），建置後放在 public/workspace，Next 以靜態檔提供 /workspace/index.html；選單項目直接開 `/workspace/index.html#/open/<kind>`。以下路徑皆相對於 f:/Desktop/富康程式開發/富康菁英業務網。

(a) 路由、頁面、掛載、選單

1. 沒有一頁一路由。vue-workspace/src/main.ts 只用 createWebHashHistory，路由只有 `/`、`/work/:id`、`/open/:kind/:id?`（meta.open，給舊網址轉址與選單進入）、公開頁（WORKSPACE_PUBLIC_PAGES）與 catch-all。真正的「頁面」是 App.vue 內的工作頁籤（tab）：
   - App.vue 約 547～563 行對每個 tab 渲染 `<component :is="WORKSPACE_PAGES[tab.kind].component" :tab="tab" />`，用 v-show 切換，頁籤保留狀態。
   - 權限由 App.vue 的 allowed(tab) 呼叫 isPageAllowed 判斷。沒權限會顯示 deniedMessage。
   - 每頁元件唯一的 prop 是 `tab: WorkTab`，型別在 vue-workspace/src/stores.ts 171 行，欄位有 id、kind、payload、title、store、month、recordId、dirty、busy、save、discard。
   - 頁面內可設 `tab.dirty`、`tab.save`、`tab.discard`，關閉頁籤時會跳出未儲存提醒。
2. 新增一個頁面（kind）要動的地方，順序與註解都寫在 lib/workspace/page-kinds.ts 檔頭：
   - lib/workspace/page-kinds.ts：在 `WORKSPACE_NAV_KINDS`（選單可直接開的）加 `"supervisor-pnl"` 之類的 kind。該檔必須零相依。明細頁（只能由其他頁開啟）改加到 `WORKSPACE_DETAIL_KINDS`。
   - vue-workspace/src/workspace-page-meta.ts：`WORKSPACE_PAGE_META` 是 `Record<WorkTabKind, PageMeta>`，要加一行 `meta("各督導損益表", ["supervisorPnl"])`。第二個參數是 capability key，任一為真即可使用（OR）。漏登錄 vue-tsc 會失敗。
   - vue-workspace/src/workspace-pages.ts：在檔頭 import 元件，並在 `components` 物件（約 195～273 行，最後一項是 `"page-fallbacks": PageFallbacks`）加 kind 到元件的對照。
   - lib/workspace/legacy-routes.ts：`LEGACY_ROUTE_MAP` 是 `Record<WorkTabKind, string | null>`，每個 kind 都必須出現。新功能舊版沒有，填 `null`，並在 `NO_LEGACY_REASON` 補一行原因（單元測試強制，類似 `"ga-due-board": null`）。填 null 後不會進入 FALLBACK_SWITCHABLE_KINDS，因此不需要在 lib/workspace/legacy-menu.ts 的 LEGACY_HREF_KIND 登錄。
   - vue-workspace/src/stores.ts 約 20～110 行的 `Session.capabilities` 型別：加 `supervisorPnl: boolean`。
   - app/api/workspace/session/route.ts：
     - 約 97～100 行的 `capabilities: { ... }` 加 `supervisorPnl: ctx.has("<新權限碼>")`。
     - 約 160 行的 `workspaceNavigation(ctx, {...})` 若要用 feature 旗標再傳入。單純靠權限碼的話可不傳。
   - lib/workspace/modules.ts：若要沿用 `moduleCodes`，可加 `supervisorPnl: ["..."]`，格式同 supervisorLog。
3. 選單：lib/workspace/navigation.ts 的 `workspaceNavigation(ctx, features)`。
   - 內部 helper：`item(label, href, codes, kind?)` 回傳 `{label, href, kind, allowed: !codes.length || has(...codes)}`。
   - 「組織與門市」群組是 `groups` 陣列的第二個（label: "組織與門市"，約 72～147 行）。項目順序依序為年度行事曆、公司組織、部門管理、店長指派、經理/督導管理、門市管理、員工管理、人員異動管理、批次匯入員工、活動管理、活動檢視、盤點管理、業績管理、藥師管理、員工購物管理、診所自費藥毛利計算、關係會員、商品主檔。
   - 建議在「商品主檔」之後或「經理/督導管理」之後加：`item("各督導損益表", "/workspace/index.html#/open/supervisor-pnl", ["<新權限碼>"], "supervisor-pnl")`。
   - 其中 href 的格式要對。legacy-menu.ts 的 `newHrefForKind(kind)` 回傳 `/workspace/index.html#/open/${kind}`，這是新版選單實際開的網址。舊版 Navbar 是 Next 端另一套（hooks/useNavbarPermissions.ts），用 LEGACY_HREF_KIND 把舊路徑換成新網址。
   - 注意現有項目都用舊版路徑當 href（例如 "/admin/stores"）加 kind，Vue 端以 kind 開頁籤。純新功能沒有舊路徑，需決定 href 填什麼（建議填虛擬路徑或直接 `/workspace/index.html#/open/<kind>`）。
   - 這點需要確認：Next 端舊 Navbar 是否也要顯示此項。hooks/useNavbarPermissions.ts 目前有未提交修改，建議不碰，第一期只在 Vue 工作台選單出現。
4. 建置與掛載：scripts/build-workspace.cjs（`npm run build` 的第一步）建置 vue-workspace 並複製 dist 到 public/workspace。next.config.js 對 /workspace/index.html 設 no-store，對 /workspace/assets/* 設 immutable。vue-workspace/vite.config.ts 把 /api/workspace 代理到 127.0.0.1:3100，本機開發用。因為 Vue 檔直接 import 根目錄 lib/**（例如 `../../../lib/workspace/monthly-export`），純函式放 lib/workspace 即可前後端共用。
5. 資料庫權限碼：既有權限碼補丁放在 docs/vue-workspace/parity-plan/m9-sql/（目前最新 168，新模組規劃書建議從 169 起）。權限碼表的種子格式可參照 lib/workspace/modules.ts 內 MONTHLY_INIT_ALL 的欄位（code、module、feature、action、plain、description）。這是 SQL 補丁，只寫檔，不得執行。

(b) API 共用 client：vue-workspace/src/api.ts
- `api<T>(path, options)` 對 `/api/workspace/<path>` 發 fetch，same-origin credentials，預設 30 秒逾時（`AbortSignal.timeout(30000)`），body 為 FormData 時不設 Content-Type，否則自動帶 application/json。
- 失敗丟 `ApiError(status, message, data)`。連線中斷丟 status 0。401 會 dispatch `workspace-session-expired`。同時 dispatch 站台公告事件。message 由 `data.error` 加上 `data.errors[]` 以換行組成。
- 沒有內建 loading 狀態，各頁自己用 ref。慣例見 MonthlyExport.vue 與 UtilityBillsReport.vue：`loading`、`error`、`message` 三個 ref，加 `useLatest()`（vue-workspace/src/lib/ga.ts 51 行）的 `latest.next()/isLatest(n)` 防競態。
- 檔案下載與較長請求不走 api()，直接 fetch（MonthlyExport.vue 的 `saveBlob`、`failureText`，逾時 120000）。
- 伺服端（照抄 app/api/workspace/monthly-export/[resource]/route.ts）：
  - `import { context, checkOrigin, failed, respond, WorkspaceError, requireCapability } from '@/lib/workspace/server'`，並設 `export const dynamic='force-dynamic'`、`maxDuration`。
  - 寫入類先 `checkOrigin(request)`，再 `const ctx = await context()`、`requireCapability(ctx, [...])`。回傳 `respond(data, status)`，錯誤 `failed(e)`。
  - ctx 有 `admin`（service role client）、`auth`、`has()`、`isAdmin`、`roleCodes`。lib/workspace/server.ts 143～147 行。
  - 檔案上傳端點：app/api/workspace/employee-import/route.ts 用 `await request.formData()` 取 `form.get('file')`。
  - API 路由的另一種型式：app/api/workspace/clinic-selfpay/[[...path]] 是 catch-all，後面轉給 lib/workspace/clinic-selfpay.ts。

(c) 大表格
- vue-workspace/src/components/TopScrollTable.vue（約 130 行）：包一層 `.synced-table`，內容放 slot 並套 `.module-table table-viewport`。當 scrollWidth 超過 clientWidth 時，上方多一條同步的橫向捲軸（`sticky; top:0`），用 ResizeObserver 量測。它只處理「上方捲軸」，不處理 sticky 表頭或首欄。
- 全域 `.module-table`（vue-workspace/src/style.css 1118～1142 行）：`overflow:auto; max-width:100%`，table 預設 `min-width:700px`，th/td padding 12px 14px，th 12px muted。頁面常用 scoped 樣式覆寫 min-width 與 max-height。
- sticky 首欄的範本在 vue-workspace/src/pages/Monthly.vue：`.sticky-name{position:sticky;left:0;z-index:2;background:var(--surface)}` 與 `th.sticky-name{z-index:3}`、`.monthly-table table{min-width:1500px}`（787 行 scoped style，另有 `.module-table{max-height:45vh}` 在 MonthlyQuarter）。MonthlyExport.vue 281 行有簡化版。
- 目前專案內沒有任何既有的 sticky 表頭（thead th sticky top）寫法。sticky 只用於首欄、對話框按鈕列與側欄。要做縱橫雙向凍結（表頭加首欄加每店兩欄的分組表頭）要自己寫：容器設 `max-height: calc(100vh - X); overflow:auto`，`thead th{position:sticky; top:0}`，首欄 `left:0`，左上角交會格 z-index 最高，兩層表頭第二列 top 要等於第一列高度。注意：TopScrollTable 的 `.top-scrollbar` 本身是 sticky top:0，與表頭 sticky 同時使用會疊在一起，建議此頁不用 TopScrollTable，或把表頭 top 設成捲軸高度，二選一。
- UtilityBillsReport.vue（vue-workspace/src/pages/ga/，約 215 行）：月／季／年／年度逐月矩陣切換（`mode` ref），`.rp-scroll{overflow-x:auto}`、`.rp-table`、`.rp-foot td` 合計列、行動版 `max-width:700px` 時轉卡片。矩陣資料由 lib/workspace/general-affairs/utility-report-matrix.ts 的純函式組成（`matrixTable`、`matrixWorkbookSheets`），Excel 用 `downloadSheetsXlsx`。這是「月/季/年切換加匯出」最接近的範本。
- 全螢幕或滿版：沒有找到既有的全螢幕模式或 Fullscreen API 用法。App.vue 的頁籤面板（約 547 行起）是一般內容區，頁面寬度由 style.css 控制。需要滿版時自己加 class（例如 `position:fixed; inset:0` 的 teleport 對話層，或用 `document.documentElement.requestFullscreen()` 切換），這部分是新寫。可參考 Modal.vue 與 style.css 的 `.monthly-dialog{width:min(1100px,calc(100vw - 100px))}` 對話框寬度寫法。

(d) 檔案上傳與 Excel
- vue-workspace/src/lib/xlsx.ts（全站共用，其他檔案都接這裡）：
  - `loadXlsx()` 動態 import("xlsx")，只載一次。
  - `readSheet(file|ArrayBuffer, {headerRow, defval})` 只讀第一個工作表，轉列物件。
  - `sheetToRows(X, sheet, opts)`、`pickColumns(row, aliases)`（欄名別名挑選）。
  - `buildWorkbook`、`downloadXlsx(rows, name, sheetName)`。
  - `buildSheetsWorkbook` 與 `downloadSheetsXlsx(sheets: {name, aoa}[], name)`：多工作表二維陣列匯出，第一欄寬 28，其餘 12。這是匯出 Excel 的現成工具，但它不支援儲存格樣式、凍結窗格與公式（社群版 SheetJS 0.18.5 的限制）。
  - 套件只有根目錄 package.json 的 `xlsx ^0.18.5`。沒有 exceljs，也沒有 jszip。vue-workspace/package.json 沒有宣告 xlsx，靠根 node_modules 解析（build-workspace.cjs 註解已說明）。
- 可否讀公式快取值：可以。SheetJS 的 `XLSX.read` 預設會把儲存格的快取值放在 `cell.v`，公式放在 `cell.f`，`sheet_to_json` 取的是 `v`（快取值）。lib/xlsx.ts 沒有包裝「data_only」選項，也沒有使用 `cellFormula:false`，因此預設行為就是讀快取值。若要區分公式格與錯誤格，需直接讀 `ws['C10']`，`cell.t==='e'` 為錯誤格（`cell.w` 為顯示文字），且要用 `sheet_to_json(ws,{header:1, raw:true, defval:null})` 或逐格迭代 `!ref` 範圍。督導檔有外部連結與錯誤格（規劃書提到郭穎榛有 161 個錯誤格），逐格讀取並收集 `t==='e'` 最合適。
  - 這點需要先做小實驗確認：督導2027管報 資料夾（根目錄 督導2027管報/，內含 8 份 督導-門市管理報表-*.xlsx 與一個 ~$ 暫存鎖檔，要忽略）的快取值是否齊全。只讀不改。
- 瀏覽器端讀檔的既有頁面：
  - vue-workspace/src/lib/inventory-files.ts：用 `loadXlsx`、`X.read(buffer,{type:'array'})`，盤點離線工具（components/InventoryOffline.vue）。
  - vue-workspace/src/movement-draft-file.ts（異動草稿檔）、vue-workspace/src/employee-export.ts、components/CampaignDepartment.vue（用 FormData）。
- 伺服端解析 Excel 的既有範本（`import * as XLSX from 'xlsx'`）：lib/clinic-selfpay/files.ts（`readClaimRows`：`XLSX.read(Buffer.from(bytes),{type:'buffer'})` 加 `sheet_to_json(sheet,{header:1,defval:''})`）、lib/workspace/employee-import.ts、lib/workspace/movement-import.ts、lib/performance/prescription-import.ts、lib/relationships/sales-import.ts、lib/workspace/general-affairs/import-columns.ts 與 property-import-columns.ts。
- 伺服端寫 xlsx：lib/workspace/general-affairs/xlsx-writer.ts（自己用 OOXML 加 node:zlib 組 zip，支援資料驗證、樣式、凍結窗格，無新套件）。若匯出需要凍結窗格、數字格式、儲存格合併，可參考或沿用這個，否則用 downloadSheetsXlsx。
- 上傳檔案前端檢查：vue-workspace/src/lib/upload.ts 與 lib/workspace/general-affairs/upload-rules.ts（單檔上限 4MB、照片縮圖）。注意單檔 4MB 的限制是照片與附件用，督導 Excel 管報（12 張月表）可能超過，要另訂上限。Vercel 函式請求本體大小上限也要留意，可考慮前端解析成 JSON 再上傳（較省），next.config.js 的 serverActions bodySizeLimit 只管 Server Actions，不影響 route handler。
- JSON 上傳：專案沒有現成的「上傳 JSON 檔」頁面。用 `file.text()` 加 `JSON.parse` 即可，或以 FormData 傳檔。
- 後端建議：Excel 解析寫成 lib/workspace/ 底下的純函式（輸入 ArrayBuffer，輸出格子陣列與問題清單），前後端與 Vitest 都能共用。

(e) 樣式與格式化
- 沒有 CSS 框架或元件庫（無 Tailwind、Element 等），純手寫全域 CSS：vue-workspace/src/style.css（約 2000 行）。CSS 變數：`--surface`、`--primary`（#526943）、`--line`、`--muted`、`--soft`、`--ink`、`--danger`，並有 `:root[data-theme="dark"]`。常用 class：`.page-heading`、`.filter-bar`（含 `label`、`.grow`）、`.notice`／`.notice.error`／`.notice.success`、`.module-table`、`.dialog-actions`。圖示用 lucide-vue-next（App.vue 使用 ExternalLink 等）。
- Next 端（app/ 頁面）才用 Tailwind，Vue 端不用。
- 共用對話框元件：vue-workspace/src/components/Modal.vue。總務專用的 GaShell.vue（components/ga/）是側欄外殼，非總務頁不用。
- 數字格式化沒有單一全站 helper，各頁自己寫：
  - ga 系列：vue-workspace/src/lib/ga-utility-bills.ts 40 行 `money = n => "NT$ " + Number(n||0).toLocaleString("zh-TW",{maximumFractionDigits:2})`。
  - UtilityBillsReport.vue 39 行 `fmt`。
  - 百分比沒有現成 helper。需自寫，且分母為 0 時要顯示「—」。
  - 台北時區日期：vue-workspace/src/taipei-time.ts 與 api.ts 的 `taiwanMonth()`。
  - 建議新增 vue-workspace/src/lib/pnl-format.ts，集中千分位、百分比、負數紅字、零值顯示。

(f) 前端權限判斷
- 工作階段在 vue-workspace/src/stores.ts 的 `useSession`（pinia），`session.data.capabilities`（布林旗標，由 /api/workspace/session 算好）與 `session.data.permissions`（權限碼字串陣列）與 `session.data.isAdmin`。
- 頁面層級由 workspace-page-meta.ts 的 permission 陣列加 isPageAllowed 把關。頁面內按鈕依權限顯示的寫法：在元件內 `const session = useSession(); const canXxx = computed(() => !!session.data?.capabilities.xxx)`，再 `v-if="canXxx"`。細粒度（例如「只有使用者能解鎖」）最穩的做法是：session 回傳細項旗標（例如 `supervisorPnlUnlock`），並在 API 端再次以權限碼檢查，前端按鈕只是 UX。
- 範本：MonthlyExport.vue 的 `access = await api("monthly-export/access")` 先向 API 取回能力清單（`canUseExport(access, key)`），按鈕依結果顯示。這比讀 session 更適合有細項權限的頁面。總務頁的 `useGaGuard(tab)`（lib/ga.ts 7 行）回傳 `allowed` ref 做頁面內防護。
- 權限碼不是自動出現在角色：依專案備忘，新權限碼要由使用者在權限勾選頁自己勾給角色，第一期只給使用者與指定高層。DEV 另需注意測試角色代碼不可與角色矩陣撞名。ctx.has 對管理員有後備（isAdmin 直接為真），所以管理員預設能用，若要「只有使用者」要用 `ctx.permissions.has(code)` 而不是 `ctx.has`，或在 API 內明確判斷。這點需要與使用者確認。

(g) 建議新檔案清單（皆為建議，未建立）
前端：
- vue-workspace/src/pages/SupervisorPnl.vue：主頁面（月／季／年切換、橫軸門市分督導群組、「督導｜總部」兩欄、營收與毛利逐格採用選擇、鎖定與解鎖、匯出）。
- vue-workspace/src/components/pnl/PnlMatrixTable.vue：雙向 sticky 的大表（自寫，不用 TopScrollTable）。
- vue-workspace/src/components/pnl/PnlImportDialog.vue：上傳 JSON 與 8 份 Excel、問題格列表與補改、版本歷史。可抄 MonthlyTools.vue 內的匯入對話框寫法與 CampaignDepartment.vue 的 FormData 上傳。
- vue-workspace/src/components/pnl/PnlTemplatePanel.vue：統一費用範本、人事單價、套用全部門市、個別門市例外。
- vue-workspace/src/lib/pnl-format.ts：千分位、百分比、兩種毛利率顯示。
- vue-workspace/src/lib/pnl-api.ts：型別與 api 呼叫包裝。
共用純函式（Next 與 Vue 與 Vitest 共用）：
- lib/workspace/supervisor-pnl/rules.ts：兩個毛利率、稅費 5%、人事費用「人數乘標準單價」、小計與全區合計、月／季／年彙總。
- lib/workspace/supervisor-pnl/budget-parser.ts：督導 Excel 管報解析（每月一張「2027MM管報」，欄 C～L 為門市，M 備用，N 合計，53 列科目；收集錯誤格 t==='e'）。
- lib/workspace/supervisor-pnl/target-json.ts：年度目標設定 JSON 驗證與正規化（monthTargets、monthRevenueTargets、monthDays、營業天數）。
- lib/workspace/supervisor-pnl/export.ts：匯出 Excel 的 aoa 組裝（接 downloadSheetsXlsx）。
後端：
- app/api/workspace/supervisor-pnl/[[...path]]/route.ts（或 [resource]/route.ts）：查詢、上傳、補改、模板、採用選擇、鎖定、解鎖與匯出。
- lib/workspace/supervisor-pnl/server.ts：資料存取（只用 ctx.admin，不開 RLS 給前端）。
- docs/vue-workspace/parity-plan/m9-sql/169_*.sql 加 rollback 與 verify：資料表與權限碼（只寫檔，由使用者決定何時套用）。
需修改的既有檔：lib/workspace/page-kinds.ts、lib/workspace/navigation.ts、lib/workspace/legacy-routes.ts、lib/workspace/modules.ts（可選）、app/api/workspace/session/route.ts、vue-workspace/src/stores.ts、vue-workspace/src/workspace-page-meta.ts、vue-workspace/src/workspace-pages.ts。
注意工作區目前有別人的未提交修改，列出的這些既有檔中，目前未被改到的是 page-kinds.ts、navigation.ts、legacy-routes.ts、session/route.ts、stores.ts、workspace-page-meta.ts、workspace-pages.ts（git status 只列了 hooks/useNavbarPermissions.ts、vue-workspace 的 ActivitySupportAssign、CampaignSchedule、MovementHistory、MovementManagement 等）。

(h) 督導分組資料
規劃書 docs/vue-workspace/parity-plan/supervisor-budget-plan.md（未追蹤，已存在）已指出：不要用 assignSupervisorsToStores 推算（只承認管 3 家以上，會漏掉只有 2 家的督導），直接取 store_managers 的 role_type=supervisor 且 is_primary 為主責督導，並存成年度快照；沒有主責的放「未分區」。這份規劃書的決定要沿用。

## 建議
- 頁面外殼與選單照抄 monthly-export 這條線：lib/workspace/page-kinds.ts（加 kind）、vue-workspace/src/workspace-page-meta.ts（加 meta）、vue-workspace/src/workspace-pages.ts（加元件）、lib/workspace/legacy-routes.ts（填 null 並寫 NO_LEGACY_REASON，照抄 ga-due-board）、lib/workspace/navigation.ts 的「組織與門市」群組加 item(...)、session/route.ts 的 capabilities 加一個旗標、stores.ts 的 capabilities 型別加欄位。不需要 app/ 底下的 page.tsx。
- 頁面本體以 vue-workspace/src/pages/ga/UtilityBillsReport.vue 為主範本（月／季／年切換、矩陣、合計列、Excel 匯出、useLatest 防競態、loading/error ref），首欄固定抄 Monthly.vue 的 .sticky-name；表頭 sticky 專案內沒有現成寫法，要自己做雙向凍結，且不要與 TopScrollTable 的 sticky 上方捲軸疊用。
- 後端 API 抄 app/api/workspace/monthly-export/[resource]/route.ts 的骨架（context、checkOrigin、requireCapability、respond、failed、force-dynamic、maxDuration），上傳端點抄 app/api/workspace/employee-import/route.ts 的 request.formData()。Excel 解析寫成 lib/workspace/supervisor-pnl/ 純函式，以 XLSX.read 逐格讀 cell.v 與 cell.t==='e' 收集錯誤格，讀快取值不需額外選項。
- 匯出用 vue-workspace/src/lib/xlsx.ts 的 downloadSheetsXlsx；若需要凍結窗格、數字格式、合併儲存格，才改用 lib/workspace/general-affairs/xlsx-writer.ts 的手寫 OOXML 方式（需要在伺服端產檔）。
- 計算規則（兩種毛利率、稅費 5%、人事費用人數乘單價、彙總）全部放在 lib/workspace/supervisor-pnl/rules.ts 這個零相依純函式檔，前端畫面與 API 與 Vitest 共用，並寫單元測試對照 8 份督導 Excel 的快取值當驗收。
- 前端權限：頁面層級靠 meta 的 capability；鎖定、解鎖等細項動作，建議仿 MonthlyExport.vue 呼叫一支 access 端點取回能力清單，按鈕依結果 v-if，API 端再次檢查。『只有使用者能解鎖』要用 ctx.permissions.has(code) 精確判斷，避免 ctx.has 的管理員後備讓所有管理員都能解鎖。
- SQL 補丁（資料表、權限碼）只寫在 docs/vue-workspace/parity-plan/m9-sql/ 並附 rollback 與 verify，編號從 169 起；任何套用都要使用者當次明確同意，且新權限碼由使用者自己在權限勾選頁勾給角色。
- 新增 vue-workspace/src/lib/pnl-format.ts 統一千分位與百分比顯示，分母為 0 顯示『—』，避免各處重寫 toLocaleString。

## 風險
- 沒有現成的 sticky 表頭範例與全螢幕模式，雙向凍結的大表（每店兩欄、三層表頭、約十個以上門市加小計）要自己做並在窄螢幕實測；TopScrollTable 的 sticky 捲軸與表頭 sticky 會互相遮擋。
- 單檔上傳限制：upload-rules.ts 單檔 4MB 是給照片與附件的，督導 Excel 含 12 張月表加年報，可能超過；Vercel 函式請求本體大小也有上限。需先量測 督導2027管報 內檔案大小，必要時前端先解析成 JSON 再上傳。
- SheetJS 社群版 0.18.5 讀公式快取值沒問題，但外部連結與錯誤格（郭穎榛 161 個）、檔案若是 Excel 未重算儲存則快取值過期（規劃書也提到年報與 All合計數字不一致）；要以月表 2027MM管報 為準逐格讀，並把錯誤格列入匯入報告。社群版寫檔不支援樣式與凍結窗格。
- ctx.has 對管理員有後備：新權限碼若只想給使用者與指定高層，必須在 API 端用 ctx.permissions.has 精確判斷，否則所有管理員都可使用或解鎖。session capabilities 也要同樣處理，否則選單會對管理員顯示。
- legacy-routes.ts 的 LEGACY_ROUTE_MAP 與 page-kinds 有單元測試強制每個 kind 都有登錄；漏任何一處（meta、components、LEGACY_ROUTE_MAP、NO_LEGACY_REASON）會讓 vue-tsc 或 Vitest 失敗。
- navigation 的 href 慣例：現有項目用舊版路徑加 kind；新功能沒有舊路徑，需決定 href 值。舊版 Next Navbar（hooks/useNavbarPermissions.ts，目前有未提交修改）是否要同步顯示尚未決定，建議第一期只在 Vue 工作台選單出現，避免碰到他人未提交的修改。
- 督導分組來源：assignSupervisorsToStores 會漏掉只有 2 家店的督導，必須改用 store_managers 的 is_primary 主責督導並存年度快照（規劃書已定）；加盟店、閉店店、總部 0000 的排除規則需與使用者確認。
- 整年一次鎖定與解鎖保留歷史版本，需要樂觀鎖（參考報廢單的 409 STALE 寫法），避免兩人同時補改；頁籤要用 tab.dirty 加 tab.save 防止未儲存就關閉。
- 本次盤點沒有執行 tests 目錄全文搜尋（過慢被背景化），所以哪些既有測試會因新增 kind 而需要更新（例如 tests/unit/M9-F01S/legacy-routes.test.ts、T02 parity-framework 測試、allowlist.json）尚未逐一確認，實作前要再查。