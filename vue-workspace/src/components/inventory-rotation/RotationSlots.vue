<script setup lang="ts">
// 替一個排定中的場次選儲位：點圖上的格子或勾清單，即時合計還沒盤的項數。
import { computed, onMounted, ref, watch } from "vue";
import type { RotationSession, RotationStoreMap as StoreMap, RotationStoreProgress } from "../../../../lib/workspace/inventory-rotation/types";
import { rotationApi, type RunWrite } from "./api";
import RotationStoreMap from "./RotationStoreMap.vue";
import { byRemaining, fmt, keyLabel, mapCells, remainingOf, sameIds, SLOT_HINT_MIN, toggleKeys } from "./view";

const props = defineProps<{ session: RotationSession; run: RunWrite; busy: boolean }>();
const emit = defineEmits<{ dirty: [boolean] }>();

const progress = ref<RotationStoreProgress | null>(null);
const map = ref<StoreMap | null>(null);
const loadError = ref("");
const error = ref("");
const saved = ref(false);
const picked = ref<string[]>([...props.session.slots]);
const changed = computed(() => !sameIds(picked.value, props.session.slots));
watch(changed, (v) => {
  emit("dirty", v);
  if (v) saved.value = false;
});
const view = computed(() => (map.value && progress.value ? mapCells(map.value, progress.value.locations) : null));
const locations = computed(() => byRemaining(progress.value?.locations ?? []));
const items = computed(() => remainingOf(locations.value, picked.value));
/** 已選、但目前已沒有庫存的儲位也要列得出來，才取消得掉。 */
const gone = computed(() => picked.value.filter((k) => !locations.value.some((l) => l.key === k)));

async function load() {
  loadError.value = "";
  try {
    [progress.value, map.value] = await Promise.all([rotationApi.progress(props.session.storeId), rotationApi.map(props.session.storeId)]);
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(load);
async function save() {
  error.value = "";
  const failed = await props.run(
    () => rotationApi.saveSlots(props.session.id, { keys: picked.value, version: props.session.version }),
    `已儲存 ${picked.value.length} 個儲位`,
  );
  if (failed) error.value = failed.message;
  else saved.value = true;
}
</script>

<template>
  <div>
    <p v-if="loadError" class="notice error" role="alert">{{ loadError }} <button type="button" @click="load">重試</button></p>
    <p v-else-if="!progress" role="status">載入儲位中…</p>
    <template v-else>
      <p v-if="!locations.length" class="muted">這間門市還沒有庫存資料，沒有儲位可以選。</p>
      <RotationStoreMap v-if="map?.pages.length && view" :pages="map.pages" :cells="view.cells" :selected="picked" selectable @pick="picked = toggleKeys(picked, $event)" />
      <p v-else-if="locations.length" class="muted">這間門市沒有儲位圖，請從清單勾選。</p>

      <div class="list" role="group" aria-label="儲位清單">
        <label v-for="l in locations" :key="l.key">
          <input v-model="picked" type="checkbox" :value="l.key" />
          <span>{{ keyLabel(l.key) }}<small class="muted">未盤 {{ l.total - l.done }}／{{ l.total }}{{ l.total === l.done ? "（已完成）" : "" }}</small></span>
        </label>
        <label v-for="k in gone" :key="`gone-${k}`">
          <input v-model="picked" type="checkbox" :value="k" />
          <span>{{ keyLabel(k) }}<small class="muted">目前沒有庫存</small></span>
        </label>
      </div>

      <div class="total" role="status">
        <p>
          <strong>已選 {{ picked.length }} 個儲位，約 {{ fmt(items) }} 項還沒盤</strong>
          <span v-if="picked.length && items < SLOT_HINT_MIN" class="warn">　平均每間建議 300～350 項</span>
          <span v-if="saved" class="muted">　✓已儲存</span>
        </p>
        <p v-if="error" class="notice error" role="alert">{{ error }}</p>
        <div class="actions">
          <button type="button" :disabled="busy || !picked.length" @click="picked = []">全部取消</button>
          <button v-if="changed" type="button" :disabled="busy" @click="picked = [...session.slots]">還原</button>
          <button type="button" class="primary" :disabled="busy || !changed" @click="save">儲存儲位</button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(140px, 100%), 1fr));
  gap: 6px;
  max-height: 200px;
  overflow: auto;
  margin-top: 8px;
}
/* 視窗裡的圖不要吃掉整個高度，下面的清單與合計要看得到 */
:deep(.scroll) {
  max-height: 42vh;
}
.list label {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 6px 8px;
  overflow-wrap: anywhere;
}
.list small {
  display: block;
  font-weight: 400;
}
.total {
  position: sticky;
  bottom: 56px;
  box-shadow: 0 12px 0 var(--surface);
  background: var(--surface);
  border-top: 1px solid var(--line);
  padding-top: 8px;
}
.total p {
  margin: 0 0 6px;
}
.warn {
  color: var(--danger);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
</style>
