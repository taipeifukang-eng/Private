// 盤點輪盤的前後端共用型別。規格：docs/vue-workspace/parity-plan/inventory-rotation-batch1-plan.md 第 4 節。
// 日期一律是 YYYY-MM-DD 文字（台北日曆日），月份是 YYYY-MM。百分比是 0～100。
export type RotationCaps = { plan: boolean; kpiOwn: boolean; manage: boolean; import: boolean };
export type RotationMember = { userId: string; name: string; employeeCode: string | null; isActive: boolean; startedOn: string; endedOn: string | null; version: number };
/** 本輪進度（以品項計）；syncedAt＝最後一次庫存同步，沒同步過是 null。 */
export type RotationProgress = { total: number; done: number; cycleNo: number | null; startedOn: string | null; syncedAt: string | null };
export type RotationStore = {
  id: string; code: string; name: string; isFranchise: boolean; ownerId: string | null;
  /** 目前負責人姓名（只有 plan／import／manage 有值；非主管的 ownerId 只認得自己）。 */
  ownerName?: string | null;
  lastCountedOn: string | null; countedThisMonth: number;
  /** 是否列入輪盤；scopeVersion 是儲存設定時要帶的版本（沒設定過是 null）。 */
  inScope: boolean; scopeNote: string | null; scopeVersion: number | null;
  /** 只有 plan／import／manage 且列入輪盤的門市有值。 */
  progress: RotationProgress | null;
};
export type RotationAssignment = { id: string; storeId: string; userId: string; from: string; to: string | null };
export type RotationTarget = { month: string /* YYYY-MM */; outingDaysPerWeek: number; storesPerDay: number; minItems: number; dailyMinItems: number; dailyGoalItems: number; closeWorkdays: number; version: number };
export type RotationSupportDay = { id: string; userId: string; day: string; fraction: 0.5 | 1; reasonType: string; note: string | null; status: 'pending' | 'approved' | 'rejected' | 'cancelled'; decideNote: string | null; version: number };
export type RotationSession = {
  id: string; storeId: string; planDate: string; userId: string; status: 'planned' | 'counted' | 'cancelled' | 'missed'; sameDayAdded: boolean; orderNo: string | null; totalItems: number | null; validItems: number | null; isClosing: boolean; source: string | null; startedAt: string | null; endedAt: string | null; note: string | null; reason: string | null; movedTo: string | null; version: number;
  cycleId: string | null;
  /** 選好的儲位代碼（'' ＝未設儲位）與個數。 */
  slots: string[]; slotCount: number;
  /** 排定中且有選儲位：這些儲位目前還沒盤的項數；其他情況 null。 */
  plannedItems: number | null;
  /** 目前匯入版本；沒匯入過是 null。 */
  importVersion: number | null;
};
export type RotationDayNote = { userId: string; day: string; reason: string; version: number };
export type KpiItem = {
  key: 'outing_days' | 'sessions' | 'two_store_rate' | 'daily_items' | 'close_time';
  target: number | null;
  /** 只有 daily_items 有：最低標準（target 是目標）。 */
  floor?: number | null;
  actual: number | null;
  /** min＝達最低標準但未達目標（只有 daily_items）。 */
  status: 'met' | 'min' | 'unmet' | 'none';
};
export type WeekRange = { start: string /* 週一 */; end: string /* 週日 */ };
export type WeekKpi = WeekRange & {
  applicable: boolean; inProgress: boolean;
  /** 不含 7～9 月的工作天數。 */
  workdays: number; deductedDays: number;
  items: KpiItem[]; invalidSessions: number; unmetDays: { day: string; done: number; required: number; reason: string | null }[];
};
/** 門市完成率：status 的 met＝達目標、min＝達最低標準、unmet＝落後、none＝尚無資料或當月沒有里程碑。 */
export type CoverageKpi = { /** 還沒同步過庫存的門市數（有值時不判斷達標）。 */ unsynced?: number; storeCount: number; total: number; done: number; pct: number | null; minPct: number | null; goalPct: number | null; status: KpiItem['status'] };
export type MemberKpi = { userId: string; month: string; calendarReady: boolean; weeks: WeekKpi[]; coverage: CoverageKpi };
export type RotationMilestone = { month: string; minPct: number; goalPct: number; version: number };

/** GET /overview 的回應。workdays 是該月的工作天日期清單；sessions／supportDays／dayNotes 含整週（weeks 頭尾跨到鄰月的日子）。 */
export type RotationOverview = {
  caps: RotationCaps;
  meId: string;
  today: string;
  month: string;
  calendarReady: boolean;
  workdays: string[];
  weeks: WeekRange[];
  members: RotationMember[];
  stores: RotationStore[];
  assignments: RotationAssignment[];
  target: RotationTarget | null;
  targets: RotationTarget[];
  milestones: RotationMilestone[];
  /** 列入輪盤門市中最舊與最新的庫存同步時間。 */
  syncedAt: { oldest: string | null; newest: string | null };
  sessions: RotationSession[];
  supportDays: RotationSupportDay[];
  dayNotes: RotationDayNote[];
  /** kpi 與 companyCoverage 沒有 kpiOwn／manage 時不回。 */
  kpi?: MemberKpi[];
  companyCoverage?: CoverageKpi;
  /** 只有主管有：所有月份的待核可支援日。 */
  pendingSupport?: RotationSupportDay[];
};
/** GET /candidates 的單筆。 */
export type RotationCandidate = { userId: string; name: string; employeeCode: string | null };

/** GET /stores/:id/progress */
export type RotationStoreProgress = {
  store: { id: string; code: string; name: string; inScope: boolean };
  cycle: { id: string; cycleNo: number; startedOn: string; note: string | null; version: number } | null;
  syncedAt: string | null; total: number; done: number;
  locations: { key: string; total: number; done: number; lastCountedOn: string | null }[];
};
/** GET /stores/:id/items?key= */
export type RotationLocationItems = { key: string; items: { code: string; name: string | null; unit: string | null; qty: number; counted: boolean; countedOn: string | null }[] };
/** GET /stores/:id/map；pages 為空＝這間店沒有圖。 */
export type RotationStoreMap = {
  pages: { title: string | null; mapYear: number | null; source: string | null; h: number; cells: [string, number, number, number, number][]; labels: [string, number, number][]; lines: [number, number, number, number][] }[];
  links: { key: string; cell: string; matched: number; total: number }[];
};
export type RotationImportAmounts = { netAmount: number; grossAmount: number; stockAmount: number };
/** POST /sessions/:id/import/preview */
export type RotationImportPreview = RotationImportAmounts & {
  sha256: string; version: number; nextImportVersion: number; fileName: string; storeCode: string; orderNo: string | null; settled: boolean;
  rowCount: number; itemCount: number; excludedCount: number; newCount: number; diffCount: number;
  locations: { key: string; count: number; diffCount: number }[];
  warnings: string[];
};
/** POST /sessions/:id/import */
export type RotationImportResult = RotationImportAmounts & {
  success: true; id: string; status: 'counted'; version: number; importId: string; importVersion: number; cycleId: string; cycleNo: number;
  rowCount: number; itemCount: number; validItems: number; diffCount: number; warnings: string[];
};
export type RotationImportVersion = RotationImportAmounts & {
  importId: string; version: number; isCurrent: boolean; fileName: string; orderNo: string | null; settled: boolean;
  rowCount: number; itemCount: number; diffCount: number; importedAt: string; importedByName: string | null;
};
/** GET /sessions/:id/import；diffs 依盤差金額絕對值由大到小（不含排除品項）。 */
export type RotationImportSummary = {
  session: { id: string; version: number; status: RotationSession['status'] };
  current: RotationImportVersion | null;
  diffs: { code: string; name: string | null; unit: string | null; locationKey: string; diffQty: number; diffCost: number; diffMemberAmount: number; stockQty: number }[];
  versions: RotationImportVersion[];
};
