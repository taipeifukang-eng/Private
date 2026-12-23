import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { hasAnyPermission } from '@/lib/permissions/check';
import { buildMonthView, importMismatch, type MonthGroup } from '@/lib/purchase-month';

async function requireAccess(userId: string) {
  return hasAnyPermission(userId, ['employee_purchase.view', 'employee_purchase.import']);
}

export async function GET(request: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ success: false, error: '未登入' }, { status: 401 });

    const allowed = await requireAccess(user.id);
    if (!allowed) {
      return NextResponse.json({ success: false, error: '無員工購物管理權限' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const yearMonth = searchParams.get('year_month') || '';
    const position = (searchParams.get('position') || '').trim();

    if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
      return NextResponse.json({ success: false, error: '月份格式錯誤' }, { status: 400 });
    }

    const admin = createAdminClient();
    // 分組在資料庫算好（補丁 174），查詢當下依卡號分出本人、親屬、關係戶，不改已存資料。
    const { data: groupData, error: groupError } = await supabase
      .rpc('employee_purchase_month_groups', { p_year_month: yearMonth });
    if (groupError) throw groupError;
    const groups = (groupData || []) as MonthGroup[];

    const { data: latestBatch } = await admin
      .from('employee_purchase_import_batches')
      .select('id, year_month, file_name, imported_at, row_count, matched_count, unmatched_count, total_amount')
      .eq('year_month', yearMonth)
      .order('imported_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    return NextResponse.json({
      success: true,
      ...buildMonthView(groups, position),
      latest_batch: latestBatch || null,
      import_mismatch: importMismatch(groups, latestBatch),
    });
  } catch (error: any) {
    console.error('Error loading employee purchases:', error);
    return NextResponse.json({ success: false, error: error.message || '載入員工購物資料失敗' }, { status: 500 });
  }
}
