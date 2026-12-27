import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { hasPermission } from '@/lib/permissions/check';
import { createStoreCodeMatcher } from '@/lib/store-code-match';
import { cardKind, familyBase } from '@/lib/purchase-card';
import { importFailureReason } from '@/lib/purchase-import-error';

const REQUIRED_HEADERS = [
  '門市代號',
  '銷售日期',
  '銷售序號',
  '會員編號',
  '會員名稱',
  '品號',
  '品名',
  '數量',
  '總金額',
];

function normalizeText(value: unknown) {
  return String(value ?? '').trim();
}

function normalizeName(value: unknown) {
  return normalizeText(value).replace(/\s+/g, '').toUpperCase();
}

function normalizeCode(value: unknown) {
  return normalizeText(value).toUpperCase().replace(/\s+/g, '');
}

function normalizeStoreCode(value: unknown) {
  const raw = normalizeCode(value);
  if (/^\d+(\.0+)?$/.test(raw)) {
    return String(Number(raw)).padStart(4, '0');
  }
  return raw;
}

function parseNumber(value: unknown) {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number') {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed?.y && parsed?.m && parsed?.d) {
      return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }

  if (value instanceof Date && !isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }

  const text = normalizeText(value).replace(/[./]/g, '-');
  const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return null;
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function getYearMonthFromSaleDate(value: unknown) {
  const saleDate = parseDate(value);
  return saleDate ? saleDate.slice(0, 7) : null;
}

function getCell(row: Record<string, unknown>, header: string) {
  return row[header] ?? null;
}

function isTotalRow(row: Record<string, unknown>) {
  const markerFields = ['門市代號', '銷售日期', '銷售序號', '發票編號', '會員編號', '會員名稱', '品號', '品名'];
  const markerText = markerFields
    .map((field) => normalizeText(row[field]))
    .filter(Boolean)
    .join(' ')
    .toUpperCase();
  if (['合計', '總計', '小計', 'TOTAL', 'SUM'].some((marker) => markerText.includes(marker))) {
    return true;
  }

  const hasAmountValue = ['總金額', '毛利', '總成本', '數量'].some((field) => normalizeText(row[field]) !== '');
  const hasRequiredDetail =
    normalizeText(row['門市代號']) !== '' ||
    normalizeText(row['銷售日期']) !== '' ||
    normalizeText(row['會員編號']) !== '' ||
    normalizeText(row['會員名稱']) !== '' ||
    normalizeText(row['品號']) !== '' ||
    normalizeText(row['品名']) !== '';

  return hasAmountValue && !hasRequiredDetail;
}

function buildRowsFromWorksheet(sheet: XLSX.WorkSheet) {
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null });
  if (rawRows.length < 3) {
    throw new Error('Excel 資料不足，第一列應為 GridBand1，第二列應為欄位列');
  }

  const headerRow = rawRows[1].map((cell) => normalizeText(cell));
  const missingHeaders = REQUIRED_HEADERS.filter((header) => !headerRow.includes(header));
  if (missingHeaders.length > 0) {
    throw new Error(`Excel 缺少必要欄位：${missingHeaders.join('、')}`);
  }

  return rawRows.slice(2)
    .map((values, index) => {
      const row: Record<string, unknown> = {};
      headerRow.forEach((header, headerIndex) => {
        if (header) row[header] = values[headerIndex] ?? null;
      });
      return { rowNumber: index + 3, row };
    })
    .filter(({ row }) => Object.values(row).some((value) => value !== null && value !== ''))
    .filter(({ row }) => !isTotalRow(row));
}

// 整月約 5,000 筆，寫入上限由補丁 175 放寬到 60 秒，網站端也要等得夠久。
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ success: false, error: '未登入' }, { status: 401 });

    const canImport = await hasPermission(user.id, 'employee_purchase.import');
    if (!canImport) {
      return NextResponse.json({ success: false, error: '無員工購物匯入權限' }, { status: 403 });
    }

    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) return NextResponse.json({ success: false, error: '請選擇 Excel 檔案' }, { status: 400 });
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      return NextResponse.json({ success: false, error: '僅支援 .xlsx 或 .xls 檔案' }, { status: 400 });
    }

    const workbook = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: 'buffer', cellDates: false });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const parsedRows = buildRowsFromWorksheet(sheet);
    const saleMonthCounts = new Map<string, number>();
    parsedRows.forEach(({ row }) => {
      const saleMonth = getYearMonthFromSaleDate(getCell(row, '銷售日期'));
      if (saleMonth) saleMonthCounts.set(saleMonth, (saleMonthCounts.get(saleMonth) || 0) + 1);
    });

    const saleMonths = Array.from(saleMonthCounts.keys()).sort();
    if (saleMonths.length === 0) {
      return NextResponse.json({ success: false, error: '無法從銷售日期判定匯入月份，請確認銷售日期格式為 YYYY/MM/DD HH:MM' }, { status: 400 });
    }
    if (saleMonths.length > 1) {
      return NextResponse.json({
        success: false,
        error: `Excel 銷售日期包含多個月份：${saleMonths.join('、')}，請拆成單一月份後再匯入`,
      }, { status: 400 });
    }

    const yearMonth = saleMonths[0];

    const admin = createAdminClient();
    const { data: stores, error: storesError } = await admin
      .from('stores')
      .select('id, store_code, is_active');
    if (storesError) throw storesError;

    const matchStore = createStoreCodeMatcher(stores || []);

    const { data: staffRows, error: staffError } = await admin
      .from('monthly_staff_status')
      .select('id, store_id, employee_code, employee_name, position')
      .eq('year_month', yearMonth);
    if (staffError) throw staffError;

    const { data: employeeRows, error: employeeError } = await admin
      .from('store_employees')
      .select('employee_code, employee_name, current_position, position, employment_status, is_active, updated_at');
    if (employeeError) throw employeeError;

    const { data: promotionRows, error: promotionError } = await admin
      .from('employee_movement_history')
      .select('employee_code, new_value, movement_date, created_at')
      .eq('movement_type', 'promotion')
      .not('new_value', 'is', null)
      .order('movement_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (promotionError) throw promotionError;

    const latestPromotionByCode = new Map<string, any>();
    (promotionRows || []).forEach((promotion: any) => {
      const code = normalizeCode(promotion.employee_code);
      if (code && !latestPromotionByCode.has(code)) latestPromotionByCode.set(code, promotion);
    });

    const { data: latestStaffRows, error: latestStaffError } = await admin
      .from('monthly_staff_status')
      .select('employee_code, position, year_month, updated_at')
      .not('employee_code', 'is', null)
      .not('position', 'is', null)
      .order('year_month', { ascending: false })
      .order('updated_at', { ascending: false });
    if (latestStaffError) throw latestStaffError;

    const latestMonthlyPositionByCode = new Map<string, any>();
    (latestStaffRows || []).forEach((staff: any) => {
      const code = normalizeCode(staff.employee_code);
      if (code && !latestMonthlyPositionByCode.has(code)) latestMonthlyPositionByCode.set(code, staff);
    });

    const employeeByCode = new Map<string, any>();
    const employeeByName = new Map<string, any[]>();
    (employeeRows || []).forEach((employee: any) => {
      const code = normalizeCode(employee.employee_code);
      const name = normalizeName(employee.employee_name);
      if (code && !employeeByCode.has(code)) employeeByCode.set(code, employee);
      if (name) {
        const list = employeeByName.get(name) || [];
        list.push(employee);
        employeeByName.set(name, list);
      }
    });

    const staffByCode = new Map<string, any>();
    const staffByName = new Map<string, any[]>();
    (staffRows || []).forEach((staff: any) => {
      const code = normalizeCode(staff.employee_code);
      const name = normalizeName(staff.employee_name);
      if (code) staffByCode.set(code, staff);
      if (name) {
        const list = staffByName.get(name) || [];
        list.push(staff);
        staffByName.set(name, list);
      }
    });

    const errors: string[] = [];
    const skippedRows: { row: number; amount: number; reason: string }[] = [];
    const records = parsedRows.map(({ row, rowNumber }) => {
      const storeCode = normalizeStoreCode(getCell(row, '門市代號'));
      const memberCode = normalizeCode(getCell(row, '會員編號'));
      const memberName = normalizeText(getCell(row, '會員名稱'));
      const saleDate = parseDate(getCell(row, '銷售日期'));
      const storeMatch = matchStore(getCell(row, '門市代號'));
      const storeId = storeMatch.storeId;

      const reasons: string[] = [];
      if (storeMatch.storeId === null) {
        const rawStoreCode = normalizeText(getCell(row, '門市代號'));
        reasons.push(storeMatch.candidates.length > 1
          ? `門市代號「${rawStoreCode}」對應多個門市（${storeMatch.candidates.join('、')}）`
          : `找不到門市代號「${rawStoreCode}」`);
      }
      if (!saleDate) reasons.push('銷售日期格式無法解析');
      if (reasons.length > 0) {
        errors.push(...reasons.map((reason) => `第 ${rowNumber} 列：${reason}`));
        skippedRows.push({ row: rowNumber, amount: parseNumber(getCell(row, '總金額')), reason: reasons.join('；') });
      }

      // 親屬卡與關係戶卡不是員工本人，不用姓名去配員工；歸戶在查詢時依卡號判斷（補丁 174）。
      const kind = cardKind(memberCode);
      const canMatchName = kind === 'self' && !!memberName;

      let matchedStaff = memberCode ? staffByCode.get(memberCode) : null;
      let matchStatus: 'employee_code' | 'employee_name' | 'ambiguous' | 'unmatched' = matchedStaff ? 'employee_code' : 'unmatched';
      let matchedEmployee = memberCode ? employeeByCode.get(memberCode) : null;

      if (!matchedStaff && canMatchName) {
        const nameMatches = staffByName.get(normalizeName(memberName)) || [];
        if (nameMatches.length === 1) {
          matchedStaff = nameMatches[0];
          matchStatus = 'employee_name';
        } else if (nameMatches.length > 1) {
          matchStatus = 'ambiguous';
        }
      }

      if (!matchedEmployee && canMatchName) {
        const employeeNameMatches = employeeByName.get(normalizeName(memberName)) || [];
        if (employeeNameMatches.length === 1) {
          matchedEmployee = employeeNameMatches[0];
          if (!matchedStaff && matchStatus !== 'ambiguous') {
            matchStatus = 'employee_name';
          }
        }
      }

      if (matchedEmployee && !matchedStaff && memberCode && normalizeCode(matchedEmployee.employee_code) === memberCode) {
        matchStatus = 'employee_code';
      }

      const employeePosition =
        normalizeText(latestPromotionByCode.get(normalizeCode(matchedEmployee?.employee_code || matchedStaff?.employee_code || memberCode))?.new_value) ||
        normalizeText(latestMonthlyPositionByCode.get(normalizeCode(matchedEmployee?.employee_code || matchedStaff?.employee_code || memberCode))?.position) ||
        normalizeText(matchedEmployee?.current_position) ||
        normalizeText(matchedEmployee?.position) ||
        normalizeText(matchedStaff?.position) ||
        null;

      return {
        year_month: yearMonth,
        store_id: storeId,
        store_code: storeCode || null,
        sale_date: saleDate,
        sale_sequence: normalizeText(getCell(row, '銷售序號')) || null,
        invoice_number: normalizeText(getCell(row, '發票編號')) || null,
        invoice_status: normalizeText(getCell(row, '發票狀態')) || null,
        member_code: memberCode || null,
        member_name: memberName || null,
        member_mobile: normalizeText(getCell(row, '會員手機')) || null,
        member_phone: normalizeText(getCell(row, '會員電話')) || null,
        product_code: normalizeText(getCell(row, '品號')) || null,
        product_name: normalizeText(getCell(row, '品名')) || null,
        unit: normalizeText(getCell(row, '單位')) || null,
        quantity: parseNumber(getCell(row, '數量')),
        gross_profit: parseNumber(getCell(row, '毛利')),
        unit_price: parseNumber(getCell(row, '單價')),
        unit_cost: parseNumber(getCell(row, '單位成本')),
        cash_discount: parseNumber(getCell(row, '現金折讓')),
        total_amount: parseNumber(getCell(row, '總金額')),
        document_note: normalizeText(getCell(row, '單據備註')) || null,
        shift_name: normalizeText(getCell(row, '班別')) || null,
        machine: normalizeText(getCell(row, '機台')) || null,
        cashier: normalizeText(getCell(row, '收銀')) || null,
        total_cost: parseNumber(getCell(row, '總成本')),
        price_discount_amount: parseNumber(getCell(row, '變價折讓金額')),
        employee_code: matchedEmployee?.employee_code || matchedStaff?.employee_code || null,
        employee_name: matchedEmployee?.employee_name || matchedStaff?.employee_name || null,
        employee_position: employeePosition,
        matched_staff_status_id: matchedStaff?.id || null,
        match_status: matchStatus,
        raw_row: row,
      };
    });

    const validRecords = records.filter((record) => record.store_id && record.sale_date);
    if (validRecords.length === 0) {
      return NextResponse.json({ success: false, error: `沒有可匯入資料。${errors.slice(0, 5).join('；')}`, errors }, { status: 400 });
    }

    // 有列無法匯入時先回報，由使用者決定要不要繼續；此時還沒有寫入任何資料。
    if (skippedRows.length > 0 && formData.get('allow_skipped') !== '1') {
      return NextResponse.json({
        success: false,
        needs_confirm: true,
        error: `有 ${skippedRows.length} 列無法匯入，尚未寫入任何資料`,
        year_month: yearMonth,
        importable: validRecords.length,
        skipped: skippedRows.length,
        skipped_amount: skippedRows.reduce((sum, item) => sum + item.amount, 0),
        skipped_rows: skippedRows,
      }, { status: 409 });
    }

    const mismatchedMonthRecords = validRecords.filter((record) => record.sale_date?.slice(0, 7) !== yearMonth);
    if (mismatchedMonthRecords.length > 0) {
      return NextResponse.json({
        success: false,
        error: '銷售日期月份與系統判定月份不一致，已取消匯入，請重新檢查 Excel 銷售日期',
      }, { status: 400 });
    }

    const matchedCount = validRecords.filter((record) => record.match_status === 'employee_code' || record.match_status === 'employee_name').length;
    // 歸戶後的分類筆數，只用在匯入結果與匯入紀錄。
    const relationCount = validRecords.filter((record) => cardKind(record.member_code) === 'relation').length;
    const familyCount = validRecords.filter((record) => {
      const base = familyBase(record.member_code);
      return !!base && (employeeByCode.has(base) || staffByCode.has(base));
    }).length;
    const unmatchedCount = validRecords.length - matchedCount - familyCount - relationCount;
    const totalAmount = validRecords.reduce((sum, record) => sum + Number(record.total_amount || 0), 0);

    // 整月換新在資料庫同一個交易內完成並核對筆數與金額；不符或中途失敗就整筆取消，原本資料不變（補丁 174）。
    const batchId = randomUUID();
    const { error: replaceError } = await admin.rpc('employee_purchase_replace_month', {
      p_batch: {
        id: batchId,
        year_month: yearMonth,
        file_name: file.name,
        imported_by: user.id,
        row_count: validRecords.length,
        matched_count: matchedCount,
        unmatched_count: unmatchedCount,
        total_amount: totalAmount,
        notes: errors.length ? errors.slice(0, 20).join('；') : null,
      },
      p_rows: validRecords,
    });
    if (replaceError) {
      console.error('Error replacing employee purchase month:', replaceError);
      // 連線中斷時可能其實已經寫完，用匯入紀錄確認，避免報錯結果。
      const { data: saved, error: savedError } = await admin
        .from('employee_purchase_import_batches').select('id').eq('id', batchId).maybeSingle();
      if (savedError) {
        return NextResponse.json({ success: false, error: `無法確認 ${yearMonth} 是否匯入成功，請重新查詢該月份，看最後匯入時間有沒有更新` }, { status: 500 });
      }
      if (!saved) {
        const reason = importFailureReason(replaceError);
        return NextResponse.json({ success: false, error: `匯入失敗，${yearMonth} 原本的資料沒有變更。原因：${reason}` }, { status: 500 });
      }
    }

    return NextResponse.json({
      success: true,
      imported: validRecords.length,
      skipped: skippedRows.length,
      matched: matchedCount,
      unmatched: unmatchedCount,
      family: familyCount,
      relation: relationCount,
      total_amount: totalAmount,
      year_month: yearMonth,
      errors,
    });
  } catch (error: any) {
    console.error('Error importing employee purchases:', error);
    return NextResponse.json({ success: false, error: error.message || '匯入員工購物資料失敗' }, { status: 500 });
  }
}
