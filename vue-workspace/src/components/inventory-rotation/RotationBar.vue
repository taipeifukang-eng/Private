<script setup lang="ts">
// 進度條：長度之外一定附文字（百分比、項數、狀態），不只靠顏色。
import { computed } from "vue";
import { fmt, percent, progressState, PROGRESS_TEXT } from "./view";

const props = defineProps<{ done: number; total: number; label: string }>();
const pct = computed(() => percent(props.done, props.total));
const state = computed(() => progressState(props.done, props.total));
</script>

<template>
  <div class="progress">
    <div class="track" role="progressbar" :aria-label="label" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="pct ?? 0">
      <span :style="{ width: `${pct ?? 0}%` }"></span>
    </div>
    <p>
      <strong>{{ pct === null ? "—" : `${pct}%` }}</strong>
      <span>{{ fmt(done) }}／{{ fmt(total) }} 項</span>
      <span class="muted">{{ PROGRESS_TEXT[state] }}</span>
    </p>
  </div>
</template>

<style scoped>
.track {
  height: 10px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--soft);
  overflow: hidden;
}
.track span {
  display: block;
  height: 100%;
  background: var(--primary);
}
p {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin: 4px 0 0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
</style>
