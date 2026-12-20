import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIX_SKIP_LABELS, HEALTH_ITEMS, HEALTH_ITEM_LABELS, POS_SOURCE_LABELS, S_REASON_LABELS, basisBanner, basisText, fixHint, isMovementFix, isRosterFix, movementSourceText } from '../../../lib/workspace/employee-health';

// 補丁 166 健檢「主檔應有值」：共用小工具、畫面按鈕分流、匯出「依據」欄、API roster_id 選填。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const H = (source: string, fixable = true, extra: Record<string, unknown> = {}) => ({ item: 'H', fixable, data: { source, ...extra } });

describe('項目與白話', () => {
  it('17 項含 S、顯示順序 A…I,N,S,J,K,M,Q,O,R、每項都有名稱', () => {
    expect(HEALTH_ITEMS.join('')).toBe('ABCDEFGHINSJKMQOR');
    for (const c of HEALTH_ITEMS) expect(HEALTH_ITEM_LABELS[c], c).toBeTruthy();
  });
  it('新增 4 個跳過原因都有白話；S 的 5 個原因碼都有白話', () => {
    for (const k of ['not_latest_month', 'not_fixable', 'expected_changed', 'sync_no_effect']) expect(FIX_SKIP_LABELS[k], k).toBeTruthy();
    expect(Object.keys(S_REASON_LABELS).sort()).toEqual(['acting', 'gone', 'pos', 'resign', 'start', 'store']);
    expect(Object.keys(POS_SOURCE_LABELS).sort()).toEqual(['none', 'part_time', 'promotion', 'revert', 'roster_history']);
  });
});

describe('按鈕分流：依異動 vs 依名單', () => {
  it('H promotion／revert → 依異動；H part_time／roster_history、I、N → 依名單；S 兩者都不是', () => {
    expect(isMovementFix(H('promotion'))).toBe(true);
    expect(isMovementFix(H('revert'))).toBe(true);
    expect(isMovementFix(H('part_time'))).toBe(false);
    expect(isRosterFix(H('part_time'))).toBe(true);
    expect(isRosterFix(H('roster_history'))).toBe(true);
    expect(isRosterFix(H('promotion'))).toBe(false);
    expect(isRosterFix({ item: 'I', data: {} })).toBe(true);
    expect(isRosterFix({ item: 'N', data: {} })).toBe(true);
    expect(isMovementFix({ item: 'S', data: { source: 'promotion' } })).toBe(false);
    expect(isRosterFix({ item: 'S', data: {} })).toBe(false);
  });
  it('不能更新時的提示：非最新月份／沒有異動可推算／名單未確認；可更新或非 H/I/N 為空字串', () => {
    expect(fixHint(H('promotion', false), false)).toContain('不是最新月份');
    expect(fixHint(H('none', false), true)).toContain('沒有異動可推算');
    expect(fixHint(H('roster_history', false), true)).toContain('沒有異動可推算');
    expect(fixHint(H('part_time', false), true)).toContain('名單未確認');
    expect(fixHint({ item: 'I', fixable: false, data: {} }, true)).toContain('名單未確認');
    expect(fixHint(H('promotion', true), true)).toBe('');
    expect(fixHint({ item: 'S', fixable: false, data: {} }, true)).toBe('');
  });
  it('確認視窗來源小字、匯出依據、判斷基準提示', () => {
    expect(movementSourceText({ source: 'promotion', exp_pos_date: '2026-11-20', cutoff_date: '2026-11-30' })).toBe('來源：2026-11-20 升職，基準日 2026-11-30');
    expect(movementSourceText({ source: 'revert', exp_pos_date: '2026-12-05' })).toContain('尚未初始化');
    expect(movementSourceText({ source: 'part_time' })).toBe('');
    expect(basisText(H('promotion'))).toBe('升職異動');
    expect(basisText(H('part_time'))).toBe('名單職稱');
    expect(basisText({ item: 'Q', data: {} })).toBe('');
    expect(basisBanner({ cutoff_date: '2026-11-30', default_month: '2026-11' })).toContain('2026-11-30');
    expect(basisBanner({ cutoff_date: null, default_month: null })).toContain('職位不比對');
  });
});

describe('畫面、匯出與 API 原始碼', () => {
  const vue = read('vue-workspace/src/components/EmployeeHealth.vue');
  it('畫面有兩個更新按鈕與基準提示，S 列沒有勾選框的條件（只有可更新且未標記才有）', () => {
    expect(vue).toContain('data-testid="health-fix-movement"');
    expect(vue).toContain('依異動更新主檔');
    expect(vue).toContain('data-testid="health-fix"');
    expect(vue).toContain('依名單更新主檔');
    expect(vue).toContain('data-testid="health-basis"');
    expect(vue).toContain('data-testid="health-not-latest"');
    expect(vue).toMatch(/v-if="r\.fixable && !r\.acked"[^>]*data-testid="health-check"|v-if="r\.fixable && !r\.acked" type="checkbox"/);
    expect(vue).toContain('health-s-reasons');
  });
  it('匯出 Excel 有「依據」欄', () => {
    expect(read('vue-workspace/src/employee-export.ts')).toContain("'依據'");
  });
  it('API：roster_id 選填（有值須是 uuid，I、N 仍必填）', () => {
    const route = read('app/api/workspace/employee-health/route.ts');
    expect(route).toContain('x?.roster_id == null || x.roster_id === "" ? null : x.roster_id');
    expect(route).toContain('(x.roster_id !== null && !uuid(x.roster_id))');
    expect(route).toContain('(x.item !== "H" && x.roster_id === null)');
  });
});
