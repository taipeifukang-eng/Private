// 分頁圖示、加到主畫面圖示與分頁標題，依「實際環境」切換（測試區帶橘點）。
// 環境來源與頂端「測試區」徽章相同：/api/workspace/session 回傳的 environment（DEV／PROD，後端依 Supabase 專案判斷）。
// 登入前拿不到環境，所以登入後把結果記在 localStorage，下次開頁（含登入頁）先套上次的環境。
const KEY = "fk-workspace-env";
const BASE_TITLE = "菁英作業台";

export function applyEnvironmentIcons(environment: string | null | undefined) {
  const dev = environment === "DEV";
  const dir = dev ? "dev" : "prod";
  const set = (id: string, href: string) => {
    const el = document.getElementById(id) as HTMLLinkElement | null;
    if (el) el.setAttribute("href", href);
  };
  set("fk-icon-svg", `./icons/${dir}/icon.svg`);
  set("fk-icon-png", `./icons/${dir}/favicon-32.png`);
  set("fk-apple-icon", `./icons/${dir}/apple-touch-icon.png`);
  set("fk-manifest", `./manifest-${dir}.webmanifest`);
  document.title = dev ? `${BASE_TITLE} · 測試區` : BASE_TITLE;
}

export function rememberEnvironment(environment: string | null | undefined) {
  applyEnvironmentIcons(environment);
  try {
    if (environment) localStorage.setItem(KEY, environment);
  } catch {
    /* 無痕模式等拿不到 localStorage 時略過 */
  }
}

export function applyRememberedEnvironment() {
  try {
    applyEnvironmentIcons(localStorage.getItem(KEY));
  } catch {
    applyEnvironmentIcons(null);
  }
}
