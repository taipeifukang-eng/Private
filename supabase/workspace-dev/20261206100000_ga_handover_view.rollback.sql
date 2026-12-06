-- 還原 20261206100000_ga_handover_view.sql：刪除 general_affairs.handover.view 權限（含所有角色授權）。本檔沒有替換函式，所以沒有函式要還原。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'general_affairs.handover.view');
DELETE FROM public.permissions WHERE code = 'general_affairs.handover.view';
COMMIT;
