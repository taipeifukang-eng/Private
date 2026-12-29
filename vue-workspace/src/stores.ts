import { defineStore } from "pinia";
import { ref, computed } from "vue";
import { api, taiwanMonth, type Store } from "./api";
import { rememberEnvironment } from "./env-icons";
import type { WorkTabKind, WorkspaceNavKind } from "../../lib/workspace/page-kinds";
import { pageTitle } from "./workspace-page-meta";
import { fallbackFor } from "./legacy-link";
import type { GaNavGroup } from "../../lib/workspace/general-affairs/nav-types";
export type Session = {
  integrated: boolean;
  /** WP6：false 表示新版尚未對這位使用者開放（此時沒有選單與權限資料）。 */
  open?: boolean;
  siteState?: { enabled: boolean; audience: "admin_only" | "all" | string };
  isAdmin?: boolean;
  navigation: { label: string; items: NavItem[] }[];
  user: { id: string; name: string };
  stores: Store[];
  permissions: string[];
  /** M5 Q15：沒有任何生效角色（且不是管理員）時為 true，畫面改顯示「帳號待管理員開通」。 */
  pendingActivation?: boolean;
  /** false：任務四模組（我的任務、儀表板、任務管理、已封存任務）停用。 */
  taskModules?: boolean;
  /** M9 N2：系統管理員暫時切回舊版的頁面（選單改開舊版網址、不再開新版頁籤）。 */
  pageFallbacks?: { kind: WorkspaceNavKind; reason: string | null; updatedAt: string | null }[];
  capabilities: {
    employeePurchases: boolean;
    /** 看得到「藥師管理」頁（原藥師權限或服務保證金權限）。 */
    pharmacists: boolean;
    /** 原藥師管理權限；false 時不可呼叫 pharmacists/* API。 */
    pharmacistManagement: boolean;
    /** 藥師服務保證金分頁（任一 pharmacist.guarantee 權限；細項見該 API 的 caps）。 */
    pharmacistGuarantee: boolean;
    relationships: boolean;
    productsMaster: boolean;
    stockout: boolean;
    supervisorLog: boolean;
    clinicSelfpay: boolean;
    /** 各督導損益表：資料庫語意（不含管理員後備），view 或 manage。 */
    supervisorPnl: boolean;
    /** 各督導損益表：上傳、補改、範本、點選、鎖定、解鎖。 */
    supervisorPnlManage: boolean;
    /** 工作安排：資料庫語意（不含管理員後備），view、edit 或 manage。 */
    workPlanner: boolean;
    /** 工作安排：新增、編輯、交辦。 */
    workPlannerEdit: boolean;
    /** 工作安排：管理工作圈與成員。 */
    workPlannerManage: boolean;
    roles: boolean;
    /** M9 N2：頁面回舊版設定（只有系統管理員）。 */
    pageFallbackAdmin: boolean;
    users: boolean;
    transfers: boolean;
    movementDraft: boolean;
    movementHistory: boolean;
    employees: boolean;
    employeeCreate: boolean;
    employeeBirthdays: boolean;
    employeeImport: boolean;
    departments: boolean;
    organization: boolean;
    /** 年度行事曆：所有登入者（Q17）。 */
    calendar: boolean;
    storeMap: boolean;
    storeManagement: boolean;
    storeManagers: boolean;
    supervisors: boolean;
    tasks: boolean;
    dashboard: boolean;
    taskArchive: boolean;
    taskManagement: boolean;
    monthly: boolean;
    monthlyExport: boolean;
    monthlyRelease: boolean;
    performance: boolean;
    inventory: boolean;
    importInventory: boolean;
    deleteInventory: boolean;
    inspections: boolean;
    inspectionSettings: boolean;
    improvements: boolean;
    compareInspections: boolean;
    createInspections: boolean;
    managerInspections: boolean;
    campaigns: boolean;
    /** 活動檢視入口（canEnterCampaignView）。 */
    campaignView: boolean;
    editCampaigns: boolean;
    /** M7/M8 總務：服務中心入口、三種分類、料件、型號與架型、適用料件設定（規則見 lib/workspace/general-affairs/access.ts）。 */
    gaCenter: boolean;
    gaParts: boolean;
    gaPartCreate: boolean;
    /** 第 2 批：設備清冊、新增設備、貼標待辦、貼標複核。 */
    gaEquipment: boolean;
    gaEquipmentCreate: boolean;
    /** G08／G09：設施清冊、新增設施、保固頁、維修紀錄。 */
    gaFacilities: boolean;
    gaEquipmentWarranties: boolean;
    gaEquipmentHistory: boolean;
    gaOnboardingTasks: boolean;
    gaOnboardingReview: boolean;
    /** G10：QR 標籤列印。 */
    gaEquipmentLabels: boolean;
    gaTransfers: boolean;
    gaOnboardingProgress: boolean;
    gaAssetImport: boolean;
    /** 第 3 批 G11：庫存位置與料件設定（含門市名單身分的唯讀入口）。 */
    gaInventoryLocations: boolean;
    /** 第 3 批 G12：庫存餘額、流水、過帳、持有狀態（含門市名單身分的唯讀入口）。 */
    gaInventory: boolean;
    /** 第 3 批 G13：庫存調撥單（調撥與收貨，含門市名單身分的唯讀入口）。 */
    gaInventoryTransfers: boolean;
    /** 第 4 批 G14 至 G17。 */
    gaReportCreate: boolean;
    gaMyReports: boolean;
    gaRequests: boolean;
    gaPartFulfillments: boolean;
    /** 第 4 批 G25：採購單、待簽核清單。 */
    gaPurchaseOrders: boolean;
    gaPurchaseApprovals: boolean;
    /** 第 5 批 G18／G19：工單中心、跨部門維修頁。 */
    gaWorkOrders: boolean;
    gaCrossDeptMaintenance: boolean;
    /** 第 6 批 G20／G21：廠商資料、服務分類、服務區域。 */
    gaVendors: boolean;
    gaVendorCategories: boolean;
    gaVendorRegions: boolean;
    gaVendorManage: boolean;
    /** 第 6 批 G22：合作紀錄（廠商績效）、採購分析。 */
    gaVendorStats: boolean;
    gaPurchaseAnalysis: boolean;
    /** 第 6 批 G23：水電網費帳單與報表、管理（新增／編輯／標記已繳／刪除）。 */
    gaUtilityBills: boolean;
    gaUtilityBillManage: boolean;
    /** 第 4.5 批：進貨發票、請款管理（登錄憑證、新增發票）。 */
    gaPurchaseInvoices: boolean;
    gaPaymentManage: boolean;
    gaPaymentRequests: boolean;
    gaEquipmentScraps: boolean;
    gaEquipmentScrapManage: boolean;
    gaEquipmentScrapApprove: boolean;
    /** 商品主檔與財產編號（2026-12-04）：與 lib/workspace/general-affairs/access.ts 的 GaFlags 同名。 */
    gaItemMaster: boolean;
    gaItemMasterManage: boolean;
    gaPropertyRegister: boolean;
    gaPropertyCatalog: boolean;
    gaStocktake: boolean;
    gaStocktakeManage: boolean;
    gaStocktakeCount: boolean;
    gaStocktakeApprove: boolean;
    gaHandover: boolean;
    gaHandoverManage: boolean;
    gaHandoverSign: boolean;
    gaCustodyView: boolean;
    gaHandoverRead: boolean;
    gaDueBoard: boolean;
    gaDueBoardManage: boolean;
    gaPoDelivery: boolean;
    gaPoReceive: boolean;
  };
  /** 總務服務中心側欄（照舊版分組與權限顯示）；沒有任何可見項目時為空陣列。 */
  gaNavigation?: GaNavGroup[];
  environment: string;
};
export type NavItem = {
  label: string;
  href: string;
  kind?: WorkspaceNavKind;
  /** M9 N2：這一項已被系統管理員暫時切回舊版（沒有 kind，選單改開舊版網址）。 */
  fallback?: true;
};
export const useSession = defineStore("session", () => {
  const data = ref<Session | null>(null);
  const defaultStore = ref("");
  const expired = ref(false);
  async function refresh() {
    const result = await api<Session>("session");
    data.value = result;
    rememberEnvironment(result.environment);
    expired.value = false;
    if (
      defaultStore.value &&
      !result.stores.some((s) => s.id === defaultStore.value)
    )
      defaultStore.value = "";
  }
  return { data, defaultStore, expired, refresh };
});
export type WorkTab = {
  id: string;
  kind: WorkTabKind;
  payload?: any;
  title: string;
  store: string;
  month: string;
  recordId?: string;
  submitOnly?: boolean;
  dirty: boolean;
  busy: boolean;
  save?: () => Promise<boolean>;
  discard?: () => Promise<void>;
};
export const useWorkspace = defineStore("workspace", () => {
  const tabs = ref<WorkTab[]>([]);
  const active = ref("");
  const deletedInspectionIds = ref<string[]>([]);
  const campaignRevision = ref(0);
  const organizationRevision = ref(0);
  const departmentRevision = ref(0);
  const lastSavedTab = ref("");
  const monthlyRevision = ref(0);
  const dirty = computed(() => tabs.value.filter((t) => t.dirty));
  // M9 N2：要開的頁面已被系統管理員切回舊版時，不開新版頁籤，改留一則帶舊版連結的通知（App.vue 顯示）。
  const fallbackNotice = ref<{ kind: WorkTabKind; title: string; href: string; reason: string | null } | null>(null);
  function open(kind: WorkTab["kind"], store = "", recordId?: string) {
    const session = useSession();
    const fallback = fallbackFor(kind, session.data?.pageFallbacks, session.data?.integrated);
    const tab: WorkTab = {
      id: crypto.randomUUID(),
      kind,
      title: pageTitle(kind, recordId),
      store,
      month: taiwanMonth(),
      recordId,
      dirty: false,
      busy: false,
    };
    if (fallback) {
      fallbackNotice.value = { kind, title: tab.title, href: fallback.href, reason: fallback.reason };
      return tab; // 不加入 tabs：呼叫端對回傳值的後續設定不會有任何效果
    }
    fallbackNotice.value = null;
    tabs.value.push(tab);
    active.value = tab.id;
    return tab;
  }
  function remove(ids: string[]) {
    const oldIndex = tabs.value.findIndex((t) => t.id === active.value);
    tabs.value = tabs.value.filter((t) => !ids.includes(t.id));
    if (ids.includes(active.value))
      active.value =
        tabs.value[Math.max(0, Math.min(oldIndex, tabs.value.length - 1))]
          ?.id || "";
  }
  // 單人編輯儲存成功後：關閉編輯分頁，回到月結總覽該門市分頁並請它重新讀取。
  function returnToMonthly(editTabId: string, store: string, month: string) {
    const target =
      tabs.value.find((t) => t.kind === "monthly" && t.store === store && t.month === month) ||
      tabs.value.find((t) => t.kind === "monthly" && t.store === store) ||
      tabs.value.find((t) => t.kind === "monthly");
    remove([editTabId]);
    const monthly = target || open("monthly", store);
    monthly.store = store;
    monthly.month = month;
    active.value = monthly.id;
    monthlyRevision.value++;
  }
  function clear() {
    tabs.value = [];
    deletedInspectionIds.value = [];
    active.value = "";
  }
  return {
    tabs,
    active,
    dirty,
    fallbackNotice,
    deletedInspectionIds,
    campaignRevision,
    organizationRevision,
    departmentRevision,
    lastSavedTab,
    monthlyRevision,
    returnToMonthly,
    open,
    remove,
    clear,
  };
});
