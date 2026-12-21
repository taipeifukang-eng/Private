import { checked, uuid, WorkspaceError, requireCapability, type Context } from "@/lib/workspace/server";
import { authorizeCampaignStoreWrite, CAMPAIGN_PERM, evaluateCampaignAudience, hasCampaignPublishedAccess, loadCampaignViewer } from "@/lib/campaign-access";
import { addDays, effectiveSupportDates, scheduleDates, type CrossAssignment } from "@/lib/workspace/campaign-rules";

/**
 * 開幕活動跨活動衝突提醒用的唯讀資料（2026-12-17 F1）。只提醒、不阻擋，不新增資料庫物件。
 * 只回提醒需要的最少欄位（員編、日期、活動名稱、門市代碼與名稱；排程提醒另需門市 id 對應督導），
 * 且只給「本來就能編輯該排程／該支援指派」的人，授權規則與整批 PUT 相同。
 * 支援提醒只回前端傳入的候選員編；其他活動名稱只給有權檢視該活動的人（否則顯示「其他活動」）。
 * 讀滿 MAX_ROWS 會標 truncated，前端要提示「提醒資料不完整」。
 */
const SLACK_DAYS = 366;
const PAGE = 1000;
const MAX_ROWS = 10000;

type Flag = { truncated: boolean };
async function pageAll(build: () => any, flag?: Flag): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    if (from >= MAX_ROWS) {
      if (flag) flag.truncated = true;
      break;
    }
    const rows = (checked(await build().range(from, from + PAGE - 1)) as any[]) || [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

/** 其他「啟用中」活動（is_active 為 null 視為啟用），期間與本活動的日期範圍有交集者。 */
async function otherActiveCampaigns(ctx: Context, campaignId: string, start: string, end: string, flag?: Flag) {
  const lo = addDays(start, -SLACK_DAYS);
  const hi = addDays(end, SLACK_DAYS);
  const rows = (await pageAll(() =>
    ctx.admin
      .from("campaigns")
      .select("id,name,start_date,end_date,published_to_supervisors,published_to_store_managers,published_to_inventory_team")
      .neq("id", campaignId)
      .or("is_active.is.null,is_active.eq.true")
      .lte("start_date", hi)
      .gte("end_date", lo)
      .order("id"),
    flag,
  )) as { id: string; name: string; published_to_supervisors?: boolean | null; published_to_store_managers?: boolean | null; published_to_inventory_team?: boolean | null }[];
  return { campaigns: rows, lo, hi };
}

/** 其他活動的顯示名稱：manage 或對該活動有檢視權（已發布給其身分）才給真名，否則「其他活動」。 */
async function nameResolver(ctx: Context, campaigns: { id: string; name: string; published_to_supervisors?: boolean | null; published_to_store_managers?: boolean | null; published_to_inventory_team?: boolean | null }[]) {
  const all = ctx.has(CAMPAIGN_PERM.manage);
  const viewer = all ? null : await loadCampaignViewer(ctx.auth, ctx.user.id);
  const names = new Map<string, string>();
  for (const c of campaigns) {
    const ok = all || (viewer && hasCampaignPublishedAccess(evaluateCampaignAudience(viewer, c)));
    names.set(c.id, ok ? c.name : "其他活動");
  }
  return names;
}

async function thisCampaign(ctx: Context, campaignId: string) {
  const c = checked(await ctx.admin.from("campaigns").select("id,name,start_date,end_date").eq("id", campaignId).maybeSingle()) as any;
  if (!c) throw new WorkspaceError(404, "找不到此活動");
  return c as { id: string; name: string; start_date: string; end_date: string };
}

const chunk = <T,>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/** (a) 排程提醒：其他啟用中活動的門市排程日期（只回落在本活動前後各約 1 年內的日期）。 */
export async function crossScheduleRows(ctx: Context, campaignId: string) {
  requireCapability(ctx, ["activity.campaign.edit", "activity.manage"]);
  const me = await thisCampaign(ctx, campaignId);
  const flag: Flag = { truncated: false };
  const { campaigns, lo, hi } = await otherActiveCampaigns(ctx, campaignId, me.start_date, me.end_date, flag);
  const names = await nameResolver(ctx, campaigns);
  const out: { store_id: string; campaign_name: string; activity_dates: string[] }[] = [];
  for (const ids of chunk(campaigns.map((c) => c.id), 40)) {
    const rows = await pageAll(() => ctx.admin.from("campaign_schedules").select("campaign_id,store_id,activity_date,activity_dates").in("campaign_id", ids).order("campaign_id").order("store_id"), flag);
    for (const r of rows) {
      const dates = scheduleDates(r).filter((d) => d >= lo && d <= hi);
      if (dates.length) out.push({ store_id: r.store_id, campaign_name: names.get(r.campaign_id) || "其他活動", activity_dates: dates });
    }
  }
  return { rows: out, truncated: flag.truncated };
}

/** F3：本活動所有門市的支援人員（縮減日期前確認用）。授權與排程 PUT 相同，不受檢視範圍過濾，因為觸發器會修剪所有門市。 */
export async function supportImpactRows(ctx: Context, campaignId: string) {
  requireCapability(ctx, ["activity.campaign.edit", "activity.manage"]);
  await thisCampaign(ctx, campaignId);
  const flag: Flag = { truncated: false };
  const rows = (await pageAll(() => ctx.admin.from("campaign_support_staff").select("employee_code,employee_name,requesting_store_id,support_dates").eq("campaign_id", campaignId).order("requesting_store_id").order("id"), flag)) as any[];
  return {
    rows: rows.map((r) => ({ employee_code: r.employee_code, employee_name: r.employee_name, requesting_store_id: r.requesting_store_id, support_dates: Array.isArray(r.support_dates) ? r.support_dates : null })),
    truncated: flag.truncated,
  };
}

/** (b) 支援指派提醒：只回與「前往門市排程日期」有交集的其他指派（一人一天一列）。 */
export async function crossSupportRows(ctx: Context, campaignId: string, supportRequestId: string, employeeCodes: string[]) {
  const sr = checked(await ctx.admin.from("campaign_support_requests").select("campaign_id,requesting_store_id,supporting_store_id").eq("id", supportRequestId).maybeSingle()) as any;
  if (!sr || sr.campaign_id !== campaignId) throw new WorkspaceError(404, "找不到支援需求");
  // 授權與整批 PUT（supportStaff）相同：請求門市或支援門市任一為被任命門市，或持 activity.manage。
  let auth: any = { ok: false, status: 403, error: "權限不足" };
  for (const sid of [sr.supporting_store_id, sr.requesting_store_id]) {
    auth = await authorizeCampaignStoreWrite(ctx.auth, ctx.user.id, campaignId, [sid], [], [], [CAMPAIGN_PERM.supportAssignEdit]);
    if (auth.ok) break;
  }
  if (!auth.ok) throw new WorkspaceError(auth.status, auth.error);

  // 只回前端傳入的候選員編（員編大小寫、前後空白都容忍），不回其他人的資料。
  const codes = Array.from(new Set(employeeCodes.flatMap((c) => { const t = String(c || "").trim(); return t ? [t, t.toUpperCase(), t.toLowerCase()] : []; })));
  if (!codes.length) return { rows: [] as CrossAssignment[], truncated: false };

  const flag: Flag = { truncated: false };
  const me = await thisCampaign(ctx, campaignId);
  const mySchedules = (await pageAll(() => ctx.admin.from("campaign_schedules").select("store_id,activity_date,activity_dates").eq("campaign_id", campaignId).order("store_id"), flag)) as any[];
  const mine = new Set(scheduleDates(mySchedules.find((s) => s.store_id === sr.requesting_store_id) || {}));
  if (!mine.size) return { rows: [] as CrossAssignment[], truncated: flag.truncated };

  const storeIds = new Set<string>();
  const rows: any[] = [];
  const push = (code: string, date: string, kind: "support" | "own", campaign_name: string, store: string) => {
    if (mine.has(date)) {
      storeIds.add(store);
      rows.push({ employee_code: code, date, kind, campaign_name, _store: store });
    }
  };

  // 本活動各門市的本店人員（日期用該門市排程日期）
  const own = (await pageAll(() => ctx.admin.from("campaign_store_own_staff").select("store_id,employee_code").eq("campaign_id", campaignId).in("employee_code", codes).order("store_id").order("employee_code"), flag)) as any[];
  const mySchedDates = new Map(mySchedules.map((s) => [s.store_id, scheduleDates(s)]));
  for (const o of own) for (const d of mySchedDates.get(o.store_id) || []) push(o.employee_code, d, "own", me.name, o.store_id);

  // 其他啟用中活動的支援人員（無 support_dates 的舊資料用該門市排程日期）
  const { campaigns } = await otherActiveCampaigns(ctx, campaignId, me.start_date, me.end_date, flag);
  const names = await nameResolver(ctx, campaigns);
  for (const ids of chunk(campaigns.map((c) => c.id), 40)) {
    const staff = (await pageAll(() => ctx.admin.from("campaign_support_staff").select("campaign_id,requesting_store_id,employee_code,support_dates").in("campaign_id", ids).in("employee_code", codes).order("campaign_id").order("id"), flag)) as any[];
    if (!staff.length) continue;
    const sched = (await pageAll(() => ctx.admin.from("campaign_schedules").select("campaign_id,store_id,activity_date,activity_dates").in("campaign_id", ids).order("campaign_id").order("store_id"), flag)) as any[];
    const bySt = new Map(sched.map((s) => [s.campaign_id + "|" + s.store_id, scheduleDates(s)]));
    for (const s of staff) {
      const days = effectiveSupportDates(s, bySt.get(s.campaign_id + "|" + s.requesting_store_id));
      for (const d of days) push(s.employee_code, d, "support", names.get(s.campaign_id) || "其他活動", s.requesting_store_id);
    }
  }

  const stores = new Map<string, { store_code: string; store_name: string }>();
  for (const ids of chunk(Array.from(storeIds), 100)) {
    const list = checked(await ctx.admin.from("stores").select("id,store_code,store_name").in("id", ids)) as any[];
    for (const s of list || []) stores.set(s.id, { store_code: s.store_code, store_name: s.store_name });
  }
  const result: CrossAssignment[] = rows.map(({ _store, ...r }) => ({ ...r, store_code: stores.get(_store)?.store_code ?? null, store_name: stores.get(_store)?.store_name ?? null }));
  return { rows: result, truncated: flag.truncated };
}

export async function crossWarningsGet(ctx: Context, p: URLSearchParams) {
  const campaignId = p.get("campaign_id");
  if (!uuid(campaignId)) throw new WorkspaceError(400, "活動識別不正確");
  const scope = p.get("scope");
  if (scope === "schedules") return crossScheduleRows(ctx, campaignId);
  if (scope === "supportImpact") return supportImpactRows(ctx, campaignId);
  if (scope === "support") {
    const req = p.get("support_request_id");
    if (!uuid(req)) throw new WorkspaceError(400, "支援需求識別不正確");
    const codes = (p.get("employee_codes") || "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 200);
    return crossSupportRows(ctx, campaignId, req, codes);
  }
  throw new WorkspaceError(400, "不支援的提醒範圍");
}
