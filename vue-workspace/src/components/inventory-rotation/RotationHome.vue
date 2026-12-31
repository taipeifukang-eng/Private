<script setup lang="ts">
// 盤點管理「輪盤管理與分析」分頁：讀取 overview、切換月份／人員／子分頁，寫入成功後重抓。
import { computed, onMounted, reactive, ref, watch } from "vue";
import { ApiError, taiwanMonth } from "../../api";
import { useLatest } from "../../lib/ga";
import type { RotationOverview } from "../../../../lib/workspace/inventory-rotation/types";
import type { WorkTab } from "../../stores";
import { rotationApi, type RunWrite } from "./api";
import RotationCalendar from "./RotationCalendar.vue";
import RotationKpi from "./RotationKpi.vue";
import RotationSettings from "./RotationSettings.vue";
import RotationStores from "./RotationStores.vue";
import RotationSupport from "./RotationSupport.vue";
import { decidablePending, defaultMemberId, subTabs, type SubTab } from "./view";

const props = defineProps<{ tab: WorkTab }>();
const emit = defineEmits<{ dirty: [boolean] }>();

const month = ref(taiwanMonth());
const data = ref<RotationOverview | null>(null);
const loading = ref(false);
const error = ref("");
const message = ref("");
const section = ref<SubTab>("calendar");
const memberId = ref("");
const latest = useLatest();
const flags = reactive({ calendar: false, stores: false, kpi: false, support: false, settings: false });
const dirty = computed(() => Object.values(flags).some(Boolean));
watch(dirty, (v) => emit("dirty", v));

const tabs = computed(() => (data.value ? subTabs(data.value.caps) : []));
const pendingCount = computed(() => (data.value ? decidablePending(data.value.pendingSupport, data.value.meId).length : 0));
const dirtyText = computed(() =>
  tabs.value
    .filter((t) => flags[t.key])
    .map((t) => `「${t.label}」`)
    .join("、"),
);
const notMember = computed(
  () => !!data.value && !data.value.caps.manage && !data.value.members.some((m) => m.userId === data.value!.meId && m.isActive),
);

async function load() {
  const n = latest.next();
  loading.value = true;
  error.value = "";
  try {
    const res = await rotationApi.overview(month.value);
    if (!latest.isLatest(n)) return;
    data.value = res;
    if (!res.members.some((m) => m.userId === memberId.value)) memberId.value = defaultMemberId(res.members, res.meId, res.caps.manage);
    if (!subTabs(res.caps).some((t) => t.key === section.value)) section.value = subTabs(res.caps)[0]?.key ?? "calendar";
  } catch (e) {
    if (!latest.isLatest(n)) return;
    // 舊月份的資料不可留在畫面上冒充新月份
    if (data.value?.month !== month.value) data.value = null;
    error.value = (e as Error).message;
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}

const run: RunWrite = async (write, success) => {
  if (props.tab.busy) return new Error("另一個動作還在處理中，請稍候再試");
  props.tab.busy = true;
  message.value = "";
  try {
    await write();
    await load();
    message.value = success;
    return null;
  } catch (e) {
    // 資料被別人改過（409）或只存了一部分（partial）：先重抓，讓下一次送出用新版本
    if ((e instanceof ApiError && e.status === 409 && !e.data?.needsConfirm) || (e as { partial?: boolean }).partial) await load();
    return e as Error;
  } finally {
    props.tab.busy = false;
  }
};

/** 整頁儲存（關閉分頁時）遇到輪盤有未存內容。 */
function warnUnsaved() {
  message.value = "";
  error.value = "輪盤分頁有未儲存的內容，請先在各表單按儲存或取消變更。";
}
defineExpose({ warnUnsaved });

watch(month, (v) => {
  message.value = "";
  if (/^\d{4}-\d{2}$/.test(v)) load();
});
// 切換子分頁後，上一頁的成功訊息不再顯示
watch(section, () => (message.value = ""));
onMounted(load);
</script>

<template>
  <div class="rotation">
    <header class="page-heading">
      <div>
        <p class="eyebrow">營運 / 盤點</p>
        <h1>輪盤管理與分析</h1>
        <p class="muted">排程、選儲位、匯入盤點結果，看各門市進度與每週 KPI</p>
      </div>
      <div class="heading-actions">
        <button type="button" :disabled="loading || tab.busy" @click="load">重新整理</button>
      </div>
    </header>

    <div class="module-filters">
      <label>月份<input v-model.lazy="month" type="month" required :disabled="loading || tab.busy || dirty" /></label>
      <label v-if="data?.caps.manage && section === 'calendar'"
        >盤點人員<select v-model="memberId" :disabled="tab.busy || dirty">
          <option v-if="!data.members.length" :value="data.meId">尚未設定盤點人員</option>
          <option v-for="m in data.members" :key="m.userId" :value="m.userId">{{ m.name }}{{ m.isActive ? "" : "（停用）" }}</option>
        </select></label
      >
    </div>
    <p v-if="dirty" class="muted" role="status">{{ dirtyText }}分頁有未儲存內容，請先儲存或取消變更，才能切換月份或人員。</p>

    <p v-if="error" class="notice error" role="alert">{{ error }} <button type="button" :disabled="loading" @click="load">重試</button></p>
    <p v-if="message" class="notice success saved" role="status">{{ message }}</p>
    <p v-if="data && !data.calendarReady" class="notice">
      {{ data.month.slice(0, 4) }} 年度行事曆尚未發布，工作天暫時只扣週六、週日，KPI 目標可能與實際不同。
    </p>
    <p v-if="notMember" class="notice">您還沒被設為盤點人員，目前無法排程或登記。請聯絡盤點組主管。</p>
    <p v-if="loading && !data" role="status">載入中…</p>

    <template v-if="data">
      <div class="module-actions" role="tablist" aria-label="輪盤功能">
        <button
          v-for="t in tabs"
          :key="t.key"
          type="button"
          role="tab"
          :aria-selected="section === t.key"
          :class="{ primary: section === t.key }"
          @click="section = t.key"
        >
          {{ t.label }}<span v-if="t.key === 'support' && pendingCount">（待核可 {{ pendingCount }}）</span>
        </button>
      </div>
      <RotationCalendar
        v-if="data.caps.plan || data.caps.import || data.caps.manage"
        v-show="section === 'calendar'"
        :data="data"
        :member-id="memberId || data.meId"
        :run="run"
        :busy="tab.busy || loading"
        @dirty="flags.calendar = $event"
      />
      <RotationStores
        v-if="data.caps.plan || data.caps.import || data.caps.manage"
        v-show="section === 'stores'"
        :data="data"
        :active="section === 'stores'"
        :run="run"
        :busy="tab.busy || loading"
      />
      <RotationKpi
        v-if="data.caps.kpiOwn || data.caps.manage"
        v-show="section === 'kpi'"
        :data="data"
        :run="run"
        :busy="tab.busy || loading"
        @dirty="flags.kpi = $event"
      />
      <RotationSupport
        v-if="data.caps.kpiOwn || data.caps.manage"
        v-show="section === 'support'"
        :data="data"
        :run="run"
        :busy="tab.busy || loading"
        @dirty="flags.support = $event"
      />
      <RotationSettings
        v-if="data.caps.manage"
        v-show="section === 'settings'"
        :data="data"
        :run="run"
        :busy="tab.busy || loading"
        @dirty="flags.settings = $event"
      />
    </template>
  </div>
</template>

<style scoped>
.rotation {
  min-width: 0;
}
/* 成功訊息固定在可視範圍上緣，長頁面下方按儲存也看得到 */
.saved {
  position: sticky;
  top: 0;
  z-index: 5;
  box-shadow: 0 2px 8px rgb(0 0 0 / 18%);
}
</style>
