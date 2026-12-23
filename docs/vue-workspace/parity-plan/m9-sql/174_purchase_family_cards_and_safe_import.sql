-- M9 正式區補丁 174「員購：親屬卡歸戶、關係戶分類、安全匯入」（2026-12-23 寫好；套用要使用者逐次同意）。
-- 對應 DEV 遷移 supabase/workspace-dev/20261223110000_purchase_family_cards_and_safe_import.sql（內容相同）。
-- 白話：只新增兩支函式，不改任何既有資料、資料表與舊函式。
--   1. employee_purchase_month_groups：查詢當下依卡號把購買分成本人／親屬／親屬（找不到員工）／關係戶。
--      親屬卡 = 員編在數字前插入 FP（FKFP1178 → FK1178）；關係戶卡 = FKRS＋數字。規則與 lib/purchase-card.ts 相同，要一起改。
--   2. employee_purchase_replace_month：同一個交易內換掉整月資料，筆數或金額不符就整筆取消、保留原本資料。只有伺服器（service_role）能呼叫。
-- 可重複執行。要先套用本補丁再部署程式。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regclass('public.employee_purchase_sales') IS NULL OR to_regclass('public.employee_purchase_import_batches') IS NULL
     OR to_regclass('public.store_employees') IS NULL OR to_regclass('public.monthly_staff_status') IS NULL
     OR to_regclass('public.employee_movement_history') IS NULL OR to_regclass('public.stores') IS NULL THEN
    RAISE EXCEPTION '前置檢查失敗：缺少員購或人員資料表';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.employee_purchase_month_groups(p_year_month text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT COALESCE(public.has_permission(auth.uid(), 'employee_purchase.view') OR public.has_permission(auth.uid(), 'employee_purchase.import'), false) THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN (
    WITH latest_promotion AS (
      SELECT DISTINCT ON (UPPER(BTRIM(emh.employee_code::text)))
        UPPER(BTRIM(emh.employee_code::text)) AS code, NULLIF(BTRIM(emh.new_value::text), '') AS pos
      FROM employee_movement_history emh
      WHERE emh.movement_type = 'promotion' AND NULLIF(BTRIM(emh.employee_code::text), '') IS NOT NULL AND NULLIF(BTRIM(emh.new_value::text), '') IS NOT NULL
      ORDER BY UPPER(BTRIM(emh.employee_code::text)), emh.movement_date DESC, emh.created_at DESC
    ),
    latest_monthly AS (
      SELECT DISTINCT ON (UPPER(BTRIM(mss.employee_code::text)))
        UPPER(BTRIM(mss.employee_code::text)) AS code, NULLIF(BTRIM(mss.position::text), '') AS pos
      FROM monthly_staff_status mss
      WHERE NULLIF(BTRIM(mss.employee_code::text), '') IS NOT NULL AND NULLIF(BTRIM(mss.position::text), '') IS NOT NULL
      ORDER BY UPPER(BTRIM(mss.employee_code::text)), mss.year_month DESC, mss.updated_at DESC NULLS LAST
    ),
    -- 與舊函式的 employee_source 相同：有職稱的主檔。
    master AS (
      SELECT DISTINCT ON (UPPER(BTRIM(se.employee_code::text)))
        UPPER(BTRIM(se.employee_code::text)) AS code,
        NULLIF(BTRIM(se.employee_code::text), '') AS raw_code,
        NULLIF(BTRIM(se.employee_name::text), '') AS name,
        COALESCE(lp.pos, lm.pos, NULLIF(BTRIM(se.current_position::text), ''), NULLIF(BTRIM(se.position::text), '')) AS pos
      FROM store_employees se
      LEFT JOIN latest_promotion lp ON lp.code = UPPER(BTRIM(se.employee_code::text))
      LEFT JOIN latest_monthly lm ON lm.code = UPPER(BTRIM(se.employee_code::text))
      WHERE NULLIF(BTRIM(se.employee_code::text), '') IS NOT NULL
        AND COALESCE(lp.pos, lm.pos, NULLIF(BTRIM(se.current_position::text), ''), NULLIF(BTRIM(se.position::text), '')) IS NOT NULL
      ORDER BY UPPER(BTRIM(se.employee_code::text)),
        CASE WHEN se.employment_status = 'active' THEN 0 ELSE 1 END, CASE WHEN se.is_active THEN 0 ELSE 1 END, se.updated_at DESC NULLS LAST
    ),
    -- 親屬卡能歸到的員工：主檔或當月名單上有這個員編（沒有職稱也算）。
    people AS (
      SELECT DISTINCT ON (x.code) x.code, x.name FROM (
        SELECT UPPER(BTRIM(se.employee_code::text)) AS code, NULLIF(BTRIM(se.employee_name::text), '') AS name, 0 AS src FROM store_employees se WHERE NULLIF(BTRIM(se.employee_code::text), '') IS NOT NULL
        UNION ALL
        SELECT UPPER(BTRIM(mss.employee_code::text)), NULLIF(BTRIM(mss.employee_name::text), ''), 1 FROM monthly_staff_status mss WHERE mss.year_month = p_year_month AND NULLIF(BTRIM(mss.employee_code::text), '') IS NOT NULL
      ) x ORDER BY x.code, x.src, x.name NULLS LAST
    ),
    month_store AS (
      SELECT DISTINCT ON (UPPER(BTRIM(mss.employee_code::text)))
        UPPER(BTRIM(mss.employee_code::text)) AS code, mss.store_id
      FROM monthly_staff_status mss
      WHERE mss.year_month = p_year_month AND NULLIF(BTRIM(mss.employee_code::text), '') IS NOT NULL
      ORDER BY UPPER(BTRIM(mss.employee_code::text)),
        CASE WHEN mss.monthly_status = 'transferred_out' THEN 0 WHEN mss.monthly_status = 'transferred_in' THEN 2 ELSE 1 END,
        mss.updated_at DESC NULLS LAST, mss.created_at DESC NULLS LAST
    ),
    hq AS (
      SELECT s.id FROM stores s
      WHERE s.store_code = '0000' OR s.store_name ILIKE '%總部%' OR s.store_name ILIKE '%总部%' OR s.store_code ILIKE '%HQ%'
      ORDER BY CASE WHEN s.store_code = '0000' THEN 0 ELSE 1 END, s.store_code LIMIT 1
    ),
    cards AS (
      SELECT sales.*, UPPER(BTRIM(COALESCE(sales.member_code, ''))) AS card,
        CASE
          WHEN UPPER(BTRIM(COALESCE(sales.member_code, ''))) ~ '^FKRS[0-9]+$' THEN 'relation'
          WHEN UPPER(BTRIM(COALESCE(sales.member_code, ''))) ~ '^FK[A-Z]*FP[0-9]+$' THEN 'family'
          ELSE 'self'
        END AS card_kind
      FROM employee_purchase_sales sales
      WHERE sales.year_month = p_year_month
    ),
    keyed AS (
      SELECT cards.*,
        CASE card_kind WHEN 'family' THEN regexp_replace(card, 'FP([0-9]+)$', '\1') WHEN 'relation' THEN card
          ELSE UPPER(BTRIM(COALESCE(cards.employee_code, cards.member_code, ''))) END AS join_code
      FROM cards
    ),
    resolved AS (
      SELECT
        CASE WHEN k.card_kind = 'family' AND p.code IS NULL THEN 'orphan' ELSE k.card_kind END AS kind,
        CASE
          WHEN k.card_kind = 'relation' OR (k.card_kind = 'family' AND p.code IS NULL) THEN k.card
          WHEN k.card_kind = 'family' THEN COALESCE(m.raw_code, k.join_code)
          ELSE COALESCE(m.raw_code, NULLIF(k.employee_code, ''), k.member_code, '')
        END AS code,
        CASE
          WHEN k.card_kind = 'relation' OR (k.card_kind = 'family' AND p.code IS NULL) THEN COALESCE(k.member_name, '')
          WHEN k.card_kind = 'family' THEN COALESCE(m.name, p.name, '')
          ELSE COALESCE(m.name, NULLIF(k.employee_name, ''), k.member_name, '')
        END AS name,
        CASE
          WHEN k.card_kind = 'relation' THEN '關係戶'
          WHEN k.card_kind = 'family' AND p.code IS NULL THEN '親屬（找不到員工）'
          WHEN k.card_kind = 'family' THEN COALESCE(m.pos, lm.pos, '未比對職稱')
          ELSE COALESCE(m.pos, NULLIF(k.employee_position, ''), '未比對職稱')
        END AS pos,
        -- 關係戶與找不到員工的親屬不是員工，不認列門市。
        CASE WHEN k.card_kind = 'relation' OR (k.card_kind = 'family' AND p.code IS NULL) THEN NULL ELSE COALESCE(ms.store_id, (SELECT id FROM hq)) END AS store_id,
        k.match_status IN ('employee_code', 'employee_name') AS matched,
        k.quantity, k.total_amount, k.gross_profit
      FROM keyed k
      LEFT JOIN master m ON m.code = k.join_code
      LEFT JOIN people p ON p.code = k.join_code
      LEFT JOIN latest_monthly lm ON lm.code = k.join_code
      LEFT JOIN month_store ms ON ms.code = k.join_code
    ),
    grouped AS (
      SELECT r.kind, r.code, r.name, r.pos,
        CASE WHEN r.kind IN ('relation', 'orphan') THEN '' ELSE COALESCE(s.store_code, '0000') END AS store_code,
        CASE WHEN r.kind IN ('relation', 'orphan') THEN '' ELSE COALESCE(s.store_name, '總部') END AS store_name,
        COUNT(*) AS n, COUNT(*) FILTER (WHERE r.matched) AS matched,
        COALESCE(SUM(r.quantity), 0) AS quantity, COALESCE(SUM(r.total_amount), 0) AS amount, COALESCE(SUM(r.gross_profit), 0) AS profit
      FROM resolved r LEFT JOIN stores s ON s.id = r.store_id
      GROUP BY 1, 2, 3, 4, 5, 6
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY g.store_code, g.code, g.kind), '[]'::jsonb) FROM grouped g
  );
END;
$$;

-- 整月換新：先鎖月份，刪舊、寫新、核對；任何一步出錯都會整筆取消，原本的資料不變。
CREATE OR REPLACE FUNCTION public.employee_purchase_replace_month(p_batch jsonb, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch uuid := (p_batch->>'id')::uuid;
  v_month text := p_batch->>'year_month';
  v_count integer := (p_batch->>'row_count')::integer;
  v_amount numeric := (p_batch->>'total_amount')::numeric;
  v_saved integer;
  v_saved_amount numeric;
BEGIN
  IF v_batch IS NULL OR v_month IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' OR v_count IS NULL OR v_count < 1 OR v_amount IS NULL THEN
    RAISE EXCEPTION '匯入資料不完整';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('employee_purchase_month:' || v_month));

  DELETE FROM employee_purchase_sales WHERE year_month = v_month;

  INSERT INTO employee_purchase_import_batches (id, year_month, file_name, imported_by, row_count, matched_count, unmatched_count, total_amount, notes)
  VALUES (v_batch, v_month, p_batch->>'file_name', (p_batch->>'imported_by')::uuid, v_count, (p_batch->>'matched_count')::integer, (p_batch->>'unmatched_count')::integer, v_amount, p_batch->>'notes');

  INSERT INTO employee_purchase_sales (
    batch_id, year_month, store_id, store_code, sale_date, sale_sequence, invoice_number, invoice_status, member_code, member_name, member_mobile, member_phone,
    product_code, product_name, unit, quantity, gross_profit, unit_price, unit_cost, cash_discount, total_amount, document_note, shift_name, machine, cashier,
    total_cost, price_discount_amount, employee_code, employee_name, employee_position, matched_staff_status_id, match_status, raw_row)
  SELECT v_batch, v_month, r.store_id, r.store_code, r.sale_date, r.sale_sequence, r.invoice_number, r.invoice_status, r.member_code, r.member_name, r.member_mobile, r.member_phone,
    r.product_code, r.product_name, r.unit, r.quantity, r.gross_profit, r.unit_price, r.unit_cost, r.cash_discount, r.total_amount, r.document_note, r.shift_name, r.machine, r.cashier,
    r.total_cost, r.price_discount_amount, r.employee_code, r.employee_name, r.employee_position, r.matched_staff_status_id, r.match_status, COALESCE(r.raw_row, '{}'::jsonb)
  FROM jsonb_to_recordset(p_rows) AS r(
    store_id uuid, store_code text, sale_date date, sale_sequence text, invoice_number text, invoice_status text, member_code text, member_name text, member_mobile text, member_phone text,
    product_code text, product_name text, unit text, quantity numeric, gross_profit numeric, unit_price numeric, unit_cost numeric, cash_discount numeric, total_amount numeric, document_note text,
    shift_name text, machine text, cashier text, total_cost numeric, price_discount_amount numeric, employee_code text, employee_name text, employee_position text, matched_staff_status_id uuid, match_status text, raw_row jsonb);

  SELECT COUNT(*), COALESCE(SUM(total_amount), 0) INTO v_saved, v_saved_amount FROM employee_purchase_sales WHERE year_month = v_month;
  IF v_saved <> v_count OR ABS(v_saved_amount - v_amount) >= 1 THEN
    RAISE EXCEPTION '筆數或金額不符：檔案 % 筆 % 元，存入 % 筆 % 元', v_count, v_amount, v_saved, v_saved_amount;
  END IF;
  RETURN jsonb_build_object('saved_count', v_saved, 'saved_amount', v_saved_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.employee_purchase_month_groups(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.employee_purchase_month_groups(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.employee_purchase_replace_month(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.employee_purchase_replace_month(jsonb, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
