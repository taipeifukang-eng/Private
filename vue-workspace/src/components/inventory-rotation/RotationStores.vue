<script setup lang="ts">
// 門市進度：總進度與里程碑、門市清單；點門市看儲位圖、儲位進度與未盤商品；主管可重新開始一輪。
import { computed, ref, watch } from "vue";
import Modal from "../Modal.vue";
import { useLatest } from "../../lib/ga";
import type { RotationLocationItems, RotationOverview, RotationStore, RotationStoreMap as StoreMap, RotationStoreProgress } from "../../../../lib/workspace/inventory-rotation/types";
import { rotationApi, type RunWrite } from "./api";
import RotationBar from "./RotationBar.vue";
import RotationStoreMap from "./RotationStoreMap.vue";
import {
  byRemaining, dateTimeText, filterStores, fmt, isStale, keyLabel, mapCells, percent, PROGRESS_TEXT, shortDay, stateOfStore, type ProgressState,
} from "./view";

const props = defineProps<{ data: RotationOverview; active: boolean; run: RunWrite; busy: boolean }>();

const inScope = computed(() => props.data.stores.filter((s) => s.inScope));
const total = computed(() =>
  inScope.value.reduce((sum, s) => ({ total: sum.total + (s.progress?.total ?? 0), done: sum.done + (s.progress?.done ?? 0) }), { total: 0, done: 0 }),
);
/** 本月里程碑；本月還沒有就列下一個。 */
const milestone = computed(() => {
  const list = [...props.data.milestones].sort((a, b) => a.month.localeCompare(b.month));
  return list.find((m) => m.month >= props.data.today.slice(0, 7)) ?? null; // 進度是目前的，里程碑也看今天
});
const stale = computed(() => isStale(props.data.syncedAt.oldest, props.data.today));
const unsynced = computed(() => inScope.value.filter((s) => !s.progress?.syncedAt).length);

const query = ref("");
const filter = ref<"" | ProgressState>("");
const mine = ref(false);
const shown = computed(() =>
  filterStores(inScope.value, query.value).filter(
    (s) => (!filter.value || stateOfStore(s) === filter.value) && (!mine.value || s.ownerId === props.data.meId),
  ),
);
const counts = computed(() => {
  const out = { todo: 0, part: 0, done: 0, none: 0 };
  for (const s of inScope.value) out[stateOfStore(s)] += 1;
  return out;
});
const ownerText = (s: RotationStore) => s.ownerName || "未指派";

/* ---------------- 單一門市 ---------------- */
const openId = ref("");
const store = computed(() => props.data.stores.find((s) => s.id === openId.value) ?? null);
const progress = ref<RotationStoreProgress | null>(null);
const map = ref<StoreMap | null>(null);
const error = ref("");
const loading = ref(false);
const latest = useLatest();
const view = computed(() => (map.value && progress.value ? mapCells(map.value, progress.value.locations) : null));
const locations = computed(() => byRemaining(progress.value?.locations ?? []));
const cellOfKey = computed(() => {
  const out = new Map<string, string>();
  for (const [cell, info] of view.value?.cells ?? []) for (const k of info.keys) out.set(k, cell);
  return out;
});

async function load() {
  const id = openId.value;
  if (!id) return;
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const [p, m] = await Promise.all([rotationApi.progress(id), rotationApi.map(id)]);
    if (!latest.isLatest(n)) return;
    progress.value = p;
    map.value = m;
  } catch (e) {
    if (latest.isLatest(n)) error.value = (e as Error).message;
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
function open(id: string) {
  openId.value = id;
  progress.value = null;
  map.value = null;
  itemKeys.value = null;
  load();
}
// 重抓 overview（匯入、重新開始後）時，開著的門市一起更新
watch(() => props.data, () => props.active && load());
watch(() => props.active, (on) => on && load());

/* ---------------- 儲位商品 ---------------- */
/** 點儲位看商品；合併的格子會一次列出格內所有代碼。 */
const itemKeys = ref<string[] | null>(null);
const items = ref<RotationLocationItems["items"] | null>(null);
const itemError = ref("");
const showCounted = ref(false);
const itemLatest = useLatest();
const shownItems = computed(() => (items.value ?? []).filter((i) => showCounted.value || !i.counted));
async function showItems(keys: string[]) {
  itemKeys.value = keys;
  items.value = null;
  itemError.value = "";
  showCounted.value = false;
  const n = itemLatest.next();
  try {
    const lists = await Promise.all(keys.map((k) => rotationApi.items(openId.value, k)));
    // 未盤的排前面
    if (itemLatest.isLatest(n)) items.value = lists.flatMap((r) => r.items).sort((a, b) => Number(a.counted) - Number(b.counted) || a.code.localeCompare(b.code));
  } catch (e) {
    if (itemLatest.isLatest(n)) itemError.value = (e as Error).message;
  }
}

/* ---------------- 重新開始一輪 ---------------- */
const restarting = ref(false);
const code = ref("");
const note = ref("");
const restartError = ref("");
function askRestart() {
  restarting.value = true;
  code.value = "";
  note.value = "";
  restartError.value = "";
}
const codeOk = computed(() => code.value.trim().toUpperCase() === store.value?.code.toUpperCase());
async function restart() {
  if (!codeOk.value || !store.value) return;
  const { id, name } = store.value;
  const failed = await props.run(
    () => rotationApi.restart(id, { cycleId: progress.value?.cycle?.id ?? null, note: note.value.trim() || null }),
    `${name} 已重新開始一輪`,
  );
  if (failed) restartError.value = failed.message;
  else restarting.value = false;
}
</script>

<template>
  <section>
    <template v-if="!store">
      <article class="card">
        <h2>全部門市進度</h2>
        <RotationBar :done="total.done" :total="total.total" label="全部列入輪盤門市的進度" />
        <p v-if="milestone">
          里程碑：{{ Number(milestone.month.slice(5)) }} 月底最低 <b>{{ milestone.minPct }}%</b>、目標 <b>{{ milestone.goalPct }}%</b>
        </p>
        <p :class="stale ? 'late' : 'muted'">
          庫存最後同步：{{ dateTimeText(data.syncedAt.newest) }}<template v-if="data.syncedAt.oldest !== data.syncedAt.newest">（最舊 {{ dateTimeText(data.syncedAt.oldest) }}）</template>
          <strong v-if="stale">　超過 2 天沒有同步，進度可能不是最新的</strong>
        </p>
        <p v-if="unsynced" class="late">有 {{ unsynced }} 間門市還沒同步過庫存，沒有算進上面的總進度。</p>
      </article>

      <div class="module-filters">
        <label>搜尋門市<input v-model="query" type="search" /></label>
        <label
          >進度<select v-model="filter">
            <option value="">全部（{{ inScope.length }}）</option>
            <option v-for="k in ['todo', 'part', 'done', 'none'] as const" :key="k" :value="k">{{ PROGRESS_TEXT[k] }}（{{ counts[k] }}）</option>
          </select></label
        >
        <label class="check"><input v-model="mine" type="checkbox" />只看我負責的</label>
      </div>
      <p v-if="!inScope.length" class="muted">還沒有列入輪盤的門市。</p>
      <p v-else-if="!shown.length" class="muted">沒有符合條件的門市。</p>
      <ul class="stores">
        <li v-for="s in shown" :key="s.id">
          <button type="button" class="name" @click="open(s.id)">{{ s.code }} {{ s.name }} ›</button>
          <RotationBar :done="s.progress?.done ?? 0" :total="s.progress?.total ?? 0" :label="`${s.name} 進度`" />
          <p class="muted">最近到店 {{ s.lastCountedOn ? shortDay(s.lastCountedOn) : "還沒有" }}・負責人 {{ ownerText(s) }}</p>
        </li>
      </ul>
    </template>

    <template v-else>
      <div class="module-actions head">
        <button type="button" @click="openId = ''">‹ 回門市清單</button>
        <h2>{{ store.code }} {{ store.name }}</h2>
        <button v-if="data.caps.manage && store.inScope && progress" type="button" class="danger" :disabled="busy" @click="askRestart">重新開始一輪</button>
      </div>
      <p v-if="error" class="notice error" role="alert">{{ error }} <button type="button" @click="load">重試</button></p>
      <p v-if="loading && !progress" role="status">載入中…</p>
      <template v-if="progress">
        <article class="card">
          <RotationBar :done="progress.done" :total="progress.total" :label="`${store.name} 本輪進度`" />
          <p class="muted">
            {{ progress.cycle ? `第 ${progress.cycle.cycleNo} 輪，${progress.cycle.startedOn} 開始` : "還沒開始第 1 輪（第一次匯入後開始）" }}
          </p>
          <p :class="isStale(progress.syncedAt, data.today) ? 'late' : 'muted'">庫存最後同步：{{ dateTimeText(progress.syncedAt) }}</p>
        </article>

        <RotationStoreMap v-if="map?.pages.length && view" :pages="map.pages" :cells="view.cells" @pick="showItems($event)" selectable />
        <p v-else-if="map" class="notice">這間門市還沒有儲位圖，請看下方清單。</p>

        <div v-if="view && map?.pages.length && view.unmapped.length" class="notice">
          <p>圖上還找不到位置的儲位（{{ view.unmapped.length }}）：</p>
          <div class="codes">
            <button v-for="l in view.unmapped" :key="l.key" type="button" @click="showItems([l.key])">{{ l.key }}（剩 {{ l.total - l.done }}）</button>
          </div>
        </div>

        <h3>各儲位進度（未盤多的在前）</h3>
        <p v-if="!locations.length" class="muted">沒有庫存資料。</p>
        <ul class="stores">
          <li v-for="l in locations" :key="l.key">
            <button type="button" class="name" :aria-label="`看 ${keyLabel(l.key)} 的未盤商品`" @click="showItems([l.key])">
              {{ keyLabel(l.key) }}<small v-if="cellOfKey.get(l.key) && cellOfKey.get(l.key) !== l.key">　盤 {{ cellOfKey.get(l.key) }}</small> ›
            </button>
            <RotationBar :done="l.done" :total="l.total" :label="`儲位 ${keyLabel(l.key)} 進度`" />
            <p class="muted">未盤 {{ fmt(l.total - l.done) }} 項{{ l.lastCountedOn ? `・最近盤 ${shortDay(l.lastCountedOn)}` : "" }}</p>
          </li>
        </ul>
      </template>
    </template>

    <Modal v-if="itemKeys && store" :title="`${store.name}・${itemKeys.map(keyLabel).join('、')}`" @cancel="itemKeys = null">
      <p v-if="itemError" class="notice error" role="alert">{{ itemError }}</p>
      <p v-else-if="!items" role="status">載入中…</p>
      <template v-else>
        <p>未盤 {{ items.filter((i) => !i.counted).length }} 項・全部 {{ items.length }} 項</p>
        <label class="check"><input v-model="showCounted" type="checkbox" />已盤的也顯示</label>
        <p v-if="!shownItems.length" class="muted">沒有未盤的商品。</p>
        <ul class="goods">
          <li v-for="i in shownItems" :key="i.code">
            <span>{{ i.name || "（未命名）" }}<small class="muted">{{ i.code }}</small></span>
            <span class="qty">{{ fmt(i.qty) }} {{ i.unit }}<small>{{ i.counted ? `✓已盤 ${i.countedOn ? shortDay(i.countedOn) : ""}` : "未盤" }}</small></span>
          </li>
        </ul>
      </template>
      <div class="dialog-actions"><button type="button" @click="itemKeys = null">關閉</button></div>
    </Modal>

    <Modal v-if="restarting && store && progress" :title="`重新開始一輪：${store.name}`" :busy="busy" @cancel="restarting = false">
      <form @submit.prevent="restart">
        <p>
          目前本輪完成 <b>{{ percent(progress.done, progress.total) ?? 0 }}%</b>（{{ fmt(progress.done) }}／{{ fmt(progress.total) }} 項）。重新開始後進度歸零；
          舊的場次與匯入紀錄都會保留，可以照常查看。
        </p>
        <label>請輸入門市代碼 {{ store.code }} 確認<input v-model="code" autocomplete="off" maxlength="10" /></label>
        <label>原因（選填）<input v-model="note" maxlength="500" /></label>
        <p v-if="restartError" class="notice error" role="alert">{{ restartError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="restarting = false">先不要</button>
          <button type="submit" class="danger" :disabled="busy || !codeOk">確定重新開始</button>
        </div>
      </form>
    </Modal>
  </section>
</template>

<style scoped>
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px 16px;
  margin-bottom: 16px;
  min-width: 0;
}
.card h2 {
  margin-bottom: 8px;
}
.card p {
  margin: 6px 0 0;
}
.late {
  color: var(--danger);
}
.check {
  display: flex !important;
  align-items: center;
  gap: 8px;
  min-height: 40px;
}
.stores {
  list-style: none;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(250px, 100%), 1fr));
  gap: 10px;
}
.stores li {
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  padding: 10px;
  min-width: 0;
}
.stores p {
  margin: 4px 0 0;
  font-size: 13px;
}
.name {
  width: 100%;
  text-align: left;
  white-space: normal;
  margin-bottom: 8px;
}
.head {
  align-items: center;
}
.head h2 {
  margin: 0;
}
.codes {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.codes button {
  margin: 0;
}
.goods {
  list-style: none;
  padding: 0;
}
.goods li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  border-bottom: 1px solid var(--line);
  padding: 6px 0;
  overflow-wrap: anywhere;
}
.goods small {
  display: block;
}
.qty {
  text-align: right;
  white-space: nowrap;
}
label {
  margin-top: 12px;
}
</style>
