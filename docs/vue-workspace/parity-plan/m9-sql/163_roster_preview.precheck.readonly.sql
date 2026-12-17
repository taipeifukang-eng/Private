-- 唯讀預檢（補丁 163，只有 SELECT）：workspace_roster_init_month 存在且本文 md5（忽略 CR）＝補丁 144 版 24696fce644e3fac6b30f421343aab78；預覽函式是否已存在。
SELECT to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)') IS NOT NULL AS has_init_fn,
       (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)')) AS init_fn_md5,
       '24696fce644e3fac6b30f421343aab78' AS expected_md5,
       to_regprocedure('public.workspace_roster_preview_month(uuid,text,uuid,boolean)') IS NOT NULL AS preview_fn_already_applied;
