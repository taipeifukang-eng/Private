import { describe, expect, it } from 'vitest';
import { scopeConflicts } from '../../../vue-workspace/src/role-scope';

const perm = (code: string, granted = true, module = code.split('.')[0]) => ({
  code, granted, module, feature: code.split('.')[1], action: code.split('.')[2],
});

describe('權限頁：列出查看範圍重複的功能', () => {
  it('列出是哪個功能、同時授予哪些範圍；未授予與非範圍權限不算', () => {
    const r = scopeConflicts([
      perm('store.store.view_own'), perm('store.store.view_all'), perm('store.store.edit'),
      perm('task.task.view_own'), perm('task.task.view_all', false),
    ]);
    expect(r.map((c) => c.key)).toEqual(['store.store']);
    expect(r[0].permissions.map((p) => p.action)).toEqual(['view_own', 'view_all']);
  });

  it('模組中英文名稱混用時視為同一模組', () => {
    const r = scopeConflicts(
      [perm('store.store.view_own', true, '門市管理'), perm('store.store.view_all')],
      (m) => (m === '門市管理' ? 'store' : m),
    );
    expect(r).toHaveLength(1);
    expect(r[0].module).toBe('store');
  });

  it('活動專案舊 view 與 view_own 並存不算重複', () => {
    expect(scopeConflicts([perm('activity.campaign.view'), perm('activity.campaign.view_own')])).toEqual([]);
  });
});
