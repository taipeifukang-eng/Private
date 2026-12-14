<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api, ApiError } from "../../api";
import Modal from "../../components/Modal.vue";
import DueLifeDefaultsDialog from "../../components/ga/DueLifeDefaultsDialog.vue";
import GaShell from "../../components/ga/GaShell.vue";
import { useDebounced, useGaGuard } from "../../lib/ga";
import { useSession, type WorkTab } from "../../stores";
import { ALWAYS_CARD_MGMT_CODES, CATEGORY_REQUIRE_FLAGS, LABEL_SPECS, LABEL_SPEC_LABELS, type LabelSpec } from "../../../../lib/workspace/general-affairs/item-master-rules";
import { ASSET_CLASSES } from "../../../../lib/workspace/general-affairs/property-rules";

// 商品主檔設定：管理分類（只能改名稱）、品類（新增、編輯、停用）。
// 品類英文碼（4 個大寫英文字母）是品號的一部分：被品號用過就鎖住，管理分類也不能改，只能改名稱或停用。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const session = useSession();
type Mgmt = { code: string; name: string; sort_order: number; updated_at: string };
type Cat = {
  id: string; mgmt_code: string; code: string; name: string; default_asset_class_code: string | null; default_useful_life_years: number | string | null;
  is_info_storage: boolean; requires_brand: boolean; requires_model: boolean; requires_serial_number: boolean; requires_warranty: boolean;
  label_spec: LabelSpec; is_active: boolean; sort_order: number; notes: string | null; updated_at: string; part_count: number; locked: boolean;
};
const mgmts = ref<Mgmt[]>([]);
const cats = ref<Cat[]>([]);
const canManage = ref(false);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const mgmtFilter = ref("");
const search = ref("");
const debounced = useDebounced(search, 250);
const statusFilter = ref("active");
// 第二批 E 組：批次填品類預設耐用年數（到期提醒的年限來源）
const lifeDialog = ref(false);

const mgmtName = (code: string) => mgmts.value.find((m) => m.code === code)?.name || code;
const className = (code: string | null) => (code ? `${code} ${ASSET_CLASSES.find((c) => c.code === code)?.name || ""}`.trim() : "—");
const ruleText = (code: string) => (ALWAYS_CARD_MGMT_CODES.includes(code) ? "每一件都建設備卡" : "含稅單價達列管門檻或資訊儲存設備才建卡，其餘只做數量管理");

async function load() {
  if (!allowed.value) return;
  loading.value = true;
  error.value = "";
  try {
    const [m, c] = await Promise.all([
      api<{ data: Mgmt[] }>("general-affairs/item-mgmt-categories"),
      api<{ data: Cat[]; permissions: { manage: boolean } }>("general-affairs/item-categories" + (mgmtFilter.value ? `?mgmt=${mgmtFilter.value}` : "")),
    ]);
    mgmts.value = m.data;
    cats.value = c.data;
    canManage.value = c.permissions.manage && !!session.data?.capabilities?.gaItemMasterManage;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
watch(mgmtFilter, load);
onMounted(load);

const shown = computed(() => {
  const q = debounced.value.trim().toUpperCase();
  return cats.value.filter((c) => {
    if (statusFilter.value === "active" && !c.is_active) return false;
    if (statusFilter.value === "inactive" && c.is_active) return false;
    return !q || c.code.includes(q) || c.name.toUpperCase().includes(q);
  });
});

// ---- 管理分類改名
const renaming = ref<Mgmt | null>(null);
const renameValue = ref("");
const renameError = ref("");
const renameBusy = ref(false);
function askRename(m: Mgmt) { renaming.value = m; renameValue.value = m.name; renameError.value = ""; }
async function confirmRename() {
  if (!renaming.value || renameBusy.value) return;
  const name = renameValue.value.trim();
  if (!name || name.length > 30) { renameError.value = "管理分類名稱請填 1 到 30 字"; return; }
  renameBusy.value = true;
  renameError.value = "";
  try {
    await api(`general-affairs/item-mgmt-categories/${renaming.value.code}`, { method: "PATCH", body: JSON.stringify({ name, expected_updated_at: renaming.value.updated_at }) });
    const msg = `已把管理分類 ${renaming.value.code} 改名為「${name}」`;
    renaming.value = null;
    await load();
    notice.value = msg;
  } catch (e) {
    renameError.value = (e as Error).message;
  } finally {
    renameBusy.value = false;
  }
}

// ---- 品類新增／編輯
type Form = { mgmt_code: string; code: string; name: string; default_asset_class_code: string; default_useful_life_years: string; is_info_storage: boolean; requires_brand: boolean; requires_model: boolean; requires_serial_number: boolean; requires_warranty: boolean; label_spec: LabelSpec; sort_order: string; notes: string };
const blank = (): Form => ({ mgmt_code: mgmtFilter.value || "01", code: "", name: "", default_asset_class_code: "", default_useful_life_years: "", is_info_storage: false, requires_brand: false, requires_model: false, requires_serial_number: false, requires_warranty: false, label_spec: "NONE", sort_order: "0", notes: "" });
const editing = ref<Cat | null>(null);
const creating = ref(false);
const form = ref<Form>(blank());
const formErrors = ref<Record<string, string>>({});
const formError = ref("");
const saving = ref(false);
function askCreate() { creating.value = true; editing.value = null; form.value = blank(); formErrors.value = {}; formError.value = ""; notice.value = ""; }
function askEdit(c: Cat) {
  creating.value = false;
  editing.value = c;
  form.value = {
    mgmt_code: c.mgmt_code, code: c.code, name: c.name, default_asset_class_code: c.default_asset_class_code || "",
    default_useful_life_years: c.default_useful_life_years === null || c.default_useful_life_years === undefined ? "" : String(Number(c.default_useful_life_years)),
    is_info_storage: c.is_info_storage, requires_brand: !!c.requires_brand, requires_model: !!c.requires_model, requires_serial_number: !!c.requires_serial_number, requires_warranty: !!c.requires_warranty,
    label_spec: c.label_spec, sort_order: String(c.sort_order), notes: c.notes || "",
  };
  formErrors.value = {};
  formError.value = "";
  notice.value = "";
}
function closeForm() { creating.value = false; editing.value = null; }
function validate() {
  const e: Record<string, string> = {};
  const f = form.value;
  if (!/^[A-Z]{4}$/.test(f.code.trim().toUpperCase())) e.code = "英文碼必須是 4 個英文字母";
  if (!f.name.trim()) e.name = "請輸入品類名稱";
  if (f.default_useful_life_years.trim() !== "" && !(Number(f.default_useful_life_years) >= 0 && Number(f.default_useful_life_years) <= 99)) e.default_useful_life_years = "請填 0 到 99 的數字";
  if (!/^[0-9]+$/.test(f.sort_order.trim() || "0")) e.sort_order = "排序請填整數";
  return e;
}
async function save() {
  if (saving.value) return;
  formErrors.value = validate();
  if (Object.keys(formErrors.value).length) return;
  const f = form.value;
  const body: Record<string, unknown> = {
    name: f.name.trim(), default_asset_class_code: f.default_asset_class_code, default_useful_life_years: f.default_useful_life_years.trim(),
    is_info_storage: f.is_info_storage, label_spec: f.label_spec, sort_order: Number(f.sort_order || 0), notes: f.notes.trim(),
  };
  for (const r of CATEGORY_REQUIRE_FLAGS) body[r.key] = f[r.key];
  if (creating.value || !editing.value?.locked) { body.code = f.code.trim().toUpperCase(); body.mgmt_code = f.mgmt_code; }
  saving.value = true;
  formError.value = "";
  try {
    if (creating.value) {
      body.is_active = true;
      await api("general-affairs/item-categories", { method: "POST", body: JSON.stringify(body) });
      notice.value = `已新增品類「${f.name.trim()}」（${f.code.trim().toUpperCase()}）`;
    } else if (editing.value) {
      body.expected_updated_at = editing.value.updated_at;
      await api(`general-affairs/item-categories/${editing.value.id}`, { method: "PATCH", body: JSON.stringify(body) });
      notice.value = `已儲存品類「${f.name.trim()}」`;
    }
    closeForm();
    const done = notice.value;
    notice.value = "";
    await load(); // 先重新載入清單再顯示成功訊息，避免接著操作時拿到舊的版本資訊
    notice.value = done;
  } catch (e) {
    formError.value = (e as Error).message;
    if (e instanceof ApiError && e.data?.code === "STALE") formError.value += "（請關閉後重新載入）";
  } finally {
    saving.value = false;
  }
}
async function toggleActive(c: Cat) {
  notice.value = "";
  error.value = "";
  try {
    await api(`general-affairs/item-categories/${c.id}`, { method: "PATCH", body: JSON.stringify({ is_active: !c.is_active, expected_updated_at: c.updated_at }) });
    const msg = c.is_active ? `已停用品類「${c.name}」，新料件不能再選它（既有品號不變）` : `已啟用品類「${c.name}」`;
    await load();
    notice.value = msg;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
const requireText = (c: Cat) => CATEGORY_REQUIRE_FLAGS.filter((r) => c[r.key]).map((r) => r.label).join("、") || "—";
const life = (c: Cat) => (c.default_useful_life_years === null || c.default_useful_life_years === undefined || c.default_useful_life_years === "" ? "—" : `${Number(c.default_useful_life_years)} 年`);
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 商品與財產</p>
      <h1>商品主檔設定</h1>
      <p class="muted">管理分類（只能改名稱）與品類。品號 = 管理分類 2 碼 + 品類英文碼 4 碼 + 規格流水 3 碼，例如 01MONI001。</p>
    </div>
    <div v-if="canManage" class="head-actions"><button type="button" data-testid="im-life-defaults" @click="lifeDialog = true">批次填預設耐用年數</button><button class="primary" data-testid="im-create" @click="askCreate">新增品類</button></div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '商品與財產', '商品主檔設定']">
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice success" role="status" data-testid="im-notice">{{ notice }}</p>
    <DueLifeDefaultsDialog v-if="lifeDialog" @close="lifeDialog = false" @saved="(n: number) => { notice = `已更新 ${n} 個品類的預設耐用年數`; void load(); }" />
    <p v-if="allowed && !canManage && !loading && !error" class="notice" role="status">你目前只有查看權限，不能修改管理分類與品類。</p>

    <section class="im-box" aria-label="管理分類">
      <h2>管理分類</h2>
      <ul class="mgmt-list">
        <li v-for="m in mgmts" :key="m.code" :data-testid="`im-mgmt-${m.code}`">
          <div><strong>{{ m.code }} {{ m.name }}</strong><small>{{ ruleText(m.code) }}</small></div>
          <button v-if="canManage" type="button" class="row-btn" @click="askRename(m)">改名稱</button>
        </li>
      </ul>
    </section>

    <section class="im-box" aria-label="品類">
      <h2>品類</h2>
      <div class="filter-bar">
        <label class="grow">搜尋<input v-model="search" type="search" placeholder="英文碼或名稱" /></label>
        <label>管理分類<select v-model="mgmtFilter"><option value="">全部</option><option v-for="m in mgmts" :key="m.code" :value="m.code">{{ m.code }} {{ m.name }}</option></select></label>
        <label>狀態<select v-model="statusFilter"><option value="active">啟用中</option><option value="inactive">已停用</option><option value="all">全部</option></select></label>
      </div>
      <div class="list-meta"><span>共 {{ shown.length }} 筆</span><span v-if="loading" role="status">載入中…</span></div>
      <div class="table-scroll im-table">
        <table>
          <thead><tr><th>英文碼</th><th>名稱</th><th>管理分類</th><th>預設資產分類碼</th><th>預設耐用年數</th><th>資訊儲存</th><th>必填欄位</th><th>標籤規格</th><th>狀態</th><th v-if="canManage">操作</th></tr></thead>
          <tbody>
            <tr v-for="c in shown" :key="c.id" :data-testid="`im-cat-${c.code}`">
              <td><strong>{{ c.code }}</strong><small v-if="c.locked" class="sub">已用 {{ c.part_count }} 個品號，碼已鎖定</small></td>
              <td>{{ c.name }}</td>
              <td>{{ c.mgmt_code }} {{ mgmtName(c.mgmt_code) }}</td>
              <td>{{ className(c.default_asset_class_code) }}</td>
              <td>{{ life(c) }}</td>
              <td>{{ c.is_info_storage ? "是" : "—" }}</td>
              <td :data-testid="`im-req-${c.code}`">{{ requireText(c) }}</td>
              <td>{{ LABEL_SPEC_LABELS[c.label_spec] || c.label_spec }}</td>
              <td><span class="state-text" :class="{ done: c.is_active }">{{ c.is_active ? "啟用中" : "已停用" }}</span></td>
              <td v-if="canManage"><div class="actions"><button type="button" @click="askEdit(c)">編輯</button><button type="button" @click="toggleActive(c)">{{ c.is_active ? "停用" : "啟用" }}</button></div></td>
            </tr>
            <tr v-if="!shown.length && !loading"><td :colspan="canManage ? 10 : 9" class="empty">{{ error ? "資料載入失敗" : "沒有符合的品類" }}</td></tr>
          </tbody>
        </table>
      </div>
      <ul class="im-cards" aria-label="品類清單">
        <li v-for="c in shown" :key="c.id" class="im-card" :data-testid="`im-cat-${c.code}`">
          <div class="card-title"><strong>{{ c.name }}（{{ c.code }}）</strong><small>{{ c.mgmt_code }} {{ mgmtName(c.mgmt_code) }}<template v-if="c.locked"> · 已用 {{ c.part_count }} 個品號</template></small></div>
          <p class="card-line">資產分類碼 {{ className(c.default_asset_class_code) }} · 耐用 {{ life(c) }}<template v-if="c.is_info_storage"> · 資訊儲存</template></p>
          <p class="card-line muted">{{ LABEL_SPEC_LABELS[c.label_spec] || c.label_spec }}</p>
          <p v-if="requireText(c) !== '—'" class="card-line">必填：{{ requireText(c) }}</p>
          <span class="state-text" :class="{ done: c.is_active }">{{ c.is_active ? "啟用中" : "已停用" }}</span>
          <div v-if="canManage" class="card-actions"><button type="button" @click="askEdit(c)">編輯</button><button type="button" @click="toggleActive(c)">{{ c.is_active ? "停用" : "啟用" }}</button></div>
        </li>
        <li v-if="!shown.length && !loading" class="card-empty">沒有符合的品類</li>
      </ul>
    </section>

    <Modal v-if="renaming" title="修改管理分類名稱" :busy="renameBusy" @cancel="renaming = null">
      <form @submit.prevent="confirmRename">
        <p class="muted">管理分類碼 {{ renaming.code }} 不能改，只改顯示名稱。</p>
        <label>名稱<input v-model="renameValue" maxlength="30" aria-label="管理分類名稱" data-testid="im-rename-input" /></label>
        <p v-if="renameError" class="field-error" role="alert">{{ renameError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="renameBusy" @click="renaming = null">取消</button>
          <button type="submit" class="primary" :disabled="renameBusy" data-testid="im-rename-save">{{ renameBusy ? "儲存中…" : "儲存" }}</button>
        </div>
      </form>
    </Modal>

    <Modal v-if="creating || editing" :title="creating ? '新增品類' : '編輯品類'" :busy="saving" @cancel="closeForm">
      <form class="cat-form" @submit.prevent="save">
        <p v-if="editing?.locked" class="notice" role="status">這個品類已被 {{ editing.part_count }} 個品號使用，英文碼與管理分類不能再修改，只能改名稱、預設值或停用。</p>
        <div class="two">
          <label><span>管理分類<span class="required"> 必填</span></span>
            <select v-model="form.mgmt_code" :disabled="saving || editing?.locked" data-testid="im-form-mgmt"><option v-for="m in mgmts" :key="m.code" :value="m.code">{{ m.code }} {{ m.name }}</option></select>
          </label>
          <label><span>英文碼<span class="required"> 必填</span></span>
            <input v-model="form.code" maxlength="4" :disabled="saving || editing?.locked" placeholder="4 個英文字母，例如 MONI" autocomplete="off" data-testid="im-form-code" @input="form.code = form.code.toUpperCase()" />
            <span v-if="formErrors.code" class="field-error">{{ formErrors.code }}</span>
          </label>
        </div>
        <label><span>名稱<span class="required"> 必填</span></span><input v-model="form.name" maxlength="40" :disabled="saving" data-testid="im-form-name" /><span v-if="formErrors.name" class="field-error">{{ formErrors.name }}</span></label>
        <div class="two">
          <label>預設資產分類碼
            <select v-model="form.default_asset_class_code" :disabled="saving" data-testid="im-form-class"><option value="">（不設定）</option><option v-for="c in ASSET_CLASSES" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select>
            <span class="hint">需要財產編號（列帳／列管）的設備會用這個分類碼；沒設定就無法產生財產編號。</span>
          </label>
          <label>預設耐用年數
            <input v-model="form.default_useful_life_years" inputmode="decimal" :disabled="saving" placeholder="例如 3；留空視為未滿 2 年" data-testid="im-form-life" />
            <span v-if="formErrors.default_useful_life_years" class="field-error">{{ formErrors.default_useful_life_years }}</span>
          </label>
        </div>
        <div class="two">
          <label>標籤規格
            <select v-model="form.label_spec" :disabled="saving" data-testid="im-form-label"><option v-for="s in LABEL_SPECS" :key="s" :value="s">{{ LABEL_SPEC_LABELS[s] }}</option></select>
          </label>
          <label>排序<input v-model="form.sort_order" inputmode="numeric" :disabled="saving" /><span v-if="formErrors.sort_order" class="field-error">{{ formErrors.sort_order }}</span></label>
        </div>
        <label class="check-row"><input v-model="form.is_info_storage" type="checkbox" :disabled="saving" data-testid="im-form-info" /> 資訊儲存設備（不論金額都要建設備卡，至少列管）</label>
        <fieldset class="req-box" data-testid="im-form-requires">
          <legend>建卡與品號必填欄位</legend>
          <label v-for="r in CATEGORY_REQUIRE_FLAGS" :key="r.key" class="check-row"><input v-model="form[r.key]" type="checkbox" :disabled="saving" :data-testid="`im-form-${r.key}`" /> {{ r.label }}</label>
          <span class="hint">勾「保固必填」時，這個品類底下的品號一定要填預設保固月數；勾序號必填時，離開倉庫（轉門市、出庫）前的設備卡要補序號。品牌、型號必填則本列或品號要有值。</span>
        </fieldset>
        <label>備註<input v-model="form.notes" maxlength="300" :disabled="saving" /></label>
        <p v-if="formError" class="field-error" role="alert" data-testid="im-form-error">{{ formError }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="saving" @click="closeForm">取消</button>
          <button type="submit" class="primary" :disabled="saving" data-testid="im-form-save">{{ saving ? "儲存中…" : "儲存" }}</button>
        </div>
      </form>
    </Modal>
  </GaShell>
</template>

<style scoped>
.head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.im-box { margin-bottom: 22px; display: grid; gap: 10px; }
.im-box h2 { font-size: 16px; margin: 0; }
.mgmt-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); }
.mgmt-list li { border: 1px solid var(--line); border-radius: 8px; background: var(--surface); padding: 10px 12px; display: flex; justify-content: space-between; gap: 10px; align-items: center; }
.mgmt-list li div { display: grid; gap: 2px; min-width: 0; }
.mgmt-list small { color: var(--muted); }
.sub { display: block; color: var(--muted); font-size: 12px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
.actions button { min-height: 30px; padding: 3px 10px; font-size: 12px; }
.cat-form { display: grid; gap: 14px; }
.cat-form label { display: grid; gap: 4px; }
.cat-form .check-row { display: flex; align-items: center; gap: 8px; }
.cat-form .check-row input { width: auto; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
.hint { color: var(--muted); font-size: 13px; }
.req-box { border: 1px solid var(--line); border-radius: 6px; padding: 10px 12px; display: grid; gap: 8px; margin: 0; }
.req-box legend { font-size: 13px; font-weight: 700; padding: 0 8px; }
.im-cards { display: none; list-style: none; margin: 0; padding: 0; gap: 12px; }
.im-card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 12px; display: grid; gap: 6px; min-width: 0; }
.card-title { display: grid; gap: 2px; overflow-wrap: anywhere; }
.card-title small { color: var(--muted); }
.card-line { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
.card-actions { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 4px; }
.card-actions button { min-height: 44px; }
.card-empty { text-align: center; color: var(--muted); padding: 20px; }
@media (max-width: 700px) { .im-table { display: none; } .im-cards { display: grid; } .two { grid-template-columns: 1fr; } }
</style>
