<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api, ApiError } from "../../api";
import { fmtTime } from "../../lib/ga-inventory-stock";
import { ALL_PRIORITIES, COST_EVENT_LABELS, priorityLabel, type WoScheduleEvent } from "../../lib/ga-work-order-costs";
import { URGENT_REASON_HINT } from "../../../../lib/workspace/general-affairs/work-order-cost-rules";
import type { WoRow } from "../../lib/ga-work-orders";

// 第二批 F 組：工單的急迫程度（總務端四級：低／一般／高／緊急）與預計完工日。
// 門市送單時只能選一般／緊急（緊急必填原因）；總務可以調降並留下紀錄。預計完工日由總務受理後填，逾期且未完成的工單在工單中心標紅（不發 LINE）。
const props = defineProps<{ wo: WoRow; canEdit: boolean; events: WoScheduleEvent[] }>();
const emit = defineEmits<{ saved: [] }>();

const priority = ref(props.wo.priority || "normal");
const reason = ref(props.wo.urgent_reason || "");
const date = ref(props.wo.expected_done_date ? String(props.wo.expected_done_date).slice(0, 10) : "");
watch(() => [props.wo.priority, props.wo.urgent_reason, props.wo.expected_done_date] as const, ([p, r, d]) => {
  priority.value = p || "normal"; reason.value = r || ""; date.value = d ? String(d).slice(0, 10) : "";
});
const busy = ref(false);
const error = ref("");
const saved = ref("");
const dirty = computed(() => priority.value !== (props.wo.priority || "normal") || date.value !== (props.wo.expected_done_date ? String(props.wo.expected_done_date).slice(0, 10) : "")
  || (priority.value === "urgent" && reason.value.trim() !== (props.wo.urgent_reason || "")));
const needReason = computed(() => priority.value === "urgent" && !(reason.value.trim() || props.wo.urgent_reason));
const canDate = computed(() => props.wo.status !== "UNACCEPTED");

async function save() {
  if (busy.value || !dirty.value) return;
  error.value = ""; saved.value = "";
  if (needReason.value) { error.value = URGENT_REASON_HINT; return; }
  busy.value = true;
  try {
    const body: Record<string, unknown> = {};
    if (priority.value !== (props.wo.priority || "normal") || (priority.value === "urgent" && reason.value.trim() !== (props.wo.urgent_reason || ""))) {
      body.priority = priority.value;
      if (priority.value === "urgent" && reason.value.trim()) body.urgent_reason = reason.value.trim();
    }
    if (date.value !== (props.wo.expected_done_date ? String(props.wo.expected_done_date).slice(0, 10) : "")) body.expected_done_date = date.value || null;
    await api(`general-affairs/work-orders/${props.wo.id}/schedule`, { method: "PATCH", body: JSON.stringify(body) });
    saved.value = "已儲存。";
    emit("saved");
  } catch (e) {
    error.value = (e as Error).message;
    if (e instanceof ApiError && e.data?.code === "STALE") emit("saved");
  } finally {
    busy.value = false;
  }
}
const logText = (e: WoScheduleEvent) => {
  const m = e.metadata || {};
  if (e.event_type === "priority_change") return `${COST_EVENT_LABELS[e.event_type]}：${priorityLabel(m.from)} → ${priorityLabel(m.to)}`;
  return `${COST_EVENT_LABELS[e.event_type]}：${m.from || "未填"} → ${m.to || "清除"}`;
};
</script>

<template>
  <section class="wos" data-testid="wo-schedule" aria-label="急迫程度與預計完工日">
    <h3>急迫程度與預計完工日</h3>
    <p v-if="wo.priority === 'urgent' && wo.urgent_reason" class="wos-urgent" data-testid="wos-urgent-reason">緊急原因：{{ wo.urgent_reason }}</p>
    <div v-if="canEdit" class="wos-form">
      <label>急迫程度
        <select v-model="priority" data-testid="wos-priority"><option v-for="p in ALL_PRIORITIES" :key="p" :value="p">{{ priorityLabel(p) }}</option></select>
      </label>
      <label v-if="priority === 'urgent'">緊急原因（必填）<input v-model="reason" maxlength="200" data-testid="wos-reason" /></label>
      <label>預計完工日<input v-model="date" type="date" :disabled="!canDate" data-testid="wos-date" /><small v-if="!canDate" class="muted">受理後才能填</small></label>
      <button type="button" class="primary" :disabled="busy || !dirty" data-testid="wos-save" @click="save">{{ busy ? "儲存中…" : "儲存" }}</button>
    </div>
    <p v-else class="muted" data-testid="wos-readonly">急迫程度：{{ priorityLabel(wo.priority) }}　預計完工日：<span :class="{ late: wo.is_overdue }" data-testid="wos-date-text">{{ wo.expected_done_date ? String(wo.expected_done_date).slice(0, 10) : "尚未填寫" }}<template v-if="wo.is_overdue">（已逾期）</template></span></p>
    <p v-if="wo.is_overdue && canEdit" class="wos-late" role="status" data-testid="wos-late">這張工單已超過預計完工日，還沒完成。</p>
    <p v-if="saved" class="notice success" role="status" data-testid="wos-saved">{{ saved }}</p>
    <p v-if="error" class="notice error" role="alert" data-testid="wos-error">{{ error }}</p>
    <details v-if="events.length" class="wos-log">
      <summary>調整紀錄（{{ events.length }}）</summary>
      <ol data-testid="wos-log"><li v-for="e in events" :key="e.id"><span class="muted">{{ fmtTime(e.at) }}　{{ e.actor_name || "—" }}</span>　{{ logText(e) }}</li></ol>
    </details>
  </section>
</template>

<style scoped>
.wos { display: grid; gap: 8px; border-top: 1px solid var(--line); padding-top: 10px; min-width: 0; }
.wos h3 { margin: 0; font-size: 15px; }
.wos-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; align-items: end; }
.wos-form label { display: grid; gap: 4px; min-width: 0; }
.wos-urgent { margin: 0; padding: 6px 10px; border-radius: 8px; background: #fde7e5; color: #8c1d18; overflow-wrap: anywhere; }
:root[data-theme="dark"] .wos-urgent { background: #4a1f1d; color: #f6b8b3; }
.late, .wos-late { color: #8c1d18; font-weight: 600; }
:root[data-theme="dark"] .late, :root[data-theme="dark"] .wos-late { color: #f6b8b3; }
.wos-late { margin: 0; }
.wos-log ol { margin: 6px 0 0; padding-left: 18px; display: grid; gap: 4px; font-size: 13px; }
</style>
