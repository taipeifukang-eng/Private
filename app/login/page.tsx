'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { signIn } from '@/app/auth/actions';
import { LogIn, Mail, Lock, Activity } from 'lucide-react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { safeRedirectPath as safeLineRedirect } from '@/lib/workspace/auth-public';

export default function LoginPage() {
  const isDevLogin = process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://mjpdfpxqttbhzeimmtqr.supabase.co';
  const router = useRouter();
  const [formData, setFormData] = useState({
    email: '',
    password: '',
  });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [storeCount, setStoreCount] = useState<number | null>(null);
  const [lineEnabled, setLineEnabled] = useState(false);
  const [lineBusy, setLineBusy] = useState(false);

  useEffect(() => {
    // 查不到開關狀態就當作沒開，畫面維持原樣。
    fetch('/api/workspace/auth/line/status', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setLineEnabled(data?.enabled === true))
      .catch(() => setLineEnabled(false));
    // 從 LINE 按上一頁回來時（瀏覽器直接還原畫面），按鈕要能再按。
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) setLineBusy(false);
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  const handleLineLogin = async () => {
    setError('');
    setLineBusy(true);
    try {
      const redirect = safeLineRedirect(new URLSearchParams(window.location.search).get('redirect')) || '/';
      const res = await fetch('/api/workspace/auth/line/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: 'login', redirect }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '服務暫時無法使用，請重試');
      // 目前的網址不是正式對外網址：帶著同一個路徑換過去，使用者在那邊再按一次。
      if (data.switchOrigin) {
        window.location.assign(data.switchOrigin + window.location.pathname + window.location.search + window.location.hash);
        return;
      }
      if (!data.url) throw new Error('無法開啟 LINE，請稍後再試');
      window.location.assign(data.url);
    } catch (err: any) {
      setError(err.message || '發生錯誤');
      setLineBusy(false);
    }
  };

  useEffect(() => {
    const supabase = createClient();
    supabase
      .from('stores')
      .select('id', { count: 'exact', head: true })
      .eq('is_active', true)
      .then(({ count }) => {
        if (count !== null) setStoreCount(count);
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);

    try {
      const result = await signIn(formData);

      if (result.success) {
        // Redirect based on user role
        // The signIn action returns user data if successful
        const redirectPath = new URLSearchParams(window.location.search).get('redirect');
        const safeRedirectPath = redirectPath?.startsWith('/') && !redirectPath.startsWith('//')
          ? redirectPath
          : '/';
        router.push(safeRedirectPath);
        router.refresh();
      } else {
        setError(result.error || '登入失敗');
      }
    } catch (err: any) {
      setError(err.message || '發生錯誤');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 p-4">
      <div className="bg-white/95 backdrop-blur-sm rounded-2xl shadow-2xl p-8 w-full max-w-md border border-white/20">
        {/* Logo */}
        <div className="flex items-center justify-center mb-5">
          <div className="w-16 h-16 bg-gradient-to-br from-slate-800 to-slate-900 rounded-2xl flex items-center justify-center border border-amber-500/30 shadow-lg">
            <LogIn className="w-8 h-8 text-amber-400" />
          </div>
        </div>

        <h1 className="text-2xl font-black text-center text-slate-900 mb-1 tracking-wide">
          歡迎登入，富康菁英主管
        </h1>

        {/* 動態歡迎訊息 */}
        <div className="flex items-center justify-center gap-2 mb-6">
          <Activity className="w-4 h-4 text-amber-500 animate-pulse" />
          <p className="text-sm text-slate-500">
            {storeCount !== null
              ? `正在同步 ${storeCount} 間門市的營運脈動...`
              : '正在同步門市營運脈動...'}
          </p>
        </div>

        {error && (
          <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
            {error}
          </div>
        )}

        {lineEnabled && (
          <>
            <button
              type="button"
              onClick={handleLineLogin}
              disabled={lineBusy}
              data-testid="line-start"
              className="w-full py-3 bg-[#06C755] hover:bg-[#05b34c] text-white rounded-xl disabled:opacity-60 disabled:cursor-not-allowed transition-all font-bold tracking-wider shadow-lg"
            >
              {lineBusy ? '正在開啟 LINE…' : '使用 LINE 登入'}
            </button>
            <div className="flex items-center gap-3 my-5 text-xs text-slate-400">
              <span className="flex-1 border-t border-slate-200" />
              或使用帳號密碼
              <span className="flex-1 border-t border-slate-200" />
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              {isDevLogin ? '帳號或電子郵件' : '電子郵件'}
            </label>
            <div className="relative">
              <Mail className="absolute left-3 top-3 w-5 h-5 text-slate-400" />
              <input
                type={isDevLogin ? "text" : "email"}
                required
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                className="w-full pl-10 pr-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-transparent outline-none transition-all"
                placeholder={isDevLogin ? "administrator 或電子郵件" : "your@email.com"}
                disabled={isLoading}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              密碼
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-3 w-5 h-5 text-slate-400" />
              <input
                type="password"
                required
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="w-full pl-10 pr-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-transparent outline-none transition-all"
                placeholder="輸入您的密碼"
                disabled={isLoading}
              />
            </div>
            <div className="mt-2 text-right">
              <Link
                href="/forgot-password"
                className="text-sm text-amber-600 hover:text-amber-800 font-medium"
              >
                忘記密碼？
              </Link>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3 bg-gradient-to-r from-slate-800 to-slate-900 text-white rounded-xl hover:from-slate-700 hover:to-slate-800 disabled:from-slate-400 disabled:to-slate-400 disabled:cursor-not-allowed transition-all font-bold tracking-wider shadow-lg"
          >
            {isLoading ? '登入中...' : '登入系統'}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-slate-500">
          還沒有帳號？{' '}
          <Link href="/register" className="text-amber-600 hover:text-amber-800 font-semibold">
            立即註冊
          </Link>
        </p>

        <div className="mt-4 pt-4 border-t border-slate-200">
          <Link
            href="/"
            className="block text-center text-sm text-slate-500 hover:text-slate-800"
          >
            返回首頁
          </Link>
        </div>
      </div>
    </div>
  );
}
