import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LABEL_HINT_MESSAGES, LABEL_NOTE_MAX, hasLabelHint, validateLabelNote } from '../../../lib/workspace/general-affairs/label-hint-rules';

// F3 型號貼標位置說明：純規則＋後端／畫面接線靜態檢查。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

describe('F3 validateLabelNote', () => {
  it('200 字剛好可以，201 字擋下並說白話', () => {
    expect(validateLabelNote('一'.repeat(LABEL_NOTE_MAX))).toBe('一'.repeat(200));
    expect(() => validateLabelNote('一'.repeat(LABEL_NOTE_MAX + 1))).toThrow('貼標位置說明最多 200 字');
  });
  it('全形與半形都算 1 個字；表情符號（多位元組）也算 1 個字', () => {
    expect(validateLabelNote('a'.repeat(100) + 'Ａ'.repeat(100))).toHaveLength(200);
    expect(validateLabelNote('😀'.repeat(200))).toBe('😀'.repeat(200));
    expect(() => validateLabelNote('😀'.repeat(201))).toThrow();
  });
  it('前後空白（含全形空白）去掉；空字串與只有空白視為清除（null）', () => {
    expect(validateLabelNote('　 貼在右側 　')).toBe('貼在右側');
    expect(validateLabelNote('')).toBeNull();
    expect(validateLabelNote('   　 ')).toBeNull();
    expect(validateLabelNote(null)).toBeNull();
    expect(validateLabelNote(undefined)).toBeNull();
  });
  it('中間的換行與空白保留', () => {
    expect(validateLabelNote('第一行\n第二行')).toBe('第一行\n第二行');
  });
  it('只有前後空白才不算字數：200 字加前後空白仍可', () => {
    expect(validateLabelNote(' ' + '二'.repeat(200) + ' ')).toBe('二'.repeat(200));
  });
  it('訊息白話', () => {
    expect(LABEL_HINT_MESSAGES.notImage).toContain('圖片');
    expect(LABEL_HINT_MESSAGES.noPermission).toContain('商品主檔管理權限');
  });
});

describe('F3 hasLabelHint', () => {
  it('沒有說明也沒有圖就不顯示；任一有就顯示', () => {
    expect(hasLabelHint(null)).toBe(false);
    expect(hasLabelHint(undefined)).toBe(false);
    expect(hasLabelHint({ note: null, image: null })).toBe(false);
    expect(hasLabelHint({ note: '', image: null })).toBe(false);
    expect(hasLabelHint({ note: '貼右側', image: null })).toBe(true);
    expect(hasLabelHint({ note: null, image: { url: 'https://x/y.png', file_name: 'y.png' } })).toBe(true);
  });
});

describe('F3 接線（靜態）', () => {
  it('後端：三個品號路由需要商品主檔管理權限；說明與圖用獨立 RPC；範例圖路徑在 parts/{id}/label-position/ 底下', () => {
    const s = read('lib/workspace/general-affairs/part-compat.ts');
    for (const k of ['ga_ws_part_label_note_set', 'ga_ws_part_label_image_set', 'ga_ws_part_label_image_clear', 'parts/${id}/label-position/']) expect(s).toContain(k);
    const routes = read('lib/workspace/general-affairs/parts.ts');
    expect(routes).toMatch(/method === "PUT" && id && action === "label-hint"/);
    expect(routes).toMatch(/method === "POST" && id && action === "label-image"/);
    expect(routes).toMatch(/method === "DELETE" && id && action === "label-image"/);
    const fns = s.slice(s.indexOf('export async function labelNoteSet'));
    expect((fns.match(/requireLabelManage\(ctx\)/g) || []).length).toBe(3);
    // 圖片上傳失敗時移除剛傳的實體檔
    expect(fns).toContain('storage.from(LABEL_BUCKET).remove([path])');
    // 型號範本已退場：不再讀寫範本表與範本 RPC
    expect(s).not.toContain('ga_ws_template_');
    expect(s).not.toContain('ga_equipment_template');
  });
  it('後端：貼標待辦與標籤列印帶 label_hint；只用 attachPartHints（不回傳型號其他欄位）', () => {
    expect(read('lib/workspace/general-affairs/onboarding.ts')).toContain('attachPartHints');
    expect(read('lib/workspace/general-affairs/qr.ts')).toContain('attachPartHints');
    const h = read('lib/workspace/general-affairs/label-hints.ts');
    expect(h).toContain('label_position_note');
    expect(h).toContain('ga_part_label_images');
    expect(h).not.toContain('ga_equipment_template');
    expect(h).not.toMatch(/\.select\("\*"\)/);
    // 型別檢查規則：不可對 Set／Map 用展開或 for-of
    expect(h).not.toMatch(/for \(const [^)]* of (new )?(Map|Set)/);
    expect(h).not.toMatch(/\[\.\.\.new (Set|Map)/);
  });
  it('畫面：貼標待辦與標籤列印頁都用 LabelHintBlock；列印頁的區塊是 no-print，標籤貼紙版面沒有說明', () => {
    expect(read('vue-workspace/src/pages/ga/OnboardingTasks.vue')).toContain('<LabelHintBlock :hint="t.label_hint" />');
    expect(read('vue-workspace/src/pages/ga/AssetLabels.vue')).toContain('<LabelHintBlock :hint="item.label_hint" compact />');
    const block = read('vue-workspace/src/components/ga/LabelHintBlock.vue');
    expect(block).toContain('no-print');
    expect(block).toContain('@media print');
    // 列印文件（獨立視窗）只由 buildPrintDocument 產生，不含 label_hint 與說明文字
    const labels = read('vue-workspace/src/lib/ga-labels.ts');
    const printDoc = labels.slice(labels.indexOf('export function buildPrintDocument'));
    expect(printDoc).not.toContain('label_hint');
    expect(printDoc).not.toContain('貼標位置');
  });
  it('畫面：品號表單有說明、字數、上傳、移除與錯誤區塊（型號範本頁已退場）', () => {
    const s = read('vue-workspace/src/components/ga/PartForm.vue');
    for (const id of ['part-label-note', 'part-label-image', 'part-label-image-input', 'part-label-image-clear']) expect(s).toContain(`data-testid="${id}"`);
    expect(s).toContain('/label-image');
    expect(s).not.toContain('templates/equipment');
  });
});
