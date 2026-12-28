<script setup lang="ts">
// 「帳號管理」視窗：把較少用與危險的操作收在一起，不能做的說明原因。
import { computed } from "vue";
import Modal from "../Modal.vue";
import { disableBlocked, inviteBlocked, lineStatus, signoutBlocked, unbindBlocked } from "./line-users";
const props = defineProps<{ user: any; caps: Record<string, boolean>; currentUser: string }>();
const emit = defineEmits<{ close: []; pick: [action: string] }>();
const actions = computed(() => {
  const u = props.user,
    caps = props.caps,
    self = u.id === props.currentUser,
    denied = "沒有此操作權限";
  return [
    {
      key: "invite",
      label: lineStatus(u) === "invited" ? "重新產生 LINE 綁定邀請" : "LINE 綁定邀請",
      blocked: inviteBlocked(u, caps),
    },
    { key: "unbind", label: "解除 LINE 綁定", blocked: unbindBlocked(u, caps) },
    { key: "signout", label: "登出所有裝置", blocked: signoutBlocked(u, caps) },
    u.is_disabled
      ? { key: "enable", label: "恢復登入", blocked: disableBlocked(u, caps, props.currentUser) }
      : { key: "disable", label: "停用登入", blocked: disableBlocked(u, caps, props.currentUser), danger: true },
    {
      key: "role",
      label: "變更相容角色",
      blocked: !caps.change_role ? denied : self ? "不能變更自己的相容角色" : "",
    },
    // 只用 LINE 登入的帳號沒有密碼可重置。
    ...(u.is_line_only ? [] : [{ key: "reset", label: "重置密碼", blocked: caps.reset ? "" : "只有管理員可以操作" }]),
    {
      key: "delete",
      label: "刪除使用者",
      blocked: !caps.delete ? denied : self ? "不能刪除自己目前登入的帳號" : "",
      danger: true,
    },
  ] as { key: string; label: string; blocked: string; danger?: boolean }[];
});
</script>
<template>
  <Modal title="帳號管理" @cancel="emit('close')">
    <p>{{ user.employee_code }} {{ user.full_name || "未設定" }}</p>
    <ul class="account-actions" data-testid="account-actions">
      <li v-for="a in actions" :key="a.key">
        <button
          type="button"
          :class="{ danger: a.danger }"
          :disabled="!!a.blocked"
          :data-testid="`account-${a.key}`"
          @click="emit('pick', a.key)"
        >
          {{ a.label }}
        </button>
        <small v-if="a.blocked">{{ a.blocked }}</small>
      </li>
    </ul>
    <div class="dialog-actions">
      <button type="button" @click="emit('close')">關閉</button>
    </div>
  </Modal>
</template>
<style scoped>
.account-actions {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
}
.account-actions li {
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
}
.account-actions small {
  color: var(--muted);
  line-height: 1.6;
}
@media (max-width: 560px) {
  .account-actions li {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}
</style>
