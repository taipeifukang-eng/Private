// 藥師服務年限保證金權限（2026-12-28）：只看角色權限集合，不給管理員自動通過（仿 supervisor-pnl/access.ts）。
// edit／confirm／admin 各含 view，彼此不互含。session、導覽、API 共用同一份判斷。
export const PG_VIEW = "pharmacist.guarantee.view";
export const PG_EDIT = "pharmacist.guarantee.edit";
export const PG_CONFIRM = "pharmacist.guarantee.confirm";
export const PG_ADMIN = "pharmacist.guarantee.admin";

type PermissionSet = { has(code: string): boolean };

export function pharmacistGuaranteeCaps(permissions: PermissionSet) {
  const edit = permissions.has(PG_EDIT);
  const confirm = permissions.has(PG_CONFIRM);
  const admin = permissions.has(PG_ADMIN);
  return { view: edit || confirm || admin || permissions.has(PG_VIEW), edit, confirm, admin };
}
