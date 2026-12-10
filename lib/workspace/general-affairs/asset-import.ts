// Excel 匯入既有設備與設施的 API：整併第二批起整個停用。
// 設備與設施（管理分類 07）都改走「商品與財產 → 期初建檔」（才會有品號、品類卡號與財產編號）；資料庫的 ga_ws_import_assets 也已全部拒收。
// 保留路由與權限判斷：有權限的人點到舊入口時看到白話說明（410），沒權限的人仍是 403。
import { NextRequest } from "next/server";
import { dbCan, GA } from "./access";
import { GaError, type Context } from "./server";

export const ASSET_IMPORT_RETIRED_MESSAGE = "Excel 匯入已停用：設備與設施（管理分類 07）請改用「商品與財產 → 期初建檔」匯入或單筆新增";

export async function assetImportApi(ctx: Context, _request: NextRequest, _rest: string[]): Promise<Response> {
  if (!dbCan(ctx.permissions, GA.equipmentManage, GA.facilityManage)) throw new GaError(403, "沒有匯入設備的權限");
  throw new GaError(410, ASSET_IMPORT_RETIRED_MESSAGE, { code: "IMPORT_RETIRED" });
}
