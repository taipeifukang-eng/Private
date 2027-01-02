'use server';

import { authorizeMonthlyRegistration } from '@/lib/permissions/monthly-registration';
import { isMonthInitialized, NOT_INITIALIZED_MESSAGE } from '@/lib/monthly-staff/init-gate';

import { createAdminClient, createClient } from '@/lib/supabase/server';
import { stripRxDerivedKeys } from '@/lib/monthly-stats/rx-link';
import { loadRxLinkForStore, RX_LINK_PERMISSION } from '@/lib/monthly-stats/rx-link-server';
import { requirePermission, hasPermission, hasAnyPermission } from '@/lib/permissions/check';
import { revalidatePath } from 'next/cache';
import {
  checkEventDate,
  checkReasonStatus,
  expectedStatusForReason,
  reasonRequiresEventDate,
  reasonStatusMismatches,
  withEventDatePrefix,
} from '@/lib/monthly-staff/reason-status';
import { canEnterCampaignViewWithSnapshot, CAMPAIGN_PERM } from '@/lib/campaign-access';
import { loadPermissionSnapshot, loadLegacyPermissionSnapshot, type PermissionSnapshot } from '@/lib/permissions/snapshot';
import { buildHistoricalStoreCodeMap } from '@/lib/store/historical';
import type { 
  Store, 
  StoreManager, 
  StoreEmployee, 
  MonthlyStaffStatus, 
  MonthlyStoreSummary,
  MonthlyStatusType,
  EmploymentType 
} from '@/types/workflow';

// =====================================================
// 門市管理 Actions
// =====================================================

const STORE_CREATE_PERMISSION_CODES = ['store.store.create', 'store.manage'] as const;
const STORE_EDIT_PERMISSION_CODES = ['store.store.edit', 'store.manage'] as const;
const STORE_VIEW_PERMISSION_CODES = ['store.store.view', 'store.store.view_inactive', 'store.manage'] as const;

function normalizeGpsCoordinates(latitude?: number | null, longitude?: number | null) {
  const lat = latitude ?? null;
  const lng = longitude ?? null;

  if ((lat === null) !== (lng === null)) {
    return { valid: false as const, error: 'GPS 緯度與經度需同時填寫' };
  }
  if (lat === null && lng === null) {
    return { valid: true as const, latitude: null, longitude: null };
  }
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return { valid: false as const, error: 'GPS 座標格式不正確' };
  }

  return { valid: true as const, latitude: lat, longitude: lng };
}

/**
 * 獲取所有門市
 */
export async function getStores() {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入', data: [] };
    }

    const { data, error } = await supabase
      .from('stores')
      .select('*')
      .eq('is_active', true)
      .order('store_code');

    if (error) {
      console.error('Error fetching stores:', error);
      return { success: false, error: error.message, data: [] };
    }

    return { success: true, data: data || [] };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: [] };
  }
}

/**
 * 取得單一門市供管理頁編輯使用。
 */
export async function getStoreForAdminEdit(storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return { success: false, error: '未登入', data: null };
    }

    if (!storeId) {
      return { success: false, error: '缺少門市 ID', data: null };
    }

    const canViewStore = await hasAnyPermission(user.id, STORE_VIEW_PERMISSION_CODES);
    const canEditStore = await hasAnyPermission(user.id, STORE_EDIT_PERMISSION_CODES);
    if (!canViewStore && !canEditStore) {
      return { success: false, error: '權限不足', data: null };
    }

    const adminSupabase = createAdminClient();
    const { data: adminData, error: adminError } = await adminSupabase
      .from('stores')
      .select('*')
      .eq('id', storeId)
      .maybeSingle();

    if (adminError) {
      console.error('Error fetching store:', adminError);
      return { success: false, error: adminError.message, data: null };
    }

    if (!adminData) {
      return { success: false, error: '找不到該門市', data: null };
    }

    return { success: true, data: adminData };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: null };
  }
}

/**
 * 建立新門市
 */
export async function createStore(data: {
  store_code: string;
  store_name: string;
  is_franchise?: boolean;
  short_name?: string;
  hr_store_code?: string;
  manager_name?: string;
  address?: string;
  phone?: string;
  gps_latitude?: number | null;
  gps_longitude?: number | null;
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要 store.store.create 或 store.manage 權限
    const canCreateStore = await hasAnyPermission(user.id, STORE_CREATE_PERMISSION_CODES);
    if (!canCreateStore) {
      return { success: false, error: '權限不足' };
    }

    const gps = normalizeGpsCoordinates(data.gps_latitude, data.gps_longitude);
    if (!gps.valid) {
      return { success: false, error: gps.error };
    }

    const adminSupabase = createAdminClient();
    const { data: adminStore, error: adminError } = await adminSupabase
      .from('stores')
      .insert({
        store_code: data.store_code,
        store_name: data.store_name,
        is_franchise: data.is_franchise || false,
        short_name: data.short_name || null,
        hr_store_code: data.hr_store_code || null,
        manager_name: data.manager_name || null,
        address: data.address || null,
        phone: data.phone || null,
        gps_latitude: gps.latitude,
        gps_longitude: gps.longitude
      })
      .select()
      .single();

    if (adminError) {
      console.error('Error creating store:', adminError);
      return { success: false, error: adminError.message };
    }

    revalidatePath('/admin/stores');
    return { success: true, data: adminStore };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 更新門市基本資料。
 */
export async function updateStore(data: {
  store_id: string;
  store_name: string;
  is_franchise?: boolean;
  short_name?: string | null;
  hr_store_code?: string | null;
  manager_name?: string | null;
  address?: string | null;
  phone?: string | null;
  gps_latitude?: number | null;
  gps_longitude?: number | null;
  is_active?: boolean;
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return { success: false, error: '未登入' };
    }

    if (!data.store_id) {
      return { success: false, error: '缺少門市 ID' };
    }

    if (!data.store_name?.trim()) {
      return { success: false, error: '請填寫門市名稱' };
    }

    const canEditStore = await hasAnyPermission(user.id, STORE_EDIT_PERMISSION_CODES);
    if (!canEditStore) {
      return { success: false, error: '權限不足' };
    }

    const gps = normalizeGpsCoordinates(data.gps_latitude, data.gps_longitude);
    if (!gps.valid) {
      return { success: false, error: gps.error };
    }

    const adminSupabase = createAdminClient();
    const updatePayload = {
      store_name: data.store_name.trim(),
      is_franchise: data.is_franchise ?? false,
      short_name: data.short_name?.trim() || null,
      hr_store_code: data.hr_store_code?.trim() || null,
      manager_name: data.manager_name?.trim() || null,
      address: data.address?.trim() || null,
      phone: data.phone?.trim() || null,
      gps_latitude: gps.latitude,
      gps_longitude: gps.longitude,
      is_active: data.is_active ?? true,
      updated_at: new Date().toISOString(),
    };

    const { error } = await adminSupabase
      .from('stores')
      .update(updatePayload)
      .eq('id', data.store_id);

    if (error) {
      console.error('Error updating store:', error);
      return { success: false, error: error.message };
    }

    revalidatePath('/admin/stores');
    revalidatePath(`/admin/stores/${data.store_id}/edit`);
    return { success: true };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 複製門市（搬移功能）
 * 將原門市的督導/經理關聯和員工複製到新門市
 */
export async function cloneStore(data: {
  source_store_id: string;
  new_store_code: string;
  new_store_name: string;
  new_short_name?: string;
  new_hr_store_code?: string;
  new_manager_name?: string;
  new_address?: string;
  new_phone?: string;
  copy_managers: boolean;  // 是否複製督導/經理關聯
  copy_employees: boolean; // 是否複製員工
  deactivate_source: boolean; // 是否停用原門市
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要 store.store.clone 權限
    const permission = await requirePermission(user.id, 'store.store.clone');
    if (!permission.allowed) {
      return { success: false, error: '權限不足' };
    }

    // 1. 取得原門市資料
    const { data: sourceStore, error: sourceError } = await supabase
      .from('stores')
      .select('*')
      .eq('id', data.source_store_id)
      .single();

    if (sourceError || !sourceStore) {
      return { success: false, error: '找不到原門市' };
    }

    // 2. 建立新門市
    const { data: newStore, error: createError } = await supabase
      .from('stores')
      .insert({
        store_code: data.new_store_code,
        store_name: data.new_store_name,
        short_name: data.new_short_name || sourceStore.short_name,
        hr_store_code: data.new_hr_store_code || sourceStore.hr_store_code,
        manager_name: data.new_manager_name || sourceStore.manager_name,
        address: data.new_address || sourceStore.address,
        phone: data.new_phone || sourceStore.phone,
        gps_latitude: sourceStore.gps_latitude ?? null,
        gps_longitude: sourceStore.gps_longitude ?? null,
        is_active: true,
        // 記錄搬遷來源門市，供月人員狀態初始化繼承歷史資料
        source_store_id: data.deactivate_source ? data.source_store_id : null
      })
      .select()
      .single();

    if (createError) {
      console.error('Error creating new store:', createError);
      return { success: false, error: `建立新門市失敗: ${createError.message}` };
    }

    let copiedManagers = 0;
    let copiedEmployees = 0;

    // 3. 複製督導/經理關聯
    if (data.copy_managers) {
      const { data: managers } = await supabase
        .from('store_managers')
        .select('*')
        .eq('store_id', data.source_store_id);

      if (managers && managers.length > 0) {
        const newManagerRecords = managers.map(m => ({
          store_id: newStore.id,
          user_id: m.user_id,
          role_type: m.role_type,
          is_primary: m.is_primary
        }));

        const { error: managerError } = await supabase
          .from('store_managers')
          .insert(newManagerRecords);

        if (!managerError) {
          copiedManagers = managers.length;
        }
      }
    }

    // 4. 複製員工
    if (data.copy_employees) {
      const { data: employees } = await supabase
        .from('store_employees')
        .select('*')
        .eq('store_id', data.source_store_id)
        .eq('is_active', true);

      if (employees && employees.length > 0) {
        const newEmployeeRecords = employees.map(e => ({
          store_id: newStore.id,
          user_id: e.user_id,
          employee_code: e.employee_code,
          position: e.position,
          employment_type: e.employment_type,
          is_pharmacist: e.is_pharmacist,
          is_active: true,
          start_date: e.start_date
        }));

        const { error: employeeError } = await supabase
          .from('store_employees')
          .insert(newEmployeeRecords);

        if (!employeeError) {
          copiedEmployees = employees.length;
        }
      }
    }

    // 5. 停用原門市（如果選擇）
    if (data.deactivate_source) {
      await supabase
        .from('stores')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('id', data.source_store_id);
    }

    revalidatePath('/admin/stores');
    return { 
      success: true, 
      data: newStore,
      copiedManagers,
      copiedEmployees,
      sourceDeactivated: data.deactivate_source
    };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 門市搬遷（就地更新基本資料，員工/管理關係不變）
 * 同時寫入 store_relocation_history 歷史記錄
 */
export async function relocateStore(data: {
  store_id: string;
  new_store_code: string;
  new_store_name: string;
  new_short_name: string | null;
  new_hr_store_code: string | null;
  new_manager_name: string | null;
  relocation_date?: string; // YYYY-MM-DD, 預設今日
  note?: string;
  // P1D：統一編號（選填）。舊版畫面沒有這兩欄，只有帶值時才寫入（正式區補丁 122 套用前資料表沒有這兩欄，所以不帶值時完全不碰）；統編歷史與買受人對照的同步由新版組織管理（workspace_store_mutate）負責。
  old_tax_id?: string | null;
  new_tax_id?: string | null;
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return { success: false, error: '未登入' };

    const permission = await requirePermission(user.id, 'store.store.clone');
    if (!permission.allowed) return { success: false, error: '權限不足' };

    // 取得原門市資料
    const { data: store, error: fetchError } = await supabase
      .from('stores')
      .select('*')
      .eq('id', data.store_id)
      .single();

    if (fetchError || !store) return { success: false, error: '找不到門市' };

    // 確認沒有任何變更
    const hasChanges =
      data.new_store_code !== store.store_code ||
      data.new_store_name !== store.store_name ||
      data.new_short_name !== store.short_name ||
      data.new_hr_store_code !== store.hr_store_code ||
      data.new_manager_name !== store.manager_name;

    if (!hasChanges) return { success: false, error: '資料沒有任何變更' };

    // 若門市代碼有變更，確認新代碼未被使用
    if (data.new_store_code !== store.store_code) {
      const { data: existing } = await supabase
        .from('stores')
        .select('id')
        .eq('store_code', data.new_store_code)
        .maybeSingle();

      if (existing) return { success: false, error: `門市代碼 ${data.new_store_code} 已存在` };
    }

    // 更新門市資料
    const { error: updateError } = await supabase
      .from('stores')
      .update({
        store_code: data.new_store_code,
        store_name: data.new_store_name,
        short_name: data.new_short_name,
        hr_store_code: data.new_hr_store_code,
        manager_name: data.new_manager_name,
        updated_at: new Date().toISOString(),
      })
      .eq('id', data.store_id);

    if (updateError) return { success: false, error: updateError.message };

    // 寫入搬遷歷史記錄
    const today = new Date().toISOString().split('T')[0];
    await supabase.from('store_relocation_history').insert({
      store_id: data.store_id,
      relocation_date: data.relocation_date || today,
      old_store_code: store.store_code,
      new_store_code: data.new_store_code,
      old_store_name: store.store_name,
      new_store_name: data.new_store_name,
      old_short_name: store.short_name,
      new_short_name: data.new_short_name,
      old_hr_store_code: store.hr_store_code,
      new_hr_store_code: data.new_hr_store_code,
      old_manager_name: store.manager_name,
      new_manager_name: data.new_manager_name,
      note: data.note || null,
      created_by: user.id,
      ...(data.old_tax_id || data.new_tax_id ? { old_tax_id: data.old_tax_id || null, new_tax_id: data.new_tax_id || null } : {}),
    });

    revalidatePath('/admin/stores');
    return { success: true };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 取得門市搬遷歷史記錄
 */
export async function getStoreRelocationHistory(storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return { success: false, error: '未登入', data: [] };

    const { data, error } = await supabase
      .from('store_relocation_history')
      .select('*')
      .eq('store_id', storeId)
      .order('relocation_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) return { success: false, error: error.message, data: [] };
    return { success: true, data: data || [] };
  } catch (error: any) {
    return { success: false, error: error.message, data: [] };
  }
}

/**
 * 刪除單筆門市搬遷歷史記錄
 * 僅刪除歷史表，不回復或修改目前門市主檔。
 */
export async function deleteStoreRelocationHistory(recordId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return { success: false, error: '未登入' };

    const permission = await requirePermission(user.id, 'store.store.clone');
    if (!permission.allowed) return { success: false, error: '權限不足' };

    const { data: record, error: fetchError } = await supabase
      .from('store_relocation_history')
      .select('*')
      .eq('id', recordId)
      .maybeSingle();

    if (fetchError) return { success: false, error: fetchError.message };
    if (!record) return { success: false, error: '找不到搬遷歷史記錄' };

    const { error } = await supabase
      .from('store_relocation_history')
      .delete()
      .eq('id', recordId);

    if (error) return { success: false, error: error.message };

    revalidatePath('/admin/stores');
    return { success: true, data: record };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

/**
 * 手動補建門市搬遷歷史記錄
 * 用於刪錯日期後重新填寫歷史，不更新目前門市主檔。
 */
export async function createStoreRelocationHistory(data: {
  store_id: string;
  relocation_date: string;
  old_store_code: string | null;
  old_store_name: string | null;
  old_short_name: string | null;
  old_hr_store_code: string | null;
  old_manager_name: string | null;
  new_store_code: string | null;
  new_store_name: string | null;
  new_short_name: string | null;
  new_hr_store_code: string | null;
  new_manager_name: string | null;
  note?: string | null;
  old_tax_id?: string | null;
  new_tax_id?: string | null;
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return { success: false, error: '未登入' };

    const permission = await requirePermission(user.id, 'store.store.clone');
    if (!permission.allowed) return { success: false, error: '權限不足' };

    if (!data.store_id) return { success: false, error: '缺少門市 ID' };
    if (!data.relocation_date) return { success: false, error: '請填寫搬遷日期' };

    const { data: store, error: storeError } = await supabase
      .from('stores')
      .select('id')
      .eq('id', data.store_id)
      .maybeSingle();

    if (storeError) return { success: false, error: storeError.message };
    if (!store) return { success: false, error: '找不到門市' };

    const { error } = await supabase.from('store_relocation_history').insert({
      store_id: data.store_id,
      relocation_date: data.relocation_date,
      old_store_code: data.old_store_code,
      new_store_code: data.new_store_code,
      old_store_name: data.old_store_name,
      new_store_name: data.new_store_name,
      old_short_name: data.old_short_name,
      new_short_name: data.new_short_name,
      old_hr_store_code: data.old_hr_store_code,
      new_hr_store_code: data.new_hr_store_code,
      old_manager_name: data.old_manager_name,
      new_manager_name: data.new_manager_name,
      note: data.note || null,
      created_by: user.id,
      ...(data.old_tax_id || data.new_tax_id ? { old_tax_id: data.old_tax_id || null, new_tax_id: data.new_tax_id || null } : {}),
    });

    if (error) return { success: false, error: error.message };

    revalidatePath('/admin/stores');
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

/**
 * 每月人員狀態相關權限用：一次載入目前使用者的 profile / 角色 / 權限快照。
 * 判斷結果與逐項呼叫 hasPermission() 完全相同（見 lib/permissions/snapshot.ts）。
 */
const MONTHLY_SNAPSHOT_PERMISSION_CODES = [
  'monthly.status.view_all',
  'monthly.status.view_own',
  'monthly.status.view_stats',
  'monthly.allowance.view_support_hours',
  'monthly.allowance.edit_support_hours',
  'monthly.allowance.edit_support_bonus',
  'monthly.status.add_employee',
  'monthly.status.view_performance',
  'monthly.status.bonus_detail.view',
  'monthly.status.confirm',
  'monthly.status.revert',
  'monthly.status.unconfirm',
  'monthly.export.download',
  CAMPAIGN_PERM.viewAll,
  CAMPAIGN_PERM.viewOwn,
  CAMPAIGN_PERM.legacyView,
] as const;

async function loadMonthlyPermissionSnapshot(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string
): Promise<PermissionSnapshot> {
  let adminDb: ReturnType<typeof createAdminClient>;
  try {
    adminDb = createAdminClient();
  } catch (error) {
    // 缺 SUPABASE_SERVICE_ROLE_KEY 等情況：退回改前行為（逐項 hasPermission），避免整個 action 失敗
    console.error('無法建立 service client，權限快照改用逐項 hasPermission:', error);
    return loadLegacyPermissionSnapshot(supabase, userId, MONTHLY_SNAPSHOT_PERMISSION_CODES, hasPermission);
  }
  return loadPermissionSnapshot(supabase, adminDb, userId);
}

/**
 * 獲取用戶可管理的門市列表
 * - admin: 所有門市
 * - manager (督導/區經理): 被指派的門市
 * - store_manager (店長): 自己的門市
 */
export async function getUserManagedStores(options?: { include_inactive?: boolean }) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入', data: [] };
    }

    return await resolveManagedStores(supabase, user.id, options);
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: [] };
  }
}

/**
 * 解析使用者可管理的門市（getUserManagedStores 與 getMonthlyStoreSummaries 共用，只載入一次權限）。
 * 呼叫端需已確認 userId 為目前登入者。
 */
async function resolveManagedStores(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  options?: { include_inactive?: boolean }
) {
  try {
    // 使用 RBAC 權限檢查（一次載入 profile / 角色 / 權限，在記憶體判斷）
    const snapshot = await loadMonthlyPermissionSnapshot(supabase, userId);
    const canViewAllStores = snapshot.has('monthly.status.view_all');
    const canViewOwnStores = snapshot.has('monthly.status.view_own');

    if (!canViewOwnStores && !canViewAllStores) {
      return { success: false, error: '權限不足', data: [] };
    }

    console.log('🔍 getUserManagedStores - 權限檢查:', {
      canViewAllStores,
      canViewOwnStores
    });

    // 用戶基本資料（僅用於回傳，不用於權限判斷）
    const profile = snapshot.profile;

    const includeInactive = options?.include_inactive ?? false;

    // 有 view_all 權限可以看所有門市
    if (canViewAllStores) {
      let query = supabase
        .from('stores')
        .select('*')
        .order('store_code');
      if (!includeInactive) query = query.eq('is_active', true);

      const { data, error } = await query;

      if (error) {
        return { success: false, error: error.message, data: [] };
      }
      
      // 去重（根據 id）
      const uniqueStores = data ? Array.from(
        new Map(data.map(store => [store.id, store])).values()
      ) : [];
      
      return { 
        success: true, 
        data: uniqueStores, 
        role: profile?.role || 'member',
        department: profile?.department || '',
        job_title: profile?.job_title || ''
      };
    }

    // 只有 view 權限，查看自己管理的門市
    const { data: managedStores, error } = await supabase
      .from('store_managers')
      .select(`
        *,
        store:stores(*)
      `)
      .eq('user_id', userId);

    if (error) {
      console.error('Error fetching managed stores:', error);
      return { success: false, error: error.message, data: [] };
    }

    const stores = managedStores
      ?.filter(m => includeInactive ? !!m.store : m.store?.is_active)
      .map(m => m.store) || [];
    
    // 去重（根據 id）+ 排序（有效門市優先，再按 store_code）
    const uniqueStores = Array.from(
      new Map(stores.map(store => [store.id, store])).values()
    ).sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      return (a.store_code || '').localeCompare(b.store_code || '');
    });
    
    const roleType = managedStores?.[0]?.role_type || 'member';

    return { 
      success: true, 
      data: uniqueStores, 
      role: roleType,
      department: profile?.department || '',
      job_title: profile?.job_title || ''
    };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: [] };
  }
}

/**
 * 指派門市管理者
 */
export async function assignStoreManager(data: {
  store_id: string;
  user_id: string;
  role_type: 'store_manager' | 'supervisor' | 'area_manager';
  is_primary?: boolean;
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要 store.manager.assign 權限
    const permission = await requirePermission(user.id, 'store.manager.assign');
    if (!permission.allowed) {
      return { success: false, error: '權限不足' };
    }

    const { data: manager, error } = await supabase
      .from('store_managers')
      .upsert({
        store_id: data.store_id,
        user_id: data.user_id,
        role_type: data.role_type,
        is_primary: data.is_primary || false
      }, {
        onConflict: 'store_id,user_id,role_type'
      })
      .select()
      .single();

    if (error) {
      console.error('Error assigning store manager:', error);
      return { success: false, error: error.message };
    }

    revalidatePath('/admin/stores');
    revalidatePath('/admin/users');
    return { success: true, data: manager };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

// =====================================================
// 員工門市歸屬 Actions
// =====================================================

/**
 * 獲取門市員工列表
 */
export async function getStoreEmployees(storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入', data: [] };
    }

    const { data, error } = await supabase
      .from('store_employees')
      .select(`
        *,
        user:profiles(id, email, full_name, role, department, job_title)
      `)
      .eq('store_id', storeId)
      .eq('is_active', true)
      .order('employee_code');

    if (error) {
      console.error('Error fetching store employees:', error);
      return { success: false, error: error.message, data: [] };
    }

    return { success: true, data: data || [] };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: [] };
  }
}

/**
 * 新增/更新員工門市歸屬
 */
export async function upsertStoreEmployee(data: {
  store_id: string;
  user_id: string;
  employee_code?: string;
  position?: string;
  employment_type: EmploymentType;
  is_pharmacist?: boolean;
  start_date?: string;
}) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    const { data: employee, error } = await supabase
      .from('store_employees')
      .upsert({
        store_id: data.store_id,
        user_id: data.user_id,
        employee_code: data.employee_code || null,
        position: data.position || null,
        employment_type: data.employment_type,
        is_pharmacist: data.is_pharmacist || false,
        start_date: data.start_date || null,
        updated_at: new Date().toISOString()
      }, {
        onConflict: 'store_id,user_id'
      })
      .select()
      .single();

    if (error) {
      console.error('Error upserting store employee:', error);
      return { success: false, error: error.message };
    }

    revalidatePath('/monthly-status');
    return { success: true, data: employee };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

// =====================================================
// 每月人員狀態 Actions
// =====================================================

/**
 * 獲取指定年月、門市的人員狀態列表
 */
/**
 * 呼叫端已驗證過使用者／已有 Supabase client 時可傳入，省下重複的 getUser 往返（新版工作台使用）。
 * 不傳就和以前完全一樣（舊版頁面不受影響）。
 */
export type VerifiedCaller = { user?: { id: string } | null; supabase?: any };
// 這兩個函式同時是 Server Action：只有 server 端傳入 supabase client（無法由瀏覽器序列化）時才相信 caller.user。
async function resolveCaller(caller: VerifiedCaller) {
  if (caller.supabase && caller.user) return { supabase: caller.supabase as Awaited<ReturnType<typeof createClient>>, user: caller.user };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return { supabase, user };
}

export async function getMonthlyStaffStatus(yearMonth: string, storeId: string, caller: VerifiedCaller = {}) {
  try {
    const { supabase, user } = await resolveCaller(caller);
    
    if (!user) {
      return { success: false, error: '未登入', data: [] };
    }

    const extractStoreCode = (raw: string | null | undefined): string => {
      const text = String(raw || '').toUpperCase();
      const matched = text.match(/\d{4}[A-Z]?/);
      return matched ? matched[0] : text.trim();
    };

    // 彼此不相依的四個查詢並行：人員狀態、上個月單品獎金、加盟店門市代碼集合、目前頁面門市代碼
    const [
      { data, error },
      { data: bonusData, error: bonusError },
      { data: franchiseStores, error: franchiseError },
      { data: currentStoreInfo, error: currentStoreError }
    ] = await Promise.all([
      supabase
        .from('monthly_staff_status')
        .select(`
          *,
          user:profiles!monthly_staff_status_user_id_fkey(id, email, full_name)
        `)
        .eq('year_month', yearMonth)
        .eq('store_id', storeId)
        .order('employee_code'),
      // 查詢上個月單品獎金資料
      supabase
        .from('support_staff_bonus')
        .select('employee_code, bonus_amount')
        .eq('year_month', yearMonth)
        .eq('store_id', storeId),
      // 加盟店門市代碼集合（用於排除個人業績加總）
      supabase
        .from('stores')
        .select('store_code')
        .eq('is_franchise', true),
      // 目前頁面門市代碼（若本店是加盟店，仍需保留本店自己的業績）
      supabase
        .from('stores')
        .select('store_code')
        .eq('id', storeId)
        .single()
    ]);

    if (error) {
      console.error('Error fetching monthly staff status:', error);
      return { success: false, error: error.message, data: [] };
    }

    if (bonusError) {
      console.error('Error fetching bonus data:', bonusError);
    }

    if (franchiseError) {
      console.error('Error fetching franchise stores:', franchiseError);
    }

    const franchiseCodeSet = new Set(
      (franchiseStores || [])
        .map((s: any) => extractStoreCode(s.store_code))
        .filter(Boolean)
    );

    if (currentStoreError) {
      console.error('Error fetching current store info:', currentStoreError);
    }

    const currentStoreCode = extractStoreCode(currentStoreInfo?.store_code);

    const performanceByStaffId = new Map<string, {
      transaction_count: number;
      sales_amount: number;
      gross_profit: number;
      gross_profit_rate: number;
    }>();

    const staffIds = (data || []).map((s: any) => s.id).filter(Boolean);
    if (staffIds.length > 0 && franchiseCodeSet.size > 0) {
      const { data: detailRows, error: detailError } = await supabase
        .from('monthly_performance_details')
        .select('staff_status_id, store_code, transaction_count, sales_amount, gross_profit')
        .in('staff_status_id', staffIds);

      if (detailError) {
        console.error('Error fetching performance details for adjustment:', detailError);
      } else {
        const tmp = new Map<string, { tx: number; sales: number; gp: number }>();

        for (const row of (detailRows || [])) {
          const staffStatusId = row.staff_status_id;
          if (!staffStatusId) continue;

          const normalizedCode = extractStoreCode(row.store_code);
          if (franchiseCodeSet.has(normalizedCode) && normalizedCode !== currentStoreCode) {
            continue;
          }

          if (!tmp.has(staffStatusId)) {
            tmp.set(staffStatusId, { tx: 0, sales: 0, gp: 0 });
          }

          const acc = tmp.get(staffStatusId)!;
          acc.tx += Number(row.transaction_count || 0);
          acc.sales += Number(row.sales_amount || 0);
          acc.gp += Number(row.gross_profit || 0);
        }

        for (const [staffStatusId, acc] of Array.from(tmp.entries())) {
          performanceByStaffId.set(staffStatusId, {
            transaction_count: acc.tx,
            sales_amount: Math.round(acc.sales * 100) / 100,
            gross_profit: Math.round(acc.gp * 100) / 100,
            gross_profit_rate: acc.sales > 0 ? Math.round((acc.gp / acc.sales) * 10000) / 100 : 0
          });
        }
      }
    }

    // 將獎金資料合併到員工資料中
    const staffWithBonus = (data || []).map(staff => {
      const bonus = bonusData?.find(b => b.employee_code === staff.employee_code);
      const adjustedPerformance = performanceByStaffId.get(staff.id);
      return {
        ...staff,
        last_month_single_item_bonus: bonus?.bonus_amount || null,
        ...(adjustedPerformance ? adjustedPerformance : {})
      };
    });

    return { success: true, data: staffWithBonus };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: [] };
  }
}

/**
 * 依員編解析到職日，優先序：
 * 1. 員工主檔同門市 start_date
 * 2. 員工主檔任一門市 start_date
 * 3. 既有月度資料最早的 start_date
 * 4. 入職異動最早日期
 */
async function resolveEmployeeStartDate(
  supabase: Awaited<ReturnType<typeof createClient>>,
  employeeCode: string | null | undefined,
  storeId?: string | null
) {
  const code = String(employeeCode || '').trim().toUpperCase();
  if (!code) return null;

  if (storeId) {
    const { data: sameStoreEmployee } = await supabase
      .from('store_employees')
      .select('start_date')
      .eq('employee_code', code)
      .eq('store_id', storeId)
      .not('start_date', 'is', null)
      .order('is_active', { ascending: false })
      .order('last_movement_date', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();

    if (sameStoreEmployee?.start_date) return sameStoreEmployee.start_date;
  }

  const { data: anyStoreEmployee } = await supabase
    .from('store_employees')
    .select('start_date')
    .eq('employee_code', code)
    .not('start_date', 'is', null)
    .order('start_date', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (anyStoreEmployee?.start_date) return anyStoreEmployee.start_date;

  const { data: monthlyStatus } = await supabase
    .from('monthly_staff_status')
    .select('start_date')
    .eq('employee_code', code)
    .not('start_date', 'is', null)
    .order('start_date', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (monthlyStatus?.start_date) return monthlyStatus.start_date;

  const { data: onboarding } = await supabase
    .from('employee_movement_history')
    .select('movement_date')
    .eq('employee_code', code)
    .eq('movement_type', 'onboarding')
    .order('movement_date', { ascending: true })
    .limit(1)
    .maybeSingle();

  return onboarding?.movement_date || null;
}

async function ensureStatusRecordStartDates(
  supabase: Awaited<ReturnType<typeof createClient>>,
  statusRecords: any[]
) {
  const cache = new Map<string, string | null>();

  for (const record of statusRecords) {
    const code = String(record.employee_code || '').trim().toUpperCase();
    if (!code || record.start_date) continue;

    const cacheKey = `${code}:${record.store_id || ''}`;
    if (!cache.has(cacheKey)) {
      cache.set(cacheKey, await resolveEmployeeStartDate(supabase, code, record.store_id));
    }

    record.start_date = cache.get(cacheKey);
  }
}

/**
 * 已初始化的月份若後續才新增調店異動，需要補齊/更新當月調入調出。
 */
async function syncTransferMovementsForMonthlyStatus(
  supabase: Awaited<ReturnType<typeof createClient>>,
  yearMonth: string,
  storeId: string,
  daysInMonth: number
) {
  const { data: transferMovements } = await supabase
    .from('employee_movement_history')
    .select('*')
    .eq('movement_type', 'store_transfer')
    .gte('movement_date', `${yearMonth}-01`)
    .lte('movement_date', `${yearMonth}-${String(daysInMonth).padStart(2, '0')}`);

  if (!transferMovements || transferMovements.length === 0) {
    return;
  }

  for (const movement of transferMovements) {
    const employeeCode = String(movement.employee_code || '').toUpperCase();
    if (!employeeCode) continue;

    const movementDate = new Date(movement.movement_date);
    const transferDay = movementDate.getDate();
    const mmdd = `${String(movementDate.getMonth() + 1).padStart(2, '0')}/${String(transferDay).padStart(2, '0')}`;

    const { data: existingInStore } = await supabase
      .from('monthly_staff_status')
      .select('id, status')
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .eq('employee_code', employeeCode)
      .maybeSingle();

    const isLocked = existingInStore?.status === 'confirmed';

    // 原門市：員工已存在於本月資料時標成調出。
    if (movement.store_id !== storeId && existingInStore?.id && !isLocked) {
      await supabase
        .from('monthly_staff_status')
        .update({
          monthly_status: 'transferred_out',
          work_days: Math.max(transferDay - 1, 0),
          total_days_in_month: daysInMonth,
          partial_month_reason: '調出店',
          partial_month_notes: `${mmdd}調出至${movement.new_value || ''}`,
          is_manually_added: false,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existingInStore.id);
      continue;
    }

    // 新門市：store_id 就是新門市，若本月資料已初始化，補入調入人員。
    if (movement.store_id === storeId && !isLocked) {
      const { data: empData } = await supabase
        .from('store_employees')
        .select('*')
        .eq('employee_code', employeeCode)
        .eq('store_id', storeId)
        .order('last_movement_date', { ascending: false })
        .limit(1)
        .maybeSingle();

      let resolvedStartDate = empData?.start_date || null;

      if (!resolvedStartDate) {
        const { data: latestStartDateRow } = await supabase
          .from('monthly_staff_status')
          .select('start_date, year_month')
          .eq('employee_code', employeeCode)
          .not('start_date', 'is', null)
          .lt('year_month', yearMonth)
          .order('year_month', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (latestStartDateRow?.start_date) {
          resolvedStartDate = latestStartDateRow.start_date;
        }
      }

      if (!resolvedStartDate) {
        const { data: firstOnboarding } = await supabase
          .from('employee_movement_history')
          .select('movement_date')
          .eq('employee_code', employeeCode)
          .eq('movement_type', 'onboarding')
          .order('movement_date', { ascending: true })
          .limit(1)
          .maybeSingle();

        if (firstOnboarding?.movement_date) {
          resolvedStartDate = firstOnboarding.movement_date;
        }
      }

      const payload = {
        year_month: yearMonth,
        store_id: storeId,
        user_id: empData?.user_id || null,
        employee_code: employeeCode,
        employee_name: movement.employee_name || empData?.employee_name || '',
        position: empData?.current_position || empData?.position || '',
        employment_type: empData?.employment_type || 'full_time',
        is_pharmacist: empData?.is_pharmacist || false,
        start_date: resolvedStartDate,
        monthly_status: 'transferred_in' as MonthlyStatusType,
        work_days: Math.max(daysInMonth - transferDay + 1, 0),
        total_days_in_month: daysInMonth,
        work_hours: empData?.employment_type === 'part_time' ? 0 : null,
        is_dual_position: false,
        has_manager_bonus: false,
        is_supervisor_rotation: false,
        is_acting_manager: false,
        newbie_level: null,
        partial_month_reason: '調入店',
        partial_month_days: null,
        partial_month_notes: `${mmdd}自${movement.old_value || ''}調入`,
        extra_tasks: null,
        is_manually_added: false,
        status: 'draft' as const,
        updated_at: new Date().toISOString(),
      };

      if (existingInStore?.id) {
        await supabase
          .from('monthly_staff_status')
          .update(payload)
          .eq('id', existingInStore.id);
      } else {
        await supabase
          .from('monthly_staff_status')
          .insert(payload);
      }
    }
  }
}

const MONTHLY_STATUS_REACTIVATION_MOVEMENT_TYPES = ['onboarding', 'return_to_work'] as const;

/**
 * 取得目標月份開始日前，最新人員異動仍為離職的員編。
 * 用來避免 5/31 離職者在 6 月初始化時被上月月度資料繼續帶入。
 */
async function resolvePreMonthResignedEmployeeCodes(
  supabase: Awaited<ReturnType<typeof createClient>>,
  employeeCodes: Array<string | null | undefined>,
  monthStart: string
) {
  const normalizedCodes = Array.from(
    new Set(
      employeeCodes
        .map(code => String(code || '').trim().toUpperCase())
        .filter(Boolean)
    )
  );

  if (normalizedCodes.length === 0) {
    return new Set<string>();
  }

  const { data, error } = await supabase
    .from('employee_movement_history')
    .select('employee_code, movement_type, movement_date, created_at')
    .in('employee_code', normalizedCodes)
    .in('movement_type', ['resignation', ...MONTHLY_STATUS_REACTIVATION_MOVEMENT_TYPES])
    .lt('movement_date', monthStart)
    .order('movement_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(`檢查月初前離職異動失敗：${error.message}`);
  }

  const latestMovementByCode = new Map<string, any>();
  for (const movement of data || []) {
    const code = String(movement.employee_code || '').trim().toUpperCase();
    if (!code || latestMovementByCode.has(code)) continue;
    latestMovementByCode.set(code, movement);
  }

  return new Set(
    Array.from(latestMovementByCode.entries())
      .filter(([, movement]) => movement.movement_type === 'resignation')
      .map(([code]) => code)
  );
}

/**
 * 已初始化但仍為草稿的月份，若先前離職者被上月資料帶入，重新初始化時清掉該列。
 */
async function syncPreMonthResignationsForMonthlyStatus(
  supabase: Awaited<ReturnType<typeof createClient>>,
  yearMonth: string,
  storeId: string
) {
  const { data: draftRows, error } = await supabase
    .from('monthly_staff_status')
    .select('id, employee_code, monthly_status, is_manually_added')
    .eq('year_month', yearMonth)
    .eq('store_id', storeId)
    .eq('status', 'draft');

  if (error) {
    throw new Error(`檢查已初始化月份離職資料失敗：${error.message}`);
  }

  if (!draftRows || draftRows.length === 0) {
    return 0;
  }

  const monthStart = `${yearMonth}-01`;
  const preMonthResignedCodes = await resolvePreMonthResignedEmployeeCodes(
    supabase,
    draftRows.map(row => row.employee_code),
    monthStart
  );

  const staleRowIds = draftRows
    .filter(row => {
      const code = String(row.employee_code || '').trim().toUpperCase();
      return !row.is_manually_added && (
        row.monthly_status === 'resigned' ||
        preMonthResignedCodes.has(code)
      );
    })
    .map(row => row.id);

  if (staleRowIds.length === 0) {
    return 0;
  }

  const { error: deleteError } = await supabase
    .from('monthly_staff_status')
    .delete()
    .in('id', staleRowIds);

  if (deleteError) {
    throw new Error(`清理跨月離職月度資料失敗：${deleteError.message}`);
  }

  const { count } = await supabase
    .from('monthly_staff_status')
    .select('id', { count: 'exact', head: true })
    .eq('year_month', yearMonth)
    .eq('store_id', storeId);

  await supabase
    .from('monthly_store_summary')
    .update({
      total_employees: count || 0,
      updated_at: new Date().toISOString()
    })
    .eq('year_month', yearMonth)
    .eq('store_id', storeId);

  return staleRowIds.length;
}

/**
 * 初始化指定年月、門市的人員狀態
 * 從 store_employees 複製當前員工名單
 */
export async function initializeMonthlyStatus(yearMonth: string, storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 計算本月天數
    const [year, month] = yearMonth.split('-').map(Number);
    const daysInMonth = new Date(year, month, 0).getDate();

    // 檢查是否已有資料
    const { data: existing } = await supabase
      .from('monthly_staff_status')
      .select('id')
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .limit(1);

    if (existing && existing.length > 0) {
      // 補丁 188：未初始化月份不寫名單。
      if (!(await isMonthInitialized(createAdminClient(), storeId, yearMonth))) {
        return { success: true, message: '資料已存在', initialized: false };
      }
      await syncTransferMovementsForMonthlyStatus(supabase, yearMonth, storeId, daysInMonth);
      await syncPreMonthResignationsForMonthlyStatus(supabase, yearMonth, storeId);
      return { success: true, message: '資料已存在', initialized: false };
    }

    // 每月名單改由總部「全門市初始化」統一建立（有權限檢查與次月 1 號時間檢查）；舊頁不再自行建立名單。
    return { success: false, error: '每月名單改由總部統一初始化，請聯絡總部營業部：李玹瑩' };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 更新單一員工的每月狀態
 */
export async function updateStaffStatus(
  statusId: string,
  updates: Partial<{
    employment_type: 'full_time' | 'part_time';
    monthly_status: MonthlyStatusType;
    work_days: number | null;
    work_hours: number | null;
    is_dual_position: boolean;
    has_manager_bonus: boolean;
    is_supervisor_rotation: boolean;
    is_pharmacist: boolean;
    is_acting_manager: boolean;
    position: string;
    notes: string;
    start_date: string | null; // 到職日期
    // 新增欄位
    newbie_level: string | null;
    partial_month_reason: string | null;
    partial_month_event_date: string | null; // 非整月原因的異動日期（選了原因就必填）
    partial_month_days: number | null;
    partial_month_notes: string | null;
    supervisor_shift_hours: number | null;
    supervisor_employee_code: string | null;
    supervisor_name: string | null;
    supervisor_position: string | null;
    extra_tasks: string[] | null;
    // 外務時數
    extra_task_planned_hours: number | null;
    extra_task_external_hours: number | null;
    // 獎金費用
    last_month_single_item_bonus: number | null;
    talent_cultivation_bonus: number | null;
    talent_cultivation_target: string | null;
    // 交通費用
    monthly_transport_expense: number | null;
    transport_expense_notes: string | null;
    // 店長/代理店長支援時數
    support_to_other_stores_hours: number | null;
    support_from_other_stores_hours: number | null;
  }>
) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    if (updates.position === '行政' && !updates.newbie_level) {
      return { success: false, error: '職位為行政時，必須標註「過階」或「未過階」' };
    }

    // 規格第 1 節：非整月原因與本月狀態不符就擋下；X8：選了原因要有異動日期，並自動寫進說明開頭 MM/DD。
    const finalUpdates: Record<string, unknown> = { ...updates };
    const touchesReasonRule = ['monthly_status', 'partial_month_reason', 'partial_month_event_date', 'work_days', 'employment_type', 'start_date']
      .some(key => key in updates);
    if (touchesReasonRule) {
      const { data: existing } = await supabase
        .from('monthly_staff_status')
        .select('year_month,employment_type,monthly_status,work_days,total_days_in_month,start_date,partial_month_reason,partial_month_notes,partial_month_event_date,is_manually_added')
        .eq('id', statusId)
        .maybeSingle();
      if (existing) {
        const merged: any = { ...existing, ...updates };
        const reasonKnown = reasonRequiresEventDate(merged.partial_month_reason);
        if (!reasonKnown) {
          // 沒有、不在對照表內、或跨店支援（C2 不要求日期）的原因：異動日期不留
          if ('partial_month_reason' in updates) finalUpdates.partial_month_event_date = null;
        } else {
          const reasonChanged = 'partial_month_reason' in updates && updates.partial_month_reason !== existing.partial_month_reason;
          // 只放行舊資料列：原因與狀態都沒動、原本沒日期、且不是手動新增的列。
          const legacyNoDate = !reasonChanged && merged.monthly_status === existing.monthly_status && !(existing as any).is_manually_added && !existing.partial_month_event_date && !merged.partial_month_event_date;
          if (!legacyNoDate) {
            const dateCheck = checkEventDate(merged);
            if (!dateCheck.ok) return { success: false, error: dateCheck.message };
          }
          if (merged.partial_month_event_date && ('partial_month_event_date' in updates || 'partial_month_notes' in updates || reasonChanged))
            finalUpdates.partial_month_notes = withEventDatePrefix(merged.partial_month_notes, merged.partial_month_event_date) || null;
        }
        const check = checkReasonStatus(merged);
        if (!check.ok) return { success: false, error: check.message };
      }
    }

    const { data, error } = await supabase
      .from('monthly_staff_status')
      .update({
        ...finalUpdates,
        updated_at: new Date().toISOString()
      })
      .eq('id', statusId)
      .select()
      .single();

    if (error) {
      console.error('Error updating staff status:', error);
      return { success: false, error: error.message };
    }

    revalidatePath('/monthly-status');
    return { success: true, data };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 檢查新人階段狀態
 */
export async function checkNewbieStatus(yearMonth: string, storeId: string) {
  try {
    const supabase = await createClient();
    
    const { data: staffList } = await supabase
      .from('monthly_staff_status')
      .select('*')
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .eq('status', 'draft');

    if (!staffList || staffList.length === 0) {
      return { success: true, newbiesNeedCheck: [] };
    }

    const [year, month] = yearMonth.split('-').map(Number);
    const currentDate = new Date(year, month - 1, 1);
    const newbiesNeedCheck: any[] = [];

    for (const staff of staffList) {
      if (staff.start_date && (staff.position === '新人' || staff.monthly_status === 'new_hire')) {
        const hireDate = new Date(staff.start_date);
        const monthsDiff = (currentDate.getFullYear() - hireDate.getFullYear()) * 12 + 
                          (currentDate.getMonth() - hireDate.getMonth());

        let suggestedAction = '';
        
        // 到職日的第二個月，應該要過一階段
        if (monthsDiff >= 1 && staff.newbie_level !== '一階新人' && staff.newbie_level !== '二階新人') {
          suggestedAction = '應該過一階段';
        }
        // 到職日的第三個月，應該要過二階段
        else if (monthsDiff >= 2 && staff.newbie_level !== '二階新人') {
          suggestedAction = '應該過二階段';
        }
        // 到職日的第七個月，應該要過專員考試
        if (monthsDiff >= 6 && staff.position === '新人') {
          suggestedAction = '應該要過專員考試';
        }

        if (suggestedAction) {
          newbiesNeedCheck.push({
            id: staff.id,
            employee_code: staff.employee_code,
            employee_name: staff.employee_name,
            start_date: staff.start_date,
            current_level: staff.newbie_level || '未設定',
            suggested_action: suggestedAction
          });
        }
      }
    }

    return { success: true, newbiesNeedCheck };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, newbiesNeedCheck: [] };
  }
}

/**
 * 提交門市狀態（店長送出審核）
 */
export async function submitStoreStatus(yearMonth: string, storeId: string, skipNewbieCheck: boolean = false) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要是管理員或該門市的店長
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    const isAdmin = ['admin', 'supervisor', 'area_manager'].includes(profile?.role || '');
    
    // 檢查是否為該門市的店長（可能有多筆記錄，例如 supervisor + store_manager）
    const { data: storeManagerRecords } = await supabase
      .from('store_managers')
      .select('id, role_type')
      .eq('user_id', user.id)
      .eq('store_id', storeId);
    
    const storeManager = storeManagerRecords && storeManagerRecords.length > 0;

    if (!isAdmin && !storeManager) {
      return { success: false, error: '您沒有權限提交此門市的狀態' };
    }

    // 補丁 188：名單未初始化不可送審。
    if (!(await isMonthInitialized(createAdminClient(), storeId, yearMonth))) {
      return { success: false, error: NOT_INITIALIZED_MESSAGE };
    }

    // 規格第 1 節：非整月原因與本月狀態不符不可送審（不受「略過檢查」影響）。
    const { data: draftRows } = await supabase
      .from('monthly_staff_status')
      .select('id,employee_code,employee_name,employment_type,monthly_status,work_days,total_days_in_month,start_date,year_month,partial_month_reason,partial_month_notes,partial_month_event_date')
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .eq('status', 'draft');
    const mismatches = reasonStatusMismatches((draftRows || []) as any[]);
    if (mismatches.length > 0) {
      return {
        success: false,
        error: `尚有 ${mismatches.length} 位人員的狀態與原因不符，請先修正：` +
          mismatches.slice(0, 5).map(m => `${m.employee_name || m.employee_code}（${m.message}）`).join('；'),
        reasonStatusMismatch: mismatches
      };
    }

    // 如果沒有跳過檢查，先檢查新人階段狀態
    if (!skipNewbieCheck) {
      const checkResult = await checkNewbieStatus(yearMonth, storeId);
      if (checkResult.newbiesNeedCheck && checkResult.newbiesNeedCheck.length > 0) {
        return { 
          success: false, 
          needNewbieCheck: true,
          newbiesNeedCheck: checkResult.newbiesNeedCheck
        };
      }
    }

    // 更新所有該門市該月的狀態為 submitted
    const { error: statusError } = await supabase
      .from('monthly_staff_status')
      .update({
        status: 'submitted',
        submitted_at: new Date().toISOString(),
        submitted_by: user.id
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .eq('status', 'draft');

    if (statusError) {
      return { success: false, error: statusError.message };
    }

    // 更新門市摘要
    const { error: summaryError } = await supabase
      .from('monthly_store_summary')
      .update({
        store_status: 'submitted',
        submitted_at: new Date().toISOString(),
        submitted_by: user.id
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId);

    if (summaryError) {
      return { success: false, error: summaryError.message };
    }

    revalidatePath('/monthly-status');
    return { success: true };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 確認門市狀態（督導/經理確認）
 */
export async function confirmStoreStatus(yearMonth: string, storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要 monthly.status.confirm 權限
    const permission = await requirePermission(user.id, 'monthly.status.confirm');
    if (!permission.allowed) {
      return { success: false, error: '權限不足，只有督導或經理可以確認' };
    }

    // 更新所有該門市該月的狀態為 confirmed
    const { error: statusError } = await supabase
      .from('monthly_staff_status')
      .update({
        status: 'confirmed',
        confirmed_at: new Date().toISOString(),
        confirmed_by: user.id
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId);

    if (statusError) {
      return { success: false, error: statusError.message };
    }

    // 計算已確認人數
    const { count } = await supabase
      .from('monthly_staff_status')
      .select('*', { count: 'exact', head: true })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .eq('status', 'confirmed');

    // 更新門市摘要
    const { error: summaryError } = await supabase
      .from('monthly_store_summary')
      .update({
        store_status: 'confirmed',
        confirmed_count: count || 0,
        confirmed_at: new Date().toISOString(),
        confirmed_by: user.id
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId);

    if (summaryError) {
      return { success: false, error: summaryError.message };
    }

    revalidatePath('/monthly-status');
    return { success: true };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 恢復提交狀態（將已提交回到待填寫）
 */
export async function revertSubmitStatus(yearMonth: string, storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要 monthly.status.revert 權限
    const permission = await requirePermission(user.id, 'monthly.status.revert');
    if (!permission.allowed) {
      return { success: false, error: '權限不足，只有經理、督導或管理員可以恢復提交狀態' };
    }

    // 將所有該門市該月的狀態從 submitted 改回 draft
    const { error: statusError } = await supabase
      .from('monthly_staff_status')
      .update({
        status: 'draft',
        submitted_at: null,
        submitted_by: null
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .eq('status', 'submitted');

    if (statusError) {
      return { success: false, error: statusError.message };
    }

    // 更新門市摘要
    const { error: summaryError } = await supabase
      .from('monthly_store_summary')
      .update({
        store_status: 'in_progress',
        submitted_at: null,
        submitted_by: null
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId);

    if (summaryError) {
      return { success: false, error: summaryError.message };
    }

    revalidatePath('/monthly-status');
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

/**
 * 取消確認門市狀態（督導/經理取消確認）
 */
export async function unconfirmStoreStatus(yearMonth: string, storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要 monthly.status.unconfirm 權限
    const permission = await requirePermission(user.id, 'monthly.status.unconfirm');
    if (!permission.allowed) {
      return { success: false, error: '權限不足，只有經理或營業部助理主管可以取消確認' };
    }

    // 將所有該門市該月的狀態從 confirmed 改回 submitted
    const { error: statusError } = await supabase
      .from('monthly_staff_status')
      .update({
        status: 'submitted',
        confirmed_at: null,
        confirmed_by: null
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .eq('status', 'confirmed');

    if (statusError) {
      return { success: false, error: statusError.message };
    }

    // 更新門市摘要
    const { error: summaryError } = await supabase
      .from('monthly_store_summary')
      .update({
        store_status: 'submitted',
        confirmed_count: 0,
        confirmed_at: null,
        confirmed_by: null
      })
      .eq('year_month', yearMonth)
      .eq('store_id', storeId);

    if (summaryError) {
      return { success: false, error: summaryError.message };
    }

    revalidatePath('/monthly-status');
    return { success: true };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 月度摘要查詢用的門市欄位（頁面只用 summary 本身的欄位；store 關聯只保留識別用的明確欄位）
 */
const MONTHLY_SUMMARY_STORE_COLUMNS = 'id, store_code, store_name, is_active, is_franchise';

/**
 * 讀取指定門市範圍的月度摘要。門市範圍由伺服器端呼叫端算好後傳入（不重複做可管門市判斷）。
 */
async function fetchMonthlyStoreSummaries(
  supabase: Awaited<ReturnType<typeof createClient>>,
  yearMonth: string,
  stores: Array<{ id: string }>
) {
  const storeIds = stores.map((s) => s.id);

  if (storeIds.length === 0) {
    return { success: true, data: [] };
  }

  const { data, error } = await supabase
    .from('monthly_store_summary')
    .select(`
      *,
      store:stores(${MONTHLY_SUMMARY_STORE_COLUMNS})
    `)
    .eq('year_month', yearMonth)
    .in('store_id', storeIds)
    .order('store_id');

  if (error) {
    console.error('Error fetching monthly store summaries:', error);
    return { success: false, error: error.message, data: [] };
  }

  return { success: true, data: data || [] };
}

/**
 * 獲取所有門市的月度摘要
 * 可管門市在伺服器端只算一次（不再透過 getUserManagedStores 重複驗證登入與權限）。
 * 門市範圍一律由伺服器依登入者權限決定，不接受前端傳入門市清單（避免越權讀取他店資料）。
 */
export async function getMonthlyStoreSummaries(yearMonth: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入', data: [] };
    }

    // 獲取用戶可管理的門市
    const managedResult = await resolveManagedStores(supabase, user.id);
    if (!managedResult.success) {
      return { success: false, error: managedResult.error, data: [] };
    }

    return await fetchMonthlyStoreSummaries(supabase, yearMonth, managedResult.data as Array<{ id: string }>);
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: [] };
  }
}

/**
 * 匯出指定年月、門市的人員狀態資料（用於獎金計算）
 */
export async function exportMonthlyStatusForBonus(yearMonth: string, storeId?: string, includeSubmitted = false) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入', data: [] };
    }

    let query = supabase
      .from('monthly_staff_status')
      .select(`
        *,
        store:stores(store_code, store_name)
      `)
      .eq('year_month', yearMonth)
      .in('status', includeSubmitted ? ['submitted','confirmed'] : ['confirmed'])
      .order('store_id')
      .order('employee_code');

    if (storeId) {
      query = query.eq('store_id', storeId);
    }

    const { data, error } = await query;

    if (error) {
      console.error('Error exporting monthly status:', error);
      return { success: false, error: error.message, data: [] };
    }

    // 建立歷史門市代碼映射
    const storeIds = Array.from(new Set((data || []).map((item: any) => item.store_id).filter(Boolean)));
    const codeMap = await buildHistoricalStoreCodeMap(supabase, storeIds, yearMonth);

    // 轉換為適合匯出的格式
    const exportData = (data || []).map((item: any) => ({
      ...(includeSubmitted ? { 審核狀態: item.status === 'submitted' ? '待審核' : '已確認' } : {}),
      門市代碼: codeMap[item.store_id] || item.store?.store_code || '',
      門市名稱: item.store?.store_name || '',
      員工代號: item.employee_code || '',
      員工姓名: item.employee_name || '',
      職位: item.position || '',
      雇用類型: item.employment_type === 'full_time' ? '正職' : '兼職',
      是否藥師: item.is_pharmacist ? '是' : '否',
      本月狀態: getMonthlyStatusLabel(item.monthly_status),
      工作天數: item.work_days || '',
      本月總天數: item.total_days_in_month,
      工作時數: item.work_hours || '',
      是否雙職務: item.is_dual_position ? '是' : '否',
      店長加成資格: item.has_manager_bonus ? '是' : '否',
      督導卡班: item.is_supervisor_rotation ? '是' : '否',
      計算區塊: item.calculated_block || 0,
      上個月單品獎金: item.last_month_single_item_bonus || '',
      本月育才獎金: item.talent_cultivation_bonus || '',
      育才對象: item.talent_cultivation_target || '',
      本月交通費用: item.monthly_transport_expense || '',
      交通費用備註: item.transport_expense_notes || '',
      備註: item.notes || ''
    }));

    return { success: true, data: exportData };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: [] };
  }
}

// 輔助函數：獲取狀態標籤
function getMonthlyStatusLabel(status: MonthlyStatusType): string {
  const labels: Record<MonthlyStatusType, string> = {
    'full_month': '整月在職',
    'new_hire': '到職',
    'resigned': '離職',
    'leave_of_absence': '留停',
    'transferred_in': '調入',
    'transferred_out': '調出',
    'promoted': '升職',
    'support_rotation': '支援卡班',
    'cross_store_support': '跨店支援',
    'dual_store_manager': '擔任雙店長',
    'leave_return': '留停復職'
  };
  return labels[status] || status;
}

/**
 * 手動新增員工至每月狀態
 * 用於新增臨時或未在系統內的員工
 */
export async function addManualEmployee(
  yearMonth: string,
  storeId: string,
  employeeData: {
    employee_code?: string;
    employee_name: string;
    position: string;
    employment_type: 'full_time' | 'part_time';
    is_pharmacist: boolean;
    monthly_status: MonthlyStatusType;
    work_days?: number;
    work_hours?: number;
    notes?: string;
    // 新增欄位
    newbie_level?: string;
    partial_month_reason?: string;
    partial_month_event_date?: string; // 非整月原因的異動日期（選了原因就必填）
    partial_month_days?: number;
    partial_month_notes?: string;
    supervisor_shift_hours?: number;
    supervisor_employee_code?: string;
    supervisor_name?: string;
    supervisor_position?: string;
    extra_tasks?: string[];
    extra_task_planned_hours?: number;
    extra_task_external_hours?: number;
    last_month_single_item_bonus?: number;
    talent_cultivation_bonus?: number;
    talent_cultivation_target?: string;
    monthly_transport_expense?: number;
    transport_expense_notes?: string;
    // 店長/代理店長支援時數
    support_to_other_stores_hours?: number;
    support_from_other_stores_hours?: number;
    start_date?: string;
  }
) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    const registrationDb = await authorizeMonthlyRegistration(user.id, storeId, yearMonth, 'monthly.status.add_employee');
    // 補丁 188：名單未初始化不可手動新增（含系統管理員）。
    if (!(await isMonthInitialized(registrationDb, storeId, yearMonth))) {
      return { success: false, error: NOT_INITIALIZED_MESSAGE };
    }
    const hasBonusValues = [employeeData.last_month_single_item_bonus, employeeData.talent_cultivation_bonus, employeeData.monthly_transport_expense].some(value => Number(value || 0) !== 0);
    if (hasBonusValues && !(await hasPermission(user.id, 'monthly.allowance.edit_support_bonus'))) {
      return { success: false, error: '沒有登記每月獎金與費用權限' };
    }

    if (employeeData.position === '行政' && !employeeData.newbie_level) {
      return { success: false, error: '職位為行政時，必須標註「過階」或「未過階」' };
    }

    // 計算當月天數
    const [year, month] = yearMonth.split('-').map(Number);
    const totalDays = new Date(year, month, 0).getDate();

    // 預設工作天數
    const workDays = employeeData.work_days ?? (
      employeeData.monthly_status === 'full_month' ? totalDays : 0
    );
    // 規格第 1 節與 X8：非整月原因與狀態要對得上、要有異動日期；說明開頭自動補 MM/DD。
    const manualReason = (employeeData.partial_month_reason || '').trim();
    let manualEventDate: string | null = null;
    if (manualReason && expectedStatusForReason(manualReason)) {
      manualEventDate = reasonRequiresEventDate(manualReason) ? (employeeData.partial_month_event_date || null) : null; // 跨店支援不要求也不存異動日期
      const eventRow = {
        year_month: yearMonth,
        employment_type: employeeData.employment_type,
        monthly_status: employeeData.monthly_status,
        partial_month_reason: manualReason,
        partial_month_event_date: manualEventDate,
        work_days: workDays,
        total_days_in_month: totalDays,
        start_date: employeeData.start_date
      };
      const dateCheck = checkEventDate(eventRow);
      if (!dateCheck.ok) return { success: false, error: dateCheck.message };
      const reasonCheck = checkReasonStatus(eventRow);
      if (!reasonCheck.ok) return { success: false, error: reasonCheck.message };
    }
    const resolvedStartDate = employeeData.start_date ||
      await resolveEmployeeStartDate(supabase, employeeData.employee_code, storeId);

    const { data, error } = await registrationDb
      .from('monthly_staff_status')
      .insert({
        year_month: yearMonth,
        store_id: storeId,
        user_id: null, // 手動新增的員工沒有 user_id
        employee_code: employeeData.employee_code || null,
        employee_name: employeeData.employee_name,
        position: employeeData.position,
        employment_type: employeeData.employment_type,
        is_pharmacist: employeeData.is_pharmacist,
        monthly_status: employeeData.monthly_status,
        work_days: workDays,
        work_hours: employeeData.work_hours || null,
        total_days_in_month: totalDays,
        notes: (manualEventDate ? withEventDatePrefix(employeeData.notes, manualEventDate) : employeeData.notes) || null,
        status: 'draft',
        is_manually_added: true,
        // 新增欄位
        newbie_level: employeeData.newbie_level || null,
        partial_month_reason: employeeData.partial_month_reason || null,
        partial_month_event_date: manualEventDate,
        partial_month_days: employeeData.partial_month_days || null,
        partial_month_notes: (manualEventDate ? withEventDatePrefix(employeeData.partial_month_notes, manualEventDate) : employeeData.partial_month_notes) || null,
        supervisor_shift_hours: employeeData.supervisor_shift_hours || null,
        supervisor_employee_code: employeeData.supervisor_employee_code || null,
        supervisor_name: employeeData.supervisor_name || null,
        supervisor_position: employeeData.supervisor_position || null,
        extra_tasks: employeeData.extra_tasks || null,
        extra_task_planned_hours: employeeData.extra_task_planned_hours || null,
        extra_task_external_hours: employeeData.extra_task_external_hours || null,
        last_month_single_item_bonus: employeeData.last_month_single_item_bonus || null,
        talent_cultivation_bonus: employeeData.talent_cultivation_bonus || null,
        talent_cultivation_target: employeeData.talent_cultivation_target || null,
        monthly_transport_expense: employeeData.monthly_transport_expense || null,
        transport_expense_notes: employeeData.transport_expense_notes || null,
        support_to_other_stores_hours: employeeData.support_to_other_stores_hours || null,
        support_from_other_stores_hours: employeeData.support_from_other_stores_hours || null,
        start_date: resolvedStartDate || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .select()
      .single();

    if (error) {
      console.error('Error adding manual employee:', error);
      return { success: false, error: error.message };
    }

    revalidatePath('/monthly-status');
    return { success: true, data };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 刪除每月狀態記錄（允許管理員和店長刪除）
 */
export async function deleteMonthlyStatusRecord(statusId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查用戶權限
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    // 獲取記錄信息以檢查權限
    const { data: existing, error: fetchError } = await supabase
      .from('monthly_staff_status')
      .select('is_manually_added, store_id')
      .eq('id', statusId)
      .single();

    if (fetchError) {
      return { success: false, error: '找不到該記錄' };
    }

    // 檢查是否為管理員或該門市的店長（可能有多筆記錄）
    const { data: storeManagerRecords } = await supabase
      .from('store_managers')
      .select('id, role_type')
      .eq('user_id', user.id)
      .eq('store_id', existing.store_id);

    const isAdmin = profile?.role === 'admin';
    const isStoreManager = storeManagerRecords && storeManagerRecords.length > 0;

    if (!isAdmin && !isStoreManager) {
      return { success: false, error: '您沒有權限刪除此記錄' };
    }

    // 執行刪除
    const { error } = await supabase
      .from('monthly_staff_status')
      .delete()
      .eq('id', statusId);

    if (error) {
      console.error('Error deleting monthly status record:', error);
      return { success: false, error: error.message };
    }

    revalidatePath('/monthly-status');
    return { success: true };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 刪除員工及其相關記錄（包含月度狀態）
 */
export async function deleteStoreEmployee(employeeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { success: false, error: '未登入' };
    }

    // 檢查用戶角色和權限
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    
    console.log('User role:', profile?.role);

    // 獲取員工資料，使用 .maybeSingle() 避免錯誤
    const { data: employeeData, error: fetchError } = await supabase
      .from('store_employees')
      .select('user_id, store_id, employee_code, position')
      .eq('id', employeeId)
      .maybeSingle();

    if (fetchError) {
      console.error('Error fetching employee:', fetchError);
      return { success: false, error: `無法取得員工資料: ${fetchError.message}` };
    }

    if (!employeeData) {
      return { success: false, error: '找不到該員工' };
    }

    console.log('Employee data:', employeeData);

    // 先刪除該員工在此門市的所有月度狀態記錄（使用 store_id 和 employee_code 來匹配）
    if (employeeData.employee_code) {
      const { error: deleteStatusError } = await supabase
        .from('monthly_staff_status')
        .delete()
        .eq('employee_code', employeeData.employee_code)
        .eq('store_id', employeeData.store_id);

      if (deleteStatusError) {
        console.error('Error deleting monthly status:', deleteStatusError);
        return { success: false, error: `刪除月度記錄失敗: ${deleteStatusError.message}` };
      }
    }

    // 刪除員工記錄
    const { error: deleteError } = await supabase
      .from('store_employees')
      .delete()
      .eq('id', employeeId);

    if (deleteError) {
      console.error('Error deleting employee:', deleteError);
      return { success: false, error: `刪除員工失敗: ${deleteError.message}` };
    }

    revalidatePath('/admin/stores');
    return { success: true };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message };
  }
}

// =====================================================
// 門市每月統計資料 Actions
// =====================================================

/**
 * 獲取門市每月統計資料
 */
export async function getStoreMonthlySummary(yearMonth: string, storeId: string, caller: VerifiedCaller = {}) {
  try {
    const { supabase, user } = await resolveCaller(caller);
    
    if (!user) {
      return { success: false, error: '未登入', data: null };
    }

    const { data, error } = await supabase
      .from('monthly_store_summary')
      .select('*')
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .single();

    if (error && error.code !== 'PGRST116') { // PGRST116 = not found
      console.error('Error fetching store summary:', error);
      return { success: false, error: error.message, data: null };
    }

    return { success: true, data: data || null };
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return { success: false, error: error.message, data: null };
  }
}

/**
 * 讀取門市該月的處方箋資料（一般箋/慢箋張數、點值），供每月人員狀態「該月營業狀態」顯示。
 * monthly_prescription_reports 只有 service_role 可讀，因此在伺服端以 monthly.status.view_stats 把關。
 */
export async function getStoreMonthlyRxLink(yearMonth: string, storeId: string) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { success: false as const, error: '未登入' };
    const snapshot = await loadMonthlyPermissionSnapshot(supabase, user.id);
    const canViewStats = snapshot.has(RX_LINK_PERMISSION);
    // 門市範圍：與月度頁面可見門市一致（view_all 全部；view_own 只看被指派門市），避免用 admin 讀表時跨店
    let canAccessStore = false;
    if (canViewStats && storeId) {
      const managed = await resolveManagedStores(supabase, user.id, { include_inactive: true });
      canAccessStore = !!(managed.success && (managed.data as Array<{ id: string }>).some((s) => s.id === storeId));
    }
    return await loadRxLinkForStore({
      canViewStats,
      canAccessStore,
      admin: createAdminClient(),
      yearMonth,
      storeId,
    });
  } catch (error: any) {
    console.error('讀取處方箋連動資料失敗:', error);
    return { success: false as const, error: error.message || '讀取失敗' };
  }
}

/**
 * 更新門市每月統計資料
 */
export async function updateStoreMonthlySummary(
  yearMonth: string,
  storeId: string,
  stats: {
    total_staff_count: number;
    admin_staff_count: number;
    newbie_count: number;
    business_days: number;
    total_gross_profit: number;
    total_customer_count: number;
    prescription_addon_only_count: number;
    support_to_other_stores_hours?: number;
    support_from_other_stores_hours?: number;
  }
) {
  try {
    // 一般箋、慢箋張數改由處方箋提供：即使呼叫端多帶也不寫入，避免蓋掉既有值
    const safeStats = stripRxDerivedKeys(stats);
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    console.log('🔍 updateStoreMonthlySummary - 開始:', { yearMonth, storeId, userId: user?.id });
    
    if (!user) {
      console.error('❌ updateStoreMonthlySummary - 用戶未登入');
      return { success: false, error: '未登入' };
    }

    // 檢查權限：需要是管理員或該門市的店長
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, job_title')
      .eq('id', user.id)
      .single();

    console.log('👤 updateStoreMonthlySummary - 用戶資料:', { role: profile?.role, job_title: profile?.job_title });

    const isAdmin = ['admin', 'supervisor', 'area_manager'].includes(profile?.role || '');
    
    // 檢查是否為該門市的店長（可能有多筆記錄，例如 supervisor + store_manager）
    const { data: storeManagerRecords, error: smError } = await supabase
      .from('store_managers')
      .select('id, role_type')
      .eq('user_id', user.id)
      .eq('store_id', storeId);
    
    const storeManager = storeManagerRecords && storeManagerRecords.length > 0;

    const debugInfo = {
      userId: user.id,
      role: profile?.role,
      job_title: profile?.job_title,
      isAdmin,
      hasStoreManagerRecord: storeManager,
      storeManagerRecordsCount: storeManagerRecords?.length || 0,
      storeManagerData: storeManagerRecords,
      storeId,
      yearMonth
    };

    console.log('🏪 updateStoreMonthlySummary - 店長檢查:', debugInfo);

    if (!isAdmin && !storeManager) {
      console.error('❌ updateStoreMonthlySummary - 權限不足:', debugInfo);
      return { 
        success: false, 
        error: '您沒有權限修改此門市的資料',
        debug: debugInfo // 包含診斷資訊
      };
    }

    // 補丁 188：名單未初始化不可填寫門市月摘要。
    if (!(await isMonthInitialized(createAdminClient(), storeId, yearMonth))) {
      return { success: false, error: NOT_INITIALIZED_MESSAGE };
    }

    // 檢查是否已存在
    const { data: existing, error: existError } = await supabase
      .from('monthly_store_summary')
      .select('id')
      .eq('year_month', yearMonth)
      .eq('store_id', storeId)
      .maybeSingle();

    console.log('📊 updateStoreMonthlySummary - 現有資料:', { existing, existError });

    if (existing) {
      // 更新
      console.log('🔄 updateStoreMonthlySummary - 執行更新:', stats);
      const { error } = await supabase
        .from('monthly_store_summary')
        .update({
          ...safeStats,
          updated_at: new Date().toISOString()
        })
        .eq('id', existing.id);

      if (error) {
        console.error('❌ updateStoreMonthlySummary - 更新失敗:', error);
        return { success: false, error: error.message };
      }
      console.log('✅ updateStoreMonthlySummary - 更新成功');
    } else {
      // 新增
      console.log('➕ updateStoreMonthlySummary - 執行新增:', stats);
      const { error } = await supabase
        .from('monthly_store_summary')
        .insert({
          year_month: yearMonth,
          store_id: storeId,
          ...safeStats,
          total_employees: 0,
          confirmed_count: 0,
          store_status: 'in_progress'
        });

      if (error) {
        console.error('❌ updateStoreMonthlySummary - 新增失敗:', error);
        return { success: false, error: error.message };
      }
      console.log('✅ updateStoreMonthlySummary - 新增成功');
    }

    revalidatePath('/monthly-status');
    return { success: true };
  } catch (error: any) {
    console.error('❌ updateStoreMonthlySummary - 未預期錯誤:', error);
    return { success: false, error: error.message };
  }
}

/**
 * 檢查用戶對每月狀態的權限
 */
export async function checkMonthlyStatusPermissions() {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    
    if (!user) {
      return { 
        success: false, 
        error: '未登入',
        canViewStats: false,
        canViewSupportHours: false,
        canEditSupportHours: false,
        canEditSupportBonus: false,
        canAddEmployee: false,
        canAccessActivityManagement: false,
        canViewPerformance: false,
        canViewMonthlyBonusDetail: false,
        canConfirmStatus: false,
        canRevertStatus: false,
        canUnconfirmStatus: false,
        canExportMonthlyDownload: false
      };
    }

    // 一次載入權限快照，12 個旗標在記憶體內判斷（原本每個旗標各 2–3 次資料庫往返）
    const snapshot = await loadMonthlyPermissionSnapshot(supabase, user.id);
    const canViewStats = snapshot.has('monthly.status.view_stats');
    const canViewSupportHours = snapshot.has('monthly.allowance.view_support_hours');
    const canEditSupportHours = snapshot.has('monthly.allowance.edit_support_hours');
    const canEditSupportBonus = snapshot.has('monthly.allowance.edit_support_bonus');
    const canAddEmployee = snapshot.has('monthly.status.add_employee');
    // 活動檢視入口：view_all，或 view_own（第一階段含舊 view）且至少有一筆 store_managers 任命
    const canAccessActivityManagement = await canEnterCampaignViewWithSnapshot(supabase, user.id, snapshot);
    const canViewPerformance = snapshot.has('monthly.status.view_performance');
    const canViewMonthlyBonusDetail = snapshot.has('monthly.status.bonus_detail.view');
    const canConfirmStatus = snapshot.has('monthly.status.confirm');
    const canRevertStatus = snapshot.has('monthly.status.revert');
    const canUnconfirmStatus = snapshot.has('monthly.status.unconfirm');
    const canExportMonthlyDownload = snapshot.has('monthly.export.download');

    return {
      success: true,
      canViewStats,
      canViewSupportHours,
      canEditSupportHours,
      canEditSupportBonus,
      canAddEmployee,
      canAccessActivityManagement,
      canViewPerformance,
      canViewMonthlyBonusDetail,
      canConfirmStatus,
      canRevertStatus,
      canUnconfirmStatus,
      canExportMonthlyDownload
    };
  } catch (error: any) {
    console.error('檢查每月狀態權限錯誤:', error);
    return {
      success: false,
      error: error.message,
      canViewStats: false,
      canViewSupportHours: false,
      canEditSupportHours: false,
      canEditSupportBonus: false,
      canAddEmployee: false,
      canAccessActivityManagement: false,
      canViewPerformance: false,
      canViewMonthlyBonusDetail: false,
      canConfirmStatus: false,
      canRevertStatus: false,
      canUnconfirmStatus: false,
      canExportMonthlyDownload: false
    };
  }
}
