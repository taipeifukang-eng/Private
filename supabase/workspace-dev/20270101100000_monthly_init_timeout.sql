-- M9 正式區補丁 186「每月人員名單初始化／重算：放寬時間上限」（2027-01-01 寫好；套用要使用者逐次同意）。
-- 白話：網站呼叫資料庫單次最多 8 秒，全門市初始化約需 10 秒，會超時而整筆取消。只把下面兩支函式放寬到 110 秒（小於網站等待的 120 秒），其他功能不變。
-- 不改資料、資料表、函式內容、search_path 與權限。可重複執行。之後若重建這兩支函式（重跑 133、144、168 等），要再跑一次本補丁（重建會清掉這個設定）。
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER FUNCTION public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz) SET statement_timeout = '110s';
ALTER FUNCTION public.workspace_roster_recompute_month_all(uuid,text,boolean) SET statement_timeout = '110s';
NOTIFY pgrst, 'reload schema';
COMMIT;
