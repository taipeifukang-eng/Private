-- 還原 108_ga_handover_view.sql：刪除 general_affairs.handover.view 權限（含所有角色授權）。本檔沒有替換函式，所以沒有函式要還原。
-- 注意：本檔會清掉「所有角色」的 general_affairs.handover.view 授權（不只 admin；人資主管等自行勾過的角色也會被清掉）。
-- rollback 前請先記下哪些角色勾過（可用 SELECT r.code FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.code='general_affairs.handover.view'），必要時改勾 general_affairs.handover.manage（注意 manage 含建單、簽名登記、結案等寫入能力）。
BEGIN;
SET LOCAL lock_timeout = '10s';
DELETE FROM public.role_permissions WHERE permission_id IN (SELECT id FROM public.permissions WHERE code = 'general_affairs.handover.view');
DELETE FROM public.permissions WHERE code = 'general_affairs.handover.view';
COMMIT;
