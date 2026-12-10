<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { api, ApiError } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import { openGaPage, useGaGuard } from "../../lib/ga";
import { propertyTypeText, storeText } from "../../lib/ga-property";
import { useSession, type WorkTab } from "../../stores";

// 期初建檔（總務，權限 general_affairs.property.manage）：把既有的設備與財產建進系統。兩種方式：
//   1. Excel 匯入：下載範本 -> 上傳 -> 逐列預檢（有錯整批不寫）-> 確認匯入；同一列數量 n 為同一批（n>=2 財產編號共用流水、加子編碼）。
//   2. 單筆新增：同一組欄位用表單填，可先預覽系統會給的編號再新增。
// 系統用同一套規則給品號、設備卡號（沿用既有規則）與財產編號；建好的設備是「草稿」，到「建檔確認」檢查後確認。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab); // 沒有權限時 App.vue 會顯示說明，頁面本身不會有任何請求
const session = useSession();
const caps = computed(() => session.data?.capabilities as Record<string, boolean> | undefined);

type ItemCat = { id: string; code: string; name: string; mgmt_code: string; default_asset_class_code: string | null; default_useful_life_years: number | null; is_info_storage: boolean; label_spec: string; requires_brand?: boolean; requires_model?: boolean; requires_serial_number?: boolean };
type Ref = {
  stores: { id: string; store_code: string; store_name: string; short_name: string | null }[];
  itemCategories: ItemCat[];
  locations: { id: string; code: string | null; name: string }[];
  departments: { id: string; code: string; name: string }[];
  assetClasses: { code: string; name: string }[];
  limits: { maxRows: number; maxBytes: number };
};
type Row = {
  rowNo: number; name: string; quantity: number; ok: boolean; errors: string[]; partCode: string | null; partCreated: boolean; propertyType: string | null;
  firstPropertyNo: string | null; lastPropertyNo: string | null; firstAssetCode: string | null; lastAssetCode: string | null; holderKind: string | null; dposWarning?: string | null;
};
type Summary = { total: number; okCount: number; errorCount: number; equipmentCount: number; skippedExamples?: number };
type Result = { dryRun: boolean; committed: boolean; alreadyImported: boolean; batchId: string | null; fileName: string; canCommit: boolean; summary: Summary; rows: Row[]; todoLink?: { linked: boolean; error?: string } };
// 從盤點「補建卡待辦」開啟時帶來的資料（單筆新增建好後待辦自動結案）
type StocktakeTodo = { id: string; name: string; place: string; plan_no: string; brand_model: string; serial_number: string; note: string };

const mode = ref<"excel" | "single">("excel");
const ref0 = ref<Ref | null>(null);
const error = ref("");
const busy = ref(false);
// 與伺服端 MAX_OPENING_BYTES 一致（2,000 列的檔案約 0.2～0.5MB；Vercel 請求本體上限 4.5MB，所以抓 4MB）
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 2000;

onMounted(async () => {
  applyTodo(props.tab.payload);
  if (!allowed.value) return;
  try { ref0.value = await api<Ref>("general-affairs/property/opening/reference"); } catch (e) { error.value = (e as Error).message; }
});

// ======================= Excel 匯入
const file = ref<File | null>(null);
const key = ref("");
const result = ref<Result | null>(null);
const done = ref<Result | null>(null);
const onlyErrors = ref(false);
const input = ref<HTMLInputElement>();

// 防重複識別碼由檔案內容的 SHA-256 決定：同一個檔案內容再匯一次不會重複建立設備（要再建一份請先修改內容）。
async function keyOf(f: File) {
  try {
    const d = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
    return "p-" + Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
  } catch {
    return crypto.randomUUID();
  }
}
async function pick(event: Event) {
  const el = event.target as HTMLInputElement;
  const f = el.files?.[0] || null;
  el.value = "";
  result.value = null;
  done.value = null;
  error.value = "";
  if (!f) return;
  if (!/\.xlsx$/i.test(f.name)) { file.value = null; error.value = "只收 Excel（.xlsx）檔，請使用下載的範本"; return; }
  if (f.size > MAX_BYTES) { file.value = null; error.value = "檔案太大，上限 4MB"; return; }
  file.value = f;
  key.value = await keyOf(f);
  void check();
}
async function send(path: string) {
  const fd = new FormData();
  fd.set("file", file.value!);
  fd.set("idempotencyKey", key.value);
  return api<Result>("general-affairs/property/opening/" + path, { method: "POST", body: fd });
}
async function check() {
  if (!file.value || busy.value) return;
  busy.value = true;
  error.value = "";
  result.value = null;
  onlyErrors.value = false;
  try { result.value = await send("check"); } catch (e) { error.value = (e as Error).message; } finally { busy.value = false; }
}
async function commit() {
  if (!file.value || !result.value?.canCommit || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const res = await send("commit");
    if (res.committed) { done.value = res; result.value = null; file.value = null; }
    else {
      result.value = { ...res, canCommit: false };
      error.value = "匯入沒有執行：有幾列在寫入前的最後檢查沒有通過，整批都沒有寫入。請看下方標示的列。";
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
async function downloadTemplate() {
  error.value = "";
  try {
    const res = await fetch("/api/workspace/general-affairs/property/opening/template", { credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => ({}))) as { error?: string }).error || "範本下載失敗，請稍後重試");
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "期初建檔填寫範本.xlsx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    error.value = (e as Error).message;
  }
}
const shownRows = computed(() => (result.value ? (onlyErrors.value && result.value.summary.errorCount > 0 ? result.value.rows.filter((r) => !r.ok) : result.value.rows) : []));
const countBy = (type: string) => (result.value?.rows || []).filter((r) => r.ok && r.propertyType === type).reduce((s, r) => s + r.quantity, 0);
function reset() { file.value = null; result.value = null; done.value = null; error.value = ""; }
const numberText = (r: Row) => (r.firstPropertyNo ? (r.lastPropertyNo && r.lastPropertyNo !== r.firstPropertyNo ? `${r.firstPropertyNo} ～ ${r.lastPropertyNo}` : r.firstPropertyNo) : "—");
const cardText = (r: Row) => (r.firstAssetCode ? (r.lastAssetCode && r.lastAssetCode !== r.firstAssetCode ? `${r.firstAssetCode} ～ ${r.lastAssetCode}` : r.firstAssetCode) : "—");
function goConfirm(batchId: string | null) { openGaPage("ga-property-confirm", undefined, { importBatchId: batchId || "" }); }

// ======================= 單筆新增
const blank = () => ({
  part_code: "", item_category_code: "", name: "", spec: "", brand: "", model: "", serial_number: "", acquired_at: "", amount_gross: "", amount_net: "", quantity: "1",
  asset_class_code: "", useful_life_years: "", legacy_property_no: "", location_detail: "", status: "", notes: "",
});
const form = ref(blank());
const todo = ref<StocktakeTodo | null>(null);
const todoDoneText = ref("");
// 盤點補建卡：切到單筆新增並帶入名稱、序號與盤點註記；同一筆待辦不會重複帶入
function applyTodo(payload: unknown) {
  // 從「新增設備」頁帶過來：直接切到單筆新增
  if ((payload as { mode?: string } | undefined)?.mode === "single") mode.value = "single";
  const t = (payload as { stocktakeTodo?: StocktakeTodo } | undefined)?.stocktakeTodo;
  if (!t || typeof t.id !== "string" || todo.value?.id === t.id) return;
  todo.value = t;
  todoDoneText.value = "";
  mode.value = "single";
  added.value = null;
  preview.value = null;
  singleError.value = "";
  form.value = blank();
  form.value.name = t.name.slice(0, 200);
  form.value.quantity = "1";
  if (t.serial_number) form.value.serial_number = t.serial_number.slice(0, 100);
  form.value.notes = ["盤點補建卡" + (t.plan_no ? " " + t.plan_no : ""), t.place && "盤點地點：" + t.place, t.brand_model && "掃到的廠牌型號：" + t.brand_model, t.note && "盤點註記：" + t.note].filter(Boolean).join("；").slice(0, 500);
  singleKey.value = crypto.randomUUID();
}
function dropTodo() {
  todo.value = null;
  form.value = blank();
  singleKey.value = crypto.randomUUID();
}
watch(() => props.tab.payload, (v) => applyTodo(v));
const where = ref<"store" | "department" | "location">("store");
// 庫存中只能放庫存位置：改放別處時把狀態還原成自動
watch(where, (w) => { if (w !== "location" && form.value.status === "IN_STOCK") form.value.status = ""; });
const place = ref({ store_code: "", department: "", custodian: "", location: "" });
const singleKey = ref(crypto.randomUUID());
const preview = ref<Result | null>(null);
const added = ref<Row | null>(null);
const singleError = ref("");
const itemCat = computed(() => ref0.value?.itemCategories.find((c) => c.code === form.value.item_category_code.trim().toUpperCase()) || null);
const LABEL_TEXT: Record<string, string> = { BIG: "大標", SMALL: "小標", NONE: "不貼標（貼在存放處）" };

function singlePayload() {
  const row: Record<string, string> = { ...form.value };
  row.store_code = where.value === "store" ? place.value.store_code : "";
  row.department = where.value === "department" ? place.value.department : "";
  row.custodian = where.value === "department" ? place.value.custodian : "";
  row.location = where.value === "location" ? place.value.location : "";
  return row;
}
async function runSingle(dryRun: boolean) {
  if (busy.value) return;
  busy.value = true;
  singleError.value = "";
  added.value = null;
  if (dryRun) preview.value = null;
  try {
    const res = await api<Result>("general-affairs/property/opening/single", { method: "POST", body: JSON.stringify({ row: singlePayload(), dryRun, idempotencyKey: singleKey.value, ...(todo.value && !dryRun ? { stocktakeTodoId: todo.value.id } : {}) }) });
    if (dryRun) { preview.value = res; return; }
    if (res.committed) {
      added.value = res.rows[0] || null;
      preview.value = null;
      if (todo.value) {
        todoDoneText.value = res.todoLink?.linked ? "盤點的補建卡待辦已自動結案。" : `設備已建立，但盤點的補建卡待辦沒有自動結案（${res.todoLink?.error || "原因不明"}），請回盤點計畫頁處理。`;
        todo.value = null;
      }
      const keep = { ...place.value };
      form.value = blank();
      place.value = keep;
      singleKey.value = crypto.randomUUID();
    } else {
      preview.value = res;
      singleError.value = "沒有新增：寫入前的最後檢查沒有通過，請看下方說明。";
    }
  } catch (e) {
    singleError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const previewRow = computed(() => preview.value?.rows[0] || null);
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 商品與財產</p>
      <h1>期初建檔</h1>
      <p class="muted">把既有的設備與財產建進系統：用 Excel 一次匯入，或一筆一筆新增。系統依同一套規則給品號、設備卡號與財產編號；建好後到「建檔確認」檢查並確認。</p>
    </div>
    <div class="actions"><button type="button" data-testid="download-template" @click="downloadTemplate">下載 Excel 範本</button></div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '商品與財產', '期初建檔']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <div class="modes" role="tablist" aria-label="建檔方式">
        <button type="button" role="tab" :aria-selected="mode === 'excel'" :class="{ on: mode === 'excel' }" data-testid="mode-excel" @click="mode = 'excel'">Excel 匯入</button>
        <button type="button" role="tab" :aria-selected="mode === 'single'" :class="{ on: mode === 'single' }" data-testid="mode-single" @click="mode = 'single'">單筆新增</button>
      </div>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>

      <!-- ============ Excel 匯入 ============ -->
      <template v-if="mode === 'excel'">
        <section v-if="done" class="done" role="status" data-testid="import-done">
          <h2>匯入完成</h2>
          <p v-if="done.alreadyImported">這個檔案內容已經匯入過了，沒有重複新增。如果要再建一份，請先修改檔案內容。</p>
          <p data-testid="done-summary">共建立 {{ done.summary.equipmentCount }} 件設備（{{ done.summary.total }} 列）。這些設備現在是「草稿」，請到「建檔確認」檢查、修改，沒問題再勾選確認。</p>
          <div class="buttons">
            <button type="button" class="primary" data-testid="go-confirm" @click="goConfirm(done.batchId)">前往建檔確認</button>
            <button v-if="caps?.gaEquipmentLabels" type="button" @click="openGaPage('ga-equipment-labels')">列印設備標籤</button>
            <button type="button" @click="reset">再匯入另一個檔案</button>
          </div>
        </section>
        <template v-else>
          <section class="steps" aria-label="匯入步驟">
            <ol>
              <li><strong>1. 下載範本</strong><span class="muted">第一頁「說明」是白話填寫說明，第二頁「填寫」才是填資料的地方（名稱後有「*」一定要填、「△」是二擇一或三選一；前兩列是範例，匯入時自動略過）；「代碼對照」可查品類、分類碼、門市、單位與庫存位置代碼，常用欄位有下拉選單。</span></li>
              <li><strong>2. 填好後上傳</strong><span class="muted">只收 .xlsx，4MB 以內、{{ MAX_ROWS.toLocaleString() }} 列以內、全部數量合計 {{ MAX_ROWS.toLocaleString() }} 件以內（超過請分檔）；上傳後會立刻預檢，還不會寫入。</span></li>
              <li><strong>3. 確認預檢結果，再按「確認匯入」</strong><span class="muted">有錯誤的列會標出原因，改好 Excel 重新上傳即可；任何一列有錯整批都不會匯入。</span></li>
            </ol>
            <div class="pick">
              <input ref="input" type="file" class="sr-only" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" data-testid="import-file" aria-hidden="true" tabindex="-1" @change="pick" />
              <button type="button" class="primary" :disabled="busy" @click="input?.click()">{{ file ? "重新選擇檔案" : "選擇 Excel 檔" }}</button>
              <span v-if="file" class="muted" data-testid="import-file-name">{{ file.name }}</span>
              <span v-if="busy" role="status" class="muted">處理中…</span>
              <button v-if="file && !result && !busy" type="button" data-testid="recheck-import" @click="check">重新預檢</button>
            </div>
          </section>

          <section v-if="result" class="result" aria-label="預檢結果" data-testid="import-preview">
            <div class="summary" data-testid="import-summary">
              <div><span class="muted">總列數</span><strong>{{ result.summary.total }}</strong></div>
              <div><span class="muted">設備件數</span><strong>{{ result.summary.equipmentCount }}</strong></div>
              <div><span class="muted">列帳</span><strong data-testid="count-ledger">{{ countBy("LEDGER") }}</strong></div>
              <div><span class="muted">列管</span><strong data-testid="count-control">{{ countBy("CONTROL") }}</strong></div>
              <div><span class="muted">不編財產編號</span><strong>{{ countBy("NONE") }}</strong></div>
              <div :class="{ bad: result.summary.errorCount > 0 }"><span class="muted">有問題的列</span><strong data-testid="error-count">{{ result.summary.errorCount }}</strong></div>
            </div>
            <p v-if="result.summary.skippedExamples" class="muted" role="status" data-testid="skipped-examples">已略過 {{ result.summary.skippedExamples }} 列範例（名稱開頭是「【範例】」的列不會匯入）。</p>
            <p v-if="result.alreadyImported" class="notice" role="status" data-testid="already-imported">這個檔案內容已經匯入過了（{{ result.summary.total }} 列、{{ result.summary.equipmentCount }} 件），不會重複新增。如果匯入的設備後來被刪除想重匯，請先修改檔案內容（例如備註）再上傳。</p>
            <p v-else-if="result.summary.errorCount" class="notice error" role="alert">有 {{ result.summary.errorCount }} 列沒有通過檢查，整批都不會匯入。請依下方原因修改 Excel 後重新上傳。</p>
            <p v-else class="notice success" role="status">全部 {{ result.summary.total }} 列都通過檢查，可以匯入。下方的財產編號是預計值，正式寫入時以系統當下取號為準。</p>
            <div class="buttons">
              <button type="button" class="primary big" data-testid="commit-import" :disabled="!result.canCommit || busy" @click="commit">{{ busy ? "處理中…" : `確認匯入 ${result.summary.equipmentCount} 件` }}</button>
              <button type="button" class="big" :disabled="busy" @click="reset">取消</button>
            </div>
            <label class="check"><input v-model="onlyErrors" type="checkbox" :disabled="!result.summary.errorCount" /> 只看有問題的列</label>
            <div class="table-wrap">
              <table class="grid-table">
                <caption class="sr-only">逐列預檢結果</caption>
                <thead><tr><th>Excel 列</th><th>名稱</th><th>數量</th><th>品號</th><th>判斷</th><th>預計財產編號</th><th>預計設備卡號</th><th>結果</th></tr></thead>
                <tbody>
                  <tr v-for="r in shownRows" :key="r.rowNo" :class="{ bad: !r.ok }" data-testid="import-row" :data-ok="r.ok ? '1' : '0'">
                    <td>{{ r.rowNo }}</td><td>{{ r.name }}</td><td>{{ r.quantity }}</td>
                    <td class="mono">{{ r.partCode || "—" }}<span v-if="r.partCreated" class="tag">新建</span></td>
                    <td>{{ r.propertyType ? propertyTypeText(r.propertyType) : "—" }}</td>
                    <td class="mono">{{ numberText(r) }}</td><td class="mono">{{ cardText(r) }}</td>
                    <td><span v-if="r.ok" class="ok">通過</span><ul v-else class="errs"><li v-for="(m, i) in r.errors" :key="i">{{ m }}</li></ul><p v-if="r.dposWarning" class="dpos-warn" data-testid="import-dpos-warning">警告：{{ r.dposWarning }}</p></td>
                  </tr>
                  <tr v-if="!shownRows.length"><td colspan="8" class="empty">沒有符合的資料列</td></tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>
      </template>

      <!-- ============ 單筆新增 ============ -->
      <template v-else>
        <section v-if="added" class="done" role="status" data-testid="single-done">
          <h2>已新增</h2>
          <p>「{{ added.name }}」已建立（{{ added.quantity }} 件）：品號 {{ added.partCode }}<template v-if="added.firstPropertyNo">，財產編號 {{ numberText(added) }}（{{ propertyTypeText(added.propertyType || "NONE") }}）</template>，設備卡號 {{ cardText(added) }}。</p>
          <p v-if="todoDoneText" class="notice" :class="todoDoneText.startsWith('盤點的補建卡待辦已自動結案') ? 'success' : 'error'" role="status" data-testid="single-todo-result">{{ todoDoneText }}</p>
          <div class="buttons">
            <button type="button" class="primary" @click="goConfirm(null)">前往建檔確認</button>
            <button type="button" @click="added = null; todoDoneText = ''">繼續新增下一筆</button>
          </div>
        </section>
        <form v-else class="single" data-testid="single-form" @submit.prevent="runSingle(false)">
          <p v-if="todo" class="notice" role="status" data-testid="single-todo-banner">
            這是盤點{{ todo.plan_no ? " " + todo.plan_no : "" }}盤盈物品「{{ todo.name }}」的補建設備卡：已帶入名稱、序號與盤點註記，請補上品類或品號、取得日期、金額等資料。新增成功後，盤點的補建卡待辦會自動結案。
            <button type="button" class="link" data-testid="single-todo-drop" @click="dropTodo">不要帶入，改為一般新增</button>
          </p>
          <fieldset>
            <legend>品項</legend>
            <p class="hint">設備卡號由系統依「品類代碼＋取得日期＋流水」自動產生，不用填。</p>
            <div class="grid">
              <label>品類（沒有品號時選這個，系統建新品號）
                <input v-model="form.item_category_code" list="dl-items" placeholder="例如 MONI" autocomplete="off" data-testid="f-category" />
              </label>
              <label>已有的品號（選填）<input v-model="form.part_code" maxlength="60" placeholder="例如 01MONI001，舊料號也可以" /></label>
              <label>名稱<input v-model="form.name" maxlength="200" required data-testid="f-name" /></label>
              <label>規格<input v-model="form.spec" maxlength="200" placeholder="例如 27 吋" /></label>
              <label>廠牌<input v-model="form.brand" maxlength="100" /></label>
              <label>型號<input v-model="form.model" maxlength="100" /></label>
              <label>序號（數量 1 才能填）<input v-model="form.serial_number" maxlength="100" /></label>
            </div>
            <p v-if="itemCat" class="hint" data-testid="cat-hint">
              {{ itemCat.name }}（管理分類 {{ itemCat.mgmt_code }}）：預設資產分類碼 {{ itemCat.default_asset_class_code || "未設定" }}、預設耐用 {{ itemCat.default_useful_life_years ?? "未設定" }} 年、標籤 {{ LABEL_TEXT[itemCat.label_spec] || itemCat.label_spec }}<template v-if="itemCat.is_info_storage">、資訊儲存設備（至少列管）</template>。
              <template v-if="itemCat.mgmt_code === '07'">這是設施品類，每一件都會建設備卡。</template>
              <template v-if="itemCat.requires_brand || itemCat.requires_model || itemCat.requires_serial_number">這個品類要求填：{{ [itemCat.requires_brand && "品牌", itemCat.requires_model && "型號", itemCat.requires_serial_number && "序號（庫存中的卡可先不填）"].filter(Boolean).join("、") }}。</template>
              <template v-if="['03', '04', '05'].includes(itemCat.mgmt_code) && !itemCat.is_info_storage">這個管理分類單件含稅達 20,000 才建設備卡，未達只做數量管理。</template>
            </p>
          </fieldset>
          <fieldset>
            <legend>取得與金額</legend>
            <div class="grid">
              <label>取得日期<input v-model="form.acquired_at" type="date" required data-testid="f-date" /></label>
              <label>含稅金額（單件）<input v-model="form.amount_gross" inputmode="decimal" data-testid="f-gross" /></label>
              <label>未稅金額（單件）<input v-model="form.amount_net" inputmode="decimal" /></label>
              <label>數量（同一批共用財產編號流水）<input v-model="form.quantity" inputmode="numeric" :disabled="!!todo" data-testid="f-qty" /></label>
              <label>資產分類碼（空白＝品類預設）
                <select v-model="form.asset_class_code" data-testid="f-class"><option value="">（用品類預設）</option><option v-for="c in ref0?.assetClasses || []" :key="c.code" :value="c.code">{{ c.code }} {{ c.name }}</option></select>
              </label>
              <label>耐用年數（空白＝品類預設）<input v-model="form.useful_life_years" inputmode="decimal" /></label>
              <label>舊財產編號<input v-model="form.legacy_property_no" maxlength="60" /></label>
              <label>狀態<select v-model="form.status" data-testid="f-status"><option value="">（自動：庫存位置＝庫存中，其餘＝使用中）</option><option value="ACTIVE">使用中</option><option value="IN_STOCK" :disabled="where !== 'location'">庫存中（只能放庫存位置）</option><option value="TEMPORARILY_STOPPED">暫停使用</option><option value="SPARE">備品</option><option value="RETIRED">退役</option></select></label>
            </div>
          </fieldset>
          <fieldset>
            <legend>設備放在哪裡</legend>
            <div class="radios">
              <label class="radio"><input v-model="where" type="radio" value="store" /> 門市（保管人＝該店現任店長）</label>
              <label class="radio"><input v-model="where" type="radio" value="department" data-testid="where-dept" /> 總部單位（記使用單位與保管人）</label>
              <label class="radio"><input v-model="where" type="radio" value="location" data-testid="where-loc" /> 庫存位置（尚未配發，保管人＝總務）</label>
            </div>
            <div class="grid">
              <label v-if="where === 'store'">門市<input v-model="place.store_code" list="dl-stores" autocomplete="off" placeholder="門市代碼" data-testid="f-store" /></label>
              <template v-if="where === 'department'">
                <label>使用單位<input v-model="place.department" list="dl-depts" autocomplete="off" placeholder="組織單位代碼或名稱" data-testid="f-dept" /></label>
                <label>保管人（員工編號或姓名，選填）<input v-model="place.custodian" /></label>
              </template>
              <label v-if="where === 'location'">庫存位置<input v-model="place.location" list="dl-locs" autocomplete="off" placeholder="位置代碼或名稱" data-testid="f-loc" /></label>
              <label>位置說明（選填）<input v-model="form.location_detail" maxlength="200" placeholder="例如 3 樓財務部靠窗座位" /></label>
              <label class="wide">備註<input v-model="form.notes" maxlength="1000" /></label>
            </div>
          </fieldset>

          <p v-if="singleError" class="notice error" role="alert">{{ singleError }}</p>
          <section v-if="previewRow" class="preview" data-testid="single-preview">
            <template v-if="previewRow.ok">
              <p class="notice success" role="status">預覽：通過檢查。品號 {{ previewRow.partCode }}<template v-if="previewRow.partCreated">（新建）</template>，判斷 {{ propertyTypeText(previewRow.propertyType || "NONE") }}<template v-if="previewRow.firstPropertyNo">，財產編號 {{ numberText(previewRow) }}</template>，設備卡號 {{ cardText(previewRow) }}。實際編號以新增當下取號為準。</p>
            </template>
            <template v-else>
              <p class="notice error" role="alert">沒有通過檢查：</p>
              <ul class="errs"><li v-for="(m, i) in previewRow.errors" :key="i">{{ m }}</li></ul>
            </template>
          </section>
          <div class="buttons">
            <button type="button" class="big" :disabled="busy" data-testid="single-preview-btn" @click="runSingle(true)">先預覽編號</button>
            <button type="submit" class="primary big" :disabled="busy" data-testid="single-submit">{{ busy ? "處理中…" : "新增設備" }}</button>
          </div>
        </form>
      </template>

      <datalist id="dl-items"><option v-for="c in ref0?.itemCategories || []" :key="c.id" :value="c.code">{{ c.name }}（{{ c.mgmt_code }}）</option></datalist>
      <datalist id="dl-stores"><option v-for="s in ref0?.stores || []" :key="s.id" :value="s.store_code">{{ storeText(s) }}</option></datalist>
      <datalist id="dl-depts"><option v-for="d in ref0?.departments || []" :key="d.id" :value="d.code">{{ d.name }}</option></datalist>
      <datalist id="dl-locs"><option v-for="l in ref0?.locations || []" :key="l.id" :value="l.code || l.name">{{ l.name }}</option></datalist>
    </template>
  </GaShell>
</template>

<style scoped>
.link { background: none; border: 0; padding: 0 4px; color: #1d4ed8; text-decoration: underline; cursor: pointer; font: inherit; }
.page-heading { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
.modes { display: flex; gap: 8px; margin-bottom: 12px; }
.modes button { min-height: 44px; }
.modes button.on { background: var(--primary); color: #fff; border-color: var(--primary); }
.steps { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 14px; display: grid; gap: 12px; margin-bottom: 14px; }
.steps ol { margin: 0; padding-left: 0; list-style: none; display: grid; gap: 8px; }
.steps li { display: grid; gap: 2px; }
.pick { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; margin-bottom: 10px; }
.summary div { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 8px 12px; display: grid; gap: 2px; }
.summary strong { font-size: 20px; }
.summary .bad { border-color: var(--danger); }
.check { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; }
tr.bad { background: #fdecec; }
:root[data-theme="dark"] tr.bad { background: #4a1f1f; }
.ok { color: var(--primary); font-weight: 600; }
.errs { margin: 0; padding-left: 16px; color: var(--danger); }
.dpos-warn { margin: 4px 0 0; color: #8a5a00; font-size: 13px; }
.empty { text-align: center; color: var(--muted); padding: 18px; }
.mono { font-variant-numeric: tabular-nums; white-space: nowrap; }
.tag { margin-left: 6px; font-size: 12px; border: 1px solid var(--primary); color: var(--primary); border-radius: 999px; padding: 0 6px; }
.buttons { display: flex; gap: 10px; flex-wrap: wrap; margin: 8px 0; }
.big { min-height: 44px; font-weight: 700; }
.done { border: 1px solid var(--primary); border-radius: 10px; background: var(--soft); padding: 16px; display: grid; gap: 8px; }
.done h2, .done p { margin: 0; }
.single { display: grid; gap: 14px; }
.single fieldset { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; display: grid; gap: 10px; margin: 0; min-width: 0; }
.single legend { font-weight: 700; padding: 0 6px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 14px; }
.grid label { display: grid; gap: 4px; }
.grid .wide { grid-column: 1 / -1; }
.radios { display: flex; gap: 14px; flex-wrap: wrap; }
.radio { display: inline-flex; gap: 6px; align-items: center; min-height: 40px; }
.hint { margin: 0; color: var(--muted); font-size: 14px; }
</style>
