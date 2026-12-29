// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { loadSfc } from './sfc';

const DIR = 'components/pharmacist-guarantee';
const calls: { url: string; method: string; body: any }[] = [];
let reply: (url: string) => unknown = () => ({});
beforeEach(() => {
  calls.length = 0;
  reply = () => ({ success: true, version: 2 });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method || 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
    return new Response(JSON.stringify(reply(url)), { status: 200 });
  });
});
enableAutoUnmount(afterEach);
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const line = {
  contract_id: 'c1', month: '2026-12', employee_code: '00123', employee_name: '測試甲', store_id: 's', store_code: '0007', store_name: '測試店',
  base: 7000, adjust: 0, amount: 7000, status: 'pay', term_no: 1, term_month_no: 3, term_years: 2, auto_renewed: false, hold: false, note: null,
};
const contract = { id: 'c1', employee_code: '00123', employee_name: '測試甲', due_month: '2027-04', end_type: null, term_years: 2, start_month: '2025-05' };
function overview(caps: Partial<Record<'edit' | 'confirm' | 'admin', boolean>>, month: Record<string, unknown> = {}) {
  return {
    version: 5, caps: { view: true, edit: false, confirm: false, admin: false, ...caps }, today: '2027-01-05', importedThrough: null,
    lastConfirmed: '2026-11', nextMonth: '2026-12', isEmpty: false,
    month: {
      month: '2026-12', state: 'draft', payDate: '2027-01-15', canConfirm: true, blockers: [], people: 1, total: 7000,
      lines: [line], renewed: [], run: null, canUnlock: false, ...month,
    },
    runs: [], contracts: [contract], pending: [], refunds: [], adjustments: [], rates: [],
  };
}
const $ = (s: string) => document.body.querySelector<HTMLElement>(s);
async function setValue(selector: string, value: string) {
  const el = $(selector) as HTMLInputElement;
  el.value = value;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input'));
  await flushPromises();
}
async function click(selector: string) {
  ($(selector) as HTMLElement).click();
  await flushPromises();
}
async function mountView(name: string, props: Record<string, unknown>) {
  return mount(await loadSfc(`${DIR}/${name}.vue`), { props, attachTo: document.body });
}

describe('每月名單按鈕依權限顯示', () => {
  it('只有 view：沒有確認、解除鎖定、新增補扣', async () => {
    await mountView('MonthView', { overview: overview({}) });
    expect($('[data-confirm]')).toBeNull();
    expect($('[data-unlock]')).toBeNull();
    expect($('[data-add-adjust]')).toBeNull();
    expect(($('[data-export]') as HTMLButtonElement).disabled).toBe(true);
    expect($('[data-export-reason]')?.textContent).toContain('已確認');
  });
  it('已確認月份：可匯出；admin 且可解鎖才有解除鎖定', async () => {
    await mountView('MonthView', { overview: overview({ admin: true }, { state: 'confirmed', canUnlock: true }) });
    expect(($('[data-export]') as HTMLButtonElement).disabled).toBe(false);
    expect($('[data-unlock]')).not.toBeNull();
  });
  it('有待處理時確認按鈕不可按', async () => {
    await mountView('MonthView', { overview: overview({ confirm: true }, { canConfirm: false, blockers: ['跨區'] }) });
    expect(($('[data-confirm]') as HTMLButtonElement).disabled).toBe(true);
    expect($('[data-blockers]')?.textContent).toContain('跨區');
  });
});

describe('確認前對話框', () => {
  it('先顯示人數與總額，按確認鎖定才送出', async () => {
    const view = await mountView('MonthView', { overview: overview({ confirm: true }) });
    await click('[data-confirm]');
    expect($('[data-confirm-text]')?.textContent).toMatch(/共\s*1\s*人，總額\s*7,000\s*元/);
    expect(calls).toHaveLength(0);
    await click('[data-submit]');
    expect(calls).toEqual([
      { url: '/api/workspace/pharmacist-guarantee/months/2026-12/confirm', method: 'POST', body: { version: 5, expectedTotal: 7000, expectedPeople: 1 } },
    ]);
    expect(view.emitted('changed')).toHaveLength(1);
  });
});

describe('破例欄位', () => {
  it('勾破例才出現經理欄位；沒填完不試算', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      reply = (url) =>
        url.includes('employees')
          ? { employees: [{ employee_code: '00123', employee_name: '測試甲', store_id: 's', store_code: '0007', store_name: '測試店', county: '台北市', region_key: 'north', region_name: '北區', eligible: true, reason: null }] }
          : { ok: true, errors: [], warnings: [], start_month: '2027-01', end_month: '2028-12', monthly_amount: 7000, total: 168000 };
      await mountView('NewContractDialog', { version: 5 });
      expect($('[data-approval]')).toBeNull();
      await setValue('[data-employee-q]', '測試');
      $('form')!.dispatchEvent(new Event('submit'));
      await flushPromises();
      await click('[data-employee]');
      await setValue('[data-sign-date]', '2026-12-10');
      await click('[data-exception]');
      expect($('[data-approval]')).not.toBeNull();
      await vi.advanceTimersByTimeAsync(400);
      expect(calls.some((c) => c.url.endsWith('/quote'))).toBe(false);
      expect(($('[data-submit]') as HTMLButtonElement).disabled).toBe(true);
      await setValue('[data-approver]', '王經理');
      await setValue('[data-approved-on]', '2026-12-10');
      await setValue('[data-reason]', '破例');
      await vi.advanceTimersByTimeAsync(400);
      await flushPromises();
      expect(calls.find((c) => c.url.endsWith('/quote'))?.body.exception).toEqual({ approver: '王經理', approved_on: '2026-12-10', reason: '破例' });
      expect(($('[data-submit]') as HTMLButtonElement).disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('終止與退款', () => {
  it('先選原因才出現欄位；試算前不能送出', async () => {
    await mountView('EndDialog', { contract, version: 5 });
    expect($('[data-end-date]')).toBeNull();
    expect(($('[data-submit]') as HTMLButtonElement).disabled).toBe(true);
    await setValue('[data-end-type]', 'breach');
    await setValue('[data-end-date]', '2026-12-10');
    reply = () => ({
      version: 5, refund_required: true, end_date: '2026-12-10', notice: null, newContract: null, errors: [],
      preview: { term_no: 1, term_start: '2025-05', term_end: '2027-04', completed: false, last_month: '2026-11', refund_amount: 14000, detail: [{ month: '2026-11', amount: 7000 }] },
    });
    await click('[data-preview]');
    expect($('[data-refund]')?.textContent).toContain('14,000');
    expect(($('[data-submit]') as HTMLButtonElement).disabled).toBe(false);
    await click('[data-submit]');
    expect(calls.at(-1)?.body).toEqual({ type: 'breach', endDate: '2026-12-10', version: 5, expectedRefund: 14000 });
  });
  it('有填內容時關閉要先確認放棄', async () => {
    const view = await mountView('EndDialog', { contract, version: 5 });
    await setValue('[data-end-type]', 'breach');
    await click('[data-close]');
    expect(view.emitted('close')).toBeUndefined();
    await click('[data-discard]');
    expect(view.emitted('close')).toHaveLength(1);
  });
  it('沒有 edit 權限看不到退款步驟按鈕', async () => {
    const refunds = [{ id: 'r', contract_id: 'c1', employee_name: '甲', employee_code: 'T', term_no: 1, amount: 5000, detail: [], status: 'pending' }];
    const view = await mountView('RefundsView', { overview: { ...overview({}), refunds } });
    expect($('[data-step]')).toBeNull();
    await view.setProps({ overview: { ...overview({ edit: true }), refunds } });
    expect(document.body.querySelectorAll('[data-step]')).toHaveLength(2);
  });
  it('合約與金額表：沒有權限時沒有新增按鈕', async () => {
    await mountView('ContractsView', { overview: { ...overview({}), contracts: [] } });
    await mountView('RatesView', { overview: overview({ edit: true }) });
    expect($('[data-new-contract]')).toBeNull();
    expect($('[data-new-rate]')).toBeNull();
    expect($('[data-readonly]')).not.toBeNull();
  });
});

describe('藥師管理頁', () => {
  const page = fs.readFileSync(path.resolve(__dirname, '../../../vue-workspace/src/pages/Pharmacists.vue'), 'utf8');
  it('只有保證金權限時不呼叫原藥師 API，原分頁不渲染', () => {
    expect(page).toContain('if (mode.original) void loadOverview();');
    expect(page.match(/<section v-if="mode\.original" v-show=/g)).toHaveLength(2);
    expect(page).toContain('v-if="mode.guarantee"');
  });
});

describe('確認／解鎖對話框綁定開啟時的月份', () => {
  it('月份變了（他人先確認）就關閉並說明，不可直接鎖定下一個月', async () => {
    const view = await mountView('MonthView', { overview: overview({ confirm: true }) });
    await click('[data-confirm]');
    await view.setProps({ overview: overview({ confirm: true }, { month: '2027-01' }) });
    await flushPromises();
    expect($('[data-submit]')).toBeNull();
    expect($('[data-dialog-closed]')?.textContent).toContain('2027-01');
  });
  it('送出收到 409 就關閉對話框並顯示原因', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: '資料已被其他人更新' }), { status: 409 }));
    const view = await mountView('MonthView', { overview: overview({ confirm: true }) });
    await click('[data-confirm]');
    await click('[data-submit]');
    expect($('[data-submit]')).toBeNull();
    expect($('[data-dialog-closed]')?.textContent).toContain('資料已被其他人更新');
    expect(view.emitted('stale')).toHaveLength(1);
  });
});

describe('匯入寫入', () => {
  it('帶預覽顯示的「已發放到」，不讓伺服器依當天日期重算', async () => {
    reply = (url) =>
      url.endsWith('preview')
        ? { version: 3, fileName: 'a.xlsx', through: '2026-10', counts: { contracts: 1, runs: 1, lines: 1, adjustments: 0, refunds: 0 }, months: [], differences: [], decisions: [], warnings: [], unknown_employees: [], cross_region: [], store_changes: [], draft: { month: '2026-11', people: 1, total: 1 }, canCommit: true, blockReason: null }
        : { success: true, version: 4 };
    await mountView('ImportView', {});
    const input = $('[data-file]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.xlsx')] });
    input.dispatchEvent(new Event('change'));
    await flushPromises();
    await click('[data-preview]');
    await click('[data-commit]');
    await click('[data-submit]');
    const sent = calls.find((c) => c.url.endsWith('commit'))!.body as FormData;
    expect(JSON.parse(String(sent.get('options')))).toMatchObject({ through: '2026-10' });
  });
});

describe('合約檔案直接上傳到儲存桶', () => {
  it('API 只簽網址，檔案本體不經過 API 函式', async () => {
    reply = (url) => (url.endsWith('/files') ? { path: 'uploads/u/f.pdf', url: 'https://storage.test/sign?token=t' } : {});
    const { pgApi } = await import('../../../vue-workspace/src/lib/pharmacist-guarantee-api');
    const file = new File(['%PDF-1.4'], '合約.pdf', { type: 'application/pdf' });
    expect(await pgApi.upload(file)).toEqual({ path: 'uploads/u/f.pdf' });
    expect(calls.map((c) => [c.method, c.url])).toEqual([['POST', '/api/workspace/pharmacist-guarantee/files'], ['PUT', 'https://storage.test/sign?token=t']]);
    expect(calls[0].body).toEqual({ type: 'application/pdf', size: file.size });
    expect(calls[1].body).toBe(file);
  });
});

describe('匯入預覽的舊資料跨區名單', () => {
  it('列出請使用者確認的人', async () => {
    reply = () => ({ version: 3, fileName: 'a.xlsx', through: '2026-10', counts: { contracts: 1, runs: 1, lines: 1, adjustments: 0, refunds: 0 }, months: [], differences: [], decisions: [], warnings: [], unknown_employees: [], cross_region: [{ employee_code: 'T9', employee_name: '丙', message: '調到合約區以外的門市' }], store_changes: [{ employee_code: 'T8', employee_name: '丁', excel_dept: '901甲北', system_store: '0902 乙南' }], draft: { month: '2026-11', people: 1, total: 1 }, canCommit: true, blockReason: null });
    await mountView('ImportView', {});
    const input = $('[data-file]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.xlsx')] });
    input.dispatchEvent(new Event('change'));
    await flushPromises();
    await click('[data-preview]');
    expect($('[data-import-cross]')?.textContent).toContain('T9 丙：調到合約區以外的門市');
    for (const text of ['門市改用系統目前門市', 'T8', '丁', '901甲北', '0902 乙南']) expect($('[data-import-stores]')?.textContent).toContain(text);
  });
});

describe('匯入的退款狀態', () => {
  it('沒有預設值：顯示請選擇、列出缺哪幾筆、每筆都選了才能匯入', async () => {
    const decision = (code: string, name: string) => ({ employee_code: code, employee_name: name, contract_id: code, message: '請確認退款', end_date: '', refund_amount: 5000, refund_status: 'pending', resolved: false, end_date_known: false });
    reply = () => ({ version: 3, fileName: 'a.xlsx', through: '2026-10', counts: { contracts: 2, runs: 1, lines: 1, adjustments: 0, refunds: 2 }, months: [], differences: [], decisions: [decision('T1', '甲'), decision('T2', '乙')], warnings: [], unknown_employees: [], cross_region: [], store_changes: [], draft: { month: '2026-11', people: 1, total: 1 }, canCommit: true, blockReason: null });
    await mountView('ImportView', {});
    const input = $('[data-file]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.xlsx')] });
    input.dispatchEvent(new Event('change'));
    await flushPromises();
    await click('[data-preview]');
    const selects = () => [...document.body.querySelectorAll<HTMLSelectElement>('[data-decision] select')];
    expect(selects().map((s) => [s.value, s.selectedOptions[0]?.textContent?.trim()])).toEqual([['', '請選擇'], ['', '請選擇']]);
    const commit = () => $('[data-commit]') as HTMLButtonElement;
    expect(commit().disabled).toBe(true);
    expect($('[data-missing-refund]')?.textContent).toContain('T1 甲、T2 乙');
    const choose = async (i: number) => {
      selects()[i].value = 'collected';
      selects()[i].dispatchEvent(new Event('change'));
      await flushPromises();
    };
    await choose(0);
    expect($('[data-missing-refund]')?.textContent).not.toContain('T1');
    await click('[data-preview]');
    expect(commit().disabled).toBe(true);
    await choose(1);
    expect($('[data-missing-refund]')).toBeNull();
    await click('[data-preview]');
    expect(commit().disabled).toBe(false);
  });
});

