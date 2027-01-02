'use client';

import { getMovementDateError, MOVEMENT_DATE_MIN } from '@/lib/employee-movement-date';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { TrendingUp, Plus, Upload, Download, Save, Trash2, AlertCircle, Calendar, ArrowRightLeft, CheckCircle, XCircle, Clock, Edit2 } from 'lucide-react';
import * as XLSX from 'xlsx';
import { POSITION_OPTIONS, NEWBIE_LEVEL_OPTIONS } from '@/types/workflow';
import { formatPromotionPosition, getMovementNotesForDisplay, getPromotionLevelFromNotes } from '@/lib/monthly-staff/promotion-level';

const PROMOTION_POSITION_OPTIONS = Array.from(new Set(
  POSITION_OPTIONS.flatMap((pos) =>
    pos === '行政' ? ['行政(未過階)', '行政(過階)'] : [pos]
  )
));

const ADMIN_PROMOTION_LEVEL: Record<string, string> = {
  '行政(未過階)': '未過階行政',
  '行政(過階)': '過階行政',
};

// 異動類型定義
const MOVEMENT_TYPES = [
  { value: 'onboarding', label: '入職' },
  { value: 'promotion', label: '升職' },
  { value: 'acting_manager', label: '代理' },
  { value: 'leave_without_pay', label: '留職停薪' },
  { value: 'return_to_work', label: '復職' },
  { value: 'pass_probation', label: '過試用期' },
  { value: 'resignation', label: '離職' },
  { value: 'store_transfer', label: '調店' }
] as const;

function getMovementTypeLabel(type: string, value?: string | null) {
  if (type === 'promotion' && value === '代理店長') return '代理（舊紀錄）';
  return MOVEMENT_TYPES.find(item => item.value === type)?.label || type;
}

type MovementType = typeof MOVEMENT_TYPES[number]['value'];

interface MovementInput {
  employee_code: string;
  employee_name: string;
  store_id: string; // 任職門市
  movement_type: MovementType | '';
  onboarding_is_pharmacist: boolean; // 入職是否為藥師
  birthday: string; // 入職需填寫生日
  position: string; // 僅升職時需要
  newbie_level: string; // 升職為新人/行政時的階級
  effective_date: string;
  notes: string;
  from_store_id: string; // 調店：原任職門市
  to_store_id: string;   // 調店：新任職門市
}

interface MovementHistory {
  id: string;
  employee_code: string;
  employee_name: string;
  store_id: string;
  movement_type: MovementType;
  onboarding_is_pharmacist?: boolean | null;
  movement_date: string;
  new_value: string | null;
  old_value: string | null;
  notes: string | null;
  created_at: string;
}

interface Store {
  id: string;
  name: string;
  store_code: string;
}

interface OrganizationPlacementOption {
  id: string;
  name: string;
  code: string;
  type: string;
  parent_id: string | null;
  path: string;
}

interface Employee {
  employee_code: string;
  employee_name: string;
  position: string;
  current_position: string | null;
  store_id: string;
  is_pharmacist?: boolean;
}

interface StoreTransferRequest {
  id: string;
  employee_code: string;
  employee_name: string;
  from_store_id: string;
  to_store_id: string;
  status: 'pending' | 'confirmed' | 'rejected';
  notes: string | null;
  created_at: string;
  confirmed_at: string | null;
  effective_date: string | null;
  from_store: { store_name: string; store_code: string } | null;
  to_store: { store_name: string; store_code: string } | null;
  creator: { full_name: string } | null;
  confirmer: { full_name: string } | null;
  corrected_at?: string | null;
  correction_reason?: string | null;
  corrector?: { full_name: string } | null;
}

export default function EmployeeMovementManagementPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<'batch' | 'history' | 'transfer_requests'>('batch');
  const [isSupervisor, setIsSupervisor] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [canAccessBatchMovements, setCanAccessBatchMovements] = useState(false);
  const [canCreateTransfer, setCanCreateTransfer] = useState(false);
  const [canConfirmTransfer, setCanConfirmTransfer] = useState(false);
  const [transferRequestsError, setTransferRequestsError] = useState<string | null>(null);
  // 調店申請
  const [transferRequests, setTransferRequests] = useState<StoreTransferRequest[]>([]);
  const [transferRequestsLoading, setTransferRequestsLoading] = useState(false);
  const [showCreateTransferForm, setShowCreateTransferForm] = useState(false);
  const [newTransfer, setNewTransfer] = useState({ employee_code: '', employee_name: '', from_store_id: '', to_store_id: '', notes: '' });
  const [transferSearchTerm, setTransferSearchTerm] = useState('');
  const [showTransferDropdown, setShowTransferDropdown] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [confirmEffectiveDate, setConfirmEffectiveDate] = useState<{[key: string]: string}>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [correctingTransfer, setCorrectingTransfer] = useState<StoreTransferRequest | null>(null);
  const [correctionDate, setCorrectionDate] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionSaving, setCorrectionSaving] = useState(false);
  const [transferStatusFilter, setTransferStatusFilter] = useState<'all' | 'pending' | 'confirmed' | 'rejected'>('pending');
  const [movements, setMovements] = useState<MovementInput[]>([
    { employee_code: '', employee_name: '', store_id: '', movement_type: '', onboarding_is_pharmacist: false, birthday: '', position: '', newbie_level: '', effective_date: '', notes: '', from_store_id: '', to_store_id: '' }
  ]);
  const [movementHistory, setMovementHistory] = useState<MovementHistory[]>([]);
  const [filteredHistory, setFilteredHistory] = useState<MovementHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(100);
  const [historyTotalCount, setHistoryTotalCount] = useState(0);
  const [stores, setStores] = useState<Store[]>([]);
  const [organizationPlacementOptions, setOrganizationPlacementOptions] = useState<OrganizationPlacementOption[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [searchTerm, setSearchTerm] = useState<{[key: number]: string}>({});
  const [showDropdown, setShowDropdown] = useState<{[key: number]: boolean}>({});
  const [historyYearMonth, setHistoryYearMonth] = useState<string>('');
  const [historyMovementType, setHistoryMovementType] = useState<string>('all');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editMovement, setEditMovement] = useState({
    employee_name: '',
    movement_date: '',
    new_value: '',
    newbie_level: '',
    notes: '',
    onboarding_is_pharmacist: false,
  });

  useEffect(() => {
    checkPermissionAndLoadData();
  }, []);

  const checkPermissionAndLoadData = async () => {
    const supabase = (await import('@/lib/supabase/client')).createClient();
    
    // 檢查權限
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      router.push('/login');
      return;
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    const adminRole = profile?.role === 'admin';

    // 使用 RBAC 判斷調店相關權限
    const [canCreateRes, canConfirmRes] = await Promise.all([
      supabase.rpc('has_permission', { p_user_id: user.id, p_permission_code: 'employee.store_transfer.create' }),
      supabase.rpc('has_permission', { p_user_id: user.id, p_permission_code: 'employee.store_transfer.confirm' }),
    ]);
    const canCreate = adminRole || canCreateRes.data === true;
    const canConfirm = adminRole || canConfirmRes.data === true;
    const supervisorRole = canConfirm && !canCreate; // 只有確認權、無新增權 = 督導

    // 判斷是否有批次異動/歷史記錄的存取權（沿用原批次異動權限）
    const [batchRes] = await Promise.all([
      supabase.rpc('has_permission', { p_user_id: user.id, p_permission_code: 'employee.promotion.batch' }),
    ]);
    const canBatch = adminRole || batchRes.data === true;

    if (!adminRole && !canCreate && !canConfirm) {
      alert('權限不足');
      router.push('/dashboard');
      return;
    }

    setIsSupervisor(canConfirm && !canCreate);
    setIsAdmin(adminRole);
    setCanAccessBatchMovements(canBatch);
    setCanCreateTransfer(canCreate);
    setCanConfirmTransfer(canConfirm);

    // 督導只看調店登記確認 tab
    if (supervisorRole && !adminRole) {
      setActiveTab('transfer_requests');
    }

    // 支援 URL ?tab= 參數（優先級低於督導強制邏輯）
    if (!supervisorRole || adminRole) {
      const urlTab = new URLSearchParams(window.location.search).get('tab') as 'batch' | 'history' | 'transfer_requests' | null;
      if (urlTab === 'transfer_requests' && (adminRole || canConfirm)) {
        setActiveTab('transfer_requests');
      } else if (urlTab === 'batch' && (adminRole || canBatch)) {
        setActiveTab('batch');
      } else if (urlTab === 'history' && (adminRole || canBatch)) {
        setActiveTab('history');
      }
    }

    // 設定當前月份為預設篩選
    const now = new Date();
    const currentYearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    setHistoryYearMonth(currentYearMonth);

    if (canBatch) {
      loadEmployees();
      loadOrganizationPlacementOptions();
    }
    loadStores();
    loadTransferRequests();
    
    setLoading(false);
  };

  const loadTransferRequests = async () => {
    setTransferRequestsLoading(true);
    setTransferRequestsError(null);
    try {
      const res = await fetch('/api/store-transfer-requests');
      const result = await res.json();
      if (result.success) {
        setTransferRequests(result.data);
      } else {
        setTransferRequestsError(result.error || '載入失敗');
      }
    } catch (err: any) {
      setTransferRequestsError(err.message || '網路錯誤');
      console.error('Error loading transfer requests:', err);
    } finally {
      setTransferRequestsLoading(false);
    }
  };

  const handleCreateTransferRequest = async () => {
    if (!newTransfer.employee_code || !newTransfer.employee_name || !newTransfer.from_store_id || !newTransfer.to_store_id) {
      alert('請填寫所有必填欄位');
      return;
    }
    if (newTransfer.from_store_id === newTransfer.to_store_id) {
      alert('原任職門市與新任職門市不能相同');
      return;
    }
    try {
      const res = await fetch('/api/store-transfer-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newTransfer),
      });
      const result = await res.json();
      if (result.success) {
        alert('✅ 調店申請已送出，等待督導確認');
        setShowCreateTransferForm(false);
        setNewTransfer({ employee_code: '', employee_name: '', from_store_id: '', to_store_id: '', notes: '' });
        setTransferSearchTerm('');
        loadTransferRequests();
      } else {
        alert(`❌ ${result.error}`);
      }
    } catch (err: any) {
      alert(`❌ 送出失敗：${err.message}`);
    }
  };

  const handleConfirmTransfer = async (id: string) => {
    const date = confirmEffectiveDate[id];
    const dateError = getMovementDateError(date);
    if (dateError) { alert(dateError); return; }
    if (!date) {
      alert('請填入生效日期');
      return;
    }
    setConfirmingId(id);
    try {
      const res = await fetch(`/api/store-transfer-requests/${id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ effective_date: date }),
      });
      const result = await res.json();
      if (result.success) {
        alert(result.message);
        loadTransferRequests();
      } else {
        alert(`❌ ${result.error}`);
      }
    } catch (err: any) {
      alert(`❌ 確認失敗：${err.message}`);
    } finally {
      setConfirmingId(null);
    }
  };

  const handleRejectTransfer = async (id: string, employeeName: string) => {
    if (!confirm(`確定要拒絕 ${employeeName} 的調店申請嗎？`)) return;
    setRejectingId(id);
    try {
      const res = await fetch(`/api/store-transfer-requests/${id}/reject`, { method: 'POST' });
      const result = await res.json();
      if (result.success) {
        alert('已拒絕此調店申請');
        loadTransferRequests();
      } else {
        alert(`❌ ${result.error}`);
      }
    } catch (err: any) {
      alert(`❌ 操作失敗：${err.message}`);
    } finally {
      setRejectingId(null);
    }
  };

  const getFilteredTransferRequests = () => {
    if (transferStatusFilter === 'all') return transferRequests;
    return transferRequests.filter(r => r.status === transferStatusFilter);
  };

  const loadStores = async () => {
    const supabase = (await import('@/lib/supabase/client')).createClient();
    
    const { data } = await supabase
      .from('stores')
      .select('id, store_name, store_code')
      .eq('is_active', true)
      .order('store_code');

    if (data) {
      // 將 store_name 對應到 name 欄位以符合介面定義
      setStores(data.map(store => ({ id: store.id, name: store.store_name, store_code: store.store_code || '' })));
    }
  };

  const openTransferCorrection = (transfer: StoreTransferRequest) => {
    setCorrectingTransfer(transfer);
    setCorrectionDate(transfer.effective_date || '');
    setCorrectionReason('');
  };

  const handleCorrectTransferDate = async () => {
    if (!correctingTransfer || !correctionDate || !correctionReason.trim()) return;
    const dateError = getMovementDateError(correctionDate);
    if (dateError) { alert(dateError); return; }
    setCorrectionSaving(true);
    try {
      const res = await fetch(`/api/store-transfer-requests/${correctingTransfer.id}/effective-date`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ effective_date: correctionDate, reason: correctionReason.trim() }),
      });
      const result = await res.json();
      if (!res.ok || !result.success) {
        alert(`❌ ${result.error || '更正失敗'}`);
        return;
      }
      alert(result.message);
      setCorrectingTransfer(null);
      await loadTransferRequests();
    } catch (err: any) {
      alert(`❌ 更正失敗：${err.message}`);
    } finally {
      setCorrectionSaving(false);
    }
  };

  const loadOrganizationPlacementOptions = async () => {
    const supabase = (await import('@/lib/supabase/client')).createClient();

    const { data } = await supabase
      .from('organization_units')
      .select('id, code, name, type, parent_id, sort_order')
      .eq('status', 'active')
      .order('sort_order', { ascending: true })
      .order('code', { ascending: true });

    if (!data) return;

    const unitById = new Map<string, any>();
    const childrenByParent = new Map<string | null, any[]>();

    data.forEach((unit: any) => {
      unitById.set(unit.id, unit);
      const parentKey = unit.parent_id || null;
      childrenByParent.set(parentKey, [...(childrenByParent.get(parentKey) || []), unit]);
    });

    const hasHeadquarters = data.some((unit: any) => unit.type === 'headquarters');
    const isDescendantOfHeadquarters = (unit: any) => {
      let current = unit.parent_id ? unitById.get(unit.parent_id) : null;
      while (current) {
        if (current.type === 'headquarters') return true;
        current = current.parent_id ? unitById.get(current.parent_id) : null;
      }
      return false;
    };
    const buildPath = (unit: any) => {
      const names = [unit.name];
      let current = unit.parent_id ? unitById.get(unit.parent_id) : null;
      while (current) {
        names.unshift(current.name);
        current = current.parent_id ? unitById.get(current.parent_id) : null;
      }
      return names.join(' / ');
    };

    const leafUnits = data
      .filter((unit: any) => unit.type !== 'company')
      .filter((unit: any) => (childrenByParent.get(unit.id) || []).length === 0)
      .filter((unit: any) => !hasHeadquarters || isDescendantOfHeadquarters(unit))
      .map((unit: any) => ({
        id: unit.id,
        name: unit.name,
        code: unit.code,
        type: unit.type,
        parent_id: unit.parent_id || null,
        path: buildPath(unit),
      }));

    setOrganizationPlacementOptions(leafUnits);
  };

  const toOrganizationSelectionValue = (unitId: string) => `org:${unitId}`;

  const getWorkLocationLabel = (locationId: string) => {
    if (!locationId) return '';
    if (locationId.startsWith('org:')) {
      const orgUnitId = locationId.slice(4);
      const unit = organizationPlacementOptions.find(option => option.id === orgUnitId);
      return unit ? `${unit.code} ${unit.name}` : locationId;
    }
    const store = stores.find(s => s.id === locationId);
    return store ? `${store.store_code} ${store.name}` : locationId;
  };

  const renderOnboardingLocationOptions = () => (
    <>
      <option value="">請選擇門市或總部部門</option>
      <optgroup label="門市">
        {stores.map(store => (
          <option key={store.id} value={store.id}>{store.store_code} {store.name}</option>
        ))}
      </optgroup>
      {organizationPlacementOptions.length > 0 && (
        <optgroup label="總部最下層部門">
          {organizationPlacementOptions.map(unit => (
            <option key={unit.id} value={toOrganizationSelectionValue(unit.id)}>
              {unit.code} {unit.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  const loadEmployees = async () => {
    const supabase = (await import('@/lib/supabase/client')).createClient();
    
    // 載入所有員工（包含離職員工）
    const { data } = await supabase
      .from('store_employees')
      .select('employee_code, employee_name, position, current_position, store_id, is_pharmacist')
      .order('employee_code');

    if (data) {
      setEmployees(data);
    }
  };

  const loadMovementHistory = async (
    yearMonth: string = historyYearMonth,
    movementType: string = historyMovementType,
    page: number = historyPage,
    pageSize: number = historyPageSize
  ) => {
    setHistoryLoading(true);
    const supabase = (await import('@/lib/supabase/client')).createClient();

    let query = supabase
      .from('employee_movement_history')
      .select(`
        *,
        stores:store_id (
          store_name
        )
      `, { count: 'exact' })
      .order('movement_date', { ascending: true })
      .order('created_at', { ascending: true });

    if (yearMonth) {
      query = query
        .gte('movement_date', `${yearMonth}-01`)
        .lt('movement_date', getNextYearMonth(yearMonth));
    }

    if (movementType !== 'all') {
      query = query.eq('movement_type', movementType);
    }

    const safePage = Math.max(page, 1);
    const safePageSize = Math.max(pageSize, 1);
    const from = (safePage - 1) * safePageSize;
    const to = from + safePageSize - 1;

    const { data, error, count } = await query.range(from, to);

    if (error) {
      console.error('Error loading movement history:', error);
      setHistoryLoading(false);
      return;
    }

    if (data) {
      const formattedData = data.map(item => ({
        ...item,
        store_name: item.stores?.store_name || '-'
      }));
      setMovementHistory(formattedData as any);
      setFilteredHistory(formattedData as any);
      setHistoryTotalCount(count || 0);
    }
    setHistoryLoading(false);
  };

  const getNextYearMonth = (yearMonth: string) => {
    const [year, month] = yearMonth.split('-').map(Number);
    if (!year || !month) return `${yearMonth}-32`;
    const date = new Date(year, month, 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`;
  };

  useEffect(() => {
    if (loading || !canAccessBatchMovements) return;
    loadMovementHistory(historyYearMonth, historyMovementType, historyPage, historyPageSize);
  }, [historyYearMonth, historyMovementType, historyPage, historyPageSize, loading, canAccessBatchMovements]);

  const historyTotalPages = Math.max(Math.ceil(historyTotalCount / historyPageSize), 1);
  const historyRangeStart = historyTotalCount === 0 ? 0 : (historyPage - 1) * historyPageSize + 1;
  const historyRangeEnd = Math.min(historyPage * historyPageSize, historyTotalCount);

  const handleDeleteMovement = async (record: MovementHistory) => {
    const typeLabel = getMovementTypeLabel(record.movement_type, record.new_value);
    const confirmMessage = `確定要刪除此異動記錄嗎？\n\n` +
      `員工：${record.employee_name} (${record.employee_code})\n` +
      `類型：${typeLabel}\n` +
      `日期：${record.movement_date}\n\n` +
      `⚠️ 此操作無法復原！\n` +
      `⚠️ 刪除後不會自動回復員工狀態，請手動調整。`;

    if (!confirm(confirmMessage)) {
      return;
    }

    setDeletingId(record.id);
    try {
      const response = await fetch(`/api/employee-movements/${record.id}`, {
        method: 'DELETE'
      });

      const result = await response.json();

      if (result.success) {
        alert(`✅ ${result.message}`);
        // 從列表中移除已刪除的記錄
        setMovementHistory(movementHistory.filter(m => m.id !== record.id));
        setFilteredHistory(filteredHistory.filter(m => m.id !== record.id));
      } else {
        alert(`❌ 刪除失敗: ${result.error}`);
      }
    } catch (error: any) {
      console.error('Error deleting movement:', error);
      alert(`❌ 刪除失敗: ${error.message || '未知錯誤'}`);
    } finally {
      setDeletingId(null);
    }
  };

  const getPromotionLevelFromRecord = (record: MovementHistory) => {
    return getPromotionLevelFromNotes(record.notes) || '';
  };

  const getEditableNotes = (record: MovementHistory) => {
    return String(record.notes || '')
      .split('；')
      .map(part => part.trim())
      .filter(part => part && !/^(行政階級|新人等級)[:：]/.test(part))
      .join('；');
  };

  const openEditMovement = (record: MovementHistory) => {
    setEditingId(record.id);
    setEditMovement({
      employee_name: record.employee_name || '',
      movement_date: record.movement_date || '',
      new_value: record.new_value || '',
      newbie_level: getPromotionLevelFromRecord(record),
      notes: getEditableNotes(record),
      onboarding_is_pharmacist: Boolean(record.onboarding_is_pharmacist),
    });
  };

  const closeEditMovement = () => {
    setEditingId(null);
    setEditMovement({
      employee_name: '',
      movement_date: '',
      new_value: '',
      newbie_level: '',
      notes: '',
      onboarding_is_pharmacist: false,
    });
  };

  const handleUpdateMovement = async () => {
    const record = movementHistory.find(m => m.id === editingId);
    if (!record) return;

    if (!editMovement.employee_name.trim()) {
      alert('請填寫姓名');
      return;
    }

    if (getMovementDateError(editMovement.movement_date)) {
      alert(getMovementDateError(editMovement.movement_date)!);
      return;
    }

    if (record.movement_type === 'promotion' && !editMovement.new_value.trim()) {
      alert('升職異動必須填寫新職位');
      return;
    }

    if (record.movement_type === 'promotion' && editMovement.new_value === '新人' && !editMovement.newbie_level) {
      alert('升職為新人時必須選擇新人等級');
      return;
    }

    if (record.movement_type === 'promotion' && editMovement.new_value === '行政' && !editMovement.newbie_level) {
      alert('升職為行政時必須選擇行政階級');
      return;
    }

    const confirmMessage = `確定要更新這筆人員異動嗎？\n\n` +
      `員工：${record.employee_code} ${editMovement.employee_name}\n` +
      `生效日期：${editMovement.movement_date}\n\n` +
      (record.movement_type === 'promotion'
        ? '升職異動更新後，系統會從受影響月份開始重算後續每月人員狀態的職位。'
        : record.movement_type === 'acting_manager'
          ? '代理異動更新後，系統會同步重算受影響月份的代理店長標記，不變更正式職位。'
        : '姓名或生效日期更新後，系統會同步受影響月份後的月度姓名。');

    if (!confirm(confirmMessage)) {
      return;
    }

    setSaving(true);
    try {
      const response = await fetch(`/api/employee-movements/${record.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editMovement),
      });

      const result = await response.json();
      if (result.success) {
        alert(`✅ ${result.message || '已更新人員異動記錄'}`);
        closeEditMovement();
        await loadMovementHistory();
      } else {
        alert(`❌ 編輯失敗：${result.error}`);
      }
    } catch (error: any) {
      console.error('Error updating movement:', error);
      alert(`❌ 編輯失敗：${error.message || '未知錯誤'}`);
    } finally {
      setSaving(false);
    }
  };

  const addRow = () => {
    setMovements([...movements, { employee_code: '', employee_name: '', store_id: '', movement_type: '', onboarding_is_pharmacist: false, birthday: '', position: '', newbie_level: '', effective_date: '', notes: '', from_store_id: '', to_store_id: '' }]);
  };

  const removeRow = (index: number) => {
    if (movements.length === 1) {
      alert('至少需要保留一列');
      return;
    }
    setMovements(movements.filter((_, i) => i !== index));
  };

  const updateRow = (index: number, field: keyof MovementInput, value: string | boolean) => {
    const updated = [...movements];
    updated[index] = { ...updated[index], [field]: value };
    
    // 員編自動轉大寫
    if (field === 'employee_code') {
      const code = typeof value === 'string' ? value.toUpperCase() : '';
      updated[index].employee_code = code;
      setSearchTerm({ ...searchTerm, [index]: code });
      setShowDropdown({ ...showDropdown, [index]: true });
    }

    // 選擇調店類型時，自動將當前任職門市帶入原任職門市，並清空任職門市
    if (field === 'movement_type' && value === 'store_transfer') {
      if (updated[index].store_id) {
        updated[index].from_store_id = updated[index].store_id;
      }
      updated[index].store_id = ''; // 調店不需要填任職門市
    }
    if (field === 'movement_type' && value === 'acting_manager') {
      updated[index].position = '代理店長';
      updated[index].newbie_level = '';
    } else if (field === 'movement_type' && updated[index].position === '代理店長') {
      updated[index].position = '';
      updated[index].newbie_level = '';
    }
    // 只有入職需要「是否為藥師」，切到其他異動型態時重設
    if (field === 'movement_type' && value !== 'onboarding') {
      updated[index].onboarding_is_pharmacist = false;
      updated[index].birthday = '';
    }
    // 切換離開調店類型時，清空調店欄位
    if (field === 'movement_type' && value !== 'store_transfer') {
      updated[index].from_store_id = '';
      updated[index].to_store_id = '';
    }
    // 調店選擇新任職門市時，自動帶入 store_id
    if (field === 'to_store_id' && updated[index].movement_type === 'store_transfer') {
      updated[index].store_id = typeof value === 'string' ? value : '';
    }
    // 行政職位用月度資料既有的 newbie_level 表示過階/未過階
    if (field === 'position' && typeof value === 'string' && value in ADMIN_PROMOTION_LEVEL) {
      updated[index].newbie_level = ADMIN_PROMOTION_LEVEL[value];
    }
    // 升職結束新人/行政時，清空階級
    if (field === 'position' && value !== '新人' && !(typeof value === 'string' && value in ADMIN_PROMOTION_LEVEL)) {
      updated[index].newbie_level = '';
    }
    
    setMovements(updated);
  };

  const selectEmployee = (index: number, employee: Employee) => {
    const updated = [...movements];
    updated[index].employee_code = employee.employee_code;
    updated[index].employee_name = employee.employee_name;
    updated[index].store_id = employee.store_id; // 自動帶入員工所屬門市
    updated[index].onboarding_is_pharmacist = Boolean(employee.is_pharmacist);
    // 調店時自動帶入原任職門市
    if (updated[index].movement_type === 'store_transfer') {
      updated[index].from_store_id = employee.store_id;
    }
    setMovements(updated);
    setShowDropdown({ ...showDropdown, [index]: false });
    setSearchTerm({ ...searchTerm, [index]: '' });
  };

  const getFilteredEmployees = (index: number) => {
    const term = searchTerm[index] || movements[index].employee_code;
    if (!term) return [];
    
    return employees.filter(emp => 
      emp.employee_code.toUpperCase().includes(term.toUpperCase()) ||
      emp.employee_name.includes(term)
    ).slice(0, 10);
  };

  const handleSave = async () => {
    for (const [index, movement] of Array.from(movements.entries())) {
      const error = getMovementDateError(movement.effective_date);
      if (error) { alert(`第 ${index + 1} 列：${error}`); return; }
    }
    // 驗證資料
    const emptyFields = movements.filter(m => {
      if (!m.employee_code.trim() || !m.employee_name.trim() || !m.movement_type || !m.effective_date) {
        return true;
      }
      // 調店不需要填任職門市（由原/新任職門市帶入），其他類型必填
      if (m.movement_type !== 'store_transfer' && !m.store_id) {
        return true;
      }
      // 如果是升職，必須填寫職位
      if (m.movement_type === 'promotion' && !m.position) {
        return true;
      }
      // 如果是升職為新人，必須填寫新人等級；行政等級由職位選項自動帶入
      if (m.movement_type === 'promotion' && m.position === '新人' && !m.newbie_level) {
        return true;
      }
      if (m.movement_type === 'acting_manager' && m.position !== '代理店長') {
        return true;
      }
      // 如果是調店，必須填寫原任職門市和新任職門市
      if (m.movement_type === 'store_transfer' && (!m.from_store_id || !m.to_store_id)) {
        return true;
      }
      // 如果是入職，必須填生日
      if (m.movement_type === 'onboarding' && !m.birthday) {
        return true;
      }
      return false;
    });

    if (emptyFields.length > 0) {
      alert('請填寫所有必填欄位（員編、姓名、任職門市、異動類型、生效日期；入職需填生日；升職需填職位；代理需選代理店長；升職為新人需填新人等級；調店需填原任職/新任職門市）');
      return;
    }

    if (movements.some(movement => movement.employee_code.toUpperCase().startsWith('EXAMPLE-'))) {
      alert('請先將範例員編 EXAMPLE-xx 替換為實際員編，再儲存異動。');
      return;
    }

    if (!confirm(`確定要建立 ${movements.length} 筆異動記錄嗎？\n\n異動將自動更新員工狀態。`)) {
      return;
    }

    setSaving(true);
    try {
      const response = await fetch('/api/employee-movements/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ movements })
      });

      const result = await response.json();

      if (result.success) {
        alert(`✅ ${result.message || `成功建立 ${result.created} 筆異動記錄！`}`);
        // 重置表單
        setMovements([{ employee_code: '', employee_name: '', store_id: '', movement_type: '', onboarding_is_pharmacist: false, birthday: '', position: '', newbie_level: '', effective_date: '', notes: '', from_store_id: '', to_store_id: '' }]);
        // 重新載入歷史記錄
        loadMovementHistory();
      } else {
        alert(`❌ 錯誤：${result.error}`);
      }
    } catch (error: any) {
      console.error('Error saving movements:', error);
      alert(`❌ 儲存失敗：${error.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleExcelImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = new Uint8Array(event.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array', cellDates: false });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const jsonData = XLSX.utils.sheet_to_json<any>(sheet, { raw: true });

        // 日期正規化：支援 Excel 日期序號、YYYY/MM/DD、YYYY-MM-DD、MM/DD/YYYY 等格式 → YYYY-MM-DD
        const normalizeDate = (raw: any): string => {
          if (!raw && raw !== 0) return '';
          // Excel 日期序號（數字）
          if (typeof raw === 'number') {
            const date = new Date(Math.round((raw - 25569) * 86400 * 1000));
            const y = date.getUTCFullYear();
            const m = String(date.getUTCMonth() + 1).padStart(2, '0');
            const d = String(date.getUTCDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
          }
          const str = raw.toString().trim();
          if (!str) return '';
          // YYYY/MM/DD 或 YYYY-MM-DD
          const isoMatch = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
          if (isoMatch) {
            return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
          }
          const monthFirstMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
          if (monthFirstMatch) {
            return `${monthFirstMatch[3]}-${monthFirstMatch[1].padStart(2, '0')}-${monthFirstMatch[2].padStart(2, '0')}`;
          }
          return str;
        };

        // 中文異動類型 → 英文 value 對照表
        const movementTypeLabelMap: Record<string, string> = {
          '入職': 'onboarding',
          '升職': 'promotion',
          '留職停薪': 'leave_without_pay',
          '復職': 'return_to_work',
          '過試用期': 'pass_probation',
          '離職': 'resignation',
          '調店': 'store_transfer',
          '代理': 'acting_manager',
        };

        const normalizeStoreCode = (raw: string) => {
          const code = raw.trim().toUpperCase();
          return code.replace(/^(.*\d)[A-Z]+$/, '$1');
        };

        const findStoreCandidates = (raw: any) => {
          const value = String(raw || '').trim();
          if (!value) return [];
          const exactMatches = stores.filter(store => {
            const code = String(store.store_code || '').trim();
            return value === store.id || value === store.name || value === code || (!!code && value.startsWith(`${code} `));
          });
          if (exactMatches.length > 0) return exactMatches;

          const inputCode = value.split(/\s+/, 1)[0];
          const normalizedInputCode = normalizeStoreCode(inputCode);
          const codeMatches = stores.filter(store => {
            const code = String(store.store_code || '').trim();
            const normalizedCode = normalizeStoreCode(code);
            const normalizedCodeMatches = normalizedInputCode === normalizedCode;
            const numericCodeMatches = /^\d+$/.test(normalizedInputCode) && /^\d+$/.test(normalizedCode) && Number(normalizedInputCode) === Number(normalizedCode);
            return normalizedCodeMatches || numericCodeMatches;
          });
          if (codeMatches.length > 0) return codeMatches;

          const hrStoreMatch = value.match(/^(\d{3,4})(.+)$/);
          if (!hrStoreMatch) return [];
          const paddedCode = hrStoreMatch[1].padStart(4, '0');
          const nameHint = hrStoreMatch[2].trim().toLowerCase().replace(/(門市|分店|店)$/, '').replace(/\s+/g, '');
          if (!nameHint) return [];
          return stores.filter(store => {
            const normalizedCode = normalizeStoreCode(String(store.store_code || ''));
            const storeName = String(store.name || '').trim().toLowerCase().replace(/(門市|分店|店)$/, '').replace(/\s+/g, '');
            return !!storeName && normalizedCode === paddedCode && (storeName.includes(nameHint) || nameHint.includes(storeName));
          });
        };

        const findStoreByInput = (raw: any) => {
          const candidates = findStoreCandidates(raw);
          return candidates.length === 1 ? candidates[0] : undefined;
        };

        const getAmbiguousStoreMessage = (raw: any) => {
          const candidates = findStoreCandidates(raw);
          if (candidates.length < 2) return '';
          return `門市代號「${String(raw).trim()}」同時符合 ${candidates.map(store => `${store.store_code} ${store.name}`).join('、')}，請填完整門市代號。`;
        };

        const normalizeEmployeeCode = (raw: any) => {
          const value = String(raw ?? '').trim().toUpperCase();
          if (/^\d{4}$/.test(value)) return `FK${value}`;
          if (/^\d{5}$/.test(value)) return `FKF${value}`;
          return value;
        };

        const findOrganizationByInput = (raw: any) => {
          const value = String(raw || '').trim();
          if (!value) return undefined;
          const organizationId = value.startsWith('org:') ? value.slice(4) : value;
          return organizationPlacementOptions.find(unit => {
            const code = String(unit.code || '').trim();
            return unit.id === organizationId ||
              value === unit.name ||
              value === code ||
              (!!code && value.startsWith(`${code} `));
          });
        };

        const resolveStoreLocation = (raw: any) => {
          const value = String(raw || '').trim();
          if (!value) return '';
          if (value.startsWith('org:')) return value;
          const store = findStoreByInput(value);
          if (store) return store.id;
          const organization = findOrganizationByInput(value);
          return organization ? toOrganizationSelectionValue(organization.id) : value;
        };

        const resolveTransferStoreId = (raw: any) => {
          const value = String(raw || '').trim();
          return findStoreByInput(value)?.id || value;
        };

        const isValidDate = (value: string) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
          const parsed = new Date(`${value}T00:00:00Z`);
          return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
        };

        const isKnownLocation = (value: string) =>
          stores.some(store => store.id === value) ||
          (value.startsWith('org:') && organizationPlacementOptions.some(unit => `org:${unit.id}` === value));

        const imported = jsonData.map((row: any) => {
          // 異動類型：支援中文標籤或英文 value
          const rawMovementType = (row['異動類型'] || row['movement_type'] || '').toString().trim();
          const importedPosition = (row['升任後職位'] || row['職位'] || row['position'] || '').toString();
          const resolvedMovementType = movementTypeLabelMap[rawMovementType] || rawMovementType;
          const movement_type = (
            (resolvedMovementType === 'promotion' || resolvedMovementType === '升職') && importedPosition === '代理店長'
              ? 'acting_manager'
              : resolvedMovementType
          ) as MovementType | '';

          // 任職門市：支援門市代號、總部部門代碼或 UUID，優先用代號對應
          const rawStoreCode = row['任職門市ID'] ?? row['任職門市'] ?? row['store_id'] ?? '';
          const store_id = resolveStoreLocation(rawStoreCode);

          // 模糊查找生日欄位：只要 key 包含「生日」或「出生年月日」即命中（容忍全形斜線/空格差異）
          const birthdayKey = Object.keys(row).find(k => k.includes('生日') || k.includes('出生年月日'));
          const rawBirthday = birthdayKey ? row[birthdayKey] : (row['birthday'] ?? '');

          return {
            employee_code: normalizeEmployeeCode(row['員編'] ?? row['employee_code'] ?? ''),
            employee_name: (row['姓名'] || row['employee_name'] || '').toString(),
            store_id,
            movement_type,
            onboarding_is_pharmacist: String(row['是否為藥師'] || row['onboarding_is_pharmacist'] || '').toLowerCase() === 'true' || String(row['是否為藥師'] || '').includes('是'),
            birthday: normalizeDate(rawBirthday),
            position: importedPosition,
            newbie_level: (row['升任後新人/行政等級'] || row['新人/行政等級'] || row['新人等級'] || row['newbie_level'] || '').toString(),
            effective_date: normalizeDate(row['生效日期'] ?? row['effective_date'] ?? ''),
            notes: (row['備註'] || row['notes'] || '').toString(),
            from_store_id: resolveTransferStoreId(row['原任職門市ID'] ?? row['原任職門市'] ?? row['from_store_id'] ?? ''),
            to_store_id: resolveTransferStoreId(row['新任職門市ID'] ?? row['新任職門市'] ?? row['to_store_id'] ?? ''),
          };
        });

        const importErrors: string[] = [];
        imported.forEach((movement, index) => {
          const rowNumber = index + 2;
          if (!movement.employee_code || !movement.employee_name || !movement.movement_type || !movement.effective_date) {
            importErrors.push(`第 ${rowNumber} 列：員編、姓名、異動類型、生效日期不可空白`);
            return;
          }
          if (!MOVEMENT_TYPES.some(type => type.value === movement.movement_type)) {
            importErrors.push(`第 ${rowNumber} 列：無法辨識異動類型「${movement.movement_type}」`);
          }
          if (getMovementDateError(movement.effective_date)) {
            importErrors.push(`第 ${rowNumber} 列：${getMovementDateError(movement.effective_date)}`);
          }
          const row = jsonData[index];
          if (movement.movement_type !== 'store_transfer' && !movement.store_id) {
            importErrors.push(`第 ${rowNumber} 列：請填任職門市或總部部門`);
          } else if (movement.movement_type !== 'store_transfer' && !isKnownLocation(movement.store_id)) {
            const rawLocation = row['任職門市ID'] ?? row['任職門市'] ?? row['store_id'] ?? '';
            const ambiguity = getAmbiguousStoreMessage(rawLocation);
            importErrors.push(`第 ${rowNumber} 列：${ambiguity || `找不到任職門市或總部部門「${movement.store_id}」`}`);
          }
          if (movement.movement_type === 'promotion' && !movement.position) {
            importErrors.push(`第 ${rowNumber} 列：升職請填職位`);
          }
          if (movement.movement_type === 'acting_manager' && movement.position !== '代理店長') {
            importErrors.push(`第 ${rowNumber} 列：代理異動的職位必須選「代理店長」`);
          }
          if (movement.movement_type === 'promotion' && movement.position === '新人' && !movement.newbie_level) {
            importErrors.push(`第 ${rowNumber} 列：新人升職請填新人等級`);
          }
          if (movement.movement_type === 'onboarding' && !movement.birthday) {
            importErrors.push(`第 ${rowNumber} 列：入職請填生日`);
          } else if (movement.movement_type === 'onboarding' && !isValidDate(movement.birthday)) {
            importErrors.push(`第 ${rowNumber} 列：生日格式無法辨識`);
          }
          if (movement.movement_type === 'store_transfer' && (!movement.from_store_id || !movement.to_store_id)) {
            importErrors.push(`第 ${rowNumber} 列：調店請填原任職與新任職門市`);
          }
          if (movement.movement_type === 'store_transfer' && movement.from_store_id && !stores.some(store => store.id === movement.from_store_id)) {
            const rawFromStore = row['原任職門市ID'] ?? row['原任職門市'] ?? row['from_store_id'] ?? '';
            const ambiguity = getAmbiguousStoreMessage(rawFromStore);
            importErrors.push(`第 ${rowNumber} 列：${ambiguity || `找不到原任職門市「${movement.from_store_id}」`}`);
          }
          if (movement.movement_type === 'store_transfer' && movement.to_store_id && !stores.some(store => store.id === movement.to_store_id)) {
            const rawToStore = row['新任職門市ID'] ?? row['新任職門市'] ?? row['to_store_id'] ?? '';
            const ambiguity = getAmbiguousStoreMessage(rawToStore);
            importErrors.push(`第 ${rowNumber} 列：${ambiguity || `找不到新任職門市「${movement.to_store_id}」`}`);
          }
          if (movement.movement_type === 'store_transfer' && movement.from_store_id === movement.to_store_id) {
            importErrors.push(`第 ${rowNumber} 列：調店的原任職與新任職門市不可相同`);
          }
        });

        if (importErrors.length > 0) {
          alert(`匯入資料有 ${importErrors.length} 項需要修正，尚未載入：\n${importErrors.slice(0, 8).join('\n')}${importErrors.length > 8 ? '\n…' : ''}`);
          return;
        }

        setMovements(imported);
        alert(`✅ 成功匯入 ${imported.length} 筆資料`);
      } catch (error) {
        console.error('Error importing Excel:', error);
        alert('❌ 匯入失敗，請確認檔案格式正確');
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const handleExcelExport = () => {
    const exportData = movements.map(m => {
      const movementTypeLabel = getMovementTypeLabel(m.movement_type, m.position);
      const storeName = getWorkLocationLabel(m.store_id);
      const fromStoreName = stores.find(s => s.id === m.from_store_id)?.name || '';
      const toStoreName = stores.find(s => s.id === m.to_store_id)?.name || '';
      return {
        '員編': m.employee_code,
        '姓名': m.employee_name,
        '異動類型': movementTypeLabel,
        '任職門市': storeName,
        '是否為藥師': m.movement_type === 'onboarding' ? (m.onboarding_is_pharmacist ? '是' : '否') : '',
        '生日': m.movement_type === 'onboarding' ? m.birthday : '',
        '升任後職位': m.position,
        '升任後新人/行政等級': m.movement_type === 'promotion' && (m.position === '新人' || m.position in ADMIN_PROMOTION_LEVEL) ? m.newbie_level : '',
        '原任職門市': m.movement_type === 'store_transfer' ? fromStoreName : '',
        '新任職門市': m.movement_type === 'store_transfer' ? toStoreName : '',
        '生效日期': m.effective_date,
        '備註': m.notes
      };
    });

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '人員異動資料');
    XLSX.writeFile(wb, `人員異動管理_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const handleDownloadImportTemplate = () => {
    const sampleStoreCode = stores[0]?.store_code || '0058';
    const secondStoreCode = stores.find(store => store.store_code !== sampleStoreCode)?.store_code || '0060';
    const today = new Date();
    const sampleEffectiveDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const makeTemplateRow = (
      employeeCode: string,
      employeeName: string,
      movementType: string,
      extra: Record<string, string> = {}
    ) => ({
      '員編': employeeCode,
      '姓名': employeeName,
      '異動類型': movementType,
      '任職門市ID': movementType === '調店' ? '' : sampleStoreCode,
      '是否為藥師': '',
      '生日': '',
      '升任後職位': '',
      '升任後新人/行政等級': '',
      '原任職門市ID': '',
      '新任職門市ID': '',
      '生效日期': sampleEffectiveDate,
      '備註': '',
      ...extra,
    });
    const templateRows = [
      makeTemplateRow('EXAMPLE-01', '王小明', '入職', {
        '是否為藥師': '否',
        '生日': '1990-01-15',
        '備註': '入職範例；請填生日與藥師身分',
      }),
      makeTemplateRow('EXAMPLE-02', '陳美華', '升職', {
        '升任後職位': '副店長',
        '備註': '一般職位升遷範例',
      }),
      makeTemplateRow('EXAMPLE-03', '林大仁', '升職', {
        '升任後職位': '新人',
        '升任後新人/行政等級': '一階新人',
        '備註': '同日同時通過一階與二階的第一筆記錄',
      }),
      makeTemplateRow('EXAMPLE-03', '林大仁', '升職', {
        '升任後職位': '新人',
        '升任後新人/行政等級': '二階新人',
        '備註': '同日同時通過一階與二階的第二筆記錄',
      }),
      makeTemplateRow('EXAMPLE-04', '李俊豪', '升職', {
        '升任後職位': '行政(過階)',
        '升任後新人/行政等級': '過階行政',
        '備註': '行政入職為未過階；通過考核後升任行政(過階)',
      }),
      makeTemplateRow('EXAMPLE-05', '王俊豪', '代理', {
        '升任後職位': '代理店長',
        '備註': '代理店長為暫代職務，不變更正式職稱',
      }),
      makeTemplateRow('EXAMPLE-06', '黃心怡', '留職停薪', {
        '備註': '留職停薪範例',
      }),
      makeTemplateRow('EXAMPLE-07', '吳承恩', '復職', {
        '備註': '復職範例',
      }),
      makeTemplateRow('EXAMPLE-08', '周佳蓉', '過試用期', {
        '備註': '通過試用期範例',
      }),
      makeTemplateRow('EXAMPLE-09', '鄭文傑', '離職', {
        '備註': '離職範例',
      }),
      makeTemplateRow('EXAMPLE-10', '蔡佩珊', '調店', {
        '原任職門市ID': sampleStoreCode,
        '新任職門市ID': secondStoreCode,
        '備註': '調店範例；需選不同門市',
      }),
    ];

    const instructions = [
      { '欄位': '使用提醒', '是否必填': '匯入前', '說明': '請將 EXAMPLE-xx 員編及姓名換成實際資料，確認生效日期與門市後再儲存；系統會阻止直接儲存範例員編。' },
      { '欄位': '員編', '是否必填': '必填', '說明': '員工編號，匯入時會自動轉大寫。' },
      { '欄位': '姓名', '是否必填': '必填', '說明': '員工姓名。' },
      { '欄位': '異動類型', '是否必填': '必填', '說明': '可填：入職、升職、代理、留職停薪、復職、過試用期、離職、調店。' },
      { '欄位': '生效日期', '是否必填': '必填', '說明': '請使用四位數西元年（例如 2026，不可填民國 115）；支援 YYYY-MM-DD、YYYY/MM/DD、MM/DD/YYYY 或 Excel 日期。' },
      { '欄位': '任職門市ID', '是否必填': '除調店外必填', '說明': '可填門市代號、門市名稱或 UUID；總部人員可填組織單位代碼、名稱或 UUID。' },
      { '欄位': '是否為藥師', '是否必填': '入職建議填寫', '說明': '可填 是/否 或 TRUE/FALSE。' },
      { '欄位': '生日', '是否必填': '入職必填', '說明': '必須為 YYYY-MM-DD，例如 1990-01-15。' },
      { '欄位': '升任後職位', '是否必填': '升職必填；代理必填', '說明': `升職填寫生效後的正式職位；行政入職即為未過階行政，不需另建升職紀錄，通過考核升為行政(過階)時才建立升職紀錄。代理異動請填「代理店長」，不會變更正式職位。升職選項：${PROMOTION_POSITION_OPTIONS.join('、')}。舊檔仍可使用「職位」欄名。` },
      { '欄位': '升任後新人/行政等級', '是否必填': '升職為新人或行政時必填', '說明': `填寫生效後的目標等級，不是原等級。新人可填：${NEWBIE_LEVEL_OPTIONS.map(option => option.value).join('、')}；行政入職後為未過階，通過考核升職時填「過階行政」。匯入舊檔仍可使用「新人/行政等級」欄名。` },
      { '欄位': '原任職門市ID', '是否必填': '調店必填', '說明': '可填門市代號、門市名稱或 UUID。' },
      { '欄位': '新任職門市ID', '是否必填': '調店必填', '說明': '可填門市代號、門市名稱或 UUID，且不可與原任職門市相同。' },
      { '欄位': '備註', '是否必填': '選填', '說明': '補充說明。' }
    ];

    const ws = XLSX.utils.json_to_sheet(templateRows);
    const instructionSheet = XLSX.utils.json_to_sheet(instructions);
    ws['!cols'] = [
      { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 14 },
      { wch: 16 }, { wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 14 }, { wch: 24 }
    ];
    instructionSheet['!cols'] = [{ wch: 18 }, { wch: 18 }, { wch: 80 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '匯入範例');
    XLSX.utils.book_append_sheet(wb, instructionSheet, '欄位說明');
    XLSX.writeFile(wb, `人員異動匯入範例_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">載入中...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6 lg:p-8">
      <div className="w-full">
        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-4xl font-bold text-gray-900 mb-2 flex items-center gap-3">
              <TrendingUp className="text-emerald-600" size={40} />
              人員異動管理
            </h1>
            <p className="text-gray-600">批次管理員工異動，自動更新員工狀態</p>
          </div>
        </div>

        {/* TAB 切換 */}
        <div className="bg-white rounded-lg shadow-sm mb-6">
          <div className="border-b border-gray-200">
            <div className="flex">
              {(isAdmin || canCreateTransfer) && (
                <button
                  onClick={() => setActiveTab('batch')}
                  className={`px-6 py-3 text-sm font-medium transition-colors ${
                    activeTab === 'batch'
                      ? 'border-b-2 border-emerald-600 text-emerald-600'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  批次輸入異動
                </button>
              )}
              {(isAdmin || canCreateTransfer) && (
                <button
                  onClick={() => setActiveTab('history')}
                  className={`px-6 py-3 text-sm font-medium transition-colors ${
                    activeTab === 'history'
                      ? 'border-b-2 border-emerald-600 text-emerald-600'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  查看歷史記錄
                </button>
              )}
              <button
                onClick={() => setActiveTab('transfer_requests')}
                className={`px-6 py-3 text-sm font-medium transition-colors flex items-center gap-1.5 ${
                  activeTab === 'transfer_requests'
                    ? 'border-b-2 border-cyan-600 text-cyan-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <ArrowRightLeft size={15} />
                調店登記確認
                {transferRequests.filter(r => r.status === 'pending').length > 0 && (
                  <span className="ml-1 bg-red-500 text-white text-xs rounded-full px-1.5 py-0.5 min-w-[18px] text-center">
                    {transferRequests.filter(r => r.status === 'pending').length}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* 批次輸入 TAB */}
        {activeTab === 'batch' && (
          <div>
        {/* 批次輸入區 */}
        <div className="bg-white rounded-lg shadow-lg p-6">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-semibold text-gray-900">批次輸入異動</h2>
            <div className="flex items-center gap-2">
              <label className="px-3 py-2 bg-blue-100 text-blue-700 rounded-lg hover:bg-blue-200 transition-colors cursor-pointer text-sm font-medium">
                <Upload size={16} className="inline mr-1" />
                匯入 Excel
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={handleExcelImport}
                  className="hidden"
                />
              </label>
              <button
                type="button"
                onClick={handleDownloadImportTemplate}
                className="px-3 py-2 bg-indigo-100 text-indigo-700 rounded-lg hover:bg-indigo-200 transition-colors text-sm font-medium"
              >
                <Download size={16} className="inline mr-1" />
                下載匯入範例
              </button>
              <button
                onClick={handleExcelExport}
                className="px-3 py-2 bg-green-100 text-green-700 rounded-lg hover:bg-green-200 transition-colors text-sm font-medium"
              >
                <Download size={16} className="inline mr-1" />
                匯出 Excel
              </button>
              <button
                onClick={addRow}
                className="px-3 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors text-sm font-medium"
              >
                <Plus size={16} className="inline mr-1" />
                新增列
              </button>
            </div>
          </div>

          <div className="overflow-visible">
            <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="bg-gray-50">
                  <th className="border border-gray-300 px-3 py-2 text-left text-sm font-semibold text-gray-700 w-40">
                    員編 <span className="text-red-500">*</span>
                  </th>
                  <th className="border border-gray-300 px-3 py-2 text-left text-sm font-semibold text-gray-700 w-28">
                    姓名 <span className="text-red-500">*</span>
                  </th>
                  <th className="border border-gray-300 px-3 py-2 text-left text-sm font-semibold text-gray-700 w-36">
                    異動類型 <span className="text-red-500">*</span>
                  </th>
                  <th className="border border-gray-300 px-3 py-2 text-left text-sm font-semibold text-gray-700 w-44">
                    任職門市 <span className="text-red-500">*</span>
                  </th>
                  <th className="border border-gray-300 px-3 py-2 text-left text-sm font-semibold text-gray-700 w-36">
                    職稱／暫代職務資訊
                  </th>
                  <th className="border border-gray-300 px-3 py-2 text-left text-sm font-semibold text-gray-700 w-36">
                    生效日期 <span className="text-red-500">*</span>
                  </th>
                  <th className="border border-gray-300 px-3 py-2 text-left text-sm font-semibold text-gray-700">
                    備註
                  </th>
                  <th className="border border-gray-300 px-3 py-2 text-center text-sm font-semibold text-gray-700 w-20">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {movements.map((movement, index) => (
                  <tr key={index} className="hover:bg-gray-50">
                    <td className="border border-gray-300 px-2 py-1 relative overflow-visible">
                      <div className="relative">
                      <input
                        type="text"
                        value={movement.employee_code}
                        onChange={(e) => updateRow(index, 'employee_code', e.target.value)}
                        onFocus={(e) => {
                          setShowDropdown({ ...showDropdown, [index]: true });
                          const rect = e.target.getBoundingClientRect();
                          (e.target as any).dropdownTop = rect.bottom + window.scrollY;
                          (e.target as any).dropdownLeft = rect.left + window.scrollX;
                        }}
                        onBlur={() => setTimeout(() => setShowDropdown({ ...showDropdown, [index]: false }), 200)}
                        className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                        placeholder="FK1234"
                        id={`employee-code-${index}`}
                      />
                      {showDropdown[index] && getFilteredEmployees(index).length > 0 && (() => {
                        const input = document.getElementById(`employee-code-${index}`);
                        const rect = input?.getBoundingClientRect();
                        return (
                        <div 
                          className="fixed z-[9999] min-w-[400px] bg-white border-2 border-blue-500 rounded-lg shadow-2xl max-h-72 overflow-y-auto"
                          style={{
                            top: rect ? `${rect.bottom + 4}px` : 'auto',
                            left: rect ? `${rect.left}px` : 'auto',
                          }}
                        >
                          {getFilteredEmployees(index).map((emp) => (
                            <div
                              key={emp.employee_code}
                              onMouseDown={() => selectEmployee(index, emp)}
                              className="px-4 py-3 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-0 transition-colors"
                            >
                              <div className="flex items-center justify-between gap-4">
                                <span className="font-bold text-base text-blue-600">{emp.employee_code}</span>
                                <span className="text-base text-gray-900 font-semibold">{emp.employee_name}</span>
                              </div>
                              <div className="text-sm text-gray-500 mt-1.5 flex items-center">
                                <span className="bg-gray-100 px-2 py-1 rounded text-xs font-medium">
                                  {emp.current_position || emp.position}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                        );
                      })()}
                      </div>
                    </td>
                    <td className="border border-gray-300 px-2 py-1">
                      <input
                        type="text"
                        value={movement.employee_name}
                        onChange={(e) => updateRow(index, 'employee_name', e.target.value)}
                        className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                        placeholder="王小明"
                      />
                    </td>
                    <td className="border border-gray-300 px-2 py-1">
                      <select
                        value={movement.movement_type}
                        onChange={(e) => updateRow(index, 'movement_type', e.target.value)}
                        className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                      >
                        <option value="">請選擇</option>
                        {MOVEMENT_TYPES.map(type => (
                          <option key={type.value} value={type.value}>{type.label}</option>
                        ))}
                      </select>
                    </td>
                    <td className="border border-gray-300 px-2 py-1">
                      {movement.movement_type === 'store_transfer' ? (
                        <div className="text-gray-400 text-sm px-2 py-1 italic">由調店資訊帶入</div>
                      ) : (
                        <select
                          value={movement.store_id}
                          onChange={(e) => updateRow(index, 'store_id', e.target.value)}
                          className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                        >
                          {movement.movement_type === 'onboarding' ? renderOnboardingLocationOptions() : (
                            <>
                              <option value="">請選擇門市</option>
                              {stores.map(store => (
                                <option key={store.id} value={store.id}>{store.store_code} {store.name}</option>
                              ))}
                            </>
                          )}
                        </select>
                      )}
                    </td>
                    <td className="border border-gray-300 px-2 py-1">
                      {movement.movement_type === 'acting_manager' ? (
                        <div className="space-y-1">
                          <label className="text-xs text-gray-500">代理職位</label>
                          <select
                            value={movement.position}
                            onChange={(e) => updateRow(index, 'position', e.target.value)}
                            className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                          >
                            <option value="">請選擇</option>
                            <option value="代理店長">代理店長</option>
                          </select>
                          <p className="px-2 text-xs text-blue-700">只記錄暫代職務，不變更正式職稱。</p>
                        </div>
                      ) : movement.movement_type === 'promotion' ? (
                        <div className="space-y-1">
                          <select
                            value={movement.position}
                            onChange={(e) => updateRow(index, 'position', e.target.value)}
                            className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                          >
                            <option value="">請選擇職位</option>
                            {PROMOTION_POSITION_OPTIONS.map(pos => (
                              <option key={pos} value={pos}>{pos}</option>
                            ))}
                          </select>
                          {movement.position === '新人' && (
                            <div>
                              <label className="text-xs text-gray-500">新人等級</label>
                              <select
                                value={movement.newbie_level}
                                onChange={(e) => updateRow(index, 'newbie_level', e.target.value)}
                                className="w-full px-2 py-1 text-sm border border-gray-200 focus:ring-2 focus:ring-blue-500 rounded bg-blue-50"
                              >
                                <option value="">請選擇等級</option>
                                <option value="一階新人">一階新人</option>
                                <option value="二階新人">二階新人</option>
                              </select>
                            </div>
                          )}
                        </div>
                      ) : movement.movement_type === 'store_transfer' ? (
                        <div className="space-y-1">
                          <div>
                            <label className="text-xs text-gray-500">原任職門市 *</label>
                            <select
                              value={movement.from_store_id}
                              onChange={(e) => updateRow(index, 'from_store_id', e.target.value)}
                              className="w-full px-2 py-1 text-sm border border-gray-200 focus:ring-2 focus:ring-blue-500 rounded bg-orange-50"
                            >
                              <option value="">請選擇</option>
                              {stores.map(store => (
                                <option key={store.id} value={store.id}>{store.store_code} {store.name}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="text-xs text-gray-500">新任職門市 *</label>
                            <select
                              value={movement.to_store_id}
                              onChange={(e) => updateRow(index, 'to_store_id', e.target.value)}
                              className="w-full px-2 py-1 text-sm border border-gray-200 focus:ring-2 focus:ring-blue-500 rounded bg-green-50"
                            >
                              <option value="">請選擇</option>
                              {stores.map(store => (
                                <option key={store.id} value={store.id}>{store.store_code} {store.name}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      ) : movement.movement_type === 'onboarding' ? (
                        <div className="space-y-1">
                          <label className="text-xs text-gray-500">是否為藥師</label>
                          <select
                            value={movement.onboarding_is_pharmacist ? 'true' : 'false'}
                            onChange={(e) => updateRow(index, 'onboarding_is_pharmacist', e.target.value === 'true')}
                            className="w-full px-2 py-1 text-sm border border-gray-200 focus:ring-2 focus:ring-blue-500 rounded bg-emerald-50"
                          >
                            <option value="false">否</option>
                            <option value="true">是</option>
                          </select>
                          <label className="text-xs text-gray-500">出生年月日 *</label>
                          <input
                            type="date"
                            value={movement.birthday}
                            onChange={(e) => updateRow(index, 'birthday', e.target.value)}
                            className="w-full px-2 py-1 text-sm border border-gray-200 focus:ring-2 focus:ring-blue-500 rounded bg-emerald-50"
                          />
                        </div>
                      ) : (
                        <div className="text-gray-400 text-sm px-2 py-1">-</div>
                      )}
                    </td>
                    <td className="border border-gray-300 px-2 py-1">
                      <input
                        type="date" min={MOVEMENT_DATE_MIN} title="請輸入四位數西元年，例如 2026；不可輸入民國 115 年" onBlur={(e) => { const error = e.target.value ? getMovementDateError(e.target.value) : null; e.target.setCustomValidity(error || ""); if (error) e.target.reportValidity(); }} onInput={(e) => e.currentTarget.setCustomValidity("")}
                        value={movement.effective_date}
                        onChange={(e) => updateRow(index, 'effective_date', e.target.value)}
                        className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                      />
                    </td>
                    <td className="border border-gray-300 px-2 py-1">
                      <input
                        type="text"
                        value={movement.notes}
                        onChange={(e) => updateRow(index, 'notes', e.target.value)}
                        className="w-full px-2 py-1 text-sm border-0 focus:ring-2 focus:ring-blue-500 rounded"
                        placeholder="選填"
                      />
                    </td>
                    <td className="border border-gray-300 px-2 py-1 text-center">
                      <button
                        onClick={() => removeRow(index)}
                        className="p-1 text-red-600 hover:bg-red-50 rounded transition-colors"
                        title="刪除此列"
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>

          <div className="mt-6 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm text-gray-600">
              <AlertCircle size={16} />
              <span>共 {movements.length} 筆異動資料</span>
            </div>
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-6 py-3 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors font-semibold disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {saving ? (
                <>
                  <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></div>
                  儲存中...
                </>
              ) : (
                <>
                  <Save size={18} />
                  儲存異動記錄
                </>
              )}
            </button>
          </div>
        </div>

        {/* 說明 */}
        <div className="mt-6 bg-emerald-50 border border-emerald-200 rounded-lg p-4">
          <h3 className="text-sm font-semibold text-emerald-900 mb-2">💡 使用說明</h3>
          <ul className="text-sm text-emerald-800 space-y-1">
            <li>• <strong>所有異動都需填寫任職門市</strong>，記錄員工在哪個門市發生異動</li>
            <li>• <strong>入職：</strong>需填生日與是否為藥師，儲存後會回填到員工管理資料</li>
            <li>• <strong>升職：</strong>需填寫新職位，系統會自動更新該員工從生效日期起的所有月份職位</li>
            <li>• <strong>代理：</strong>選擇代理店長，記錄暫代職務；不變更正式職稱，正式職稱升遷也不會取消代理標記</li>
            <li>• <strong>調店：</strong>需選擇原任職門市和新任職門市，生效日期為新門市調入的第一天。系統會自動將員工從原門市移至新門市</li>
            <li>• <strong>留職停薪：</strong>將員工狀態設為留職停薪，不影響職位資料</li>
            <li>• <strong>復職：</strong>將留職停薪的員工狀態恢復為在職</li>
            <li>• <strong>過試用期：</strong>記錄員工通過試用期的日期</li>
            <li>• <strong>離職：</strong>將員工狀態設為已離職，並設定為不在職</li>
            <li>• 支援 Excel 匯入/匯出，方便批次處理</li>
            <li>• 員編會自動轉換為大寫</li>
          </ul>
        </div>
          </div>
        )}

        {/* 查看歷史 TAB */}
        {activeTab === 'history' && (
          <div>
            {/* 篩選條件 */}
            <div className="bg-white rounded-lg shadow-sm p-6 mb-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">篩選條件</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    年月
                  </label>
                  <input
                    type="month"
                    value={historyYearMonth}
                    onChange={(e) => {
                      setHistoryYearMonth(e.target.value);
                      setHistoryPage(1);
                    }}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    異動類型
                  </label>
                  <select
                    value={historyMovementType}
                    onChange={(e) => {
                      setHistoryMovementType(e.target.value);
                      setHistoryPage(1);
                    }}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                  >
                    <option value="all">全部</option>
                    {MOVEMENT_TYPES.map(type => (
                      <option key={type.value} value={type.value}>{type.label}</option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    onClick={() => {
                      setHistoryYearMonth('');
                      setHistoryMovementType('all');
                      setHistoryPage(1);
                    }}
                    className="w-full px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors"
                  >
                    清除篩選
                  </button>
                </div>
              </div>
            </div>

            {/* 歷史記錄表格 */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-gray-900">
                  異動記錄
                  <span className="ml-2 text-sm font-normal text-gray-500">
                    (共 {historyTotalCount} 筆，顯示 {historyRangeStart}-{historyRangeEnd})
                  </span>
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-sm text-gray-600">
                    每頁
                    <select
                      value={historyPageSize}
                      onChange={(e) => {
                        setHistoryPageSize(Number(e.target.value));
                        setHistoryPage(1);
                      }}
                      className="rounded-lg border border-gray-300 px-2 py-1.5 text-sm focus:ring-2 focus:ring-emerald-500"
                    >
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                    筆
                  </label>
                  <button
                    onClick={() => {
                      const exportData = filteredHistory.map(m => {
                        const movementTypeLabel = getMovementTypeLabel(m.movement_type, m.new_value);
                        const onboardingPharmacistText = m.movement_type === 'onboarding'
                          ? (m.onboarding_is_pharmacist ? '是' : '否')
                          : '-';
                        return {
                          '員編': m.employee_code,
                          '姓名': m.employee_name,
                          '任職門市': (m as any).store_name || '-',
                          '異動類型': movementTypeLabel,
                          '是否藥師(入職)': onboardingPharmacistText,
                          '舊值': m.old_value || '-',
                          '新值': m.movement_type === 'promotion' ? formatPromotionPosition(m.new_value, m.notes) : m.new_value || '-',
                          '生效日期': m.movement_date,
                          '備註': getMovementNotesForDisplay(m.notes) || '-'
                        };
                      });
                      const ws = XLSX.utils.json_to_sheet(exportData);
                      const wb = XLSX.utils.book_new();
                      XLSX.utils.book_append_sheet(wb, ws, '異動記錄');
                      XLSX.writeFile(wb, `人員異動記錄_${historyYearMonth || '全部'}_第${historyPage}頁_${new Date().toISOString().split('T')[0]}.xlsx`);
                    }}
                    className="px-4 py-2 bg-green-100 text-green-700 rounded-lg hover:bg-green-200 transition-colors text-sm font-medium"
                  >
                    <Download size={16} className="inline mr-1" />
                    匯出本頁 Excel
                  </button>
                </div>
              </div>

              {historyLoading ? (
                <div className="text-center py-12">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-600 mx-auto mb-3" />
                  <p className="text-gray-500 text-sm">載入異動紀錄中...</p>
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="text-center py-12">
                  <Calendar className="w-16 h-16 mx-auto text-gray-300 mb-4" />
                  <p className="text-gray-500">查無異動記錄</p>
                  <p className="text-sm text-gray-400 mt-2">請調整篩選條件</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">員編</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">姓名</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">任職門市</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">異動類型</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">是否藥師(入職)</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">舊值</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">新值</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">生效日期</th>
                        <th className="px-4 py-3 text-left text-xs font-semibold text-gray-700">備註</th>
                        <th className="px-4 py-3 text-center text-xs font-semibold text-gray-700 w-20">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {filteredHistory.map((record) => {
                        const typeLabel = getMovementTypeLabel(record.movement_type, record.new_value);
                        return (
                          <tr key={record.id} className="hover:bg-gray-50">
                            <td className="px-4 py-3 text-sm font-medium text-gray-900">{record.employee_code}</td>
                            <td className="px-4 py-3 text-sm text-gray-900">{record.employee_name}</td>
                            <td className="px-4 py-3 text-sm text-gray-600">{(record as any).store_name || '-'}</td>
                            <td className="px-4 py-3 text-sm">
                              <span className={`px-2 py-1 rounded text-xs font-medium ${
                                record.movement_type === 'promotion' ? 'bg-emerald-100 text-emerald-700' :
                                record.movement_type === 'acting_manager' ? 'bg-orange-100 text-orange-700' :
                                record.movement_type === 'store_transfer' ? 'bg-cyan-100 text-cyan-700' :
                                record.movement_type === 'leave_without_pay' ? 'bg-amber-100 text-amber-700' :
                                record.movement_type === 'return_to_work' ? 'bg-blue-100 text-blue-700' :
                                record.movement_type === 'pass_probation' ? 'bg-purple-100 text-purple-700' :
                                record.movement_type === 'resignation' ? 'bg-red-100 text-red-700' :
                                'bg-gray-100 text-gray-700'
                              }`}>
                                {typeLabel}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-sm text-gray-700">
                              {record.movement_type === 'onboarding'
                                ? (record.onboarding_is_pharmacist ? '是' : '否')
                                : '-'}
                            </td>
                            <td className="px-4 py-3 text-sm text-gray-600">{record.old_value || '-'}</td>
                            <td className="px-4 py-3 text-sm text-emerald-600 font-medium">{record.movement_type === 'promotion' ? formatPromotionPosition(record.new_value, record.notes) : record.new_value || '-'}</td>
                            <td className="px-4 py-3 text-sm text-gray-600">{record.movement_date}</td>
                            <td className="px-4 py-3 text-sm text-gray-500">{getMovementNotesForDisplay(record.notes) || '-'}</td>
                            <td className="px-4 py-3 text-center">
                              <div className="flex items-center justify-center gap-2">
                                <button
                                  onClick={() => openEditMovement(record)}
                                  disabled={Boolean(editingId) || deletingId === record.id}
                                  className="p-1 text-blue-600 hover:bg-blue-50 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                  title="編輯此異動記錄"
                                >
                                  <Edit2 size={16} />
                                </button>
                                <button
                                  onClick={() => handleDeleteMovement(record)}
                                  disabled={deletingId === record.id}
                                  className="p-1 text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                  title="刪除此異動記錄"
                                >
                                  {deletingId === record.id ? (
                                    <div className="animate-spin rounded-full h-4 w-4 border-2 border-red-600 border-t-transparent" />
                                  ) : (
                                    <Trash2 size={16} />
                                  )}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {historyTotalCount > 0 && (
                <div className="mt-4 flex flex-col gap-3 border-t border-gray-100 pt-4 text-sm text-gray-600 md:flex-row md:items-center md:justify-between">
                  <div>
                    第 {historyPage} / {historyTotalPages} 頁，總共 {historyTotalCount} 筆
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setHistoryPage((page) => Math.max(page - 1, 1))}
                      disabled={historyPage <= 1 || historyLoading}
                      className="rounded-lg border border-gray-300 px-3 py-2 font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      上一頁
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistoryPage((page) => Math.min(page + 1, historyTotalPages))}
                      disabled={historyPage >= historyTotalPages || historyLoading}
                      className="rounded-lg border border-gray-300 px-3 py-2 font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      下一頁
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 調店登記確認 TAB */}
        {activeTab === 'transfer_requests' && (
          <div className="space-y-6">
            {/* 行政主管：新增申請按鈕 */}
            {canCreateTransfer && (
              <div className="bg-white rounded-lg shadow-lg p-6">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
                      <ArrowRightLeft className="text-cyan-600" size={22} />
                      調店登記
                    </h2>
                    <p className="text-sm text-gray-500 mt-1">登記員工調店申請，由督導確認生效日期後正式記錄</p>
                  </div>
                  <button
                    onClick={() => setShowCreateTransferForm(!showCreateTransferForm)}
                    className="flex items-center gap-2 px-4 py-2 bg-cyan-600 text-white rounded-lg hover:bg-cyan-700 transition-colors text-sm font-medium"
                  >
                    <Plus size={16} />
                    新增調店申請
                  </button>
                </div>

                {showCreateTransferForm && (
                  <div className="border border-cyan-200 rounded-lg p-5 bg-cyan-50 space-y-4">
                    <h3 className="font-medium text-cyan-800">填寫調店資訊</h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* 員工搜尋 */}
                      <div className="relative">
                        <label className="block text-sm font-medium text-gray-700 mb-1">員編 *</label>
                        <input
                          type="text"
                          value={transferSearchTerm || newTransfer.employee_code}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            setTransferSearchTerm(val);
                            setNewTransfer(prev => ({ ...prev, employee_code: val, employee_name: '' }));
                            setShowTransferDropdown(true);
                          }}
                          placeholder="輸入員編或姓名搜尋"
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-cyan-500"
                        />
                        {showTransferDropdown && transferSearchTerm && (
                          <div className="absolute z-10 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto mt-1">
                            {employees
                              .filter(emp =>
                                emp.employee_code.includes(transferSearchTerm) ||
                                emp.employee_name.includes(transferSearchTerm)
                              )
                              .slice(0, 10)
                              .map(emp => (
                                <div
                                  key={emp.employee_code}
                                  onClick={() => {
                                    setNewTransfer(prev => ({
                                      ...prev,
                                      employee_code: emp.employee_code,
                                      employee_name: emp.employee_name,
                                      from_store_id: emp.store_id || prev.from_store_id,
                                    }));
                                    setTransferSearchTerm('');
                                    setShowTransferDropdown(false);
                                  }}
                                  className="px-3 py-2 hover:bg-cyan-50 cursor-pointer text-sm"
                                >
                                  <span className="font-medium text-cyan-700">{emp.employee_code}</span>
                                  <span className="ml-2 text-gray-700">{emp.employee_name}</span>
                                  <span className="ml-2 text-gray-400 text-xs">
                                    {stores.find(s => s.id === emp.store_id)?.name || ''}
                                  </span>
                                </div>
                              ))
                            }
                          </div>
                        )}
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">姓名 *</label>
                        <input
                          type="text"
                          value={newTransfer.employee_name}
                          onChange={(e) => setNewTransfer(prev => ({ ...prev, employee_name: e.target.value }))}
                          placeholder="員工姓名"
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-cyan-500"
                        />
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">原任職門市 *</label>
                        <select
                          value={newTransfer.from_store_id}
                          onChange={(e) => setNewTransfer(prev => ({ ...prev, from_store_id: e.target.value }))}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-cyan-500"
                        >
                          <option value="">請選擇門市</option>
                          {stores.map(s => (
                            <option key={s.id} value={s.id}>{s.store_code} {s.name}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">新任職門市 *</label>
                        <select
                          value={newTransfer.to_store_id}
                          onChange={(e) => setNewTransfer(prev => ({ ...prev, to_store_id: e.target.value }))}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-cyan-500"
                        >
                          <option value="">請選擇門市</option>
                          {stores.map(s => (
                            <option key={s.id} value={s.id}>{s.store_code} {s.name}</option>
                          ))}
                        </select>
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-sm font-medium text-gray-700 mb-1">備註</label>
                        <input
                          type="text"
                          value={newTransfer.notes}
                          onChange={(e) => setNewTransfer(prev => ({ ...prev, notes: e.target.value }))}
                          placeholder="選填"
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-cyan-500"
                        />
                      </div>
                    </div>

                    <div className="flex gap-3 justify-end pt-2">
                      <button
                        onClick={() => {
                          setShowCreateTransferForm(false);
                          setNewTransfer({ employee_code: '', employee_name: '', from_store_id: '', to_store_id: '', notes: '' });
                          setTransferSearchTerm('');
                        }}
                        className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 text-sm"
                      >
                        取消
                      </button>
                      <button
                        onClick={handleCreateTransferRequest}
                        className="px-4 py-2 bg-cyan-600 text-white rounded-lg hover:bg-cyan-700 text-sm font-medium"
                      >
                        送出申請
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 申請列表 */}
            <div className="bg-white rounded-lg shadow-lg p-6">
              <div className="flex items-center justify-between mb-5">
                <h2 className="text-xl font-semibold text-gray-900">
                  {isSupervisor && !isAdmin ? '待確認的調店申請' : '調店申請記錄'}
                </h2>
                <div className="flex gap-2">
                  {(['pending', 'confirmed', 'rejected', 'all'] as const).map(s => (
                    <button
                      key={s}
                      onClick={() => setTransferStatusFilter(s)}
                      className={`px-3 py-1.5 text-sm rounded-lg font-medium transition-colors ${
                        transferStatusFilter === s
                          ? s === 'pending' ? 'bg-amber-500 text-white'
                          : s === 'confirmed' ? 'bg-emerald-500 text-white'
                          : s === 'rejected' ? 'bg-red-500 text-white'
                          : 'bg-gray-700 text-white'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      {s === 'pending' ? '待確認' : s === 'confirmed' ? '已確認' : s === 'rejected' ? '已拒絕' : '全部'}
                      {s === 'pending' && transferRequests.filter(r => r.status === 'pending').length > 0 && (
                        <span className="ml-1">({transferRequests.filter(r => r.status === 'pending').length})</span>
                      )}
                    </button>
                  ))}
                  <button
                    onClick={loadTransferRequests}
                    className="px-3 py-1.5 text-sm bg-gray-100 text-gray-600 rounded-lg hover:bg-gray-200"
                  >
                    重新整理
                  </button>
                </div>
              </div>

              {transferRequestsLoading ? (
                <div className="text-center py-12">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-600 mx-auto mb-3" />
                  <p className="text-gray-500 text-sm">載入中...</p>
                </div>
              ) : transferRequestsError ? (
                <div className="text-center py-12">
                  <AlertCircle className="w-10 h-10 mx-auto text-red-400 mb-3" />
                  <p className="text-red-500 text-sm font-medium">載入失敗：{transferRequestsError}</p>
                  <p className="text-gray-400 text-xs mt-1">請至 Supabase Dashboard → Settings → API → Reload schema cache 後重試</p>
                  <button onClick={loadTransferRequests} className="mt-3 px-4 py-2 text-sm bg-gray-100 rounded-lg hover:bg-gray-200">重新整理</button>
                </div>
              ) : getFilteredTransferRequests().length === 0 ? (
                <div className="text-center py-12">
                  <ArrowRightLeft className="w-14 h-14 mx-auto text-gray-300 mb-3" />
                  <p className="text-gray-500">目前無{transferStatusFilter === 'pending' ? '待確認' : ''}調店申請</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {getFilteredTransferRequests().map((req) => (
                    <div
                      key={req.id}
                      className={`border rounded-lg p-4 ${
                        req.status === 'pending' ? 'border-amber-200 bg-amber-50' :
                        req.status === 'confirmed' ? 'border-emerald-200 bg-emerald-50' :
                        'border-red-200 bg-red-50'
                      }`}
                    >
                      <div className="flex flex-col md:flex-row md:items-center gap-3">
                        {/* 員工資訊 */}
                        <div className="flex-1 grid grid-cols-2 md:grid-cols-4 gap-3">
                          <div>
                            <p className="text-xs text-gray-500 mb-0.5">員工</p>
                            <p className="font-semibold text-gray-900">{req.employee_name}</p>
                            <p className="text-xs text-cyan-600">{req.employee_code}</p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-500 mb-0.5">原任職門市</p>
                            <p className="text-sm font-medium text-orange-700">
                              {req.from_store?.store_code} {req.from_store?.store_name}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-500 mb-0.5">新任職門市</p>
                            <p className="text-sm font-medium text-emerald-700">
                              {req.to_store?.store_code} {req.to_store?.store_name}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-500 mb-0.5">登記者</p>
                            <p className="text-sm text-gray-700">{req.creator?.full_name || '-'}</p>
                            <p className="text-xs text-gray-400">{req.created_at.slice(0, 10)}</p>
                          </div>
                        </div>

                        {/* 狀態 & 操作 */}
                        <div className="flex flex-col items-end gap-2 min-w-[180px]">
                          {req.status === 'pending' && (
                            <span className="inline-flex items-center gap-1 px-2 py-1 bg-amber-100 text-amber-700 rounded text-xs font-medium">
                              <Clock size={12} /> 待確認
                            </span>
                          )}
                          {req.status === 'confirmed' && (
                            <div className="text-right">
                              <span className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-100 text-emerald-700 rounded text-xs font-medium">
                                <CheckCircle size={12} /> 已確認
                              </span>
                              <p className="text-xs text-gray-500 mt-1">生效日期：{req.effective_date}</p>
                              <p className="text-xs text-gray-400">確認者：{req.confirmer?.full_name}</p>
                              {(canConfirmTransfer || isAdmin) && (
                                <button
                                  type="button"
                                  onClick={() => openTransferCorrection(req)}
                                  className="mt-2 inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                                >
                                  <Edit2 size={12} /> 更正生效日
                                </button>
                              )}
                              {req.corrected_at && (
                                <p className="mt-1 text-xs text-amber-700" title={req.correction_reason || ''}>
                                  已由 {req.corrector?.full_name || '有權限人員'} 更正
                                </p>
                              )}
                            </div>
                          )}
                          {req.status === 'rejected' && (
                            <div className="text-right">
                              <span className="inline-flex items-center gap-1 px-2 py-1 bg-red-100 text-red-700 rounded text-xs font-medium">
                                <XCircle size={12} /> 已拒絕
                              </span>
                              <p className="text-xs text-gray-400 mt-1">拒絕者：{req.confirmer?.full_name}</p>
                            </div>
                          )}

                          {/* 督導確認操作 */}
                          {req.status === 'pending' && (canConfirmTransfer || isAdmin) && (
                            <div className="flex flex-col gap-2 w-full">
                              <div className="flex items-center gap-2">
                                <label className="text-xs text-gray-600 whitespace-nowrap">生效日期 *</label>
                                <input
                                  type="date" min={MOVEMENT_DATE_MIN} title="請輸入四位數西元年，例如 2026；不可輸入民國 115 年" onBlur={(e) => { const error = e.target.value ? getMovementDateError(e.target.value) : null; e.target.setCustomValidity(error || ""); if (error) e.target.reportValidity(); }} onInput={(e) => e.currentTarget.setCustomValidity("")}
                                  value={confirmEffectiveDate[req.id] || ''}
                                  onChange={(e) => setConfirmEffectiveDate(prev => ({ ...prev, [req.id]: e.target.value }))}
                                  className="flex-1 px-2 py-1 border border-gray-300 rounded text-sm focus:ring-2 focus:ring-emerald-500"
                                />
                              </div>
                              <div className="flex gap-2">
                                <button
                                  onClick={() => handleConfirmTransfer(req.id)}
                                  disabled={confirmingId === req.id || !confirmEffectiveDate[req.id]}
                                  className="flex-1 flex items-center justify-center gap-1 px-3 py-1.5 bg-emerald-600 text-white rounded text-xs font-medium hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  {confirmingId === req.id ? (
                                    <div className="animate-spin rounded-full h-3 w-3 border-2 border-white border-t-transparent" />
                                  ) : (
                                    <CheckCircle size={13} />
                                  )}
                                  確認調店
                                </button>
                                <button
                                  onClick={() => handleRejectTransfer(req.id, req.employee_name)}
                                  disabled={rejectingId === req.id}
                                  className="px-3 py-1.5 border border-red-300 text-red-600 rounded text-xs hover:bg-red-50 disabled:opacity-50"
                                >
                                  {rejectingId === req.id ? (
                                    <div className="animate-spin rounded-full h-3 w-3 border-2 border-red-600 border-t-transparent" />
                                  ) : (
                                    <XCircle size={13} />
                                  )}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                      {req.notes && (
                        <p className="text-xs text-gray-500 mt-2 pt-2 border-t border-gray-200">備註：{req.notes}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {correctingTransfer && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-md rounded-lg bg-white shadow-xl">
              <div className="flex items-start justify-between border-b border-gray-200 p-5">
                <div>
                  <h3 className="text-lg font-semibold text-gray-900">更正調店生效日</h3>
                  <p className="mt-1 text-sm text-gray-500">
                    {correctingTransfer.employee_code} {correctingTransfer.employee_name}
                  </p>
                </div>
                <button type="button" onClick={() => setCorrectingTransfer(null)} className="text-gray-400 hover:text-gray-600" title="關閉">
                  <XCircle size={20} />
                </button>
              </div>
              <div className="space-y-4 p-5">
                <div className="rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-600">
                  原生效日期：<strong className="text-gray-900">{correctingTransfer.effective_date}</strong>
                </div>
                <label className="block">
                  <span className="text-sm font-medium text-gray-700">正確生效日期 *</span>
                  <input
                    type="date"
                    min="2000-01-01"
                    max="2100-12-31"
                    value={correctionDate}
                    onChange={(event) => setCorrectionDate(event.target.value)}
                    className="mt-1 h-10 w-full rounded-md border border-gray-300 px-3 text-sm focus:border-cyan-500 focus:ring-2 focus:ring-cyan-200"
                  />
                </label>
                <label className="block">
                  <span className="text-sm font-medium text-gray-700">更正原因 *</span>
                  <input
                    value={correctionReason}
                    onChange={(event) => setCorrectionReason(event.target.value)}
                    placeholder="例如：登記時年份輸入錯誤"
                    maxLength={200}
                    className="mt-1 h-10 w-full rounded-md border border-gray-300 px-3 text-sm focus:border-cyan-500 focus:ring-2 focus:ring-cyan-200"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2 border-t border-gray-200 p-5">
                <button type="button" onClick={() => setCorrectingTransfer(null)} className="rounded-md border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50">取消</button>
                <button
                  type="button"
                  onClick={handleCorrectTransferDate}
                  disabled={correctionSaving || !correctionDate || !correctionReason.trim() || correctionDate === correctingTransfer.effective_date}
                  className="inline-flex items-center gap-2 rounded-md bg-cyan-700 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-800 disabled:cursor-not-allowed disabled:bg-gray-300"
                >
                  {correctionSaving ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" /> : <Save size={15} />}
                  確認更正
                </button>
              </div>
            </div>
          </div>
        )}

        {editingId && (() => {
          const record = movementHistory.find(m => m.id === editingId);
          if (!record) return null;
          const typeLabel = getMovementTypeLabel(record.movement_type, record.new_value);
          return (
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
              <div className="bg-white rounded-lg shadow-xl w-full max-w-lg">
                <div className="flex items-center justify-between p-6 border-b border-gray-200">
                  <div>
                    <h3 className="text-xl font-semibold text-gray-900">編輯人員異動</h3>
                    <p className="text-sm text-gray-500 mt-1">
                      {record.employee_code} · {typeLabel}
                    </p>
                  </div>
                  <button
                    onClick={closeEditMovement}
                    className="text-gray-400 hover:text-gray-600 transition-colors"
                  >
                    <XCircle size={22} />
                  </button>
                </div>

                <div className="p-6 space-y-4">
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    {record.movement_type === 'promotion'
                      ? editMovement.new_value === '代理店長'
                        ? '代理店長是暫代職務，會保留原正式職稱；職稱升遷不會自動取消代理標記。'
                        : '升職異動儲存後，會從原生效月份與新生效月份中較早者開始重算正式職稱；代理店長標記會獨立保留。'
                      : record.movement_type === 'acting_manager'
                        ? '代理異動儲存後，系統會同步更新生效月份後的代理店長標記，不變更正式職位。'
                      : '姓名或生效日期儲存後，會同步受影響月份後的每月人員狀態姓名。'}
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      姓名 <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={editMovement.employee_name}
                      onChange={(e) => setEditMovement(prev => ({ ...prev, employee_name: e.target.value }))}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      生效日期 <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="date" min={MOVEMENT_DATE_MIN} title="請輸入四位數西元年，例如 2026；不可輸入民國 115 年" onBlur={(e) => { const error = e.target.value ? getMovementDateError(e.target.value) : null; e.target.setCustomValidity(error || ""); if (error) e.target.reportValidity(); }} onInput={(e) => e.currentTarget.setCustomValidity("")}
                      value={editMovement.movement_date}
                      onChange={(e) => setEditMovement(prev => ({ ...prev, movement_date: e.target.value }))}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                    />
                  </div>

                  {record.movement_type === 'onboarding' && (
                    <label className="flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={editMovement.onboarding_is_pharmacist}
                        onChange={(e) => setEditMovement(prev => ({ ...prev, onboarding_is_pharmacist: e.target.checked }))}
                        className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      入職時為藥師
                    </label>
                  )}

                  {record.movement_type === 'promotion' && editMovement.new_value === '代理店長' ? (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                      這是舊制代理紀錄，歷程仍會保留；新建代理任用請使用「代理」異動類型。
                    </div>
                  ) : record.movement_type === 'acting_manager' ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">代理職位</label>
                      <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-2 text-sm">代理店長</div>
                    </div>
                  ) : record.movement_type === 'promotion' && (
                    <>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          新職位 <span className="text-red-500">*</span>
                        </label>
                        <select
                          value={editMovement.new_value}
                          onChange={(e) => {
                            const nextPosition = e.target.value;
                            setEditMovement(prev => ({
                              ...prev,
                              new_value: nextPosition,
                              newbie_level: nextPosition === '新人' || nextPosition === '行政'
                                ? prev.newbie_level
                                : '',
                            }));
                          }}
                          className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                        >
                          <option value="">請選擇</option>
                          {PROMOTION_POSITION_OPTIONS.map(pos => (
                            <option key={pos} value={pos}>{pos}</option>
                          ))}
                        </select>
                      </div>

                      {(editMovement.new_value === '新人' || editMovement.new_value === '行政') && (
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">
                            {editMovement.new_value === '行政' ? '行政階級' : '新人等級'} <span className="text-red-500">*</span>
                          </label>
                          <select
                            value={editMovement.newbie_level}
                            onChange={(e) => setEditMovement(prev => ({ ...prev, newbie_level: e.target.value }))}
                            className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                          >
                            <option value="">請選擇</option>
                            {(editMovement.new_value === '行政'
                              ? ['未過階行政', '過階行政']
                              : NEWBIE_LEVEL_OPTIONS.map(option => option.value)
                            ).map(level => (
                              <option key={level} value={level}>{level}</option>
                            ))}
                          </select>
                        </div>
                      )}
                    </>
                  )}

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">備註</label>
                    <textarea
                      value={editMovement.notes}
                      onChange={(e) => setEditMovement(prev => ({ ...prev, notes: e.target.value }))}
                      rows={3}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                      placeholder="可填寫修正原因或備註"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 p-6 border-t border-gray-200">
                  <button
                    onClick={closeEditMovement}
                    disabled={saving}
                    className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-lg transition-colors disabled:opacity-50"
                  >
                    取消
                  </button>
                  <button
                    onClick={handleUpdateMovement}
                    disabled={saving}
                    className="px-6 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                  >
                    {saving ? (
                      <>
                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent" />
                        同步中...
                      </>
                    ) : (
                      <>
                        <Save size={18} />
                        儲存並同步
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
