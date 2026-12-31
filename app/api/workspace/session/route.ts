import {ROLE_MANAGEMENT_NAV_PERMISSION_CODES,USER_MANAGEMENT_NAV_PERMISSION_CODES} from "@/lib/permissions/rbac-management";
import {transferAccess} from "@/lib/workspace/transfers";
import {canReadMovementHistory} from "@/lib/workspace/employee-movements";
import { canReadStorePersonnel } from "@/lib/workspace/store-personnel";
import { ORGANIZATION_NAV_PERMISSION_CODES } from "@/lib/admin/organization-management";
import { DEPARTMENT_PAGE_PERMISSION_CODES } from "@/lib/workspace/organization-rules";
import { taskManagementScope } from "@/lib/workspace/task-management";
import { taskModulesEnabled } from "@/lib/workspace/task-modules";
import { archiveScope } from "@/lib/workspace/task-archive";
import { improvementAccess } from "@/lib/workspace/improvements";
import { moduleCodes, moduleStores } from "@/lib/workspace/modules";
import {
  CAMPAIGN_EDIT_CODES,
  CAMPAIGN_PAGE_CODES,
  INSPECTION_CODES,
  context,
  failed,
  inspectionStores,
  respond,
  WorkspaceError,
} from "@/lib/workspace/server";
import { isPendingAccount } from "@/lib/workspace/auth-public";
import { clinicMenuVisible } from "@/lib/workspace/clinic-selfpay";
import { workspaceNavigation } from "@/lib/workspace/navigation";
import { loadExportAccess } from "@/lib/workspace/monthly-export-server";
import { canEnterCampaignView } from "@/lib/campaign-access";
import { canOpenMonthlyExport } from "@/lib/workspace/monthly-export";
import { supervisorPnlCaps } from "@/lib/workspace/supervisor-pnl/access";
import { hasRotationAccess, rotationCaps } from "@/lib/workspace/inventory-rotation/access";
import { plannerCaps } from "@/lib/workspace/work-planner/rules";
import { pharmacistGuaranteeCaps } from "@/lib/workspace/pharmacist-guarantee/access";
import { dbCan, gaFlags, isStoreManagerRole } from "@/lib/workspace/general-affairs/access";
import { gaNavigation } from "@/lib/workspace/general-affairs/nav";
import { activeFallbacks } from "@/lib/workspace/page-fallbacks";
import { environmentName, evaluateGate } from "@/lib/workspace/site-gate";
import { isPoConfirmer, isRosterMember, isStoreMember } from "@/lib/workspace/general-affairs/members";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    // 本路由自己處理「尚未開放」：非管理員不丟 403，回 open:false 讓畫面顯示說明頁（待開通帳號也一樣）。
    const ctx = await context({ audienceCheck: false });
    const gate = evaluateGate(process.env);
    const siteState = { enabled: true, audience: gate.audience };
    if (gate.audience === "admin_only" && !ctx.isAdmin)
      return respond({
        open: false,
        siteState,
        isAdmin: false,
        user: { id: ctx.user.id, name: ctx.profile?.full_name || "使用者" },
        environment: environmentName(process.env),
        integrated: process.env.WORKSPACE_USE_EXISTING_SESSION === "true",
      });
    let transfers=false;try{await transferAccess(ctx);transfers=true;}catch(e){if(!(e instanceof WorkspaceError&&e.status===403))throw e;}
    const campaignView = await canEnterCampaignView(ctx.auth, ctx.user.id);
    const movementHistory=await canReadMovementHistory(ctx);
    const employees=ctx.has("employee.manage")&&await canReadStorePersonnel(ctx);
    const employeeCreate=ctx.has("employee.manage")&&ctx.has("employee.employee.create")&&await canReadStorePersonnel(ctx);
    const employeeBirthdays=ctx.has("employee.manage")&&ctx.has("employee.employee.edit")&&await canReadStorePersonnel(ctx);
    const tasksOn = taskModulesEnabled();
    let taskManagement = false;
    if (tasksOn) try {
      await taskManagementScope(ctx);
      taskManagement = true;
    } catch (e) {
      if (!(e instanceof WorkspaceError && e.status === 403)) throw e;
    }
    let taskArchive = false;
    if (tasksOn) try {
      await archiveScope(ctx);
      taskArchive = true;
    } catch (e) {
      if (!(e instanceof WorkspaceError && e.status === 403)) throw e;
    }
    let improvements = false;
    try {
      await improvementAccess(ctx);
      improvements = true;
    } catch (e) {
      if (!(e instanceof WorkspaceError && e.status === 403)) throw e;
    }
    const stores = new Map<string, any>();
    if (ctx.has(...INSPECTION_CODES))
      for (const s of await inspectionStores(ctx)) stores.set(s.id, s);
    if (process.env.WORKSPACE_USE_EXISTING_SESSION === "true")
      for (const module of ["monthly", "performance"] as const)
        if (ctx.has(...moduleCodes[module]))
          for (const s of await moduleStores(ctx, module)) stores.set(s.id, s);
    const monthlyExport = canOpenMonthlyExport(await loadExportAccess(ctx));
    const gaStoreMember = await isStoreMember(ctx);
    const gaRosterMember = await isRosterMember(ctx);
    const gaPoConfirmer = await isPoConfirmer(ctx);
    const clinicSelfpay = await clinicMenuVisible(ctx);
    // 各督導損益表：資料庫語意（permissions 集合，無管理員後備）；manage 含 view。
    const pnlCaps = supervisorPnlCaps(ctx.permissions);
    // 盤點輪盤：同樣只認角色權限集合（管理員沒勾碼就沒有）。
    const invRotation = rotationCaps(ctx.permissions);
    // 工作安排：資料庫語意（無管理員後備）；edit、manage 都含 view。
    const planner = plannerCaps(ctx.permissions);
    // 藥師服務保證金：同樣只認角色權限集合。
    const guarantee = pharmacistGuaranteeCaps(ctx.permissions);
    // M9 N2：切回舊版的頁面（每次請求都讀資料庫，不快取；讀不到視為沒有）。
    const pageFallbacks = await activeFallbacks(ctx.admin);
    return respond({
      open: true,
      siteState,
      isAdmin: ctx.isAdmin,
      user: { id: ctx.user.id, name: ctx.profile?.full_name || "使用者" },
      permissions: Array.from(ctx.permissions),
      // false：任務四模組停用（工作台據此顯示「此功能已停用」並拿掉首頁任務卡片）
      taskModules: tasksOn,
      // M5 Q15：沒有任何生效角色、也不是管理員 = 帳號待管理員開通（畫面顯示說明頁而不是空白）
      pendingActivation: isPendingAccount(ctx),
      capabilities: {
        employeePurchases:ctx.has("employee_purchase.view") || ctx.has("employee_purchase.import"),
        // 只有保證金權限的人也要能進「藥師管理」頁；原藥師 API 仍只認 pharmacist.management.view，不放寬。
        pharmacists:ctx.has("pharmacist.management.view") || guarantee.view,
        pharmacistManagement:ctx.has("pharmacist.management.view"),
        pharmacistGuarantee: guarantee.view,
        productsMaster:ctx.has(...moduleCodes.productsMaster),stockout:ctx.has(...moduleCodes.stockout),supervisorLog:ctx.has(...moduleCodes.supervisorLog),clinicSelfpay,
        supervisorPnl: pnlCaps.view,
        supervisorPnlManage: pnlCaps.manage,
        workPlanner: planner.view,
        workPlannerEdit: planner.edit,
        workPlannerManage: planner.manage,
        relationships:ctx.has("relationship_member.view","relationship_member.edit","relationship_member.delete","relationship_member.approve"),
        roles:ctx.has(...ROLE_MANAGEMENT_NAV_PERMISSION_CODES),
        pageFallbackAdmin: ctx.isAdmin, // M9 N2：頁面回舊版設定只有系統管理員
        users:ctx.has(...USER_MANAGEMENT_NAV_PERMISSION_CODES),
        transfers,
        movementDraft:ctx.has("employee.promotion.batch"),
        movementHistory,
        employees,
        employeeCreate,
        employeeBirthdays,
        employeeImport:ctx.has("employee.import"),
        departments: ctx.has(...DEPARTMENT_PAGE_PERMISSION_CODES), // M5 Q9：照舊版部門管理頁的進入條件
        organization: ctx.has(...ORGANIZATION_NAV_PERMISSION_CODES),
        calendar: true, // M5 Q17：年度行事曆所有登入者都能看
        storeMap: ctx.has("store.store.view","store.store.view_inactive","store.manage"),
        storeManagement: ctx.has("store.store.view", "store.store.view_inactive", "store.store.create", "store.store.edit", "store.store.clone", "store.manage"),
        supervisors: ctx.has("store.supervisor.assign", "store.manager.assign", "store.manage"),
        storeManagers: ctx.has("store.manager.assign", "store.manage"),
        tasks: tasksOn && ctx.has("task.view_own"),
        dashboard: tasksOn && ctx.has("dashboard.view"),
        taskArchive,
        taskManagement,
        inspectionSettings: ctx.has("inspection.template.manage"),
        improvements,
        monthly: ctx.has(...moduleCodes.monthly),
        monthlyExport: monthlyExport,
        monthlyRelease: true, // W04：版更說明頁登入即可看
        performance: ctx.has(...moduleCodes.performance),
        // 只有輪盤權限的人也要能進「盤點管理」頁；原盤點資料 API 仍只認 moduleCodes.inventory，不放寬。
        inventory: ctx.has(...moduleCodes.inventory) || hasRotationAccess(invRotation),
        inventoryRotation: invRotation.plan,
        inventoryRotationKpi: invRotation.kpiOwn,
        inventoryRotationManage: invRotation.manage,
        inventoryRotationImport: invRotation.import,
        // 2026-11-22 盤點權限問卷：匯入／刪除只認專屬權限（ctx.has 含管理員後備）
        importInventory: ctx.has("inventory.result_analysis.import"),
        deleteInventory: ctx.has("inventory.result_analysis.delete"),
        compareInspections:
          ctx.has("inspection.compare") &&
          ctx.has("inspection.manager_tab") &&
          ctx.has(...INSPECTION_CODES),
        createInspections: ctx.has("inspection.create"),
        inspections: ctx.has(...INSPECTION_CODES),
        managerInspections: ctx.has("inspection.manager_tab"),
        campaigns: ctx.has(...CAMPAIGN_PAGE_CODES),
        campaignView,
        editCampaigns: ctx.has(...CAMPAIGN_EDIT_CODES),
        // M7/M8 總務：入口與頁面旗標（has 含管理員後備；API 另以資料庫語意把關）
        ...gaFlags(ctx.has, isStoreManagerRole(ctx.roleCodes), gaStoreMember, gaRosterMember, (...codes: string[]) => dbCan(ctx.permissions, ...codes), gaPoConfirmer),
      },
      gaNavigation: gaNavigation({ has: ctx.has, permissions: ctx.permissions as any, roleCodes: ctx.roleCodes, isAdmin: ctx.isAdmin, storeMember: gaStoreMember, rosterMember: gaRosterMember, poConfirmer: gaPoConfirmer }),
      stores: Array.from(stores.values()),
      environment: environmentName(process.env),
      integrated: process.env.WORKSPACE_USE_EXISTING_SESSION === "true",
      navigation: workspaceNavigation(ctx, {
        transfers,
        movementDraft:ctx.has("employee.promotion.batch"),
        movementHistory,
        employees,
        employeeCreate,
        employeeBirthdays,
        employeeImport:ctx.has("employee.import"),
        improvements,
        taskArchive,
        taskManagement,
        monthlyExport,
        campaignView,
        gaRosterMember,
        clinicSelfpay,
        supervisorPnl: pnlCaps.view,
        inventoryRotation: hasRotationAccess(invRotation),
        workPlanner: planner.view,
        pharmacistGuarantee: guarantee.view,
        fallbackKinds: new Set(pageFallbacks.map((f) => f.kind)),
      }),
      pageFallbacks,
    });
  } catch (error) {
    return failed(error);
  }
}
