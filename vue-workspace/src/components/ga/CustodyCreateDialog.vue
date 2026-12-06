<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import EmployeePicker from "./EmployeePicker.vue";
import { useDebounced, useLatest } from "../../lib/ga";
import { CUSTODY_REASON_LABEL, CUSTODY_REASONS, type EmployeeOption } from "../../lib/ga-handovers";

// 建立人員設備交接單：先選要交接設備的人（只列有保管中設備的人，離職者也列出），接手人可先不填（沒有接手人，結案時會轉總務暫管清單）。
const props = defineProps<{ presetCode?: string }>();
const emit = defineEmits<{ close: []; saved: [info: { id: string; handover_no: string; item_count: number }] }>();
const search = ref(props.presetCode || "");
const debounced = useDebounced(search, 300);
const people = ref<EmployeeOption[]>([]);
const chosen = ref<EmployeeOption | null>(null);
const receiver = ref<EmployeeOption | null>(null);
const reason = ref("RESIGNATION");
const note = ref("");
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const latest = useLatest();

async function load() {
  const n = latest.next();
  loading.value = true;
  try {
    const res = await api<{ data: EmployeeOption[] }>("general-affairs/custody-handovers/employees?q=" + encodeURIComponent(debounced.value.trim()));
    if (!latest.isLatest(n)) return;
    people.value = res.data;
    if (props.presetCode && !chosen.value && res.data.length === 1) chosen.value = res.data[0];
  } catch (e) {
    if (latest.isLatest(n)) { people.value = []; error.value = (e as Error).message; }
  } finally {
    if (latest.isLatest(n)) loading.value = false;
  }
}
onMounted(load);
watch(debounced, load);
const problem = computed(() => (chosen.value?.has_open_handover ? "這位人員已經有進行中的設備交接單" : receiver.value && chosen.value && receiver.value.id === chosen.value.id ? "接手人不能是本人" : ""));
const canSave = computed(() => !!chosen.value && !problem.value && !busy.value);

async function save() {
  if (!canSave.value) return;
  busy.value = true;
  error.value = "";
  try {
    const res = await api<{ data: { id: string; handover_no: string; item_count: number } }>("general-affairs/custody-handovers", {
      method: "POST",
      body: JSON.stringify({ employee_id: chosen.value!.id, receiver_employee_id: receiver.value?.id || null, reason_kind: reason.value, note: note.value.trim() || null }),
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
  <Modal title="建立人員設備交接單" :busy="busy" @cancel="emit('close')">
    <p class="muted">選離職或異動的人員，系統帶出他目前保管中的設備。可列印給他簽名，或在總務的手機、平板直接電子簽名。</p>
    <p v-if="error" class="notice error" role="alert" data-testid="custody-create-error">{{ error }}</p>
    <form class="form" @submit.prevent="save">
      <div v-if="!chosen" class="pick">
        <label>搜尋人員<input v-model="search" type="search" placeholder="姓名或員編（只列有保管設備的人）" data-testid="custody-employee-search" /></label>
        <p v-if="loading" class="muted" role="status">載入中…</p>
        <ul class="opts">
          <li v-for="p in people" :key="p.id">
            <button type="button" :disabled="p.has_open_handover" data-testid="custody-employee-option" @click="chosen = p">
              <strong>{{ p.employee_name }}</strong><small class="muted"> {{ p.employee_code || "" }}{{ p.position ? " · " + p.position : "" }}{{ p.is_active ? "" : "（已離職）" }}</small>
              <span class="n">保管 {{ p.held_count }} 件<template v-if="p.has_open_handover">・已有進行中的交接單</template></span>
            </button>
          </li>
        </ul>
        <p v-if="!people.length && !loading" class="muted">沒有找到有保管中設備的人員</p>
      </div>
      <p v-else class="chosen"><strong>{{ chosen.employee_name }}</strong><span class="muted"> {{ chosen.employee_code || "" }}　保管 {{ chosen.held_count }} 件</span> <button type="button" class="link" @click="chosen = null">改選</button></p>
      <label>交接原因
        <select v-model="reason" data-testid="custody-reason"><option v-for="r in CUSTODY_REASONS" :key="r" :value="r">{{ CUSTODY_REASON_LABEL[r] }}</option></select>
      </label>
      <EmployeePicker v-model="receiver" label="接手人（選填，沒有就轉總務暫管清單）" :exclude="chosen?.id" />
      <p v-if="!receiver" class="notice" role="note">沒有接手人：結案時設備會轉成一份「總務暫管清單」，保留原部門、職位與原保管人，新人到職時再整份轉給他。</p>
      <p v-if="problem" class="notice error" role="alert">{{ problem }}</p>
      <label>備註（選填）<textarea v-model="note" rows="2" maxlength="500" /></label>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">取消</button>
        <button type="submit" class="primary" :disabled="!canSave" data-testid="custody-create-submit">{{ busy ? "建立中…" : "建立並帶出設備清單" }}</button>
      </div>
    </form>
  </Modal>
</template>

<style scoped>
.form { display: grid; gap: 14px; }
label { display: grid; gap: 6px; }
.chosen { margin: 0; }
.link { border: 0; background: transparent; color: var(--primary); text-decoration: underline; min-height: 32px; }
.opts { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; max-height: 260px; overflow: auto; }
.opts button { width: 100%; text-align: left; white-space: normal; min-height: 48px; display: grid; gap: 2px; }
.n { font-size: 12px; color: var(--muted); }
</style>
