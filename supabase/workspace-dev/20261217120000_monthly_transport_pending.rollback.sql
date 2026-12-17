-- 還原 DEV 遷移 20261217120000_monthly_transport_pending（可重複執行）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TRIGGER IF EXISTS workspace_pending_transport_apply ON public.monthly_staff_status;
DROP TRIGGER IF EXISTS workspace_pending_transport_mark ON public.monthly_staff_status;
DROP TRIGGER IF EXISTS workspace_pending_transport_sync_ins ON public.monthly_staff_status;
DROP TRIGGER IF EXISTS workspace_pending_transport_sync_upd ON public.monthly_staff_status;
DROP FUNCTION IF EXISTS public.workspace_pending_transport_apply();
DROP FUNCTION IF EXISTS public.workspace_pending_transport_mark();
DROP FUNCTION IF EXISTS public.workspace_pending_transport_sync();
DROP FUNCTION IF EXISTS public.workspace_save_monthly_transport_pending(uuid,uuid,text,jsonb,jsonb);
-- 注意：暫存表內「尚未併入」的資料會一併消失；已併入的交通費已寫在名單列上，不受影響。要保留請先備份：SELECT * FROM monthly_transport_pending;
DROP TABLE IF EXISTS public.monthly_transport_pending;
COMMIT;
