<script setup lang="ts">
import { onMounted, ref } from "vue";
import Modal from "../Modal.vue";
import { DUE_NOTE_MAX, DUE_STATUS_LABELS, addDueNote, loadDueNotes, type DueNotes, type DueRow } from "../../lib/ga-due-board";

// 到期提醒的備註與處理紀錄。總務與該門市店長都可以留備註（備註只增不改）；店長不能標處理狀態，所以這裡只有備註。
const props = defineProps<{ row: DueRow }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const data = ref<DueNotes | null>(null);
const note = ref("");
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const fmt = (iso: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei", dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(iso));
const ref_ = () => ({ source: props.row.source, ref_id: props.row.ref_id, due_date: props.row.due_date });

async function load() {
  loading.value = true;
  error.value = "";
  try { data.value = (await loadDueNotes(ref_())).data; } catch (e) { error.value = (e as Error).message; } finally { loading.value = false; }
}
async function save() {
  if (saving.value || !note.value.trim()) return;
  saving.value = true;
  error.value = "";
  try {
    await addDueNote(ref_(), note.value.trim());
    note.value = "";
    emit("changed");
    await load();
  } catch (e) { error.value = (e as Error).message; } finally { saving.value = false; }
}
onMounted(load);
</script>

<template>
  <Modal :title="`備註：${row.title}`" :busy="saving" @cancel="emit('close')">
    <p v-if="loading" role="status">載入中…</p>
    <p v-if="error" class="notice error" role="alert" data-testid="due-note-error">{{ error }}</p>
    <template v-if="data">
      <p class="muted">目前狀態：{{ DUE_STATUS_LABELS[data.handled_status] }}　到期日：{{ row.due_date }}</p>
      <template v-if="row.can_note">
        <label class="field">新增備註<textarea v-model="note" rows="3" :maxlength="DUE_NOTE_MAX" data-testid="due-note-input" placeholder="例如：已聯絡廠商報價、預計下週續約" /></label>
        <div class="dialog-actions"><button type="button" class="primary" :disabled="saving || !note.trim()" data-testid="due-note-save" @click="save">{{ saving ? "儲存中…" : "留備註" }}</button></div>
      </template>
      <h3>備註</h3>
      <p v-if="!data.notes.length" class="muted" data-testid="due-note-empty">還沒有備註。</p>
      <ul v-else class="list" data-testid="due-note-list"><li v-for="n in data.notes" :key="n.id"><span>{{ n.note }}</span><small class="muted">{{ n.by || "—" }} · {{ fmt(n.at) }}</small></li></ul>
      <template v-if="data.events.length">
        <h3>處理紀錄</h3>
        <ul class="list" data-testid="due-note-events"><li v-for="e in data.events" :key="e.id"><span>{{ e.from_status ? DUE_STATUS_LABELS[e.from_status] : "待處理" }} → {{ DUE_STATUS_LABELS[e.to_status] }}<template v-if="e.reason">（{{ e.reason }}）</template><template v-if="e.note">：{{ e.note }}</template></span><small class="muted">{{ e.by || "—" }} · {{ fmt(e.at) }}</small></li></ul>
      </template>
    </template>
    <div class="dialog-actions"><button type="button" data-testid="due-note-close" @click="emit('close')">關閉</button></div>
  </Modal>
</template>

<style scoped>
.field { display: grid; gap: 6px; margin-bottom: 8px; }
h3 { font-size: 14px; margin: 14px 0 6px; }
.list { list-style: none; margin: 0 0 8px; padding: 0; display: grid; gap: 8px; }
.list li { display: grid; gap: 2px; border-bottom: 1px solid var(--line); padding-bottom: 6px; overflow-wrap: anywhere; }
</style>
