import { beforeEach, describe, expect, it } from 'vitest';
import {
  TAX_ACK_LABEL, TAX_CHECK_LABELS, TAX_DISSOLVED_MESSAGE, TAX_NOT_STORE_HISTORY_MESSAGE, buildTaxCheck, saveWithTaxCheck, checkStatusOf, checkTaxIdInput, decideClosedStoreBill, taxPeriodText,
  type ClosedStoreInput,
} from '@/lib/workspace/general-affairs/store-tax-rules';
import { lookupTaxRegistry, resetTaxRegistryState, type FetchLike } from '@/lib/workspace/general-affairs/tax-registry-lookup';
import { emptyLookup } from '@/lib/workspace/general-affairs/tax-registry-rules';
import { UTILITY_BILL_CODE_MESSAGES } from '@/lib/workspace/general-affairs/utility-bill-messages';
import { canUseTaxRegistry } from '@/lib/workspace/general-affairs/tax-registry';

// 總務第一期 D 組：閉店門市帳單、門市統編歷史、歇業提醒的純規則（判斷表、統編檢查、官方查核結果對照、訊息文字）。
const TAX = '03795904'; // 檢查碼正確
const OTHER = '04595257';
const base: ClosedStoreInput = { storeActive: false, changed: true, taxId: TAX, historyTaxIds: [TAX], check: 'ACTIVE', acked: false };
const decide = (o: Partial<ClosedStoreInput> = {}) => decideClosedStoreBill({ ...base, ...o });

describe('閉店門市帳單判斷表', () => {
  it('使用中門市、其他據點：完全不適用（行為與以前相同）', () => {
    expect(decide({ storeActive: true, historyTaxIds: [], taxId: null, check: null })).toEqual({ kind: 'NOT_APPLICABLE' });
  });
  it('閉店門市但這次沒有換門市、沒有換買受人、也不是新增：不重查', () => {
    expect(decide({ changed: false, historyTaxIds: [], check: null })).toEqual({ kind: 'NOT_APPLICABLE' });
  });
  it('統編不在這間門市的歷史：擋下，白話訊息固定', () => {
    const d = decide({ taxId: OTHER });
    expect(d).toMatchObject({ kind: 'NOT_STORE_HISTORY', code: 'TAX_ID_NOT_STORE_HISTORY', message: TAX_NOT_STORE_HISTORY_MESSAGE });
    expect(TAX_NOT_STORE_HISTORY_MESSAGE).toBe('這個統一編號不是這間門市用過的，請改選，或先到門市沿革補登');
  });
  it('買受人沒有統編、或歷史是空的：也是統編不在歷史', () => {
    expect(decide({ taxId: null })).toMatchObject({ kind: 'NOT_STORE_HISTORY' });
    expect(decide({ historyTaxIds: [] })).toMatchObject({ kind: 'NOT_STORE_HISTORY' });
  });
  it('歷史比對會整理空白與全形，不會因為格式不同判錯', () => {
    expect(decide({ historyTaxIds: [' ０３７９５９０４ '] })).toMatchObject({ kind: 'OK' });
  });
  it('統編在歷史內但還沒查核：要求先查（資料庫回 TAX_CHECK_NEEDED、不寫入）', () => {
    expect(decide({ check: null })).toEqual({ kind: 'CHECK_NEEDED', code: 'TAX_CHECK_NEEDED' });
  });
  it('查得歇業：沒勾「我已評估」擋下並顯示定案文字；勾了才通過並記錄勾選', () => {
    expect(decide({ check: 'DISSOLVED' })).toMatchObject({ kind: 'DISSOLVED_NEEDS_ACK', code: 'TAX_ID_DISSOLVED', message: '此統一編號已經歇業，請評估是否使用' });
    expect(TAX_DISSOLVED_MESSAGE).toBe('此統一編號已經歇業，請評估是否使用');
    expect(TAX_ACK_LABEL).toBe('我已評估');
    expect(decide({ check: 'DISSOLVED', acked: true })).toEqual({ kind: 'OK', check: 'DISSOLVED', warning: null, recordAck: true });
  });
  it('營業中：直接通過、不記錄評估；不是歇業時勾了評估也不記錄', () => {
    expect(decide({ check: 'ACTIVE' })).toEqual({ kind: 'OK', check: 'ACTIVE', warning: null, recordAck: false });
    expect(decide({ check: 'ACTIVE', acked: true })).toMatchObject({ recordAck: false });
  });
  it('暫時無法查核、查無資料：只給提醒，不擋（不需要勾評估）', () => {
    expect(decide({ check: 'UNKNOWN' })).toEqual({ kind: 'OK', check: 'UNKNOWN', warning: 'TAX_CHECK_UNAVAILABLE', recordAck: false });
    expect(decide({ check: 'NOT_FOUND' })).toEqual({ kind: 'OK', check: 'NOT_FOUND', warning: 'TAX_CHECK_NOT_FOUND', recordAck: false });
  });
  it('檢查順序：統編不在歷史比「沒查核」「歇業」優先', () => {
    expect(decide({ taxId: OTHER, check: 'DISSOLVED' })).toMatchObject({ kind: 'NOT_STORE_HISTORY' });
    expect(decide({ taxId: OTHER, check: null })).toMatchObject({ kind: 'NOT_STORE_HISTORY' });
  });
});

describe('官方查核結果轉換', () => {
  it('查核狀態對照：FOUND→營業中、DISSOLVED→已歇業、NOT_FOUND→查無資料，連不上與檢查碼錯誤都是暫時無法查核', () => {
    expect(checkStatusOf({ status: 'FOUND' })).toBe('ACTIVE');
    expect(checkStatusOf({ status: 'DISSOLVED' })).toBe('DISSOLVED');
    expect(checkStatusOf({ status: 'NOT_FOUND' })).toBe('NOT_FOUND');
    expect(checkStatusOf({ status: 'UNAVAILABLE' })).toBe('UNKNOWN');
    expect(checkStatusOf({ status: 'CHECKSUM_INVALID' })).toBe('UNKNOWN');
    expect(checkStatusOf(null)).toBe('UNKNOWN');
    expect(TAX_CHECK_LABELS).toEqual({ ACTIVE: '營業中', DISSOLVED: '已歇業', UNKNOWN: '暫時無法查核', NOT_FOUND: '查無資料' });
  });
  it('buildTaxCheck：給資料庫的 status、summary（最多 200 字）、lookup', () => {
    const l = emptyLookup(TAX, 'DISSOLVED', { name: '日興隆纖維有限公司', status_desc: '解散' });
    const c = buildTaxCheck(l);
    expect(c.status).toBe('DISSOLVED');
    expect(c.summary).toContain('解散');
    expect(c.summary.length).toBeLessThanOrEqual(200);
    expect(c.lookup).toBe(l);
    expect(buildTaxCheck(emptyLookup(TAX, 'UNAVAILABLE')).summary).toContain('暫時無法查核');
    expect(buildTaxCheck(emptyLookup(TAX, 'NOT_FOUND')).status).toBe('NOT_FOUND');
    const long = buildTaxCheck(emptyLookup(TAX, 'FOUND', { name: '長'.repeat(500) }));
    expect(long.summary.length).toBe(200);
  });
});

describe('統一編號輸入（搬遷與補登）', () => {
  it('空白合法；有填要 8 碼數字且通過檢查碼；整理全形與空白', () => {
    expect(checkTaxIdInput('')).toEqual({ value: null, problem: null });
    expect(checkTaxIdInput(undefined)).toEqual({ value: null, problem: null });
    expect(checkTaxIdInput(' ０３７９５９０４ ')).toEqual({ value: TAX, problem: null });
    expect(checkTaxIdInput('1234').problem).toBe('統一編號要是 8 碼數字');
    expect(checkTaxIdInput('12345678').problem).toContain('檢查碼錯誤');
    expect(checkTaxIdInput('12345678', '新統一編號').problem).toBe('新統一編號 12345678 的檢查碼錯誤，請確認是否輸入正確');
    expect(checkTaxIdInput('1234567a').problem).toBe('統一編號要是 8 碼數字');
  });
  it('使用區間文字', () => {
    expect(taxPeriodText('2024-03-01', null)).toBe('2024-03-01 起（使用中）');
    expect(taxPeriodText(null, null)).toBe('使用中');
    expect(taxPeriodText('2024-03-01', '2025-06-30')).toBe('2024-03-01～2025-06-30');
    expect(taxPeriodText(null, '2025-06-30')).toBe('（起日不詳）～2025-06-30');
  });
});

describe('錯誤碼都有白話訊息', () => {
  it('新增的錯誤碼', () => {
    for (const code of ['TAX_ID_DISSOLVED', 'TAX_ID_NOT_STORE_HISTORY', 'TAX_CHECK_NEEDED', 'TAX_CHECK_UNAVAILABLE', 'TAX_CHECK_NOT_FOUND', 'TAX_ID_FORMAT', 'TAX_CHECKSUM_INVALID', 'TAX_ID_DUPLICATE', 'TAX_CURRENT_EXISTS', 'TAX_RANGE']) {
      expect(UTILITY_BILL_CODE_MESSAGES[code], code).toBeTruthy();
    }
    expect(UTILITY_BILL_CODE_MESSAGES.TAX_ID_DISSOLVED).toBe('此統一編號已經歇業，請評估是否使用');
    expect(UTILITY_BILL_CODE_MESSAGES.TAX_ID_NOT_STORE_HISTORY).toBe(TAX_NOT_STORE_HISTORY_MESSAGE);
    // STORE_INACTIVE 保留給其他停用情境
    expect(UTILITY_BILL_CODE_MESSAGES.STORE_INACTIVE).toBeTruthy();
  });
});

// ---------------------------------------------------------------- 用假 fetch 驗證查核與降級（不連政府網站）
type Reply = { status?: number; body?: unknown; throws?: boolean };
function fakeFetch(routes: Array<[RegExp, Reply]>, calls: string[] = []): FetchLike {
  return (url) => {
    calls.push(url);
    const hit = routes.find(([re]) => re.test(url));
    if (!hit) return Promise.reject(new Error('no route ' + url));
    if (hit[1].throws) return Promise.reject(new Error('network down'));
    const text = hit[1].body === undefined ? '' : JSON.stringify(hit[1].body);
    return Promise.resolve({ status: hit[1].status ?? 200, ok: (hit[1].status ?? 200) < 400, text: async () => text });
  };
}
const gcis = (desc: string) => [{ Business_Accounting_NO: '28453101', Company_Status_Desc: desc, Company_Name: '日興隆纖維有限公司', Company_Location: '臺北市大同區貴德街38之3號1樓' }];
const notFoundFia: Array<[RegExp, Reply]> = [[/eip\.fia\.gov\.tw/, { status: 404 }]];

describe('歇業判斷（假 fetch）', () => {
  beforeEach(() => resetTaxRegistryState());
  it('經濟部登記「解散」→ DISSOLVED → 需要評估', async () => {
    const l = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([...notFoundFia, [/gcis/, { body: gcis('解散') }]]) });
    expect(l.status).toBe('DISSOLVED');
    expect(checkStatusOf(l)).toBe('DISSOLVED');
  });
  it('「撤銷歇業」「核准復業」要排除，不當成歇業', async () => {
    for (const desc of ['撤銷歇業', '核准復業', '撤回解散']) {
      resetTaxRegistryState();
      const l = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([...notFoundFia, [/gcis/, { body: gcis(desc) }]]) });
      expect(checkStatusOf(l), desc).toBe('ACTIVE');
    }
  });
  it('政府站連不上：暫時無法查核（UNKNOWN），不丟錯、不擋', async () => {
    const l = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/./, { throws: true }]]) });
    expect(l.status).toBe('UNAVAILABLE');
    expect(decideClosedStoreBill({ ...base, check: checkStatusOf(l) })).toMatchObject({ kind: 'OK', warning: 'TAX_CHECK_UNAVAILABLE' });
  });
  it('查無資料：NOT_FOUND，只提醒不擋', async () => {
    const l = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/./, { status: 404 }]]) });
    expect(checkStatusOf(l)).toBe('NOT_FOUND');
    expect(decideClosedStoreBill({ ...base, check: 'NOT_FOUND' })).toMatchObject({ kind: 'OK', warning: 'TAX_CHECK_NOT_FOUND' });
  });
  it('24 小時快取：第二次不再連網；連不上的結果不快取', async () => {
    const calls: string[] = [];
    const f = fakeFetch([...notFoundFia, [/gcis/, { body: gcis('解散') }]], calls);
    await lookupTaxRegistry('28453101', { fetchImpl: f });
    const n = calls.length;
    await lookupTaxRegistry('28453101', { fetchImpl: f });
    expect(calls.length).toBe(n);
    resetTaxRegistryState();
    const down: string[] = [];
    await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/./, { throws: true }]], down) });
    const first = down.length;
    resetTaxRegistryState();
    await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/./, { throws: true }]], down) });
    expect(down.length).toBeGreaterThan(first);
  });
});

describe('歇業查核權限（水電管理者可用）', () => {
  const ctxOf = (codes: string[]) => ({ permissions: { has: (c: string) => codes.includes(c) }, has: (...c: string[]) => c.some((x) => codes.includes(x)) }) as any;
  it('水電話網費管理者可用；只有水電檢視者不行；廠商管理、請款管理照舊', () => {
    expect(canUseTaxRegistry(ctxOf(['general_affairs.utility_bill.manage']))).toBe(true);
    expect(canUseTaxRegistry(ctxOf(['general_affairs.utility_bill.view']))).toBe(false);
    expect(canUseTaxRegistry(ctxOf(['general_affairs.purchase_payment.manage']))).toBe(true);
    expect(canUseTaxRegistry(ctxOf([]))).toBe(false);
  });
});

describe('saveWithTaxCheck 兩段式儲存（注入假查詢與節流）', () => {
  const needed = (e: unknown) => (e instanceof Error && e.message === 'NEED' ? TAX : null);
  const mk = (over: Partial<Parameters<typeof saveWithTaxCheck>[1]> = {}) => {
    const calls: Record<string, unknown>[] = [];
    const call = async (extra: Record<string, unknown>) => {
      calls.push(extra);
      if (!('tax_check' in extra)) throw new Error('NEED');
      return { ok: true, check: extra.tax_check as any };
    };
    const tools = { needed, throttle: () => {}, lookup: async (b: string) => ({ ...emptyLookup(b, 'UNAVAILABLE'), status: 'DISSOLVED' as const }), unavailable: (b: string) => emptyLookup(b, 'UNAVAILABLE'), ...over };
    return { calls, run: () => saveWithTaxCheck(call as any, tools as any) as Promise<any> };
  };
  it('查到歇業：帶著查核結果送第二次', async () => {
    const t = mk();
    const r = await t.run();
    expect(t.calls).toHaveLength(2);
    expect(r.check.status).toBe('DISSOLVED');
  });
  it('查詢拋錯：當作暫時無法查核，仍送第二次、不擋', async () => {
    const t = mk({ lookup: async () => { throw new Error('boom'); } });
    const r = await t.run();
    expect(t.calls).toHaveLength(2);
    expect(r.check.status).toBe('UNKNOWN');
  });
  it('節流（429）：當作暫時無法查核，不呼叫查詢', async () => {
    let looked = false;
    const t = mk({ throttle: () => { throw new Error('429'); }, lookup: async (b: string) => { looked = true; return emptyLookup(b, 'UNAVAILABLE'); } });
    const r = await t.run();
    expect(looked).toBe(false);
    expect(r.check.status).toBe('UNKNOWN');
  });
  it('其他錯誤原樣丟出、不查統編', async () => {
    const calls: unknown[] = [];
    await expect(saveWithTaxCheck(async (x) => { calls.push(x); throw new Error('OTHER'); }, { needed, throttle: () => {}, lookup: async () => { throw new Error('no'); }, unavailable: (b) => emptyLookup(b, 'UNAVAILABLE') })).rejects.toThrow('OTHER');
    expect(calls).toHaveLength(1);
  });
});
