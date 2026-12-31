<script setup lang="ts">
// 支援日：登記、狀態、主管核可／退回。
import { computed, ref, watch } from "vue";
import type { RotationOverview, RotationSupportDay } from "../../../../lib/workspace/inventory-rotation/types";
import { rotationApi, type RunWrite } from "./api";
import { SUPPORT_REASON_TEXT, SUPPORT_STATUS_TEXT, decidablePending, memberName, shortDay, weekdayText } from "./view";

const props = defineProps<{ data: RotationOverview; run: RunWrite; busy: boolean }>();
const emit = defineEmits<{ dirty: [boolean] }>();

const blank = () => ({ userId: "", day: "", fraction: 1, reasonType: "work", note: "" });
const form = ref(blank());
const error = ref("");
const listError = ref("");
const notes = ref<Record<string, string>>({});
const activeMembers = computed(() => props.data.members.filter((m) => m.isActive));
const meActive = computed(() => activeMembers.value.some((m) => m.userId === props.data.meId));
const canAdd = computed(() => (props.data.caps.manage ? activeMembers.value.length > 0 : meActive.value));
const targetId = computed(() => form.value.userId || (meActive.value ? props.data.meId : activeMembers.value[0]?.userId || ""));
const rows = computed(() =>
  props.data.supportDays
    .filter((d) => props.data.caps.manage || d.userId === props.data.meId)
    .slice()
    .sort((a, b) => a.day.localeCompare(b.day)),
);
/** 其他月份的待核可排在本月清單上方，主管不用逐月找。 */
const groups = computed(() =>
  [
    {
      title: "其他月份待核可",
      rows: decidablePending(props.data.pendingSupport, props.data.meId).filter((d) => d.day.slice(0, 7) !== props.data.month),
    },
    { title: "", rows: rows.value },
  ].filter((g) => g.rows.length),
);
watch(
  [form, notes],
  () => emit("dirty", !!form.value.day || !!form.value.note.trim() || Object.values(notes.value).some((v) => v.trim())),
  { deep: true },
);

async function add() {
  const f = form.value;
  if (!f.day) return void (error.value = "請選擇日期");
  if (f.day.slice(0, 7) === props.data.month && !props.data.workdays.includes(f.day)) return void (error.value = "支援日只能登記工作天");
  error.value = "";
  const failed = await props.run(
    () =>
      rotationApi.addSupport({
        day: f.day,
        fraction: f.fraction,
        reasonType: f.reasonType,
        note: f.note.trim() || null,
        ...(targetId.value !== props.data.meId ? { userId: targetId.value } : {}),
      }),
    "支援日已送出，待主管核可" + (f.day.slice(0, 7) === props.data.month ? "" : "（切換到該月份可查看）"),
  );
  if (failed) error.value = failed.message;
  else form.value = blank();
}

const canDecide = (d: RotationSupportDay) => props.data.caps.manage && d.userId !== props.data.meId && d.status === "pending";
const canCancel = (d: RotationSupportDay) =>
  (d.status === "pending" && (d.userId === props.data.meId || props.data.caps.manage)) || (d.status === "approved" && props.data.caps.manage);

async function decide(d: RotationSupportDay, action: "approve" | "reject" | "cancel") {
  listError.value = "";
  const done = { approve: "已核可", reject: "已退回", cancel: "已取消" }[action];
  const failed = await props.run(
    () => rotationApi.decideSupport(d.id, { action, note: notes.value[d.id]?.trim() || null, version: d.version }),
    `${shortDay(d.day)} 支援日${done}`,
  );
  if (failed) listError.value = failed.message;
  else delete notes.value[d.id];
}
</script>

<template>
  <section>
    <form v-if="canAdd" class="module-filters" novalidate @submit.prevent="add">
      <label v-if="data.caps.manage"
        >人員<select :value="targetId" @change="form.userId = ($event.target as HTMLSelectElement).value">
          <option v-for="m in activeMembers" :key="m.userId" :value="m.userId">{{ m.name }}</option>
        </select></label
      >
      <label>日期<input v-model="form.day" type="date" /></label>
      <label
        >天數<select v-model.number="form.fraction">
          <option :value="1">全天</option>
          <option :value="0.5">半天</option>
        </select></label
      >
      <label
        >事由<select v-model="form.reasonType">
          <option v-for="(text, k) in SUPPORT_REASON_TEXT" :key="k" :value="k">{{ text }}</option>
        </select></label
      >
      <label>說明（選填）<input v-model="form.note" maxlength="500" /></label>
      <button type="submit" class="primary" :disabled="busy">登記支援日</button>
      <button v-if="form.day || form.note" type="button" :disabled="busy" @click="form = blank()">清除</button>
    </form>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <p class="muted">以下是 {{ data.month }} 的支援日。核可後才會扣減目標；不能核可自己的支援日。</p>
    <p v-if="listError" class="notice error" role="alert">{{ listError }}</p>
    <p v-if="!rows.length" class="muted">這個月沒有支援日紀錄。</p>
    <template v-for="g in groups" :key="g.title">
    <h3 v-if="g.title">{{ g.title }}（{{ g.rows.length }}）</h3>
    <h3 v-else-if="groups.length > 1">{{ data.month }}</h3>
    <ul class="rows" :class="{ other: g.title }">
      <li v-for="d in g.rows" :key="d.id">
        <p>
          <strong>{{ g.title ? `${d.day.slice(0, 4)}/` : "" }}{{ shortDay(d.day) }}（{{ weekdayText(d.day) }}）{{ d.fraction === 1 ? "全天" : "半天" }}</strong>
          <span v-if="data.caps.manage">{{ memberName(data.members, d.userId) }}</span>
          <span>{{ SUPPORT_REASON_TEXT[d.reasonType] || d.reasonType }}</span>
          <span class="state">{{ SUPPORT_STATUS_TEXT[d.status] }}</span>
        </p>
        <p v-if="d.note || d.decideNote" class="muted">{{ d.note }}{{ d.decideNote ? `　主管說明：${d.decideNote}` : "" }}</p>
        <div v-if="canDecide(d) || canCancel(d)" class="acts">
          <input v-if="canDecide(d)" v-model="notes[d.id]" maxlength="500" placeholder="核可／退回說明（選填）" :aria-label="`${shortDay(d.day)} 審核說明`" />
          <template v-if="canDecide(d)">
            <button type="button" class="primary" :disabled="busy" @click="decide(d, 'approve')">核可</button>
            <button type="button" :disabled="busy" @click="decide(d, 'reject')">退回</button>
          </template>
          <button v-if="canCancel(d)" type="button" class="danger" :disabled="busy" @click="decide(d, 'cancel')">取消支援日</button>
        </div>
      </li>
    </ul>
    </template>
  </section>
</template>

<style scoped>
.rows {
  list-style: none;
  padding: 0;
}
.rows li {
  border-bottom: 1px solid var(--line);
  padding: 6px 0;
  overflow-wrap: anywhere;
}
.rows p {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin: 6px 0;
}
.state {
  font-weight: 600;
}
.acts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.acts input {
  flex: 1 1 180px;
  width: auto;
  min-width: 0;
}
</style>
