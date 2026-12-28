<script setup lang="ts">
// 公開頁 /line-invite/:token：收到綁定連結的人（多半用手機）確認對象後，前往 LINE 完成綁定。
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../api";
import PublicShell from "../components/PublicShell.vue";
import LineStartButton from "../components/LineStartButton.vue";
const props = defineProps<{ params: Record<string, unknown> }>();
const token = computed(() => String(props.params.token ?? ""));
const loading = ref(true),
  invite = ref<{ name: string; expiresAt: string } | null>(null),
  invalid = ref(""),
  failed = ref("");
const expires = computed(() =>
  invite.value?.expiresAt
    ? new Date(invite.value.expiresAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })
    : "",
);
async function check() {
  loading.value = true;
  invite.value = null;
  invalid.value = failed.value = "";
  try {
    const r = await api<{ valid: boolean; name?: string; expiresAt?: string; message?: string }>("auth/line/invite", {
      method: "POST",
      body: JSON.stringify({ token: token.value }),
    });
    if (r.valid) invite.value = { name: r.name || "", expiresAt: r.expiresAt || "" };
    else invalid.value = r.message || "這個綁定連結無法使用，請向管理員索取新的連結。";
  } catch (e) {
    failed.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(check);
watch(token, (v) => v && check());
</script>
<template>
  <PublicShell title="綁定 LINE 帳號" lead="綁定後就能用 LINE 登入菁英作業台。">
    <div class="line-page" data-testid="line-invite">
      <p v-if="loading" role="status">正在確認連結…</p>
      <template v-else-if="invite">
        <p class="who">
          綁定對象<strong>{{ invite.name }}</strong>
        </p>
        <ol>
          <li>按下面的按鈕，用自己的 LINE 確認身分。</li>
          <li>回到本頁後輸入您的員工編號。</li>
        </ol>
        <p class="notice">這個連結只能給本人使用。如果上面的姓名不是您，請不要繼續，並通知管理員。</p>
        <LineStartButton purpose="invite" :token="token" label="使用 LINE 綁定" />
        <p v-if="expires" class="muted">連結有效期限：{{ expires }}</p>
      </template>
      <template v-else-if="invalid">
        <p class="notice error" role="alert">{{ invalid }}</p>
        <p class="public-links"><a href="#/login">前往登入</a></p>
      </template>
      <template v-else>
        <p class="notice error" role="alert">{{ failed }}</p>
        <button type="button" @click="check">重試</button>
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
.line-page p,
.line-page ol {
  margin: 0;
}
.line-page ol {
  padding-left: 20px;
  line-height: 1.9;
}
.who {
  color: var(--muted);
}
.who strong {
  display: block;
  font-size: 24px;
  color: var(--ink);
}
</style>
