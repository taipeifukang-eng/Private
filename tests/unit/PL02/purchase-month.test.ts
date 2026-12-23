import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cardKind, familyBase, familyCardOf } from '@/lib/purchase-card';
import { FAMILY, FAMILY_ORPHAN, RELATION, buildMonthView, importMismatch, type MonthGroup } from '@/lib/purchase-month';

const g = (o: Partial<MonthGroup>): MonthGroup => ({ kind: 'self', store_code: '0009', store_name: '甲店', code: 'FK1178', name: '王小明', pos: '專員', n: 1, matched: 1, quantity: 1, amount: 100, profit: 10, ...o });
const groups = [
  g({ n: 2, matched: 2, amount: 300 }), g({ kind: 'family', n: 3, matched: 0, amount: 50 }),
  g({ kind: 'family', code: 'FK2', name: '只有親屬買', pos: '店長', matched: 0, amount: 70 }),
  g({ kind: 'orphan', code: 'FKFP9', name: '(親)無主', pos: FAMILY_ORPHAN, store_code: '', store_name: '', matched: 0, amount: 5 }),
  g({ kind: 'relation', code: 'FKRS0021', name: '房東', pos: RELATION, store_code: '', store_name: '', n: 4, matched: 0, amount: 1000 }),
  g({ code: 'FK9', name: '沒比對到', pos: '未比對職稱', matched: 0, amount: 7 }),
];

describe('卡號種類', () => {
  it.each([
    ['FKFP1178', 'FK1178'], ['FKFFP04601', 'FKF04601'], ['FKIFP178', 'FKI178'], ['FKPTFP092', 'FKPT092'], [' fkfp0052 ', 'FK0052'],
  ])('親屬卡 %s → %s，且能換回來', (card, code) => {
    expect(cardKind(card)).toBe('family');
    expect(familyBase(card)).toBe(code);
    expect(familyCardOf(code)).toBe(card.trim().toUpperCase());
  });
  it('一般員編、關係戶與其他卡不當成親屬卡', () => {
    for (const c of ['FK1178', 'FKF04203', 'FKPT092', 'F202773988', 'VIPFP01', 'FKFP', '', null]) expect(cardKind(c), String(c)).toBe('self');
    expect(cardKind('FKRS0021')).toBe('relation');
    for (const c of ['FKRS0021', 'FKFP1', 'ZT1', '']) expect(familyCardOf(c)).toBe('');
  });
  it('資料庫函式用同一套規則', () => {
    const sql = fs.readFileSync(path.resolve(__dirname, '../../../docs/vue-workspace/parity-plan/m9-sql/174_purchase_family_cards_and_safe_import.sql'), 'utf8');
    for (const x of ["'^FKRS[0-9]+$'", "'^FK[A-Z]*FP[0-9]+$'", "'FP([0-9]+)$'"]) expect(sql).toContain(x);
    const dev = fs.readFileSync(path.resolve(__dirname, '../../../supabase/workspace-dev/20261223110000_purchase_family_cards_and_safe_import.sql'), 'utf8');
    expect(dev).toBe(sql);
  });
});

describe('每月統計', () => {
  const v = buildMonthView(groups);
  it('員工同一列列出本人、親屬與合計；只有親屬買的也有一列', () => {
    expect(v.rows).toHaveLength(5);
    expect(v.rows.find((r) => r.employee_code === 'FK1178')).toMatchObject({ purchase_count: 5, self_amount: 300, family_count: 3, family_amount: 50, total_amount: 350, employee_position: '專員' });
    expect(v.rows.find((r) => r.employee_code === 'FK2')).toMatchObject({ self_amount: 0, family_amount: 70, total_amount: 70 });
  });
  it('分類筆數相加等於總筆數；關係戶不算未比對，找不到員工的親屬算未比對', () => {
    expect(v).toMatchObject({ total_count: 12, total_amount: 1432, matched_count: 2, family_count: 4, family_amount: 120, relation_count: 4, relation_amount: 1000, unmatched_count: 2 });
    expect(v.rows.reduce((s, r) => s + r.total_amount, 0)).toBe(1432);
  });
  it('職稱彙總：親屬獨立一格，員工職稱只算本人；合計等於總金額', () => {
    const by = Object.fromEntries(v.summary_by_position.map((s) => [s.position, s.total_amount]));
    expect(by).toEqual({ 專員: 300, [FAMILY]: 120, [FAMILY_ORPHAN]: 5, [RELATION]: 1000, 未比對職稱: 7 });
  });
  it('篩選職稱：總金額只算該分類；篩選親屬會列出有親屬購買的員工', () => {
    expect(buildMonthView(groups, '專員')).toMatchObject({ total_count: 2, total_amount: 300, family_count: 0 });
    const f = buildMonthView(groups, FAMILY);
    expect(f.total_amount).toBe(120);
    expect(f.rows.map((r) => r.employee_code).sort()).toEqual(['FK1178', 'FK2']);
  });
  it('筆數或金額和最後匯入紀錄不符才提醒', () => {
    expect(importMismatch(groups, { row_count: 12, total_amount: '1432.00' })).toBeNull();
    expect(importMismatch(groups, null)).toBeNull();
    expect(importMismatch(groups, { row_count: 6, total_amount: 716 })).toMatchObject({ saved_count: 12, file_count: 6 });
    expect(importMismatch([], { row_count: 6, total_amount: 716 })).toMatchObject({ saved_count: 0, file_count: 6 });
    expect(importMismatch(groups, { row_count: 12, total_amount: 1400 })).not.toBeNull();
  });
});
