<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api } from "../../api";
import { openGaPage, useDebounced, useLatest } from "../../lib/ga";
import { useSession } from "../../stores";

// 人員異動／離職畫面的提醒（人資）：這位人員目前保管中的設備。只提醒、不擋作業；需要「查看保管設備」或交接管理權限。
const props = defineProps<{ employeeCode: string; movementType: string }>();
const session = useSession();
type Item = { id: string; name: string; asset_code: string | null; property_no: string | null; brand: string | null; model: string | null };
type Reminder = { employee: { id: string; employee_code: string; employee_name: string } | null; items: Item[]; total?: number; open_handover: { handover_no: string; signed: boolean; id: string | null } | null; can_open?: boolean };
const caps = computed(() => session.data?.capabilities as Record<string, boolean> | undefined);
const visible = computed(() => !!caps.value?.gaCustodyView || !!caps.value?.gaHandoverManage);
const canCreate = computed(() => !!caps.value?.gaHandoverManage);
const code = computed(() => props.employeeCode.trim().toUpperCase());
const debounced = useDebounced(code, 400);
const data = ref<Reminder | null>(null);
const loading = ref(false);
const failed = ref(false);
const latest = useLatest();

watch([debounced, visible], async () => {
  data.value = null;
  failed.value = false;
  if (!visible.value || !debounced.value || !/^[A-Z0-9_-]{1,20}$/.test(debounced.value)) return;
  const n = latest.next();
  loading.value = true;
  try {
    const res = await api<{ data: Reminder }>("general-affairs/custody-reminder?employeeCode=" + encodeURIComponent(debounced.value));
    if (latest.isLatest(n)) data.value = res.data;
  } catch {
    // 提醒失敗不影響異動作業，只是不顯示。
    if (latest.isLatest(n)) failed.value = true;
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}, { immediate: true });

const total = computed(() => data.value?.total ?? data.value?.items.length ?? 0);
const leaving = computed(() => ["resignation", "leave_without_pay", "store_transfer"].includes(props.movementType));
const startHandover = () => openGaPage("ga-custody-handovers", undefined, { employeeCode: data.value?.employee?.employee_code });
</script>

<template>
  <div v-if="visible && data && data.items.length" class="custody-reminder notice" role="note" data-testid="custody-reminder">
    <strong>{{ data.employee?.employee_name }} 目前保管 {{ total }} 件設備</strong>
    <p class="muted">{{ leaving ? "這次異動會影響他的設備保管，請通知總務辦理人員設備交接。" : "提醒：他名下有保管中的設備。" }}這只是提醒，不會擋住異動作業。</p>
    <ul>
      <li v-for="i in data.items.slice(0, 8)" :key="i.id">{{ i.name }}<small class="muted"> {{ i.asset_code || "" }}{{ i.property_no ? " · " + i.property_no : "" }}</small></li>
      <li v-if="total > 8" class="muted">…另有 {{ total - 8 }} 件</li>
    </ul>
    <p v-if="data.open_handover" class="muted" data-testid="custody-reminder-open">總務已建立交接單 {{ data.open_handover.handover_no }}（{{ data.open_handover.signed ? "已簽名，等結案" : "進行中" }}）。</p>
    <button v-else-if="canCreate" type="button" data-testid="custody-reminder-create" @click="startHandover">建立人員設備交接單</button>
  </div>
</template>

<style scoped>
.custody-reminder { margin: 12px 0; display: grid; gap: 6px; }
.custody-reminder ul { margin: 0; padding-left: 18px; }
.custody-reminder p { margin: 0; }
</style>
