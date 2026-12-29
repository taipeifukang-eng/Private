<script setup lang="ts">
// 金額表版本：admin 可新增／修改未使用的版本，其他人唯讀。
import { computed, ref } from "vue";
import PgDialog from "./PgDialog.vue";
import { useSubmit } from "./submit";
import { pgApi } from "../../lib/pharmacist-guarantee-api";
import { COUNTY_LIST, money, newRegionKey, rateLockText } from "../../lib/pharmacist-guarantee-view";
import { normalizeCounty, validateRegions } from "../../../../lib/workspace/pharmacist-guarantee/rates";
import type { PgOverview, PgRate, RegionRate } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{ overview: PgOverview }>();
const emit = defineEmits<{ changed: [string]; stale: [] }>();
const list = computed(() => [...props.overview.rates].sort((a, b) => b.effective_from.localeCompare(a.effective_from)));

interface RateForm {
  id: string;
  effective_from: string;
  renewal_use_new: boolean;
  note: string;
  regions: RegionRate[];
}
const form = ref<RateForm | null>(null);
const baseline = ref("");
const removing = ref<PgRate | null>(null);
const dirty = computed(() => !!form.value && JSON.stringify(form.value) !== baseline.value);
const problem = computed(() => {
  const f = form.value;
  if (!f) return "";
  if (!f.effective_from) return "請填寫生效日";
  return validateRegions(f.regions) ?? "";
});
const { busy, error, run } = useSubmit(() => emit("stale"));
function edit(rate: PgRate | null, copyOnly = false) {
  const source = rate ?? list.value[0];
  form.value = {
    id: rate && !copyOnly ? rate.id : "",
    effective_from: rate && !copyOnly ? rate.effective_from : "",
    renewal_use_new: rate && !copyOnly ? rate.renewal_use_new : false,
    note: rate && !copyOnly ? (rate.note ?? "") : "",
    regions: (source?.regions ?? []).map((r) => ({ ...r, counties: r.counties.map(normalizeCounty) })),
  };
  baseline.value = JSON.stringify(form.value);
  error.value = "";
}
function addRegion() {
  form.value!.regions.push({ key: newRegionKey(form.value!.regions), name: "", counties: [], y1: 0, y2: 0 });
}
async function save() {
  const f = form.value;
  if (!f || problem.value) return;
  const ok = await run(async () => {
    await pgApi.saveRate({
      version: props.overview.version,
      ...(f.id ? { id: f.id } : {}),
      effective_from: f.effective_from,
      renewal_use_new: f.renewal_use_new,
      regions: f.regions,
      note: f.note.trim() || null,
    });
  });
  if (ok) {
    form.value = null;
    emit("changed", "金額表已儲存");
  }
}
async function remove() {
  const target = removing.value;
  if (!target) return;
  if (await run(async () => void (await pgApi.deleteRate(target.id, props.overview.version)))) {
    removing.value = null;
    emit("changed", "已刪除金額表版本");
  }
}
</script>
<template>
  <section data-pg-rates>
    <div class="pg-row">
      <button v-if="overview.caps.admin" type="button" class="primary" data-new-rate @click="edit(null)">新增版本</button>
      <p v-else class="pg-hint" data-readonly>金額表僅供查看。</p>
    </div>
    <div v-for="r in list" :key="r.id" class="pg-rate">
      <h3>{{ r.effective_from }} 起生效</h3>
      <p class="pg-hint">自動續約改用新金額：{{ r.renewal_use_new ? "是" : "否" }}{{ r.note ? `｜公告說明：${r.note}` : "" }}</p>
      <div class="module-table">
        <table>
          <thead><tr><th>區</th><th>縣市</th><th class="pg-num">2 年（每月）</th><th class="pg-num">1 年（每月）</th></tr></thead>
          <tbody>
            <tr v-for="g in r.regions" :key="g.key">
              <td>{{ g.name }}</td><td>{{ g.counties.join("、") }}</td><td class="pg-num">{{ money(g.y2) }}</td><td class="pg-num">{{ money(g.y1) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="overview.caps.admin" class="pg-row">
        <template v-if="!r.locked && !r.in_use">
          <button type="button" data-edit-rate @click="edit(r)">修改</button>
          <button type="button" class="danger" data-delete-rate @click="removing = r">刪除</button>
        </template>
        <span v-else class="pg-hint">{{ rateLockText(r) }}</span>
      </div>
    </div>
    <PgDialog v-if="form" :title="form.id ? '修改金額表' : '新增金額表版本'" wide :dirty="dirty" :busy="busy" :error="error" @close="form = null">
      <div class="pg-form">
        <label>生效日（要晚於最後確認月份的月底）<input v-model="form.effective_from" type="date" data-effective /></label>
        <label class="pg-check"><input v-model="form.renewal_use_new" type="checkbox" />自動續約改用新金額</label>
        <label>公告說明<textarea v-model="form.note" rows="2" maxlength="2000"></textarea></label>
        <fieldset v-for="(g, i) in form.regions" :key="g.key">
          <legend>第 {{ i + 1 }} 區</legend>
          <label>區名稱<input v-model="g.name" data-region-name /></label>
          <label>2 年每月金額<input v-model.number="g.y2" type="number" min="1" step="1" /></label>
          <label>1 年每月金額<input v-model.number="g.y1" type="number" min="1" step="1" /></label>
          <div class="pg-counties">
            <label v-for="c in COUNTY_LIST" :key="c" class="pg-check"><input v-model="g.counties" type="checkbox" :value="c" />{{ c }}</label>
          </div>
          <div><button type="button" class="danger" :disabled="form.regions.length < 2" @click="form.regions.splice(i, 1)">移除這一區</button></div>
        </fieldset>
        <div><button type="button" @click="addRegion">新增一區</button></div>
      </div>
      <p v-if="problem" class="pg-hint" data-problem>{{ problem }}</p>
      <template #actions>
        <button type="button" class="primary" data-submit :disabled="busy || !!problem || !dirty" @click="save">儲存</button>
      </template>
    </PgDialog>
    <PgDialog v-if="removing" title="刪除金額表版本" :busy="busy" :error="error" @close="removing = null">
      <p>確認刪除 {{ removing.effective_from }} 起生效的版本？</p>
      <template #actions><button type="button" class="primary danger" data-submit :disabled="busy" @click="remove">確認刪除</button></template>
    </PgDialog>
  </section>
</template>
