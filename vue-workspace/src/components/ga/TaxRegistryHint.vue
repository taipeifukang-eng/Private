<script setup lang="ts">
import { computed } from "vue";
import { lookupSummary, nameMismatch, type RegistryCheckState } from "../../lib/ga-tax-registry";

// 統編欄位下方的官方查核提示：查詢中、官方名稱（含總機構）、查無／已解散／檢查碼錯誤（紅字，仍可儲存，檢查碼錯誤除外）、暫時無法查核。
// 名稱和官方不同時顯示「官方名稱是 xxx」與「改用官方名稱」按鈕（不會自己覆蓋）。
// unchanged＝這是既有資料、統編沒改：檢查碼本來就錯也不擋儲存，文字要講清楚，免得使用者以為存不了。
const props = withDefaults(defineProps<{ state: RegistryCheckState; name?: string; billingTitle?: string; alias?: string; testid?: string; nameLabel?: string; unchanged?: boolean }>(), { nameLabel: "廠商名稱", unchanged: false });
const emit = defineEmits<{ "use-name": [string]; "use-billing-title": [string] }>();
const summary = computed(() => {
  const l = props.state.lookup;
  if (!l) return null;
  if (l.status === "CHECKSUM_INVALID" && props.unchanged) return { tone: "warn" as const, text: "這個統一編號的檢查碼不正確（資料本來就是這樣，不改統編仍可儲存；建議向廠商確認正確統編）" };
  return lookupSummary(l);
});
const official = computed(() => (props.state.lookup && (props.state.lookup.status === "FOUND" || props.state.lookup.status === "DISSOLVED") ? props.state.lookup.name : null));
const mismatch = computed(() => nameMismatch(props.state.lookup, { name: props.name, billing_title: props.billingTitle, alias: props.alias }));
const t = (s: string) => (props.testid ? `${props.testid}-${s}` : undefined);
</script>

<template>
  <div class="trh" :data-testid="testid" aria-live="polite">
    <p v-if="state.phase === 'loading'" class="trh-line muted" role="status" :data-testid="t('loading')">官方查核中…</p>
    <p v-else-if="state.phase === 'failed'" class="trh-line muted" role="status" :data-testid="t('failed')">暫時無法查核（不影響儲存）</p>
    <p v-else-if="summary" class="trh-line" :class="'tone-' + summary.tone" :role="summary.tone === 'bad' ? 'alert' : 'status'" :data-testid="t('summary')" :data-status="state.lookup?.status">{{ summary.text }}</p>
    <p v-if="mismatch && official" class="trh-line tone-warn" role="alert" :data-testid="t('mismatch')">
      官方名稱是「{{ official }}」，和目前填的不同。
      <button v-if="name && name.trim()" type="button" :data-testid="t('use-name')" @click="emit('use-name', official)">{{ nameLabel }}改用官方名稱</button>
      <button v-if="billingTitle && billingTitle.trim()" type="button" :data-testid="t('use-billing-title')" @click="emit('use-billing-title', official)">發票抬頭改用官方名稱</button>
    </p>
  </div>
</template>

<style scoped>
.trh { min-width: 0; }
.trh-line { margin: 4px 0 0; font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.tone-ok { color: var(--primary); }
.tone-bad { color: var(--danger); font-weight: 600; }
.tone-warn { color: #8a5a00; }
:root[data-theme="dark"] .tone-warn { color: #f0c36a; }
.trh button { margin: 2px 6px 2px 0; min-height: 28px; padding: 2px 10px; font-size: 12px; }
@media (max-width: 700px) { .trh button { min-height: 44px; } }
</style>
