<script setup lang="ts">
// 行事曆：每週一列加本週小計（手機為逐日清單、小計在該週下方）。點日期排門市，點場次選儲位／匯入／改期／取消。
import { computed, ref, watch } from "vue";
import Modal from "../Modal.vue";
import { FALLBACK } from "../../../../lib/workspace/inventory-rotation/kpi";
import { suggestStores } from "../../../../lib/workspace/inventory-rotation/suggest";
import type { RotationOverview, RotationSession } from "../../../../lib/workspace/inventory-rotation/types";
import { rotationApi, type RunWrite } from "./api";
import RotationSessionDialog from "./RotationSessionDialog.vue";
import {
  belowMinText,
  canSchedule,
  isBelowMin,
  isOverdue,
  fmt,
  memberName,
  needMoreStores,
  requiredStores,
  sessionStatusText,
  shortDay,
  weekdayText,
  weekDates,
  weekSessionTarget,
  weekSummary,
  weekSummaryText,
} from "./view";

const props = defineProps<{ data: RotationOverview; memberId: string; run: RunWrite; busy: boolean }>();
const emit = defineEmits<{ dirty: [boolean] }>();

const weeks = computed(() =>
  props.data.weeks.map((w) => {
    const sum = weekSummary(props.data.sessions, props.memberId, w);
    const rule = kpi.value?.weeks.find((k) => k.start === w.start);
    return {
      ...w,
      days: weekDates(w),
      title: `${shortDay(w.start)}～${shortDay(w.end)}`,
      off: rule?.applicable === false,
      text: weekSummaryText(sum, weekSessionTarget(rule, props.data.target)),
    };
  }),
);
const days = computed(() => weeks.value.flatMap((w) => w.days));
const outside = (day: string) => day.slice(0, 7) !== props.data.month;
/** 鄰月的日子不知道是不是假日，只標今天。 */
const workdaySet = computed(() => new Set(props.data.workdays));
const storeById = computed(() => new Map(props.data.stores.map((s) => [s.id, s])));
const storeName = (id: string) => storeById.value.get(id)?.name || "（未知門市）";
const byDay = computed(() => {
  const map = new Map<string, RotationSession[]>();
  for (const s of props.data.sessions) {
    if (s.userId !== props.memberId || s.status === "cancelled") continue;
    map.set(s.planDate, [...(map.get(s.planDate) ?? []), s]);
  }
  return map;
});
const storesPerDay = computed(() => props.data.target?.storesPerDay ?? 2);
const requiredOn = (day: string) => requiredStores(day, props.memberId, storesPerDay.value, props.data.supportDays);
const minItems = computed(() => props.data.target?.minItems ?? FALLBACK.minItems);
const member = computed(() => props.data.members.find((m) => m.userId === props.memberId));
const mayAdd = (day: string) =>
  (props.data.caps.manage || props.memberId === props.data.meId) && canSchedule(member.value, day, props.data.today);
const isOff = (day: string) => !outside(day) && !workdaySet.value.has(day);
const dayMark = (day: string) => (day === props.data.today ? "今天" : isOff(day) ? "休" : "");
const dayLabel = (day: string) => `${shortDay(day)} 排門市${dayMark(day) ? `（${dayMark(day) === "休" ? "休假日" : "今天"}）` : ""}`;
const chipText = (s: RotationSession) =>
  [
    sessionStatusText(s, props.data.today),
    s.status === "planned" && s.slotCount ? `${s.slotCount} 儲位約 ${fmt(s.plannedItems ?? 0)} 項` : "",
    s.status === "counted" ? `${fmt(s.validItems ?? 0)} 項` : "",
    s.isClosing ? "收尾" : "",
    isBelowMin(s, minItems.value) ? belowMinText(minItems.value) : "",
  ]
    .filter(Boolean)
    .join("・");
const chipClass = (s: RotationSession) => [s.status, { overdue: isOverdue(s, props.data.today), below: isBelowMin(s, minItems.value) }];
const listEl = ref<HTMLElement | null>(null);
const showsToday = computed(() => days.value.includes(props.data.today));
const jumpToday = () => listEl.value?.querySelector("li.today")?.scrollIntoView({ block: "center" });
const needMore = (day: string) => needMoreStores(day, props.data.today, byDay.value.get(day) ?? [], requiredOn(day));
const supportText = (day: string) => {
  const d = props.data.supportDays.find((x) => x.userId === props.memberId && x.day === day && x.status === "approved");
  return d ? (d.fraction === 1 ? "支援全天" : "支援半天") : "";
};

const kpi = computed(() => props.data.kpi?.find((k) => k.userId === props.memberId));
/* ---------------- 排門市 ---------------- */
const openDay = ref("");
const storeId = ref("");
const note = ref("");
const error = ref("");
const editingId = ref("");
const editDirty = ref(false);
const editing = computed(() => props.data.sessions.find((s) => s.id === editingId.value) ?? null);
const dayDirty = computed(() => !!openDay.value && (!!storeId.value || !!note.value.trim()));
watch([dayDirty, editDirty], () => emit("dirty", dayDirty.value || editDirty.value));

const canAdd = computed(() => !!openDay.value && mayAdd(openDay.value));
const takenIds = computed(() =>
  props.data.sessions.filter((s) => s.planDate === openDay.value && (s.status === "planned" || s.status === "counted")).map((s) => s.storeId),
);
const suggestions = computed(() => suggestStores(props.data.stores, props.memberId, props.data.today, takenIds.value));
// 未列入輪盤的門市只有主管選得到（排了也選不了儲位、不算進度），下拉要標示
const otherStores = computed(() => props.data.stores.filter((s) => !takenIds.value.includes(s.id) && (s.inScope || props.data.caps.manage)));

function show(day: string) {
  openDay.value = day;
  storeId.value = "";
  note.value = "";
  error.value = "";
}
function close() {
  openDay.value = "";
  storeId.value = "";
  note.value = "";
}
async function add() {
  if (!storeId.value) {
    error.value = "請先選擇門市";
    return;
  }
  error.value = "";
  const body = {
    storeId: storeId.value,
    planDate: openDay.value,
    note: note.value.trim() || null,
    ...(props.memberId !== props.data.meId ? { userId: props.memberId } : {}),
  };
  const failed = await props.run(() => rotationApi.addSession(body), `已排定 ${shortDay(body.planDate)} ${storeName(body.storeId)}`);
  if (failed) error.value = failed.message;
  else {
    storeId.value = "";
    note.value = "";
  }
}
function editSession(s: RotationSession) {
  close();
  editDirty.value = false;
  editingId.value = s.id;
}
function closeEdit() {
  editingId.value = "";
  editDirty.value = false;
}
</script>

<template>
  <section>
    <p class="summary">
      <strong>{{ memberName(data.members, memberId) }}</strong>
      <span v-if="kpi">責任門市完成率 <b>{{ kpi.coverage.pct === null ? "尚無資料" : `${kpi.coverage.pct}%` }}</b></span>
    </p>

    <p class="muted">點日期排門市；點門市名稱選儲位、匯入盤點結果、改期或取消。</p>
    <button v-if="showsToday" type="button" class="jump" @click="jumpToday">跳到今天</button>

    <div class="grid" aria-label="行事曆">
      <div v-for="w in ['一', '二', '三', '四', '五', '六', '日', '本週小計']" :key="w" class="head">{{ w }}</div>
      <template v-for="week in weeks" :key="week.start">
        <div v-for="day in week.days" :key="day" class="cell" :class="{ off: isOff(day), outside: outside(day), today: day === data.today }">
          <button type="button" class="date" :aria-label="dayLabel(day)" @click="show(day)">
            {{ outside(day) ? shortDay(day) : Number(day.slice(8)) }}<small v-if="dayMark(day)">{{ dayMark(day) }}</small><small v-if="mayAdd(day)" class="add">＋排門市</small>
          </button>
          <button v-for="s in byDay.get(day) ?? []" :key="s.id" type="button" class="chip" :class="chipClass(s)" @click="editSession(s)">
            {{ storeName(s.storeId) }}<small>{{ chipText(s) }}</small>
          </button>
          <small v-if="supportText(day)">{{ supportText(day) }}</small>
          <small v-if="needMore(day)" class="more">再排一間</small>
        </div>
        <div class="week-sum">
          <span>{{ week.text }}</span>
          <small v-if="week.off" class="muted">大盤週，不計 KPI</small>
        </div>
      </template>
    </div>

    <ul ref="listEl" class="list" aria-label="逐日清單">
      <template v-for="week in weeks" :key="week.start">
        <li v-for="day in week.days" :key="day" :class="{ off: isOff(day), outside: outside(day), today: day === data.today }">
          <button type="button" class="date" :aria-label="dayLabel(day)" @click="show(day)">
            {{ shortDay(day) }}（{{ weekdayText(day) }}）<small v-if="dayMark(day)">{{ dayMark(day) }}</small><small v-if="mayAdd(day)" class="add">＋排門市</small>
          </button>
          <div class="chips">
            <button v-for="s in byDay.get(day) ?? []" :key="s.id" type="button" class="chip" :class="chipClass(s)" @click="editSession(s)">
              {{ storeName(s.storeId) }}<small>{{ chipText(s) }}</small>
            </button>
            <small v-if="supportText(day)">{{ supportText(day) }}</small>
            <small v-if="needMore(day)" class="more">再排一間</small>
          </div>
        </li>
        <li class="week-sum">
          <b>{{ week.title }} 小計</b>
          <span>{{ week.text }}</span>
          <small v-if="week.off" class="muted">大盤週，不計 KPI</small>
        </li>
      </template>
    </ul>

    <Modal v-if="openDay" :title="`${shortDay(openDay)}（${weekdayText(openDay)}）排程`" :busy="busy" @cancel="close">
      <ul v-if="byDay.get(openDay)?.length" class="day-sessions">
        <li v-for="s in byDay.get(openDay)" :key="s.id">
          <span>{{ storeName(s.storeId) }}・{{ chipText(s) }}</span>
          <button type="button" @click="editSession(s)">處理</button>
        </li>
      </ul>
      <p v-else class="muted">這一天還沒有排門市。</p>
      <p v-if="needMore(openDay)" class="notice">這一天只排了一間，再排一間。</p>

      <form v-if="canAdd" @submit.prevent="add">
        <p v-if="openDay === data.today" class="muted">今天才排的場次會標記為「當天新增」。</p>
        <h3>建議門市</h3>
        <ul v-if="suggestions.length" class="suggest">
          <li v-for="s in suggestions" :key="s.store.id">
            <button type="button" :aria-pressed="storeId === s.store.id" :class="{ primary: storeId === s.store.id }" @click="storeId = s.store.id">
              <span>{{ s.store.name }}{{ s.store.isFranchise ? "（加盟）" : "" }}</span><small>{{ s.reason }}</small>
            </button>
          </li>
        </ul>
        <p v-else class="muted">沒有可建議的門市（尚未指派責任門市、未列入輪盤，或都已排在這一天）。</p>
        <label
          >門市<select v-model="storeId">
            <option value="">請選擇門市</option>
            <option v-for="s in otherStores" :key="s.id" :value="s.id">{{ s.code }} {{ s.name }}</option>
          </select></label
        >
        <label>備註（選填）<input v-model="note" maxlength="500" /></label>
        <p v-if="error" class="notice error" role="alert">{{ error }}</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="close">關閉</button>
          <button type="submit" class="primary" :disabled="busy || !storeId">排入</button>
        </div>
      </form>
      <template v-else>
        <p class="muted">{{ openDay < data.today ? "過去的日期不能新增排程。" : "目前不能替這位人員新增排程（該日不是啟用中的盤點人員）。" }}</p>
        <div class="dialog-actions"><button type="button" @click="close">關閉</button></div>
      </template>
    </Modal>

    <RotationSessionDialog
      v-if="editing"
      :key="editing.id"
      :session="editing"
      :store-name="storeName(editing.storeId)"
      :today="data.today"
      :min-items="minItems"
      :caps="data.caps"
      :me-id="data.meId"
      :run="run"
      :busy="busy"
      @dirty="editDirty = $event"
      @close="closeEdit"
    />
  </section>
</template>

<style scoped>
.summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
}
.summary b {
  color: var(--primary);
}
.grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr)) minmax(120px, 0.9fr);
  border-top: 1px solid var(--line);
  border-left: 1px solid var(--line);
  background: var(--surface);
}
.grid > div {
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  padding: 4px;
  min-width: 0;
}
.head {
  text-align: center;
  font-size: 12px;
  color: var(--muted);
  background: var(--soft);
}
.cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 104px;
}
.grid > .week-sum {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  font-size: 13px;
  font-weight: 600;
  background: var(--soft);
  padding: 8px;
}
.grid > .outside,
.list li.outside {
  background: var(--canvas);
}
.outside button.date {
  color: var(--muted);
}
.list li.week-sum {
  display: flex;
  flex-direction: column;
  background: var(--soft);
  border-bottom: 3px solid var(--line);
  padding: 8px;
}
.off {
  background: color-mix(in srgb, var(--soft) 55%, var(--surface));
}
.grid > .today,
.list .today {
  box-shadow: inset 0 0 0 2px var(--primary);
}
button.date {
  border: 0;
  background: transparent;
  text-align: left;
  padding: 4px 6px;
  min-height: 32px;
}
button.date small {
  margin-left: 6px;
  color: var(--muted);
}
.chip {
  display: flex;
  flex-direction: column;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
  padding: 4px 6px;
  font-size: 13px;
}
.chip small {
  font-weight: 400;
  color: var(--muted);
}
.chip.counted {
  border-color: var(--primary);
  background: color-mix(in srgb, var(--primary) 14%, var(--surface));
}
.chip.missed {
  border-style: dashed;
  border-color: var(--danger);
}
.chip.overdue,
.chip.below {
  border: 2px solid var(--danger);
  background: var(--surface);
}
.chip.overdue small,
.chip.below small {
  color: var(--danger);
  font-weight: 600;
}
button.date small.add {
  color: var(--primary);
}
.jump {
  display: none;
  margin-bottom: 8px;
}
.more {
  color: var(--danger);
  font-weight: 600;
}
.list {
  display: none;
  list-style: none;
  padding: 0;
  margin: 0;
}
.list li {
  border-bottom: 1px solid var(--line);
  padding: 6px 4px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding-left: 6px;
}
.day-sessions,
.suggest {
  list-style: none;
  padding: 0;
}
.day-sessions li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
  margin-bottom: 6px;
}
.suggest {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.suggest button {
  display: flex;
  flex-direction: column;
  text-align: left;
  white-space: normal;
}
.suggest small {
  font-weight: 400;
}
form label {
  margin-top: 12px;
}
@media (max-width: 700px) {
  .grid {
    display: none;
  }
  .list {
    display: block;
  }
  .jump {
    display: inline-block;
  }
}
</style>
