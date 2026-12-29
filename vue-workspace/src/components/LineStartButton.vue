<script setup lang="ts">
// 「使用 LINE 登入／綁定」按鈕：向伺服器取得 LINE 授權網址後整頁轉過去。登入面板與 LINE 公開頁共用。
import { onBeforeUnmount, onMounted, ref } from "vue";
import { api } from "../api";
const props = defineProps<{ purpose: "login" | "invite"; token?: string; redirect?: string; label?: string }>();
const busy = ref(false),
  error = ref("");
async function start() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const r = await api<{ url?: string; switchOrigin?: string }>("auth/line/start", {
      method: "POST",
      body: JSON.stringify({ purpose: props.purpose, token: props.token, redirect: props.redirect }),
    });
    // 目前的網址不是正式對外網址：帶著同一個路徑換過去，使用者在那邊再按一次。
    if (r.switchOrigin) {
      window.location.assign(r.switchOrigin + window.location.pathname + window.location.search + window.location.hash);
      return;
    }
    if (!r.url) throw new Error("無法開啟 LINE，請稍後再試");
    window.location.assign(r.url);
  } catch (e) {
    error.value = (e as Error).message;
    busy.value = false;
  }
}
// 從 LINE 按上一頁回來時（瀏覽器直接還原畫面），按鈕要能再按。
const restore = (e: PageTransitionEvent) => {
  if (e.persisted) busy.value = false;
};
onMounted(() => window.addEventListener("pageshow", restore));
onBeforeUnmount(() => window.removeEventListener("pageshow", restore));
</script>
<template>
  <div class="line-start">
    <button type="button" class="line-button" data-testid="line-start" :disabled="busy" @click="start">
      {{ busy ? "正在開啟 LINE…" : label || "使用 LINE 登入" }}
    </button>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.line-start {
  display: grid;
  gap: 12px;
}
.line-start .notice {
  margin: 0;
}
.line-button {
  width: 100%;
  min-height: 48px;
  font-size: 16px;
  font-weight: 700;
  background: #06c755;
  border-color: #06c755;
  color: #fff;
}
.line-button:hover:not(:disabled) {
  background: #05b34c;
}
</style>
