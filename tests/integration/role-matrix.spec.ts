import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { apiAs, TEST_ORIGIN } from '../support/auth';
import { TASK_CAPABILITIES, TASK_HREFS, TASK_MODULES_ON } from '../support/task-modules';

type Account = {
  key: string;
  kind: 'role' | 'module';
  permissions: string[] | 'ALL';
  expected: {
    capabilities: Record<string, boolean>;
    navigationHrefs: string[];
    permissionCount: number;
  };
};

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', 'fixtures', 'role-matrix.json'), 'utf8'),
) as { accounts: Account[] };

test.describe('角色矩陣：每個帳號都能登入且 session 與 role-matrix.json 一致', () => {
  test('未登入 session 為 401（不是 503）', async ({ request }) => {
    const res = await request.get(`${TEST_ORIGIN}/api/workspace/session`);
    expect(res.status()).toBe(401);
  });

  for (const account of fixture.accounts) {
    test(`${account.key}`, async () => {
      const api = await apiAs(account.key);
      try {
        const res = await api.get('/api/workspace/session');
        expect(res.status()).toBe(200);
        const body = await res.json();
        const hrefs: string[] = body.navigation
          .flatMap((g: { items: { href: string }[] }) => g.items.map((i) => i.href))
          .sort();

        expect(body.environment).toBe('DEV');
        // 權限碼：與 fixture 宣告完全一致（ALL 則以數量比對）。
        if (account.permissions === 'ALL') {
          expect(body.permissions.length).toBe(account.expected.permissionCount);
        } else {
          expect([...body.permissions].sort()).toEqual([...account.permissions].sort());
        }
        // fixture 記的是任務模組啟用時的結果；停用（預設）時四個任務能力一律 false、選單沒有四個入口。
        const off = TASK_MODULES_ON ? [] : TASK_CAPABILITIES;
        expect(body.capabilities).toEqual({ ...account.expected.capabilities, ...Object.fromEntries(off.map((k) => [k, false])) });
        expect(hrefs).toEqual(account.expected.navigationHrefs.filter((h) => TASK_MODULES_ON || !TASK_HREFS.includes(h)));

        // 與實作無關的不變式。
        // 請款權限碼（purchase_payment.*）依 G45 設計不自動授權給任何角色，管理員（資料庫語意，沒有後備）也看不到這三個入口。
        const NOT_GRANTED_BY_DESIGN = ['gaPurchaseInvoices', 'gaPaymentManage', 'gaPaymentRequests', 'gaEquipmentScrapApprove', 'supervisorPnl', 'supervisorPnlManage', 'pharmacistGuarantee', 'workPlanner', 'workPlannerEdit', 'workPlannerManage', 'inventoryRotation', 'inventoryRotationKpi', 'inventoryRotationManage', 'inventoryRotationImport']; // 工作安排、藥師服務保證金權限碼也不自動授權；督導損益表兩個碼不授權任何既有角色（含管理員，使用者自行勾）； 報廢確認權限碼（ga-s2 F4）也不自動授權給任何角色；盤點輪盤四個碼不授權任何角色。
        if (account.key === 'admin') {
          expect(Object.entries(body.capabilities as Record<string, boolean>).filter(([k, v]) => !v && !NOT_GRANTED_BY_DESIGN.includes(k) && !off.includes(k))).toEqual([]);
        }
        // monthlyRelease（W04 版更說明頁）是「登入即可看」，所有登入帳號都為 true，不算角色權限。
        expect(body.capabilities.monthlyRelease).toBe(true);
        expect(body.capabilities.calendar).toBe(true); // M5 Q17：年度行事曆所有登入者都能看
        if (account.key === 'denied') {
          expect(Object.entries(body.capabilities as Record<string, boolean>).filter(([k, v]) => v && k !== 'monthlyRelease' && k !== 'calendar')).toEqual([]);
        }
      } finally {
        await api.dispose();
      }
    });
  }

  test('編輯類細分帳號的 session 權限包含對應 view 權限（累加）', async () => {
    const view = fixture.accounts.find((a) => a.key === 'role_mgmt_view')!;
    const edit = fixture.accounts.find((a) => a.key === 'role_mgmt_edit')!;
    for (const code of view.permissions as string[]) expect(edit.permissions).toContain(code);
    expect(edit.expected.permissionCount).toBeGreaterThan(view.expected.permissionCount);
  });
});
