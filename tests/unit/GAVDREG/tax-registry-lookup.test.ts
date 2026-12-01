import { beforeEach, describe, expect, it } from 'vitest';
import { lookupTaxRegistry, resetTaxRegistryState, taxRegistryCacheSize, type FetchLike } from '@/lib/workspace/general-affairs/tax-registry-lookup';

// 廠商統編官方查核：伺服端查詢（mock fetch，不連真正的政府網站）。
// 涵蓋：財政部稅籍 200／404／400、非營利、學校、經濟部解散、總機構名稱、逾時與連線失敗優雅降級、部分來源失敗不當成查無、快取（成功、查無、UNAVAILABLE 不快取）、斷路器、檢查碼不連網。
const FIA_HQ = { ban: '03795904', businessAddress: '臺北市中正區羅斯福路３段２４２號', headquartersBan: '', businessNm: '台灣電力股份有限公司' };
const FIA_BRANCH = { ban: '04860092', businessAddress: '新北市板橋區新民里縣民大道二段１號', headquartersBan: '03795904', businessNm: '台灣電力股份有限公司台北南區營業處' };
const GCIS_DISSOLVED = [{ Business_Accounting_NO: '28453101', Company_Status_Desc: '解散', Company_Name: '日興隆纖維有限公司', Company_Location: '臺北市大同區貴德街38之3號1樓' }];

type Reply = { status?: number; body?: unknown; text?: string; throws?: boolean; hang?: boolean };
/** 依網址對應回應的假 fetch；記錄所有呼叫。hang＝永遠不回（測逾時，靠 AbortSignal 中止）。 */
function fakeFetch(routes: Array<[RegExp, Reply]>, calls: string[] = []): FetchLike {
  return (url, init) => {
    calls.push(url);
    const hit = routes.find(([re]) => re.test(url));
    if (!hit) return Promise.reject(new Error('no route ' + url));
    const r = hit[1];
    if (r.throws) return Promise.reject(new Error('network down'));
    if (r.hang) return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const text = r.text ?? (r.body === undefined ? '' : JSON.stringify(r.body));
    return Promise.resolve({ status: r.status ?? 200, ok: (r.status ?? 200) < 400, text: async () => text });
  };
}
const empty404: Reply = { status: 404 };

beforeEach(() => resetTaxRegistryState());

describe('檢查碼', () => {
  it('檢查碼錯誤或不足 8 碼：直接 CHECKSUM_INVALID，完全不連網', async () => {
    const calls: string[] = [];
    const f = fakeFetch([[/./, { status: 200, body: {} }]], calls);
    expect((await lookupTaxRegistry('12345678', { fetchImpl: f })).status).toBe('CHECKSUM_INVALID');
    expect((await lookupTaxRegistry('1234', { fetchImpl: f })).status).toBe('CHECKSUM_INVALID');
    expect((await lookupTaxRegistry('', { fetchImpl: f })).status).toBe('CHECKSUM_INVALID');
    expect(calls).toEqual([]);
  });
});

describe('財政部稅籍', () => {
  it('200：回官方名稱與地址；本身是總機構就沒有總機構欄位；只打一次', async () => {
    const calls: string[] = [];
    const r = await lookupTaxRegistry('03795904', { fetchImpl: fakeFetch([[/businessRegistration\/03795904/, { body: FIA_HQ }]], calls) });
    expect(r).toMatchObject({ status: 'FOUND', source: 'FIA_BIZ', name: '台灣電力股份有限公司', address: '臺北市中正區羅斯福路3段242號', hq_tax_id: null, hq_name: null });
    expect(calls).toHaveLength(1);
  });
  it('分支機構：再查一次總機構名稱', async () => {
    const calls: string[] = [];
    const r = await lookupTaxRegistry(' ０４８６００９２ ', { fetchImpl: fakeFetch([[/businessRegistration\/04860092/, { body: FIA_BRANCH }], [/businessRegistration\/03795904/, { body: FIA_HQ }]], calls) });
    expect(r).toMatchObject({ status: 'FOUND', name: '台灣電力股份有限公司台北南區營業處', hq_tax_id: '03795904', hq_name: '台灣電力股份有限公司' });
    expect(calls.map((c) => c.split('/').pop())).toEqual(['04860092', '03795904']);
  });
  it('總機構查不到時，總機構統編仍保留、名稱空白，主結果不受影響', async () => {
    const r = await lookupTaxRegistry('04860092', { fetchImpl: fakeFetch([[/businessRegistration\/04860092/, { body: FIA_BRANCH }], [/businessRegistration\/03795904/, { throws: true }]]) });
    expect(r).toMatchObject({ status: 'FOUND', hq_tax_id: '03795904', hq_name: null });
  });
  it('400（財政部說檢核碼錯誤）：CHECKSUM_INVALID', async () => {
    const r = await lookupTaxRegistry('04595257', { fetchImpl: fakeFetch([[/businessRegistration/, { status: 400, body: { message: '統一編號格式不正確或檢核碼錯誤' } }]]) });
    expect(r.status).toBe('CHECKSUM_INVALID');
  });
});

describe('依序往下查：非營利、學校、經濟部', () => {
  const NB = '00003745';
  it('稅籍 404 → 非營利事業有資料', async () => {
    const calls: string[] = [];
    const r = await lookupTaxRegistry(NB, { fetchImpl: fakeFetch([[/businessRegistration/, empty404], [/nonBusinessUnit/, { body: { ban: NB, unitNm: '某公會', hsnNm: '高雄市', modifyReason: '變更單位名稱' } }]], calls) });
    expect(r).toMatchObject({ status: 'FOUND', source: 'FIA_NONBIZ', name: '某公會' });
    expect(calls).toHaveLength(2);
  });
  it('非營利也 404 → 學校', async () => {
    const r = await lookupTaxRegistry('00318679', { fetchImpl: fakeFetch([[/businessRegistration/, empty404], [/nonBusinessUnit/, empty404], [/schoolBanData/, { body: { ban: '00318679', unitNm: '國立某高級中等學校', modifyReasonNm: '變更負責人(含IDN)' } }]]) });
    expect(r).toMatchObject({ status: 'FOUND', source: 'FIA_SCHOOL', name: '國立某高級中等學校' });
  });
  it('財政部都 404 → 經濟部解散：DISSOLVED，附官方狀態文字與名稱', async () => {
    const r = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/eip\.fia/, empty404], [/data\.gcis/, { body: GCIS_DISSOLVED }]]) });
    expect(r).toMatchObject({ status: 'DISSOLVED', source: 'GCIS', name: '日興隆纖維有限公司', status_desc: '解散' });
  });
  it('經濟部查詢網址帶統編過濾條件', async () => {
    const calls: string[] = [];
    await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/eip\.fia/, empty404], [/data\.gcis/, { text: '' }]], calls) });
    const g = calls.find((c) => c.includes('gcis'))!;
    expect(decodeURIComponent(g)).toContain('$filter=Business_Accounting_NO eq 28453101');
    expect(g).toContain('$format=json');
  });
  it('四個來源都正常回「沒有」（含經濟部空字串、空陣列）：NOT_FOUND', async () => {
    for (const gcis of [{ text: '' }, { body: [] }] as Reply[]) {
      resetTaxRegistryState();
      const r = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/eip\.fia/, empty404], [/data\.gcis/, gcis]]) });
      expect(r.status).toBe('NOT_FOUND');
    }
  });
});

describe('政府網站連不上：優雅降級', () => {
  it('全部連線失敗：UNAVAILABLE，不丟錯', async () => {
    const r = await lookupTaxRegistry('03795904', { fetchImpl: fakeFetch([[/./, { throws: true }]]) });
    expect(r).toMatchObject({ status: 'UNAVAILABLE', name: null });
  });
  it('部分來源失敗又沒查到：不能當成「查無」，是 UNAVAILABLE', async () => {
    const r = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/businessRegistration/, empty404], [/nonBusinessUnit/, { throws: true }], [/schoolBanData/, empty404], [/data\.gcis/, { text: '' }]]) });
    expect(r.status).toBe('UNAVAILABLE');
  });
  it('財政部連不上但經濟部查到：仍回經濟部結果', async () => {
    const r = await lookupTaxRegistry('28453101', { fetchImpl: fakeFetch([[/eip\.fia/, { throws: true }], [/data\.gcis/, { body: GCIS_DISSOLVED }]]) });
    expect(r).toMatchObject({ status: 'DISSOLVED', source: 'GCIS' });
  });
  it('HTTP 500、回應不是 JSON：都是 UNAVAILABLE', async () => {
    expect((await lookupTaxRegistry('03795904', { fetchImpl: fakeFetch([[/./, { status: 500, text: 'oops' }]]) })).status).toBe('UNAVAILABLE');
    resetTaxRegistryState();
    expect((await lookupTaxRegistry('03795904', { fetchImpl: fakeFetch([[/./, { status: 200, text: '<html>blocked</html>' }]]) })).status).toBe('UNAVAILABLE');
  });
  it('逾時：每次外部呼叫到時間就中止，整體不會卡住', async () => {
    const t0 = Date.now();
    const r = await lookupTaxRegistry('03795904', { fetchImpl: fakeFetch([[/./, { hang: true }]]), perCallTimeoutMs: 40, totalTimeoutMs: 200 });
    expect(r.status).toBe('UNAVAILABLE');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('斷路器：政府站剛連不上，短時間內不再每次等逾時（直接 UNAVAILABLE、不再連網）', async () => {
    const calls: string[] = [];
    const f = fakeFetch([[/./, { throws: true }]], calls);
    await lookupTaxRegistry('03795904', { fetchImpl: f });
    const n = calls.length;
    expect(n).toBeGreaterThan(0);
    const again = await lookupTaxRegistry('04595257', { fetchImpl: f });
    expect(again.status).toBe('UNAVAILABLE');
    expect(calls.length).toBe(n);
  });
  it('斷路器分端點：非營利端點回 5xx 只停該端點，稅籍端點與經濟部不受影響', async () => {
    const calls: string[] = [];
    const f = fakeFetch([[/businessRegistration/, empty404], [/nonBusinessUnit/, { status: 503 }], [/schoolBanData/, empty404], [/data.gcis/, { body: GCIS_DISSOLVED }]], calls);
    expect(await lookupTaxRegistry('28453101', { fetchImpl: f })).toMatchObject({ status: 'DISSOLVED' });
    calls.length = 0;
    // 非營利端點被斷路：第二個統編不會再打它，但稅籍端點仍照常查詢
    const r = await lookupTaxRegistry('03795904', { fetchImpl: fakeFetch([[/businessRegistration[/]03795904/, { body: FIA_HQ }]], calls), noCache: true });
    expect(r.status).toBe('FOUND');
    expect(calls.some((c) => /businessRegistration/.test(c))).toBe(true);
    calls.length = 0;
    await lookupTaxRegistry('04595257', { fetchImpl: fakeFetch([[/businessRegistration/, empty404], [/nonBusinessUnit/, empty404], [/schoolBanData/, empty404], [/data.gcis/, { text: '' }]], calls) });
    expect(calls.some((c) => /nonBusinessUnit/.test(c))).toBe(false);
    expect(calls.some((c) => /schoolBanData/.test(c))).toBe(true);
  });
  it('Vercel 環境（VERCEL=1）即使誤設 GA_TAX_REGISTRY_MODE=mock 也不生效，不會把假資料當官方結果', async () => {
    process.env.GA_TAX_REGISTRY_MODE = 'mock';
    process.env.VERCEL = '1';
    // 換掉全域 fetch：不連真正的政府網站，並確認在 Vercel 旗標下走的是真實查詢路徑（有發出請求），而不是 mock 假資料
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => { seen.push(String(url)); return { status: 404, ok: false, text: async () => '' }; }) as any;
    try {
      const r = await lookupTaxRegistry('04595257', { noCache: true });
      expect(seen.length).toBeGreaterThan(0);
      expect(r.name).not.toBe('測試官方名稱有限公司');
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.GA_TAX_REGISTRY_MODE;
      delete process.env.VERCEL;
    }
  });
  it('GA_TAX_REGISTRY_MODE=mock（測試站）：用固定假資料、不連外網；檢查碼錯誤照樣擋', async () => {
    process.env.GA_TAX_REGISTRY_MODE = 'mock';
    try {
      expect(await lookupTaxRegistry('03795904')).toMatchObject({ status: 'FOUND', name: '台灣電力股份有限公司' });
      expect(await lookupTaxRegistry('04860092')).toMatchObject({ status: 'FOUND', hq_tax_id: '03795904', hq_name: '台灣電力股份有限公司' });
      expect(await lookupTaxRegistry('28453101')).toMatchObject({ status: 'DISSOLVED', status_desc: '解散' });
      expect((await lookupTaxRegistry('10458574')).status).toBe('NOT_FOUND');
      expect((await lookupTaxRegistry('12345678')).status).toBe('CHECKSUM_INVALID');
    } finally {
      delete process.env.GA_TAX_REGISTRY_MODE;
    }
  });
  it('GA_TAX_REGISTRY_MODE=off（測試環境開關）：不連網直接 UNAVAILABLE', async () => {
    process.env.GA_TAX_REGISTRY_MODE = 'off';
    try {
      expect((await lookupTaxRegistry('03795904')).status).toBe('UNAVAILABLE');
    } finally {
      delete process.env.GA_TAX_REGISTRY_MODE;
    }
  });
});

describe('快取', () => {
  it('成功結果快取：第二次不再連網；noCache 強制重查', async () => {
    const calls: string[] = [];
    const f = fakeFetch([[/businessRegistration\/03795904/, { body: FIA_HQ }]], calls);
    await lookupTaxRegistry('03795904', { fetchImpl: f });
    await lookupTaxRegistry('03795904', { fetchImpl: f });
    expect(calls).toHaveLength(1);
    await lookupTaxRegistry('03795904', { fetchImpl: f, noCache: true });
    expect(calls.length).toBeGreaterThan(1);
  });
  it('查無只快取 1 小時，成功快取 24 小時（用注入的時鐘驗證）', async () => {
    let now = 1_000_000;
    const calls: string[] = [];
    const nf = fakeFetch([[/eip\.fia/, empty404], [/data\.gcis/, { text: '' }]], calls);
    await lookupTaxRegistry('28453101', { fetchImpl: nf, now: () => now });
    const n1 = calls.length;
    now += 30 * 60_000;
    await lookupTaxRegistry('28453101', { fetchImpl: nf, now: () => now });
    expect(calls.length).toBe(n1); // 半小時內還是用快取
    now += 40 * 60_000;
    await lookupTaxRegistry('28453101', { fetchImpl: nf, now: () => now });
    expect(calls.length).toBeGreaterThan(n1); // 超過 1 小時重查
    resetTaxRegistryState();
    calls.length = 0;
    const ff = fakeFetch([[/businessRegistration\/03795904/, { body: FIA_HQ }]], calls);
    await lookupTaxRegistry('03795904', { fetchImpl: ff, now: () => now });
    now += 23 * 3600_000;
    await lookupTaxRegistry('03795904', { fetchImpl: ff, now: () => now });
    expect(calls).toHaveLength(1);
    now += 2 * 3600_000;
    await lookupTaxRegistry('03795904', { fetchImpl: ff, now: () => now });
    expect(calls).toHaveLength(2);
  });
  it('UNAVAILABLE 不快取：恢復連線後下一次就查得到', async () => {
    let up = false;
    const f: FetchLike = (url, init) => (up ? fakeFetch([[/businessRegistration\/03795904/, { body: FIA_HQ }]])(url, init) : Promise.reject(new Error('down')));
    expect((await lookupTaxRegistry('03795904', { fetchImpl: f })).status).toBe('UNAVAILABLE');
    expect(taxRegistryCacheSize()).toBe(0);
    resetTaxRegistryState(); // 清掉斷路器（真實環境 60 秒後自動解除）
    up = true;
    expect((await lookupTaxRegistry('03795904', { fetchImpl: f })).status).toBe('FOUND');
  });
  it('快取有筆數上限，不會無限成長', async () => {
    const f: FetchLike = (url) => {
      const ban = url.split('/').pop()!;
      return Promise.resolve({ status: 200, ok: true, text: async () => JSON.stringify({ ban, businessNm: '甲' + ban, businessAddress: '', headquartersBan: '' }) });
    };
    let made = 0;
    for (let i = 0; made < 560 && i < 100000; i += 1) {
      const t = String(10000000 + i);
      if (!/^[0-9]{8}$/.test(t)) continue;
      // 只挑通過檢查碼的
      const w = [1, 2, 1, 2, 1, 2, 4, 1];
      let s = 0;
      for (let k = 0; k < 8; k += 1) { const p = Number(t[k]) * w[k]; s += Math.floor(p / 10) + (p % 10); }
      if (!(s % 5 === 0 || (t[6] === '7' && (s + 1) % 5 === 0))) continue;
      await lookupTaxRegistry(t, { fetchImpl: f });
      made += 1;
    }
    expect(taxRegistryCacheSize()).toBeLessThanOrEqual(500);
  });
});
