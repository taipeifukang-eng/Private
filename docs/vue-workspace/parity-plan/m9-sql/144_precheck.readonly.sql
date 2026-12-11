-- 補丁 144 套用前預檢（唯讀，只有 SELECT）。第 1 段 ok 欄應全為 true 才可套用（套用檔本身也有同樣的守衛，不符會中止）。
-- 144 必須在 133、135、141、143 之後套用。
-- 第 1 段：相依物件與函式本文版本
SELECT '補丁 133 workspace_roster_init_month 存在、jsonb、本文為補丁 133 版（c5136606c8d70e5ac584fc666e1b95ff）或 144 新版（24696fce644e3fac6b30f421343aab78）' AS item,
  COALESCE((SELECT pg_get_function_result(oid)='jsonb' AND prosecdef AND md5(replace(prosrc,chr(13),'')) IN ('c5136606c8d70e5ac584fc666e1b95ff','24696fce644e3fac6b30f421343aab78') FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_init_month(uuid,text,uuid,boolean,text,timestamp with time zone)')),false) AS ok
UNION ALL SELECT '補丁 135 workspace_roster_recompute(10 參數) 存在、jsonb、本文為補丁 135 版（49664794c27169a92b9f27d3137510ee）或 144 新版（fa42a903ba96ee1ac6075314a9a4bb63）', COALESCE((SELECT pg_get_function_result(oid)='jsonb' AND prosecdef AND md5(replace(prosrc,chr(13),'')) IN ('49664794c27169a92b9f27d3137510ee','fa42a903ba96ee1ac6075314a9a4bb63') FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_recompute(uuid,text,text,text,uuid,boolean,boolean,text,text,text)')),false)
UNION ALL SELECT '補丁 80 workspace_roster_apply_store_month 本文為補丁 80 版（f9d7cc7d897a2c05eafce5debb5445e1，144 不動它）', COALESCE((SELECT md5(replace(prosrc,chr(13),''))='f9d7cc7d897a2c05eafce5debb5445e1' FROM pg_proc WHERE oid=to_regprocedure('public.workspace_roster_apply_store_month(uuid,uuid,text,boolean,boolean,text)')),false)
UNION ALL SELECT '補丁 15/98 workspace_staff_month_locked(uuid,text,text) 存在', to_regprocedure('public.workspace_staff_month_locked(uuid,text,text)') IS NOT NULL
UNION ALL SELECT '補丁 141 欄位 monthly_staff_status.partial_month_event_date 存在', EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='monthly_staff_status' AND column_name='partial_month_event_date')
UNION ALL SELECT '補丁 141 monthly_status CHECK 含 cross_store_support', EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.monthly_staff_status'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%cross_store_support%')
UNION ALL SELECT '補丁 143 雙店長兩張資料表存在', to_regclass('public.employee_dual_store_assignments') IS NOT NULL AND to_regclass('public.employee_dual_store_assignment_stores') IS NOT NULL
UNION ALL SELECT '補丁 143 workspace_dual_info／workspace_dual_state 存在', to_regprocedure('public.workspace_dual_info(text,uuid,text)') IS NOT NULL AND to_regprocedure('public.workspace_dual_state(text,uuid,text)') IS NOT NULL
UNION ALL SELECT '補丁 143 valid_movement_type 含 dual_store_assign／dual_store_end', EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.employee_movement_history'::regclass AND conname='valid_movement_type' AND pg_get_constraintdef(oid) LIKE '%dual_store_assign%' AND pg_get_constraintdef(oid) LIKE '%dual_store_end%');

-- 第 2 段：影響範圍（資訊用，不是 ok 欄）。144 只換函式本文，不改任何資料列；下列數字是「之後重算時會受新規則影響」的現況。
SELECT '雙店長段（未作廢）數' AS item,
  CASE WHEN to_regclass('public.employee_dual_store_assignments') IS NULL THEN NULL
       ELSE (xpath('/row/c/text()', query_to_xml('select count(*) c from public.employee_dual_store_assignments where voided_at is null', false, true, '')))[1]::text::int END AS n
UNION ALL SELECT '名單列：monthly_status=dual_store_manager', (SELECT count(*) FROM public.monthly_staff_status WHERE monthly_status='dual_store_manager')
UNION ALL SELECT '名單列：monthly_status=cross_store_support', (SELECT count(*) FROM public.monthly_staff_status WHERE monthly_status='cross_store_support')
UNION ALL SELECT '名單列：monthly_status=leave_return（已是新狀態）', (SELECT count(*) FROM public.monthly_staff_status WHERE monthly_status='leave_return')
UNION ALL SELECT '名單列：full_month＋原因「復職」（舊寫法；之後重算同月復職事件會改成 leave_return，正職區塊 1→3）', (SELECT count(*) FROM public.monthly_staff_status WHERE monthly_status='full_month' AND partial_month_reason='復職')
UNION ALL SELECT '名單列：is_dual_position=true', (SELECT count(*) FROM public.monthly_staff_status WHERE is_dual_position)
UNION ALL SELECT '異動歷史：雙店長類型列數（143 之前應為 0）', (SELECT count(*) FROM public.employee_movement_history WHERE movement_type IN ('dual_store_assign','dual_store_end'));

-- 第 3 段：2026-12 仍標示雙職務或雙店長的名單列（X6 補登記雙店長前的對照用；唯讀）
SELECT s.store_code, m.year_month, m.employee_code, m.employee_name, m.monthly_status, m.partial_month_reason, m.is_dual_position, m.is_acting_manager, m.status
FROM public.monthly_staff_status m JOIN public.stores s ON s.id=m.store_id
WHERE m.year_month='2026-12' AND (m.monthly_status='dual_store_manager' OR m.is_dual_position)
ORDER BY m.employee_code, s.store_code;
