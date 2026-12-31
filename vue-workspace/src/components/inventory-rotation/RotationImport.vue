<script setup lang="ts">
// 匯入盤點明細表：選檔與起訖時間 → 預覽 → 確認。數字一律由伺服器從檔案解析。
import { computed, ref, watch } from "vue";
import type { RotationImportPreview, RotationSession } from "../../../../lib/workspace/inventory-rotation/types";
import type { ApiError } from "../../api";
import { rotationApi, type RunWrite } from "./api";
import { fmt, keyLabel, taipeiTime } from "./view";

const props = defineProps<{ session: RotationSession; run: RunWrite; busy: boolean }>();
const emit = defineEmits<{ dirty: [boolean]; done: [warnings: string[]] }>();

const file = ref<File | null>(null);
const started = ref(taipeiTime(props.session.startedAt));
const ended = ref(taipeiTime(props.session.endedAt));
const preview = ref<RotationImportPreview | null>(null);
const working = ref(false);
const error = ref("");
watch(file, (v) => emit("dirty", !!v));
const step = computed(() => (preview.value ? 2 : 1));

function choose(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
  preview.value = null;
  error.value = "";
}
function form(extra: Record<string, string> = {}) {
  const body = new FormData();
  body.set("file", file.value!);
  for (const [k, v] of Object.entries(extra)) body.set(k, v);
  return body;
}
async function check() {
  if (!file.value) return void (error.value = "請選擇盤點明細表檔案");
  if (!started.value || !ended.value) return void (error.value = "請填寫開始與結束時間");
  if (ended.value < started.value) return void (error.value = "結束時間不可早於開始時間");
  error.value = "";
  working.value = true;
  try {
    preview.value = await rotationApi.previewImport(props.session.id, form());
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    working.value = false;
  }
}
async function confirm() {
  const p = preview.value!;
  error.value = "";
  let warnings: string[] = [];
  const failed = await props.run(async () => {
    const res = await rotationApi.commitImport(
      props.session.id,
      form({ sha256: p.sha256, version: String(p.version), startedAt: `${props.session.planDate}T${started.value}`, endedAt: `${props.session.planDate}T${ended.value}` }),
    );
    warnings = res.warnings;
  }, `已匯入盤點明細表（第 ${p.nextImportVersion} 版）`);
  if (failed && (failed as ApiError).status === 409) {
    // 預覽裡的版本號已過期：自動重新預覽，使用者看過再按一次
    preview.value = null;
    await check();
    if (preview.value) error.value = "資料剛被別人更新，已用最新資料重新預覽，請確認後再按一次「確認匯入」";
  } else if (failed) error.value = failed.message;
  else {
    emit("dirty", false);
    emit("done", warnings);
  }
}
const stats = computed(() => {
  const p = preview.value;
  if (!p) return [];
  return [
    ["門市", p.storeCode],
    ["盤點單號", p.orderNo || "沒有單號"],
    ["總列數", fmt(p.rowCount)],
    ["應盤項數", fmt(p.itemCount)],
    ["排除品項", fmt(p.excludedCount)],
    ["本輪第一次盤到", fmt(p.newCount)],
    ["有盤差項數", fmt(p.diffCount)],
    ["盤盈虧金額", fmt(p.netAmount)],
    ["正負盤差總金額", fmt(p.grossAmount)],
    ["庫存總額", fmt(p.stockAmount)],
  ];
});
</script>

<template>
  <div>
    <ol class="steps" aria-label="匯入步驟">
      <li :aria-current="step === 1 ? 'step' : undefined">1. 選檔與時間</li>
      <li :aria-current="step === 2 ? 'step' : undefined">2. 預覽</li>
      <li>3. 確認匯入</li>
    </ol>
    <form novalidate @submit.prevent="check">
      <label>盤點明細表（.xlsx／.xls，5 MB 以內）<input type="file" accept=".xlsx,.xls" :disabled="working || busy" @change="choose" /></label>
      <div class="times">
        <label>開始時間<input v-model="started" type="time" /></label>
        <label>結束時間<input v-model="ended" type="time" /></label>
      </div>
      <p v-if="session.importVersion" class="muted">目前是第 {{ session.importVersion }} 版；重新匯入會取代它，舊版仍保留可查。</p>
      <p v-if="error" class="notice error" role="alert">{{ error }}</p>
      <div v-if="!preview" class="actions">
        <button type="submit" class="primary" :disabled="working || busy">{{ working ? "讀取檔案中…" : "預覽" }}</button>
      </div>
    </form>

    <div v-if="preview" class="preview">
      <h3>預覽（還沒有寫入）：第 {{ preview.nextImportVersion }} 版</h3>
      <p class="muted">{{ preview.fileName }}{{ preview.settled ? "" : "・未結案" }}</p>
      <dl>
        <div v-for="[k, v] in stats" :key="k">
          <dt>{{ k }}</dt>
          <dd>{{ v }}</dd>
        </div>
      </dl>
      <ul v-if="preview.warnings.length" class="notice" role="status">
        <li v-for="w in preview.warnings" :key="w">提醒：{{ w }}</li>
      </ul>
      <details>
        <summary>各儲位（{{ preview.locations.length }}）</summary>
        <ul class="locations">
          <li v-for="l in preview.locations" :key="l.key">
            <b>{{ keyLabel(l.key) }}</b> {{ l.count }} 項{{ l.diffCount ? `・盤差 ${l.diffCount}` : "" }}
          </li>
        </ul>
      </details>
      <div class="actions">
        <button type="button" :disabled="busy" @click="preview = null">回上一步</button>
        <button type="button" class="primary" :disabled="busy" @click="confirm">{{ busy ? "匯入中…" : "確認匯入" }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.steps {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 18px;
  list-style: none;
  padding: 0;
  color: var(--muted);
  font-size: 13px;
}
.steps [aria-current] {
  color: var(--ink);
  font-weight: 700;
  border-bottom: 3px solid var(--primary);
}
.times {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.times label {
  flex: 1 1 130px;
}
label {
  margin-top: 12px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 8px;
}
dl div {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 8px;
}
dt {
  font-size: 12px;
  color: var(--muted);
}
dd {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
ul.notice {
  list-style: none;
}
.locations {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(150px, 100%), 1fr));
  gap: 4px;
  list-style: none;
  padding: 0;
}
</style>
