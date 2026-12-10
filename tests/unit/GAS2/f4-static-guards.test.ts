import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IMPORT_COLUMNS, mapImportRow } from '../../../lib/workspace/general-affairs/import-columns';

// ga-s2 F4 靜態檢查：取消「直接報廢」捷徑（設備資料頁、刪除對話框、API、匯入、舊版 API）、新頁接線（導覽、頁面註冊、路由、權限名稱）。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const rd = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

describe('F4 取消直接報廢捷徑', () => {
  it('設備資料頁：沒有 scrapInstead、沒有「改為報廢」按鈕', () => {
    const v = rd('vue-workspace/src/pages/ga/Equipment.vue');
    expect(v).not.toContain('scrapInstead');
    expect(v).not.toContain('改為報廢');
    expect(v).not.toContain('status: "SCRAPPED"');
    expect(v).toContain('equip-scrap-link');
    expect(v).toContain('delete-scrap-hint');
  });
  it('設備表單狀態下拉：報廢選項只在「本來就是報廢」時顯示且停用，其餘沒有', () => {
    const v = rd('vue-workspace/src/components/ga/EquipmentFormFields.vue');
    expect(v).toContain("v-if=\"value !== 'SCRAPPED' || model.status === 'SCRAPPED'\"");
    expect(v).toContain("value === 'SCRAPPED' ||");
    expect(v).toContain('status-scrap-hint');
  });
  it('新版 API：改設備帶報廢回 USE_SCRAP_ORDER（新增設備整併第一批 A1 起一律關閉）；刪除訊息指向報廢單', () => {
    const a = rd('lib/workspace/general-affairs/assets.ts');
    expect((a.match(/USE_SCRAP_ORDER/g) || []).length).toBeGreaterThanOrEqual(1);
    expect(a).toContain('要淘汰請改開設備報廢單');
    // 順序：進行中轉移單的 409 先於報廢捷徑的 400（維持 B9 既有行為）
    expect(a.indexOf('OPEN_TRANSFER')).toBeLessThan(a.indexOf('USE_SCRAP_ORDER', a.indexOf('OPEN_TRANSFER')));
  });
  it('舊版 Next API 的 PATCH 回友善 400；POST 已整個關閉（整併第一批 A1，一律回 400 請走期初建檔）', () => {
    expect(rd('app/api/general-affairs/equipment/[id]/route.ts')).toContain('報廢請改用設備報廢單');
    expect(rd('app/api/general-affairs/equipment/route.ts')).toContain('EQUIPMENT_CREATE_CLOSED_MESSAGE, 400');
  });
  it('資料庫守門錯誤碼對映為 409', () => {
    const s = rd('lib/workspace/general-affairs/server.ts');
    expect(s).toContain('SCRAP_ORDER_REQUIRED');
    expect(s).toContain('SCRAP_IN_PROGRESS');
  });
});

describe('F4 Excel 匯入不能直接建立報廢設備', () => {
  const cells = (status: string) => ({ ...Object.fromEntries(IMPORT_COLUMNS.map((c) => [c.key, ''])), kind: '設備', name: '測試設備', category: '分類', store: 'ZT01', status } as Record<string, string>);
  it('欄位說明沒有再列「報廢」為可填狀態', () => {
    const c = rd('lib/workspace/general-affairs/import-columns.ts');
    expect(c).not.toContain('報廢: "SCRAPPED"');
    expect(c).toContain('報廢請改開設備報廢單');
  });
  it('設備列狀態填「報廢」或 SCRAPPED：整列擋下（整併第一批 A2：設備一律改走期初建檔，更不能直接報廢）', () => {
    for (const v of ['報廢', 'SCRAPPED', 'scrapped']) {
      const r = mapImportRow({ row_no: 2, cells: cells(v) } as any);
      expect(r.errors.join('；'), v).toContain('設備請改用期初建檔匯入');
      expect(r.row, v).toBeFalsy();
    }
  });
});

describe('F4 新頁接線', () => {
  it('頁面種類、舊版對照（沒有舊版）、頁面註冊、頁面權限旗標、導覽、路由都登記了', () => {
    expect(rd('lib/workspace/page-kinds.ts')).toContain('"ga-equipment-scraps"');
    const legacy = rd('lib/workspace/legacy-routes.ts');
    expect(legacy).toContain('"ga-equipment-scraps": null');
    expect(legacy).toContain('設備報廢單是新功能，舊版沒有');
    expect(rd('vue-workspace/src/workspace-pages.ts')).toContain('"ga-equipment-scraps": EquipmentScraps');
    expect(rd('vue-workspace/src/workspace-page-meta.ts')).toContain('"ga-equipment-scraps": meta("設備報廢", ["gaEquipmentScraps"])');
    expect(rd('lib/workspace/general-affairs/nav.ts')).toContain('kind: "ga-equipment-scraps"');
    expect(rd('lib/workspace/general-affairs/router.ts')).toContain('case "equipment-scraps"');
    expect(rd('vue-workspace/src/stores.ts')).toContain('gaEquipmentScrapApprove: boolean');
  });
  it('權限碼：中文名稱（設備報廢／審核）與 access 常數', () => {
    expect(rd('types/rbac.ts')).toMatch(/equipment_scrap:\s*'設備報廢'/);
    expect(rd('lib/workspace/general-affairs/access.ts')).toContain('scrapApprove: "general_affairs.equipment_scrap.approve"');
  });
  it('店長待辦頁有「待處理報廢」卡片與手機可操作的拍照、備註、送出', () => {
    const v = rd('vue-workspace/src/pages/ga/OnboardingTasks.vue');
    for (const id of ['scrap-todo-list', 'scrap-todo-card', 'scrap-todo-photo', 'scrap-todo-note', 'scrap-todo-submit']) expect(v, id).toContain(id);
  });
  it('報廢頁有分頁、列表、建立、搜尋；對話框有欄位與按鈕的測試代碼', () => {
    const p = rd('vue-workspace/src/pages/ga/EquipmentScraps.vue');
    for (const id of ['scrap-tabs', 'scrap-tab-', 'scrap-row', 'scrap-create', 'scrap-search']) expect(p, id).toContain(id);
    const d = rd('vue-workspace/src/components/ga/EquipmentScrapDialog.vue');
    for (const id of ['scrap-equipment-picker', 'scrap-equipment-option', 'scrap-reason', 'scrap-method', 'scrap-photos', 'scrap-replacement-picker', 'scrap-request-picker', 'scrap-save-draft', 'scrap-submit', 'scrap-form-error']) expect(d, id).toContain(id);
    const x = rd('vue-workspace/src/components/ga/EquipmentScrapDetailDialog.vue');
    for (const id of ['scrap-reject-banner', 'scrap-act-submit', 'scrap-act-cancel', 'scrap-act-approve', 'scrap-act-reject', 'scrap-act-dispose', 'scrap-note', 'scrap-act-confirm', 'scrap-problem', 'scrap-proxy-tag', 'scrap-events']) expect(x, id).toContain(id);
  });
});
