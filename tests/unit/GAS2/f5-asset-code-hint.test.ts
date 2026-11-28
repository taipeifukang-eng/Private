import { describe, expect, it } from 'vitest';
import { ASSET_CODE_HINT_MESSAGES, assetCodeHint, newLevel2CodeHint } from '../../../lib/workspace/general-affairs/asset-code-hint';

// F5 設備型號選分類時，提醒「到貨時無法產生資產編號」：純規則（鏡射資料庫 ga_equipment_level2_category_code）。
const n = (code: string, is_active = true) => ({ code, is_active });

describe('F5 assetCodeHint', () => {
  it('沒選分類或空路徑不提醒', () => {
    expect(assetCodeHint(null)).toBeNull();
    expect(assetCodeHint([])).toBeNull();
  });
  it('最上層分類：提醒改選第二層', () => {
    const h = assetCodeHint([n('PR')]);
    expect(h?.kind).toBe('top-level');
    expect(h?.message).toBe('這是最上層分類，到貨時無法產生資產編號。請改選第二層分類（例如「列印設備 > 印表機」）。');
  });
  it('第二層且代碼合格（PR01）不提醒；前後空白與小寫也算合格（資料庫會去空白轉大寫）', () => {
    expect(assetCodeHint([n('PR01'), n('PR')])).toBeNull();
    expect(assetCodeHint([n(' pr01 '), n('X')])).toBeNull();
  });
  it('第二層代碼不合格：說出實際代碼', () => {
    for (const bad of ['PRINTER', 'PR1', 'PR001', '1R01', 'PR-1', '']) {
      const h = assetCodeHint([n(bad), n('TOP')]);
      expect(h?.kind, bad).toBe('bad-level2-code');
    }
    expect(assetCodeHint([n('PRINTER'), n('TOP')])?.message).toBe('這個分類的第二層代碼「PRINTER」不是 4 碼（例如 PR01），到貨時無法產生資產編號，請先到設備分類修正代碼。');
  });
  it('第三層：看第二層祖先的代碼，自己的代碼格式不影響', () => {
    expect(assetCodeHint([n('anything'), n('PR01'), n('TOP')])).toBeNull();
    expect(assetCodeHint([n('PR01'), n('BAD'), n('TOP')])?.kind).toBe('bad-level2-code');
    expect(assetCodeHint([n('x'), n('BAD'), n('TOP')])?.message).toContain('「BAD」');
  });
  it('更深層同樣看第二層祖先', () => {
    expect(assetCodeHint([n('d'), n('c'), n('PR01'), n('TOP')])).toBeNull();
    expect(assetCodeHint([n('d'), n('c'), n('PR'), n('TOP')])?.kind).toBe('bad-level2-code');
  });
  it('停用祖先或自己停用：提醒路徑已停用（優先於其他判斷）', () => {
    expect(assetCodeHint([n('PR01'), n('PR', false)])?.kind).toBe('inactive-path');
    expect(assetCodeHint([n('x'), n('PR01'), n('TOP', false)])?.kind).toBe('inactive-path');
    expect(assetCodeHint([n('PR01', false), n('TOP')])?.kind).toBe('inactive-path');
    expect(assetCodeHint([n('BAD', false)])?.kind).toBe('inactive-path');
  });
});

describe('F5 newLevel2CodeHint（設備分類頁新增第二層分類）', () => {
  it('合格或沒填不提醒', () => {
    expect(newLevel2CodeHint('PR01')).toBeNull();
    expect(newLevel2CodeHint('')).toBeNull();
    expect(newLevel2CodeHint('   ')).toBeNull();
  });
  it('不合格提醒並帶出代碼', () => {
    expect(newLevel2CodeHint('PRINTER')).toBe(ASSET_CODE_HINT_MESSAGES.newLevel2Code('PRINTER'));
    expect(newLevel2CodeHint(' PR1 ')).toContain('「PR1」');
  });
});
