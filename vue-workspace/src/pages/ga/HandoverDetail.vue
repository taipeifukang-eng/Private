<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import QRCode from "qrcode";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import HandoverStatusBadge from "../../components/ga/HandoverStatusBadge.vue";
import HandoverPrintSheet from "../../components/ga/HandoverPrintSheet.vue";
import Modal from "../../components/Modal.vue";
import { openGaPage, useGaGuard, useRefreshOnActivate } from "../../lib/ga";
import { formatDateTime } from "../../lib/ga-transfers";
import { CHECK_STATUS_LABEL, HANDOVER_EVENT_LABEL, itemSpec, type HandoverDetail } from "../../lib/ga-handovers";
import type { WorkTab } from "../../stores";

// 店長交接單內容：資訊、單上 QR（兩位店長用手機掃描開簽收頁）、設備清單與雙方點收結果、雙方簽名、歷程；總務在這裡結案或取消。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const id = computed(() => props.tab.recordId || "");
const d = ref<HandoverDetail | null>(null);
const loading = ref(true);
const error = ref("");
const qrImage = ref("");
const busy = ref(false);
const mode = ref<"view" | "close" | "cancel">("view");
const text = ref("");
const showDiffOnly = ref(false);

async function load() {
  if (!allowed.value || !id.value) return;
  loading.value = true;
  error.value = "";
  try {
    d.value = (await api<{ data: HandoverDetail }>(`general-affairs/handovers/${id.value}`)).data;
    props.tab.title = d.value.store_name ? `交接：${d.value.store_name}` : props.tab.title;
    qrImage.value = d.value.sign_url ? await QRCode.toDataURL(d.value.sign_url, { width: 240, margin: 2, errorCorrectionLevel: "M" }) : "";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(id, load);
useRefreshOnActivate(props.tab, load);

const diffCount = computed(() => (d.value?.items || []).filter((i) => i.out_status === "DIFF" || i.in_status === "DIFF").length);
const shown = computed(() => (d.value?.items || []).filter((i) => !showDiffOnly.value || i.out_status === "DIFF" || i.in_status === "DIFF"));
const showSignatures = computed(() => !!d.value && (!!d.value.out_signature || !!d.value.in_signature || d.value.out_signed || d.value.in_signed));

function startMode(m: "close" | "cancel") { mode.value = m; text.value = ""; error.value = ""; }
async function run(kind: "close" | "cancel") {
  if (!d.value || busy.value) return;
  if (kind === "cancel" && !text.value.trim()) { error.value = "取消交接單必須寫明原因"; return; }
  busy.value = true;
  error.value = "";
  try {
    await api(`general-affairs/handovers/${d.value.id}/${kind}`, { method: "POST", body: JSON.stringify(kind === "close" ? { note: text.value.trim() || null } : { reason: text.value.trim() }) });
    mode.value = "view";
    await load();
  } catch (e) {
    error.value = (e as Error).message;
    if ((e as { status?: number }).status === 409) await load();
  } finally {
    busy.value = false;
  }
}
const stateOf = (s: string) => (CHECK_STATUS_LABEL as Record<string, string>)[s] || s;
async function copyLink() {
  if (!d.value?.sign_url) return;
  try { await navigator.clipboard.writeText(d.value.sign_url); error.value = ""; } catch { error.value = "無法自動複製，請長按網址手動複製"; }
}
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 交接作業</p>
      <h1>店長交接單</h1>
      <p v-if="d" class="muted">{{ d.handover_no }} · {{ d.store_name }}</p>
    </div>
    <button type="button" @click="load">重新載入</button>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '交接作業', '店長交接單', d?.handover_no || '內容']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="loading && !d" class="muted" role="status">載入中…</p>
      <p v-if="error" class="notice error" role="alert" data-testid="handover-error">{{ error }}</p>
      <template v-if="d">
        <section class="card" data-testid="handover-info">
          <dl class="info">
            <div><dt>狀態</dt><dd><HandoverStatusBadge :status="d.status" /></dd></div>
            <div><dt>門市</dt><dd>{{ d.store_name }}</dd></div>
            <div><dt>交出店長</dt><dd>{{ d.out_name }}<small class="muted"> {{ d.out_signed_at ? "已簽名 " + formatDateTime(d.out_signed_at) : "尚未簽名" }}</small></dd></div>
            <div><dt>接收店長</dt><dd>{{ d.in_name }}<small class="muted"> {{ d.in_signed_at ? "已簽名 " + formatDateTime(d.in_signed_at) : "尚未簽名" }}</small></dd></div>
            <div><dt>建立</dt><dd>{{ d.created_by_name || "—" }} · {{ formatDateTime(d.created_at) }}</dd></div>
            <div v-if="d.note" class="wide"><dt>備註</dt><dd class="pre">{{ d.note }}</dd></div>
            <div v-if="d.status === 'CLOSED'" class="wide"><dt>結案</dt><dd>{{ d.closed_by_name }} · {{ formatDateTime(d.closed_at) }}<template v-if="d.closed_note">　備註：{{ d.closed_note }}</template></dd></div>
            <div v-if="d.status === 'CANCELED'" class="wide"><dt>取消</dt><dd>{{ d.canceled_by_name }} · {{ formatDateTime(d.canceled_at) }}　原因：{{ d.canceled_reason }}</dd></div>
          </dl>
          <div class="actions">
            <button v-if="d.canSign" type="button" class="primary" data-testid="handover-go-sign" @click="openGaPage('ga-handover-sign', d.id)">點收並簽名（{{ d.party === "OUT" ? "交出店長" : "接收店長" }}）</button>
            <button v-if="d.canClose" type="button" class="primary" data-testid="handover-close" @click="startMode('close')">總務結案</button>
            <button v-if="d.canCancel" type="button" data-testid="handover-cancel" @click="startMode('cancel')">取消交接單</button>
            <HandoverPrintSheet :d="d" />
          </div>
          <p v-if="d.status === 'WAITING_CLOSE'" class="notice" role="note">雙方店長都已簽名，等總務確認結案。<template v-if="diffCount"> 有 {{ diffCount }} 項設備被註記差異，請先看下方清單再結案。</template></p>
        </section>

        <section v-if="d.status === 'PENDING_SIGN' && d.sign_url" class="card qr" data-testid="handover-qr">
          <img v-if="qrImage" :src="qrImage" alt="交接單簽收 QR Code" width="200" height="200" />
          <div>
            <h3>請兩位店長用手機掃描這個 QR Code</h3>
            <p class="muted">掃描後登入，就會開啟這張單的點收簽名頁。只有單上的交出店長與接收店長能點收簽名。</p>
            <p class="url"><a :href="d.sign_url" target="_blank" rel="noopener">{{ d.sign_url }}</a></p>
            <button type="button" @click="copyLink">複製連結</button>
          </div>
        </section>
        <p v-else-if="d.status === 'PENDING_SIGN' && d.sign_url_error" class="notice error" role="alert">{{ d.sign_url_error }}</p>

        <section class="card">
          <div class="head-row">
            <h3>設備清單（{{ d.items.length }} 件）</h3>
            <label v-if="diffCount" class="chk"><input v-model="showDiffOnly" type="checkbox" />只看有差異的（{{ diffCount }}）</label>
          </div>
          <div class="table-wrap">
            <table class="grid-table">
              <caption class="sr-only">交接設備清單與雙方點收結果</caption>
              <thead><tr><th>設備</th><th>編號</th><th>交出店長點收</th><th>接收店長點收</th></tr></thead>
              <tbody>
                <tr v-for="i in shown" :key="i.id" data-testid="handover-item">
                  <td><strong>{{ i.name }}</strong><br /><small class="muted">{{ itemSpec(i) }}</small></td>
                  <td>{{ i.asset_code || "尚無編號" }}<br /><small class="muted">{{ i.property_no || "" }}</small></td>
                  <td><span :class="['chk-state', 's-' + i.out_status]">{{ stateOf(i.out_status) }}</span><br /><small v-if="i.out_note">{{ i.out_note }}</small></td>
                  <td><span :class="['chk-state', 's-' + i.in_status]">{{ stateOf(i.in_status) }}</span><br /><small v-if="i.in_note">{{ i.in_note }}</small></td>
                </tr>
                <tr v-if="!shown.length"><td colspan="4" class="empty">{{ d.items.length ? "沒有符合的項目" : "這間門市目前沒有設備紀錄" }}</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="showSignatures" class="card sigs" data-testid="handover-signatures">
          <h3>簽名</h3>
          <div class="sig-grid">
            <figure v-if="d.out_signature"><img :src="d.out_signature" alt="交出店長簽名" /><figcaption>交出店長 {{ d.out_name }}　{{ formatDateTime(d.out_signed_at) }}</figcaption></figure>
            <p v-else-if="d.out_signed" class="muted" data-testid="handover-out-signed">交出店長 {{ d.out_name }}：已簽名　{{ formatDateTime(d.out_signed_at) }}（簽名圖僅單上店長與總務可看）</p>
            <p v-else class="muted">交出店長 {{ d.out_name }}：尚未簽名</p>
            <figure v-if="d.in_signature"><img :src="d.in_signature" alt="接收店長簽名" /><figcaption>接收店長 {{ d.in_name }}　{{ formatDateTime(d.in_signed_at) }}</figcaption></figure>
            <p v-else-if="d.in_signed" class="muted" data-testid="handover-in-signed">接收店長 {{ d.in_name }}：已簽名　{{ formatDateTime(d.in_signed_at) }}（簽名圖僅單上店長與總務可看）</p>
            <p v-else class="muted">接收店長 {{ d.in_name }}：尚未簽名</p>
          </div>
        </section>

        <section class="card">
          <h3>歷程</h3>
          <ol class="events">
            <li v-for="e in d.events" :key="e.id"><strong>{{ HANDOVER_EVENT_LABEL[e.event_type] || e.event_type }}</strong> · {{ e.actor_name || "系統" }} · {{ formatDateTime(e.created_at) }}<template v-if="e.note"><br /><small class="muted">{{ e.note }}</small></template></li>
          </ol>
        </section>
      </template>

      <Modal v-if="mode !== 'view'" :title="mode === 'close' ? '總務結案' : '取消交接單'" :busy="busy" @cancel="mode = 'view'">
        <p v-if="mode === 'close'">確認雙方已簽名，這張交接單結案。結案後不能再修改。</p>
        <p v-else>取消後兩位店長不能再點收簽名，需要時請重新建單。</p>
        <label class="field">{{ mode === "close" ? "結案備註（選填）" : "取消原因（必填）" }}<textarea v-model="text" rows="3" maxlength="500" data-testid="handover-mode-text" /></label>
        <p v-if="error" class="notice error" role="alert">{{ error }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="mode = 'view'">返回</button>
          <button type="button" class="primary" :disabled="busy" data-testid="handover-mode-ok" @click="run(mode as 'close' | 'cancel')">{{ busy ? "處理中…" : mode === "close" ? "確認結案" : "確認取消" }}</button>
        </div>
      </Modal>
    </template>
  </GaShell>
</template>

<style scoped>
.card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 16px; margin-bottom: 16px; display: grid; gap: 12px; min-width: 0; }
.card h3 { margin: 0; font-size: 16px; }
.info { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 18px; margin: 0; }
.info dt { color: var(--muted); font-size: 13px; }
.info dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.info .wide { grid-column: 1 / -1; }
.pre { white-space: pre-wrap; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
.qr { grid-template-columns: auto 1fr; align-items: center; }
.qr img { background: #fff; border: 1px solid var(--line); border-radius: 8px; }
.url { word-break: break-all; font-size: 13px; }
.head-row { display: flex; justify-content: space-between; gap: 8px; align-items: center; flex-wrap: wrap; }
.chk { display: inline-flex; gap: 6px; align-items: center; }
.chk-state { display: inline-block; padding: 1px 8px; border-radius: 10px; border: 1px solid var(--line); font-size: 12px; font-weight: 600; }
.s-OK { background: var(--soft); color: var(--primary); }
.s-DIFF { background: #fde4e1; color: #9a2318; border-color: #f0b4ae; }
.s-PENDING { color: var(--muted); }
.sig-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
.sig-grid figure { margin: 0; border: 1px solid var(--line); border-radius: 8px; padding: 8px; background: #fff; color: #111; }
.sig-grid img { width: 100%; height: auto; max-height: 160px; object-fit: contain; }
.events { margin: 0; padding-left: 18px; display: grid; gap: 8px; }
.field { display: grid; gap: 6px; }
.empty { text-align: center; color: var(--muted); padding: 16px; }
@media (max-width: 700px) { .qr { grid-template-columns: 1fr; justify-items: center; text-align: center; } }
:root[data-theme="dark"] .s-DIFF { background: #4d1f1a; color: #f6b4ac; border-color: #7a3027; }
</style>
