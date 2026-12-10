// 舊版（Next 頁面與 /api/general-affairs）設備 API 的欄位範圍與金額遮罩（總務第一期 A 組，規格 2.1「補舊版設備 API 權限缺口」）。
// 與新版 lib/workspace/general-affairs/assets.ts 同一套規則：
//   - 有設備查看／管理（或設施查看／管理，列級權限限制只看得到 07 設施卡）→ 完整欄位，但「購入金額」只有 general_affairs.asset_cost.view 才給；
//   - 沒有以上權限，但有「進入總務服務中心」入口開關並且是門市名單店長 → 只給基本欄位（白名單），絕不含金額；
//   - 其他人 403。
// 權限一律用資料庫語意（current_user_has_permission，沒有管理員後備），與資料庫列級權限相同。
import { createAdminClient } from '@/lib/supabase/server';
import { BASIC_COLUMNS } from '@/lib/workspace/general-affairs/asset-fields';
import { ASSET_COST_COLUMNS, mergeCostRows, stripAssetCost } from '@/lib/workspace/general-affairs/asset-cost-rules';

export type LegacyAssetLevel = 'full' | 'basic';
export type LegacyAssetAccess = { level: LegacyAssetLevel; cost: boolean; manage: boolean };

async function has(supabase: any, code: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('current_user_has_permission', { p_permission_code: code });
  if (error) {
    console.error('總務設備權限檢查錯誤:', error);
    return false;
  }
  return data === true;
}

/** 舊版設備讀取的存取層級；沒有任何讀取資格回 null（呼叫端回 403）。 */
export async function legacyAssetAccess(supabase: any, userId: string): Promise<LegacyAssetAccess | null> {
  const [view, manage, facilityView, facilityManage, cost] = await Promise.all([
    has(supabase, 'general_affairs.equipment.view'),
    has(supabase, 'general_affairs.equipment.manage'),
    has(supabase, 'general_affairs.facility.view'),
    has(supabase, 'general_affairs.facility.manage'),
    has(supabase, 'general_affairs.asset_cost.view'),
  ]);
  if (view || manage || facilityView || facilityManage) return { level: 'full', cost, manage };
  if (!(await has(supabase, 'general_affairs.service_center.access'))) return null;
  const { data, error } = await supabase.from('store_managers').select('store_id').eq('user_id', userId).limit(1);
  if (error || !(data || []).length) return null;
  return { level: 'basic', cost: false, manage: false };
}

/** 基本層級的查詢欄位（與新版白名單相同）。 */
export const LEGACY_BASIC_SELECT: string = BASIC_COLUMNS.equipment.join(', ');

/** 把金額（有權限者）從資料庫取值函式合併進列；rows 必須是已通過範圍檢查的設備。 */
export async function legacyAttachCost(supabase: any, access: LegacyAssetAccess, rows: Array<{ id: string } & Record<string, any>>) {
  for (const r of rows) for (const k of ASSET_COST_COLUMNS) delete (r as any)[k]; // 先確保沒有殘留的金額鍵
  if (!access.cost || access.level !== 'full' || !rows.length) return;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const { data, error } = await supabase.rpc('ga_ws_equipment_cost', { p_ids: chunk.map((r) => r.id) });
    if (error || data?.ok !== true) throw error || new Error(data?.error || '讀取金額失敗');
    mergeCostRows(chunk, data.data);
  }
}

/**
 * 單筆完整資料：先以使用者身分確認這張卡看得到（列級權限），再用服務端身分讀整列（資料庫對一般登入身分鎖了金額欄，不能用 select *）。
 * 回傳的列已不含金額欄位；有權限者請再呼叫 legacyAttachCost。
 */
export async function legacyLoadFull(supabase: any, id: string) {
  const seen = await supabase.from('ga_equipment').select('id').eq('id', id).is('deleted_at', null).maybeSingle();
  if (seen.error) throw seen.error;
  if (!seen.data) return null;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('ga_equipment')
    .select(`
      *,
      store:stores(id, store_code, store_name, short_name),
      part:ga_parts(id, name, part_code, item_category:ga_item_categories(id, name, code, mgmt_code))
    `)
    .eq('id', id)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw error;
  return data ? stripAssetCost(data as Record<string, any>) : null;
}
