-- 補丁 189：門市統計匯入紀錄（新表 store_stats_import_logs；RLS 開、只給 service_role）。不改任何既有物件與資料。可重複執行；套用要使用者逐次同意。
-- 順序：precheck → 本檔 → verify → 才能部署程式（程式建不起紀錄就不匯入）。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.store_stats_import_logs') IS NOT NULL AND EXISTS (SELECT 1 FROM (VALUES ('id','uuid'),('year_month','text'),('file_name','text'),('file_month','text'),('file_sha256','text'),('actor','uuid'),('actor_name','text'),('started_at','timestamp with time zone'),('finished_at','timestamp with time zone'),('status','text'),('success_count','integer'),('failed_count','integer'),('store_codes','text[]'),('same_as_previous_confirmed','boolean')) e(name,type)
    WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=to_regclass('public.store_stats_import_logs') AND a.attname=e.name AND NOT a.attisdropped AND format_type(a.atttypid,a.atttypmod)=e.type)) THEN
    RAISE EXCEPTION '前置檢查失敗：public.store_stats_import_logs 已存在但欄位不是本補丁的結構，已中止、未做任何修改';
  END IF;
END $pre$;

CREATE TABLE IF NOT EXISTS public.store_stats_import_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  year_month text NOT NULL CHECK (year_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  file_name text NOT NULL,
  file_month text NOT NULL CHECK (file_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  file_sha256 text NOT NULL,
  actor uuid NOT NULL,
  actor_name text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','completed','failed')),
  success_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  store_codes text[] NOT NULL DEFAULT '{}',
  same_as_previous_confirmed boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS store_stats_import_logs_month_idx ON public.store_stats_import_logs (year_month, started_at DESC);
ALTER TABLE public.store_stats_import_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_stats_import_logs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.store_stats_import_logs TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
