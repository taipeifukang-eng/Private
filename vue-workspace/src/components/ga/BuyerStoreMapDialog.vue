<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api, ApiError } from "../../api";
import Modal from "../Modal.vue";
import { errorCodeOf, errorText } from "../../lib/ga-payments";
import type { BuyerCompany } from "../../../../lib/workspace/general-affairs/buyer-company-rules";
import { REAPPLY_BIG_COUNT, UNMAPPED_FRANCHISE_TEXT, filterStoreRows, moveConfirmText, reapplyDryText, reapplyResultText, storeMapLabel, type ReapplyData, type StoreMapRow } from "../../../../lib/workspace/general-affairs/buyer-store-rules";

// 買受人公司的「適用門市」：勾選這家公司負責的門市（一間門市最多對應一家公司）。登錄水電帳單時，選了門市會自動帶入這家買受人（沒有同號碼的歷史帳單時）。
// 加盟店會標示，沒設定買受人的加盟店在上方提醒。儲存是「整份取代」；改走別家公司的門市要再確認一次；清單有版本（別人同時改過會要求重新載入）。
// 儲存時可一併把門市「還沒放進已送出／已付款請款單」的歷史帳單改成這家買受人（預設勾選、預設只處理這次新加入的門市；可改成全部適用門市、可指定起始月份；
// 儲存前先試算張數，張數很多時要再確認一次；草稿請款單內的帳單不改，會列出請款單號提示）。沒有水電帳單管理權限的人只儲存門市設定，不顯示這個步驟。
const props = defineProps<{ company: BuyerCompany }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const rows = ref<StoreMapRow[]>([]);
const version = ref<string | null>(null);
const canEdit = ref(false);
const canReapply = ref(false);
const unmapped = ref(0);
const selected = ref<Set<string>>(new Set());
const q = ref("");
const onlyUnmapped = ref(false);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const notice = ref("");
const reapply = ref(true);
const scope = ref<"added" | "all">("added");
const fromMonth = ref("");
const conflicts = ref<Array<{ store_code: string; short_name?: string | null; company_name?: string | null }> | null>(null);
const big = ref<ReapplyData | null>(null);
const bigAcked = ref(false);
const result = ref("");
const dry = ref("");

const shown = computed(() => filterStoreRows(rows.value, q.value, onlyUnmapped.value));
const unmappedText = computed(() => UNMAPPED_FRANCHISE_TEXT(unmapped.value));
const label = storeMapLabel;
// 已儲存的對應（這家公司）與這次新勾選的門市；歷史帳單預設只處理這次新加入的門市。
const savedIds = computed(() => new Set(rows.value.filter((s) => s.buyer_company_id === props.company.id).map((s) => s.store_id)));
const addedIds = computed(() => [...selected.value].filter((id) => !savedIds.value.has(id)));
const targetIds = computed(() => (scope.value === "added" ? addedIds.value : [...selected.value]));
function mappedText(s: StoreMapRow) {
  if (!s.buyer_company_id) return "尚未設定";
  return s.buyer_company_id === props.company.id ? "已對應：這家公司" : `已對應：${s.buyer_company_name || "別家公司"}`;
}
function resetPreview() { dry.value = ""; big.value = null; bigAcked.value = false; }
function load(resetSelection = true) {
  loading.value = true;
  error.value = "";
  return api<{ data: StoreMapRow[]; map_version: string | null; unmapped_franchise_count: number; permissions: { canEdit: boolean; canReapply?: boolean } }>("general-affairs/buyer-companies/stores")
    .then((r) => {
      rows.value = r.data;
      version.value = r.map_version;
      unmapped.value = r.unmapped_franchise_count;
      canEdit.value = !!r.permissions?.canEdit && props.company.is_active;
      canReapply.value = canEdit.value && !!r.permissions?.canReapply;
      if (resetSelection) selected.value = new Set(r.data.filter((s) => s.buyer_company_id === props.company.id).map((s) => s.store_id));
    })
    .catch((e) => { error.value = errorText(e); })
    .finally(() => { loading.value = false; });
}
onMounted(() => { void load(); });
function toggle(s: StoreMapRow) {
  if (!canEdit.value) return;
  const n = new Set(selected.value);
  if (n.has(s.store_id)) n.delete(s.store_id);
  else if (s.is_active) n.add(s.store_id);
  selected.value = n;
  resetPreview();
}
function selectShown() {
  const n = new Set(selected.value);
  for (const s of shown.value) if (s.is_active) n.add(s.store_id);
  selected.value = n;
  resetPreview();
}
function clearShown() {
  const n = new Set(selected.value);
  for (const s of shown.value) n.delete(s.store_id);
  selected.value = n;
  resetPreview();
}
const reapplyBody = (ids: string[], dryRun: boolean) => JSON.stringify({ company_id: props.company.id, store_ids: ids, from_month: fromMonth.value || undefined, dry_run: dryRun });
/** 試算（不改資料）：伺服端照給的門市算，不用先儲存。 */
async function previewReapply(ids: string[]): Promise<ReapplyData> {
  const r = await api<{ data: ReapplyData }>("general-affairs/buyer-companies/stores/reapply", { method: "POST", body: reapplyBody(ids, true) });
  return r.data;
}
/** 儲存。reapplyNow＝這次要不要一併改歷史帳單（預設看勾選；「只儲存門市設定」按鈕傳 false）。 */
async function save(confirmMove = false, reapplyNow: boolean = reapply.value && canReapply.value) {
  if (busy.value || !canEdit.value) return;
  busy.value = true;
  error.value = ""; notice.value = ""; result.value = ""; dry.value = "";
  try {
    // 要一併改歷史帳單時，先試算；張數很多就停下來讓使用者再確認（確認前不儲存任何東西）。
    const ids = targetIds.value;
    if (reapplyNow && ids.length && !bigAcked.value) {
      const d = await previewReapply(ids);
      if (d.count > REAPPLY_BIG_COUNT) { big.value = d; return; }
    }
    big.value = null;
    const all = [...selected.value];
    const r = await api<{ data: StoreMapRow[]; map_version: string | null; unmapped_franchise_count: number }>(`general-affairs/buyer-companies/${props.company.id}/stores`, {
      method: "POST",
      body: JSON.stringify({ store_ids: all, confirm_move: confirmMove, expected_version: version.value }),
    });
    rows.value = r.data;
    version.value = r.map_version;
    unmapped.value = r.unmapped_franchise_count;
    conflicts.value = null;
    notice.value = `已儲存「${props.company.name}」的適用門市（${all.length} 間）。`;
    emit("changed");
    if (reapplyNow && ids.length) await runReapply(ids);
    bigAcked.value = false;
  } catch (e) {
    const code = errorCodeOf(e);
    if (code === "STORE_ALREADY_MAPPED" && e instanceof ApiError) {
      conflicts.value = (e.data?.conflicts as typeof conflicts.value) || [];
    } else {
      const msg = errorText(e);
      error.value = msg;
      // 別人剛改過：重新載入最新的對應（勾選會回到已儲存的狀態），錯誤說明保留讓使用者知道為什麼。
      if (code === "STALE") { await load(); error.value = msg; }
    }
  } finally {
    busy.value = false;
  }
}
/** 門市設定已儲存後，把這些門市的歷史帳單真的改成這家買受人。 */
async function runReapply(ids: string[]) {
  try {
    const r = await api<{ data: ReapplyData }>("general-affairs/buyer-companies/stores/reapply", { method: "POST", body: reapplyBody(ids, false) });
    result.value = reapplyResultText(r.data);
    await load(false);
    emit("changed");
  } catch (e) {
    result.value = `門市設定已儲存，但歷史帳單沒有更新：${errorText(e)}`;
  }
}
async function dryRun() {
  if (busy.value) return;
  busy.value = true;
  dry.value = "";
  try {
    if (!targetIds.value.length) { dry.value = scope.value === "added" ? "這次沒有新加入的門市，沒有要處理的歷史帳單（要處理已設定的門市，請把範圍改成「這家公司全部適用門市」）。" : "還沒有勾選任何門市。"; return; }
    dry.value = reapplyDryText(await previewReapply(targetIds.value));
  } catch (e) {
    dry.value = `試算失敗：${errorText(e)}`;
  } finally {
    busy.value = false;
  }
}
function bigOk() { bigAcked.value = true; void save(false); }
function bigOnlySave() { big.value = null; void save(false, false); }
</script>

<template>
  <Modal :title="`適用門市：${company.name}`" :busy="busy" wide @cancel="emit('close')">
    <div class="bsm" data-testid="bsm-dialog">
      <p class="muted">勾選這家公司負責的門市。登錄水電帳單時，選了門市會自動帶入這家買受人（該號碼有歷史帳單時，以上一筆的買受人優先）。一間門市最多對應一家公司。</p>
      <p v-if="loading" role="status">載入中…</p>
      <p v-if="!loading && !canEdit" class="notice" role="status" data-testid="bsm-readonly">{{ company.is_active ? "你只有查看權限，不能調整適用門市。" : "這家公司已停用，不能設定適用門市。" }}</p>
      <p v-if="unmappedText" class="notice warn-box" role="status" data-testid="bsm-unmapped-warn">{{ unmappedText }}<label class="bsm-inline"><input v-model="onlyUnmapped" type="checkbox" data-testid="bsm-only-unmapped" /> 只看尚未設定的加盟店</label></p>
      <div class="bsm-tools">
        <label class="bsm-search">搜尋門市（代號或名稱）<input v-model="q" type="search" data-testid="bsm-search" /></label>
        <span v-if="canEdit" class="bsm-btns"><button type="button" data-testid="bsm-select-all" @click="selectShown">全選目前列出的</button><button type="button" data-testid="bsm-clear" @click="clearShown">清除目前列出的</button></span>
      </div>
      <p class="muted" data-testid="bsm-count">已勾選 {{ selected.size }} 間；列出 {{ shown.length }} 間。</p>
      <ul class="bsm-list" data-testid="bsm-list">
        <li v-for="s in shown" :key="s.store_id" :class="{ off: !s.is_active }" data-testid="bsm-row" :data-store="s.store_code">
          <label>
            <input type="checkbox" :checked="selected.has(s.store_id)" :disabled="!canEdit || (!s.is_active && !selected.has(s.store_id))" data-testid="bsm-check" @change="toggle(s)" />
            <span class="bsm-name">{{ label(s) }}</span>
            <span v-if="s.is_franchise" class="tag fr" data-testid="bsm-franchise">加盟</span>
            <span v-if="!s.is_active" class="tag">已停用</span>
            <span class="bsm-map" :class="{ other: s.buyer_company_id && s.buyer_company_id !== company.id, none: !s.buyer_company_id && s.is_franchise }" data-testid="bsm-mapped">{{ mappedText(s) }}</span>
          </label>
        </li>
        <li v-if="!shown.length && !loading" class="muted">沒有符合的門市。</li>
      </ul>

      <section v-if="canReapply" class="bsm-reapply" data-testid="bsm-reapply-box">
        <label class="bsm-inline"><input v-model="reapply" type="checkbox" data-testid="bsm-reapply" @change="resetPreview" />儲存時一併把門市「還沒放進已送出或已付款請款單」的歷史帳單改成這家買受人</label>
        <div v-if="reapply" class="bsm-opts">
          <label>處理範圍
            <select v-model="scope" data-testid="bsm-reapply-scope" @change="resetPreview">
              <option value="added">只處理這次新加入的門市（{{ addedIds.length }} 間）</option>
              <option value="all">這家公司全部適用門市（{{ selected.size }} 間）</option>
            </select>
          </label>
          <label>從哪個月份起（留空＝所有月份）<input v-model="fromMonth" type="month" data-testid="bsm-reapply-from" @input="resetPreview" /></label>
        </div>
        <small class="muted">預設只處理這次新加入的門市。草稿請款單內的帳單不會更動，儲存後會列出請款單號，請先把那些帳單移出請款單再重新套用。報表會依帳單的買受人統計，過去月份的買受人報表數字會跟著改變；儲存前可先試算張數。</small>
      </section>
      <p v-else-if="canEdit && !loading" class="muted" data-testid="bsm-reapply-noperm">你沒有修改水電帳單的權限，這裡只會儲存門市設定，歷史帳單不會更動（要改歷史帳單請找有水電話網費管理權限的同事）。</p>
      <p v-if="dry" class="notice" role="status" data-testid="bsm-reapply-dry-result">{{ dry }}</p>
      <p v-if="notice" class="notice success" role="status" data-testid="bsm-notice">{{ notice }}</p>
      <p v-if="result" class="notice" role="status" data-testid="bsm-reapply-result">{{ result }}<button type="button" class="link" data-testid="bsm-reapply-ok" @click="result = ''">知道了</button></p>
      <p v-if="error" class="field-error" role="alert" data-testid="bsm-error">{{ error }}</p>

      <section v-if="big" class="bsm-confirm" role="alertdialog" aria-label="確認一併修改歷史帳單" data-testid="bsm-big-confirm">
        <strong>這次會一併修改 {{ big.count }} 張歷史帳單</strong>
        <p data-testid="bsm-big-text">{{ reapplyDryText(big) }}過去月份依買受人統計的報表數字會跟著改變，確定要一併修改嗎？（尚未儲存任何東西）</p>
        <div class="bsm-btns"><button type="button" :disabled="busy" data-testid="bsm-big-cancel" @click="big = null">回去調整</button><button type="button" :disabled="busy" data-testid="bsm-big-skip" @click="bigOnlySave">只儲存門市設定，不改帳單</button><button type="button" class="primary" :disabled="busy" data-testid="bsm-big-ok" @click="bigOk">確定一併修改</button></div>
      </section>

      <section v-if="conflicts" class="bsm-confirm" role="alertdialog" aria-label="確認搬移門市" data-testid="bsm-move-confirm">
        <strong>有門市目前對應別家公司</strong>
        <p data-testid="bsm-move-text">{{ moveConfirmText(conflicts, company.name) }}</p>
        <div class="bsm-btns"><button type="button" :disabled="busy" data-testid="bsm-move-cancel" @click="conflicts = null">先不要</button><button type="button" class="primary" :disabled="busy" data-testid="bsm-move-ok" @click="save(true)">確定改成這家</button></div>
      </section>

      <div class="dialog-actions">
        <button v-if="canReapply" type="button" :disabled="busy" data-testid="bsm-reapply-dry" @click="dryRun">先試算會改幾張歷史帳單</button>
        <button type="button" :disabled="busy" data-testid="bsm-close" @click="emit('close')">關閉</button>
        <button v-if="canEdit" type="button" class="primary" :disabled="busy || loading || !!conflicts || !!big" data-testid="bsm-save" @click="save(false)">{{ busy ? "處理中…" : "儲存適用門市" }}</button>
      </div>
    </div>
  </Modal>
</template>

<style scoped>
.bsm { display: grid; gap: 10px; min-width: 0; }
.bsm p { margin: 0; overflow-wrap: anywhere; }
.bsm-tools { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: end; justify-content: space-between; }
.bsm-search { display: grid; gap: 4px; min-width: min(280px, 100%); flex: 1 1 240px; }
.bsm-btns { display: flex; flex-wrap: wrap; gap: 8px; }
.bsm-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 14px; max-height: 360px; overflow-y: auto; border: 1px solid var(--line); border-radius: 8px; padding: 8px; }
.bsm-list li { border-bottom: 1px dashed var(--line); min-width: 0; }
.bsm-list li.off { opacity: 0.65; }
.bsm-list label { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 6px 2px; min-height: 36px; }
.bsm-list input[type="checkbox"], .bsm-inline input { width: auto; min-height: 0; }
.bsm-name { font-weight: 600; overflow-wrap: anywhere; }
.bsm-map { font-size: 13px; color: var(--muted); }
.bsm-map.other { color: #8a5a00; }
.bsm-map.none { color: #b3261e; }
.tag { border-radius: 6px; padding: 0 8px; font-size: 12px; border: 1px solid var(--line); background: var(--soft); }
.tag.fr { color: #7a3d00; border-color: #e0c27a; background: #fff6df; }
.warn-box { border: 1px solid #e0c27a; background: #fff6df; border-radius: 8px; padding: 8px 12px; display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; }
.bsm-inline { display: inline-flex; align-items: center; gap: 6px; font-weight: 400; }
.bsm-opts { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.bsm-opts label { display: grid; gap: 4px; min-width: min(240px, 100%); flex: 1 1 240px; }
.bsm-reapply { display: grid; gap: 8px; border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; background: var(--soft); }
.bsm-confirm { border: 1px solid #d9a3a0; border-radius: 8px; background: var(--soft); padding: 10px 14px; display: grid; gap: 8px; }
button.link { border: 0; background: transparent; color: var(--primary); text-decoration: underline; min-height: 30px; padding: 0 6px; }
@media (max-width: 700px) {
  .bsm-list { grid-template-columns: minmax(0, 1fr); max-height: 50vh; }
  .dialog-actions button, .bsm-btns button, .bsm-list label { min-height: 44px; }
}
</style>
