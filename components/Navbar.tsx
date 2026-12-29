'use client';

import { createContext, useContext, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { 
  Home, 
  Users, 
  FileText, 
  ClipboardList, 
  LayoutDashboard,
  LogOut,
  Menu,
  X,
  Shield,
  Crown,
  User as UserIcon,
  Archive,
  CalendarCheck,
  CalendarDays,
  Store,
  Building2,
  ChevronDown,
  Send,
  Upload,
  UserCog,
  TrendingUp,
  Package,
  CheckSquare,
  NotebookPen,
  Plus,
  FileCheck,
  AlertTriangle,
  Layers,
  ShoppingCart,
  Calculator,
  Wrench,
  UserPlus,
  Sparkles,
} from 'lucide-react';
import { signOut } from '@/app/auth/actions';
import {
  useNavbarPermissions,
  hasAnyTaskPermission,
  hasAnyOrganizationPermission,
  hasAnyMonthlyStatusPermission,
  hasAnyInspectionPermission,
  hasAnyCrossDeptPermission,
  hasAnyGeneralAffairsPermission,
} from '@/hooks/useNavbarPermissions';
import { taskModulesEnabled } from '@/lib/workspace/task-modules';

interface NavbarProps {
  /** 新版工作台是否對此使用者開放（伺服端計算：閘門、開放對象）。false 時不顯示按鈕，所有連結維持舊版。 */
  workspaceEnabled?: boolean;
  /** 舊版選單路徑 -> 新版網址（伺服端計算，已排除逐頁回舊版的頁面）。沒有的路徑維持舊版連結。 */
  workspaceLinks?: Record<string, string>;
  user: {
    id: string;
    email: string;
    profile: {
      full_name: string | null;
      role: 'admin' | 'manager' | 'member';
      department?: string | null;
      job_title?: string | null;
    };
  } | null;
}

const WorkspaceLinksContext = createContext<Record<string, string>>({});

// 對應到新版頁面的項目用一般 <a>（Link 會當成 Next 路由攔截，進不到 /workspace/ 靜態檔）；其餘照舊用 Link。
function NavLink({ href, ...rest }: React.ComponentProps<typeof Link>) {
  const links = useContext(WorkspaceLinksContext);
  const target = typeof href === 'string' ? links[href] : undefined;
  if (target) return <a href={target} {...(rest as React.AnchorHTMLAttributes<HTMLAnchorElement>)} />;
  return <Link href={href} {...rest} />;
}

export default function Navbar({ user, workspaceEnabled = false, workspaceLinks = {} }: NavbarProps) {
  const pathname = usePathname();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isTaskMenuOpen, setIsTaskMenuOpen] = useState(false);
  const [isStoreMenuOpen, setIsStoreMenuOpen] = useState(false);
  const [isMonthlyStatusMenuOpen, setIsMonthlyStatusMenuOpen] = useState(false);
  const [isInspectionMenuOpen, setIsInspectionMenuOpen] = useState(false);
  const [isCrossDeptMenuOpen, setIsCrossDeptMenuOpen] = useState(false);
  const [isGeneralAffairsMenuOpen, setIsGeneralAffairsMenuOpen] = useState(false);
  const taskMenuRef = useRef<HTMLDivElement>(null);
  const storeMenuRef = useRef<HTMLDivElement>(null);
  const monthlyStatusMenuRef = useRef<HTMLDivElement>(null);
  const inspectionMenuRef = useRef<HTMLDivElement>(null);
  const crossDeptMenuRef = useRef<HTMLDivElement>(null);
  const generalAffairsMenuRef = useRef<HTMLDivElement>(null);

  // 🔐 使用 RBAC 權限系統
  const permissions = useNavbarPermissions(user?.id || '');

  // 點擊外部關閉下拉選單
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (taskMenuRef.current && !taskMenuRef.current.contains(event.target as Node)) {
        setIsTaskMenuOpen(false);
      }
      if (storeMenuRef.current && !storeMenuRef.current.contains(event.target as Node)) {
        setIsStoreMenuOpen(false);
      }
      if (monthlyStatusMenuRef.current && !monthlyStatusMenuRef.current.contains(event.target as Node)) {
        setIsMonthlyStatusMenuOpen(false);
      }
      if (inspectionMenuRef.current && !inspectionMenuRef.current.contains(event.target as Node)) {
        setIsInspectionMenuOpen(false);
      }
      if (crossDeptMenuRef.current && !crossDeptMenuRef.current.contains(event.target as Node)) {
        setIsCrossDeptMenuOpen(false);
      }
      if (generalAffairsMenuRef.current && !generalAffairsMenuRef.current.contains(event.target as Node)) {
        setIsGeneralAffairsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  if (!user) return null;

  const role = user.profile?.role || 'member';

  const getRoleIcon = () => {
    if (role === 'admin') return <Shield className="w-4 h-4" />;
    if (role === 'manager') return <Crown className="w-4 h-4" />;
    return <UserIcon className="w-4 h-4" />;
  };

  const getRoleLabel = () => {
    if (role === 'admin') return '管理員';
    if (role === 'manager') return '主管';
    return '成員';
  };

  const getRoleBgColor = () => {
    if (role === 'admin') return 'bg-purple-100 text-purple-800';
    if (role === 'manager') return 'bg-green-100 text-green-800';
    return 'bg-gray-100 text-gray-800';
  };

  // 格式化身分顯示（職稱優先，無職稱時回退角色）
  const formatJobTitle = (jobTitle: string | null | undefined) => {
    const fallbackRoleTitle = role === 'admin' ? '系統管理員' : role === 'manager' ? '主管' : '使用者';
    const title = (jobTitle || '').trim() || fallbackRoleTitle;
    const isHighPosition = title.includes('經理') || title.includes('督導') || title.includes('店長');
    return isHighPosition ? `親愛的${title}大人` : `親愛的${title}`;
  };

  // 派發任務相關的子選單項目（使用 RBAC 權限）
  // 任務四模組停用時整組不顯示（下面桌機與手機兩處區塊同樣受開關控制）。
  const taskSubItems = [
    { href: '/my-tasks', label: '我的任務', icon: ClipboardList, show: permissions.canViewOwnTasks },
    { href: '/dashboard', label: '儀表板', icon: LayoutDashboard, show: permissions.canViewDashboard },
    { href: '/admin/templates', label: '任務管理', icon: FileText, show: permissions.canManageTasks },
    { href: '/admin/archived', label: '已封存任務', icon: Archive, show: permissions.canViewArchivedTasks },
  ].filter(item => taskModulesEnabled() && item.show);

  // 組織管理相關的子選單項目（使用 RBAC 權限）
  const organizationSubItems = [
    { href: '/organization/calendar', label: '年度行事曆', icon: CalendarDays, show: permissions.canViewAnnualCalendar },
    { href: '/admin/organization', label: '公司組織', icon: Building2, show: permissions.canViewOrganization },
    { href: '/admin/departments', label: '部門管理', icon: Users, show: permissions.canViewDepartments || permissions.canManageDepartments },
  ];

  const storeSubItems = [
    { href: '/admin/store-managers', label: '店長指派', icon: Users, show: permissions.canAssignStoreManager },
    { href: '/admin/supervisors', label: '經理/督導管理', icon: Users, show: permissions.canAssignSupervisor },
    { href: '/admin/stores', label: '門市管理', icon: Store, show: permissions.canManageStores },
    { href: '/admin/employee-management', label: '員工管理', icon: UserCog, show: permissions.canManageEmployees },
    { href: '/admin/promotion-management', label: '人員異動管理', icon: TrendingUp, show: permissions.canManageMovements },
    { href: '/admin/import-employees', label: '批次匯入員工', icon: Upload, show: permissions.canImportEmployees },
    { href: '/admin/activity-management', label: '活動管理', icon: CalendarCheck, show: permissions.canManageActivities || permissions.canAccessActivitySchedule },
    { href: '/activity-management', label: '活動檢視', icon: Sparkles, show: permissions.canViewActivities },
    { href: '/inventory', label: '盤點管理', icon: Package, show: permissions.canManageInventory },
    { href: '/admin/performance', label: '業績管理', icon: TrendingUp, show: permissions.canManagePerformance },
    { href: '/admin/pharmacist-management', label: '藥師管理', icon: UserCog, show: permissions.canViewPharmacistManagement },
    { href: '/admin/employee-purchases', label: '員工購物管理', icon: ShoppingCart, show: permissions.canManageEmployeePurchases },
    { href: '/store/clinic-selfpay-margin', label: '診所自費藥毛利計算', icon: Calculator, show: permissions.canUseClinicSelfpayMargin },
    { href: '/store/relationship-members', label: '關係會員', icon: UserPlus, show: permissions.canViewRelationshipMembers },
    { href: '/cross-dept/products-master', label: '商品主檔', icon: Package, show: permissions.canManageProductsMaster },
  ].filter(item => item.show);

  // 每月人員狀態相關的子選單項目（使用 RBAC 權限）
  const monthlyStatusSubItems = [
    { href: '/monthly-status', label: '每月人員狀態', icon: CalendarCheck, show: permissions.canViewMonthlyStatus },
    { href: '/admin/export-monthly-status', label: '資料匯出', icon: Send, show: permissions.canExportMonthlyStatus },
  ].filter(item => item.show);

  // 督導巡店相關的子選單項目（使用 RBAC 權限）
  const inspectionSubItems = [
    { href: '/inspection', label: '巡店列表', icon: ClipboardList, show: permissions.canViewInspections },
    { href: '/inspection/improvements', label: '待改善追蹤', icon: AlertTriangle, show: permissions.canViewImprovements },
    { href: '/admin/inspection-templates', label: '模板管理', icon: FileCheck, show: permissions.canManageInspectionTemplates },
  ].filter(item => item.show);
  // 跨部門管理相關的子選單項目（使用 RBAC 權限）
  const crossDeptSubItems = [
    { href: '/cross-dept/merchandise', label: '商品部', icon: ShoppingCart, show: permissions.canAccessCrossDeptMerchandise },
    { href: '/cross-dept/maintenance', label: '總務組', icon: Wrench, show: permissions.canAccessMaintenance },
  ];

  const organizationMenuItems = [
    ...organizationSubItems,
    ...storeSubItems,
  ].filter(item => item.show);

  const generalAffairsSubItems = [
    { href: '/general-affairs', label: '服務中心首頁', icon: Wrench, show: hasAnyGeneralAffairsPermission(permissions) },
    { href: '/general-affairs/inventory', label: '庫存管理', icon: Package, show: permissions.canAccessGeneralAffairsInventory },
  ].filter(item => item.show);

  // 判斷是否在派發任務相關頁面
  const isInTaskSection = ['/my-tasks', '/dashboard', '/admin/templates', '/admin/archived', '/assignment', '/admin/assign', '/admin/template', '/admin/edit', '/admin/create'].some(
    path => pathname.startsWith(path) || pathname === path
  );

  // 判斷是否在組織管理相關頁面
  const isInOrganizationSection = ['/organization/calendar', '/admin/organization', '/admin/departments', '/admin/store-managers', '/admin/supervisors', '/admin/stores', '/admin/employee-management', '/admin/promotion-management', '/admin/import-employees', '/admin/activity-management', '/activity-management', '/inventory', '/admin/performance', '/admin/pharmacist-management', '/admin/employee-purchases', '/store/clinic-selfpay-margin', '/store/relationship-members'].some(
    path => pathname.startsWith(path) || pathname === path
  );

  // 判斷是否在每月人員狀態相關頁面
  const isInMonthlyStatusSection = ['/monthly-status', '/admin/export-monthly-status'].some(
    path => pathname.startsWith(path) || pathname === path
  );

  // 判斷是否在督導巡店相關頁面
  const isInInspectionSection = ['/inspection', '/admin/inspection-templates'].some(
    path => pathname.startsWith(path) || pathname === path
  );
  const isInSupervisorManagementLogSection = pathname.startsWith('/supervisor-management-log');
  const isInGeneralAffairsSection = pathname.startsWith('/general-affairs');
  // 判斷是否在跨部門管理相關頁面
  const isInCrossDeptSection = pathname.startsWith('/cross-dept');
  // 其他獨立的導航項目
  const navItems = [
    { href: '/', label: '首頁', icon: Home, show: true },
    { href: '/admin/users', label: '使用者管理', icon: Users, show: permissions.canViewUsers },
    { href: '/admin/roles', label: '角色權限管理', icon: Shield, show: permissions.canViewRoles },
  ].filter(item => item.show);

  const handleSignOut = async () => {
    await signOut();
  };

  return (
    <WorkspaceLinksContext.Provider value={workspaceLinks}>
    <nav className="bg-white shadow-lg border-b border-gray-200 sticky top-0 z-50">
      <div className="w-full px-3 sm:px-4 md:px-6 lg:px-8">
        <div className="flex justify-between items-center h-14 lg:h-16">
          {/* Logo and Desktop Navigation */}
          <div className="flex items-center">
            <NavLink href="/" className="flex items-center space-x-2 min-w-0 shrink-0 group">
              <div className="w-8 h-8 lg:w-10 lg:h-10 bg-gradient-to-br from-slate-800 to-slate-900 rounded-lg flex items-center justify-center shrink-0 self-center border border-amber-500/30">
                <ClipboardList className="w-5 h-5 lg:w-6 lg:h-6 text-amber-400" />
              </div>
              {/* Desktop: 全名 */}
              <div className="hidden lg:flex items-center border-l-4 border-amber-500 pl-3 py-1">
                <span className="text-xl font-black text-slate-900 tracking-wide">
                  FK菁英業務管理
                </span>
              </div>
              {/* Mobile: 縮寫 */}
              <div className="flex lg:hidden items-center border-l-4 border-amber-500 pl-2 py-1">
                <span className="text-base font-black text-slate-900 tracking-widest">
                  富康菁英
                </span>
              </div>
            </NavLink>

            {/* Desktop Menu */}
            <div className="hidden lg:flex lg:ml-10 lg:space-x-2">
              {/* 首頁 */}
              <NavLink
                href="/"
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                  pathname === '/'
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                }`}
              >
                <Home size={18} />
                首頁
              </NavLink>

              {/* 派發任務下拉選單 */}
              {taskModulesEnabled() && (
                <div className="relative" ref={taskMenuRef}>
                  <button
                    onClick={() => setIsTaskMenuOpen(!isTaskMenuOpen)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isInTaskSection
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <Send size={18} />
                    派發任務
                    <ChevronDown size={16} className={`transition-transform ${isTaskMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {/* 下拉選單內容 */}
                  {isTaskMenuOpen && (
                    <div className="absolute top-full left-0 mt-1 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50">
                      {taskSubItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                        return (
                          <NavLink
                            key={item.href}
                            href={item.href}
                            onClick={() => setIsTaskMenuOpen(false)}
                            className={`flex items-center gap-3 px-4 py-2 text-sm font-medium transition-colors ${
                              isActive
                                ? 'bg-blue-50 text-blue-700'
                                : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                            }`}
                          >
                            <Icon size={18} />
                            {item.label}
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 組織管理下拉選單 - 使用 RBAC 權限 */}
              {hasAnyOrganizationPermission(permissions) && (
                <div className="relative" ref={storeMenuRef}>
                  <button
                    onClick={() => setIsStoreMenuOpen(!isStoreMenuOpen)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isInOrganizationSection
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <Building2 size={18} />
                    組織管理
                    <ChevronDown size={16} className={`transition-transform ${isStoreMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {/* 下拉選單內容 */}
                  {isStoreMenuOpen && (
                    <div className="absolute top-full left-0 mt-1 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50">
                      {organizationMenuItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                        return (
                          <NavLink
                            key={item.href}
                            href={item.href}
                            onClick={() => setIsStoreMenuOpen(false)}
                            className={`flex items-center gap-3 px-4 py-2 text-sm font-medium transition-colors ${
                              isActive
                                ? 'bg-blue-50 text-blue-700'
                                : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                            }`}
                          >
                            <Icon size={18} />
                            {item.label}
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 每月人員狀態下拉選單 */}
              {monthlyStatusSubItems.length > 0 && (
                <div className="relative" ref={monthlyStatusMenuRef}>
                  <button
                    onClick={() => setIsMonthlyStatusMenuOpen(!isMonthlyStatusMenuOpen)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isInMonthlyStatusSection
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <CalendarCheck size={18} />
                    每月人員狀態
                    <ChevronDown size={16} className={`transition-transform ${isMonthlyStatusMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {/* 下拉選單內容 */}
                  {isMonthlyStatusMenuOpen && (
                    <div className="absolute top-full left-0 mt-1 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50">
                      {monthlyStatusSubItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                        return (
                          <NavLink
                            key={item.href}
                            href={item.href}
                            onClick={() => setIsMonthlyStatusMenuOpen(false)}
                            className={`flex items-center gap-3 px-4 py-2 text-sm font-medium transition-colors ${
                              isActive
                                ? 'bg-blue-50 text-blue-700'
                                : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                            }`}
                          >
                            <Icon size={18} />
                            {item.label}
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 督導巡店下拉選單 */}
              {hasAnyInspectionPermission(permissions) && (
                <div className="relative" ref={inspectionMenuRef}>
                  <button
                    onClick={() => setIsInspectionMenuOpen(!isInspectionMenuOpen)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isInInspectionSection
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <CheckSquare size={18} />
                    督導巡店
                    <ChevronDown size={16} className={`transition-transform ${isInspectionMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {/* 下拉選單內容 */}
                  {isInspectionMenuOpen && (
                    <div className="absolute top-full left-0 mt-1 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50">
                      {inspectionSubItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                        return (
                          <NavLink
                            key={item.href}
                            href={item.href}
                            onClick={() => setIsInspectionMenuOpen(false)}
                            className={`flex items-center gap-3 px-4 py-2 text-sm font-medium transition-colors ${
                              isActive
                                ? 'bg-blue-50 text-blue-700'
                                : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                            }`}
                          >
                            <Icon size={18} />
                            {item.label}
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {hasAnyGeneralAffairsPermission(permissions) && (
                <div className="relative" ref={generalAffairsMenuRef}>
                  <div
                    className={`flex items-center rounded-lg text-sm font-medium transition-colors ${
                      isInGeneralAffairsSection
                        ? 'bg-orange-50 text-orange-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <NavLink href="/general-affairs" className="flex items-center gap-2 py-2 pl-4 pr-2">
                      <Wrench size={18} />
                      總務服務中心
                    </NavLink>
                    <button
                      type="button"
                      aria-label="展開總務服務中心選單"
                      onClick={() => setIsGeneralAffairsMenuOpen(!isGeneralAffairsMenuOpen)}
                      className="flex h-9 items-center px-2"
                    >
                      <ChevronDown size={16} className={`transition-transform ${isGeneralAffairsMenuOpen ? 'rotate-180' : ''}`} />
                    </button>
                  </div>

                  {isGeneralAffairsMenuOpen && (
                    <div className="absolute top-full left-0 mt-1 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50">
                      {generalAffairsSubItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                        return (
                          <NavLink
                            key={item.href}
                            href={item.href}
                            onClick={() => setIsGeneralAffairsMenuOpen(false)}
                            className={`flex items-center gap-3 px-4 py-2 text-sm font-medium transition-colors ${
                              isActive
                                ? 'bg-orange-50 text-orange-700'
                                : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                            }`}
                          >
                            <Icon size={18} />
                            {item.label}
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {permissions.canAccessSupervisorManagementLog && (
                <NavLink
                  href="/supervisor-management-log"
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isInSupervisorManagementLogSection
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                  }`}
                >
                  <NotebookPen size={18} />
                  督導管理日誌
                </NavLink>
              )}

              {/* 跨部門管理下拉選單 */}
              {hasAnyCrossDeptPermission(permissions) && (
                <div className="relative" ref={crossDeptMenuRef}>
                  <button
                    onClick={() => setIsCrossDeptMenuOpen(!isCrossDeptMenuOpen)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isInCrossDeptSection
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <Layers size={18} />
                    跨部門管理
                    <ChevronDown size={16} className={`transition-transform ${isCrossDeptMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {isCrossDeptMenuOpen && (
                    <div className="absolute top-full left-0 mt-1 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50">
                      {crossDeptSubItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                        return (
                          <NavLink
                            key={item.href}
                            href={item.href}
                            onClick={() => setIsCrossDeptMenuOpen(false)}
                            className={`flex items-center gap-3 px-4 py-2 text-sm font-medium transition-colors ${
                              isActive
                                ? 'bg-blue-50 text-blue-700'
                                : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                            }`}
                          >
                            <Icon size={18} />
                            {item.label}
                          </NavLink>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 其他導航項目 */}
              {navItems.filter(item => item.href !== '/').map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                return (
                  <NavLink
                    key={item.href}
                    href={item.href}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <Icon size={18} />
                    {item.label}
                  </NavLink>
                );
              })}
            </div>
          </div>

          {/* User Info and Sign Out */}
          <div className="flex items-center space-x-2 lg:space-x-4 shrink-0">
            {workspaceEnabled && (
              <a href="/workspace/index.html" className="text-xs font-semibold whitespace-nowrap rounded border border-amber-300 bg-amber-50 text-amber-900 px-2 py-2" title="以新版全站工作台開啟">
                新版工作台
              </a>
            )}
            <div className="hidden lg:flex items-center space-x-3">
              <div className="text-right">
                <div className="text-sm font-medium text-gray-900 truncate max-w-[120px] lg:max-w-none">
                  {user.profile?.full_name || user.email}
                </div>
                <div className={`text-xs px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${getRoleBgColor()}`}>
                  {getRoleIcon()}
                  {formatJobTitle(user.profile?.job_title)}
                </div>
              </div>
              <div className="w-10 h-10 bg-gradient-to-br from-blue-500 to-purple-600 rounded-full flex items-center justify-center text-white font-semibold shrink-0">
                {user.profile?.full_name?.[0]?.toUpperCase() || user.email[0]?.toUpperCase()}
              </div>
            </div>

            <button
              onClick={handleSignOut}
              className="hidden lg:flex items-center gap-2 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 rounded-lg transition-colors"
            >
              <LogOut size={18} />
              登出
            </button>

            {/* Mobile menu button */}
            <button
              onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
              className="lg:hidden p-2 rounded-lg text-gray-600 hover:bg-gray-100"
            >
              {isMobileMenuOpen ? <X size={24} /> : <Menu size={24} />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Menu */}
      {isMobileMenuOpen && (
        <div className="lg:hidden border-t border-gray-200 max-h-[calc(100vh-3.5rem)] overflow-y-auto">
          <div className="px-2 pt-2 pb-3 space-y-1">
            {/* User Info */}
            <div className="px-3 py-2 mb-2 bg-gray-50 rounded-lg">
              <div className="flex items-center space-x-3">
                <div className="w-8 h-8 bg-gradient-to-br from-blue-500 to-purple-600 rounded-full flex items-center justify-center text-white text-sm font-semibold shrink-0">
                  {user.profile?.full_name?.[0]?.toUpperCase() || user.email[0]?.toUpperCase()}
                </div>
                <div>
                  <div className="text-sm font-medium text-gray-900">
                    {user.profile?.full_name || user.email}
                  </div>
                  <div className={`text-xs px-2 py-0.5 rounded-full inline-flex items-center gap-1 mt-1 ${getRoleBgColor()}`}>
                    {getRoleIcon()}
                    {formatJobTitle(user.profile?.job_title)}
                  </div>
                </div>
              </div>
            </div>

            {/* Nav Items */}
            {/* 首頁 */}
            <NavLink
              href="/"
              onClick={() => setIsMobileMenuOpen(false)}
              className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                pathname === '/'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
              }`}
            >
              <Home size={18} />
              首頁
            </NavLink>

            {/* 派發任務區塊 */}
            {taskModulesEnabled() && (
              <div className="mt-1">
                <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-2">
                  <Send size={14} />
                  派發任務
                </div>
                <div className="ml-4 space-y-0.5">
                  {taskSubItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                    return (
                      <NavLink
                        key={item.href}
                        href={item.href}
                        onClick={() => setIsMobileMenuOpen(false)}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                          isActive
                            ? 'bg-blue-50 text-blue-700'
                            : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                        }`}
                      >
                        <Icon size={18} />
                        {item.label}
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 組織管理區塊 - 使用 RBAC 權限 */}
            {hasAnyOrganizationPermission(permissions) && (
              <div className="mt-1">
                <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-2">
                  <Building2 size={14} />
                  組織管理
                </div>
                <div className="ml-4 space-y-0.5">
                  {organizationMenuItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                    return (
                      <NavLink
                        key={item.href}
                        href={item.href}
                        onClick={() => setIsMobileMenuOpen(false)}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                          isActive
                            ? 'bg-blue-50 text-blue-700'
                            : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                        }`}
                      >
                        <Icon size={18} />
                        {item.label}
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 每月人員狀態區塊 */}
            {monthlyStatusSubItems.length > 0 && (
              <div className="mt-1">
                <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-2">
                  <CalendarCheck size={14} />
                  每月人員狀態
                </div>
                <div className="ml-4 space-y-0.5">
                  {monthlyStatusSubItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                    return (
                      <NavLink
                        key={item.href}
                        href={item.href}
                        onClick={() => setIsMobileMenuOpen(false)}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                          isActive
                            ? 'bg-blue-50 text-blue-700'
                            : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                        }`}
                      >
                        <Icon size={18} />
                        {item.label}
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 督導巡店區塊 */}
            {hasAnyInspectionPermission(permissions) && (
              <div className="mt-1">
                <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-2">
                  <CheckSquare size={14} />
                  督導巡店
                </div>
                <div className="ml-4 space-y-0.5">
                  {inspectionSubItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                    return (
                      <NavLink
                        key={item.href}
                        href={item.href}
                        onClick={() => setIsMobileMenuOpen(false)}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                          isActive
                            ? 'bg-blue-50 text-blue-700'
                            : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                        }`}
                      >
                        <Icon size={18} />
                        {item.label}
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            )}

            {hasAnyGeneralAffairsPermission(permissions) && (
              <div className="mt-1">
                <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-2">
                  <Wrench size={14} />
                  總務服務中心
                </div>
                <div className="ml-4 space-y-0.5">
                  {generalAffairsSubItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                    return (
                      <NavLink
                        key={item.href}
                        href={item.href}
                        onClick={() => setIsMobileMenuOpen(false)}
                        className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                          isActive
                            ? 'bg-orange-50 text-orange-700'
                            : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                        }`}
                      >
                        <Icon size={18} />
                        {item.label}
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            )}

            {permissions.canAccessSupervisorManagementLog && (
              <NavLink
                href="/supervisor-management-log"
                onClick={() => setIsMobileMenuOpen(false)}
                className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                  isInSupervisorManagementLogSection
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                }`}
              >
                <NotebookPen size={18} />
                督導管理日誌
              </NavLink>
            )}

            {/* 其他導航項目 */}
            <div className="mt-1 pt-2 border-t border-gray-200">
              {navItems.filter(item => item.href !== '/').map((item) => {
                const Icon = item.icon;
                const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
                return (
                  <NavLink
                    key={item.href}
                    href={item.href}
                    onClick={() => setIsMobileMenuOpen(false)}
                    className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium ${
                      isActive
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <Icon size={18} />
                    {item.label}
                  </NavLink>
                );
              })}
            </div>

            {/* Sign Out */}
            <button
              onClick={handleSignOut}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-sm font-medium text-red-600 hover:bg-red-50 rounded-lg"
            >
              <LogOut size={18} />
              登出
            </button>
          </div>
        </div>
      )}
    </nav>
    </WorkspaceLinksContext.Provider>
  );
}
