<script setup lang="ts">
import { ref, watch } from "vue";
import { loadPayUnconfirmed } from "../../lib/ga-po-delivery";

// 請款單提醒（第二批 G，po3）：這張請款單包含門市尚未確認收貨的採購時顯示一條提醒。只提醒、不擋送簽；讀不到就不顯示。
const props = defineProps<{ requestId?: string | null; version?: string | null }>();
const items = ref<Array<{ po_id: string; po_no: string; pending: number; reported: number }>>([]);
let seq = 0;
watch(() => [props.requestId, props.version], async () => {
  const n = (seq += 1);
  if (!props.requestId) { items.value = []; return; }
  try {
    const r = await loadPayUnconfirmed(props.requestId);
    if (n === seq) items.value = r.items;
  } catch { if (n === seq) items.value = []; }
}, { immediate: true });
</script>

<template>
  <p v-if="items.length" class="notice warn" role="status" data-testid="pe-unconfirmed">
    這張請款單包含門市尚未確認收貨的採購：{{ items.map((i) => i.po_no + (i.reported ? "（異常保留）" : "")).join("、") }}。仍然可以送簽，建議先請門市確認收貨，或請總務處理。
  </p>
</template>
