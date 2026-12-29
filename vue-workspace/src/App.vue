<script setup lang="ts">
import {
  ref,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  Menu,
  Users,
  TrendingUp,
  PackageSearch,
  Plus,
  X,
  LogOut,
  PanelLeftClose,
  Sun,
  Moon,
  ExternalLink,
  WalletCards,
} from "lucide-vue-next";
import { api, ApiError } from "./api";
import { fallbackFor, legacyUrl, legacyUrlForKind } from "./legacy-link";
import { useSession, useWorkspace, type WorkTab } from "./stores";
import { WORKSPACE_NAV_KINDS } from "../../lib/workspace/page-kinds";
import { parsePrefill } from "../../lib/workspace/general-affairs/inventory-transfer-rules";
import SiteNotice from "./components/SiteNotice.vue";
import { SITE_NOTICE_EVENT, sessionNotOpen, showAdminOnlyBanner, type SiteNoticeKind } from "./site-state";
import Modal from "./components/Modal.vue";
import MyReimbursementsDialog from "./components/ga/MyReimbursementsDialog.vue";
import HomeView from "./components/HomeView.vue";
import LoginForm from "./components/LoginForm.vue";
import PendingActivation from "./components/PendingActivation.vue";
import {
  WORKSPACE_PAGES,
  WORKSPACE_PUBLIC_PAGES,
  isPageAllowed,
  pageUsesDefaultStore,
} from "./workspace-pages";
import { TASK_MODULE_DISABLED_MESSAGE, TASK_MODULE_KINDS } from "../../lib/workspace/task-modules";
const session = useSession(),
  work = useWorkspace(),
  router = useRouter(),
  route = useRoute();
const siteNotice = ref<SiteNoticeKind | null>(null);
function onSiteNotice(e: Event) {
  siteNotice.value = (e as CustomEvent<SiteNoticeKind>).detail;
}
const notOpen = computed(() => siteNotice.value ?? (sessionNotOpen(session.data) ? "not-open" : null));
const adminOnlyBanner = computed(() => showAdminOnlyBanner(session.data?.siteState, session.data?.isAdmin));
const booting = ref(true),
  bootError = ref(""),
  pendingBusy = ref(false),
  pendingError = ref("");
const menuOpen = ref(false),
  dark = ref(false),
  closing = ref<string[] | null>(null),
  closingBusy = ref(false),
  closeError = ref(""),
  logoutPending = ref(false),
  sessionError = ref("");
const closeTabs = computed(() =>
  work.tabs.filter((t) => closing.value?.includes(t.id)),
);
const closeDirty = computed(() => closeTabs.value.filter((t) => t.dirty));
const current = computed(() => work.tabs.find((t) => t.id === work.active));
const navigationSearch = ref("");
// ga-improve-b1 G4：任何登入者都能開「我的代墊款」（匯款帳戶與同仁代墊的請款單），不要求總務權限。
const showReimbursements = ref(false);
// M5 W20 Q8：舊網址（/activity-management、/activity-view/:id）轉進來的深連結。只接受白名單頁面；未登入時先登入再開。
const OPEN_LINK_KINDS: readonly WorkTab["kind"][] = ["activity-view", "activity-view-detail", "calendar", "ga-asset-scan", "ga-handover-sign", "ga-inventory-transfers", "ga-report-create", "ga-part-fulfillments", ...WORKSPACE_NAV_KINDS];
// WP5：舊版選單直接連到新版頁面（/workspace/index.html#/open/<kind>）。導覽 kind 全部接受；未知 kind 在 capturePendingOpen 被忽略（停在首頁）。open() 仍會套用逐頁回舊版的攔截。
const pendingOpen = ref<{ kind: WorkTab["kind"]; id?: string; focus?: string; google?: { result: string; detail: string }; date?: string; prefill?: Record<string, string>; assetToken?: string; fulfillmentId?: string } | null>(null);
function capturePendingOpen() {
  if (!route.meta.open) return;
  const kind = String(route.params.kind || "") as WorkTab["kind"];
  const id = route.params.id ? String(route.params.id) : undefined;
  // 任務明細頁本來不接受深連結；先記下來，停用時才開出「此功能已停用」（見 applyPendingOpen）。
  if (!OPEN_LINK_KINDS.includes(kind) && !TASK_MODULE_KINDS.includes(kind)) return;
  if ((kind === "activity-view-detail" || kind === "ga-asset-scan" || kind === "ga-handover-sign") && !id) return;
  const focus = String(route.query.focus || "");
  // M5 W24：Google 授權回調由舊站轉過來時帶著結果（只接受固定三種結果，說明文字截 300 字）。
  const googleResult = String(route.query.google_calendar || "");
  const google =
    kind === "calendar" && ["connected", "connected_with_errors", "error"].includes(googleResult)
      ? { result: googleResult, detail: String(route.query.google_detail || "").slice(0, 300) }
      : undefined;
  // 年度行事曆可指定開啟的日期（?date=YYYY-MM-DD，用於連結與測試）。
  const date = kind === "calendar" && /^\d{4}-\d{2}-\d{2}$/.test(String(route.query.date || "")) ? String(route.query.date) : undefined;
  // G13 庫存調撥單：舊網址參數（fromRequestId、requestNo、partId、quantity、sourceLocationId、destinationStoreId、reason、notes）完整保留，頁面開啟後由伺服端驗證並預填。
  const prefill = kind === "ga-inventory-transfers" ? parsePrefill(route.query as Record<string, unknown>) : undefined;
  // G14 新增需求（舊網址 ?assetToken=）、G17 料件處理中心（舊網址 ?fulfillmentId=）：參數契約沿用，頁面開啟後由伺服端驗證。
  const assetToken = kind === "ga-report-create" ? String(route.query.assetToken || "").trim().slice(0, 200) || undefined : undefined;
  const fulfillmentId = kind === "ga-part-fulfillments" && /^[0-9a-f-]{36}$/i.test(String(route.query.fulfillmentId || "")) ? String(route.query.fulfillmentId) : undefined;
  pendingOpen.value = { assetToken, fulfillmentId, kind, id, focus: focus === "marketing" || focus === "merchandise" ? focus : undefined, google, date, prefill: prefill && Object.keys(prefill).length ? (prefill as Record<string, string>) : undefined };
}
function applyPendingOpen() {
  const p = pendingOpen.value;
  if (!p || !session.data) return;
  pendingOpen.value = null;
  if (!OPEN_LINK_KINDS.includes(p.kind) && session.data.taskModules !== false) return;
  const tab = work.open(p.kind, "", p.id);
  if (p.focus) tab.payload = { focus: p.focus };
  if (p.prefill) tab.payload = { prefill: p.prefill };
  if (p.assetToken) tab.payload = { assetToken: p.assetToken };
  if (p.fulfillmentId) tab.payload = { fulfillmentId: p.fulfillmentId };
  if (p.google || p.date) tab.payload = { ...(p.google ? { google: p.google } : {}), ...(p.date ? { date: p.date } : {}) };
}
// 任務四模組停用（含明細頁）：不掛載頁面元件（不呼叫任務 API），只顯示停用說明。
function retired(tab: WorkTab) {
  return session.data?.taskModules === false && TASK_MODULE_KINDS.includes(tab.kind);
}
function goHome(tab: WorkTab) {
  work.remove([tab.id]);
  work.active = "";
}
function deniedMessage(tab: WorkTab) {
  if (session.expired) return "登入已過期，暫停顯示資料與儲存。";
  if (tab.kind.startsWith("activity-view")) return "您沒有權限查看活動檢視。如需使用，請聯絡管理員。";
  // M7/M8 G01：總務頁進頁前先擋，說明哪一頁、為什麼、找誰（舊版是先進頁才被擋）。
  if (tab.kind.startsWith("ga-")) return `您沒有「${tab.title}」的使用權限（總務服務中心需要對應的總務權限）。如需使用，請聯絡管理員或總務主管開通。`;
  return "此功能權限已變更，無法繼續查看或編輯。";
}
// 公開頁（D14）：不需登入，不啟動工作階段與頁籤機制。
const publicPage = computed(() =>
  route.meta.public
    ? WORKSPACE_PUBLIC_PAGES.find((p) => p.name === route.name)
    : undefined,
);
const menuButton = ref<HTMLButtonElement>();
const menuPanel = ref<HTMLElement>();
async function toggleNavigation() {
  if (menuOpen.value) { closeNavigation(); return; }
  navigationSearch.value = '';
  menuOpen.value = true;
  void refreshSession(); // M9 N2：開選單時重新讀取 session，備援開關的變更不必等 60 秒輪詢
  await nextTick();
  menuPanel.value?.querySelector<HTMLInputElement>('input')?.focus();
}
function closeNavigation(restore = true) {
  menuOpen.value = false;
  if (restore) menuButton.value?.focus();
}
function navigationBlur(event: FocusEvent) {
  const next = event.relatedTarget as Node | null;
  if (next && !menuPanel.value?.contains(next) && next !== menuButton.value) closeNavigation(false);
}
const navigation = computed(() =>
  (session.data?.navigation || [])
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          !navigationSearch.value.trim() ||
          (group.label + item.label).includes(navigationSearch.value.trim()),
      ),
    }))
    .filter((group) => group.items.length),
);
function legacyHref(href: string) {
  return legacyUrl(session.data?.integrated, href);
}
// M9 C2：目前頁籤的「回舊版」連結（沒有舊版對應的頁面為 null，不顯示）。
const currentLegacy = computed(() => (current.value && !retired(current.value) ? legacyUrlForKind(current.value.kind, session.data?.integrated) : null));
// M9 N2：已開啟的頁籤若其頁面被切回舊版，顯示通知與舊版連結。
function tabFallback(tab: WorkTab) {
  return fallbackFor(tab.kind, session.data?.pageFallbacks, session.data?.integrated);
}
let timer: ReturnType<typeof setInterval>;
async function boot() {
  booting.value = true;
  bootError.value = "";
  try {
    await session.refresh();
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401))
      bootError.value = (e as Error).message;
  } finally {
    booting.value = false;
  }
}
async function loggedIn() {
  await session.refresh();
  work.clear();
  await router.replace("/");
  applyPendingOpen();
}
// M5 Q15：待開通帳號的說明頁：重新檢查（管理員可能剛開通）與登出。
async function recheckPending() {
  pendingBusy.value = true;
  pendingError.value = "";
  try {
    await session.refresh();
  } catch (e) {
    pendingError.value = (e as Error).message;
  } finally {
    pendingBusy.value = false;
  }
}
async function pendingLogout() {
  pendingBusy.value = true;
  pendingError.value = "";
  try {
    await api("logout", { method: "POST", body: "{}" });
    work.clear();
    session.data = null;
    session.expired = false;
    await router.replace("/");
  } catch (e) {
    pendingError.value = (e as Error).message;
  } finally {
    pendingBusy.value = false;
  }
}
async function refreshSession() {
  if (!session.data) return;
  try {
    await session.refresh();
    sessionError.value = "";
  } catch (e) {
    sessionError.value = (e as Error).message;
    if (e instanceof ApiError && e.status === 401) session.expired = true;
  }
}
function expire() {
  if (session.data) {
    session.expired = true;
    sessionError.value = "登入已過期，請先保留需要的內容，再重新登入。";
  }
}
function open(kind: WorkTab["kind"]) {
  work.open(kind, pageUsesDefaultStore(kind) ? session.defaultStore : "");
  closeNavigation();
}
function allowed(tab: WorkTab) {
  return isPageAllowed(tab.kind, session.data?.capabilities, session.expired);
}
function requestClose(ids: string[], logout = false) {
  if (closingBusy.value || work.tabs.some((t) => ids.includes(t.id) && t.busy))
    return;
  closeError.value = "";
  logoutPending.value = logout;
  if (work.tabs.some((t) => ids.includes(t.id) && t.dirty)) {
    closing.value = ids;
    return;
  }
  if (logout) {
    closing.value = ids;
    void finishClose(false);
  } else work.remove(ids);
}
async function finishClose(save: boolean) {
  closingBusy.value = true;
  closeError.value = "";
  try {
    if (save) {
      for (const tab of closeDirty.value) {
        if (!tab.save || !(await tab.save())) {
          work.active = tab.id;
          closeError.value = `「${tab.title}」尚未儲存成功，所有頁籤仍保留。`;
          return;
        }
      }
    }
    if (logoutPending.value) {
      await api("logout", { method: "POST", body: "{}" });
      work.clear();
      session.data = null;
      session.expired = false;
      sessionError.value = "";
      await router.replace("/");
    } else work.remove(closing.value || []);
    closing.value = null;
    logoutPending.value = false;
  } catch (e) {
    closeError.value = (e as Error).message;
  } finally {
    closingBusy.value = false;
  }
}
function cancelClose() {
  if (!closingBusy.value) {
    closing.value = null;
    logoutPending.value = false;
    closeError.value = "";
  }
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (work.dirty.length || work.tabs.some((t) => t.busy)) {
    event.preventDefault();
    event.returnValue = "";
  }
}
function toggleTheme() {
  dark.value = !dark.value;
  document.documentElement.dataset.theme = dark.value ? "dark" : "light";
  try {
    localStorage.setItem("fk-workspace-theme", dark.value ? "dark" : "light");
  } catch {}
}
watch(
  () => work.active,
  async (id) => {
    const target = id ? `/work/${id}` : "/";
    if (route.path !== target) await router.push(target);
    await nextTick();
    document
      .querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  },
);
watch(
  () => route.path,
  (path) => {
    if (route.meta.public) return;
    const id = path.split("/")[2];
    if (id && work.tabs.some((t) => t.id === id)) work.active = id;
    else if (path === "/") work.active = "";
    else void router.replace("/");
  },
);
function tabKeys(event: KeyboardEvent, index: number) {
  let next = index;
  if (event.key === "ArrowRight") next = (index + 1) % work.tabs.length;
  else if (event.key === "ArrowLeft")
    next = (index + work.tabs.length - 1) % work.tabs.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = work.tabs.length - 1;
  else return;
  event.preventDefault();
  work.active = work.tabs[next].id;
  void nextTick(() =>
    (
      document.querySelector(
        '[role="tab"][aria-selected="true"]',
      ) as HTMLElement
    )?.focus(),
  );
}
let initialized = false;
async function init() {
  if (initialized) return;
  initialized = true;
  try {
    dark.value = localStorage.getItem("fk-workspace-theme") === "dark";
    document.documentElement.dataset.theme = dark.value ? "dark" : "light";
  } catch {}
  window.addEventListener("beforeunload", beforeUnload);
  window.addEventListener("workspace-session-expired", expire);
  window.addEventListener(SITE_NOTICE_EVENT, onSiteNotice);
  window.addEventListener("focus", refreshSession);
  timer = setInterval(refreshSession, 60000);
  capturePendingOpen();
  await boot();
  if (route.path !== "/") await router.replace("/");
  applyPendingOpen();
}
onMounted(async () => {
  await router.isReady();
  if (route.meta.public) {
    booting.value = false;
    return;
  }
  await init();
});
// 首次載入為公開頁時略過初始化；之後切到工作台路由要補跑一次（session、監聽、主題）。
watch(
  () => route.meta.public,
  (isPublic) => {
    if (!isPublic && !initialized) {
      booting.value = true;
      void init();
    }
  },
);
onBeforeUnmount(() => {
  clearInterval(timer);
  window.removeEventListener("beforeunload", beforeUnload);
  window.removeEventListener("workspace-session-expired", expire);
  window.removeEventListener(SITE_NOTICE_EVENT, onSiteNotice);
  window.removeEventListener("focus", refreshSession);
});
</script>
<template>
  <component
    :is="publicPage.component"
    v-if="publicPage"
    :params="route.params"
  />
  <div v-else-if="booting" class="boot" role="status">正在開啟菁英作業台…</div>
  <SiteNotice v-else-if="notOpen" :kind="notOpen" :integrated="session.data?.integrated" :name="session.data?.user.name" />
  <LoginForm v-else-if="!session.data" :boot-error="bootError" @success="loggedIn" @retry="boot" />
  <PendingActivation
    v-else-if="session.data.pendingActivation"
    :name="session.data.user.name"
    :busy="pendingBusy"
    :error="pendingError"
    @recheck="recheckPending"
    @logout="pendingLogout"
  />
  <div v-else class="app-shell catalog-shell" @keydown.esc="menuOpen && closeNavigation()">
    <header class="topbar">
      <button ref="menuButton" class="menu-toggle" aria-controls="workspace-menu" :aria-expanded="menuOpen" @click="toggleNavigation">
        <Menu :size="18" /><span>選單</span></button
      ><a
        class="brand"
        href="#/"
        @click.prevent="
          work.active = '';
          router.push('/');
        "
        ><b>FK</b><span>菁英作業台</span></a
      ><span v-if="session.data.environment === 'DEV'" class="environment">測試區</span>
      <div class="topbar-spacer" />
      <label class="context-picker"
        ><span>新頁預設門市</span
        ><select aria-label="新頁預設門市" v-model="session.defaultStore">
          <option value="">全部可查看門市</option>
          <option v-for="s in session.data.stores" :key="s.id" :value="s.id">
            {{ s.store_code }} {{ s.short_name || s.store_name }}
          </option>
        </select></label
      ><button
        class="icon-button"
        :aria-label="dark ? '切換淺色模式' : '切換深色模式'"
        @click="toggleTheme"
      >
        <Sun v-if="dark" :size="18" /><Moon v-else :size="18" /></button
      ><button
        class="icon-button"
        aria-label="我的代墊款"
        title="我的代墊款"
        data-testid="open-my-reimbursements"
        @click="showReimbursements = true"
      >
        <WalletCards :size="18" /></button
      ><span class="user-name">{{ session.data.user.name }}</span
      ><button
        class="icon-button"
        aria-label="登出"
        @click="
          requestClose(
            work.tabs.map((t) => t.id),
            true,
          )
        "
      >
        <LogOut :size="18" />
      </button>
    </header>
    <div v-if="menuOpen" class="catalog-backdrop" aria-hidden="true" @click="closeNavigation()" />
    <nav v-if="menuOpen" id="workspace-menu" ref="menuPanel" class="workspace-menu" aria-label="全站功能選單" @focusout="navigationBlur">
      <div class="catalog-toolbar"><label>搜尋功能<input v-model="navigationSearch" type="search" placeholder="輸入模組或功能名稱" /></label><span class="muted">選擇功能後，選單會自動收回</span><button class="catalog-close" aria-label="關閉選單" @click="closeNavigation()"><X :size="18" /></button></div>
      <div class="catalog-grid">
        <section v-for="group in navigation" :key="group.label" class="catalog-group">
          <h2>{{ group.label }}</h2>
          <ul><li v-for="item in group.items" :key="item.href">
            <button v-if="item.kind" class="catalog-item" :class="{selected: current?.kind === item.kind || (item.kind === 'campaigns' && current?.kind === 'campaign-edit')}" :aria-current="current?.kind === item.kind ? 'page' : undefined" :disabled="session.expired" :title="item.label" @click="open(item.kind)"><span>{{item.label}}</span></button>
            <a v-else class="catalog-item" :href="legacyHref(item.href)" target="_blank" rel="noopener" :title="item.label + (item.fallback ? '（暫時使用舊版，另開分頁）' : '（原測試頁，另開分頁）')" :data-fallback="item.fallback ? 'true' : undefined" @click="closeNavigation()"><span>{{item.label}}</span><ExternalLink :size="13" /><span class="sr-only">{{ item.fallback ? '（暫時使用舊版，另開分頁）' : '（原測試頁，另開分頁）' }}</span></a>
          </li></ul>
        </section>
      </div>
      <p v-if="!navigation.length" class="catalog-empty" role="status">沒有符合搜尋條件的功能。</p>
      <footer class="catalog-footer"><a :href="legacyHref('/')" target="_blank" rel="noopener" @click="closeNavigation()">返回原測試站 <ExternalLink :size="13" /></a><small>↗ 原測試頁另開分頁</small></footer>
    </nav>
    <section class="workspace">
      <div class="tab-strip">
        <div class="tab-scroll" role="tablist" aria-label="開啟中的工作">
          <div
            v-for="(tab, index) in work.tabs"
            :key="tab.id"
            class="tab"
            :class="{ active: work.active === tab.id }"
          >
            <button
              role="tab"
              :id="'tab-' + tab.id"
              :aria-controls="'panel-' + tab.id"
              :aria-selected="work.active === tab.id"
              :tabindex="work.active === tab.id ? 0 : -1"
              @click="work.active = tab.id"
              @keydown="tabKeys($event, index)"
              :title="tab.title"
            >
              <span>{{ tab.title }}</span
              ><span v-if="tab.dirty" class="dirty-marker" aria-label="尚未儲存"
                >＊</span
              ></button
            ><button
              class="tab-close"
              :aria-label="'關閉 ' + tab.title"
              :disabled="tab.busy"
              @click="requestClose([tab.id])"
            >
              <X :size="14" />
            </button>
          </div>
          <span v-if="!work.tabs.length" class="tabs-empty"
            >尚未開啟工作頁</span
          >
        </div>
        <a
          v-if="currentLegacy"
          class="legacy-link"
          data-testid="back-to-legacy"
          :href="currentLegacy"
          target="_blank"
          rel="noopener"
          title="在新分頁開啟這一頁的舊版（目前的新版頁籤與未存內容會保留）"
          ><span>回舊版</span><ExternalLink :size="12" /><span class="sr-only">（另開分頁）</span></a
        >
        <details v-if="work.tabs.length" class="tab-tools">
          <summary aria-label="頁籤管理"><PanelLeftClose :size="18" /></summary>
          <div>
            <button
              @click="
                requestClose(
                  work.tabs
                    .filter((t) => t.id !== work.active)
                    .map((t) => t.id),
                )
              "
            >
              關閉其他頁籤</button
            ><button @click="requestClose(work.tabs.map((t) => t.id))">
              關閉全部頁籤
            </button>
          </div>
        </details>
      </div>
      <div v-if="sessionError" class="session-notice" role="alert">
        {{ sessionError
        }}<button v-if="!session.expired" @click="refreshSession">重試</button
        ><button
          v-else
          @click="
            requestClose(
              work.tabs.map((t) => t.id),
              true,
            )
          "
        >
          離開並重新登入
        </button>
      </div>
      <div v-if="adminOnlyBanner" class="session-notice" role="status" data-testid="admin-only-banner">目前僅管理員可用，其他同仁尚未開放。</div>
      <div v-if="work.fallbackNotice" class="session-notice fallback-banner" role="status" data-testid="fallback-open-notice">
        「{{ work.fallbackNotice.title }}」目前由系統管理員暫時切回舊版<template v-if="work.fallbackNotice.reason">（{{ work.fallbackNotice.reason }}）</template>，請改用舊版。<a :href="work.fallbackNotice.href" target="_blank" rel="noopener" @click="work.fallbackNotice = null">開啟舊版 <ExternalLink :size="12" /></a
        ><button @click="work.fallbackNotice = null">知道了</button>
      </div>
      <main v-if="!current" class="welcome">
        <HomeView />
      </main>
      <section
        v-for="tab in work.tabs"
        :key="tab.id"
        v-show="work.active === tab.id"
        :id="'panel-' + tab.id"
        role="tabpanel"
        :aria-labelledby="'tab-' + tab.id"
        class="work-page"
      >
        <div v-if="retired(tab)" class="notice" role="status" data-testid="task-module-disabled">
          {{ TASK_MODULE_DISABLED_MESSAGE }} <button @click="goHome(tab)">回首頁</button>
        </div>
        <div v-else-if="!allowed(tab)" class="notice error" role="alert">
          {{ deniedMessage(tab) }}
        </div>
        <div v-if="tabFallback(tab)" class="notice" role="status" data-testid="tab-fallback-notice">
          此頁已由系統管理員暫時切回舊版<template v-if="tabFallback(tab)?.reason">（{{ tabFallback(tab)?.reason }}）</template>，請改用舊版。<a v-if="tabFallback(tab)?.href" :href="tabFallback(tab)?.href || undefined" target="_blank" rel="noopener">開啟舊版 <ExternalLink :size="12" /></a>
          <span v-if="tab.dirty">　這個頁籤有尚未儲存的內容，已為你保留，儲存或關閉後請改用舊版。</span>
        </div>
        <div v-if="!retired(tab)" v-show="allowed(tab) && (!tabFallback(tab) || tab.dirty)">
          <component :is="WORKSPACE_PAGES[tab.kind].component" :tab="tab" />
        </div>
      </section>
    </section>
    <MyReimbursementsDialog v-if="showReimbursements" @close="showReimbursements = false" />
    <Modal
      v-if="closing"
      :title="logoutPending ? '離開工作台前確認' : '關閉工作頁前確認'"
      :busy="closingBusy"
      @cancel="cancelClose"
      ><p>
        {{
          closeDirty.length
            ? "以下工作尚未儲存。請選擇如何處理。"
            : "確認離開目前工作台。"
        }}
      </p>
      <p v-if="closeDirty.every(t=>t.kind==='movement-draft')">目前是驗證草稿，尚未開放提交；關閉頁籤後內容會捨棄。</p>
      <p v-else-if="closeDirty.some((t) => t.submitOnly)">
        {{closeDirty.every(t=>t.kind==='improvement-detail') ? '改善回報' : '此操作'}}需回到工作頁確認提交；目前填寫內容會保留至關閉頁籤。
      </p>
      <ul class="dirty-list">
        <li v-for="tab in closeDirty" :key="tab.id">{{ tab.title }}</li>
      </ul>
      <div v-if="closeError" class="notice error" role="alert">
        {{ closeError }}
      </div>
      <div class="dialog-actions">
        <button :disabled="closingBusy" @click="cancelClose">繼續編輯</button
        ><button
          class="danger"
          :disabled="closingBusy"
          @click="finishClose(false)"
        >
          {{ closeDirty.length ? "放棄修改並" : ""
          }}{{ logoutPending ? "登出" : "關閉" }}</button
        ><button
          v-if="
            closeDirty.length &&
            !session.expired &&
            !closeDirty.some((t) => t.submitOnly)
          "
          class="primary"
          :disabled="closingBusy"
          @click="finishClose(true)"
        >
          {{
            closingBusy
              ? "處理中…"
              : "全部儲存後" + (logoutPending ? "登出" : "關閉")
          }}
        </button>
      </div></Modal
    >
  </div>
</template>
