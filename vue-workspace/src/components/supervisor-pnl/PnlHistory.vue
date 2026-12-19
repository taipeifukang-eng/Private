<script setup lang="ts">
// 上傳與鎖定紀錄：每次匯入都留紀錄；督導重交可看與上一版的差異；鎖定紀錄可看當時的定案快照摘要。
import { computed, ref } from "vue";
import { pnlApi, pnlErrorText, type PnlLockMeta, type PnlUploadMeta } from "../../lib/supervisor-pnl-api";
import { FIELD_LABELS, diffSupUploads, fmtInt, type PnlStoreInfo, type UploadDiffItem } from "../../lib/supervisor-pnl-view";

const props = defineProps<{ uploads: PnlUploadMeta[]; locks: PnlLockMeta[]; stores: PnlStoreInfo[] }>();

const names = computed(() => new Map(props.stores.map((s) => [s.id, s.shortName])));
const when = (iso: string) => new Date(iso).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false });
const who = (x: { uploadedByName?: string | null; actorName?: string | null }) => x.uploadedByName ?? x.actorName ?? "";

const sortedUploads = computed(() => [...props.uploads].sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)));
const sortedLocks = computed(() => [...props.locks].sort((a, b) => b.at.localeCompare(a.at)));
const kindText = (k: PnlUploadMeta["kind"]) => (k === "hq_json" ? "總部目標 JSON" : "督導 Excel");
const summaryText = (s: PnlUploadMeta["summary"]) => {
  if (!s) return "";
  const parts: string[] = [];
  if (typeof s.stores === "number") parts.push(`${s.stores} 家門市`);
  if (typeof s.issues === "number") parts.push(`${s.issues} 個問題`);
  return parts.join("、");
};

const busy = ref("");
const error = ref("");
const diffFor = ref("");
const diffRows = ref<UploadDiffItem[] | null>(null);
const diffNote = ref("");
const lockDetail = ref<{ id: string; text: string } | null>(null);

async function showDiff(u: PnlUploadMeta) {
  if (diffFor.value === u.id) {
    diffFor.value = "";
    return;
  }
  busy.value = u.id;
  error.value = "";
  try {
    const prev = sortedUploads.value.find(
      (x) => x.kind === "sup_excel" && x.supervisorLabel === u.supervisorLabel && x.uploadedAt < u.uploadedAt,
    );
    diffRows.value = null;
    diffNote.value = "";
    if (!prev) {
      diffNote.value = "這是這位督導本年度第一次上傳，沒有上一版可比較。";
    } else {
      const [a, b] = await Promise.all([pnlApi.upload(prev.id), pnlApi.upload(u.id)]);
      diffRows.value = diffSupUploads(a.parsed, b.parsed);
      diffNote.value = diffRows.value.length ? "" : "與上一版相比沒有數字差異。";
    }
    diffFor.value = u.id;
  } catch (e) {
    error.value = pnlErrorText(e);
  } finally {
    busy.value = "";
  }
}
async function showLock(l: PnlLockMeta) {
  if (lockDetail.value?.id === l.id) {
    lockDetail.value = null;
    return;
  }
  busy.value = l.id;
  error.value = "";
  try {
    const d = await pnlApi.lock(l.id);
    const snap = d.snapshot;
    lockDetail.value = {
      id: l.id,
      text: snap
        ? `快照內含 ${snap.stores?.length ?? 0} 家門市；鎖定時未點選 ${snap.undecided_count ?? 0} 格（以督導值定案）。`
        : l.action === "unlock"
          ? "解鎖紀錄沒有快照。"
          : "沒有快照內容。",
    };
  } catch (e) {
    error.value = pnlErrorText(e);
  } finally {
    busy.value = "";
  }
}
const fieldText = (f: string) => FIELD_LABELS[f] ?? f;
const valText = (v: unknown) => (typeof v === "number" ? fmtInt(v) : v == null ? "空白" : String(v));
</script>

<template>
  <section class="hist">
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <h3>上傳紀錄（{{ uploads.length }}）</h3>
    <p v-if="!uploads.length" class="muted-note">本年度還沒有上傳。</p>
    <div v-else class="tbl-wrap">
      <table>
        <thead>
          <tr><th>時間</th><th>類型</th><th>督導</th><th>檔名</th><th>上傳者</th><th>摘要</th><th></th></tr>
        </thead>
        <tbody>
          <template v-for="u in sortedUploads" :key="u.id">
            <tr>
              <td>{{ when(u.uploadedAt) }}</td>
              <td>{{ kindText(u.kind) }}</td>
              <td>{{ u.supervisorLabel ?? "—" }}</td>
              <td class="wrap">{{ u.fileName ?? "—" }}</td>
              <td>{{ who(u) || "—" }}</td>
              <td>{{ summaryText(u.summary) || "—" }}</td>
              <td>
                <button v-if="u.kind === 'sup_excel'" type="button" class="small" :disabled="busy === u.id" @click="showDiff(u)">
                  {{ diffFor === u.id ? "收起" : "與上一版比較" }}
                </button>
              </td>
            </tr>
            <tr v-if="diffFor === u.id">
              <td colspan="7" class="detail">
                <p v-if="diffNote" class="muted-note">{{ diffNote }}</p>
                <div v-if="diffRows?.length" class="diff-scroll">
                  <table>
                    <thead><tr><th>門市</th><th>月份</th><th>欄位</th><th>上一版</th><th>這一版</th></tr></thead>
                    <tbody>
                      <tr v-for="(d, k) in diffRows.slice(0, 300)" :key="k">
                        <td>{{ names.get(d.store_id) ?? d.store_id }}</td>
                        <td>{{ d.month }} 月</td>
                        <td>{{ fieldText(d.field) }}</td>
                        <td class="num">{{ valText(d.before) }}</td>
                        <td class="num">{{ valText(d.after) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <p v-if="diffRows.length > 300" class="muted-note">共 {{ diffRows.length }} 筆差異，只列前 300 筆。</p>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <h3>鎖定與解鎖紀錄（{{ locks.length }}）</h3>
    <p v-if="!locks.length" class="muted-note">本年度還沒有鎖定紀錄。</p>
    <div v-else class="tbl-wrap">
      <table>
        <thead>
          <tr><th>時間</th><th>動作</th><th>操作者</th><th>原因</th><th></th></tr>
        </thead>
        <tbody>
          <template v-for="l in sortedLocks" :key="l.id">
            <tr>
              <td>{{ when(l.at) }}</td>
              <td>{{ l.action === "lock" ? "鎖定" : "解鎖" }}</td>
              <td>{{ who(l) || "—" }}</td>
              <td class="wrap">{{ l.reason ?? "—" }}</td>
              <td>
                <button v-if="l.action === 'lock'" type="button" class="small" :disabled="busy === l.id" @click="showLock(l)">
                  {{ lockDetail?.id === l.id ? "收起" : "看定案快照" }}
                </button>
              </td>
            </tr>
            <tr v-if="lockDetail?.id === l.id">
              <td colspan="5" class="detail">{{ lockDetail.text }}</td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.hist {
  max-width: 1200px;
}
h3 {
  margin: 14px 0 6px;
  font-size: 16px;
}
.muted-note {
  color: var(--muted);
  font-size: 13px;
}
.tbl-wrap {
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-size: 13px;
}
th,
td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  white-space: nowrap;
}
th {
  background: var(--soft);
}
td.wrap {
  white-space: normal;
  min-width: 160px;
}
td.num {
  text-align: right;
}
td.detail {
  background: var(--canvas);
}
.diff-scroll {
  max-height: 320px;
  overflow: auto;
}
.small {
  min-height: 30px;
  padding: 4px 10px;
}
</style>
