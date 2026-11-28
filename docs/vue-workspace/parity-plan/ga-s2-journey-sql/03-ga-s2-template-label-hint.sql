-- 03-ga-s2-template-label-hint（正式區草稿，與 DEV 檔 20261128120000_ga_s2_template_label_hint.sql 內容相同）：
--   設備型號貼標位置說明與範例圖。尚未在正式區執行。
--   1. ga_equipment_templates 新增 label_position_note（文字，最多 200 字）。
--   2. 新資料表 ga_equipment_template_label_images：一個型號最多一張有效範例圖（唯一索引），與轉移單照片相同做法（同一個儲存桶、同樣的檔案檢查、刪除只標記不刪實體檔）。
--      RLS 開啟，只給 SELECT；寫入只走下面三個函式。
--   3. 三個新函式（SECURITY DEFINER，權限 general_affairs.equipment_template.manage）：
--      ga_ws_template_label_note_set（寫說明，含版本衝突檢查）、ga_ws_template_label_image_set（替換範例圖，舊圖標記刪除與新增在同一個交易）、ga_ws_template_label_image_clear（移除）。
--   不改任何既有函式（ga_ws_save_template 不動，說明文字用獨立函式寫，避免互相覆蓋）。沒有新增權限碼、沒有授權給任何角色。可重複執行。
--   還原：20261128120000_ga_s2_template_label_hint.rollback.sql（表內有資料時中止）。
DO $$
BEGIN
  IF to_regclass('public.ga_equipment_templates') IS NULL OR to_regprocedure('public.has_permission(uuid,character varying)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: 設備型號表或 has_permission 不存在';
  END IF;
  IF to_regprocedure('public.current_user_has_permission(character varying)') IS NULL THEN
    RAISE EXCEPTION 'Missing prerequisite: current_user_has_permission 不存在';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'general-affairs-attachments') THEN
    RAISE EXCEPTION 'Missing prerequisite: 儲存桶 general-affairs-attachments 不存在';
  END IF;
END $$;

ALTER TABLE public.ga_equipment_templates ADD COLUMN IF NOT EXISTS label_position_note text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ga_equipment_templates_label_note_len' AND conrelid = 'public.ga_equipment_templates'::regclass) THEN
    ALTER TABLE public.ga_equipment_templates ADD CONSTRAINT ga_equipment_templates_label_note_len CHECK (label_position_note IS NULL OR char_length(label_position_note) <= 200);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.ga_equipment_template_label_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.ga_equipment_templates(id),
  storage_bucket text NOT NULL DEFAULT 'general-affairs-attachments' CHECK (storage_bucket = 'general-affairs-attachments'),
  storage_path text NOT NULL CHECK (storage_path !~ '(^|/)\.\.(/|$)' AND storage_path !~ '^/' AND storage_path !~ '\\'),
  file_name text NOT NULL,
  content_type text NOT NULL CHECK (content_type LIKE 'image/%'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520),
  uploaded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
-- 一個型號只有一張有效範例圖
CREATE UNIQUE INDEX IF NOT EXISTS uq_ga_template_label_image_active ON public.ga_equipment_template_label_images (template_id) WHERE deleted_at IS NULL;

ALTER TABLE public.ga_equipment_template_label_images ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ga_template_label_images_read ON public.ga_equipment_template_label_images;
CREATE POLICY ga_template_label_images_read ON public.ga_equipment_template_label_images FOR SELECT USING (
  public.current_user_has_permission('general_affairs.equipment_template.view') OR public.current_user_has_permission('general_affairs.equipment_template.manage')
);
REVOKE ALL ON public.ga_equipment_template_label_images FROM PUBLIC, anon, authenticated;  -- 正式區新表預設會給 authenticated 全部權限，要一併收回
GRANT SELECT ON public.ga_equipment_template_label_images TO authenticated;

-- 寫說明：空字串視為清除；超過 200 字回 400；p_expected_updated_at 給了就檢查版本（不一致回 409 STALE）。回傳新的 updated_at（型號觸發器會更新它）。
CREATE OR REPLACE FUNCTION public.ga_ws_template_label_note_set(p_id uuid, p_note text, p_expected_updated_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cur timestamptz;
  v_note text := NULLIF(regexp_replace(COALESCE(p_note, ''), '^[[:space:]　]+|[[:space:]　]+$', '', 'g'), '');
  v_row record;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment_template.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備型號管理權限');
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '貼標位置說明最多 200 字');
  END IF;
  SELECT updated_at INTO v_cur FROM ga_equipment_templates WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
  IF v_cur IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到型號'); END IF;
  IF p_expected_updated_at IS NOT NULL AND v_cur IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'STALE', 'error', '這筆資料已被其他人修改，請重新載入後再儲存');
  END IF;
  UPDATE ga_equipment_templates SET label_position_note = v_note, updated_by = v_uid WHERE id = p_id;
  SELECT id, label_position_note, updated_at INTO v_row FROM ga_equipment_templates WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('id', v_row.id, 'label_position_note', v_row.label_position_note, 'updated_at', v_row.updated_at));
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'status', 409, 'error', SQLERRM);
END;
$$;

-- 替換範例圖：路徑必須在 equipment-templates/{型號 id}/label-position/ 底下；舊的有效圖標記刪除（實體檔保留）與新增在同一個交易。
CREATE OR REPLACE FUNCTION public.ga_ws_template_label_image_set(p_id uuid, p_path text, p_file_name text, p_content_type text, p_size_bytes bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_exists boolean;
  v_new uuid;
  v_prefix text := 'equipment-templates/' || p_id::text || '/label-position/';
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment_template.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備型號管理權限');
  END IF;
  IF p_path IS NULL OR left(p_path, length(v_prefix)) <> v_prefix THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '範例圖路徑不正確');
  END IF;
  IF COALESCE(p_content_type, '') NOT LIKE 'image/%' THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', '貼標位置範例圖只收圖片');
  END IF;
  SELECT true INTO v_exists FROM ga_equipment_templates WHERE id = p_id AND deleted_at IS NULL FOR UPDATE;
  IF v_exists IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'error', '找不到型號'); END IF;
  UPDATE ga_equipment_template_label_images SET deleted_at = now(), deleted_by = v_uid WHERE template_id = p_id AND deleted_at IS NULL;
  INSERT INTO ga_equipment_template_label_images (template_id, storage_path, file_name, content_type, size_bytes, uploaded_by)
  VALUES (p_id, p_path, COALESCE(NULLIF(btrim(p_file_name), ''), 'photo'), p_content_type, p_size_bytes, v_uid)
  RETURNING id INTO v_new;
  RETURN jsonb_build_object('ok', true, 'status', 201, 'data', jsonb_build_object('id', v_new, 'template_id', p_id));
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'status', 400, 'error', SQLERRM);
END;
$$;

CREATE OR REPLACE FUNCTION public.ga_ws_template_label_image_clear(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_n integer;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 401, 'error', '未登入'); END IF;
  IF NOT has_permission(v_uid, 'general_affairs.equipment_template.manage') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', '沒有設備型號管理權限');
  END IF;
  UPDATE ga_equipment_template_label_images SET deleted_at = now(), deleted_by = v_uid WHERE template_id = p_id AND deleted_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'status', 200, 'data', jsonb_build_object('template_id', p_id, 'removed', v_n));
END;
$$;

REVOKE ALL ON FUNCTION public.ga_ws_template_label_note_set(uuid, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_template_label_note_set(uuid, text, timestamptz) TO authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_template_label_image_set(uuid, text, text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_template_label_image_set(uuid, text, text, text, bigint) TO authenticated;
REVOKE ALL ON FUNCTION public.ga_ws_template_label_image_clear(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ga_ws_template_label_image_clear(uuid) TO authenticated;
