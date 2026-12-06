// 頁面註冊表的「純資料」部分（標題、所需權限、預設門市）。
// 不 import 任何 .vue，讓 Vitest 能直接測試；元件對照放在 workspace-pages.ts。
// 以 Record<WorkTabKind, ...> 強制每個 kind 都要有登錄，漏登錄會在 vue-tsc 失敗。
import type { WorkTabKind } from "../../lib/workspace/page-kinds";
import type { Session } from "./stores";

export type CapabilityKey = keyof Session["capabilities"];
export type Capabilities = Partial<Record<CapabilityKey, boolean>>;

export type PageMeta = {
  /** 頁籤預設標題。 */
  title: string;
  /** 具備其中任一 capability 即可使用（OR）。 */
  permission: readonly CapabilityKey[];
  /** 新開此頁時是否帶入「新頁預設門市」。 */
  usesDefaultStore?: true;
};

const meta = (
  title: string,
  permission: readonly CapabilityKey[],
  usesDefaultStore?: true,
): PageMeta => (usesDefaultStore ? { title, permission, usesDefaultStore } : { title, permission });

export const WORKSPACE_PAGE_META: Record<WorkTabKind, PageMeta> = {
  transfers: meta("調店申請", ["transfers"]),
  "movement-management": meta("人員異動管理", ["movementDraft", "movementHistory", "transfers"]),
  "movement-draft": meta("批次異動驗證", ["movementDraft"]),
  "movement-history": meta("人員異動紀錄", ["movementHistory"]),
  employees: meta("員工管理", ["employees"]),
  "employee-history": meta("員工異動歷程", ["employees"]),
  "employee-create": meta("新增員工", ["employeeCreate"]),
  "employee-birthdays": meta("員工生日匯入", ["employeeBirthdays"]),
  "employee-import": meta("批次匯入員工", ["employeeImport"]),
  departments: meta("部門管理", ["departments"]),
  "department-detail": meta("部門工作頁", ["departments"]),
  "department-work-editor": meta("工作職掌", ["departments"]),
  organization: meta("公司組織", ["organization"]),
  // M5 W23／W24：年度行事曆，所有登入者都能看（Q17）；編輯與 Google 同步另有三個獨立權限。
  calendar: meta("年度行事曆", ["calendar"]),
  "organization-editor": meta("組織單位", ["organization"]),
  "store-map": meta("門市整合地圖", ["storeMap"]),
  "store-promotions": meta("批次升遷", ["storeManagement"]),
  "store-personnel": meta("門市員工主檔", ["storeManagement"]),
  "store-personnel-history": meta("員工歷程", ["storeManagement"]),
  "store-employees": meta("門市員工", ["storeManagement"]),
  stores: meta("門市管理", ["storeManagement"]),
  "store-editor": meta("門市資料", ["storeManagement"]),
  "store-relocation": meta("門市搬遷沿革", ["storeManagement"]),
  "store-history-editor": meta("補建歷史沿革", ["storeManagement"]),
  supervisors: meta("經理／督導管理", ["supervisors"]),
  "supervisor-edit": meta("管理門市指派", ["supervisors"]),
  "store-managers": meta("店長指派", ["storeManagers"]),
  "store-manager-edit": meta("編輯店長指派", ["storeManagers"]),
  "task-copy": meta("複製範本", ["taskManagement"]),
  "task-assign": meta("派發任務", ["taskManagement"]),
  "task-template-editor": meta("任務範本", ["taskManagement"]),
  "task-management": meta("任務管理", ["taskManagement"]),
  "task-management-detail": meta("任務管理明細", ["taskManagement"]),
  "task-archive": meta("已封存任務", ["taskArchive"]),
  "task-archive-detail": meta("封存任務紀錄", ["taskArchive"]),
  "my-tasks": meta("我的任務", ["tasks"]),
  dashboard: meta("儀表板", ["dashboard"]),
  "task-runner": meta("任務內容", ["tasks"]),
  "inspection-print": meta("巡店列印預覽", ["inspections"]),
  "inspection-settings": meta("巡店範本設定", ["inspectionSettings"]),
  "inspection-setting-edit": meta("編輯巡店設定", ["inspectionSettings"]),
  improvements: meta("待改善追蹤", ["improvements"], true),
  "improvement-detail": meta("改善回報", ["improvements"]),
  "inspection-compare": meta("巡店比較", ["compareInspections"], true),
  "inspection-editor": meta("新增巡店", ["createInspections", "inspections"]),
  "inspection-detail": meta("巡店紀錄明細", ["inspections"]),
  "campaign-schedule": meta("活動門市排程", ["campaigns"]),
  inspections: meta("巡店列表", ["inspections"], true),
  campaigns: meta("活動管理", ["campaigns"]),
  // M5 W20：活動檢視獨立入口（舊 /activity-management、/activity-view/[id]）；入口條件與舊版相同（canEnterCampaignView）。
  "activity-view": meta("活動檢視", ["campaignView"]),
  "activity-view-detail": meta("活動排程檢視", ["campaignView"]),
  // 新增活動；帶 recordId 開啟時標題改為「編輯活動」，見 pageTitle()。
  "campaign-edit": meta("新增活動", ["campaigns"]),
  monthly: meta("每月人員狀態", ["monthly"], true),
  "monthly-edit": meta("人員明細", ["monthly"]),
  "monthly-export": meta("資料匯出", ["monthlyExport"]),
  // W04：登入即可看（session 對所有已登入者回傳 monthlyRelease: true）。
  "monthly-release": meta("每月版更內容", ["monthlyRelease"]),
  performance: meta("業績管理", ["performance"], true),
  "performance-edit": meta("編輯業績", ["performance"]),
  "performance-thresholds": meta("獎金閾值", ["performance"]),
  "performance-prescription": meta("處方箋報表", ["performance"]),
  "performance-bonus": meta("每月獎金", ["performance"]),
  inventory: meta("盤點管理", ["inventory"], true),
  "employee-purchases": meta("員工購物管理", ["employeePurchases"]),
  pharmacists: meta("藥師管理", ["pharmacists"]),
  relationships: meta("關係會員", ["relationships"]),
  "products-master": meta("商品主檔", ["productsMaster"]),
  merchandise: meta("商品部缺貨回報", ["stockout"]),
  "supervisor-log": meta("督導管理日誌", ["supervisorLog"]),
  "clinic-selfpay": meta("診所自費藥毛利計算", ["clinicSelfpay"]),
  roles: meta("角色權限管理", ["roles"]),
  "page-fallbacks": meta("頁面回舊版設定", ["pageFallbackAdmin"]), // M9 N2：只有系統管理員
  users: meta("使用者管理", ["users"]),
  // M7/M8 第 1 批（G01-G05）：總務服務中心外殼與資產主檔頁；進頁前先依 capability 擋下並說明。
  "ga-center": meta("總務服務中心", ["gaCenter"]),
  "ga-equipment-categories": meta("設備分類", ["gaEquipmentCategories"]),
  "ga-facility-categories": meta("設施分類", ["gaFacilityCategories"]),
  "ga-part-categories": meta("料件分類", ["gaPartCategories"]),
  "ga-parts": meta("料件列表", ["gaParts"]),
  "ga-part-create": meta("新增料件", ["gaPartCreate"]),
  "ga-part-compat": meta("適用料件設定", ["gaPartCompat"]),
  "ga-equipment-templates": meta("公司設備型號", ["gaEquipmentTemplates"]),
  "ga-facility-templates": meta("公司設施架型", ["gaFacilityTemplates"]),
  "ga-equipment": meta("設備清冊", ["gaEquipment"]),
  "ga-equipment-create": meta("新增設備", ["gaEquipmentCreate"]),
  "ga-facilities": meta("設施清冊", ["gaFacilities"]),
  "ga-facility-create": meta("新增設施", ["gaFacilityCreate"]),
  "ga-equipment-warranties": meta("設備保固管理", ["gaEquipmentWarranties"]),
  "ga-facility-warranties": meta("設施保固管理", ["gaFacilityWarranties"]),
  "ga-equipment-history": meta("設備維修紀錄", ["gaEquipmentHistory"]),
  "ga-facility-history": meta("設施維修紀錄", ["gaFacilityHistory"]),
  "ga-onboarding-tasks": meta("貼標待辦", ["gaOnboardingTasks"]),
  "ga-onboarding-review": meta("貼標複核", ["gaOnboardingReview"]),
  "ga-equipment-labels": meta("設備 QR 標籤列印", ["gaEquipmentLabels"]),
  "ga-facility-labels": meta("設施 QR 標籤列印", ["gaFacilityLabels"]),
  // 掃描頁：登入者皆可進（資料範圍與無權限說明由 API 判斷）。
  "ga-asset-scan": meta("資產掃描", ["monthlyRelease"]),
  "ga-transfers": meta("設備轉移單", ["gaTransfers"]),
  "ga-equipment-scraps": meta("設備報廢", ["gaEquipmentScraps"]),
  "ga-onboarding-progress": meta("上線貼標進度", ["gaOnboardingProgress"]),
  "ga-asset-import": meta("設施 Excel 匯入（暫時）", ["gaAssetImport"]),
  "ga-inventory-locations": meta("庫存位置與料件設定", ["gaInventoryLocations"]),
  "ga-inventory": meta("庫存餘額與流水", ["gaInventory"]),
  "ga-inventory-transfers": meta("庫存調撥與收貨", ["gaInventoryTransfers"]),
  "ga-report-create": meta("新增需求", ["gaReportCreate"]),
  "ga-my-reports": meta("我的追蹤", ["gaMyReports"]),
  "ga-requests": meta("總務需求工作台", ["gaRequests"]),
  "ga-part-fulfillments": meta("料件處理中心", ["gaPartFulfillments"]),
  "ga-purchase-orders": meta("採購單", ["gaPurchaseOrders"]),
  "ga-purchase-order-edit": meta("採購單編輯", ["gaPurchaseOrders"]),
  "ga-purchase-approvals": meta("待簽核採購單", ["gaPurchaseApprovals"]),
  "ga-item-master": meta("商品主檔設定", ["gaItemMaster"]),
  "ga-property-opening": meta("期初建檔", ["gaPropertyRegister"]),
  "ga-property-confirm": meta("建檔確認", ["gaPropertyRegister"]),
  "ga-property-catalog": meta("財產目錄", ["gaPropertyCatalog"]),
  "ga-stocktake-plans": meta("盤點計畫", ["gaStocktake"]),
  "ga-stocktake-detail": meta("盤點計畫內容", ["gaStocktake"]),
  "ga-stocktake-count": meta("掃描初盤", ["gaStocktakeCount"]),
  "ga-handovers": meta("店長交接單", ["gaHandover"]),
  "ga-handover-detail": meta("交接單內容", ["gaHandover"]),
  "ga-handover-sign": meta("點收簽名", ["gaHandoverSign"]),
  "ga-custody-handovers": meta("人員設備交接單", ["gaHandoverRead"]),
  "ga-custody-holding": meta("總務暫管清單", ["gaHandoverRead"]),
  // 第 5 批 G18／G19：工單中心與跨部門維修頁（總務組）。
  "ga-work-orders": meta("工單中心", ["gaWorkOrders"]),
  "cross-dept-maintenance": meta("總務組維修", ["gaCrossDeptMaintenance"]),
  // 第 6 批 G20／G21：廠商資料、服務分類、服務區域。
  "ga-vendors": meta("廠商資料", ["gaVendors"]),
  "ga-vendor-categories": meta("服務分類", ["gaVendorCategories"]),
  "ga-vendor-regions": meta("服務區域", ["gaVendorRegions"]),
  "ga-vendor-stats": meta("合作紀錄", ["gaVendorStats"]),
  "ga-purchase-analysis": meta("採購分析", ["gaPurchaseAnalysis"]),
  // 第 6 批 G23：水電網費。
  "ga-utility-bills": meta("水電電話網路費", ["gaUtilityBills"]),
  "ga-utility-bills-report": meta("費用報表", ["gaUtilityBills"]),
  // 第 4.5 批：進貨發票。
  "ga-purchase-invoices": meta("進貨發票", ["gaPurchaseInvoices"]),
  "ga-purchase-invoice-edit": meta("發票編輯", ["gaPurchaseInvoices"]),
  "ga-payment-requests": meta("請款單", ["gaPaymentRequests"]),
  "ga-payment-request-edit": meta("請款單內容", ["gaPaymentRequests"]),
  "ga-payment-request-print": meta("請款單列印", ["gaPaymentRequests"]),
};

export function pageTitle(kind: WorkTabKind, recordId?: string): string {
  if (kind === "campaign-edit" && recordId) return "編輯活動";
  return WORKSPACE_PAGE_META[kind].title;
}

export function pageUsesDefaultStore(kind: WorkTabKind): boolean {
  return WORKSPACE_PAGE_META[kind].usesDefaultStore === true;
}

/** 與重構前 App.vue allowed() 完全相同的語意：工作階段過期或尚未登入一律不可用。 */
export function isPageAllowed(
  kind: WorkTabKind,
  capabilities: Capabilities | undefined | null,
  expired = false,
): boolean {
  if (expired || !capabilities) return false;
  return WORKSPACE_PAGE_META[kind].permission.some((key) => !!capabilities[key]);
}
