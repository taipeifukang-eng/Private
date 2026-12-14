import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 第二批 F 組畫面原始碼檢查（不啟動瀏覽器）：金額與廠商只在金額權限的條件內渲染、請款第三來源接上、急迫程度選項依身分、桌機與手機（390）都有排版規則。
const root = path.resolve(__dirname, '..', '..', '..');
const src = (p: string) => fs.readFileSync(path.join(root, 'vue-workspace/src', p), 'utf8').replace(/\r/g, '');
const board = src('components/ga/WorkOrderBoard.vue');
const detail = src('components/ga/WorkOrderDetail.vue');
const panel = src('components/ga/WorkOrderCostPanel.vue');
const sched = src('components/ga/WorkOrderSchedule.vue');
const pay = src('components/ga/WorkOrderPaymentEdit.vue');
const edit = src('pages/ga/PaymentRequestEdit.vue');
const list = src('pages/ga/PaymentRequests.vue');
const hist = src('pages/ga/AssetMaintenanceHistory.vue');
const report = src('pages/ga/ReportCreate.vue');
const create = src('components/ga/WorkOrderCreate.vue');
const print = src('pages/ga/PaymentRequestPrint.vue');

describe('GAP1F 畫面原始碼', () => {
  it('工單列表：金額、待補金額、請款燈號只在有金額權限時渲染；緊急置頂、逾期標紅、預計完工日', () => {
    expect(board).toContain('const canCost = computed(() => !!perms.value?.cost?.canView)');
    for (const tid of ['wob-cost-missing-chip', 'wob-light', 'wob-cost-state']) {
      const line = board.split('\n').find((l) => l.includes(`data-testid="${tid}"`)) || '';
      expect(line, tid).toContain('canCost');
    }
    expect(board).toContain("data-testid=\"wob-paylight\"");
    expect(board).toMatch(/<label v-if="canCost">請款狀態/);
    expect(board).toMatch(/<label v-if="canCost" class="wob-check">/);
    expect(board).toContain('data-testid="wob-overdue-flag"');
    expect(board).toContain('data-testid="wob-expected"');
    expect(board).toContain("pin: pinned(r)");
    expect(board).toContain('overdue');
  });

  it('工單詳情：維修費用區塊與廠商只在資料庫標示 cost_side 時出現；排程區塊給總務端', () => {
    expect(detail).toContain('const costSide = computed(() => !!data.value?.cost_side)');
    expect(detail).toMatch(/<WorkOrderCostPanel v-if="costSide && cost"/);
    expect(detail).toMatch(/<div v-if="costSide"><dt>廠商<\/dt>/);
    expect(detail).toMatch(/<WorkOrderSchedule v-if="gaSide"/);
    expect(detail).not.toMatch(/<div v-if="gaSide"><dt>廠商/);
  });

  it('維修費用區塊：報價／實際分頁、含稅別、超報價原因、保固內預設 0、舊工單說明、領用料件不算金額、手機版排版', () => {
    for (const t of ['woc-tab-quote', 'woc-tab-actual', 'woc-mode', 'woc-over-field', 'woc-charge', 'woc-legacy', 'woc-no-cost', 'woc-warranty']) expect(panel, t).toContain(`data-testid="${t}"`);
    expect(panel).toContain('領用庫存料件不算維修金額');
    expect(panel).toContain('LEGACY_LOCK_HINT');
    expect(panel).toContain('WARRANTY_FREE_HINT');
    expect(panel).toContain('OVER_QUOTE_HINT');
    expect(panel).toMatch(/@media \(max-width: 700px\)/);
    expect(panel).toContain('無法判斷'); // 保固三態說明，不寫已過保
    expect(panel).toContain('不是已過保');
  });

  it('急迫程度：門市只給一般／緊急、緊急必填原因；總務端四級；排程區塊有預計完工日與逾期提示', () => {
    expect(report).toContain('allowedPriorities(anyStore.value)');
    expect(report).toContain('data-testid="f-urgent-reason"');
    expect(report).toContain("payload.urgent_reason = f.urgentReason.trim()");
    expect(create).toContain('allowedPriorities(allStores)');
    expect(sched).toContain('ALL_PRIORITIES');
    expect(sched).toContain('data-testid="wos-date"');
    expect(sched).toContain('data-testid="wos-late"');
  });

  it('請款第三來源：新增按鈕與來源篩選、請款頁只做來源切換、獨立元件含預覽分組與六狀態動作', () => {
    expect(list).toContain('data-testid="new-pr-wo"');
    expect(list).toContain("source: \"WORK_ORDER\"");
    expect(list).toContain("r.source === 'WORK_ORDER'");
    expect(edit).toContain('<WorkOrderPaymentEdit v-else-if="isWorkOrder" :tab="tab" />');
    expect(edit).toContain('loadedWorkOrder');
    for (const t of ['wp-pick', 'wp-preview', 'wp-create', 'wp-group', 'wp-refresh', 'wp-masked']) expect(pay, t).toContain(`data-testid="${t}"`);
    expect(pay).toContain(":data-testid=\"'wp-act-' + a\""); // 六狀態動作鈕（送簽、送財會、退回補件、補完送回、標已付款、作廢）
    expect(pay).toContain('general-affairs/work-order-costs/payment-preview');
    expect(pay).toContain('general-affairs/work-order-costs/payment-create');
    expect(pay).not.toMatch(/'(DRAFT|PENDING_SIGN|SENT_TO_FINANCE|RETURNED|PAID|VOID)'/); // 狀態一律用規則檔常數，不寫字面值
    expect(pay).toMatch(/@media \(max-width: 700px\)/);
    expect(print).toContain('data-testid="pp-wo-masked"');
  });

  it('設備維修履歷：累計維修金額只在有金額權限時顯示', () => {
    expect(hist).toContain('seeCost');
    expect(hist).toMatch(/<span v-if="seeCost" data-testid="ah-cumulative">/);
    expect(hist).toContain('不含報價與領用料件');
  });
});
