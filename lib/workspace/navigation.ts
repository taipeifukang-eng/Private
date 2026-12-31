import { ORGANIZATION_NAV_PERMISSION_CODES } from "@/lib/admin/organization-management";
import { DEPARTMENT_PAGE_PERMISSION_CODES } from "./organization-rules";
import {
  USER_MANAGEMENT_NAV_PERMISSION_CODES,
  ROLE_MANAGEMENT_NAV_PERMISSION_CODES,
} from "@/lib/permissions/rbac-management";
import type { WorkspaceNavKind } from "./page-kinds";
import { type Context, CAMPAIGN_PAGE_CODES } from "./server";
import { taskModulesEnabled } from "./task-modules";
import { GA_ITEM_MASTER_CODES } from "./general-affairs/access";
import {
  GA_MAINTENANCE_MODULE_CODES,
  GA_WORK_ORDER_MODULE_CODES,
} from "@/lib/general-affairs/maintenance-permissions";

// Mirrors the existing Navbar's functional entries. Links are navigation only;
// every legacy page/API retains its existing authorization and store scope.
export function workspaceNavigation(
  ctx: Context,
  features: {
    transfers?: boolean;
    movementDraft?: boolean;
    movementHistory?: boolean;
    employees?: boolean;
    employeeCreate?: boolean;
    employeeBirthdays?: boolean;
    employeeImport?: boolean;
    improvements?: boolean;
    taskArchive?: boolean;
    taskManagement?: boolean;
    monthlyExport?: boolean;
    /** 活動檢視入口：canEnterCampaignView（view_all，或 view_own 且有 store_managers 任命／盤點組）。 */
    campaignView?: boolean;
    /** 門市名單任何身分（店長、督導、區經理）：總務服務中心入口（唯讀庫存總覽與調撥，2026-11-11 驗收決定 A）。 */
    gaRosterMember?: boolean;
    /** M6 W30 D1：診所自費藥毛利入口（resolveAccess：能用計算器或能管理主檔）。 */
    clinicSelfpay?: boolean;
    /** 各督導損益表入口（2026-12-19）：資料庫語意，只認 organization.supervisor_pnl.view／manage，管理員沒勾也看不到（與 API 一致）。 */
    supervisorPnl?: boolean;
    /** 盤點輪盤（2026-12-28）：有任一 inventory.rotation 權限（角色權限集合，管理員不自動通過）也看得到「盤點管理」。 */
    inventoryRotation?: boolean;
    /** 工作安排入口：資料庫語意，只認 work_planner.board.*，管理員沒勾也看不到（與 API 一致）。 */
    workPlanner?: boolean;
    /** 藥師服務保證金（2026-12-28）：有任一 pharmacist.guarantee 權限也看得到「藥師管理」。 */
    pharmacistGuarantee?: boolean;
    /** M9 N2：系統管理員切回舊版的頁面種類；這些項目拿掉 kind，選單改開舊版網址（label、href 不變）。 */
    fallbackKinds?: ReadonlySet<string>;
  } = {},
) {
  const has = (...codes: string[]) => ctx.has(...codes);
  const storeManager =
    ctx.roleCodes.has("store_manager") ||
    ctx.roleCodes.has("store_manager_role");
  const item = (
    label: string,
    href: string,
    codes: readonly string[] = [],
    kind?: WorkspaceNavKind,
  ) => ({ label, href, kind, allowed: !codes.length || has(...codes) });
  // 任務四模組停用時（系統管理員也一樣）不列入選單，群組只剩工作安排。
  const tasksOn = taskModulesEnabled();
  const groups = [
    {
      label: tasksOn ? "派發任務" : "工作安排",
      items: [
        ...(tasksOn
          ? [
              item("我的任務", "/my-tasks", ["task.view_own"], "my-tasks"),
              item("儀表板", "/dashboard", ["dashboard.view"], "dashboard"),
            ]
          : []),
        {
          label: "工作安排",
          href: "/work-planner",
          kind: features.workPlanner ? ("work-planner" as WorkspaceNavKind) : undefined,
          allowed: !!features.workPlanner,
        },
        ...(tasksOn && features.taskManagement
          ? [item("任務管理", "/admin/templates", [], "task-management")]
          : []),
        // M3 A.4（approvals nav-archived-feature-gate 改回舊版）：入口只看 task.view_archived，與舊 Navbar 一致；
        // 頁面本身仍由 archiveScope（身分加 task.view_archived）把關。
        ...(tasksOn ? [item("已封存任務", "/admin/archived", ["task.view_archived"], "task-archive")] : []),
      ],
    },
    {
      label: "組織與門市",
      items: [
        item("年度行事曆", "/organization/calendar", [], "calendar"), // M5 W23：所有登入者都能看（Q17）
        item(
          "公司組織",
          "/admin/organization",
          ORGANIZATION_NAV_PERMISSION_CODES,
          "organization",
        ),
        item("部門管理", "/admin/departments", DEPARTMENT_PAGE_PERMISSION_CODES, "departments"), // M5 Q9：照舊版頁面條件
        item("店長指派", "/admin/store-managers", ["store.manager.assign", "store.manage"], "store-managers"),
        item("經理/督導管理", "/admin/supervisors", [
          "store.supervisor.assign", "store.manager.assign", "store.manage",
        ], "supervisors"),
        item("門市管理", "/admin/stores", ["store.store.view", "store.store.view_inactive", "store.store.create", "store.store.edit", "store.store.clone", "store.manage"], "stores"),
        item("員工管理", "/admin/employee-management", ["employee.manage"], features.employees ? "employees" : undefined),
        ...(features.transfers || features.movementDraft || features.movementHistory
          ? [item("人員異動管理", "/admin/promotion-management", [], "movement-management")]
          : [item("人員異動管理", "/admin/promotion-management", ["employee.movement.manage"])]),
        item("批次匯入員工", "/admin/import-employees", ["employee.import"], features.employeeImport ? "employee-import" : undefined),
        item(
          "活動管理",
          "/admin/activity-management",
          [
            "activity.manage",
            "activity.campaign.edit",
            "activity.store_detail.edit",
            "activity.equipment_trip.edit",
            "activity.checklist.edit",
            ...CAMPAIGN_PAGE_CODES,
          ],
          has(...CAMPAIGN_PAGE_CODES) ? "campaigns" : undefined,
        ),
        // 舊 Navbar 的「活動檢視」（/activity-management）：條件由 lib/campaign-access.ts 的 canEnterCampaignView 決定。
        { label: "活動檢視", href: "/activity-management", kind: features.campaignView ? ("activity-view" as WorkspaceNavKind) : undefined, allowed: !!features.campaignView },
        {
          label: "盤點管理",
          href: "/inventory",
          kind: "inventory" as WorkspaceNavKind,
          allowed:
            has("inventory.manage", "inventory.inventory.access", "inventory.inventory.view", "inventory.result_analysis.view_own") ||
            // 單頁切回舊版時舊版沒有輪盤功能，只有輪盤權限的人不顯示
            (!!features.inventoryRotation && !features.fallbackKinds?.has("inventory")),
        },
        item(
          "業績管理",
          "/admin/performance",
          ["performance.view", "performance.edit"],
          "performance",
        ),
        {
          label: "藥師管理",
          href: "/admin/pharmacist-management",
          kind: "pharmacists" as WorkspaceNavKind,
          allowed:
            has("pharmacist.management.view") ||
            // 單頁切回舊版時舊版沒有服務保證金，只有保證金權限的人不顯示
            (!!features.pharmacistGuarantee && !features.fallbackKinds?.has("pharmacists")),
        },
        item("員工購物管理", "/admin/employee-purchases", [
          "employee_purchase.view",
          "employee_purchase.import",
        ], "employee-purchases"),
        // M6 W30 D1：選單可見 = 實際能用（專屬權限或職稱規則，見 lib/clinic-selfpay/access.ts），不再用舊 Navbar 的四個月報權限碼。
        {
          label: "診所自費藥毛利計算",
          href: "/store/clinic-selfpay-margin",
          kind: features.clinicSelfpay ? ("clinic-selfpay" as WorkspaceNavKind) : undefined,
          allowed: !!features.clinicSelfpay,
        },
        {
          label: "各督導損益表",
          href: "/admin/supervisor-pnl",
          kind: features.supervisorPnl ? ("supervisor-pnl" as WorkspaceNavKind) : undefined,
          allowed: !!features.supervisorPnl,
        },
        item("關係會員", "/store/relationship-members", [
          "relationship_member.view",
          "relationship_member.edit",
          "relationship_member.delete",
          "relationship_member.approve",
        ], "relationships"),
        item(
          "商品主檔",
          "/cross-dept/products-master",
          ["store.products_master.manage"],
          "products-master",
        ),
      ],
    },
    {
      label: "每月人員狀態",
      items: [
        item(
          "每月人員狀態",
          "/monthly-status",
          ["monthly.status.view_own", "monthly.status.view_all"],
          "monthly",
        ),
        // 規格 A：入口與全部匯出只看 monthly.export.download（由 features.monthlyExport 判斷）。
        {
          ...item("資料匯出", "/admin/export-monthly-status", [], "monthly-export"),
          allowed: !!features.monthlyExport,
        },
        // 規格 E：「每月版更內容」不放在選單，改由工作台首頁卡片進入（同舊版）。
      ],
    },
    {
      label: "督導巡店",
      items: [
        item(
          "巡店列表",
          "/inspection",
          [
            "inspection.view_all",
            "inspection.view_store",
            "inspection.view_own",
          ],
          "inspections",
        ),
        ...(has("inspection.compare") &&
        has("inspection.manager_tab") &&
        has(
          "inspection.view_all",
          "inspection.view_store",
          "inspection.view_own",
        )
          ? [
              item(
                "巡店比較",
                "/inspection/compare",
                ["inspection.compare"],
                "inspection-compare",
              ),
            ]
          : []),
        item(
          "待改善追蹤",
          "/inspection/improvements",
          [
            "inspection.improvement.view_all",
            "inspection.improvement.view_own",
            "inspection.improvement.view_own_store",
            "inspection.improvement.manage",
            "inspection.improvement.submit",
          ],
          "improvements",
        ),
        item(
          "模板管理",
          "/admin/inspection-templates",
          ["inspection.template.manage"],
          "inspection-settings",
        ),
        item(
          "督導管理日誌",
          "/supervisor-management-log",
          [
            "supervisor.management_log.view_own",
            "supervisor.management_log.view_team",
            "supervisor.management_log.create",
            "supervisor.management_log.update_own",
            "supervisor.management_log.follow_up",
            "supervisor.management_log.manage",
          ],
          "supervisor-log",
        ),
      ],
    },
    {
      label: "總務服務中心",
      items: [
        item("服務中心首頁", "/general-affairs", [
          "general_affairs.service_center.access",
          "general_affairs.inventory_balance.view",
          "general_affairs.inventory_transaction.view",
          "general_affairs.inventory_transaction.manage",
          "general_affairs.inventory_transfer.view",
          "general_affairs.inventory_transfer.manage",
          "general_affairs.equipment.view",
          "general_affairs.equipment.manage",
          "general_affairs.facility.view",
          "general_affairs.facility.manage",
          "general_affairs.part.view",
          "general_affairs.part.manage",
          "general_affairs.vendor.view",
          "general_affairs.vendor.manage",
          "general_affairs.utility_bill.view",
          "general_affairs.utility_bill.manage",
        ], "ga-center"),
        // 整併第二批：改開新版庫存總覽（ga-inventory）。只有調撥權限的人進不了庫存總覽頁，所以選單不再用調撥權限放行（調撥在總務中心側欄）。
        item("庫存管理", "/general-affairs/inventory", [
          "general_affairs.inventory_balance.view",
          "general_affairs.inventory_transaction.view",
          "general_affairs.inventory_transaction.manage",
        ], "ga-inventory"),
      ],
    },
    {
      label: "跨部門管理",
      items: [
        item(
          "商品部",
          "/cross-dept/merchandise",
          [
            "cross_dept.stockout.view_all",
            "cross_dept.stockout.respond",
            "cross_dept.stockout.submit",
          ],
          "merchandise",
        ),
        item(
          "總務組",
          "/cross-dept/maintenance",
          [
            "cross_dept.maintenance.view_all",
            "cross_dept.maintenance.submit",
            "cross_dept.maintenance.update",
          ],
          "cross-dept-maintenance",
        ),
      ],
    },
    {
      label: "系統管理",
      items: [
        item(
          "使用者管理",
          "/admin/users",
          USER_MANAGEMENT_NAV_PERMISSION_CODES,
          "users",
        ),
        item(
          "角色權限管理",
          "/admin/roles",
          ROLE_MANAGEMENT_NAV_PERMISSION_CODES,
          "roles",
        ),
      ],
    },
  ];
  const ga = groups.find((g) => g.label === "總務服務中心")!;
  // 2026-12-01 入口總開關：店長角色與門市名單身分不再自動放行，要有「進入總務服務中心」（已列在上面的入口權限碼）才看得到。
  const gaCenterSwitch = has("general_affairs.service_center.access");
  ga.items[0].allowed ||=
    has(
      ...GA_MAINTENANCE_MODULE_CODES,
      ...GA_WORK_ORDER_MODULE_CODES,
      "general_affairs.service_category.view",
      "general_affairs.service_category.manage",
      "general_affairs.service_region.view",
      "general_affairs.service_region.manage",
      "general_affairs.cooperation_record.view",
      // 2026-12-04 商品主檔、財產、盤點、交接（會計只有 property.view 也要看得到服務中心入口）
      ...GA_ITEM_MASTER_CODES.filter((c) => c !== "general_affairs.custody.view"),
      "general_affairs.handover.view",
    );
  ga.items[1].allowed ||= storeManager && gaCenterSwitch;
  const improvements = groups
    .flatMap((g) => g.items)
    .find((i) => i.href === "/inspection/improvements");
  if (improvements && features.improvements !== undefined)
    improvements.allowed = features.improvements;
  return groups
    .map((g) => ({
      label: g.label,
      items: g.items
        .filter((i) => i.allowed)
        .map(({ allowed, ...rest }) =>
          rest.kind && features.fallbackKinds?.has(rest.kind) ? { ...rest, kind: undefined, fallback: true as const } : rest,
        ),
    }))
    .filter((g) => g.items.length);
}
