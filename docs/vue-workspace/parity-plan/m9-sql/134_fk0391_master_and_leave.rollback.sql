-- 補丁 134 還原：刪除補上的留停異動與主檔（離職異動原本就有，不動）
BEGIN;
DELETE FROM public.employee_movement_history WHERE id='13400000-0000-4000-8000-000000001201';
DELETE FROM public.store_employees WHERE id='13400000-0000-4000-8000-000000000391';
COMMIT;
