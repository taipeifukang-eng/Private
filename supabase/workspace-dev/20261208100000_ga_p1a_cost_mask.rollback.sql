-- 還原 20261208100000_ga_p1a_cost_mask.sql（總務第一期 A 組：設備與財產金額遮罩）。
-- 做的事：(1) 兩個函式用「反向字串替換」換回原樣（不整函式覆蓋，避免蓋掉其他組同時做的修改）；(2) 把 ga_equipment 的整表 SELECT 還給 anon、authenticated；
-- (3) 刪除新函式與權限碼 general_affairs.asset_cost.view（含所有角色授權）。可重複還原。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $rb$
DECLARE
  v_oid oid;
  v_def text;
  c_old1 text := $o$'in_date', o.in_date, 'price_gross', o.acquisition_amount_gross, 'location_id'$o$;
  c_new1 text := $o$'in_date', o.in_date, 'location_id'$o$;
  c_old2 text := $o$'blocked_reason', o.blocked_reason) ORDER BY o.rn)$o$;
  c_new2 text := $o$'blocked_reason', o.blocked_reason) || CASE WHEN public.ga_can_see_asset_cost() THEN jsonb_build_object('price_gross', o.acquisition_amount_gross) ELSE '{}'::jsonb END ORDER BY o.rn)$o$;
  d_old text := $o$'source_receipt_item_id', e.source_receipt_item_id, 'purchase_amount', e.purchase_amount) ORDER BY e.asset_code NULLS LAST$o$;
  d_new text := $o$'source_receipt_item_id', e.source_receipt_item_id) || CASE WHEN public.ga_can_see_asset_cost() THEN jsonb_build_object('purchase_amount', e.purchase_amount) ELSE '{}'::jsonb END ORDER BY e.asset_code NULLS LAST$o$;
BEGIN
  SELECT p.oid INTO v_oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ga_ws_req_issuable_cards';
  IF v_oid IS NOT NULL THEN
    v_def := pg_get_functiondef(v_oid);
    IF position(c_new2 IN v_def) > 0 THEN EXECUTE replace(replace(v_def, c_new2, c_old2), c_new1, c_old1); END IF;
  END IF;
  IF to_regprocedure('public.ga_po_dispatch_data(uuid)') IS NOT NULL THEN
    v_def := pg_get_functiondef('public.ga_po_dispatch_data(uuid)'::regprocedure);
    IF position(d_new IN v_def) > 0 THEN EXECUTE replace(v_def, d_new, d_old); END IF;
  END IF;
END $rb$;

GRANT SELECT ON TABLE public.ga_equipment TO anon, authenticated;

DROP FUNCTION IF EXISTS public.ga_ws_equipment_cost(uuid[]);
DROP FUNCTION IF EXISTS public.ga_equipment_sync_select_grants();
DROP FUNCTION IF EXISTS public.ga_can_see_asset_cost();

DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'general_affairs.asset_cost.view');
DELETE FROM public.permissions WHERE code = 'general_affairs.asset_cost.view';
COMMIT;
