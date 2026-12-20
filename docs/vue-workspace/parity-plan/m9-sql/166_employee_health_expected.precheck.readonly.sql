-- 補丁 166 預檢（唯讀，只有一個 WITH…SELECT；正式區尚未有補丁 168，所以 M／D 與「依異動推算」都內嵌同一份邏輯，結果與套用後 workspace_employee_health(NULL) 一致）。
-- 內嵌的本文由補丁 166 的函式本文自動展開產生（單一來源），不是另寫的第二份規則；職位規則只呼叫既有的 workspace_effective_promotion／workspace_acting_active。
-- 輸出每列：kind（分類）、key（項目或原因）、n（筆數）。看 meta 列確認 M／D；counts 是 17 項（含 S）待處理／已標記／內容已變更；H_source 依來源與可否一鍵修；S_reason／M_kind／Q_reason 是各原因碼筆數；acks 是目前不再提醒標記各項目筆數（H 的舊標記會因指紋公式改變而恢復提醒）。
WITH pp AS (
  SELECT c.v_cur,c.v_def,coalesce(c.v_def,c.v_cur) v_m,
   (SELECT ((m||'-01')::date + interval '1 month - 1 day')::date FROM (SELECT (SELECT max(x.m) FROM (
  SELECT DISTINCT s.year_month AS m FROM monthly_staff_status s
  WHERE s.year_month <= to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') AND s.year_month ~ '^\d{4}-\d{2}$'
 ) x
 WHERE NOT EXISTS (
  SELECT 1 FROM monthly_staff_status p JOIN stores st ON st.id=p.store_id
  WHERE p.year_month = to_char((x.m||'-01')::date - interval '1 month','YYYY-MM') AND st.is_active AND st.store_code<>'0000'
   AND EXISTS (SELECT 1 FROM store_employees se WHERE se.store_id=p.store_id AND se.is_active)
   AND NOT EXISTS (SELECT 1 FROM monthly_staff_status c WHERE c.store_id=p.store_id AND c.year_month=x.m)
 )) AS m) cx WHERE m IS NOT NULL) v_d,
   true v_latest,
   (coalesce(c.v_def,c.v_cur)||'-01')::date v_first,
   ((coalesce(c.v_def,c.v_cur)||'-01')::date+interval '1 month - 1 day')::date v_last,
   to_char((coalesce(c.v_def,c.v_cur)||'-01')::date-interval '11 months','YYYY-MM') v_m12
  FROM (SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') v_cur,(SELECT max(x.m) FROM (
  SELECT DISTINCT s.year_month AS m FROM monthly_staff_status s
  WHERE s.year_month <= to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') AND s.year_month ~ '^\d{4}-\d{2}$'
 ) x
 WHERE NOT EXISTS (
  SELECT 1 FROM monthly_staff_status p JOIN stores st ON st.id=p.store_id
  WHERE p.year_month = to_char((x.m||'-01')::date - interval '1 month','YYYY-MM') AND st.is_active AND st.store_code<>'0000'
   AND EXISTS (SELECT 1 FROM store_employees se WHERE se.store_id=p.store_id AND se.is_active)
   AND NOT EXISTS (SELECT 1 FROM monthly_staff_status c WHERE c.store_id=p.store_id AND c.year_month=x.m)
 )) v_def) c),
hj(j) AS (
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
   r.status,r.year_month,r.start_date,r.created_at,s.store_code,s.store_name,coalesce(r.is_acting_manager,false) rac
  FROM monthly_staff_status r JOIN stores s ON s.id=r.store_id
  WHERE r.employee_code IS NOT NULL AND s.store_code<>'0000' AND r.year_month BETWEEN (SELECT v_m12 FROM pp) AND (SELECT v_m FROM pp)
   AND NOT EXISTS (SELECT 1 FROM cs WHERE cs.ucode=upper(btrim(r.employee_code)) AND NOT cs.in_scope)),
 rm AS (SELECT * FROM ro WHERE year_month=(SELECT v_m FROM pp)),
 ex AS (SELECT * FROM (WITH prm AS (SELECT (SELECT ((m||'-01')::date + interval '1 month - 1 day')::date FROM (SELECT (SELECT max(x.m) FROM (
  SELECT DISTINCT s.year_month AS m FROM monthly_staff_status s
  WHERE s.year_month <= to_char((now() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM') AND s.year_month ~ '^\d{4}-\d{2}$'
 ) x
 WHERE NOT EXISTS (
  SELECT 1 FROM monthly_staff_status p JOIN stores st ON st.id=p.store_id
  WHERE p.year_month = to_char((x.m||'-01')::date - interval '1 month','YYYY-MM') AND st.is_active AND st.store_code<>'0000'
   AND EXISTS (SELECT 1 FROM store_employees se WHERE se.store_id=p.store_id AND se.is_active)
   AND NOT EXISTS (SELECT 1 FROM monthly_staff_status c WHERE c.store_id=p.store_id AND c.year_month=x.m)
 )) AS m) cx WHERE m IS NOT NULL) d,(now() AT TIME ZONE 'Asia/Taipei')::date t,to_char((((SELECT v_m FROM pp))||'-01')::date-interval '11 months','YYYY-MM') m12),
 me AS (
  SELECT upper(btrim(e.employee_code)) u,coalesce(e.is_active,false) act,(coalesce(e.staff_type,'store')<>'hq' AND coalesce(s.store_code,'')<>'0000') in_scope
  FROM store_employees e LEFT JOIN stores s ON s.id=e.store_id
  WHERE e.employee_code IS NOT NULL AND ((NULL) IS NULL OR upper(btrim(e.employee_code))=upper(btrim((NULL))))),
 cs AS (
  SELECT u FROM me GROUP BY u
  HAVING CASE WHEN bool_or(act) THEN coalesce(bool_or(in_scope) FILTER (WHERE act),false) ELSE bool_or(in_scope) END),
 ms AS (SELECT * FROM (WITH h AS (
  SELECT upper(btrim(x.employee_code)) u,x.id,x.movement_type mt,x.movement_date d,x.created_at c,x.store_id sid,x.dual_assignment_id da
  FROM employee_movement_history x
  WHERE x.employee_code IS NOT NULL AND x.movement_date<=((SELECT t FROM prm)) AND (((NULL)) IS NULL OR upper(btrim(x.employee_code))=upper(btrim(((NULL)))))),
 st AS (
  SELECT DISTINCT ON (u) u,CASE WHEN mt='leave_without_pay' THEN 'leave_without_pay' WHEN mt='resignation' THEN 'resigned' ELSE 'active' END s,d
  FROM h WHERE mt IN('onboarding','store_transfer','return_to_work','leave_without_pay','resignation') ORDER BY u,d DESC,c DESC,id),
 sto AS (
  SELECT DISTINCT ON (u) u,sid,d FROM h WHERE mt IN('onboarding','store_transfer') AND sid IS NOT NULL ORDER BY u,d DESC,c DESC,id),
 du AS (
  SELECT a.u,array_agg(DISTINCT a.sid) ids FROM h a
  WHERE a.mt='dual_store_assign' AND a.sid IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM h e WHERE e.u=a.u AND e.mt='dual_store_end' AND e.da IS NOT NULL AND e.da IS NOT DISTINCT FROM a.da)
  GROUP BY a.u),
 sd AS (SELECT u,min(d) d FROM h WHERE mt='onboarding' AND sid IS NOT NULL GROUP BY u),
 codes AS (SELECT u FROM st UNION SELECT u FROM sto UNION SELECT u FROM sd)
 SELECT c.u AS ucode,st.s AS status,st.d AS status_date,
  CASE WHEN sto.u IS NULL THEN NULL ELSE (SELECT array_agg(DISTINCT z ORDER BY z) FROM unnest(array[sto.sid]||coalesce(du.ids,'{}'::uuid[])) z) END AS store_ids,
  sto.d AS store_date,sd.d AS start_date
 FROM codes c LEFT JOIN st ON st.u=c.u LEFT JOIN sto ON sto.u=c.u LEFT JOIN du ON du.u=c.u LEFT JOIN sd ON sd.u=c.u) q),
 hp AS (SELECT DISTINCT upper(btrim(h.employee_code)) u FROM employee_movement_history h WHERE h.movement_type='promotion' AND h.employee_code IS NOT NULL
  AND ((NULL) IS NULL OR upper(btrim(h.employee_code))=upper(btrim((NULL))))),
 pm AS (
  SELECT hp.u,ep.pos,ep.eff_date FROM hp JOIN cs ON cs.u=hp.u
  CROSS JOIN LATERAL workspace_effective_promotion(hp.u,(SELECT d FROM prm)) ep),
 fu AS (
  SELECT DISTINCT ON (upper(btrim(h.employee_code))) upper(btrim(h.employee_code)) u,h.old_value,h.movement_date md
  FROM employee_movement_history h JOIN cs ON cs.u=upper(btrim(h.employee_code))
  WHERE h.movement_type='promotion' AND h.new_value IS NOT NULL AND h.new_value<>'代理店長' AND h.movement_date>(SELECT d FROM prm)
  ORDER BY upper(btrim(h.employee_code)),h.movement_date,h.created_at,h.id),
 ro AS (
  SELECT r.id,upper(btrim(r.employee_code)) u,btrim(coalesce(r.position,'')) pos,r.employment_type,r.year_month,r.created_at
  FROM monthly_staff_status r JOIN stores s ON s.id=r.store_id JOIN cs ON cs.u=upper(btrim(r.employee_code))
  WHERE r.employee_code IS NOT NULL AND s.store_code<>'0000' AND r.year_month BETWEEN (SELECT m12 FROM prm) AND ((SELECT v_m FROM pp))),
 pt AS (
  SELECT DISTINCT ON (u) u,id,pos FROM ro
  WHERE year_month=((SELECT v_m FROM pp)) AND pos<>'' AND (employment_type='part_time' OR pos IN('兼職助理','兼職專員','兼職藥師'))
  ORDER BY u,created_at DESC,id),
 rh AS (
  SELECT DISTINCT ON (u) u,id,pos FROM ro WHERE pos<>'' AND pos<>'代理店長' ORDER BY u,year_month DESC,created_at DESC,id)
 SELECT cs.u AS employee_code,
  CASE WHEN pt.u IS NOT NULL THEN pt.pos
   WHEN (SELECT d FROM prm) IS NULL THEN NULL
   WHEN pm.u IS NOT NULL THEN pm.pos
   WHEN fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長') THEN btrim(fu.old_value)
   WHEN rh.u IS NOT NULL THEN rh.pos END AS exp_position,
  CASE WHEN pt.u IS NOT NULL THEN 'part_time'
   WHEN (SELECT d FROM prm) IS NULL THEN 'none'
   WHEN pm.u IS NOT NULL THEN 'promotion'
   WHEN fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長') THEN 'revert'
   WHEN rh.u IS NOT NULL THEN 'roster_history'
   ELSE 'none' END AS exp_pos_source,
  CASE WHEN pt.u IS NOT NULL OR (SELECT d FROM prm) IS NULL THEN NULL WHEN pm.u IS NOT NULL THEN pm.eff_date
   WHEN fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長') THEN fu.md END AS exp_pos_date,
  workspace_acting_active(cs.u,NULL,(SELECT t FROM prm)) AS exp_acting,
  ms.store_ids AS exp_store_ids,ms.store_date AS exp_store_date,ms.status AS exp_status,ms.status_date AS exp_status_date,ms.start_date AS exp_start_date,
  CASE WHEN pt.u IS NOT NULL THEN pt.id
   WHEN (SELECT d FROM prm) IS NULL OR pm.u IS NOT NULL OR (fu.u IS NOT NULL AND btrim(coalesce(fu.old_value,'')) NOT IN('','代理店長')) THEN NULL
   ELSE rh.id END AS exp_roster_id
 FROM cs LEFT JOIN ms ON ms.ucode=cs.u LEFT JOIN pm ON pm.u=cs.u LEFT JOIN fu ON fu.u=cs.u LEFT JOIN pt ON pt.u=cs.u LEFT JOIN rh ON rh.u=cs.u) q),
 sd AS (SELECT * FROM (WITH h AS (
  SELECT upper(btrim(x.employee_code)) u,x.id,x.movement_type mt,x.movement_date d,x.created_at c,x.store_id sid,x.dual_assignment_id da
  FROM employee_movement_history x
  WHERE x.employee_code IS NOT NULL AND x.movement_date<=((SELECT v_d FROM pp)) AND ((NULL) IS NULL OR upper(btrim(x.employee_code))=upper(btrim((NULL))))),
 st AS (
  SELECT DISTINCT ON (u) u,CASE WHEN mt='leave_without_pay' THEN 'leave_without_pay' WHEN mt='resignation' THEN 'resigned' ELSE 'active' END s,d
  FROM h WHERE mt IN('onboarding','store_transfer','return_to_work','leave_without_pay','resignation') ORDER BY u,d DESC,c DESC,id),
 sto AS (
  SELECT DISTINCT ON (u) u,sid,d FROM h WHERE mt IN('onboarding','store_transfer') AND sid IS NOT NULL ORDER BY u,d DESC,c DESC,id),
 du AS (
  SELECT a.u,array_agg(DISTINCT a.sid) ids FROM h a
  WHERE a.mt='dual_store_assign' AND a.sid IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM h e WHERE e.u=a.u AND e.mt='dual_store_end' AND e.da IS NOT NULL AND e.da IS NOT DISTINCT FROM a.da)
  GROUP BY a.u),
 sd AS (SELECT u,min(d) d FROM h WHERE mt='onboarding' AND sid IS NOT NULL GROUP BY u),
 codes AS (SELECT u FROM st UNION SELECT u FROM sto UNION SELECT u FROM sd)
 SELECT c.u AS ucode,st.s AS status,st.d AS status_date,
  CASE WHEN sto.u IS NULL THEN NULL ELSE (SELECT array_agg(DISTINCT z ORDER BY z) FROM unnest(array[sto.sid]||coalesce(du.ids,'{}'::uuid[])) z) END AS store_ids,
  sto.d AS store_date,sd.d AS start_date
 FROM codes c LEFT JOIN st ON st.u=c.u LEFT JOIN sto ON sto.u=c.u LEFT JOIN du ON du.u=c.u LEFT JOIN sd ON sd.u=c.u) q),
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
   (SELECT v_m FROM pp)||' 名單沒有這個人（主檔在職，到職日 '||coalesce(m.start_date::text,'未填')||'）',
   jsonb_build_object('start_date',m.start_date),
   md5(concat_ws('|',m.id,m.store_id,m.employee_name,m.start_date)),false,m.id
  FROM mst m
  WHERE m.act AND m.employment_status='active' AND m.store_id IS NOT NULL AND (m.start_date IS NULL OR m.start_date<=(SELECT v_last FROM pp))
   AND EXISTS (SELECT 1 FROM rm WHERE rm.store_id=m.store_id)
   AND NOT EXISTS (SELECT 1 FROM rm WHERE rm.ucode=m.ucode)
  UNION ALL
  -- E 名單有但主檔已離職或停用
  SELECT 'E',x.ucode,x.employee_name,x.store_id,x.store_code,x.store_name,
   (SELECT v_m FROM pp)||' 名單有這個人，但主檔沒有任何在職的一筆',
   jsonb_build_object('masters',(SELECT jsonb_agg(jsonb_build_object('id',m.id,'store_code',m.store_code,'is_active',m.act,'employment_status',m.employment_status) ORDER BY m.created_at,m.id) FROM me m WHERE m.ucode=x.ucode)),
   md5(concat_ws('|',x.employee_name,x.store_id,(SELECT string_agg(m.id::text||m.act::text||coalesce(m.employment_status,''),',' ORDER BY m.id) FROM me m WHERE m.ucode=x.ucode))),false,NULL::uuid
  FROM (SELECT DISTINCT ON (r.ucode) r.* FROM rm r
        WHERE EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode) AND NOT EXISTS (SELECT 1 FROM me WHERE me.ucode=r.ucode AND me.act)
        ORDER BY r.ucode,r.created_at DESC,r.id) x
  UNION ALL
  -- F 主檔門市與異動不同（補丁 166：改與「到今天為止最新的入職／調店異動＋尚未結束的雙店任職」比，用 store_id 不比名稱；沒有入職／調店異動者不比）
  SELECT 'F',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   '門市：主檔在「'||coalesce(m.store_name,m.store_code)||'」→ 依最新調店異動應在「'||(SELECT string_agg(s.store_name,'、' ORDER BY s.store_name) FROM stores s WHERE s.id=ANY(x.exp_store_ids))||'」（異動日 '||x.exp_store_date||'）',
   jsonb_build_object('master_id',m.id,'exp_store_ids',to_jsonb(x.exp_store_ids),'exp_store_date',x.exp_store_date,
    'exp_store_names',(SELECT jsonb_agg(s.store_name ORDER BY s.store_name) FROM stores s WHERE s.id=ANY(x.exp_store_ids))),
   md5(concat_ws('|',m.id,m.store_id,array_to_string(x.exp_store_ids,','))),false,m.id
  FROM mst m JOIN ex x ON x.employee_code=m.ucode
  WHERE m.act AND m.store_id IS NOT NULL AND x.exp_store_ids IS NOT NULL AND NOT (m.store_id=ANY(x.exp_store_ids))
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
  -- H 職位與異動不一致（補丁 166：應有值由 workspace_employee_expected 決定，職位規則在補丁 168 的函式裡，這裡只比對）
  SELECT 'H',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   CASE
    WHEN x.exp_pos_source='part_time' THEN '兼職職稱：主檔「'||m.mpos||'」→ 名單為「'||x.exp_position||'」'||CASE WHEN rr.status='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END
    WHEN x.exp_pos_source='promotion' THEN '職位：主檔「'||m.mpos||'」→ 依異動應為「'||x.exp_position||'」（'||x.exp_pos_date||' 升職，基準日 '||(SELECT v_d FROM pp)||'）'
    WHEN x.exp_pos_source='revert' THEN '職位：主檔「'||m.mpos||'」→ 依異動應維持「'||x.exp_position||'」（'||x.exp_pos_date||' 升職尚未初始化，該月名單建立後才更新主檔）'
    WHEN x.exp_pos_source='roster_history' AND m.mpos='代理店長' THEN '職位：主檔寫成「代理店長」→ 沒有異動可推算，依名單最近的非代理職位為「'||x.exp_position||'」'||CASE WHEN rr.status='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END
    WHEN x.exp_pos_source='roster_history' THEN '職位：主檔「'||m.mpos||'」，名單最近為「'||x.exp_position||'」，沒有升職異動可推算，請補登異動或到員工管理確認'
    ELSE '主檔職位為「代理店長」，沒有異動可推算，請人工指定' END
   ||CASE WHEN m.mpos='代理店長' AND x.exp_pos_source IN('promotion','revert') THEN '（代理店長不是職稱，只記代理身分）' ELSE '' END,
   jsonb_build_object('master_id',m.id,'roster_id',CASE WHEN x.exp_pos_source IN('part_time','roster_history') THEN x.exp_roster_id END,'old',m.mpos,'new',x.exp_position,
    'source',x.exp_pos_source,'exp_pos_date',x.exp_pos_date,'cutoff_date',(SELECT v_d FROM pp),'roster_status',CASE WHEN x.exp_pos_source IN('part_time','roster_history') THEN rr.status END,
    'exp_acting',x.exp_acting),
   md5(concat_ws('|',m.id,m.mpos,x.exp_position,x.exp_pos_source)),
   (SELECT v_latest FROM pp) AND (SELECT v_d FROM pp) IS NOT NULL AND x.exp_position IS NOT NULL AND x.exp_position<>'' AND (
    x.exp_pos_source IN('promotion','revert')
    OR (x.exp_pos_source='part_time' AND rr.status='confirmed')
    OR (x.exp_pos_source='roster_history' AND m.mpos='代理店長' AND rr.status='confirmed')),
   m.id
  FROM (SELECT m0.*,btrim(coalesce(m0.current_position,m0.position,'')) mpos FROM mst m0) m
  JOIN ex x ON x.employee_code=m.ucode
  LEFT JOIN ro rr ON rr.id=x.exp_roster_id
  WHERE m.act AND m.store_id IS NOT NULL
   AND CASE
    WHEN x.exp_pos_source IN('promotion','revert') THEN coalesce(m.employment_type,'full_time')<>'part_time' AND m.mpos<>x.exp_position
    WHEN x.exp_pos_source='part_time' THEN rr.store_id=m.store_id AND m.mpos<>x.exp_position
    WHEN x.exp_pos_source='roster_history' THEN coalesce(m.employment_type,'full_time')<>'part_time' AND m.mpos<>x.exp_position
    ELSE (SELECT v_d FROM pp) IS NOT NULL AND m.mpos='代理店長' END
  UNION ALL
  -- I 正兼職不同
  SELECT 'I',p.ucode,p.mname,p.store_id,p.store_code,p.store_name,
   '主檔「'||CASE p.mtype WHEN 'full_time' THEN '正職' WHEN 'part_time' THEN '兼職' ELSE p.mtype END||'」，名單「'||CASE p.rtype WHEN 'full_time' THEN '正職' WHEN 'part_time' THEN '兼職' ELSE p.rtype END||'」'||CASE WHEN p.rstatus='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END,
   jsonb_build_object('master_id',p.mid,'roster_id',p.rid,'old',p.mtype,'new',p.rtype,'roster_status',p.rstatus),
   md5(concat_ws('|',p.mid,p.mtype,p.rtype)),((SELECT v_latest FROM pp) AND p.rstatus='confirmed' AND p.rtype IN('full_time','part_time')),p.mid
  FROM pr p WHERE p.mtype<>p.rtype
  UNION ALL
  -- N 藥師身分不同
  SELECT 'N',p.ucode,p.mname,p.store_id,p.store_code,p.store_name,
   '主檔「'||CASE WHEN p.mph THEN '藥師' ELSE '非藥師' END||'」，名單「'||CASE WHEN p.rph THEN '藥師' ELSE '非藥師' END||'」'||CASE WHEN p.rstatus='confirmed' THEN '（名單已確認）' ELSE '（名單未確認）' END,
   jsonb_build_object('master_id',p.mid,'roster_id',p.rid,'old',p.mph::text,'new',p.rph::text,'roster_status',p.rstatus),
   md5(concat_ws('|',p.mid,p.mph,p.rph)),((SELECT v_latest FROM pp) AND p.rstatus='confirmed'),p.mid
  FROM pr p WHERE p.mph<>p.rph
  UNION ALL
  -- S 名單與異動不一致（補丁 166 新增）：只比 M 月名單（預設月份），不動主檔、不給一鍵修正，只給「去處理」。原因碼 pos／acting／store／start／gone 可同列多個。
  SELECT 'S',z.ucode,z.employee_name,z.store_id,z.store_code,z.store_name,
   array_to_string(z.msgs,'；'),
   jsonb_build_object('roster_id',z.rid,'reasons',to_jsonb(z.codes),'roster_position',z.rpos,'roster_acting',z.rac,'roster_start_date',z.start_date,'exp_position',z.exp_position),
   md5(concat_ws('|',z.rid,array_to_string(z.codes,','),z.rpos,z.rac,z.store_id,z.start_date)),false,NULL::uuid
  FROM (
   SELECT y.*,
    array_remove(ARRAY[CASE WHEN y.c_pos THEN 'pos' END,CASE WHEN y.c_acting THEN 'acting' END,CASE WHEN y.c_store THEN 'store' END,CASE WHEN y.c_start THEN 'start' END,CASE WHEN y.c_gone THEN 'gone' END],NULL) codes,
    array_remove(ARRAY[
     CASE WHEN y.c_pos THEN '名單職位「'||y.rpos||'」'||CASE WHEN y.exp_position IS NOT NULL AND y.exp_pos_source IN('promotion','revert') THEN '，依異動應為「'||y.exp_position||'」' ELSE '，代理店長不是職稱' END END,
     CASE WHEN y.c_acting THEN CASE WHEN y.rac THEN '名單標了代理店長，異動顯示目前沒有代理' ELSE '名單未標代理店長，異動顯示 '||(SELECT v_d FROM pp)||' 時仍在代理' END END,
     CASE WHEN y.c_store THEN '名單門市「'||y.store_name||'」不在依異動應在的門市' END,
     CASE WHEN y.c_start THEN '名單到職日 '||y.start_date||'，到職異動為 '||y.exp_start_date END,
     CASE WHEN y.c_gone THEN '異動顯示 '||y.gone_date||' 已離職，仍在 '||(SELECT v_m FROM pp)||' 名單' END],NULL) msgs
   FROM (
    SELECT r.id rid,r.ucode,r.employee_name,r.store_id,r.store_code,r.store_name,btrim(coalesce(r.position,'')) rpos,r.rac,r.start_date,x.exp_position,x.exp_pos_source,x.exp_start_date,sx.status_date gone_date,
     (r.employment_type IS DISTINCT FROM 'part_time' AND btrim(coalesce(r.position,'')) NOT IN('兼職助理','兼職專員','兼職藥師')
      AND ((x.exp_pos_source IN('promotion','revert') AND btrim(coalesce(r.position,''))<>x.exp_position) OR btrim(coalesce(r.position,''))='代理店長')) c_pos,
     (r.rac IS DISTINCT FROM workspace_acting_active(r.ucode,r.store_id,(SELECT v_d FROM pp))) c_acting,
     (sx.store_ids IS NOT NULL AND NOT (r.store_id=ANY(sx.store_ids))) c_store,
     (r.start_date IS NOT NULL AND x.exp_start_date IS NOT NULL AND r.start_date<>x.exp_start_date) c_start,
     (sx.status='resigned' AND sx.status_date<(SELECT v_first FROM pp)) c_gone
    FROM rm r JOIN ex x ON x.employee_code=r.ucode LEFT JOIN sd sx ON sx.ucode=r.ucode
    WHERE (SELECT v_latest FROM pp) AND (SELECT v_d FROM pp) IS NOT NULL) y) z
  WHERE cardinality(z.codes)>0
  UNION ALL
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
  -- M 狀態與異動不一致（補丁 166：取代原本「最新異動是離職但主檔仍在職」）：異動推算是離職但仍有在職列；推算是留停但在職列仍是 active；推算是在職但全部主檔列都已離職或停用
  SELECT 'M',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   CASE WHEN x.exp_status='resigned' THEN '狀態：異動顯示 '||x.exp_status_date||' 已離職，主檔仍是在職'
    ELSE '狀態：異動顯示 '||x.exp_status_date||' 起留職停薪，主檔仍是在職' END,
   jsonb_build_object('master_id',m.id,'exp_status',x.exp_status,'exp_status_date',x.exp_status_date,'employment_status',m.employment_status,'is_active',m.act),
   md5(concat_ws('|',m.ucode,x.exp_status,x.exp_status_date,m.id,m.act,m.employment_status)),false,m.id
  FROM mst m JOIN ex x ON x.employee_code=m.ucode
  WHERE m.act AND ((x.exp_status='resigned') OR (x.exp_status='leave_without_pay' AND m.employment_status='active'))
  UNION ALL
  SELECT 'M',y.ucode,y.employee_name,y.store_id,y.store_code,y.store_name,
   '狀態：異動顯示目前在職（'||x.exp_status_date||'），但主檔沒有任何在職的一筆',
   jsonb_build_object('master_id',y.id,'exp_status',x.exp_status,'exp_status_date',x.exp_status_date,'employment_status',y.employment_status,'is_active',y.act),
   md5(concat_ws('|',y.ucode,x.exp_status,x.exp_status_date,(SELECT string_agg(z.id::text||z.act::text||coalesce(z.employment_status,''),',' ORDER BY z.id) FROM mstc z WHERE z.ucode=y.ucode))),false,y.id
  FROM (SELECT DISTINCT ON (c.ucode) c.* FROM mstc c ORDER BY c.ucode,c.created_at DESC,c.id) y
  JOIN ex x ON x.employee_code=y.ucode
  WHERE x.exp_status='active' AND NOT EXISTS (SELECT 1 FROM mstc z WHERE z.ucode=y.ucode AND z.act)
  UNION ALL
  -- Q 到職日缺漏或與異動不同（補丁 166：缺漏者由補丁 167b 補回；之後新增者靠「去處理」）
  SELECT 'Q',m.ucode,m.employee_name,m.store_id,m.store_code,m.store_name,
   CASE WHEN m.start_date IS NULL THEN '到職日：主檔空白'||CASE WHEN x.exp_start_date IS NOT NULL THEN '，到職異動為 '||x.exp_start_date ELSE '，沒有到職異動可參考' END
    ELSE '到職日：主檔 '||m.start_date||'，到職異動為 '||x.exp_start_date END,
   jsonb_build_object('master_id',m.id,'reason',CASE WHEN m.start_date IS NULL THEN 'missing' ELSE 'differs' END,'start_date',m.start_date,'exp_start_date',x.exp_start_date),
   md5(concat_ws('|',m.id,m.start_date,x.exp_start_date)),false,m.id
  FROM mst m LEFT JOIN ex x ON x.employee_code=m.ucode
  WHERE m.act AND (m.start_date IS NULL OR (x.exp_start_date IS NOT NULL AND x.exp_start_date<>m.start_date))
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
   array_position(ARRAY['A','B','C','D','E','F','G','H','I','N','S','J','K','M','Q','O','R'],d.item) ord
  FROM d LEFT JOIN employee_health_acks a ON a.item=d.item AND a.employee_code=d.ucode AND a.store_id IS NOT DISTINCT FROM d.store_id
  LEFT JOIN profiles pf ON pf.id=a.created_by),
 cnt AS (
  SELECT i.item,count(f.item) FILTER (WHERE NOT f.acked) open_n,count(f.item) FILTER (WHERE f.acked) acked_n,count(f.item) FILTER (WHERE f.ack_changed) changed_n
  FROM unnest(ARRAY['A','B','C','D','E','F','G','H','I','N','S','J','K','M','Q','O','R']) WITH ORDINALITY i(item,o) LEFT JOIN f ON f.item=i.item GROUP BY i.item,i.o ORDER BY i.o)
 SELECT jsonb_build_object(
  'month',(SELECT v_m FROM pp),'default_month',coalesce((SELECT v_def FROM pp),(SELECT v_cur FROM pp)),'is_latest_month',(SELECT v_latest FROM pp),'cutoff_date',(SELECT v_d FROM pp),'months','[]'::jsonb,
  'counts',(SELECT jsonb_object_agg(item,jsonb_build_object('open',open_n,'acked',acked_n,'changed',changed_n)) FROM cnt),
  'total_open',(SELECT coalesce(sum(open_n),0) FROM cnt),
  'items',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'item',f.item,'employee_code',f.ucode,'employee_name',f.employee_name,'store_id',f.store_id,'store_code',f.store_code,'store_name',f.store_name,
     'detail',f.detail,'data',f.data,'fingerprint',f.fp,'fixable',f.fixable,'master_id',f.master_id,'acked',f.acked,'ack_changed',f.ack_changed,
     'ack',CASE WHEN f.a_fp IS NULL THEN NULL ELSE jsonb_build_object('reason',f.a_reason,'created_by',f.a_by,'created_by_name',f.a_name,'created_at',f.a_at) END)
     ORDER BY f.ord,f.store_code NULLS FIRST,f.ucode) FROM f),'[]'::jsonb)
 )
)
SELECT 'meta' kind,'M／D／is_latest' key,(j->>'default_month')||' / '||coalesce(j->>'cutoff_date','NULL')||' / '||(j->>'is_latest_month') n FROM hj
UNION ALL SELECT 'counts',i.key,'open='||(i.value->>'open')||' acked='||(i.value->>'acked')||' changed='||(i.value->>'changed') FROM hj,jsonb_each(j->'counts') i
UNION ALL SELECT 'H_source',coalesce(e->'data'->>'source','?')||' fixable='||(e->>'fixable')||CASE WHEN e->>'acked'='true' THEN ' (已標記)' ELSE '' END,count(*)::text FROM hj,jsonb_array_elements(j->'items') e WHERE e->>'item'='H' GROUP BY 2
UNION ALL SELECT 'H_master_is_acting_title',(e->'data'->>'old')||' → '||coalesce(e->'data'->>'new','?')||' ('||(e->'data'->>'source')||')',count(*)::text FROM hj,jsonb_array_elements(j->'items') e WHERE e->>'item'='H' AND e->'data'->>'old'='代理店長' GROUP BY 2
UNION ALL SELECT 'S_reason',r,count(*)::text FROM hj,jsonb_array_elements(j->'items') e,jsonb_array_elements_text(e->'data'->'reasons') r WHERE e->>'item'='S' GROUP BY 2
UNION ALL SELECT 'M_kind',(e->'data'->>'exp_status')||' active='||(e->'data'->>'is_active'),count(*)::text FROM hj,jsonb_array_elements(j->'items') e WHERE e->>'item'='M' GROUP BY 2
UNION ALL SELECT 'Q_reason',e->'data'->>'reason',count(*)::text FROM hj,jsonb_array_elements(j->'items') e WHERE e->>'item'='Q' GROUP BY 2
UNION ALL SELECT 'F_exp_store_count',jsonb_array_length(e->'data'->'exp_store_ids')::text,count(*)::text FROM hj,jsonb_array_elements(j->'items') e WHERE e->>'item'='F' GROUP BY 2
UNION ALL SELECT 'acks',item,count(*)::text FROM public.employee_health_acks GROUP BY item
ORDER BY 1,2;
