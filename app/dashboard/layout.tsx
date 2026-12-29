import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/app/auth/actions';
import { taskModulesEnabled } from '@/lib/workspace/task-modules';

// 很多舊頁面把沒權限的人導到 /dashboard，儀表板停用時一律改導回首頁；未登入者照舊到登入頁。
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  if (!taskModulesEnabled()) redirect((await getCurrentUser()).user ? '/' : '/login');
  return <>{children}</>;
}
