<script setup lang="ts">
// 匯入：總部年度目標 JSON、督導預算 Excel（可多檔）。
// 瀏覽器端解析，預覽問題清單；有「阻擋」問題未解決（例如門市對不到）就不能送出。只上傳解析後的數字，不存原檔。
import { computed, markRaw, reactive, ref, watch } from "vue";
import { loadXlsx } from "../../lib/xlsx";
import { hqStoreToMonths, parseHqJson } from "../../../../lib/workspace/supervisor-pnl/hq-json-parse";
import { parseSupervisorWorkbook } from "../../../../lib/workspace/supervisor-pnl/excel-parse";
import { applyStoreMatching, findMissingInFile, matchStore, resolveDuplicateStores } from "../../../../lib/workspace/supervisor-pnl/store-match";
import type { HqJsonStore, Issue, ParsedHqJson, ParsedSupFile, StoreRef } from "../../../../lib/workspace/supervisor-pnl/types";
import { pnlApi, pnlErrorText, type PnlStoreOption } from "../../lib/supervisor-pnl-api";
import { issueLabel } from "../../lib/supervisor-pnl-view";

const props = defineProps<{
  year: number;
  stores: PnlStoreOption[];
  aliases: Record<string, string>;
  locked: boolean;
}>();
const emit = defineEmits<{ done: [message: string] }>();

const aliasMap = reactive<Record<string, string>>({ ...props.aliases });
watch(() => props.aliases, (a) => Object.assign(aliasMap, a));
const refs = computed<StoreRef[]>(() =>
  props.stores.map((s) => ({ id: s.id, shortName: s.shortName, storeName: s.name ?? null, storeCode: s.code })),
);
const sortedStores = computed(() => [...props.stores].sort((a, b) => (a.code ?? "").localeCompare(b.code ?? "") || a.shortName.localeCompare(b.shortName, "zh-Hant-TW")));
const owners = computed(() => Object.fromEntries(props.stores.map((s) => [s.id, s.supervisorName ?? null])));

const error = ref("");
const busy = ref(false);

/* 指定未對應門市（寫入別名表，下次自動對應） */
async function assign(rawName: string, storeId: string) {
  if (!storeId) return;
  busy.value = true;
  error.value = "";
  try {
    await pnlApi.alias(rawName.trim(), storeId);
    aliasMap[rawName.trim()] = storeId;
    rematchAll();
  } catch (e) {
    error.value = pnlErrorText(e);
  } finally {
    busy.value = false;
  }
}

/* ---------------- 總部 JSON ---------------- */
interface HqState {
  fileName: string;
  parsed: ParsedHqJson;
  matches: Array<{ store: HqJsonStore; storeId: string | null }>;
  issues: Issue[];
  sent: string;
}
const hq = ref<HqState | null>(null);
const hqInput = ref<HTMLInputElement>();

function rebuildHq() {
  const h = hq.value;
  if (!h) return;
  h.matches = h.parsed.stores.map((s) => ({ store: s, storeId: matchStore(s.name, refs.value, aliasMap).storeId }));
  const issues: Issue[] = [...h.parsed.issues];
  if (h.parsed.year != null && h.parsed.year !== props.year)
    issues.push({ code: "HQ_YEAR_MISMATCH", level: "block", sheet: null, cell: null, store: null, month: null, message: `檔案的目標年度是 ${h.parsed.year}，與目前選的 ${props.year} 年度不同` });
  for (const m of h.matches)
    if (!m.storeId) issues.push({ code: "STORE_UNMAPPED", level: "block", sheet: null, cell: null, store: m.store.name, month: null, message: `門市「${m.store.name}」對不到系統門市，請在下方指定` });
  const seen = new Map<string, string>();
  for (const m of h.matches) {
    if (!m.storeId) continue;
    const prev = seen.get(m.storeId);
    if (prev) issues.push({ code: "STORE_DUPLICATE", level: "block", sheet: null, cell: null, store: m.store.name, month: null, message: `「${prev}」與「${m.store.name}」對到同一家門市` });
    else seen.set(m.storeId, m.store.name);
  }
  if (h.matches.length * 12 > 1000)
    issues.push({ code: "HQ_TOO_MANY", level: "block", sheet: null, cell: null, store: null, month: null, message: "門市數超過一次可匯入的上限（1000 列）" });
  h.issues = issues;
}

async function pickJson(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  error.value = "";
  try {
    const parsed = parseHqJson(JSON.parse(await file.text()));
    hq.value = { fileName: file.name, parsed, matches: [], issues: [], sent: "" };
    rebuildHq();
  } catch {
    hq.value = null;
    error.value = "這個檔案不是有效的 JSON，請選年度目標設定網頁匯出的檔案";
  }
  input.value = "";
}
const hqBlocks = computed(() => (hq.value?.issues ?? []).filter((i) => i.level === "block").length);
const hqUnmapped = computed(() => (hq.value?.matches ?? []).filter((m) => !m.storeId));
async function sendHq() {
  const h = hq.value;
  if (!h || hqBlocks.value || busy.value || props.locked) return;
  const rows = h.matches.flatMap((m) =>
    hqStoreToMonths(m.store, props.year).map((hqm, i) => ({ store_id: m.storeId as string, month: i + 1, hq: hqm })),
  );
  busy.value = true;
  error.value = "";
  try {
    await pnlApi.importHq({
      year: props.year,
      file: { file_name: h.fileName, export_date: h.parsed.exportDate, summary: { stores: h.matches.length, issues: h.issues.length } },
      rows,
    });
    h.sent = `已匯入 ${h.matches.length} 家門市的總部目標`;
    emit("done", h.sent);
  } catch (e) {
    error.value = pnlErrorText(e);
  } finally {
    busy.value = false;
  }
}

/* ---------------- 督導 Excel ---------------- */
interface SupEntry {
  id: number;
  fileName: string;
  label: string;
  base: ParsedSupFile | null;
  parsed: ParsedSupFile | null;
  error: string;
  sent: string;
  sending: boolean;
}
let seq = 0;
const entries = ref<SupEntry[]>([]);
const supInput = ref<HTMLInputElement>();

function rematchAll() {
  rebuildHq();
  const live = entries.value.filter((e) => e.base);
  const clones = live.map((e) => {
    const c = structuredClone(e.base as ParsedSupFile);
    c.supervisorLabel = e.label.trim() || null;
    applyStoreMatching(c, refs.value, aliasMap);
    return c;
  });
  resolveDuplicateStores(clones, owners.value);
  live.forEach((e, i) => {
    const c = clones[i];
    const expected = props.stores.filter((s) => s.supervisorName && s.supervisorName === c.supervisorLabel);
    if (expected.length) c.issues.push(...findMissingInFile(c, refs.value.filter((r) => expected.some((s) => s.id === r.id))));
    e.parsed = c;
  });
}

async function pickExcel(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []).filter((f) => !f.name.startsWith("~$"));
  if (!files.length) return;
  error.value = "";
  const X = await loadXlsx();
  for (const f of files) {
    const entry: SupEntry = { id: ++seq, fileName: f.name, label: "", base: null, parsed: null, error: "", sent: "", sending: false };
    try {
      const wb = X.read(await f.arrayBuffer(), { type: "array", cellFormula: true });
      const base = parseSupervisorWorkbook(wb, { year: props.year, fileName: f.name });
      entry.base = markRaw(base);
      entry.label = base.supervisorLabel ?? "";
    } catch {
      entry.error = "讀不到這個 Excel 檔（可能不是 .xlsx 或檔案損毀）";
    }
    entries.value.push(entry);
  }
  rematchAll();
  input.value = "";
}
function removeEntry(id: number) {
  entries.value = entries.value.filter((e) => e.id !== id);
  rematchAll();
}
const blocksOf = (e: SupEntry) => (e.parsed?.issues ?? []).filter((i) => i.level === "block").length;
const canSend = (e: SupEntry) => !!e.parsed && !!e.label.trim() && e.parsed.stores.length > 0 && blocksOf(e) === 0 && !e.sending && !e.sent && !props.locked && !busy.value;
const unmappedOf = (e: SupEntry) => [...new Set((e.parsed?.issues ?? []).filter((i) => i.code === "STORE_UNMAPPED").map((i) => i.store ?? ""))].filter(Boolean);

async function sendEntry(e: SupEntry) {
  if (!canSend(e) || !e.parsed) return;
  const rows = e.parsed.stores
    .filter((s) => s.matchedStoreId)
    .flatMap((s) => Object.entries(s.months).map(([m, sup]) => ({ store_id: s.matchedStoreId as string, month: Number(m), sup })));
  e.sending = true;
  error.value = "";
  try {
    const res = await pnlApi.importSup({
      year: props.year,
      label: e.label.trim(),
      file: { file_name: e.fileName, summary: { stores: e.parsed.stores.length, issues: e.parsed.issues.length } },
      rows,
    });
    e.sent = `已送出 ${e.parsed.stores.length} 家門市${res.flagged ? `；有 ${res.flagged} 格督導數字在點選後變更` : ""}`;
    emit("done", `${e.label}：${e.sent}`);
  } catch (err) {
    error.value = `${e.fileName}：${pnlErrorText(err)}`;
  } finally {
    e.sending = false;
  }
}
async function sendAll() {
  for (const e of entries.value) if (canSend(e)) await sendEntry(e);
}
const sendable = computed(() => entries.value.filter(canSend).length);

const LEVEL_TEXT = { block: "阻擋", warn: "注意", info: "提示" } as const;
const SHOW_LIMIT = 150;
function sortedIssues(list: Issue[]) {
  const order = { block: 0, warn: 1, info: 2 } as const;
  return [...list].sort((a, b) => order[a.level] - order[b.level]);
}
const count = (list: Issue[], level: Issue["level"]) => list.filter((i) => i.level === level).length;
</script>

<template>
  <section class="imp">
    <p v-if="locked" class="notice">本年度已鎖定，無法匯入。要修改請先解鎖。</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>

    <article class="card">
      <h3>1. 總部目標（年度目標設定 JSON）</h3>
      <p class="muted-note">重傳會整份取代：檔內沒有的門市月份，總部欄會清空；督導資料與點選保留。</p>
      <div class="pick-row">
        <button type="button" :disabled="locked || busy" @click="hqInput?.click()">選擇 JSON 檔</button>
        <input ref="hqInput" type="file" accept=".json,application/json" hidden @change="pickJson" />
        <span v-if="hq">{{ hq.fileName }}</span>
      </div>
      <template v-if="hq">
        <p class="sum">
          目標年度 {{ hq.parsed.year ?? "—" }}，匯出日期 {{ hq.parsed.exportDate?.slice(0, 10) ?? "—" }}，共 {{ hq.matches.length }} 家門市，
          已對應 {{ hq.matches.filter((m) => m.storeId).length }} 家。
        </p>
        <div v-for="m in hqUnmapped" :key="m.store.name" class="assign">
          <span>「{{ m.store.name }}」對不到門市：</span>
          <select :disabled="busy" @change="assign(m.store.name, ($event.target as HTMLSelectElement).value)">
            <option value="">指定為…</option>
            <option v-for="s in sortedStores" :key="s.id" :value="s.id">{{ s.code }} {{ s.shortName }}</option>
          </select>
        </div>
        <details v-if="hq.issues.length" :open="hqBlocks > 0">
          <summary>問題清單（阻擋 {{ count(hq.issues, "block") }}、注意 {{ count(hq.issues, "warn") }}、提示 {{ count(hq.issues, "info") }}）</summary>
          <ul class="issues">
            <li v-for="(i, k) in sortedIssues(hq.issues).slice(0, SHOW_LIMIT)" :key="k" :class="i.level">
              <b>{{ LEVEL_TEXT[i.level] }}</b> {{ issueLabel(i.code) }}：{{ i.message }}
            </li>
          </ul>
        </details>
        <div class="send-row">
          <button type="button" class="primary" :disabled="!!hqBlocks || busy || locked || !!hq.sent" @click="sendHq">
            {{ busy ? "送出中…" : "送出總部目標" }}
          </button>
          <span v-if="hqBlocks" class="warn-text">有 {{ hqBlocks }} 個阻擋問題，解決後才能送出</span>
          <span v-if="hq.sent" class="ok-text">{{ hq.sent }}</span>
        </div>
      </template>
    </article>

    <article class="card">
      <h3>2. 督導預算（管報 Excel，可一次選多份）</h3>
      <p class="muted-note">
        只認工作表「{{ year }}MM管報」。重交會覆蓋該督導檔內門市的督導資料；已點選的格子不動，但被選為督導的格子數字變了會標「督導數字已變更」。
      </p>
      <div class="pick-row">
        <button type="button" :disabled="locked || busy" @click="supInput?.click()">選擇督導 Excel</button>
        <input ref="supInput" type="file" accept=".xlsx,.xlsm,.xls" multiple hidden @change="pickExcel" />
        <button v-if="entries.length > 1" type="button" class="primary" :disabled="!sendable || busy" @click="sendAll">
          送出全部可送出的檔案（{{ sendable }}）
        </button>
      </div>

      <div v-for="e in entries" :key="e.id" class="file">
        <header>
          <strong>{{ e.fileName }}</strong>
          <button type="button" class="small" :disabled="e.sending" @click="removeEntry(e.id)">移除</button>
        </header>
        <p v-if="e.error" class="notice error">{{ e.error }}</p>
        <template v-else-if="e.parsed">
          <div class="meta">
            <label>督導名稱<input v-model="e.label" :disabled="!!e.sent" @change="rematchAll" /></label>
            <span>讀到 {{ e.parsed.stores.length }} 家門市</span>
            <span :class="blocksOf(e) ? 'warn-text' : 'ok-text'">
              阻擋 {{ blocksOf(e) }}、注意 {{ count(e.parsed.issues, "warn") }}、提示 {{ count(e.parsed.issues, "info") }}
            </span>
          </div>
          <div v-for="raw in unmappedOf(e)" :key="raw" class="assign">
            <span>「{{ raw }}」對不到門市：</span>
            <select :disabled="busy" @change="assign(raw, ($event.target as HTMLSelectElement).value)">
              <option value="">指定為…</option>
              <option v-for="s in sortedStores" :key="s.id" :value="s.id">{{ s.code }} {{ s.shortName }}</option>
            </select>
          </div>
          <details v-if="e.parsed.issues.length" :open="blocksOf(e) > 0">
            <summary>問題清單（{{ e.parsed.issues.length }} 筆）</summary>
            <div class="tbl-wrap">
              <table class="iss">
                <thead>
                  <tr><th>等級</th><th>類型</th><th>位置</th><th>說明</th></tr>
                </thead>
                <tbody>
                  <tr v-for="(i, k) in sortedIssues(e.parsed.issues).slice(0, SHOW_LIMIT)" :key="k" :class="i.level">
                    <td>{{ LEVEL_TEXT[i.level] }}</td>
                    <td>{{ issueLabel(i.code) }}</td>
                    <td>{{ [i.store, i.month ? `${i.month}月` : "", i.cell].filter(Boolean).join(" ") }}</td>
                    <td class="msg">{{ i.message }}</td>
                  </tr>
                </tbody>
              </table>
              <p v-if="e.parsed.issues.length > SHOW_LIMIT" class="muted-note">只列前 {{ SHOW_LIMIT }} 筆（阻擋優先），其餘 {{ e.parsed.issues.length - SHOW_LIMIT }} 筆略。</p>
            </div>
          </details>
          <div class="send-row">
            <button type="button" class="primary" :disabled="!canSend(e)" @click="sendEntry(e)">
              {{ e.sending ? "送出中…" : "送出這份" }}
            </button>
            <span v-if="!e.label.trim()" class="warn-text">請填督導名稱</span>
            <span v-else-if="blocksOf(e)" class="warn-text">有阻擋問題未解決，不能送出</span>
            <span v-else-if="!e.parsed.stores.length" class="warn-text">沒有可匯入的門市</span>
            <span v-if="e.sent" class="ok-text">{{ e.sent }}</span>
          </div>
        </template>
      </div>
      <p v-if="entries.length" class="muted-note">送出後回到「損益表」分頁即可看到結果。</p>
    </article>
  </section>
</template>

<style scoped>
.imp {
  display: grid;
  gap: 14px;
  max-width: 1100px;
}
.card {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 12px 16px;
  background: var(--surface);
}
h3 {
  margin: 0 0 6px;
  font-size: 16px;
}
.muted-note {
  color: var(--muted);
  font-size: 13px;
  margin: 4px 0 8px;
}
.pick-row,
.send-row,
.assign,
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  margin: 8px 0;
}
.meta label {
  display: flex;
  gap: 6px;
  align-items: center;
}
.meta input {
  width: 130px;
}
.file {
  border-top: 1px solid var(--line);
  margin-top: 10px;
  padding-top: 8px;
}
.file header {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
}
.small {
  min-height: 30px;
  padding: 4px 10px;
}
.warn-text {
  color: var(--danger);
  font-weight: 600;
}
.ok-text {
  color: var(--primary);
  font-weight: 600;
}
.issues {
  margin: 6px 0;
  padding-left: 20px;
}
.issues li.block,
.iss tr.block td {
  color: var(--danger);
}
.tbl-wrap {
  overflow: auto;
  max-height: 320px;
  border: 1px solid var(--line);
  border-radius: 6px;
  margin: 6px 0;
}
.iss {
  border-collapse: collapse;
  width: 100%;
  font-size: 13px;
}
.iss th,
.iss td {
  padding: 4px 8px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}
.iss thead th {
  position: sticky;
  top: 0;
  background: var(--soft);
}
.iss td.msg {
  white-space: normal;
  min-width: 260px;
}
</style>
