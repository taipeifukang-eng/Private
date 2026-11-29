import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { storageStateFor, TEST_ORIGIN, BYPASS_HEADERS } from '../support/auth';
import { GPS_BASE, grantGeolocation, openNativeNew, runIdOrThrow } from '../support/i01-fixtures';
import { M4B_MONTH, activeTemplates, deleteRunMasters, seedFollowupInspection, seedMaster, seedResults } from '../support/m4b-fixtures';
import { work, zhDate } from '../support/m4b-ui';
import { openFromMenu } from '../support/m3-fixtures';

// W19 巡店 RWD：四種寬度下（360、390、768、1920），列表／新增編輯頁／明細／比較頁都不能水平捲動；
// 手機的「提交巡店」固定在底部（未捲到底就看得到）；手機與平板的可見按鈕高度至少 44px。
// 資料：ZT 測試門市、保留月份 2099-08／2099-09（備註帶 ZT<runId> 標記，測後刪除）。不送出編輯頁。
const SHOTS = 'C:/Users/user/AppData/Local/Temp/claude/36e794268116a3de/1ff31755-1332-4fcf-b3fc-7d86ce066af2/scratchpad/rwd-shots';
const VIEWPORTS = [
  { name: '360', width: 360, height: 800, touch: true, mobile: true },
  { name: '390', width: 390, height: 844, touch: true, mobile: true },
  { name: '768', width: 768, height: 1024, touch: true, mobile: false },
  { name: '1920', width: 1920, height: 1080, touch: false, mobile: false },
] as const;
type Vp = (typeof VIEWPORTS)[number];
const DETAIL_DATE = `${M4B_MONTH.detail}-20`;
const CMP_MONTH = M4B_MONTH.compare;

test.beforeAll(async () => {
  runIdOrThrow();
  await seedFollowupInspection({ store: 'ZT01', inspector: 'supervisor', date: DETAIL_DATE, tag: 'w19-detail', count: 3, deduction: 6, total: 200 });
  const t = await activeTemplates(4);
  const sup = await seedMaster({ store: 'ZT04', inspector: 'supervisor', date: `${CMP_MONTH}-20`, status: 'completed', total: 200, tag: 'w19-sup' });
  const mgr = await seedMaster({ store: 'ZT04', inspector: 'ops_manager', date: `${CMP_MONTH}-21`, status: 'completed', total: 190, type: 'manager', tag: 'w19-mgr' });
  await seedResults(sup, [{ template: t[0], deduction: 5 }, { template: t[1], deduction: 0 }, { template: t[2], deduction: 3 }]);
  await seedResults(mgr, [{ template: t[0], deduction: 2 }, { template: t[1], deduction: 4 }, { template: t[3], deduction: 4 }]);
});
test.afterAll(async () => {
  await deleteRunMasters();
});

async function ctxFor(browser: any, role: string, vp: Vp): Promise<BrowserContext> {
  const ctx: BrowserContext = await browser.newContext({
    baseURL: TEST_ORIGIN,
    storageState: await storageStateFor(role),
    extraHTTPHeaders: BYPASS_HEADERS,
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.mobile ? 2 : 1,
    isMobile: vp.mobile,
    hasTouch: vp.touch,
  });
  await grantGeolocation(ctx, TEST_ORIGIN, GPS_BASE);
  return ctx;
}

/** 開啟巡店列表並切到指定月份（先等預設月份載完，避免預設月份載入後蓋掉剛填的月份）。 */
async function openListAt(page: Page, month: string, store?: string) {
  await openFromMenu(page, '巡店列表');
  await expect(work(page).getByRole('heading', { name: '巡店列表' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(work(page).getByText(/\d{4}-\d{2} 巡店紀錄/).first()).toBeVisible();
  await work(page).locator('input[type=month]').fill(month);
  if (store) {
    const sel = work(page).locator('form.filter-bar select').first();
    const opt = sel.locator('option', { hasText: store }).first();
    await sel.selectOption((await opt.getAttribute('value'))!);
  }
  await work(page).getByRole('button', { name: '查詢紀錄' }).click();
  await expect(work(page).getByText(`${month} 巡店紀錄`)).toBeVisible();
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

async function checkPage(page: Page, vp: Vp, label: string, errors: string[]) {
  await settle(page);
  const m = await page.evaluate(() => {
    const wp = document.querySelector('section.work-page') as HTMLElement | null;
    return { doc: document.documentElement.scrollWidth, inner: window.innerWidth, wpScroll: wp ? wp.scrollWidth : -1, wpClient: wp ? wp.clientWidth : -1, docH: document.documentElement.scrollHeight };
  });
  // 先截圖再斷言，失敗時也留得到圖
  await page.screenshot({ path: `${SHOTS}/${label}-${vp.name}.png` });
  if (m.docH > vp.height + 40) await page.screenshot({ path: `${SHOTS}/${label}-${vp.name}-full.png`, fullPage: true });
  expect(m.doc, `${label}@${vp.name} 整頁水平溢出（scrollWidth ${m.doc} > innerWidth ${m.inner}）`).toBeLessThanOrEqual(m.inner);
  expect(m.wpScroll, `${label}@${vp.name} .work-page 水平溢出（${m.wpScroll} > ${m.wpClient}）`).toBeLessThanOrEqual(m.wpClient + 1);
  if (vp.mobile) {
    // 手機頂欄：兩行內放得下（不溢出 100px），門市選擇完整落在頂欄範圍內
    const tb = await page.evaluate(() => {
      const bar = document.querySelector('.topbar') as HTMLElement | null;
      const sel = document.querySelector('.topbar .context-picker select') as HTMLElement | null;
      if (!bar || !sel) return null;
      const b = bar.getBoundingClientRect();
      const r = sel.getBoundingClientRect();
      return { scrollH: bar.scrollHeight, clientH: bar.clientHeight, bar: { top: b.top, bottom: b.bottom, left: b.left, right: b.right }, sel: { top: r.top, bottom: r.bottom, left: r.left, right: r.right } };
    });
    expect(tb, `${label}@${vp.name} 找不到頂欄或門市選擇`).not.toBeNull();
    expect(tb!.scrollH, `${label}@${vp.name} 頂欄溢出（scrollHeight ${tb!.scrollH} > clientHeight ${tb!.clientH}）`).toBeLessThanOrEqual(tb!.clientH);
    expect(tb!.sel.top, `${label}@${vp.name} 門市選擇上緣在頂欄外`).toBeGreaterThanOrEqual(tb!.bar.top - 0.5);
    expect(tb!.sel.bottom, `${label}@${vp.name} 門市選擇下緣在頂欄外（${tb!.sel.bottom} > ${tb!.bar.bottom}）`).toBeLessThanOrEqual(tb!.bar.bottom + 0.5);
    expect(tb!.sel.left, `${label}@${vp.name} 門市選擇左緣在頂欄外`).toBeGreaterThanOrEqual(tb!.bar.left - 0.5);
    expect(tb!.sel.right, `${label}@${vp.name} 門市選擇右緣在頂欄外`).toBeLessThanOrEqual(tb!.bar.right + 0.5);
  }
  if (vp.touch) {
    const small = await page.evaluate(() => {
      const out: string[] = [];
      document.querySelectorAll('section.work-page button').forEach((b) => {
        const r = (b as HTMLElement).getBoundingClientRect();
        const cs = getComputedStyle(b as HTMLElement);
        if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') return;
        if (r.height < 43.5) out.push(`${(b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 20)}(${Math.round(r.height)}px)`);
      });
      return out;
    });
    expect(small, `${label}@${vp.name} 可見按鈕高度不足 44px：${small.join('、')}`).toEqual([]);
  }
  expect(errors, errors.join('\n')).toEqual([]);
}

function track(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/geolocation|Failed to load resource/i.test(m.text()) && errors.push(m.text()));
  return errors;
}

for (const vp of VIEWPORTS) {
  test.describe(`巡店 RWD ${vp.name}`, () => {
    test.beforeEach(async ({}, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop-1440', '本檔自帶 viewport，只在 desktop-1440 project 執行一次');
    });

    test('列表', async ({ browser }) => {
      test.setTimeout(120_000);
      const ctx = await ctxFor(browser, 'admin', vp);
      try {
        const page = await ctx.newPage();
        const errors = track(page);
        await openListAt(page, M4B_MONTH.detail);
        await checkPage(page, vp, 'list', errors);
      } finally {
        await ctx.close();
      }
    });

    test('新增巡店編輯頁（提交鈕固定在底部）', async ({ browser }) => {
      test.setTimeout(120_000);
      const ctx = await ctxFor(browser, 'admin', vp);
      try {
        const page = await ctx.newPage();
        const errors = track(page);
        await openNativeNew(page);
        await settle(page);
        if (vp.mobile) {
          // 還沒捲動：提交巡店與儲存草稿按鈕都要完整落在可視範圍內
          for (const name of ['提交巡店', '儲存草稿']) {
            const box = await work(page).getByRole('button', { name }).boundingBox();
            expect(box, `${name} 找不到`).not.toBeNull();
            expect(box!.y, `${name} 上緣`).toBeGreaterThanOrEqual(0);
            expect(box!.y + box!.height, `${name} 下緣超出畫面（${box!.y + box!.height} > ${vp.height}）`).toBeLessThanOrEqual(vp.height + 1);
            expect(box!.x + box!.width, `${name} 右緣超出畫面`).toBeLessThanOrEqual(vp.width + 1);
          }
        }
        await checkPage(page, vp, 'editor', errors);
      } finally {
        await ctx.close();
      }
    });

    test('已完成巡店明細', async ({ browser }) => {
      test.setTimeout(120_000);
      const ctx = await ctxFor(browser, 'admin', vp);
      try {
        const page = await ctx.newPage();
        const errors = track(page);
        await openListAt(page, M4B_MONTH.detail, 'ZT01');
        await work(page).locator('tbody tr').filter({ hasText: zhDate(DETAIL_DATE) }).first().getByRole('button', { name: '查看明細' }).click();
        await expect(work(page).getByRole('heading', { name: '巡店紀錄明細' })).toBeVisible();
        await checkPage(page, vp, 'detail', errors);
      } finally {
        await ctx.close();
      }
    });

    test('比較頁（含比較結果）', async ({ browser }) => {
      test.setTimeout(120_000);
      const ctx = await ctxFor(browser, 'ops_manager', vp);
      try {
        const page = await ctx.newPage();
        const errors = track(page);
        await openFromMenu(page, '巡店比較');
        const storeSelect = work(page).getByLabel('比較門市');
        const zt04 = storeSelect.locator('option', { hasText: 'ZT04' });
        await expect(zt04).toHaveCount(1);
        await storeSelect.selectOption((await zt04.getAttribute('value'))!);
        await expect(work(page).getByLabel('督導巡店')).not.toHaveValue('');
        await expect(work(page).getByLabel('經理巡店')).not.toHaveValue('');
        await work(page).getByRole('button', { name: '開始比較' }).click();
        await expect(work(page).locator('tr[data-status="both_different"]').first()).toBeVisible();
        await checkPage(page, vp, 'compare', errors);
      } finally {
        await ctx.close();
      }
    });
  });
}
