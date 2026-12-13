-- 補丁 146 還原
BEGIN;
UPDATE public.monthly_staff_status SET newbie_level='一階新人' WHERE id='720a9b02-ceae-4a03-a25a-552059461e3c' AND newbie_level='過階行政';
COMMIT;
