-- 補丁 180 唯讀預檢（單一 SELECT；查正式區請用唯讀工具）。
-- 欄位：item、value、ok（人數列只供參考，ok 為 NULL）。
-- 「最新狀態異動」只看日期 <= 台北今天的紀錄；第二個人數是其中另有未來日期狀態異動（例如已登記回任）的人，需人工判斷。
WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Taipei')::date AS d),
latest AS (
  SELECT DISTINCT ON (h.employee_code) h.employee_code, h.movement_type
  FROM public.employee_movement_history h, today
  WHERE h.movement_type IN ('onboarding','store_transfer','leave_without_pay','return_to_work','resignation') AND h.movement_date <= today.d
  ORDER BY h.employee_code, h.movement_date DESC, h.created_at DESC NULLS LAST, h.id DESC
),
bad AS (
  SELECT l.employee_code FROM latest l
  WHERE l.movement_type = 'resignation'
    AND EXISTS (SELECT 1 FROM public.store_employees s WHERE s.employee_code = l.employee_code AND s.is_active)
),
fn AS (
  SELECT (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()')) AS a,
         (SELECT md5(replace(prosrc,E'\r','')) FROM pg_proc WHERE oid = to_regprocedure('public.workspace_movement_update(uuid,uuid,jsonb)')) AS u
),
trg AS (
  SELECT count(*) AS n FROM pg_trigger WHERE tgrelid = 'public.employee_movement_history'::regclass AND NOT tgisinternal
    AND tgfoid = to_regprocedure('public.auto_handle_employee_movement()')
)
SELECT 'auto_handle_employee_movement md5（168 版或 180 版）' AS item, fn.a AS value, COALESCE(fn.a IN ('d34e1e9ecebeb7ef57c15e76f27db325','41e275da5ac410f599b6e4f6d260cfe7'), false) AS ok FROM fn
UNION ALL SELECT 'workspace_movement_update md5（143 版或 180 版）', fn.u, COALESCE(fn.u IN ('8e1fc27c0dd26936dbb78897934d4c69','9caca45ead3d5d5354e8759879247f6a'), false) FROM fn
UNION ALL SELECT '呼叫 auto_handle_employee_movement 的觸發器數（應為 1）', trg.n::text, trg.n = 1 FROM trg
UNION ALL SELECT '最新狀態異動是離職但仍有在職主檔列的人數', (SELECT count(*) FROM bad)::text, NULL::boolean
UNION ALL SELECT '　其中另有未來日期狀態異動的人數', (SELECT count(*) FROM bad b WHERE EXISTS (SELECT 1 FROM public.employee_movement_history h, today
   WHERE h.employee_code = b.employee_code AND h.movement_type IN ('onboarding','store_transfer','leave_without_pay','return_to_work','resignation') AND h.movement_date > today.d))::text, NULL::boolean;
