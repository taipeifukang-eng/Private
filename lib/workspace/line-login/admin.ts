// 使用者管理的 LINE 登入功能（只在伺服器使用；呼叫端要先確認 lineLoginConfig() 有值才能呼叫）。
import { randomUUID } from "node:crypto";
import { isValidEmail, MAX_NAME_LENGTH } from "../auth-public";
import { checked, WorkspaceError, type Context } from "../server";
import { ADMIN_LEVEL_ROLE_CODES, isAdminLevelRoleCode } from "../user-management-rules";
import { isSearchableColleague } from "../calendar-rules";
import { hasPermission } from "@/lib/permissions/check";
import { displayEmail, INTERNAL_EMAIL_DOMAIN, isInternalEmail, lineStatusOf } from "./rules";

type Admin = Context["admin"];
type EmployeeRow = {
  employee_code: string | null;
  employee_name: string | null;
  current_position: string | null;
  is_active: boolean | null;
  employment_status: string | null;
  last_movement_date: string | null;
  store: any;
};

const PAGE = 1000;
/** PostgREST 一次最多 1000 筆，分頁讀完。 */
async function allRows<T = any>(query: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const data = (checked(await query(from, from + PAGE - 1)) || []) as T[];
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}
/** 員編比對：去頭尾空白（含全形）後轉大寫。 */
export const normalizeCode = (value: unknown) => String(value ?? "").trim().toUpperCase();
const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
const rowActive = (r: EmployeeRow) => r.is_active !== false && r.employment_status !== "resigned";

/** 有員工主檔、但每一筆都已離職或停用。 */
export function isResigned(rows: readonly EmployeeRow[]): boolean {
  return !isSearchableColleague({ disabled: false, employeeRows: rows });
}
export async function employeeRowsOf(admin: Admin, employeeCode: unknown): Promise<EmployeeRow[]> {
  const code = normalizeCode(employeeCode);
  if (!code) return [];
  return (checked(
    await admin.from("store_employees").select("employee_code,is_active,employment_status").ilike("employee_code", escapeLike(code)),
  ) || []) as unknown as EmployeeRow[];
}

/** GET 清單：幫每位使用者加上 LINE 狀態、是否只用 LINE、是否離職、是否管理員等級。 */
export async function lineUserFields(admin: Admin, users: any[], authEmails: Map<string, string>) {
  const [accounts, invites, employees] = await Promise.all([
    allRows((a, b) =>
      admin.from("line_login_accounts").select("user_id,display_name,picture_url,bound_at,last_login_at").order("user_id").range(a, b)),
    allRows((a, b) =>
      admin.from("line_login_invites").select("user_id,expires_at").is("used_at", null).is("revoked_at", null).order("id").range(a, b)),
    allRows<EmployeeRow>((a, b) =>
      admin.from("store_employees").select("employee_code,is_active,employment_status").order("id").range(a, b)),
  ]);
  const accountById = new Map<string, any>(accounts.map((r: any) => [r.user_id, r]));
  const inviteById = new Map<string, string>(invites.map((r: any) => [r.user_id, r.expires_at]));
  const rowsByCode = new Map<string, EmployeeRow[]>();
  for (const row of employees) {
    const code = normalizeCode(row.employee_code);
    if (code) rowsByCode.set(code, [...(rowsByCode.get(code) || []), row]);
  }
  return users.map((u) => {
    const account = accountById.get(u.id);
    const inviteExpiresAt = inviteById.get(u.id) ?? null;
    return {
      ...u,
      line: {
        status: lineStatusOf({ boundAt: account?.bound_at ?? null, inviteExpiresAt }),
        display_name: account?.display_name ?? null,
        picture_url: account?.picture_url ?? null,
        bound_at: account?.bound_at ?? null,
        last_login_at: account?.last_login_at ?? null,
        invite_expires_at: account ? null : inviteExpiresAt,
      },
      is_line_only: isInternalEmail(authEmails.get(u.id) ?? u.email),
      is_resigned: isResigned(rowsByCode.get(normalizeCode(u.employee_code)) || []),
      // 與資料庫 line_login_is_admin 相同：舊式身分 admin，或指派啟用且未到期的管理員等級角色。
      is_admin_level:
        u.role === "admin" ||
        (u.rbac_roles || []).some((r: any) => r.assignment_active && !r.is_expired && isAdminLevelRoleCode(r.code)),
    };
  });
}

/** 「新增使用者」用：從員工名單找人（排除離職，同員編多筆合併）。 */
export async function searchEmployees(ctx: Context, raw: string) {
  if (!(await hasPermission(ctx.user.id, "user.user.create"))) throw new WorkspaceError(403, "沒有此操作權限");
  // 逗號、括號、引號是篩選語法的一部分，% _ * 是萬用字元，一律去掉
  const keyword = raw.replace(/[%_*,()"\\]/g, " ").trim().slice(0, 50);
  if (keyword.length < 2) return [];
  const pattern = `%${keyword}%`;
  const columns = "employee_code,employee_name,current_position,is_active,employment_status,last_movement_date,store:stores(store_name)";
  const [byName, byCode] = await Promise.all([
    ctx.admin.from("store_employees").select("employee_code").ilike("employee_name", pattern).order("employee_code").limit(200),
    ctx.admin.from("store_employees").select("employee_code").ilike("employee_code", pattern).order("employee_code").limit(200),
  ]);
  const codes = Array.from(
    new Set([...((checked(byCode) || []) as any[]), ...((checked(byName) || []) as any[])].map((r) => r.employee_code).filter(Boolean)),
  ) as string[];
  if (!codes.length) return [];
  // 用找到的員編讀回全部列，跨店調動的人才能以在職那一列為準
  const rows = await allRows<EmployeeRow>((a, b) =>
    ctx.admin.from("store_employees").select(columns).in("employee_code", codes).order("id").range(a, b));
  const picked = new Map<string, EmployeeRow>();
  for (const row of rows) {
    const code = normalizeCode(row.employee_code);
    if (!code || !rowActive(row)) continue;
    const current = picked.get(code);
    if (!current || String(row.last_movement_date || "") > String(current.last_movement_date || "")) picked.set(code, row);
  }
  const list = Array.from(picked.entries()).sort(([a], [b]) => a.localeCompare(b)).slice(0, 30);
  if (!list.length) return [];
  const accounts = (checked(
    await ctx.admin.from("profiles").select("id,employee_code").in("employee_code", list.map(([code]) => code)),
  ) || []) as any[];
  const accountByCode = new Map<string, string>(accounts.map((p) => [normalizeCode(p.employee_code), p.id]));
  return list.map(([code, row]) => ({
    employee_code: code,
    name: row.employee_name || "",
    store: (Array.isArray(row.store) ? row.store[0] : row.store)?.store_name || "",
    position: row.current_position || "",
    account_id: accountByCode.get(code) || null,
  }));
}

/** 「新增使用者」可選的角色：啟用中、非管理員等級；沒有指派角色權限回空陣列。 */
export async function assignableRoles(ctx: Context) {
  if (!(await hasPermission(ctx.user.id, "role.user_role.assign"))) return [];
  const roles = (checked(
    await ctx.admin.from("roles").select("id,name,code,description").eq("is_active", true).order("name"),
  ) || []) as any[];
  return roles.filter((r) => !ADMIN_LEVEL_ROLE_CODES.includes(r.code));
}

function text(value: unknown, label: string, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new WorkspaceError(400, "欄位格式錯誤");
  const out = value.trim();
  if (out.length > max) throw new WorkspaceError(400, `${label}最多 ${max} 個字`);
  return out;
}
const ROLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 管理員直接建立帳號（不設密碼，之後用 LINE 綁定登入）。任何一步失敗就刪掉這次建立的帳號。 */
export async function createLineUser(ctx: Context, body: any) {
  if (!(await hasPermission(ctx.user.id, "user.user.create"))) throw new WorkspaceError(403, "沒有此操作權限");
  const fullName = text(body.full_name, "姓名", MAX_NAME_LENGTH);
  const employeeCode = normalizeCode(text(body.employee_code, "員工編號", 20));
  const department = text(body.department, "部門", 200);
  const jobTitle = text(body.job_title, "職稱", 200);
  const email = text(body.email, "Email", 254).toLowerCase();
  if (!fullName || !employeeCode) throw new WorkspaceError(400, "姓名及員工編號不可空白");
  if (email && (!isValidEmail(email) || isInternalEmail(email))) throw new WorkspaceError(400, "請輸入有效的電子郵件");
  if (body.role_ids !== undefined && !Array.isArray(body.role_ids)) throw new WorkspaceError(400, "角色格式錯誤");
  const roleIds: string[] = Array.from(new Set<string>(body.role_ids || []));
  if (roleIds.length > 20 || roleIds.some((r) => typeof r !== "string" || !ROLE_ID.test(r)))
    throw new WorkspaceError(400, "角色格式錯誤");

  let roles: any[] = [];
  if (roleIds.length) {
    if (!(await hasPermission(ctx.user.id, "role.user_role.assign")))
      throw new WorkspaceError(403, "沒有指派角色的權限");
    roles = (checked(await ctx.admin.from("roles").select("id,code,is_active").in("id", roleIds)) || []) as any[];
    if (roles.length !== roleIds.length || roles.some((r) => r.is_active !== true))
      throw new WorkspaceError(400, "選取的角色不存在或已停用，請重新整理後再試");
    if (roles.some((r) => isAdminLevelRoleCode(r.code)))
      throw new WorkspaceError(400, "不能在這裡指派管理員等級的角色。請先建立一般帳號，完成後再到角色管理加入");
  }

  const sameCode = async (exceptId?: string) => {
    let query = ctx.admin.from("profiles").select("id").ilike("employee_code", escapeLike(employeeCode));
    if (exceptId) query = query.neq("id", exceptId);
    return ((checked(await query.limit(1)) || []) as any[]).length > 0;
  };
  if (await sameCode()) throw new WorkspaceError(409, "員工編號已被其他使用者使用");

  const { data, error } = await ctx.admin.auth.admin.createUser({
    email: email || `${randomUUID()}@${INTERNAL_EMAIL_DOMAIN}`,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (error || !data?.user) {
    if (/already (been )?registered|already exists|duplicate/i.test(error?.message || ""))
      throw new WorkspaceError(409, "此 Email 已被其他帳號使用");
    throw new WorkspaceError(503, "建立帳號失敗，請稍後再試");
  }
  const userId = data.user.id;
  try {
    // 資料庫觸發已建立人員資料列，這裡補齊欄位（沒填 Email 的人存空字串，不存內部代號）
    checked(await ctx.admin.from("profiles").upsert({
      id: userId,
      email: displayEmail(email),
      full_name: fullName,
      employee_code: employeeCode,
      department: department || null,
      job_title: jobTitle || null,
      updated_at: new Date().toISOString(),
    }));
    // 兩人同時建立同一員編時，後檢查的一方撤回
    if (await sameCode(userId)) throw new WorkspaceError(409, "員工編號已被其他使用者使用");
    if (roleIds.length) {
      checked(await ctx.admin.from("user_roles").insert(
        roleIds.map((roleId) => ({ user_id: userId, role_id: roleId, assigned_by: ctx.user.id, is_active: true, expires_at: null })),
      ));
    }
    checked(await ctx.admin.rpc("line_login_log", {
      p_event: "user_created",
      p_actor: ctx.user.id,
      p_target: userId,
      p_detail: { employee_code: employeeCode, roles: roles.map((r) => r.code), has_email: Boolean(email) },
    }));
  } catch (failure) {
    const roleCleanup = await ctx.admin.from("user_roles").delete().eq("user_id", userId);
    const removed = await ctx.admin.auth.admin.deleteUser(userId);
    if (roleCleanup.error || removed.error) {
      console.error("建立使用者失敗後清除帳號未完成", { userId });
      throw new WorkspaceError(503, "建立帳號失敗，且未能完全清除，請到使用者清單確認");
    }
    throw failure;
  }
  return { id: userId, full_name: fullName, employee_code: employeeCode };
}
