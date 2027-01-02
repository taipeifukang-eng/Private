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

export type MonthlyStoreRun = { mode: 'init' | 'recompute'; dryRun?: boolean };

/**
 * 結果裡逐店的 error 欄（資料庫的 SQLERRM，多半是英文）轉成「原因＋該怎麼做（原始訊息）」。
 * 在畫面顯示時轉換，所以歷史紀錄裡存的舊訊息也適用。
 */
export function monthlyStoreErrorText(raw: unknown, run: MonthlyStoreRun): string {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const name = run.mode === 'init' ? '初始化' : '重算';
  const again = run.dryRun
    ? '預覽沒有寫入任何資料，請稍後再預覽一次'
    : run.mode === 'init'
      ? '成功的門市已建好，再執行一次初始化只會補失敗的門市'
      : '成功的門市已更新，這家門市沒有變動，請稍後再執行一次重算';
  const admin = '請把原始訊息提供給系統管理員';
  const [reason, next] = storeErrorReason(text, name, again, admin);
  return `${reason}。${next}（原始訊息：${clip(text)}）`;
}

function storeErrorReason(text: string, name: string, again: string, admin: string): [string, string] {
  if (/out of shared memory|out of memory|too many (clients|connections)|could not resize|no space left/i.test(text))
    return ['資料庫資源不足，這家門市沒有處理', `${again}；仍失敗請通知系統管理員`];
  if (/statement timeout/i.test(text)) return ['超過資料庫時間上限被中斷', `${again}；仍失敗請通知系統管理員`];
  if (/lock timeout|deadlock detected|could not obtain lock|could not serialize/i.test(text))
    return ['有其他人同時在修改這家門市的資料', again];
  if (text.includes('WORKSPACE_NOT_INITIALIZED')) return ['這家門市本月名單尚未初始化', '請先對這家門市執行初始化'];
  if (text.includes('WORKSPACE_BUSY')) return [`這個月份已有人正在執行${name}`, '請稍後再試'];
  if (text.includes('WORKSPACE_TOO_EARLY')) return ['這個月份還不能建立名單', '請在次月 1 號（台北時間）之後再執行'];
  if (text.includes('WORKSPACE_NOT_FOUND')) return ['找不到這家門市', '請重新整理頁面後再試'];
  if (text.includes('WORKSPACE_INVALID')) return ['這家門市有資料不符合規則（例如員工編號或日期）', `請檢查人員異動與名單；找不到原因${admin}`];
  if (/duplicate key value/i.test(text)) return ['名單裡出現重複的資料', `請檢查這家門市的名單與人員異動是否重複登錄；找不到原因${admin}`];
  if (/violates .*constraint|value too long|invalid input/i.test(text)) return ['有資料不符合資料庫的限制', `請檢查這家門市的名單與人員異動；找不到原因${admin}`];
  if (/permission denied/i.test(text)) return ['資料庫權限不足', '請通知系統管理員'];
  if (/(relation|column|function) .* does not exist/i.test(text)) return ['資料庫尚未更新', '請通知系統管理員更新資料庫'];
  return ['發生未預期的錯誤，這家門市沒有處理', `${again}；仍失敗${admin}`];
}

/** 結果摘要的警告（「某某失敗：SQLERRM」）：保留前段中文，後段訊息轉成白話。 */
export function monthlyInitWarningText(raw: unknown): string {
  const text = String(raw ?? '');
  const match = /^(.*?失敗)：([\s\S]*)$/.exec(text);
  if (!match) return text;
  const detail = match[2].replace(/\s+/g, ' ').trim();
  const [reason] = storeErrorReason(detail, '初始化', '', '');
  const short = reason.startsWith('發生未預期') ? '發生未預期的錯誤' : reason.replace('，這家門市沒有處理', '');
  // 升遷沒套用時名單仍照常建立（職位可能是舊的），再初始化只補缺漏、不會改已建好的列，要用重算。
  const next = match[1].startsWith('升遷生效')
    ? '名單仍會建立，但到期升遷人員的職位可能是舊的；請通知系統管理員排除原因，之後執行「全門市依異動重算」並核對升遷人員的職位'
    : '名單本身不受影響，請再執行一次初始化；仍失敗請通知系統管理員';
  return `${match[1]}：${short}。${next}（原始訊息：${clip(detail)}）`;
}
