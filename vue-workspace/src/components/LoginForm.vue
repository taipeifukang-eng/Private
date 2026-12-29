<script setup lang="ts">
// 登入面板：工作台未登入畫面與公開頁 /login 共用。登入成功後交給呼叫端決定去哪裡。
import { onMounted, ref } from "vue";
import { api } from "../api";
import PublicShell from "./PublicShell.vue";
import LineStartButton from "./LineStartButton.vue";
const props = defineProps<{ bootError?: string; redirect?: string }>();
const emit = defineEmits<{ (e: "success"): void; (e: "retry"): void }>();
const email = ref(""),
  password = ref(""),
  error = ref(""),
  busy = ref(false),
  lineEnabled = ref(false);
// LINE 登入完成後要回到哪裡：登入頁帶進來的優先；工作台深連結保留 #/open/…；其他回工作台首頁。
const lineRedirect = () =>
  props.redirect ||
  (window.location.hash.startsWith("#/open/")
    ? window.location.pathname + window.location.hash
    : "/workspace/index.html");
onMounted(async () => {
  // 查不到開關狀態就當作沒開，畫面維持原樣。
  try {
    lineEnabled.value = (await api<{ enabled: boolean }>("auth/line/status")).enabled === true;
  } catch {
    lineEnabled.value = false;
  }
});
async function submit() {
  busy.value = true;
  error.value = "";
  try {
    await api("login", {
      method: "POST",
      body: JSON.stringify({ email: email.value.trim(), password: password.value }),
    });
    password.value = "";
    emit("success");
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <PublicShell
    title="登入菁英作業台"
    :lead="lineEnabled ? '請用 LINE 登入，或輸入電子郵件與密碼。' : '請輸入您的電子郵件與密碼。'"
  >
    <div v-if="props.bootError" class="notice error" role="alert">
      {{ props.bootError }}<button @click="emit('retry')">重新連線</button>
    </div>
    <div v-if="lineEnabled" class="line-login" data-testid="line-login">
      <LineStartButton purpose="login" :redirect="lineRedirect()" />
      <p class="line-divider"><span>或使用帳號密碼</span></p>
    </div>
    <form data-testid="login-form" @submit.prevent="submit">
      <label
        >帳號或電子郵件<input
          v-model="email"
          type="text"
          autocomplete="username"
          required
          autofocus /></label
      ><label
        >密碼<input
          v-model="password"
          type="password"
          autocomplete="current-password"
          required
      /></label>
      <p class="public-links"><a href="#/forgot-password" data-testid="login-forgot">忘記密碼？</a></p>
      <div v-if="error" class="notice error" role="alert">{{ error }}</div>
      <button class="primary" :disabled="busy">{{ busy ? "登入中…" : "登入工作台" }}</button>
    </form>
    <p class="public-links">還沒有帳號？<a href="#/register" data-testid="login-register">立即註冊</a></p>
  </PublicShell>
</template>
<style scoped>
.line-login {
  margin-top: 28px;
}
.line-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 24px 0 0;
  color: var(--muted);
  font-size: 13px;
}
.line-divider::before,
.line-divider::after {
  content: "";
  flex: 1;
  border-top: 1px solid var(--line);
}
.line-login + form {
  margin-top: 20px;
}
</style>
