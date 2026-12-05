// /api/workspace/general-affairs/** 的分派。權限、驗證、資料規則都在各模組；這裡只負責把路徑對到處理函式。
import { NextRequest } from "next/server";
import { categoryPermissions, gaFlags, GA_CENTER_CODES, dbCan, isStoreManagerRole, type CategoryType } from "./access";
import { equipmentApi, facilitiesApi } from "./assets";
import { assetImportApi } from "./asset-import";
import { attachmentsApi } from "./attachments";
import { categoriesApi } from "./categories";
import { crossDeptMaintenanceApi, maintenanceCategoriesApi } from "./cross-dept-maintenance";
import { maintenanceApi } from "./history";
import { inventoryApi } from "./inventory";
import { assetClassesApi, itemCategoriesApi, itemMgmtCategoriesApi } from "./item-categories";
import { isRosterMember, isStoreMember } from "./members";
import { onboardingApi } from "./onboarding";
import { propertyApi } from "./property";
import { fulfillmentsApi } from "./part-fulfillments";
import { partsApi } from "./parts";
import { buyerCompaniesApi } from "./buyer-companies";
import { myReimbursementsApi, payeeAccountsApi, payeeOptionsApi } from "./payee-accounts";
import { paymentRequestsApi, paymentSettingsApi } from "./payment-requests";
import { purchaseInvoicesApi } from "./purchase-invoices";
import { purchaseOrdersApi } from "./purchase-orders";
import { sitesApi } from "./pickers";
import { qrApi } from "./qr";
import { reportsApi, requestTargets, requestsApi } from "./requests";
import { scanApi } from "./scan";
import { compatApi, templatesApi, unlinkedEquipment } from "./templates";
import { transfersApi } from "./transfers";
import { equipmentScrapsApi } from "./equipment-scraps";
import { handoversApi } from "./handovers";
import { custodyHandoversApi, custodyHoldingApi, custodyReminderApi } from "./custody";
import { stocktakesApi } from "./stocktakes";
import { vendorOptionsApi, vendorsApi } from "./vendors";
import { taxRegistryApi } from "./tax-registry";
import { serviceCategoriesApi } from "./service-categories";
import { serviceRegionsApi } from "./service-regions";
import { utilityBillsApi } from "./utility-bills";
import { homeApi } from "./home";
import { purchaseAnalysisApi } from "./purchase-analysis";
import { vendorStatsApi } from "./vendor-stats";
import { workOrdersApi } from "./work-orders";
import { GaError, respond, type Context } from "./server";

export async function dispatch(ctx: Context, request: NextRequest, segments: string[]) {
  const [head, ...rest] = segments;
  switch (head) {
    case "access": {
      // 目前登入者在總務服務中心的可見旗標（與 /api/workspace/session 的 capabilities 同一套規則）與資料庫端實際可操作旗標。
      const flags = gaFlags(ctx.has, isStoreManagerRole(ctx.roleCodes), await isStoreMember(ctx), await isRosterMember(ctx), (...codes) => dbCan(ctx.permissions, ...codes));
      const cat = (t: CategoryType) => categoryPermissions(t, ctx.permissions);
      return respond({
        flags,
        actual: {
          center: dbCan(ctx.permissions, ...GA_CENTER_CODES),
          categories: { equipment: cat("equipment"), facility: cat("facility"), part: cat("part") },
        },
      });
    }
    case "categories":
      return categoriesApi(ctx, request, rest);
    case "parts":
      return partsApi(ctx, request, rest);
    // 商品主檔（2026-12-04）：管理分類、品類、資產分類碼
    case "item-mgmt-categories":
      return itemMgmtCategoriesApi(ctx, request, rest);
    case "item-categories":
      return itemCategoriesApi(ctx, request, rest);
    case "asset-classes":
      return assetClassesApi(ctx, request);
    case "templates":
      return templatesApi(ctx, request, rest);
    case "unlinked-equipment":
      if (request.method !== "GET") throw new GaError(405, "不支援的操作");
      return unlinkedEquipment(ctx, new URL(request.url));
    case "compat":
      return compatApi(ctx, request);
    case "attachments":
      return attachmentsApi(ctx, request, rest);
    case "equipment":
      return equipmentApi(ctx, request, rest);
    case "facilities":
      return facilitiesApi(ctx, request, rest);
    case "asset-maintenance":
      return maintenanceApi(ctx, request, rest);
    case "onboarding":
      return onboardingApi(ctx, request, rest);
    case "asset-import":
      return assetImportApi(ctx, request, rest);
    case "property":
      return propertyApi(ctx, request, rest);
    case "transfers":
      return transfersApi(ctx, request, rest);
    case "stocktakes":
      return stocktakesApi(ctx, request, rest);
    case "equipment-scraps":
      return equipmentScrapsApi(ctx, request, rest);
    // 第三批交接：店長交接單、人員設備交接單、總務暫管清單、人資保管設備提醒
    case "handovers":
      return handoversApi(ctx, request, rest);
    case "custody-handovers":
      return custodyHandoversApi(ctx, request, rest);
    case "custody-holding":
      return custodyHoldingApi(ctx, request, rest);
    case "custody-reminder":
      return custodyReminderApi(ctx, request);
    case "qr":
      return qrApi(ctx, request, rest);
    case "assets":
      return scanApi(ctx, request, rest);
    case "inventory":
      return inventoryApi(ctx, request, rest);
    case "reports":
      return reportsApi(ctx, request, rest);
    case "request-targets":
      if (request.method !== "GET") throw new GaError(405, "不支援的操作");
      return requestTargets(ctx, new URL(request.url));
    case "requests":
      return requestsApi(ctx, request, rest);
    case "part-fulfillments":
      return fulfillmentsApi(ctx, request, rest);
    case "purchase-orders":
      return purchaseOrdersApi(ctx, request, rest);
    case "purchase-invoices":
      return purchaseInvoicesApi(ctx, request, rest);
    case "payment-requests":
      return paymentRequestsApi(ctx, request, rest);
    case "payment-settings":
      return paymentSettingsApi(ctx, request, rest);
    // ga-improve-b1：G11 多家買受人公司、G4 同仁匯款帳戶／代墊同仁挑選／我的代墊款
    case "buyer-companies":
      return buyerCompaniesApi(ctx, request, rest);
    case "payee-accounts":
      return payeeAccountsApi(ctx, request, rest);
    case "payee-options":
      return payeeOptionsApi(ctx, request, rest);
    case "my-reimbursements":
      return myReimbursementsApi(ctx, request, rest);
    case "vendors":
      return vendorsApi(ctx, request, rest);
    case "vendor-options":
      return vendorOptionsApi(ctx, request);
    // 統編官方查核：廠商與買受人公司表單即時查詢（只能伺服器端呼叫政府 API）
    case "tax-registry":
      return taxRegistryApi(ctx, request, rest);
    case "service-categories":
      return serviceCategoriesApi(ctx, request, rest);
    case "service-regions":
      return serviceRegionsApi(ctx, request, rest);
    case "vendor-stats":
      return vendorStatsApi(ctx, request, rest);
    case "purchase-analysis":
      return purchaseAnalysisApi(ctx, request, rest);
    case "home":
      return homeApi(ctx, request, rest);
    case "utility-bills":
      return utilityBillsApi(ctx, request, rest);
    case "work-orders":
      return workOrdersApi(ctx, request, rest);
    case "cross-dept-maintenance":
      return crossDeptMaintenanceApi(ctx, request, rest);
    case "maintenance-categories":
      return maintenanceCategoriesApi(ctx, request, rest);
    case "sites":
      return sitesApi(ctx, request);
    default:
      throw new GaError(404, "找不到這個功能");
  }
}
