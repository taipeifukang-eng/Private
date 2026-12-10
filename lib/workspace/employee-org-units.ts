import { checked } from './server';

export type EmployeeOrgUnit = { id: string; code: string; name: string; label: string };

/** 員工所屬單位下拉：有效、非公司層的組織單位，依代碼排序。 */
export async function employeeOrgUnits(admin: any): Promise<EmployeeOrgUnit[]> {
  const rows = (checked(await admin.from('organization_units').select('id,code,name').eq('status', 'active').neq('type', 'company').order('code').limit(2000)) || []) as { id: string; code: string; name: string }[];
  return rows.map((u) => ({ id: u.id, code: u.code, name: u.name, label: `${u.code} ${u.name}` }));
}

/** 解析請求裡的 staff_type：沒帶回 undefined，不合法回 null。 */
export function parseStaffType(v: unknown): 'store' | 'hq' | undefined | null {
  if (v === undefined) return undefined;
  return v === 'store' || v === 'hq' ? v : null;
}
