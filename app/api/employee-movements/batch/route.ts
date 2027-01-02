import { getMovementDateError } from '@/lib/employee-movement-date';
import { STATUS_MOVEMENT_TYPES, isSupersededMovement } from '@/lib/employee-movement-backfill';
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { isMonthInitialized, movementInitNotice } from '@/lib/monthly-staff/init-gate';
import { requirePermission } from '@/lib/permissions/check';
import {
  syncOnboardingPharmacistToMonthlyStaffStatus,
  syncPromotionPositionToMonthlyStaffStatus,
  syncEmployeePromotionTimelineToMonthlyStaffStatus,
} from '@/lib/monthly-staff/promotion-position-sync';
import { syncOnboardingPharmacistToEmployeeMaster } from '@/lib/pharmacist/onboarding-master-sync';
import { dualBlockedRows, dualCheckTargets, dualActiveKey } from '@/lib/workspace/dual-store';
import { getPromotionLevelFromNotes } from '@/lib/monthly-staff/promotion-level';

type MovementType = 'onboarding' | 'promotion' | 'acting_manager' | 'leave_without_pay' | 'return_to_work' | 'pass_probation' | 'resignation' | 'store_transfer';

interface MovementInput {
  employee_code: string;
  employee_name: string;
  movement_type: MovementType;
  store_id?: string; // 任職門市（入職時必填）
  onboarding_is_pharmacist?: boolean; // 入職時是否為藥師
  birthday?: string; // 入職時必填生日
  position?: string; // 升職或代理異動時使用
  newbie_level?: string; // 升職為新人/行政時的階級
  effective_date: string;
  notes?: string;
  from_store_id?: string; // 調店：原任職門市
  to_store_id?: string;   // 調店：新任職門市
}

function normalizePromotionPosition(position?: string, newbieLevel?: string) {
  const rawPosition = String(position || '').trim();
  const rawLevel = String(newbieLevel || '').trim();

  if (rawPosition === '行政(過階)' || rawLevel === '過階行政') {
    return { position: '行政', newbie_level: '過階行政' };
  }

  if (rawPosition === '行政(未過階)' || rawLevel === '未過階行政') {
    return { position: '行政', newbie_level: '未過階行政' };
  }

  return { position: rawPosition, newbie_level: rawLevel };
}

function getYearMonth(date: string) {
  return String(date || '').slice(0, 7);
}

function getDaysInMonth(yearMonth: string) {
  const [year, month] = yearMonth.split('-').map(Number);
  return new Date(year, month, 0).getDate();
}

function getOnboardingOrganizationUnitId(movement: MovementInput) {
  const rawStoreId = String(movement.store_id || '').trim();
  if (movement.movement_type !== 'onboarding' || !rawStoreId.startsWith('org:')) {
    return null;
  }
  return rawStoreId.slice(4);
}

async function syncStoreTransferMonthlyStatus(
  adminSupabase: ReturnType<typeof createAdminClient>,
  movement: MovementInput
) {
  if (movement.movement_type !== 'store_transfer' || !movement.from_store_id || !movement.to_store_id) {
    return;
  }

  const employeeCode = movement.employee_code.toUpperCase();
  const transferYearMonth = getYearMonth(movement.effective_date);
  const transferDate = new Date(movement.effective_date);
  const transferDay = transferDate.getDate();
  const mmdd = `${String(transferDate.getMonth() + 1).padStart(2, '0')}/${String(transferDay).padStart(2, '0')}`;

  const [{ data: fromStore }, { data: toStore }] = await Promise.all([
    adminSupabase.from('stores').select('store_name').eq('id', movement.from_store_id).maybeSingle(),
    adminSupabase.from('stores').select('store_name').eq('id', movement.to_store_id).maybeSingle(),
  ]);

  // 補丁 188：未初始化的（門市, 月份）不寫名單（異動本身照常）；初始化時自動帶入。
  const fromInitialized = await isMonthInitialized(adminSupabase, movement.from_store_id, transferYearMonth);

  const { data: fromMonthRecord } = await adminSupabase
    .from('monthly_staff_status')
    .select('id, status')
    .eq('year_month', transferYearMonth)
    .eq('store_id', movement.from_store_id)
    .eq('employee_code', employeeCode)
    .maybeSingle();

  if (fromInitialized && fromMonthRecord?.id && fromMonthRecord.status !== 'confirmed') {
    const daysInMonth = getDaysInMonth(transferYearMonth);
    await adminSupabase
      .from('monthly_staff_status')
      .update({
        monthly_status: 'transferred_out',
        work_days: Math.max(transferDay - 1, 0),
        total_days_in_month: daysInMonth,
        partial_month_reason: '調出店',
        partial_month_notes: `${mmdd}調出至${toStore?.store_name || movement.to_store_id}`,
        is_manually_added: false,
        updated_at: new Date().toISOString(),
      })
      .eq('id', fromMonthRecord.id);
  }

  const { data: initializedMonths } = await adminSupabase
    .from('monthly_staff_status')
    .select('year_month')
    .eq('store_id', movement.to_store_id)
    .gte('year_month', transferYearMonth)
    .order('year_month', { ascending: true });

  const monthList = Array.from(
    new Set((initializedMonths || []).map((m: any) => String(m.year_month || '')))
  ).filter(Boolean);

  for (let i = monthList.length - 1; i >= 0; i--) {
    if (!(await isMonthInitialized(adminSupabase, movement.to_store_id, monthList[i]))) monthList.splice(i, 1);
  }

  if (monthList.length === 0) {
    return;
  }

  const { data: targetEmployee } = await adminSupabase
    .from('store_employees')
    .select('user_id, employee_name, current_position, position, employment_type, is_pharmacist, start_date')
    .eq('employee_code', employeeCode)
    .eq('store_id', movement.to_store_id)
    .order('last_movement_date', { ascending: false })
    .limit(1)
    .maybeSingle();

  let resolvedStartDate = targetEmployee?.start_date || null;
  if (!resolvedStartDate) {
    const { data: firstOnboarding } = await adminSupabase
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

  for (const ym of monthList) {
    const daysInMonth = getDaysInMonth(ym);
    const isEffectiveMonth = ym === transferYearMonth;
    const monthlyStatus = isEffectiveMonth ? 'transferred_in' : 'full_month';
    const workDays = isEffectiveMonth ? Math.max(daysInMonth - transferDay + 1, 0) : daysInMonth;
    const partialMonthReason = isEffectiveMonth ? '調入店' : null;
    const partialMonthNotes = isEffectiveMonth
      ? `${mmdd}自${fromStore?.store_name || movement.from_store_id}調入`
      : null;

    const { data: exists } = await adminSupabase
      .from('monthly_staff_status')
      .select('id, status')
      .eq('year_month', ym)
      .eq('store_id', movement.to_store_id)
      .eq('employee_code', employeeCode)
      .maybeSingle();

    if (exists?.status === 'confirmed') {
      continue;
    }

    if (exists?.id) {
      await adminSupabase
        .from('monthly_staff_status')
        .update({
          monthly_status: monthlyStatus,
          work_days: workDays,
          total_days_in_month: daysInMonth,
          partial_month_reason: partialMonthReason,
          partial_month_notes: partialMonthNotes,
          is_manually_added: false,
          updated_at: new Date().toISOString(),
        })
        .eq('id', exists.id);
      continue;
    }

    await adminSupabase
      .from('monthly_staff_status')
      .insert({
        year_month: ym,
        store_id: movement.to_store_id,
        user_id: targetEmployee?.user_id || null,
        employee_code: employeeCode,
        employee_name: movement.employee_name || targetEmployee?.employee_name || '',
        position: targetEmployee?.current_position || targetEmployee?.position || '',
        employment_type: targetEmployee?.employment_type || 'full_time',
        is_pharmacist: Boolean(targetEmployee?.is_pharmacist),
        start_date: resolvedStartDate,
        monthly_status: monthlyStatus,
        work_days: workDays,
        total_days_in_month: daysInMonth,
        work_hours: targetEmployee?.employment_type === 'part_time' ? 0 : null,
        is_dual_position: false,
        has_manager_bonus: false,
        is_supervisor_rotation: false,
        is_acting_manager: false,
        partial_month_reason: partialMonthReason,
        partial_month_days: null,
        partial_month_notes: partialMonthNotes,
        extra_tasks: null,
        is_manually_added: false,
        status: 'draft',
      });
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const adminSupabase = createAdminClient();
    
    // 檢查權限
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ success: false, error: '未登入' }, { status: 401 });
    }

    // 使用 RBAC 權限檢查
    const permission = await requirePermission(user.id, 'employee.promotion.batch');
    if (!permission.allowed) {
      return NextResponse.json(
        { success: false, error: permission.message },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { movements: inputMovements } = body as { movements: MovementInput[] };

    if (!inputMovements || inputMovements.length === 0) {
      return NextResponse.json({ success: false, error: '缺少異動資料' }, { status: 400 });
    }

    const movements = inputMovements.map((movement) =>
      movement.movement_type === 'promotion' && movement.position === '代理店長'
        ? { ...movement, movement_type: 'acting_manager' as const }
        : movement
    );

    const onboardingOrganizationUnitIds = Array.from(
      new Set(
        movements
          .map(getOnboardingOrganizationUnitId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const organizationUnitById = new Map<string, any>();

    if (onboardingOrganizationUnitIds.length > 0) {
      const { data: organizationUnits, error: organizationUnitError } = await adminSupabase
        .from('organization_units')
        .select('id, code, name, type, status')
        .in('id', onboardingOrganizationUnitIds);

      if (organizationUnitError) {
        return NextResponse.json({
          success: false,
          error: organizationUnitError.message
        }, { status: 500 });
      }

      (organizationUnits || []).forEach((unit: any) => organizationUnitById.set(unit.id, unit));

      const missingUnitId = onboardingOrganizationUnitIds.find(id => !organizationUnitById.has(id));
      if (missingUnitId) {
        return NextResponse.json({
          success: false,
          error: `找不到入職任職組織單位：${missingUnitId}`
        }, { status: 400 });
      }

      const inactiveUnit = (organizationUnits || []).find((unit: any) => unit.status !== 'active');
      if (inactiveUnit) {
        return NextResponse.json({
          success: false,
          error: `入職任職組織單位 ${inactiveUnit.code || inactiveUnit.name} 已停用`
        }, { status: 400 });
      }
    }

    // 驗證所有資料
    for (const movement of movements) {
      const dateError = getMovementDateError(movement.effective_date);
      if (dateError) return NextResponse.json({ success: false, error: `員工 ${movement.employee_code || ''}：${dateError}` }, { status: 400 });
      if (!movement.employee_code || !movement.employee_name || !movement.movement_type || !movement.effective_date) {
        return NextResponse.json({ 
          success: false, 
          error: `員工 ${movement.employee_code || movement.employee_name} 資料不完整` 
        }, { status: 400 });
      }

      // 如果是升職，必須提供職位
      const normalizedPromotion = movement.movement_type === 'promotion'
        ? normalizePromotionPosition(movement.position, movement.newbie_level)
        : null;

      if (movement.movement_type === 'promotion' && !normalizedPromotion?.position) {
        return NextResponse.json({ 
          success: false, 
          error: `員工 ${movement.employee_code} 升職需要指定職位` 
        }, { status: 400 });
      }

      if (
        movement.movement_type === 'promotion' &&
        normalizedPromotion?.position === '新人' &&
        !normalizedPromotion.newbie_level
      ) {
        return NextResponse.json({
          success: false,
          error: `員工 ${movement.employee_code} 升職為新人需要指定新人等級`
        }, { status: 400 });
      }

      if (
        movement.movement_type === 'promotion' &&
        normalizedPromotion?.position === '行政' &&
        !normalizedPromotion.newbie_level
      ) {
        return NextResponse.json({
          success: false,
          error: `員工 ${movement.employee_code} 升職為行政需要指定行政(過階)或行政(未過階)`
        }, { status: 400 });
      }

      if (movement.movement_type === 'acting_manager' && movement.position !== '代理店長') {
        return NextResponse.json({
          success: false,
          error: `員工 ${movement.employee_code} 的代理異動職位必須為代理店長`
        }, { status: 400 });
      }

      // 如果是入職，必須提供生日
      if (movement.movement_type === 'onboarding') {
        const birthday = String(movement.birthday || '').trim();
        if (!birthday) {
          return NextResponse.json({
            success: false,
            error: `員工 ${movement.employee_code} 入職需要填寫生日`
          }, { status: 400 });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday)) {
          return NextResponse.json({
            success: false,
            error: `員工 ${movement.employee_code} 生日格式錯誤，請使用 YYYY-MM-DD`
          }, { status: 400 });
        }
      }

      // 如果是調店，必須提供原任職門市和新任職門市
      if (movement.movement_type === 'store_transfer') {
        if (!movement.from_store_id || !movement.to_store_id) {
          return NextResponse.json({ 
            success: false, 
            error: `員工 ${movement.employee_code} 調店需要指定原任職門市和新任職門市` 
          }, { status: 400 });
        }
        if (movement.from_store_id === movement.to_store_id) {
          return NextResponse.json({ 
            success: false, 
            error: `員工 ${movement.employee_code} 調店的原任職門市和新任職門市不能相同` 
          }, { status: 400 });
        }
      }
    }

    // X5：雙店長期間不能登記調店、離職、留職停薪（與 Vue 版一致；請先登記取消雙店長）。
    {
      const dualRows = movements.map((m) => ({ employee_code: String(m.employee_code || ''), effective_date: m.effective_date, movement_type: m.movement_type as string }));
      const activeSet = new Set<string>();
      for (const target of dualCheckTargets(dualRows)) {
        const { data: on, error: dualErr } = await adminSupabase.rpc('workspace_dual_active_on', { p_code: target.code, p_date: target.date });
        if (dualErr) return NextResponse.json({ success: false, error: '無法確認雙店長狀態，請稍後重試' }, { status: 503 });
        if (on === true) activeSet.add(dualActiveKey(target.code, target.date));
      }
      const blocked = dualBlockedRows(dualRows, activeSet);
      if (blocked.length) {
        return NextResponse.json({ success: false, error: blocked.map((b) => `第 ${b.row} 筆：${b.message}`).join('；') }, { status: 409 });
      }
    }

    // 為每筆記錄準備資料
    const movementRecords: any[] = [];
    const promotionPositionSyncInputs = [];
    const seenMovementKeys = new Set<string>();
    
    for (const movement of movements) {
      const onboardingOrganizationUnitId = getOnboardingOrganizationUnitId(movement);
      const onboardingOrganizationUnit = onboardingOrganizationUnitId
        ? organizationUnitById.get(onboardingOrganizationUnitId)
        : null;

      const normalizedPromotion = movement.movement_type === 'promotion'
        ? normalizePromotionPosition(movement.position, movement.newbie_level)
        : null;
      const duplicateKey = [
        movement.employee_code.toUpperCase(),
        movement.effective_date,
        movement.movement_type,
        ...(normalizedPromotion
          ? [normalizedPromotion.position, normalizedPromotion.newbie_level || '']
          : []),
      ].join('|');

      if (seenMovementKeys.has(duplicateKey)) {
        console.log(`跳過本批次重複記錄: ${duplicateKey}`);
        continue;
      }
      seenMovementKeys.add(duplicateKey);

      // 升職需連同職位與階段比對，允許同日分別記錄一階、二階新人。
      const { data: existingRecords, error: existingRecordsError } = await adminSupabase
        .from('employee_movement_history')
        .select('id, new_value, notes')
        .eq('employee_code', movement.employee_code.toUpperCase())
        .eq('movement_date', movement.effective_date)
        .eq('movement_type', movement.movement_type);

      if (existingRecordsError) {
        return NextResponse.json({
          success: false,
          error: `檢查既有異動記錄失敗：${existingRecordsError.message}`
        }, { status: 500 });
      }

      const existingRecord = (existingRecords || []).find((record: any) => {
        if (!normalizedPromotion) return true;

        const existingPromotion = normalizePromotionPosition(
          record.new_value || '',
          getPromotionLevelFromNotes(record.notes) || undefined
        );

        return existingPromotion.position === normalizedPromotion.position &&
          (existingPromotion.newbie_level || '') === (normalizedPromotion.newbie_level || '');
      });

      if (existingRecord) {
        console.log(`跳過重複記錄: ${duplicateKey}`);
        continue; // 跳過重複記錄
      }

      // 查詢員工的當前資料
      const { data: empData } = await adminSupabase
        .from('store_employees')
        .select('position, current_position, store_id, employment_status')
        .eq('employee_code', movement.employee_code.toUpperCase())
        .eq('is_active', true)
        .single();

      let oldValue = null;
      let newValue = null;

      // 根據異動類型設定新舊值
      if (movement.movement_type === 'promotion') {
        const normalizedPromotion = normalizePromotionPosition(movement.position, movement.newbie_level);
        oldValue = empData?.current_position || empData?.position || null;
        newValue = normalizedPromotion.position;
        movement.position = normalizedPromotion.position;
        movement.newbie_level = normalizedPromotion.newbie_level;
      } else if (movement.movement_type === 'acting_manager') {
        oldValue = empData?.current_position || empData?.position || null;
        newValue = '代理店長';
      } else if (movement.movement_type === 'store_transfer') {
        // 調店：查詢原門市名稱和新門市名稱
        const { data: fromStore } = await adminSupabase
          .from('stores')
          .select('store_name')
          .eq('id', movement.from_store_id)
          .single();
        const { data: toStore } = await adminSupabase
          .from('stores')
          .select('store_name')
          .eq('id', movement.to_store_id)
          .single();
        oldValue = fromStore?.store_name || movement.from_store_id || null;
        newValue = toStore?.store_name || movement.to_store_id || null;
      } else if (movement.movement_type === 'onboarding') {
        oldValue = null;
        newValue = onboardingOrganizationUnit
          ? `${onboardingOrganizationUnit.code} ${onboardingOrganizationUnit.name}`
          : 'active';
      } else if (movement.movement_type === 'leave_without_pay') {
        oldValue = empData?.employment_status || 'active';
        newValue = 'leave_without_pay';
      } else if (movement.movement_type === 'return_to_work') {
        oldValue = empData?.employment_status || 'leave_without_pay';
        newValue = 'active';
      } else if (movement.movement_type === 'resignation') {
        oldValue = empData?.employment_status || 'active';
        newValue = 'resigned';
      } else if (movement.movement_type === 'pass_probation') {
        oldValue = empData?.current_position || empData?.position || null;
        newValue = empData?.current_position || empData?.position || '過試用期';
      }

      // 入職時使用前端傳入的 store_id，因為新員工尚未存在於 store_employees
      const recordStoreId = movement.movement_type === 'onboarding'
        ? (onboardingOrganizationUnitId ? null : (movement.store_id || null))
        : movement.movement_type === 'store_transfer'
          ? (movement.to_store_id || empData?.store_id || null)
          : (empData?.store_id || movement.store_id || null);

      const onboardingIsPharmacist = movement.movement_type === 'onboarding'
        ? Boolean(movement.onboarding_is_pharmacist)
        : null;

      const promotionLevelNote = movement.movement_type === 'promotion' && movement.newbie_level
        ? movement.position === '新人'
          ? `新人等級:${movement.newbie_level}`
          : movement.position === '行政'
            ? `行政階級:${movement.newbie_level}`
            : ''
        : '';
      const normalizedNotes = movement.movement_type === 'onboarding'
        ? [
            movement.notes || '',
            `是否藥師:${onboardingIsPharmacist ? '是' : '否'}`,
            onboardingOrganizationUnit ? `任職組織:${onboardingOrganizationUnit.code} ${onboardingOrganizationUnit.name}` : '',
          ].filter(Boolean).join('；')
        : promotionLevelNote
          ? `${movement.notes || ''}${movement.notes ? '；' : ''}${promotionLevelNote}`
          : (movement.notes || null);

      movementRecords.push({
        employee_code: movement.employee_code.toUpperCase(),
        employee_name: movement.employee_name,
        store_id: recordStoreId,
        movement_type: movement.movement_type,
        onboarding_is_pharmacist: onboardingIsPharmacist,
        movement_date: movement.effective_date,
        new_value: newValue,
        old_value: oldValue,
        notes: normalizedNotes,
        created_by: user.id
      });

      if (movement.movement_type === 'promotion' && newValue) {
        promotionPositionSyncInputs.push({
          employee_code: movement.employee_code,
          effective_date: movement.effective_date,
          position: newValue,
          newbie_level: ['新人', '行政'].includes(String(newValue)) ? (movement.newbie_level || null) : null,
        });
      }
    }

    // 如果所有記錄都是重複的
    if (movementRecords.length === 0) {
      return NextResponse.json({
        success: false,
        error: '所有異動記錄均已存在，沒有新增任何記錄'
      }, { status: 400 });
    }

    // 補登過去的異動不得改壞主檔：寫入前先查這些人既有的狀態類異動（含本批被當成重複而跳過的；查詢失敗就整批不寫）
    let existingStatusMovements: { employee_code: string; movement_type: string; movement_date: string }[] = [];
    const statusRecords = movements.filter((movement) =>
      (STATUS_MOVEMENT_TYPES as readonly string[]).includes(movement.movement_type)
    );
    if (statusRecords.length > 0) {
      const earliestDate = statusRecords.map((movement) => movement.effective_date).sort()[0];
      const { data: laterMovements, error: laterMovementsError } = await adminSupabase
        .from('employee_movement_history')
        .select('employee_code, movement_type, movement_date')
        .in('employee_code', Array.from(new Set(statusRecords.map((movement) => movement.employee_code.toUpperCase()))))
        .in('movement_type', [...STATUS_MOVEMENT_TYPES])
        .gt('movement_date', earliestDate);
      if (laterMovementsError) {
        return NextResponse.json({
          success: false,
          error: `檢查既有異動記錄失敗：${laterMovementsError.message}`
        }, { status: 500 });
      }
      existingStatusMovements = laterMovements || [];
    }

    // 批次插入異動記錄
    const { data, error } = await adminSupabase
      .from('employee_movement_history')
      .insert(movementRecords)
      .select();

    if (error) {
      console.error('Error creating movement records:', error);
      return NextResponse.json({ 
        success: false, 
        error: error.message 
      }, { status: 500 });
    }

    const employmentStatusMovements = movementRecords.filter((movement) =>
      ['resignation', 'leave_without_pay', 'return_to_work', 'onboarding'].includes(movement.movement_type)
    );

    for (const movement of employmentStatusMovements) {
      // 已有較晚的狀態異動：只留歷史，主檔狀態以最新一筆為準（資料庫觸發器同規則）
      if (isSupersededMovement(movement, existingStatusMovements)) continue;

      const employeeCode = movement.employee_code.toUpperCase();
      const nextStatus =
        movement.movement_type === 'resignation'
          ? 'resigned'
          : movement.movement_type === 'leave_without_pay'
            ? 'leave_without_pay'
            : 'active';

      const { error: statusSyncError } = await adminSupabase
        .from('store_employees')
        .update({
          employee_name: movement.employee_name,
          is_active: nextStatus !== 'resigned',
          employment_status: nextStatus,
          last_movement_date: movement.movement_date,
          last_movement_type: movement.movement_type,
          updated_at: new Date().toISOString(),
        })
        .eq('employee_code', employeeCode);

      if (statusSyncError) {
        console.error('Store employee status sync warning:', statusSyncError);
        return NextResponse.json({
          success: false,
          error: `同步員工主檔狀態失敗：${statusSyncError.message}`,
        }, { status: 500 });
      }
    }

    // 入職異動補寫生日到員工主檔（員工管理頁來源）
    const onboardingWithBirthday = movements.filter(
      (m) => m.movement_type === 'onboarding' && !!m.birthday
    );

    if (onboardingWithBirthday.length > 0) {
      const onboardingCodes = Array.from(
        new Set(onboardingWithBirthday.map((m) => m.employee_code.toUpperCase()))
      );

      const { data: existingEmployees } = await adminSupabase
        .from('store_employees')
        .select('employee_code')
        .in('employee_code', onboardingCodes);

      const existingCodeSet = new Set(
        (existingEmployees || []).map((e: any) => String(e.employee_code).toUpperCase())
      );

      for (const movement of onboardingWithBirthday) {
        const employeeCode = movement.employee_code.toUpperCase();
        const isPartTime = employeeCode.startsWith('FKPT');
        const birthday = String(movement.birthday || '').trim();
        const onboardingOrganizationUnitId = getOnboardingOrganizationUnitId(movement);

        if (existingCodeSet.has(employeeCode)) {
          // 已存在時只更新必要欄位，避免覆蓋既有資料；補登的入職已有較晚的狀態異動時只寫生日（到職日空白由觸發器補），不動到職日與姓名，也不把藥師身分改成否
          const superseded = isSupersededMovement(
            { employee_code: employeeCode, movement_type: 'onboarding', movement_date: movement.effective_date },
            existingStatusMovements
          );
          await adminSupabase
            .from('store_employees')
            .update({
              birthday,
              ...(superseded ? {} : {
                employee_name: movement.employee_name,
                start_date: movement.effective_date || null,
                is_pharmacist: Boolean(movement.onboarding_is_pharmacist),
              }),
              updated_at: new Date().toISOString(),
            })
            .eq('employee_code', employeeCode);
        } else if (!onboardingOrganizationUnitId) {
          // 不存在時補建主檔，讓員工管理可直接看到生日
          await adminSupabase
            .from('store_employees')
            .insert({
              employee_code: employeeCode,
              employee_name: movement.employee_name,
              position: null,
              current_position: null,
              start_date: movement.effective_date || null,
              birthday,
              employment_type: isPartTime ? 'part_time' : 'full_time',
              is_pharmacist: Boolean(movement.onboarding_is_pharmacist),
              is_active: true,
              store_id: movement.store_id || null,
            });
        }
      }
    }

    // 入職勾「是藥師」一律同步員工主檔（不論有無生日）；只會改成 true，不自動改回 false
    try {
      await syncOnboardingPharmacistToEmployeeMaster(
        adminSupabase,
        movements
          .filter((m) => m.movement_type === 'onboarding')
          .map((m) => ({ employee_code: m.employee_code, is_pharmacist: Boolean(m.onboarding_is_pharmacist) }))
      );
    } catch (masterSyncError) {
      console.error('Onboarding pharmacist master sync warning:', masterSyncError);
      return NextResponse.json({
        success: false,
        error: masterSyncError instanceof Error ? masterSyncError.message : '同步員工主檔藥師身分失敗'
      }, { status: 500 });
    }

    const organizationOnboardingMovements = movements.filter(
      (m) => m.movement_type === 'onboarding' && !!getOnboardingOrganizationUnitId(m)
    );

    if (organizationOnboardingMovements.length > 0) {
      const employeeCodes = Array.from(
        new Set(organizationOnboardingMovements.map((m) => m.employee_code.toUpperCase()))
      );
      const { data: profiles } = await adminSupabase
        .from('profiles')
        .select('id, employee_code')
        .in('employee_code', employeeCodes);
      const profileByCode = new Map(
        (profiles || []).map((profile: any) => [String(profile.employee_code || '').toUpperCase(), profile])
      );

      for (const movement of organizationOnboardingMovements) {
        const employeeCode = movement.employee_code.toUpperCase();
        const profile = profileByCode.get(employeeCode);
        const organizationUnitId = getOnboardingOrganizationUnitId(movement);
        if (!profile?.id || !organizationUnitId) {
          continue;
        }

        const effectiveFrom = movement.effective_date || new Date().toISOString().slice(0, 10);

        await adminSupabase
          .from('organization_memberships')
          .update({
            status: 'inactive',
            effective_to: effectiveFrom,
            is_primary: false,
            updated_by: user.id,
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', profile.id)
          .eq('membership_type', 'primary_department')
          .eq('status', 'active')
          .is('effective_to', null);

        const { data: existingMembership } = await adminSupabase
          .from('organization_memberships')
          .select('id')
          .eq('user_id', profile.id)
          .eq('organization_unit_id', organizationUnitId)
          .eq('membership_type', 'primary_department')
          .maybeSingle();

        if (existingMembership?.id) {
          await adminSupabase
            .from('organization_memberships')
            .update({
              status: 'active',
              effective_from: effectiveFrom,
              effective_to: null,
              is_primary: true,
              membership_role: 'member',
              updated_by: user.id,
              updated_at: new Date().toISOString(),
            })
            .eq('id', existingMembership.id);
        } else {
          await adminSupabase
            .from('organization_memberships')
            .insert({
              organization_unit_id: organizationUnitId,
              user_id: profile.id,
              membership_role: 'member',
              membership_type: 'primary_department',
              effective_from: effectiveFrom,
              effective_to: null,
              status: 'active',
              is_primary: true,
              created_by: user.id,
              updated_by: user.id,
            });
        }
      }
    }

    const onboardingPharmacistSyncInputs = movements
      .filter((m) => m.movement_type === 'onboarding')
      .map((movement) => ({
        employee_code: movement.employee_code,
        effective_date: movement.effective_date,
        is_pharmacist: Boolean(movement.onboarding_is_pharmacist),
      }));

    try {
      await syncOnboardingPharmacistToMonthlyStaffStatus(
        adminSupabase,
        onboardingPharmacistSyncInputs
      );
    } catch (syncError) {
      console.error('Onboarding pharmacist monthly status sync warning:', syncError);
      return NextResponse.json({
        success: false,
        error: syncError instanceof Error ? syncError.message : '同步入職藥師身分失敗'
      }, { status: 500 });
    }

    // DB trigger should handle the same update, but this app-level sync keeps
    // existing monthly snapshots correct when a legacy environment lacks it.
    try {
      await syncPromotionPositionToMonthlyStaffStatus(adminSupabase, promotionPositionSyncInputs);
    } catch (syncError) {
      console.error('Promotion monthly status sync warning:', syncError);
      return NextResponse.json({
        success: false,
        error: syncError instanceof Error ? syncError.message : '同步升職月度職位失敗'
      }, { status: 500 });
    }

    const actingManagerAffectedDates = new Map<string, string>();
    for (const movement of movementRecords.filter((item) => item.movement_type === 'acting_manager')) {
      const currentDate = actingManagerAffectedDates.get(movement.employee_code);
      if (!currentDate || movement.movement_date < currentDate) {
        actingManagerAffectedDates.set(movement.employee_code, movement.movement_date);
      }
    }

    try {
      for (const [employeeCode, effectiveDate] of Array.from(actingManagerAffectedDates.entries())) {
        await syncEmployeePromotionTimelineToMonthlyStaffStatus(
          adminSupabase,
          employeeCode,
          effectiveDate,
          true
        );
      }
    } catch (syncError) {
      console.error('Acting manager monthly status sync warning:', syncError);
      return NextResponse.json({
        success: false,
        error: syncError instanceof Error ? syncError.message : '同步代理店長標記失敗'
      }, { status: 500 });
    }

    const transferMovements = movements.filter((m) => m.movement_type === 'store_transfer');
    for (const movement of transferMovements) {
      try {
        await syncStoreTransferMonthlyStatus(adminSupabase, movement);
      } catch (syncError) {
        console.error('Store transfer monthly status sync warning:', syncError);
      }
    }

    const skippedCount = movements.length - data.length;
    const message = skippedCount > 0 
      ? `成功建立 ${data.length} 筆異動記錄（跳過 ${skippedCount} 筆重複記錄），已自動更新員工狀態`
      : `成功建立 ${data.length} 筆異動記錄，已自動更新員工狀態`;

    // 補丁 188：未初始化月份不寫名單（異動照常），提示初始化時會自動帶入。
    const initNotice = await movementInitNotice(adminSupabase, movements.map((m) => ({
      storeIds: m.movement_type === 'store_transfer'
        ? [m.from_store_id, m.to_store_id]
        : [movementRecords.find((r) => r.employee_code === String(m.employee_code).toUpperCase() && r.movement_date === m.effective_date)?.store_id],
      date: m.effective_date,
    })));

    return NextResponse.json({
      success: true,
      created: data.length,
      skipped: skippedCount,
      message: initNotice ? `${message}。${initNotice}` : message
    });

  } catch (error: any) {
    console.error('Unexpected error:', error);
    return NextResponse.json(
      { success: false, error: error.message || '處理失敗' },
      { status: 500 }
    );
  }
}
