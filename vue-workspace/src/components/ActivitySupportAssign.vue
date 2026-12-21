<script setup lang="ts">
// M5 W20 Q6：支援請求（照舊版 SupportRequestModal）。
// 列出「請求我管轄門市出人」的需求（支援門市在我的管轄門市內），讓店長指派支援人員；
// 只有持 activity.support_assign.edit（或管理員角色）的人看得到入口，實際寫入範圍由伺服器（authorizeCampaignStoreWrite）判斷。
import { computed, onMounted, ref } from "vue";
import { campaignApi } from "../campaign-api";
import CampaignStaffSearch from "./CampaignStaffSearch.vue";
import type { WorkTab } from "../stores";
import { scheduleDates, supportConflicts, normalizeActivityDates, crossSupportWarnings, type SupportAssignment, type CrossAssignment } from "../../../lib/workspace/campaign-rules";

const props = defineProps<{ campaign: any; managedStores: { id: string; store_code: string; store_name: string }[]; schedules: any[]; canAssign: boolean; tab: WorkTab }>();
const emit = defineEmits<{ changed: [] }>();
const loading = ref(true);
const error = ref("");
const message = ref("");
const requests = ref<any[]>([]);
const assigned = ref<Record<string, any[]>>({});
const editing = ref<{ req: any; rows: any[]; version: string; baseline: string; requestId: string; others: any[]; cross: CrossAssignment[]; crossCodes: string[]; crossTruncated: boolean } | null>(null);
const datesByStore = computed<Record<string, string[]>>(() => {
  const out: Record<string, string[]> = Object.fromEntries(props.schedules.map((s: any) => [s.store_id, scheduleDates(s)]));
  // 支援門市的管理者看不到請求門市的排程時，改用請求資料附帶的日期（開幕多天才有）
  for (const r of requests.value) if (!out[r.requesting_store_id]?.length && Array.isArray(r.requesting_store_dates)) out[r.requesting_store_id] = normalizeActivityDates(r.requesting_store_dates);
  return out;
});
const dateByStore = computed(() => Object.fromEntries(Object.entries(datesByStore.value).map(([id, d]) => [id, d.join("、")])));
// 開幕多天：每位支援人員要選支援哪幾天；單日活動（或只排 1 天）自動等於那一天，不顯示選項。
const multiDay = (storeId: string) => props.campaign.campaign_type === "opening" && (datesByStore.value[storeId] || []).length > 1;
const supportText = (s: any, storeId: string) => (multiDay(storeId) && s.support_dates?.length ? " · 支援日：" + s.support_dates.map((d: string) => String(d).slice(5, 10)).join("、") : "");
const storeById = computed(() => Object.fromEntries(props.managedStores.map((s) => [s.id, s])));

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const results = await Promise.all(
      props.managedStores.map((s) => campaignApi("requests", { campaign_id: props.campaign.id, supporting_store_id: s.id })),
    );
    const all: any[] = [];
    results.forEach((r, i) => all.push(...(r.data || []).map((x: any) => ({ ...x, _supporting: props.managedStores[i] }))));
    all.sort((a, b) => (datesByStore.value[a.requesting_store_id]?.[0] || "").localeCompare(datesByStore.value[b.requesting_store_id]?.[0] || ""));
    requests.value = all;
    const staff = await Promise.all(all.map((r) => campaignApi("supportStaff", { campaign_id: props.campaign.id, support_request_id: r.id })));
    assigned.value = Object.fromEntries(all.map((r, i) => [r.id, staff[i].data || []]));
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function start(req: any) {
  error.value = "";
  message.value = "";
  try {
    const r = await campaignApi("supportStaff", { campaign_id: props.campaign.id, support_request_id: req.id });
    const all = datesByStore.value[req.requesting_store_id] || [];
    const rows = (r.data || []).map((x: any) => ({ employee_code: x.employee_code, employee_name: x.employee_name, position: x.position || "", support_dates: x.support_dates?.length ? normalizeActivityDates(x.support_dates) : all.slice() }));
    // 取得本活動其他支援需求已有的指派，用來即時提醒同人同日衝突（伺服器與資料庫仍是最後把關）
    let others: any[] = [];
    if (props.campaign.campaign_type === "opening") {
      try { others = ((await campaignApi("supportStaff", { campaign_id: props.campaign.id })).data || []).filter((x: any) => x.support_request_id !== req.id); } catch { others = []; }
    }
    // 跨活動提醒：開啟編輯器時取一次（只查目前已指派的人），之後在前端比對；新增人員時再補查那一位（不是每次按鍵）。失敗就不提醒，不影響儲存。
    const cross = await fetchCross(req.id, rows.map((x: any) => x.employee_code));
    editing.value = { req, rows, version: r.version, baseline: JSON.stringify(rows), requestId: crypto.randomUUID(), others, cross: cross.rows, crossCodes: rows.map((x: any) => x.employee_code), crossTruncated: cross.truncated };
    props.tab.dirty = false;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
async function fetchCross(requestId: string, codes: string[]): Promise<{ rows: CrossAssignment[]; truncated: boolean }> {
  if (props.campaign.campaign_type !== "opening" || !codes.length) return { rows: [], truncated: false };
  try {
    const r = await campaignApi("crossWarnings", { campaign_id: props.campaign.id, scope: "support", support_request_id: requestId, employee_codes: codes.join(",") });
    return { rows: r.rows || [], truncated: !!r.truncated };
  } catch {
    return { rows: [], truncated: false };
  }
}
function touch() {
  const e = editing.value;
  if (!e) return;
  e.requestId = crypto.randomUUID();
  props.tab.dirty = JSON.stringify(e.rows) !== e.baseline;
}
function add(p: any) {
  const e = editing.value;
  if (!e || e.rows.some((x) => x.employee_code === p.employee_code)) return;
  e.rows.push({ employee_code: p.employee_code, employee_name: p.employee_name, position: p.position || p.current_position || "", support_dates: (datesByStore.value[e.req.requesting_store_id] || []).slice() });
  touch();
  if (!e.crossCodes.includes(p.employee_code)) {
    e.crossCodes.push(p.employee_code);
    void fetchCross(e.req.id, [p.employee_code]).then((c) => {
      if (editing.value !== e) return;
      e.cross.push(...c.rows);
      if (c.truncated) e.crossTruncated = true;
    });
  }
}
function toggleDay(row: any, d: string) {
  const has = row.support_dates.includes(d);
  row.support_dates = has ? row.support_dates.filter((x: string) => x !== d) : normalizeActivityDates([...row.support_dates, d]);
  touch();
}
const emptyDays = computed(() => !!editing.value && multiDay(editing.value.req.requesting_store_id) && editing.value.rows.some((r) => !r.support_dates?.length));
const conflicts = computed(() => {
  const e = editing.value;
  if (!e || props.campaign.campaign_type !== "opening") return [];
  const store = e.req.requesting_store_id;
  const mine: SupportAssignment[] = e.rows.map((r) => ({ employee_code: r.employee_code, employee_name: r.employee_name, requesting_store_id: store, dates: r.support_dates || [] }));
  const theirs: SupportAssignment[] = e.others.filter((x) => Array.isArray(x.support_dates)).map((x) => ({ employee_code: x.employee_code, employee_name: x.employee_name, requesting_store_id: x.requesting_store_id, dates: x.support_dates.map((d: string) => String(d).slice(0, 10)) }));
  return supportConflicts(mine, theirs);
});
const crossWarnings = computed(() => {
  const e = editing.value;
  if (!e || !e.cross.length) return [];
  return crossSupportWarnings(e.rows.map((r) => ({ employee_code: r.employee_code, employee_name: r.employee_name, support_dates: r.support_dates || [] })), e.cross);
});
function remove(i: number) {
  const e = editing.value;
  if (!e) return;
  e.rows.splice(i, 1);
  touch();
}
function cancel() {
  editing.value = null;
  props.tab.dirty = false;
}
async function save() {
  const e = editing.value;
  if (!e || props.tab.busy) return;
  if (emptyDays.value) { error.value = "每位支援人員至少要選 1 天支援日"; return; }
  props.tab.busy = true;
  error.value = "";
  try {
    await campaignApi("supportStaff", {}, "PUT", { campaign_id: props.campaign.id, scope: e.req.id, rows: multiDay(e.req.requesting_store_id) ? e.rows : e.rows.map(({ support_dates: _d, ...rest }) => rest), version: e.version, requestId: e.requestId });
    editing.value = null;
    props.tab.dirty = false;
    message.value = "已儲存支援指派";
    await load();
    emit("changed");
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    props.tab.busy = false;
  }
}
</script>

<template>
  <div class="support-assign" data-testid="support-assign">
    <p v-if="error" role="alert" class="notice error">{{ error }}</p>
    <p v-if="message" role="status" class="notice">{{ message }}</p>
    <p v-if="loading">讀取支援請求…</p>
    <template v-else>
      <p>共 {{ requests.length }} 項需要您管轄門市支援的請求。</p>
      <div class="module-table">
        <table>
          <thead>
            <tr><th>活動日期</th><th>前往門市</th><th>支援門市（我的管轄）</th><th>需求人數</th><th>已指派人員</th><th>備註</th><th>操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in requests" :key="r.id" :data-request="r.id">
              <td>{{ dateByStore[r.requesting_store_id] || "—" }}</td>
              <td>{{ r.requesting_store?.store_code }} {{ r.requesting_store?.store_name }}</td>
              <td>{{ (storeById[r.supporting_store_id] || r._supporting)?.store_code }} {{ (storeById[r.supporting_store_id] || r._supporting)?.store_name }}</td>
              <td>{{ r.requested_count }}</td>
              <td>
                <span v-for="s in assigned[r.id] || []" :key="s.id || s.employee_code" class="staff">{{ s.employee_code }} {{ s.employee_name }} {{ s.position }}{{ supportText(s, r.requesting_store_id) }}</span>
                <span v-if="!(assigned[r.id] || []).length">尚未指派</span>
              </td>
              <td>{{ r.notes || "—" }}</td>
              <td><button v-if="canAssign" :disabled="tab.busy" data-testid="assign-start" @click="start(r)">指派人員</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!requests.length">目前沒有需要您管轄門市支援的請求。</p>
    </template>

    <section v-if="editing" class="editor" aria-label="指派支援人員">
      <h4>指派支援人員：{{ editing.req.requesting_store?.store_name }}（需求 {{ editing.req.requested_count }} 人）</h4>
      <CampaignStaffSearch :disabled="tab.busy" @select="add" />
      <ul>
        <li v-for="(p, i) in editing.rows" :key="p.employee_code" data-testid="assigned-row">
          {{ p.employee_code }} {{ p.employee_name }} {{ p.position }}
          <span v-if="multiDay(editing.req.requesting_store_id)" class="days" data-testid="support-days">
            支援日：
            <label v-for="d in datesByStore[editing.req.requesting_store_id]" :key="d" class="day-check"><input type="checkbox" :checked="p.support_dates.includes(d)" :disabled="tab.busy" @change="toggleDay(p, d)" />{{ d.slice(5) }}</label>
          </span>
          <button :disabled="tab.busy" @click="remove(i)">移除</button>
        </li>
      </ul>
      <p v-if="emptyDays" role="alert" class="notice error">每位支援人員至少要選 1 天支援日。</p>
      <p v-for="c in conflicts" :key="c.employee_code + c.date" role="alert" class="notice error" data-testid="support-conflict">{{ c.employee_code }} {{ c.employee_name }} 在 {{ c.date }} 已支援其他門市，同一人同一天不能支援兩間門市。</p>
      <p v-for="w in crossWarnings" :key="w.message" role="status" class="notice" data-testid="support-cross-warning">提醒：{{ w.message }}仍可儲存。</p>
      <p v-if="editing.crossTruncated" role="status" class="notice" data-testid="support-cross-truncated">提醒資料不完整，跨活動提醒可能漏列。</p>
      <p v-if="campaign.campaign_type === 'opening'" class="hint">即時提醒只比對您看得到的其他指派，最終以儲存時的檢查為準。</p>
      <p v-if="!editing.rows.length">尚未選擇任何人員（儲存後會清空此請求的指派）。</p>
      <div class="dialog-actions">
        <button :disabled="tab.busy" @click="cancel">取消</button>
        <button class="primary" :disabled="tab.busy" data-testid="assign-save" @click="save">儲存指派</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.staff{display:block}.days{display:inline-flex;flex-wrap:wrap;gap:8px;margin:0 8px}.day-check{display:inline-flex;align-items:center;gap:4px}
.editor{border-top:1px solid var(--line,#d9ddd2);margin-top:20px;padding-top:12px}
td button{margin:3px}
</style>
