# 輪盤 1A 施工規格（人員、責任門市、支援日、月曆、KPI）

> 2026-12-28 前後開發。業務規則以 `inventory-rotation-spec.md` 第 3、11 節為準。本文只定 1A 的資料表、API、畫面與分工。
> **不做**：Excel 匯入、有庫存商品清單、涵蓋率計算、平面圖、簽收、爭議、分攤、KPI 月快照（等匯入上線才做，避免凍結不完整資料）。涵蓋率與結案時效一律顯示「尚無資料」。
> 匯入上線前，盤點結果用「登錄結果」人工填單號與項數，標 `source='manual'`，畫面顯示「人工登錄」。

## 1. 權限（只建碼，不授權任何正式角色；admin 不自動通過）
- `inventory.rotation.plan`：看自己的月曆、排程、改期、取消、登錄結果。
- `inventory.rotation.kpi_own`：看自己的 KPI、登記支援日。
- `inventory.rotation.kpi_manage`：看全部人、設定人員／責任門市／目標、替任何人排程、核可支援日、標記收尾場。含前兩項。
- 權限用角色權限集合判斷（同 supervisor-pnl/access.ts）。非 kpi_manage 的人只拿得到自己的資料，寫入也只限自己；不是盤點人員（沒有有效 member）時，寫入回 403「您還沒被設為盤點人員」。
- 盤點人員不因掛在某門市而限縮。
- DEV 測試角色：`vue_workspace_invrot_member`（plan＋kpi_own）、`vue_workspace_invrot_manager`（kpi_manage）。先查 role-matrix 與 roles 確認不撞名。

## 2. 資料表（前綴 `inventory_rotation_`；RLS 開、無 policy、REVOKE anon/authenticated、GRANT service_role）
| 表 | 欄位 |
|---|---|
| members | user_id uuid PK → profiles；is_active；started_on date；ended_on date null；row_version；updated_by/at |
| store_assignments | id；store_id；user_id → members；effective_from；effective_to null（含當日）；同一 store 期間不可重疊；row_version |
| targets | effective_month date PK（每月 1 號）；outing_days 15；stores_per_day 2；min_items 200；avg_items 300；close_workdays 5；row_version。先塞一筆 2027-01-01 |
| support_days | id；user_id；day；fraction 0.5 或 1；reason_type（work/activity/leave/disaster/other）；note；status（pending/approved/rejected/cancelled）；decided_by/at；decide_note；row_version |
| sessions | id；store_id；plan_date；user_id；status（planned/counted/cancelled/missed）；is_same_day_added bool；order_no；total_items；valid_items；is_closing；source（manual）；started_at；ended_at；note；reason；moved_to uuid null；row_version；created_by/at；updated_by/at |
| day_notes | user_id＋day PK；reason；row_version |
| events | id bigserial；entity；entity_id text；action；actor；at；detail jsonb |

約束：同店同日有效場次（planned/counted）唯一；同店同 order_no 唯一（order_no 非空且未取消）；0 ≤ valid_items ≤ total_items；同人同日有效支援（pending/approved）合計 ≤ 1，用 advisory lock 防並行。

寫入函式（SECURITY DEFINER、`SET search_path`、第一參數 `p_actor uuid`、版本不符 raise 'version_conflict'、只 GRANT service_role、每次寫 events）：
`workspace_inv_rotation_member_save`、`_assign_stores`、`_target_save`、`_support_save`、`_support_decide`、`_session_create`、`_session_change`、`_day_note_save`。
錯誤以 `RAISE EXCEPTION '<代碼>|<中文訊息>'`，API 對應：forbidden→403、not_found→404、version_conflict／duplicate→409、invalid→400。

### 關鍵規則（資料庫也要擋，日期一律台北時間）
- **排程凍結**：plan_date 在今天之後，改期＝直接改日期，取消＝cancelled，不影響 KPI。plan_date 是今天或以前且 planned：改期／取消都把原場改成 `missed`、必填原因；改期另建新場次並填 moved_to。今天或以前的日期不可新增排程，唯一例外是「今天」，標 is_same_day_added=true。
- counted 只能由 planned 登錄，plan_date 不可晚於今天；登錄需 order_no、total_items、valid_items。counted 可由本人在 7 天內更正，之後只有 kpi_manage 可改（需填原因）。
- 支援日只能登記工作天。資料庫不重複實作年曆，由 API 檢查；既有 DB 函式 `ga_is_workday` 可用就用。
- 本人不可核可自己的支援日，即使有 kpi_manage。已核可的由主管取消。pending 可由本人取消。
- 責任門市變更＝把舊指派 effective_to 設為生效日前一天，再新增；同一生效日重存要能覆寫，不留 0 天區間。

## 3. KPI 計算（純函式 `lib/workspace/inventory-rotation/kpi.ts`，無 IO、無 Date.now，today 由參數傳入）
輸入：月份、today、年曆、該月適用目標（effective_month ≤ 該月的最新一筆）、該員 sessions、support_days、day_notes。
- 工作天沿用 `lib/workspace/general-affairs/workdays-rules.ts`；年曆未發布回 `calendarReady=false`，畫面提醒。
- 7、8、9 月 `applicable=false`，仍回傳實績，不判達標。
- 扣除天數 = 已核可支援日加總；全天支援當天仍有有效場次者不扣。可工作天 = 工作天 − 扣除。
- 出盤日目標 = round(outing_days × 可工作天 ÷ 工作天)；場次目標 = round(outing_days × stores_per_day × 可工作天 ÷ 工作天)。工作天 0 時目標 0。
- 有效場次 = counted 且（valid_items ≥ min_items 或 is_closing）。同店同日多場合併為一場、valid_items 相加（1A 沒有品號，不能去重，註解說明）。
- 出盤日實績 = 有至少一場有效場次的天數。
- 兩間達成率：分母 = 該月 plan_date ≤ today、當天有任何非 cancelled 場次的天數，排除今天尚未做完（今天且還有 planned）的日子；分子 = 當天不同門市有效場次 ≥ 需求數的天數。需求數 = stores_per_day；當天有已核可半天支援 → 1；全天支援 → 該日不進分母，除非當天有有效場次（需求數仍為 1）。未達成日列出 {day, done, required, reason}，reason 取 day_notes，沒有就取當天 missed 場次原因，再沒有為 null（畫面標「未寫原因」）。
- 分母只含 is_same_day_added 之外也計入當天新增的場次（當天才去也算有排）。
- 平均品項 = 有效且非收尾場的合併場次 valid_items 平均，四捨五入；無資料 null。
- 每項回 {key, target, actual, status: 'met'|'unmet'|'none'}；進行中的月份（today 在該月內）另回 `inProgress=true`，畫面用「目前進度」呈現。涵蓋率、結案時效固定 'none'。不算總分。

例（必測）：21 工作天、核可 3 天 → 出盤 13、場次 26；200 項有效、199 無效。

型別放 `lib/workspace/inventory-rotation/types.ts`，前後端共用；API body 解析與錯誤對應放 `api-rules.ts`；權限放 `access.ts`；台北日期工具放 `dates.ts`。

```ts
export type RotationCaps={plan:boolean;kpiOwn:boolean;manage:boolean};
export type RotationMember={userId:string;name:string;employeeCode:string|null;isActive:boolean;startedOn:string;endedOn:string|null;version:number};
export type RotationStore={id:string;code:string;name:string;isFranchise:boolean;ownerId:string|null;lastCountedOn:string|null;countedThisMonth:number};
export type RotationAssignment={id:string;storeId:string;userId:string;from:string;to:string|null};
export type RotationTarget={month:string/*YYYY-MM*/;outingDays:number;storesPerDay:number;minItems:number;avgItems:number;closeWorkdays:number;version:number};
export type RotationSupportDay={id:string;userId:string;day:string;fraction:0.5|1;reasonType:string;note:string|null;status:'pending'|'approved'|'rejected'|'cancelled';decideNote:string|null;version:number};
export type RotationSession={id:string;storeId:string;planDate:string;userId:string;status:'planned'|'counted'|'cancelled'|'missed';sameDayAdded:boolean;orderNo:string|null;totalItems:number|null;validItems:number|null;isClosing:boolean;source:string|null;startedAt:string|null;endedAt:string|null;note:string|null;reason:string|null;movedTo:string|null;version:number};
export type RotationDayNote={userId:string;day:string;reason:string;version:number};
export type KpiItem={key:'outing_days'|'sessions'|'two_store_rate'|'avg_items'|'coverage'|'close_time';target:number|null;actual:number|null;status:'met'|'unmet'|'none'};
export type MemberKpi={userId:string;month:string;applicable:boolean;inProgress:boolean;calendarReady:boolean;workdays:number;deductedDays:number;items:KpiItem[];invalidSessions:number;unmetDays:{day:string;done:number;required:number;reason:string|null}[]};
```

## 4. API `app/api/workspace/inventory-rotation/[[...path]]/route.ts`
- `GET /overview?month=YYYY-MM` → `{caps,meId,today,month,calendarReady,workdays:string[],members,stores,assignments,target,targets,sessions,supportDays,dayNotes,kpi:MemberKpi[]}`。月份跨度只回該月資料。kpi 只在有 kpiOwn／manage 時回；非 manage 只含自己。
- `GET /candidates?q=`（manage）→ `{items:[{userId,name,employeeCode}]}`，最多 20 筆。
- `PUT /members {userId,isActive,startedOn,endedOn,version|null}`（manage）
- `PUT /assignments {userId,storeIds[],effectiveFrom}`（manage；整組取代該員自生效日起的責任門市，搶走別人的店要先回 409 `needsConfirm` 與清單，帶 `confirm:true` 才執行）
- `PUT /targets {month,outingDays,storesPerDay,minItems,avgItems,closeWorkdays,version|null}`（manage）
- `POST /support-days {day,fraction,reasonType,note,userId?}`；`PATCH /support-days/:id {action:'approve'|'reject'|'cancel',note?,version}`
- `POST /sessions {storeId,planDate,userId?,note?}`；`PATCH /sessions/:id {version,action:'move'|'cancel'|'result'|'closing',...}`
- `PUT /day-notes {day,reason,version|null,userId?}`
- 寫入要 checkOrigin；成功後前端重抓 overview。

## 5. 畫面
`Inventory.vue` 新增第三個分頁「輪盤管理與分析」，最小差異修改；內容在 `vue-workspace/src/components/inventory-rotation/`（RotationHome.vue 與子元件）。只有輪盤權限的人進頁面時預設開輪盤分頁，且不可觸發原盤點分析的 load（否則會跳無權限）。原有兩分頁行為不變。
子分頁：
1. **月曆**：桌機月格、手機改成逐日清單。每格顯示門市簡稱與狀態（文字，不只靠顏色）。頂端顯示出盤日 x/目標、場次 x/目標。點日期可排門市；右側「建議門市」＝自己責任門市依 久未到店 排序、本月已去過的往後排，並寫出原因（「上次 9/3」「還沒盤過」）。只排一間的日子提示「再排一間」。點場次可改期、取消、登錄結果。manage 可切換人員。
2. **KPI**：每人一塊，六個指標：目標、實績、狀態文字；未達兩間的日子可補原因。7～9 月顯示「大盤月份，不計 KPI」。
3. **支援日**：登記、狀態、主管核可／退回。
4. **設定**（manage）：盤點人員、責任門市勾選（可搜尋；顯示未分配門市）、目標與生效月份。
沿用既有元件與樣式（Modal、page-heading、module-actions、按鈕 class）；錯誤與空資料都有白話中文說明；360px 不溢出；鍵盤可操作；props.tab.dirty 有未存資料時要設。

## 6. 其他要同步
modules.ts 的 inventory、navigation.ts、session/route.ts（caps）、types/rbac.ts（若有列舉）、role-matrix 的 NOT_GRANTED_BY_DESIGN、parity allowlist、sweep-targets（新表的測試資料清除）。

## 7. 檔案
- DEV：`supabase/workspace-dev/20261228100000_inventory_rotation_permissions(.rollback).sql`、`20261228110000_inventory_rotation_core(.rollback).sql`；`scripts/apply-workspace-inventory-rotation-dev.cjs`。
- 正式區補丁（只寫、**不套用**）：`m9-sql/176_inventory_rotation_permissions.*`、`177_inventory_rotation_core.*` 四件組＋README 列表（註明未套用；不含 DEV 測試角色）。
- 測試：`tests/unit/IR01/*`、`tests/integration/IR01.inventory-rotation-db.spec.ts`、`IR02.inventory-rotation-api.spec.ts`、`tests/e2e/IR03.inventory-rotation-journey.e2e.spec.ts`。
