<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import AssetCategoryPicker from "./AssetCategoryPicker.vue";
import { isNewPartCode, type PartFormValue } from "../../lib/ga-parts";

// G03 料件欄位表單（新增頁與列表的編輯視窗共用）。
// Q6：有庫存或交易後，基本單位、採購單位與換算率鎖定（unitLocked），並顯示原因。
// Q5：沒有內部備註權限時不顯示備註欄（canSeeNotes）。
const model = defineModel<PartFormValue>({ required: true });
const props = defineProps<{ unitLocked?: boolean; canSeeNotes?: boolean; disabled?: boolean; errors?: Record<string, string>; creating?: boolean; partId?: string; canAssign?: boolean }>();
const emit = defineEmits<{ (e: "assigned", row: Record<string, any>): void }>();

// 商品主檔：品類決定品號（管理分類 2 碼 + 品類英文 4 碼 + 流水 3 碼）。新增時選品類 -> 預覽下一個品號；舊料件可「指定品類並改成新品號」。
type ItemCat = { id: string; mgmt_code: string; code: string; name: string; is_active: boolean };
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

// D14：採購入庫後可轉成的設備型號（只列啟用中的型號；一個料件只對應一個型號，可清空）。已設定但被停用的型號保留顯示，提醒改選。
const templates = ref<{ id: string; name: string; brand: string | null; model: string | null }[]>([]);
const templateError = ref("");
onMounted(async () => {
  void loadCategories().then(loadPreview);
  try {
    const res = await api<{ data: { id: string; name: string; brand: string | null; model: string | null }[] }>("general-affairs/templates/equipment?pageSize=100&active=true&sortBy=name&sortDir=asc");
    templates.value = res.data || [];
  } catch {
    templateError.value = "設備型號清單暫時讀不到，不影響其他欄位";
  }
});
const tplText = (t: { name: string; brand: string | null; model: string | null }) => [t.name, t.brand, t.model].filter(Boolean).join(" ");

</script>

<template>
  <div class="part-form">
    <AssetCategoryPicker v-model="model.category_id" type="part" label="料件分類" required :disabled="disabled" :error="errors?.category_id" />
    <label><span>料件名稱<span class="required"> 必填</span></span><input v-model="model.name" maxlength="120" :disabled="disabled" autocomplete="off" /><span v-if="errors?.name" class="field-error">{{ errors.name }}</span></label>
    <fieldset class="item-cat" data-testid="part-item-category-box">
      <legend>品類與品號</legend>
      <template v-if="hasNewCode">
        <p class="code-line" data-testid="part-code-final">品號 <strong>{{ model.part_code }}</strong>（品類：{{ currentCat?.name || "—" }}）<small v-if="model.legacy_part_code">　舊代碼 {{ model.legacy_part_code }}</small></p>
        <p class="hint">品號由系統依品類產生，之後不能修改，也不能改品類。</p>
      </template>
      <template v-else>
        <label><span>品類<span v-if="creating" class="required"> 必填</span></span>
          <select v-model="model.item_category_id" :disabled="disabled" data-testid="part-item-category">
            <option value="">{{ creating ? "請選擇品類" : "尚未指定品類（沿用舊代碼）" }}</option>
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
          <label>舊料件代碼<input v-model="model.part_code" maxlength="60" :disabled="disabled" autocomplete="off" /></label>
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
    <div class="three">
      <label>品牌<input v-model="model.brand" maxlength="60" :disabled="disabled" /></label>
      <label>型號<input v-model="model.model" maxlength="60" :disabled="disabled" /></label>
      <label>規格<input v-model="model.specification" maxlength="120" :disabled="disabled" /></label>
    </div>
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
    <label>採購入庫後可轉成的設備型號（選填）
      <select v-model="model.equipment_template_id" :disabled="disabled" data-testid="part-equipment-template">
        <option value="">沒有對應（不會轉成設備）</option>
        <option v-if="model.equipment_template_id && !templates.some((t) => t.id === model.equipment_template_id)" :value="model.equipment_template_id">目前設定的型號（已停用或不在清單，配發時請改選）</option>
        <option v-for="t in templates" :key="t.id" :value="t.id">{{ tplText(t) }}</option>
      </select>
      <span v-if="templateError" class="hint">{{ templateError }}</span>
      <span v-else class="hint">例如印表機料件對應到「某品牌某型號」；採購到貨後配發給門市時，系統依這個型號建立設備。同一個型號可以被多個料件指向。</span>
    </label>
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
.assign-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.units { border: 1px solid var(--line); border-radius: 6px; padding: 14px; display: grid; gap: 12px; margin: 0; }
textarea { border: 1px solid var(--line); border-radius: 5px; padding: 8px 10px; font: inherit; background: var(--surface); color: var(--ink); resize: vertical; }
@media (max-width: 640px) { .two, .three { grid-template-columns: 1fr; } }
</style>
