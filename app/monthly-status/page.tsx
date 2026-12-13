'use client';

import { useState, useEffect, useRef, Suspense, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import ImportPerformanceModal from '@/components/ImportPerformanceModal';
import ImportStoreStatsModal from '@/components/ImportStoreStatsModal';
import { resolveRxLinkDisplay, buildSupportHoursUpdate, LEGACY_IMPORT_NOTE, isHeadOfficeStoreCode, type RxReportRow } from '@/lib/monthly-stats/rx-link';
import MealAllowanceModal from '@/components/MealAllowanceModal';
import SupportBonusModal from '@/components/SupportBonusModal';
import TransportExpenseModal from '@/components/TransportExpenseModal';
import TalentCultivationModal from '@/components/TalentCultivationModal';
import SpringFestivalBonusModal from '@/components/SpringFestivalBonusModal';
import { 
  CalendarCheck, 
  Building2, 
  Users, 
  CheckCircle2, 
  Clock, 
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Send,
  Check,
  RefreshCw,
  Plus,
  X,
  Trash2,
  Upload,
  TrendingUp,
  ChevronDown,
  FileText,
  Calendar,
  Sparkles
} from 'lucide-react';
import type { Store, MonthlyStoreSummary, MonthlyStatusType, NewbieLevel, PartialMonthReason, ExtraTask, EmployeeMovementHistory } from '@/types/workflow';
import { formatPromotionPosition, getMovementNotesForDisplay } from '@/lib/monthly-staff/promotion-level';
import { 
  MONTHLY_STATUS_OPTIONS, 
  POSITION_OPTIONS,
  NEWBIE_LEVEL_OPTIONS,
  ADMIN_LEVEL_OPTIONS,
  PARTIAL_MONTH_REASON_OPTIONS,
  EXTRA_TASK_OPTIONS,
  SPECIAL_ROLE_OPTIONS
} from '@/types/workflow';
import { generateSingleItemBonusPDF } from '@/components/SingleItemBonusPDF';
import { checkEventDate, checkReasonStatus, expectedStatusForReason, notesPlaceholderForReason, reasonRequiresEventDate, suggestReasonForStatus, withEventDatePrefix } from '@/lib/monthly-staff/reason-status';
import {
  calcMonthlyBonus,
  calcQuarterlyBonus,
  MONTHLY_THRESHOLDS,
  MONTHLY_DAILY_GP_STEP,
  QUARTERLY_THRESHOLDS,
  formatAmount,
  formatRate,
  type BonusResult,
  type MonthlyPerformance,
  type QuarterlyBonusResult,
  type ThresholdDef,
} from '@/lib/performance/bonus-calc';

function MonthlyStatusContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<string>('member');
  const [userDepartment, setUserDepartment] = useState<string>('');
  const [userJobTitle, setUserJobTitle] = useState<string>('');
  const [canViewStats, setCanViewStats] = useState(false);
  const [canViewSupportHours, setCanViewSupportHours] = useState(false);
  const [canEditSupportHours, setCanEditSupportHours] = useState(false);
  const [canEditSupportBonus, setCanEditSupportBonus] = useState(false);
  const [canAddEmployee, setCanAddEmployee] = useState(false);
  const [canAccessActivityManagement, setCanAccessActivityManagement] = useState(false);
  const [canViewPerformance, setCanViewPerformance] = useState(false);
  const [canViewMonthlyBonusDetail, setCanViewMonthlyBonusDetail] = useState(false);
  const [canConfirmStatus, setCanConfirmStatus] = useState(false);
  const [canRevertStatus, setCanRevertStatus] = useState(false);
  const [canUnconfirmStatus, setCanUnconfirmStatus] = useState(false);
  const [canExportMonthlyDownload, setCanExportMonthlyDownload] = useState(false);
  const [managedStores, setManagedStores] = useState<Store[]>([]);
  const [allManagedStores, setAllManagedStores] = useState<Store[]>([]); // 含已停止門市
  const [showInactiveStores, setShowInactiveStores] = useState(false);
  const [selectedYearMonth, setSelectedYearMonth] = useState<string>('');
  const [storeSummaries, setStoreSummaries] = useState<MonthlyStoreSummary[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [showImportStatsModal, setShowImportStatsModal] = useState(false);
  const [showMovementModal, setShowMovementModal] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<{code: string; name: string} | null>(null);
  const [movementHistory, setMovementHistory] = useState<EmployeeMovementHistory[]>([]);
  const [loadingMovement, setLoadingMovement] = useState(false);
  const storeTabsRef = useRef<{ [key: string]: HTMLButtonElement | null }>({});

  // 判斷是否為需要指派的職位（督導、店長）或營業部管理層（經理、主管）
  const needsAssignment = useMemo(() => {
    // 督導或店長
    if (['督導', '店長', '代理店長', '督導(代理店長)'].includes(userJobTitle)) {
      return true;
    }
    // 營業部的經理或主管
    if (userDepartment?.startsWith('營業') && ['經理', '主管'].includes(userJobTitle)) {
      return true;
    }
    return false;
  }, [userJobTitle, userDepartment]);

  // 顯示門市列表：根據 toggle 決定是否含已停止
  const visibleStores = useMemo(
    () => showInactiveStores ? allManagedStores : managedStores,
    [showInactiveStores, allManagedStores, managedStores]
  );

  // 初始化當前年月（使用當前月份或 URL 參數）
  useEffect(() => {
    const urlYearMonth = searchParams.get('year_month');
    if (urlYearMonth) {
      setSelectedYearMonth(urlYearMonth);
    } else {
      const now = new Date();
      const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      setSelectedYearMonth(yearMonth);
    }
  }, [searchParams]);

  // 載入用戶管理的門市
  useEffect(() => {
    loadManagedStores();
  }, []);

  // 當年月或門市列表變更時，載入摘要
  useEffect(() => {
    if (selectedYearMonth && visibleStores.length > 0) {
      loadStoreSummaries();
    }
  }, [selectedYearMonth, visibleStores]);

  // 當選中的門市變更時，滾動到該門市的標籤
  useEffect(() => {
    if (selectedStoreId && storeTabsRef.current[selectedStoreId]) {
      storeTabsRef.current[selectedStoreId]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'center'
      });
    }
  }, [selectedStoreId]);

  const loadManagedStores = async () => {
    try {
      const { getUserManagedStores, checkMonthlyStatusPermissions } = await import('@/app/store/actions');
      const [storesResult, permissionsResult] = await Promise.all([
        getUserManagedStores(),
        checkMonthlyStatusPermissions()
      ]);
      
      if (storesResult.success) {
        const stores = (storesResult.data as Store[]) || [];
        setManagedStores(stores);
        setUserRole(storesResult.role || 'member');
        setUserDepartment(storesResult.department || '');
        setUserJobTitle(storesResult.job_title || '');
        
        // 設定權限
        if (permissionsResult.success) {
          setCanViewStats(permissionsResult.canViewStats || false);
          setCanViewSupportHours(permissionsResult.canViewSupportHours || false);
          setCanEditSupportHours(permissionsResult.canEditSupportHours || false);
          setCanEditSupportBonus(permissionsResult.canEditSupportBonus || false);
          setCanAddEmployee(permissionsResult.canAddEmployee || false);
          setCanAccessActivityManagement(permissionsResult.canAccessActivityManagement || false);
          setCanViewPerformance(permissionsResult.canViewPerformance || false);
          setCanViewMonthlyBonusDetail(permissionsResult.canViewMonthlyBonusDetail || false);
          setCanConfirmStatus(permissionsResult.canConfirmStatus || false);
          setCanRevertStatus(permissionsResult.canRevertStatus || false);
          setCanUnconfirmStatus(permissionsResult.canUnconfirmStatus || false);
          setCanExportMonthlyDownload(permissionsResult.canExportMonthlyDownload || false);
        }
        
        // 檢查 URL 參數中是否有指定門市
        const urlStoreId = searchParams.get('store_id');
        if (urlStoreId && stores.some(s => s.id === urlStoreId)) {
          // 如果 URL 中有指定門市且該門市在管理列表中，則選擇該門市
          setSelectedStoreId(urlStoreId);
        } else if (stores.length === 1) {
          // 否則，如果只有一間門市，自動選擇
          setSelectedStoreId(stores[0].id);
        }
      }
    } catch (error) {
      console.error('Error loading managed stores:', error);
    } finally {
      setLoading(false);
    }
  };

  const loadStoreSummaries = async (moveToNext: boolean = false) => {
    try {
      const { getMonthlyStoreSummaries } = await import('@/app/store/actions');
      const result = await getMonthlyStoreSummaries(selectedYearMonth);
      
      if (result.success) {
        const summaries = (result.data as MonthlyStoreSummary[]) || [];
        setStoreSummaries(summaries);
        
        // 如果 moveToNext 為 true，自動跳到下一間未確認的門市
        if (moveToNext && selectedStoreId) {
          const currentIndex = managedStores.findIndex(s => s.id === selectedStoreId);
          if (currentIndex >= 0 && currentIndex < managedStores.length - 1) {
            // 尋找下一間未確認的門市
            const remainingStores = managedStores.slice(currentIndex + 1);
            const nextUnconfirmed = remainingStores.find(store => {
              const summary = summaries.find((s: MonthlyStoreSummary) => s.store_id === store.id);
              return summary?.store_status !== 'confirmed';
            });
            
            // 如果找到未確認的門市就跳過去，否則保持在當前門市
            if (nextUnconfirmed) {
              setSelectedStoreId(nextUnconfirmed.id);
            }
          }
        }
      }
    } catch (error) {
      console.error('Error loading store summaries:', error);
    }
  };

  // 年月導航
  const navigateMonth = (direction: 'prev' | 'next') => {
    const [year, month] = selectedYearMonth.split('-').map(Number);
    let newYear = year;
    let newMonth = month + (direction === 'next' ? 1 : -1);
    
    if (newMonth > 12) {
      newMonth = 1;
      newYear++;
    } else if (newMonth < 1) {
      newMonth = 12;
      newYear--;
    }
    
    setSelectedYearMonth(`${newYear}-${String(newMonth).padStart(2, '0')}`);
  };

  // 載入員工異動歷程
  const loadMovementHistory = async (employeeCode: string, employeeName: string) => {
    setSelectedEmployee({ code: employeeCode, name: employeeName });
    setShowMovementModal(true);
    setLoadingMovement(true);
    
    try {
      const supabase = (await import('@/lib/supabase/client')).createClient();
      
      const { data, error } = await supabase
        .from('employee_movement_history')
        .select(`
          *,
          stores:store_id (
            store_name
          )
        `)
        .eq('employee_code', employeeCode)
        .not('store_id', 'is', null)
        .order('movement_date', { ascending: false });

      if (error) {
        console.error('Error loading movement history:', error);
        throw error;
      }
      setMovementHistory((data || []) as EmployeeMovementHistory[]);
    } catch (error) {
      console.error('Error loading movement history:', error);
      setMovementHistory([]);
    } finally {
      setLoadingMovement(false);
    }
  };

  // 獲取異動類型顯示文字
  const getMovementTypeLabel = (type: string, newValue?: string | null) => {
    if (type === 'promotion' && newValue === '代理店長') return '代理（舊紀錄）';
    switch (type) {
      case 'onboarding': return '入職';
      case 'promotion': return '升職';
      case 'acting_manager': return '代理';
      case 'store_transfer': return '調店';
      case 'leave_without_pay': return '留職停薪';
      case 'return_to_work': return '復職';
      case 'pass_probation': return '過試用期';
      case 'resignation': return '離職';
      default: return type;
    }
  };

  // 獲取異動類型顏色
  const getMovementTypeColor = (type: string) => {
    switch (type) {
      case 'onboarding': return 'bg-teal-100 text-teal-700';
      case 'promotion': return 'bg-emerald-100 text-emerald-700';
      case 'acting_manager': return 'bg-orange-100 text-orange-700';
      case 'store_transfer': return 'bg-cyan-100 text-cyan-700';
      case 'leave_without_pay': return 'bg-yellow-100 text-yellow-700';
      case 'return_to_work': return 'bg-blue-100 text-blue-700';
      case 'pass_probation': return 'bg-purple-100 text-purple-700';
      case 'resignation': return 'bg-gray-100 text-gray-700';
      default: return 'bg-gray-100 text-gray-700';
    }
  };

  // 獲取狀態顏色
  const getStatusColor = (status: string) => {
    switch (status) {
      case 'confirmed': return 'bg-green-100 text-green-800';
      case 'submitted': return 'bg-blue-100 text-blue-800';
      case 'in_progress': return 'bg-yellow-100 text-yellow-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };

  // 獲取狀態標籤
  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'confirmed': return '已確認';
      case 'submitted': return '已提交';
      case 'in_progress': return '填寫中';
      default: return '待填寫';
    }
  };

  // 獲取狀態圖標
  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'confirmed': return <CheckCircle2 className="w-5 h-5 text-green-600" />;
      case 'submitted': return <Send className="w-5 h-5 text-blue-600" />;
      case 'in_progress': return <Clock className="w-5 h-5 text-yellow-600" />;
      default: return <AlertCircle className="w-5 h-5 text-gray-400" />;
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 p-8 flex items-center justify-center">
        <div className="text-gray-600">載入中...</div>
      </div>
    );
  }

  // 計算統計資料
  const totalStores = managedStores.length;
  const confirmedStores = storeSummaries.filter(s => s.store_status === 'confirmed').length;
  const submittedStores = storeSummaries.filter(s => s.store_status === 'submitted').length;
  const pendingStores = totalStores - confirmedStores - submittedStores;

  return (
    <div className="min-h-screen bg-gray-50 p-6 lg:p-8">
      <div className="w-full">
        {/* Header with Year/Month Selector */}
        <div className="mb-8 bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between flex-wrap gap-4">
            <div className="flex items-center gap-3">
              <CalendarCheck className="text-blue-600" size={40} />
              <div>
                <h1 className="text-3xl font-bold text-gray-900">每月人員狀態確認</h1>
                <p className="text-sm text-gray-600">確認並管理每月人員的工作狀態，用於獎金計算</p>
              </div>
            </div>
            
            <div className="flex items-center gap-3 flex-wrap">
              {/* 活動檢視按鈕 - 條件由 checkMonthlyStatusPermissions 計算：view_all，或 view_own 且有 store_managers 任命 */}
              {canAccessActivityManagement && (
                <>
                  <Link
                    href="/activity-management"
                    className="px-4 py-2 bg-gradient-to-r from-purple-500 to-pink-500 text-white rounded-lg hover:from-purple-600 hover:to-pink-600 transition-all flex items-center gap-2 font-medium shadow-md hover:shadow-lg"
                  >
                    <Sparkles className="w-5 h-5" />
                    活動檢視
                  </Link>
                </>
              )}
              {/* 年份選擇器 */}
              <div className="flex flex-col">
                <label className="text-xs text-gray-600 mb-1">年份</label>
                <select
                  value={selectedYearMonth.split('-')[0]}
                  onChange={(e) => {
                    const month = selectedYearMonth.split('-')[1];
                    setSelectedYearMonth(`${e.target.value}-${month}`);
                  }}
                  className="px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                >
                  {Array.from({ length: 5 }, (_, i) => {
                    const year = new Date().getFullYear() - 2 + i;
                    return (
                      <option key={year} value={year}>
                        {year} 年
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* 月份選擇器 */}
              <div className="flex flex-col">
                <label className="text-xs text-gray-600 mb-1">月份</label>
                <select
                  value={selectedYearMonth.split('-')[1]}
                  onChange={(e) => {
                    const year = selectedYearMonth.split('-')[0];
                    setSelectedYearMonth(`${year}-${e.target.value}`);
                  }}
                  className="px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                >
                  {Array.from({ length: 12 }, (_, i) => {
                    const month = String(i + 1).padStart(2, '0');
                    return (
                      <option key={month} value={month}>
                        {i + 1} 月
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* 匯入按鈕 */}
              {canViewStats && (
                <div className="flex gap-2">
                  <div className="flex flex-col">
                    <label className="text-xs text-transparent mb-1">操作</label>
                    <button
                      onClick={() => setShowImportModal(true)}
                      className="px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors flex items-center gap-2 font-medium shadow-sm"
                    >
                      <Upload size={18} />
                      匯入業績資料
                    </button>
                  </div>
                  <div className="flex flex-col">
                    <label className="text-xs text-transparent mb-1">操作</label>
                    <button
                      onClick={() => setShowImportStatsModal(true)}
                      className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors flex items-center gap-2 font-medium shadow-sm"
                    >
                      <Upload size={18} />
                      匯入門市統計
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 統計卡片 - 只有督導/經理/營業部助理看得到 */}
        {canViewStats && (
          <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
            <StatCard
              title="總門市數"
              value={totalStores}
              icon={<Building2 className="w-6 h-6" />}
              color="blue"
            />
            <StatCard
              title="已確認"
              value={confirmedStores}
              icon={<CheckCircle2 className="w-6 h-6" />}
              color="green"
            />
            <StatCard
              title="已提交"
              value={submittedStores}
              icon={<Send className="w-6 h-6" />}
              color="yellow"
            />
            <StatCard
              title="待填寫"
              value={pendingStores}
              icon={<AlertCircle className="w-6 h-6" />}
              color="gray"
            />
          </div>
        )}

        {/* 門市列表 / 門市切換器 */}
        {managedStores.length === 0 && allManagedStores.length === 0 ? (
          <div className="bg-white rounded-lg shadow-lg p-12 text-center">
            <Building2 className="w-16 h-16 mx-auto text-gray-400 mb-4" />
            <h3 className="text-xl font-semibold text-gray-900 mb-2">
              尚未指派門市
            </h3>
            <p className="text-gray-600">
              請聯繫管理員將您指派到門市
            </p>
          </div>
        ) : visibleStores.length === 1 && !showInactiveStores ? (
          // 店長視圖 - 直接顯示門市詳情
          <>
            {/* 歷史門市切換按鈕（若有已停止門市） */}
            {allManagedStores.length > managedStores.length && (
              <div className="flex justify-end mb-3">
                <button
                  onClick={() => setShowInactiveStores(true)}
                  className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-700 border border-gray-300 rounded-lg px-3 py-1.5 hover:bg-gray-50 transition-colors"
                >
                  <Building2 className="w-3.5 h-3.5" />
                  顯示已停止門市歷史（{allManagedStores.length - managedStores.length}間）
                </button>
              </div>
            )}
            <StoreStatusDetail
              store={visibleStores[0]}
              yearMonth={selectedYearMonth}
              userRole={userRole}
              userDepartment={userDepartment}
              userJobTitle={userJobTitle}
              managedStores={visibleStores}
              canViewStats={canViewStats}
              canViewSupportHours={canViewSupportHours}
              canEditSupportHours={canEditSupportHours}
              canEditSupportBonus={canEditSupportBonus}
              canAddEmployee={canAddEmployee}
              canViewPerformance={canViewPerformance}
              canViewMonthlyBonusDetail={canViewMonthlyBonusDetail}
              canConfirmStatus={canConfirmStatus}
              canRevertStatus={canRevertStatus}
              canUnconfirmStatus={canUnconfirmStatus}
              canExportMonthlyDownload={canExportMonthlyDownload}
              onRefresh={loadStoreSummaries}
            />
          </>
        ) : (
          // 督導/經理視圖（或含已停止門市的店長視圖） - 門市選擇器 + 詳情
          <div className="space-y-6">
            {/* 門市選擇標籤 */}
            <div className="bg-white rounded-lg shadow overflow-hidden">
              <div className="border-b border-gray-200">
                <div className="flex items-center">
                  <div className="flex overflow-x-auto flex-1">
                    {visibleStores.map((store) => {
                      const summary = storeSummaries.find(s => s.store_id === store.id);
                      const isSelected = selectedStoreId === store.id;
                      const isInactive = !store.is_active;

                      return (
                        <button
                          key={store.id}
                          ref={(el) => { storeTabsRef.current[store.id] = el; }}
                          onClick={() => setSelectedStoreId(store.id)}
                          className={`px-6 py-4 font-medium text-sm whitespace-nowrap border-b-2 transition-colors flex items-center gap-2 ${
                            isSelected
                              ? 'border-blue-600 text-blue-600 bg-blue-50'
                              : isInactive
                              ? 'border-transparent text-gray-400 hover:text-gray-600 hover:border-gray-300'
                              : 'border-transparent text-gray-600 hover:text-gray-900 hover:border-gray-300'
                          }`}
                        >
                          {isInactive
                            ? <Building2 className="w-4 h-4 text-gray-400" />
                            : getStatusIcon(summary?.store_status || 'pending')
                          }
                          <span>{store.store_name}</span>
                          {isInactive ? (
                            <span className="ml-1 px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-500">
                              已停止
                            </span>
                          ) : (
                            <span className={`ml-2 px-2 py-0.5 text-xs rounded-full ${
                              getStatusColor(summary?.store_status || 'pending')
                            }`}>
                              {getStatusLabel(summary?.store_status || 'pending')}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {/* 已停止門市 toggle */}
                  {allManagedStores.length > managedStores.length && (
                    <div className="flex-shrink-0 px-4 border-l border-gray-200">
                      <button
                        onClick={() => setShowInactiveStores(v => !v)}
                        className={`flex items-center gap-1.5 text-xs rounded-lg px-3 py-1.5 transition-colors border ${
                          showInactiveStores
                            ? 'bg-gray-200 text-gray-700 border-gray-300'
                            : 'bg-white text-gray-500 border-gray-300 hover:bg-gray-50'
                        }`}
                      >
                        <Building2 className="w-3.5 h-3.5" />
                        {showInactiveStores ? '隱藏已停止' : `已停止（${allManagedStores.length - managedStores.length}）`}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* 選中門市的詳情 */}
              {selectedStoreId ? (
                <div className="p-6">
                  <StoreStatusDetail
                    store={visibleStores.find(s => s.id === selectedStoreId)!}
                    yearMonth={selectedYearMonth}
                    userRole={userRole}
                    userDepartment={userDepartment}
                    userJobTitle={userJobTitle}
                    managedStores={visibleStores}
                    canViewStats={canViewStats}
                    canViewSupportHours={canViewSupportHours}
                    canEditSupportHours={canEditSupportHours}
                    canEditSupportBonus={canEditSupportBonus}
                    canAddEmployee={canAddEmployee}
                    canViewPerformance={canViewPerformance}
                    canViewMonthlyBonusDetail={canViewMonthlyBonusDetail}
                    canConfirmStatus={canConfirmStatus}
                    canRevertStatus={canRevertStatus}
                    canUnconfirmStatus={canUnconfirmStatus}
                    canExportMonthlyDownload={canExportMonthlyDownload}
                    onRefresh={(moveToNext?: boolean) => loadStoreSummaries(moveToNext || false)}
                  />
                </div>
              ) : (
                <div className="p-12 text-center text-gray-500">
                  請選擇一間門市查看詳情
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 匯入業績 Modal - 主頁面層級 */}
      {showImportModal && (
        <ImportPerformanceModal
          yearMonth={selectedYearMonth}
          onClose={() => setShowImportModal(false)}
          onSuccess={() => {
            setShowImportModal(false);
            loadStoreSummaries();
          }}
        />
      )}

      {/* 匯入門市統計 Modal */}
      {showImportStatsModal && (
        <ImportStoreStatsModal
          yearMonth={selectedYearMonth}
          onClose={() => setShowImportStatsModal(false)}
          onSuccess={() => {
            setShowImportStatsModal(false);
            loadStoreSummaries();
          }}
        />
      )}

      {/* 員工異動歷程 Modal */}
      {showMovementModal && selectedEmployee && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
                  <TrendingUp className="text-emerald-600" />
                  人員異動歷程
                </h3>
                <p className="text-sm text-gray-600 mt-1">
                  {selectedEmployee.name} ({selectedEmployee.code})
                </p>
              </div>
              <button
                onClick={() => setShowMovementModal(false)}
                className="text-gray-400 hover:text-gray-600 transition-colors"
              >
                <X size={24} />
              </button>
            </div>

            <div className="p-6">
              {loadingMovement ? (
                <div className="text-center py-8">
                  <div className="animate-spin rounded-full h-8 w-8 border-2 border-emerald-600 border-t-transparent mx-auto mb-2"></div>
                  <p className="text-gray-600">載入中...</p>
                </div>
              ) : movementHistory.length === 0 ? (
                <div className="text-center py-8">
                  <Calendar className="w-12 h-12 mx-auto text-gray-400 mb-2" />
                  <p className="text-gray-600">尚無異動記錄</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* 時間軸線 */}
                  <div className="relative">
                    <div className="absolute left-6 top-0 bottom-0 w-0.5 bg-gray-200"></div>
                    
                    {movementHistory.map((record, index) => (
                      <div key={record.id} className="relative flex gap-4 mb-6">
                        {/* 時間點 */}
                        <div className="relative z-10 w-12 flex-shrink-0 flex items-start justify-center pt-1">
                          <div className="w-3 h-3 rounded-full bg-emerald-600 ring-4 ring-white"></div>
                        </div>

                        {/* 內容 */}
                        <div className="flex-1 bg-gray-50 rounded-lg p-4">
                          <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Calendar className="w-4 h-4 text-gray-400" />
                              <span className="text-sm font-medium text-gray-900">
                                {record.movement_date}
                              </span>
                              <span className={`px-2 py-1 text-xs rounded-full ${getMovementTypeColor(record.movement_type)}`}>
                                {getMovementTypeLabel(record.movement_type, record.new_value)}
                              </span>
                              {(record.stores?.store_name || record.stores?.name) && (
                                <span className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded-full">
                                  {record.stores?.store_name || record.stores?.name}
                                </span>
                              )}
                            </div>
                          </div>

                          {record.movement_type === 'onboarding' && (record.stores?.store_name || record.stores?.name) && (
                            <p className="text-sm text-blue-700 mb-2">
                              入職門市：{record.stores?.store_name || record.stores?.name}
                            </p>
                          )}
                          
                          {record.movement_type === 'promotion' && record.new_value && (
                            <div className="flex items-center gap-2 mb-2">
                              <span className="text-sm text-gray-600">升至：</span>
                              <span className="font-semibold text-emerald-600">{formatPromotionPosition(record.new_value, record.notes)}</span>
                            </div>
                          )}

                          {record.movement_type === 'acting_manager' && (
                            <div className="flex items-center gap-2 mb-2">
                              <span className="text-sm text-gray-600">代理職位：</span>
                              <span className="font-semibold text-orange-700">代理店長</span>
                            </div>
                          )}

                          {record.movement_type === 'store_transfer' && (record.old_value || record.new_value) && (
                            <div className="flex items-center gap-2 mb-2">
                              <span className="text-sm text-gray-600">調店：</span>
                              <span className="font-medium text-orange-600">{record.old_value || '未知'}</span>
                              <span className="text-gray-400">→</span>
                              <span className="font-semibold text-cyan-600">{record.new_value || '未知'}</span>
                            </div>
                          )}

                          {getMovementNotesForDisplay(record.notes) && (
                            <p className="text-sm text-gray-600 mt-2">
                              備註：{getMovementNotesForDisplay(record.notes)}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="sticky bottom-0 bg-white border-t border-gray-200 px-6 py-4 flex justify-end">
              <button
                onClick={() => setShowMovementModal(false)}
                className="px-6 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors font-medium"
              >
                關閉
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 統計卡片元件
function StatCard({
  title,
  value,
  icon,
  color,
}: {
  title: string;
  value: number;
  icon: React.ReactNode;
  color: 'blue' | 'green' | 'yellow' | 'gray';
}) {
  const colorClasses = {
    blue: 'bg-blue-500',
    green: 'bg-green-500',
    yellow: 'bg-yellow-500',
    gray: 'bg-gray-500',
  };

  return (
    <div className="bg-white rounded-lg shadow p-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-600 mb-1">{title}</p>
          <p className="text-3xl font-bold text-gray-900">{value}</p>
        </div>
        <div className={`${colorClasses[color]} text-white p-3 rounded-lg`}>
          {icon}
        </div>
      </div>
    </div>
  );
}

// 門市狀態詳情元件
interface QuarterPerformanceSummary {
  year: number;
  quarterNumber: number;
  quarterLabel: string;
  includedThroughMonth: number;
  months: number[];
  monthlyBonuses: Array<BonusResult | null>;
  quarterlyResult: QuarterlyBonusResult | null;
  quarterlyThresholds: ThresholdDef[];
}

function StoreStatusDetail({
  store,
  yearMonth,
  userRole,
  userDepartment,
  userJobTitle,
  managedStores,
  canViewStats,
  canViewSupportHours,
  canEditSupportHours,
  canEditSupportBonus,
  canAddEmployee,
  canViewPerformance,
  canViewMonthlyBonusDetail,
  canConfirmStatus,
  canRevertStatus,
  canUnconfirmStatus,
  canExportMonthlyDownload,
  onRefresh
}: {
  store: Store;
  yearMonth: string;
  userRole: string;
  userDepartment: string;
  userJobTitle: string;
  managedStores: Store[];
  canViewStats: boolean;
  canViewSupportHours: boolean;
  canEditSupportHours: boolean;
  canEditSupportBonus: boolean;
  canAddEmployee: boolean;
  canViewPerformance: boolean;
  canViewMonthlyBonusDetail: boolean;
  canConfirmStatus: boolean;
  canRevertStatus: boolean;
  canUnconfirmStatus: boolean;
  canExportMonthlyDownload: boolean;
  onRefresh: (moveToNext?: boolean) => void;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [staffList, setStaffList] = useState<any[]>([]);
  const [storeStatus, setStoreStatus] = useState<string>('pending');
  const [isInitializing, setIsInitializing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showMealAllowanceModal, setShowMealAllowanceModal] = useState(false);
  const [showSupportBonusModal, setShowSupportBonusModal] = useState(false);
  const [showTransportExpenseModal, setShowTransportExpenseModal] = useState(false);
  const [showTalentCultivationModal, setShowTalentCultivationModal] = useState(false);
  const [showSpringFestivalBonusModal, setShowSpringFestivalBonusModal] = useState(false);
  const [showMonthlyBonusDetailModal, setShowMonthlyBonusDetailModal] = useState(false);
  const [loadingMonthlyBonusDetail, setLoadingMonthlyBonusDetail] = useState(false);
  const [monthlyBonusDetails, setMonthlyBonusDetails] = useState<any[]>([]);
  const [monthlyBonusNameFilter, setMonthlyBonusNameFilter] = useState('');
  const [showMonthlyPerformanceModal, setShowMonthlyPerformanceModal] = useState(false);
  const [loadingMonthlyPerformance, setLoadingMonthlyPerformance] = useState(false);
  const [monthlyPerformanceSnapshot, setMonthlyPerformanceSnapshot] = useState<any | null>(null);
  const [showQuarterPerformanceModal, setShowQuarterPerformanceModal] = useState(false);
  const [loadingQuarterPerformance, setLoadingQuarterPerformance] = useState(false);
  const [quarterPerformanceSummary, setQuarterPerformanceSummary] = useState<QuarterPerformanceSummary | null>(null);
  const [showQuarterBonusSummaryModal, setShowQuarterBonusSummaryModal] = useState(false);
  const [loadingQuarterBonusSummary, setLoadingQuarterBonusSummary] = useState(false);
  const [quarterBonusSummary, setQuarterBonusSummary] = useState<any | null>(null);
  const [showMovementModal, setShowMovementModal] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<{code: string; name: string} | null>(null);
  const [movementHistory, setMovementHistory] = useState<any[]>([]);
  const [loadingMovement, setLoadingMovement] = useState(false);

  // 門市每月統計資料（統計表單與支援時數表單共用，由這裡讀一次再傳下去）
  const [storeSummary, setStoreSummary] = useState<any | null>(null);
  const [storeSummaryLoading, setStoreSummaryLoading] = useState(true);
  const storeSummaryRequestRef = useRef(0);

  // 判斷是否為需要指派的職位（督導或店長）
  const needsAssignment = ['督導', '店長', '代理店長', '督導(代理店長)'].includes(userJobTitle);

  const [expandedStaffIds, setExpandedStaffIds] = useState<Set<string>>(new Set());
  const [staffDetails, setStaffDetails] = useState<{ [key: string]: any[] }>({});

  // 職位排序優先順序
  const getPositionOrder = (position: string): number => {
    // 一般職位
    const positionMap: { [key: string]: number } = {
      '總經理': 1,
      '副總經理': 2,
      '資深經理': 3,
      '經理': 4,
      '督導': 5,
      '督導(代理店長)': 6,
      '店長': 7,
      '代理店長': 8,
      '副店長': 9,
      '主任': 10,
      '資深副理': 11,
      '副理': 12,
      '組長': 13,
      '資深專員': 14,
      '高級專員': 15,
      '專員': 16,
      '出納專員': 17,
      '助理': 18,
      '新人': 19,
      '行政': 19,
      '兼職': 20,
      '實習生': 21
    };
    
    return positionMap[position] || 999;
  };

  useEffect(() => {
    loadStaffStatus();
  }, [store.id, yearMonth]);

  // 檢查是否為該門市的店長（包括被指派為店長的督導）
  const isStoreManager = managedStores.some(s => s.id === store.id) &&
    ['店長', '代理店長', '督導', '督導(代理店長)'].includes(userJobTitle);
  const hasEditSupportPermission = canEditSupportHours || (['admin', 'supervisor', 'area_manager'].includes(userRole) || isStoreManager);
  const shouldViewStats = canViewStats;
  const shouldViewSupportHours = canViewSupportHours || hasEditSupportPermission;
  // 統計表單或支援時數表單至少顯示其一時才需要讀取
  const needsStoreSummary = shouldViewStats || hasEditSupportPermission;

  useEffect(() => {
    if (!needsStoreSummary) return;
    loadStoreSummary();
  }, [store.id, yearMonth, needsStoreSummary]);

  const loadStoreSummary = async () => {
    const requestId = ++storeSummaryRequestRef.current;
    setStoreSummaryLoading(true);
    try {
      const { getStoreMonthlySummary } = await import('@/app/store/actions');
      const result = await getStoreMonthlySummary(yearMonth, store.id);
      if (requestId !== storeSummaryRequestRef.current) return;
      // 與原本兩個表單各自讀取時相同：讀取失敗或沒有資料時，不覆蓋表單目前顯示的內容
      if (result.success && result.data) {
        setStoreSummary(result.data);
      }
    } catch (error) {
      console.error('Error loading store summary:', error);
    } finally {
      if (requestId === storeSummaryRequestRef.current) {
        setStoreSummaryLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!showMonthlyBonusDetailModal && !showQuarterBonusSummaryModal && !showMonthlyPerformanceModal && !showQuarterPerformanceModal) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }

      if (showQuarterPerformanceModal) {
        setShowQuarterPerformanceModal(false);
        return;
      }

      if (showQuarterBonusSummaryModal) {
        setShowQuarterBonusSummaryModal(false);
        return;
      }

      if (showMonthlyPerformanceModal) {
        setShowMonthlyPerformanceModal(false);
        return;
      }

      if (showMonthlyBonusDetailModal) {
        setShowMonthlyBonusDetailModal(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showMonthlyBonusDetailModal, showQuarterBonusSummaryModal, showMonthlyPerformanceModal, showQuarterPerformanceModal]);

  const loadStaffStatus = async () => {
    setLoading(true);
    try {
      const { getMonthlyStaffStatus } = await import('@/app/store/actions');
      const result = await getMonthlyStaffStatus(yearMonth, store.id);
      
      if (result.success) {
        // 按代理店長和職位排序
        const sortedData = (result.data || []).sort((a: any, b: any) => {
          // 優先：代理店長排最前面
          if (a.is_acting_manager && !b.is_acting_manager) return -1;
          if (!a.is_acting_manager && b.is_acting_manager) return 1;
          
          // 其次：按職位排序
          const orderA = getPositionOrder(a.position || '');
          const orderB = getPositionOrder(b.position || '');
          return orderA - orderB;
        });
        setStaffList(sortedData);
        // 判斷整體狀態
        if (result.data?.length > 0) {
          const allConfirmed = result.data.every((s: any) => s.status === 'confirmed');
          const allSubmitted = result.data.every((s: any) => s.status === 'submitted' || s.status === 'confirmed');
          
          if (allConfirmed) {
            setStoreStatus('confirmed');
          } else if (allSubmitted) {
            setStoreStatus('submitted');
          } else {
            setStoreStatus('in_progress');
          }
        } else {
          setStoreStatus('pending');
        }
      }
    } catch (error) {
      console.error('Error loading staff status:', error);
    } finally {
      setLoading(false);
    }
  };

  // 載入員工異動歷程
  const loadMovementHistory = async (employeeCode: string, employeeName: string) => {
    setSelectedEmployee({ code: employeeCode, name: employeeName });
    setShowMovementModal(true);
    setLoadingMovement(true);
    
    try {
      const supabase = (await import('@/lib/supabase/client')).createClient();
      
      const { data, error } = await supabase
        .from('employee_movement_history')
        .select(`
          *,
          stores:store_id (
            store_name
          )
        `)
        .eq('employee_code', employeeCode)
        .not('store_id', 'is', null)
        .order('movement_date', { ascending: false });

      if (error) {
        console.error('Error loading movement history:', error);
        throw error;
      }
      setMovementHistory((data || []) as EmployeeMovementHistory[]);
    } catch (error) {
      console.error('Error loading movement history:', error);
      setMovementHistory([]);
    } finally {
      setLoadingMovement(false);
    }
  };

  // 獲取異動類型顯示文字
  const getMovementTypeLabel = (type: string, newValue?: string | null) => {
    if (type === 'promotion' && newValue === '代理店長') return '代理（舊紀錄）';
    switch (type) {
      case 'onboarding': return '入職';
      case 'promotion': return '升職';
      case 'acting_manager': return '代理';
      case 'store_transfer': return '調店';
      case 'leave_without_pay': return '留職停薪';
      case 'return_to_work': return '復職';
      case 'pass_probation': return '過試用期';
      case 'resignation': return '離職';
      default: return type;
    }
  };

  // 獲取異動類型顏色
  const getMovementTypeColor = (type: string) => {
    switch (type) {
      case 'onboarding': return 'bg-teal-100 text-teal-700';
      case 'promotion': return 'bg-emerald-100 text-emerald-700';
      case 'acting_manager': return 'bg-orange-100 text-orange-700';
      case 'store_transfer': return 'bg-cyan-100 text-cyan-700';
      case 'leave_without_pay': return 'bg-yellow-100 text-yellow-700';
      case 'return_to_work': return 'bg-blue-100 text-blue-700';
      case 'pass_probation': return 'bg-purple-100 text-purple-700';
      case 'resignation': return 'bg-gray-100 text-gray-700';
      default: return 'bg-gray-100 text-gray-700';
    }
  };

  // 切換展開/收合員工業績明細
  const toggleStaffDetails = async (staffId: string) => {
    const newExpanded = new Set(expandedStaffIds);
    
    if (newExpanded.has(staffId)) {
      // 收合
      newExpanded.delete(staffId);
      setExpandedStaffIds(newExpanded);
    } else {
      // 展開 - 如果還沒載入過，先獲取數據
      if (!staffDetails[staffId]) {
        try {
          const response = await fetch(`/api/staff-performance-details?staff_status_id=${staffId}`);
          const result = await response.json();
          
          if (result.success && result.data && result.data.length > 0) {
            setStaffDetails(prev => ({
              ...prev,
              [staffId]: result.data
            }));
          }
        } catch (error) {
          console.error('Error loading staff details:', error);
        }
      }
      newExpanded.add(staffId);
      setExpandedStaffIds(newExpanded);
    }
  };

  const handleInitialize = async () => {
    setIsInitializing(true);
    try {
      const { initializeMonthlyStatus } = await import('@/app/store/actions');
      const result = await initializeMonthlyStatus(yearMonth, store.id);
      
      if (result.success) {
        if (result.initialized) {
          alert(`✅ 成功初始化員工的狀態資料`);
        }
        loadStaffStatus();
        onRefresh();
      } else {
        alert(`❌ 初始化失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error initializing:', error);
      alert('初始化失敗');
    } finally {
      setIsInitializing(false);
    }
  };

  const handleSubmit = async () => {
    const partTimeHoursMissing = staffList.filter(staff => {
      if (staff.employment_type !== 'part_time') return false;
      const hours = Number(staff.work_hours);
      return !Number.isFinite(hours) || hours <= 0;
    });
    const missingHoursMessage = partTimeHoursMissing.length > 0
      ? `\n\n提醒：以下兼職人員尚未填寫本月工作時數（空白或 0）：\n${partTimeHoursMissing
        .map(staff => `${staff.employee_code} ${staff.employee_name}`)
        .join('\n')}\n\n仍要送出審核嗎？取消可返回補填。`
      : '';

    if (!confirm(`確定要提交此門市的人員狀態？提交後店長將無法再修改。${missingHoursMessage}`)) {
      return;
    }

    setIsSubmitting(true);
    try {
      const { submitStoreStatus } = await import('@/app/store/actions');
      const result = await submitStoreStatus(yearMonth, store.id, false);
      
      if (result.success) {
        alert('✅ 成功提交');
        loadStaffStatus();
        onRefresh();
      } else if (result.needNewbieCheck && result.newbiesNeedCheck) {
        // 有新人需要檢查階段
        setIsSubmitting(false);
        
        for (const newbie of result.newbiesNeedCheck) {
          const message = `${newbie.employee_code} ${newbie.employee_name}\n到職日：${newbie.start_date}\n目前系統登記為：${newbie.current_level}\n建議：${newbie.suggested_action}\n\n是否需進行該人員職位階段編輯？`;
          
          if (confirm(message)) {
            // 使用者選擇編輯，跳轉到編輯頁面
            router.push(`/monthly-status/edit/${newbie.id}?year_month=${yearMonth}&store_id=${store.id}`);
            return; // 跳轉後結束流程
          }
        }
        
        // 所有新人都選擇「否」，代表店長確認過，繼續提交（跳過檢查）
        if (confirm('確認所有新人階段無誤，繼續提交？')) {
          setIsSubmitting(true);
          const finalResult = await submitStoreStatus(yearMonth, store.id, true);
          
          if (finalResult.success) {
            alert('✅ 成功提交');
            loadStaffStatus();
            onRefresh();
          } else {
            alert(`❌ 提交失敗: ${finalResult.error}`);
          }
          setIsSubmitting(false);
        }
      } else {
        alert(`❌ 提交失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error submitting:', error);
      alert('提交失敗');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirm = async () => {
    if (!confirm('確定要確認此門市的人員狀態？確認後資料將用於獎金計算。')) {
      return;
    }

    setIsConfirming(true);
    try {
      const { confirmStoreStatus } = await import('@/app/store/actions');
      const result = await confirmStoreStatus(yearMonth, store.id);
      
      if (result.success) {
        alert('✅ 確認成功');
        loadStaffStatus();
        // 傳入 true 表示自動跳到下一間未確認的門市
        onRefresh(true);
      } else {
        alert(`❌ 確認失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error confirming:', error);
      alert('確認失敗');
    } finally {
      setIsConfirming(false);
    }
  };

  const handleUnconfirm = async () => {
    if (!confirm('確定要取消確認此門市的人員狀態？取消後將回到已提交狀態。')) {
      return;
    }

    setIsConfirming(true);
    try {
      const { unconfirmStoreStatus } = await import('@/app/store/actions');
      const result = await unconfirmStoreStatus(yearMonth, store.id);
      
      if (result.success) {
        alert('✅ 已取消確認');
        loadStaffStatus();
        onRefresh();
      } else {
        alert(`❌ 取消失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error unconfirming:', error);
      alert('取消失敗');
    } finally {
      setIsConfirming(false);
    }
  };

  const handleRevert = async () => {
    if (!confirm('確定要恢復此門市的人員狀態？恢復後將回到待填寫狀態，店長可重新編輯。')) {
      return;
    }

    setIsConfirming(true);
    try {
      const { revertSubmitStatus } = await import('@/app/store/actions');
      const result = await revertSubmitStatus(yearMonth, store.id);
      
      if (result.success) {
        alert('✅ 已恢復至待填寫狀態');
        loadStaffStatus();
        onRefresh();
      } else {
        alert(`❌ 恢復失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error reverting:', error);
      alert('恢復失敗');
    } finally {
      setIsConfirming(false);
    }
  };

  const handleExportBonusPDF = async () => {
    try {
      // 從 API 獲取獎金資料
      const response = await fetch('/api/export-single-item-bonus-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year_month: yearMonth,
          store_id: store.id
        })
      });

      if (!response.ok) {
        throw new Error('取得資料失敗');
      }

      const result = await response.json();
      
      // 在客戶端生成 PDF
      await generateSingleItemBonusPDF(
        result.staff,
        result.store_code,
        result.store_name,
        yearMonth,
        result.visible_columns
      );
      
    } catch (error) {
      console.error('Export error:', error);
      alert('❌ 匯出失敗: ' + (error instanceof Error ? error.message : '未知錯誤'));
    }
  };

  const handleExport = async () => {
    try {
      const { exportMonthlyStatusForBonus } = await import('@/app/store/actions');
      const result = await exportMonthlyStatusForBonus(yearMonth, store.id);
      
      if (result.success && result.data.length > 0) {
        // 轉換為 CSV
        const headers = Object.keys(result.data[0]);
        const csvContent = [
          headers.join(','),
          ...result.data.map((row: Record<string, any>) => headers.map(h => `"${row[h] || ''}"`).join(','))
        ].join('\n');
        
        // 下載
        const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `人員狀態_${store.store_name}_${yearMonth}.csv`;
        link.click();
      } else {
        alert('沒有可匯出的資料（需要已確認的狀態）');
      }
    } catch (error) {
      console.error('Error exporting:', error);
      alert('匯出失敗');
    }
  };

  const handleOpenMonthlyBonusDetail = async () => {
    setShowMonthlyBonusDetailModal(true);
    setLoadingMonthlyBonusDetail(true);
    setMonthlyBonusNameFilter('');
    try {
      const res = await fetch(
        `/api/monthly-status/bonus-details?year_month=${encodeURIComponent(yearMonth)}&store_id=${encodeURIComponent(store.id)}`
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || '載入每月人員各式獎金明細失敗');
      }
      setMonthlyBonusDetails(json.data || []);
    } catch (error: any) {
      alert(`❌ 載入失敗: ${error.message || '未知錯誤'}`);
      setShowMonthlyBonusDetailModal(false);
      setMonthlyBonusDetails([]);
    } finally {
      setLoadingMonthlyBonusDetail(false);
    }
  };

  const handleOpenQuarterBonusSummary = async () => {
    setShowQuarterBonusSummaryModal(true);
    setLoadingQuarterBonusSummary(true);
    try {
      const res = await fetch(
        `/api/monthly-status/bonus-quarter-summary?year_month=${encodeURIComponent(yearMonth)}&store_id=${encodeURIComponent(store.id)}`
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || '載入季度獎金總額失敗');
      }
      setQuarterBonusSummary(json);
    } catch (error: any) {
      alert(`❌ 載入失敗: ${error.message || '未知錯誤'}`);
      setShowQuarterBonusSummaryModal(false);
      setQuarterBonusSummary(null);
    } finally {
      setLoadingQuarterBonusSummary(false);
    }
  };

  const handleOpenMonthlyPerformance = async () => {
    setShowMonthlyPerformanceModal(true);
    setLoadingMonthlyPerformance(true);
    try {
      const [year, month] = yearMonth.split('-').map(Number);
      const res = await fetch(
        `/api/performance-data?year=${encodeURIComponent(String(year))}&store_id=${encodeURIComponent(store.id)}&month=${encodeURIComponent(String(month))}`
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || '載入該月業績狀況失敗');
      }

      const record = Array.isArray(json.records) && json.records.length > 0 ? json.records[0] : null;
      setMonthlyPerformanceSnapshot(record);
    } catch (error: any) {
      alert(`❌ 載入失敗: ${error.message || '未知錯誤'}`);
      setShowMonthlyPerformanceModal(false);
      setMonthlyPerformanceSnapshot(null);
    } finally {
      setLoadingMonthlyPerformance(false);
    }
  };

  const handleOpenQuarterPerformance = async () => {
    setShowQuarterPerformanceModal(true);
    setLoadingQuarterPerformance(true);
    try {
      const [year, month] = yearMonth.split('-').map(Number);
      const quarterNumberForMonth = Math.ceil(month / 3);
      const quarterStartMonth = (quarterNumberForMonth - 1) * 3 + 1;
      const quarterMonths = [quarterStartMonth, quarterStartMonth + 1, quarterStartMonth + 2];

      const [performanceRes, thresholdsRes] = await Promise.all([
        fetch(`/api/performance-data?year=${encodeURIComponent(String(year))}&store_id=${encodeURIComponent(store.id)}`),
        fetch(`/api/performance-thresholds?store_id=${encodeURIComponent(store.id)}`),
      ]);
      const performanceJson = await performanceRes.json();
      const thresholdsJson = await thresholdsRes.json();

      if (!performanceRes.ok || !performanceJson.success) {
        throw new Error(performanceJson.error || '載入該季業績狀況失敗');
      }
      if (!thresholdsRes.ok) {
        throw new Error(thresholdsJson.error || '載入業績門檻失敗');
      }

      const monthlyThresholds: ThresholdDef[] = Array.isArray(thresholdsJson.monthly)
        ? thresholdsJson.monthly.map((t: any) => ({ multiplier: t.multiplier, baseAmount: t.baseAmount, label: t.label }))
        : MONTHLY_THRESHOLDS;
      const quarterlyThresholds: ThresholdDef[] = Array.isArray(thresholdsJson.quarterly)
        ? thresholdsJson.quarterly.map((t: any) => ({ multiplier: t.multiplier, baseAmount: t.baseAmount, label: t.label }))
        : QUARTERLY_THRESHOLDS;

      const records = Array.isArray(performanceJson.records) ? performanceJson.records : [];
      const monthPerfs = quarterMonths.map((quarterMonth) => {
        const row = records.find((record: any) => Number(record.month) === quarterMonth);
        return rowToQuarterPerformance(row, quarterMonth > month);
      });
      const monthlyBonuses = monthPerfs.map((perf) => {
        if (!perf.grossProfitTarget || !perf.grossProfitActual) return null;
        return calcMonthlyBonus(perf, monthlyThresholds);
      });
      const hasQuarterData = monthPerfs.some((perf) => perf.grossProfitTarget || perf.grossProfitActual);
      const quarterlyResult = hasQuarterData
        ? calcQuarterlyBonus(monthPerfs, monthlyBonuses.map((bonus) => bonus?.finalBonus ?? 0), quarterlyThresholds)
        : null;

      setQuarterPerformanceSummary({
        year,
        quarterNumber: quarterNumberForMonth,
        quarterLabel: `${year}-Q${quarterNumberForMonth} (${quarterMonths[0]}-${quarterMonths[2]}月)`,
        includedThroughMonth: month,
        months: quarterMonths,
        monthlyBonuses,
        quarterlyResult,
        quarterlyThresholds,
      });
    } catch (error: any) {
      alert(`❌ 載入失敗: ${error.message || '未知錯誤'}`);
      setShowQuarterPerformanceModal(false);
      setQuarterPerformanceSummary(null);
    } finally {
      setLoadingQuarterPerformance(false);
    }
  };

  const rowToQuarterPerformance = (row: any, ignoreActuals: boolean): MonthlyPerformance => ({
    businessDays: Number(row?.business_days || 0),
    grossProfitTarget: row?.monthly_gross_profit_target ?? null,
    revenueTarget: row?.monthly_revenue_target ?? null,
    customerCountTarget: row?.monthly_customer_count_target ?? null,
    rxTarget: row?.last_month_rx_target ?? null,
    grossProfitActual: ignoreActuals ? null : row?.monthly_gross_profit_actual ?? null,
    revenueActual: ignoreActuals ? null : row?.monthly_revenue_actual ?? null,
    customerCountActual: ignoreActuals ? null : row?.monthly_customer_count_actual ?? null,
    rxActual: ignoreActuals ? null : row?.last_month_rx_actual ?? null,
    activityDayGrossProfit: ignoreActuals ? null : row?.activity_day_gross_profit ?? null,
  });

  const handleDeleteManual = async (staffId: string, staffName: string, isManuallyAdded: boolean) => {
    const message = isManuallyAdded 
      ? `確定要刪除手動新增的員工 "${staffName}"？此操作無法復原。`
      : `確定要從本月狀態中移除員工 "${staffName}"？此操作無法復原。`;
    
    if (!confirm(message)) {
      return;
    }

    try {
      const { deleteMonthlyStatusRecord } = await import('@/app/store/actions');
      const result = await deleteMonthlyStatusRecord(staffId);
      
      if (result.success) {
        alert('✅ 已刪除');
        loadStaffStatus();
        onRefresh();
      } else {
        alert(`❌ 刪除失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error deleting:', error);
      alert('刪除失敗');
    }
  };

  if (loading) {
    return (
      <div className="py-8 text-center text-gray-500">
        載入中...
      </div>
    );
  }

  const bonusDetailColumns = [
    { key: 'group_bonus', label: '團體獎金' },
    { key: 'hr_subsidy_bonus', label: '人力補貼' },
    { key: 'single_item_bonus', label: '單品獎金' },
    { key: 'brand_bonus', label: '品牌獎金' },
    { key: 'inventory_diff_penalty', label: '盤差承擔' },
    { key: 'talent_bonus', label: '育才獎金' },
    { key: 'transport_fee', label: '交通費' },
    { key: 'inventory_bonus', label: '盤點獎金' },
    { key: 'rx_incentive_bonus', label: '處方激勵' },
    { key: 'quarterly_makeup_bonus', label: '季回補' },
    { key: 'meal_allowance', label: '誤餐費' },
    { key: 'spring_festival_bonus', label: '春節出勤' },
    { key: 'pharmacist_guarantee', label: '藥師保證金' },
    { key: 'owner_rx_makeup', label: '負責人處方回補' },
    { key: 'sales_competition_bonus', label: '銷售競賽' },
    { key: 'owner_signing_bonus', label: '負責人簽約金' },
    { key: 'long_term_care_bonus', label: '長照獎金' },
    { key: 'manager_supervisor_quarterly_bonus', label: '經理.督導季獎金' },
    { key: 'opening_abnormal_responsibility_amount', label: '開店異常責任金額' },
    { key: 'bonus_difference_adjustment', label: '獎金差額調整' },
    { key: 'other_bonus', label: '其他獎金' },
  ] as const;

  const monthlyBonusNameKeyword = monthlyBonusNameFilter.trim().toLowerCase();
  const filteredMonthlyBonusDetails = monthlyBonusNameKeyword
    ? monthlyBonusDetails.filter((staff: any) =>
      String(staff.employee_name || '').toLowerCase().includes(monthlyBonusNameKeyword)
    )
    : monthlyBonusDetails;
  const filteredFlattenedBonusEntries = filteredMonthlyBonusDetails.flatMap((staff: any) => staff.entries || []);
  const visibleBonusDetailColumns = bonusDetailColumns.filter(col =>
    filteredFlattenedBonusEntries.some((entry: any) => Number(entry[col.key]) !== 0)
  );
  const quarterSummaryColumns = bonusDetailColumns.filter(col =>
    Number(quarterBonusSummary?.totals?.[col.key] ?? 0) !== 0
  );
  const quarterSummaryEmployees = Array.isArray(quarterBonusSummary?.employees) ? quarterBonusSummary.employees : [];
  const currentMonth = Number(yearMonth.split('-')[1] || '0');
  const quarterNumber = currentMonth >= 1 && currentMonth <= 12 ? Math.ceil(currentMonth / 3) : 0;
  const isQuarterEndMonth = [3, 6, 9, 12].includes(currentMonth);
  const canManageBonusExpenseButtons = canEditSupportBonus;
  const monthlyPerformanceFields = [
    { key: 'monthly_revenue_target', label: '月營業額目標' },
    { key: 'monthly_revenue_actual', label: '月營業額實際' },
    { key: 'system_monthly_revenue', label: '系統月營業額' },
    { key: 'self_pay_monthly_revenue', label: '自費月藥營業額' },
    { key: 'monthly_gross_profit_target', label: '月毛利額目標' },
    { key: 'monthly_gross_profit_actual', label: '月實際毛利額' },
    { key: 'activity_day_gross_profit', label: '活動當日毛利' },
    { key: 'system_monthly_gross_profit', label: '系統月毛利額' },
    { key: 'monthly_long_term_care_gross_profit', label: '月長照毛利額' },
    { key: 'monthly_rx_addon_makeup_gross_profit', label: '處方加購回補月毛利額' },
    { key: 'monthly_theft_compensation_makeup_gross_profit', label: '小偷賠償回補月毛利' },
    { key: 'monthly_kamedis_deduction_gross_profit', label: 'Kamedis業績扣月毛利額' },
    { key: 'monthly_customer_count_target', label: '月來客數目標' },
    { key: 'monthly_customer_count_actual', label: '月實際來客數' },
    { key: 'last_month_rx_target', label: '上個月慢箋總張數目標' },
    { key: 'last_month_rx_actual', label: '上個月慢箋總張數實際' },
  ] as const;

  const formatPerformanceValue = (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return '-';
    }
    const n = Number(value);
    return Number.isNaN(n) ? String(value) : n.toLocaleString('zh-TW');
  };

  const getPerformanceValueClass = (fieldKey: string) => {
    if (!monthlyPerformanceSnapshot) {
      return 'text-gray-900';
    }

    const revenueTarget = Number(monthlyPerformanceSnapshot.monthly_revenue_target);
    const revenueActual = Number(monthlyPerformanceSnapshot.monthly_revenue_actual);
    const gpTarget = Number(monthlyPerformanceSnapshot.monthly_gross_profit_target);
    const gpActual = Number(monthlyPerformanceSnapshot.monthly_gross_profit_actual);
    const customerTarget = Number(monthlyPerformanceSnapshot.monthly_customer_count_target);
    const customerActual = Number(monthlyPerformanceSnapshot.monthly_customer_count_actual);
    const rxTarget = Number(monthlyPerformanceSnapshot.last_month_rx_target);
    const rxActual = Number(monthlyPerformanceSnapshot.last_month_rx_actual);

    if (fieldKey === 'monthly_revenue_actual' && !Number.isNaN(revenueTarget) && !Number.isNaN(revenueActual)) {
      return revenueActual >= revenueTarget ? 'text-green-600 font-semibold' : 'text-red-600 font-semibold';
    }

    if (fieldKey === 'monthly_gross_profit_actual' && !Number.isNaN(gpTarget) && !Number.isNaN(gpActual)) {
      return gpTarget < gpActual ? 'text-green-600 font-semibold' : 'text-red-600 font-semibold';
    }

    if (fieldKey === 'monthly_customer_count_actual' && !Number.isNaN(customerTarget) && !Number.isNaN(customerActual)) {
      return customerTarget < customerActual ? 'text-green-600 font-semibold' : 'text-red-600 font-semibold';
    }

    if (fieldKey === 'last_month_rx_actual' && !Number.isNaN(rxTarget) && !Number.isNaN(rxActual)) {
      return rxTarget < rxActual ? 'text-green-600 font-semibold' : 'text-red-600 font-semibold';
    }

    return 'text-gray-900';
  };

  const visibleMonthlyPerformanceFields = monthlyPerformanceSnapshot
    ? monthlyPerformanceFields.filter((field) => {
      const rawValue = monthlyPerformanceSnapshot[field.key];
      const hasValue = !(rawValue === null || rawValue === undefined || rawValue === '');

      // 沒有數值的欄位直接隱藏。
      if (!hasValue) {
        return false;
      }

      if (field.key !== 'system_monthly_revenue') {
        return true;
      }

      const actual = Number(monthlyPerformanceSnapshot.monthly_revenue_actual);
      const system = Number(monthlyPerformanceSnapshot.system_monthly_revenue);

      // 只有兩者都為有效數字且相等時，才隱藏「系統月營業額」。
      if (!Number.isNaN(actual) && !Number.isNaN(system) && actual === system) {
        return false;
      }

      return true;
    })
    : monthlyPerformanceFields;

  // 尚未初始化
  if (staffList.length === 0) {
    return (
      <div className="py-12 text-center">
        <Users className="w-16 h-16 mx-auto text-gray-400 mb-4" />
        <h3 className="text-xl font-semibold text-gray-900 mb-2">
          尚未建立 {yearMonth.replace('-', '/')} 的人員狀態資料
        </h3>
        <p className="text-gray-600 mb-6">
          點擊下方按鈕從員工名單初始化本月資料
        </p>
        <button
          onClick={handleInitialize}
          disabled={isInitializing}
          className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-semibold disabled:opacity-50"
        >
          {isInitializing ? '初始化中...' : '初始化本月資料'}
        </button>
      </div>
    );
  }

  return (
    <div>
      {/* 門市標題、統計資料和操作按鈕 */}
      <div className="mb-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex-shrink-0">
            <h2 className="text-2xl font-bold text-gray-900">
              {store.store_name}
            </h2>
            <p className="text-gray-600">
              {store.store_code} · {staffList.length} 位員工
            </p>
          </div>
          
          {(() => {
            // 如果可以查看統計資料，顯示統計資料表單
            if (shouldViewStats) {
              return (
                <div className="flex-1 flex flex-col gap-4">
                  <StoreMonthlyStatsForm
                    storeId={store.id}
                    storeCode={store.store_code}
                    yearMonth={yearMonth}
                    summary={storeSummary}
                    summaryLoading={storeSummaryLoading}
                    isReadOnly={true}
                    hideSupportHours={!shouldViewSupportHours}
                  />
                  {/* 如果有編輯支援時數的權限，額外顯示支援時數表單 */}
                  {hasEditSupportPermission && (
                    <StoreSupportHoursForm
                      storeId={store.id}
                      yearMonth={yearMonth}
                      summary={storeSummary}
                      summaryLoading={storeSummaryLoading}
                      isReadOnly={storeStatus === 'confirmed'}
                    />
                  )}
                </div>
              );
            }
            
            // 否則如果只有編輯支援時數的權限（不能查看統計資料），只顯示支援時數表單
            if (hasEditSupportPermission) {
              return (
                <div className="flex-1">
                  <StoreSupportHoursForm
                    storeId={store.id}
                    yearMonth={yearMonth}
                    summary={storeSummary}
                    summaryLoading={storeSummaryLoading}
                    isReadOnly={storeStatus === 'confirmed'}
                  />
                </div>
              );
            }
            
            return null;
          })()}

          <div className="w-full xl:w-[420px] flex flex-col gap-2 xl:flex-shrink-0">
            <div className="flex gap-2 flex-wrap">
              <button
                onClick={loadStaffStatus}
                className="px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors flex items-center gap-2"
              >
                <RefreshCw size={16} />
                重新整理
              </button>
              {canViewMonthlyBonusDetail && (
                <button
                  onClick={handleOpenMonthlyBonusDetail}
                  className="px-4 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition-colors flex items-center gap-2"
                >
                  <FileText size={16} />
                  每月人員各式獎金明細
                </button>
              )}
              {canViewPerformance && (
                <button
                  onClick={handleOpenMonthlyPerformance}
                  className="px-4 py-2 bg-cyan-600 text-white rounded-lg hover:bg-cyan-700 transition-colors flex items-center gap-2"
                >
                  <TrendingUp size={16} />
                  該月業績狀況
                </button>
              )}
              {storeStatus === 'confirmed' && (
                <button
                  onClick={handleExport}
                  className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors flex items-center gap-2"
                >
                  <Download size={16} />
                  匯出 Excel
                </button>
              )}
            </div>

            {storeStatus !== 'confirmed' && (
              <div className="flex gap-2 flex-wrap">
                {canAddEmployee && <button
                  onClick={() => setShowAddModal(true)}
                  className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors flex items-center gap-2"
                >
                  <Plus size={16} />
                  手動新增員工
                </button>}
                {canEditSupportBonus && (
                  <button
                    onClick={() => setShowSupportBonusModal(true)}
                    className="px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors flex items-center gap-2"
                  >
                    <Plus size={16} />
                    上個月單品獎金
                  </button>
                )}
                {canManageBonusExpenseButtons && (
                  <>
                    <button
                      onClick={() => setShowTransportExpenseModal(true)}
                      className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2"
                    >
                      <Plus size={16} />
                      交通費用
                    </button>
                  </>
                )}
                {canEditSupportBonus && <button
                  onClick={() => setShowMealAllowanceModal(true)}
                  className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors flex items-center gap-2"
                >
                  <CalendarCheck size={16} />
                  誤餐費登記
                </button>}
              </div>
            )}

            {storeStatus !== 'confirmed' && canManageBonusExpenseButtons && (
              <div className="flex gap-2 flex-wrap">
                <button
                  onClick={() => setShowTalentCultivationModal(true)}
                  className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors flex items-center gap-2"
                >
                  <Plus size={16} />
                  育才獎金
                </button>
                <button
                  onClick={() => setShowSpringFestivalBonusModal(true)}
                  className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors flex items-center gap-2"
                >
                  <Plus size={16} />
                  春節出勤獎金
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 手動新增員工 Modal */}
      {showAddModal && (
        <AddManualEmployeeModal
          yearMonth={yearMonth}
          storeId={store.id}
          onClose={() => setShowAddModal(false)}
          onSuccess={() => {
            setShowAddModal(false);
            loadStaffStatus();
            onRefresh();
          }}
        />
      )}

      {/* 誤餐費登記 Modal */}
      {showMealAllowanceModal && (
        <MealAllowanceModal
          isOpen={showMealAllowanceModal}
          onClose={() => setShowMealAllowanceModal(false)}
          yearMonth={yearMonth}
          storeId={store.id}
          storeName={store.store_name}
        />
      )}

      {/* 上個月單品獎金 Modal */}
      {showSupportBonusModal && (
        <SupportBonusModal
          isOpen={showSupportBonusModal}
          onClose={() => {
            setShowSupportBonusModal(false);
            loadStaffStatus(); // 關閉時重新載入資料
          }}
          yearMonth={yearMonth}
          storeId={store.id}
          currentStaffList={staffList}
        />
      )}

      {/* 交通費用 Modal */}
      {showTransportExpenseModal && (
        <TransportExpenseModal
          isOpen={showTransportExpenseModal}
          onClose={() => {
            setShowTransportExpenseModal(false);
            loadStaffStatus(); // 關閉時重新載入資料
          }}
          yearMonth={yearMonth}
          storeId={store.id}
          currentStaffList={staffList}
        />
      )}

      {/* 育才獎金 Modal */}
      {showTalentCultivationModal && (
        <TalentCultivationModal
          isOpen={showTalentCultivationModal}
          onClose={() => {
            setShowTalentCultivationModal(false);
            loadStaffStatus(); // 關閉時重新載入資料
          }}
          yearMonth={yearMonth}
          storeId={store.id}
          currentStaffList={staffList}
        />
      )}

      {/* 春節出勤獎金 Modal */}
      {showSpringFestivalBonusModal && (
        <SpringFestivalBonusModal
          isOpen={showSpringFestivalBonusModal}
          onClose={() => {
            setShowSpringFestivalBonusModal(false);
            loadStaffStatus();
          }}
          yearMonth={yearMonth}
          storeId={store.id}
          currentStaffList={staffList}
        />
      )}

      {showMonthlyBonusDetailModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white w-full max-w-7xl rounded-xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b">
              <div>
                <h3 className="text-lg font-bold text-gray-900">每月人員各式獎金明細</h3>
                <p className="text-sm text-gray-500">{store.store_code} {store.store_name} · {yearMonth}</p>
              </div>
              <div className="flex items-center gap-2">
                {isQuarterEndMonth && (
                  <button
                    onClick={handleOpenQuarterBonusSummary}
                    className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm"
                  >
                    查看 Q{quarterNumber} 各式獎金總額
                  </button>
                )}
                <button
                  onClick={() => {
                    setShowMonthlyBonusDetailModal(false);
                    setMonthlyBonusNameFilter('');
                  }}
                  className="p-2 rounded-md hover:bg-gray-100 text-gray-500"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="p-4">
              {loadingMonthlyBonusDetail ? (
                <div className="py-10 text-center text-gray-500">
                  <RefreshCw size={18} className="animate-spin inline-block mr-2" />
                  載入獎金明細中...
                </div>
              ) : monthlyBonusDetails.length === 0 ? (
                <div className="py-10 text-center text-gray-500">本店本月員工尚無匯入獎金資料</div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-sm font-medium text-gray-600">姓名</label>
                    <input
                      type="text"
                      value={monthlyBonusNameFilter}
                      onChange={(e) => setMonthlyBonusNameFilter(e.target.value)}
                      placeholder="輸入姓名篩選"
                      className="w-56 rounded-lg border border-gray-300 px-3 py-1.5 text-sm focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-100"
                    />
                    {monthlyBonusNameFilter && (
                      <button
                        onClick={() => setMonthlyBonusNameFilter('')}
                        className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
                      >
                        清除
                      </button>
                    )}
                    <span className="text-xs text-gray-400">
                      顯示 {filteredMonthlyBonusDetails.length} / {monthlyBonusDetails.length} 人
                    </span>
                  </div>

                  {filteredMonthlyBonusDetails.length === 0 ? (
                    <div className="py-10 text-center text-gray-500">查無符合姓名篩選的人員</div>
                  ) : (
                    <div className="overflow-x-auto max-h-[70vh] border rounded-lg">
                      <table className="w-full table-auto text-sm">
                        <thead className="bg-gray-50 sticky top-0">
                          <tr>
                            <th className="w-[84px] max-w-[84px] px-1.5 py-2 text-left whitespace-nowrap">員編</th>
                            <th className="w-[110px] max-w-[110px] px-1.5 py-2 text-left whitespace-nowrap">姓名</th>
                            <th className="w-[190px] max-w-[190px] px-1.5 py-2 text-left whitespace-nowrap">來源門市</th>
                            <th className="w-[70px] max-w-[70px] px-1.5 py-2 text-left whitespace-nowrap">來源類型</th>
                            {visibleBonusDetailColumns.map(col => (
                              <th key={col.key} className="w-[86px] max-w-[86px] px-1.5 py-2 text-right whitespace-nowrap">
                                {col.label}
                              </th>
                            ))}
                            <th className="w-[92px] max-w-[92px] px-1.5 py-2 text-right font-semibold text-blue-700 whitespace-nowrap">合計</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {filteredMonthlyBonusDetails.flatMap((staff: any) => {
                            if (!staff.entries || staff.entries.length === 0) {
                              return [
                                <tr key={`${staff.employee_code}-empty`}>
                                  <td className="px-1.5 py-2 whitespace-nowrap">{staff.employee_code}</td>
                                  <td className="px-1.5 py-2 whitespace-nowrap">{staff.employee_name || '-'}</td>
                                  <td className="px-1.5 py-2 text-gray-400" colSpan={2 + visibleBonusDetailColumns.length}>無匯入獎金資料</td>
                                  <td className="px-1.5 py-2 text-right whitespace-nowrap">0</td>
                                </tr>
                              ];
                            }

                            return staff.entries.map((entry: any, idx: number) => (
                              <tr key={`${staff.employee_code}-${idx}`} className={entry.is_other_store ? 'bg-amber-50/50' : ''}>
                                <td className="px-1.5 py-2 whitespace-nowrap">{staff.employee_code}</td>
                                <td className="px-1.5 py-2 whitespace-nowrap">
                                  <div className="max-w-[100px] truncate" title={staff.employee_name || '-'}>
                                    {staff.employee_name || '-'}
                                  </div>
                                </td>
                                <td className="px-1.5 py-2 whitespace-nowrap">
                                  <div className="max-w-[180px] truncate" title={`${entry.source_store_code} ${entry.source_store_name}`}>
                                    {entry.source_store_code} {entry.source_store_name}
                                  </div>
                                </td>
                                <td className="w-[70px] max-w-[70px] px-1.5 py-2 whitespace-nowrap">
                                  {entry.is_other_store ? (
                                    <span className="inline-flex min-w-[40px] items-center justify-center px-1 py-0.5 rounded-full bg-amber-100 text-amber-700 leading-none">他店</span>
                                  ) : (
                                    <span className="inline-flex min-w-[40px] items-center justify-center px-1 py-0.5 rounded-full bg-green-100 text-green-700 leading-none">本店</span>
                                  )}
                                </td>
                                {visibleBonusDetailColumns.map(col => (
                                  <td key={col.key} className="w-[86px] max-w-[86px] px-1.5 py-2 text-right whitespace-nowrap">
                                    {col.key === 'other_bonus' && Number(entry.other_bonus) !== 0 && entry.other_bonus_note ? (
                                      <div className="space-y-0.5">
                                        <div>{(Number(entry[col.key]) || 0).toLocaleString('zh-TW')}</div>
                                        <div className="whitespace-normal text-[11px] leading-snug text-gray-500">
                                          {entry.other_bonus_note}
                                        </div>
                                      </div>
                                    ) : (
                                      (Number(entry[col.key]) || 0).toLocaleString('zh-TW')
                                    )}
                                  </td>
                                ))}
                                <td className="w-[92px] max-w-[92px] px-1.5 py-2 text-right font-semibold text-blue-700 whitespace-nowrap">{(entry.total || 0).toLocaleString('zh-TW')}</td>
                              </tr>
                            ));
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showQuarterBonusSummaryModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white w-full max-w-5xl rounded-xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b">
              <div>
                <h3 className="text-lg font-bold text-gray-900">Q{quarterNumber} 各式獎金總額</h3>
                <p className="text-sm text-gray-500">{store.store_code} {store.store_name} · {quarterBonusSummary?.quarter_label || `${yearMonth.split('-')[0]}-Q${quarterNumber}`}</p>
              </div>
              <button
                onClick={() => setShowQuarterBonusSummaryModal(false)}
                className="p-2 rounded-md hover:bg-gray-100 text-gray-500"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4">
              {loadingQuarterBonusSummary ? (
                <div className="py-10 text-center text-gray-500">
                  <RefreshCw size={18} className="animate-spin inline-block mr-2" />
                  載入季度總額中...
                </div>
              ) : !quarterBonusSummary ? (
                <div className="py-10 text-center text-gray-500">查無季度獎金資料</div>
              ) : (
                <>
                  <p className="text-sm text-gray-600 mb-3">
                    統計月份：{(quarterBonusSummary.months || []).join('、')}
                  </p>
                  <div className="overflow-x-auto border rounded-lg max-h-[60vh]">
                    <table className="w-full table-auto text-sm">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-2 py-2 text-left whitespace-nowrap">員編</th>
                          <th className="px-2 py-2 text-left whitespace-nowrap">姓名</th>
                          {quarterSummaryColumns.map(col => (
                            <th key={col.key} className="px-2 py-2 text-right whitespace-nowrap">{col.label}</th>
                          ))}
                          <th className="px-2 py-2 text-right font-semibold text-blue-700 whitespace-nowrap">合計</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {quarterSummaryEmployees.map((emp: any) => (
                          <tr key={emp.employee_code}>
                            <td className="px-2 py-2 whitespace-nowrap">{emp.employee_code}</td>
                            <td className="px-2 py-2 whitespace-nowrap">{emp.employee_name || '-'}</td>
                            {quarterSummaryColumns.map(col => (
                              <td key={col.key} className="px-2 py-2 text-right whitespace-nowrap">
                                {(Number(emp.totals?.[col.key]) || 0).toLocaleString('zh-TW')}
                              </td>
                            ))}
                            <td className="px-2 py-2 text-right font-semibold text-blue-700 whitespace-nowrap">
                              {(Number(emp.total) || 0).toLocaleString('zh-TW')}
                            </td>
                          </tr>
                        ))}
                        <tr className="bg-blue-50 font-semibold">
                          <td className="px-2 py-2 whitespace-nowrap" colSpan={2}>總計</td>
                          {quarterSummaryColumns.map(col => (
                            <td key={col.key} className="px-2 py-2 text-right whitespace-nowrap">
                              {(Number(quarterBonusSummary.totals?.[col.key]) || 0).toLocaleString('zh-TW')}
                            </td>
                          ))}
                          <td className="px-2 py-2 text-right text-blue-700 whitespace-nowrap">
                            {(Number(quarterBonusSummary.grand_total) || 0).toLocaleString('zh-TW')}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showMonthlyPerformanceModal && (
        <div className="fixed inset-0 z-[55] flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white w-[min(96vw,860px)] max-h-[90vh] rounded-xl shadow-2xl overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b">
              <div>
                <h3 className="text-lg font-bold text-gray-900">該月業績狀況</h3>
                <p className="text-sm text-gray-500">{store.store_code} {store.store_name} · {yearMonth}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleOpenQuarterPerformance}
                  className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm"
                >
                  該季業績狀況
                </button>
                <button
                  onClick={() => setShowMonthlyPerformanceModal(false)}
                  className="p-2 rounded-md hover:bg-gray-100 text-gray-500"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-auto">
              {loadingMonthlyPerformance ? (
                <div className="py-10 text-center text-gray-500">
                  <RefreshCw size={18} className="animate-spin inline-block mr-2" />
                  載入該月業績資料中...
                </div>
              ) : !monthlyPerformanceSnapshot ? (
                <div className="py-10 text-center text-gray-500">本店本月尚無業績資料</div>
              ) : (() => {
                const snap = monthlyPerformanceSnapshot;
                const hasVal = (v: unknown) => v !== null && v !== undefined && v !== '';
                const fmt = formatPerformanceValue;
                const revenueTarget = Number(snap.monthly_revenue_target);
                const revenueActual = Number(snap.monthly_revenue_actual);
                const gpTarget = Number(snap.monthly_gross_profit_target);
                const gpActual = Number(snap.monthly_gross_profit_actual);
                const custTarget = Number(snap.monthly_customer_count_target);
                const custActual = Number(snap.monthly_customer_count_actual);
                const rxTarget = Number(snap.last_month_rx_target);
                const rxActual = Number(snap.last_month_rx_actual);
                const metClass = (actual: number, target: number) =>
                  !Number.isNaN(actual) && !Number.isNaN(target)
                    ? actual >= target ? 'text-green-600' : 'text-red-500'
                    : 'text-gray-900';

                return (
                  <div className="grid grid-cols-2 gap-4">
                    {/* 營業額 */}
                    <div className="rounded-xl border-2 border-blue-200 bg-blue-50/40 p-4">
                      <h4 className="text-sm font-bold text-blue-700 mb-3 flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-blue-500 inline-block" />
                        營業額
                      </h4>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
                          <span className="text-xs font-semibold text-amber-700">目標</span>
                          <span className="text-lg font-bold text-amber-700">{fmt(snap.monthly_revenue_target)}</span>
                        </div>
                        <div className="flex items-center justify-between bg-white border border-gray-200 rounded-lg px-3 py-2">
                          <span className="text-xs text-gray-500">實際</span>
                          <span className={`text-lg font-bold ${metClass(revenueActual, revenueTarget)}`}>{fmt(snap.monthly_revenue_actual)}</span>
                        </div>
                        {hasVal(snap.system_monthly_revenue) && !(revenueActual === Number(snap.system_monthly_revenue)) && (
                          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 rounded-lg border border-gray-100">
                            <span className="text-xs text-gray-400">系統營業額</span>
                            <span className="text-sm text-gray-600">{fmt(snap.system_monthly_revenue)}</span>
                          </div>
                        )}
                        {hasVal(snap.self_pay_monthly_revenue) && (
                          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 rounded-lg border border-gray-100">
                            <span className="text-xs text-gray-400">自費月藥</span>
                            <span className="text-sm text-gray-600">{fmt(snap.self_pay_monthly_revenue)}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 毛利額 */}
                    <div className="rounded-xl border-2 border-emerald-200 bg-emerald-50/40 p-4">
                      <h4 className="text-sm font-bold text-emerald-700 mb-3 flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" />
                        毛利額
                      </h4>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
                          <span className="text-xs font-semibold text-amber-700">目標</span>
                          <span className="text-lg font-bold text-amber-700">{fmt(snap.monthly_gross_profit_target)}</span>
                        </div>
                        <div className="flex items-center justify-between bg-white border border-gray-200 rounded-lg px-3 py-2">
                          <span className="text-xs text-gray-500">實際</span>
                          <span className={`text-lg font-bold ${metClass(gpActual, gpTarget)}`}>{fmt(snap.monthly_gross_profit_actual)}</span>
                        </div>
                        {hasVal(snap.system_monthly_gross_profit) && (
                          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 rounded-lg border border-gray-100">
                            <span className="text-xs text-gray-400">系統毛利額</span>
                            <span className="text-sm text-gray-600">{fmt(snap.system_monthly_gross_profit)}</span>
                          </div>
                        )}
                        {hasVal(snap.monthly_long_term_care_gross_profit) && (
                          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 rounded-lg border border-gray-100">
                            <span className="text-xs text-gray-400">長照毛利額</span>
                            <span className="text-sm text-gray-600">{fmt(snap.monthly_long_term_care_gross_profit)}</span>
                          </div>
                        )}
                        {hasVal(snap.monthly_rx_addon_makeup_gross_profit) && (
                          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 rounded-lg border border-gray-100">
                            <span className="text-xs text-gray-400">處方加購回補</span>
                            <span className="text-sm text-gray-600">{fmt(snap.monthly_rx_addon_makeup_gross_profit)}</span>
                          </div>
                        )}
                        {hasVal(snap.monthly_theft_compensation_makeup_gross_profit) && (
                          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 rounded-lg border border-gray-100">
                            <span className="text-xs text-gray-400">小偷賠償回補</span>
                            <span className="text-sm text-gray-600">{fmt(snap.monthly_theft_compensation_makeup_gross_profit)}</span>
                          </div>
                        )}
                        {hasVal(snap.monthly_kamedis_deduction_gross_profit) && (
                          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 rounded-lg border border-gray-100">
                            <span className="text-xs text-gray-400">Kamedis扣除</span>
                            <span className="text-sm text-gray-600">{fmt(snap.monthly_kamedis_deduction_gross_profit)}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 來客數 */}
                    <div className="rounded-xl border-2 border-violet-200 bg-violet-50/40 p-4">
                      <h4 className="text-sm font-bold text-violet-700 mb-3 flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-violet-500 inline-block" />
                        來客數
                      </h4>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
                          <span className="text-xs font-semibold text-amber-700">目標</span>
                          <span className="text-lg font-bold text-amber-700">{fmt(snap.monthly_customer_count_target)}</span>
                        </div>
                        <div className="flex items-center justify-between bg-white border border-gray-200 rounded-lg px-3 py-2">
                          <span className="text-xs text-gray-500">實際</span>
                          <span className={`text-lg font-bold ${metClass(custActual, custTarget)}`}>{fmt(snap.monthly_customer_count_actual)}</span>
                        </div>
                      </div>
                    </div>

                    {/* 慢箋張數 */}
                    <div className="rounded-xl border-2 border-orange-200 bg-orange-50/40 p-4">
                      <h4 className="text-sm font-bold text-orange-700 mb-3 flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-orange-500 inline-block" />
                        慢箋張數（上月）
                      </h4>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
                          <span className="text-xs font-semibold text-amber-700">目標</span>
                          <span className="text-lg font-bold text-amber-700">{fmt(snap.last_month_rx_target)}</span>
                        </div>
                        <div className="flex items-center justify-between bg-white border border-gray-200 rounded-lg px-3 py-2">
                          <span className="text-xs text-gray-500">實際</span>
                          <span className={`text-lg font-bold ${metClass(rxActual, rxTarget)}`}>{fmt(snap.last_month_rx_actual)}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {showQuarterPerformanceModal && (
        <div className="fixed inset-0 z-[65] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white w-[min(96vw,980px)] max-h-[90vh] rounded-xl shadow-2xl overflow-hidden flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b">
              <div>
                <h3 className="text-lg font-bold text-gray-900">該季業績狀況</h3>
                <p className="text-sm text-gray-500">
                  {store.store_code} {store.store_name} · {quarterPerformanceSummary?.quarterLabel || `Q${quarterNumber}`}
                </p>
              </div>
              <button
                onClick={() => setShowQuarterPerformanceModal(false)}
                className="p-2 rounded-md hover:bg-gray-100 text-gray-500"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 overflow-auto">
              {loadingQuarterPerformance ? (
                <div className="py-10 text-center text-gray-500">
                  <RefreshCw size={18} className="animate-spin inline-block mr-2" />
                  載入該季業績資料中...
                </div>
              ) : !quarterPerformanceSummary?.quarterlyResult ? (
                <div className="py-10 text-center text-gray-500">本店該季尚無業績資料</div>
              ) : (
                <QuarterPerformanceDetail summary={quarterPerformanceSummary} />
              )}
            </div>
          </div>
        </div>
      )}

      {/* 人員列表 */}
      <div className="bg-gray-50 rounded-lg border border-gray-200 overflow-hidden">
        <table className="w-full">
          <thead className="bg-gray-100">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">員工</th>
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">職位</th>
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">雇用類型</th>
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">到職日</th>
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">本月狀態</th>
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">天數/時數</th>
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">特殊標記</th>
              {canViewPerformance && (
                <>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">上月單品獎金</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">計算區塊</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">交易次數</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">銷售金額</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">毛利</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">毛利率</th>
                </>
              )}
              <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {staffList.map((staff) => (
              <>
                <tr key={staff.id} className={`hover:bg-gray-50 ${staff.is_manually_added ? 'bg-orange-50' : 'bg-white'}`}>
                <td className="px-4 py-3">
                  <div>
                    <div 
                      className="font-medium text-gray-900 flex items-center gap-2 cursor-pointer hover:text-blue-600 transition-colors"
                      onClick={() => loadMovementHistory(staff.employee_code, staff.employee_name)}
                      title="點擊查看異動歷程"
                    >
                      {staff.employee_name}
                      {staff.is_manually_added && (
                        <span className="text-xs bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">手動新增</span>
                      )}
                      <TrendingUp className="w-4 h-4 text-gray-400" />
                    </div>
                    <div className="text-sm text-gray-500">{staff.employee_code || '-'}</div>
                  </div>
                </td>
                <td className="px-4 py-3 text-sm text-gray-700">
                  {staff.position || '-'}
                  {(staff.position === '新人' || staff.position === '行政') && (
                    <span className={`ml-1 text-xs ${staff.newbie_level ? 'text-blue-600' : 'text-red-600 font-semibold'}`}>
                      ({staff.newbie_level
                        ? staff.newbie_level.replace('新人', '').replace('行政', '')
                        : '未標註'})
                    </span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <span className={`px-2 py-1 text-xs rounded-full ${
                    staff.employment_type === 'full_time' 
                      ? 'bg-blue-100 text-blue-800' 
                      : 'bg-purple-100 text-purple-800'
                  }`}>
                    {staff.employment_type === 'full_time' ? '正職' : '兼職'}
                  </span>
                  {staff.is_pharmacist && (
                    <span className="ml-1 px-2 py-1 text-xs rounded-full bg-green-100 text-green-800">
                      藥師
                    </span>
                  )}
                </td>
                <td className="px-4 py-3 text-sm text-gray-700">
                  {staff.start_date ? new Date(staff.start_date).toLocaleDateString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '-'}
                </td>
                <td className="px-4 py-3 text-sm text-gray-700">
                  {getMonthlyStatusLabel(staff.monthly_status)}
                </td>
                <td className="px-4 py-3 text-sm text-gray-700">
                  {staff.supervisor_shift_hours && staff.supervisor_shift_hours > 0
                    ? `${staff.supervisor_shift_hours} 小時`
                    : staff.extra_task_planned_hours && staff.extra_task_planned_hours > 0
                      ? `${staff.extra_task_planned_hours} 小時`
                      : staff.employment_type === 'full_time' 
                        ? `${staff.work_days || 0}/${staff.total_days_in_month} 天`
                        : `${staff.work_hours || 0} 小時`
                  }
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1">
                    {staff.is_dual_position && (
                      <span className="px-2 py-0.5 text-xs rounded bg-orange-100 text-orange-800">雙職務</span>
                    )}
                    {staff.has_manager_bonus && (
                      <span className="px-2 py-0.5 text-xs rounded bg-yellow-100 text-yellow-800">店長加成</span>
                    )}
                    {staff.is_supervisor_rotation && (
                      <span className="px-2 py-0.5 text-xs rounded bg-red-100 text-red-800">督導卡班</span>
                    )}
                    {staff.is_acting_manager && (
                      <span className="px-2 py-0.5 text-xs rounded bg-emerald-100 text-emerald-800">代理店長</span>
                    )}
                    {staff.special_role && (
                      <span className="px-2 py-0.5 text-xs rounded bg-teal-100 text-teal-800">{staff.special_role}</span>
                    )}
                    {staff.extra_tasks && staff.extra_tasks.length > 0 && (
                      <span className="px-2 py-0.5 text-xs rounded bg-indigo-100 text-indigo-800">
                        {staff.extra_tasks.join(', ')}
                        {(staff.extra_tasks.includes('長照外務') || staff.extra_tasks.includes('診所業務')) && 
                         staff.extra_task_external_hours && staff.extra_task_external_hours > 0 && (
                          <span className="ml-1 font-semibold">({staff.extra_task_external_hours}h)</span>
                        )}
                      </span>
                    )}
                  </div>
                </td>
                {canViewPerformance && (
                  <>
                    <td className="px-4 py-3 text-right text-sm">
                      {staff.last_month_single_item_bonus ? (
                        <span className="font-medium text-purple-600">${staff.last_month_single_item_bonus.toLocaleString()}</span>
                      ) : (
                        <span className="text-gray-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 text-xs font-semibold rounded ${getBlockColor(staff.calculated_block)}`}>
                        區塊 {staff.calculated_block || '?'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-sm">
                      {staff.transaction_count ? (
                        <span className="font-medium text-gray-900">{staff.transaction_count.toLocaleString()}</span>
                      ) : (
                        <span className="text-gray-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-sm">
                      {staff.sales_amount ? (
                        <span className="font-medium text-gray-900">${staff.sales_amount.toLocaleString()}</span>
                      ) : (
                        <span className="text-gray-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-sm">
                      {staff.gross_profit ? (
                        <span className={`font-medium ${staff.gross_profit >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                          ${Math.round(staff.gross_profit).toLocaleString()}
                        </span>
                      ) : (
                        <span className="text-gray-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-sm">
                      <div className="flex items-center justify-end gap-2">
                        {staff.gross_profit_rate ? (
                          <span className="font-medium text-blue-600">{staff.gross_profit_rate}%</span>
                        ) : (
                          <span className="text-gray-400">-</span>
                        )}
                        {/* 如果有業績數據，顯示展開按鈕 */}
                        {staff.transaction_count && staff.transaction_count > 0 && (
                          <button
                            onClick={() => toggleStaffDetails(staff.id)}
                            className="text-gray-500 hover:text-blue-600 transition-colors"
                            title={expandedStaffIds.has(staff.id) ? "收合明細" : "展開明細"}
                          >
                            <ChevronDown 
                              size={18} 
                              className={`transform transition-transform ${expandedStaffIds.has(staff.id) ? 'rotate-180' : ''}`}
                            />
                          </button>
                        )}
                      </div>
                    </td>
                  </>
                )}
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    {storeStatus !== 'confirmed' && (
                      <button
                        onClick={() => router.push(`/monthly-status/edit/${staff.id}?year_month=${yearMonth}&store_id=${store.id}`)}
                        className="text-blue-600 hover:text-blue-800 text-sm font-medium"
                      >
                        編輯
                      </button>
                    )}
                    {storeStatus !== 'confirmed' && (
                      <button
                        onClick={() => handleDeleteManual(staff.id, staff.employee_name, staff.is_manually_added)}
                        className="text-red-600 hover:text-red-800 text-sm font-medium flex items-center gap-1"
                      >
                        <Trash2 size={14} />
                        刪除
                      </button>
                    )}
                  </div>
                </td>
              </tr>
              
              {/* 展開的業績明細行 */}
              {canViewPerformance && expandedStaffIds.has(staff.id) && staffDetails[staff.id] && staffDetails[staff.id].length > 0 && (
                <tr key={`${staff.id}-details`} className="bg-blue-50">
                  <td colSpan={canViewPerformance ? 14 : 8} className="px-4 py-3">
                    <div className="ml-8">
                      <div className="text-xs font-semibold text-gray-600 mb-2">各門市業績明細</div>
                      <div className="bg-white rounded border border-blue-200 overflow-hidden">
                        <table className="w-full text-sm">
                          <thead className="bg-blue-100">
                            <tr>
                              <th className="px-3 py-2 text-left text-xs font-semibold text-gray-700">門市</th>
                              <th className="px-3 py-2 text-right text-xs font-semibold text-gray-700">交易次數</th>
                              <th className="px-3 py-2 text-right text-xs font-semibold text-gray-700">銷售金額</th>
                              <th className="px-3 py-2 text-right text-xs font-semibold text-gray-700">毛利</th>
                              <th className="px-3 py-2 text-right text-xs font-semibold text-gray-700">毛利率</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {staffDetails[staff.id].map((detail: any, idx: number) => (
                              <tr key={idx} className={detail.is_from_file2 ? 'hover:bg-purple-50 bg-purple-25' : 'hover:bg-gray-50'}>
                                <td className="px-3 py-2 text-gray-900">
                                  {detail.store_code}
                                  {detail.is_from_file2 && (
                                    <span className="ml-2 text-xs text-purple-600 font-medium">(處方加購回補)</span>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-right text-gray-700">{detail.transaction_count?.toLocaleString() || '-'}</td>
                                <td className="px-3 py-2 text-right text-gray-700">${detail.sales_amount?.toLocaleString() || '0'}</td>
                                <td className="px-3 py-2 text-right">
                                  <span className={detail.gross_profit >= 0 ? 'text-green-600' : 'text-red-600'}>
                                    ${Math.round(detail.gross_profit || 0).toLocaleString()}
                                  </span>
                                </td>
                                <td className="px-3 py-2 text-right text-blue-600">{detail.gross_profit_rate || '0'}%</td>
                              </tr>
                            ))}
                            <tr className="bg-blue-50 font-semibold">
                              <td className="px-3 py-2 text-gray-900">合計</td>
                              <td className="px-3 py-2 text-right text-gray-900">{staff.transaction_count?.toLocaleString()}</td>
                              <td className="px-3 py-2 text-right text-gray-900">${staff.sales_amount?.toLocaleString()}</td>
                              <td className="px-3 py-2 text-right">
                                <span className={staff.gross_profit >= 0 ? 'text-green-600' : 'text-red-600'}>
                                  ${Math.round(staff.gross_profit || 0).toLocaleString()}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right text-blue-600">{staff.gross_profit_rate}%</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </td>
                </tr>
              )}
            </>
            ))}
          </tbody>
        </table>
      </div>

      {/* 底部操作按鈕 */}
      <div className="mt-6 flex justify-end gap-4">
        {/* 匯出當月獎金／津貼 PDF 按鈕 */}
        {canExportMonthlyDownload && (
          <button
            onClick={handleExportBonusPDF}
            className="px-6 py-3 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors font-semibold flex items-center gap-2"
          >
            <FileText size={18} />
            匯出當月獎金／津貼 PDF
          </button>
        )}
        {storeStatus === 'in_progress' && ((['admin', 'supervisor', 'area_manager'].includes(userRole)) || managedStores.some(s => s.id === store.id)) && (
          <button
            onClick={handleSubmit}
            disabled={isSubmitting}
            className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-semibold flex items-center gap-2 disabled:opacity-50"
          >
            <Send size={18} />
            {isSubmitting ? '提交中...' : '送出審核'}
          </button>
        )}
        {storeStatus === 'submitted' && (
          <>
            {canRevertStatus && (
              <button
                onClick={handleRevert}
                disabled={isConfirming}
                className="px-6 py-3 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition-colors font-semibold flex items-center gap-2 disabled:opacity-50"
              >
                <RefreshCw size={18} />
                {isConfirming ? '處理中...' : '恢復至待填寫'}
              </button>
            )}
            {canConfirmStatus && (
              <div className="flex flex-col gap-2">
                <button
                  onClick={handleConfirm}
                  disabled={isConfirming}
                  className="px-6 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors font-semibold flex items-center gap-2 disabled:opacity-50"
                >
                  <Check size={18} />
                  {isConfirming ? '確認中...' : '確認審核'}
                </button>
                <p className="text-sm text-gray-600 text-center">
                  ⚠️ 按完確認審核後，如需變更請聯繫營業部-李玹瑩
                </p>
              </div>
            )}
          </>
        )}
        {storeStatus === 'confirmed' && (
          <>
            {canUnconfirmStatus && (
              <button
                onClick={handleUnconfirm}
                disabled={isConfirming}
                className="px-6 py-3 bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors font-semibold flex items-center gap-2 disabled:opacity-50"
              >
                <RefreshCw size={18} />
                {isConfirming ? '處理中...' : '取消確認'}
              </button>
            )}
            {userRole === 'supervisor' && (
              <div className="px-6 py-3 bg-blue-50 border border-blue-200 rounded-lg">
                <p className="text-sm text-blue-700 text-center">
                  ℹ️ 此資料已確認審核，如需變更請聯繫營業部-李玹瑩
                </p>
              </div>
            )}
          </>
        )}
      </div>

      {/* 員工異動歷程 Modal */}
      {showMovementModal && selectedEmployee && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
                  <TrendingUp className="text-emerald-600" />
                  人員異動歷程
                </h3>
                <p className="text-sm text-gray-600 mt-1">
                  {selectedEmployee.name} ({selectedEmployee.code})
                </p>
              </div>
              <button
                onClick={() => setShowMovementModal(false)}
                className="text-gray-400 hover:text-gray-600 transition-colors"
              >
                <X size={24} />
              </button>
            </div>

            <div className="p-6">
              {loadingMovement ? (
                <div className="text-center py-8">
                  <div className="animate-spin rounded-full h-8 w-8 border-2 border-emerald-600 border-t-transparent mx-auto mb-2"></div>
                  <p className="text-gray-600">載入中...</p>
                </div>
              ) : movementHistory.length === 0 ? (
                <div className="text-center py-8">
                  <Calendar className="w-12 h-12 mx-auto text-gray-400 mb-2" />
                  <p className="text-gray-600">尚無異動記錄</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* 時間軸線 */}
                  <div className="relative">
                    <div className="absolute left-6 top-0 bottom-0 w-0.5 bg-gray-200"></div>
                    
                    {movementHistory.map((record: any, index: number) => (
                      <div key={record.id} className="relative flex gap-4 mb-6">
                        {/* 時間點 */}
                        <div className="relative z-10 w-12 flex-shrink-0 flex items-start justify-center pt-1">
                          <div className="w-3 h-3 rounded-full bg-emerald-600 ring-4 ring-white"></div>
                        </div>

                        {/* 內容 */}
                        <div className="flex-1 bg-gray-50 rounded-lg p-4">
                          <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Calendar className="w-4 h-4 text-gray-400" />
                              <span className="text-sm font-medium text-gray-900">
                                {record.movement_date}
                              </span>
                              <span className={`px-2 py-1 text-xs rounded-full ${getMovementTypeColor(record.movement_type)}`}>
                                {getMovementTypeLabel(record.movement_type, record.new_value)}
                              </span>
                              {(record.stores?.store_name || record.stores?.name) && (
                                <span className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded-full">
                                  {record.stores?.store_name || record.stores?.name}
                                </span>
                              )}
                            </div>
                          </div>

                          {record.movement_type === 'onboarding' && (record.stores?.store_name || record.stores?.name) && (
                            <p className="text-sm text-blue-700 mb-2">
                              入職門市：{record.stores?.store_name || record.stores?.name}
                            </p>
                          )}
                          
                          {record.movement_type === 'promotion' && record.new_value && (
                            <div className="flex items-center gap-2 mb-2">
                              <span className="text-sm text-gray-600">升至：</span>
                              <span className="font-semibold text-emerald-600">{formatPromotionPosition(record.new_value, record.notes)}</span>
                            </div>
                          )}

                          {record.movement_type === 'acting_manager' && (
                            <div className="flex items-center gap-2 mb-2">
                              <span className="text-sm text-gray-600">代理職位：</span>
                              <span className="font-semibold text-orange-700">代理店長</span>
                            </div>
                          )}

                          {record.movement_type === 'store_transfer' && (record.old_value || record.new_value) && (
                            <div className="flex items-center gap-2 mb-2">
                              <span className="text-sm text-gray-600">調店：</span>
                              <span className="font-medium text-orange-600">{record.old_value || '未知'}</span>
                              <span className="text-gray-400">→</span>
                              <span className="font-semibold text-cyan-600">{record.new_value || '未知'}</span>
                            </div>
                          )}

                          {getMovementNotesForDisplay(record.notes) && (
                            <p className="text-sm text-gray-600 mt-2">
                              備註：{getMovementNotesForDisplay(record.notes)}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="sticky bottom-0 bg-white border-t border-gray-200 px-6 py-4 flex justify-end">
              <button
                onClick={() => setShowMovementModal(false)}
                className="px-6 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors font-medium"
              >
                關閉
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function QuarterPerformanceDetail({ summary }: { summary: QuarterPerformanceSummary }) {
  const qr = summary.quarterlyResult;
  if (!qr) return null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {summary.months.map((month, index) => {
          const br = summary.monthlyBonuses[index];
          const isFutureMonth = month > summary.includedThroughMonth;
          return (
            <div key={month} className="bg-gray-50 rounded-lg p-3 text-center">
              <div className="text-xs text-gray-500 mb-1">{month} 月</div>
              {isFutureMonth ? (
                <div className="text-xs text-gray-400 mt-2">未納入實際</div>
              ) : br && br.gpThresholdLevel > 0 ? (
                <>
                  {performanceThresholdBadge(br.gpThresholdLevel)}
                  <div className="text-sm font-bold text-blue-600 mt-1">{formatAmount(br.finalBonus)}</div>
                  <div className="text-xs text-gray-400">達成 {formatRate(br.gpAchievementRate)}</div>
                  {br.activityPenaltyApplied && (
                    <div className="text-xs text-amber-600 mt-0.5">活動日折減80%</div>
                  )}
                </>
              ) : br ? (
                <>
                  {performanceThresholdBadge(0)}
                  <div className="text-xs font-medium text-amber-600 mt-1">未達門檻</div>
                  <div className="text-xs text-gray-400">達成 {formatRate(br.gpAchievementRate)}</div>
                </>
              ) : (
                <div className="text-xs text-gray-400 mt-2">無資料</div>
              )}
            </div>
          );
        })}
      </div>

      <div className="border-t pt-3 space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-gray-500">月獎金合計</span>
          <span className="font-medium">{formatAmount(qr.monthlyBonusSum)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-500">季獎金應得</span>
          <span className="font-bold text-blue-700">{formatAmount(qr.quarterlyBonus)}</span>
        </div>
        {qr.makeupBonus > 0 && (
          <div className="flex justify-between text-green-600 font-semibold">
            <span>補差額</span>
            <span>+{formatAmount(qr.makeupBonus)}</span>
          </div>
        )}
        <div className="rounded-lg border border-gray-100 bg-gray-50/70 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-600 font-medium">季毛利獎金檻位目標</span>
            <div className="flex items-center gap-2">
              {qr.gpAchieved && performanceWeightBadge(true, '90%')}
              {performanceThresholdBadge(qr.gpThresholdLevel)}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-1.5">
            {[1, 2, 3, 4, 5].map(level => {
              const thresholdAmount = getQuarterlyPerformanceGpThresholdAmount(qr, level);
              const remainingGp = Math.max(0, thresholdAmount - qr.quarterlyGpActual);
              const baseAmount = summary.quarterlyThresholds[level - 1]?.baseAmount ?? QUARTERLY_THRESHOLDS[level - 1]?.baseAmount ?? 0;
              return (
                <div
                  key={level}
                  className={`rounded-md px-2 py-1.5 text-center border ${
                    qr.gpThresholdLevel >= level
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-white border-gray-100 text-gray-500'
                  }`}
                >
                  <div className="text-[11px]">{performanceThresholdBadge(level)}</div>
                  <div className="text-xs font-semibold mt-1">
                    目標 {formatAmount(thresholdAmount)}
                  </div>
                  <div className="text-[11px] mt-1 text-blue-700">
                    獎金 {formatAmount(baseAmount)}
                  </div>
                  <div className={`text-[11px] mt-1 font-medium ${remainingGp === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {remainingGp === 0 ? '已達標' : `還差 ${formatAmount(remainingGp)}`}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex justify-between text-xs pt-1">
            <span className="text-gray-500">實際季毛利</span>
            <span className="font-bold text-gray-900">{formatAmount(qr.quarterlyGpActual)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-500">差距計算</span>
            <span className="font-medium text-gray-700">實際累計至 {summary.includedThroughMonth} 月，目標採完整季度</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-gray-500">季毛利達成率</span>
            <span className="font-medium text-gray-700">{formatRate(qr.gpAchievementRate)}</span>
          </div>
        </div>
        <div className="rounded-lg border border-gray-100 divide-y divide-gray-100 overflow-hidden">
          <QuarterPerformanceMetricRow
            label="季營業額"
            target={qr.quarterlyRevenueTarget}
            actual={qr.quarterlyRevenueActual}
            achieved={qr.revenueAchieved}
            weight="5%"
          />
          <QuarterPerformanceMetricRow
            label="季來客數"
            target={qr.quarterlyCustomerCountTarget}
            actual={qr.quarterlyCustomerCountActual}
            achieved={qr.customerCountAchieved}
            weight="5%"
          />
          <QuarterPerformanceMetricRow
            label="季處方箋"
            target={qr.quarterlyRxTarget}
            actual={qr.quarterlyRxActual}
            achieved={qr.rxAchieved}
            weight="10%"
          />
        </div>
      </div>
    </div>
  );
}

function getQuarterlyPerformanceGpThresholdAmount(qr: QuarterlyBonusResult, level: number) {
  return qr.quarterlyGpTarget + MONTHLY_DAILY_GP_STEP * qr.quarterlyBusinessDays * (level - 1);
}

function performanceThresholdBadge(level: number) {
  const colors = [
    'bg-gray-100 text-gray-500',
    'bg-green-100 text-green-700',
    'bg-blue-100 text-blue-700',
    'bg-purple-100 text-purple-700',
    'bg-orange-100 text-orange-700',
    'bg-red-100 text-red-700',
  ];
  const labels = ['-', '第一檻', '第二檻', '第三檻', '第四檻', '第五檻'];
  return (
    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${colors[level]}`}>
      {labels[level]}
    </span>
  );
}

function performanceWeightBadge(achieved: boolean, weight: string) {
  return achieved ? (
    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
      {weight}
    </span>
  ) : (
    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-400">
      0%
    </span>
  );
}

function QuarterPerformanceMetricRow({
  label,
  target,
  actual,
  achieved,
  weight,
}: {
  label: string;
  target: number;
  actual: number;
  achieved: boolean;
  weight: string;
}) {
  return (
    <div className="grid grid-cols-[88px_1fr_auto] items-center gap-3 px-3 py-2 bg-white text-xs">
      <span className="font-medium text-gray-600">{label}</span>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-0.5 text-gray-500">
        <span>目標 <strong className="text-gray-800">{formatAmount(target)}</strong></span>
        <span>實際 <strong className="text-gray-800">{formatAmount(actual)}</strong></span>
      </div>
      {performanceWeightBadge(achieved, weight)}
    </div>
  );
}

// 輔助函數
function getMonthlyStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    'full_month': '整月在職',
    'new_hire': '到職',
    'resigned': '離職',
    'leave_of_absence': '留停',
    'transferred_in': '調入',
    'transferred_out': '調出',
    'promoted': '升職',
    'support_rotation': '支援卡班',
    'cross_store_support': '跨店支援',
    'dual_store_manager': '擔任雙店長',
    'leave_return': '留停復職'
  };
  return labels[status] || status;
}

function getBlockColor(block: number | null): string {
  const colors: Record<number, string> = {
    1: 'bg-green-100 text-green-800',
    2: 'bg-gray-100 text-gray-800',
    3: 'bg-blue-100 text-blue-800',
    4: 'bg-purple-100 text-purple-800',
    5: 'bg-yellow-100 text-yellow-800',
    6: 'bg-red-100 text-red-800'
  };
  return colors[block || 0] || 'bg-gray-100 text-gray-500';
}

// 手動新增員工 Modal 元件
function AddManualEmployeeModal({
  yearMonth,
  storeId,
  onClose,
  onSuccess
}: {
  yearMonth: string;
  storeId: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [saving, setSaving] = useState(false);
  
  // 員工搜尋相關
  const [employees, setEmployees] = useState<Array<{employee_code: string; employee_name: string; position: string; start_date: string | null}>>([]);
  const [showEmployeeDropdown, setShowEmployeeDropdown] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [startDate, setStartDate] = useState<string>('');
  
  // 基本資料
  const [employeeCode, setEmployeeCode] = useState('');
  const [employeeCodeError, setEmployeeCodeError] = useState('');
  const [employeeName, setEmployeeName] = useState('');
  const [position, setPosition] = useState('');
  const [employmentType, setEmploymentType] = useState<'full_time' | 'part_time'>('full_time');
  const [isPharmacist, setIsPharmacist] = useState(false);
  const [monthlyStatus, setMonthlyStatus] = useState<MonthlyStatusType>('full_month');
  const [workDays, setWorkDays] = useState<number>(0);
  const [workHours, setWorkHours] = useState<number>(0);
  const [notes, setNotes] = useState('');
  
  // 新增欄位
  const [newbieLevel, setNewbieLevel] = useState<NewbieLevel | ''>('');
  const [partialMonthReason, setPartialMonthReason] = useState<PartialMonthReason | ''>('');
  const [partialMonthNotes, setPartialMonthNotes] = useState('');
  const [partialMonthEventDate, setPartialMonthEventDate] = useState(''); // 非整月原因的異動日期（選了原因就必填）
  const [extraTasks, setExtraTasks] = useState<ExtraTask[]>([]);
  
  // 外務時數（長照外務/診所業務）
  const [extraTaskPlannedHours, setExtraTaskPlannedHours] = useState<number>(0);
  const [extraTaskExternalHours, setExtraTaskExternalHours] = useState<number>(0);
  
  // 獎金費用
  const [lastMonthSingleItemBonus, setLastMonthSingleItemBonus] = useState<number>(0);
  const [talentCultivationBonus, setTalentCultivationBonus] = useState<number>(0);
  const [talentCultivationTarget, setTalentCultivationTarget] = useState('');
  
  // 店長/代理店長支援時數
  const [supportToOtherStoresHours, setSupportToOtherStoresHours] = useState<number>(0);
  const [supportFromOtherStoresHours, setSupportFromOtherStoresHours] = useState<number>(0);

  // 計算當月天數
  const [year, month] = yearMonth.split('-').map(Number);
  const totalDays = new Date(year, month, 0).getDate();

  // 載入員工列表
  useEffect(() => {
    const loadEmployees = async () => {
      try {
        const response = await fetch('/api/employees/list');
        const data = await response.json();
        if (data.success) {
          setEmployees(data.employees || []);
        }
      } catch (error) {
        console.error('Error loading employees:', error);
      }
    };
    loadEmployees();
  }, []);

  useEffect(() => {
    // 當狀態為整月在職時，自動設定工作天數
    if (monthlyStatus === 'full_month') {
      setWorkDays(totalDays);
    }
  }, [monthlyStatus, totalDays]);

  // 自動計算「該店規劃實上時數」當選擇額外任務時
  useEffect(() => {
    if (extraTasks.includes('長照外務') || extraTasks.includes('診所業務')) {
      let calculatedHours = 0;
      
      // 1. 如果選擇督導(代理店長)職位，使用本月上班時數
      // 注意：在新增頁面中，position 欄位可能包含 "-雙" 後綴
      if (position === '督導(代理店長)' || position.includes('督導(代理店長)')) {
        calculatedHours = workHours || 0;
      }
      // 2. 如果是正職整月任職則就算160小時
      else if (employmentType === 'full_time' && monthlyStatus === 'full_month') {
        calculatedHours = 160;
      }
      // 3. 如果有填入本月工作天數不滿(則代表有其他狀況)則要用天數計算上班時數→時數計算方式為:上班天數/5*32
      else if (employmentType === 'full_time' && monthlyStatus !== 'full_month' && workDays > 0) {
        calculatedHours = Math.round((workDays / 5 * 32) * 10) / 10; // 保留一位小數
      }
      
      setExtraTaskPlannedHours(calculatedHours);
    }
  }, [extraTasks, employmentType, monthlyStatus, workDays, workHours, position]);

  const handleExtraTaskToggle = (task: ExtraTask) => {
    if (extraTasks.includes(task)) {
      setExtraTasks(extraTasks.filter(t => t !== task));
    } else {
      setExtraTasks([...extraTasks, task]);
    }
  };

  // 驗證員編格式
  const validateEmployeeCode = (code: string) => {
    if (!code.trim()) {
      setEmployeeCodeError('');
      return true;
    }

    const upperCode = code.toUpperCase().trim();

    // 檢查是否為實習生代碼
    if (/^FKI\d{3}$/.test(upperCode)) {
      setEmployeeCodeError('💡 實習生不需要填寫員編');
      return false;
    }

    // 檢查有效格式
    const validFormats = [
      /^FK\d{4}$/,      // FK + 4碼數字
      /^FKF\d{5}$/,     // FKF + 5碼數字
      /^FKPT\d{3}$/     // FKPT + 3碼數字
    ];

    const isValid = validFormats.some(format => format.test(upperCode));

    if (!isValid) {
      setEmployeeCodeError('❌ 員編格式錯誤。正確格式：FK+4碼數字、FKF+5碼數字、FKPT+3碼數字');
      return false;
    }

    setEmployeeCodeError('');
    return true;
  };

  // 選擇員工時自動填入資料
  const handleEmployeeSelect = (employee: {employee_code: string; employee_name: string; position: string; start_date: string | null}) => {
    setEmployeeCode(employee.employee_code);
    setEmployeeName(employee.employee_name);
    setPosition(employee.position);
    setStartDate(employee.start_date || '');
    setShowEmployeeDropdown(false);
    setIsSearching(false);
    validateEmployeeCode(employee.employee_code);
  };

  // 過濾員工列表（精確匹配優先）
  const filteredEmployees = useMemo(() => {
    if (!isSearching || !employeeCode) return [];
    
    const search = employeeCode.toLowerCase();
    const exactMatches: typeof employees = [];
    const prefixMatches: typeof employees = [];
    const containsMatches: typeof employees = [];
    
    employees.forEach(emp => {
      const code = emp.employee_code.toLowerCase();
      const name = emp.employee_name.toLowerCase();
      
      if (code === search || name === search) {
        exactMatches.push(emp);
      } else if (code.startsWith(search) || name.startsWith(search)) {
        prefixMatches.push(emp);
      } else if (code.includes(search) || name.includes(search)) {
        containsMatches.push(emp);
      }
    });
    
    return [...exactMatches, ...prefixMatches, ...containsMatches].slice(0, 50);
  }, [employees, employeeCode, isSearching]);

  // 處理員編輸入
  const handleEmployeeCodeChange = (value: string) => {
    const upperValue = value.toUpperCase();
    setEmployeeCode(upperValue);
    setIsSearching(true);
    setShowEmployeeDropdown(true);
    validateEmployeeCode(upperValue);
  };

  const handleSave = async () => {
    if (!employeeName.trim()) {
      alert('請填寫員工姓名');
      return;
    }
    if (!position) {
      alert('請選擇職位');
      return;
    }
    if (position === '行政' && !newbieLevel) {
      alert('職位為行政時，請標註「過階」或「未過階」');
      return;
    }

    // 驗證員編
    if (employeeCode.trim() && !validateEmployeeCode(employeeCode)) {
      alert('員編格式不正確，請修正後再儲存');
      return;
    }

    // 規格第 1 節與 X8：非整月原因要有異動日期，且與本月狀態對得上
    if (expectedStatusForReason(partialMonthReason)) {
      const ruleRow = {
        year_month: yearMonth,
        employment_type: employmentType,
        monthly_status: monthlyStatus,
        partial_month_reason: partialMonthReason,
        partial_month_event_date: partialMonthEventDate || null,
        work_days: employmentType === 'full_time' ? workDays : null,
        total_days_in_month: totalDays,
        start_date: startDate || null
      };
      const dateCheck = checkEventDate(ruleRow);
      if (!dateCheck.ok) {
        alert(dateCheck.message);
        return;
      }
      const reasonCheck = checkReasonStatus(ruleRow);
      if (!reasonCheck.ok) {
        alert(reasonCheck.message);
        return;
      }
    }

    setSaving(true);
    try {
      const { addManualEmployee } = await import('@/app/store/actions');
      
      const result = await addManualEmployee(yearMonth, storeId, {
        employee_code: employeeCode || undefined,
        employee_name: employeeName,
        position,
        employment_type: employmentType,
        is_pharmacist: isPharmacist,
        monthly_status: monthlyStatus,
        work_days: employmentType === 'full_time' ? workDays : undefined,
        work_hours: employmentType === 'part_time' ? workHours : undefined,
        notes: notes || undefined,
        newbie_level: newbieLevel || undefined,
        partial_month_reason: partialMonthReason || undefined,
        partial_month_event_date: reasonRequiresEventDate(partialMonthReason) ? (partialMonthEventDate || undefined) : undefined,
        partial_month_days: (employmentType === 'full_time' && workDays > 0) ? workDays : undefined,
        partial_month_notes: partialMonthNotes || undefined,
        extra_tasks: extraTasks.length > 0 ? extraTasks : undefined,
        extra_task_planned_hours: (extraTasks.includes('長照外務') || extraTasks.includes('診所業務')) ? extraTaskPlannedHours : undefined,
        extra_task_external_hours: (extraTasks.includes('長照外務') || extraTasks.includes('診所業務')) ? extraTaskExternalHours : undefined,
        last_month_single_item_bonus: lastMonthSingleItemBonus || undefined,
        talent_cultivation_bonus: talentCultivationBonus || undefined,
        talent_cultivation_target: talentCultivationTarget || undefined,
        support_to_other_stores_hours: supportToOtherStoresHours || undefined,
        support_from_other_stores_hours: supportFromOtherStoresHours || undefined,
        start_date: startDate || undefined,
      });

      if (result.success) {
        alert('✅ 員工已新增');
        onSuccess();
      } else {
        alert(`❌ 新增失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error adding manual employee:', error);
      alert('新增失敗');
    } finally {
      setSaving(false);
    }
  };

  const showNewbieLevel = position === '新人' || monthlyStatus === 'new_hire';
  const showAdminLevel = position === '行政';
  // 新增人員一律可選非整月原因（例如 1 號調入、月底離職，狀態仍可是整月在職＋原因當註記）
  const isPartialMonth = true;
  const reasonRuleCheck = checkReasonStatus({
    year_month: yearMonth,
    employment_type: employmentType,
    monthly_status: monthlyStatus,
    partial_month_reason: partialMonthReason || null,
    partial_month_event_date: partialMonthEventDate || null,
    work_days: employmentType === 'full_time' ? workDays : null,
    total_days_in_month: totalDays,
    start_date: startDate || null
  });

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto m-4">
        <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900">手動新增員工</h2>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {/* 基本資料 */}
          <div className="grid grid-cols-2 gap-4">
            <div className="relative">
              <label className="block text-sm font-medium text-gray-700 mb-1">
                員工代號（選填）
              </label>
              <input
                type="text"
                value={employeeCode}
                onChange={(e) => handleEmployeeCodeChange(e.target.value)}
                onFocus={() => {
                  setIsSearching(true);
                  setShowEmployeeDropdown(true);
                }}
                onBlur={() => {
                  setTimeout(() => {
                    setShowEmployeeDropdown(false);
                    setIsSearching(false);
                  }, 200);
                }}
                className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${
                  employeeCodeError ? 'border-red-300 bg-red-50' : 'border-gray-300'
                }`}
                placeholder="FK0001 或搜尋員工"
              />
              {/* 員工下拉選單 */}
              {showEmployeeDropdown && filteredEmployees.length > 0 && (
                <div className="absolute z-50 w-full mt-1 bg-white border border-gray-300 rounded-lg shadow-xl max-h-64 overflow-y-auto">
                  {filteredEmployees.map((emp) => (
                    <button
                      key={emp.employee_code}
                      onClick={() => handleEmployeeSelect(emp)}
                      className="w-full px-4 py-3 text-left text-sm hover:bg-blue-50 flex items-center justify-between border-b border-gray-100 last:border-b-0"
                    >
                      <div>
                        <span className="font-medium text-gray-900">{emp.employee_code}</span>
                        <span className="mx-2 text-gray-400">-</span>
                        <span className="text-gray-600">{emp.employee_name}</span>
                      </div>
                      <span className="text-xs text-gray-500">{emp.position}</span>
                    </button>
                  ))}
                </div>
              )}
              {employeeCodeError && (
                <p className="text-xs text-red-600 mt-1">{employeeCodeError}</p>
              )}
              <p className="text-xs text-gray-500 mt-1">
                格式：FK+4碼、FKF+5碼、FKPT+3碼
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                員工姓名 *
              </label>
              <input
                type="text"
                value={employeeName}
                onChange={(e) => setEmployeeName(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="請輸入姓名"
              />
            </div>
          </div>

          {/* 到職日顯示（只讀） */}
          {startDate && (
            <div className="bg-blue-50 rounded-lg p-3">
              <label className="block text-sm font-medium text-blue-700 mb-1">
                到職日
              </label>
              <div className="text-sm text-blue-900">
                {new Date(startDate).toLocaleDateString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit' })}
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              職位 *
            </label>
            <select
              value={position}
              onChange={(e) => setPosition(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="">請選擇職位</option>
              {POSITION_OPTIONS.map(pos => (
                <option key={pos} value={pos}>{pos}</option>
              ))}
            </select>
          </div>

          {/* 新人等級 */}
          {showNewbieLevel && (
            <div className="bg-blue-50 rounded-lg p-4">
              <label className="block text-sm font-medium text-blue-700 mb-2">
                新人等級
              </label>
              <div className="flex flex-wrap gap-2">
                {NEWBIE_LEVEL_OPTIONS.map(opt => (
                  <label
                    key={opt.value}
                    className={`px-3 py-1 rounded-lg cursor-pointer text-sm ${
                      newbieLevel === opt.value 
                        ? 'bg-blue-600 text-white' 
                        : 'bg-white text-gray-700 hover:bg-blue-100'
                    }`}
                  >
                    <input
                      type="radio"
                      value={opt.value}
                      checked={newbieLevel === opt.value}
                      onChange={(e) => setNewbieLevel(e.target.value as NewbieLevel)}
                      className="hidden"
                    />
                    {opt.label}
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* 行政階級 */}
          {showAdminLevel && (
            <div className="bg-green-50 rounded-lg p-4">
              <label className="block text-sm font-medium text-green-700 mb-2">
                行政階級 *
              </label>
              <div className="flex flex-wrap gap-2">
                {ADMIN_LEVEL_OPTIONS.map(opt => (
                  <label
                    key={opt.value}
                    className={`px-3 py-1 rounded-lg cursor-pointer text-sm ${
                      newbieLevel === opt.value 
                        ? 'bg-green-600 text-white' 
                        : 'bg-white text-gray-700 hover:bg-green-100'
                    }`}
                  >
                    <input
                      type="radio"
                      value={opt.value}
                      checked={newbieLevel === opt.value}
                      onChange={(e) => setNewbieLevel(e.target.value as NewbieLevel)}
                      className="hidden"
                    />
                    {opt.label}
                  </label>
                ))}
              </div>
              {!newbieLevel && (
                <p className="mt-2 text-xs text-red-600">請選擇「過階」或「未過階」</p>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                雇用類型 *
              </label>
              <select
                value={employmentType}
                onChange={(e) => setEmploymentType(e.target.value as 'full_time' | 'part_time')}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="full_time">正職</option>
                <option value="part_time">兼職</option>
              </select>
            </div>
            <div className="flex items-center pt-6">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPharmacist}
                  onChange={(e) => setIsPharmacist(e.target.checked)}
                  className="w-4 h-4 text-blue-600 rounded"
                />
                <span className="text-sm font-medium text-gray-700">是藥師</span>
              </label>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              本月狀態 *
            </label>
            <select
              value={monthlyStatus}
              onChange={(e) => {
                const nextStatus = e.target.value as MonthlyStatusType;
                setMonthlyStatus(nextStatus);
                // C3：選「跨店支援」而原因空白時，自動帶原因（可改）
                const autoReason = suggestReasonForStatus(nextStatus, partialMonthReason);
                if (autoReason) setPartialMonthReason(autoReason as PartialMonthReason);
              }}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              {MONTHLY_STATUS_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>

          {/* 非整月詳細 */}
          {isPartialMonth && (
            <div className="bg-yellow-50 rounded-lg p-4 space-y-3">
              <label className="block text-sm font-medium text-yellow-700">非整月原因（選填）</label>
              <select
                value={partialMonthReason}
                onChange={(e) => {
                  const next = e.target.value as PartialMonthReason;
                  setPartialMonthReason(next);
                  // 選原因時自動帶出對應狀態（可再自行調整）
                  const suggested = expectedStatusForReason(next);
                  if (suggested) setMonthlyStatus(suggested as MonthlyStatusType);
                  if (!reasonRequiresEventDate(next)) setPartialMonthEventDate('');
                }}
                className="w-full px-3 py-2 border border-yellow-300 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
              >
                <option value="">請選擇原因</option>
                {PARTIAL_MONTH_REASON_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              {!reasonRuleCheck.ok && (
                <p className="text-xs text-red-600">{reasonRuleCheck.message}，請調整後再新增</p>
              )}
              {reasonRequiresEventDate(partialMonthReason) && (
                <div>
                  <label className="block text-sm font-medium text-yellow-700 mb-1">異動日期 *</label>
                  <input
                    type="date"
                    value={partialMonthEventDate}
                    min={`${yearMonth}-01`}
                    max={`${yearMonth}-${String(totalDays).padStart(2, '0')}`}
                    onChange={(e) => setPartialMonthEventDate(e.target.value)}
                    className="w-full px-3 py-2 border border-yellow-300 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                  />
                  <p className="mt-1 text-xs text-yellow-700">
                    新增後會自動寫在說明最前面（例如 {partialMonthEventDate ? withEventDatePrefix('', partialMonthEventDate) : '05/15'}）。
                  </p>
                </div>
              )}
              <input
                type="text"
                value={partialMonthNotes}
                onChange={(e) => setPartialMonthNotes(e.target.value)}
                className="w-full px-3 py-2 border border-yellow-300 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-transparent"
                placeholder={notesPlaceholderForReason(partialMonthReason, '說明（如：5/15 到職）')}
              />
            </div>
          )}

          {/* 天數/時數 */}
          {employmentType === 'full_time' ? (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                本月工作天數
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  max={totalDays}
                  value={workDays}
                  onChange={(e) => setWorkDays(parseInt(e.target.value) || 0)}
                  className="w-24 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <span className="text-gray-600 text-sm">/ {totalDays} 天</span>
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                本月工作時數
              </label>
              <input
                type="number"
                min="0"
                step="0.5"
                value={workHours}
                onChange={(e) => setWorkHours(parseFloat(e.target.value) || 0)}
                className="w-32 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>
          )}

          {/* 額外任務 */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">額外任務</label>
            <div className="flex flex-wrap gap-2">
              {EXTRA_TASK_OPTIONS.map(opt => (
                <label
                  key={opt.value}
                  className={`px-3 py-1 rounded-lg cursor-pointer text-sm ${
                    extraTasks.includes(opt.value)
                      ? 'bg-green-600 text-white' 
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={extraTasks.includes(opt.value)}
                    onChange={() => handleExtraTaskToggle(opt.value)}
                    className="hidden"
                  />
                  {opt.label}
                </label>
              ))}
            </div>
            
            {/* 當選擇長照外務或診所業務時顯示時數輸入框 */}
            {(extraTasks.includes('長照外務') || extraTasks.includes('診所業務')) && (
              <div className="mt-3 bg-green-50 rounded-lg p-3 space-y-2">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-green-700 mb-1">
                      該店規劃實上時數（自動計算）
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={extraTaskPlannedHours}
                      readOnly
                      className="w-full px-3 py-2 border border-green-300 rounded-lg text-sm bg-gray-50 text-gray-600 cursor-not-allowed"
                      placeholder="自動計算"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-green-700 mb-1">
                      外務時數
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={extraTaskExternalHours}
                      onChange={(e) => setExtraTaskExternalHours(parseFloat(e.target.value) || 0)}
                      className="w-full px-3 py-2 border border-green-300 rounded-lg text-sm focus:ring-2 focus:ring-green-500"
                      placeholder="外務時數"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 店長/代理店長支援時數 */}
          {(position === '店長' || position === '代理店長' || position === '督導(代理店長)') && (
            <div className="bg-purple-50 rounded-lg p-4 space-y-3">
              <label className="block text-sm font-medium text-purple-700 mb-2">
                本月支援時數
              </label>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-purple-600 mb-1">
                    支援分店時數
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={supportToOtherStoresHours}
                      onChange={(e) => setSupportToOtherStoresHours(parseFloat(e.target.value) || 0)}
                      className="w-24 px-3 py-2 border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    />
                    <span className="text-purple-600 text-sm">小時</span>
                  </div>
                  <p className="text-xs text-purple-500 mt-1">去其他分店支援的時數</p>
                </div>
                <div>
                  <label className="block text-xs text-purple-600 mb-1">
                    分店支援時數
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={supportFromOtherStoresHours}
                      onChange={(e) => setSupportFromOtherStoresHours(parseFloat(e.target.value) || 0)}
                      className="w-24 px-3 py-2 border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent"
                    />
                    <span className="text-purple-600 text-sm">小時</span>
                  </div>
                  <p className="text-xs text-purple-500 mt-1">其他分店來支援的時數</p>
                </div>
              </div>
            </div>
          )}

          {/* 備註 */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">備註</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder="如有特殊情況請說明..."
            />
          </div>
        </div>

        {/* 按鈕 */}
        <div className="sticky bottom-0 bg-white border-t border-gray-200 px-6 py-4 flex justify-end gap-3">
          <button
            onClick={onClose}
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !employeeName.trim() || !position}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus size={18} />
            {saving ? '新增中...' : '新增員工'}
          </button>
        </div>
      </div>
    </div>
  );
}

// 門市每月統計資料表單
// 統計資料由父層（StoreStatusDetail）讀取一次後傳入，與支援時數表單共用，不再自己查詢。
function StoreMonthlyStatsForm({
  storeId,
  storeCode,
  yearMonth,
  summary,
  summaryLoading,
  isReadOnly,
  hideSupportHours = false
}: {
  storeId: string;
  storeCode?: string | null;
  yearMonth: string;
  summary: any | null;
  summaryLoading: boolean;
  isReadOnly: boolean;
  hideSupportHours?: boolean;
}) {
  const loading = summaryLoading;
  const [saving, setSaving] = useState(false);
  const [stats, setStats] = useState({
    total_staff_count: 0,
    admin_staff_count: 0,
    newbie_count: 0,
    business_days: 0,
    total_gross_profit: 0,
    total_customer_count: 0,
    prescription_addon_only_count: 0,
    support_to_other_stores_hours: 0,
    support_from_other_stores_hours: 0
  });

  useEffect(() => {
    if (!summary) return;
    setStats({
      total_staff_count: summary.total_staff_count || 0,
      admin_staff_count: summary.admin_staff_count || 0,
      newbie_count: summary.newbie_count || 0,
      business_days: summary.business_days || 0,
      total_gross_profit: summary.total_gross_profit || 0,
      total_customer_count: summary.total_customer_count || 0,
      prescription_addon_only_count: summary.prescription_addon_only_count || 0,
      support_to_other_stores_hours: summary.support_to_other_stores_hours || 0,
      support_from_other_stores_hours: summary.support_from_other_stores_hours || 0
    });
  }, [summary]);

  // 一般箋/慢箋張數、健保總點值：即時讀取業績管理處方箋（伺服端以 view_stats 把關），唯讀顯示
  const [rxLink, setRxLink] = useState<{ isHeadOffice: boolean; report: RxReportRow } | null>(null);
  const [rxLinkLoading, setRxLinkLoading] = useState(true);
  const [rxLinkError, setRxLinkError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setRxLinkLoading(true);
    setRxLinkError(false);
    setRxLink(null);
    (async () => {
      try {
        const { getStoreMonthlyRxLink } = await import('@/app/store/actions');
        const result = await getStoreMonthlyRxLink(yearMonth, storeId);
        if (cancelled) return;
        if (result.success) setRxLink({ isHeadOffice: result.isHeadOffice, report: result.report });
        else {
          console.error('Error loading prescription link:', result.error);
          setRxLinkError(true);
        }
      } catch (error) {
        console.error('Error loading prescription link:', error);
        if (!cancelled) setRxLinkError(true);
      } finally {
        if (!cancelled) setRxLinkLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [storeId, yearMonth]);
  const rxDisplay = resolveRxLinkDisplay({
    report: rxLink?.report ?? null,
    legacySummary: summary,
    // 0000 以頁面已知門市代號判斷，不依賴伺服端回傳（讀取失敗時也不會退回舊值）
    isHeadOffice: isHeadOfficeStoreCode(storeCode) || (rxLink?.isHeadOffice ?? false),
  });
  // 讀取失敗：三格顯示「讀取失敗」，不退回舊匯入值（0000 例外，永遠暫無資料）
  const rxFailed = rxLinkError && !isHeadOfficeStoreCode(storeCode);
  const rxCell = (text: string) => (rxLinkLoading ? '讀取中' : rxFailed ? '讀取失敗' : text);

  const handleSave = async () => {
    setSaving(true);
    try {
      const { updateStoreMonthlySummary } = await import('@/app/store/actions');
      const result = await updateStoreMonthlySummary(yearMonth, storeId, stats);
      
      if (result.success) {
        alert('✅ 已儲存');
      } else {
        alert(`❌ 儲存失敗: ${result.error}`);
      }
    } catch (error) {
      console.error('Error saving stats:', error);
      alert('儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  // 計算客毛利
  const customerGrossProfit = stats.total_customer_count > stats.prescription_addon_only_count
    ? Math.round(stats.total_gross_profit / (stats.total_customer_count - stats.prescription_addon_only_count))
    : 0;

  // 計算日來客數：(總來客數 - 單純處方加購來客數) / 營業天數
  const dailyCustomerCount = stats.business_days > 0
    ? Math.round((stats.total_customer_count - stats.prescription_addon_only_count) / stats.business_days * 10) / 10
    : 0;

  if (loading) {
    return <div className="text-sm text-gray-500">載入統計資料中...</div>;
  }

  return (
    <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-xs font-semibold text-gray-900">門市每月統計資料</h3>
        {!isReadOnly && (
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-2 py-1 bg-blue-600 text-white text-xs rounded hover:bg-blue-700 transition-colors disabled:opacity-50"
          >
            {saving ? '儲存中...' : '儲存'}
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4">
        {/* 左側：應有人員 */}
        <div>
          <h4 className="text-xs font-semibold text-gray-700 mb-2">應有人員</h4>
          <div className="space-y-1.5">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">門市人數</label>
                <input
                  type="number"
                  value={stats.total_staff_count}
                  onChange={(e) => setStats({ ...stats, total_staff_count: parseInt(e.target.value) || 0 })}
                  disabled={isReadOnly}
                  className="w-16 px-2 py-1 border border-gray-300 rounded text-xs focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100"
                />
              </div>
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">行政人數</label>
                <input
                  type="number"
                  value={stats.admin_staff_count}
                  onChange={(e) => setStats({ ...stats, admin_staff_count: parseInt(e.target.value) || 0 })}
                  disabled={isReadOnly}
                  className="w-16 px-2 py-1 border border-gray-300 rounded text-xs focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100"
                />
              </div>
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">新人人數</label>
                <input
                  type="number"
                  value={stats.newbie_count}
                  onChange={(e) => setStats({ ...stats, newbie_count: parseInt(e.target.value) || 0 })}
                  disabled={isReadOnly}
                  className="w-16 px-2 py-1 border border-gray-300 rounded text-xs focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100"
                />
              </div>
            </div>
            <div className="flex items-center gap-1">
              <label className="text-xs text-gray-600 font-semibold text-purple-600">人力點值</label>
              <div className="w-20 px-2 py-1 bg-purple-100 text-purple-900 rounded text-xs font-semibold text-center">
                {((stats.total_staff_count * 1) + (stats.admin_staff_count * 0.5) + (stats.newbie_count * 0.3)).toFixed(1)}
              </div>
              <span className="text-xs text-gray-500">
                (門市×1 + 行政×0.5 + 新人×0.3)
              </span>
            </div>
          </div>
        </div>

        {/* 右側：該月營業狀態 */}
        <div>
          <h4 className="text-xs font-semibold text-gray-700 mb-2">該月營業狀態</h4>
          <div className="space-y-1.5">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">營業天數</label>
                <input
                  type="number"
                  step="0.5"
                  value={stats.business_days}
                  onChange={(e) => setStats({ ...stats, business_days: parseFloat(e.target.value) || 0 })}
                  disabled={isReadOnly}
                  className="w-16 px-2 py-1 border border-gray-300 rounded text-xs focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100"
                />
              </div>
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">毛利</label>
                <input
                  type="text"
                  value={stats.total_gross_profit.toLocaleString()}
                  onChange={(e) => {
                    const value = e.target.value.replace(/,/g, '');
                    setStats({ ...stats, total_gross_profit: parseFloat(value) || 0 });
                  }}
                  disabled={isReadOnly}
                  className="w-24 px-2 py-1 border border-gray-300 rounded text-xs focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100 text-right"
                />
              </div>
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">日毛利</label>
                <div className="w-24 px-2 py-1 border border-gray-300 rounded text-xs bg-gray-50 text-gray-700 text-right">
                  {(stats.business_days > 0 ? Math.round(stats.total_gross_profit / stats.business_days) : 0).toLocaleString()}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">總來客數</label>
                <input
                  type="text"
                  value={stats.total_customer_count.toLocaleString()}
                  onChange={(e) => {
                    const value = e.target.value.replace(/,/g, '');
                    setStats({ ...stats, total_customer_count: parseInt(value) || 0 });
                  }}
                  disabled={isReadOnly}
                  className="w-20 px-2 py-1 border border-gray-300 rounded text-xs focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100 text-right"
                />
              </div>
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">單純處方加購</label>
                <input
                  type="text"
                  value={stats.prescription_addon_only_count.toLocaleString()}
                  onChange={(e) => {
                    const value = e.target.value.replace(/,/g, '');
                    setStats({ ...stats, prescription_addon_only_count: parseInt(value) || 0 });
                  }}
                  disabled={isReadOnly}
                  className="w-20 px-2 py-1 border border-gray-300 rounded text-xs focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100 text-right"
                />
              </div>
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600 font-semibold text-blue-600">客毛利</label>
                <div className="w-16 px-2 py-1 bg-blue-100 text-blue-900 rounded text-xs font-semibold text-center">
                  {customerGrossProfit.toLocaleString()}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600 font-semibold text-green-600">日來客數</label>
                <div className="w-16 px-2 py-1 bg-green-100 text-green-900 rounded text-xs font-semibold text-center">
                  {dailyCustomerCount.toLocaleString()}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-busy={rxLinkLoading}>
              {([
                ['一般箋張數', rxDisplay.regular],
                ['慢箋張數', rxDisplay.chronic],
              ] as const).map(([label, d]) => (
                <div key={label} className="flex items-center gap-1">
                  <label className="text-xs text-gray-600">{label}</label>
                  <div
                    className={`min-w-[5rem] px-2 py-1 bg-gray-100 rounded text-xs text-right ${d.value === null || rxFailed ? 'text-gray-400' : 'text-gray-900'}`}
                    data-testid={label === '一般箋張數' ? 'rx-regular-count' : 'rx-chronic-count'}
                  >
                    {rxCell(d.text)}
                  </div>
                  {!rxLinkLoading && !rxFailed && d.legacy && (
                    <span
                      className="text-xs text-amber-600"
                      title="業績管理處方箋尚無此月此欄資料，顯示的是舊版匯入的數字"
                    >{LEGACY_IMPORT_NOTE}</span>
                  )}
                </div>
              ))}
              <div className="flex items-center gap-1">
                <label className="text-xs text-gray-600">健保總點值</label>
                <div
                  className={`min-w-[6rem] px-2 py-1 bg-gray-100 rounded text-xs text-right ${rxDisplay.totalPoint.value === null || rxFailed ? 'text-gray-400' : 'text-gray-900'}`}
                  data-testid="rx-total-point"
                >
                  {rxCell(rxDisplay.totalPoint.text)}
                </div>
              </div>
            </div>
            <p className="mt-1 text-[11px] text-gray-400">資料來自業績管理處方箋，如需修改請至業績管理處方箋頁。</p>
          </div>
        </div>
      </div>

      {/* 支援時數資訊（唯讀顯示，由店長透過另一表單填寫） */}
      {!hideSupportHours && (
        <div className="mt-3 pt-3 border-t border-blue-300">
          <h4 className="text-xs font-semibold text-purple-700 mb-2">本月支援時數（由店長填寫）</h4>
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-1">
              <label className="text-xs text-gray-600">支援分店時數</label>
              <div className="w-20 px-2 py-1 border border-purple-200 bg-purple-50 rounded text-xs text-purple-900 text-center">
                {stats.support_to_other_stores_hours || 0}
              </div>
              <span className="text-xs text-purple-600">小時</span>
            </div>
            <div className="flex items-center gap-1">
              <label className="text-xs text-gray-600">分店支援時數</label>
              <div className="w-20 px-2 py-1 border border-purple-200 bg-purple-50 rounded text-xs text-purple-900 text-center">
                {stats.support_from_other_stores_hours || 0}
              </div>
              <span className="text-xs text-purple-600">小時</span>
            </div>
          </div>
          <p className="text-xs text-gray-500 mt-1">此資料由店長透過「本月支援時數」表單填寫</p>
        </div>
      )}
    </div>
  );
}

// 門市支援時數表單（獨立組件，供店長/代理店長/督導使用）
// 初始資料由父層（StoreStatusDetail）讀取一次後傳入，與統計表單共用；存檔後仍只重新讀取本表單的資料。
function StoreSupportHoursForm({
  storeId,
  yearMonth,
  summary,
  summaryLoading,
  isReadOnly
}: {
  storeId: string;
  yearMonth: string;
  summary: any | null;
  summaryLoading: boolean;
  isReadOnly: boolean;
}) {
  const [reloading, setReloading] = useState(false);
  const loading = summaryLoading || reloading;
  const [saving, setSaving] = useState(false);
  const [existingData, setExistingData] = useState<any>(null);
  const [supportHours, setSupportHours] = useState({
    support_to_other_stores_hours: 0,
    support_from_other_stores_hours: 0
  });

  useEffect(() => {
    if (!summary) return;
    setExistingData(summary);
    setSupportHours({
      support_to_other_stores_hours: summary.support_to_other_stores_hours || 0,
      support_from_other_stores_hours: summary.support_from_other_stores_hours || 0
    });
  }, [summary]);

  // 存檔後重新讀取以確認資料已儲存（只更新這個表單，與原本行為相同）
  const loadSupportHours = async () => {
    setReloading(true);
    try {
      const { getStoreMonthlySummary } = await import('@/app/store/actions');
      const result = await getStoreMonthlySummary(yearMonth, storeId);
      
      if (result.success && result.data) {
        setExistingData(result.data);
        setSupportHours({
          support_to_other_stores_hours: result.data.support_to_other_stores_hours || 0,
          support_from_other_stores_hours: result.data.support_from_other_stores_hours || 0
        });
      }
    } catch (error) {
      console.error('Error loading support hours:', error);
    } finally {
      setReloading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const { updateStoreMonthlySummary } = await import('@/app/store/actions');
      
      // 如果沒有現有資料，則創建初始資料（全部為 0，只填寫支援時數）
      // 不帶一般箋、慢箋張數（改由處方箋提供），避免用舊值蓋掉
      const updateData = buildSupportHoursUpdate(existingData, {
        support_to_other_stores_hours: supportHours.support_to_other_stores_hours,
        support_from_other_stores_hours: supportHours.support_from_other_stores_hours
      });
      
      console.log('📝 開始儲存支援時數:', { 
        yearMonth, 
        storeId,
        updateData 
      });
      
      const result = await updateStoreMonthlySummary(yearMonth, storeId, updateData);
      
      console.log('📬 收到儲存結果:', result);
      
      if (result.success) {
        console.log('✅ 儲存成功！');
        alert('✅ 已儲存');
        // 重新載入以確認資料已儲存
        await loadSupportHours();
      } else {
        console.error('❌ 儲存失敗 - 錯誤詳情:', {
          error: result.error,
          debug: (result as any).debug,
          result: result
        });
        
        // 顯示詳細的診斷資訊
        let errorMsg = `❌ 儲存失敗\n\n錯誤訊息: ${result.error}`;
        
        if ((result as any).debug) {
          const debug = (result as any).debug;
          errorMsg += `\n\n診斷資訊:`;
          errorMsg += `\n• 用戶ID: ${debug.userId}`;
          errorMsg += `\n• 角色: ${debug.role}`;
          errorMsg += `\n• 職稱: ${debug.job_title}`;
          errorMsg += `\n• 是否管理員: ${debug.isAdmin ? '是' : '否'}`;
          errorMsg += `\n• 是否有店長記錄: ${debug.hasStoreManagerRecord ? '是' : '否'}`;
          errorMsg += `\n• 門市ID: ${debug.storeId}`;
          errorMsg += `\n• 年月: ${debug.yearMonth}`;
          
          if (debug.storeManagerData) {
            errorMsg += `\n• 店長記錄: ${JSON.stringify(debug.storeManagerData)}`;
          }
        }
        
        errorMsg += `\n\n請聯繫系統管理員並提供以上資訊`;
        
        alert(errorMsg);
      }
    } catch (error) {
      console.error('💥 發生例外錯誤:', error);
      alert(`❌ 儲存失敗\n\n例外錯誤:\n${error instanceof Error ? error.message : '未知錯誤'}\n\n請按 F12 開啟開發者工具查看更多詳情`);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-purple-50 rounded-lg p-4 flex items-center justify-center">
        <div className="text-purple-600">載入中...</div>
      </div>
    );
  }

  return (
    <div className="bg-purple-50 rounded-lg p-4 space-y-3 border-2 border-purple-200">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold text-purple-800">
          📊 本月門市支援時數
        </h3>
        {!isReadOnly && (
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-3 py-1 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors text-xs font-medium disabled:opacity-50"
          >
            {saving ? '儲存中...' : '💾 儲存'}
          </button>
        )}
      </div>
      
      <div className="grid grid-cols-2 gap-4">
        <div className="bg-white rounded-lg p-3 border border-purple-200">
          <label className="block text-xs font-medium text-purple-700 mb-2">
            支援分店時數
          </label>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min="0"
              step="0.5"
              value={supportHours.support_to_other_stores_hours}
              onChange={(e) => setSupportHours({ 
                ...supportHours, 
                support_to_other_stores_hours: parseFloat(e.target.value) || 0 
              })}
              disabled={isReadOnly}
              className="w-24 px-3 py-2 border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm disabled:bg-gray-100"
            />
            <span className="text-purple-600 text-sm font-medium">小時</span>
          </div>
          <p className="text-xs text-purple-500 mt-1">本店去其他分店支援</p>
        </div>

        <div className="bg-white rounded-lg p-3 border border-purple-200">
          <label className="block text-xs font-medium text-purple-700 mb-2">
            分店支援時數
          </label>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min="0"
              step="0.5"
              value={supportHours.support_from_other_stores_hours}
              onChange={(e) => setSupportHours({ 
                ...supportHours, 
                support_from_other_stores_hours: parseFloat(e.target.value) || 0 
              })}
              disabled={isReadOnly}
              className="w-24 px-3 py-2 border border-purple-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm disabled:bg-gray-100"
            />
            <span className="text-purple-600 text-sm font-medium">小時</span>
          </div>
          <p className="text-xs text-purple-500 mt-1">其他分店來本店支援</p>
        </div>
      </div>
    </div>
  );
}

export default function MonthlyStatusPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-gray-50 p-8 flex items-center justify-center">
        <div className="text-gray-600">載入中...</div>
      </div>
    }>
      <MonthlyStatusContent />
    </Suspense>
  );
}
