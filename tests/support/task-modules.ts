// 任務四模組（我的任務、儀表板、任務管理、已封存任務）的測試共用開關：與 lib/workspace/task-modules.ts 同一個環境變數。
// 要跑既有任務測試：啟動測試站與執行測試前都要設 NEXT_PUBLIC_TASK_MODULES_ENABLED=true。
export const TASK_MODULES_ON = process.env.NEXT_PUBLIC_TASK_MODULES_ENABLED === 'true';
export const TASK_SKIP_REASON = '任務四模組已停用（NEXT_PUBLIC_TASK_MODULES_ENABLED 不是 true）';
export const TASK_HREFS = ['/my-tasks', '/dashboard', '/admin/templates', '/admin/archived'];
export const TASK_LABELS = ['我的任務', '儀表板', '任務管理', '已封存任務'];
export const TASK_CAPABILITIES = ['tasks', 'dashboard', 'taskArchive', 'taskManagement'];
