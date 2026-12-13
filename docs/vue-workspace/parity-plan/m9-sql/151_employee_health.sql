-- 正式區補丁 151「員工主檔健檢（資料層）」（2026-12-13 寫好，**只寫未套用，不連正式區；套用要使用者逐次同意**）。規格 docs/vue-workspace/parity-plan/employee-health-spec.md。
-- 對應 DEV 遷移 supabase/workspace-dev/20261213100000_employee_health.sql，兩支函式本文與 DEV 逐字相同（verify 以 md5 比對：workspace_employee_health = ebf8ff3d540956770628d068834d1471、workspace_employee_health_fix = f3b529cc627f0e27f8711d7d36bcc14d）。
-- 白話：
--   1) employee_health_acks：「不再提醒」標記（item＋員編＋門市唯一；指紋改變就視為恢復提醒；原因必填）。
--   2) employee_health_fix_log：H（職位）／I（正兼職）／N（藥師）批次更新主檔的逐欄紀錄（舊值、新值、名單列 id、執行人、時間）。
--   3) workspace_employee_health(p_month)：16 項檢查（A 名單有員編沒主檔、B 異動有員編沒主檔、C 同員編多筆在職主檔、D 在職主檔名單沒有、E 名單有主檔已離職、F 主檔門市與名單不同、G 姓名不同、H 職位、I 正兼職、N 藥師、J 沒有門市、K 狀態矛盾、M 最後異動離職仍在職、Q 沒到職日、O 員編格式、R 停用門市上的在職主檔）；只檢查門市人員，總部人員（staff_type=hq）與 0000 門市完全排除。
--   4) workspace_employee_health_fix(p_actor,p_month,p_items)：只限該店該月名單已確認的列；更新前重新比對，值已經不同就跳過、不覆蓋。
-- 兩張表啟用 RLS，不開放 anon／authenticated；兩支函式只授權 service_role，權限（employees.health_check，補丁 150）由 API 端檢查。
-- 本補丁只新增資料表與函式，**不改任何既有資料**，所以不需要備份表（_m9_backup_151_* 不適用）；函式日後執行才會更新 store_employees，並留下 employee_health_fix_log。
-- 前置：補丁 150（權限碼，API 端用；缺了本補丁仍可套用，但頁面無人能用）。前置檢查任一不符就 RAISE EXCEPTION 中止、不做任何修改：
--   stores、store_employees（含 staff_type）、monthly_staff_status、employee_movement_history、profiles 都在，且用到的欄位都在。
-- 可重複執行（資料表 IF NOT EXISTS、函式 CREATE OR REPLACE）。預檢（唯讀）：151_employee_health.precheck.readonly.sql。還原：151_employee_health.rollback.sql。驗證（唯讀）：151_employee_health.verify.sql。
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('stores','id'),('stores','store_code'),('stores','store_name'),('stores','is_active'),
    ('store_employees','id'),('store_employees','employee_code'),('store_employees','employee_name'),('store_employees','store_id'),('store_employees','position'),
    ('store_employees','current_position'),('store_employees','employment_type'),('store_employees','is_pharmacist'),('store_employees','is_active'),
    ('store_employees','employment_status'),('store_employees','start_date'),('store_employees','staff_type'),('store_employees','created_at'),
    ('monthly_staff_status','id'),('monthly_staff_status','year_month'),('monthly_staff_status','store_id'),('monthly_staff_status','employee_code'),
    ('monthly_staff_status','employee_name'),('monthly_staff_status','position'),('monthly_staff_status','employment_type'),('monthly_staff_status','is_pharmacist'),
    ('monthly_staff_status','status'),('monthly_staff_status','start_date'),('monthly_staff_status','created_at'),
    ('employee_movement_history','id'),('employee_movement_history','employee_code'),('employee_movement_history','employee_name'),('employee_movement_history','store_id'),
    ('employee_movement_history','movement_type'),('employee_movement_history','movement_date'),('employee_movement_history','created_at'),
    ('profiles','id'),('profiles','full_name')) AS t(tbl,col)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=r.tbl AND column_name=r.col) THEN
      RAISE EXCEPTION '前置檢查失敗：缺少 public.%.%', r.tbl, r.col;
    END IF;
  END LOOP;
END $pre$;

-- 1. 不再提醒標記
CREATE TABLE IF NOT EXISTS public.employee_health_acks(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item text NOT NULL CHECK (item IN ('A','B','C','D','E','F','G','H','I','N','J','K','M','Q','O','R')),
 employee_code text NOT NULL CHECK (btrim(employee_code)<>''),
 store_id uuid REFERENCES public.stores(id) ON DELETE CASCADE,
 fingerprint text NOT NULL CHECK (btrim(fingerprint)<>''),
 reason text NOT NULL CHECK (btrim(reason)<>''),
 created_by uuid,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS employee_health_acks_key_uk
 ON public.employee_health_acks(item,employee_code,coalesce(store_id,'00000000-0000-0000-0000-000000000000'::uuid));
ALTER TABLE public.employee_health_acks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employee_health_acks FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.employee_health_acks TO service_role;

-- 2. 批次更新紀錄
CREATE TABLE IF NOT EXISTS public.employee_health_fix_log(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item text NOT NULL CHECK (item IN ('H','I','N')),
 employee_code text NOT NULL,
 master_id uuid NOT NULL,
 field text NOT NULL,
 old_value text,
 new_value text,
 roster_id uuid,
 year_month text NOT NULL,
 actor uuid,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employee_health_fix_log_code_idx ON public.employee_health_fix_log(employee_code,created_at DESC);
ALTER TABLE public.employee_health_fix_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employee_health_fix_log FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.employee_health_fix_log TO service_role;

-- 3. 健檢
CREATE OR REPLACE FUNCTION public.workspace_employee_health(p_month text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 v_cur text; v_m text; v_first date; v_last date; v_m12 text; v_months jsonb; v_out jsonb;
BEGIN
 v_cur:=to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM');
 IF p_month IS NULL OR btrim(p_month)='' THEN
  SELECT max(year_month) INTO v_m FROM monthly_staff_status WHERE year_month<=v_cur;
  IF v_m IS NULL THEN v_m:=v_cur; END IF;
 ELSIF p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID';
 ELSE v_m:=p_month; END IF;
 v_first:=(v_m||'-01')::date; v_last:=(v_first+interval '1 month - 1 day')::date;
 v_m12:=to_char(v_first-interval '11 months','YYYY-MM');
 SELECT coalesce(jsonb_agg(x.ym ORDER BY x.ym DESC),'[]'::jsonb) INTO v_months FROM (
  SELECT DISTINCT year_month ym FROM monthly_staff_status WHERE year_month<=v_cur
  UNION SELECT v_m) x;

 WITH
 me AS (
  SELECT e.id,upper(btrim(e.employee_code)) ucode,e.employee_code raw_code,e.employee_name,e.store_id,e.position,e.current_position,e.employment_type,
   e.is_pharmacist,coalesce(e.is_active,false) act,e.employment_status,e.start_date,e.staff_type,e.created_at,
   s.store_code,s.store_name,s.is_active st_active,
   (coalesce(e.staff_type,'store')<>'hq' AND coalesce(s.store_code,'')<>'0000') in_scope
  FROM store_employees e LEFT JOIN stores s ON s.id=e.store_id WHERE e.employee_code IS NOT NULL),
 cs AS (
  SELECT ucode,CASE WHEN bool_or(act) THEN coalesce(bool_or(in_scope) FILTER (WHERE act),false) ELSE bool_or(in_scope) END in_scope
  FROM me GROUP BY ucode),
 mstc AS (SELECT me.* FROM me JOIN cs ON cs.ucode=me.ucode AND cs.in_scope),
 mst AS (SELECT * FROM mstc WHERE in_scope),
 ro AS (
  SELECT r.id,upper(btrim(r.employee_code)) ucode,r.employee_name,r.store_id,r.position,r.employment_type,coalesce(r.is_pharmacist,false) is_pharmacist,
   r.status,r.year_month,r.start_date,r.created_at,s.store_code,s.store_name
  FROM monthly_staff_status r JOIN stores s ON s.id=r.store_id
  WHERE r.employee_code IS NOT NULL AND s.store_code<>'0000' AND r.year_month BETWEEN v_m12 AND v_m
   AND NOT EXISTS (SELECT 1 FROM cs WHERE cs.ucode=upper(btrim(r.employee_code)) AND NOT cs.in_scope)),
 rm AS (SELECT * FROM ro WHERE year_month=v_m),
 lm AS (
  SELECT DISTINCT ON (upper(btrim(h.employee_code))) upper(btrim(h.employee_code)) ucode,h.id,h.movement_type,h.movement_date
  FROM employee_movement_history h WHERE h.employee_code IS NOT NULL
  ORDER BY upper(btrim(h.employee_code)),h.movement_date DESC,h.created_at DESC,h.id),
 pr AS (
  SELECT DISTINCT ON (m.id) m.id mid,m.ucode,m.employee_name mname,m.store_id,m.store_code,m.store_name,
   btrim(coalesce(m.current_position,m.position,'')) mpos,coalesce(m.employment_type,'') mtype,coalesce(m.is_pharmacist,false) mph,
   r.id rid,btrim(coalesce(r.position,'')) rpos,coalesce(r.employment_type,'') rtype,r.is_pharmacist rph,r.status rstatus
  FROM mst m JOIN rm r ON r.ucode=m.ucode AND r.store_id=m.store_id
  WHERE m.act
  ORDER BY m.id,(coalesce(r.employment_type,'')=coalesce(m.employment_type,'')) DESC,r.created_at DESC,r.id),
 u AS (
  -- A 名單有員編但沒主檔
  SELECT 'A'::text item,x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   '近 12 個月名單出現（'||x.year_month||'）、員工主檔沒有這個員編'::text detail,
   jsonb_build_object('year_month',x.year_month,'position',x.position,'employment_type',x.employment_type,'is_pharmacist',x.is_pharmacist,'start_date',x.start_date) data,
   md5(concat_ws('|',x.employee_name,x.store_id,x.position,x.employment_type,x.is_pharmacist,x.start_date)) fp,false fixable,NULL::uuid master_id
  FROM (SELECT DISTINCT ON (r.ucode) r.* FROM ro r WHERE NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode) ORDER BY r.ucode,r.year_month DESC,r.created_at DESC,r.id) x
  UNION ALL
  -- B 異動有員編但沒主檔
  SELECT 'B',x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   '異動紀錄有這個員編（最新：'||x.movement_type||' '||x.movement_date||'）、員工主檔沒有',
   jsonb_build_object('movement_type',x.movement_type,'movement_date',x.movement_date,
    'start_date',(SELECT min(h2.movement_date) FROM employee_movement_history h2 WHERE upper(btrim(h2.employee_code))=x.ucode AND h2.movement_type='onboarding')),
   md5(concat_ws('|',x.employee_name,x.store_id,x.movement_type,x.movement_date,x.id)),false,NULL::uuid
  FROM (SELECT * FROM (SELECT DISTINCT ON (upper(btrim(h.employee_code))) upper(btrim(h.employee_code)) ucode,h.employee_name,h.store_id,s.store_code,s.store_name,h.movement_type,h.movement_date,h.id
        FROM employee_movement_history h LEFT JOIN stores s ON s.id=h.store_id
        WHERE h.employee_code IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=upper(btrim(h.employee_code)))
        ORDER BY upper(btrim(h.employee_code)),h.movement_date DESC,h.created_at DESC,h.id) l
        WHERE coalesce(l.store_code,'')<>'0000') x
  UNION ALL
  -- C 同員編多筆在職主檔（一個員編一列，列出每一筆主檔）
  SELECT 'C',x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   '有 '||x.n||' 筆在職主檔',
   jsonb_build_object('masters',x.masters),
   md5(x.fpsrc),false,NULL::uuid
  FROM (SELECT DISTINCT ON (m.ucode) m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,g.n,g.masters,g.fpsrc
        FROM mstc m JOIN (
          SELECT ucode,count(*) n,
           jsonb_agg(jsonb_build_object('id',id,'store_code',store_code,'store_name',store_name,'employee_name',employee_name,'position',coalesce(current_position,position),'employment_type',employment_type) ORDER BY created_at,id) masters,
           string_agg(id::text||':'||coalesce(store_id::text,''),',' ORDER BY id) fpsrc
          FROM mstc WHERE act GROUP BY ucode HAVING count(*)>1) g ON g.ucode=m.ucode
        WHERE m.act ORDER BY m.ucode,m.created_at,m.id) x
  UNION ALL
  -- D 在職主檔但名單沒有
  SELECT 'D',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   v_m||' 名單沒有這個人（主檔在職，到職日 '||coalesce(m.start_date::text,'未填')||'）',
   jsonb_build_object('start_date',m.start_date),
   md5(concat_ws('|',m.id,m.store_id,m.employee_name,m.start_date)),false,m.id
  FROM mst m
  WHERE m.act AND m.employment_status='active' AND m.store_id IS NOT NULL AND (m.start_date IS NULL OR m.start_date<=v_last)
   AND EXISTS (SELECT 1 FROM rm WHERE rm.store_id=m.store_id)
   AND NOT EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode)
  UNION ALL
  -- E 名單有但主檔已離職或停用
  SELECT 'E',x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   v_m||' 名單有這個人，但主檔沒有任何在職的一筆',
   jsonb_build_object('masters',(SELECT jsonb_agg(jsonb_build_object('id',m.id,'store_code',m.store_code,'is_active',m.act,'employment_status',m.employment_status) ORDER BY m.created_at,m.id) FROM me m WHERE m.ucode=x.ucode)),
   md5(concat_ws('|',x.employee_name,x.store_id,(SELECT string_agg(m.id::text||m.act::text||coalesce(m.employment_status,''),',' ORDER BY m.id) FROM me m WHERE m.ucode=x.ucode))),false,NULL::uuid
  FROM (SELECT DISTINCT ON (r.ucode) r.* FROM rm r
        WHERE EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode) AND NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode AND me.act)
        ORDER BY r.ucode,r.created_at DESC,r.id) x
  UNION ALL
  -- F 主檔門市和名單門市不同
  SELECT 'F',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '主檔門市 '||m.store_code||'，'||v_m||' 名單門市 '||(SELECT string_agg(DISTINCT r.store_code,'、') FROM rm r WHERE r.ucode=m.ucode),
   jsonb_build_object('roster_stores',(SELECT jsonb_agg(DISTINCT r.store_code) FROM rm r WHERE r.ucode=m.ucode)),
   md5(concat_ws('|',m.id,m.store_id,(SELECT string_agg(DISTINCT r.store_id::text,',') FROM rm r WHERE r.ucode=m.ucode))),false,m.id
  FROM mst m
  WHERE m.act AND m.store_id IS NOT NULL AND EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode)
   AND NOT EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode AND rm.store_id=m.store_id)
  UNION ALL
  -- G 姓名不同
  SELECT 'G',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '主檔姓名「'||m.employee_name||'」，名單姓名「'||(SELECT r.employee_name FROM rm r WHERE r.ucode=m.ucode ORDER BY r.created_at DESC,r.id LIMIT 1)||'」',
   jsonb_build_object('master_name',m.employee_name,'roster_name',(SELECT r.employee_name FROM rm r WHERE r.ucode=m.ucode ORDER BY r.created_at DESC,r.id LIMIT 1)),
   md5(concat_ws('|',m.id,m.employee_name,(SELECT string_agg(DISTINCT btrim(r.employee_name),',') FROM rm r WHERE r.ucode=m.ucode))),false,m.id
  FROM mst m
  WHERE m.act AND EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode)
   AND NOT EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode AND btrim(rm.employee_name)=btrim(m.employee_name))
  UNION ALL
  -- H 職位不同
  SELECT 'H',p.ucode,p.mname,p.store_id,p.store_code,p.store_name,
   '主檔職位「'||p.mpos||'」，名單職位「'||p.rpos||'」'||CASE WHEN p.rstatus='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END,
   jsonb_build_object('master_id',p.mid,'roster_id',p.rid,'old',p.mpos,'new',p.rpos,'roster_status',p.rstatus),
   md5(concat_ws('|',p.mid,p.mpos,p.rpos)),(p.rstatus='confirmed' AND p.rpos<>''),p.mid
  FROM pr p WHERE p.mpos<>p.rpos
  UNION ALL
  -- I 正兼職不同
  SELECT 'I',p.ucode,p.mname,p.store_id,p.store_code,p.store_name,
   '主檔「'||CASE p.mtype WHEN 'full_time' THEN '正職' WHEN 'part_time' THEN '兼職' ELSE p.mtype END||'」，名單「'||CASE p.rtype WHEN 'full_time' THEN '正職' WHEN 'part_time' THEN '兼職' ELSE p.rtype END||'」'||CASE WHEN p.rstatus='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END,
   jsonb_build_object('master_id',p.mid,'roster_id',p.rid,'old',p.mtype,'new',p.rtype,'roster_status',p.rstatus),
   md5(concat_ws('|',p.mid,p.mtype,p.rtype)),(p.rstatus='confirmed' AND p.rtype IN('full_time','part_time')),p.mid
  FROM pr p WHERE p.mtype<>p.rtype
  UNION ALL
  -- N 藥師身分不同
  SELECT 'N',p.ucode,p.mname,p.store_id,p.store_code,p.store_name,
   '主檔「'||CASE WHEN p.mph THEN '藥師' ELSE '非藥師' END||'」，名單「'||CASE WHEN p.rph THEN '藥師' ELSE '非藥師' END||'」'||CASE WHEN p.rstatus='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END,
   jsonb_build_object('master_id',p.mid,'roster_id',p.rid,'old',p.mph::text,'new',p.rph::text,'roster_status',p.rstatus),
   md5(concat_ws('|',p.mid,p.mph,p.rph)),(p.rstatus='confirmed'),p.mid
  FROM pr p WHERE p.mph<>p.rph
  UNION ALL
  -- J 門市人員主檔沒有門市
  SELECT 'J',m.ucode,m.employee_name,NULL::uuid,NULL::text,NULL::text,'在職門市人員，但主檔沒有門市',
   '{}'::jsonb,md5(concat_ws('|',m.id,m.employee_name)),false,m.id
  FROM mst m WHERE m.act AND m.store_id IS NULL
  UNION ALL
  -- K 狀態矛盾
  SELECT 'K',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '在職旗標 '||CASE WHEN m.act THEN '是' ELSE '否' END||'，但狀態是 '||coalesce(m.employment_status,'空'),
   jsonb_build_object('is_active',m.act,'employment_status',m.employment_status),
   md5(concat_ws('|',m.id,m.act,m.employment_status)),false,m.id
  FROM mst m WHERE (m.act AND m.employment_status='resigned') OR (NOT m.act AND m.employment_status='active')
  UNION ALL
  -- M 最後異動是離職，主檔仍在職
  SELECT 'M',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '最新異動是離職（'||l.movement_date||'），主檔仍在職',
   jsonb_build_object('movement_date',l.movement_date),
   md5(concat_ws('|',m.id,l.id,l.movement_date)),false,m.id
  FROM mst m JOIN lm l ON l.ucode=m.ucode
  WHERE m.act AND l.movement_type='resignation'
  UNION ALL
  -- Q 在職沒有到職日
  SELECT 'Q',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,'在職主檔沒有到職日',
   '{}'::jsonb,md5(concat_ws('|',m.id,m.employee_name)),false,m.id
  FROM mst m WHERE m.act AND m.start_date IS NULL
  UNION ALL
  -- O 員編格式異常
  SELECT 'O',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,'員編「'||m.raw_code||'」不符合 FK 格式',
   '{}'::jsonb,md5(concat_ws('|',m.id,m.raw_code)),false,m.id
  FROM mst m WHERE m.raw_code !~ '^FK[A-Z]*[0-9]+$'
  UNION ALL
  -- R 停用門市上的在職主檔
  SELECT 'R',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,'在職主檔所在門市已停用',
   '{}'::jsonb,md5(concat_ws('|',m.id,m.store_id)),false,m.id
  FROM mst m WHERE m.act AND m.store_id IS NOT NULL AND m.st_active IS FALSE
 ),
 -- 同 (item,員編,門市) 只留一列（不再提醒標記的鍵）
 d AS (
  SELECT DISTINCT ON (item,ucode,coalesce(store_id,'00000000-0000-0000-0000-000000000000'::uuid)) *
  FROM u ORDER BY item,ucode,coalesce(store_id,'00000000-0000-0000-0000-000000000000'::uuid),master_id),
 f AS (
  SELECT d.*,a.reason a_reason,a.created_by a_by,a.created_at a_at,a.fingerprint a_fp,pf.full_name a_name,
   (a.id IS NOT NULL AND a.fingerprint=d.fp) acked,(a.id IS NOT NULL AND a.fingerprint<>d.fp) ack_changed,
   array_position(ARRAY['A','B','C','D','E','F','G','H','I','N','J','K','M','Q','O','R'],d.item) ord
  FROM d LEFT JOIN employee_health_acks a ON a.item=d.item AND a.employee_code=d.ucode AND a.store_id IS NOT DISTINCT FROM d.store_id
  LEFT JOIN profiles pf ON pf.id=a.created_by),
 cnt AS (
  SELECT i.item,count(f.item) FILTER (WHERE NOT f.acked) open_n,count(f.item) FILTER (WHERE f.acked) acked_n,count(f.item) FILTER (WHERE f.ack_changed) changed_n
  FROM unnest(ARRAY['A','B','C','D','E','F','G','H','I','N','J','K','M','Q','O','R']) WITH ORDINALITY i(item,o) LEFT JOIN f ON f.item=i.item GROUP BY i.item,i.o ORDER BY i.o)
 SELECT jsonb_build_object(
  'month',v_m,'default_month',coalesce((SELECT max(year_month) FROM monthly_staff_status WHERE year_month<=v_cur),v_cur),'months',v_months,
  'counts',(SELECT jsonb_object_agg(item,jsonb_build_object('open',open_n,'acked',acked_n,'changed',changed_n)) FROM cnt),
  'total_open',(SELECT coalesce(sum(open_n),0) FROM cnt),
  'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'item',f.item,'employee_code',f.ucode,'employee_name',f.employee_name,'store_id',f.store_id,'store_code',f.store_code,'store_name',f.store_name,
     'detail',f.detail,'data',f.data,'fingerprint',f.fp,'fixable',f.fixable,'master_id',f.master_id,'acked',f.acked,'ack_changed',f.ack_changed,
     'ack',CASE WHEN f.a_fp IS NULL THEN NULL ELSE jsonb_build_object('reason',f.a_reason,'created_by',f.a_by,'created_by_name',f.a_name,'created_at',f.a_at) END)
     ORDER BY f.ord,f.store_code NULLS FIRST,f.ucode) FROM f),'[]'::jsonb)
 ) INTO v_out;
 RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.workspace_employee_health(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_health(text) TO service_role;

-- 4. 批次更新（H 職位／I 正兼職／N 藥師）：只限該店該月名單已確認的列；更新前重新比對，值已經不同就跳過、不覆蓋
-- p_items：[{item,employee_code,master_id,roster_id,old,new}]；回傳 {month,updated,skipped,results:[{item,employee_code,master_id,status,reason,fields}]}
CREATE OR REPLACE FUNCTION public.workspace_employee_health_fix(p_actor uuid,p_month text,p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
 it jsonb; v_item text; v_code text; v_master uuid; v_roster uuid; v_old text; v_new text;
 me record; ro record; sc text; cur_v text; ros_v text; res jsonb:='[]'::jsonb; n_upd integer:=0; n_skip integer:=0; reason text; flds jsonb;
BEGIN
 IF p_actor IS NULL THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)=0 OR jsonb_array_length(p_items)>500 THEN RAISE EXCEPTION 'WORKSPACE_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('employee_health_fix'));
 FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
  reason:=NULL; flds:='[]'::jsonb;
  v_item:=it->>'item'; v_code:=upper(btrim(coalesce(it->>'employee_code','')));
  v_old:=it->>'old'; v_new:=it->>'new';
  BEGIN v_master:=(it->>'master_id')::uuid; v_roster:=(it->>'roster_id')::uuid;
  EXCEPTION WHEN OTHERS THEN v_master:=NULL; v_roster:=NULL; END;
  IF v_item IS NULL OR v_item NOT IN('H','I','N') THEN reason:='invalid_item';
  ELSIF v_master IS NULL OR v_roster IS NULL OR v_code='' THEN reason:='invalid_item';
  END IF;
  IF reason IS NULL THEN
   SELECT * INTO me FROM store_employees WHERE id=v_master FOR UPDATE;
   IF NOT FOUND THEN reason:='master_missing'; END IF;
  END IF;
  IF reason IS NULL THEN
   SELECT * INTO ro FROM monthly_staff_status WHERE id=v_roster FOR SHARE;
   IF NOT FOUND THEN reason:='roster_missing'; END IF;
  END IF;
  IF reason IS NULL THEN
   SELECT store_code INTO sc FROM stores WHERE id=me.store_id;
   IF upper(btrim(me.employee_code))<>v_code OR upper(btrim(coalesce(ro.employee_code,'')))<>v_code OR ro.year_month<>p_month OR ro.store_id IS DISTINCT FROM me.store_id THEN reason:='mismatch';
   ELSIF coalesce(me.staff_type,'store')='hq' OR coalesce(sc,'')='0000' OR me.store_id IS NULL THEN reason:='out_of_scope';
   ELSIF NOT coalesce(me.is_active,false) THEN reason:='master_inactive';
   ELSIF ro.status IS DISTINCT FROM 'confirmed' THEN reason:='not_confirmed';
   END IF;
  END IF;
  IF reason IS NULL THEN
   IF v_item='H' THEN cur_v:=btrim(coalesce(me.current_position,me.position,'')); ros_v:=btrim(coalesce(ro.position,''));
   ELSIF v_item='I' THEN cur_v:=coalesce(me.employment_type,''); ros_v:=coalesce(ro.employment_type,'');
   ELSE cur_v:=coalesce(me.is_pharmacist,false)::text; ros_v:=coalesce(ro.is_pharmacist,false)::text; END IF;
   IF ros_v IS DISTINCT FROM v_new THEN reason:='roster_changed';
   ELSIF cur_v IS DISTINCT FROM v_old THEN reason:='master_changed';
   ELSIF cur_v=ros_v THEN reason:='already_same';
   ELSIF ros_v='' OR (v_item='I' AND ros_v NOT IN('full_time','part_time')) THEN reason:='empty_value';
   END IF;
  END IF;
  IF reason IS NULL THEN
   IF v_item='H' THEN
    INSERT INTO employee_health_fix_log(item,employee_code,master_id,field,old_value,new_value,roster_id,year_month,actor) VALUES
     ('H',v_code,me.id,'position',me.position,ros_v,ro.id,p_month,p_actor),
     ('H',v_code,me.id,'current_position',me.current_position,ros_v,ro.id,p_month,p_actor);
    UPDATE store_employees SET position=ros_v,current_position=ros_v WHERE id=me.id;
    flds:=jsonb_build_array('position','current_position');
   ELSIF v_item='I' THEN
    INSERT INTO employee_health_fix_log(item,employee_code,master_id,field,old_value,new_value,roster_id,year_month,actor) VALUES
     ('I',v_code,me.id,'employment_type',me.employment_type,ros_v,ro.id,p_month,p_actor);
    UPDATE store_employees SET employment_type=ros_v WHERE id=me.id;
    flds:=jsonb_build_array('employment_type');
   ELSE
    INSERT INTO employee_health_fix_log(item,employee_code,master_id,field,old_value,new_value,roster_id,year_month,actor) VALUES
     ('N',v_code,me.id,'is_pharmacist',me.is_pharmacist::text,ros_v,ro.id,p_month,p_actor);
    UPDATE store_employees SET is_pharmacist=ros_v::boolean WHERE id=me.id;
    flds:=jsonb_build_array('is_pharmacist');
   END IF;
   n_upd:=n_upd+1;
   res:=res||jsonb_build_object('item',v_item,'employee_code',v_code,'master_id',v_master,'status','updated','reason',NULL,'fields',flds);
  ELSE
   n_skip:=n_skip+1;
   res:=res||jsonb_build_object('item',v_item,'employee_code',v_code,'master_id',v_master,'status','skipped','reason',reason,'fields','[]'::jsonb);
  END IF;
 END LOOP;
 RETURN jsonb_build_object('month',p_month,'updated',n_upd,'skipped',n_skip,'results',res);
END $$;
REVOKE ALL ON FUNCTION public.workspace_employee_health_fix(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_employee_health_fix(uuid,text,jsonb) TO service_role;

COMMIT;
