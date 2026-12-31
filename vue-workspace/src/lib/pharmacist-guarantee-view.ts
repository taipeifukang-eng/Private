// 藥師服務年限保證金：畫面純邏輯（文字、篩選、表單組成、匯出格式）。金額規則不在這裡，一律用伺服器回傳值。
import { addMonths, isFranchisePharmacist, lastDay, noticeDeadline, payDate } from "../../../lib/workspace/pharmacist-guarantee/months";
import type {
  AdjustmentKind, Approval, ExportRow, PgAdjustmentBody, PgCaps, PgContractItem, PgEndRequest, PgMonth, PgRate,
  PgImportOptions, PgImportPreview, PgPending, RefundStatus,
} from "../../../lib/workspace/pharmacist-guarantee/wire";

export { addMonths, isFranchisePharmacist, lastDay, noticeDeadline };

export const money = (n: number | null | undefined) => (n ?? 0).toLocaleString("en-US");
export const dash = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
export const fmtTime = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false }) : "—";

/* ---------------- 頁面模式與子分頁 ---------------- */
/** 藥師管理頁要顯示哪些東西。pharmacistManagement 明確為 false 時，不可呼叫原藥師 API。 */
export function pharmacistPageMode(capabilities: unknown): { original: boolean; guarantee: boolean } {
  const c = (capabilities ?? {}) as { pharmacistGuarantee?: boolean; pharmacistManagement?: boolean };
  return { original: c.pharmacistManagement !== false, guarantee: c.pharmacistGuarantee === true };
}

export type PgSubTab = "month" | "contracts" | "franchise" | "pending" | "refunds" | "rates" | "import";
export function subTabs(caps: PgCaps, isEmpty: boolean, pending: number): { key: PgSubTab; label: string; badge: number }[] {
  const tabs: { key: PgSubTab; label: string; badge: number }[] = [
    { key: "month", label: "每月名單", badge: 0 },
    { key: "contracts", label: "合約", badge: 0 },
    { key: "franchise", label: "加盟店藥師", badge: 0 },
    { key: "pending", label: "待處理", badge: pending },
    { key: "refunds", label: "退款", badge: 0 },
    { key: "rates", label: "金額表", badge: 0 },
  ];
  if (caps.admin && isEmpty) tabs.push({ key: "import", label: "匯入舊資料", badge: 0 });
  return tabs;
}

/* ---------------- 每月名單 ---------------- */
const monthNo = (m: string) => Number(m.slice(5, 7));
/** 「12 月份（1/15 發放）」 */
export function monthHeading(month: string): string {
  const pay = payDate(month);
  return `${monthNo(month)} 月份（${Number(pay.slice(5, 7))}/${Number(pay.slice(8, 10))} 發放）`;
}
export const MONTH_STATE: Record<PgMonth["state"], string> = { draft: "草稿（尚未確認）", confirmed: "已確認鎖定", future: "尚未到確認時間" };

/** 只留直營（franchise=false）或加盟店藥師（franchise=true）。 */
export const byFranchise = <T extends { employee_code: string }>(list: T[], franchise: boolean): T[] =>
  list.filter((x) => isFranchisePharmacist(x.employee_code) === franchise);
/** 「不能確認」的原因是不是加盟店藥師造成的：原因文字固定帶「（員編）」。 */
export const isFranchiseBlocker = (reason: string): boolean =>
  Array.from(reason.matchAll(/（([^（）]+)）/g)).some((x) => isFranchisePharmacist(x[1]));
/** 人數與總額，算法同 calc.ts 的 monthDraft：人數＝金額大於 0 的不重複員編。 */
export function lineSummary(lines: { employee_code: string; amount: number }[]): { people: number; total: number } {
  return {
    people: new Set(lines.filter((l) => l.amount > 0).map((l) => l.employee_code.trim().toUpperCase())).size,
    total: lines.reduce((s, l) => s + l.amount, 0),
  };
}

/** 匯出按鈕不可按的原因；空字串＝可以匯出。 */
export function exportBlockReason(m: Pick<PgMonth, "state" | "month">): string {
  return m.state === "confirmed" ? "" : `只能匯出已確認的月份，請先確認 ${m.month} 名單`;
}

export const EXPORT_HEADER = ["門市代號", "月份", "員編", "姓名", "藥師服務年限保證金", "備註"];
/** 匯出內容：欄位與順序固定；代號與員編是文字、金額是數字；金額 0 不列、不加總計列。 */
export function exportAoa(rows: ExportRow[]): Array<Array<string | number>> {
  return [
    EXPORT_HEADER,
    ...rows
      .filter((r) => Number(r.amount) !== 0)
      .map((r) => [String(r.store_code), String(r.month), String(r.employee_code), r.employee_name, Number(r.amount), r.note ?? ""]),
  ];
}
export const exportName = (month: string) => `藥師服務年限保證金_${month}.xlsx`;

export function lineTags(l: { status: string; hold: boolean; auto_renewed: boolean; term_month_no: number }): string[] {
  const tags: string[] = [];
  if (l.status === "paused") tags.push("留停不發");
  if (l.status === "makeup_only") tags.push("僅補扣");
  if (l.hold) tags.push("跨區暫停");
  if (l.auto_renewed && l.term_month_no === 1 && l.status === "pay") tags.push("本月自動續約");
  return tags;
}

/* ---------------- 合約 ---------------- */
export const TERM_LABEL = (years: number) => `${years} 年`;
export const CONTRACT_STATUS: Record<PgContractItem["status"], string> = {
  upcoming: "尚未起算",
  active: "進行中",
  paused: "留停暫停",
  stopping: "停發待結案",
  ended: "已結束",
};
export const END_TYPE: Record<string, string> = {
  resigned: "離職",
  breach: "違約終止",
  converted: "公司改約",
  expired: "期滿不續約／改年限",
  void: "已作廢",
};
export const ORIGIN: Record<string, string> = { new: "新簽", renegotiated: "公司改約", term_change: "改年限", import: "舊資料匯入" };
export const contractStatusText = (c: Pick<PgContractItem, "status" | "end_type">) =>
  c.status === "ended" && c.end_type ? `已結束（${END_TYPE[c.end_type]}）` : CONTRACT_STATUS[c.status];

export interface ContractFilter {
  search: string;
  status: string;
  term: string;
  region: string;
  due: string;
}
export const emptyFilter = (): ContractFilter => ({ search: "", status: "", term: "", region: "", due: "" });
/** 未結束的在前、已結束的在後；同組依員編（自然排序），同員編起算月新的在前。 */
function compareContracts(a: PgContractItem, b: PgContractItem): number {
  return (
    Number(a.status === "ended") - Number(b.status === "ended") ||
    a.employee_code.localeCompare(b.employee_code, "en", { numeric: true }) ||
    String(b.start_month ?? "").localeCompare(String(a.start_month ?? ""))
  );
}
export function filterContracts(list: PgContractItem[], f: ContractFilter): PgContractItem[] {
  const q = f.search.trim().toLowerCase();
  return list.filter(
    (c) =>
      (!q || [c.employee_code, c.employee_name].some((v) => v.toLowerCase().includes(q))) &&
      (!f.status || c.status === f.status) &&
      (!f.term || String(c.term_years) === f.term) &&
      (!f.region || c.region_key === f.region) &&
      (!f.due || (c.status !== "ended" && c.due_month === f.due)),
  ).sort(compareContracts);
}

/* ---------------- 經理同意 ---------------- */
export interface ApprovalForm {
  approver: string;
  approved_on: string;
  reason: string;
}
export const emptyApproval = (): ApprovalForm => ({ approver: "", approved_on: "", reason: "" });
export function approvalProblem(a: ApprovalForm): string {
  if (!a.approver.trim()) return "請填寫同意經理";
  if (!a.approved_on) return "請填寫同意日期";
  if (!a.reason.trim()) return "請填寫原因";
  return "";
}
const approvalOf = (a: ApprovalForm): Approval => ({ approver: a.approver.trim(), approved_on: a.approved_on, reason: a.reason.trim() });

export const EVENT_LABEL: Record<string, string> = {
  adjust_delete: "刪除補發扣回",
  adjust_save: "儲存補發扣回",
  contract_create: "新增合約",
  contract_end: "終止合約",
  contract_reopen: "撤銷終止",
  contract_update: "修改合約資料",
  contract_void: "作廢合約",
  import: "匯入舊資料",
  month_confirm: "確認每月名單",
  month_unlock: "解除鎖定",
  rate_delete: "刪除金額表",
  rate_save: "儲存金額表",
  refund_step: "退款狀態變更",
};

/* ---------------- 終止 ---------------- */
export type EndKind = PgEndRequest["type"];
export const END_CHOICES: { value: EndKind; label: string; hint: string }[] = [
  { value: "resigned", label: "離職", hint: "依人員異動的離職紀錄，離職日＝最後上班日；本期沒做滿要退本期已發。" },
  { value: "breach", label: "違約終止", hint: "例如跨區調動後藥師不改約；退本期已發。" },
  { value: "converted", label: "公司改約", hint: "公司主動提出，舊約已發不用退，同時建立新約。" },
  { value: "expired", label: "期滿不續約／改年限", hint: "要在期滿日往前 1 個月通知；逾期要經理同意。" },
];

export interface EndForm {
  type: EndKind | "";
  endDate: string;
  noticeDate: string;
  note: string;
  waive: boolean;
  approval: ApprovalForm;
  waiveApproval: ApprovalForm;
  /** 期滿時是否改年限（建立新約） */
  changeTerm: boolean;
  newTerm: 1 | 2;
  newException: boolean;
  exception: ApprovalForm;
}
export const emptyEndForm = (): EndForm => ({
  type: "", endDate: "", noticeDate: "", note: "", waive: false, approval: emptyApproval(), waiveApproval: emptyApproval(),
  changeTerm: false, newTerm: 2, newException: false, exception: emptyApproval(),
});

export const isLateNotice = (noticeDate: string, dueMonth: string) => !!noticeDate && noticeDate > noticeDeadline(dueMonth);
const needsException = (f: EndForm) => f.newException && (f.type === "converted" || (f.type === "expired" && f.changeTerm));
export const needsApproval = (f: EndForm, dueMonth: string) => f.type === "converted" || (f.type === "expired" && isLateNotice(f.noticeDate, dueMonth));

/** 表單 → 請求；缺欄位時回傳要提醒使用者的中文。 */
export function buildEndRequest(f: EndForm, contract: Pick<PgContractItem, "due_month">): { request: PgEndRequest | null; problem: string } {
  const fail = (problem: string) => ({ request: null, problem });
  if (!f.type) return fail("請先選擇終止原因");
  const endDate = f.type === "expired" ? lastDay(contract.due_month) : f.endDate;
  if (!endDate) return fail(f.type === "resigned" ? "請填寫離職日" : f.type === "breach" ? "請填寫違約終止日" : "請填寫改約簽約日");
  if (f.type === "expired" && !f.noticeDate) return fail("請填寫通知日");
  const request: PgEndRequest = { type: f.type, endDate };
  if (f.note.trim()) request.note = f.note.trim();
  if (f.type === "expired") request.noticeDate = f.noticeDate;
  if (needsApproval(f, contract.due_month)) {
    const p = approvalProblem(f.approval);
    if (p) return fail(`${f.type === "converted" ? "改約同意" : "逾期通知同意"}：${p}`);
    request.approval = approvalOf(f.approval);
  }
  if (f.waive && (f.type === "resigned" || f.type === "breach")) {
    const p = approvalProblem(f.waiveApproval);
    if (p) return fail(`免退：${p}`);
    request.waive = approvalOf(f.waiveApproval);
  }
  if (needsException(f)) {
    const p = approvalProblem(f.exception);
    if (p) return fail(`破例起算：${p}`);
  }
  if (f.type === "converted" || (f.type === "expired" && f.changeTerm)) {
    request.newContract = {
      term_years: f.newTerm,
      ...(f.type === "converted" ? { sign_date: endDate } : {}),
      ...(needsException(f) ? { exception: approvalOf(f.exception) } : {}),
    };
  }
  return { request, problem: "" };
}
/** 離職待處理訊息裡帶的離職日 */
export const dateInMessage = (message: string) => /\d{4}-\d{2}-\d{2}/.exec(message)?.[0] ?? "";

/* ---------------- 待處理 ---------------- */
export const PENDING_LABEL: Record<PgPending["type"], string> = {
  cross_region: "跨區調動",
  cross_returned: "跨區後已調回",
  import_cross_region: "舊資料跨區",
  conflict: "合約起訖矛盾",
  resigned: "離職待結案",
  import_resigned: "舊資料離職",
  mismatch: "與已發不一致",
  clawback_after_end: "結束後扣回",
  missing_end_date: "缺離職日",
};
export type PendingAction = "converted" | "breach" | "resigned" | "adjust" | "view";
export function pendingActions(p: PgPending, caps: PgCaps): { key: PendingAction; label: string }[] {
  const view = { key: "view" as const, label: "查看合約" };
  if (!caps.edit) return [view];
  if (p.type === "cross_region" && !p.needs_reopen)
    return [{ key: "converted", label: "公司同意改約" }, { key: "breach", label: "違約終止" }, view];
  if (p.type === "resigned") return [{ key: "resigned", label: "結案並處理退款" }, view];
  if (p.type === "mismatch") return [{ key: "adjust", label: "新增補發扣回" }, view];
  return [view];
}

/* ---------------- 補發扣回 ---------------- */
export const ADJUST_KIND: Record<AdjustmentKind, string> = { makeup: "補發", clawback: "扣回", leave_clawback: "留停扣回" };
export interface AdjustForm {
  id: string;
  contract_id: string;
  kind: AdjustmentKind;
  pay_month: string;
  target_month: string;
  /** 畫面一律填正數，正負號由類型決定 */
  amount: number | "";
  reason: string;
}
export const signedAmount = (kind: AdjustmentKind, amount: number) => (kind === "makeup" ? 1 : -1) * Math.abs(amount);
export function buildAdjustment(f: AdjustForm, version: number): { body: PgAdjustmentBody | null; problem: string } {
  const fail = (problem: string) => ({ body: null, problem });
  if (!f.contract_id) return fail("請選擇合約");
  if (!f.pay_month) return fail("請填寫併入月份");
  if (!f.target_month) return fail("請填寫對應的服務月份");
  if (f.target_month > f.pay_month) return fail("對應的服務月份不可晚於併入月份");
  if (!Number.isInteger(f.amount) || Number(f.amount) <= 0) return fail("金額請填大於 0 的整數（扣回也填正數，系統會自動扣）");
  if (!f.reason.trim()) return fail("請填寫原因");
  return {
    body: {
      version, ...(f.id ? { id: f.id } : {}), contract_id: f.contract_id, kind: f.kind, pay_month: f.pay_month,
      target_month: f.target_month, amount: signedAmount(f.kind, Number(f.amount)), reason: f.reason.trim(),
    },
    problem: "",
  };
}

/* ---------------- 退款 ---------------- */
export const REFUND_STATUS: Record<RefundStatus, string> = { pending: "待確認", confirmed: "已確認", collected: "已收回", waived: "免退" };
export interface RefundAction {
  to: RefundStatus;
  label: string;
  /** date：要填日期；waiver：要經理同意；reason：退回要寫原因 */
  needs: "date" | "waiver" | "reason";
}
export function refundActions(status: RefundStatus): RefundAction[] {
  if (status === "pending") return [{ to: "confirmed", label: "確認退款", needs: "date" }, { to: "waived", label: "免退", needs: "waiver" }];
  if (status === "confirmed") return [{ to: "collected", label: "已收回", needs: "date" }, { to: "pending", label: "退回待確認", needs: "reason" }];
  if (status === "collected") return [{ to: "confirmed", label: "退回已確認", needs: "reason" }];
  return [{ to: "pending", label: "退回待確認", needs: "reason" }];
}

/* ---------------- 金額表 ---------------- */
export const COUNTY_LIST = [
  "台北市", "新北市", "基隆市", "桃園市", "新竹市", "新竹縣", "苗栗縣", "台中市", "彰化縣", "南投縣", "雲林縣",
  "嘉義市", "嘉義縣", "台南市", "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "台東縣", "澎湖縣", "金門縣", "連江縣",
];
export const newRegionKey = (regions: { key: string }[]) => {
  let n = 1;
  while (regions.some((r) => r.key === `region${n}`)) n++;
  return `region${n}`;
};
export const rateLockText = (r: Pick<PgRate, "locked" | "in_use">) =>
  r.in_use ? "已被合約使用，不可修改；要調整請新增版本" : r.locked ? "已用於確認月份，不可修改；要調整請新增版本" : "";

/* ---------------- 匯入 ---------------- */
export interface ImportDecisionForm {
  end_date: string;
  refund_status: string;
  waiver: ApprovalForm;
}
export function decisionForms(preview: Pick<PgImportPreview, "decisions">, previous: Record<string, ImportDecisionForm> = {}) {
  const out: Record<string, ImportDecisionForm> = {};
  for (const d of preview.decisions)
    out[d.employee_code] = previous[d.employee_code] ?? { end_date: d.end_date || "", refund_status: "", waiver: emptyApproval() };
  return out;
}
/** 有退款金額但還沒選退款狀態的人（沒有預設值，每筆都要自己選）。 */
export function missingRefundStatus(decisions: PgImportPreview["decisions"], forms: Record<string, ImportDecisionForm>): string[] {
  return decisions
    .filter((d) => d.refund_amount && !forms[d.employee_code]?.refund_status)
    .map((d) => `${d.employee_code} ${d.employee_name}`);
}
export function buildImportOptions(through: string, forms: Record<string, ImportDecisionForm>): { options: PgImportOptions; problem: string } {
  const decisions: NonNullable<PgImportOptions["decisions"]> = {};
  let problem = "";
  for (const [code, f] of Object.entries(forms)) {
    const d: NonNullable<PgImportOptions["decisions"]>[string] = {};
    if (f.end_date) d.end_date = f.end_date;
    if (f.refund_status) d.refund_status = f.refund_status as RefundStatus;
    if (f.refund_status === "waived") {
      const p = approvalProblem(f.waiver);
      if (p && !problem) problem = `${code} 免退：${p}`;
      d.waiver = approvalOf(f.waiver);
    }
    if (Object.keys(d).length) decisions[code] = d;
  }
  return { options: { ...(through ? { through } : {}), decisions }, problem };
}
export function groupDifferences(list: PgImportPreview["differences"]) {
  const map = new Map<string, PgImportPreview["differences"]>();
  for (const d of list) map.set(d.reason, [...(map.get(d.reason) ?? []), d]);
  return Array.from(map, ([reason, items]) => ({ reason, items }));
}
