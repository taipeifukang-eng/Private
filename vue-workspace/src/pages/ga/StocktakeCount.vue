<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { Camera } from "lucide-vue-next";
import { api, ApiError } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import Modal from "../../components/Modal.vue";
import StocktakeMarkDialog from "../../components/ga/StocktakeMarkDialog.vue";
import StocktakeScanner from "../../components/ga/StocktakeScanner.vue";
import { useGaGuard, useRefreshOnActivate } from "../../lib/ga";
import { DIFF_TAG_LABEL, STOCKTAKE_ITEM_KIND_LABEL, STOCKTAKE_TYPE_LABEL, flagsText, isCounted, resultText, type Progress, type StocktakeItem, type UnitRow } from "../../lib/ga-stocktakes";
import type { WorkTab } from "../../stores";

// 掃描初盤（手機優先）：選一個盤點單位 → 掃設備 QR（或輸入設備卡號）→ 標記在／不在、狀況、保管人／地點不符、標籤脫落；
// 數量品項輸入實盤數；清冊外掃到的設備記為盤盈；全部盤完後回報本單位初盤完成。店長只看得到自己門市的單位。
// tab.recordId 是盤點計畫 id（可選，限定只看那份）；tab.payload.unitId 可直接開某個單位。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);

type MineUnit = UnitRow & { plan: { id: string; plan_no: string; name: string; base_date: string; stocktake_type: "FULL" | "SAMPLE"; status: string }; progress: Progress };
const units = ref<MineUnit[]>([]);
const current = ref<MineUnit | null>(null);
const items = ref<StocktakeItem[]>([]);
const unitInfo = ref<{ can_count: boolean; count_done_at: string | null } | null>(null);
const error = ref("");
const notice = ref("");
const loading = ref(false);

async function loadUnits() {
  if (!allowed.value) return;
  loading.value = true;
  error.value = "";
  try {
    const all = (await api<{ data: MineUnit[] }>("general-affairs/stocktakes/mine")).data;
    units.value = props.tab.recordId ? all.filter((u) => u.plan_id === props.tab.recordId) : all;
    const want = (props.tab.payload as { unitId?: string } | undefined)?.unitId;
    if (want && !current.value) {
      const u = units.value.find((x) => x.id === want);
      if (u) await openUnit(u);
    } else if (current.value) {
      const fresh = units.value.find((x) => x.id === current.value!.id);
      if (fresh) current.value = fresh;
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(loadUnits);
useRefreshOnActivate(props.tab, async () => { await loadUnits(); if (current.value) await loadItems(); });

async function loadItems() {
  const u = current.value;
  if (!u) return;
  try {
    const res = await api<{ data: StocktakeItem[]; unit: { can_count: boolean; count_done_at: string | null } }>(`general-affairs/stocktakes/${u.plan_id}/items?unitId=${u.id}`);
    items.value = res.data;
    unitInfo.value = res.unit;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
async function openUnit(u: MineUnit) {
  current.value = u;
  items.value = [];
  filter.value = "todo";
  notice.value = "";
  await loadItems();
}
function back() {
  current.value = null;
  items.value = [];
  loadUnits();
}

const filter = ref<"todo" | "done" | "all">("todo");
const search = ref("");
const counted = computed(() => items.value.filter((i) => i.item_kind !== "SURPLUS" && isCounted(i)).length);
const total = computed(() => items.value.filter((i) => i.item_kind !== "SURPLUS").length);
const pct = computed(() => (total.value ? Math.round((counted.value / total.value) * 100) : 0));
const shown = computed(() => {
  const q = search.value.trim().toLowerCase();
  return items.value.filter((i) => {
    if (filter.value === "todo" && isCounted(i)) return false;
    if (filter.value === "done" && !isCounted(i)) return false;
    if (!q) return true;
    return [i.item_name, i.asset_code, i.part_code, i.property_no, i.serial_number, i.snap_location].some((v) => String(v || "").toLowerCase().includes(q));
  });
});
const canEdit = computed(() => !!unitInfo.value?.can_count);

// ----- 標記
const marking = ref<StocktakeItem | null>(null);
function marked(updated: StocktakeItem) {
  marking.value = null;
  const i = items.value.findIndex((x) => x.id === updated.id);
  if (i >= 0) items.value[i] = updated;
  else items.value.push(updated);
  notice.value = `已記錄：${updated.item_name}`;
}

// ----- 掃描／輸入
const code = ref("");
const scanning = ref(false);
const looking = ref(false);
const outside = ref<{ equipment: { id: string; name: string; asset_code: string | null } } | null>(null);
const surplusNote = ref("");
const surplusName = ref("");
const surplusKind = ref<"equipment" | "free" | null>(null);
const surplusBusy = ref(false);
const surplusError = ref("");

async function lookup(raw: string, fromScan = false) {
  const u = current.value;
  const c = raw.trim();
  if (!u || !c) return;
  looking.value = true;
  error.value = "";
  notice.value = "";
  try {
    const res = await api<{ data: { item: StocktakeItem | null; equipment: { id: string; name: string; asset_code: string | null } } }>(`general-affairs/stocktakes/${u.plan_id}/lookup?code=${encodeURIComponent(c)}`);
    code.value = "";
    if (res.data.item) {
      if (res.data.item.unit_id !== u.id) { error.value = `${res.data.item.item_name}在這份盤點的別的單位清冊內，不是這個單位的設備，請回到該單位標記。`; return; }
      if (!canEdit.value) { error.value = "這個單位已回報初盤完成或已不在初盤階段，不能再標記。"; return; }
      marking.value = res.data.item;
    } else {
      surplusKind.value = "equipment";
      outside.value = { equipment: res.data.equipment };
      surplusNote.value = "";
      surplusError.value = "";
    }
  } catch (e) {
    const msg = (e as Error).message;
    // 掃到別的 QR（不是本系統設備標籤、已作廢、不在這份盤點範圍）時，帶上掃到的內容方便判斷
    error.value = fromScan ? `掃到的 QR（${raw.trim().slice(0, 60)}）：${msg}` : msg;
  } finally {
    looking.value = false;
  }
}
function scanned(value: string) {
  scanning.value = false;
  lookup(value, true);
}
function openFree() {
  surplusKind.value = "free";
  outside.value = null;
  surplusName.value = "";
  surplusNote.value = "";
  surplusError.value = "";
}
async function saveSurplus() {
  const u = current.value;
  if (!u) return;
  surplusBusy.value = true;
  surplusError.value = "";
  try {
    const body = surplusKind.value === "equipment" ? { unit_id: u.id, equipment_id: outside.value!.equipment.id, note: surplusNote.value } : { unit_id: u.id, name: surplusName.value, note: surplusNote.value };
    const res = await api<{ data: StocktakeItem }>(`general-affairs/stocktakes/${u.plan_id}/surplus`, { method: "POST", body: JSON.stringify(body) });
    items.value.push(res.data);
    notice.value = `已記為盤盈：${res.data.item_name}`;
    surplusKind.value = null;
    outside.value = null;
  } catch (e) {
    surplusError.value = (e as Error).message;
  } finally {
    surplusBusy.value = false;
  }
}

// ----- 回報完成
const finishing = ref(false);
const finishError = ref("");
const finishBusy = ref(false);
const needForce = ref(false);
const force = ref(false);
async function finish() {
  const u = current.value;
  if (!u) return;
  finishBusy.value = true;
  finishError.value = "";
  try {
    await api(`general-affairs/stocktakes/units/${u.id}/done`, { method: "POST", body: JSON.stringify({ done: true, force: force.value }) });
    finishing.value = false;
    notice.value = "已回報本單位初盤完成";
    await loadUnits();
    await loadItems();
  } catch (e) {
    const err = e as ApiError;
    finishError.value = err.message;
    needForce.value = err.data?.code === "UNCOUNTED_ITEMS";
  } finally {
    finishBusy.value = false;
  }
}
watch(finishing, (v) => { if (v) { finishError.value = ""; needForce.value = false; force.value = false; } });
const pctOf = (p: Progress) => (p.total ? Math.round((p.counted / p.total) * 100) : 0);
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 盤點作業</p>
      <h1>掃描初盤</h1>
      <p class="muted">用手機掃設備標籤上的 QR Code，逐件核對「在不在」、狀況、保管人與地點；數量品項輸入實盤數。</p>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '盤點作業', '掃描初盤']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <template v-else>
      <p v-if="error" class="notice error" role="alert" data-testid="count-error">{{ error }}</p>
      <p v-if="notice" class="notice success" role="status" data-testid="count-notice">{{ notice }}</p>

      <!-- 單位清單 -->
      <template v-if="!current">
        <p v-if="loading" class="muted" role="status">載入中…</p>
        <ul class="units" aria-label="可初盤的單位">
          <li v-for="u in units" :key="u.id" class="unit" data-testid="count-unit">
            <div class="head"><strong>{{ u.label }}</strong><span v-if="u.count_done_at" class="tag st-done">已回報完成</span></div>
            <p class="line muted">{{ u.plan.name }} · {{ u.plan.plan_no }} · 基準日 {{ u.plan.base_date }} · {{ STOCKTAKE_TYPE_LABEL[u.plan.stocktake_type] }}</p>
            <div class="bar" role="progressbar" :aria-valuenow="pctOf(u.progress)" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: pctOf(u.progress) + '%' }"></span></div>
            <p class="line">已盤 {{ u.progress.counted }} / {{ u.progress.total }}</p>
            <button type="button" class="primary big" data-testid="count-open" @click="openUnit(u)">{{ u.count_done_at ? "查看" : "開始初盤" }}</button>
          </li>
          <li v-if="!units.length && !loading" class="empty" data-testid="count-empty">目前沒有需要你初盤的單位。盤點計畫建立後，各單位店長會在這裡看到自己門市的清冊。</li>
        </ul>
      </template>

      <!-- 單位清冊 -->
      <template v-else>
        <div class="bar-top">
          <button type="button" @click="back">← 回單位清單</button>
          <strong class="grow">{{ current.label }}</strong>
        </div>
        <p class="muted line">{{ current.plan.name }} · {{ current.plan.plan_no }}</p>
        <div class="bar" role="progressbar" :aria-valuenow="pct" aria-valuemin="0" aria-valuemax="100" aria-label="初盤進度"><span :style="{ width: pct + '%' }"></span></div>
        <p class="line" data-testid="count-progress">已盤 {{ counted }} / {{ total }}（{{ pct }}%）<template v-if="unitInfo?.count_done_at"> · 已回報完成</template></p>

        <section v-if="canEdit" class="scan">
          <form class="scan-row" @submit.prevent="lookup(code)">
            <input v-model="code" placeholder="掃 QR 或輸入設備卡號" aria-label="設備卡號或 QR 網址" data-testid="count-code" autocomplete="off" />
            <button type="submit" class="primary" :disabled="looking || !code.trim()" data-testid="count-lookup">找設備</button>
            <button type="button" aria-label="用相機掃描" data-testid="count-camera" @click="scanning = true"><Camera :size="18" /></button>
          </form>
          <div class="ops"><button type="button" data-testid="count-free-surplus" @click="openFree">清冊外的物品（記為盤盈）</button></div>
        </section>
        <p v-else-if="unitInfo" class="notice warn" role="status">這個單位目前不能修改初盤結果（已回報完成，或盤點已進入複盤）。</p>

        <div class="tabs" role="tablist" aria-label="清冊篩選">
          <button type="button" role="tab" :aria-selected="filter === 'todo'" :class="{ on: filter === 'todo' }" @click="filter = 'todo'">未盤 {{ total - counted }}</button>
          <button type="button" role="tab" :aria-selected="filter === 'done'" :class="{ on: filter === 'done' }" @click="filter = 'done'">已盤 {{ items.length - (total - counted) }}</button>
          <button type="button" role="tab" :aria-selected="filter === 'all'" :class="{ on: filter === 'all' }" @click="filter = 'all'">全部</button>
        </div>
        <input v-model="search" type="search" class="search" placeholder="搜尋名稱、編號、位置" aria-label="搜尋清冊" />
        <ul class="items" aria-label="盤點清冊">
          <li v-for="i in shown" :key="i.id" class="item" data-testid="count-item">
            <div class="head">
              <strong>{{ i.item_name }}</strong>
              <span v-if="isCounted(i)" class="tag" :class="i.count_result === 'ABSENT' ? 'st-absent' : 'st-done'">{{ resultText(i) }}</span>
              <span v-else class="tag">未盤</span>
            </div>
            <p class="line muted">{{ STOCKTAKE_ITEM_KIND_LABEL[i.item_kind] }} · {{ i.asset_code || i.part_code || "無編號" }}<template v-if="i.brand_model"> · {{ i.brand_model }}</template></p>
            <p v-if="i.snap_location" class="line">位置：{{ i.snap_location }}</p>
            <p v-if="i.item_kind === 'QUANTITY'" class="line">帳面：{{ i.system_qty }} {{ i.base_unit }}</p>
            <p v-if="flagsText(i)" class="line flags">{{ flagsText(i) }}</p>
            <p v-if="i.tags.length && isCounted(i)" class="line"><span v-for="t in i.tags" :key="t" class="tag tg">{{ DIFF_TAG_LABEL[t] }}</span></p>
            <button v-if="canEdit" type="button" class="big" :class="{ primary: !isCounted(i) }" data-testid="count-mark" @click="marking = i">{{ isCounted(i) ? "修改" : "標記" }}</button>
          </li>
          <li v-if="!shown.length" class="empty">{{ filter === "todo" ? "全部都盤過了" : "沒有符合的項目" }}</li>
        </ul>
        <div v-if="canEdit" class="finish"><button type="button" class="primary big" data-testid="count-finish" @click="finishing = true">回報本單位初盤完成</button></div>
      </template>

      <StocktakeMarkDialog v-if="marking" :item="marking" @close="marking = null" @saved="marked" />
      <StocktakeScanner v-if="scanning" @close="scanning = false" @scan="scanned" />

      <Modal v-if="surplusKind" title="記為盤盈（清冊外）" :busy="surplusBusy" @cancel="surplusKind = null">
        <p v-if="surplusKind === 'equipment' && outside" class="info"><b>{{ outside.equipment.name }}</b>（{{ outside.equipment.asset_code || "尚無編號" }}）不在這份盤點的清冊內。確定它現在在你這裡，就記為盤盈，核准時由總務處理。</p>
        <label v-else class="field">物品名稱（必填）<input v-model="surplusName" maxlength="100" data-testid="surplus-name" /></label>
        <p v-if="surplusError" class="notice error" role="alert">{{ surplusError }}</p>
        <label class="field">備註（選填）<textarea v-model="surplusNote" rows="2" maxlength="300" /></label>
        <div class="dialog-actions">
          <button type="button" :disabled="surplusBusy" @click="surplusKind = null">取消</button>
          <button type="button" class="primary" :disabled="surplusBusy" data-testid="surplus-save" @click="saveSurplus">{{ surplusBusy ? "儲存中…" : "記為盤盈" }}</button>
        </div>
      </Modal>

      <Modal v-if="finishing" title="回報本單位初盤完成" :busy="finishBusy" @cancel="finishing = false">
        <p class="muted">回報後這個單位不能再修改初盤結果，總務會接著複盤。每一項都要盤過才能回報。</p>
        <p v-if="finishError" class="notice error" role="alert" data-testid="finish-error">{{ finishError }}</p>
        <label v-if="needForce" class="check"><input v-model="force" type="checkbox" /> 仍要回報（總務可略過未盤項目）</label>
        <div class="dialog-actions">
          <button type="button" :disabled="finishBusy" @click="finishing = false">取消</button>
          <button type="button" class="primary" :disabled="finishBusy" data-testid="finish-confirm" @click="finish">{{ finishBusy ? "處理中…" : "確定回報" }}</button>
        </div>
      </Modal>
    </template>
  </GaShell>
</template>

<style scoped>
.units, .items { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; max-width: 760px; }
.unit, .item { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 12px; display: grid; gap: 6px; min-width: 0; }
.unit p, .item p { margin: 0; }
.head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.head strong { overflow-wrap: anywhere; }
.line { overflow-wrap: anywhere; margin: 2px 0; }
.flags { color: #92400e; }
.bar { height: 8px; background: var(--soft); border-radius: 4px; overflow: hidden; max-width: 760px; }
.bar span { display: block; height: 100%; background: var(--primary); }
.bar-top { display: flex; gap: 10px; align-items: center; margin-bottom: 6px; max-width: 760px; }
.bar-top .grow { flex: 1; overflow-wrap: anywhere; }
.bar-top button { min-height: 44px; }
.scan { display: grid; gap: 8px; margin: 12px 0; max-width: 760px; }
.scan-row { display: flex; gap: 8px; }
.scan-row input { flex: 1; min-width: 0; min-height: 48px; font-size: 16px; }
.scan-row button { min-height: 48px; min-width: 48px; }
.ops { display: flex; gap: 8px; flex-wrap: wrap; }
.ops button { min-height: 44px; }
.tabs { display: flex; gap: 8px; margin: 12px 0 8px; flex-wrap: wrap; }
.tabs button { min-height: 44px; padding: 6px 14px; }
.tabs button.on { background: var(--soft); border-color: var(--primary); color: var(--primary); font-weight: 700; }
.search { width: 100%; max-width: 760px; margin-bottom: 10px; min-height: 44px; }
.big { min-height: 48px; width: 100%; font-weight: 700; }
.finish { margin: 16px 0; max-width: 760px; }
.empty { text-align: center; color: var(--muted); padding: 24px; border: 1px dashed var(--line); border-radius: 10px; }
.st-done { background: #dcfce7; color: #166534; }
.st-absent { background: #fee2e2; color: #991b1b; }
.tg { background: #fef3c7; color: #92400e; margin-right: 4px; }
.field { display: grid; gap: 6px; margin: 12px 0; }
.field input, .field textarea { width: 100%; }
.check { display: flex; gap: 8px; align-items: center; min-height: 40px; }
.info { margin: 4px 0; overflow-wrap: anywhere; }
</style>
