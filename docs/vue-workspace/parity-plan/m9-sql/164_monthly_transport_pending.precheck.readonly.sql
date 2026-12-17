-- 唯讀預檢（補丁 164，只有 SELECT）：前置表是否存在、暫存表／函式／觸發器是否已套用、monthly_staff_status 現有觸發器（確認沒有同名）。
SELECT to_regclass('public.monthly_staff_status') IS NOT NULL AS has_status_table,
       to_regclass('public.stores') IS NOT NULL AS has_stores,
       to_regclass('public.monthly_transport_pending') IS NOT NULL AS pending_table_already_applied,
       to_regprocedure('public.workspace_save_monthly_transport_pending(uuid,uuid,text,jsonb,jsonb)') IS NOT NULL AS save_fn_already_applied,
       (SELECT string_agg(tgname, ', ' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'public.monthly_staff_status'::regclass AND NOT tgisinternal) AS existing_triggers;
