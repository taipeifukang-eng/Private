/** 員購匯入寫入失敗的原因，轉成使用者看得懂、也方便回報的說明。 */
export function importFailureReason(error: { code?: string | null; message?: string | null }): string {
  const message = String(error.message || '');
  if (message.startsWith('筆數或金額不符')) return message;
  if (error.code === '57014') return '資料庫處理時間超過上限，請稍後再試一次';
  if (error.code === '55P03') return '同一個月份正在被其他人匯入，請稍後再試一次';
  return `寫入資料庫時發生錯誤${error.code ? `（代碼 ${error.code}）` : ''}`;
}
