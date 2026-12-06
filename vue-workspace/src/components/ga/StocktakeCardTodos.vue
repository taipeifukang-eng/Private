<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import { openGaPage, useRefreshOnActivate } from "../../lib/ga";
import { CARD_TODO_STATUS_LABEL, type CardTodo, type CardTodoAbilities } from "../../lib/ga-stocktakes";
import { formatDateTime } from "../../lib/ga-transfers";
import { useSession, type WorkTab } from "../../stores";

// 盤點後續「補建卡待辦」：盤盈（清冊外、沒有設備卡）的項目在主管核准後列在這裡。
// 「補建設備卡」會開啟期初建檔的單筆新增並帶入盤點資料，建好後待辦自動結案；也可以填原因取消。
// planId 有值：只列這份盤點的全部待辦；沒有值：列所有盤點還沒處理的待辦。
const props = defineProps<{ tab: WorkTab; planId?: string }>();
const emit = defineEmits<{ changed: [] }>();
const session = useSession();
const caps = computed(() => session.data?.capabilities as Record<string, boolean> | undefined);

const rows = ref<CardTodo[]>([]);
const abilities = ref<CardTodoAbilities>({ build: false, cancel: false });
const loading = ref(false);
const error = ref("");
const showAll = ref(false);

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const q = new URLSearchParams();
    q.set("status", props.planId || showAll.value ? "ALL" : "OPEN");
    if (props.planId) q.set("planId", props.planId);
    const res = await api<{ data: CardTodo[]; permissions: CardTodoAbilities }>(`general-affairs/stocktakes/card-todos?${q}`);
    rows.value = res.data;
    abilities.value = res.permissions;
  } catch (e) {
    rows.value = [];
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
useRefreshOnActivate(props.tab, load);
watch(showAll, load);
defineExpose({ reload: load });

const openCount = computed(() => rows.value.filter((r) => r.status === "OPEN").length);
const infoText = (t: CardTodo) => [t.scan_info?.brand_model, t.scan_info?.serial_number && `序號 ${t.scan_info.serial_number}`, t.scan_info?.note && `註記：${t.scan_info.note}`, t.scan_info?.counted_by_name && `初盤 ${t.scan_info.counted_by_name}`].filter(Boolean).join(" · ");

function build(t: CardTodo) {
  openGaPage("ga-property-opening", undefined, {
    stocktakeTodo: {
      id: t.id, name: t.item_name, place: t.place_text || "", plan_no: t.plan_no || "", brand_model: t.scan_info?.brand_model || "",
      serial_number: t.scan_info?.serial_number || "", note: t.scan_info?.note || "",
    },
  });
}

const cancelling = ref<CardTodo | null>(null);
const reason = ref("");
const cancelError = ref("");
const busy = ref(false);
function startCancel(t: CardTodo) {
  cancelling.value = t;
  reason.value = "";
  cancelError.value = "";
}
async function doCancel() {
  const t = cancelling.value;
  if (!t) return;
  if (!reason.value.trim()) { cancelError.value = "請填寫取消原因"; return; }
  busy.value = true;
  cancelError.value = "";
  try {
    await api(`general-affairs/stocktakes/card-todos/${t.id}/cancel`, { method: "POST", body: JSON.stringify({ reason: reason.value.trim() }) });
    cancelling.value = null;
    await load();
    emit("changed");
  } catch (e) {
    cancelError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="todos" aria-label="補建卡待辦" data-testid="card-todos">
    <div class="bar">
      <h2>補建卡待辦<span v-if="openCount" class="count" data-testid="card-todo-open-count">（待處理 {{ openCount }} 筆）</span></h2>
      <label v-if="!planId" class="check"><input v-model="showAll" type="checkbox" /> 含已完成、已取消</label>
    </div>
    <p class="muted">盤點時在清冊外找到、還沒有設備卡的物品。請先確認是不是真的要建卡：要的話按「補建設備卡」，系統帶入盤點資料到期初建檔，建好後這裡自動結案；不需要建卡就取消並寫原因。</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <p v-if="loading && !rows.length" class="muted" role="status">載入中…</p>
    <ul class="list" aria-label="補建卡待辦清單">
      <li v-for="t in rows" :key="t.id" class="todo" data-testid="card-todo" :data-status="t.status">
        <div class="head">
          <strong>{{ t.item_name }}</strong>
          <span class="tag" :class="'st-' + t.status">{{ CARD_TODO_STATUS_LABEL[t.status] }}</span>
        </div>
        <p v-if="!planId && t.plan_no" class="line muted">盤點 {{ t.plan_no }}<template v-if="t.plan_name">（{{ t.plan_name }}）</template></p>
        <p class="line">地點：{{ t.place_text || "—" }}</p>
        <p v-if="infoText(t)" class="line muted">掃到的資訊：{{ infoText(t) }}</p>
        <p v-if="t.status === 'DONE'" class="line done">已建立設備卡（{{ t.done_by_name }}，{{ formatDateTime(t.done_at) }}）</p>
        <p v-if="t.status === 'CANCELLED'" class="line muted">已取消（{{ t.canceled_by_name }}，{{ formatDateTime(t.canceled_at) }}）：{{ t.canceled_reason }}</p>
        <div v-if="t.status === 'OPEN'" class="ops">
          <button v-if="abilities.build && caps?.gaPropertyRegister" type="button" class="primary" data-testid="card-todo-build" @click="build(t)">補建設備卡</button>
          <button v-if="abilities.cancel" type="button" data-testid="card-todo-cancel" @click="startCancel(t)">取消待辦</button>
        </div>
      </li>
      <li v-if="!rows.length && !loading" class="empty">{{ planId ? "這份盤點沒有補建卡待辦" : "目前沒有待處理的補建卡待辦" }}</li>
    </ul>

    <Modal v-if="cancelling" title="取消補建卡待辦" :busy="busy" @cancel="cancelling = null">
      <p class="muted">取消「{{ cancelling.item_name }}」的補建卡待辦後不會再提醒，請寫明原因（例如已丟棄、屬於別單位）。</p>
      <p v-if="cancelError" class="notice error" role="alert" data-testid="card-todo-cancel-error">{{ cancelError }}</p>
      <label class="field">原因（必填）<textarea v-model="reason" rows="3" maxlength="300" data-testid="card-todo-cancel-reason" /></label>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="cancelling = null">先不要</button>
        <button type="button" class="primary" :disabled="busy" data-testid="card-todo-cancel-confirm" @click="doCancel">{{ busy ? "處理中…" : "確定取消" }}</button>
      </div>
    </Modal>
  </section>
</template>

<style scoped>
.todos { margin: 20px 0; }
.bar { display: flex; justify-content: space-between; gap: 10px; align-items: center; flex-wrap: wrap; }
.bar h2 { font-size: 17px; margin: 0; }
.count { font-size: 14px; font-weight: 500; color: var(--muted); }
.check { display: inline-flex; gap: 6px; align-items: center; min-height: 40px; }
.list { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 10px; }
.todo { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 12px; display: grid; gap: 6px; min-width: 0; }
.todo p { margin: 0; overflow-wrap: anywhere; }
.head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.head strong { overflow-wrap: anywhere; }
.ops { display: flex; gap: 8px; flex-wrap: wrap; }
.ops button { min-height: 40px; }
.done { color: #166534; font-weight: 600; }
.st-OPEN { background: #fef3c7; color: #92400e; }
.st-DONE { background: #dcfce7; color: #166534; }
.st-CANCELLED { background: #f3f4f6; color: #4b5563; }
.empty { text-align: center; color: var(--muted); padding: 20px; border: 1px dashed var(--line); border-radius: 10px; }
.field { display: grid; gap: 6px; margin: 12px 0; }
.field textarea { width: 100%; }
</style>
