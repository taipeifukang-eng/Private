<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import UploadPicker from "../UploadPicker.vue";
import { DISPOSAL_METHODS, DISPOSAL_METHOD_LABEL, SCRAP_PHOTO_MAX, type ScrapCandidate, type ScrapDetail } from "../../lib/ga-scraps";
import { useDebounced, useLatest } from "../../lib/ga";
import { checkTotalSize, type PreparedFile } from "../../lib/upload";

// 建立或修改設備報廢單草稿（總務）：選設備（只列使用中、沒有進行中報廢單與設備轉移單的）→ 原因、處置方式 → 提出照片（選填）→ 取代設備、相關需求單（選填）。
// 「存成草稿」只存不送；「送出給主管確認」先存再送出。編輯時 draft 帶入既有單（含被駁回退回的單）。
const props = defineProps<{ draft?: ScrapDetail | null }>();
const emit = defineEmits<{ close: []; saved: [info: { id: string; scrap_no: string; submitted: boolean }] }>();

const picked = ref<ScrapCandidate | null>(null);
const pickedLabel = ref("");
const search = ref("");
const debounced = useDebounced(search, 300);
const results = ref<ScrapCandidate[]>([]);
const searching = ref(false);
const latest = useLatest();
const reason = ref(props.draft?.reason || "");
const method = ref(props.draft?.disposal_method || "");
const replacement = ref<{ id: string; label: string } | null>(props.draft?.replacement ? { id: props.draft.replacement.id, label: `${props.draft.replacement.name}（${props.draft.replacement.asset_code || "尚無編號"}）` } : null);
const replSearch = ref("");
const replDebounced = useDebounced(replSearch, 300);
const replResults = ref<{ id: string; name: string; asset_code: string | null }[]>([]);
const requestPick = ref<{ id: string; label: string } | null>(props.draft?.request ? { id: props.draft.request.id, label: props.draft.request.title } : null);
const reqSearch = ref("");
const reqDebounced = useDebounced(reqSearch, 300);
const reqResults = ref<{ id: string; title: string }[]>([]);
const photos = ref<PreparedFile[]>([]);
const pickerBusy = ref(false);
const error = ref("");
const busy = ref(false);
// 目前這張單（編輯時是既有草稿；新增時建立成功後記住，後續步驟失敗再按一次就改走更新）
const cur = { id: props.draft?.id || "", updated: props.draft?.updated_at || "", no: props.draft?.scrap_no || "" };
const existingPhotos = ref(props.draft?.photos.filter((p) => p.step === "PROPOSE") || []);

// 總部與倉庫設備沒有門市：place 是資料庫組好的放置處文字（門市代碼與名稱、總部單位與保管人、倉庫）。
const candidatePlace = (r: ScrapCandidate) => r.place || `${r.store_code || ""} ${r.store_name || ""}`.trim() || "—";
if (props.draft) pickedLabel.value = `${props.draft.equipment_name}（${props.draft.equipment_code || "尚無編號"}）· ${props.draft.store_name || ""}`;

async function find() {
  if (props.draft || picked.value) return;
  const n = latest.next();
  searching.value = true;
  try {
    const q = new URLSearchParams({ limit: "10" });
    if (debounced.value.trim()) q.set("q", debounced.value.trim());
    const res = await api<{ data: ScrapCandidate[] }>("general-affairs/equipment-scraps/candidates?" + q);
    if (latest.isLatest(n)) results.value = res.data;
  } catch (e) {
    if (latest.isLatest(n)) error.value = (e as Error).message;
  } finally {
    if (latest.isLatest(n)) searching.value = false;
  }
}
watch(debounced, find);
onMounted(find);
watch(replDebounced, async () => {
  if (replacement.value) return;
  try {
    const q = new URLSearchParams();
    if (replDebounced.value.trim()) q.set("q", replDebounced.value.trim());
    replResults.value = (await api<{ data: any[] }>("general-affairs/equipment-scraps/replacement-options?" + q)).data;
  } catch { replResults.value = []; }
});
watch(reqDebounced, async () => {
  if (requestPick.value) return;
  try {
    const q = new URLSearchParams();
    if (reqDebounced.value.trim()) q.set("q", reqDebounced.value.trim());
    reqResults.value = (await api<{ data: any[] }>("general-affairs/equipment-scraps/request-options?" + q)).data;
  } catch { reqResults.value = []; }
});

function pick(r: ScrapCandidate) {
  picked.value = r;
  pickedLabel.value = `${r.name}（${r.asset_code || "尚無編號"}）· ${candidatePlace(r)}`;
  error.value = "";
}
function unpick() {
  picked.value = null;
  pickedLabel.value = "";
  void find();
}

async function removeExisting(id: string) {
  if (!props.draft || busy.value) return;
  try {
    await api(`general-affairs/equipment-scraps/${props.draft.id}/photos/${id}`, { method: "DELETE" });
    existingPhotos.value = existingPhotos.value.filter((p) => p.id !== id);
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function save(submit: boolean) {
  if (busy.value) return;
  if (!cur.id && !picked.value) { error.value = "請選擇要報廢的設備"; return; }
  if (!reason.value.trim()) { error.value = "請填寫報廢原因"; return; }
  if (!method.value) { error.value = "請選擇處置方式"; return; }
  if (existingPhotos.value.length + photos.value.length > SCRAP_PHOTO_MAX) { error.value = `提出照片最多 ${SCRAP_PHOTO_MAX} 張`; return; }
  const total = checkTotalSize(photos.value.map((p) => p.file.size));
  if (!total.ok) { error.value = total.message; return; }
  busy.value = true;
  error.value = "";
  try {
    const payload = {
      ...(picked.value ? { equipment_id: picked.value.id } : {}), reason: reason.value.trim(), disposal_method: method.value,
      replacement_equipment_id: replacement.value?.id || "", request_id: requestPick.value?.id || "",
    };
    if (cur.id) {
      const r = await api<{ data: { id: string; scrap_no: string; updated_at: string } }>(`general-affairs/equipment-scraps/${cur.id}`, { method: "PATCH", body: JSON.stringify({ ...payload, expected_updated_at: cur.updated }) });
      cur.updated = r.data.updated_at;
    } else {
      const r = await api<{ data: { id: string; scrap_no: string; updated_at: string } }>("general-affairs/equipment-scraps", { method: "POST", body: JSON.stringify(payload) });
      cur.id = r.data.id; cur.no = r.data.scrap_no; cur.updated = r.data.updated_at;
    }
    const id = cur.id;
    if (photos.value.length) {
      const fd = new FormData();
      for (const p of photos.value) fd.append("files", p.file);
      await api(`general-affairs/equipment-scraps/${id}/photos`, { method: "POST", body: fd });
      photos.value = []; // 已上傳；之後的步驟失敗再按一次不會重複上傳
    }
    if (submit) {
      // 照片或欄位儲存後版本會變；重新讀一次最新版本再送出
      const fresh = (await api<{ data: { updated_at: string } }>(`general-affairs/equipment-scraps/${id}`)).data;
      await api(`general-affairs/equipment-scraps/${id}/actions`, { method: "POST", body: JSON.stringify({ action: "submit", expected_updated_at: fresh.updated_at }) });
    }
    emit("saved", { id, scrap_no: cur.no, submitted: submit });
  } catch (e) {
    // 草稿已建立但後續步驟失敗：cur.id 已記住，下次按存檔改走更新，不會重複建立同一台的單
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal :title="draft ? '修改報廢單 ' + draft.scrap_no : '新增設備報廢單'" :busy="busy" @cancel="emit('close')">
    <p class="muted">報廢單送出後要由持有「設備報廢確認」權限的主管確認，確認時設備才會正式變成報廢（QR 標籤作廢）；之後由門市店長拍照回報已處理。</p>
    <p v-if="error" class="notice error" role="alert" data-testid="scrap-form-error">{{ error }}</p>

    <section class="field" data-testid="scrap-equipment-picker">
      <strong>設備（必選）</strong>
      <template v-if="draft || picked">
        <p class="picked" data-testid="scrap-equipment-picked">{{ pickedLabel }}</p>
        <button v-if="!draft" type="button" @click="unpick">改選別台</button>
      </template>
      <template v-else>
        <label>搜尋設備<input v-model="search" type="search" placeholder="名稱或編號" aria-label="搜尋要報廢的設備" data-testid="scrap-equipment-search" /></label>
        <ul class="results" aria-label="可報廢的設備">
          <li v-for="r in results" :key="r.id" data-testid="scrap-equipment-option">
            <div><strong>{{ r.name }}</strong><small>{{ r.asset_code || "尚無編號" }} · {{ candidatePlace(r) }}</small></div>
            <button type="button" :aria-label="`選擇 ${r.name}`" @click="pick(r)">選這台</button>
          </li>
          <li v-if="!results.length && !searching" class="muted">沒有符合的設備（只列「使用中」，且沒有進行中的報廢單或設備轉移單）</li>
        </ul>
      </template>
    </section>

    <label class="field">報廢原因（必填，最多 500 字）<textarea v-model="reason" rows="3" maxlength="500" aria-label="報廢原因" data-testid="scrap-reason" /></label>
    <label class="field">處置方式（必選）
      <select v-model="method" aria-label="處置方式" data-testid="scrap-method">
        <option value="">請選擇</option>
        <option v-for="m in DISPOSAL_METHODS" :key="m" :value="m">{{ DISPOSAL_METHOD_LABEL[m] }}</option>
      </select>
    </label>

    <section class="field" data-testid="scrap-photos">
      <strong>報廢時的照片（選填，最多 {{ SCRAP_PHOTO_MAX }} 張）</strong>
      <div v-if="existingPhotos.length" class="shots">
        <figure v-for="p in existingPhotos" :key="p.id"><img v-if="p.url" :src="p.url" :alt="p.file_name" /><button type="button" @click="removeExisting(p.id)">刪除</button></figure>
      </div>
      <UploadPicker v-model="photos" :max="Math.max(0, SCRAP_PHOTO_MAX - existingPhotos.length)" images-only :disabled="busy" label="拍照／選擇照片" @busy="(b: boolean) => (pickerBusy = b)" />
    </section>

    <section class="field" data-testid="scrap-replacement-picker">
      <strong>取代它的新設備（選填）</strong>
      <p v-if="replacement" class="picked">{{ replacement.label }} <button type="button" @click="replacement = null">移除</button></p>
      <template v-else>
        <input v-model="replSearch" type="search" placeholder="搜尋新設備名稱或編號" aria-label="搜尋取代的新設備" />
        <ul v-if="replResults.length" class="results">
          <li v-for="r in replResults" :key="r.id"><span>{{ r.name }}（{{ r.asset_code || "尚無編號" }}）</span><button type="button" @click="replacement = { id: r.id, label: `${r.name}（${r.asset_code || '尚無編號'}）` }">選這台</button></li>
        </ul>
      </template>
    </section>
    <section class="field" data-testid="scrap-request-picker">
      <strong>相關需求單（選填）</strong>
      <p v-if="requestPick" class="picked">{{ requestPick.label }} <button type="button" @click="requestPick = null">移除</button></p>
      <template v-else>
        <input v-model="reqSearch" type="search" placeholder="用標題搜尋需求單" aria-label="搜尋相關需求單" />
        <ul v-if="reqResults.length" class="results">
          <li v-for="r in reqResults" :key="r.id"><span>{{ r.title }}</span><button type="button" @click="requestPick = { id: r.id, label: r.title }">選這張</button></li>
        </ul>
      </template>
    </section>

    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button type="button" :disabled="busy || pickerBusy" data-testid="scrap-save-draft" @click="save(false)">{{ busy ? "處理中…" : "存成草稿" }}</button>
      <button type="button" class="primary" :disabled="busy || pickerBusy" data-testid="scrap-submit" @click="save(true)">{{ busy ? "處理中…" : "送出給主管確認" }}</button>
    </div>
  </Modal>
</template>

<style scoped>
.field { display: grid; gap: 6px; margin: 12px 0; min-width: 0; }
.field textarea, .field select, .field input { width: 100%; }
.picked { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
.results { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; max-height: 220px; overflow: auto; }
.results li { display: flex; justify-content: space-between; gap: 8px; align-items: center; border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; min-width: 0; }
.results li div { display: grid; min-width: 0; overflow-wrap: anywhere; }
.results small { color: var(--muted); }
.shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
.shots figure { margin: 0; display: grid; gap: 4px; }
.shots img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 6px; border: 1px solid var(--line); }
</style>
