<script setup lang="ts">
// 公開頁 /line-result?code=…：LINE 登入或本人綁定的結果。只認固定的代碼，不顯示網址上的任意文字。
import { computed } from "vue";
import { useRoute } from "vue-router";
import { LINE_ERROR_TEXT } from "../../../lib/workspace/line-login/rules";
import PublicShell from "../components/PublicShell.vue";
defineProps<{ params: Record<string, unknown> }>();
const route = useRoute();
const code = computed(() => String(route.query.code ?? ""));
const success = computed(() => code.value === "self_bound");
const text = computed(() => {
  if (success.value) return "您的 LINE 已經綁定到目前的帳號，之後可以直接用 LINE 登入。";
  return Object.prototype.hasOwnProperty.call(LINE_ERROR_TEXT, code.value)
    ? LINE_ERROR_TEXT[code.value]
    : LINE_ERROR_TEXT.line_failed;
});
</script>
<template>
  <PublicShell :title="success ? 'LINE 綁定完成' : 'LINE 登入未完成'">
    <div class="line-page" data-testid="line-result">
      <p class="notice" :class="success ? 'success' : 'error'" :role="success ? 'status' : 'alert'">{{ text }}</p>
      <p v-if="success" class="public-links"><a href="#/">回到工作台</a></p>
      <template v-else>
        <p class="muted">如果您是從綁定連結進來的，請重新開啟那個連結。</p>
        <p class="public-links"><a href="#/login">返回登入</a></p>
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
</style>
