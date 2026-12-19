import { describe, expect, it } from 'vitest';
import {
  applyStoreMatching,
  findMissingInFile,
  matchStore,
  normalizeStoreName,
  resolveDuplicateStores,
} from '@/lib/workspace/supervisor-pnl/store-match';
import type { ParsedSupFile, StoreRef } from '@/lib/workspace/supervisor-pnl/types';

const stores: StoreRef[] = [
  { id: 'qt', shortName: '七堵', storeName: '富康活力藥局七堵店', storeCode: '0012' },
  { id: 'xd', shortName: '新店', storeName: '富康活力藥局新店店', storeCode: '0021' },
  { id: 'yh', shortName: '永和', storeName: '富康活力藥局永和店', storeCode: '018' },
  { id: 'nk', shortName: '南港', storeName: '富康活力藥局南港店', storeCode: '0030' },
  { id: 'qm', shortName: '芊美', storeName: '富康活力藥局芊美店', storeCode: '0040' },
  { id: 'xs', shortName: '新', storeName: '富康活力藥局新生店', storeCode: '0050' },
];

describe('normalizeStoreName', () => {
  it('去 3 碼代碼前綴與尾端單一「店」', () => {
    expect(normalizeStoreName('018永和店')).toBe('永和');
    expect(normalizeStoreName('新店店')).toBe('新店');
    expect(normalizeStoreName('七堵店')).toBe('七堵');
    expect(normalizeStoreName('小港')).toBe('小港');
    expect(normalizeStoreName('店')).toBe('店');
  });
});

describe('matchStore', () => {
  it('精確、去店字、代碼前綴', () => {
    expect(matchStore('七堵', stores)).toEqual({ storeId: 'qt', via: 'exact' });
    expect(matchStore('七堵店', stores).storeId).toBe('qt');
    expect(matchStore('018永和店', stores).storeId).toBe('yh');
  });
  it('「新店店」只去一個店字，對到新店而不是新', () => {
    expect(matchStore('新店店', stores).storeId).toBe('xd');
    expect(matchStore('新店', stores).storeId).toBe('xd');
  });
  it('別名表優先：千鎂 → 芊美', () => {
    expect(matchStore('千鎂', stores).storeId).toBeNull();
    expect(matchStore('千鎂', stores, { 千鎂: 'qm' })).toEqual({ storeId: 'qm', via: 'alias' });
    expect(matchStore('千鎂店', stores, { 千鎂: 'qm' }).storeId).toBe('qm');
  });
  it('store_name 包含（唯一時）；空字串與不存在比不到', () => {
    expect(matchStore('永', [{ id: 'a', shortName: 'zz', storeName: '富康永安店' }]).storeId).toBeNull(); // 少於 2 字不做包含比對
    expect(matchStore('永安', [{ id: 'a', shortName: 'zz', storeName: '富康永安店' }]).via).toBe('contains');
    expect(matchStore('', stores).storeId).toBeNull();
    expect(matchStore('不存在店', stores).storeId).toBeNull();
  });
  it('包含比對有多個候選時不猜', () => {
    const two: StoreRef[] = [
      { id: 'a', shortName: 'x1', storeName: '富康永安店' },
      { id: 'b', shortName: 'x2', storeName: '富康永安二店' },
    ];
    expect(matchStore('永安', two).storeId).toBeNull();
  });
});

const mkFile = (label: string, names: string[]): ParsedSupFile => ({
  supervisorLabel: label,
  year: 2027,
  stores: names.map((n) => ({ rawName: n, matchedStoreId: null, months: {} })),
  issues: [],
});

describe('applyStoreMatching / 重複 / 缺店', () => {
  it('對不到 → STORE_UNMAPPED（block）；指定別名後重跑會消失', () => {
    const f = mkFile('葉宸延', ['七堵店', '千鎂']);
    applyStoreMatching(f, stores);
    expect(f.stores[0].matchedStoreId).toBe('qt');
    expect(f.issues.filter((i) => i.code === 'STORE_UNMAPPED' && i.level === 'block')).toHaveLength(1);
    applyStoreMatching(f, stores, { 千鎂: 'qm' });
    expect(f.stores[1].matchedStoreId).toBe('qm');
    expect(f.issues.filter((i) => i.code === 'STORE_UNMAPPED')).toHaveLength(0);
  });

  it('南港重複：以 store_managers 的督導為準，另一份略過並標 STORE_DUPLICATE', () => {
    const a = mkFile('王雅璇', ['南港店']);
    const b = mkFile('郭穎榛', ['南港店', '七堵店']);
    applyStoreMatching(a, stores);
    applyStoreMatching(b, stores);
    const res = resolveDuplicateStores([a, b], { nk: '王雅璇' });
    expect(a.stores.map((s) => s.rawName)).toEqual(['南港店']);
    expect(b.stores.map((s) => s.rawName)).toEqual(['七堵店']);
    expect(res[1].skipped).toEqual(['南港店']);
    expect(b.issues.find((i) => i.code === 'STORE_DUPLICATE')?.level).toBe('warn');
    expect(a.issues.some((i) => i.code === 'STORE_DUPLICATE')).toBe(false);
  });

  it('督導歸屬相反時留給另一份；沒有登記督導時留第一份', () => {
    const a = mkFile('王雅璇', ['南港店']);
    const b = mkFile('郭穎榛', ['南港店']);
    applyStoreMatching(a, stores);
    applyStoreMatching(b, stores);
    resolveDuplicateStores([a, b], { nk: '郭穎榛' });
    expect(a.stores).toHaveLength(0);
    expect(b.stores).toHaveLength(1);
    const c = mkFile('甲', ['南港店']);
    const d = mkFile('乙', ['南港店']);
    applyStoreMatching(c, stores);
    applyStoreMatching(d, stores);
    resolveDuplicateStores([c, d], {});
    expect(c.stores).toHaveLength(1);
    expect(d.stores).toHaveLength(0);
  });

  it('督導名下有、檔案沒有的店 → STORE_MISSING_IN_FILE', () => {
    const f = mkFile('葉宸延', ['七堵店']);
    applyStoreMatching(f, stores);
    const miss = findMissingInFile(f, [stores[0], stores[1]]);
    expect(miss.map((i) => i.store)).toEqual(['新店']);
    expect(miss[0].code).toBe('STORE_MISSING_IN_FILE');
  });
});
