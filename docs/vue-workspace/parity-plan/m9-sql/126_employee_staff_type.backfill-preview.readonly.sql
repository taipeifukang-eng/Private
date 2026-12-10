-- 126 回填預覽（唯讀，只有 SELECT；**補丁 126 套用前**執行，不需要 staff_type 欄位）。把結果交給使用者確認後，才可套用 126_employee_staff_type.sql。
-- 規則與 126 回填相同：①掛在 0000 的列＝hq；②store_id 為 NULL 且該員編有「任職組織:」入職備註＝hq；③其餘＝store。
--   hq 的單位依序找：有效的主要組織成員身分 → 備註單位代碼 → profiles.department 完全等於某有效單位名稱（唯一一個）→ 留空。
-- 輸出：section 1＝每位員工（每一列主檔）回填後的類別、單位與判斷依據（只列 hq 與有疑義的列；門市人員太多，只在 section 4 統計）；
--       section 2＝異常：同員編有多筆在職列；section 3＝異常：hq 但無單位；section 4＝統計。依 section、員編排序。
WITH base AS (
  SELECT e.id, e.employee_code, e.employee_name, e.is_active, e.employment_status, e.position, e.store_id, e.user_id, s.store_code, s.store_name,
         (s.store_code = '0000') AS in_hq,
         (SELECT h.notes FROM public.employee_movement_history h WHERE h.employee_code = e.employee_code AND h.movement_type = 'onboarding' AND h.notes ~ '任職組織[:：]'
           ORDER BY h.movement_date DESC, h.created_at DESC, h.id DESC LIMIT 1) AS org_note
  FROM public.store_employees e LEFT JOIN public.stores s ON s.id = e.store_id
), typed AS (
  SELECT b.*, CASE WHEN b.in_hq THEN 'hq' WHEN b.store_id IS NULL AND b.org_note IS NOT NULL THEN 'hq' ELSE 'store' END AS st,
         CASE WHEN b.in_hq THEN '掛在總部門市 0000' WHEN b.store_id IS NULL AND b.org_note IS NOT NULL THEN '無門市且有組織入職備註' ELSE '其餘' END AS basis,
         (regexp_match(b.org_note, '任職組織[:：]\s*([^\s；]+)'))[1] AS note_code
  FROM base b
), plan AS (
  SELECT t.*, COALESCE(mem.uid, nu.id, du.id) AS unit_id,
         CASE WHEN mem.uid IS NOT NULL THEN '主要組織成員身分' WHEN nu.id IS NOT NULL THEN '入職備註單位代碼' WHEN du.id IS NOT NULL THEN '部門名稱完全相符' END AS unit_basis
  FROM typed t
  LEFT JOIN LATERAL (SELECT min(p.id::text)::uuid AS pid, min(p.department) AS dept FROM public.profiles p WHERE p.employee_code = t.employee_code HAVING count(*) = 1) pr ON true
  LEFT JOIN LATERAL (SELECT m.organization_unit_id AS uid FROM public.organization_memberships m JOIN public.organization_units u ON u.id = m.organization_unit_id AND u.status = 'active' AND u.type <> 'company'
                      WHERE m.user_id = COALESCE(t.user_id, pr.pid) AND m.is_primary AND m.status = 'active' AND m.effective_to IS NULL ORDER BY m.effective_from DESC NULLS LAST, m.id LIMIT 1) mem ON true
  LEFT JOIN public.organization_units nu ON nu.code = t.note_code AND nu.status = 'active' AND nu.type <> 'company'
  LEFT JOIN LATERAL (SELECT min(u.id::text)::uuid AS id FROM public.organization_units u WHERE u.status = 'active' AND u.type <> 'company' AND u.name = pr.dept HAVING count(*) = 1) du ON true
), multi AS (
  SELECT employee_code FROM public.store_employees WHERE is_active GROUP BY employee_code HAVING count(*) > 1
), rows_out AS (
  SELECT p.*, ou.code AS unit_code, ou.name AS unit_name,
         EXISTS (SELECT 1 FROM multi m WHERE m.employee_code = p.employee_code) AS is_multi
  FROM plan p LEFT JOIN public.organization_units ou ON ou.id = p.unit_id
)
SELECT '1 回填名單（hq 與多筆在職列）' AS section, r.employee_code, r.employee_name,
       CASE WHEN r.is_active THEN '在職' ELSE '非在職' END AS active_label, r.position,
       COALESCE(r.store_code || ' ' || r.store_name, '（無門市）') AS store_label,
       r.st AS new_staff_type, COALESCE(r.unit_code || ' ' || r.unit_name, '（留空）') AS unit_label,
       r.basis || COALESCE('；單位依據：' || r.unit_basis, '') AS reason
FROM rows_out r WHERE r.st = 'hq' OR r.is_multi
UNION ALL
SELECT '2 異常：同員編多筆在職列', r.employee_code, r.employee_name, CASE WHEN r.is_active THEN '在職' ELSE '非在職' END, r.position,
       COALESCE(r.store_code || ' ' || r.store_name, '（無門市）'), r.st, COALESCE(r.unit_code || ' ' || r.unit_name, '（留空）'), '此員編有多筆在職列，請確認哪一筆才是正確的'
FROM rows_out r WHERE r.is_multi AND r.is_active
UNION ALL
SELECT '3 異常：hq 但無單位', r.employee_code, r.employee_name, CASE WHEN r.is_active THEN '在職' ELSE '非在職' END, r.position,
       COALESCE(r.store_code || ' ' || r.store_name, '（無門市）'), r.st, '（留空）', '依序找不到單位，套用後需人工在員工編輯頁補單位'
FROM rows_out r WHERE r.st = 'hq' AND r.unit_id IS NULL
UNION ALL
SELECT '4 統計', k, NULL, NULL, NULL, NULL, NULL, NULL, v::text
FROM (SELECT '總列數' AS k, count(*) AS v FROM rows_out
      UNION ALL SELECT '回填為 hq 的列', count(*) FILTER (WHERE st = 'hq') FROM rows_out
      UNION ALL SELECT '  其中在職', count(*) FILTER (WHERE st = 'hq' AND is_active) FROM rows_out
      UNION ALL SELECT '  其中 hq 有單位', count(*) FILTER (WHERE st = 'hq' AND unit_id IS NOT NULL) FROM rows_out
      UNION ALL SELECT '回填為 store 的列', count(*) FILTER (WHERE st = 'store') FROM rows_out
      UNION ALL SELECT '總部門市 0000 存在（筆數）', (SELECT count(*) FROM public.stores WHERE store_code = '0000')
      UNION ALL SELECT '同員編多筆在職的員編數', count(DISTINCT employee_code) FILTER (WHERE is_multi AND is_active) FROM rows_out) x
ORDER BY 1, 2;
