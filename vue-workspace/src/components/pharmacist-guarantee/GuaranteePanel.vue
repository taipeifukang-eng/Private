<script setup lang="ts">
// 藥師服務年限保證金分頁（規格第 8 節）。金額一律顯示伺服器回傳值。
import { computed, onBeforeUnmount, onMounted, provide, ref } from "vue";
import "./pg.css";
import MonthView from "./MonthView.vue";
import ContractsView from "./ContractsView.vue";
import ContractDialog from "./ContractDialog.vue";
import PendingView from "./PendingView.vue";
import RefundsView from "./RefundsView.vue";
import RatesView from "./RatesView.vue";
import ImportView from "./ImportView.vue";
import { PG_BUSY, PG_DIRTY } from "./dirty";
import { pgApi, pgErrorText } from "../../lib/pharmacist-guarantee-api";
import { subTabs, type PgSubTab } from "../../lib/pharmacist-guarantee-view";
import { useLatest } from "../../lib/ga";
import type { PgOverview } from "../../../../lib/workspace/pharmacist-guarantee/wire";
import type { WorkTab } from "../../stores";

const props = defineProps<{ tab: WorkTab }>();
const data = ref<PgOverview | null>(null);
const month = ref("");
const loading = ref(false);
const error = ref("");
const message = ref("");
const sub = ref<PgSubTab>("month");
const viewing = ref("");
const latest = useLatest();

async function load() {
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const res = await pgApi.overview(month.value || undefined);
    if (!latest.isLatest(n)) return;
    data.value = res;
    if (!tabs.value.some((t) => t.key === sub.value)) sub.value = "month";
  } catch (e) {
    if (latest.isLatest(n)) error.value = pgErrorText(e);
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
const tabs = computed(() => (data.value ? subTabs(data.value.caps, data.value.isEmpty, data.value.pending.length) : []));
function setMonth(value: string) {
  month.value = value;
  message.value = "";
  void load();
}
function changed(text: string) {
  message.value = text;
  void load();
}

// 對話框有未存內容時標記頁籤；關閉頁籤時不提供「儲存」，只能回來送出或放棄
const dirtyKeys = new Set<symbol>();
provide(PG_DIRTY, (key, dirty) => {
  if (dirty) dirtyKeys.add(key);
  else if (!dirtyKeys.delete(key)) return;
  props.tab.dirty = props.tab.submitOnly = dirtyKeys.size > 0;
});
const busyKeys = new Set<symbol>();
provide(PG_BUSY, (key, busy) => {
  if (busy) busyKeys.add(key);
  else if (!busyKeys.delete(key)) return;
  props.tab.busy = busyKeys.size > 0;
});
onBeforeUnmount(() => {
  if (dirtyKeys.size) props.tab.dirty = props.tab.submitOnly = false;
});
onMounted(load);
defineExpose({ reload: load });
</script>
<template>
  <div class="pg-panel">
    <p v-if="error" class="notice error pg-notice" role="alert">{{ error }}<button type="button" @click="load">重新整理</button></p>
    <p v-if="message" class="notice success" role="status">{{ message }}</p>
    <p v-if="loading" role="status">載入中…</p>
    <template v-if="data">
      <nav class="pg-row pg-tabs" aria-label="服務保證金">
        <button v-for="t in tabs" :key="t.key" type="button" :data-subtab="t.key" :aria-pressed="sub === t.key" @click="sub = t.key">
          {{ t.label }}<span v-if="t.badge" class="pg-badge" data-badge>{{ t.badge }}</span>
        </button>
      </nav>
      <MonthView v-if="sub === 'month'" :overview="data" :loading="loading" @month="setMonth" @changed="changed" @stale="load" @view="viewing = $event" />
      <ContractsView v-else-if="sub === 'contracts'" :overview="data" @changed="changed" @stale="load" @view="viewing = $event" />
      <template v-else-if="sub === 'franchise'">
        <MonthView franchise :overview="data" :loading="loading" @month="setMonth" @changed="changed" @stale="load" @view="viewing = $event" />
        <h3>加盟店藥師合約</h3>
        <ContractsView franchise :overview="data" @changed="changed" @stale="load" @view="viewing = $event" />
      </template>
      <PendingView v-else-if="sub === 'pending'" :overview="data" @changed="changed" @stale="load" @view="viewing = $event" />
      <RefundsView v-else-if="sub === 'refunds'" :overview="data" @changed="changed" @stale="load" @view="viewing = $event" />
      <RatesView v-else-if="sub === 'rates'" :overview="data" @changed="changed" @stale="load" />
      <ImportView v-else-if="sub === 'import'" @changed="changed" @stale="load" />
      <ContractDialog v-if="viewing" :contract-id="viewing" :caps="data.caps" :version="data.version" @close="viewing = ''" @changed="changed" @stale="load" />
    </template>
  </div>
</template>
