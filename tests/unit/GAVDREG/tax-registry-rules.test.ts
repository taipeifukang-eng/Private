import { describe, expect, it } from 'vitest';
import {
  REGISTRY_LABELS, REGISTRY_STATUSES, banChecksumOk, cleanBan, diffKindOf, emptyLookup, isCompleteBan, isDissolvedDesc, keptStatusFor, lookupSummary, namesMatchOfficial, normalizeOfficialName,
  parseTwAddress, parseFiaBusiness, parseFiaNonBusiness, parseFiaSchool, parseGcis, registryBadge, registryPayload, registryStatusFor, type RegistryLookup,
} from '@/lib/workspace/general-affairs/tax-registry-rules';
import { maskVendor, VENDOR_PUBLIC_FIELDS, VENDOR_SECRET_FIELDS } from '@/lib/workspace/general-affairs/vendor-rules';
import { buyerTaxBlocked, buyerTaxChecksumMessage, validateBuyerCompanyPayload } from '@/lib/workspace/general-affairs/buyer-company-rules';
import { fillBlanks, nameMismatch } from '../../../vue-workspace/src/lib/ga-tax-registry';
import { taxChecksumBlocked } from '../../../vue-workspace/src/lib/ga-vendors';

// 廠商統編官方查核：純函式（解析回應、狀態判斷、名稱比對、畫面標示、帶入規則、檢查碼擋下規則、機密欄位遮蔽）。
const FIA_HQ = { ban: '03795904', businessAddress: '臺北市中正區羅斯福路３段２４２號', headquartersBan: '', businessNm: '台灣電力股份有限公司', capitalAmount: 1, businessType: '股份有限公司' };
const FIA_BRANCH = { ban: '04860092', businessAddress: '新北市板橋區新民里縣民大道二段１號', headquartersBan: '03795904', businessNm: '台灣電力股份有限公司台北南區營業處' };

describe('統編整理與檢查碼', () => {
  it('全形、空白整理；連字號不去掉（與表單、資料庫同一套，帶連字號當格式錯誤，畫面提示與儲存檢查才一致）；8 碼才算完整；檢查碼用財政部規則', () => {
    expect(cleanBan(' ０３７９５９０４ ')).toBe('03795904');
    expect(cleanBan('0379-5904')).toBe('0379-5904');
    expect(isCompleteBan('0379-5904')).toBe(false);
    expect(banChecksumOk('03795904')).toBe(true);
    expect(banChecksumOk('04860092')).toBe(true);
    expect(banChecksumOk('12345678')).toBe(false);
    expect(banChecksumOk('1234')).toBe(false);
  });
});

describe('解析財政部與經濟部回應', () => {
  it('稅籍：總機構統編為空代表自己就是總機構；分支機構帶總機構統編；全形數字轉半角', () => {
    const hq = parseFiaBusiness('03795904', FIA_HQ)!;
    expect(hq).toMatchObject({ status: 'FOUND', source: 'FIA_BIZ', name: '台灣電力股份有限公司', hq_tax_id: null });
    expect(hq.address).toBe('臺北市中正區羅斯福路3段242號');
    const br = parseFiaBusiness('04860092', FIA_BRANCH)!;
    expect(br).toMatchObject({ name: '台灣電力股份有限公司台北南區營業處', hq_tax_id: '03795904', address: '新北市板橋區新民里縣民大道二段1號' });
    expect(parseFiaBusiness('04860092', { ...FIA_BRANCH, headquartersBan: '04860092' })!.hq_tax_id).toBeNull();
  });
  it('稅籍：統編對不上、沒有名稱、不是物件都視為沒資料', () => {
    expect(parseFiaBusiness('99999999', FIA_HQ)).toBeNull();
    expect(parseFiaBusiness('03795904', { ...FIA_HQ, businessNm: '' })).toBeNull();
    expect(parseFiaBusiness('03795904', null)).toBeNull();
    expect(parseFiaBusiness('03795904', [FIA_HQ])).toBeNull();
  });
  it('非營利事業與學校：註銷、撤銷、歇業視為已解散；一般異動仍是有效', () => {
    expect(parseFiaNonBusiness('00003745', { ban: '00003745', unitNm: '某公會', hsnNm: '高雄市', modifyReason: '變更負責人及IDN/(變更扣繳義務人/受託人主體)' })).toMatchObject({ status: 'FOUND', source: 'FIA_NONBIZ', name: '某公會', address: null });
    expect(parseFiaNonBusiness('00003745', { ban: '00003745', unitNm: '某公會', modifyReason: '註銷稅籍/(註銷登記)' })!.status).toBe('DISSOLVED');
    expect(parseFiaNonBusiness('00003745', { ban: '00003745', unitNm: '某公會', modifyReason: '擅自歇業(他遷不明)' })!.status).toBe('DISSOLVED');
    expect(parseFiaNonBusiness('00003745', { ban: '00003745', unitNm: '某公會', modifyReason: '申請復業' })!.status).toBe('FOUND');
    expect(parseFiaSchool('00132017', { ban: '00132017', unitNm: '某幼兒園', hsnNm: '高雄市', modifyReasonNm: '一般註銷' })).toMatchObject({ status: 'DISSOLVED', source: 'FIA_SCHOOL' });
    expect(parseFiaSchool('00318679', { ban: '00318679', unitNm: '某高中', modifyReasonNm: '變更負責人(含IDN)' })!.status).toBe('FOUND');
  });
  it('經濟部商工：核准設立有效；解散、撤銷、廢止視為已解散；空陣列、對不上統編沒資料', () => {
    const base = { Business_Accounting_NO: '28453101', Company_Name: '日興隆纖維有限公司', Company_Location: '臺北市大同區貴德街38之3號1樓' };
    expect(parseGcis('28453101', [{ ...base, Company_Status_Desc: '解散' }])).toMatchObject({ status: 'DISSOLVED', source: 'GCIS', name: '日興隆纖維有限公司', status_desc: '解散' });
    expect(parseGcis('28453101', [{ ...base, Company_Status_Desc: '核准設立' }])!.status).toBe('FOUND');
    expect(parseGcis('28453101', [{ ...base, Company_Status_Desc: '撤銷' }])!.status).toBe('DISSOLVED');
    expect(parseGcis('28453101', [{ ...base, Company_Status_Desc: '解散已清算完結' }])!.status).toBe('DISSOLVED');
    expect(parseGcis('28453101', [])).toBeNull();
    expect(parseGcis('28453101', [{ ...base, Business_Accounting_NO: '11111111', Company_Status_Desc: '核准設立' }])).toBeNull();
    expect(isDissolvedDesc('核准設立')).toBe(false);
    expect(isDissolvedDesc(null)).toBe(false);
  });
  it('停業算已不營業；撤銷歇業、取消停業、撤回解散、申請復業這類「恢復」字樣不算', () => {
    expect(isDissolvedDesc('停業')).toBe(true);
    expect(isDissolvedDesc('歇業')).toBe(true);
    expect(isDissolvedDesc('撤銷')).toBe(true);
    expect(isDissolvedDesc('廢止')).toBe(true);
    expect(isDissolvedDesc('撤銷歇業')).toBe(false);
    expect(isDissolvedDesc('取消停業')).toBe(false);
    expect(isDissolvedDesc('撤回解散')).toBe(false);
    expect(isDissolvedDesc('申請復業')).toBe(false);
    expect(isDissolvedDesc('核准復業')).toBe(false);
    expect(parseGcis('28453101', [{ Business_Accounting_NO: '28453101', Company_Name: '甲公司', Company_Status_Desc: '停業' }])!.status).toBe('DISSOLVED');
  });
});

describe('保留上一次結果時重算核對狀態（keptStatusFor）', () => {
  const stored = { registry_status: 'MATCH', registry_name: '台灣電力股份有限公司台北南區營業處', registry_hq_name: '台灣電力股份有限公司' };
  it('名稱改了 → NAME_MISMATCH；改回來 → MATCH；用總機構名稱也算相符', () => {
    expect(keptStatusFor(stored, { name: '別家公司' })).toBe('NAME_MISMATCH');
    expect(keptStatusFor({ ...stored, registry_status: 'NAME_MISMATCH' }, { name: '台灣電力股份有限公司' })).toBe('MATCH');
    expect(keptStatusFor(stored, { name: '甲', billing_title: '臺灣電力股份有限公司' })).toBe('MATCH');
  });
  it('上一次不是 MATCH／NAME_MISMATCH，或沒存官方名稱：不重算', () => {
    expect(keptStatusFor({ ...stored, registry_status: 'DISSOLVED' }, { name: '別家' })).toBeUndefined();
    expect(keptStatusFor({ registry_status: 'MATCH', registry_name: null }, { name: '別家' })).toBeUndefined();
    expect(keptStatusFor({}, { name: '別家' })).toBeUndefined();
  });
});

describe('名稱比對（沿用 normalizeVendorName，再把臺統一成台）', () => {
  const off = { name: '台灣電力股份有限公司台北南區營業處', hq_name: '台灣電力股份有限公司' };
  it('廠商名稱、發票抬頭、別名任一個正規化後相同就算相符', () => {
    expect(namesMatchOfficial({ name: '日興隆纖維有限公司' }, { name: '日興隆纖維有限公司' })).toBe(true);
    expect(namesMatchOfficial({ name: '日興隆纖維有限公司' }, { name: '日興隆纖維（股）', billing_title: '日興隆纖維 有限公司' })).toBe(true);
    expect(namesMatchOfficial({ name: '日興隆纖維有限公司' }, { name: '別的名字', alias: '日興隆纖維' })).toBe(true);
    expect(namesMatchOfficial({ name: '日興隆纖維有限公司' }, { name: '別的名字', alias: '日興隆' })).toBe(false); // 要正規化後完全相同，不是包含
    expect(namesMatchOfficial({ name: '日興隆纖維有限公司' }, { name: '別的名字', alias: '甲、乙、日興隆纖維有限公司' })).toBe(true);
    expect(namesMatchOfficial({ name: '日興隆纖維有限公司' }, { name: '別的名字', billing_title: '另一個' })).toBe(false);
    expect(namesMatchOfficial({ name: null }, { name: '甲' })).toBe(false);
  });
  it('臺與台視為相同；全形半角、空白、標點、公司型態字尾不影響', () => {
    expect(normalizeOfficialName('臺灣電力　股份有限公司')).toBe(normalizeOfficialName('台灣電力股份有限公司'));
    expect(namesMatchOfficial({ name: '台灣電力股份有限公司' }, { name: '臺灣電力股份有限公司' })).toBe(true);
  });
  it('官方是分支機構時，廠商寫總機構名稱也算相符', () => {
    expect(namesMatchOfficial(off, { name: '台灣電力股份有限公司' })).toBe(true);
    expect(namesMatchOfficial({ name: off.name }, { name: '台灣電力股份有限公司' })).toBe(false);
  });
  it('查核狀態：FOUND 依名稱 MATCH／NAME_MISMATCH，其餘一一對應；UNAVAILABLE 與未知狀態都是 UNAVAILABLE', () => {
    const found = { status: 'FOUND' as const, name: '甲有限公司', hq_name: null };
    expect(registryStatusFor(found, { name: '甲' })).toBe('MATCH');
    expect(registryStatusFor(found, { name: '乙' })).toBe('NAME_MISMATCH');
    expect(registryStatusFor({ ...found, status: 'DISSOLVED' }, { name: '甲' })).toBe('DISSOLVED');
    expect(registryStatusFor({ ...found, status: 'NOT_FOUND' }, { name: '甲' })).toBe('NOT_FOUND');
    expect(registryStatusFor({ ...found, status: 'CHECKSUM_INVALID' }, { name: '甲' })).toBe('CHECKSUM_INVALID');
    expect(registryStatusFor({ ...found, status: 'UNAVAILABLE' }, { name: '甲' })).toBe('UNAVAILABLE');
    for (const s of REGISTRY_STATUSES) expect(REGISTRY_LABELS[s]).toBeTruthy();
  });
  it('存進資料庫的內容：只有伺服器組出來；檢查碼錯誤附白話狀態文字', () => {
    const l: RegistryLookup = { status: 'FOUND', ban: '03795904', source: 'FIA_BIZ', name: '台灣電力股份有限公司', address: '地址', hq_tax_id: null, hq_name: null, status_desc: '營業中（稅籍有效）' };
    expect(registryPayload(l, { name: '台灣電力' })).toEqual({ status: 'MATCH', source: 'FIA_BIZ', name: '台灣電力股份有限公司', address: '地址', hq_tax_id: null, hq_name: null, status_desc: '營業中（稅籍有效）' });
    expect(registryPayload(emptyLookup('12345678', 'CHECKSUM_INVALID'), { name: 'x' })).toMatchObject({ status: 'CHECKSUM_INVALID', status_desc: '統一編號檢查碼錯誤', source: null });
    expect(diffKindOf(l, { name: '台灣電力' })).toBeNull();
    expect(diffKindOf(l, { name: '別家' })).toBe('NAME_MISMATCH');
  });
});

describe('畫面標示', () => {
  it('沒查過是「未查核」；已核對附台北日期；不符、查無、已解散、無法查核各有白話與色調', () => {
    expect(registryBadge(null, null)).toMatchObject({ label: '未查核', status: 'NONE', tone: 'muted' });
    expect(registryBadge('ABC', null).label).toBe('未查核');
    expect(registryBadge('MATCH', '2026-11-30T07:00:00Z')).toMatchObject({ label: '已核對官方登記 2026-11-30', tone: 'ok' });
    expect(registryBadge('MATCH', '2026-11-30T17:00:00Z').label).toBe('已核對官方登記 2026-12-01'); // 台北已過午夜
    expect(registryBadge('NAME_MISMATCH', null)).toMatchObject({ label: '名稱與官方不符', tone: 'warn' });
    expect(registryBadge('NOT_FOUND', null)).toMatchObject({ label: '官方查無', tone: 'bad' });
    expect(registryBadge('DISSOLVED', null)).toMatchObject({ label: '已解散', tone: 'bad' });
    expect(registryBadge('UNAVAILABLE', null)).toMatchObject({ label: '暫時無法查核', tone: 'muted' });
  });
  it('表單下方一行：✓ 官方名稱（總機構）、紅字查無與已解散、檢查碼錯誤、暫時無法查核仍可儲存', () => {
    const base: RegistryLookup = { status: 'FOUND', ban: '04860092', source: 'FIA_BIZ', name: '台灣電力股份有限公司台北南區營業處', address: null, hq_tax_id: '03795904', hq_name: '台灣電力股份有限公司', status_desc: null };
    expect(lookupSummary(base)).toEqual({ tone: 'ok', text: '✓ 台灣電力股份有限公司台北南區營業處（總機構 03795904 台灣電力股份有限公司）' });
    expect(lookupSummary({ ...base, hq_tax_id: null, hq_name: null }).text).toBe('✓ 台灣電力股份有限公司台北南區營業處');
    expect(lookupSummary({ ...base, status: 'DISSOLVED', status_desc: '解散', hq_tax_id: null })).toMatchObject({ tone: 'bad' });
    expect(lookupSummary(emptyLookup('1', 'NOT_FOUND'))).toMatchObject({ tone: 'bad' });
    expect(lookupSummary(emptyLookup('1', 'CHECKSUM_INVALID')).text).toContain('檢查碼');
    expect(lookupSummary(emptyLookup('1', 'UNAVAILABLE'))).toMatchObject({ tone: 'muted' });
    expect(lookupSummary(emptyLookup('1', 'UNAVAILABLE')).text).toContain('仍可儲存');
  });
});

describe('帶入規則：只填空白欄位，不覆蓋', () => {
  const found: RegistryLookup = { status: 'FOUND', ban: '03795904', source: 'FIA_BIZ', name: '台灣電力股份有限公司', address: '臺北市中正區羅斯福路3段242號', hq_tax_id: null, hq_name: null, status_desc: null };
  const map = { name: 'name', billing_title: 'billing_title', address: 'address', billing_address: 'billing_address' } as const;
  it('空白的名稱、發票抬頭、地址、發票地址被填；已填的原樣保留', () => {
    const f = { name: '', billing_title: '我自己填的抬頭', address: '  ', billing_address: '' };
    expect(fillBlanks(f, found, map)).toEqual(['名稱', '地址', '發票地址']);
    expect(f).toEqual({ name: '台灣電力股份有限公司', billing_title: '我自己填的抬頭', address: found.address, billing_address: found.address });
  });
  it('已解散也帶入；查無、連不上、檢查碼錯誤、沒有結果都不動欄位', () => {
    const f = { name: '', billing_title: '', address: '', billing_address: '' };
    expect(fillBlanks({ ...f }, { ...found, status: 'DISSOLVED' }, map)).toContain('名稱');
    for (const s of ['NOT_FOUND', 'UNAVAILABLE', 'CHECKSUM_INVALID'] as const) expect(fillBlanks({ ...f }, emptyLookup('03795904', s), map)).toEqual([]);
    expect(fillBlanks({ ...f }, null, map)).toEqual([]);
  });
  it('名稱和官方不同才提示（欄位全空不算不符；別名相同也算相符）', () => {
    expect(nameMismatch(found, { name: '別家公司' })).toBe(true);
    expect(nameMismatch(found, { name: '臺灣電力股份有限公司' })).toBe(false);
    expect(nameMismatch(found, { name: '別家', alias: '台灣電力' })).toBe(false);
    expect(nameMismatch(found, { name: '', billing_title: '', alias: '' })).toBe(false);
    expect(nameMismatch(emptyLookup('1', 'NOT_FOUND'), { name: '別家' })).toBe(false);
    expect(nameMismatch(null, { name: '別家' })).toBe(false);
  });
});

describe('檢查碼擋下規則（只在新增或統編變動時）', () => {
  it('廠商表單：新增與改統編擋；統編沒改不擋；格式錯誤另有訊息', () => {
    expect(taxChecksumBlocked('12345678')).toBe(true);
    expect(taxChecksumBlocked('12345675')).toBe(false);
    expect(taxChecksumBlocked('12345678', '12345675')).toBe(true);
    expect(taxChecksumBlocked('12345678', '12345678')).toBe(false);
    expect(taxChecksumBlocked('12345678', ' １２３４５６７８ ')).toBe(false);
    expect(taxChecksumBlocked('1234')).toBe(false);
  });
  it('買受人公司：同樣規則，另附白話訊息；格式驗證原樣', () => {
    expect(buyerTaxBlocked('12345678')).toBe(true);
    expect(buyerTaxBlocked('12-345-675')).toBe(false);
    expect(buyerTaxBlocked('12345678', '12345678')).toBe(false);
    expect(buyerTaxBlocked('12345678', '04595257')).toBe(true);
    expect(buyerTaxChecksumMessage(' 12345678 ')).toContain('12345678');
    expect(() => validateBuyerCompanyPayload({ name: 'x', tax_id: '12345678' })).not.toThrow(); // 檢查碼由資料庫與表單擋，驗證函式只管格式
    expect(() => validateBuyerCompanyPayload({ name: 'x', tax_id: '1234' })).toThrow();
  });
});

describe('可見性：registry_status 與 registry_checked_at 公開，其餘與統編同等級', () => {
  const row = {
    id: 'u', name: '甲', registry_status: 'MATCH', registry_checked_at: '2026-11-30T00:00:00Z', registry_source: 'FIA_BIZ', registry_name: '甲', registry_address: '址',
    registry_hq_tax_id: '03795904', registry_hq_name: '總', registry_status_desc: '營業中', tax_id: '04595257',
  };
  it('沒有帳務權限的人拿不到 registry_source／name／address／hq／status_desc，拿得到狀態與時間', () => {
    const m = maskVendor(row, false) as Record<string, unknown>;
    expect(m.registry_status).toBe('MATCH');
    expect(m.registry_checked_at).toBe('2026-11-30T00:00:00Z');
    for (const k of ['registry_source', 'registry_name', 'registry_address', 'registry_hq_tax_id', 'registry_hq_name', 'registry_status_desc', 'tax_id']) expect(Object.prototype.hasOwnProperty.call(m, k), k).toBe(false);
    expect(maskVendor(row, true)).toEqual(row);
    expect([...VENDOR_PUBLIC_FIELDS]).toEqual(expect.arrayContaining(['registry_status', 'registry_checked_at']));
    expect(VENDOR_SECRET_FIELDS).toHaveLength(18);
  });
});

describe('存檔後的提醒文字（政府網站連不上而保留上一次結果時，讀已存的官方名稱，不會變成空括號）', () => {
  it('保留舊的已解散／名稱不符結果：lookup 是 UNAVAILABLE，文字仍帶官方名稱與狀態', async () => {
    const { registryWarnings } = await import('@/lib/workspace/general-affairs/vendors');
    const unavailable = emptyLookup('03795904', 'UNAVAILABLE');
    const dis = registryWarnings(unavailable, { registry_status: 'DISSOLVED', registry_name: '日興隆纖維有限公司', registry_status_desc: '解散' });
    expect(dis[0].message).toContain('「解散」');
    expect(dis[0].message).toContain('（日興隆纖維有限公司）');
    expect(dis[0].message).not.toContain('（）');
    const mis = registryWarnings(unavailable, { registry_status: 'NAME_MISMATCH', registry_name: '官方公司' });
    expect(mis[0].message).toContain('官方名稱是「官方公司」');
    expect(registryWarnings(unavailable, { registry_status: 'NAME_MISMATCH' })[0].message).not.toContain('「」');
    expect(registryWarnings(null, { registry_status: 'DISSOLVED' })).toEqual([]);
    expect(registryWarnings(unavailable, { registry_status: 'MATCH' })).toEqual([]);
  });
});

describe('官方地址拆縣市與行政區', () => {
  it.each([
    ['新北市板橋區新民里縣民大道二段1號', '新北市', '板橋區'],
    ['彰化縣彰化市中山路一段1號', '彰化縣', '彰化市'],
    ['屏東縣琉球鄉中山路1號', '屏東縣', '琉球鄉'],
    ['南投縣草屯鎮中正路1號', '南投縣', '草屯鎮'],
    ['新竹市東　區光復路一段1號', '新竹市', '東區'],
    ['嘉義市東區中山路1號', '嘉義市', '東區'],
    ['臺北市中正區羅斯福路3段242號', '臺北市', '中正區'],
    ['台南市新市區中山路1號', '台南市', '新市區'],
    ['  新北市 板橋區  縣民大道 ', '新北市', '板橋區'],
  ])('%s', (addr, city, district) => {
    expect(parseTwAddress(addr)).toEqual({ city, district });
  });
  it('認不出縣市回 null；行政區認不出只回縣市；不把里或路名當行政區', () => {
    expect(parseTwAddress('')).toBeNull();
    expect(parseTwAddress('   ')).toBeNull();
    expect(parseTwAddress(null)).toBeNull();
    expect(parseTwAddress('某某路1號')).toBeNull();
    expect(parseTwAddress('新北市新民里縣民大道1號')).toEqual({ city: '新北市', district: '' });
  });
  it('fillBlanks 帶入縣市與行政區：只填空白、不覆蓋；說明列出縣市、行政區', () => {
    const lk: RegistryLookup = { status: 'FOUND', ban: '04860092', source: 'FIA_BIZ', name: 'X', address: '新北市板橋區新民里縣民大道二段1號', hq_tax_id: null, hq_name: null, status_desc: null };
    const map = { city: 'city', district: 'district' } as const;
    const f = { city: '', district: '' };
    expect(fillBlanks(f, lk, map)).toEqual(['縣市', '行政區']);
    expect(f).toEqual({ city: '新北市', district: '板橋區' });
    const g = { city: '桃園市', district: ' ' };
    expect(fillBlanks(g, lk, map)).toEqual(['行政區']);
    expect(g).toEqual({ city: '桃園市', district: '板橋區' });
  });
});
