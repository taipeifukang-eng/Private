/** 每月人員名單初始化／重算失敗時，轉成使用者看得懂、也方便回報的狀態碼與說明。 */
export type MonthlyInitAction =
  | '預覽初始化'
  | '執行初始化'
  | '單店初始化'
  | '預覽全門市依異動重算'
  | '全門市依異動重算';

type RpcError = { code?: string | null; message?: string | null } | null | undefined;
type Failure = { status: number; message: string };

const NETWORK = /fetch failed|failed to fetch|network|socket|ECONN|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|AbortError|TimeoutError|aborted|terminated/i;
const RAW_LIMIT = 200;

const clip = (text: string) => (text.length > RAW_LIMIT ? `${text.slice(0, RAW_LIMIT)}…` : text);

export function monthlyInitFailure(error: RpcError, action: MonthlyInitAction): Failure {
  const text = String(error?.message || '').trim();
  const code = String(error?.code || '').trim();

  if (text.includes('WORKSPACE_TOO_EARLY')) return { status: 409, message: '這個月份的名單要到次月 1 號（台北時間）之後才能建立' };
  if (text.includes('WORKSPACE_BUSY')) return { status: 409, message: '這個月份已有人正在執行全門市初始化或重算，請稍後再試' };
  if (text.includes('WORKSPACE_INVALID')) return { status: 400, message: '月份格式不正確' };
  if (text.includes('WORKSPACE_NOT_FOUND')) return { status: 404, message: '找不到指定的門市' };

  const preview = action.startsWith('預覽');
  const build = (status: number, reason: string, next: string, written?: string): Failure => ({
    status,
    message: `${action}失敗：${reason}。${preview ? '預覽不會寫入資料' : written || '這次沒有寫入任何資料'}。${next}${code ? `（代碼 ${code}）` : ''}`,
  });
  const detail = clip(text.replace(/\s+/g, ' ')) || '沒有錯誤內容';
  const unsure = '無法確定資料是否已寫入';
  const checkFirst = preview ? '請稍後再試' : '請重新整理頁面、查看歷史紀錄，確認後再決定要不要重做';

  // 資料庫有回錯誤代碼時，整筆交易會取消；連線類代碼（08、40003、PGRST000～003）例外，結果不明。
  if (code === '57014' || /statement timeout/i.test(text))
    return build(503, '資料量大，超過資料庫時間上限被中斷', '重試通常仍會失敗，請通知系統管理員放寬時間上限');
  if (code === '55P03' || code === '40P01') return build(409, '有其他人同時在修改名單，資料被鎖住', '請稍後再試');
  if (code === '53200' || /out of shared memory/i.test(text)) return build(503, '資料庫資源不足', '請稍後再試，仍失敗請通知系統管理員');
  if (code === '42501') return build(503, `資料庫權限不足（原始訊息：${detail}）`, '請通知系統管理員');
  if (code === 'PGRST202' || code === '42883') return build(503, '資料庫尚未更新，找不到需要的函式', '請通知系統管理員更新資料庫');
  if (/^23[0-9A-Z]{3}$/.test(code)) return build(503, `資料不符合資料庫的限制（原始訊息：${detail}）`, '請把這段訊息提供給系統管理員，修正資料後再試');
  if (/^08[0-9A-Z]{3}$/.test(code) || code === '40003' || /^PGRST00\d$/.test(code) || (!code && NETWORK.test(text)))
    return build(503, `連線中斷（原始訊息：${detail}）`, checkFirst, unsure);
  if (/^([0-9A-Z]{5}|PGRST\d+)$/.test(code)) return build(503, `發生未預期的錯誤（原始訊息：${detail}）`, '請把這段訊息提供給系統管理員');
  return build(503, `發生未預期的錯誤（原始訊息：${detail}）`, checkFirst, unsure);
}
