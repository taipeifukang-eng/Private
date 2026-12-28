import { beforeEach, describe, expect, it, vi } from 'vitest';

// 每月人員狀態的人員搜尋（tools?op=employees）：scope=all 才含總部人員，且限有獎金編輯權限。
// 假 ctx，不連資料庫；DEV 沒有 monthly.status.add_employee 可指派，「只有新增人員權限」在這裡驗。
let perms: string[] = [];
const filters: string[] = [];
function chain(table: string): any {
  const q: any = new Proxy(function () {}, {
    get(_t, prop: string) {
      if (prop === 'then') return (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej);
      return (...args: unknown[]) => { if (prop === 'neq') filters.push(`${table}.${args.join('!=')}`); return q; };
    },
  });
  return q;
}
vi.mock('@/lib/workspace/modules', () => ({
  moduleContext: async () => ({ has: (...codes: string[]) => codes.some((x) => perms.includes(x)), admin: { from: chain } }),
  requireStore: async () => ({ id: 's1', store_code: 'ZT01' }),
  monthValue: (v: string) => v,
}));
vi.mock('@/app/store/actions', () => ({ getStoreMonthlySummary: vi.fn(), exportMonthlyStatusForBonus: vi.fn() }));
vi.mock('@/app/api/export-single-item-bonus-pdf/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/monthly-status/bonus-details/route', () => ({ GET: vi.fn() }));
vi.mock('@/app/api/monthly-status/bonus-quarter-summary/route', () => ({ GET: vi.fn() }));
vi.mock('@/app/api/performance-data/route', () => ({ GET: vi.fn() }));
vi.mock('@/app/api/import-performance/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/import-store-stats/route', () => ({ POST: vi.fn() }));
vi.mock('@/lib/workspace/activity-view', () => ({ activityDetailResponse: vi.fn(), activityListResponse: vi.fn() }));

async function search(scope?: string, q = 'FK') {
  const { GET } = await import('@/app/api/workspace/monthly/tools/route');
  return GET(new Request(`http://localhost/api/workspace/monthly/tools?month=2099-03&store=s1&op=employees&q=${q}${scope ? `&scope=${scope}` : ''}`));
}

describe('人員搜尋的總部人員範圍', () => {
  beforeEach(() => { filters.length = 0; });

  it('只有新增人員權限：scope=all 回 403（空白關鍵字也一樣），不帶 scope 可用且排除總部', async () => {
    perms = ['monthly.status.add_employee'];
    expect((await search('all')).status).toBe(403);
    expect((await search('all', '')).status).toBe(403);
    expect(filters).toEqual([]);
    expect((await search()).status).toBe(200);
    expect(filters).toContain('store_employees.staff_type!=hq');
  });

  it('有獎金編輯權限：scope=all 不排除總部；scope=store 仍排除', async () => {
    perms = ['monthly.allowance.edit_support_bonus'];
    expect((await search('all')).status).toBe(200);
    expect(filters).toEqual([]);
    expect((await search('store')).status).toBe(200);
    expect(filters).toEqual(['store_employees.staff_type!=hq']);
  });
});
