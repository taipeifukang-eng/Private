<script setup lang="ts">
// 管理員等級的本人綁定：先用目前密碼確認是本人，再前往 LINE。
import { ref } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
const emit = defineEmits<{ close: []; busy: [value: boolean] }>();
const password = ref(""),
  busy = ref(false),
  error = ref("");
async function submit() {
  if (busy.value || !password.value) return;
  busy.value = true;
  emit("busy", true);
  error.value = "";
  try {
    const r = await api<{ url?: string; switchOrigin?: string }>("users/line", {
      method: "POST",
      body: JSON.stringify({ action: "self-start", password: password.value }),
    });
    password.value = "";
    if (r.switchOrigin) throw new Error(`請改用 ${r.switchOrigin} 開啟本系統後再綁定。`);
    if (!r.url) throw new Error("無法開啟 LINE，請稍後再試");
    window.location.assign(r.url);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
    emit("busy", false);
  }
}
</script>
<template>
  <Modal title="綁定我的 LINE" :busy="busy" @cancel="emit('close')">
    <p>請輸入您目前的登入密碼，確認後會前往 LINE 完成綁定。尚未儲存的內容請先儲存。</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <form @submit.prevent="submit">
      <label>目前密碼<input v-model="password" type="password" autocomplete="current-password" required /></label>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button class="primary" :disabled="busy || !password">{{ busy ? "處理中…" : "前往 LINE" }}</button>
      </div>
    </form>
  </Modal>
</template>
