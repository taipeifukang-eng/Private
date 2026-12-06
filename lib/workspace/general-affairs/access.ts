// 總務（M7/M8）權限與導覽旗標：純函式，Next 端（session、navigation、API）與單元測試共用。
// 語意（approvals：以正式區 has_permission 為準）：
//   - 導覽與頁面可見（capabilities）：用 has()，含應用層管理員後備（舊版 Navbar 的 isAdminLike），所以舊式管理員帳號「看得到入口」。
//   - API 真正放行：用資料庫語意（permissions 集合，不含管理員後備），因為資料庫 RLS／函式本來就沒有管理員繞過；
//     沒掛管理員角色的舊式管理員會維持「導覽看得到、實際被擋」，並收到白話 403 說明（而不是一份空清單）。
import {
  GA_MAINTENANCE_MODULE_CODES,
  GA_WORK_ORDER_MODULE_CODES,
} from "../../general-affairs/maintenance-permissions";

export const GA = {
  serviceAccess: "general_affairs.service_center.access",
  equipmentCategoryView: "general_affairs.equipment_category.view",
  equipmentCategoryManage: "general_affairs.equipment_category.manage",
  facilityCategoryView: "general_affairs.facility_category.view",
  facilityCategoryManage: "general_affairs.facility_category.manage",
  partCategoryView: "general_affairs.part_category.view",
  partCategoryManage: "general_affairs.part_category.manage",
  partView: "general_affairs.part.view",
  partManage: "general_affairs.part.manage",
  equipmentTemplateView: "general_affairs.equipment_template.view",
  equipmentTemplateManage: "general_affairs.equipment_template.manage",
  equipmentView: "general_affairs.equipment.view",
  equipmentManage: "general_affairs.equipment.manage",
  facilityView: "general_affairs.facility.view",
  facilityManage: "general_affairs.facility.manage",
  utilityBillView: "general_affairs.utility_bill.view",
  utilityBillManage: "general_affairs.utility_bill.manage",
  /** ga-s2 F4：設備報廢確認（確認／駁回報廢單；不可確認自己提出或最後送出的單，管理員也不例外）。 */
  scrapApprove: "general_affairs.equipment_scrap.approve",
  /** 商品主檔與財產編號（2026-12-04 規格第 8 節）：品類／品號主檔。 */
  itemMasterView: "general_affairs.item_master.view",
  itemMasterManage: "general_affairs.item_master.manage",
  /** 財產目錄（會計）、期初建檔／建檔確認／改判斷。 */
  propertyView: "general_affairs.property.view",
  propertyManage: "general_affairs.property.manage",
  /** 盤點：查看／管理（建計畫、複盤、處理差異）／初盤（掃 QR）／核准差異。 */
  stocktakeView: "general_affairs.stocktake.view",
  stocktakeManage: "general_affairs.stocktake.manage",
  stocktakeCount: "general_affairs.stocktake.count",
  stocktakeApprove: "general_affairs.stocktake.approve",
  /** 交接：總務建單與結案／店長點收簽名；人資在異動、離職畫面看保管設備。 */
  handoverView: "general_affairs.handover.view",
  handoverManage: "general_affairs.handover.manage",
  handoverSign: "general_affairs.handover.sign",
  custodyView: "general_affairs.custody.view",
} as const;

/** 2026-12-04 商品主檔與財產編號的新權限碼（規格第 8 節），權限勾選頁與角色說明用同一份。 */
export const GA_ITEM_MASTER_CODES: readonly string[] = [
  GA.itemMasterView, GA.itemMasterManage, GA.propertyView, GA.propertyManage,
  GA.stocktakeView, GA.stocktakeManage, GA.stocktakeCount, GA.stocktakeApprove,
  GA.handoverManage, GA.handoverSign, GA.custodyView,
];

/** 2026-12-06 新增的「交接唯讀」權限（補丁 108）；不在 2026-12-04 那 11 個之內，另外列。 */
export const GA_HANDOVER_VIEW_CODES: readonly string[] = [GA.handoverView];

export type CategoryType = "equipment" | "facility" | "part";

export const CATEGORY_PERMISSIONS: Record<CategoryType, { view: string; manage: string }> = {
  equipment: { view: GA.equipmentCategoryView, manage: GA.equipmentCategoryManage },
  facility: { view: GA.facilityCategoryView, manage: GA.facilityCategoryManage },
  part: { view: GA.partCategoryView, manage: GA.partCategoryManage },
};

/** 服務中心首頁入口（與舊 Navbar 的 GA 首頁項目相同的條件，再加上店長與維修／工單／廠商類權限）。 */
export const GA_CENTER_CODES: readonly string[] = [
  GA.serviceAccess,
  "general_affairs.inventory_balance.view",
  "general_affairs.inventory_transaction.view",
  "general_affairs.inventory_transaction.manage",
  "general_affairs.inventory_transfer.view",
  "general_affairs.inventory_transfer.manage",
  GA.equipmentView,
  GA.equipmentManage,
  GA.facilityView,
  GA.facilityManage,
  GA.partView,
  GA.partManage,
  "general_affairs.vendor.view",
  "general_affairs.vendor.manage",
  GA.utilityBillView,
  GA.utilityBillManage,
  ...GA_MAINTENANCE_MODULE_CODES,
  ...GA_WORK_ORDER_MODULE_CODES,
  "general_affairs.service_category.view",
  "general_affairs.service_category.manage",
  "general_affairs.service_region.view",
  "general_affairs.service_region.manage",
  "general_affairs.cooperation_record.view",
  // 商品主檔、財產、盤點、交接（custody.view 是人資看保管設備，不算進服務中心入口）
  ...GA_ITEM_MASTER_CODES.filter((c) => c !== "general_affairs.custody.view"),
  GA.handoverView,
];

import { WO_OWN_CODES, WO_UPDATE_CODES, WO_VIEW_ALL_CODES } from "./work-order-rules";
const WO_ENTER_CODES = [...WO_VIEW_ALL_CODES, ...WO_UPDATE_CODES, ...WO_OWN_CODES] as const;

export type HasFn = (...codes: string[]) => boolean;

export type GaFlags = {
  gaCenter: boolean;
  gaEquipmentCategories: boolean;
  gaFacilityCategories: boolean;
  gaPartCategories: boolean;
  gaParts: boolean;
  gaPartCreate: boolean;
  gaPartCompat: boolean;
  gaEquipmentTemplates: boolean;
  gaFacilityTemplates: boolean;
  gaEquipment: boolean;
  gaEquipmentCreate: boolean;
  gaFacilities: boolean;
  gaFacilityCreate: boolean;
  gaEquipmentWarranties: boolean;
  gaFacilityWarranties: boolean;
  gaEquipmentHistory: boolean;
  gaFacilityHistory: boolean;
  gaOnboardingTasks: boolean;
  gaOnboardingReview: boolean;
  gaEquipmentLabels: boolean;
  gaFacilityLabels: boolean;
  gaTransfers: boolean;
  gaOnboardingProgress: boolean;
  gaAssetImport: boolean;
  gaInventoryLocations: boolean;
  gaInventory: boolean;
  gaInventoryTransfers: boolean;
  gaReportCreate: boolean;
  gaMyReports: boolean;
  gaRequests: boolean;
  gaPartFulfillments: boolean;
  gaPurchaseOrders: boolean;
  gaPurchaseApprovals: boolean;
  /** 第 5 批 G18／G19：工單中心與跨部門維修頁（入口條件與工單 API 的 canEnter 相同）。 */
  gaWorkOrders: boolean;
  gaCrossDeptMaintenance: boolean;
  /** 第 6 批 G20／G21：廠商資料（含帳務機密）、服務分類、服務區域；入口條件與 API 相同（資料庫語意，管理員沒掛權限不顯示）。 */
  gaVendors: boolean;
  gaVendorCategories: boolean;
  gaVendorRegions: boolean;
  /** 廠商管理（新增、編輯、停用）：採購單頁的「新增供應商」連結只對有這個權限者顯示。 */
  gaVendorManage: boolean;
  /** 第 6 批 G22：合作紀錄（廠商績效，合作紀錄檢視）與採購分析（採購評估檢視／管理；不再因需求單權限放行）。 */
  gaVendorStats: boolean;
  gaPurchaseAnalysis: boolean;
  /** 第 6 批 G23：水電網費（帳單與報表同一組條件）；入口條件與 API 相同（資料庫語意）；管理權限才有新增、編輯、標記已繳、刪除。 */
  gaUtilityBills: boolean;
  gaUtilityBillManage: boolean;
  /** 第 4.5 批：進貨發票（請款檢視或管理）與請款管理（登錄憑證、新增發票）；入口條件與 API 相同（資料庫語意，管理員沒掛權限不顯示）。 */
  gaPurchaseInvoices: boolean;
  gaPaymentManage: boolean;
  /** 第 4.5 批：請款單（請款檢視或管理；資料庫語意）。 */
  gaPaymentRequests: boolean;
  /** ga-s2 F4：設備報廢單頁（總務、主管、門市名單成員各看各的分頁）、建立／修改／撤回／代回報（設備管理）、待我確認分頁（報廢確認，資料庫語意）。 */
  gaEquipmentScraps: boolean;
  gaEquipmentScrapManage: boolean;
  gaEquipmentScrapApprove: boolean;
  /** 商品主檔與財產編號（2026-12-04）：品類設定、期初建檔／建檔確認、財產目錄；入口條件與 API 相同（資料庫語意）。 */
  gaItemMaster: boolean;
  gaItemMasterManage: boolean;
  gaPropertyRegister: boolean;
  gaPropertyCatalog: boolean;
  /** 盤點：計畫與差異（查看／管理／核准任一）、管理、初盤（掃描）、核准。 */
  gaStocktake: boolean;
  gaStocktakeManage: boolean;
  gaStocktakeCount: boolean;
  gaStocktakeApprove: boolean;
  /** 交接：店長交接單列表與詳情（總務管理或店長簽收）、總務管理（建單、結案、人員設備交接、總務暫管）、店長簽收頁、人資看保管設備。 */
  gaHandover: boolean;
  gaHandoverManage: boolean;
  gaHandoverSign: boolean;
  gaCustodyView: boolean;
  gaHandoverRead: boolean;
};

export function isStoreManagerRole(roleCodes: { has(code: string): boolean }) {
  return roleCodes.has("store_manager") || roleCodes.has("store_manager_role");
}

/** 導覽／頁面可見旗標（has 含管理員後備）。 */
/** storeMember：名單內任何身分（store_managers）；只影響第 2 批的設備清冊與貼標待辦入口，第 1 批旗標維持只認角色代碼。 */
/** rosterMember：門市名單（store_managers）任何身分，G11 庫存位置唯讀入口用（C12：店長、督導、區經理）。 */
/** dbHas：資料庫語意（沒有管理員後備），採購單入口用——採購單 API 只認資料庫權限，管理員沒勾也會被 403，入口不能比 API 寬。預設同 has。 */
export function gaFlags(has: HasFn, storeManagerRole: boolean, storeMemberRaw = false, rosterMemberRaw = false, dbHas: HasFn = has): GaFlags {
  // 2026-12-01 入口總開關：店長角色、門市名單身分（店長、督導、區經理）的唯讀功能，都要有「進入總務服務中心」才放行；
  // 沒勾的人選單、頁面、API 一律看不到（角色權限頁的勾選才算數）。
  const centerSwitch = has(GA.serviceAccess);
  const storeManager = storeManagerRole && centerSwitch;
  const storeMember = storeMemberRaw && centerSwitch;
  const rosterMember = rosterMemberRaw && centerSwitch;
  return {
    // 門市名單身分（督導、區經理，不限店長）也進得了中心：只看得到自己門市的庫存總覽與調撥（唯讀），側欄只列旗標為 true 的項目（2026-11-11 驗收決定 A）。
    gaCenter: storeManager || rosterMember || has(...GA_CENTER_CODES),
    gaEquipmentCategories: has(GA.equipmentCategoryView, GA.equipmentCategoryManage),
    gaFacilityCategories: has(GA.facilityCategoryView, GA.facilityCategoryManage),
    gaPartCategories: has(GA.partCategoryView, GA.partCategoryManage),
    // 舊 Navbar 的料件列表：料件權限，或店長（canAccessGeneralAffairsParts）。
    gaParts: storeManager || has(GA.partView, GA.partManage),
    gaPartCreate: has(GA.partManage),
    gaPartCompat: has(GA.partManage),
    gaEquipmentTemplates: has(GA.equipmentTemplateView, GA.equipmentTemplateManage),
    // 設施架型的 API 只認設施查看／管理權限（店長不在內），入口條件對齊 API，避免進去才被擋。
    gaFacilityTemplates: has(GA.facilityView, GA.facilityManage),
    // 第 2 批：設備清冊（店長只看自己門市的基本欄位）、新增設備、建檔貼標待辦（店長與總務）與複核（管理權限）。
    gaEquipment: storeManager || storeMember || has(GA.equipmentView, GA.equipmentManage),
    gaEquipmentCreate: has(GA.equipmentManage),
    // 第 2 批 G08／G09：設施清冊與新增設施、設備／設施保固頁、維修紀錄（店長只看自己門市，範圍由資料庫函式判斷）。
    gaFacilities: storeManager || storeMember || has(GA.facilityView, GA.facilityManage),
    gaFacilityCreate: has(GA.facilityManage),
    gaEquipmentWarranties: has(GA.equipmentView, GA.equipmentManage),
    gaFacilityWarranties: has(GA.facilityView, GA.facilityManage),
    gaEquipmentHistory: storeManager || storeMember || has(GA.equipmentView, GA.equipmentManage),
    gaFacilityHistory: storeManager || storeMember || has(GA.facilityView, GA.facilityManage),
    gaOnboardingTasks: storeManager || storeMember || has(GA.equipmentView, GA.equipmentManage, GA.facilityView, GA.facilityManage),
    gaOnboardingReview: has(GA.equipmentManage, GA.facilityManage),
    // G10 QR 標籤列印：設備／設施查看或管理（店長不能列印）。
    gaEquipmentLabels: has(GA.equipmentView, GA.equipmentManage),
    gaFacilityLabels: has(GA.facilityView, GA.facilityManage),
    // Q28 轉移單：總務（設備或設施管理）發起與取消；店長確認交出／收到。純查看權限者不給入口（API 的讀取範圍另由資料庫列級權限限制）。
    gaTransfers: storeManager || storeMember || has(GA.equipmentManage, GA.facilityManage),
    // Q29 上線貼標進度（總務看全部門市、店長只看自己門市）與 Excel 匯入（設備或設施管理）。
    gaOnboardingProgress: storeManager || storeMember || has(GA.equipmentView, GA.equipmentManage, GA.facilityView, GA.facilityManage),
    gaAssetImport: has(GA.equipmentManage, GA.facilityManage),
    // 第 3 批 G11 庫存位置與料件設定：位置查看／管理權限，或門市名單任何身分（唯讀，內部欄位由伺服端遮蔽）。
    gaInventoryLocations: rosterMember || has("general_affairs.inventory_location.view", "general_affairs.inventory_location.manage"),
    // 第 3 批 G12 庫存餘額、流水、過帳、持有狀態：餘額／流水查看或交易管理，或門市名單任何身分（唯讀）。
    gaInventory: rosterMember || has("general_affairs.inventory_balance.view", "general_affairs.inventory_transaction.view", "general_affairs.inventory_transaction.manage"),
    // 第 3 批 G13 庫存調撥單：調撥／流水查看或管理、餘額查看（舊版 API 讀取條件），或門市名單任何身分（唯讀；可見範圍由資料庫列級權限決定）。
    // 第 4 批 G14 至 G17：回報建立（需求單建立）、我的追蹤（查看自己門市／全部／管理）、需求單工作台（查看全部或管理）、料件處理中心（查看或管理）。
    gaReportCreate: has("general_affairs.request.create"),
    gaMyReports: has("general_affairs.request.view_own_store", "general_affairs.request.view_all", "general_affairs.request.manage"),
    gaRequests: has("general_affairs.request.view_all", "general_affairs.request.manage"),
    gaPartFulfillments: has("general_affairs.part_fulfillment.view", "general_affairs.part_fulfillment.manage"),
    // 第 4 批 G25：採購單（採購評估檢視／管理，或採購核准）與待簽核清單（只有採購核准）。
    gaPurchaseOrders: dbHas("general_affairs.purchase_review.view", "general_affairs.purchase_review.manage", "general_affairs.purchase_order.approve"),
    gaPurchaseApprovals: dbHas("general_affairs.purchase_order.approve"),
    // 第 5 批 G18／G19：看工單（全部、自己門市、回報權限）或更新；兩頁共用同一組條件（Q19：跨部門頁也認新總務權限）。
    gaWorkOrders: has(...WO_ENTER_CODES),
    gaCrossDeptMaintenance: has(...WO_ENTER_CODES),
    // 第 6 批：廠商頁需廠商檢視／管理；分類與區域頁需各自的檢視／管理（持廠商權限者只能在廠商表單下拉唯讀使用，不進分類區域頁）。
    gaVendors: dbHas("general_affairs.vendor.view", "general_affairs.vendor.manage"),
    gaVendorCategories: dbHas("general_affairs.service_category.view", "general_affairs.service_category.manage"),
    gaVendorRegions: dbHas("general_affairs.service_region.view", "general_affairs.service_region.manage"),
    gaVendorManage: dbHas("general_affairs.vendor.manage"),
    gaVendorStats: dbHas("general_affairs.cooperation_record.view"),
    gaPurchaseAnalysis: dbHas("general_affairs.purchase_review.view", "general_affairs.purchase_review.manage"),
    gaUtilityBills: dbHas("general_affairs.utility_bill.view", "general_affairs.utility_bill.manage"),
    gaUtilityBillManage: dbHas("general_affairs.utility_bill.manage"),
    gaPurchaseInvoices: dbHas("general_affairs.purchase_payment.view", "general_affairs.purchase_payment.manage"),
    gaPaymentManage: dbHas("general_affairs.purchase_payment.manage"),
    gaPaymentRequests: dbHas("general_affairs.purchase_payment.view", "general_affairs.purchase_payment.manage"),
    gaEquipmentScraps: storeManager || storeMember || has(GA.equipmentView, GA.equipmentManage) || dbHas(GA.scrapApprove),
    gaEquipmentScrapManage: has(GA.equipmentManage),
    gaEquipmentScrapApprove: dbHas(GA.scrapApprove),
    gaItemMaster: dbHas(GA.itemMasterView, GA.itemMasterManage),
    gaItemMasterManage: dbHas(GA.itemMasterManage),
    gaPropertyRegister: dbHas(GA.propertyManage),
    gaPropertyCatalog: dbHas(GA.propertyView, GA.propertyManage),
    gaStocktake: dbHas(GA.stocktakeView, GA.stocktakeManage, GA.stocktakeApprove),
    gaStocktakeManage: dbHas(GA.stocktakeManage),
    gaStocktakeCount: dbHas(GA.stocktakeCount),
    gaStocktakeApprove: dbHas(GA.stocktakeApprove),
    gaHandover: dbHas(GA.handoverView, GA.handoverManage, GA.handoverSign),
    gaHandoverRead: dbHas(GA.handoverView, GA.handoverManage),
    gaHandoverManage: dbHas(GA.handoverManage),
    gaHandoverSign: dbHas(GA.handoverSign),
    gaCustodyView: dbHas(GA.custodyView),
    gaInventoryTransfers: rosterMember || has("general_affairs.inventory_transfer.view", "general_affairs.inventory_transfer.manage", "general_affairs.inventory_transaction.view", "general_affairs.inventory_transaction.manage", "general_affairs.inventory_balance.view"),
  };
}

/** 資料庫語意判斷：permissions 集合（沒有管理員後備）。 */
export function dbCan(permissions: { has(code: string): boolean }, ...codes: string[]) {
  return codes.some((c) => permissions.has(c));
}

export function categoryPermissions(type: CategoryType, permissions: { has(code: string): boolean }) {
  const p = CATEGORY_PERMISSIONS[type];
  const manage = permissions.has(p.manage);
  // 舊版 canReadCategory：服務中心入口、查看或管理權限皆可讀（選擇器需要）。
  const read = manage || permissions.has(p.view) || permissions.has(GA.serviceAccess);
  return { read, manage };
}

export function isCategoryType(value: unknown): value is CategoryType {
  return value === "equipment" || value === "facility" || value === "part";
}
