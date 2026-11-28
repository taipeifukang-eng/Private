-- 05-ga-s2-scrap-guard（設備報廢守門觸發器，最後套用）（正式區草稿，與 DEV 檔 20261128140000_ga_s2_scrap_guard.sql 內容相同，只差註解）：尚未在正式區執行。套用順序與撤回順序見同資料夾 README.md。
-- 設備報廢守門（老闆 2026-11-28 問卷 ga-journey-s2，M-GA-S2 F4，取消「直接改成報廢」的捷徑）：
--   1. 觸發器 trg_ga_equipment_scrap_guard：登入使用者（管理員也不例外，SECURITY DEFINER 函式內也一樣）不能把設備狀態改成 SCRAPPED（含新增時帶 SCRAPPED），
--      唯一例外是設備報廢單確認函式在同一個交易內設定旗標 app.ga_scrap_confirm = on，且該設備確實有「待確認」的報廢單（雙重鑰匙）。
--      沒有登入身分的呼叫（service_role、SQL 編輯器、資料庫遷移）放行，這是刻意保留的後台維護通道。
--   2. 觸發器 trg_ga_asset_transfers_scrap_block：設備有進行中的報廢單時，不能發起轉移單。
--   3. 觸發器 trg_ga_equipment_scrap_block_restore：報廢單「待門市處理」時，不能把設備從報廢改回其他狀態（已結案的設備仍可用既有「恢復使用」補救誤報廢）。
--   4. 觸發器 trg_ga_equipment_scrap_block_delete：有進行中報廢單的設備不能刪除。
--   5. 觸發器 trg_ga_equipment_scrap_block_store_change：設備有進行中報廢單時，不能更正（變更）所屬門市，避免報廢單門市與設備不一致、新門市店長看不到。
--   本檔要在 20261128130000_ga_s2_scrap_orders.sql 之後套用（最後套用、最先撤回）。不改任何既有函式。可重複執行。
--   還原：20261128140000_ga_s2_scrap_guard.rollback.sql
DO $$
BEGIN
  IF to_regclass('public.ga_equipment_scrap_orders') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: apply 20261128130000_ga_s2_scrap_orders first';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ga_equipment_scrap_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.status = 'SCRAPPED' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'SCRAPPED') AND auth.uid() IS NOT NULL THEN
    IF COALESCE(current_setting('app.ga_scrap_confirm', true), '') <> 'on'
       OR NOT EXISTS (SELECT 1 FROM public.ga_equipment_scrap_orders o WHERE o.equipment_id = NEW.id AND o.status = 'PENDING_APPROVAL') THEN
      RAISE EXCEPTION 'SCRAP_ORDER_REQUIRED: 設備不能直接改成報廢，請由總務開設備報廢單，經主管確認後才會報廢';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ga_equipment_scrap_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_guard ON public.ga_equipment;
CREATE TRIGGER trg_ga_equipment_scrap_guard BEFORE INSERT OR UPDATE OF status ON public.ga_equipment
FOR EACH ROW EXECUTE FUNCTION public.ga_equipment_scrap_guard();

CREATE OR REPLACE FUNCTION public.ga_scrap_block_transfer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_no text;
BEGIN
  IF NEW.asset_type = 'EQUIPMENT' THEN
    SELECT scrap_no INTO v_no FROM public.ga_equipment_scrap_orders
     WHERE equipment_id = NEW.asset_id AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL') LIMIT 1;
    IF v_no IS NOT NULL THEN
      RAISE EXCEPTION 'SCRAP_IN_PROGRESS: 這台設備有進行中的報廢單 %，不能發起轉移單', v_no;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ga_scrap_block_transfer() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_ga_asset_transfers_scrap_block ON public.ga_asset_transfers;
CREATE TRIGGER trg_ga_asset_transfers_scrap_block BEFORE INSERT ON public.ga_asset_transfers
FOR EACH ROW EXECUTE FUNCTION public.ga_scrap_block_transfer();

CREATE OR REPLACE FUNCTION public.ga_scrap_block_restore()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_no text;
BEGIN
  IF OLD.status = 'SCRAPPED' AND NEW.status IS DISTINCT FROM 'SCRAPPED' THEN
    SELECT scrap_no INTO v_no FROM public.ga_equipment_scrap_orders WHERE equipment_id = NEW.id AND status = 'WAITING_DISPOSAL' LIMIT 1;
    IF v_no IS NOT NULL THEN
      RAISE EXCEPTION 'SCRAP_IN_PROGRESS: 報廢單 % 尚待門市回報已處理，請先處理報廢單再恢復使用', v_no;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ga_scrap_block_restore() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_block_restore ON public.ga_equipment;
CREATE TRIGGER trg_ga_equipment_scrap_block_restore BEFORE UPDATE OF status ON public.ga_equipment
FOR EACH ROW EXECUTE FUNCTION public.ga_scrap_block_restore();

CREATE OR REPLACE FUNCTION public.ga_scrap_block_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_no text;
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    SELECT scrap_no INTO v_no FROM public.ga_equipment_scrap_orders WHERE equipment_id = NEW.id AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL') LIMIT 1;
    IF v_no IS NOT NULL THEN
      RAISE EXCEPTION 'SCRAP_IN_PROGRESS: 這台設備有進行中的報廢單 %，請先處理（撤回或結案）報廢單再刪除', v_no;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ga_scrap_block_delete() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_block_delete ON public.ga_equipment;
CREATE TRIGGER trg_ga_equipment_scrap_block_delete BEFORE UPDATE OF deleted_at ON public.ga_equipment
FOR EACH ROW EXECUTE FUNCTION public.ga_scrap_block_delete();

CREATE OR REPLACE FUNCTION public.ga_scrap_block_store_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_no text;
BEGIN
  IF NEW.store_id IS DISTINCT FROM OLD.store_id THEN
    SELECT scrap_no INTO v_no FROM public.ga_equipment_scrap_orders WHERE equipment_id = NEW.id AND status IN ('DRAFT', 'PENDING_APPROVAL', 'WAITING_DISPOSAL') LIMIT 1;
    IF v_no IS NOT NULL THEN
      RAISE EXCEPTION 'SCRAP_IN_PROGRESS: 這台設備有進行中的報廢單 %，不能更正所屬門市，請先處理（撤回或結案）報廢單', v_no;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ga_scrap_block_store_change() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_ga_equipment_scrap_block_store_change ON public.ga_equipment;
CREATE TRIGGER trg_ga_equipment_scrap_block_store_change BEFORE UPDATE OF store_id ON public.ga_equipment
FOR EACH ROW EXECUTE FUNCTION public.ga_scrap_block_store_change();
