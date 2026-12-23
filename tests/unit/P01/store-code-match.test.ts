import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createStoreCodeMatcher } from '@/lib/store-code-match';

const store = (store_code: string, is_active = true) => ({ id: `id-${store_code}`, store_code, is_active });

describe('員工購物匯入：門市代號忽略後面的英文', () => {
  const match = createStoreCodeMatcher([store('0009'), store('0015B'), store('0020C'), store('ZT01')]);

  it.each([
    ['0009B', 'id-0009'], ['0009', 'id-0009'], [9, 'id-0009'], ['9.0', 'id-0009'], [' 0009b ', 'id-0009'],
    ['0015', 'id-0015B'], [15, 'id-0015B'], ['0020B', 'id-0020C'], ['ZT01', 'id-ZT01'],
  ])('%s → %s', (code, id) => expect(match(code)).toEqual({ storeId: id }));

  it('數字對不到、非數字開頭或空白：仍然找不到', () => {
    for (const code of ['0099B', 'ZZ999', 'ZT1', '', null]) expect(match(code)).toEqual({ storeId: null, candidates: [] });
  });

  it('橫線＋英文也忽略：0000-D 算總部 0000；橫線後不是純英文就不猜', () => {
    const m = createStoreCodeMatcher([store('0000'), store('0009')]);
    for (const code of ['0000-D', '0000-d', '0000 - D', '0000D']) expect(m(code)).toEqual({ storeId: 'id-0000' });
    expect(m('0009-B')).toEqual({ storeId: 'id-0009' });
    for (const code of ['0000-', '0000-1', '0009-10', '0000-D1']) expect(m(code)).toEqual({ storeId: null, candidates: [] });
  });

  it('同數字有多間：完全相符優先，其次唯一營業中的門市，仍分不出來就不猜', () => {
    const m = createStoreCodeMatcher([store('0030A'), store('0030B'), store('0031A', false), store('0031B')]);
    expect(m('0030A')).toEqual({ storeId: 'id-0030A' });
    expect(m('0030C')).toEqual({ storeId: null, candidates: ['0030A', '0030B'] });
    expect(m('0031')).toEqual({ storeId: 'id-0031B' });
    expect(m('0031A')).toEqual({ storeId: 'id-0031A' });
  });

  it('匯入 API 使用這個比對規則', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../app/api/employee-purchases/import/route.ts'), 'utf8');
    expect(src).toContain('createStoreCodeMatcher(stores || [])');
  });
});
