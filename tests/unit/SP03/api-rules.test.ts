import { describe, expect, it } from 'vitest';
import {
  parseAliasBody, parseHqBody, parseLockBody, parseSaveBody, parseSupBody, parseTemplateBody, parseUnlockBody, parseYear,
  pickSupervisors, rpcError, templateFromDb,
} from '../../../lib/workspace/supervisor-pnl/api-rules';
import { supervisorPnlCaps } from '../../../lib/workspace/supervisor-pnl/access';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const msg = (fn: () => unknown) => {
  try { fn(); } catch (e: any) { return `${e.status}:${e.message}`; }
  return 'ok';
};

describe('權限（資料庫語意，manage 含 view）', () => {
  it('只有 view', () => expect(supervisorPnlCaps(new Set(['organization.supervisor_pnl.view']))).toEqual({ view: true, manage: false }));
  it('只有 manage 也能檢視', () => expect(supervisorPnlCaps(new Set(['organization.supervisor_pnl.manage']))).toEqual({ view: true, manage: true }));
  it('兩個都沒有（管理員沒勾碼）', () => expect(supervisorPnlCaps(new Set(['store.manage']))).toEqual({ view: false, manage: false }));
});

describe('年度與版本', () => {
  it('字串年度', () => expect(parseYear('2027')).toBe(2027));
  it.each([null, '', 'abc', 1999, 2101, 2027.5, '20270'])('拒絕 %s', (v) => expect(msg(() => parseYear(v))).toMatch(/^400:年度/));
});

describe('匯入請求', () => {
  const file = { file_name: 'x.json' };
  const row = { store_id: U1, month: 1, hq: { daily_gp: 1 } };
  it('合法總部', () => expect(parseHqBody({ year: 2027, file, rows: [row] }).rows).toHaveLength(1));
  it('空資料列', () => expect(msg(() => parseHqBody({ year: 2027, file, rows: [] }))).toBe('400:沒有可匯入的資料列'));
  it('重複店月', () => expect(msg(() => parseHqBody({ year: 2027, file, rows: [row, row] }))).toBe('400:同一門市同一月份不可重複'));
  it('月份 13', () => expect(msg(() => parseHqBody({ year: 2027, file, rows: [{ ...row, month: 13 }] }))).toMatch(/月份/));
  it('缺檔名', () => expect(msg(() => parseHqBody({ year: 2027, file: {}, rows: [row] }))).toMatch(/檔名/));
  it('督導需要 label 與 sup', () => {
    expect(msg(() => parseSupBody({ year: 2027, file, rows: [{ store_id: U1, month: 1, sup: {} }] }))).toMatch(/督導名稱/);
    expect(msg(() => parseSupBody({ year: 2027, label: '王', file, rows: [{ store_id: U1, month: 1, hq: {} }] }))).toMatch(/督導資料/);
    expect(parseSupBody({ year: 2027, label: ' 王 ', file, rows: [{ store_id: U1, month: 1, sup: {} }] }).label).toBe('王');
  });
});

describe('儲存請求', () => {
  it('點選鍵名接受 margin（營收毛利率，對應 pick_revenue 欄位）、gp、rx', () => {
    const r = parseSaveBody({ year: 2027, version: 3, ops: [{ type: 'pick', store_id: U1, month: 2, key: 'margin', value: 'sup' }, { type: 'pick', store_id: U1, month: 2, key: 'gp', value: null }, { type: 'pick', store_id: U1, month: 2, key: 'pick_rx', value: null }] });
    expect(r.ops.map((o: any) => o.key)).toEqual(['revenue', 'gp', 'rx']);
  });
  it('點選鍵名不再接受 revenue／pick_revenue（營業額不可點）', () => {
    for (const key of ['revenue', 'pick_revenue'])
      expect(msg(() => parseSaveBody({ year: 2027, version: 3, ops: [{ type: 'pick', store_id: U1, month: 2, key, value: 'sup' }] }))).toMatch(/點選的項目/);
  });
  it('缺版本', () => expect(msg(() => parseSaveBody({ year: 2027, ops: [{}] }))).toMatch(/版本/));
  it('點選值不合法', () => expect(msg(() => parseSaveBody({ year: 2027, version: 1, ops: [{ type: 'pick', store_id: U1, month: 1, key: 'gp', value: 'x' }] }))).toMatch(/點選的值/));
  it('補改值必須是數字', () => expect(msg(() => parseSaveBody({ year: 2027, version: 1, ops: [{ type: 'manual', store_id: U1, month: 1, key: 'bonus', value: '1' }] }))).toMatch(/數值/));
  it('重複變更', () => {
    const o = { type: 'manual', store_id: U1, month: 1, key: 'bonus', value: 1 };
    expect(msg(() => parseSaveBody({ year: 2027, version: 1, ops: [o, o] }))).toMatch(/重複/);
  });
  it('超過 5000 筆', () => expect(msg(() => parseSaveBody({ year: 2027, version: 1, ops: new Array(5001).fill({}) }))).toMatch(/5000/));
});

describe('範本稅率單位', () => {
  it('百分比 → 小數', () => expect(parseTemplateBody({ year: 2027, version: 1, values: { tax_rate: 5 } }).values.tax_rate).toBe(0.05));
  it('5.5% → 0.055', () => expect(parseTemplateBody({ year: 2027, version: 1, values: { tax_rate: 5.5 } }).values.tax_rate).toBe(0.055));
  it('小數 → 百分比（讀取）', () => expect(templateFromDb({ tax_rate: 0.05, amortization: 98000 })).toEqual({ tax_rate: 5, amortization: 98000 }));
  it('稅率超過 100', () => expect(msg(() => parseTemplateBody({ year: 2027, version: 1, values: { tax_rate: 150 } }))).toMatch(/稅率/));
  it('負數金額', () => expect(msg(() => parseTemplateBody({ year: 2027, version: 1, values: { utilities: -1 } }))).toMatch(/0 以上/));
  it('四個空白科目可為 null', () => expect(parseTemplateBody({ year: 2027, version: 1, values: { repair: null } }).values).toEqual({ repair: null }));
  it('未知欄位與空物件', () => {
    expect(msg(() => parseTemplateBody({ year: 2027, version: 1, values: { foo: 1 } }))).toMatch(/不支援/);
    expect(msg(() => parseTemplateBody({ year: 2027, version: 1, values: {} }))).toMatch(/沒有要儲存/);
  });
});

describe('鎖定、解鎖、別名', () => {
  it('鎖定需版本', () => expect(msg(() => parseLockBody({ year: 2027 }))).toMatch(/版本/));
  it('解鎖原因必填', () => {
    expect(msg(() => parseUnlockBody({ year: 2027, reason: '  ' }))).toBe('400:解鎖必須填寫原因');
    expect(parseUnlockBody({ year: 2027, reason: ' 補資料 ' }).reason).toBe('補資料');
  });
  it('別名', () => {
    expect(parseAliasBody({ alias: ' 千鎂 ', storeId: U1 })).toEqual({ alias: '千鎂', storeId: U1 });
    expect(parseAliasBody({ alias: '千鎂', storeId: null }).storeId).toBeNull();
    expect(msg(() => parseAliasBody({ alias: '', storeId: U1 }))).toMatch(/別名/);
    expect(msg(() => parseAliasBody({ alias: 'a', storeId: 'x' }))).toMatch(/門市編號/);
  });
});

describe('資料庫錯誤轉換', () => {
  it('LOCKED／CONFLICT 轉 409', () => {
    expect(rpcError('WORKSPACE_LOCKED').status).toBe(409);
    expect(rpcError('WORKSPACE_CONFLICT').status).toBe(409);
  });
  it('INVALID 轉 400 並譯成繁中', () => {
    const e = rpcError('WORKSPACE_INVALID: rows count');
    expect([e.status, e.message]).toEqual([400, '資料格式不正確：資料列筆數不正確']);
    expect(rpcError('WORKSPACE_INVALID: not locked').message).toMatch(/沒有鎖定/);
  });
  it('其他轉 503，不洩漏原文', () => expect(rpcError('boom secret').message).not.toMatch(/secret/));
});

describe('督導分組', () => {
  it('is_primary 優先，再取最早建立', () => {
    const m = pickSupervisors([
      { store_id: 's1', user_id: U2, is_primary: false, created_at: '2020-01-01', job_title: '督導' },
      { store_id: 's1', user_id: U1, is_primary: true, created_at: '2024-01-01', job_title: '督導' },
      { store_id: 's2', user_id: U2, is_primary: false, created_at: '2024-01-01', job_title: '實習督導' },
      { store_id: 's2', user_id: U1, is_primary: false, created_at: '2023-01-01', job_title: '督導' },
    ]);
    expect(m.get('s1')).toBe(U1);
    expect(m.get('s2')).toBe(U1);
    expect(m.has('s3')).toBe(false);
  });
  it('經理等非督導職稱不分組，即使最早建立或標主責', () => {
    const m = pickSupervisors([
      { store_id: 's1', user_id: U2, is_primary: false, created_at: '2020-01-01', job_title: '經理' },
      { store_id: 's1', user_id: U1, is_primary: false, created_at: '2024-01-01', job_title: '督導' },
      { store_id: 's2', user_id: U2, is_primary: true, created_at: '2020-01-01', job_title: '經理' },
      { store_id: 's3', user_id: U2, is_primary: true, created_at: '2020-01-01', job_title: null },
    ]);
    expect(m.get('s1')).toBe(U1);
    expect(m.has('s2')).toBe(false);
    expect(m.has('s3')).toBe(false);
  });
});
