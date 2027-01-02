import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { NOT_INITIALIZED_MESSAGE, needsInitCheck, uninitializedStoreIds } from '@/lib/monthly-staff/init-gate';
import * as XLSX from 'xlsx';
import { buildStoreStatsImportPayload } from '@/lib/monthly-stats/rx-link';
import { SAME_AS_PREVIOUS_CODE, checkImportMonth, compareWithPrevious, monthLabel, previousMonth, type PreviousFigure, type StatsFigure } from '@/lib/monthly-stats/import-guard';
import { createHash } from 'node:crypto';

// 配置 API Route
export const runtime = 'nodejs'; // 使用 Node.js runtime
export const maxDuration = 120; // 最大執行時間 120 秒

interface StoreLite {
  id: string;
  store_code: string;
  store_name: string | null;
  is_active: boolean | null;
}

// 匯入與讀匯入紀錄共用同一套權限。
async function authorize() {
  const supabase = await createClient();
  
  // 檢查用戶權限
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { denied: NextResponse.json({ error: '未授權' }, { status: 401 }) };
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role, department, job_title')
    .eq('id', user.id)
    .single();

  if (profileError || !profile) {
    console.error('取得用戶資料失敗:', profileError);
    return { denied: NextResponse.json({ 
      error: '無法取得用戶資料',
      details: profileError?.message 
    }, { status: 403 }) };
  }

  // 權限檢查：admin, supervisor, area_manager 或營業部人員（member 或 manager 角色）
  const isAuthorized = 
    ['admin', 'supervisor', 'area_manager'].includes(profile?.role || '') ||
    (profile?.department?.startsWith('營業') && (profile?.role === 'member' || profile?.role === 'manager'));

  if (!isAuthorized) {
    console.log('權限不足:', { role: profile.role, department: profile.department, job_title: profile.job_title });
    return { denied: NextResponse.json({ 
      error: '權限不足',
      details: '只有督導以上或營業部人員可以匯入統計資料',
      userInfo: {
        role: profile.role,
        department: profile.department,
        job_title: profile.job_title
      }
    }, { status: 403 }) };
  }

  return { supabase, user };
}

const RECENT_LOG_COUNT = 5;

/** 該月最近 5 次匯入紀錄（?yearMonth=YYYY-MM）。紀錄表只開給 service_role，由伺服器讀。 */
export async function GET(request: NextRequest) {
  try {
    const auth = await authorize();
    if (auth.denied) return auth.denied;
    const yearMonth = new URL(request.url).searchParams.get('yearMonth') || '';
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) {
      return NextResponse.json({ error: '月份格式不正確' }, { status: 400 });
    }
    const { data, error } = await createAdminClient()
      .from('store_stats_import_logs')
      .select('id, year_month, file_name, actor_name, started_at, finished_at, status, success_count, failed_count, same_as_previous_confirmed')
      .eq('year_month', yearMonth)
      .order('started_at', { ascending: false })
      .limit(RECENT_LOG_COUNT);
    if (error) {
      console.error('讀取匯入紀錄失敗:', error);
      return NextResponse.json({ error: '匯入紀錄讀取失敗' }, { status: 500 });
    }
    return NextResponse.json({ logs: data || [] });
  } catch (error: any) {
    console.error('讀取匯入紀錄錯誤:', error);
    return NextResponse.json({ error: '匯入紀錄讀取失敗' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authorize();
    if (auth.denied) return auth.denied;
    const { supabase, user } = auth;

    // 解析表單數據
    const formData = await request.formData();
    const file = formData.get('file') as File;
    const yearMonth = formData.get('yearMonth') as string;

    if (!file || !yearMonth) {
      return NextResponse.json({ error: '缺少必要參數' }, { status: 400 });
    }

    // 防呆 1、2：檔名月份、月份已結束。讀檔與任何寫入之前擋下，沒有略過的參數；時間一律用伺服器時間。
    const monthCheck = checkImportMonth(file.name, yearMonth, new Date());
    if (monthCheck.message) {
      return NextResponse.json({ error: monthCheck.message }, { status: 400 });
    }

    // 讀取 Excel 檔案
    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const data = XLSX.utils.sheet_to_json(worksheet) as any[];

    // 空白工作表不寫紀錄，免得顯示成「已匯入、成功 0 家」。
    if (data.length === 0) {
      return NextResponse.json({ error: '檔案第一個工作表沒有任何資料列，整批未匯入。' }, { status: 400 });
    }

    console.log('📊 匯入門市統計資料:', {
      yearMonth,
      totalRows: data.length,
      sampleRow: data[0]
    });

    // 先批次載入門市與既有資料，降低逐列查詢造成的 timeout 風險
    const uniqueStoreCodes = Array.from(
      new Set(
        data
          .map((row) => row['門市代號']?.toString().trim())
          .filter((code): code is string => Boolean(code))
      )
    );

    const { data: allStores, error: allStoresError } = await supabase
      .from('stores')
      .select('id, store_code, store_name, is_active');

    if (allStoresError) {
      return NextResponse.json(
        { error: `查詢門市資料失敗: ${allStoresError.message}` },
        { status: 500 }
      );
    }

    const stores = (allStores || []) as StoreLite[];
    const exactStoreMap = new Map<string, StoreLite>();
    for (const store of stores) {
      exactStoreMap.set(store.store_code, store);
    }

    const resolvedStoreMap = new Map<string, StoreLite | null>();
    for (const storeCode of uniqueStoreCodes) {
      const exactStore = exactStoreMap.get(storeCode);
      if (exactStore) {
        resolvedStoreMap.set(storeCode, exactStore);
        continue;
      }

      const fuzzyStore = stores.find((store) => store.store_code.startsWith(storeCode)) || null;
      if (fuzzyStore) {
        console.log(`✓ 門市代號映射: ${storeCode} → ${fuzzyStore.store_code}`);
      }
      resolvedStoreMap.set(storeCode, fuzzyStore);
    }

    const resolvedStoreIds = Array.from(
      new Set(
        Array.from(resolvedStoreMap.values())
          .filter((store): store is StoreLite => Boolean(store))
          .map((store) => store.id)
      )
    );

    // 補丁 188：檔案內只要有一間門市本月名單未初始化，整批不匯入（部分匯入容易被誤認為全部完成），並列出門市。
    // 總部 0000 與停用門市永遠不會被初始化：不擋整批，只在下面逐列略過。
    const neverInitialized = new Set(stores.filter((store) => store.store_code === '0000' || store.is_active === false).map((store) => store.id));
    if (needsInitCheck(yearMonth) && resolvedStoreIds.length > 0) {
      const blockedIds = new Set(await uninitializedStoreIds(createAdminClient(), yearMonth, resolvedStoreIds.filter((id) => !neverInitialized.has(id))));
      if (blockedIds.size) {
        const names = stores.filter((store) => blockedIds.has(store.id)).map((store) => `${store.store_code} ${store.store_name || ''}`.trim()).sort();
        return NextResponse.json(
          { error: `${NOT_INITIALIZED_MESSAGE}。本次整批未匯入；尚未初始化的門市（${names.length} 間）：${names.join('、')}` },
          { status: 409 }
        );
      }
    }

    const existingRecordMap = new Map<string, string>();
    if (resolvedStoreIds.length > 0) {
      const { data: existingRecords, error: existingBatchError } = await supabase
        .from('monthly_store_summary')
        .select('id, store_id')
        .eq('year_month', yearMonth)
        .in('store_id', resolvedStoreIds);

      if (existingBatchError) {
        return NextResponse.json(
          { error: `查詢現有統計資料失敗: ${existingBatchError.message}` },
          { status: 500 }
        );
      }

      for (const record of existingRecords || []) {
        existingRecordMap.set(record.store_id, record.id);
      }
    }

    const staffCountMap = new Map<string, number>();
    if (resolvedStoreIds.length > 0) {
      const { data: staffRows, error: staffRowsError } = await supabase
        .from('monthly_staff_status')
        .select('store_id')
        .eq('year_month', yearMonth)
        .in('store_id', resolvedStoreIds);

      if (staffRowsError) {
        return NextResponse.json(
          { error: `查詢員工狀態資料失敗: ${staffRowsError.message}` },
          { status: 500 }
        );
      }

      for (const row of staffRows || []) {
        staffCountMap.set(row.store_id, (staffCountMap.get(row.store_id) || 0) + 1);
      }
    }

    // 防呆 3：與上個月比對。毛利與總來客數大量相同時回 409，尚未寫入任何資料；使用者確認後帶 confirmSame=1 重送。
    const figures = new Map<string, StatsFigure>();
    for (const row of data) {
      const store = resolvedStoreMap.get(row['門市代號']?.toString().trim() || '');
      if (!store) continue;
      const stats = buildStoreStatsImportPayload(row, store);
      figures.set(store.id, { storeCode: store.store_code, storeName: store.store_name || '', gross: stats.total_gross_profit, customers: stats.total_customer_count });
    }

    const compareMonth = previousMonth(yearMonth);
    const previousMap = new Map<string, PreviousFigure>();
    if (figures.size > 0) {
      const { data: previousRows, error: previousError } = await createAdminClient()
        .from('monthly_store_summary')
        .select('store_id, total_gross_profit, total_customer_count')
        .eq('year_month', compareMonth)
        .in('store_id', Array.from(figures.keys()));

      if (previousError) {
        return NextResponse.json(
          { error: `查詢上個月統計資料失敗，整批未匯入: ${previousError.message}` },
          { status: 500 }
        );
      }

      for (const row of previousRows || []) {
        const figure = figures.get(row.store_id);
        if (figure) previousMap.set(figure.storeCode, { gross: Number(row.total_gross_profit) || 0, customers: Number(row.total_customer_count) || 0 });
      }
    }

    const comparison = compareWithPrevious(Array.from(figures.values()), previousMap);
    if (comparison.needsConfirm && formData.get('confirmSame') !== '1') {
      return NextResponse.json(
        {
          code: SAME_AS_PREVIOUS_CODE,
          error: `有 ${comparison.same.length} 間門市（可比對 ${comparison.comparable} 間）的毛利與總來客數和 ${monthLabel(compareMonth)}完全相同，可能拿錯檔案。尚未寫入任何資料，請確認後再匯入。`,
          previousMonth: compareMonth,
          comparable: comparison.comparable,
          stores: comparison.same
        },
        { status: 409 }
      );
    }

    // 寫入資料前先建一筆「進行中」紀錄，建不起來就不匯入。
    const logDb = createAdminClient();
    const { data: actorProfile } = await logDb.from('profiles').select('full_name, employee_code').eq('id', user.id).maybeSingle();
    const { data: logRow, error: logError } = await logDb
      .from('store_stats_import_logs')
      .insert({
        year_month: yearMonth,
        file_name: file.name,
        file_month: monthCheck.fileMonth,
        file_sha256: createHash('sha256').update(buffer).digest('hex'),
        actor: user.id,
        actor_name: actorProfile?.full_name || actorProfile?.employee_code || user.email || user.id,
        status: 'in_progress',
        store_codes: Array.from(figures.values(), (figure) => figure.storeCode).sort(),
        same_as_previous_confirmed: comparison.needsConfirm
      })
      .select('id')
      .single();

    if (logError || !logRow) {
      console.error('建立匯入紀錄失敗:', logError);
      return NextResponse.json({ error: '無法建立匯入紀錄，整批未匯入，請稍後再試或聯繫管理員' }, { status: 500 });
    }

    // 處理每一列數據
    const results = {
      success: 0,
      failed: 0,
      errors: [] as string[]
    };

    for (const row of data) {
      try {
        const storeCode = row['門市代號']?.toString().trim();
        
        if (!storeCode) {
          results.errors.push(`跳過空門市代號的列`);
          results.failed++;
          continue;
        }

        const store = resolvedStoreMap.get(storeCode) || null;

        if (!store) {
          results.errors.push(`找不到門市: ${storeCode}`);
          results.failed++;
          continue;
        }

        // 準備更新數據（只更新統計欄位，不影響其他欄位）
        // 一般箋、慢箋張數改由業績管理處方箋提供，這裡不讀也不寫（既有值保留）
        const statsData = buildStoreStatsImportPayload(row, store);

        const existingId = existingRecordMap.get(store.id);

        if (!existingId && needsInitCheck(yearMonth) && neverInitialized.has(store.id)) {
          results.errors.push(`${store.store_code} ${store.store_name || ''}：總部與停用門市不建立每月名單，本列未匯入`);
          results.failed++;
          continue;
        }

        if (existingId) {
          // 更新現有記錄
          // 資料庫權限規則擋下時不會回錯誤、只是更新 0 列，要看回傳列數才知道有沒有寫進去。
          const { data: updatedRows, error: updateError } = await supabase
            .from('monthly_store_summary')
            .update(statsData)
            .eq('id', existingId)
            .select('id');

          if (updateError) {
            console.error('更新錯誤:', updateError);
            // 特別檢查欄位不存在的錯誤
            if (updateError.message.includes('column') && updateError.message.includes('does not exist')) {
              results.errors.push(`資料庫欄位不存在，請先執行 migration_add_store_monthly_stats.sql`);
            } else {
              results.errors.push(`更新失敗 ${store.store_code}: ${updateError.message}`);
            }
            results.failed++;
          } else if (!updatedRows?.length) {
            results.errors.push(`更新失敗 ${store.store_code}：沒有寫入任何資料，可能是帳號權限不足，請通知系統管理員`);
            results.failed++;
          } else {
            console.log(`✓ 更新成功: ${store.store_code}`);
            results.success++;
          }
        } else {
          // 創建新記錄
          const { data: insertedRecord, error: insertError } = await supabase
            .from('monthly_store_summary')
            .insert({
              year_month: yearMonth,
              store_id: store.id,
              total_employees: staffCountMap.get(store.id) || 0,
              confirmed_count: 0,
              store_status: 'pending',
              ...statsData
            })
            .select('id')
            .single();

          if (insertError) {
            console.error('新增錯誤:', insertError);
            // 特別檢查欄位不存在的錯誤
            if (insertError.message.includes('column') && insertError.message.includes('does not exist')) {
              results.errors.push(`資料庫欄位不存在，請先執行 migration_add_store_monthly_stats.sql`);
            } else {
              results.errors.push(`新增失敗 ${store.store_code}: ${insertError.message}`);
            }
            results.failed++;
          } else {
            if (insertedRecord?.id) {
              existingRecordMap.set(store.id, insertedRecord.id);
            }
            console.log(`✓ 新增成功: ${store.store_code}`);
            results.success++;
          }
        }
      } catch (error: any) {
        console.error('處理列錯誤:', error);
        results.errors.push(`處理失敗: ${error.message}`);
        results.failed++;
      }
    }

    // 資料已寫入：結果補記失敗只記在伺服器日誌（紀錄停在「進行中」），不讓匯入顯示為失敗。
    const { error: finishError } = await logDb
      .from('store_stats_import_logs')
      .update({
        finished_at: new Date().toISOString(),
        status: results.success === 0 && results.failed > 0 ? 'failed' : 'completed',
        success_count: results.success,
        failed_count: results.failed
      })
      .eq('id', logRow.id);
    if (finishError) console.error('補記匯入結果失敗:', finishError);

    return NextResponse.json({
      success: true,
      message: `成功匯入 ${results.success} 筆，失敗 ${results.failed} 筆`,
      details: results
    });

  } catch (error: any) {
    console.error('匯入門市統計資料錯誤:', error);
    return NextResponse.json(
      { error: error.message || '匯入失敗' },
      { status: 500 }
    );
  }
}
