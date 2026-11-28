-- 還原 20261128120000_ga_s2_template_label_hint.sql：移除三個函式、範例圖資料表與說明欄位。
-- 範例圖資料表或說明欄位已有資料時中止（避免丟掉老闆填好的說明與圖）；確定要丟再手動清空後重跑。可重複執行。
DO $$
BEGIN
  IF to_regclass('public.ga_equipment_template_label_images') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ga_equipment_template_label_images) THEN
    RAISE EXCEPTION '已有貼標位置範例圖資料，為避免資料遺失而中止；確定要丟棄請先手動清空 ga_equipment_template_label_images';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ga_equipment_templates' AND column_name = 'label_position_note')
     AND EXISTS (SELECT 1 FROM public.ga_equipment_templates WHERE label_position_note IS NOT NULL) THEN
    RAISE EXCEPTION '已有貼標位置說明資料，為避免資料遺失而中止；確定要丟棄請先手動把 label_position_note 清空';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.ga_ws_template_label_image_clear(uuid);
DROP FUNCTION IF EXISTS public.ga_ws_template_label_image_set(uuid, text, text, text, bigint);
DROP FUNCTION IF EXISTS public.ga_ws_template_label_note_set(uuid, text, timestamptz);
DROP TABLE IF EXISTS public.ga_equipment_template_label_images;
ALTER TABLE public.ga_equipment_templates DROP CONSTRAINT IF EXISTS ga_equipment_templates_label_note_len;
ALTER TABLE public.ga_equipment_templates DROP COLUMN IF EXISTS label_position_note;
