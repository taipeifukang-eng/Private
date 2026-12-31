import { describe, expect, it } from 'vitest';
import { isExcludedCode, locationKey, normalizeProductCode } from '@/lib/workspace/inventory-rotation/locations';
import cases from '@/tests/fixtures/inventory-rotation-locations.json';

describe('IR01 儲位代碼（與同步工具共用案例）', () => {
  it.each(cases as { raw: string | null; key: string }[])('$raw → "$key"', ({ raw, key }) => {
    expect(locationKey(raw)).toBe(key);
  });
});

describe('IR01 品號', () => {
  it('純數字補滿 8 碼；排除 01、97、98、99', () => {
    expect([3001608, '3001608.0', ' 03001608 ', 'AB12', ''].map(normalizeProductCode)).toEqual(['03001608', '03001608', '03001608', 'AB12', '']);
    expect(['01000001', '97000001', '98000001', '99000001', '03000001', '10000001'].map(isExcludedCode)).toEqual([true, true, true, true, false, false]);
  });
});
