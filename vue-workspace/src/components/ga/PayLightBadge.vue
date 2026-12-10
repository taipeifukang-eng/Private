<script setup lang="ts">
import { computed } from "vue";
import { PAY_LIGHT_COLORS, PAY_LIGHT_LABELS, isPayLight } from "../../../../lib/workspace/general-affairs/purchase-order-rules";

// 採購單請款燈號（第一期 B 組）：三態＋尚無可請款。未請款灰、部分請款黃、已請款綠；「退回補件」請款單用橘色小點提醒。
// 只有請款檢視／管理權限者才會拿到 light（沒有就不顯示）；各請款單的六狀態在詳情「發票與請款」頁籤看。
const props = defineProps<{ light?: string | null; returned?: boolean; hint?: string; inDetail?: boolean }>();
const valid = computed(() => isPayLight(props.light));
const color = computed(() => (isPayLight(props.light) ? PAY_LIGHT_COLORS[props.light] : "none"));
const label = computed(() => (isPayLight(props.light) ? PAY_LIGHT_LABELS[props.light] : ""));
const title = computed(() => [props.hint, props.returned ? (props.inDetail ? "有請款單被退回補件，請到下方「發票與請款」處理" : "有請款單被退回補件，請點開詳情到「發票與請款」處理") : ""].filter(Boolean).join("；") || label.value);
</script>

<template>
  <span v-if="valid" class="pay-light" :data-light="light" :data-color="color" :title="title" data-testid="pay-light">
    <i class="lamp" aria-hidden="true"></i><span class="txt">{{ label }}</span>
    <i v-if="returned" class="ret-dot" role="img" aria-label="有請款單被退回補件" data-testid="pay-light-returned"></i>
  </span>
</template>

<style scoped>
.pay-light { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--line); border-radius: 10px; padding: 1px 9px; font-size: 12px; font-weight: 600; white-space: nowrap; background: var(--soft); }
.lamp { width: 9px; height: 9px; border-radius: 50%; background: var(--muted); display: inline-block; }
.pay-light[data-color="gray"] .lamp { background: #8a8f98; }
.pay-light[data-color="yellow"] .lamp { background: #e0a800; }
.pay-light[data-color="green"] .lamp { background: #2e9b57; }
.pay-light[data-color="none"] { color: var(--muted); font-weight: 500; }
.pay-light[data-color="none"] .lamp { background: transparent; border: 1px solid var(--muted); box-sizing: border-box; }
.ret-dot { width: 8px; height: 8px; border-radius: 50%; background: #e8590c; display: inline-block; margin-left: 2px; }
</style>
