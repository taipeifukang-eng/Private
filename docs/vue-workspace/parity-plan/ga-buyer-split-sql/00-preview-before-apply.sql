-- 00-preview-before-apply（水電請款依買受人拆單）只讀預覽：套用 01-ga-buyer-split.sql 之前先看這些數字。只有 SELECT，沒有任何寫入。
--   「函式指紋」每列都要是 same（或 already applied）；有 different 代表那支函式的現行定義和設計時不同（可能被其他批次改過，或正式區與 DEV 的定義有差異），01 會中止、不會覆蓋，請人工比對後再套用。
SELECT '1 已套用過本批（帳單有買受人欄位）' AS item, CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_utility_bills' AND column_name = 'buyer_company_id') THEN '是（重跑是安全的）' ELSE '否' END AS value
UNION ALL
SELECT '2 啟用中的預設買受人公司', COALESCE((SELECT string_agg(name || '（' || tax_id || '）', '、') FROM public.ga_buyer_companies WHERE is_default AND is_active), '【沒有預設公司】新帳單的買受人會是空白（視為相符），建議先在請款設定指定預設公司')
UNION ALL
SELECT '3 啟用中的買受人公司數', (SELECT count(*) FROM public.ga_buyer_companies WHERE is_active)::text
UNION ALL
SELECT '4 未刪除的水電帳單', (SELECT count(*) FROM public.ga_utility_bills WHERE deleted_at IS NULL)::text
UNION ALL
SELECT '5 其中已在有效請款單（草稿、已送出、已付款）內，回填以請款單的買受人為準', (SELECT count(DISTINCT l.bill_id) FROM public.ga_payment_request_bill_lines l JOIN public.ga_utility_bills b ON b.id = l.bill_id WHERE l.active AND b.deleted_at IS NULL)::text
UNION ALL
SELECT '6 有帳單的加盟店門市數（回填後都是公司預設買受人，要設定「適用門市」並一併改成自己的買受人）', (SELECT count(DISTINCT b.store_id) FROM public.ga_utility_bills b JOIN public.stores s ON s.id = b.store_id WHERE b.deleted_at IS NULL AND s.is_franchise IS TRUE)::text
UNION ALL
SELECT '7 啟用中的加盟店門市數', (SELECT count(*) FROM public.stores WHERE is_active IS TRUE AND is_franchise IS TRUE)::text
UNION ALL
SELECT '8 目前草稿的水電請款單', (SELECT count(*) FROM public.ga_payment_requests WHERE source = 'UTILITY' AND status = 'DRAFT')::text
UNION ALL
SELECT '函式指紋 ' || t.sig, CASE WHEN to_regprocedure(t.sig) IS NULL THEN 'missing（缺前置批次）' WHEN position('GABS' IN pg_get_functiondef(to_regprocedure(t.sig))) > 0 THEN 'already applied' WHEN md5(replace(pg_get_functiondef(to_regprocedure(t.sig)), chr(13), '')) = t.fp THEN 'same' ELSE 'different' END
  FROM (VALUES
  ('public.ga_pay_ub_eligible(public.ga_utility_bills,uuid,date,uuid)', '106453b843360778537579a051dc9d0c'),
  ('public.ga_pay_ub_lines_guard()', '54ad6c35fd36f38dc28f212a0d847b05'),
  ('public.ga_pay_ub_bill_lock_check(public.ga_utility_bills,public.ga_utility_bills)', 'ba47363a2587990d340c72c856dbb5bb'),
  ('public.ga_ub_json_ext(uuid)', '91946d8f83ad6d105183ed542992a2c0'),
  ('public.ga_ws_pay_ub_candidates(jsonb)', '0a0b8f5d533bcb9857777cc2c9f7b869'),
  ('public.ga_ws_ub_autofill(jsonb,uuid)', 'bfc09ad82e9f61dc46edfe7dd5fc0059'),
  ('public.ga_ws_pay_export_ub(jsonb)', 'bee6ba8ad2ed1472d78ae697e7518597'),
  ('public.ga_pay_ub_json_ext(uuid,boolean)', 'aad32a5b901f3f360bd6434755ba87a0')
  ) AS t(sig, fp)
UNION ALL
SELECT '文字替換的函式 ' || t.sig, CASE WHEN to_regprocedure(t.sig) IS NULL THEN 'missing（缺前置批次）' WHEN position('GABS-BEGIN' IN pg_get_functiondef(to_regprocedure(t.sig))) > 0 THEN 'already applied' ELSE 'ready' END
  FROM (VALUES ('public.ga_ws_ub_save(uuid,jsonb,timestamp with time zone,boolean)'), ('public.ga_utility_bill_before_write()'), ('public.ga_ws_pay_ub_create(jsonb,text)'), ('public.ga_ws_pay_ub_update(uuid,jsonb,timestamp with time zone)')) AS t(sig)
ORDER BY 1;
