# 藥師服務年限保證金規格（2026-12-28 問卷定案）

位置：工作台「藥師管理」頁新分頁「服務保證金」。舊版沒有此功能。
與「每月獎金」的 `pharmacist_guarantee`（藥師保證金）欄位**完全無關**，不讀、不寫、不連動。
名詞：**服務月份** M（YYYY-MM）做完後，於 M+1 月 15 日發放。本模組所有「月份」都是服務月份。

## 1. 業務規則
1. **金額**看簽約時所屬門市的縣市；總部（store_code `0000`）算北區。北北基桃竹（臺北、新北、基隆、桃園、新竹市、新竹縣）：2 年 7,000／月、1 年 5,000／月。南區（臺南、高雄、屏東）：2 年 4,000、1 年 2,000。臺／台視為相同。
2. 其他縣市、或門市沒有地址認不出縣市：**不能簽**，要先在金額表加縣市（或補門市地址）。不可手填金額。
3. **金額表有版本**：生效日＋各區金額＋「自動續約改用新金額」開關（預設關）＋公告說明。新簽約依簽約日取最新已生效版本。自動續約：取生效日落在（上一期起始日, 新一期起始日] 的最新版本；有且開關為開 → 用該版本該區金額；否則沿用上一期金額。
4. **起算**：簽約日是 1 號 → 當月起算；其他日 → 次月 1 號。破例可從簽約當月 1 號起算，必填同意經理、同意日期、原因。
5. 一期 = 12 或 24 個月。期滿沒登錄不續約／改年限 → **系統自動以相同年限續約**（純計算，不需要排程或人工確認）；每月名單畫面列出「本月自動續約」的人。**不做到期提醒**；但合約列表可以依到期月篩選查詢。
6. 期滿不續約或改年限：通知日必須 ≤ 期滿日往前 1 個月（期滿 2027-04-30 → 2027-03-31，取前一個月的月底）。逾期要填同意經理、日期、原因才可存。
7. **中途改約只限公司主動提出**（必填經理、日期、原因）：終止舊約、同一筆交易建立新約、重新計算整期。舊約已發的不用退。之後新約沒做滿離職，只退新約已發的。
8. **跨區調動**：合約只在簽約區域有效。異動後門市所屬區與合約區不同 → 列入「待處理」，由助理二選一：(a) 公司同意改約（同 7，用新區金額，舊約不用退）；(b) 藥師違約終止（同離職，退本期已發）。同區調動不影響。**調動當月照舊約發**（2026-12-28 定案；含 1 號調動，備註「調動當月照舊約發」），**次月起**、處理完前不發（hold＝本月月底與前一個月月底都在合約區以外）。細節：
   - 待處理仍以當月月底判斷，未處理前調動當月也不能確認（可能是當月 1 號簽新約或違約，不可先鎖）。
   - 公司改約：新約從調動當月起算（1 號簽約或破例）→ 舊約最後服務月是前一個月，當月只發新約；新約次月起算 → 當月發舊約、次月發新約；更晚才簽 → 調動次月到新約起算前不發。
   - 違約終止：照離職規則停發並退本期，調動當月不發。
   - 調出後同月調回不算；次月才調回，次月照發。調動當月有留停以留停為準（整月不發），待處理訊息寫「當月留停不發」。
   - 次月或更晚才調回（目前已登錄的異動中，之後某個月底已回到合約區）：**不阻擋**，列一筆非阻擋提示「曾調到合約區以外、已調回」；調動當月與調回後照舊約發，整月在外的月份不發（base 0），不自動終止。還沒登錄調回時照上面阻擋。
   - 已登錄期滿不續約／改年限（`expired`）但還有月份沒確認的約，跨區後次月起仍有合約月份會被暫停：一樣列阻擋待處理，要**先撤銷終止（有新約先作廢）**再選改約或違約。調動當月就是最後服務月則不擋，當月照舊約發。
   - 匯入界線（`imported_through`）以前、起算月起的調店使人落在合約區以外（且之後沒調回）：只列非阻擋提示，匯入預覽也列出請使用者確認；**不自動停發**（舊表已照發，公司可能已同意）。
9. **留停**：當月只要有任何一天留停（含起日；復職日當天算上班）整月不發，本期期滿月往後延相同月數。
10. **離職**：依人員異動的離職紀錄。離職日 = 最後上班日。離職日 ≥ 某期期滿日 → 該期做滿、不用退、不再續約。離職日 < 該期期滿日 → **離職異動一登錄就停發**該期尚未確認的月份，退款 = 該期**已確認發放**的淨額（含補發扣回）。更早已做滿的期別不退。離職異動取消或刪除就自動恢復（尚未結案時）。同員編離職後再入職不影響舊約，要重新簽。
11. **免退**：離職／違約可以免退，必填同意經理、日期、原因。
12. **退款**狀態：待確認 → 已確認 → 已收回；**不可分次**。另有「免退」。每一步記日期與經手人；可退回上一步（要寫原因）。金額由系統算，不可手改。
13. **每月名單**：即時計算的草稿 → 助理「確認」後鎖定並存快照。必須依序（只能確認「最後已確認月份 + 1」），且該服務月份已經結束（台灣時間）。該月有未處理的待處理項目（跨區、合約起訖矛盾）時不可確認；離職不擋（自動停發）。
14. **解除鎖定**只能解最後一個確認月份、需 admin 權限與原因；匯入的歷史月份不可解鎖。若該月之後已有退款（金額依據含該月）→ 擋下並說明。
15. **補發／扣回**：指定在哪個未確認月份併入、對應的服務月份、金額（正負）、原因。已離職或已結束合約的人也可以補發。單人單月淨額 < 0 → 不可確認，請拆到不同月份。類型「留停扣回」：事後才登錄的留停，扣回該服務月份並把該月視為留停（期滿順延）。
16. 已確認月份與目前應發不一致（例如事後補登留停、離職、跨區調動）→ 在待處理以「提示」列出，不擋確認。跨區調動：非匯入月份、有發本薪、依目前異動該月整月在合約區以外、且沒有對應的扣回才列（改約結束的舊約也查；調動當月不算；會整筆列入離職／違約退款的本期月份不重複列）。
17. **匯出 Excel**（只能匯出已確認月份）欄位與順序固定：`門市代號 | 月份 | 員編 | 姓名 | 藥師服務年限保證金 | 備註`。月份為服務月份 `YYYY-MM` 文字；員編、門市代號為文字（保留前導零）；金額為數字；金額 0 的不列；**不加總計列**（之後要能直接匯入）。門市代號 = 該服務月份月底所屬門市的 `stores.store_code`（未確認月份依異動推；確認後看快照）。
18. 合約檔案可選擇性上傳（PDF／圖片，10 MB 上限，前端沿用 `pharmacist-proof.ts` 的壓縮），放私有 bucket。
19. 一人同時只能有一份進行中的合約；新約起始月必須晚於舊約最後一個月。
20. 登錄錯誤的合約可「作廢」，條件：沒有任何已確認月份的明細。
21. 所有寫入都留稽核紀錄（誰、何時、做什麼、前後內容）。

## 2. 權限（不授權任何角色；管理員不自動通過；只看角色權限集合，仿 `supervisor-pnl/access.ts`）
| 碼 | 能做 |
|---|---|
| `pharmacist.guarantee.view` | 看、匯出 |
| `pharmacist.guarantee.edit` | 合約、改約、終止、退款、補發扣回、上傳檔案（含 view） |
| `pharmacist.guarantee.confirm` | 確認每月名單（含 view） |
| `pharmacist.guarantee.admin` | 解除鎖定、金額表、匯入舊資料（含 view，不含 edit／confirm） |

店長、督導、藥師本人都看不到。只有保證金權限、沒有 `pharmacist.management.view` 的人也進得了「藥師管理」頁，但只看得到這個分頁，且不得觸發其他藥師 API；原藥師 API 權限不放寬。藥師管理頁被切回舊版（fallbackKinds 含 `pharmacists`）時，只有保證金權限的人不顯示入口。

## 3. 資料表（前綴 `pharmacist_guarantee_`；RLS 開、無 policy、只授權 service_role）
- `state`：單列。`id int PK CHECK(id=1)`、`row_version int`、`imported_through text null`（匯入到哪個月）。每次寫入 +1，全部寫入 RPC 先 `SELECT … FOR UPDATE` 這列並比對 `p_expected_version`。
- `rates`：`id uuid`、`effective_from date UNIQUE`、`renewal_use_new bool`、`regions jsonb`（`[{key,name,counties[],y1,y2}]`，縣市不可跨區重複，金額正整數）、`note`、建立資訊。種子：2025-05-01，`north`「北北基桃竹」、`south`「台南高雄屏東」。新增或修改的生效日必須晚於最後確認月份的月底；已被合約使用的版本不可改刪。
- `contracts`：`id`、`employee_code`、`employee_name`、`store_id null`、`store_code`、`store_name`（簽約時快照）、`region_key`、`term_years 1|2`、`sign_date null`（匯入可空）、`start_month text`（YYYY-MM）、`monthly_amount int`、`rate_id null`、`origin`（`new|renegotiated|term_change|import`）、`previous_contract_id`、`exception jsonb null`（`{approver,approved_on,reason}`）、`approval jsonb null`（改約同意，同格式）、`schedule_override jsonb null`（`{"2027-03":1000}`，只有匯入能寫，只作用第一期）、`file_path`、`note`、結束欄位 `end_type`（`resigned|breach|converted|expired|void`）、`last_month text`（最後服務月份，含；作廢可空）、`end_date date`、`end_info jsonb`（通知日、經理、原因、免退…）、`created_by/at`、`updated_by/at`。每人 `end_type IS NULL` 只能一份（部分唯一索引）。
- `runs`：`month PK`、`source`（`system|import`）、`confirmed_by/at`、`people int`、`total int`。
- `lines`：`(month, contract_id) PK`、員工與門市快照、`base int`、`adjust int`、`amount int`（=base+adjust，≥0）、`status`（`pay|paused|makeup_only`）、`term_no`、`auto_renewed bool`、`note`。`paused` 的 amount 為 0 也要存（期滿順延的依據）。FK run ON DELETE CASCADE。
- `adjustments`：`id`、`contract_id`、`employee_code`、`pay_month`、`target_month`、`amount int ≠0`、`kind`（`makeup|clawback|leave_clawback`）、`reason`、`applied bool`、建立資訊。pay_month 已確認後不可增改刪。
- `refunds`：`id`、`contract_id UNIQUE`、`term_no`、`amount int`、`detail jsonb`（逐月）、`status`（`pending|confirmed|collected|waived`）、`confirmed_on/by`、`collected_on/by`、`waiver jsonb`、`note`。
- `events`：稽核 `id bigserial`、`at`、`actor`、`action`、`contract_id null`、`month null`、`detail jsonb`。
- 私有 bucket `pharmacist-guarantee-files`。

外鍵到 stores 用 ON DELETE SET NULL；不對 auth.users／profiles 加外鍵。

## 4. 計算（`lib/workspace/pharmacist-guarantee/calc.ts`，純函式，前後端與測試共用；金額規則**只寫在這裡**）
輸入：contracts、rates、lines（已確認）、adjustments、movements（離職、留停、復職、調店、入職）、stores、today。輸出：每份合約的期別（起訖含順延、月額、是否自動續約）、某月草稿名單、待處理、退款試算、每份合約摘要（目前第幾期第幾月、到期月、已發累計）。
- 已確認月份的留停以快照 `status='paused'` 或 `leave_clawback` 為準；未確認月份看異動。
- 已確認月份的金額永遠以快照為準，不重算。
- 匯入合約的異動只從 `imported_through` 之後的月份起算（離職日在之前但合約仍進行中 → 列待處理提示）。
- `schedule_override` 有列的月份用它，沒列的用月額；匯入合約的 `monthly_amount` 是續約時的金額。
- 每月名單、退款、確認都由**伺服器**用同一支函式重算，再把結果傳給 RPC；不可信任前端傳來的金額。
- 月份運算用整數（年×12+月），不用 `Date` 的時區推算；今天用台灣日期。

## 5. RPC（SECURITY DEFINER、`search_path public,pg_temp`、只授權 service_role；都帶 `p_actor uuid, p_expected_version int`，回傳含新 `version`）
錯誤字首：`WORKSPACE_CONFLICT`（409）、`WORKSPACE_LOCKED`（409）、`WORKSPACE_INVALID: 原因`（400，原因是給使用者看的中文）。
`workspace_pg_rate_save`、`workspace_pg_rate_delete`、`workspace_pg_contract_create`、`workspace_pg_contract_update`（只能改檔案、備註）、`workspace_pg_contract_end`（可同時建立新約與退款，單一交易）、`workspace_pg_contract_reopen`（撤銷終止：結束後沒有新約、退款仍是 pending 或沒有）、`workspace_pg_contract_void`、`workspace_pg_adjust_save`、`workspace_pg_adjust_delete`、`workspace_pg_month_confirm`（驗證順序、月份、amount=base+adjust、adjust 等於未套用補扣合計、合計一致、people=amount>0 的人數）、`workspace_pg_month_unlock`、`workspace_pg_refund_step`、`workspace_pg_import`（只能在完全沒有合約與確認月份時執行，整批單一交易）。
RPC 要自己守住不變量（唯一進行中、順序、鎖定、狀態流轉），不能只靠 API。

## 6. API `/api/workspace/pharmacist-guarantee/[[...path]]`（寫入都 `checkOrigin`；body 都帶 `version`）
| 方法 路徑 | 權限 | 內容 |
|---|---|---|
| GET `/?month=YYYY-MM` | view | `{version, caps:{view,edit,confirm,admin}, today, importedThrough, lastConfirmed, nextMonth, isEmpty, month:{month, state:'draft'\|'confirmed'\|'future', payDate, canConfirm, blockers:[文字], people, total, lines:[…], renewed:[…]}, contracts:[摘要], pending:[…], refunds:[…], adjustments:[…], rates:[…]}` 預設 month = nextMonth |
| GET `/contracts/:id` | view | 合約、各期、逐月（已發／預排）、補扣、退款、稽核（附姓名） |
| GET `/employees?q=` | edit | 在職藥師搜尋：員編、姓名、門市、縣市、區、可否簽約與原因 |
| POST `/quote` | edit | 試算起算月、期滿、月額、總額、錯誤 |
| POST `/contracts` | edit | 新簽 |
| PATCH `/contracts/:id` | edit | 檔案、備註 |
| POST `/contracts/:id/end-preview`、POST `/contracts/:id/end` | edit | `{type, endDate, noticeDate, approval, waive, newContract?}`；preview 回退款逐月明細 |
| POST `/contracts/:id/reopen`、`/contracts/:id/void` | edit | 必填原因 |
| POST `/adjustments`、DELETE `/adjustments/:id` | edit | |
| POST `/months/:m/confirm` | confirm | 帶 `expectedTotal`、`expectedPeople`，與伺服器重算不同 → 409 請重新整理 |
| POST `/months/:m/unlock` | admin | 必填原因 |
| GET `/months/:m/export` | view | 回 JSON 列（前端用 `downloadSheetsXlsx` 產檔） |
| POST `/refunds/:id/step` | edit | `{to, date, reason?}` |
| POST `/rates`、DELETE `/rates/:id` | admin | |
| POST `/files`（multipart）、GET `/files?path=` | edit／view | 簽名網址；path 必須屬於某份合約或本次上傳前綴，防任意讀取 |
| POST `/import/preview`（multipart xlsx）、POST `/import/commit` | admin | commit 重新收檔案與選項，由伺服器重新解析，不收前端解析結果 |
Supabase 一次最多回 1000 列：所有列表查詢都要分頁讀完（lines 一年就會超過 1000 列）。

## 7. 舊 Excel 匯入（`import-parse.ts`；來源檔在專案根目錄「藥師服務年限保證金.xlsx」，**不可提交進 git**，測試用的樣本要自己造假資料）
工作表「1年」「2年」「解約紀錄」「離職轉約異動清單」。欄 G 起是 2025-05 起逐月（第 1 列是年份合併格、第 2 列是月份）。儲存格註解要讀（xlsx 套件讀出來是 latin1 亂碼，需轉 utf8）。
- 已發放到 `through`（預設 = 今天已過 15 號 → 上個月，否則上上個月；畫面可改。以 2026-12-28 來說是 2026-11）。≤ through 的月份成為 `source=import` 的已確認月份與明細；之後的月份只用來核對預排。
- 合約期間以文字「YYYYMM-YYYYMM」為準。同一人有兩份約時，某月歸屬於期間含該月的**較新**那份。
- 一年約的金額排超過文字期滿月 = 自動續約。
- 已知案例（解析後必須正確，要有等價的假資料測試；以代號表示，本檔不記真實員編）：
  - 案例 A：新約 202512 起；舊表 2025-12 的 5,000 歸新約（base 7,000、adjust −2,000），2026-01 為 9,000。新約總額 168,000。
  - 案例 B：2 年約 202605–202804；金額整段早了一格（202604–202803）→ 往後移一格。2026-04 只有舊約的 5,000。
  - 案例 C：續約後 2026-11 起為 0 → 已離職或終止，最後服務月 2026-10；離職日與退款由使用者在預覽填（預設退款「待確認」30,000 = 續約期 2026-05～10）。**使用者 2026-12-28 確認：離職日 2026-12-31，得知要離職後就停發，30,000 元已收回（退款選 `collected`，收回日可空）。最後服務月（最後有發的月份）仍是 2026-10，與離職日不同月是正常的，不可因此補發 11、12 月或擋下匯入。** 通用功能仍保留：離職日可以留空先匯入（`end_date` 為 null，退款維持待確認），之後由 edit 權限在合約明細補填離職日，補填不改變金額與最後服務月，並留稽核。
  - 案例 D：調區後總額 96,000，override 2026-06～2027-02 為 0、2027-03 為 1,000、2027-04 為 4,000；區域 south，續約月額 4,000。
  - 案例 E（重複發放、次月歸 0）、案例 F（漏發、次月補）、案例 G（漏 2,000、次月補）：歷史明細 base/adjust 要對，amount 等於 Excel。
  - 案例 H：2026-11 為 0，2026-12 要補 4,000 → 產生 pay_month 2026-12 的補發。
  - 案例 I、案例 J：一年約續約後，2026-12 公司改兩年約（converted）。案例 K：做滿一年後改兩年。
  - 案例 L：調區終止、重簽南部。
  - 解約紀錄 7 筆：退款金額；「1年」A1 註解寫保證金已歸還 → `collected`（確認日取表上的日期，收回日未知）。金額要與該期已發合計相符，不符列警告。
  - 案例 M：2026-09-30 離職、已發 5,000，解約紀錄沒有 → 列入「需要使用者決定」，可選退款狀態 `pending`／`collected`（收回日可空）。**使用者 2026-12-28 確認：案例 M 的 5,000 元已收回，選 `collected`。**
  - 離職清單裡一年期滿後才離職的人（202604 結束）→ `expired`，不產生退款。
- **部門對應門市**（`import-parse.ts` 內自己包一層，不改共用的 `supervisor-pnl/store-match.ts`）：名稱先比（含「名稱＋店」，例如「021新店」→ 代號 0021 簡稱「新店店」；「010小港」依名稱對到小港店 0011，不是代號 0010）。名稱完全對不到時，才用三碼代號對「唯一」一家（忽略前導 0 與字尾英文字母，例如 029 → 0029B），並列警告「部門名稱與系統不同，依代號對到 X，請核對」。代號對到多家（例如 0015、0015B）不猜。
- **藥師門市改用系統目前門市**：只套用在匯入界線之後仍有月份的合約（未結束，或已登錄期滿但仍未到期，以及接續的新約）；已結束的舊約與已發放明細保留 Excel 門市。目前門市 = `store_employees` 該員 `is_active` 且 `store_id` 不為空的列（員編不分大小寫）；沒有就保留 Excel 門市；多列在職且門市不同也保留 Excel 並列警告。界線之後有調店的人改存「第一筆界線後調店的原門市」（`old_value` 門市名稱，須唯一；對不到就用界線以前最後一筆調店的新門市；再沒有就保留 Excel 門市並警告），之後各月由 `calc.ts` 的 `storeAt` 依異動換成新門市；預覽名單加註「YYYY-MM-DD 調到 X」。合約的 `region_key`、`monthly_amount` 一律仍依 Excel 部門與金額；界線前跨區提示照常。預覽與寫入走同一套邏輯。
- 預覽要列：合約數、每月人數與金額（Excel 對系統）、差異與原因、需要使用者決定的項目、系統查無的員編、匯入界線以前就調到合約區以外的人（第 1 節第 8 點）、「門市改用系統目前門市」名單（員編、姓名、Excel 部門、系統門市）。
- **驗收數字**：匯入後 2026-12 草稿 = **75 人、475,000 元**（含案例 H 補 4,000）。2025-05～2026-11 每月合計 = Excel 三張表合計，唯一差異是 2026-04 少 7,000（案例 B 填錯格）。2027-04 期滿的合約 = 38 份。

## 8. 畫面（Vue，元件放 `vue-workspace/src/components/pharmacist-guarantee/`，`Pharmacists.vue` 只加分頁）
子分頁：**每月名單**（預設）、**合約**、**加盟店藥師**（見下）、**待處理**（有數量徽章）、**退款**、**金額表**（admin 可改，其他人唯讀）、**匯入舊資料**（admin 且尚無資料時才出現）。
- 每月名單：月份切換、「12 月份（1/15 發放）」、人數、總額、狀態；表格門市、員編、姓名、年限、第幾期第幾月、本月金額、補扣、實發、備註；確認前跳對話框顯示人數與總額；鎖定後顯示誰在何時確認；匯出按鈕只在已確認時可按，並說明原因；補發扣回在同一頁新增。
- **加盟店藥師（2026-12-30 使用者定案：FKF 不列入匯出、獨立分頁）**：員編 `FKF` 開頭（不分大小寫、去頭尾空白）是加盟店藥師，判斷函式 `isFranchisePharmacist`（`months.ts`，前後端共用）。
  - 匯出 Excel 不含 FKF（伺服器端 `exportRows` 過濾）。
  - 「加盟店藥師」分頁（有檢視權限就看得到）：當月名單（月份切換、人數、總額、狀態、明細、補發扣回）與加盟店藥師合約清單（篩選、看明細）。不放確認、匯出、解除鎖定、新增合約；補發扣回依編輯權限。
  - 「每月名單」與「合約」分頁不列 FKF（含自動續約提示、補發扣回區塊、人數、總額），所以每月名單的人數總額＝匯出檔；有加盟店藥師時提示其人數金額。新增補發扣回的合約選單只列該分頁的人。
  - 確認／解鎖仍是全月一起（快照、`expectedTotal`／`expectedPeople` 含加盟）；確認對話框分列直營、加盟、合計。
  - 待處理、退款分頁全部一起列，FKF 姓名旁標「加盟店」。計算規則、金額、資料庫不變。
- 合約：搜尋員編姓名；篩選狀態、年限、區、到期月；新簽對話框（選人 → 選年限 → 簽約日 → 即時試算 → 破例勾選才出現經理欄位）。明細看逐月時間軸與歷史。
- 終止對話框先選原因，再顯示退款逐月明細。
- 沒有對應權限的按鈕不顯示。手機 390 寬不可整頁橫向捲動。沿用現有樣式與 `Modal.vue`；對話框未存變更要有放棄確認，且設定 `tab.dirty`。
- 所有文字用台灣白話繁中，金額千分位，錯誤要說明怎麼處理。

## 9. 限制
- 只連 DEV；正式區 SQL 只寫檔不套用。補丁 **178**（權限碼）、**179**（資料表、函式、bucket），各四個檔（`.sql`／`.precheck.readonly.sql`／`.verify.sql`／`.rollback.sql`），放 `m9-sql/`；DEV 遷移 `supabase/workspace-dev/20261228130000_pharmacist_guarantee_permissions(.rollback).sql`、`20261228140000_pharmacist_guarantee_core(.rollback).sql`；套用腳本 `scripts/apply-workspace-pharmacist-guarantee-dev.cjs`。DEV 測試角色 `vue_workspace_pg_view|edit|confirm|admin`。
- 工作目錄有別的對話尚未提交的盤點輪盤等變更：不可還原、不可 `git add/commit/stash/checkout`，共用檔只加最小段落。
