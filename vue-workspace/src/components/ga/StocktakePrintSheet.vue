<script setup lang="ts">
import { computed, ref } from "vue";
import { api } from "../../api";
import GaPrintOutput from "./GaPrintOutput.vue";
import { printDateTime, usePrintJob } from "../../lib/ga-print";
import { STOCKTAKE_TYPE_LABEL, type PlanDetail, type StocktakeItem } from "../../lib/ga-stocktakes";

// 盤點表（A4 橫式）：依盤點單位（門市／部門／地點）分頁，每個單位一份，表頭每頁重複；
// 欄位：財產編號／設備卡號、品號、名稱規格、保管、位置、應盤數、實盤勾選、備註；單位最後有盤點人／複盤人簽名欄。
// 資料用差異報告 API 一次取全部項目（不受畫面上的篩選影響）。清冊外盤盈（盤點時才新增的）不印。
const props = defineProps<{ plan: PlanDetail }>();
const job = usePrintJob();
const items = ref<StocktakeItem[]>([]);
const loading = ref(false);
const error = ref("");
const printedAt = ref("");

const byUnit = computed(() => {
  const map = new Map<string, StocktakeItem[]>();
  for (const u of props.plan.units) map.set(u.id, []);
  for (const i of items.value) if (i.item_kind !== "SURPLUS") map.get(i.unit_id)?.push(i);
  const key = (i: StocktakeItem) => [i.snap_location || "", i.property_no || i.asset_code || i.part_code || "", i.item_name].join("\u0001");
  return props.plan.units.map((u) => ({ unit: u, rows: (map.get(u.id) || []).slice().sort((a, b) => key(a).localeCompare(key(b), "zh-Hant")) }));
});
const spec = (i: StocktakeItem) => [i.brand_model, i.serial_number ? `序號 ${i.serial_number}` : ""].filter(Boolean).join(" ／ ");
const expected = (i: StocktakeItem) => (i.item_kind === "QUANTITY" ? `${i.system_qty ?? 0} ${i.base_unit || ""}`.trim() : "1");

async function print() {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    items.value = (await api<{ data: StocktakeItem[] }>(`general-affairs/stocktakes/${props.plan.id}/report?diffOnly=0`)).data;
    printedAt.value = printDateTime(new Date().toISOString());
    await job.run();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <button type="button" :disabled="loading" data-testid="stocktake-print" @click="print">{{ loading ? "準備列印…" : "列印盤點表" }}</button>
  <span v-if="error" class="notice error" role="alert" data-testid="stocktake-print-error">{{ error }}</span>
  <GaPrintOutput v-if="job.active.value" page="landscape" :footer="`盤點表 ${plan.plan_no}　列印 ${printedAt}`">
    <section v-for="(g, n) in byUnit" :key="g.unit.id" class="sp-unit" data-testid="stocktake-print-unit">
      <table class="sp-table">
        <colgroup><col style="width: 9mm" /><col style="width: 42mm" /><col style="width: 22mm" /><col style="width: 56mm" /><col style="width: 30mm" /><col style="width: 34mm" /><col style="width: 16mm" /><col style="width: 34mm" /><col /></colgroup>
        <thead>
          <tr class="sp-title">
            <th colspan="9">
              <span class="sp-h1">設備盤點表</span>
              <span>計畫：{{ plan.name }}（{{ plan.plan_no }}）　基準日：{{ plan.base_date }}　{{ STOCKTAKE_TYPE_LABEL[plan.stocktake_type] }}</span>
              <span class="sp-unit-name">盤點單位：{{ g.unit.label }}（{{ g.rows.length }} 項）　第 {{ n + 1 }} / {{ byUnit.length }} 單位</span>
            </th>
          </tr>
          <tr class="sp-cols"><th>#</th><th>財產編號<br />設備卡號</th><th>品號</th><th>名稱／規格</th><th>保管（單位／人）</th><th>位置</th><th>應盤數</th><th>實盤（請勾選）</th><th>備註</th></tr>
        </thead>
        <tbody>
          <tr v-for="(i, k) in g.rows" :key="i.id" data-testid="stocktake-print-row">
            <td class="c">{{ k + 1 }}</td>
            <td class="mono"><div v-if="i.property_no">{{ i.property_no }}</div><div v-if="i.asset_code"><small>{{ i.asset_code }}</small></div></td>
            <td class="mono">{{ i.part_code || "" }}</td>
            <td><b>{{ i.item_name }}</b><br /><small>{{ spec(i) }}</small></td>
            <td>{{ i.snap_custodian || "" }}</td>
            <td>{{ i.snap_location || "" }}</td>
            <td class="c">{{ expected(i) }}</td>
            <td class="c"><template v-if="i.item_kind === 'QUANTITY'">實數 <u class="blank"></u></template><template v-else>□ 在　□ 不在</template></td>
            <td></td>
          </tr>
          <tr v-if="!g.rows.length"><td colspan="9" class="c">這個單位的清冊沒有項目</td></tr>
        </tbody>
      </table>
      <div class="sp-sign">
        <div><span>盤點人簽名</span><i></i><small>日期：　　年　　月　　日</small></div>
        <div><span>複盤人簽名</span><i></i><small>日期：　　年　　月　　日</small></div>
        <div><span>單位主管／店長確認</span><i></i><small>日期：　　年　　月　　日</small></div>
      </div>
    </section>
  </GaPrintOutput>
</template>

<style>
@media print {
  .sp-unit { break-after: page; }
  .sp-unit:last-child { break-after: auto; }
  .sp-table { table-layout: fixed; font-size: 9pt; }
  .sp-table th, .sp-table td { border: 1px solid #555; padding: 1.8mm 1.6mm; vertical-align: top; text-align: left; overflow-wrap: anywhere; word-break: break-word; }
  .sp-table .sp-cols th { background: #e5e7eb; font-size: 8.5pt; }
  .sp-table tbody tr:last-child td { border-bottom: 1px solid #555; }
  .sp-table .sp-title th { background: #fff; border: 0; border-bottom: 1.5px solid #111; padding: 0 0 2mm; display: table-cell; }
  .sp-title th span { display: block; font-weight: 400; font-size: 9pt; color: #333; }
  .sp-title th .sp-h1 { font-size: 15pt; font-weight: 700; color: #111; }
  .sp-title th .sp-unit-name { font-size: 11pt; font-weight: 700; color: #111; margin-top: 1mm; }
  .sp-table td.c { text-align: center; }
  .sp-table td.mono { font-family: Consolas, "Courier New", monospace; }
  .sp-table tbody tr { min-height: 11mm; }
  .sp-table small { color: #444; font-size: 8pt; }
  .sp-table .blank { display: inline-block; width: 12mm; border-bottom: 1px solid #111; }
  .sp-sign { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10mm; margin-top: 6mm; break-inside: avoid; }
  .sp-sign span { font-weight: 700; display: block; }
  .sp-sign i { display: block; height: 16mm; border-bottom: 1px solid #111; margin: 2mm 0; }
}
</style>
