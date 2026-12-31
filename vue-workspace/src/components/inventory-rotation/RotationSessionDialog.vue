<script setup lang="ts">
// 單一場次：選儲位、匯入盤點明細表、看結果、改期、取消、收尾場；主管另可人工補登舊資料。
import { computed, ref, watch } from "vue";
import Modal from "../Modal.vue";
import type { RotationCaps, RotationSession } from "../../../../lib/workspace/inventory-rotation/types";
import { rotationApi, type RunWrite } from "./api";
import RotationImport from "./RotationImport.vue";
import RotationImportSummary from "./RotationImportSummary.vue";
import RotationSlots from "./RotationSlots.vue";
import { belowMinText, isBelowMin, isFrozen, resultError, sessionActions, sessionStatusText, shortDay, taipeiTime, toTimestamp } from "./view";

const props = defineProps<{
  session: RotationSession;
  storeName: string;
  today: string;
  minItems: number;
  caps: RotationCaps;
  meId: string;
  run: RunWrite;
  busy: boolean;
}>();
const emit = defineEmits<{ close: []; dirty: [boolean] }>();

type Mode = "" | "slots" | "import" | "summary" | "move" | "cancel" | "result" | "closing" | "void";
const actions = computed(() => sessionActions(props.session, props.today, props.caps, props.meId));
// 已匯入的先看結果
const mode = ref<Mode>(actions.value.summary ? "summary" : "");
/** 選儲位、匯入、看結果用寬視窗。 */
const wide = computed(() => ["slots", "import", "summary"].includes(mode.value));
const isForm = computed(() => ["move", "cancel", "result", "closing", "void"].includes(mode.value));
const importWarnings = ref<string[]>([]);
function imported(warnings: string[]) {
  importWarnings.value = warnings;
  mode.value = "summary";
}
const frozen = computed(() => isFrozen(props.session, props.today));
/** 登錄表單輸入時即時提示（仍可儲存）。 */
const formBelowMin = computed(
  () => form.value.validItems !== "" && !form.value.isClosing && Number(form.value.validItems) < props.minItems,
);
const error = ref("");
const form = ref({ planDate: "", reason: "", orderNo: "", totalItems: "" as number | string, validItems: "" as number | string, isClosing: false, started: "", ended: "", note: "" });
let initial = "";

function choose(next: Mode) {
  const s = props.session;
  mode.value = next;
  error.value = "";
  form.value = {
    planDate: "",
    reason: "",
    orderNo: s.orderNo ?? "",
    totalItems: s.totalItems ?? "",
    validItems: s.validItems ?? "",
    isClosing: s.isClosing,
    started: taipeiTime(s.startedAt),
    ended: taipeiTime(s.endedAt),
    note: s.note ?? "",
  };
  initial = JSON.stringify(form.value);
  emit("dirty", false);
}
watch(form, () => emit("dirty", isForm.value && JSON.stringify(form.value) !== initial), { deep: true });

async function send(body: Record<string, unknown>, success: string) {
  error.value = "";
  const failed = await props.run(() => rotationApi.changeSession(props.session.id, { version: props.session.version, ...body }), success);
  if (failed) error.value = failed.message;
  else {
    emit("dirty", false);
    emit("close");
  }
}
function submit() {
  const f = form.value;
  const reason = f.reason.trim() || null;
  if (mode.value === "closing") return void toggleClosing(reason);
  if (mode.value === "void") return void voidImport(reason);
  if (mode.value === "move") {
    if (!f.planDate || f.planDate < props.today) return void (error.value = "請選擇今天或之後的新日期");
    if (f.planDate === props.session.planDate) return void (error.value = "請選另一個日期");
    if (frozen.value && !reason) return void (error.value = "當天或過去的排程改期要填原因");
    return void send({ action: "move", planDate: f.planDate, reason }, `已改到 ${shortDay(f.planDate)}`);
  }
  if (mode.value === "cancel") {
    if (frozen.value && !reason) return void (error.value = "當天或過去的排程取消要填原因");
    return void send({ action: "cancel", reason }, frozen.value ? "已記為未執行" : "已取消排程");
  }
  const invalid = resultError(f);
  if (invalid) return void (error.value = invalid);
  if (f.started && f.ended && f.ended < f.started) return void (error.value = "結束時間不可早於開始時間");
  return void send(
    {
      action: "result",
      orderNo: f.orderNo.trim(),
      totalItems: Number(f.totalItems),
      validItems: Number(f.validItems),
      isClosing: props.caps.manage ? f.isClosing : null,
      startedAt: toTimestamp(props.session.planDate, f.started),
      endedAt: toTimestamp(props.session.planDate, f.ended),
      note: f.note.trim() || null,
      reason,
    },
    "盤點結果已登錄",
  );
}
async function voidImport(reason: string | null) {
  if (!reason) return void (error.value = "請填寫作廢原因");
  error.value = "";
  const failed = await props.run(() => rotationApi.voidImport(props.session.id, { version: props.session.version, reason }), "已作廢匯入，場次回到排定中");
  if (failed) error.value = failed.message;
  else {
    emit("dirty", false);
    emit("close");
  }
}
const toggleClosing = (reason: string | null = null) =>
  send({ action: "closing", isClosing: !props.session.isClosing, reason }, props.session.isClosing ? "已取消收尾場標記" : "已標記為收尾場");
/** 已盤點的場次先開表單（超過 7 天要填原因）；排定中的直接送出。 */
const startClosing = () => (props.session.status === "counted" ? choose("closing") : toggleClosing());
</script>

<template>
  <Modal :title="`${shortDay(session.planDate)} ${storeName}`" :busy="busy" :wide="wide" @cancel="emit('close')">
    <p>
      狀態：<strong>{{ sessionStatusText(session, today) }}</strong>
      <span v-if="session.sameDayAdded">・當天新增</span><span v-if="session.isClosing">・收尾場</span>
    </p>
    <p v-if="session.status === 'counted'" class="muted">
      單號 {{ session.orderNo }}・總項數 {{ session.totalItems }}・有效 {{ session.validItems }}{{ session.source === "manual" ? "（人工登錄）" : "" }}
    </p>
    <p v-if="isBelowMin(session, minItems)" class="notice">{{ belowMinText(minItems) }}</p>
    <p v-if="session.reason" class="muted">原因：{{ session.reason }}</p>
    <p v-if="session.note" class="muted">備註：{{ session.note }}</p>

    <div class="module-actions">
      <button v-if="actions.slots" type="button" :aria-pressed="mode === 'slots'" :class="{ primary: mode === 'slots' }" @click="choose('slots')">
        選儲位<template v-if="session.slotCount">（{{ session.slotCount }}）</template>
      </button>
      <button v-if="actions.import" type="button" :aria-pressed="mode === 'import'" :class="{ primary: mode === 'import' }" @click="choose('import')">
        {{ session.importVersion ? "重新匯入" : "匯入盤點明細表" }}
      </button>
      <button v-if="actions.summary" type="button" :aria-pressed="mode === 'summary'" :class="{ primary: mode === 'summary' }" @click="choose('summary')">盤點結果</button>
      <button v-if="actions.move" type="button" :aria-pressed="mode === 'move'" :class="{ primary: mode === 'move' }" @click="choose('move')">改期</button>
      <button v-if="actions.cancel" type="button" :aria-pressed="mode === 'cancel'" class="danger" @click="choose('cancel')">取消排程</button>
      <button v-if="actions.result" type="button" :aria-pressed="mode === 'result'" :class="{ primary: mode === 'result' }" @click="choose('result')">
        {{ session.status === "counted" ? "更正人工紀錄" : "人工補登" }}
      </button>
      <button v-if="actions.void" type="button" :aria-pressed="mode === 'void'" class="danger" @click="choose('void')">作廢匯入</button>
      <button v-if="actions.closing && !isForm" type="button" :disabled="busy" @click="startClosing">{{ session.isClosing ? "取消收尾場" : "標記為收尾場" }}</button>
    </div>

    <ul v-if="importWarnings.length && mode === 'summary'" class="notice" role="status">
      <li v-for="w in importWarnings" :key="w">提醒：{{ w }}</li>
    </ul>
    <RotationSlots v-if="mode === 'slots' && actions.slots" :session="session" :run="run" :busy="busy" @dirty="emit('dirty', $event)" />
    <RotationImport v-if="mode === 'import' && actions.import" :session="session" :run="run" :busy="busy" @dirty="emit('dirty', $event)" @done="imported" />
    <RotationImportSummary v-if="mode === 'summary'" :session="session" />

    <form v-if="isForm" novalidate @submit.prevent="submit">
      <p v-if="frozen && (mode === 'move' || mode === 'cancel')" class="notice">這是今天或過去的排程，原場次會記為「未執行」並保留在 KPI 紀錄，原因必填。</p>
      <label v-if="mode === 'move'">新日期<input v-model="form.planDate" type="date" :min="today" /></label>
      <template v-if="mode === 'void'">
        <p class="notice">匯錯場次時使用：這一場的匯入不再計算進度與 KPI（檔案紀錄保留），場次回到「排定中」，同一個檔案可以再匯到正確的場次。</p>
        <label>作廢原因（必填）<input v-model="form.reason" maxlength="500" /></label>
      </template>
      <template v-else-if="mode === 'closing'">
        <p>{{ session.isClosing ? "取消這一場的收尾場標記。" : "把這一場標記為收尾場（算有效一場，不列入月平均）。" }}</p>
        <label>原因（登錄超過 7 天時必填）<input v-model="form.reason" maxlength="500" /></label>
      </template>
      <template v-else-if="mode === 'result'">
        <label>盤點單號<input v-model="form.orderNo" maxlength="50" /></label>
        <label>總項數<input v-model="form.totalItems" type="number" min="0" inputmode="numeric" /></label>
        <label>有效項數<input v-model="form.validItems" type="number" min="0" inputmode="numeric" aria-describedby="rot-valid-help" /></label>
        <p id="rot-valid-help" class="muted">
          有效項數：不重複品號數，不含 01、97、98、99 開頭的貨號；本輪已盤過的不算（必盤複盤品項可算）。單場至少 {{ minItems }} 項才算一場。
        </p>
        <p v-if="formBelowMin" class="notice" role="status">{{ belowMinText(minItems) }}（仍可儲存）</p>
        <label>開始時間（選填）<input v-model="form.started" type="time" /></label>
        <label>結束時間（選填）<input v-model="form.ended" type="time" /></label>
        <label>備註（選填）<input v-model="form.note" maxlength="500" /></label>
        <label v-if="caps.manage" class="check"><input v-model="form.isClosing" type="checkbox" />收尾場（本輪最後一場，不列入月平均）</label>
        <label v-if="session.status === 'counted'">更正原因（登錄超過 7 天時必填）<input v-model="form.reason" maxlength="500" /></label>
      </template>
      <label v-else>原因{{ frozen ? "（必填）" : "（選填）" }}<input v-model="form.reason" maxlength="500" /></label>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="emit('close')">不變更</button>
        <button type="submit" class="primary" :disabled="busy">{{ mode === "cancel" ? "確定取消排程" : mode === "void" ? "確定作廢匯入" : "儲存" }}</button>
      </div>
    </form>
    <template v-else>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <div class="dialog-actions"><button type="button" :disabled="busy" @click="emit('close')">關閉</button></div>
    </template>
  </Modal>
</template>

<style scoped>
form label {
  margin-top: 12px;
}
ul.notice {
  list-style: none;
}
label.check {
  display: flex;
  gap: 8px;
  align-items: center;
}
</style>
