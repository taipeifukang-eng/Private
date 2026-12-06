<script setup lang="ts">
import { CUSTODY_STATUS_LABEL, HANDOVER_STATUS_LABEL, HOLDING_STATUS_LABEL } from "../../lib/ga-handovers";

// 交接作業狀態徽章（店長交接單、人員設備交接單、暫管清單共用；文字加底色，不只靠顏色）。
defineProps<{ status: string }>();
const LABEL: Record<string, string> = { ...HANDOVER_STATUS_LABEL, ...CUSTODY_STATUS_LABEL, ...HOLDING_STATUS_LABEL };
</script>

<template>
  <span class="h-state" :class="'h-' + status" data-testid="handover-status">{{ LABEL[status] || status }}</span>
</template>

<style scoped>
.h-state { display: inline-block; border-radius: 10px; padding: 1px 9px; font-size: 12px; font-weight: 600; border: 1px solid var(--line); white-space: nowrap; }
.h-PENDING_SIGN, .h-OPEN, .h-HOLDING { background: #fff3d6; color: #7a5300; border-color: #ecd391; }
.h-WAITING_CLOSE { background: #dff0ff; color: #0b4f87; border-color: #a9d0f2; }
.h-CLOSED, .h-TRANSFERRED { background: var(--soft); color: var(--primary); }
.h-CANCELED { color: var(--muted); text-decoration: line-through; }
:root[data-theme="dark"] .h-PENDING_SIGN, :root[data-theme="dark"] .h-OPEN, :root[data-theme="dark"] .h-HOLDING { background: #4a3d16; color: #f4d98a; border-color: #6b5a24; }
:root[data-theme="dark"] .h-WAITING_CLOSE { background: #14344f; color: #a9d4f5; border-color: #2a5a85; }
</style>
