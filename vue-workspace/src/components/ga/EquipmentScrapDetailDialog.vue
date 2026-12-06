<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import UploadPicker from "../UploadPicker.vue";
import ScrapStatusBadge from "./ScrapStatusBadge.vue";
import { SCRAP_EVENT_LABEL, type ScrapDetail } from "../../lib/ga-scraps";
import { formatDateTime } from "../../lib/ga-transfers";
import { openGaPage } from "../../lib/ga";
import { checkTotalSize, type PreparedFile } from "../../lib/upload";

// 設備報廢單詳情與動作（總務、主管、店長共用）：每個人只看到自己能做的按鈕（abilities 由伺服端算好，與資料庫規則一致）。
// 提出人／最後送出的人看不到確認、駁回，並顯示白話說明；回報已處理必附 1 張以上照片。
const props = defineProps<{ id: string }>();
const emit = defineEmits<{ close: []; changed: []; edit: [detail: ScrapDetail] }>();

const d = ref<ScrapDetail | null>(null);
const loading = ref(true);
const error = ref("");
const actionBusy = ref(false);
const mode = ref<"view" | "approve" | "reject" | "cancel" | "dispose">("view");
const note = ref("");
const photos = ref<PreparedFile[]>([]);
const pickerBusy = ref(false);
const zoomUrl = ref("");

async function load() {
  loading.value = true;
  try {
    d.value = (await api<{ data: ScrapDetail }>(`general-affairs/equipment-scraps/${props.id}`)).data;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

const proposePhotos = computed(() => (d.value?.photos || []).filter((p) => p.step === "PROPOSE"));
const disposalPhotos = computed(() => (d.value?.photos || []).filter((p) => p.step === "DISPOSAL"));
const anyAction = computed(() => !!d.value && (d.value.canEdit || d.value.canSubmit || d.value.canCancel || d.value.canApprove || d.value.canReject || d.value.canDispose));

function startMode(m: typeof mode.value) {
  mode.value = m;
  note.value = "";
  photos.value = [];
  error.value = "";
}

async function run(action: "submit" | "cancel" | "approve" | "reject") {
  const t = d.value;
  if (!t || actionBusy.value) return;
  if (action === "reject" && !note.value.trim()) { error.value = "駁回必須填寫原因"; return; }
  if (action === "cancel" && t.status === "PENDING_APPROVAL" && !note.value.trim()) { error.value = "撤回已送出的單必須填寫原因"; return; }
  actionBusy.value = true;
  error.value = "";
  try {
    await api(`general-affairs/equipment-scraps/${t.id}/actions`, { method: "POST", body: JSON.stringify({ action, note: note.value.trim() || null, expected_updated_at: t.updated_at }) });
    emit("changed");
    mode.value = "view";
    await load();
  } catch (e) {
    error.value = (e as Error).message;
    if ((e as { status?: number }).status === 409) { await load(); emit("changed"); }
  } finally {
    actionBusy.value = false;
  }
}

async function dispose() {
  const t = d.value;
  if (!t || actionBusy.value) return;
  if (!photos.value.length) { error.value = "請至少上傳 1 張處理照片"; return; }
  const total = checkTotalSize(photos.value.map((p) => p.file.size));
  if (!total.ok) { error.value = total.message; return; }
  actionBusy.value = true;
  error.value = "";
  try {
    const fd = new FormData();
    if (note.value.trim()) fd.set("note", note.value.trim());
    fd.set("expected_updated_at", t.updated_at);
    for (const p of photos.value) fd.append("files", p.file);
    await api(`general-affairs/equipment-scraps/${t.id}/dispose`, { method: "POST", body: fd });
    emit("changed");
    mode.value = "view";
    await load();
  } catch (e) {
    error.value = (e as Error).message;
    if ((e as { status?: number }).status === 409) { await load(); emit("changed"); }
  } finally {
    actionBusy.value = false;
  }
}
</script>

<template>
  <Modal title="設備報廢單" :busy="actionBusy" @cancel="emit('close')">
    <p v-if="loading" class="muted" role="status">載入中…</p>
    <p v-if="error" class="notice error" role="alert" data-testid="scrap-error">{{ error }}</p>
    <template v-if="d">
      <dl class="info" data-testid="scrap-detail">
        <div><dt>報廢單號</dt><dd>{{ d.scrap_no }}</dd></div>
        <div><dt>狀態</dt><dd><ScrapStatusBadge :status="d.status" /></dd></div>
        <div class="wide"><dt>設備</dt><dd>{{ d.equipment_name }}（{{ d.equipment_code || "尚無編號" }}）· {{ d.store_name }}<template v-if="d.equipment"> · 目前狀態 {{ d.equipment.status === "SCRAPPED" ? "已報廢（QR 已作廢）" : d.equipment.status }}</template></dd></div>
        <div><dt>處置方式</dt><dd>{{ d.disposal_method_label }}</dd></div>
        <div><dt>建立</dt><dd>{{ d.created_by_name || "—" }} · {{ formatDateTime(d.created_at) }}</dd></div>
        <div class="wide"><dt>報廢原因</dt><dd class="pre">{{ d.reason }}</dd></div>
        <div v-if="d.source" class="wide" data-testid="scrap-source"><dt>來源</dt><dd>盤點計畫 {{ d.source.plan_no }}（{{ d.source.plan_name }}）盤點後自動建立的草稿，請確認後再送出<template v-if="d.source.can_open"> <button type="button" class="link" data-testid="scrap-source-open" @click="emit('close'); openGaPage('ga-stocktake-detail', d.source.plan_id)">查看盤點計畫</button></template></dd></div>
        <div v-if="d.replacement" class="wide"><dt>取代它的新設備</dt><dd>{{ d.replacement.name }}（{{ d.replacement.asset_code || "尚無編號" }}）</dd></div>
        <div v-if="d.request" class="wide"><dt>相關需求單</dt><dd>{{ d.request.title }}</dd></div>
      </dl>

      <p v-if="d.status === 'DRAFT' && d.last_reject_reason" class="notice error" role="note" data-testid="scrap-reject-banner">主管 {{ d.last_reject_by_name || "" }} 已駁回（{{ formatDateTime(d.last_reject_at) }}）：{{ d.last_reject_reason }}。請修改後重新送出。</p>
      <p v-if="d.status === 'WAITING_DISPOSAL'" class="notice" role="note">設備已報廢、QR 已作廢。{{ d.store_has_managers ? "等門市店長拍照回報已處理。" : "這個門市沒有店長名單，由總務代為回報已處理。" }}</p>
      <p v-if="d.disposed_by_proxy && d.status === 'CLOSED'" class="notice" role="note" data-testid="scrap-proxy-tag">總務代為回報：{{ d.disposed_by_name }}（{{ formatDateTime(d.disposed_at) }}）</p>
      <p v-else-if="d.status === 'CLOSED'" class="notice success" role="status">已處理：{{ d.disposed_by_name }}（{{ formatDateTime(d.disposed_at) }}）<template v-if="d.disposed_note">　備註：{{ d.disposed_note }}</template></p>
      <p v-if="d.status === 'CANCELED'" class="muted">已撤回：{{ d.canceled_by_name }}（{{ formatDateTime(d.canceled_at) }}）<template v-if="d.canceled_reason">　原因：{{ d.canceled_reason }}</template></p>
      <p v-if="d.problem" class="notice" role="note" data-testid="scrap-problem">{{ d.problem }}</p>

      <section v-if="proposePhotos.length">
        <h4>報廢時的照片</h4>
        <div class="shots">
          <figure v-for="p in proposePhotos" :key="p.id"><button v-if="p.url" type="button" class="thumb" :aria-label="`放大 ${p.file_name}`" @click="zoomUrl = p.url!"><img :src="p.url" :alt="p.file_name" /></button><span v-else class="muted">{{ p.file_name }}</span></figure>
        </div>
      </section>
      <section v-if="disposalPhotos.length">
        <h4>處理回報的照片</h4>
        <div class="shots" data-testid="scrap-disposal-photos">
          <figure v-for="p in disposalPhotos" :key="p.id"><button v-if="p.url" type="button" class="thumb" :aria-label="`放大 ${p.file_name}`" @click="zoomUrl = p.url!"><img :src="p.url" :alt="p.file_name" /></button><span v-else class="muted">{{ p.file_name }}</span></figure>
        </div>
      </section>

      <section class="timeline">
        <h4>歷程</h4>
        <ol v-if="d.events.length" aria-label="報廢單歷程" data-testid="scrap-events">
          <li v-for="e in d.events" :key="e.id" data-testid="scrap-event">
            <strong>{{ SCRAP_EVENT_LABEL[e.event_type] || e.event_type }}</strong> {{ formatDateTime(e.created_at) }} · {{ e.actor_name || "—" }}
            <template v-if="e.note">　原因／備註：{{ e.note }}</template>
            <template v-if="e.metadata?.proxy">　（總務代為回報）</template>
          </li>
        </ol>
      </section>

      <template v-if="mode === 'view'">
        <div class="dialog-actions">
          <button v-if="d.canEdit" type="button" data-testid="scrap-act-edit" @click="emit('edit', d!)">修改內容</button>
          <button v-if="d.canSubmit" type="button" class="primary" data-testid="scrap-act-submit" :disabled="actionBusy" @click="run('submit')">送出給主管確認</button>
          <button v-if="d.canApprove" type="button" class="primary" data-testid="scrap-act-approve" @click="startMode('approve')">確認報廢</button>
          <button v-if="d.canReject" type="button" class="danger" data-testid="scrap-act-reject" @click="startMode('reject')">駁回</button>
          <button v-if="d.canDispose" type="button" class="primary" data-testid="scrap-act-dispose" @click="startMode('dispose')">回報已處理</button>
          <button v-if="d.canCancel" type="button" class="danger" data-testid="scrap-act-cancel" @click="startMode('cancel')">撤回</button>
          <button type="button" @click="emit('close')">關閉</button>
        </div>
        <p v-if="!anyAction && d.status !== 'CLOSED' && d.status !== 'CANCELED'" class="muted">目前沒有需要你處理的動作。</p>
      </template>

      <template v-else-if="mode === 'approve' || mode === 'reject' || mode === 'cancel'">
        <p v-if="mode === 'approve'" class="notice" role="note">確認後，這台設備會立刻變成「報廢」、QR 標籤作廢，並交給門市處理（{{ d.disposal_method_label }}）。</p>
        <p v-if="mode === 'cancel'" class="notice" role="note">撤回後這張單結束，設備維持原狀。</p>
        <label>{{ mode === "approve" ? "備註（選填）" : mode === "reject" ? "駁回原因（必填）" : d.status === "PENDING_APPROVAL" ? "撤回原因（必填）" : "撤回原因（選填）" }}<textarea v-model="note" rows="3" maxlength="500" data-testid="scrap-note" aria-label="原因或備註" /></label>
        <div class="dialog-actions">
          <button type="button" :disabled="actionBusy" @click="startMode('view')">返回</button>
          <button type="button" :class="mode === 'approve' ? 'primary' : 'danger'" :disabled="actionBusy" data-testid="scrap-act-confirm" @click="run(mode as 'approve' | 'reject' | 'cancel')">{{ actionBusy ? "處理中…" : mode === "approve" ? "確認報廢" : mode === "reject" ? "確認駁回" : "確認撤回" }}</button>
        </div>
      </template>

      <template v-else-if="mode === 'dispose'">
        <p class="notice" role="note">請依處置方式（{{ d.disposal_method_label }}）處理完設備後，拍照回報（至少 1 張照片）。</p>
        <UploadPicker v-model="photos" :max="3" images-only :disabled="actionBusy" label="拍照／選擇處理照片（必填，最多 3 張）" data-testid="scrap-dispose-photo" @busy="(b: boolean) => (pickerBusy = b)" />
        <label>備註（選填）<textarea v-model="note" rows="2" maxlength="500" data-testid="scrap-dispose-note" aria-label="處理備註" /></label>
        <div class="dialog-actions">
          <button type="button" :disabled="actionBusy" @click="startMode('view')">返回</button>
          <button type="button" class="primary big" :disabled="actionBusy || pickerBusy" data-testid="scrap-act-confirm" @click="dispose">{{ actionBusy ? "處理中…" : "回報已處理" }}</button>
        </div>
      </template>
    </template>
    <div v-else-if="!loading" class="dialog-actions"><button type="button" @click="emit('close')">關閉</button></div>

    <Modal v-if="zoomUrl" title="照片" @cancel="zoomUrl = ''">
      <div class="zoom"><img :src="zoomUrl" alt="照片（放大）" /><div class="dialog-actions"><button type="button" class="primary" @click="zoomUrl = ''">關閉</button></div></div>
    </Modal>
  </Modal>
</template>

<style scoped>
.info { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 20px; margin: 12px 0; }
.info div { display: grid; gap: 2px; min-width: 0; }
.info .wide { grid-column: 1 / -1; }
.info dt { font-size: 12px; color: var(--muted); }
.info dd { margin: 0; overflow-wrap: anywhere; }
.pre { white-space: pre-wrap; }
.link { background: none; border: 0; padding: 0 4px; color: #1d4ed8; text-decoration: underline; cursor: pointer; font: inherit; }
.timeline ol { margin: 6px 0 0; padding-left: 18px; display: grid; gap: 6px; font-size: 14px; }
.shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; }
.shots figure { margin: 0; }
.thumb { padding: 0; border: 0; background: transparent; width: 100%; min-height: 44px; cursor: zoom-in; }
.shots img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 6px; border: 1px solid var(--line); }
textarea { width: 100%; }
.big { min-height: 46px; font-weight: 700; }
.zoom { display: grid; gap: 12px; max-width: 92vw; }
.zoom img { max-width: 100%; max-height: 75vh; object-fit: contain; margin: 0 auto; }
@media (max-width: 700px) { .info { grid-template-columns: 1fr; } }
</style>
