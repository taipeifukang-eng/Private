-- 167 驗證（唯讀；ok 全 true）。資料段（167b）另見 167b_transfer_start_date_backfill_data.verify.sql。
-- 實測結論（2026-12-18，DEV 先補建與正式區相同的 auto_handle_employee_movement() 與兩個觸發器，再用 workspace_transfer_confirm 與「只寫一筆 store_transfer 異動」兩種方式調店）：
--   * 只寫異動（舊版路由 /api/store-transfer-requests/[id]/confirm、/api/employee-movements/batch 的行為）：新店列由觸發器建立，舊版 INSERT 不帶 start_date／birthday／user_id／newbie_level／last_promotion_date → 這五欄全空。
--     正式區 46 位到職日空白者全是這個形狀，其中 44 位有已確認的調店申請（舊版路由）。
--   * 新版 workspace_transfer_confirm（舊版函式、觸發器存在時）：觸發器先建出缺欄位的新店列，confirm 因 target 是寫異動前查的過期值又 INSERT 一筆完整列 → 新店兩筆在職列（一筆缺欄位）。
--   * 167 版：兩條路徑都只留一筆新店列且五欄齊全（見 tests/integration/W21.transfer-start-date-db.spec.ts）。
SELECT 'auto_handle_employee_movement 本文 md5 = 167 版（0881497951b27535771aee98f50cd7b2）' AS item,
       COALESCE((SELECT md5(replace(prosrc,E'\r','')) = '0881497951b27535771aee98f50cd7b2' FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()')), false) AS ok
UNION ALL SELECT 'workspace_transfer_confirm 本文 md5 = 167 版（0ceedeb24c522fcbb9b8f47196576378）',
       COALESCE((SELECT md5(replace(prosrc,E'\r','')) = '0ceedeb24c522fcbb9b8f47196576378' FROM pg_proc WHERE oid = to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)')), false)
UNION ALL SELECT 'store_transfer 分支帶 start_date／birthday／newbie_level／last_promotion_date／user_id',
       COALESCE((SELECT prosrc LIKE '%v_sd, v_bd, v_uid, v_nl, v_lp%' AND prosrc LIKE '%start_date, birthday, user_id, newbie_level, last_promotion_date%' FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()')), false)
UNION ALL SELECT 'onboarding 分支不再覆蓋職位／僱用型態／到職日（只補空值）且 FKPT 建兼職',
       COALESCE((SELECT prosrc LIKE '%start_date = COALESCE(start_date, NEW.movement_date)%' AND prosrc LIKE '%NEW.employee_code LIKE ''FKPT%' AND prosrc NOT LIKE '%position = ''新人'',%' FROM pg_proc WHERE oid = to_regprocedure('public.auto_handle_employee_movement()')), false)
UNION ALL SELECT 'workspace_transfer_confirm 寫完異動後重新查新店列（target2）',
       COALESCE((SELECT prosrc LIKE '%target2%' AND prosrc LIKE '%SELECT * INTO target2 FROM store_employees%' FROM pg_proc WHERE oid = to_regprocedure('public.workspace_transfer_confirm(uuid,uuid,date,text)')), false)
UNION ALL SELECT '函式只有 service_role 可執行（confirm）',
       NOT has_function_privilege('anon', 'public.workspace_transfer_confirm(uuid,uuid,date,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.workspace_transfer_confirm(uuid,uuid,date,text)', 'EXECUTE') AND has_function_privilege('service_role', 'public.workspace_transfer_confirm(uuid,uuid,date,text)', 'EXECUTE')
UNION ALL SELECT '備份表有 2 筆舊版函式定義（auto 與 confirm）',
       COALESCE((SELECT count(*) = 2 AND bool_and(prosrc_md5 IN ('39c44835e54fb9a33ac9db58602906b9','126542bf046e14d68471f43eacaeaa54')) FROM public._m9_backup_167_fn), false)
UNION ALL SELECT '兩個觸發器仍在（167 不處理，留給 168）',
       (SELECT count(*) = 2 FROM pg_trigger WHERE tgrelid = 'public.employee_movement_history'::regclass AND NOT tgisinternal AND tgname IN ('trg_auto_handle_employee_movement','trigger_auto_handle_movement'));
