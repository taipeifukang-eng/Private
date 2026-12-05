<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import { useDebounced, useLatest } from "../../lib/ga";

// 建立店長交接單（總務）：選門市 → 交出店長（該店現任店長）→ 接收店長（搜尋帳號）。建好後帶出該店設備清單快照。
const props = defineProps<{ presetStoreId?: string }>();
const emit = defineEmits<{ close: []; saved: [info: { id: string; handover_no: string; item_count: number }] }>();
type Store = { id: string; label: string };
type Manager = { user_id: string; name: string; email: string; is_primary: boolean };
type Person = { user_id: string; name: string; email: string };

const stores = ref<Store[]>([]);
const managers = ref<Manager[]>([]);
const storeId = ref("");
const outId = ref("");
const inPerson = ref<Person | null>(null);
const note = ref("");
const search = ref("");
const debounced = useDebounced(search, 300);
const found = ref<Person[]>([]);
const busy = ref(false);
const error = ref("");
const loading = ref(true);
const latest = useLatest();

onMounted(async () => {
  try {
    stores.value = (await api<{ stores: Store[] }>("general-affairs/handovers/options")).stores;
    if (props.presetStoreId && stores.value.some((s) => s.id === props.presetStoreId)) storeId.value = props.presetStoreId;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
});
watch(storeId, async (id) => {
  outId.value = "";
  managers.value = [];
  if (!id) return;
  try {
    managers.value = (await api<{ managers: Manager[] }>("general-affairs/handovers/options?storeId=" + id)).managers;
    if (managers.value.length === 1) outId.value = managers.value[0].user_id;
  } catch (e) {
    error.value = (e as Error).message;
  }
});
watch(debounced, async (term) => {
  const text = term.trim();
  if (!text) { found.value = []; return; }
  const n = latest.next();
  try {
    const res = await api<{ data: Person[] }>("general-affairs/handovers/people?q=" + encodeURIComponent(text));
    if (latest.isLatest(n)) found.value = res.data;
  } catch {
    if (latest.isLatest(n)) found.value = [];
  }
});
const sameProblem = computed(() => !!outId.value && !!inPerson.value && outId.value === inPerson.value.user_id);
const canSave = computed(() => !!storeId.value && !!outId.value && !!inPerson.value && !sameProblem.value && !busy.value);

async function save() {
  if (!canSave.value) return;
  busy.value = true;
  error.value = "";
  try {
    const res = await api<{ data: { id: string; handover_no: string; item_count: number } }>("general-affairs/handovers", {
      method: "POST",
      body: JSON.stringify({ store_id: storeId.value, out_user_id: outId.value, in_user_id: inPerson.value!.user_id, note: note.value.trim() || null }),
    });
    emit("saved", res.data);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal title="建立店長交接單" :busy="busy" @cancel="emit('close')">
    <p class="muted">營業部通知店長異動後，由總務建單。建好後系統帶出該店目前的設備清單，兩位店長各自在手機點收並簽名，雙方簽完再由總務結案。</p>
    <p v-if="error" class="notice error" role="alert" data-testid="handover-create-error">{{ error }}</p>
    <p v-if="loading" class="muted" role="status">載入中…</p>
    <form class="form" @submit.prevent="save">
      <label>門市
        <select v-model="storeId" required data-testid="handover-store">
          <option value="">請選擇門市</option>
          <option v-for="s in stores" :key="s.id" :value="s.id">{{ s.label }}</option>
        </select>
      </label>
      <label>交出店長（目前的店長）
        <select v-model="outId" required :disabled="!storeId" data-testid="handover-out">
          <option value="">{{ storeId ? (managers.length ? "請選擇" : "這間門市沒有登記店長") : "請先選門市" }}</option>
          <option v-for="m in managers" :key="m.user_id" :value="m.user_id">{{ m.name }}{{ m.is_primary ? "（主要）" : "" }}</option>
        </select>
      </label>
      <div class="in-block">
        <span class="lbl">接收店長</span>
        <p v-if="inPerson" class="chosen"><strong>{{ inPerson.name }}</strong><span class="muted"> {{ inPerson.email }}</span> <button type="button" class="link" @click="inPerson = null">改選</button></p>
        <template v-else>
          <input v-model="search" type="search" placeholder="輸入姓名或 Email 搜尋" aria-label="搜尋接收店長" data-testid="handover-in-search" />
          <ul v-if="found.length" class="opts">
            <li v-for="p in found" :key="p.user_id"><button type="button" data-testid="handover-in-option" @click="inPerson = p; search = ''; found = []">{{ p.name }}<small class="muted"> {{ p.email }}</small></button></li>
          </ul>
        </template>
      </div>
      <p v-if="sameProblem" class="notice error" role="alert">交出店長與接收店長不能是同一個人</p>
      <label>備註（選填）<textarea v-model="note" rows="2" maxlength="500" /></label>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button type="submit" class="primary" :disabled="!canSave" data-testid="handover-create-submit">{{ busy ? "建立中…" : "建立並帶出設備清單" }}</button>
      </div>
    </form>
  </Modal>
</template>

<style scoped>
.form { display: grid; gap: 14px; }
label, .in-block { display: grid; gap: 6px; }
.lbl { font-weight: 600; }
.chosen { margin: 0; }
.link { border: 0; background: transparent; color: var(--primary); text-decoration: underline; min-height: 32px; }
.opts { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; max-height: 200px; overflow: auto; }
.opts button { width: 100%; text-align: left; white-space: normal; min-height: 44px; }
</style>
