<script setup lang="ts">
// 使用者清單的「LINE」欄。
import { computed } from "vue";
import { LINE_STATUS_TEXT, day, lineStatus } from "./line-users";
const props = defineProps<{ user: any }>();
const status = computed(() => lineStatus(props.user));
</script>
<template>
  <div class="line-cell" data-testid="line-status" :data-status="status">
    <template v-if="status === 'bound'">
      <img v-if="user.line.picture_url" :src="user.line.picture_url" alt="" referrerpolicy="no-referrer" />
      <div>
        {{ user.line.display_name || "LINE 使用者" }}
        <small>{{ day(user.line.bound_at) }} 綁定</small>
      </div>
    </template>
    <div v-else>
      <span :class="status">{{ LINE_STATUS_TEXT[status] }}</span>
      <small v-if="status === 'invited'">{{ day(user.line?.invite_expires_at) }} 到期</small>
    </div>
  </div>
</template>
<style scoped>
.line-cell {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  min-width: 100px;
  max-width: 180px;
  overflow-wrap: anywhere;
}
img {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  object-fit: cover;
  flex: 0 0 32px;
}
small {
  display: block;
  color: var(--muted);
  margin-top: 5px;
}
.none {
  color: var(--muted);
}
.expired {
  color: var(--danger);
}
</style>
