// 盤點輪盤權限：只看角色權限集合，不給管理員自動通過（同 supervisor-pnl/access.ts）。kpi_manage 含另外三項。
import type { RotationCaps } from "./types";

export const ROTATION_PLAN = "inventory.rotation.plan";
export const ROTATION_KPI_OWN = "inventory.rotation.kpi_own";
export const ROTATION_KPI_MANAGE = "inventory.rotation.kpi_manage";
export const ROTATION_IMPORT = "inventory.rotation.import";

type PermissionSet = { has(code: string): boolean };

export function rotationCaps(permissions: PermissionSet): RotationCaps {
  const manage = permissions.has(ROTATION_KPI_MANAGE);
  return {
    plan: manage || permissions.has(ROTATION_PLAN),
    kpiOwn: manage || permissions.has(ROTATION_KPI_OWN),
    manage,
    import: manage || permissions.has(ROTATION_IMPORT),
  };
}

/** 有任一輪盤權限（用來決定輪盤分頁與 API 能不能進）。 */
export const hasRotationAccess = (caps: RotationCaps) => caps.plan || caps.kpiOwn || caps.manage || caps.import;
