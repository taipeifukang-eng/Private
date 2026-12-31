<script setup lang="ts">
// KPI：每人一塊，該月各週一段；兩間未達成的日子可以補原因；最下面是責任門市完成率與里程碑。
import { computed, reactive, watch } from "vue";
import type { CoverageKpi, MemberKpi, RotationOverview } from "../../../../lib/workspace/inventory-rotation/types";
import { rotationApi, type RunWrite } from "./api";
import RotationBar from "./RotationBar.vue";
import { coverageText, KPI_LABEL, kpiStatusText, kpiValue, memberName, noTargetText, shortDay } from "./view";

const props = defineProps<{ data: RotationOverview; run: RunWrite; busy: boolean }>();
const emit = defineEmits<{ dirty: [boolean] }>();

const list = computed(() => props.data.kpi ?? []);
const coverage = (c: CoverageKpi) => coverageText(c, props.data.month, props.data.today);
const noTarget = computed(() => noTargetText(props.data.target, props.data.targets));
const drafts = reactive<Record<string, string>>({});
const errors = reactive<Record<string, string>>({});
const key = (userId: string, day: string) => `${userId}|${day}`;
const noteOf = (userId: string, day: string) => props.data.dayNotes.find((n) => n.userId === userId && n.day === day);
const canNote = (userId: string) => props.data.caps.manage || userId === props.data.meId;
const changed = (k: string) => {
  const [userId, day] = k.split("|");
  return drafts[k] !== undefined && drafts[k] !== (noteOf(userId, day)?.reason ?? "");
};
watch(
  () => Object.keys(drafts).some(changed),
  (v) => emit("dirty", v),
);

async function save(k: MemberKpi, day: string) {
  const id = key(k.userId, day);
  const reason = (drafts[id] ?? "").trim();
  if (!reason) return void (errors[id] = "請填寫原因");
  errors[id] = "";
  const failed = await props.run(
    () =>
      rotationApi.saveDayNote({
        day,
        reason,
        version: noteOf(k.userId, day)?.version ?? null,
        ...(k.userId !== props.data.meId ? { userId: k.userId } : {}),
      }),
    `已儲存 ${shortDay(day)} 的原因`,
  );
  if (failed) errors[id] = failed.message;
  else delete drafts[id];
}
function reset(id: string) {
  delete drafts[id];
  errors[id] = "";
}
</script>

<template>
  <section>
    <article v-if="data.caps.manage && data.companyCoverage" class="card">
      <h2>全公司門市完成率（目前）</h2>
      <RotationBar :done="data.companyCoverage.done" :total="data.companyCoverage.total" label="全公司門市完成率" />
      <p class="state" :class="data.companyCoverage.status">{{ coverage(data.companyCoverage) }}</p>
    </article>
    <p v-if="!list.length" class="muted">
      {{ data.caps.manage ? "還沒有盤點人員，請先到「設定」新增。" : "這個月還沒有您的 KPI 資料。" }}
    </p>
    <p v-if="list.length && noTarget" class="notice">{{ noTarget }}</p>
    <article v-for="k in list" :key="k.userId" class="card">
      <h2>{{ memberName(data.members, k.userId) }}</h2>
      <section v-for="w in k.weeks" :key="w.start" class="week">
        <h3>{{ shortDay(w.start) }}～{{ shortDay(w.end) }}<small v-if="w.inProgress">　目前進度</small></h3>
        <p v-if="!w.applicable" class="muted">大盤週，不計 KPI。</p>
        <template v-else>
          <p class="muted">工作天 {{ w.workdays }} 天・支援扣除 {{ w.deductedDays }} 天・未達門檻的場次 {{ w.invalidSessions }} 場</p>
          <ul class="items">
            <li v-for="item in w.items" :key="item.key">
              <span class="muted">{{ KPI_LABEL[item.key] }}</span>
              <strong>{{ kpiValue(item.key, item.actual) }}</strong>
              <span>目標 {{ kpiValue(item.key, item.target) }}<template v-if="item.floor != null">（最低 {{ item.floor }}）</template></span>
              <span class="state" :class="item.status">{{ kpiStatusText(item, w.applicable, w.inProgress) }}</span>
            </li>
          </ul>
          <template v-if="w.unmetDays.length">
            <h4>未達兩間的日子</h4>
            <ul class="unmet">
              <li v-for="d in w.unmetDays" :key="d.day">
                <p>
                  <strong>{{ shortDay(d.day) }}</strong>
                  完成 {{ d.done }}／需 {{ d.required }} 間・{{ d.reason || "未寫原因" }}
                </p>
                <form v-if="canNote(k.userId)" @submit.prevent="save(k, d.day)">
                  <input
                    :value="drafts[key(k.userId, d.day)] ?? noteOf(k.userId, d.day)?.reason ?? ''"
                    maxlength="500"
                    placeholder="補上原因"
                    :aria-label="`${memberName(data.members, k.userId)} ${shortDay(d.day)} 未達原因`"
                    @input="drafts[key(k.userId, d.day)] = ($event.target as HTMLInputElement).value"
                  />
                  <button type="submit" class="primary" :disabled="busy || !changed(key(k.userId, d.day))">儲存原因</button>
                  <button v-if="changed(key(k.userId, d.day))" type="button" :disabled="busy" @click="reset(key(k.userId, d.day))">取消變更</button>
                </form>
                <p v-if="errors[key(k.userId, d.day)]" class="notice error" role="alert">{{ errors[key(k.userId, d.day)] }}</p>
              </li>
            </ul>
          </template>
        </template>
      </section>
      <section class="week">
        <h3>個人責任門市完成率（目前，{{ k.coverage.storeCount }} 間）</h3>
        <RotationBar :done="k.coverage.done" :total="k.coverage.total" :label="`${memberName(data.members, k.userId)} 責任門市完成率`" />
        <p class="state" :class="k.coverage.status">{{ coverage(k.coverage) }}</p>
      </section>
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
}
.items {
  list-style: none;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 10px;
}
.items li {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px;
}
.items strong {
  font-size: 22px;
}
.state {
  font-weight: 600;
}
.state.met {
  color: var(--primary);
}
.state.min {
  color: var(--ink);
}
.week {
  border-top: 1px solid var(--line);
  padding-top: 10px;
  margin-top: 10px;
}
.week h3 {
  margin: 0 0 4px;
}
.week p {
  margin: 4px 0;
}
.state.unmet {
  color: var(--danger);
}
.state.none {
  color: var(--muted);
}
.unmet {
  list-style: none;
  padding: 0;
}
.unmet li {
  border-top: 1px solid var(--line);
  padding: 4px 0;
  overflow-wrap: anywhere;
}
form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
form input {
  flex: 1 1 200px;
  width: auto;
  min-width: 0;
}
</style>
