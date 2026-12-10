import { describe, expect, it } from 'vitest';
import {
  ACTION_FROM, EXPORT_DEFAULT_STATUSES, FLOW_ACTIONS, PR_ACTIONS, PR_ACTION_LABELS, PR_EVENT_LABELS, PR_STATUSES, PR_STATUS_LABELS, PR_SUBMITTED_STATUSES, PR_UNPAID_FILTER, PR_UNPAID_STATUSES,
  availableActions, canTransition, defaultExpenseCategoryCode, holdsQuota, isEditable, isLocked, isUnpaid, legacyStatus, missingDimensionLines, missingDimensionsMessage, nextStatus,
  parseExportStatuses, parseRequestFilters, prepayBalance, validateActionPayload, validateExpenseCategoryPayload, validateLineDims, validateLines, voidReasonRequired,
  type PrAction, type PrStatus,
} from '@/lib/workspace/general-affairs/payment-request-rules';
import { lockedFields, lockMessage, validateDimsPayload, validateUtilityUpdatePayload } from '@/lib/workspace/general-affairs/utility-payment-rules';
import { planAutoPay } from '@/lib/workspace/general-affairs/auto-pay-rules';
import { HOME_ITEMS, MENU_PAYLOAD } from '@/lib/workspace/general-affairs/home-rules';
import { buildPaperPrint } from '@/lib/workspace/general-affairs/payment-print-rules';

// 第一期 C 組單元測試：六狀態機（全轉換矩陣）、額度占用、動作可用性、舊→新對應、水電帳單鎖定與自動付款範圍、使用單位與費用類別驗證、篩選與匯出狀態、列印。
const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const q = (s: string) => new URLSearchParams(s);

describe('六狀態與動作表', () => {
  it('狀態與中文標籤：草稿、待送簽、已送財會、退回補件、已付款、已作廢', () => {
    expect([...PR_STATUSES]).toEqual(['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID']);
    expect(PR_STATUS_LABELS).toEqual({ DRAFT: '草稿', PENDING_SIGN: '待送簽', SENT_TO_FINANCE: '已送財會', RETURNED: '退回補件', PAID: '已付款', VOID: '已作廢' });
    expect(Object.values(PR_STATUS_LABELS).join('')).not.toContain('已送出');
  });
  it('動作與中文標籤', () => {
    expect([...PR_ACTIONS]).toEqual(['submit', 'send_finance', 'return', 'resubmit', 'mark_paid', 'void', 'note', 'refresh_bank', 'set_dimensions']);
    expect(PR_ACTION_LABELS.submit).toBe('送簽');
    expect(PR_ACTION_LABELS.send_finance).toBe('送財會');
    expect(PR_ACTION_LABELS.return).toBe('退回補件');
    expect(PR_ACTION_LABELS.resubmit).toBe('補完送回待送簽');
    expect(Object.values(PR_ACTION_LABELS).join('')).not.toContain('退回草稿');
  });
  it('全轉換矩陣（6 狀態 × 9 動作）：每個格子都對照規格 1.2 的動作表', () => {
    const expected: Record<PrAction, Partial<Record<PrStatus, PrStatus>>> = {
      submit: { DRAFT: 'PENDING_SIGN' },
      send_finance: { PENDING_SIGN: 'SENT_TO_FINANCE' },
      return: { PENDING_SIGN: 'RETURNED', SENT_TO_FINANCE: 'RETURNED' },
      resubmit: { RETURNED: 'PENDING_SIGN' },
      mark_paid: { SENT_TO_FINANCE: 'PAID' },
      void: { DRAFT: 'VOID', PENDING_SIGN: 'VOID', SENT_TO_FINANCE: 'VOID', RETURNED: 'VOID', PAID: 'VOID' },
      note: { DRAFT: 'DRAFT', PENDING_SIGN: 'PENDING_SIGN', SENT_TO_FINANCE: 'SENT_TO_FINANCE', RETURNED: 'RETURNED', PAID: 'PAID' },
      refresh_bank: { DRAFT: 'DRAFT', RETURNED: 'RETURNED' },
      set_dimensions: { PENDING_SIGN: 'PENDING_SIGN', SENT_TO_FINANCE: 'SENT_TO_FINANCE', PAID: 'PAID' },
    };
    let legal = 0;
    for (const a of PR_ACTIONS) for (const s of PR_STATUSES) {
      const to = expected[a][s] ?? null;
      expect(nextStatus(s, a), `${s} + ${a}`).toBe(to);
      expect(canTransition(s, a)).toBe(to !== null);
      if (to) legal += 1;
    }
    expect(legal).toBe(21);
    expect(ACTION_FROM.mark_paid).toEqual(['SENT_TO_FINANCE']);
  });
  it('不可跳步的所有非法路徑', () => {
    const illegal: Array<[PrStatus, PrAction]> = [
      ['DRAFT', 'send_finance'], ['DRAFT', 'mark_paid'], ['DRAFT', 'return'], ['DRAFT', 'resubmit'],
      ['PENDING_SIGN', 'mark_paid'], ['PENDING_SIGN', 'submit'], ['PENDING_SIGN', 'resubmit'],
      ['SENT_TO_FINANCE', 'send_finance'], ['SENT_TO_FINANCE', 'submit'], ['SENT_TO_FINANCE', 'resubmit'],
      ['RETURNED', 'send_finance'], ['RETURNED', 'mark_paid'], ['RETURNED', 'return'], ['RETURNED', 'submit'],
      ['PAID', 'return'], ['PAID', 'mark_paid'], ['PAID', 'send_finance'], ['PAID', 'submit'],
    ];
    for (const [s, a] of illegal) expect(canTransition(s, a), `${s} + ${a}`).toBe(false);
    for (const a of PR_ACTIONS) expect(canTransition('VOID', a)).toBe(false);
  });
  it('只有流程動作會改變狀態；note、refresh_bank、set_dimensions 狀態不變', () => {
    for (const a of PR_ACTIONS) {
      for (const s of PR_STATUSES) {
        const to = nextStatus(s, a);
        if (to && !FLOW_ACTIONS.includes(a)) expect(to).toBe(s);
      }
    }
  });
  it('動作可用性：每個狀態列出可按的動作；沒有管理權限一律沒有動作', () => {
    expect(availableActions('DRAFT', true).sort()).toEqual(['note', 'refresh_bank', 'submit', 'void']);
    expect(availableActions('PENDING_SIGN', true).sort()).toEqual(['note', 'return', 'send_finance', 'set_dimensions', 'void']);
    expect(availableActions('SENT_TO_FINANCE', true).sort()).toEqual(['mark_paid', 'note', 'return', 'set_dimensions', 'void']);
    expect(availableActions('RETURNED', true).sort()).toEqual(['note', 'refresh_bank', 'resubmit', 'void']);
    expect(availableActions('PAID', true).sort()).toEqual(['note', 'set_dimensions', 'void']);
    expect(availableActions('VOID', true)).toEqual([]);
    for (const s of PR_STATUSES) expect(availableActions(s, false)).toEqual([]);
  });
  it('可編輯＝草稿與退回補件；鎖定＝已付款與已作廢；待送簽、已送財會內容鎖定但可退回', () => {
    expect(PR_STATUSES.filter((s) => isEditable(s))).toEqual(['DRAFT', 'RETURNED']);
    expect(PR_STATUSES.filter((s) => isLocked(s))).toEqual(['PAID', 'VOID']);
    expect(isEditable('PENDING_SIGN')).toBe(false);
    expect(canTransition('PENDING_SIGN', 'return')).toBe(true);
  });
  it('作廢原因：草稿以外都必填', () => {
    expect(voidReasonRequired('DRAFT')).toBe(false);
    for (const s of ['PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID'] as const) expect(voidReasonRequired(s)).toBe(true);
  });
  it('額度占用：只有已作廢釋放（退回補件仍占）', () => {
    for (const s of PR_STATUSES) expect(holdsQuota(s)).toBe(s !== 'VOID');
    expect(holdsQuota('RETURNED')).toBe(true);
  });
  it('未付款範圍與首頁待辦：待送簽＋已送財會＋退回補件', () => {
    expect([...PR_UNPAID_STATUSES]).toEqual(['PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED']);
    expect(PR_STATUSES.filter(isUnpaid)).toEqual(['PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED']);
    expect(HOME_ITEMS.pay_submitted.payload).toEqual({ status: PR_UNPAID_FILTER });
    expect(MENU_PAYLOAD.payment_requests).toEqual({ status: PR_UNPAID_FILTER });
  });
  it('舊→新對應：DRAFT→DRAFT、SUBMITTED→PENDING_SIGN、PAID→PAID、VOID→VOID', () => {
    expect(legacyStatus('DRAFT')).toBe('DRAFT');
    expect(legacyStatus('SUBMITTED')).toBe('PENDING_SIGN');
    expect(legacyStatus('PAID')).toBe('PAID');
    expect(legacyStatus('VOID')).toBe('VOID');
    expect(legacyStatus('OTHER')).toBeNull();
    // 轉換前後額度占用不變：舊的「非作廢」都還占額度
    for (const old of ['DRAFT', 'SUBMITTED', 'PAID']) expect(holdsQuota(legacyStatus(old)!)).toBe(true);
    expect(holdsQuota(legacyStatus('VOID')!)).toBe(false);
  });
  it('事件標籤涵蓋六狀態用語', () => {
    for (const k of ['create', 'update', 'submit', 'send_finance', 'return', 'resubmit', 'mark_paid', 'void', 'note', 'refresh_bank', 'set_dimensions', 'prepay_refund', 'cancel_auto_pay']) expect(PR_EVENT_LABELS[k], k).toBeTruthy();
    expect(PR_EVENT_LABELS.return).toBe('退回補件');
    expect(PR_EVENT_LABELS.resubmit).toBe('補完送回待送簽');
  });
});

describe('動作 payload', () => {
  it('退回補件原因必填、≤ 200 字；作廢原因依狀態；備註必填', () => {
    expect(() => validateActionPayload('return', 'PENDING_SIGN', {})).toThrow('請填寫退回補件原因');
    expect(() => validateActionPayload('return', 'SENT_TO_FINANCE', { reason: '   ' })).toThrow('請填寫退回補件原因');
    expect(validateActionPayload('return', 'SENT_TO_FINANCE', { reason: ' 缺附件 ' })).toEqual({ reason: '缺附件' });
    expect(() => validateActionPayload('return', 'PENDING_SIGN', { reason: 'x'.repeat(201) })).toThrow('不可超過 200');
    expect(() => validateActionPayload('void', 'RETURNED', {})).toThrow('請填寫作廢原因');
    expect(validateActionPayload('void', 'DRAFT', {})).toEqual({ reason: null });
    expect(validateActionPayload('send_finance', 'PENDING_SIGN', {})).toEqual({});
    expect(validateActionPayload('resubmit', 'RETURNED', {})).toEqual({});
  });
  it('set_dimensions：lines 必填、每列要有明細 id、欄位白名單、宿舍預留不開放', () => {
    expect(() => validateActionPayload('set_dimensions', 'PAID', {})).toThrow('請提供要補填的明細');
    expect(() => validateActionPayload('set_dimensions', 'PAID', { lines: [{ line_id: 'x' }] })).toThrow('明細格式錯誤');
    expect(() => validateActionPayload('set_dimensions', 'PAID', { lines: [{ line_id: U, amount: 1 }] })).toThrow('不支援的補填欄位');
    expect(() => validateActionPayload('set_dimensions', 'PAID', { lines: [{ line_id: U, usage_unit_type: 'DORM', usage_unit_id: V }] })).toThrow('宿舍目前還不開放');
    expect(validateActionPayload('set_dimensions', 'PAID', { lines: [{ line_id: U, usage_unit_type: 'store', usage_unit_id: V, usage_note: ' 備註 ', expense_category_id: V }] }))
      .toEqual({ lines: [{ line_id: U, usage_unit_type: 'STORE', usage_unit_id: V, usage_note: '備註', expense_category_id: V }] });
  });
});

describe('使用單位與費用類別', () => {
  it('validateLineDims：類型與對象成對、備註 ≤ 40、空值視為清除、宿舍擋下', () => {
    expect(validateLineDims({}, '第 1 列')).toEqual({});
    expect(validateLineDims({ usage_unit_type: 'DEPARTMENT', usage_unit_id: U }, '第 1 列')).toEqual({ usage_unit_type: 'DEPARTMENT', usage_unit_id: U });
    expect(validateLineDims({ usage_unit_type: '', usage_unit_id: '' }, '第 1 列')).toEqual({ usage_unit_type: null, usage_unit_id: null });
    expect(() => validateLineDims({ usage_unit_type: 'STORE' }, '第 1 列')).toThrow('要同時選類型與對象');
    expect(() => validateLineDims({ usage_unit_id: U }, '第 1 列')).toThrow('要同時選類型與對象');
    expect(() => validateLineDims({ usage_unit_type: 'ROOM', usage_unit_id: U }, '第 1 列')).toThrow('只能是門市或總部部門');
    expect(() => validateLineDims({ usage_unit_type: 'DORM', usage_unit_id: U }, '第 1 列')).toThrow('宿舍目前還不開放');
    expect(() => validateLineDims({ usage_unit_type: 'STORE', usage_unit_id: 'abc' }, '第 1 列')).toThrow('格式錯誤');
    expect(validateLineDims({ usage_note: 'x'.repeat(40) }, 'L').usage_note).toHaveLength(40);
    expect(() => validateLineDims({ usage_note: 'x'.repeat(41) }, 'L')).toThrow('不可超過 40');
    expect(validateLineDims({ usage_note: '  ' }, 'L').usage_note).toBeNull();
    expect(validateLineDims({ expense_category_id: V }, 'L').expense_category_id).toBe(V);
    expect(() => validateLineDims({ expense_category_id: 'zz' }, 'L')).toThrow('費用類別格式錯誤');
  });
  it('採購明細 validateLines 接受使用單位與費用類別欄位，其餘未知欄位仍被擋', () => {
    const out = validateLines([{ receipt_id: U, usage_unit_type: 'STORE', usage_unit_id: V, expense_category_id: V, usage_note: '前台' }]);
    expect(out[0]).toMatchObject({ receipt_id: U, usage_unit_type: 'STORE', usage_unit_id: V, expense_category_id: V, usage_note: '前台' });
    expect(() => validateLines([{ receipt_id: U, foo: 1 }])).toThrow('不支援的明細欄位：foo');
  });
  it('missingDimensionLines：缺使用單位或費用類別的列號（已作廢的列不算）；訊息列出列號', () => {
    const miss = missingDimensionLines([
      { line_no: 1, usage_unit_id: U, expense_category_id: V },
      { line_no: 2, usage_unit_id: null, expense_category_id: V },
      { line_no: 3, usage_unit_id: U, expense_category_id: null },
      { line_no: 4, usage_unit_id: null, expense_category_id: null },
      { line_no: 5, usage_unit_id: null, expense_category_id: null, active: false },
    ]);
    expect(miss).toEqual([{ line_no: 2, need_unit: true, need_category: false }, { line_no: 3, need_unit: false, need_category: true }, { line_no: 4, need_unit: true, need_category: true }]);
    expect(missingDimensionsMessage(miss)).toBe('第 2、3、4 列還沒選使用單位或費用類別，請補選後再送出');
    expect(missingDimensionLines([])).toEqual([]);
  });
  it('預設費用類別：採購＝設備採購；水電依費用類型（水→水費、電→電費、電話與網路→電話網路）', () => {
    expect(defaultExpenseCategoryCode('PURCHASE')).toBe('EQUIPMENT');
    expect(defaultExpenseCategoryCode('UTILITY', 'WATER')).toBe('WATER');
    expect(defaultExpenseCategoryCode('UTILITY', 'ELECTRICITY')).toBe('ELECTRIC');
    expect(defaultExpenseCategoryCode('UTILITY', 'PHONE')).toBe('TELECOM');
    expect(defaultExpenseCategoryCode('UTILITY', 'INTERNET')).toBe('TELECOM');
    expect(defaultExpenseCategoryCode('UTILITY', 'OTHER')).toBeNull();
  });
  it('費用類別儲存 payload：新增要名稱、修改要有變動、排序 0～9999、代碼不能由使用者帶', () => {
    expect(validateExpenseCategoryPayload({ name: ' 保養 ' })).toEqual({ name: '保養' });
    expect(() => validateExpenseCategoryPayload({})).toThrow('請填寫類別名稱');
    expect(() => validateExpenseCategoryPayload({ name: 'x'.repeat(31) })).toThrow('不可超過 30');
    expect(() => validateExpenseCategoryPayload({ code: 'ABC', name: 'x' })).toThrow('不支援的欄位：code');
    expect(validateExpenseCategoryPayload({ id: U, name: '改名', sort_order: '12' })).toEqual({ id: U, name: '改名', sort_order: 12 });
    expect(() => validateExpenseCategoryPayload({ id: U })).toThrow('沒有要修改的內容');
    expect(() => validateExpenseCategoryPayload({ id: 'zz', name: 'x' })).toThrow('id 格式錯誤');
    expect(() => validateExpenseCategoryPayload({ id: U, sort_order: '99999' })).toThrow('0 到 9999');
  });
  it('水電請款單修改 payload 的 dims：依明細 id 設定使用單位與費用類別', () => {
    expect(validateUtilityUpdatePayload({ dims: [{ line_id: U, expense_category_id: V }] })).toEqual({ dims: [{ line_id: U, expense_category_id: V }] });
    expect(() => validateUtilityUpdatePayload({ dims: [] })).toThrow('請提供要設定的明細');
    expect(() => validateDimsPayload([{ line_id: U, bill_id: V }])).toThrow('不支援的欄位');
    expect(() => validateDimsPayload([{ line_id: 'x' }])).toThrow('明細格式錯誤');
  });
});

describe('篩選與匯出', () => {
  it('狀態篩選接受六狀態與 UNPAID；舊的 SUBMITTED 不再接受；使用單位與費用類別必須是 uuid', () => {
    for (const s of PR_STATUSES) expect(parseRequestFilters(q(`status=${s}`))).toEqual({ status: s });
    expect(parseRequestFilters(q('status=unpaid'))).toEqual({ status: 'UNPAID' });
    expect(() => parseRequestFilters(q('status=SUBMITTED'))).toThrow('狀態篩選值錯誤');
    expect(parseRequestFilters(q(`usageUnitId=${U}&expenseCategoryId=${V}`))).toEqual({ usage_unit_id: U, expense_category_id: V });
    expect(() => parseRequestFilters(q('usageUnitId=abc'))).toThrow('使用單位篩選格式錯誤');
    expect(() => parseRequestFilters(q('expenseCategoryId=abc'))).toThrow('費用類別篩選格式錯誤');
  });
  it('對帳匯出預設含待送簽、已送財會、已付款；includeDraft／includeReturned／includeVoid 各自加入，順序固定', () => {
    expect([...EXPORT_DEFAULT_STATUSES]).toEqual(['PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID']);
    expect(parseExportStatuses(q('month=2038-01'))).toEqual(['PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID']);
    expect(parseExportStatuses(q('includeReturned=1'))).toEqual(['PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID']);
    expect(parseExportStatuses(q('includeDraft=1&includeReturned=true&includeVoid=1'))).toEqual(['DRAFT', 'PENDING_SIGN', 'SENT_TO_FINANCE', 'RETURNED', 'PAID', 'VOID']);
    expect(parseExportStatuses(q('status=RETURNED'))).toEqual(['RETURNED']);
  });
});

describe('預付款、水電帳單鎖定、自動付款', () => {
  it('預付餘額：待送簽、已送財會、已付款才有餘額；草稿、退回補件、作廢為 0', () => {
    expect([...PR_SUBMITTED_STATUSES]).toEqual(['PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID']);
    for (const s of PR_STATUSES) expect(prepayBalance(s, 500, 200, 0)).toBe(PR_SUBMITTED_STATUSES.includes(s) ? 300 : 0);
  });
  it('帳單鎖定：待送簽、已送財會、已付款鎖八項；草稿、退回補件、作廢不鎖；勾自動標記另鎖繳費日期', () => {
    for (const s of ['PENDING_SIGN', 'SENT_TO_FINANCE', 'PAID']) {
      expect(lockedFields({ status: s, auto_mark_paid: false })).toHaveLength(8);
      expect(lockedFields({ status: s, auto_mark_paid: true })).toContain('paid_at');
    }
    for (const s of ['DRAFT', 'RETURNED', 'VOID']) expect(lockedFields({ status: s, auto_mark_paid: true })).toEqual([]);
    expect(lockMessage('PY-1', 'SENT_TO_FINANCE', false, ['amount'])).toContain('已送財會');
    expect(lockMessage('PY-1', 'PENDING_SIGN', true, ['paid_at'])).toContain('待送簽');
  });
  it('自動付款只處理已送財會（待送簽、退回補件、草稿、已付款、已作廢都不處理）', () => {
    const base = { source: 'PURCHASE', expected_pay_date: '2038-03-01', payee_type: 'VENDOR', auto_pay_off: false };
    expect(planAutoPay({ ...base, status: 'SENT_TO_FINANCE' }, '2038-03-05').mark).toBe(true);
    for (const s of ['DRAFT', 'PENDING_SIGN', 'RETURNED', 'PAID', 'VOID']) expect(planAutoPay({ ...base, status: s }, '2038-03-05')).toMatchObject({ mark: false, skip: 'NOT_SENT_TO_FINANCE' });
  });
});

describe('列印：結構化使用單位與費用類別（print_units 覆寫優先）', () => {
  const store = '33333333-3333-4333-8333-333333333333';
  const pr = {
    pr_no: 'PY-20381201-001', source: 'PURCHASE', created_at: '2038-12-01T02:00:00Z', amount_total: 1050, amount_untaxed: 1000, tax_amount: 50,
    lines: [{ line_no: 1, po_no: 'PO-1', claim_untaxed: 1000, items: [{ item_name: '滑鼠' }], usage_unit_label: 'VW001 Vue 一店', usage_note: '櫃台', expense_category_name: '設備採購' }],
  };
  it('採購：使用單位帶結構化名稱（含備註），事由後接費用類別', () => {
    const p = buildPaperPrint(pr as any, null, null);
    expect(p.rows[0].unit).toBe('VW001 Vue 一店（櫃台）');
    expect(p.rows[0].reason).toContain('PO-1');
    expect(p.rows[0].reason).toContain('（設備採購）');
  });
  it('print_units 覆寫優先；覆寫事由時不接費用類別', () => {
    const p = buildPaperPrint({ ...pr, print_units: { 'PO-1': '總務部' }, reason_override: '年度採購' } as any, null, null);
    expect(p.rows[0].unit).toBe('總務部');
    expect(p.rows[0].defaultUnit).toBe('VW001 Vue 一店（櫃台）');
    expect(p.rows[0].reason).toBe('年度採購');
  });
  it('同一組明細有多個不同使用單位時不猜，回到舊的預設（採購為空白）', () => {
    const two = { ...pr, lines: [pr.lines[0], { ...pr.lines[0], line_no: 2, usage_unit_label: '總務部', usage_note: null }] };
    expect(buildPaperPrint(two as any, null, null).rows[0].unit).toBe('');
  });
  it('水電：同一門市多列用結構化名稱；沒有結構化資料的舊單維持原本的門市簡稱', () => {
    const util = {
      source: 'UTILITY', bill_month: '2038-03-01', created_at: '2038-04-01T00:00:00Z', amount_total: 300,
      bill_lines: [
        { id: 'a', line_no: 1, store_id: store, location_name: '一店', expense_type: 'ELECTRICITY', billing_month: '2038-03-01', claim_total: 100, usage_unit_label: 'VW001 Vue 一店', expense_category_name: '電費' },
        { id: 'b', line_no: 2, store_id: store, location_name: '一店', expense_type: 'ELECTRICITY', billing_month: '2038-03-01', claim_total: 200, usage_unit_label: 'VW001 Vue 一店', expense_category_name: '電費' },
      ],
    };
    const p = buildPaperPrint(util as any, { bill_lines: [{ line_id: 'a', store_short_name: '一店簡稱' }] }, null);
    expect(p.rows[0].unit).toBe('VW001 Vue 一店');
    const legacy = { ...util, bill_lines: util.bill_lines.map(({ usage_unit_label, expense_category_name, ...x }) => x) };
    expect(buildPaperPrint(legacy as any, { bill_lines: [{ line_id: 'a', store_short_name: '一店簡稱' }] }, null).rows[0].unit).toBe('一店簡稱');
  });
});
