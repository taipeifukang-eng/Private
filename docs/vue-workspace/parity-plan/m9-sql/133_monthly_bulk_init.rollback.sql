-- 還原補丁 133：刪兩支函式、monthly_init_runs 執行紀錄表（**歷史紀錄會消失**；要保留請先自行備份該表）、唯一索引（新舊兩個名稱都刪），
-- 並把「刪除謝秉睿重複列」還原：c57537d0-368e-40c5-8f4a-b5a765c7e587 整列放回、0020 2025-12 月摘要的人數還原，最後刪掉備份表。可重複執行。
-- 注意：還原後 0020 2025-12 FK0842 又會有兩列相同資料（回到套用前狀態），之後重套 133 會再走一次刪除步驟。
-- 不動其他人員名單資料列：已由「全門市初始化」建立的名單列、monthly_staff_adjustment_log 的 roster_row 紀錄都會保留
-- （若要連同已建立的名單一起還原，必須用套用前的備份另行處理，本檔不做）。權限碼 monthly.status.init_all 屬補丁 132，請用 132 的 rollback。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP FUNCTION IF EXISTS public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamptz);
DROP FUNCTION IF EXISTS public.workspace_roster_recompute_month_all(uuid,text,boolean);
DROP TABLE IF EXISTS public.monthly_init_runs;
-- 索引要先刪：放回的重複列會違反唯一索引
DROP INDEX IF EXISTS public.monthly_staff_status_store_month_code_type_uk;
DROP INDEX IF EXISTS public.monthly_staff_status_store_month_code_uk;
DO $rb$
BEGIN
  IF to_regclass('public._m9_backup_133_dup') IS NOT NULL THEN
    INSERT INTO public.monthly_staff_status SELECT * FROM public._m9_backup_133_dup b WHERE NOT EXISTS(SELECT 1 FROM public.monthly_staff_status m WHERE m.id=b.id);
  END IF;
  IF to_regclass('public._m9_backup_133_dup_summary') IS NOT NULL THEN
    UPDATE public.monthly_store_summary x SET total_employees=b.total_employees, confirmed_count=b.confirmed_count, updated_at=b.updated_at FROM public._m9_backup_133_dup_summary b WHERE b.id=x.id;
  END IF;
END $rb$;
DROP TABLE IF EXISTS public._m9_backup_133_dup;
DROP TABLE IF EXISTS public._m9_backup_133_dup_summary;
COMMIT;
