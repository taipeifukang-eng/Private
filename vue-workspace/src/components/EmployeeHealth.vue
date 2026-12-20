<script setup lang="ts">
import { ref, computed, watch, onMounted } from "vue";
import Modal from "./Modal.vue";
import { api } from "../api";
import { useWorkspace, type WorkTab } from "../stores";
import { HEALTH_ITEMS, HEALTH_ITEM_LABELS, FIX_ITEMS, FIX_SKIP_LABELS, S_REASON_LABELS, nameDiff, isMovementFix, isRosterFix, fixHint, movementSourceText, basisText, basisBanner } from "../../../lib/workspace/employee-health";

// 員工主檔健檢：員工管理頁的「主檔健檢」分頁內容。權限 employees.health_check（沒有權限時 Employees.vue 不會掛載本元件）。
const props = defineProps<{ tab: WorkTab; employees: any[]; focusCode?: string }>();
const emit = defineEmits<{ edit: [employee: any]; total: [n: number] }>();
const work = useWorkspace();

const data = ref<any>(null);
const month = ref("");
const loading = ref(false);
const error = ref("");
const message = ref("");
const itemFilter = ref("");
const storeFilter = ref("");
// 從名單預覽點小記號過來時，只看這個人的項目（可按「看全部」取消）。
const focus = ref((props.focusCode || "").trim().toUpperCase());
const showAcked = ref(false);
const selected = ref<Set<string>>(new Set());
const ackRow = ref<any>(null);
const ackReason = ref("");
const ackBusy = ref(false);
const ackError = ref("");
const fixConfirm = ref<"" | "movement" | "roster">("");
const fixBusy = ref(false);
const fixResult = ref<any>(null);
const exporting = ref(false);

const rowKey = (r: any) => `${r.item}|${r.employee_code}|${r.store_id || ""}`;
const itemLabel = (code: string) => `${code}　${HEALTH_ITEM_LABELS[code] || code}`;
const storeLabel = (r: any) => (r.store_code ? `${r.store_code} ${r.store_name || ""}`.trim() : "未指定門市");
const typeText = (t: string) => (t === "full_time" ? "正職" : t === "part_time" ? "兼職" : t || "—");

async function load(target?: string) {
  loading.value = true;
  error.value = "";
  try {
    const q = target ? `?month=${encodeURIComponent(target)}` : "";
    const d = await api("employee-health" + q);
    data.value = d;
    month.value = d.month;
    selected.value = new Set();
    emit("total", d.total_open);
  } catch (e) {
    error.value = (e as Error).message;
    // 換月份失敗：月份下拉還原成目前畫面上資料的月份，避免之後用新月份送出標記或更新。
    if (data.value && month.value !== data.value.month) {
      restoring = true;
      month.value = data.value.month;
    }
  } finally {
    loading.value = false;
  }
}
onMounted(() => load());
let restoring = false;
defineExpose({ reload: () => load(month.value || undefined) });
watch(month, (v) => {
  if (restoring) {
    restoring = false;
    return;
  }
  if (data.value && v && v !== data.value.month) void load(v);
});

const rows = computed<any[]>(() => data.value?.items || []);
const stores = computed(() => {
  const map = new Map<string, string>();
  for (const r of rows.value) map.set(r.store_code || "", storeLabel(r));
  return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([code, label]) => ({ code, label }));
});
const visible = computed(() =>
  rows.value.filter(
    (r) =>
      (!itemFilter.value || r.item === itemFilter.value) &&
      (storeFilter.value === "" || (r.store_code || "") === (storeFilter.value === "__none__" ? "" : storeFilter.value)) &&
      (!focus.value || String(r.employee_code).toUpperCase() === focus.value) &&
      (showAcked.value || !r.acked),
  ),
);
const fixable = computed(() => visible.value.filter((r) => r.fixable && FIX_ITEMS.includes(r.item) && !r.acked));
const chosen = computed(() => visible.value.filter((r) => selected.value.has(rowKey(r)) && r.fixable && !r.acked));
// 兩顆按鈕各算各的：依異動更新（H 升職異動）、依名單更新（I、N、H 兼職職稱）。
const chosenMove = computed(() => chosen.value.filter(isMovementFix));
const chosenRoster = computed(() => chosen.value.filter(isRosterFix));
const rosterMonthsText = computed(() => {
  const ms = [...new Set(chosenRoster.value.map((r: any) => r.data?.roster_month).filter(Boolean))].sort();
  return ms.length ? ` ${ms.join("、")} ` : ` ${month.value} `;
});
const confirmRows = computed(() => (fixConfirm.value === "movement" ? chosenMove.value : fixConfirm.value === "roster" ? chosenRoster.value : []));
const isLatest = computed(() => data.value?.is_latest_month !== false);
const allChosen = computed(() => fixable.value.length > 0 && fixable.value.every((r) => selected.value.has(rowKey(r))));
function toggleAll() {
  const next = new Set(selected.value);
  if (allChosen.value) for (const r of fixable.value) next.delete(rowKey(r));
  else for (const r of fixable.value) next.add(rowKey(r));
  selected.value = next;
}
function toggle(r: any) {
  const next = new Set(selected.value);
  const k = rowKey(r);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  selected.value = next;
}
const pickCard = (code: string) => (itemFilter.value = itemFilter.value === code ? "" : code);
const countOf = (code: string) => data.value?.counts?.[code] || { open: 0, acked: 0, changed: 0 };
const stateText = (r: any) => (r.acked ? "已標記不再提醒" : r.ack_changed ? "內容已變更，恢復提醒" : "");

// ---- 去處理 ----
function goHandle(r: any) {
  message.value = "";
  if (r.item === "A" || r.item === "B") {
    const d = r.data || {};
    const t = work.open("employee-create");
    if (r.item === "A")
      t.payload = {
        prefill: { employee_code: r.employee_code, employee_name: r.employee_name, current_position: d.position || "", start_date: d.start_date || "" },
        hint: `名單資料（${d.year_month || ""}）：門市 ${storeLabel(r)}、${typeText(d.employment_type)}、${d.is_pharmacist ? "藥師" : "非藥師"}。目前新增表單沒有門市、正兼職與藥師欄位，新增後請再到員工編輯補上。`,
      };
    else
      t.payload = {
        prefill: { employee_code: r.employee_code, employee_name: r.employee_name, start_date: d.start_date || "" },
        hint: `異動資料：門市 ${storeLabel(r)}，最後一筆異動 ${d.movement_type || ""}（${d.movement_date || ""}）。到職日取自最早的到職異動。`,
      };
    return;
  }
  if (r.item === "S") {
    work.open("monthly");
    return;
  }
  // 補丁 171：F（主檔門市與異動不同）要看的是調店異動，不是編輯員工（員工編輯不能改門市、也可能開到停用的舊列）→ 導到人員異動紀錄並說明要找哪個員編。
  if (r.item === "F") {
    const d = r.data || {};
    const names = Array.isArray(d.exp_store_names) && d.exp_store_names.length ? d.exp_store_names.join("、") : "";
    const hint = `主檔門市與異動不同：請找 ${r.employee_code} ${r.employee_name || ""} 的入職／調店紀錄${names ? `（依異動應在「${names}」${d.exp_store_date ? `，異動日 ${d.exp_store_date}` : ""}）` : ""}。門市要更正請在異動紀錄修改或補登調店，不是改員工資料。`;
    // 提示與篩選帶到異動紀錄分頁：月份＝依異動應在門市的異動日所在月份（沒有就全部月份），並標亮這位員工的列。
    const t = work.open("movement-history");
    t.payload = { hint, employee_code: r.employee_code, month: /^\d{4}-\d{2}/.test(String(d.exp_store_date || "")) ? String(d.exp_store_date).slice(0, 7) : "" };
    message.value = `已開啟「人員異動紀錄」並帶入 ${r.employee_code} 的提示。`;
    return;
  }
  const emp = props.employees.find((e: any) => String(e.employee_code).toUpperCase() === r.employee_code);
  if (emp) emit("edit", emp);
  else message.value = `員工名冊裡找不到 ${r.employee_code}，請到員工管理搜尋或確認是否在可見範圍。`;
}

// ---- 不再提醒 ----
function openAck(r: any) {
  ackRow.value = r;
  ackReason.value = "";
  ackError.value = "";
}
async function submitAck() {
  const reason = ackReason.value.trim();
  if (!reason) {
    ackError.value = "請填寫不再提醒的原因。";
    return;
  }
  ackBusy.value = true;
  ackError.value = "";
  try {
    const r = ackRow.value;
    await api("employee-health", { method: "POST", body: JSON.stringify({ action: "ack", month: month.value, item: r.item, employee_code: r.employee_code, store_id: r.store_id, reason }) });
    ackRow.value = null;
    message.value = `已標記 ${r.employee_code} ${r.employee_name} 的「${HEALTH_ITEM_LABELS[r.item]}」不再提醒。`;
    await load(month.value);
  } catch (e) {
    ackError.value = (e as Error).message;
  } finally {
    ackBusy.value = false;
  }
}
const unackBusy = ref(false);
async function unack(r: any) {
  if (unackBusy.value) return;
  unackBusy.value = true;
  error.value = "";
  message.value = "";
  try {
    await api("employee-health", { method: "POST", body: JSON.stringify({ action: "unack", item: r.item, employee_code: r.employee_code, store_id: r.store_id }) });
    message.value = `已取消 ${r.employee_code} ${r.employee_name} 的標記。`;
    await load(month.value);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    unackBusy.value = false;
  }
}

// ---- 批次更新 H／I／N ----
const fixLabel = (r: any) => {
  const d = r.data || {};
  if (r.item === "H") return `職位：${d.old || "（空）"} → ${d.new}`;
  if (r.item === "I") return `正兼職：${typeText(d.old)} → ${typeText(d.new)}`;
  return `藥師身分：${d.old === "true" ? "藥師" : "非藥師"} → ${d.new === "true" ? "藥師" : "非藥師"}`;
};
async function runFix() {
  fixBusy.value = true;
  error.value = "";
  try {
    const items = confirmRows.value.map((r) => ({ item: r.item, employee_code: r.employee_code, master_id: r.data.master_id, roster_id: r.data.roster_id, old: r.data.old, new: r.data.new }));
    const res = await api("employee-health", { method: "POST", body: JSON.stringify({ action: "fix", month: month.value, items }) });
    fixConfirm.value = "";
    fixResult.value = res.result;
    await load(month.value);
  } catch (e) {
    fixConfirm.value = "";
    error.value = (e as Error).message;
  } finally {
    fixBusy.value = false;
  }
}

// ---- 匯出 ----
async function download() {
  if (exporting.value || !visible.value.length) return;
  exporting.value = true;
  error.value = "";
  const snapshot = visible.value.map((r) => ({
    item_label: itemLabel(r.item),
    employee_code: r.employee_code,
    employee_name: r.employee_name,
    store_label: storeLabel(r),
    detail: r.detail,
    state: stateText(r),
    reason: r.ack?.reason || "",
    basis: basisText(r),
  }));
  try {
    const { healthWorkbook } = await import("../employee-export");
    const url = URL.createObjectURL(new Blob([healthWorkbook(snapshot)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `員工主檔健檢_${month.value}${itemFilter.value ? "_" + itemFilter.value : ""}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    error.value = "Excel 匯出失敗，請重試。";
  } finally {
    exporting.value = false;
  }
}
</script>
<template>
  <section class="health" data-testid="employee-health" aria-label="員工主檔健檢">
    <p class="muted">比對員工主檔、每月名單與人員異動，找出對不上的地方；只檢查門市人員（直營＋加盟），總部人員與 0000 門市不在範圍。</p>
    <div class="filters health-filters">
      <label>比對月份
        <select v-model="month" aria-label="比對月份" data-testid="health-month" :disabled="loading || !data">
          <option v-for="m in data?.months || []" :key="m" :value="m">{{ m }}</option>
        </select>
      </label>
      <label>門市
        <select v-model="storeFilter" aria-label="門市" data-testid="health-store">
          <option value="">全部門市</option>
          <option v-for="s in stores" :key="s.code" :value="s.code || '__none__'">{{ s.label }}</option>
        </select>
      </label>
      <label>項目
        <select v-model="itemFilter" aria-label="項目" data-testid="health-item">
          <option value="">全部項目</option>
          <option v-for="c in HEALTH_ITEMS" :key="c" :value="c">{{ itemLabel(c) }}</option>
        </select>
      </label>
      <label class="check"><input type="checkbox" v-model="showAcked" data-testid="health-show-acked" />顯示已標記不再提醒</label>
      <button type="button" :disabled="loading" @click="load(month)">重新整理</button>
    </div>
    <p v-if="data" class="muted" data-testid="health-basis">{{ basisBanner(data) }}</p>
    <p v-if="data && !isLatest" class="notice warn" role="status" data-testid="health-not-latest">目前選的不是最新月份，只供查看，不能更新。</p>
    <p v-if="focus" class="notice" role="status" data-testid="health-focus">只看員編 {{ focus }} 的項目　<button type="button" @click="focus = ''">看全部</button></p>
    <p v-if="message" class="notice" role="status" data-testid="health-message">{{ message }}</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">載入健檢資料…</p>
    <template v-if="data">
      <div class="health-cards" role="group" aria-label="檢查項目">
        <button
          v-for="c in HEALTH_ITEMS"
          :key="c"
          type="button"
          class="health-card"
          :class="{ active: itemFilter === c, zero: !countOf(c).open }"
          :aria-pressed="itemFilter === c"
          :data-testid="'health-card-' + c"
          @click="pickCard(c)"
        >
          <strong :data-testid="'health-count-' + c">{{ countOf(c).open }}</strong>
          <span>{{ c }}　{{ HEALTH_ITEM_LABELS[c] }}</span>
          <small v-if="countOf(c).acked">已標記 {{ countOf(c).acked }}</small>
        </button>
      </div>
      <div class="export-row">
        <p data-testid="health-total">共 {{ data.total_open }} 項待處理；目前列出 {{ visible.length }} 筆</p>
        <div class="actions">
          <button type="button" data-testid="health-fix-movement" class="primary" :disabled="!chosenMove.length || fixBusy" @click="fixConfirm = 'movement'">依異動更新主檔（{{ chosenMove.length }}）</button>
          <button type="button" data-testid="health-fix" class="primary" :disabled="!chosenRoster.length || fixBusy" @click="fixConfirm = 'roster'">依名單更新主檔（{{ chosenRoster.length }}）</button>
          <button type="button" data-testid="health-export" :disabled="exporting || !visible.length" @click="download">{{ exporting ? "正在匯出…" : "匯出 Excel" }}</button>
        </div>
      </div>
      <div class="module-table">
        <table>
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="全選可更新的項目" :checked="allChosen" :disabled="!fixable.length" data-testid="health-select-all" @change="toggleAll" /></th>
              <th>項目</th><th>員編</th><th>姓名</th><th>門市</th><th>說明</th><th>狀態</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in visible" :key="rowKey(r)" :data-item="r.item" :data-code="r.employee_code" :class="{ muted: r.acked }">
              <td><input v-if="r.fixable && !r.acked" type="checkbox" :checked="selected.has(rowKey(r))" :aria-label="'選取 ' + r.employee_code" data-testid="health-check" @change="toggle(r)" /></td>
              <td>{{ r.item }}　{{ HEALTH_ITEM_LABELS[r.item] }}</td>
              <td>{{ r.employee_code }}</td>
              <td>{{ r.employee_name }}</td>
              <td>{{ storeLabel(r) }}</td>
              <td>
                {{ r.detail }}
                <small v-if="r.item === 'G' && r.data" class="diff">
                  不同的字：<template v-for="d in nameDiff(r.data.master_name, r.data.roster_name)" :key="d.index">第 {{ d.index + 1 }} 字「{{ d.a }}」→「{{ d.b }}」 </template>
                </small>
                <small v-if="['C', 'E'].includes(r.item) && r.data?.masters">
                  <template v-for="m in r.data.masters" :key="m.id">［{{ m.store_code || "無門市" }}{{ m.is_active === false ? "，停用" : "" }}{{ m.employment_status ? "，" + m.employment_status : "" }}］</template>
                </small>
                <small v-if="r.item === 'C'">「去處理」只會開啟員工名冊裡的代表那一筆；另一筆請到員工編輯停用或改為離職。</small>
                <small v-if="['H', 'I', 'N'].includes(r.item) && !r.fixable" data-testid="health-fix-hint">{{ fixHint(r, isLatest) }}</small>
                <small v-if="r.item === 'S' && r.data?.reasons" data-testid="health-s-reasons">原因：{{ r.data.reasons.map((x: string) => S_REASON_LABELS[x] || x).join("、") }}</small>
                <small v-if="r.item === 'H' && r.data?.source" class="basis">依據：{{ basisText(r) }}</small>
              </td>
              <td>
                <span v-if="r.acked" class="tag" :title="r.ack?.reason">已標記</span>
                <span v-else-if="r.ack_changed" class="tag warn">內容已變更，恢復提醒</span>
                <small v-if="r.ack?.reason" class="reason">原因：{{ r.ack.reason }}<template v-if="r.ack.created_by_name">（{{ r.ack.created_by_name }}）</template></small>
              </td>
              <td>
                <div class="actions">
                  <button type="button" data-testid="health-handle" @click="goHandle(r)">去處理</button>
                  <small v-if="r.item === 'S'" class="basis" data-testid="health-s-hint">請到月度名單修正</small>
                  <button v-if="!r.acked" type="button" data-testid="health-ack" @click="openAck(r)">不再提醒</button>
                  <button v-else type="button" data-testid="health-unack" :disabled="unackBusy" @click="unack(r)">取消標記</button>
                </div>
              </td>
            </tr>
            <tr v-if="!visible.length"><td colspan="8">沒有符合條件的項目。</td></tr>
          </tbody>
        </table>
      </div>
    </template>
    <Modal v-if="ackRow" title="不再提醒" :busy="ackBusy" @cancel="ackRow = null">
      <p>{{ ackRow.employee_code }} {{ ackRow.employee_name }}：{{ itemLabel(ackRow.item) }}</p>
      <p class="muted">{{ ackRow.detail }}。這一筆的比對內容之後如果改變，會自動恢復提醒。</p>
      <label>原因（必填）<textarea v-model="ackReason" rows="3" maxlength="500" aria-label="不再提醒的原因" data-testid="health-ack-reason" /></label>
      <p v-if="ackError" class="notice error" role="alert">{{ ackError }}</p>
      <div class="dialog-actions">
        <button type="button" :disabled="ackBusy" @click="ackRow = null">取消</button>
        <button type="button" class="primary" data-testid="health-ack-submit" :disabled="ackBusy" @click="submitAck">確認標記</button>
      </div>
    </Modal>
    <Modal v-if="fixConfirm" :title="fixConfirm === 'movement' ? '依異動更新主檔' : '依名單更新主檔'" :busy="fixBusy" @cancel="fixConfirm = ''">
      <p v-if="fixConfirm === 'movement'">依人員異動（職位以基準日 {{ data?.cutoff_date }} 為準）更新下列 {{ confirmRows.length }} 位在職主檔的職位、最近升職日與新人階段。同一員編在其他門市的在職主檔列也會一併同步（逐欄記錄在更新紀錄）。更新前會再重算一次，異動資料或主檔值已經改變的會跳過、不覆蓋。</p>
      <p v-else>以{{ rosterMonthsText }}已確認的名單為準，更新下列 {{ confirmRows.length }} 位同店在職主檔。更新前會再比對一次，主檔值已被改過的會跳過、不覆蓋。</p>
      <ul class="fix-list" data-testid="health-fix-list">
        <li v-for="r in confirmRows" :key="rowKey(r)">{{ r.employee_code }} {{ r.employee_name }}（{{ storeLabel(r) }}）　{{ fixLabel(r) }}<small v-if="fixConfirm === 'movement'" class="basis">{{ movementSourceText(r.data) }}</small></li>
      </ul>
      <div class="dialog-actions">
        <button type="button" :disabled="fixBusy" @click="fixConfirm = ''">取消</button>
        <button type="button" class="primary" data-testid="health-fix-confirm" :disabled="fixBusy" @click="runFix">{{ fixBusy ? "更新中…" : "確認更新" }}</button>
      </div>
    </Modal>
    <Modal v-if="fixResult" title="更新結果" @cancel="fixResult = null">
      <p data-testid="health-fix-summary">已更新 {{ fixResult.updated }} 筆，跳過 {{ fixResult.skipped }} 筆。</p>
      <ul v-if="fixResult.skipped" class="fix-list">
        <li v-for="x in fixResult.results.filter((y: any) => y.status === 'skipped')" :key="x.master_id + x.item">{{ x.employee_code }}：{{ FIX_SKIP_LABELS[x.reason] || x.reason }}</li>
      </ul>
      <div class="dialog-actions"><button type="button" class="primary" @click="fixResult = null">關閉</button></div>
    </Modal>
  </section>
</template>
<style scoped>
.health{margin-top:20px}.health-filters{display:flex;gap:12px 16px;margin:12px 0;align-items:end;flex-wrap:wrap}.health-filters>label:not(.check){min-width:180px}.health-filters>label:nth-child(3){min-width:280px}.health-filters select{width:100%}.health-filters .check{display:flex;align-items:center;gap:6px}.health-filters .check input{width:auto}
.health-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px;margin:12px 0}
.health-card{display:grid;gap:2px;text-align:left;padding:10px 12px;border:1px solid var(--line);background:var(--surface);cursor:pointer}.health-card strong{font-size:24px;font-variant-numeric:tabular-nums}.health-card span{font-size:13px;white-space:normal;overflow-wrap:anywhere}.health-card small{color:var(--muted)}
.health-card.active{border-color:var(--primary,#2563eb);box-shadow:inset 0 0 0 1px var(--primary,#2563eb)}.health-card.zero strong{color:var(--muted)}
.export-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}.actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.module-table th:first-child,.module-table td:first-child{width:44px;text-align:center}.module-table input[type=checkbox]{width:18px;height:18px;min-height:18px;padding:0;margin:0}td small{display:block;color:var(--muted)}.tag{display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;background:var(--line);color:var(--muted)}.tag.warn{background:#fde8c8;color:#7a4a05}
.notice.warn{background:#fde8c8;color:#7a4a05}.fix-list{max-height:50vh;overflow:auto;padding-left:18px}.fix-list li{margin:4px 0}textarea{width:100%}label{display:grid;gap:8px}
</style>
