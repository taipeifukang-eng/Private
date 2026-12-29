// 「我的任務、儀表板、任務管理、已封存任務」四個功能模組的總開關（資料、權限碼、角色授權都保留不動）。
// 只有 NEXT_PUBLIC_TASK_MODULES_ENABLED 等於 "true" 才啟用，沒設就是停用；要恢復就設成 true 後重新部署。
// 必須寫成完整的 process.env.NEXT_PUBLIC_… 字樣，Next 才會把值帶進瀏覽器端（舊版選單會用到）。
export const taskModulesEnabled = () => process.env.NEXT_PUBLIC_TASK_MODULES_ENABLED === "true";

export const TASK_MODULE_DISABLED_MESSAGE = "此功能已停用";

/** 停用時一併關閉的工作台頁面種類（含明細頁）。 */
export const TASK_MODULE_KINDS: readonly string[] = [
  "my-tasks",
  "dashboard",
  "task-management",
  "task-archive",
  "task-copy",
  "task-assign",
  "task-template-editor",
  "task-management-detail",
  "task-archive-detail",
  "task-runner",
];
