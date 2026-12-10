import { getCurrentUser } from '@/app/auth/actions';
import GeneralAffairsShell from '@/components/general-affairs/GeneralAffairsShell';
import { canEnterGaCenterLegacy, GA_CENTER_DENIED_MESSAGE } from '@/lib/general-affairs/center-entry';

export default async function GeneralAffairsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user } = await getCurrentUser();

  // 第一期 A 組：舊版頁面也要有入口開關檢查（以 layout 一處完成，不逐頁複製）。沒登入的維持原行為（由各頁面／middleware 處理登入）。
  if (user?.id && !(await canEnterGaCenterLegacy(user.id))) {
    return (
      <div className="min-h-[calc(100vh-3.5rem)] bg-slate-50 p-6">
        <div role="alert" className="mx-auto max-w-xl rounded-lg border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          <p className="font-semibold">沒有總務服務中心權限</p>
          <p className="mt-2">{GA_CENTER_DENIED_MESSAGE}</p>
        </div>
      </div>
    );
  }

  return (
    <GeneralAffairsShell userId={user?.id || null}>
      {children}
    </GeneralAffairsShell>
  );
}
