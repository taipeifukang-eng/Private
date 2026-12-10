import { describe, expect, it } from 'vitest';
import {
  brandSerialText, buildRegisterPatch, CATALOG_EXPORT_HEADERS, catalogExportRow, countLabelGroups, labelGroupOf, parseCatalogFilters, placeText,
  specModelText, splitAssetCode, useUnitText, type CatalogRow,
} from '@/lib/workspace/general-affairs/property-register-rules';
import { splitCode } from '../../../vue-workspace/src/lib/ga-labels';
import { buildSpecPrintDocument } from '../../../vue-workspace/src/lib/ga-labels';

const UUID = '3f2b8a52-0c47-4b9a-9d3e-1a2b3c4d5e6f';
const row = (over: Partial<CatalogRow> = {}): CatalogRow => ({
  id: UUID, assetCode: 'MONI20261101001', propertyNo: 'FKR87100001001', propertyType: 'CONTROL', partCode: '01MONI001', legacyPartCode: null, itemCategoryName: 'MONI 螢幕', mgmtCode: '01',
  name: '螢幕', spec: '27吋', brand: 'Dell', model: 'P2722H', serialNumber: 'SN1', acquiredAt: '2026-11-01', grossAmount: 25000, netAmount: 23810, usefulLifeYears: 3, assetClassCode: '71',
  assetClassName: '資訊設備', holderKind: 'DEPARTMENT', useUnit: '財務部', custodian: '王小明', location: '3 樓', locationDetail: '3 樓', status: 'ACTIVE', registrationStatus: 'DRAFT',
  legacyPropertyNo: 'OLD-1', notes: null, updatedAt: '2026-12-04T00:00:00Z', ...over,
});

describe('財產目錄篩選參數', () => {
  it('預設只看有財產編號的件；非法值一律忽略', () => {
    const f = parseCatalogFilters(new URLSearchParams('type=bogus&assetClass=7&storeId=x&holder=NOPE&status=zzz&registration=maybe'));
    expect(f).toMatchObject({ type: 'TAGGED', assetClass: '', storeId: '', holder: '', status: '', registration: '', q: '' });
  });
  it('合法值保留，搜尋字串截 100 字', () => {
    const f = parseCatalogFilters(new URLSearchParams(`type=ledger&assetClass=71&mgmtCode=01&storeId=${UUID}&holder=warehouse&status=active&registration=draft&q=${'a'.repeat(150)}`));
    expect(f).toMatchObject({ type: 'LEDGER', assetClass: '71', mgmtCode: '01', storeId: UUID, holder: 'WAREHOUSE', status: 'ACTIVE', registration: 'DRAFT' });
    expect(f.q).toHaveLength(100);
    expect(parseCatalogFilters(new URLSearchParams(''), 'ALL').type).toBe('ALL');
  });
});

describe('財產目錄顯示與匯出', () => {
  it('規格型號、廠牌序號、使用單位、存放地點組字', () => {
    expect(specModelText('P2722H', '27吋')).toBe('P2722H 27吋');
    expect(specModelText(null, '')).toBe('');
    expect(brandSerialText('Dell', 'SN1')).toBe('Dell S/N SN1');
    expect(brandSerialText('Dell', null)).toBe('Dell');
    expect(useUnitText('STORE', 'ZT01 測試店', null)).toBe('ZT01 測試店');
    expect(useUnitText('DEPARTMENT', null, '財務部')).toBe('財務部');
    expect(useUnitText('WAREHOUSE', null, null)).toBe('（未配發）');
    expect(placeText('WAREHOUSE', '總部倉', '第 3 櫃')).toBe('總部倉 第 3 櫃');
    expect(placeText('STORE', null, '收銀台左側', '前場')).toBe('前場 收銀台左側');
  });
  it('匯出欄位涵蓋規格第 5 節要求：含稅與未稅金額都列、顯示舊編號', () => {
    for (const h of ['財產編號', '設備卡號', '品號', '名稱', '規格型號', '取得日期', '含稅金額', '未稅金額', '列帳/列管', '資產分類', '使用單位', '保管人', '存放地點', '廠牌序號', '使用狀態', '舊編號']) expect(CATALOG_EXPORT_HEADERS).toContain(h);
    const out = catalogExportRow(row());
    expect(out).toMatchObject({ 財產編號: 'FKR87100001001', 設備卡號: 'MONI20261101001', 含稅金額: 25000, 未稅金額: 23810, '列帳/列管': '列管', 資產分類: '71 資訊設備', 舊編號: 'OLD-1', 使用狀態: '使用中', 建檔狀態: '草稿（待確認）' });
    expect(catalogExportRow(row({ propertyNo: null, netAmount: null, propertyType: 'NONE' }))).toMatchObject({ 財產編號: '', 未稅金額: '', '列帳/列管': '不編財產編號' });
  });
});

describe('草稿修改欄位整理', () => {
  it('只收白名單欄位、空字串轉 null、數字轉型', () => {
    const p = buildRegisterPatch({ name: ' 新名稱 ', brand: '', acquisition_amount_gross: '1,500', useful_life_years: '3', evil: 'x', purchased_at: '2026-11-02' });
    expect(p).toEqual({ name: '新名稱', brand: null, acquisition_amount_gross: 1500, useful_life_years: 3, purchased_at: '2026-11-02' });
  });
  it('名稱不可空白、日期與分類碼格式、金額不可為負、長度', () => {
    expect(() => buildRegisterPatch({ name: ' ' })).toThrow('名稱');
    expect(() => buildRegisterPatch({ purchased_at: '2026/11/02' })).toThrow('YYYY-MM-DD');
    expect(() => buildRegisterPatch({ asset_class_code: '7' })).toThrow('2 位數字');
    expect(() => buildRegisterPatch({ acquisition_amount_net: '-1' })).toThrow('不小於 0');
    expect(() => buildRegisterPatch({ notes: 'x'.repeat(1001) })).toThrow('太長');
    expect(() => buildRegisterPatch({ evil: 1 })).toThrow('沒有要修改');
  });
  it('放置處三種都要有對應的 id', () => {
    expect(buildRegisterPatch({ holder: { kind: 'STORE', storeId: UUID } }).holder).toEqual({ kind: 'STORE', store_id: UUID });
    expect(buildRegisterPatch({ holder: { kind: 'DEPARTMENT', departmentId: UUID } }).holder).toEqual({ kind: 'DEPARTMENT', department_id: UUID, custodian_employee_id: null });
    expect(buildRegisterPatch({ holder: { kind: 'WAREHOUSE', locationId: UUID } }).holder).toEqual({ kind: 'WAREHOUSE', location_id: UUID });
    expect(() => buildRegisterPatch({ holder: { kind: 'STORE' } })).toThrow('門市');
    expect(() => buildRegisterPatch({ holder: { kind: 'WAREHOUSE', locationId: 'x' } })).toThrow('庫存位置');
    expect(() => buildRegisterPatch({ holder: { kind: 'MOON' } })).toThrow('放置處');
  });
});

describe('標籤規格分組與列印文件', () => {
  it('品類標籤規格分組：沒有規格的舊設備是舊式；分組順序固定', () => {
    expect(labelGroupOf('BIG')).toBe('BIG');
    expect(labelGroupOf(null)).toBe('LEGACY');
    expect(labelGroupOf('WEIRD')).toBe('LEGACY');
    expect(countLabelGroups([{ labelSpec: null }, { labelSpec: 'SMALL' }, { labelSpec: 'BIG' }, { labelSpec: 'SMALL' }, { labelSpec: 'NONE' }])).toEqual([
      { group: 'BIG', count: 1 }, { group: 'SMALL', count: 2 }, { group: 'NONE', count: 1 }, { group: 'LEGACY', count: 1 },
    ]);
  });
  it('設備卡號拆三行（小標寬度只有 25 mm）', () => {
    expect(splitAssetCode('MONI20261101001')).toEqual(['MONI', '20261101', '001']);
    expect(splitCode('MONI20261101001')).toEqual(['MONI', '20261101', '001']);
    expect(splitCode('X-1')).toEqual(['X-1']);
    expect(splitCode(null)).toEqual([]);
  });
  const item = (over = {}) => ({ id: '1', type: 'EQUIPMENT' as const, name: '螢幕', code: 'MONI20261101001', storeCode: null, storeName: null, qrUrl: 'https://x.test/a', svg: '<svg></svg>', warnings: [], propertyNo: 'FKR87100001001', categoryName: 'MONI 螢幕', place: '財務部', ...over });
  it('大標 100x40 印財產編號與設備卡號', () => {
    const html = buildSpecPrintDocument([item()], 'BIG', { watermark: false });
    expect(html).toContain('size: 100mm 40mm');
    expect(html).toContain('FKR87100001001');
    expect(html).toContain('MONI20261101001');
    expect(html).toContain('data-spec="BIG"');
  });
  it('小標 25x15 只印 QR 與設備卡號（不印財產編號與名稱）', () => {
    const html = buildSpecPrintDocument([item({ name: '不該出現的名稱' })], 'SMALL', { watermark: false });
    expect(html).toContain('size: 25mm 15mm');
    expect(html).toContain('MONI<br>20261101<br>001');
    expect(html).not.toContain('FKR87100001001');
    expect(html).not.toContain('不該出現的名稱');
  });
  it('存放處標籤 60x25 說明貼在存放處；名稱跳脫；測試環境加浮水印', () => {
    const html = buildSpecPrintDocument([item({ name: '<b>x</b>' })], 'NONE', { watermark: true });
    expect(html).toContain('size: 60mm 25mm');
    expect(html).toContain('貼在存放處');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('class="wm">測試');
  });
  it('長度錯誤訊息用中文欄位名，不顯示英文欄位', () => {
    expect(() => buildRegisterPatch({ name: 'x'.repeat(201) })).toThrow(/「名稱」太長/);
    expect(() => buildRegisterPatch({ legacy_property_no: 'x'.repeat(61) })).toThrow(/「舊財產編號」太長/);
  });
});
