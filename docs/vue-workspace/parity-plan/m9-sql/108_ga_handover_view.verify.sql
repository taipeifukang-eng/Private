-- 唯讀驗證 108_ga_handover_view.sql（只有 SELECT）。每列 ok 應為 true。
SELECT '權限 general_affairs.handover.view 存在且啟用' AS item,
       EXISTS (SELECT 1 FROM public.permissions WHERE code = 'general_affairs.handover.view' AND module = 'general_affairs' AND feature = 'handover' AND action = 'view' AND is_active) AS ok
UNION ALL SELECT '管理員角色（admin）已授權', EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id JOIN public.permissions p ON p.id = rp.permission_id WHERE r.code = 'admin' AND p.code = 'general_affairs.handover.view' AND rp.is_allowed)
UNION ALL SELECT '只有 admin 角色有這個權限', NOT EXISTS (SELECT 1 FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id JOIN public.permissions p ON p.id = rp.permission_id WHERE p.code = 'general_affairs.handover.view' AND r.code <> 'admin')
UNION ALL SELECT 'manage、sign 權限仍在（99 沒被動到）', (SELECT count(*) = 2 FROM public.permissions WHERE code IN ('general_affairs.handover.manage', 'general_affairs.handover.sign') AND is_active)
-- 108 不替換函式：確認 103 的寫入函式仍由 handover.manage 守門（唯讀的人呼叫會被擋）。
UNION ALL SELECT '建單函式仍要 handover.manage、不認 view', EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = 'ga_ws_custody_handover_create' AND p.pronamespace = 'public'::regnamespace AND position('general_affairs.handover.manage' IN p.prosrc) > 0 AND position('general_affairs.handover.view' IN p.prosrc) = 0)
UNION ALL SELECT '轉給新人函式仍要 handover.manage、不認 view', EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname = 'ga_ws_custody_holding_transfer' AND p.pronamespace = 'public'::regnamespace AND position('general_affairs.handover.manage' IN p.prosrc) > 0 AND position('general_affairs.handover.view' IN p.prosrc) = 0);
