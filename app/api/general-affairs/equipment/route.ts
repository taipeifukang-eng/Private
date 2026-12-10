import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { canManageEquipment } from '@/lib/general-affairs/equipment/access';
import { LEGACY_BASIC_SELECT, legacyAssetAccess, legacyAttachCost } from '@/lib/general-affairs/equipment/asset-access';

export const dynamic = 'force-dynamic';

const EQUIPMENT_CREATE_CLOSED_MESSAGE = '新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號';

const EQUIPMENT_SORT_COLUMNS = new Set(['name', 'asset_code', 'status', 'updated_at', 'created_at', 'warranty_end_date']);

const EQUIPMENT_LIST_SELECT: string = `
  id,
  store_id,
  name,
  asset_code,
  barcode,
  brand,
  model,
  serial_number,
  status,
  criticality,
  onboarding_status,
  onboarding_review_note,
  onboarding_reviewed_at,
  onboarding_reviewed_by,
  area,
  location_detail,
  purpose,
  installed_at,
  purchased_at,
  activated_at,
  specs,
  tags,
  notes,
  has_warranty,
  warranty_end_date,
  image_path,
  created_at,
  updated_at,
  store:stores(id, store_code, store_name, short_name),
  part:ga_parts(id, name, part_code, item_category:ga_item_categories(id, name, code, mgmt_code))
`;

// 第一期 A 組：店長（沒有設備查看權限）只給白名單欄位；購入金額只有 general_affairs.asset_cost.view 才給（資料庫也鎖了金額欄，見補丁 119）。
const EQUIPMENT_BASIC_SELECT: string = `
  ${LEGACY_BASIC_SELECT},
  store:stores(id, store_code, store_name, short_name),
  part:ga_parts(id, name, part_code, item_category:ga_item_categories(id, name, code, mgmt_code))
`;

const EQUIPMENT_QR_SELECT: string = `
  ${EQUIPMENT_LIST_SELECT},
  qr_token,
  qr_token_issued_at,
  qr_token_revoked_at
`;

function isMissingEquipmentQrSchema(error: unknown) {
  const message = errorMessage(error).toLowerCase();
  return message.includes('ga_equipment')
    && ['qr_token', 'qr_token_issued_at', 'qr_token_revoked_at'].some(column => message.includes(column))
    && (message.includes('does not exist') || message.includes('schema cache'));
}

function withQrScanPath<T extends { qr_token?: string | null }>(equipment: T) {
  return {
    ...equipment,
    qr_scan_path: equipment.qr_token ? `/general-affairs/assets/scan/${equipment.qr_token}` : null,
  };
}

function errorMessage(error: unknown, fallback = '設備操作失敗') {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error && 'message' in error) {
    return String((error as { message?: unknown }).message || fallback);
  }
  return String(error || fallback);
}

function jsonError(error: unknown, status = 500) {
  const anyError = error as { code?: string };
  const resolvedStatus = anyError?.code === '23505' ? 409 : status;
  return NextResponse.json({ success: false, error: errorMessage(error) }, { status: resolvedStatus });
}

function getPagination(searchParams: URLSearchParams) {
  const page = Math.max(1, Number(searchParams.get('page') || 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(searchParams.get('pageSize') || 20) || 20));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  return { page, pageSize, from, to };
}

async function buildEquipmentWarnings(supabase: any, equipment: any) {
  const warnings = [];

  if (equipment?.has_warranty === true && !equipment?.warranty_end_date) {
    warnings.push({
      code: 'WARRANTY_INCOMPLETE',
      message: '此設備標記為有保固，但尚未填寫保固到期日。',
    });
  }

  if (equipment?.brand && equipment?.model && equipment?.serial_number) {
    const { count, error } = await supabase
      .from('ga_equipment')
      .select('id', { count: 'exact', head: true })
      .eq('brand', equipment.brand)
      .eq('model', equipment.model)
      .eq('serial_number', equipment.serial_number)
      .is('deleted_at', null)
      .neq('id', equipment.id);

    if (!error && (count || 0) > 0) {
      warnings.push({
        code: 'POSSIBLE_DUPLICATE_SERIAL',
        message: '同品牌、型號、序號已有其他未刪除設備，請確認是否重複建檔。',
        duplicate_count: count || 0,
      });
    }
  }

  return warnings;
}

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return jsonError('未登入', 401);
    const access = await legacyAssetAccess(supabase, user.id);
    if (!access) return jsonError('沒有設備查看權限', 403);

    const { searchParams } = new URL(request.url);
    const { page, pageSize, from, to } = getPagination(searchParams);
    const sortBy = EQUIPMENT_SORT_COLUMNS.has(searchParams.get('sortBy') || '')
      ? searchParams.get('sortBy')!
      : 'updated_at';
    const ascending = searchParams.get('sortDir') === 'asc';

    const search = searchParams.get('search')?.trim();
    const storeId = searchParams.get('storeId')?.trim();
    const status = searchParams.get('status')?.trim();
    const onboardingStatus = searchParams.get('onboardingStatus')?.trim();

    const runEquipmentQuery = async (includeQrFields: boolean) => {
      const select = access.level === 'basic' ? EQUIPMENT_BASIC_SELECT : includeQrFields ? EQUIPMENT_QR_SELECT : EQUIPMENT_LIST_SELECT;
      let query = supabase
        .from('ga_equipment')
        .select(select, { count: 'exact' })
        .is('deleted_at', null);

      if (search) {
        // 基本層級只能用名稱與編號搜尋，避免用序號、品牌型號探測看不到的欄位。
        query = access.level === 'basic'
          ? query.or(`name.ilike.%${search}%,asset_code.ilike.%${search}%`)
          : query.or(`name.ilike.%${search}%,asset_code.ilike.%${search}%,barcode.ilike.%${search}%,brand.ilike.%${search}%,model.ilike.%${search}%,serial_number.ilike.%${search}%`);
      }
      if (storeId) query = query.eq('store_id', storeId);
      if (status) query = query.eq('status', status);
      if (onboardingStatus) query = query.eq('onboarding_status', onboardingStatus);

      return query.order(sortBy, { ascending }).range(from, to);
    };

    let result = await runEquipmentQuery(true);
    if (result.error && isMissingEquipmentQrSchema(result.error)) {
      result = await runEquipmentQuery(false);
    }

    const { data, error, count } = result;

    if (error) throw error;
    const equipmentRows = (data || []) as unknown as Array<Record<string, unknown> & { qr_token?: string | null }>;
    await legacyAttachCost(supabase, access, equipmentRows as any);

    return NextResponse.json({
      success: true,
      data: equipmentRows.map(withQrScanPath),
      permissions: { level: access.level, seeCost: access.cost },
      meta: {
        page,
        pageSize,
        total: count || 0,
        totalPages: Math.max(1, Math.ceil((count || 0) / pageSize)),
      },
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return jsonError('未登入', 401);
    if (!await canManageEquipment()) return jsonError('沒有設備管理權限', 403);
    // 整併第一批 A1：設備不再能單筆建立，一律走期初建檔（才會有品號、設備卡號與財產編號）。
    return jsonError(EQUIPMENT_CREATE_CLOSED_MESSAGE, 400);
  } catch (error) {
    return jsonError(error);
  }
}
