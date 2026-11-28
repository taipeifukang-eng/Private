<script setup lang="ts">
import { SCRAP_STATUS_LABEL } from "../../lib/ga-scraps";

// 設備報廢單狀態徽章（比照 TransferStatusBadge 的做法：文字加底色，不只靠顏色）。
defineProps<{ status: string }>();
</script>

<template>
  <span class="scrap-state" :class="'s-' + status" data-testid="scrap-status">{{ (SCRAP_STATUS_LABEL as Record<string, string>)[status] || status }}</span>
</template>

<style scoped>
.scrap-state { display: inline-block; border-radius: 10px; padding: 1px 9px; font-size: 12px; font-weight: 600; border: 1px solid var(--line); white-space: nowrap; }
.s-DRAFT { color: var(--muted); }
.s-PENDING_APPROVAL, .s-WAITING_DISPOSAL { background: #fff3d6; color: #7a5300; border-color: #ecd391; }
.s-CLOSED { background: var(--soft); color: var(--primary); }
.s-CANCELED { color: var(--muted); text-decoration: line-through; }
:root[data-theme="dark"] .s-PENDING_APPROVAL, :root[data-theme="dark"] .s-WAITING_DISPOSAL { background: #4a3d16; color: #f4d98a; border-color: #6b5a24; }
</style>
