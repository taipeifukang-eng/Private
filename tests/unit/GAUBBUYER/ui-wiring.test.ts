import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// ga-ub-buyer-split：前端接線靜態檢查（testid 與關鍵行為不被改掉；教學重拍與 e2e 依賴這些 testid）。
const ROOT = path.resolve(__dirname, '..', '..', '..');
const V = path.join(ROOT, 'vue-workspace', 'src');
const read = (...p: string[]) => fs.readFileSync(path.join(V, ...p), 'utf8').replace(/\r\n/g, '\n');

describe('建立水電請款單頁（PaymentRequestUtility）', () => {
  const s = read('components', 'ga', 'PaymentRequestUtility.vue');
  it('改呼叫 utility-batch、不再送買受人、不再顯示買受人下拉', () => {
    expect(s).toContain('general-affairs/payment-requests/utility-batch');
    expect(s).not.toContain('source: "UTILITY"');
    expect(s).toContain(':show-buyer="false"');
    expect(s).not.toContain('out.buyer_company_id');
    expect(s).not.toMatch(/<select[^>]*pu-buyer/);
  });
  it('分組預覽、候選帳單買受人欄、批次結果、同批拆單連結', () => {
    expect(s).toContain('<UtilitySplitPreview');
    expect(s).toContain('data-testid="pu-bill-buyer"');
    expect(s).toContain('data-label="買受人"');
    expect(s).toContain('data-testid="pu-batch-list"');
    expect(s).toContain('data-testid="pu-batch-open"');
    expect(s).toContain('data-testid="pu-siblings"');
    expect(s).toContain('data-testid="pu-buyer-text"');
    expect(s).toContain('建立 ${splitGroups.length} 張草稿');
  });
  it('既有 e2e 依賴的 testid 不變', () => {
    for (const id of ['pu-save', 'pu-count', 'pu-grand', 'pu-vendor', 'pu-month', 'pu-bill', 'pu-bill-check', 'pu-reason']) expect(s, id).toContain(`data-testid="${id}"`);
  });
  it('PayeeBuyerFields：showBuyer 預設 true（其他頁不變），水電頁關閉', () => {
    const p = read('components', 'ga', 'PayeeBuyerFields.vue');
    expect(p).toContain('showPayee: true, showBuyer: true');
    expect(p).toContain('v-if="showBuyer !== false"');
  });
});

describe('分組預覽元件', () => {
  const s = read('components', 'ga', 'UtilitySplitPreview.vue');
  it('有 testid、單組只顯示買受人、多組顯示文字與清單、手機單欄', () => {
    for (const id of ['pu-split-preview', 'pu-split-single', 'pu-split-text', 'pu-split-groups', 'pu-split-group', 'pu-split-note']) expect(s, id).toContain(`data-testid="${id}"`);
    expect(s).toContain('splitPreviewText');
    expect(s).toContain('SPLIT_SHARED_NOTE');
    expect(s).toContain('@media (max-width: 700px)');
  });
});

describe('帳單表單（UtilityBillForm）', () => {
  const s = read('components', 'ga', 'UtilityBillForm.vue');
  it('買受人下拉、來源提示、加盟店提醒；自動帶入沿用手動不覆蓋機制', () => {
    for (const id of ['uf-buyer', 'uf-buyer-hint', 'uf-buyer-franchise-warn', 'uf-buyer-ident-mismatch', 'uf-buyer-use-store', 'uf-buyer-draft-note']) expect(s, id).toContain(`data-testid="${id}"`);
    expect(s).toContain('applyBaseBuyer');
    expect(s).toContain('applyIdentifierBuyer');
    expect(s).toContain('general-affairs/utility-bills/buyers');
    expect(s).toContain('general-affairs/buyer-companies/stores');
    expect(s).toContain('function pickBuyer() { buyerSource.value = "manual"; }');
    expect(s).toContain(":disabled=\"isLocked('buyer_company_id') || inDraftRequest\"");
    // 手動選的買受人不會被伺服端改掉：新增時沒有「沿用公司預設」的空白選項（只有舊的 NULL 帳單編輯、或沒有任何公司可選時才有）
    expect(s).toContain('<option v-if="showEmptyBuyer" value="">');
    expect(s).toContain('const showEmptyBuyer = computed(');
    // 加盟店提醒只在目前買受人是公司預設（或還沒選）時顯示
    expect(s).toContain('return !form.buyer_company_id || form.buyer_company_id === (defaultBuyer.value?.company_id ?? "");');
  });
  it('payloadFromForm 帶買受人；Bill 型別有買受人欄', () => {
    const lib = read('lib', 'ga-utility-bills.ts');
    expect(lib).toContain('buyer_company_id: f.buyer_company_id || null');
    expect(lib).toContain('buyer_name?: string | null');
  });
});

describe('請款設定：適用門市', () => {
  const settings = read('components', 'ga', 'PaymentSettingsDialog.vue');
  const dlg = read('components', 'ga', 'BuyerStoreMapDialog.vue');
  it('每家啟用公司有「適用門市（N 間）」按鈕，並提醒加盟店尚未設定', () => {
    expect(settings).toContain('data-testid="ps-company-stores"');
    expect(settings).toContain('data-testid="ps-unmapped-note"');
    expect(settings).toContain('import BuyerStoreMapDialog');
    // 統編查核那批的檢查碼與 TaxRegistryHint 不能被拿掉
    expect(settings).toContain('buyerTaxBlocked');
    expect(settings).toContain('TaxRegistryHint');
  });
  it('門市對應視窗：搜尋、勾選、加盟標籤、搬移確認、版本、歷史帳單改買受人（預設勾選、可試算）', () => {
    for (const id of ['bsm-dialog', 'bsm-search', 'bsm-row', 'bsm-check', 'bsm-save', 'bsm-move-confirm', 'bsm-move-ok', 'bsm-reapply', 'bsm-reapply-dry', 'bsm-reapply-ok', 'bsm-unmapped-warn', 'bsm-franchise', 'bsm-readonly', 'bsm-reapply-scope', 'bsm-reapply-from', 'bsm-big-confirm', 'bsm-big-ok', 'bsm-big-skip', 'bsm-reapply-noperm']) expect(dlg, id).toContain(`data-testid="${id}"`);
    expect(dlg).toContain('const reapply = ref(true)');
    // 沒有水電管理權限（canReapply 為 false）時不顯示一併修改與試算；預設只處理這次新加入的門市；試算不要求先儲存
    expect(dlg).toContain('v-if="canReapply" class="bsm-reapply"');
    expect(dlg).toContain('const scope = ref<"added" | "all">("added")');
    expect(dlg).toContain('REAPPLY_BIG_COUNT');
    expect(dlg).toContain('STORE_ALREADY_MAPPED');
    expect(dlg).toContain('expected_version: version.value');
    expect(dlg).toContain('confirm_move: confirmMove');
    expect(dlg).toContain('general-affairs/buyer-companies/stores/reapply');
    expect(dlg).toContain('@media (max-width: 700px)');
  });
});

describe('費用報表與列表', () => {
  it('報表篩選：買受人與排除加盟店；Excel 帶篩選說明與檔名後綴', () => {
    const s = read('pages', 'ga', 'UtilityBillsReport.vue');
    expect(s).toContain('data-testid="rp-buyer"');
    expect(s).toContain('data-testid="rp-exclude-franchise"');
    expect(s).toContain('data-testid="rp-filter-note"');
    expect(s).toContain('buyer_company_id');
    expect(s).toContain('exclude_franchise');
    expect(s).toContain('reportFileSuffix');
    expect(s).toContain('appendFilterNote');
  });
  it('帳單列表與詳情顯示買受人', () => {
    expect(read('pages', 'ga', 'UtilityBills.vue')).toContain('data-testid="ub-buyer"');
    expect(read('components', 'ga', 'UtilityBillDetail.vue')).toContain('data-testid="bd-buyer"');
  });
});
