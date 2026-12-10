<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
import PlaceTargetPicker, { type PlaceTarget } from "./PlaceTargetPicker.vue";
import MoveFollowNotice from "./MoveFollowNotice.vue";
import type { MovePreview } from "../../lib/ga-asset-move";
import { storeLabel } from "../../lib/ga-assets";
import { useDebounced, useLatest } from "../../lib/ga";

// 發起設備轉移單（總務）：選設備（含設施卡）→ 轉入地點 → 原因。只建單，不換店；要等轉出端確認交出、轉入端確認收到才正式換地點。
// 設施（管理分類 07）D10：目的地只能是門市，所以選到設施卡時只列門市（資料庫與後端也會擋：FACILITY_STORE_ONLY）。
// 從設備詳情進來時帶入 asset（直接填轉入地點與原因）；從設備轉移單頁進來時先搜尋要轉的設備。
// place：目前放在哪（總部或倉庫設備沒有門市，由呼叫端或搜尋結果的保管資料帶入文字）
type Picked = { id: string; name: string; code: string | null; store_id: string | null; store: any; type: "EQUIPMENT"; place?: string; facility?: boolean };
const props = defineProps<{ asset?: Picked | null }>();
const emit = defineEmits<{ close: []; created: [info: { id: string; transfer_no: string; open_count: number; from_store: boolean }] }>();

const picked = ref<Picked | null>(props.asset || null);
const search = ref("");
const debounced = useDebounced(search, 300);
const results = ref<Picked[]>([]);
const searching = ref(false);
const latest = useLatest();
const target = ref<PlaceTarget>({ kind: "STORE", storeId: "", departmentId: "", custodianId: "", locationId: "", text: "" });
const toStoreName = computed(() => target.value.text);
const reason = ref("");
const note = ref("");
const error = ref("");
const busy = ref(false);
const openCount = ref<number | null>(null);
const preview = ref<MovePreview | null>(null);
const previewBusy = ref(false);

/** 總部與倉庫設備（沒有門市）：用保管資料組出目前放置處文字。 */
const custodyText = (r: any): string | undefined => (r.store ? undefined : [r.custody?.use_department_name, r.custody?.location_name, r.custody?.custodian_name ? `保管：${r.custody.custodian_name}` : ""].filter(Boolean).join(" / ") || "總部／倉庫");
const placeOf = (p: Picked) => (p.store ? storeLabel(p.store) : p.place || "總部／倉庫");

async function find() {
  if (picked.value) return;
  const n = latest.next();
  searching.value = true;
  try {
    const q = new URLSearchParams({ page: "1", pageSize: "8" });
    if (debounced.value.trim()) q.set("search", debounced.value.trim());
    const res = await api<{ data: any[] }>("general-affairs/equipment?" + q);
    if (!latest.isLatest(n)) return;
    results.value = res.data
      .filter((r) => r.status !== "SCRAPPED")
      .map((r) => ({ id: r.id, name: r.name, code: r.asset_code || null, store_id: r.store_id, store: r.store, type: "EQUIPMENT" as const, place: custodyText(r), facility: r.is_facility === true }));
  } catch (e) {
    if (latest.isLatest(n)) error.value = (e as Error).message;
  } finally {
    if (latest.isLatest(n)) searching.value = false;
  }
}
watch(debounced, find, { immediate: true });

const resetTarget = () => { target.value = { kind: "STORE", storeId: "", departmentId: "", custodianId: "", locationId: "", text: "" }; };
async function pick(r: Picked) {
  picked.value = r;
  resetTarget();
  error.value = "";
  await loadOpen();
}
// 同一支 open-orders 同時回傳進行中張數與搬單預覽，只打一次
async function loadOpen() {
  if (!picked.value) return;
  await loadPreview();
}
if (props.asset) loadOpen();

async function loadPreview() {
  if (!picked.value) return;
  previewBusy.value = true;
  try {
    const data = (await api<{ data: MovePreview & { open_count?: number } }>(`general-affairs/equipment/${picked.value.id}/open-orders`)).data;
    preview.value = data;
    openCount.value = data.open_count ?? null;
  } catch {
    preview.value = null;
    openCount.value = null;
  } finally {
    previewBusy.value = false;
  }
}
const sameStore = computed(() => !!picked.value && target.value.kind === "STORE" && !!target.value.storeId && target.value.storeId === picked.value.store_id);
/** 一般設備可以轉到總部或倉庫；設施（07）只能轉到門市（D10）。 */
const allowHq = computed(() => !picked.value?.facility);
function targetProblem(): string {
  const v = target.value;
  if (v.kind === "STORE") return v.storeId ? "" : "請選擇轉入門市";
  if (v.kind === "DEPARTMENT") return v.departmentId ? "" : "請選擇轉入的總部使用單位";
  return v.locationId ? "" : "請選擇轉入的庫存位置";
}
async function submit() {
  if (!picked.value || busy.value) return;
  if (picked.value.facility && target.value.kind !== "STORE") { error.value = "設施只能轉到門市"; return; }
  const problem = targetProblem();
  if (problem) { error.value = problem; return; }
  if (sameStore.value) { error.value = "轉入門市與目前所屬門市相同"; return; }
  if (!reason.value.trim()) { error.value = "請輸入轉移原因"; return; }
  busy.value = true;
  error.value = "";
  try {
    const v = target.value;
    const res = await api<{ data: { id: string; transfer_no: string; open_count: number } }>("general-affairs/transfers", {
      method: "POST", body: JSON.stringify({
        assetType: picked.value.type, assetId: picked.value.id, reason: reason.value.trim(), note: note.value.trim() || null, toKind: v.kind,
        ...(v.kind === "STORE" ? { toStoreId: v.storeId } : v.kind === "DEPARTMENT" ? { toDepartmentId: v.departmentId, toCustodianId: v.custodianId || null } : { toLocationId: v.locationId }),
      }),
    });
    emit("created", { ...res.data, from_store: !!picked.value.store });
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Modal title="發起設備轉移單" :busy="busy" @cancel="emit('close')">
    <p class="muted">設備轉移單送出後不會馬上換地點：要等轉出端確認交出、轉入端確認收到，收到那一刻才正式換；門市端由店長確認，總部或倉庫端由總務確認；QR 標籤沿用，不用重貼。</p>
    <template v-if="!picked">
      <div class="row">
        <label class="grow">搜尋設備<input v-model="search" type="search" placeholder="名稱或編號" aria-label="搜尋要轉移的資產" /></label>
      </div>
      <ul class="results" aria-label="可轉移的資產">
        <li v-for="r in results" :key="r.id">
          <div><strong>{{ r.name }}</strong><small>{{ r.code || "尚無編號" }} · {{ placeOf(r) }}<template v-if="r.facility"> · 設施（只能轉到門市）</template></small></div>
          <button type="button" :aria-label="`選擇 ${r.name}`" @click="pick(r)">選這個</button>
        </li>
        <li v-if="!results.length && !searching" class="muted">沒有符合的設備（已報廢的不能轉移）</li>
      </ul>
    </template>
    <template v-else>
      <p class="picked" data-testid="transfer-picked"><strong>{{ picked.name }}</strong>（{{ picked.code || "尚無編號" }}）<br />目前所在：{{ placeOf(picked) }}
        <button v-if="!asset" type="button" class="link" @click="picked = null; openCount = null; preview = null; resetTarget()">重新選擇</button></p>
      <p v-if="picked.facility" class="notice" role="note" data-testid="transfer-facility-note">這是設施：設備轉移單只能轉到另一家門市，不能轉到總部或倉庫。</p>
      <PlaceTargetPicker v-model="target" :allow-hq="allowHq" :disabled="busy" />
      <p v-if="toStoreName" class="notice" role="status" data-testid="transfer-route">{{ placeOf(picked) }} → {{ toStoreName }}</p>
      <p v-if="target.kind === 'STORE' && picked.store" class="muted">轉到門市時，使用單位、庫存位置與保管人都會清空（門市設備的保管人就是該店店長）。</p>
      <MoveFollowNotice v-if="picked.store && target.kind === 'STORE'" :preview="preview" :to-name="toStoreName" :loading="previewBusy" />
      <p v-else-if="openCount" class="notice" role="note">這項資產還有 {{ openCount }} 張未結案單；轉出或轉入端不是門市，這些單會留在原處、不會跟著搬。</p>
      <label>轉移原因（必填）<input v-model="reason" maxlength="200" aria-label="轉移原因" /></label>
      <label>備註（選填）<textarea v-model="note" maxlength="500" rows="2" aria-label="轉移備註" /></label>
    </template>
    <p v-if="error" class="field-error" role="alert">{{ error }}</p>
    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('close')">取消</button>
      <button v-if="picked" type="button" class="primary" :disabled="busy" @click="submit">{{ busy ? "送出中…" : "送出設備轉移單" }}</button>
    </div>
  </Modal>
</template>

<style scoped>
.row { display: flex; gap: 10px; flex-wrap: wrap; }
.grow { flex: 1; min-width: 180px; }
.results { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; }
.results li { display: flex; justify-content: space-between; align-items: center; gap: 10px; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
.results small { display: block; color: var(--muted); }
.picked { border: 1px solid var(--line); border-radius: 8px; padding: 10px; margin: 8px 0; overflow-wrap: anywhere; }
.link { border: 0; background: none; color: var(--primary); text-decoration: underline; min-height: 0; padding: 0 6px; }
textarea { width: 100%; }
</style>
