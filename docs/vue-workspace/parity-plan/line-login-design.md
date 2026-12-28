# LINE 登入開發設計（測試區版本）

依據：`line-login-spec.md`（規格）。這份是分工合約，介面名稱與回應格式以此為準；要改先改這份。

## 1. 不可違反的原則

1. `LINE_LOGIN_ENABLED` 不是 `"true"` 時，網站行為必須與現在完全相同：不查新資料表、不顯示新按鈕、API 回 404，「新增使用者」仍連到公開註冊頁，`action=create` 仍回原本的 400。正式區還沒有新資料表，所以這點是硬性要求。
2. 原本的密碼登入、註冊、忘記密碼流程不改（唯一例外：忘記密碼遇到內部代號信箱時不寄信，回同一句話）。
3. 不改 RLS、不改既有資料表與函式、不新增權限碼。
4. 祕密（Channel Secret、LINE token、授權碼、一次性憑證、邀請權杖、state）不得出現在 log、錯誤訊息、稽核紀錄、回應（邀請權杖只在建立當下回傳一次）。
5. 錯誤訊息一律繁體中文白話。

## 2. 環境變數

| 名稱 | 說明 |
|---|---|
| `LINE_LOGIN_ENABLED` | `"true"` 才開啟 |
| `LINE_LOGIN_CHANNEL_ID`、`LINE_LOGIN_CHANNEL_SECRET` | 與工具系統共用的 Channel |
| `LINE_LOGIN_BASE_URL` | 本站對外網址（無結尾斜線）。Callback 固定為 `${BASE}/api/workspace/auth/line/callback`；綁定連結也用它 |
| `LINE_LOGIN_MOCK_BASE` | 模擬 LINE 伺服器網址。只有 `deploymentOf()==="local"`、連 DEV 資料庫、且主機是 localhost/127.0.0.1 時才採用；其他情況忽略並用真正的 LINE |

任何一個必填值缺少 → 視為未開啟，伺服器只記「LINE 登入設定不完整」。

## 3. 資料庫（DEV：`supabase/workspace-dev/20261229100000_line_login.sql` 與 `.rollback.sql`）

四張表都啟用 RLS、不建政策，並對 PUBLIC/anon/authenticated 收回全部權限，只授權 service_role。主檔可重複執行。

- `line_login_accounts`：`user_id uuid PK → auth.users ON DELETE CASCADE`、`line_user_id text UNIQUE NOT NULL`、`display_name`、`picture_url`、`bound_at`、`bound_via ('invite'|'self')`、`last_login_at`
- `line_login_invites`：`id`、`user_id → auth.users CASCADE`、`token_hash text UNIQUE`、`created_by uuid`（不設外鍵）、`created_at`、`expires_at`、`used_at`、`revoked_at`、`revoke_reason`、`failed_attempts int default 0`。部分唯一索引：每個 user_id 最多一筆 `used_at IS NULL AND revoked_at IS NULL`
- `line_login_states`：`id`、`state_hash UNIQUE`、`browser_hash`、`purpose ('login'|'invite'|'self')`、`code_verifier`、`nonce`、`invite_id → invites CASCADE`、`user_id → auth.users CASCADE`（self 用）、`redirect_path`、`created_at`、`expires_at`（10 分鐘）、`consumed_at`；綁定待完成用：`ticket_hash UNIQUE`、`line_user_id`、`line_display_name`、`line_picture_url`、`ticket_expires_at`（10 分鐘）、`completed_at`
- `line_login_events`：`id`、`event`、`actor_id`、`target_user_id`、`target_label`（員編＋姓名快照）、`detail jsonb`、`created_at`。不設外鍵，避免擋住刪除使用者

雜湊一律 SHA-256 hex，在 Node 端算好才傳入。

RPC（全部 `SECURITY DEFINER`、`SET search_path = public, pg_temp`、只授權 service_role、回傳 jsonb；業務上的拒絕用 `{ok:false, code:'…'}` 回傳，**不可用 RAISE**，否則錯誤次數會被還原）：

| 函式 | 行為 |
|---|---|
| `line_login_begin(p_state_hash,p_browser_hash,p_purpose,p_code_verifier,p_nonce,p_invite_token_hash,p_user_id,p_redirect_path)` | 建立 state；purpose=invite 時檢查邀請有效；順手刪 1 天前的舊 state。回 `{ok}` |
| `line_login_consume_state(p_state_hash,p_browser_hash)` | 單一 UPDATE 條件更新（未用、未過期、browser 相符），保證併發只有一個成功。回 purpose、code_verifier、nonce、state_id、user_id、invite_id、redirect_path |
| `line_login_set_ticket(p_state_id,p_ticket_hash,p_line_user_id,p_display_name,p_picture_url)` | 只允許已 consumed、purpose=invite、尚無 ticket 的列；先檢查此 LINE 是否已綁他人 |
| `line_login_ticket_info(p_ticket_hash,p_browser_hash)` | 回 LINE 名稱、頭像、對象姓名、剩餘次數 |
| `line_login_bind_by_ticket(p_ticket_hash,p_browser_hash,p_employee_code)` | 依序鎖 state、invite、profile；重查邀請有效、對象未綁定、LINE 未被用、對象不是管理員等級、帳號未停用；員編（trim＋大寫）比對，錯誤則 `failed_attempts+1`，滿 5 次作廢；成功寫 accounts、invite.used_at、state.completed_at、event。唯一鍵衝突要接住並回 code |
| `line_login_bind_self(p_user_id,p_line_user_id,p_display_name,p_picture_url)` | 本人綁定 |
| `line_login_lookup(p_line_user_id)` | 回 user_id 或 null |
| `line_login_touch(p_user_id,p_line_user_id,p_display_name,p_picture_url)` | 登入成功：更新名稱頭像與 last_login_at、寫 event |
| `line_login_create_invite(p_actor,p_user_id,p_token_hash,p_expires_at)` | 鎖對象；已綁定、無員編、管理員等級、員編重複 → 拒絕；作廢舊邀請；新增；寫 event |
| `line_login_unbind(p_actor,p_user_id,p_reason)` | 刪綁定、作廢未用邀請；寫 event；沒有綁定也回 ok 並標示 |
| `line_login_revoke_invites(p_actor,p_user_id,p_reason)` | 作廢未用邀請 |
| `line_login_log(p_event,p_actor,p_target,p_detail)` | 寫 event |

代碼：`invite_invalid`（不存在／用過／作廢）、`invite_expired`、`invite_locked`、`already_bound`、`line_taken`、`admin_target`、`no_employee_code`、`duplicate_employee_code`、`disabled`、`code_mismatch`（附 `remaining`）、`ticket_invalid`、`state_invalid`、`not_found`。

管理員等級＝`profiles.role='admin'` 或有生效（is_active 且未到期）的角色代碼在 `lib/workspace/user-management-rules.ts` 的 `ADMIN_LEVEL_ROLE_CODES`。停用＝`auth.users.banned_until > now()`。

套用腳本：`scripts/apply-workspace-line-login-dev.cjs`，比照 `scripts/apply-workspace-purchase-leavers-dev.cjs`。

## 4. 伺服器程式 `lib/workspace/line-login/`

- `rules.ts`（純函式、不得 import 任何模組，Vue 與 Next 共用）：`INTERNAL_EMAIL_DOMAIN = "line-only.fk.invalid"`、`isInternalEmail(email)`、`displayEmail(email)`（代號 → `""`）、`maskName(name)`（王小明 → 王○明、兩字 → 王○）、`LineStatus = "none"|"invited"|"expired"|"bound"`、`lineStatusOf(...)`、`LINE_ERROR_TEXT: Record<code,string>`、`INVITE_DAYS = 3`、`MAX_CODE_ATTEMPTS = 5`、`isMobileUserAgent(ua)`
- `config.ts`：`lineLoginConfig(env)` 回設定或 null；`lineEndpoints(env)`（授權、token、profile 網址，含 mock 判斷）
- `crypto.ts`：`randomToken()`（32 bytes base64url）、`sha256Hex()`、PKCE S256
- `line-client.ts`：`buildAuthorizeUrl`（scope `profile openid`、state、nonce、PKCE；空白編成 `%20`；電腦帶 `prompt=login consent`、手機不帶）、`exchangeCode`（逾時 10 秒）、`fetchProfile`。驗證 id_token：用 LINE 的 `/oauth2/v2.1/verify`（id_token＋client_id＋nonce），`sub` 必須等於 profile 的 userId。實作前查 LINE 官方文件確認參數
- `session.ts`
  - `signInAsUser(userId)`：`getUserById` → 不存在或停用則拒絕 → 取 auth email → `generateLink({type:'magiclink'})` → 回傳 user.id 必須等於 userId → `sessionClient().auth.verifyOtp({token_hash,type})` → 再核對 user.id。一次性憑證被別的登入作廢時重試一次；429 回「登入人數較多，請稍後再試」
  - `signOutEverywhere(userId)`：代產生憑證 → 不帶 cookie 的一次性 client 兌換 → `signOut({scope:'global'})`。停用中的帳號無法兌換，所以要在停用之前執行

## 5. API（全部 `dynamic = "force-dynamic"`、`Cache-Control: no-store`；POST 都要 `checkOrigin`）

公開（`app/api/workspace/auth/line/…`）：

| 路由 | 內容 |
|---|---|
| `GET status` | `{enabled}`；未開啟回 `{enabled:false}`（200） |
| `POST start` | `{purpose:"login"|"invite", token?, redirect?}` → `{url}`。請求主機不等於 BASE 主機 → `{switchOrigin}`，前端帶著目前的路徑與 hash 換到該網址。設 httpOnly cookie `fk-line-browser`（SameSite=Lax、path `/api/workspace/auth/line`、https 時 secure、10 分鐘；已有就沿用，才能多分頁並行）。redirect 用 `safeRedirectPath` |
| `POST invite` | `{token}` → `{valid, name（遮罩）, expiresAt}` 或 `{valid:false, code, message}` |
| `GET callback` | 見下 |
| `GET bind` | `{lineName, linePicture, name（遮罩）, remaining}`；憑 httpOnly cookie `fk-line-ticket` |
| `POST bind` | `{employeeCode}` → 成功 `{success:true, loggedIn, redirect}`；失敗 `{error, code, remaining?}`。綁定成功但登入失敗時 `loggedIn:false`，請對方改按 LINE 登入 |

Callback：
1. 使用者在 LINE 按取消（`error=access_denied`）→ 轉 `#/line-result?code=cancelled`
2. consume_state 失敗 → `code=state_invalid`（文字說明：請在同一個瀏覽器重新按一次）
3. 換 token、驗身分；失敗 → `code=line_failed`
4. login：查綁定；沒有 → `code=not_bound`；停用 → `code=disabled`；成功 → 303 到 redirect，沒有 redirect 時到 `/`（舊版登入頁來的）或 `/workspace/index.html`（新版來的），由 start 帶入的 redirect 決定
5. invite：set_ticket → cookie `fk-line-ticket` → `/workspace/index.html#/line-bind`
6. self：核對目前登入者就是 state 的 user_id → bind_self → `#/line-result?code=self_bound`
轉址目標一律是 BASE 站內路徑。網址不得留下 code／state。

使用者管理（`app/api/workspace/users/line/route.ts`，新檔）：
- 權限：與「重置密碼」相同，操作者 `profiles.role==='admin'`。理由：發綁定連結、解除綁定等同可取得別人的帳號
- `POST {action:"invite", id}` → `{url, expiresAt, name}`，url = `${BASE}/workspace/index.html#/line-invite/<token>`。離職（員工主檔有資料且全部離職，用 `isSearchableColleague` 的邏輯）、停用、沒有生效角色 → 拒絕
- `POST {action:"unbind", id}`：解除並全域登出；只用 LINE 的帳號（內部代號）同時把密碼換成隨機值（不回傳、不記錄）
- `POST {action:"signout", id}`：只做全域登出（內部代號帳號同樣清密碼），用於解除綁定或恢復登入時登出失敗
- `reset-password`（路由與舊版 server action）拒絕內部代號帳號
- `POST {action:"disable", id}`：不可停用自己；先全域登出、再 ban `876000h`、作廢邀請
- `POST {action:"enable", id}`：解除 ban，並立刻全域登出一次，避免停用前的舊登入復活
- `POST {action:"self-start", password}`：管理員等級的本人綁定；先用一次性 client 驗證目前密碼（驗證後把該次登入登出），再建立 purpose=self 的 state，回 `{url}`
- `GET ?events=<userId>`：最近 50 筆紀錄
- 登出失敗不可讓停用失敗，要在回應的 `warning` 說明

既有 `app/api/workspace/users/route.ts`（只在開啟時多做）：
- `GET`：回應加 `lineLogin:true`、`currentUserIsAdminLevel`；每位使用者加 `line:{status, display_name, picture_url, bound_at, last_login_at, invite_expires_at}`、`is_line_only`（內部代號）、`is_resigned`、`is_admin_level`；`capabilities.line` = 操作者是否可用 LINE 操作
- `GET ?employees=<關鍵字>`：需 `user.user.create`；從 `store_employees` 搜員編或姓名（至少 2 字、上限 30、排除離職；同員編多筆合併），回 `{employees:[{employee_code,name,store,position,account_id}]}`
- `GET ?roles=1`：可選角色（啟用、非管理員等級）；沒有 `role.user_role.assign` 回空陣列
- `POST action=create`：需 `user.user.create`；有選角色時另需 `role.user_role.assign`。欄位 `full_name`、`employee_code`（必填、大寫、不可重複）、`department`、`job_title`、`email`（選填）、`role_ids`。不接受管理員等級角色（訊息：請先建立一般帳號，完成後再到角色管理加入）。用 `createUser({email, email_confirm:true, user_metadata:{full_name}})`，沒填 Email 就用 `<隨機uuid>@line-only.fk.invalid` 並把 `profiles.email` 設為空字串。不設密碼。任何一步失敗就刪掉這次剛建立的帳號。寫 event
- 使用者的 email 一律經 `displayEmail`

其他：`forgot-password` 遇到內部代號不寄信；`app/layout.tsx` 傳給 Navbar 的 email 經 `displayEmail`，Navbar 裡 `email[0]` 要能承受空字串；其他會顯示 auth email 的地方同樣處理。

## 6. 畫面

- `LoginForm.vue`、`app/login/page.tsx`：開啟時在密碼表單上方顯示綠色「使用 LINE 登入」，密碼登入保留在下方；未開啟時畫面與現在相同。`Login.vue` 的 redirect 要傳進去
- 公開頁（登錄 `WORKSPACE_PUBLIC_PAGES`）：`/line-invite/:token` LineInvite.vue、`/line-bind` LineBind.vue、`/line-result` LineResult.vue，套用 PublicShell；手機為主
- `Users.vue`（開啟時）：
  - 「新增使用者」改為開視窗：先搜尋員工名單帶入，或「手動輸入」（標示不在員工名單）；選角色；成功後直接問要不要發 LINE 綁定連結，店長提示到「店長管理」指派門市
  - 新增「LINE」欄：未邀請／已邀請（到期日）／邀請已過期／已綁定（頭像、名稱、綁定日）；加 LINE 狀態篩選、「已離職未停用」提醒與篩選
  - 列操作：LINE 綁定邀請、解除綁定、停用／恢復登入；自己那列且為管理員等級顯示「綁定我的 LINE」。不可用的動作要說明原因
  - 邀請視窗：QR Code（用根目錄的 `qrcode` 套件，寫法參考 `ResourceAttachmentPanel.vue`）、複製連結、LINE 分享（`https://line.me/R/share?text=` 或官方現行格式，實作前查文件）、到期時間、「重新產生會讓舊連結失效」
  - 危險動作要有確認視窗
  - `is_line_only` 的人不顯示「重置密碼」，登入帳號顯示「未填」
- 新增的元件放 `vue-workspace/src/components/users/`，Users.vue 不要塞太大

## 關閉開關（回退）前要做的事

開關關掉後，`users/line` 一律 404，畫面沒有「恢復登入」。所以：
- 關閉前先把停用中的帳號恢復（或之後到 Supabase 後台解除）。
- 沒有 Email 的帳號在關閉期間無法登入；清單帳號欄是空白，對它按「重置密碼」也沒有用。

## 7. 測試

- `scripts/mock-line-server.cjs`：模擬 authorize（簡單表單，可帶入要登入的 LINE ID 與名稱，也可取消）、token（驗證 client_id、secret、redirect_uri、PKCE、code 單次使用）、verify、profile。只聽 127.0.0.1
- `scripts/workspace-backend.cjs` 支援環境變數 `WORKSPACE_PORT`（未設時行為不變）
- 單元 `tests/unit/LL01/`；資料庫 `tests/integration/LL01.line-login-db.spec.ts`；API `LL02.line-login-api.spec.ts`；劇本 `tests/e2e/LL03.line-login-journey.e2e.spec.ts`
- 開關關閉時的回歸：P06、W22 既有測試要照樣通過
- 本機測試站用 **3012**（3002 有別的工作在用，不可停止或佔用），`E2E_BASE_URL=http://localhost:3012`
- 測試帳號一律 `@example.test` 與專用前綴，結束後刪除並重查為 0
