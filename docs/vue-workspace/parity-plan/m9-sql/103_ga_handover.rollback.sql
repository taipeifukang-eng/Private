-- 還原 103_ga_handover.sql（正式區；DEV 對應 supabase/workspace-dev/20261204140000_ga_handover.rollback.sql）。
-- 會刪除交接作業的資料表（含單據、歷程與保管人事件）與函式，並把 ga_equipment_custody_v 換回 99 版（沒有 GA_HOLDING）。
-- 安全守衛：還有「總務暫管中」的清單時中止（設備的保管人已清空，刪除清單會讓它們沒有紀錄可查），請先把暫管清單轉出。
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF to_regclass('public.ga_custody_holdings') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ga_custody_holdings WHERE status = 'HOLDING') THEN
    RAISE EXCEPTION '還原中止：還有「總務暫管中」的清單，請先到總務暫管清單把它們轉出';
  END IF;
END $$;

-- 檢視守衛：換回 99 版之前確認目前是 99 版或 103 版。只接受「99 版」或「103 版」的形狀（欄位完全相同且定義含已知標記），否則中止，避免靜默蓋掉別的補丁改過的版本（例如 102 盤點也讀這個檢視）。
DO $$
DECLARE v_cols text; v_def text;
BEGIN
  IF to_regclass('public.ga_equipment_custody_v') IS NULL THEN RETURN; END IF;
  SELECT string_agg(a.attname::text, ',' ORDER BY a.attnum) INTO v_cols
    FROM pg_attribute a WHERE a.attrelid = 'public.ga_equipment_custody_v'::regclass AND a.attnum > 0 AND NOT a.attisdropped;
  v_def := pg_get_viewdef('public.ga_equipment_custody_v'::regclass);
  IF v_cols IS DISTINCT FROM 'equipment_id,holder_kind,store_id,use_department_id,use_department_name,inventory_location_id,location_name,custodian_kind,custodian_name,custodian_user_ids'
     OR (v_def NOT LIKE '%GA_HOLDING%' AND (v_def NOT LIKE '%STORE_MANAGER%' OR v_def NOT LIKE '%GENERAL_AFFAIRS%' OR v_def NOT LIKE '%UNASSIGNED%' OR v_def NOT LIKE '%custodian_employee_id%')) THEN
    RAISE EXCEPTION '檢視守衛：ga_equipment_custody_v 不是 99 版或 103 版（欄位或定義被改過），已中止，請先確認是哪個補丁改了它';
  END IF;
END $$;

-- 檢視先換回 99 版，才能刪掉它引用的暫管資料表
CREATE OR REPLACE VIEW public.ga_equipment_custody_v AS
SELECT e.id AS equipment_id,
       CASE WHEN e.store_id IS NOT NULL THEN 'STORE' WHEN e.use_department_id IS NOT NULL THEN 'DEPARTMENT' ELSE 'WAREHOUSE' END AS holder_kind,
       e.store_id, e.use_department_id, d.name AS use_department_name, e.inventory_location_id, l.name AS location_name,
       CASE WHEN e.store_id IS NOT NULL THEN 'STORE_MANAGER'
            WHEN e.custodian_employee_id IS NOT NULL THEN 'EMPLOYEE'
            WHEN e.use_department_id IS NULL AND e.inventory_location_id IS NOT NULL THEN 'GENERAL_AFFAIRS'
            ELSE 'UNASSIGNED' END AS custodian_kind,
       CASE WHEN e.store_id IS NOT NULL THEN (SELECT string_agg(COALESCE(NULLIF(btrim(p.full_name), ''), p.email), '、' ORDER BY sm.is_primary DESC, p.full_name)
                                               FROM store_managers sm JOIN profiles p ON p.id = sm.user_id WHERE sm.store_id = e.store_id AND sm.role_type = 'store_manager')
            WHEN e.custodian_employee_id IS NOT NULL THEN (SELECT se.employee_name FROM store_employees se WHERE se.id = e.custodian_employee_id)
            WHEN e.use_department_id IS NULL AND e.inventory_location_id IS NOT NULL THEN '總務'
            END AS custodian_name,
       CASE WHEN e.store_id IS NOT NULL THEN (SELECT array_agg(sm.user_id) FROM store_managers sm WHERE sm.store_id = e.store_id AND sm.role_type = 'store_manager')
            WHEN e.custodian_employee_id IS NOT NULL THEN (SELECT ARRAY[se.user_id] FROM store_employees se WHERE se.id = e.custodian_employee_id AND se.user_id IS NOT NULL)
            END AS custodian_user_ids
FROM public.ga_equipment e
LEFT JOIN public.organization_units d ON d.id = e.use_department_id
LEFT JOIN public.ga_inventory_locations l ON l.id = e.inventory_location_id;
COMMENT ON VIEW public.ga_equipment_custody_v IS '設備放置與保管人（即時算）：holder_kind STORE/DEPARTMENT/WAREHOUSE；custodian_kind STORE_MANAGER/EMPLOYEE/GENERAL_AFFAIRS/UNASSIGNED';
REVOKE ALL ON public.ga_equipment_custody_v FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_equipment_custody_v TO service_role;

DROP FUNCTION IF EXISTS public.ga_ws_handover_create(uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.ga_ws_handover_check(uuid, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_handover_sign(uuid, text);
DROP FUNCTION IF EXISTS public.ga_ws_handover_close(uuid, text);
DROP FUNCTION IF EXISTS public.ga_ws_handover_cancel(uuid, text);
DROP FUNCTION IF EXISTS public.ga_ws_custody_handover_create(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.ga_ws_custody_handover_update(uuid, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.ga_ws_custody_handover_sign(uuid, text, text);
DROP FUNCTION IF EXISTS public.ga_ws_custody_handover_close(uuid);
DROP FUNCTION IF EXISTS public.ga_ws_custody_handover_cancel(uuid, text);
DROP FUNCTION IF EXISTS public.ga_ws_custody_holding_transfer(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.ga_custody_held_employees(text, integer);
DROP FUNCTION IF EXISTS public.ga_handover_log(text, uuid, text, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.ga_handover_signature_ok(text);
DROP FUNCTION IF EXISTS public.ga_handover_person_name(uuid);
DROP FUNCTION IF EXISTS public.ga_handover_user_can_sign(uuid);

DROP TABLE IF EXISTS public.ga_custody_events;
DROP TABLE IF EXISTS public.ga_handover_events;
DROP TABLE IF EXISTS public.ga_custody_holding_items;
DROP TABLE IF EXISTS public.ga_custody_holdings;
DROP TABLE IF EXISTS public.ga_custody_handover_items;
DROP TABLE IF EXISTS public.ga_custody_handovers;
DROP TABLE IF EXISTS public.ga_handover_items;
DROP TABLE IF EXISTS public.ga_handover_orders;
DROP FUNCTION IF EXISTS public.ga_handover_events_immutable();
DROP SEQUENCE IF EXISTS public.ga_handover_no_seq;
DROP SEQUENCE IF EXISTS public.ga_custody_handover_no_seq;
DROP SEQUENCE IF EXISTS public.ga_custody_holding_no_seq;
COMMIT;
