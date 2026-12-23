<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { api, taiwanMonth } from "../api";
import Modal from "./Modal.vue";
import { nextSort, sortRows, type SortDirection } from "../employee-purchases-view";

// 員工購物「離職前員購」分頁：需另外勾選 employee_purchase.leavers（沒有權限時 EmployeePurchases.vue 不會顯示本分頁）。
// 比對規則在 lib/workspace/purchase-leavers.ts。
const WINDOWS = [["1", "離職日往前 1 個月"], ["3", "離職日往前 3 個月"], ["6", "離職日往前 6 個月"], ["all", "全部期間"]];
const BUCKETS: Record<string, string> = { before: "離職前", after: "離職後", family_before: "親屬・離職前", family_after: "親屬・離職後", pending: "待確認" };
// 欄位標題與排序鍵；「離職後購買」「親屬購買」「待確認」依金額排序。
const COLUMNS: [string, string, boolean][] = [["store_code", "門市", false], ["employee_code", "員編", false], ["employee_name", "姓名", false], ["position", "職稱", false], ["resigned_on", "離職日", false],
  ["before_count", "離職前筆數", true], ["before_amount", "離職前金額", true], ["before_profit", "離職前毛利", true], ["after_amount", "離職後購買", true], ["family_amount", "親屬購買", true], ["pending_amount", "待確認", true]];
const sorting = ref<{ key: string; direction: SortDirection }>({ key: "", direction: 0 });
const now = taiwanMonth();
const from = ref(now.slice(0, 4) + "-01"), to = ref(now), span = ref("3"), search = ref("");
const data = ref<any>(null), shown = ref({ from: "", to: "", span: "" }), loading = ref(false), error = ref("");
const money = (n: any) => Math.round(Number(n || 0)).toLocaleString("zh-TW");
const qty = (n: any) => Number(n || 0).toLocaleString("zh-TW", { maximumFractionDigits: 2 });
const spanLabel = (v: string) => WINDOWS.find((w) => w[0] === v)?.[1] || "";
const storeOf = (r: any) => `${r.store_code} ${r.store_name}`.trim() || "—";

let seq = 0;
async function load() {
  const mine = ++seq, q = { from: from.value, to: to.value, span: span.value };
  loading.value = true;
  error.value = "";
  try {
    const r = await api("employee-purchases/leavers?" + new URLSearchParams({ from: q.from, to: q.to, window: q.span }), { signal: AbortSignal.timeout(60000) });
    if (mine !== seq) return;
    data.value = r;
    shown.value = q;
  } catch (e: any) {
    if (mine === seq) error.value = e.message;
  } finally {
    if (mine === seq) loading.value = false;
  }
}
onMounted(load);

const rows = computed<any[]>(() => {
  const k = search.value.trim().toLowerCase();
  const found = (data.value?.rows || []).filter((r: any) => !k || [r.employee_code, r.employee_name, r.store_code, r.store_name].some((x) => String(x || "").toLowerCase().includes(k)));
  return sortRows(found, sorting.value.key, sorting.value.direction);
});
const sum = (key: string) => rows.value.reduce((s, r) => s + Number(r[key] || 0), 0);

const picked = ref<any>(null), detail = ref<any>(null), detailError = ref("");
async function open(r: any) {
  picked.value = r;
  detail.value = null;
  detailError.value = "";
  try {
    const d = await api("employee-purchases/leavers/detail?" + new URLSearchParams({ id: r.id, window: shown.value.span }));
    if (picked.value?.id === r.id) detail.value = d;
  } catch (e: any) {
    if (picked.value?.id === r.id) detailError.value = e.message;
  }
}

const exporting = ref(false);
async function exportExcel() {
  exporting.value = true;
  error.value = "";
  try {
    const XLSX = await import("xlsx");
    const head = ["離職月份", "離職日", "復職日", "門市代號", "門市", "員工編號", "姓名", "職稱", "離職前筆數", "離職前金額", "離職前毛利", "離職後筆數", "離職後金額", "離職後毛利", "親屬離職前筆數", "親屬離職前金額", "親屬離職前毛利", "親屬離職後筆數", "親屬離職後金額", "親屬離職後毛利", "待確認筆數（僅姓名相同）", "待確認金額（未計入）", "待確認毛利（未計入）"];
    const body = rows.value.map((r) => [r.resigned_on.slice(0, 7), r.resigned_on, r.returned_on || "", r.store_code, r.store_name, r.employee_code, r.employee_name, r.position,
      r.before_count, r.before_amount, r.before_profit, r.after_count, r.after_amount, r.after_profit, r.family_before_count, r.family_before_amount, r.family_before_profit,
      r.family_after_count, r.family_after_amount, r.family_after_profit, r.pending_count, r.pending_amount, r.pending_profit]);
    const sheet = XLSX.utils.aoa_to_sheet([[`離職月份 ${shown.value.from}～${shown.value.to}　離職前期間：${spanLabel(shown.value.span)}`], head, ...body]);
    sheet["!cols"] = head.map((h) => ({ wch: Math.max(10, h.length * 2) }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "離職前員購");
    const url = URL.createObjectURL(new Blob([XLSX.write(book, { type: "array", bookType: "xlsx" })]));
    const a = document.createElement("a");
    a.href = url;
    a.download = `離職前員購_${shown.value.from}_${shown.value.to}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    error.value = "匯出失敗，請再試一次";
  } finally {
    exporting.value = false;
  }
}
</script>
<template>
  <section aria-label="離職前員購" data-testid="purchase-leavers">
    <form class="bar" @submit.prevent="load">
      <label>離職月份（起）<input v-model="from" type="month" required /></label>
      <label>離職月份（訖）<input v-model="to" type="month" required /></label>
      <label>離職前期間<select v-model="span"><option v-for="[v, t] in WINDOWS" :key="v" :value="v">{{ t }}</option></select></label>
      <button class="primary" :disabled="loading">{{ loading ? "查詢中…" : "查詢" }}</button>
      <button type="button" :disabled="loading || exporting || !rows.length" @click="exportExcel">{{ exporting ? "匯出中…" : "匯出 Excel" }}</button>
    </form>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <template v-if="data">
      <p class="muted">離職 {{ shown.from }}～{{ shown.to }} · {{ spanLabel(shown.span) }} · 這段期間離職 {{ data.resigned_count }} 人，有員購紀錄 {{ data.rows.length }} 人</p>
      <p v-if="data.missing_months.length" class="notice" data-testid="leavers-missing">這些月份沒有匯入員購資料，金額可能偏少：{{ data.missing_months.join("、") }}</p>
      <dl class="sums">
        <div><dt>離職前金額</dt><dd>{{ money(sum("before_amount")) }}</dd></div>
        <div><dt>離職前毛利</dt><dd>{{ money(sum("before_profit")) }}</dd></div>
        <div><dt>離職後金額</dt><dd :class="{ bad: sum('after_count') }">{{ money(sum("after_amount")) }}</dd></div>
        <div><dt>親屬離職前</dt><dd>{{ money(sum("family_before_amount")) }}</dd></div>
        <div><dt>親屬離職後</dt><dd :class="{ bad: sum('family_after_count') }">{{ money(sum("family_after_amount")) }}</dd></div>
        <div><dt>待確認（未計入）</dt><dd>{{ money(sum("pending_amount")) }}</dd></div>
      </dl>
      <div class="bar"><label>搜尋員工或門市<input v-model="search" type="search" placeholder="員編、姓名或門市" /></label><span>符合 {{ rows.length }} 人</span></div>
      <div class="module-table">
        <table>
          <thead><tr>
            <th v-for="[key, label, num] in COLUMNS" :key="key" :class="{ n: num }" :aria-sort="sorting.key === key && sorting.direction ? (sorting.direction === 1 ? 'ascending' : 'descending') : 'none'">
              <button type="button" class="sort" @click="sorting = nextSort(sorting, key)">{{ label }} {{ sorting.key === key && sorting.direction ? (sorting.direction === 1 ? "↑" : "↓") : "↕" }}</button>
            </th><th>操作</th>
          </tr></thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id">
              <td>{{ storeOf(r) }}</td><td>{{ r.employee_code }}</td><td>{{ r.employee_name }}</td><td>{{ r.position || "—" }}</td>
              <td>{{ r.resigned_on }}<small v-if="r.returned_on">已復職 {{ r.returned_on }}</small></td>
              <td class="n">{{ money(r.before_count) }}</td><td class="n"><b>{{ money(r.before_amount) }}</b></td><td class="n">{{ money(r.before_profit) }}</td>
              <td class="n"><span v-if="r.after_count" class="bad">{{ money(r.after_amount) }}（{{ r.after_count }} 筆）</span><template v-else>—</template></td>
              <td class="n">
                <template v-if="r.family_before_count">{{ money(r.family_before_amount) }}（{{ r.family_before_count }} 筆）</template>
                <span v-if="r.family_after_count" class="bad after">離職後 {{ money(r.family_after_amount) }}（{{ r.family_after_count }} 筆）</span>
                <template v-if="!r.family_before_count && !r.family_after_count">—</template>
              </td>
              <td class="n"><template v-if="r.pending_count">{{ money(r.pending_amount) }}（{{ r.pending_count }} 筆）</template><template v-else>—</template></td>
              <td><button @click="open(r)">查看明細</button></td>
            </tr>
            <tr v-if="!rows.length"><td colspan="12">{{ data.rows.length ? "沒有符合搜尋的人員" : "這段期間的離職人員沒有員購紀錄" }}</td></tr>
          </tbody>
        </table>
      </div>
      <p class="muted">離職日當天的購買算離職前。「親屬購買」是用員工親屬卡買的，沒有計入本人金額；員工離職後，親屬卡也不能再使用，所以離職後的購買以紅字標示。「待確認」只有姓名相同、員工編號對不到，可能是同名的別人，所以沒有計入金額。</p>
    </template>
    <Modal v-if="picked" :title="`${picked.employee_name} · 離職前員購明細`" wide @cancel="picked = null">
      <p>{{ picked.employee_code }} · {{ storeOf(picked) }} · 離職日 {{ picked.resigned_on }} · {{ spanLabel(shown.span) }}</p>
      <p v-if="detailError" class="notice error" role="alert">{{ detailError }} <button @click="open(picked)">重試</button></p>
      <p v-else-if="!detail" role="status">載入中…</p>
      <template v-else>
        <h3>各月金額與毛利</h3>
        <div class="module-table"><table data-testid="leavers-months"><thead><tr><th>月份</th><th v-for="(label, key) in BUCKETS" :key="key" class="n">{{ label }}</th></tr></thead><tbody>
          <tr v-for="m in detail.months" :key="m.month"><td>{{ m.month }}</td>
            <td v-for="(label, key) in BUCKETS" :key="key" class="n" :class="{ bad: String(key).endsWith('after') && m[`${key}_count`] }"><template v-if="m[`${key}_count`]">{{ money(m[`${key}_amount`]) }}<small>毛利 {{ money(m[`${key}_profit`]) }}</small></template><template v-else>—</template></td>
          </tr>
        </tbody></table></div>
        <h3>商品明細</h3>
        <div class="module-table"><table data-testid="leavers-items"><thead><tr><th>分類</th><th>購物門市</th><th>品號</th><th>品名</th><th class="n">筆數</th><th class="n">數量</th><th class="n">毛利</th><th class="n">金額</th></tr></thead><tbody>
          <tr v-for="(x, i) in detail.items" :key="i"><td :class="{ bad: x.bucket === 'after' || x.bucket === 'family_after' }">{{ BUCKETS[x.bucket] }}</td><td>{{ x.store }}</td><td>{{ x.product_code }}</td><td>{{ x.product_name }}</td><td class="n">{{ x.count }}</td><td class="n">{{ qty(x.quantity) }}</td><td class="n">{{ money(x.profit) }}</td><td class="n">{{ money(x.amount) }}</td></tr>
        </tbody></table></div>
      </template>
      <footer class="end"><button @click="picked = null">關閉</button></footer>
    </Modal>
  </section>
</template>
<style scoped>
.bar{display:flex;align-items:end;gap:12px;flex-wrap:wrap;margin:22px 0}label{display:flex;flex-direction:column;gap:7px}input,select{padding:10px;border:1px solid var(--line);border-radius:4px;background:var(--surface);color:var(--ink)}
.after{display:block}.muted,small{color:var(--muted)}small{display:block}.notice{padding:14px;background:var(--soft);border-left:3px solid var(--primary)}.error,.bad{color:#a32a23}
.sums{display:flex;gap:42px;flex-wrap:wrap;padding:18px 0;margin:18px 0;border-block:1px solid var(--line)}.sums dd{margin:6px 0 0;font-size:20px;font-weight:700}
table{width:100%;border-collapse:collapse}th,td{padding:12px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}th{background:var(--soft)}.sort{background:transparent;border:0;padding:0;color:inherit;font:inherit}.n{text-align:right;font-variant-numeric:tabular-nums}
h3{font-size:16px;margin:22px 0 10px}.end{display:flex;justify-content:flex-end;margin-top:20px}@media(max-width:760px){.bar label{width:100%}.sums{gap:20px}}
</style>
