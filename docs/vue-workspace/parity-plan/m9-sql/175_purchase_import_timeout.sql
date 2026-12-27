-- M9 正式區補丁 175「員購匯入：放寬整月換新的時間上限」（2026-12-27 寫好；套用要使用者逐次同意）。
-- 白話：網站呼叫資料庫單次最多 8 秒，整月約 5,000 筆的匯入會超時而整筆取消。只把 employee_purchase_replace_month 放寬到 60 秒，其他功能不變。
-- 不改資料、資料表與函式內容。可重複執行。之後若重跑補丁 174，要再跑一次本補丁（重建函式會清掉這個設定）。
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER FUNCTION public.employee_purchase_replace_month(jsonb, jsonb) SET statement_timeout = '60s';
NOTIFY pgrst, 'reload schema';
COMMIT;
