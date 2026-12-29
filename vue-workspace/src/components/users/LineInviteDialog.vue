<script setup lang="ts">
// LINE 綁定邀請視窗：QR Code、複製連結、LINE 分享。連結只在產生當下拿得到，關掉就要重新產生。
import { computed, onMounted, ref } from "vue";
import QRCode from "qrcode";
import { api } from "../../api";
import Modal from "../Modal.vue";
import { dateTime, lineStatus } from "./line-users";
const props = defineProps<{ user: any }>();
const emit = defineEmits<{ close: []; changed: []; busy: [value: boolean] }>();
const invite = ref<{ url: string; expiresAt: string; name: string } | null>(null),
  qr = ref(""),
  busy = ref(false),
  error = ref(""),
  copied = ref(""),
  // 已經有還沒用的邀請時，先確認再重新產生，避免不小心讓傳出去的連結失效。
  confirming = ref(lineStatus(props.user) === "invited");
const shareUrl = computed(() => {
  if (!invite.value) return "";
  const text = `${invite.value.name} 您好，請點以下連結綁定 LINE，之後就能用 LINE 登入富康菁英業務網。連結只能本人使用，有效期限 ${dateTime(invite.value.expiresAt)}。\n${invite.value.url}`;
  return `https://line.me/R/share?text=${encodeURIComponent(text)}`;
});
async function generate() {
  if (busy.value) return;
  confirming.value = false;
  busy.value = true;
  emit("busy", true);
  error.value = copied.value = "";
  try {
    invite.value = await api("users/line", {
      method: "POST",
      body: JSON.stringify({ action: "invite", id: props.user.id }),
    });
    emit("changed");
    try {
      qr.value = await QRCode.toDataURL(invite.value!.url, { width: 260, margin: 2, errorCorrectionLevel: "M" });
    } catch {
      error.value = "QR Code 產生失敗，請改用複製連結或 LINE 分享。";
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
    emit("busy", false);
  }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(invite.value!.url);
    copied.value = "已複製連結";
  } catch {
    copied.value = "無法自動複製，請選取上面的連結後手動複製。";
  }
}
onMounted(() => {
  if (!confirming.value) void generate();
});
</script>
<template>
  <Modal title="LINE 綁定邀請" :busy="busy" @cancel="emit('close')">
    <p>{{ user.employee_code }} {{ user.full_name || "未設定" }}</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <p v-if="confirming" class="notice" data-testid="invite-regenerate">
      這位同仁已經有一個還沒使用的邀請（{{ dateTime(user.line?.invite_expires_at) }} 到期）。重新產生會讓舊連結失效。
    </p>
    <p v-else-if="busy" role="status">正在產生綁定連結…</p>
    <div v-if="invite" class="invite" data-testid="invite-result">
      <img v-if="qr" :src="qr" alt="LINE 綁定連結 QR Code" width="260" height="260" />
      <label>綁定連結<input type="text" readonly :value="invite.url" data-testid="invite-url" @focus="($event.target as HTMLInputElement).select()" /></label>
      <div class="invite-buttons">
        <button type="button" class="primary" @click="copy">複製連結</button>
        <a class="button-link" :href="shareUrl" target="_blank" rel="noopener noreferrer">用 LINE 分享</a>
      </div>
      <p v-if="copied" role="status">{{ copied }}</p>
      <p>
        到期時間：{{ dateTime(invite.expiresAt) }}。只能使用一次，請只傳給本人；關閉視窗後無法再看到這個連結，重新產生會讓舊連結失效。
      </p>
    </div>
    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('close')">{{ confirming ? "取消" : "關閉" }}</button>
      <button v-if="confirming" type="button" class="primary" @click="generate">重新產生</button>
      <button v-else-if="!invite && !busy" type="button" class="primary" @click="generate">重試</button>
    </div>
  </Modal>
</template>
<style scoped>
.invite {
  display: grid;
  gap: 14px;
}
.invite img {
  justify-self: center;
  max-width: 100%;
  height: auto;
}
.invite p {
  margin: 0;
}
.invite-buttons {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.invite-buttons .button-link {
  border: 1px solid var(--line);
  color: var(--ink);
  font-weight: 600;
}
</style>
