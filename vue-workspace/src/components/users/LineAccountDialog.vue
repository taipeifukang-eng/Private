<script setup lang="ts">
// 解除綁定、登出所有裝置、停用登入、恢復登入的確認視窗。
import { computed, ref } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
const props = defineProps<{ user: any; action: "unbind" | "signout" | "disable" | "enable"; isSelf: boolean }>();
const emit = defineEmits<{ close: []; done: [message: string, warning: string]; busy: [value: boolean] }>();
const busy = ref(false),
  error = ref("");
const text = computed(
  () =>
    ({
      unbind: {
        title: "解除 LINE 綁定",
        body: "解除後這個 LINE 不能再登入此帳號，未使用的邀請作廢，並把此人所有裝置登出。",
        button: "確認解除",
        done: "已解除 LINE 綁定",
      },
      signout: {
        title: "登出所有裝置",
        body: "此人所有裝置會立刻登出，要重新登入。LINE 綁定與邀請不受影響。",
        button: "確認登出",
        done: "已登出所有裝置",
      },
      disable: {
        title: "停用登入",
        body: "停用後此人無法登入，所有裝置會登出，未使用的邀請作廢。帳號資料與歷史紀錄保留。",
        button: "確認停用",
        done: "已停用登入",
      },
      enable: {
        title: "恢復登入",
        body: "恢復後此人可以重新登入；停用前的舊登入狀態不會恢復。",
        button: "確認恢復",
        done: "已恢復登入",
      },
    })[props.action],
);
async function submit() {
  if (busy.value) return;
  busy.value = true;
  emit("busy", true);
  error.value = "";
  try {
    const r = await api<{ message?: string; warning?: string }>("users/line", {
      method: "POST",
      body: JSON.stringify({ action: props.action, id: props.user.id }),
    });
    emit("busy", false);
    emit("done", r.message || text.value.done, r.warning || "");
  } catch (e) {
    error.value = (e as Error).message;
    emit("busy", false);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <Modal :title="text.title" :busy="busy" @cancel="emit('close')">
    <p>{{ user.employee_code }} {{ user.full_name || "未設定" }}</p>
    <p class="notice" :class="{ error: action !== 'enable' }">{{ text.body }}</p>
    <p v-if="action === 'unbind' && user.is_line_only && user.is_admin_level" class="notice error" data-testid="unbind-admin-warning">
      這個帳號沒有 Email 密碼，又是管理員等級，解除後不能直接發邀請。要先移除管理員角色（相容角色改為成員），發邀請並完成綁定後再加回。
    </p>
    <p v-else-if="action === 'unbind' && user.is_line_only" class="notice error">
      這個帳號沒有 Email 密碼，解除後要重新發邀請並完成綁定才能登入。
    </p>
    <p v-if="(action === 'unbind' || action === 'signout') && isSelf" class="notice error">這是您自己的帳號，確認後您也會立刻被登出。</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button type="button" class="primary" :class="{ danger: action !== 'enable' }" :disabled="busy" @click="submit">
        {{ busy ? "處理中…" : text.button }}
      </button>
    </div>
  </Modal>
</template>
