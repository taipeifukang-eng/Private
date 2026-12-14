<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import Modal from "../Modal.vue";
import { api } from "../../api";
import { LIFE_SUGGESTIONS, lifeSuggestionFor, saveLifeDefaults } from "../../lib/ga-due-board";

// 批次填品類預設耐用年數：預設只填空值；要改已有值的品類，要明確勾「覆蓋已填的」（資料庫會留紀錄，可還原）。可一鍵帶入建議年數。
const emit = defineEmits<{ close: []; saved: [updated: number] }>();
type Cat = { id: string; mgmt_code: string; code: string; name: string; default_useful_life_years: number | string | null; is_active: boolean };
const cats = ref<Cat[]>([]);
const input = ref<Record<string, string>>({});
const overwrite = ref(false);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const result = ref<{ updated: number; skipped: { reason: string }[] } | null>(null);
const current = (c: Cat) => (c.default_useful_life_years === null || c.default_useful_life_years === "" ? null : Number(c.default_useful_life_years));
const editable = (c: Cat) => current(c) === null || overwrite.value;
const text = (n: number | null) => (n === null ? "未設" : `${n} 年`);

onMounted(async () => {
  try {
    const res = await api<{ data: Cat[] }>("general-affairs/item-categories");
    cats.value = res.data.filter((c) => c.is_active);
  } catch (e) { error.value = (e as Error).message; } finally { loading.value = false; }
});
function fillSuggestions() {
  const next = { ...input.value };
  for (const c of cats.value) {
    const s = lifeSuggestionFor(c.mgmt_code, c.code);
    if (s !== null && editable(c) && current(c) !== s) next[c.id] = String(s);
  }
  input.value = next;
}
const entries = computed(() => cats.value.filter((c) => editable(c) && input.value[c.id]?.trim()).map((c) => ({ category_id: c.id, years: Number(input.value[c.id]) })));
const bad = computed(() => entries.value.some((e) => !Number.isFinite(e.years) || e.years <= 0 || e.years > 99 || Math.round(e.years * 10) / 10 !== e.years));
const suggestionCount = LIFE_SUGGESTIONS.length;

async function save() {
  if (busy.value || !entries.value.length || bad.value) return;
  busy.value = true;
  error.value = "";
  try {
    result.value = (await saveLifeDefaults(entries.value, overwrite.value)).data;
    emit("saved", result.value.updated);
  } catch (e) { error.value = (e as Error).message; } finally { busy.value = false; }
}
</script>

<template>
  <Modal title="批次填預設耐用年數" :busy="busy" wide @cancel="emit('close')">
    <template v-if="!result">
      <p>設備沒有單件耐用年數時，到期提醒會用品類的預設年數推算「年限到期日」。預設只填還沒設定的品類；已填的不會被改，除非勾選「覆蓋已填的」。</p>
      <div class="bar">
        <button type="button" data-testid="due-life-suggest" @click="fillSuggestions">帶入建議年數（{{ suggestionCount }} 個品類）</button>
        <label><input v-model="overwrite" type="checkbox" data-testid="due-life-overwrite" />覆蓋已填的</label>
      </div>
      <p v-if="loading" role="status">載入中…</p>
      <div class="table-scroll">
        <table>
          <thead><tr><th>品類</th><th>目前預設</th><th>建議</th><th>要填的年數</th></tr></thead>
          <tbody>
            <tr v-for="c in cats" :key="c.id" :data-testid="`due-life-${c.code}`">
              <td>{{ c.mgmt_code }} {{ c.code }} {{ c.name }}</td>
              <td>{{ text(current(c)) }}</td>
              <td>{{ lifeSuggestionFor(c.mgmt_code, c.code) === null ? "—" : text(lifeSuggestionFor(c.mgmt_code, c.code)) }}</td>
              <td><input v-model="input[c.id]" type="number" min="0.1" max="99" step="0.1" inputmode="decimal" :disabled="!editable(c)" :aria-label="`${c.name} 預設耐用年數`" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="bad" class="notice error" role="alert">耐用年數要大於 0、不超過 99，最多一位小數。</p>
      <p v-if="error" class="notice error" role="alert" data-testid="due-life-error">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button type="button" class="primary" :disabled="busy || !entries.length || bad" data-testid="due-life-save" @click="save">{{ busy ? "儲存中…" : `儲存（${entries.length} 個品類）` }}</button>
      </div>
    </template>
    <template v-else>
      <p class="notice success" role="status" data-testid="due-life-result">已更新 {{ result.updated }} 個品類<template v-if="result.skipped.length">，{{ result.skipped.length }} 個略過</template>。</p>
      <ul v-if="result.skipped.length" class="skipped"><li v-for="(s, i) in result.skipped" :key="i">{{ s.reason }}</li></ul>
      <div class="dialog-actions"><button type="button" class="primary" data-testid="due-life-close" @click="emit('close')">關閉</button></div>
    </template>
  </Modal>
</template>

<style scoped>
.bar { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; margin: 0 0 10px; }
.bar label { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; }
.table-scroll { max-height: 50vh; overflow: auto; }
td input { width: 90px; }
.skipped { margin: 0 0 12px; padding-left: 18px; font-size: 13px; color: var(--muted); }
</style>
