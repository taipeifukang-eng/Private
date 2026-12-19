// 各督導損益表權限（2026-12-19）：資料庫語意，只看角色權限集合，不給管理員自動通過（仿總務 dbCan）。
// manage 含 view。session、導覽、API 共用同一份判斷。
export const SUPERVISOR_PNL_VIEW = "organization.supervisor_pnl.view";
export const SUPERVISOR_PNL_MANAGE = "organization.supervisor_pnl.manage";

type PermissionSet = { has(code: string): boolean };

export function supervisorPnlCaps(permissions: PermissionSet) {
  const manage = permissions.has(SUPERVISOR_PNL_MANAGE);
  return { view: manage || permissions.has(SUPERVISOR_PNL_VIEW), manage };
}
