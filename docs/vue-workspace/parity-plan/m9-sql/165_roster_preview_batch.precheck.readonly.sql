-- 唯讀預檢（補丁 165，只有 SELECT）：workspace_roster_init_month 存在且本文 md5（忽略 CR）＝補丁 144 版 24696fce644e3fac6b30f421343aab78；分批預覽函式是否已存在；monthly_staff_status 要插入的欄位數（排除 generated／identity 與 id）。
SELECT to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)') IS NOT NULL AS has_init_fn,
       (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)')) AS init_fn_md5,
       '24696fce644e3fac6b30f421343aab78' AS expected_md5,
       to_regprocedure('public.workspace_roster_preview_batch(uuid,text,uuid[],jsonb,boolean)') IS NOT NULL AS batch_fn_already_applied,
       to_regprocedure('public.workspace_roster_preview_month(uuid,text,uuid,boolean)') IS NOT NULL AS preview_month_fn_still_there,
       (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status' AND is_generated='NEVER' AND is_identity='NO' AND column_name<>'id') AS seedable_columns;
