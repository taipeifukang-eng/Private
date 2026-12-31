<script setup lang="ts">
// 已匯入的結果：目前版本摘要、盤差清單（金額大的在前）、歷次版本。
import { onMounted, ref, watch } from "vue";
import type { RotationImportSummary, RotationSession } from "../../../../lib/workspace/inventory-rotation/types";
import { rotationApi } from "./api";
import { dateTimeText, fmt, keyLabel } from "./view";

const props = defineProps<{ session: RotationSession }>();
const data = ref<RotationImportSummary | null>(null);
const error = ref("");
async function load() {
  error.value = "";
  try {
    data.value = await rotationApi.importSummary(props.session.id);
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
watch(() => props.session.importVersion, load);
</script>

<template>
  <div>
    <p v-if="error" class="notice error" role="alert">{{ error }} <button type="button" @click="load">重試</button></p>
    <p v-else-if="!data" role="status">載入中…</p>
    <template v-else-if="data.current">
      <h3>盤點結果（第 {{ data.current.version }} 版）</h3>
      <p>
        應盤 {{ fmt(data.current.itemCount) }} 項・有盤差 <b>{{ fmt(data.current.diffCount) }}</b> 項・盤盈虧 <b>{{ fmt(data.current.netAmount) }}</b>・
        正負盤差總金額 {{ fmt(data.current.grossAmount) }}・庫存總額 {{ fmt(data.current.stockAmount) }}
      </p>
      <h3>盤差清單</h3>
      <p v-if="!data.diffs.length" class="muted">沒有盤差。</p>
      <ul v-else class="diffs">
        <li v-for="d in data.diffs" :key="d.code">
          <span>{{ d.name || "（未命名）" }}<small class="muted">{{ d.code }}・{{ keyLabel(d.locationKey) }}</small></span>
          <span class="num" :class="{ loss: d.diffQty < 0 }">
            {{ d.diffQty > 0 ? "盤盈 +" : d.diffQty < 0 ? "盤虧 " : "數量 " }}{{ fmt(d.diffQty) }} {{ d.unit }}<small>{{ fmt(d.diffCost) }} 元</small>
          </span>
        </li>
      </ul>
      <details>
        <summary>歷次版本（{{ data.versions.length }}）</summary>
        <ul class="versions">
          <li v-for="v in data.versions" :key="v.importId">
            第 {{ v.version }} 版{{ v.isCurrent ? "（目前）" : "" }}・{{ dateTimeText(v.importedAt) }}・{{ v.importedByName || "—" }}・{{ v.itemCount }} 項・盤盈虧 {{ fmt(v.netAmount) }}
            <small class="muted">{{ v.fileName }}</small>
          </li>
        </ul>
      </details>
    </template>
    <p v-else class="muted">還沒有匯入資料。</p>
  </div>
</template>

<style scoped>
.diffs {
  list-style: none;
  padding: 0;
  max-height: 320px;
  overflow: auto;
}
.diffs li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  border-bottom: 1px solid var(--line);
  padding: 6px 0;
  overflow-wrap: anywhere;
}
small {
  display: block;
}
.num {
  text-align: right;
  white-space: nowrap;
}
.loss {
  color: var(--danger);
}
.versions {
  padding-left: 18px;
  overflow-wrap: anywhere;
}
</style>
