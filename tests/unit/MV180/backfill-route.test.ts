import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isSupersededMovement, taipeiToday } from '@/lib/employee-movement-backfill';

// 舊版「人員異動管理」批次存檔：補登過去的異動不得改壞員工主檔（與資料庫補丁 180 同規則）。
// 用記憶體假資料庫跑真正的 POST，不連任何資料庫；觸發器不在這裡跑，只看路由自己寫了什麼。

type Row = Record<string, any>;
const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, failLater: false }));

function fakeClient() {
  const from = (table: string) => {
    const rows = (state.tables[table] ||= []);
    const filters: ((r: Row) => boolean)[] = [];
    let op = 'select'; let payload: any; let one = false; let usedGt = false;
    const q: any = {};
    const add = (f: (r: Row) => boolean) => { filters.push(f); return q; };
    Object.assign(q, {
      select: () => q, order: () => q, limit: () => q, or: () => q,
      insert: (p: any) => { op = 'insert'; payload = p; return q; },
      update: (p: any) => { op = 'update'; payload = p; return q; },
      eq: (k: string, v: any) => add((r) => r[k] === v),
      neq: (k: string, v: any) => add((r) => r[k] !== v),
      is: (k: string, v: any) => add((r) => (r[k] ?? null) === v),
      in: (k: string, v: any[]) => add((r) => v.includes(r[k])),
      gt: (k: string, v: any) => { usedGt = true; return add((r) => r[k] > v); },
      gte: (k: string, v: any) => add((r) => r[k] >= v),
      lte: (k: string, v: any) => add((r) => r[k] <= v),
      lt: (k: string, v: any) => add((r) => r[k] < v),
      single: () => { one = true; return q; },
      maybeSingle: () => { one = true; return q; },
      then: (ok: any, bad: any) => Promise.resolve().then(() => {
        if (usedGt && state.failLater) return { data: null, error: { message: '模擬查詢失敗' } };
        if (op === 'insert') {
          const list = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ ...r }));
          rows.push(...list);
          return { data: list, error: null };
        }
        const hit = rows.filter((r) => filters.every((f) => f(r)));
        if (op === 'update') hit.forEach((r) => Object.assign(r, payload));
        return { data: one ? hit[0] ?? null : hit.map((r) => ({ ...r })), error: null };
      }).then(ok, bad),
    });
    return q;
  };
  return { from, rpc: async () => ({ data: false, error: null }), auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } };
}

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fakeClient(), createAdminClient: () => fakeClient() }));
vi.mock('@/lib/permissions/check', () => ({ requirePermission: async () => ({ allowed: true }), hasPermission: async () => true }));
vi.mock('@/lib/monthly-staff/promotion-position-sync', () => ({
  syncOnboardingPharmacistToMonthlyStaffStatus: async () => {},
  syncPromotionPositionToMonthlyStaffStatus: async () => {},
  syncEmployeePromotionTimelineToMonthlyStaffStatus: async () => {},
}));

import { POST } from '@/app/api/employee-movements/batch/route';

const CODE = 'FK9999';
const hist = (movement_type: string, movement_date: string) => ({ employee_code: CODE, employee_name: '測試員', movement_type, movement_date });
const emp = () => state.tables.store_employees[0];
const post = async (...items: Row[]) => {
  const res = await POST({
    json: async () => ({ movements: items.map((i) => ({ employee_code: CODE, employee_name: '測試員', store_id: 's1', birthday: '1990-01-01', notes: '', ...i })) }),
  } as any);
  return { status: res.status, body: await res.json() };
};
function seed(master: Row, history: Row[]) {
  state.failLater = false;
  state.tables = {
    stores: [{ id: 's1', store_name: '一店' }, { id: 's2', store_name: '二店' }],
    store_employees: [{ employee_code: CODE, employee_name: '測試員', store_id: 's1', position: '專員', current_position: '專員', start_date: '2025-01-01', is_pharmacist: false, ...master }],
    employee_movement_history: history,
  };
}
const resigned = { is_active: false, employment_status: 'resigned', last_movement_date: '2026-09-30', last_movement_type: 'resignation' };
const active = { is_active: true, employment_status: 'active', last_movement_date: '2025-01-01', last_movement_type: 'onboarding' };

describe('舊版批次存檔：補登過去的異動', () => {
  beforeEach(() => seed(resigned, [hist('resignation', '2026-09-30')]));

  it.each([['onboarding', '2026-07-01'], ['leave_without_pay', '2026-07-01'], ['return_to_work', '2026-07-01']])(
    '離職後補登較早的 %s：歷史有寫、主檔仍是離職', async (movement_type, effective_date) => {
      const r = await post({ movement_type, effective_date });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(state.tables.employee_movement_history).toHaveLength(2);
      expect(emp()).toMatchObject(resigned);
    });

  it('離職後補登入職：寫生日，不改到職日與藥師身分', async () => {
    seed({ ...resigned, is_pharmacist: true }, [hist('resignation', '2026-09-30')]);
    await post({ movement_type: 'onboarding', effective_date: '2026-07-01' });
    expect(emp()).toMatchObject({ start_date: '2025-01-01', is_pharmacist: true, birthday: '1990-01-01' });
  });

  it('回任後補登較早的離職：仍在職', async () => {
    seed({ ...active, last_movement_date: '2026-10-01' }, [hist('onboarding', '2026-10-01')]);
    await post({ movement_type: 'resignation', effective_date: '2026-06-30' });
    expect(emp()).toMatchObject({ is_active: true, employment_status: 'active', last_movement_date: '2026-10-01' });
  });

  it('回任後補登舊的入職：到職日、姓名、藥師身分不變', async () => {
    seed({ ...active, start_date: '2026-10-01', is_pharmacist: true }, [hist('onboarding', '2026-10-01')]);
    await post({ movement_type: 'onboarding', effective_date: '2020-01-01', employee_name: '舊名' });
    expect(emp()).toMatchObject({ start_date: '2026-10-01', employee_name: '測試員', is_pharmacist: true, birthday: '1990-01-01' });
  });

  it('同批裡被跳過的重複舊入職，也不會改到職日', async () => {
    seed({ ...active, start_date: '2026-10-01' }, [hist('onboarding', '2020-01-01'), hist('onboarding', '2026-10-01')]);
    const r = await post({ movement_type: 'onboarding', effective_date: '2020-01-01' }, { movement_type: 'pass_probation', effective_date: '2026-11-01' });
    expect(r.body).toMatchObject({ created: 1, skipped: 1 });
    expect(emp().start_date).toBe('2026-10-01');
  });

  it('查詢既有異動失敗：回 500，什麼都不寫', async () => {
    state.failLater = true;
    const r = await post({ movement_type: 'onboarding', effective_date: '2026-07-01' });
    expect(r.status).toBe(500);
    expect(state.tables.employee_movement_history).toHaveLength(1);
    expect(emp()).toMatchObject(resigned);
  });
});

describe('舊版批次存檔：照日期順序登記，結果不變', () => {
  it.each([
    ['resignation', { is_active: false, employment_status: 'resigned' }],
    ['leave_without_pay', { is_active: true, employment_status: 'leave_without_pay' }],
    ['return_to_work', { is_active: true, employment_status: 'active' }],
  ])('%s', async (movement_type, expected) => {
    seed(active, [hist('onboarding', '2025-01-01')]);
    await post({ movement_type, effective_date: '2026-12-01' });
    expect(emp()).toMatchObject({ ...expected, last_movement_date: '2026-12-01', last_movement_type: movement_type });
  });

  it('離職後真正回任：改為在職、到職日更新', async () => {
    seed(resigned, [hist('resignation', '2026-09-30')]);
    await post({ movement_type: 'onboarding', effective_date: '2026-12-01' });
    expect(emp()).toMatchObject({ is_active: true, employment_status: 'active', start_date: '2026-12-01' });
  });
});

describe('判斷規則', () => {
  const m = (movement_type: string, movement_date: string) => ({ employee_code: CODE, movement_type, movement_date });
  const today = '2026-12-28';
  it('同日不算較晚；升職等非狀態異動不算；別人的異動不算', () => {
    expect(isSupersededMovement(m('onboarding', '2026-09-30'), [m('resignation', '2026-09-30')], today)).toBe(false);
    expect(isSupersededMovement(m('onboarding', '2026-07-01'), [m('promotion', '2026-09-30')], today)).toBe(false);
    expect(isSupersededMovement(m('onboarding', '2026-07-01'), [{ ...m('resignation', '2026-09-30'), employee_code: 'FK0001' }], today)).toBe(false);
  });
  it('未來的異動：不擋今天的離職、留停、復職，但擋入職', () => {
    const future = [m('store_transfer', '2027-01-15')];
    for (const t of ['resignation', 'leave_without_pay', 'return_to_work']) expect(isSupersededMovement(m(t, today), future, today)).toBe(false);
    expect(isSupersededMovement(m('onboarding', today), future, today)).toBe(true);
    expect(isSupersededMovement(m('resignation', '2026-12-01'), [m('store_transfer', today)], today)).toBe(true);
  });
  it('台北日期', () => {
    expect(taipeiToday(new Date('2026-12-27T16:30:00Z'))).toBe('2026-12-28');
  });
});
