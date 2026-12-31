<script setup lang="ts">
import { computed, ref } from "vue";
import NewContractDialog from "./NewContractDialog.vue";
import { CONTRACT_STATUS, TERM_LABEL, byFranchise, contractStatusText, emptyFilter, filterContracts, isFranchisePharmacist, money } from "../../lib/pharmacist-guarantee-view";
import type { PgOverview } from "../../../../lib/workspace/pharmacist-guarantee/wire";

const props = defineProps<{ overview: PgOverview; franchise?: boolean }>();
const emit = defineEmits<{ changed: [string]; stale: []; view: [string] }>();
const filter = ref(emptyFilter());
const contracts = computed(() => byFranchise(props.overview.contracts, !!props.franchise));
const list = computed(() => filterContracts(contracts.value, filter.value));
const regions = computed(() => {
  const map = new Map<string, string>();
  for (const c of contracts.value) map.set(c.region_key, c.region_name);
  return Array.from(map, ([key, name]) => ({ key, name }));
});
const creating = ref(false);
function created(employeeCode: string) {
  creating.value = false;
  emit("changed", isFranchisePharmacist(employeeCode) ? "已新增合約。這位是加盟店藥師，請到「加盟店藥師」分頁查看。" : "已新增合約");
}
</script>
<template>
  <section data-pg-contracts>
    <div class="pg-row pg-toolbar">
      <label>搜尋藥師<input v-model="filter.search" type="search" data-search placeholder="員編或姓名" /></label>
      <label>狀態
        <select v-model="filter.status"><option value="">全部</option><option v-for="(label, key) in CONTRACT_STATUS" :key="key" :value="key">{{ label }}</option></select>
      </label>
      <label>年限<select v-model="filter.term"><option value="">全部</option><option value="1">1 年</option><option value="2">2 年</option></select></label>
      <label>區<select v-model="filter.region"><option value="">全部</option><option v-for="r in regions" :key="r.key" :value="r.key">{{ r.name }}</option></select></label>
      <label>到期月<input v-model="filter.due" type="month" /></label>
      <button type="button" @click="filter = emptyFilter()">清除條件</button>
      <button v-if="!franchise && overview.caps.edit" type="button" class="primary" data-new-contract @click="creating = true">新增合約</button>
      <span class="pg-hint">符合 {{ list.length }} 份</span>
    </div>
    <div class="module-table">
      <table class="pg-nowrap">
        <thead>
          <tr>
            <th>員編／姓名</th><th>目前門市</th><th>區</th><th>年限</th><th>起算月</th><th>第幾期第幾月</th><th>到期月</th>
            <th class="pg-num">月額</th><th class="pg-num">已發累計</th><th>狀態</th><th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in list" :key="c.id">
            <td>{{ c.employee_name }}<small>{{ c.employee_code }}</small></td>
            <td>{{ c.current_store_code }} {{ c.current_store_name }}</td>
            <td>{{ c.region_name }}</td>
            <td>{{ TERM_LABEL(c.term_years) }}</td>
            <td>{{ c.start_month }}</td>
            <td>第 {{ c.term_no }} 期第 {{ c.term_month_no }} 月</td>
            <td>{{ c.end_type ? c.last_month || "—" : c.due_month }}<small v-if="c.end_type">最後服務月</small></td>
            <td class="pg-num">{{ money(c.current_amount) }}</td>
            <td class="pg-num">{{ money(c.paid_total) }}</td>
            <td>{{ contractStatusText(c) }}<small v-if="c.needs_end_date">離職日未填</small></td>
            <td><button type="button" data-view @click="emit('view', c.id)">明細</button></td>
          </tr>
          <tr v-if="!list.length"><td colspan="11">沒有符合條件的合約</td></tr>
        </tbody>
      </table>
    </div>
    <NewContractDialog v-if="creating" :version="overview.version" @close="creating = false" @done="created" @stale="emit('stale')" />
  </section>
</template>
