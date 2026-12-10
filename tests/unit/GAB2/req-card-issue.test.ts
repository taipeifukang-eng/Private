import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { labelStatusText, pickOldestCards, shortageHint, targetText, type RequestRow } from '../../../vue-workspace/src/lib/ga-requests';

// 第二批 G4：需求單選卡出庫（前端規則與原始碼接線）。DB 行為由 GAB2.card-issue.sql 在 DEV 驗證。
const read = (p: string) => readFileSync(p, 'utf8');

describe('選卡出庫：自動選最舊 N 張', () => {
  const cards = [
    { id: 'a', can_issue: true }, { id: 'b', can_issue: false }, { id: 'c', can_issue: true }, { id: 'd', can_issue: true },
  ];
  it('跳過不能出的卡，依序取前 N 張', () => {
    expect(pickOldestCards(cards, 2)).toEqual(['a', 'c']);
    expect(pickOldestCards(cards, 3)).toEqual(['a', 'c', 'd']);
  });
  it('N 超過可出張數就全選可出的；N 為 0、負數、非數字、小數', () => {
    expect(pickOldestCards(cards, 99)).toEqual(['a', 'c', 'd']);
    expect(pickOldestCards(cards, 0)).toEqual([]);
    expect(pickOldestCards(cards, -3)).toEqual([]);
    expect(pickOldestCards(cards, Number.NaN)).toEqual([]);
    expect(pickOldestCards(cards, 1.9)).toEqual(['a']);
  });
});

describe('選卡出庫：不足提示', () => {
  it('可出張數少於剩餘需求時提示其餘走採購單', () => {
    expect(shortageHint(3, 5)).toBe('倉庫目前只能先出 3 張，其餘 2 請走採購單。');
    expect(shortageHint(0, 4)).toContain('只能先出 0 張');
  });
  it('夠出、沒有剩餘量或剩餘量為 0 時不提示', () => {
    expect(shortageHint(5, 5)).toBe('');
    expect(shortageHint(9, 5)).toBe('');
    expect(shortageHint(3, null)).toBe('');
    expect(shortageHint(3, 0)).toBe('');
  });
});

describe('標籤狀態白話與標的文字', () => {
  it('貼標進度用既有說法，未知值原樣、空值用破折號', () => {
    expect(labelStatusText('NEEDS_LABEL_PHOTO')).toBe('待上傳貼標照片');
    expect(labelStatusText('COMPLETED')).toBe('已完成');
    expect(labelStatusText('WHATEVER')).toBe('WHATEVER');
    expect(labelStatusText(null)).toBe('—');
  });
  it('需求單標的文字不再依設施表（設施併入設備卡）', () => {
    const base = { equipment: null, part: { id: 'p', name: '收銀機', part_code: 'P001' } } as unknown as RequestRow;
    expect(targetText(base)).toBe('收銀機（P001）');
    expect(targetText({ ...base, equipment: { id: 'e', name: '招牌A', asset_code: 'SIGN20261206001' } } as RequestRow)).toBe('招牌A');
  });
});

describe('原始碼接線', () => {
  const server = read('lib/workspace/general-affairs/requests.ts');
  it('requests.ts：四條新路由、RPC 名稱、不再讀 facility_id 與設備型號', () => {
    expect(server).toContain('b === "issue-pools" && m === "GET"');
    expect(server).toContain('b === "card-issue" && m === "GET"');
    expect(server).toContain('b === "card-issue" && m === "POST"');
    expect(server).toContain('b === "card-issues" && m === "GET"');
    for (const fn of ['ga_ws_req_issue_pools', 'ga_ws_req_issuable_cards', 'ga_ws_req_card_issue', 'ga_part_needs_card']) expect(server).toContain(fn);
    expect(server).not.toContain('facility_id');
    expect(server).not.toContain('ga_facilities');
    expect(server).not.toContain('equipment_template_id');
    expect(server).not.toContain('part_has_equipment_template');
  });
  it('requests.ts：選卡出庫入口檢查（最多 200 張、需要防重複識別碼、不可重複）', () => {
    expect(server).toContain('ids.length > 200');
    expect(server).toContain('缺少防重複識別碼');
    expect(server).toContain('new Set(ids as string[]).size !== ids.length');
  });
  it('出庫畫面：兩個分頁、自動選最舊、不足連到採購評估、出庫單可列印', () => {
    const v = read('vue-workspace/src/components/ga/RequestStockIssue.vue');
    for (const id of ['si-tab-card', 'si-tab-qty', 'si-auto-pick', 'si-to-purchase', 'si-card-form', 'si-qty-form', 'si-card-only']) expect(v).toContain(id);
    expect(v).toContain('CardIssuePrintSheet');
    expect(v).toContain('USE_CARD_ISSUE');
  });
  it('列印版：A4 直式、含出庫單號與簽收欄', () => {
    const v = read('vue-workspace/src/components/ga/CardIssuePrintSheet.vue');
    expect(v).toContain('page="portrait"');
    expect(v).toContain('issue.issue_no');
    expect(v).toContain('門市簽收');
  });
  it('採購評估：移除設備型號提醒，改用「需要建卡」', () => {
    const v = read('vue-workspace/src/components/ga/RequestPurchaseReview.vue');
    expect(v).not.toContain('needsEquipmentModeHint');
    expect(v).not.toContain('part_has_equipment_template');
    expect(v).toContain('part_needs_card');
  });
  it('手動過帳視窗：卡品號 CARD_PART_NO_QTY 轉成白話', () => {
    const v = read('vue-workspace/src/components/ga/InventoryPostDialog.vue');
    expect(v).toContain('CARD_PART_NO_QTY');
  });
});
