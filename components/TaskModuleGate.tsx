import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/app/auth/actions';
import { TASK_MODULE_DISABLED_MESSAGE, taskModulesEnabled } from '@/lib/workspace/task-modules';

// 任務類舊頁面的 layout：停用時不渲染子頁面（不會載入任何任務資料），只顯示停用說明；未登入者照舊導去登入頁。
export default async function TaskModuleGate({ children }: { children: React.ReactNode }) {
  if (taskModulesEnabled()) return <>{children}</>;
  if (!(await getCurrentUser()).user) redirect('/login');
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-8">
      <div className="text-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-6">{TASK_MODULE_DISABLED_MESSAGE}</h1>
        <Link href="/" className="inline-block px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-semibold">
          回首頁
        </Link>
      </div>
    </div>
  );
}
