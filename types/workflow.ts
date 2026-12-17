// SubStep: A child step under a main step
export interface SubStep {
  id: string;
  label: string;
  description?: string;
  required: boolean;
  planned_start_date?: string | null;
  planned_end_date?: string | null;
}

// WorkflowStep: The structure stored in JSONB for dynamic steps
export interface WorkflowStep {
  id: string;
  label: string;
  description?: string;
  required: boolean;
  planned_start_date?: string | null;
  planned_end_date?: string | null;
  subSteps?: SubStep[];  // Optional sub-steps under this step
}

// DepartmentSection: A group of steps assigned to a specific department
export interface DepartmentSection {
  id: string;
  department: string;
  assigned_users: string[];
  steps: WorkflowStep[];
}

// Template: Stores the flow design
export interface Template {
  id: string;
  title: string;
  description: string | null;
  created_by: string | null;
  steps_schema: WorkflowStep[];  // Legacy: flat steps (for backward compatibility)
  sections?: DepartmentSection[]; // New: department-based sections
  created_at: string;
}

// Assignment: An instance of a template assigned to a user
export interface Assignment {
  id: string;
  template_id: string | null;
  assigned_to: string | null;
  status: 'pending' | 'in_progress' | 'completed';
  department: string | null; // Department of the task creator
  planned_start_date: string | null;
  planned_end_date: string | null;
  completed_at: string | null; // When the task was completed
  archived: boolean; // Whether the task is archived
  archived_at: string | null; // When the task was archived
  archived_by: string | null; // Who archived the task
  created_at: string;
}

// AssignmentCollaborator: Junction table for multi-user assignments
export interface AssignmentCollaborator {
  id: string;
  assignment_id: string;
  user_id: string;
  section_id?: string | null; // Which section this user is assigned to
  created_at: string;
}

// Log: The audit trail for each check action
export interface Log {
  id: string;
  assignment_id: string | null;
  user_id: string | null;
  step_id: number;
  action: string;
  created_at: string;
}

// Profile: Extended user information
export interface Profile {
  id: string;
  email: string | null;
  full_name: string | null;
  role: 'admin' | 'manager' | 'member';
  department: string | null; // User's department
  job_title: string | null; // User's job title/position
  employee_code: string | null; // Employee code (e.g., FK0171)
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

// =====================================================
// 門市與人員狀態管理相關類型
// =====================================================

// 門市資料
export interface Store {
  id: string;
  store_code: string;
  store_name: string;
  is_franchise: boolean;
  short_name: string | null;  // 簡稱
  hr_store_code: string | null;  // 人資系統門市代碼
  manager_name: string | null;  // 負責人姓名
  address: string | null;
  phone: string | null;
  gps_latitude: number | null;  // Google 地圖緯度
  gps_longitude: number | null;  // Google 地圖經度
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

// 門市管理者類型
export type StoreManagerRole = 'store_manager' | 'supervisor' | 'area_manager';

// 門市管理關聯
export interface StoreManager {
  id: string;
  store_id: string;
  user_id: string;
  role_type: StoreManagerRole;
  is_primary: boolean;
  created_at: string;
  // 關聯資料
  store?: Store;
  user?: Profile;
}

// 員工類型
export type EmploymentType = 'full_time' | 'part_time';

// 員工門市歸屬
export interface StoreEmployee {
  id: string;
  store_id: string;
  user_id: string;
  employee_code: string | null;
  position: string | null;
  employment_type: EmploymentType;
  is_pharmacist: boolean;
  is_active: boolean;
  start_date: string | null;
  created_at: string;
  updated_at: string;
  // 關聯資料
  store?: Store;
  user?: Profile;
}

// 每月狀態類型
export type MonthlyStatusType = 
  | 'full_month'        // 整月在職
  | 'new_hire'          // 到職
  | 'resigned'          // 離職
  | 'leave_of_absence'  // 留停
  | 'transferred_in'    // 調入
  | 'transferred_out'      // 調出
  | 'promoted'             // 升職
  | 'support_rotation'     // 支援卡班
  | 'dual_store_manager'   // 擔任雙店長
  | 'leave_return'         // 留停復職
  | 'cross_store_support'; // 跨店支援（正職同月在兩家店上班、非雙店長）

// 審核狀態
export type StaffStatusReviewStatus = 'draft' | 'submitted' | 'confirmed';

// 新人階級（也用於行政階級）
export type NewbieLevel = '未過階新人' | '一階新人' | '二階新人' | '未過階行政' | '過階行政';

// 未上滿整月原因
export type PartialMonthReason = '入職' | '復職' | '調入店' | '調出店' | '離職' | '留職停薪' | '店長-雙' | '代理店長-雙' | '跨店支援';

// 額外任務
export type ExtraTask = '長照外務' | '診所業務';

// 每月人員狀態
export interface MonthlyStaffStatus {
  id: string;
  year_month: string;
  store_id: string;
  user_id: string | null;
  
  // 人員基本資訊快照
  employee_code: string | null;
  employee_name: string | null;
  position: string | null;
  employment_type: EmploymentType;
  is_pharmacist: boolean;
  start_date: string | null; // 到職日期
  
  // 本月狀態
  monthly_status: MonthlyStatusType;
  
  // 天數/時數
  work_days: number | null;
  total_days_in_month: number;
  work_hours: number | null;
  
  // 新人階級
  newbie_level: NewbieLevel | null;
  
  // 未上滿整月（區塊3）
  partial_month_reason: PartialMonthReason | null;
  partial_month_days: number | null;
  partial_month_notes: string | null;
  
  // 督導卡班資訊（記錄來支援的督導）
  supervisor_shift_hours: number | null;
  supervisor_employee_code: string | null;
  supervisor_name: string | null;
  supervisor_position: string | null;
  
  // 特殊身分
  extra_tasks: ExtraTask[] | null;
  
  // 外務相關（長照外務、診所業務）
  extra_task_planned_hours: number | null;  // 該店規劃實上時數
  extra_task_external_hours: number | null; // 外務時數
  
  // 獎金費用
  last_month_single_item_bonus: number | null; // 上個月個人單品獎金
  talent_cultivation_bonus: number | null;     // 本月育才獎金
  talent_cultivation_target: string | null;    // 育才對象
  
  // 交通費用
  monthly_transport_expense: number | null;
  transport_expense_notes: string | null;
  
  // 舊有特殊標記
  is_dual_position: boolean;
  has_manager_bonus: boolean;
  is_supervisor_rotation: boolean;
  
  // 是否為手動新增
  is_manually_added: boolean;
  
  // 自動計算
  calculated_block: number | null;
  
  // 業績數據
  transaction_count: number | null;
  sales_amount: number | null;
  gross_profit: number | null;
  gross_profit_rate: number | null;
  
  // 審核
  status: StaffStatusReviewStatus;
  submitted_at: string | null;
  submitted_by: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  
  notes: string | null;
  created_at: string;
  updated_at: string;
  
  // 關聯資料
  store?: Store;
  user?: Profile;
}

// 督導卡班記錄（一個門市可能有多位督導來卡班）
export interface MonthlySupervisorShift {
  id: string;
  year_month: string;
  store_id: string;
  
  supervisor_employee_code: string | null;
  supervisor_name: string;
  supervisor_position: string | null;
  
  shift_hours: number;
  shift_days: number | null;
  notes: string | null;
  
  created_at: string;
  updated_at: string;
}

// 門市狀態摘要
export type StoreStatusType = 'pending' | 'in_progress' | 'submitted' | 'confirmed';

export interface MonthlyStoreSummary {
  id: string;
  year_month: string;
  store_id: string;
  
  total_employees: number;
  confirmed_count: number;
  
  store_status: StoreStatusType;
  
  // 應有人員
  total_staff_count: number | null;
  admin_staff_count: number | null;
  newbie_count: number | null;
  
  // 該月營業狀態
  business_days: number | null;
  total_gross_profit: number | null;
  total_customer_count: number | null;
  prescription_addon_only_count: number | null;
  regular_prescription_count: number | null;
  chronic_prescription_count: number | null;
  
  // 門市支援時數
  support_to_other_stores_hours: number | null;  // 本店人員去其他分店支援的總時數
  support_from_other_stores_hours: number | null; // 其他分店來本店支援的總時數
  
  submitted_at: string | null;
  submitted_by: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  
  created_at: string;
  updated_at: string;
  
  // 關聯資料
  store?: Store;
}

// 每月獎金匯入記錄
export interface MonthlyBonusRecord {
  id: string;
  store_id: string;
  year_month: string;
  employee_code: string;
  employee_name: string | null;

  // 各式獎金欄位
  group_bonus: number;                // 團體獎金
  hr_subsidy_bonus: number;           // 人力補貼團體獎金
  single_item_bonus: number;          // 單品獎金
  brand_bonus: number;                // 品牌獎金
  inventory_diff_penalty: number;     // 盤點盤差承擔金額
  talent_bonus: number;               // 育才獎金
  transport_fee: number;              // 交通費
  inventory_bonus: number;            // 盤點獎金
  rx_incentive_bonus: number;         // 處方激勵獎金
  quarterly_makeup_bonus: number;     // 季回補獎金
  meal_allowance: number;             // 誤餐費
  spring_festival_bonus: number;      // 春節出勤獎金
  pharmacist_guarantee: number;       // 藥師保證金
  owner_rx_makeup: number;            // 負責人處方回補獎金
  sales_competition_bonus: number;    // 銷售競賽獎金
  owner_signing_bonus: number;        // 負責人簽約金
  long_term_care_bonus: number;       // 長照獎金

  created_at: string;
  updated_at: string;
}

// 獎金區塊說明
export const BONUS_BLOCK_DESCRIPTIONS: Record<number, string> = {
  0: '未分類',
  1: '區塊1：正職整月',
  2: '區塊2：督導卡班',
  3: '區塊3：非整月正職',
  4: '區塊4：特殊時數',
  5: '區塊5：兼職藥師',
  6: '區塊6：兼職一般人'
};

// 每月狀態選項
export const MONTHLY_STATUS_OPTIONS: { value: MonthlyStatusType; label: string }[] = [
  { value: 'full_month', label: '整月在職' },
  { value: 'new_hire', label: '到職（本月新進）' },
  { value: 'resigned', label: '離職' },
  { value: 'leave_of_absence', label: '留停' },
  { value: 'transferred_in', label: '調入' },
  { value: 'transferred_out', label: '調出' },
  { value: 'promoted', label: '升職' },
  { value: 'support_rotation', label: '支援卡班' },
  { value: 'dual_store_manager', label: '擔任雙店長' },
  { value: 'leave_return', label: '留停復職' },
  { value: 'cross_store_support', label: '跨店支援' }
];

// 新人階級選項
export const NEWBIE_LEVEL_OPTIONS: { value: NewbieLevel; label: string }[] = [
  { value: '未過階新人', label: '未過階新人' },
  { value: '一階新人', label: '一階新人' },
  { value: '二階新人', label: '二階新人' }
];

// 行政階級選項
export const ADMIN_LEVEL_OPTIONS: { value: NewbieLevel; label: string }[] = [
  { value: '未過階行政', label: '未過階' },
  { value: '過階行政', label: '過階' }
];

// 未上滿整月原因選項
export const PARTIAL_MONTH_REASON_OPTIONS: { value: PartialMonthReason; label: string }[] = [
  { value: '入職', label: '入職' },
  { value: '復職', label: '復職' },
  { value: '調入店', label: '調入店' },
  { value: '調出店', label: '調出店' },
  { value: '離職', label: '離職' },
  { value: '留職停薪', label: '留職停薪' },
  { value: '店長-雙', label: '店長-雙' },
  { value: '代理店長-雙', label: '代理店長-雙' },
  { value: '跨店支援', label: '跨店支援' }
];

// 額外任務選項
export const EXTRA_TASK_OPTIONS: { value: ExtraTask; label: string }[] = [
  { value: '長照外務', label: '長照外務' },
  { value: '診所業務', label: '診所業務' }
];

// 特殊身分選項
export const SPECIAL_ROLE_OPTIONS = [
  '督導(代理店長)',
  '區經理(代理店長)',
  '督導(店長)',
  '區經理(店長)'
];

// 職位選項
export const POSITION_OPTIONS = [
  '總經理',
  '副總經理',
  '資深經理',
  '經理',
  '督導',
  '店長',
  '副店長',
  '主任',
  '資深副理',
  '副理',
  '組長',
  '資深專員',
  '高級專員',
  '專員',
  '出納專員',
  '助理',
  '新人',
  '行政',
  '兼職專員',
  '兼職藥師',
  '兼職藥師專員',
  '兼職助理'
];

// =====================================================
// 活動管理相關類型
// =====================================================

// 活動類型
export type CampaignType = 'promotion' | 'inventory' | 'opening';

export const CAMPAIGN_TYPE_LABELS: Record<CampaignType, string> = {
  promotion: '母親節/周年慶活動',
  inventory: '盤點活動',
  opening: '開幕活動',
};

// 活動檔期
export interface Campaign {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  is_active: boolean;
  campaign_type: CampaignType;  // 活動類型
  published_to_supervisors?: boolean;
  published_to_store_managers?: boolean;
  published_to_inventory_team?: boolean;
  published_at?: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}

// 門市活動設定（規則限制）
export interface StoreActivitySettings {
  id: string;
  store_id: string;
  allowed_days: number[] | null; // 1=週一, 7=週日，null表示使用預設規則
  forbidden_days: number[] | null; // 禁止的星期幾
  notes: string | null;
  created_at: string;
  updated_at: string;
  // 關聯資料
  store?: Store;
}

// 特殊日期（國定假日/公司活動）
export interface EventDate {
  id: string;
  event_date: string;
  description: string | null;
  event_type: 'holiday' | 'company_event' | 'other';
  is_blocked: boolean; // 是否禁止排程
  created_at: string;
  updated_at: string;
}

// 活動排程
export interface CampaignSchedule {
  id: string;
  campaign_id: string;
  store_id: string;
  activity_date: string;
  activity_dates?: string[];  // 活動日期清單（開幕可多天；activity_date 永遠是最早日）
  created_at: string;
  updated_at: string;
  // 關聯資料
  store?: Store;
  campaign?: Campaign;
}

// 排程演算法結果
export interface ScheduleSuggestion {
  store_id: string;
  date: string;
  reason?: string; // 排程原因或警告訊息
}

// 日曆單元格資料
export interface CalendarCell {
  date: string;
  day_of_week: number; // 1-7
  is_weekend: boolean;
  is_holiday: boolean;
  event?: EventDate;
  scheduled_stores: CampaignSchedule[];
}

// =====================================================
// 員工異動歷程
// =====================================================

// 員工異動歷程
export interface EmployeeMovementHistory {
  id: string;
  employee_code: string;
  employee_name: string;
  store_id: string;
  movement_type: 'onboarding' | 'promotion' | 'acting_manager' | 'store_transfer' | 'leave_without_pay' | 'return_to_work' | 'pass_probation' | 'resignation' | 'dual_store_assign' | 'dual_store_end';
  movement_date: string; // YYYY-MM-DD
  new_value: string;
  old_value: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  stores?: { name?: string; store_name?: string } | null; // Join with stores table
}

// 活動門市細節（每間門市的活動人員安排）
export interface CampaignStoreDetail {
  id: string;
  campaign_id: string;
  store_id: string;
  outdoor_vendor: string | null;   // 外場廠商
  red_bean_cake: string | null;    // 紅豆餅/雞蛋糕
  circulation: string | null;      // 循環
  quantum: string | null;          // 量子
  bone_density: string | null;     // 骨密
  supervisor: string | null;       // 督導
  manager: string | null;          // 經理
  tasting: string | null;          // 試飲
  activity_team: string | null;    // 活動組
  sales1: string | null;           // 業務1
  sales2: string | null;           // 業務2
  sales3: string | null;           // 業務3
  sales4: string | null;           // 業務4
  sales5: string | null;           // 業務5
  sales6: string | null;           // 業務6
  indoor_pt1: string | null;       // 內場工讀1（09~13）
  indoor_pt2: string | null;       // 內場工讀2（09~13）
  notes: string | null;            // 備註
  // 盤點活動欄位
  has_external_inventory_company: string | null;  // 是否有外盤公司
  planned_inventory_time: string | null;          // 預計盤點時間
  inventory_staff: string | null;                 // 盤點組人員
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

// ─────────────────────────────────────────────
// 活動用品車次
// ─────────────────────────────────────────────
/** 活動用品共 5 套，此為每筆車次搬運記錄 */
export interface CampaignEquipmentTrip {
  id: string;
  campaign_id: string;
  set_number: 1 | 2 | 3 | 4 | 5;       // 套次 1-5
  trip_date: string;                     // YYYY-MM-DD
  from_location: string;                 // 林森街倉庫 | 車上 | 門市名稱
  to_location: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}

// 套次顯示顏色（固定，讓各頁面一致）
export const EQUIPMENT_SET_COLORS: Record<number, { bg: string; border: string; text: string; dot: string }> = {
  1: { bg: 'bg-rose-100',   border: 'border-rose-400',   text: 'text-rose-800',   dot: '#FB7185' },
  2: { bg: 'bg-amber-100',  border: 'border-amber-400',  text: 'text-amber-800',  dot: '#FBBF24' },
  3: { bg: 'bg-lime-100',   border: 'border-lime-400',   text: 'text-lime-800',   dot: '#A3E635' },
  4: { bg: 'bg-emerald-100',border: 'border-emerald-400',text: 'text-emerald-800',dot: '#34D399' },
  5: { bg: 'bg-sky-100',    border: 'border-sky-400',    text: 'text-sky-800',    dot: '#38BDF8' },
};

// 固定地點
export const FIXED_LOCATIONS = ['林森街倉庫', '車上'] as const;

// ─────────────────────────────────────────────
// 活動前置 Checklist
// ─────────────────────────────────────────────
/** 活動前置準備事項（如母親節/周年慶的前置檢查清單） */
export interface CampaignChecklistItem {
  id: string;
  campaign_id: string;
  item_order: number;                    // 排序
  task_name: string;                     // 事項名稱
  notes: string | null;                  // 備註
  assigned_person: string | null;        // 安排人員（如：ALL、空白等）
  deadline: string | null;               // 期限（如：前兩週、前一天、前一週等）
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

/** 各門市對 checklist 項目的完成狀態 */
export interface CampaignChecklistCompletion {
  id: string;
  checklist_item_id: string;             // FK to CampaignChecklistItem
  store_id: string;                      // FK to Store
  is_completed: boolean;
  completed_by: string | null;           // FK to Profile
  completed_at: string | null;
  manager_note: string | null;           // 店長備註（進度回報）
  store_assigned_person: string | null;  // 店長實際指派的負責人員
  created_at: string;
  updated_at: string;
}

// 向後相容：升遷歷程別名
export type PromotionHistory = EmployeeMovementHistory;

// 批次升遷輸入
export interface BatchPromotionInput {
  employee_code: string;
  employee_name: string;
  position: string;
  effective_date: string; // YYYY-MM-DD
  newbie_level?: string;
  notes?: string;
}
