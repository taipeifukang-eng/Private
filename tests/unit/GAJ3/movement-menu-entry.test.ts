import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { workspaceNavigation } from '@/lib/workspace/navigation';
import type { Context } from '@/lib/workspace/server';

// 人資只有「批次異動」權限（employee.promotion.batch）時，選單入口是「人員異動管理」，
// 進去後第一個分頁「批次輸入異動」就是舊稱「批次異動驗證」的畫面；選單裡本來就沒有獨立的「批次異動驗證」按鈕。
const ctxWith = (codes: string[]): Context => ({ has: (...c: string[]) => c.some((x) => codes.includes(x)), roleCodes: new Set<string>() }) as unknown as Context;
const items = (codes: string[], features: Record<string, boolean>) => workspaceNavigation(ctxWith(codes), features).flatMap((g) => g.items);
const root = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('GAJ3 人資從選單進入人員異動畫面', () => {
  it('只有批次異動權限：選單有「人員異動管理」且可開新版頁（kind=movement-management）', () => {
    const entry = items(['employee.promotion.batch'], { movementDraft: true }).find((i: any) => i.label === '人員異動管理');
    expect(entry).toBeTruthy();
    expect(entry!.kind).toBe('movement-management');
  });

  it('三項功能旗標都沒有、也沒有任何權限：不出現人員異動管理', () => {
    expect(items([], {}).some((i: any) => i.label === '人員異動管理')).toBe(false);
  });

  it('旗標全無但持有舊版 employee.movement.manage：仍有舊版入口（無新版 kind）', () => {
    const entry = items(['employee.movement.manage'], {}).find((i: any) => i.label === '人員異動管理');
    expect(entry).toBeTruthy();
    expect((entry as any).kind).toBeUndefined();
  });

  it('選單沒有獨立的「批次異動驗證」項目（它是人員異動管理裡的「批次輸入異動」分頁）', () => {
    expect(items(['employee.promotion.batch'], { movementDraft: true }).some((i: any) => i.label === '批次異動驗證')).toBe(false);
    const page = read('vue-workspace/src/pages/MovementManagement.vue');
    expect(page).toContain("label:'批次輸入異動',allowed:session.data?.capabilities.movementDraft");
  });

  it('入口旗標與舊版一致：movementDraft 只看 employee.promotion.batch', () => {
    expect(read('app/api/workspace/session/route.ts')).toMatch(/movementDraft:ctx\.has\("employee\.promotion\.batch"\)/);
  });
});
