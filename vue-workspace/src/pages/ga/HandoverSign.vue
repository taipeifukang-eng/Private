<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { api } from "../../api";
import GaShell from "../../components/ga/GaShell.vue";
import HandoverStatusBadge from "../../components/ga/HandoverStatusBadge.vue";
import SignatureInput from "../../components/SignatureInput.vue";
import { useGaGuard } from "../../lib/ga";
import { formatDateTime } from "../../lib/ga-transfers";
import { HANDOVER_PARTY_LABEL, itemSpec, type HandoverDetail } from "../../lib/ga-handovers";
import type { WorkTab } from "../../stores";

// 店長點收簽名（手機優先，單上 QR 開啟）：逐項點收「無誤」或「有差異（要寫說明）」，全部點完後電子簽名。
// 只有單上的交出店長與接收店長能操作自己那一欄；簽名後不能再改。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const id = computed(() => props.tab.recordId || "");
type Mark = { status: "OK" | "DIFF" | null; note: string };
const d = ref<HandoverDetail | null>(null);
const marks = reactive<Record<string, Mark>>({});
const signature = ref("");
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const done = ref(false);

async function load() {
  loading.value = true;
  error.value = "";
  try {
    d.value = (await api<{ data: HandoverDetail }>(`general-affairs/handovers/${id.value}`)).data;
    props.tab.title = d.value.store_name ? `簽收：${d.value.store_name}` : props.tab.title;
    for (const i of d.value.items) {
      const s = d.value.party === "OUT" ? i.out_status : i.in_status;
      const n = d.value.party === "OUT" ? i.out_note : i.in_note;
      marks[i.id] = marks[i.id] ?? { status: s === "PENDING" ? null : s, note: n || "" };
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(() => { if (allowed.value && id.value) load(); else loading.value = false; });

const partyLabel = computed(() => (d.value?.party ? HANDOVER_PARTY_LABEL[d.value.party] : ""));
const pending = computed(() => (d.value?.items || []).filter((i) => !marks[i.id]?.status).length);
const diffs = computed(() => (d.value?.items || []).filter((i) => marks[i.id]?.status === "DIFF").length);
const missingNote = computed(() => (d.value?.items || []).filter((i) => marks[i.id]?.status === "DIFF" && !marks[i.id].note.trim()).length);
const canSubmit = computed(() => !!d.value?.canSign && !pending.value && !missingNote.value && !!signature.value && !busy.value);
const hint = computed(() => {
  if (pending.value) return `還有 ${pending.value} 項沒有點收`;
  if (missingNote.value) return `有 ${missingNote.value} 項標了「有差異」但沒寫說明`;
  if (!signature.value) return "請在下方簽名";
  return "";
});
function allOk() {
  for (const i of d.value?.items || []) if (!marks[i.id]?.status) marks[i.id] = { status: "OK", note: "" };
}
function setMark(itemId: string, status: "OK" | "DIFF") {
  const m = marks[itemId] ?? (marks[itemId] = { status: null, note: "" });
  m.status = status;
  if (status === "OK") m.note = "";
}

async function submit() {
  if (!canSubmit.value || !d.value) return;
  busy.value = true;
  error.value = "";
  try {
    const checks = d.value.items.map((i) => ({ item_id: i.id, status: marks[i.id].status, note: marks[i.id].status === "DIFF" ? marks[i.id].note.trim() : null }));
    await api(`general-affairs/handovers/${d.value.id}/check`, { method: "POST", body: JSON.stringify({ checks }) });
    await api(`general-affairs/handovers/${d.value.id}/sign`, { method: "POST", body: JSON.stringify({ signature: signature.value }) });
    done.value = true;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
    if ((e as { status?: number }).status === 409) await load();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 交接作業</p>
      <h1>店長點收簽名</h1>
      <p v-if="d" class="muted">{{ d.handover_no }} · {{ d.store_name }}</p>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '交接作業', '點收簽名']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限（需要「店長交接點收簽名」權限）。</p>
    <template v-else>
      <p v-if="loading && !d" class="muted" role="status">載入中…</p>
      <p v-if="error" class="notice error" role="alert" data-testid="sign-error">{{ error }}</p>
      <template v-if="d">
        <section class="card top">
          <div class="row"><HandoverStatusBadge :status="d.status" /><strong>{{ d.store_name }}</strong></div>
          <p class="people">{{ d.out_name }} <span class="muted">（交出店長{{ d.out_signed_at ? "，已簽名" : "" }}）</span> → {{ d.in_name }} <span class="muted">（接收店長{{ d.in_signed_at ? "，已簽名" : "" }}）</span></p>
          <p v-if="d.party" class="notice" role="note">你是這張單的<strong>{{ partyLabel }}</strong>。請逐項核對設備，沒問題按「無誤」，有出入按「有差異」並寫下說明，最後簽名。</p>
        </section>

        <p v-if="!d.party" class="notice error" role="alert" data-testid="sign-not-party">只有這張交接單上的交出店長與接收店長可以點收簽名。你目前是以查看身分開啟。</p>
        <p v-else-if="done || (d.party === 'OUT' ? d.out_signed_at : d.in_signed_at)" class="notice success" role="status" data-testid="sign-done">
          你已完成點收簽名。{{ d.status === "WAITING_CLOSE" ? "雙方都簽完了，等總務確認結案。" : "等另一位店長簽名後，由總務結案。" }}
        </p>
        <p v-else-if="d.signProblem" class="notice" role="note">{{ d.signProblem }}</p>

        <section v-if="d.party" class="card">
          <div class="head-row">
            <h3>設備清單（{{ d.items.length }} 件）</h3>
            <button v-if="d.canCheck && pending" type="button" data-testid="sign-all-ok" @click="allOk">其餘全部標為無誤</button>
          </div>
          <p v-if="d.canCheck" class="muted" role="status">未點收 {{ pending }} 項 · 有差異 {{ diffs }} 項</p>
          <ul class="items">
            <li v-for="i in d.items" :key="i.id" class="item" :class="{ diff: marks[i.id]?.status === 'DIFF' }" data-testid="sign-item">
              <div class="name"><strong>{{ i.name }}</strong><small class="muted">{{ i.asset_code || "尚無編號" }}<template v-if="itemSpec(i)"> · {{ itemSpec(i) }}</template></small></div>
              <div v-if="d.canCheck" class="btns" role="group" :aria-label="i.name + '點收'">
                <button type="button" :class="{ on: marks[i.id]?.status === 'OK' }" :aria-pressed="marks[i.id]?.status === 'OK'" data-testid="sign-ok" @click="setMark(i.id, 'OK')">無誤</button>
                <button type="button" class="warn" :class="{ on: marks[i.id]?.status === 'DIFF' }" :aria-pressed="marks[i.id]?.status === 'DIFF'" data-testid="sign-diff" @click="setMark(i.id, 'DIFF')">有差異</button>
              </div>
              <p v-else class="muted ro">{{ (d.party === "OUT" ? i.out_status : i.in_status) === "DIFF" ? "有差異：" + ((d.party === "OUT" ? i.out_note : i.in_note) || "") : (d.party === "OUT" ? i.out_status : i.in_status) === "OK" ? "無誤" : "未點收" }}</p>
              <input v-if="d.canCheck && marks[i.id]?.status === 'DIFF'" v-model="marks[i.id].note" maxlength="300" placeholder="寫下差異（例如：螢幕破裂、少一個）" :aria-label="i.name + '差異說明'" data-testid="sign-note" />
            </li>
            <li v-if="!d.items.length" class="muted">這間門市目前沒有設備紀錄，直接簽名即可。</li>
          </ul>
        </section>

        <section v-if="d.canSign" class="card sign">
          <h3>電子簽名</h3>
          <SignatureInput v-model="signature" :label="`${partyLabel}簽名`" :disabled="busy" />
          <p v-if="hint" class="muted" role="status" data-testid="sign-hint">{{ hint }}</p>
          <button type="button" class="primary big" :disabled="!canSubmit" data-testid="sign-submit" @click="submit">{{ busy ? "送出中…" : "確認點收並簽名" }}</button>
          <p class="muted"><small>簽名後無法修改。簽名時間：送出當下 {{ formatDateTime(new Date().toISOString()) }}</small></p>
        </section>
      </template>
    </template>
  </GaShell>
</template>

<style scoped>
.card { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 14px; margin-bottom: 14px; display: grid; gap: 10px; min-width: 0; }
.card h3 { margin: 0; font-size: 16px; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.people { margin: 0; overflow-wrap: anywhere; }
.head-row { display: flex; justify-content: space-between; gap: 8px; align-items: center; flex-wrap: wrap; }
.items { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.item { border: 1px solid var(--line); border-radius: 8px; padding: 10px; display: grid; gap: 8px; min-width: 0; }
.item.diff { border-color: #d9534f; }
.name { display: grid; gap: 2px; overflow-wrap: anywhere; }
.btns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.btns button { min-height: 46px; font-weight: 700; }
.btns button.on { background: var(--primary); color: #fff; border-color: var(--primary); }
.btns button.warn.on { background: #c9382d; border-color: #c9382d; }
.ro { margin: 0; }
.big { min-height: 50px; width: 100%; font-weight: 700; }
input { width: 100%; min-width: 0; min-height: 44px; }
</style>
