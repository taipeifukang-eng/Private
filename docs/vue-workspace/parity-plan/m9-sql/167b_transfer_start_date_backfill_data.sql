-- M9 正式區補丁 167b：補回在職主檔空白的到職日等欄位（2026-12-18 健檢「主檔應有值」設計 2.3＋使用者決定 U4）。
-- **寫入資料；只寫檔未套用，未經使用者在當次對話明確同意不得套用正式區。** 先決條件：補丁 167 已套用（否則補完之後下一次調店又會產生空白列）。
-- 白話：把「在職、到職日空白、門市員工（staff_type='store'）」的主檔列，用同員編「非在職舊列」的資料補上。
--   候選今天（2026-12-18）46 位（FK0654、FK0673、FK1128 有兩筆舊列且較新舊列到職日也是空的，所以一律取非空最小值，不可只看最新舊列）。
--   補哪些欄位（U4，只補空值、不覆蓋）：
--     * start_date：同員編所有非在職舊列的非空到職日最小值（要求每人 distinct 到職日 <= 1，否則整批中止）。
--     * birthday、newbie_level：last_movement_date 最新的非空舊列值（候選列自己是空才補）。
--     * user_id：last_movement_date 最新的非空舊列值，且沒有其他員編的在職主檔列使用同一 user_id 才補（判斷與 167 觸發器一致）（precheck 第 5 段列出衝突者；今天無）。
--     * last_promotion_date 不補（職位相關欄位由補丁 168 的同步負責）。名冊、異動、其他欄位都不動。
-- 守衛（不符就 RAISE EXCEPTION 中止、整批不修改）：
--   * 候選人數必須等於 v_expected（套用當下填入 precheck 顯示的人數；今天為 46，之後若又有調店會變多，要同步更新後再套用）。
--   * 每位候選都必須找得到非空到職日的舊列，且舊列到職日不矛盾；候選之間不可有不同員編要補同一個 user_id。
--   * UPDATE 的列數必須等於 v_expected。
-- 備份：public._m9_backup_167_employee（候選列整列＋補入值 applied_start_date／applied_birthday／applied_newbie_level／applied_user_id；RLS 開啟、只有 service_role 可讀寫）。
-- 已套用過（備份表已存在）就整段跳過，可重複執行。預檢（唯讀）：167_transfer_start_date_backfill.precheck.readonly.sql。還原：.rollback.sql。驗證（唯讀）：.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $b$
DECLARE
  v_expected integer := 46;  -- 套用當下改成 precheck 第 3 段顯示的人數
  v_cnt integer; v_src integer; v_conf integer; v_upd integer; v_dup integer;
BEGIN
  IF to_regclass('public._m9_backup_167_employee') IS NOT NULL THEN
    RAISE NOTICE '167b 已套用過（備份表存在），略過';
    RETURN;
  END IF;
  IF to_regclass('public._m9_backup_167_fn') IS NULL THEN
    RAISE EXCEPTION '167b 需要先套用補丁 167（找不到 _m9_backup_167_fn），已中止';
  END IF;
  LOCK TABLE public.store_employees IN SHARE ROW EXCLUSIVE MODE;

  CREATE TEMP TABLE _w167 ON COMMIT DROP AS
  SELECT e.id, e.employee_code AS code,
         (SELECT min(o.start_date) FROM public.store_employees o WHERE o.employee_code = e.employee_code AND o.id <> e.id AND NOT o.is_active AND o.start_date IS NOT NULL) AS sd,
         (SELECT count(DISTINCT o.start_date) FROM public.store_employees o WHERE o.employee_code = e.employee_code AND o.id <> e.id AND NOT o.is_active AND o.start_date IS NOT NULL) AS d_sd,
         (SELECT o.birthday FROM public.store_employees o WHERE o.employee_code = e.employee_code AND o.id <> e.id AND NOT o.is_active AND o.birthday IS NOT NULL ORDER BY o.last_movement_date DESC NULLS LAST LIMIT 1) AS bd,
         (SELECT o.newbie_level FROM public.store_employees o WHERE o.employee_code = e.employee_code AND o.id <> e.id AND NOT o.is_active AND o.newbie_level IS NOT NULL ORDER BY o.last_movement_date DESC NULLS LAST LIMIT 1) AS nl,
         (SELECT o.user_id FROM public.store_employees o WHERE o.employee_code = e.employee_code AND o.id <> e.id AND NOT o.is_active AND o.user_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM public.store_employees x WHERE x.user_id = o.user_id AND x.is_active AND x.employee_code <> e.employee_code)
           ORDER BY o.last_movement_date DESC NULLS LAST LIMIT 1) AS uid
  FROM public.store_employees e
  WHERE e.is_active AND e.start_date IS NULL AND e.staff_type = 'store';

  SELECT count(*), count(sd), count(*) FILTER (WHERE d_sd > 1) INTO v_cnt, v_src, v_conf FROM _w167;
  IF v_cnt <> v_expected THEN RAISE EXCEPTION '167b 中止：候選人數 % 不等於預期 %（請重跑 precheck 後更新 v_expected）', v_cnt, v_expected; END IF;
  IF v_src <> v_cnt THEN RAISE EXCEPTION '167b 中止：% 位候選找不到非空到職日的舊列', v_cnt - v_src; END IF;
  IF v_conf <> 0 THEN RAISE EXCEPTION '167b 中止：% 位候選的舊列到職日互相矛盾', v_conf; END IF;
  -- 候選之間不可有「不同員編用同一個 user_id」（store_employees.user_id 沒有唯一索引，資料庫不會擋）；判斷與 167 觸發器一致（只看其他員編）。
  SELECT count(*) INTO v_dup FROM (SELECT uid FROM _w167 WHERE uid IS NOT NULL GROUP BY uid HAVING count(DISTINCT code) > 1) z;
  IF v_dup <> 0 THEN RAISE EXCEPTION '167b 中止：% 個 user_id 同時要補給不同員編的候選', v_dup; END IF;

  CREATE TABLE public._m9_backup_167_employee AS
  SELECT e.*, t.sd AS applied_start_date, CASE WHEN e.birthday IS NULL THEN t.bd END AS applied_birthday,
         CASE WHEN e.newbie_level IS NULL THEN t.nl END AS applied_newbie_level, CASE WHEN e.user_id IS NULL THEN t.uid END AS applied_user_id,
         now() AS backed_up_at
  FROM public.store_employees e JOIN _w167 t ON t.id = e.id;
  ALTER TABLE public._m9_backup_167_employee ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public._m9_backup_167_employee FROM PUBLIC, anon, authenticated;

  UPDATE public.store_employees e
     SET start_date = COALESCE(e.start_date, t.sd),
         birthday = COALESCE(e.birthday, t.bd),
         newbie_level = COALESCE(e.newbie_level, t.nl),
         user_id = COALESCE(e.user_id, t.uid)
    FROM _w167 t
   WHERE e.id = t.id AND e.start_date IS NULL;
  GET DIAGNOSTICS v_upd = ROW_COUNT;
  IF v_upd <> v_expected THEN RAISE EXCEPTION '167b 中止：更新 % 列，預期 %', v_upd, v_expected; END IF;
  RAISE NOTICE '167b 已補回 % 位在職者的到職日等欄位', v_upd;
END
$b$;
COMMIT;
