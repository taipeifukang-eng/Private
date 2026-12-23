import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildStints, classifySale, detailStint, monthRange, monthsBefore, summarizeStint, type LeaverMovement, type LeaverSale } from '@/lib/workspace/purchase-leavers';
import { isScopePermission } from '../../../vue-workspace/src/role-scope';

const mv = (id: string, type: string, date: string, code = 'FK1'): LeaverMovement => ({ id, employee_code: code, employee_name: '王小明', store_id: null, movement_type: type, movement_date: date });
let n = 0;
const sale = (date: string, amount: number, o: Partial<LeaverSale> = {}): LeaverSale => ({
  id: `s${(n += 1)}`, year_month: date.slice(0, 7), sale_date: date, total_amount: amount, employee_code: 'FK1', employee_name: '王小明', member_code: 'FK1', member_name: '王小明', match_status: 'employee_code', ...o,
});
const one = () => buildStints([mv('r', 'resignation', '2026-11-15')], '2026-01', '2026-12')[0];

describe('離職前員購：日期', () => {
  it('往前 n 個月；遇到沒有的日期取月底；可跨年', () => {
    expect(monthsBefore('2026-11-15', 3)).toBe('2026-08-15');
    expect(monthsBefore('2026-05-31', 3)).toBe('2026-02-28');
    expect(monthsBefore('2026-01-10', 1)).toBe('2025-12-10');
    expect(monthRange('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });
  it('離職日當天算離職前、隔天算離職後；期間外不算；選全部就不限', () => {
    const s = one();
    expect(classifySale(sale('2026-11-15', 1), s, '3')).toBe('before');
    expect(classifySale(sale('2026-11-16', 1), s, '3')).toBe('after');
    expect(classifySale(sale('2026-08-15', 1), s, '3')).toBe('before');
    expect(classifySale(sale('2026-08-14', 1), s, '3')).toBeNull();
    expect(classifySale(sale('2026-01-01', 1), s, 'all')).toBe('before');
  });
});

describe('離職前員購：比對', () => {
  it('員編或會員編號相同才計入；匯入時只用姓名配到的列為待確認', () => {
    const s = one();
    expect(classifySale(sale('2026-11-01', 1, { employee_code: null, member_code: ' fk1 ', match_status: 'unmatched' }), s, '3')).toBe('before');
    expect(classifySale(sale('2026-11-01', 1, { member_code: '0912', match_status: 'employee_name' }), s, '3')).toBe('pending');
    expect(classifySale(sale('2026-11-01', 1, { employee_code: null, member_code: '0912', match_status: 'ambiguous' }), s, '3')).toBe('pending');
  });
  it('同名但已比對到別的員編：不列入', () => {
    expect(classifySale(sale('2026-11-01', 1, { employee_code: 'FK2', member_code: 'FK2' }), one(), '3')).toBeNull();
  });
  it('加總分三類，待確認不混進金額；退貨負數照扣', () => {
    const t = summarizeStint(one(), [sale('2026-11-01', 100), sale('2026-11-02', -30), sale('2026-11-20', 50), sale('2026-11-03', 999, { member_code: 'X', match_status: 'employee_name' })], '3');
    expect(t).toMatchObject({ before_count: 2, before_amount: 70, after_count: 1, after_amount: 50, pending_count: 1, pending_amount: 999, family_before_count: 0, family_after_count: 0 });
  });
  it('毛利分類加總；明細商品與各月也有毛利', () => {
    const list = [sale('2026-11-01', 100, { gross_profit: 30 }), sale('2026-11-02', -20, { gross_profit: '-5' }), sale('2026-11-20', 50, { gross_profit: 8 })];
    expect(summarizeStint(one(), list, '3')).toMatchObject({ before_profit: 25, after_profit: 8 });
    const d = detailStint(one(), list.map((x) => ({ ...x, product_code: 'P', product_name: '品', quantity: 1, store_label: '0009' })), '3');
    expect(d.items.map((i) => [i.bucket, i.profit, i.amount])).toEqual([['before', 25, 80], ['after', 8, 50]]);
    expect(d.months[0]).toMatchObject({ before_profit: 25, after_profit: 8 });
  });
  it('親屬卡：另外列離職前後，不計入本人；別人的親屬卡與關係戶卡不列', () => {
    const card = (member_code: string, o: Partial<LeaverSale> = {}) => ({ employee_code: null, employee_name: null, member_code, member_name: '(親)王小明', match_status: 'unmatched', ...o });
    const t = summarizeStint(one(), [sale('2026-11-15', 100), sale('2026-11-15', 40, card('fkfp1', { gross_profit: 9 })), sale('2026-11-16', 60, card('FKFP1')), sale('2026-11-10', 7, card('FKFP2')), sale('2026-11-10', 7, card('FKRS1', { member_name: '王小明' }))], '3');
    expect(t).toMatchObject({ before_amount: 100, after_count: 0, pending_count: 0, family_before_count: 1, family_before_amount: 40, family_before_profit: 9, family_after_count: 1, family_after_amount: 60 });
  });
  it('明細：各月金額與商品合計和主表一致', () => {
    const list = [sale('2026-10-01', 100), sale('2026-11-02', 40), sale('2026-11-20', 50)].map((x) => ({ ...x, product_code: 'P', product_name: '品', quantity: 1, store_label: '0009' }));
    const d = detailStint(one(), list, '3');
    expect(d.months.map((m) => [m.month, m.before_amount, m.after_amount])).toEqual([['2026-10', 100, 0], ['2026-11', 40, 50]]);
    expect(d.items.map((i) => [i.bucket, i.count, i.amount])).toEqual([['before', 2, 140], ['after', 1, 50]]);
  });
});

describe('離職前員購：復職與重複離職', () => {
  it('離職→復職→再離職：分成兩列，購買不重複計算，復職後的購買不算離職後', () => {
    const st = buildStints([mv('a', 'resignation', '2026-03-10'), mv('b', 'return_to_work', '2026-06-01'), mv('c', 'resignation', '2026-09-20')], '2026-01', '2026-12');
    expect(st.map((s) => [s.id, s.returnedOn, s.previousEnd])).toEqual([['a', '2026-06-01', ''], ['c', null, '2026-03-10']]);
    expect(classifySale(sale('2026-06-01', 1), st[0], 'all')).toBeNull();
    expect(classifySale(sale('2026-06-01', 1), st[1], 'all')).toBe('before');
    expect(classifySale(sale('2026-02-01', 1), st[1], 'all')).toBeNull();
  });
  it('中間沒有復職的重複離職只取最後一筆；區間外的離職不列；員編不分大小寫', () => {
    const st = buildStints([mv('a', 'resignation', '2026-03-10'), mv('b', 'resignation', '2026-03-12', 'fk1 '), mv('z', 'resignation', '2025-12-31', 'FK9')], '2026-01', '2026-12');
    expect(st.map((s) => s.id)).toEqual(['b']);
  });
});

describe('離職前員購：權限', () => {
  const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '../../..', p), 'utf8');
  it('獨立權限、管理員不自動通過、清單與明細都檢查', () => {
    const src = read('lib/workspace/purchase-leavers-query.ts');
    expect(src).toContain('ctx.permissions.has(LEAVERS_PERMISSION)');
    expect(src).not.toContain('isAdmin');
    expect(src.match(/^ {2}requireLeavers\(ctx\);/gm)).toHaveLength(2);
  });
  it('正式區補丁不授權任何角色；權限頁不會把它當成查看範圍（避免又出現範圍衝突）', () => {
    const sql = read('docs/vue-workspace/parity-plan/m9-sql/173_purchase_leavers_permission.sql');
    expect(sql).not.toMatch(/INSERT INTO public\.role_permissions/);
    expect(isScopePermission({ code: 'employee_purchase.leavers', action: 'access' })).toBe(false);
  });
});
