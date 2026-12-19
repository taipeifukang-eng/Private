-- 唯讀預檢（補丁 170，只有 SELECT）：前置表 stores 存在、6 張表與函式是否已套用、芊美門市是否查得到（別名種子）。
SELECT to_regclass('public.stores') IS NOT NULL AS has_stores,
       to_regclass('public.supervisor_pnl_years') IS NOT NULL AS years_table_already_applied,
       to_regprocedure('public.workspace_supervisor_pnl_save(uuid,integer,integer,jsonb)') IS NOT NULL AS save_fn_already_applied;
SELECT id, store_code, store_name, short_name, is_active FROM public.stores WHERE short_name IN ('芊美', '芊美店') ORDER BY store_code;
