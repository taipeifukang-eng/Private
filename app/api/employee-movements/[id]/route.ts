import { getMovementDateError } from '@/lib/employee-movement-date';
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { movementInitNotice } from '@/lib/monthly-staff/init-gate';
import { hasPermission, requirePermission } from '@/lib/permissions/check';
import { syncOnboardingPharmacistToEmployeeMaster } from '@/lib/pharmacist/onboarding-master-sync';
import {
  resolveOfficialPositionBeforeDate,
  syncOnboardingPharmacistToMonthlyStaffStatus,
  syncEmployeePromotionTimelineToMonthlyStaffStatus,
  syncMovementEmployeeNameToMonthlyStaffStatus,
} from '@/lib/monthly-staff/promotion-position-sync';


function normalizePromotionPosition(position: string, newbieLevel?: string | null) {
  const rawPosition = String(position || '').trim();
  const rawLevel = String(newbieLevel || '').trim();

  if (rawPosition === '行政(過階)' || rawLevel === '過階行政') {
    return { position: '行政', newbieLevel: '過階行政' };
  }

  if (rawPosition === '行政(未過階)' || rawLevel === '未過階行政') {
    return { position: '行政', newbieLevel: '未過階行政' };
  }

  return { position: rawPosition, newbieLevel: rawLevel || null };
}

function mergePromotionLevelNote(notes: string | null, position: string, newbieLevel: string | null) {
  const baseNotes = String(notes || '')
    .split('；')
    .map((part) => part.trim())
    .filter((part) => part && !/^(行政階級|新人等級)[:：]/.test(part));

  if (position === '行政' && newbieLevel) {
    baseNotes.push(`行政階級:${newbieLevel}`);
  }

  if (position === '新人' && newbieLevel) {
    baseNotes.push(`新人等級:${newbieLevel}`);
  }

  return baseNotes.length > 0 ? baseNotes.join('；') : null;
}

function getEarlierDate(a: string, b: string) {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

async function canManageMovements(userId: string) {
  return (
    await hasPermission(userId, 'employee.movement.manage') ||
    await hasPermission(userId, 'employee.manage') ||
    await hasPermission(userId, 'employee.promotion.batch')
  );
}

/**
 * 編輯人員異動歷史記錄
 * PATCH /api/employee-movements/[id]
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const supabase = await createClient();
    const adminSupabase = createAdminClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { success: false, error: '未登入' },
        { status: 401 }
      );
    }

    if (!(await canManageMovements(user.id))) {
      return NextResponse.json(
        { success: false, error: '權限不足，無法編輯人員異動記錄' },
        { status: 403 }
      );
    }

    const { data: movement, error: fetchError } = await adminSupabase
      .from('employee_movement_history')
      .select('id, employee_code, employee_name, store_id, movement_type, movement_date, new_value, old_value, notes, onboarding_is_pharmacist')
      .eq('id', params.id)
      .maybeSingle();

    if (fetchError || !movement) {
      return NextResponse.json(
        { success: false, error: '找不到該異動記錄' },
        { status: 404 }
      );
    }

    const body = await request.json();
    const employeeName = String(body.employee_name ?? movement.employee_name ?? '').trim();
    const movementDate = String(body.movement_date ?? movement.movement_date ?? '').trim();
    const notes = String(body.notes ?? '').trim() || null;

    if (!employeeName) {
      return NextResponse.json(
        { success: false, error: '請填寫姓名' },
        { status: 400 }
      );
    }

    const dateError = getMovementDateError(movementDate);
    if (dateError) {
      return NextResponse.json(
        { success: false, error: dateError },
        { status: 400 }
      );
    }

    let newValue = movement.new_value;
    let oldValue = movement.old_value;
    let normalizedNotes = notes;

    if (movement.movement_type === 'promotion') {
      oldValue = await resolveOfficialPositionBeforeDate(
        adminSupabase,
        movement.employee_code,
        movementDate,
        movement.old_value
      );

      const normalizedPromotion = normalizePromotionPosition(
        String(body.new_value ?? body.position ?? movement.new_value ?? ''),
        body.newbie_level
      );

      if (!normalizedPromotion.position) {
        return NextResponse.json(
          { success: false, error: '升職異動必須填寫新職位' },
          { status: 400 }
        );
      }

      if (normalizedPromotion.position === '新人' && !normalizedPromotion.newbieLevel) {
        return NextResponse.json(
          { success: false, error: '升職為新人時必須填寫新人等級' },
          { status: 400 }
        );
      }

      if (normalizedPromotion.position === '行政' && !normalizedPromotion.newbieLevel) {
        return NextResponse.json(
          { success: false, error: '升職為行政時必須填寫行政階級' },
          { status: 400 }
        );
      }

      newValue = normalizedPromotion.position;
      normalizedNotes = mergePromotionLevelNote(notes, normalizedPromotion.position, normalizedPromotion.newbieLevel);
    } else if (movement.movement_type === 'acting_manager') {
      newValue = '代理店長';
    }

    const { data: duplicate } = await adminSupabase
      .from('employee_movement_history')
      .select('id')
      .eq('employee_code', String(movement.employee_code).toUpperCase())
      .eq('movement_date', movementDate)
      .eq('movement_type', movement.movement_type)
      .neq('id', params.id)
      .maybeSingle();

    if (duplicate) {
      return NextResponse.json(
        { success: false, error: '同員工、同日期、同異動類型的紀錄已存在' },
        { status: 409 }
      );
    }

    const { data: updated, error: updateError } = await adminSupabase
      .from('employee_movement_history')
      .update({
        employee_name: employeeName,
        movement_date: movementDate,
        new_value: newValue,
        old_value: oldValue,
        notes: normalizedNotes,
        onboarding_is_pharmacist: typeof body.onboarding_is_pharmacist === 'boolean'
          ? body.onboarding_is_pharmacist
          : movement.onboarding_is_pharmacist,
      })
      .eq('id', params.id)
      .select()
      .single();

    if (updateError) {
      console.error('Error updating movement record:', updateError);
      return NextResponse.json(
        { success: false, error: updateError.message },
        { status: 500 }
      );
    }

    const affectedFromDate = getEarlierDate(String(movement.movement_date), movementDate);

    if (employeeName !== movement.employee_name) {
      const { error: employeeUpdateError } = await adminSupabase
        .from('store_employees')
        .update({
          employee_name: employeeName,
          updated_at: new Date().toISOString(),
        })
        .eq('employee_code', String(movement.employee_code).toUpperCase());

      if (employeeUpdateError) {
        return NextResponse.json(
          { success: false, error: `同步員工主檔姓名失敗：${employeeUpdateError.message}` },
          { status: 500 }
        );
      }

      await syncMovementEmployeeNameToMonthlyStaffStatus(
        adminSupabase,
        movement.employee_code,
        employeeName,
        affectedFromDate
      );
    }

    if (movement.movement_type === 'promotion' || movement.movement_type === 'acting_manager') {
      await syncEmployeePromotionTimelineToMonthlyStaffStatus(
        adminSupabase,
        movement.employee_code,
        affectedFromDate,
        movement.movement_type === 'acting_manager' || movement.new_value === '代理店長' || updated.new_value === '代理店長'
      );
    }

    // 入職勾「是藥師」同步員工主檔（只改成 true；改回「否」不自動動主檔）
    if (movement.movement_type === 'onboarding' && updated.onboarding_is_pharmacist === true) {
      try {
        await syncOnboardingPharmacistToEmployeeMaster(adminSupabase, [{
          employee_code: movement.employee_code,
          is_pharmacist: true,
        }]);
      } catch (masterSyncError) {
        return NextResponse.json(
          { success: false, error: masterSyncError instanceof Error ? masterSyncError.message : '同步員工主檔藥師身分失敗' },
          { status: 500 }
        );
      }
    }

    if (
      movement.movement_type === 'onboarding' &&
      (
        movementDate !== movement.movement_date ||
        (
          typeof body.onboarding_is_pharmacist === 'boolean' &&
          body.onboarding_is_pharmacist !== movement.onboarding_is_pharmacist
        )
      )
    ) {
      await syncOnboardingPharmacistToMonthlyStaffStatus(adminSupabase, [{
        employee_code: movement.employee_code,
        effective_date: affectedFromDate,
        is_pharmacist: Boolean(updated.onboarding_is_pharmacist),
      }]);
    }

    // 補丁 188：改了生效日期時，未初始化月份不寫名單，提示會在初始化時帶入。
    const initNotice = movementDate !== movement.movement_date
      ? await movementInitNotice(adminSupabase, [{ storeIds: [movement.store_id], date: movementDate }])
      : null;
    const message = movement.movement_type === 'acting_manager'
      ? '已更新代理異動，並同步生效月份後的代理店長標記'
      : movement.movement_type === 'promotion'
      ? '已更新升職異動，並同步重算生效月份後的月度職位'
      : movement.movement_type === 'onboarding'
        ? '已更新入職異動，並同步生效月份後的藥師身分'
        : '已更新人員異動記錄';
    return NextResponse.json({
      success: true,
      data: updated,
      message: initNotice ? `${message}。${initNotice}` : message
    });
  } catch (error: any) {
    console.error('Unexpected error:', error);
    return NextResponse.json(
      { success: false, error: error.message || '編輯失敗' },
      { status: 500 }
    );
  }
}

/**
 * 刪除人員異動歷史記錄
 * DELETE /api/employee-movements/[id]
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const supabase = await createClient();
    const adminSupabase = createAdminClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { success: false, error: '未登入' },
        { status: 401 }
      );
    }

    // 檢查權限
    const permission = await requirePermission(user.id, 'employee.promotion.delete');
    if (!permission.allowed) {
      return NextResponse.json(
        { success: false, error: '權限不足，無法刪除人員異動記錄' },
        { status: 403 }
      );
    }

    // 檢查記錄是否存在
    const { data: movement, error: fetchError } = await adminSupabase
      .from('employee_movement_history')
      .select('id, employee_code, employee_name, movement_type, movement_date, new_value')
      .eq('id', params.id)
      .single();

    if (fetchError || !movement) {
      return NextResponse.json(
        { success: false, error: '找不到該異動記錄' },
        { status: 404 }
      );
    }

    // 刪除記錄
    const { error: deleteError } = await adminSupabase
      .from('employee_movement_history')
      .delete()
      .eq('id', params.id);

    if (deleteError) {
      console.error('Error deleting movement record:', deleteError);
      return NextResponse.json(
        { success: false, error: deleteError.message },
        { status: 500 }
      );
    }

    if (movement.movement_type === 'promotion' || movement.movement_type === 'acting_manager') {
      await syncEmployeePromotionTimelineToMonthlyStaffStatus(
        adminSupabase,
        movement.employee_code,
        movement.movement_date,
        movement.movement_type === 'acting_manager' || movement.new_value === '代理店長'
      );
    }

    return NextResponse.json({
      success: true,
      message: `已刪除 ${movement.employee_name} (${movement.employee_code}) 的異動記錄`
    });

  } catch (error: any) {
    console.error('Unexpected error:', error);
    return NextResponse.json(
      { success: false, error: error.message || '刪除失敗' },
      { status: 500 }
    );
  }
}
