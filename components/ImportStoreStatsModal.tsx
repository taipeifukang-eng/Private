'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { X, Upload, FileSpreadsheet, AlertCircle } from 'lucide-react';
import { SAME_AS_PREVIOUS_CODE, checkImportMonth, monthLabel } from '@/lib/monthly-stats/import-guard';

const LOG_STATUS: Record<string, string> = { in_progress: '進行中或未完成', completed: '已匯入', failed: '失敗' };
const logTime = (value: string) => new Date(value).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

interface ImportStoreStatsModalProps {
  yearMonth: string;
  onClose: () => void;
  onSuccess: () => void;
}

export default function ImportStoreStatsModal({
  yearMonth,
  onClose,
  onSuccess
}: ImportStoreStatsModalProps) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string>('');
  const [result, setResult] = useState<any>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sameConfirm, setSameConfirm] = useState<any>(null);
  const [logs, setLogs] = useState<any[] | null>(null);
  const [logsError, setLogsError] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const check = file ? checkImportMonth(file.name, yearMonth, new Date()) : null;

  const loadLogs = useCallback(async () => {
    setLogsError(false);
    try {
      const response = await fetch(`/api/import-store-stats?yearMonth=${encodeURIComponent(yearMonth)}`);
      if (!response.ok) throw new Error(String(response.status));
      setLogs((await response.json()).logs || []);
    } catch {
      setLogsError(true);
    }
  }, [yearMonth]);

  useEffect(() => { loadLogs(); }, [loadLogs]);

  const parseErrorResponse = async (response: Response): Promise<{ error: string; details?: any }> => {
    const rawText = await response.text();

    if (!rawText) {
      return { error: `伺服器錯誤 (${response.status})` };
    }

    try {
      return JSON.parse(rawText);
    } catch {
      if (response.status === 504) {
        return {
          error: '匯入處理逾時，請稍後重試或拆小檔案分批匯入',
          details: rawText
        };
      }

      return {
        error: rawText
      };
    }
  };

  // 選檔只做核對，按「匯入」才送出。
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    e.target.value = '';
    if (!selected) return;

    setResult(null);
    setSameConfirm(null);

    // 檢查檔案類型
    if (!selected.name.match(/\.(xlsx|xls)$/i)) {
      setFile(null);
      setError('請選擇 Excel 檔案 (.xlsx 或 .xls)');
      return;
    }

    setError('');
    setFile(selected);
  };

  const handleImport = async (confirmSame = false) => {
    if (!file || check?.message) return;

    setError('');
    setResult(null);
    setSameConfirm(null);
    setUploading(true);

    try {
      // 選檔後檔案又被存檔時，瀏覽器會拒絕上傳且只回英文錯誤，先讀一次給明確提示。
      await file.arrayBuffer().catch(() => { throw new Error('檔案在選取後有變動或無法讀取，請重新選擇檔案'); });
      const formData = new FormData();
      formData.append('file', file);
      formData.append('yearMonth', yearMonth);
      if (confirmSame) formData.append('confirmSame', '1');

      const response = await fetch('/api/import-store-stats', {
        method: 'POST',
        body: formData
      });

      if (!response.ok) {
        const data: any = await parseErrorResponse(response);

        if (response.status === 409 && data.code === SAME_AS_PREVIOUS_CODE) {
          setSameConfirm(data);
          return;
        }
        
        // 特別處理權限錯誤
        if (response.status === 403) {
          const errorMsg = data.details 
            ? `${data.error}: ${data.details}` 
            : data.error;
          throw new Error(errorMsg);
        }
        
        // 特別處理資料庫欄位不存在的錯誤
        if (data.details?.errors?.some((e: string) => e.includes('migration'))) {
          throw new Error('資料庫欄位不存在，請聯繫管理員執行資料庫更新腳本');
        }
        
        throw new Error(data.error || `伺服器錯誤 (${response.status})`);
      }

      const data = await response.json();

      setResult(data);
      
      // 如果成功，3秒後自動關閉
      if (data.success && data.details.failed === 0) {
        setTimeout(() => {
          onSuccess();
        }, 3000);
      }
    } catch (err: any) {
      console.error('匯入錯誤:', err);
      setError(err.message || '匯入失敗，請稍後再試');
    } finally {
      setUploading(false);
      loadLogs();
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <div>
            <h2 className="text-2xl font-bold text-gray-900">匯入門市統計資料</h2>
            <p className="text-sm text-gray-600 mt-1">
              {yearMonth.replace('-', '/')} 月份
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X size={24} />
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          {/* 說明 */}
          <div className="mb-6 p-4 bg-blue-50 border border-blue-200 rounded-lg">
            <h3 className="font-semibold text-blue-900 mb-2 flex items-center gap-2">
              <FileSpreadsheet size={18} />
              Excel 檔案格式說明
            </h3>
            <div className="text-sm text-blue-800 space-y-1">
              <p>請確保 Excel 檔案包含以下欄位（第一列為標題）：</p>
              <ul className="list-disc list-inside ml-4 mt-2 space-y-1">
                <li><strong>門市代號</strong>（必填，用於匹配門市）</li>
                <li><strong>門市人數</strong>（應有門市人數）</li>
                <li><strong>行政人數</strong>（應有行政人數）</li>
                <li><strong>新人人數</strong>（應有新人人數）</li>
                <li><strong>營業天數</strong></li>
                <li><strong>毛利</strong>（總毛利）</li>
                <li><strong>總來客數</strong></li>
                <li><strong>單純處方加購來客數</strong></li>
              </ul>
              <p className="mt-2 text-xs">
                一般箋、慢箋張數與健保總點值改由「業績管理 → 處方箋」提供，不需在此匯入。
              </p>
              <p className="mt-2 text-xs">
                檔名開頭須為「民國年.月」，例如 115.11月匯入業務營業資訊.xlsx；該月結束後（次月 1 號起）才可匯入。
              </p>
              <p className="mt-3 text-xs">
                💡 系統會根據門市代號自動匹配對應門市，若門市已有統計資料則更新，否則新增。
              </p>
            </div>
          </div>

          {/* 檔案選擇 */}
          <div className="mb-6">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={handleFileSelect}
              className="hidden"
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="w-full px-6 py-4 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors flex items-center justify-center gap-3 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Upload size={24} />
              {uploading ? '匯入中...' : file ? '重新選擇檔案' : '選擇 Excel 檔案'}
            </button>
          </div>

          {/* 匯入前核對 */}
          {file && check && (
            <div className="mb-4 p-4 border border-gray-200 rounded-lg" data-testid="import-check">
              <p className="text-sm text-gray-600 break-all">{file.name}</p>
              <div className="mt-2 flex flex-wrap gap-x-10 gap-y-2">
                <div>
                  <p className="text-xs text-gray-500">檔案月份</p>
                  <p className="font-semibold text-gray-900">{check.fileMonth ? monthLabel(check.fileMonth) : '檔名看不出月份'}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-500">匯入到</p>
                  <p className="font-semibold text-gray-900">{monthLabel(yearMonth)}</p>
                </div>
              </div>
              {check.message && (
                <p className="mt-3 text-sm text-red-700" role="alert" data-testid="import-blocked">{check.message}</p>
              )}
              {!sameConfirm && !result && (
                <button
                  onClick={() => handleImport()}
                  disabled={uploading || !!check.message}
                  className="mt-3 w-full px-6 py-3 bg-green-700 text-white rounded-lg hover:bg-green-800 font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {uploading ? '匯入中...' : '匯入'}
                </button>
              )}
            </div>
          )}

          {/* 與上個月相同：確認後才匯入 */}
          {sameConfirm && (
            <div className="mb-4 p-4 bg-yellow-50 border border-yellow-300 rounded-lg" role="alert" data-testid="import-same">
              <p className="text-sm font-semibold text-yellow-900">{sameConfirm.error}</p>
              <ul className="mt-2 text-sm text-yellow-900 max-h-40 overflow-y-auto">
                {sameConfirm.stores.map((store: any) => (
                  <li key={store.storeCode}>• {store.storeCode} {store.storeName}：毛利 {Number(store.gross).toLocaleString('zh-TW')}、總來客數 {Number(store.customers).toLocaleString('zh-TW')}</li>
                ))}
              </ul>
              <button
                onClick={() => handleImport(true)}
                disabled={uploading || !!check?.message}
                className="mt-3 px-4 py-2 bg-yellow-700 text-white rounded-lg hover:bg-yellow-800 font-medium disabled:opacity-50"
              >
                確認無誤，仍要匯入
              </button>
            </div>
          )}

          {/* 錯誤訊息 */}
          {error && (
            <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg flex items-start gap-3">
              <AlertCircle className="text-red-600 flex-shrink-0 mt-0.5" size={20} />
              <div>
                <p className="text-sm font-semibold text-red-900">匯入失敗</p>
                <p className="text-sm text-red-700 mt-1">{error}</p>
              </div>
            </div>
          )}

          {/* 結果顯示 */}
          {result && (
            <div className={`p-4 rounded-lg border ${
              result.details.failed === 0
                ? 'bg-green-50 border-green-200'
                : 'bg-yellow-50 border-yellow-200'
            }`}>
              <p className={`font-semibold mb-2 ${
                result.details.failed === 0 ? 'text-green-900' : 'text-yellow-900'
              }`}>
                {result.message}
              </p>
              <div className="text-sm space-y-1">
                <p className="text-green-700">✓ 成功: {result.details.success} 筆</p>
                {result.details.failed > 0 && (
                  <p className="text-red-700">✗ 失敗: {result.details.failed} 筆</p>
                )}
              </div>
              {result.details.errors.length > 0 && (
                <div className="mt-3 p-3 bg-white rounded border border-gray-200 max-h-40 overflow-y-auto">
                  <p className="text-xs font-semibold text-gray-700 mb-2">錯誤詳情：</p>
                  <ul className="text-xs text-gray-600 space-y-1">
                    {result.details.errors.map((err: string, idx: number) => (
                      <li key={idx}>• {err}</li>
                    ))}
                  </ul>
                </div>
              )}
              {result.details.failed === 0 && (
                <p className="text-xs text-green-700 mt-3">
                  🎉 頁面將在 3 秒後自動重新整理...
                </p>
              )}
            </div>
          )}

          {/* 最近匯入紀錄 */}
          <div className="mt-6" data-testid="import-logs">
            <h3 className="font-semibold text-gray-900 mb-2">{yearMonth} 最近 5 次匯入紀錄</h3>
            {logsError ? (
              <p className="text-sm text-red-700">匯入紀錄讀取失敗 <button onClick={loadLogs} className="underline">重試</button></p>
            ) : !logs ? (
              <p className="text-sm text-gray-500">載入中…</p>
            ) : !logs.length ? (
              <p className="text-sm text-gray-500">這個月還沒有匯入紀錄。</p>
            ) : (
              <ul className="divide-y divide-gray-200 border-y border-gray-200 text-sm">
                {logs.map((log) => (
                  <li key={log.id} className="py-2">
                    <p className="text-gray-900 break-all">{log.file_name}</p>
                    <p className="text-gray-600">
                      {logTime(log.started_at)}　{log.actor_name}　{LOG_STATUS[log.status] || log.status}
                      {log.status !== 'in_progress' && `　成功 ${log.success_count} 家／失敗 ${log.failed_count} 家`}
                      {log.same_as_previous_confirmed && '　已確認與上月相同'}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 p-6 border-t border-gray-200 bg-gray-50">
          <button
            onClick={onClose}
            className="px-6 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors font-medium"
          >
            關閉
          </button>
          {result && result.details.failed > 0 && (
            <button
              onClick={() => {
                setResult(null);
                setError('');
                setFile(null);
              }}
              className="px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors font-medium"
            >
              重新匯入
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
