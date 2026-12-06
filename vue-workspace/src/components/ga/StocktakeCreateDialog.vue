<script setup lang="ts">
import { ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import { useDebounced, useLatest } from "../../lib/ga";
import { STOCKTAKE_TYPE_LABEL, STOCKTAKE_UNIT_KIND_LABEL, validateCreatePayload, type StocktakeUnitKind } from "../../lib/ga-stocktakes";

// 建立盤點計畫：名稱、基準日、全盤／抽盤，選盤點範圍（門市、部門、倉庫可混選）；建立時系統立刻產生盤點清冊快照（設備逐件、數量品項依庫存餘額）。
const emit = defineEmits<{ close: []; saved: [info: { id: string; plan_no: string; equipment_count: number; quantity_count: number }] }>();
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const name = ref("");
const baseDate = ref(today);
const type = ref<"FULL" | "SAMPLE">("FULL");
const percent = ref(20);
const note = ref("");
const kind = ref<StocktakeUnitKind>("STORE");
const search = ref("");
const debounced = useDebounced(search, 300);
const options = ref<{ id: string; label: string }[]>([]);
const picked = ref<{ kind: StocktakeUnitKind; id: string; label: string }[]>([]);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const latest = useLatest();

async function loadOptions() {
  const n = latest.next();
  loading.value = true;
  try {
    const res = await api<{ data: { id: string; label: string }[] }>(`general-affairs/stocktakes/scope-options?kind=${kind.value}&q=${encodeURIComponent(debounced.value.trim())}`);
    if (latest.isLatest(n)) options.value = res.data;
  } catch (e) {
    if (latest.isLatest(n)) { options.value = []; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
watch([kind, debounced], loadOptions, { immediate: true });

const isPicked = (id: string) => picked.value.some((p) => p.id === id && p.kind === kind.value);
function toggle(o: { id: string; label: string }) {
  if (isPicked(o.id)) picked.value = picked.value.filter((p) => !(p.id === o.id && p.kind === kind.value));
  else picked.value = [...picked.value, { kind: kind.value, id: o.id, label: o.label }];
}

async function save() {
  error.value = "";
  const v = validateCreatePayload({ name: name.value, base_date: baseDate.value, stocktake_type: type.value, sample_percent: type.value === "SAMPLE" ? percent.value : null, note: note.value, scopes: picked.value.map((p) => ({ kind: p.kind, id: p.id })) });
  if (!v.ok) { error.value = v.message; return; }
  busy.value = true;
  try {
    const res = await api<{ data: { id: string; plan_no: string; equipment_count: number; quantity_count: number } }>("general-affairs/stocktakes", { method: "POST", body: JSON.stringify(v.value) });
    emit("saved", res.data);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal title="新增盤點計畫" :busy="busy" @cancel="emit('close')">
    <p class="muted">建立後系統會立刻依範圍產生「盤點清冊快照」，之後設備異動不會影響這份清冊。各單位店長用手機掃 QR 初盤，總務複盤後送主管核准。</p>
    <p v-if="error" class="notice error" role="alert" data-testid="stocktake-create-error">{{ error }}</p>
    <label class="field">盤點名稱（必填）<input v-model="name" maxlength="80" placeholder="例如：2026 年度全店設備盤點" data-testid="stocktake-name" /></label>
    <div class="row">
      <label class="field">基準日<input v-model="baseDate" type="date" data-testid="stocktake-base-date" /></label>
      <label class="field">類型
        <select v-model="type" data-testid="stocktake-type"><option v-for="(l, k) in STOCKTAKE_TYPE_LABEL" :key="k" :value="k">{{ l }}</option></select>
      </label>
      <label v-if="type === 'SAMPLE'" class="field">抽盤比例（%）<input v-model.number="percent" type="number" min="1" max="99" data-testid="stocktake-percent" /></label>
    </div>
    <p v-if="type === 'SAMPLE'" class="muted small">抽盤：每個範圍隨機抽出所填比例的設備與庫存品項進清冊，其餘不盤。</p>

    <section class="field" data-testid="stocktake-scope-picker">
      <strong>盤點範圍（至少選一個，可混選）</strong>
      <div class="kinds" role="tablist" aria-label="範圍類型">
        <button v-for="(l, k) in STOCKTAKE_UNIT_KIND_LABEL" :key="k" type="button" role="tab" :aria-selected="kind === k" :class="{ on: kind === k }" @click="kind = k; search = ''">{{ l }}</button>
      </div>
      <input v-model="search" type="search" :placeholder="`搜尋${STOCKTAKE_UNIT_KIND_LABEL[kind]}`" :aria-label="`搜尋${STOCKTAKE_UNIT_KIND_LABEL[kind]}`" />
      <ul class="results" :aria-label="`可選的${STOCKTAKE_UNIT_KIND_LABEL[kind]}`">
        <li v-for="o in options" :key="o.id">
          <label><input type="checkbox" :checked="isPicked(o.id)" @change="toggle(o)" /> {{ o.label }}</label>
        </li>
        <li v-if="!options.length && !loading" class="muted">沒有符合的{{ STOCKTAKE_UNIT_KIND_LABEL[kind] }}</li>
      </ul>
      <p v-if="picked.length" class="picked" data-testid="stocktake-picked">
        已選 {{ picked.length }} 個：
        <span v-for="p in picked" :key="p.kind + p.id" class="chip">{{ STOCKTAKE_UNIT_KIND_LABEL[p.kind] }}・{{ p.label }}<button type="button" :aria-label="`移除 ${p.label}`" @click="picked = picked.filter((x) => x !== p)">×</button></span>
      </p>
    </section>
    <label class="field">備註（選填）<textarea v-model="note" rows="2" maxlength="500" /></label>
    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button type="button" class="primary" :disabled="busy" data-testid="stocktake-create-save" @click="save">{{ busy ? "建立中…" : "建立並產生清冊" }}</button>
    </div>
  </Modal>
</template>

<style scoped>
.field { display: grid; gap: 6px; margin: 12px 0; min-width: 0; }
.field input, .field select, .field textarea { width: 100%; }
.row { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
.kinds { display: flex; gap: 8px; flex-wrap: wrap; }
.kinds button { min-height: 40px; padding: 4px 14px; }
.kinds button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.results { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; max-height: 200px; overflow: auto; }
.results li { border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; min-width: 0; overflow-wrap: anywhere; }
.results label { display: flex; gap: 8px; align-items: center; }
.picked { margin: 0; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.chip { background: var(--soft); border-radius: 12px; padding: 2px 4px 2px 10px; display: inline-flex; gap: 4px; align-items: center; font-size: 13px; }
.chip button { min-height: 24px; min-width: 24px; padding: 0; border: 0; background: transparent; }
.small { font-size: 12px; margin: 0; }
</style>
