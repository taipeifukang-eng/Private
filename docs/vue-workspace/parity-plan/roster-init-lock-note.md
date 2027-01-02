補丁 188 收尾時必做（2027-01-01 正式區執行 12 月初始化發現）：
- 0063C 回 out of shared memory（53200）。workspace_roster_recompute 每人 DROP/CREATE 4 張暫存表，init_month 每店 1 張；鎖到交易結束才釋放，467 人次把共用鎖表用完（max_locks_per_transaction=64、max_connections=60）。
- 改為 CREATE TEMP TABLE IF NOT EXISTS 後 TRUNCATE 重用；注意子交易復原後表會消失，所以每次都要 IF NOT EXISTS。DEV 用 61 店規模量 pg_locks 前後數量。
- 逐店錯誤（SQLERRM）也要轉成白話，不可直接顯示英文。
- 188 回填初始化標記：class='error' 的門市不可標成已初始化。
