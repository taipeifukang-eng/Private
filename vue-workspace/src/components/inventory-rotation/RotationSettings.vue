<script setup lang="ts">
// 設定（主管）：列入輪盤的門市、盤點人員、責任門市、KPI 目標、每月里程碑。
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ApiError } from "../../api";
import type { RotationCandidate, RotationMember, RotationOverview, RotationTarget } from "../../../../lib/workspace/inventory-rotation/types";
import { FALLBACK, pickTarget } from "../../../../lib/workspace/inventory-rotation/kpi";
import { rotationApi, type RunWrite } from "./api";
import { assignedStoreIds, filterStores, laterAssignmentChanges, memberName, sameIds } from "./view";

const props = defineProps<{ data: RotationOverview; run: RunWrite; busy: boolean }>();
const emit = defineEmits<{ dirty: [boolean] }>();

/* ---------------- 盤點人員 ---------------- */
const memberError = ref("");
const query = ref("");
const candidates = ref<RotationCandidate[] | null>(null);
const searching = ref(false);
const edits = ref<Record<string, { startedOn: string; endedOn: string }>>({});
const editOf = (m: RotationMember) => edits.value[m.userId] ?? { startedOn: m.startedOn, endedOn: m.endedOn ?? "" };
const memberChanged = (m: RotationMember) => {
  const e = edits.value[m.userId];
  return !!e && (e.startedOn !== m.startedOn || e.endedOn !== (m.endedOn ?? ""));
};
function setEdit(m: RotationMember, field: "startedOn" | "endedOn", event: Event) {
  edits.value[m.userId] = { ...editOf(m), [field]: (event.target as HTMLInputElement).value };
}
async function search() {
  searching.value = true;
  memberError.value = "";
  try {
    const items = (await rotationApi.candidates(query.value.trim())).items;
    candidates.value = items.filter((c) => !props.data.members.some((m) => m.userId === c.userId));
  } catch (e) {
    memberError.value = (e as Error).message;
  } finally {
    searching.value = false;
  }
}
async function saveMember(body: Record<string, unknown>, success: string) {
  memberError.value = "";
  const failed = await props.run(() => rotationApi.saveMember(body), success);
  if (failed) memberError.value = failed.message;
  return !failed;
}
async function addMember(c: RotationCandidate) {
  const ok = await saveMember(
    { userId: c.userId, isActive: true, startedOn: props.data.today, endedOn: null, version: null },
    `已新增盤點人員 ${c.name}`,
  );
  if (ok) candidates.value = candidates.value?.filter((x) => x.userId !== c.userId) ?? null;
}
async function updateMember(m: RotationMember, isActive: boolean) {
  const e = editOf(m);
  if (!e.startedOn) return void (memberError.value = "請填寫起始日");
  if (e.endedOn && e.endedOn < e.startedOn) return void (memberError.value = "結束日不可早於起始日");
  const ok = await saveMember(
    { userId: m.userId, isActive, startedOn: e.startedOn, endedOn: e.endedOn || null, version: m.version },
    `已儲存 ${m.name}`,
  );
  if (ok) delete edits.value[m.userId];
}

/* ---------------- 責任門市 ---------------- */
const owner = ref("");
const from = ref(props.data.today);
const picked = ref<string[]>([]);
const storeQuery = ref("");
const assignError = ref("");
type Conflict = { storeId: string; userId: string; storeName?: string | null; userName?: string | null };
const conflicts = ref<Conflict[] | null>(null);
const activeMembers = computed(() => props.data.members.filter((m) => m.isActive));
const original = computed(() => (owner.value ? assignedStoreIds(props.data.assignments, owner.value, from.value) : []));
const assignChanged = computed(() => !!owner.value && !sameIds(picked.value, original.value));
const shownStores = computed(() => filterStores(props.data.stores, storeQuery.value));
const storeLabel = (id: string) => props.data.stores.find((s) => s.id === id)?.name || "（未知門市）";
const laterChanges = computed(() => (owner.value && from.value ? laterAssignmentChanges(props.data.assignments, owner.value, from.value) : []));
const unassigned = computed(() => props.data.stores.filter((s) => !s.ownerId));
function resetAssign() {
  picked.value = [...original.value];
  conflicts.value = null;
  assignError.value = "";
}
watch(
  activeMembers,
  (list) => {
    if (!list.some((m) => m.userId === owner.value)) owner.value = list[0]?.userId ?? "";
  },
  { immediate: true },
);
// 只有換人、改生效日，或伺服器資料真的變了才重設勾選
watch(() => `${owner.value}|${from.value}|${[...original.value].sort().join(",")}`, resetAssign, { immediate: true });
watch(picked, () => (conflicts.value = null), { deep: true });

async function saveAssignments(confirm: boolean) {
  if (!from.value) return void (assignError.value = "請填寫生效日");
  assignError.value = "";
  let need: Conflict[] | null = null;
  const failed = await props.run(async () => {
    try {
      const res: any = await rotationApi.saveAssignments({
        userId: owner.value,
        storeIds: picked.value,
        effectiveFrom: from.value,
        ...(confirm ? { confirm: true } : {}),
      });
      if (res?.needsConfirm) throw new ApiError(409, "有門市目前屬於其他人", res);
    } catch (e) {
      if (e instanceof ApiError && e.data?.needsConfirm) need = e.data.conflicts ?? [];
      throw e;
    }
  }, "責任門市已儲存");
  conflicts.value = need;
  if (failed && !need) assignError.value = failed.message;
}

/* ---------------- 目標 ---------------- */
const FIELDS = [
  { key: "outingDaysPerWeek", label: "每週出盤日", min: 0, max: 7 },
  { key: "storesPerDay", label: "每天門市數", min: 1, max: 10 },
  { key: "minItems", label: "單場最少項數", min: 0, max: 100000 },
  { key: "dailyMinItems", label: "每日最低項數", min: 0, max: 100000 },
  { key: "dailyGoalItems", label: "每日目標項數", min: 0, max: 100000 },
  { key: "closeWorkdays", label: "結案工作天", min: 1, max: 60 },
] as const;
type FieldKey = (typeof FIELDS)[number]["key"];
const targetMonth = ref(props.data.month);
const targetForm = ref<Record<FieldKey, number | string>>({ ...FALLBACK });
const targetError = ref("");
let targetBase = "";
const existing = computed(() => props.data.targets.find((t) => t.month === targetMonth.value) ?? null);
const targetChanged = ref(false);
function resetTarget() {
  const t: RotationTarget | null = existing.value ?? pickTarget(props.data.targets, targetMonth.value);
  if (t) targetForm.value = Object.fromEntries(FIELDS.map((f) => [f.key, t[f.key]])) as Record<FieldKey, number>;
  targetBase = JSON.stringify(targetForm.value);
  targetChanged.value = false;
  targetError.value = "";
}
watch(() => `${targetMonth.value}|${existing.value?.version ?? ""}`, resetTarget, { immediate: true });
watch(targetForm, () => (targetChanged.value = JSON.stringify(targetForm.value) !== targetBase), { deep: true });
async function saveTarget() {
  if (!/^\d{4}-\d{2}$/.test(targetMonth.value)) return void (targetError.value = "請選擇生效月份");
  for (const f of FIELDS) {
    const v = targetForm.value[f.key];
    if (v === "" || !Number.isInteger(v) || Number(v) < f.min || Number(v) > f.max)
      return void (targetError.value = `${f.label}必須是 ${f.min}～${f.max} 的整數`);
  }
  if (Number(targetForm.value.dailyGoalItems) < Number(targetForm.value.dailyMinItems))
    return void (targetError.value = "每日目標項數不可低於最低項數");
  targetError.value = "";
  const failed = await props.run(
    () => rotationApi.saveTarget({ month: targetMonth.value, ...targetForm.value, version: existing.value?.version ?? null }),
    `已儲存 ${targetMonth.value} 起的目標`,
  );
  if (failed) targetError.value = failed.message;
  else resetTarget();
}

/* ---------------- 列入輪盤的門市 ---------------- */
const scopeSaved = computed(() => props.data.stores.filter((s) => s.inScope).map((s) => s.id));
const scope = ref<string[]>([]);
const scopeQuery = ref("");
const scopeError = ref("");
const scopeChanged = computed(() => !sameIds(scope.value, scopeSaved.value));
const resetScope = () => {
  scope.value = [...scopeSaved.value];
  scopeError.value = "";
};
watch(() => [...scopeSaved.value].sort().join(","), resetScope, { immediate: true });
async function saveScope() {
  const changes = props.data.stores.filter((s) => s.inScope !== scope.value.includes(s.id));
  scopeError.value = "";
  const wanted = [...scope.value];
  let done = 0;
  const failed = await props.run(async () => {
    try {
      for (const s of changes) {
        await rotationApi.saveScope(s.id, { inScope: !s.inScope, note: s.scopeNote, version: s.scopeVersion });
        done += 1;
      }
    } catch (e) {
      // 前面幾間已經存好：要重抓版本號，下次儲存才不會衝突
      throw Object.assign(e as Error, { partial: done > 0 });
    }
  }, `已儲存 ${changes.length} 間門市的設定`);
  if (failed) {
    scope.value = wanted; // 重抓會重設勾選，還沒存到的要留著
    scopeError.value = done ? `已儲存 ${done} 間，其餘沒有存到，請再按一次儲存：${failed.message}` : failed.message;
  }
}

/* ---------------- 每月里程碑 ---------------- */
const stoneMonth = ref(props.data.month);
const stone = ref({ minPct: "" as number | string, goalPct: "" as number | string });
const stoneError = ref("");
const stoneRow = computed(() => props.data.milestones.find((m) => m.month === stoneMonth.value) ?? null);
const stoneChanged = computed(
  () => stone.value.minPct !== (stoneRow.value?.minPct ?? "") || stone.value.goalPct !== (stoneRow.value?.goalPct ?? ""),
);
const resetStone = () => {
  stone.value = { minPct: stoneRow.value?.minPct ?? "", goalPct: stoneRow.value?.goalPct ?? "" };
  stoneError.value = "";
};
watch(() => `${stoneMonth.value}|${stoneRow.value?.version ?? ""}`, resetStone, { immediate: true });
async function saveStone() {
  const { minPct, goalPct } = stone.value;
  if (!/^\d{4}-\d{2}$/.test(stoneMonth.value)) return void (stoneError.value = "請選擇月份");
  if (typeof minPct !== "number" || typeof goalPct !== "number" || minPct < 0 || goalPct > 100 || goalPct < minPct)
    return void (stoneError.value = "請填 0～100 的百分比，目標不可低於最低標準");
  stoneError.value = "";
  const failed = await props.run(
    () => rotationApi.saveMilestone({ month: stoneMonth.value, minPct, goalPct, version: stoneRow.value?.version ?? null }),
    `已儲存 ${stoneMonth.value} 的里程碑`,
  );
  if (failed) stoneError.value = failed.message;
  else resetStone();
}

const dirty = computed(
  () => props.data.members.some(memberChanged) || assignChanged.value || targetChanged.value || scopeChanged.value || stoneChanged.value,
);
watch(dirty, (v) => emit("dirty", v));
onBeforeUnmount(() => emit("dirty", false));
</script>

<template>
  <section>
    <article class="card">
      <h2>列入輪盤的門市</h2>
      <p class="muted">沒有勾的門市不會出現在建議門市、門市進度與 KPI。已勾 {{ scope.length }} 間。</p>
      <div class="module-filters"><label>搜尋門市<input v-model="scopeQuery" type="search" /></label></div>
      <div class="stores" role="group" aria-label="列入輪盤的門市">
        <label v-for="s in filterStores(data.stores, scopeQuery)" :key="s.id">
          <input v-model="scope" type="checkbox" :value="s.id" />
          <span>{{ s.code }} {{ s.name }}<small v-if="s.scopeNote" class="muted">{{ s.scopeNote }}</small></span>
        </label>
      </div>
      <p v-if="scopeError" class="notice error" role="alert">{{ scopeError }}</p>
      <div class="module-actions">
        <button type="button" class="primary" :disabled="busy || !scopeChanged" @click="saveScope">儲存列入清單</button>
        <button v-if="scopeChanged" type="button" :disabled="busy" @click="resetScope">取消變更</button>
      </div>
    </article>

    <article class="card">
      <h2>盤點人員</h2>
      <p v-if="!data.members.length" class="muted">還沒有盤點人員，請用下方搜尋新增。</p>
      <ul class="rows">
        <li v-for="m in data.members" :key="m.userId">
          <p><strong>{{ m.name }}</strong> <span class="muted">{{ m.employeeCode }}</span> <span>{{ m.isActive ? "啟用中" : "已停用" }}</span></p>
          <div class="module-filters">
            <label>起始日<input type="date" :value="editOf(m).startedOn" @input="setEdit(m, 'startedOn', $event)" /></label>
            <label>結束日（選填）<input type="date" :value="editOf(m).endedOn" @input="setEdit(m, 'endedOn', $event)" /></label>
            <button type="button" class="primary" :disabled="busy || !memberChanged(m)" @click="updateMember(m, m.isActive)">儲存日期</button>
            <button v-if="memberChanged(m)" type="button" :disabled="busy" @click="delete edits[m.userId]">取消變更</button>
            <button type="button" :disabled="busy" @click="updateMember(m, !m.isActive)">{{ m.isActive ? "停用" : "重新啟用" }}</button>
          </div>
        </li>
      </ul>
      <form class="module-filters" @submit.prevent="search">
        <label>搜尋員工（姓名或員編）<input v-model="query" maxlength="50" /></label>
        <button type="submit" :disabled="searching || busy">{{ searching ? "搜尋中…" : "搜尋" }}</button>
      </form>
      <p v-if="memberError" class="notice error" role="alert">{{ memberError }}</p>
      <p v-if="candidates && !candidates.length" class="muted">找不到可新增的員工。</p>
      <ul v-else-if="candidates" class="rows">
        <li v-for="c in candidates" :key="c.userId" class="pick">
          <span>{{ c.name }} <small class="muted">{{ c.employeeCode }}</small></span>
          <button type="button" :disabled="busy" @click="addMember(c)">設為盤點人員</button>
        </li>
      </ul>
    </article>

    <article class="card">
      <h2>責任門市</h2>
      <p v-if="!activeMembers.length" class="muted">請先新增啟用中的盤點人員。</p>
      <template v-else>
        <div class="module-filters">
          <label
            >盤點人員<select v-model="owner" :disabled="assignChanged">
              <option v-for="m in activeMembers" :key="m.userId" :value="m.userId">{{ m.name }}</option>
            </select></label
          >
          <label>生效日<input v-model="from" type="date" :disabled="assignChanged" /></label>
          <label>搜尋門市<input v-model="storeQuery" type="search" /></label>
        </div>
        <p class="muted">已勾 {{ picked.length }} 間。儲存後自生效日起，以勾選的清單整組取代這位人員的責任門市。</p>
        <div v-if="laterChanges.length" class="notice later">
          <p>生效日之後另有排定的異動。下方只勾選 {{ from }} 當天負責的門市；儲存後會以勾選清單自該日起整組取代，下列異動將不再保留：</p>
          <ul>
            <li v-for="c in laterChanges" :key="c.id">{{ storeLabel(c.storeId) }}：{{ c.text }}</li>
          </ul>
        </div>
        <div class="stores" role="group" aria-label="責任門市勾選">
          <label v-for="s in shownStores" :key="s.id">
            <input v-model="picked" type="checkbox" :value="s.id" />
            <span>{{ s.code }} {{ s.name }}<small class="muted">{{ s.ownerId ? `目前：${memberName(data.members, s.ownerId)}` : "未分配" }}</small></span>
          </label>
          <p v-if="!shownStores.length" class="muted">沒有符合的門市。</p>
        </div>
        <p v-if="assignError" class="notice error" role="alert">{{ assignError }}</p>
        <div v-if="conflicts" class="notice" role="alert">
          <p>下列門市目前屬於其他人，確認後會改由 {{ memberName(data.members, owner) }} 負責：</p>
          <ul>
            <li v-for="c in conflicts" :key="c.storeId">
              {{ c.storeName || data.stores.find((s) => s.id === c.storeId)?.name || "（未知門市）" }}（原：{{ c.userName || memberName(data.members, c.userId) }}）
            </li>
          </ul>
          <button type="button" class="primary" :disabled="busy" @click="saveAssignments(true)">確認改由此人負責</button>
          <button type="button" :disabled="busy" @click="conflicts = null">先不要</button>
        </div>
        <div class="module-actions">
          <button type="button" class="primary" :disabled="busy || !assignChanged" @click="saveAssignments(false)">儲存責任門市</button>
          <button v-if="assignChanged" type="button" :disabled="busy" @click="resetAssign">取消變更</button>
        </div>
      </template>
      <p class="muted">
        未分配門市（{{ unassigned.length }} 間）：{{ unassigned.map((s) => s.name).join("、") || "無" }}
      </p>
    </article>

    <article class="card">
      <h2>目標</h2>
      <form novalidate @submit.prevent="saveTarget">
        <div class="module-filters">
          <label>生效月份<input v-model="targetMonth" type="month" :disabled="targetChanged" /></label>
          <label v-for="f in FIELDS" :key="f.key"
            >{{ f.label }}<input v-model.number="targetForm[f.key]" type="number" :min="f.min" :max="f.max" inputmode="numeric"
          /></label>
        </div>
        <p class="muted">{{ existing ? "這個月份已有設定，儲存會更新。" : "儲存後從這個月份起套用，直到下一筆設定。" }}</p>
        <p v-if="targetError" class="notice error" role="alert">{{ targetError }}</p>
        <div class="module-actions">
          <button type="submit" class="primary" :disabled="busy || (!targetChanged && !!existing)">儲存目標</button>
          <button v-if="targetChanged" type="button" :disabled="busy" @click="resetTarget">取消變更</button>
        </div>
      </form>
      <p class="muted">已設定的生效月份：{{ data.targets.map((t) => t.month).join("、") || "尚未設定" }}</p>
    </article>

    <article class="card">
      <h2>每月里程碑（門市完成率）</h2>
      <ul class="stones">
        <li v-for="m in data.milestones" :key="m.month">
          <button type="button" :aria-pressed="stoneMonth === m.month" :class="{ primary: stoneMonth === m.month }" :disabled="stoneChanged" @click="stoneMonth = m.month">
            {{ m.month }}：最低 {{ m.minPct }}%、目標 {{ m.goalPct }}%
          </button>
        </li>
      </ul>
      <form novalidate @submit.prevent="saveStone">
        <div class="module-filters">
          <label>月份<input v-model="stoneMonth" type="month" :disabled="stoneChanged && !!stoneRow" /></label>
          <label>最低標準（%）<input v-model.number="stone.minPct" type="number" min="0" max="100" inputmode="decimal" /></label>
          <label>目標（%）<input v-model.number="stone.goalPct" type="number" min="0" max="100" inputmode="decimal" /></label>
        </div>
        <p v-if="stoneError" class="notice error" role="alert">{{ stoneError }}</p>
        <div class="module-actions">
          <button type="submit" class="primary" :disabled="busy || !stoneChanged">儲存里程碑</button>
          <button v-if="stoneChanged" type="button" :disabled="busy" @click="resetStone">取消變更</button>
        </div>
      </form>
    </article>
  </section>
</template>

<style scoped>
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px 16px;
  margin-bottom: 16px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.rows {
  list-style: none;
  padding: 0;
}
.rows li {
  border-bottom: 1px solid var(--line);
  padding: 6px 0;
}
.rows .module-filters {
  margin: 8px 0;
}
.stones {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  list-style: none;
  padding: 0;
}
.stones button {
  white-space: normal;
}
.pick {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.stores {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 8px;
  max-height: 420px;
  overflow: auto;
}
.stores label {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 8px;
}
.stores label input {
  margin: 0;
  flex: 0 0 18px;
}
.stores small {
  display: block;
  font-weight: 400;
}
</style>
