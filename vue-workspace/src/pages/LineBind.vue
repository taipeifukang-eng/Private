<script setup lang="ts">
// 公開頁 /line-bind：LINE 確認身分後回到這裡，輸入員工編號完成綁定。憑伺服器設的 httpOnly cookie 認人。
import { computed, onMounted, ref } from "vue";
import { api, ApiError } from "../api";
import { safeInternalPath } from "../../../lib/workspace/auth-public";
import PublicShell from "../components/PublicShell.vue";
import LineStartButton from "../components/LineStartButton.vue";
defineProps<{ params: Record<string, unknown> }>();
type Info = { lineName: string; linePicture: string | null; name: string; remaining: number };
const loading = ref(true),
  info = ref<Info | null>(null),
  code = ref(""),
  busy = ref(false),
  error = ref(""),
  blocked = ref(false),
  bound = ref(false),
  remaining = ref<number | null>(null);
// 這些原因重輸員工編號也沒用，收起表單。
const FINAL_CODES = [
  "invite_invalid", "invite_expired", "invite_locked", "already_bound", "line_taken", "admin_target",
  "no_employee_code", "duplicate_employee_code", "disabled", "ticket_invalid", "state_invalid", "not_found",
];
const canSubmit = computed(() => !busy.value && !!code.value.trim());
async function load() {
  loading.value = true;
  error.value = "";
  try {
    info.value = await api<Info>("auth/line/bind");
    remaining.value = info.value.remaining;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
async function submit() {
  if (!canSubmit.value) return;
  busy.value = true;
  error.value = "";
  try {
    const r = await api<{ success: boolean; loggedIn: boolean; redirect?: string }>("auth/line/bind", {
      method: "POST",
      body: JSON.stringify({ employeeCode: code.value.trim() }),
    });
    if (r.loggedIn) enter(safeInternalPath(r.redirect) || "/workspace/index.html");
    else bound.value = true;
  } catch (e) {
    error.value = (e as Error).message;
    const data = e instanceof ApiError ? e.data : undefined;
    if (typeof data?.remaining === "number") remaining.value = data.remaining;
    blocked.value = FINAL_CODES.includes(data?.code);
  } finally {
    busy.value = false;
  }
}
// 整頁重新載入，讓工作台用剛建立的登入狀態開啟（同一路徑只換 hash 時瀏覽器不會自己重載）。
function enter(target: string) {
  const url = new URL(target, window.location.origin);
  if (url.pathname === window.location.pathname) {
    window.history.replaceState(null, "", url);
    window.location.reload();
  } else window.location.replace(url);
}
onMounted(load);
</script>
<template>
  <PublicShell title="確認員工編號" lead="最後一步：輸入您的員工編號完成綁定。">
    <div class="line-page" data-testid="line-bind">
      <p v-if="loading" role="status">載入中…</p>
      <template v-else-if="bound">
        <p class="notice success" role="status">LINE 帳號已綁定完成。請按下面的按鈕用 LINE 登入。</p>
        <LineStartButton purpose="login" redirect="/workspace/index.html" />
      </template>
      <template v-else-if="info">
        <div class="line-profile">
          <img v-if="info.linePicture" :src="info.linePicture" alt="" referrerpolicy="no-referrer" />
          <div>
            <span class="muted">您的 LINE</span><strong>{{ info.lineName }}</strong>
          </div>
        </div>
        <p>
          綁定到：<strong>{{ info.name }}</strong>
        </p>
        <p v-if="error" class="notice error" role="alert">{{ error }}</p>
        <p v-if="blocked" class="muted">請聯絡管理員協助。</p>
        <form v-else @submit.prevent="submit">
          <label
            >員工編號<input
              v-model="code"
              type="text"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck="false"
              maxlength="50"
              required
              data-testid="line-employee-code"
          /></label>
          <!-- 輸入錯誤時伺服器訊息已寫剩餘次數，不重複顯示 -->
          <p v-if="remaining !== null && !error" class="muted">還可以嘗試 {{ remaining }} 次，超過後連結會失效。</p>
          <button class="primary" :disabled="!canSubmit">{{ busy ? "綁定中…" : "完成綁定" }}</button>
        </form>
      </template>
      <template v-else>
        <p class="notice error" role="alert">{{ error }}</p>
        <p class="muted">請回到管理員傳給您的綁定連結，重新開啟一次。</p>
        <button type="button" @click="load">重試</button>
      </template>
    </div>
  </PublicShell>
</template>
<style scoped>
.line-page {
  display: grid;
  gap: 16px;
  margin-top: 24px;
}
.line-page p {
  margin: 0;
}
/* 蓋掉公開頁表單的上下留白，版面由外層 gap 控制 */
.line-page form {
  margin: 0;
  gap: 14px;
}
/* 手機避免聚焦時自動放大 */
.line-page input {
  font-size: 16px;
}
.line-profile {
  display: flex;
  align-items: center;
  gap: 14px;
}
.line-profile img {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  object-fit: cover;
}
.line-profile span,
.line-profile strong {
  display: block;
  overflow-wrap: anywhere;
}
.line-profile strong {
  font-size: 18px;
}
</style>
