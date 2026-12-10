<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import { isNewPartCode, type PartFormValue } from "../../lib/ga-parts";
import { useSession } from "../../stores";
import { LABEL_NOTE_MAX } from "../../../../lib/workspace/general-affairs/label-hint-rules";
import { DPOS_CODE_MAX, WARRANTY_REQUIRED_MESSAGE, dposDuplicateMessage, type DposDuplicate } from "../../../../lib/workspace/general-affairs/item-master-rules";
import PartMultiPicker, { type PickedPart } from "./PartMultiPicker.vue";

// G03 料件欄位表單（新增頁與列表的編輯視窗共用）。
// Q6：有庫存或交易後，基本單位、採購單位與換算率鎖定（unitLocked），並顯示原因。
// Q5：沒有內部備註權限時不顯示備註欄（canSeeNotes）。
const model = defineModel<PartFormValue>({ required: true });
const props = defineProps<{ unitLocked?: boolean; canSeeNotes?: boolean; disabled?: boolean; errors?: Record<string, string>; creating?: boolean; partId?: string; canAssign?: boolean }>();
const emit = defineEmits<{ (e: "assigned", row: Record<string, any>): void }>();

// 商品主檔：品類決定品號（管理分類 2 碼 + 品類英文 4 碼 + 流水 3 碼）。新增時選品類 -> 預覽下一個品號；舊料件可「指定品類並改成新品號」。
type ItemCat = { id: string; mgmt_code: string; code: string; name: string; is_active: boolean; requires_brand?: boolean; requires_model?: boolean; requires_serial_number?: boolean; requires_warranty?: boolean };
type MgmtCat = { code: string; name: string };
const categories = ref<ItemCat[]>([]);
const mgmts = ref<MgmtCat[]>([]);
const catError = ref("");
const hasNewCode = computed(() => isNewPartCode(model.value.part_code) && !!model.value.item_category_id);
const grouped = computed(() => mgmts.value.map((m) => ({ ...m, items: categories.value.filter((c) => c.mgmt_code === m.code && (c.is_active || c.id === model.value.item_category_id)) })).filter((g) => g.items.length));
const currentCat = computed(() => categories.value.find((c) => c.id === model.value.item_category_id) || null);
const preview = ref("");
const previewError = ref("");
async function loadCategories() {
  try {
    const [c, m] = await Promise.all([
      api<{ data: ItemCat[] }>("general-affairs/item-categories"),
      api<{ data: MgmtCat[] }>("general-affairs/item-mgmt-categories"),
    ]);
    categories.value = c.data || [];
    mgmts.value = m.data || [];
  } catch (e) {
    catError.value = (e as Error).message || "品類清單暫時讀不到";
  }
}
let previewSeq = 0;
async function loadPreview() {
  preview.value = "";
  previewError.value = "";
  const id = model.value.item_category_id;
  if (!id || hasNewCode.value) return;
  const n = ++previewSeq;
  try {
    const r = await api<{ data: { part_code: string } }>(`general-affairs/item-categories/${id}/next-part-code`);
    if (n === previewSeq) preview.value = r.data.part_code;
  } catch (e) {
    if (n === previewSeq) previewError.value = (e as Error).message;
  }
}
watch(() => model.value.item_category_id, loadPreview);
const assigning = ref(false);
const assignError = ref("");
async function assignNow() {
  if (!props.partId || !model.value.item_category_id || assigning.value) return;
  assigning.value = true;
  assignError.value = "";
  try {
    const r = await api<{ data: Record<string, any> }>(`general-affairs/parts/${props.partId}/assign-category`, { method: "POST", body: JSON.stringify({ item_category_id: model.value.item_category_id }) });
    emit("assigned", r.data);
  } catch (e) {
    assignError.value = (e as Error).message;
  } finally {
    assigning.value = false;
  }
}

// 第二批：預設保固月數（品類勾「保固必填」時一定要填）、貼標位置說明與範例圖、適用料件（相容性）都放在品號。
const session = useSession();
const canLabelImage = computed(() => !!session.data?.capabilities?.gaItemMasterManage);
const warrantyRequired = computed(() => currentCat.value?.requires_warranty === true);
const warrantyMissing = computed(() => warrantyRequired.value && model.value.default_warranty_months.trim() === "");
const noteLeft = computed(() => LABEL_NOTE_MAX - Array.from(model.value.label_position_note).length);

type LabelImage = { url: string | null; file_name: string } | null;
const labelImage = ref<LabelImage>(null);
const imageBusy = ref(false);
const imageError = ref("");
async function loadPartExtras() {
  if (!props.partId) return;
  try {
    const r = await api<{ data: { label_image?: LabelImage } }>(`general-affairs/parts/${props.partId}`);
    labelImage.value = r.data.label_image ?? null;
  } catch { /* 範例圖讀不到不影響其他欄位 */ }
  void loadCompat();
}
async function uploadImage(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || !props.partId || imageBusy.value) return;
  imageBusy.value = true;
  imageError.value = "";
  try {
    const fd = new FormData();
    fd.set("file", file);
    const r = await api<{ data: { label_image?: LabelImage } }>(`general-affairs/parts/${props.partId}/label-image`, { method: "POST", body: fd });
    labelImage.value = r.data.label_image ?? null;
  } catch (err) {
    imageError.value = (err as Error).message;
  } finally {
    imageBusy.value = false;
  }
}
async function clearImage() {
  if (!props.partId || imageBusy.value) return;
  imageBusy.value = true;
  imageError.value = "";
  try {
    await api(`general-affairs/parts/${props.partId}/label-image`, { method: "DELETE" });
    labelImage.value = null;
  } catch (err) {
    imageError.value = (err as Error).message;
  } finally {
    imageBusy.value = false;
  }
}

// 適用料件（相容性）：主設備品號 -> 適用耗材品號。整批取代，別人同時改過會提示重新載入。
const compatParts = ref<PickedPart[]>([]);
const compatVersion = ref("");
const compatBusy = ref(false);
const compatError = ref("");
const compatNotice = ref("");
const showCompat = computed(() => !!props.partId && (!currentCat.value || ["01", "02", "06", "07"].includes(currentCat.value.mgmt_code)));
async function loadCompat() {
  if (!props.partId) return;
  compatError.value = "";
  try {
    const r = await api<{ data: { parts: { part: PickedPart }[]; version: string } }>(`general-affairs/parts/${props.partId}/compat`);
    compatParts.value = (r.data.parts || []).map((x) => x.part).filter(Boolean);
    compatVersion.value = r.data.version || "";
  } catch (e) {
    compatError.value = (e as Error).message;
  }
}
async function saveCompat() {
  if (!props.partId || compatBusy.value) return;
  compatBusy.value = true;
  compatError.value = "";
  compatNotice.value = "";
  try {
    await api(`general-affairs/parts/${props.partId}/compat`, { method: "PUT", body: JSON.stringify({ partIds: compatParts.value.map((p) => p.id), expectedVersion: compatVersion.value }) });
    await loadCompat();
    compatNotice.value = "已儲存適用料件";
  } catch (e) {
    compatError.value = (e as Error).message;
  } finally {
    compatBusy.value = false;
  }
}

// 第一期 B 組：DPOS 貨號重複提示（只提示、不擋存）。輸入停下 0.4 秒後查一次，排除自己。
const dposDups = ref<DposDuplicate[]>([]);
const dposMessage = computed(() => dposDuplicateMessage(dposDups.value));
let dposTimer: ReturnType<typeof setTimeout> | undefined;
let dposSeq = 0;
function checkDpos(delay = 400) {
  if (dposTimer) clearTimeout(dposTimer);
  const v = (model.value.dpos_code || "").trim();
  if (!v) { dposDups.value = []; dposSeq++; return; }
  dposTimer = setTimeout(async () => {
    const n = ++dposSeq;
    try {
      const r = await api<{ data: DposDuplicate[] }>(`general-affairs/parts/dpos-dup?dpos=${encodeURIComponent(v)}${props.partId ? `&exclude=${props.partId}` : ""}`);
      if (n === dposSeq) dposDups.value = r.data || [];
    } catch { if (n === dposSeq) dposDups.value = []; }
  }, delay);
}
watch(() => model.value.dpos_code, () => checkDpos());
onBeforeUnmount(() => { if (dposTimer) clearTimeout(dposTimer); });

onMounted(() => {
  void loadCategories().then(loadPreview);
  void loadPartExtras();
  checkDpos(0);
});
watch(() => props.partId, () => void loadPartExtras());
</script>

<template>
  <div class="part-form">
    <label><span>料件名稱<span class="required"> 必填</span></span><input v-model="model.name" maxlength="120" :disabled="disabled" autocomplete="off" /><span v-if="errors?.name" class="field-error">{{ errors.name }}</span></label>
    <fieldset class="item-cat" data-testid="part-item-category-box">
      <legend>品類與品號</legend>
      <p v-if="!creating && !hasNewCode" class="notice" role="status" data-testid="part-need-category">請指定品類以取得新品號</p>
      <template v-if="hasNewCode">
        <p class="code-line" data-testid="part-code-final">品號 <strong>{{ model.part_code }}</strong>（品類：{{ currentCat?.name || "—" }}）<small v-if="model.legacy_part_code">　舊代碼 {{ model.legacy_part_code }}</small></p>
        <p class="hint">品號由系統依品類產生，之後不能修改，也不能改品類。</p>
      </template>
      <template v-else>
        <label><span>品類<span v-if="creating" class="required"> 必填</span></span>
          <select v-model="model.item_category_id" :disabled="disabled" data-testid="part-item-category">
            <option value="">{{ creating ? "請選擇品類" : "尚未指定品類（請指定品類以取得新品號）" }}</option>
            <optgroup v-for="g in grouped" :key="g.code" :label="`${g.code} ${g.name}`">
              <option v-for="c in g.items" :key="c.id" :value="c.id">{{ c.name }}（{{ c.code }}）{{ c.is_active ? "" : "【已停用】" }}</option>
            </optgroup>
          </select>
          <span v-if="errors?.item_category_id" class="field-error">{{ errors.item_category_id }}</span>
        </label>
        <p v-if="catError" class="hint">{{ catError }}</p>
        <p v-if="preview" class="code-line" data-testid="part-code-preview">預計品號 <strong>{{ preview }}</strong><small>　儲存時由系統取號，若同時有人新增，號碼可能不同</small></p>
        <p v-if="previewError" class="field-error" role="alert">{{ previewError }}</p>
        <template v-if="!creating">
          <label>舊代碼<input v-model="model.part_code" maxlength="60" :disabled="disabled" autocomplete="off" /></label>
          <p v-if="model.legacy_part_code" class="hint">舊代碼：{{ model.legacy_part_code }}</p>
          <div v-if="canAssign && partId" class="assign-row">
            <button type="button" data-testid="part-assign-code" :disabled="disabled || assigning || !model.item_category_id" @click="assignNow">{{ assigning ? "處理中…" : "指定品類並改成新品號" }}</button>
            <span class="hint">舊代碼會保存起來（仍可搜尋）；改號後不能再改。請先儲存其他欄位再指定。</span>
          </div>
          <p v-if="assignError" class="field-error" role="alert">{{ assignError }}</p>
        </template>
      </template>
    </fieldset>
    <label>條碼<input v-model="model.barcode" maxlength="60" :disabled="disabled" autocomplete="off" /></label>
    <label><span>DPOS 貨號<small class="hint"> 選填，可以不填</small></span><input v-model="model.dpos_code" :maxlength="DPOS_CODE_MAX" :disabled="disabled" autocomplete="off" data-testid="part-dpos" /><span v-if="errors?.dpos_code" class="field-error">{{ errors.dpos_code }}</span></label>
    <p v-if="dposMessage" class="notice" role="status" data-testid="part-dpos-dup">{{ dposMessage }}</p>
    <div class="three">
      <label><span>品牌<span v-if="currentCat?.requires_brand" class="required"> 品類要求</span></span><input v-model="model.brand" maxlength="60" :disabled="disabled" /></label>
      <label><span>型號<span v-if="currentCat?.requires_model" class="required"> 品類要求</span></span><input v-model="model.model" maxlength="60" :disabled="disabled" /></label>
      <label>規格<input v-model="model.specification" maxlength="120" :disabled="disabled" /></label>
    </div>
    <label><span>預設保固月數<span v-if="warrantyRequired" class="required"> 必填</span></span>
      <input v-model="model.default_warranty_months" inputmode="numeric" maxlength="3" :disabled="disabled" placeholder="例如 12（0 表示不保固）" data-testid="part-warranty-months" />
      <span v-if="errors?.default_warranty_months" class="field-error" role="alert">{{ errors.default_warranty_months }}</span>
      <span v-else-if="warrantyMissing" class="field-error" role="alert" data-testid="part-warranty-missing">{{ WARRANTY_REQUIRED_MESSAGE }}</span>
      <span v-else class="hint">建設備卡時會帶入保固月數，可再逐張調整。</span>
    </label>
    <label>說明<input v-model="model.description" maxlength="300" :disabled="disabled" /></label>
    <fieldset class="units">
      <legend>庫存單位</legend>
      <p v-if="unitLocked" class="notice" role="status">這個料件已有庫存或庫存交易紀錄，基本單位、採購單位與換算率已鎖定，不能修改；若單位真的要改，請新增另一個料件。</p>
      <div class="three">
        <label><span>基本庫存單位<span class="required"> 必填</span></span><input v-model="model.base_unit" maxlength="20" :disabled="disabled || unitLocked" placeholder="例如 個、箱" /><span v-if="errors?.base_unit" class="field-error">{{ errors.base_unit }}</span></label>
        <label>採購單位<input v-model="model.purchase_unit" maxlength="20" :disabled="disabled || unitLocked" placeholder="例如 箱" /></label>
        <label>採購換算率<input v-model="model.purchase_to_base_rate" inputmode="decimal" :disabled="disabled || unitLocked || !model.purchase_unit" placeholder="1 個採購單位 = 幾個基本單位" /><span v-if="errors?.purchase_to_base_rate" class="field-error">{{ errors.purchase_to_base_rate }}</span></label>
      </div>
      <div class="three">
        <label>最小領用量<input v-model="model.minimum_issue_qty" inputmode="decimal" :disabled="disabled" /></label>
        <label class="check-row"><input v-model="model.allow_fractional_issue" type="checkbox" :disabled="disabled" /> 允許小數領用</label>
        <label class="check-row"><input v-model="model.allow_unpacking" type="checkbox" :disabled="disabled" /> 允許拆封</label>
      </div>
    </fieldset>
    <fieldset class="item-cat" data-testid="part-label-box">
      <legend>貼標位置說明</legend>
      <label>說明（選填）<textarea v-model="model.label_position_note" rows="2" :maxlength="LABEL_NOTE_MAX" :disabled="disabled" placeholder="例如：貼在機身右側面板，避開出風口" data-testid="part-label-note" /></label>
      <span class="hint">還能輸入 {{ noteLeft }} 字。店長在貼標待辦與標籤列印時會看到。</span>
      <span v-if="errors?.label_position_note" class="field-error" role="alert">{{ errors.label_position_note }}</span>
      <template v-if="partId">
        <div v-if="labelImage" class="img-row">
          <img v-if="labelImage.url" :src="labelImage.url" :alt="`貼標位置範例圖 ${labelImage.file_name}`" class="label-img" data-testid="part-label-image" />
          <span v-else class="hint">範例圖：{{ labelImage.file_name }}</span>
          <button v-if="canLabelImage" type="button" :disabled="disabled || imageBusy" data-testid="part-label-image-clear" @click="clearImage">移除範例圖</button>
        </div>
        <label v-if="canLabelImage" class="file-row">{{ labelImage ? "換一張範例圖" : "上傳範例圖（選填）" }}<input type="file" accept="image/*" :disabled="disabled || imageBusy" data-testid="part-label-image-input" @change="uploadImage" /></label>
        <p v-else-if="!labelImage" class="hint">還沒有範例圖。</p>
        <p v-if="imageError" class="field-error" role="alert">{{ imageError }}</p>
      </template>
      <p v-else class="hint">範例圖請在儲存品號後，再回來編輯上傳。</p>
    </fieldset>
    <fieldset v-if="showCompat" class="item-cat" data-testid="part-compat-box">
      <legend>適用料件（耗材）</legend>
      <p class="hint">這個主設備可以使用的耗材品號（例如印表機對應的墨水匣）。儲存時整批取代，別人同時改過會提示重新載入。</p>
      <PartMultiPicker v-model="compatParts" :disabled="disabled || compatBusy" />
      <div class="assign-row"><button type="button" :disabled="disabled || compatBusy" data-testid="part-compat-save" @click="saveCompat">{{ compatBusy ? "儲存中…" : "儲存適用料件" }}</button><span v-if="compatNotice" class="hint" role="status">{{ compatNotice }}</span></div>
      <p v-if="compatError" class="field-error" role="alert">{{ compatError }}</p>
    </fieldset>
    <label>標籤（以逗號分隔）<input v-model="model.tags" :disabled="disabled" /></label>
    <label v-if="canSeeNotes">內部備註<textarea v-model="model.notes" rows="3" maxlength="1000" :disabled="disabled" /></label>
    <label class="check-row"><input v-model="model.is_active" type="checkbox" :disabled="disabled" /> 啟用中</label>
  </div>
</template>

<style scoped>
.part-form { display: grid; gap: 14px; }
.part-form label { display: grid; gap: 4px; }
.part-form .check-row { display: flex; align-items: center; gap: 8px; }
.part-form .check-row input { width: auto; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
.three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; align-items: start; }
.hint { color: var(--muted); font-size: 13px; }
.item-cat { border: 1px solid var(--line); border-radius: 6px; padding: 14px; display: grid; gap: 10px; margin: 0; }
.item-cat legend { font-size: 13px; font-weight: 700; padding: 0 8px; }
.code-line { margin: 0; }
.code-line small { color: var(--muted); }
.img-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.label-img { max-width: 220px; max-height: 160px; border: 1px solid var(--line); border-radius: 6px; object-fit: contain; }
.file-row { display: grid; gap: 4px; }
.assign-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.units { border: 1px solid var(--line); border-radius: 6px; padding: 14px; display: grid; gap: 12px; margin: 0; }
textarea { border: 1px solid var(--line); border-radius: 5px; padding: 8px 10px; font: inherit; background: var(--surface); color: var(--ink); resize: vertical; }
@media (max-width: 640px) { .two, .three { grid-template-columns: 1fr; } }
</style>
