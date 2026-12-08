// 舊版 /general-affairs 頁面的入口檢查（總務第一期 A 組，規格 2.1：舊版頁面補入口開關檢查）。
// 規則與新版導覽相同：登入者要有「進入總務服務中心」（general_affairs.service_center.access，入口總開關），
// 或有任何一個總務服務中心入口權限（GA_CENTER_CODES：設備、料件、庫存、廠商、水電、維修工單、商品財產盤點交接…）；管理員類角色與舊版一樣放行。
// 所以只有「靠店長／名單身分」進來的人，在沒勾入口開關時進不去；原本就有總務權限的人不受影響（M9「回舊版」退路不弄壞）。
import { createAdminClient } from '@/lib/supabase/server';
import { GA_CENTER_CODES } from '@/lib/workspace/general-affairs/access';
import { resolveAccess } from '@/lib/workspace/permission-semantics';

/** 純函式：給定使用者的角色指派資料，回傳能不能進舊版總務服務中心頁面。 */
export function canEnterGaCenterFromAssignments(assignments: any[] | null | undefined, profileRole: string | null | undefined, now: number = Date.now()): boolean {
  const { has } = resolveAccess(assignments as any, profileRole, now);
  return has(...GA_CENTER_CODES);
}

export async function canEnterGaCenterLegacy(userId: string): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const [assignments, profile] = await Promise.all([
      admin
        .from('user_roles')
        .select('is_active,expires_at,role:roles(code,role_permissions(is_allowed,permission:permissions(code,is_active)))')
        .eq('user_id', userId)
        .eq('is_active', true),
      admin.from('profiles').select('role').eq('id', userId).maybeSingle(),
    ]);
    if (assignments.error) throw assignments.error;
    return canEnterGaCenterFromAssignments(assignments.data as any[], (profile.data as any)?.role ?? null);
  } catch (error) {
    // 查不到權限時不放行（寧可擋下也不要讓沒資格的人進去）。
    console.error('舊版總務入口權限檢查失敗:', error);
    return false;
  }
}

export const GA_CENTER_DENIED_MESSAGE = '沒有進入總務服務中心的權限。請聯絡管理員在角色權限頁勾選「進入總務服務中心」。';
