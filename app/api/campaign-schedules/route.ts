import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import {
  getCampaignAccessDeniedMessage,
  getCampaignAudienceAccess,
  getCampaignStoreScope,
  hasCampaignPublishedAccess,
} from '@/lib/campaign-access';
import { normalizeActivityDates, planLegacyScheduleSync, validateActivityDates } from '@/lib/workspace/campaign-rules';

// 開幕活動可多天（activity_dates）；其他類型只能一天。舊版只傳 activity_date 時資料庫觸發器會自動補 activity_dates。
async function checkDates(supabase: any, campaignId: string, rows: any[]): Promise<string | null> {
  if (!rows.some((r) => r && r.activity_dates !== undefined)) return null;
  const { data: c } = await supabase.from('campaigns').select('campaign_type').eq('id', campaignId).maybeSingle();
  for (const r of rows) {
    if (r?.activity_dates === undefined) continue;
    const bad = validateActivityDates(Array.isArray(r.activity_dates) ? r.activity_dates : [], c?.campaign_type);
    if (bad) return bad;
  }
  return null;
}

// GET: 取得指定活動的排程
export async function GET(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return NextResponse.json({ success: false, error: '未登入' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const campaign_id = searchParams.get('campaign_id');

    if (!campaign_id) {
      return NextResponse.json({ success: false, error: '缺少活動 ID' }, { status: 400 });
    }

    const { data: campaign, error: campaignError } = await supabase
      .from('campaigns')
      .select('*')
      .eq('id', campaign_id)
      .single();

    if (campaignError || !campaign) {
      return NextResponse.json({ success: false, error: '找不到活動' }, { status: 404 });
    }

    const access = await getCampaignAudienceAccess(supabase, user.id, campaign);
    if (!hasCampaignPublishedAccess(access)) {
      return NextResponse.json(
        { success: false, error: getCampaignAccessDeniedMessage(access) },
        { status: 403 }
      );
    }

    let query = supabase
      .from('campaign_schedules')
      .select(`
        *,
        store:stores(id, store_code, store_name, short_name)
      `)
      .eq('campaign_id', campaign_id)
      .order('activity_date');

    const scope = getCampaignStoreScope(access);
    if (!scope.all) {
      if (scope.storeIds.length === 0) {
        return NextResponse.json({ success: true, schedules: [] });
      }
      query = query.in('store_id', scope.storeIds);
    }

    const { data: schedules, error } = await query;

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, schedules });
  } catch (error) {
    console.error('Error fetching schedules:', error);
    return NextResponse.json({ success: false, error: '伺服器錯誤' }, { status: 500 });
  }
}

// POST: 建立或更新排程
export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return NextResponse.json({ success: false, error: '未登入' }, { status: 401 });
    }

    // 檢查權限
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (!profile || !['admin', 'manager'].includes(profile.role)) {
      return NextResponse.json({ success: false, error: '權限不足' }, { status: 403 });
    }

    const body = await request.json();
    const { campaign_id, store_id } = body;
    let { activity_date } = body;
    const dates = Array.isArray(body.activity_dates) ? normalizeActivityDates(body.activity_dates) : null;
    if (dates?.length) activity_date = dates[0];

    if (!campaign_id || !store_id || !activity_date) {
      return NextResponse.json({ success: false, error: '缺少必要欄位' }, { status: 400 });
    }
    const badDates = await checkDates(supabase, campaign_id, [{ activity_dates: body.activity_dates }]);
    if (badDates) return NextResponse.json({ success: false, error: badDates }, { status: 400 });

    // 使用 upsert 機制：如果該門市已有排程，則更新日期；否則建立新記錄
    const { data: schedule, error } = await supabase
      .from('campaign_schedules')
      .upsert({
        campaign_id,
        store_id,
        activity_date,
        ...(dates?.length ? { activity_dates: dates } : {}),
        updated_at: new Date().toISOString()
      }, {
        onConflict: 'campaign_id,store_id'
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, schedule });
  } catch (error) {
    console.error('Error creating schedule:', error);
    return NextResponse.json({ success: false, error: '伺服器錯誤' }, { status: 500 });
  }
}

// PUT: 批次更新排程
export async function PUT(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return NextResponse.json({ success: false, error: '未登入' }, { status: 401 });
    }

    // 檢查權限
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (!profile || !['admin', 'manager'].includes(profile.role)) {
      return NextResponse.json({ success: false, error: '權限不足' }, { status: 403 });
    }

    const body = await request.json();
    const { campaign_id, schedules } = body;

    if (!campaign_id || !schedules || !Array.isArray(schedules)) {
      return NextResponse.json({ success: false, error: '資料格式錯誤' }, { status: 400 });
    }

    const badDates = await checkDates(supabase, campaign_id, schedules);
    if (badDates) return NextResponse.json({ success: false, error: badDates }, { status: 400 });

    // 逐間門市就地更新（不再先刪全部再插入）：開幕多天門市在舊版只改 activity_date 時由資料庫整組平移，
    // 支援人員的分天支援日也一起平移；日期沒變就不動。
    const { data: existing, error: existingError } = await supabase
      .from('campaign_schedules')
      .select('store_id, activity_date, activity_dates')
      .eq('campaign_id', campaign_id);
    if (existingError) {
      return NextResponse.json({ success: false, error: existingError.message }, { status: 500 });
    }
    const plan = planLegacyScheduleSync(existing || [], schedules);

    if (plan.deleteStoreIds.length) {
      const { error: delError } = await supabase
        .from('campaign_schedules')
        .delete()
        .eq('campaign_id', campaign_id)
        .in('store_id', plan.deleteStoreIds);
      if (delError) return NextResponse.json({ success: false, error: delError.message }, { status: 500 });
    }
    for (const u of plan.updates) {
      const { store_id, ...patch } = u;
      const { error: upError } = await supabase
        .from('campaign_schedules')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('campaign_id', campaign_id)
        .eq('store_id', store_id);
      if (upError) return NextResponse.json({ success: false, error: upError.message }, { status: 500 });
    }
    if (plan.inserts.length) {
      const { error: insError } = await supabase
        .from('campaign_schedules')
        .insert(plan.inserts.map((r) => ({ campaign_id, ...r })));
      if (insError) return NextResponse.json({ success: false, error: insError.message }, { status: 500 });
    }

    const { data: newSchedules, error } = await supabase
      .from('campaign_schedules')
      .select()
      .eq('campaign_id', campaign_id);

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, schedules: newSchedules });
  } catch (error) {
    console.error('Error batch updating schedules:', error);
    return NextResponse.json({ success: false, error: '伺服器錯誤' }, { status: 500 });
  }
}

// DELETE: 刪除單一排程
export async function DELETE(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return NextResponse.json({ success: false, error: '未登入' }, { status: 401 });
    }

    // 檢查權限
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (!profile || !['admin', 'manager'].includes(profile.role)) {
      return NextResponse.json({ success: false, error: '權限不足' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ success: false, error: '缺少排程 ID' }, { status: 400 });
    }

    const { error } = await supabase
      .from('campaign_schedules')
      .delete()
      .eq('id', id);

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting schedule:', error);
    return NextResponse.json({ success: false, error: '伺服器錯誤' }, { status: 500 });
  }
}
