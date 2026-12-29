// 同事搜尋（年度行事曆 Q18 與工作安排成員管理共用）：姓名或員編比對，排除停用帳號與已離職／停用的員工。
import { isSearchableColleague, PEOPLE_RESULT_LIMIT } from "./calendar-rules";
import { checked, type Context } from "./server";

export type ActivePerson = { id: string; name: string; employeeCode: string | null; title: string | null };

/** query 需先經 normalizePeopleQuery；excludeId 是不要列出的帳號（行事曆分享排除自己）。 */
export async function searchActivePeople(ctx: Pick<Context, "admin">, query: string, excludeId?: string): Promise<ActivePerson[]> {
  const pattern = `%${query.replace(/[,%()]/g, " ").trim()}%`;
  // 比舊版多抓一些候選（60），因為停用與離職的人會在後面被排除。
  const [byName, byCode] = await Promise.all([
    ctx.admin.from("profiles").select("id, full_name, employee_code, job_title").ilike("full_name", pattern).limit(60),
    ctx.admin.from("profiles").select("id, full_name, employee_code, job_title").ilike("employee_code", pattern).limit(60),
  ]);
  const found: any[] = [...(checked(byName as any) as any[]), ...(checked(byCode as any) as any[])];
  const candidates = new Map<string, ActivePerson>();
  for (const p of found) {
    if (!p.id || p.id === excludeId) continue;
    candidates.set(p.id, { id: p.id, name: p.full_name || "未設定姓名", employeeCode: p.employee_code || null, title: p.job_title || null });
  }
  const list = Array.from(candidates.values()).slice(0, 100);
  const codes = Array.from(new Set(list.map((p) => p.employeeCode).filter(Boolean))) as string[];
  const employeeRows = codes.length
    ? (checked(
        await ctx.admin.from("store_employees").select("employee_code, is_active, employment_status").in("employee_code", codes),
      ) as any[])
    : [];
  const rowsByCode = new Map<string, any[]>();
  for (const r of employeeRows) rowsByCode.set(r.employee_code, [...(rowsByCode.get(r.employee_code) || []), r]);
  // 停用：登入帳號的封鎖時間尚未到期（與使用者管理的停用判定相同）。
  const disabled = new Set<string>();
  for (let i = 0; i < list.length; i += 20) {
    await Promise.all(
      list.slice(i, i + 20).map(async (p) => {
        const { data } = await ctx.admin.auth.admin.getUserById(p.id);
        const until = data?.user?.banned_until;
        if (until && Date.parse(until) > Date.now()) disabled.add(p.id);
      }),
    );
  }
  return list
    .filter((p) => isSearchableColleague({ disabled: disabled.has(p.id), employeeRows: p.employeeCode ? rowsByCode.get(p.employeeCode) || [] : [] }))
    .slice(0, PEOPLE_RESULT_LIMIT);
}
