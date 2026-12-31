import { describe, expect, it } from 'vitest';
import { suggestStores } from '@/lib/workspace/inventory-rotation/suggest';
import type { RotationStore } from '@/lib/workspace/inventory-rotation/types';

const st = (code: string, lastCountedOn: string | null, countedThisMonth = 0, ownerId: string | null = 'u1'): RotationStore => ({
  id: code, code, name: `店${code}`, isFranchise: false, ownerId, lastCountedOn, countedThisMonth,
  inScope: true, scopeNote: null, scopeVersion: 1, progress: null,
});
const progress = (done: number) => ({ total: 100, done, cycleNo: 1, startedOn: '2027-01-04', syncedAt: null });

describe('IR01 建議門市', () => {
  const stores = [
    st('A', '2027-02-10'), st('B', null), st('C', '2026-09-03'), st('D', '2027-03-02', 1),
    st('E', '2027-03-01', 2), st('F', null, 0, 'u2'), st('G', null, 0, null), st('H', '2027-02-10'),
  ];
  it('只列自己的；沒有進度時沒盤過、久未到店在前；同日期依店號', () => {
    expect(suggestStores(stores, 'u1', '2027-03-15').map((x) => x.store.code)).toEqual(['B', 'C', 'A', 'H', 'E', 'D']);
  });
  it('原因文字（跨年帶年份）', () => {
    const r = Object.fromEntries(suggestStores(stores, 'u1', '2027-03-15').map((x) => [x.store.code, x.reason]));
    expect(r).toMatchObject({ B: '還沒盤過', C: '上次 2026/9/3', A: '上次 2/10', D: '本月已盤 1 次，上次 3/2' });
  });
  it('可排除當天已排的門市；不改動原陣列', () => {
    const before = stores.map((s) => s.code);
    expect(suggestStores(stores, 'u1', '2027-03-15', ['B', 'C']).map((x) => x.store.code)).toEqual(['A', 'H', 'E', 'D']);
    expect(stores.map((s) => s.code)).toEqual(before);
  });
  it('只列列入輪盤的；直營在前（3 月以前），其次完成率低；顯示完成率', () => {
    const list = [
      { ...st('A', null), isFranchise: true, progress: progress(0) },
      { ...st('B', '2027-03-01'), progress: progress(50) },
      { ...st('C', '2027-03-02'), progress: progress(10) },
      { ...st('D', null), inScope: false },
    ];
    const march = suggestStores(list, 'u1', '2027-03-15');
    expect(march.map((x) => x.store.code)).toEqual(['C', 'B', 'A']);
    expect(march[0].reason).toBe('完成 10%，上次 3/2');
    expect(suggestStores(list, 'u1', '2027-04-05').map((x) => x.store.code)).toEqual(['A', 'C', 'B']);
  });
});
