import { describe, expect, it } from 'vitest';
import { workspaceNavigation } from '@/lib/workspace/navigation';

// 單頁切回舊版時，舊版盤點頁沒有輪盤功能：只有輪盤權限的人不顯示「盤點管理」。
const find = (codes: string[], fallback: string[]) =>
  workspaceNavigation({ has: (...cs: string[]) => cs.some((c) => codes.includes(c)), roleCodes: new Set<string>() } as any, {
    inventoryRotation: true,
    fallbackKinds: new Set(fallback),
  } as any)
    .flatMap((g) => g.items)
    .find((i) => i.label === '盤點管理') as any;

describe('輪盤與盤點管理選單', () => {
  it('沒切回舊版：只有輪盤權限也看得到', () => expect(find([], []).kind).toBe('inventory'));
  it('切回舊版：只有輪盤權限看不到；有原盤點權限照樣開舊版', () => {
    expect(find([], ['inventory'])).toBeUndefined();
    const item = find(['inventory.inventory.view'], ['inventory']);
    expect(item.fallback).toBe(true);
    expect(item.kind).toBeUndefined();
  });
});
