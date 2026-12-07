<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import AssetSitePicker from "./AssetSitePicker.vue";
import { PLACE_KIND_LABEL, type PlaceKind } from "../../lib/ga-transfers";
import { useDebounced, useLatest } from "../../lib/ga";

// 轉入地點挑選（發起設備轉移單用）：門市／總部使用單位（可指定保管人）／倉庫（庫存位置）。
// 轉到門市時，設備的使用單位、庫存位置、保管人會清空；轉到總部要選使用單位，保管人可以不填；轉到倉庫要選庫存位置。
export type PlaceTarget = { kind: PlaceKind; storeId: string; departmentId: string; custodianId: string; locationId: string; text: string };
const props = defineProps<{ modelValue: PlaceTarget; allowHq: boolean; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: PlaceTarget] }>();

type Opt = { id: string; code: string | null; name: string };
type Emp = { id: string; code: string | null; name: string; position: string | null };
const departments = ref<Opt[]>([]);
const locations = ref<Opt[]>([]);
const loadError = ref("");
const emp = ref<Emp | null>(null);
const q = ref("");
const debounced = useDebounced(q, 300);
const found = ref<Emp[]>([]);
const searching = ref(false);
const latest = useLatest();

const kinds = computed<PlaceKind[]>(() => (props.allowHq ? ["STORE", "DEPARTMENT", "WAREHOUSE"] : ["STORE"]));
function patch(p: Partial<PlaceTarget>) {
  emit("update:modelValue", { ...props.modelValue, ...p });
}
function setKind(kind: PlaceKind) {
  emp.value = null;
  q.value = "";
  found.value = [];
  emit("update:modelValue", { kind, storeId: "", departmentId: "", custodianId: "", locationId: "", text: "" });
}
// 門市挑選器會連發兩個事件（update:modelValue 與 select），第二個事件時 props 還是舊值；所以選到門市時把 storeId 與文字一次寫進去，不能只寫文字（否則會把剛選的 storeId 蓋回空白）
function onStore(s: { id?: string; store_code?: string; store_name?: string; short_name?: string | null } | null) {
  patch({ storeId: s?.id || "", text: s ? `${s.store_code || ""} ${s.short_name || s.store_name || ""}`.trim() : "" });
}
function setDept(id: string) {
  const d = departments.value.find((x) => x.id === id);
  patch({ departmentId: id, text: d ? `總部 ${d.name}${emp.value ? `（保管：${emp.value.name}）` : ""}` : "" });
}
function setLoc(id: string) {
  const l = locations.value.find((x) => x.id === id);
  patch({ locationId: id, text: l ? `倉庫 ${l.name}` : "" });
}
function pickEmp(e: Emp | null) {
  emp.value = e;
  q.value = "";
  found.value = [];
  const d = departments.value.find((x) => x.id === props.modelValue.departmentId);
  patch({ custodianId: e?.id || "", text: d ? `總部 ${d.name}${e ? `（保管：${e.name}）` : ""}` : props.modelValue.text });
}

onMounted(async () => {
  if (!props.allowHq) return;
  try {
    const res = await api<{ departments: Opt[]; locations: Opt[] }>("general-affairs/transfers/targets");
    departments.value = res.departments;
    locations.value = res.locations;
  } catch (e) {
    loadError.value = (e as Error).message;
  }
});
watch(debounced, async (term) => {
  const text = term.trim();
  if (!text) { found.value = []; return; }
  const n = latest.next();
  searching.value = true;
  try {
    const res = await api<{ data: Emp[] }>("general-affairs/transfers/targets/employees?" + new URLSearchParams({ q: text }));
    if (latest.isLatest(n)) found.value = res.data;
  } catch {
    if (latest.isLatest(n)) found.value = [];
  } finally {
    if (latest.isLatest(n)) searching.value = false;
  }
});
</script>

<template>
  <div class="place-picker" data-testid="place-target">
    <fieldset v-if="kinds.length > 1" class="kinds" :disabled="disabled">
      <legend>轉到哪裡</legend>
      <label v-for="k in kinds" :key="k" class="radio"><input type="radio" name="place-kind" :value="k" :checked="modelValue.kind === k" :data-testid="`place-kind-${k}`" @change="setKind(k)" />{{ PLACE_KIND_LABEL[k] }}</label>
    </fieldset>
    <p v-if="loadError" class="notice error" role="alert">{{ loadError }}</p>

    <AssetSitePicker v-if="modelValue.kind === 'STORE'" :model-value="modelValue.storeId" label="轉入門市" required @update:model-value="(v: string) => patch({ storeId: v })" @select="onStore" />

    <template v-else-if="modelValue.kind === 'DEPARTMENT'">
      <label>總部使用單位（必選）
        <select :value="modelValue.departmentId" aria-label="總部使用單位" data-testid="place-dept" @change="setDept(($event.target as HTMLSelectElement).value)">
          <option value="">請選擇使用單位</option>
          <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option>
        </select>
      </label>
      <p v-if="!departments.length && !loadError" class="muted">沒有可選的使用單位，請先到組織管理建立。</p>
      <div class="emp">
        <span class="lbl">保管人（選填）</span>
        <p v-if="emp" class="chosen"><strong>{{ emp.name }}</strong><span class="muted"> {{ emp.code || "" }}{{ emp.position ? " · " + emp.position : "" }}</span> <button type="button" class="link" @click="pickEmp(null)">改選</button></p>
        <template v-else>
          <input v-model="q" type="search" placeholder="輸入姓名或員編搜尋，不填也可以" aria-label="搜尋保管人" data-testid="place-emp-search" />
          <p v-if="searching" class="muted" role="status">搜尋中…</p>
          <ul v-if="found.length" class="opts"><li v-for="e in found" :key="e.id"><button type="button" data-testid="place-emp-option" @click="pickEmp(e)">{{ e.name }}<small class="muted"> {{ e.code || "" }}{{ e.position ? " · " + e.position : "" }}</small></button></li></ul>
        </template>
      </div>
    </template>

    <label v-else>倉庫（庫存位置，必選）
      <select :value="modelValue.locationId" aria-label="庫存位置" data-testid="place-loc" @change="setLoc(($event.target as HTMLSelectElement).value)">
        <option value="">請選擇庫存位置</option>
        <option v-for="l in locations" :key="l.id" :value="l.id">{{ l.name }}</option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.place-picker { display: grid; gap: 10px; margin: 8px 0; }
.kinds { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; display: flex; gap: 16px; flex-wrap: wrap; }
.kinds legend { font-size: 13px; color: var(--muted); padding: 0 4px; }
.radio { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; }
.lbl { font-size: 13px; color: var(--muted); display: block; margin-bottom: 4px; }
.chosen { margin: 0; overflow-wrap: anywhere; }
.opts { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 4px; }
.opts button { width: 100%; text-align: left; min-height: 38px; }
.link { border: 0; background: none; color: var(--primary); text-decoration: underline; min-height: 0; padding: 0 6px; }
select { width: 100%; }
</style>
