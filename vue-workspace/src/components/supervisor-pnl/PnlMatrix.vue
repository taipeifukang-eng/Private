<script setup lang="ts">
// 損益矩陣：科目在左（sticky）、門市在上（兩列 sticky 表頭）。
// 對照版每店並排「督導｜總部」（可加差異欄），營收毛利額與營收毛利率格可點選（單店欄；營業額不可點，由毛利額÷毛利率反推）；定案版每店一欄，未定案灰斜體。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { PNL_ROWS, type PnlRowDef } from "../../../../lib/workspace/supervisor-pnl/rows";
import type { PickSide, PnlSide, StoreMonthRow } from "../../../../lib/workspace/supervisor-pnl/types";
import type { PnlLine } from "../../../../lib/workspace/supervisor-pnl/calc";
import {
  cellTags,
  diffValue,
  exceptionKeys,
  fmtCell,
  fmtDiff,
  fmtInt,
  indexRowsByStore,
  isUndecided,
  pickState,
  sideEmpty,
  type PickItem,
  type PnlColumn,
} from "../../lib/supervisor-pnl-view";

const props = defineProps<{
  columns: PnlColumn[];
  view: "cmp" | "final";
  diff: boolean;
  periodLabel: string;
  rows: StoreMonthRow[];
  year: number;
  months: number[];
  canPick: boolean;
  canEdit: boolean;
  dense: boolean;
  focus: boolean;
}>();
const emit = defineEmits<{ pick: [col: PnlColumn, item: PickItem, side: PickSide]; edit: [col: PnlColumn] }>();

const wrap = ref<HTMLElement>();
const table = ref<HTMLElement>();
const span = computed(() => (props.view === "final" ? 1 : props.diff ? 3 : 2));

const byStore = computed(() => indexRowsByStore(props.rows));
/** 每欄的點選狀態與例外科目，一次算好（避免每格重算） */
const meta = computed(() => {
  const m = new Map<string, { sel: Record<string, string>; exc: Set<string> }>();
  for (const c of props.columns) {
    const sel: Record<string, string> = {};
    if (props.view === "cmp") {
      for (const item of ["margin", "gp"] as const)
        for (const side of ["hq", "sup"] as const) sel[`${item}:${side}`] = pickState(props.rows, props.year, c.storeIds, props.months, item, side);
    }
    m.set(c.key, { sel, exc: exceptionKeys(byStore.value, c.storeIds, props.months) });
  }
  return m;
});

const colCls = (c: PnlColumn) => (c.kind === "total" ? "gt" : c.kind === "sub" ? "st" : "");
const lineOf = (c: PnlColumn, side: PnlSide): PnlLine => c[side];

function cellText(row: PnlRowDef, c: PnlColumn, side: PnlSide): string {
  const line = lineOf(c, side);
  if (sideEmpty(line, side)) return "—";
  return fmtCell(row, line, side);
}
/** 採用後營業額（反推）：每店兩欄合併顯示定案營業額 */
function adoptedText(c: PnlColumn, row: PnlRowDef): string {
  if (row.key) return c.final.n === 0 ? "—" : fmtCell(row, c.final, "final");
  return c.final.n === 0 ? "—" : fmtInt(c.final.revenue);
}
function neg(row: PnlRowDef, c: PnlColumn, side: PnlSide): string {
  // 採用後淨利／稅後損益列帶 key，跟原列一樣依正負上色
  const k = row.key ?? row.id;
  if (k !== "net" && k !== "after") return "";
  if (side === "final" && c.final.n === 0) return "";
  const v = lineOf(c, side)[k as "net" | "after"];
  return v < 0 ? "neg" : v > 0 ? "pos" : "";
}
function tags(row: PnlRowDef, c: PnlColumn, side: PnlSide) {
  const out = cellTags(row.id, lineOf(c, side), side);
  if (row.template && side !== "hq" && meta.value.get(c.key)?.exc.has(row.id)) out.push({ text: "例外", cls: "warn" });
  return out;
}
function diffText(row: PnlRowDef, c: PnlColumn): string {
  if (!row.diff || sideEmpty(c.sup, "sup") || sideEmpty(c.hq, "hq")) return row.diff ? "—" : "";
  return fmtDiff(row, diffValue(row, c.sup, c.hq));
}
function diffCls(row: PnlRowDef, c: PnlColumn): string {
  if (!row.diff || sideEmpty(c.sup, "sup") || sideEmpty(c.hq, "hq")) return "";
  const v = diffValue(row, c.sup, c.hq);
  return v == null || v === 0 ? "" : v < 0 ? "neg" : "pos";
}
function selCls(row: PnlRowDef, c: PnlColumn, side: PickSide): string {
  if (!row.pick) return "";
  const s = meta.value.get(c.key)?.sel[`${row.pick}:${side}`] ?? "";
  return s;
}
/** 只有單店欄可點（不再有區小計、全區合計整批點選）；毛利率那邊沒有可用毛利率不能點（顯示「—」） */
function pickable(row: PnlRowDef, c: PnlColumn, side: PickSide): boolean {
  if (!props.canPick || !row.pick || c.kind !== "store") return false;
  const line = side === "hq" ? c.hq : c.sup;
  if (sideEmpty(line, side)) return false;
  return row.pick === "margin" ? line.pickMargin != null : true;
}
function onPick(row: PnlRowDef, c: PnlColumn, side: PickSide) {
  if (pickable(row, c, side) && row.pick) emit("pick", c, row.pick, side);
}
const pickTitle = (row: PnlRowDef, side: PickSide) =>
  `點選：${row.pick === "margin" ? "營收毛利率" : "營收毛利額"}採用${side === "hq" ? "總部" : "督導"}（再點一次取消）`;

/* 表格高度撐滿、第二列表頭 sticky 位置 */
function fit() {
  const sc = wrap.value;
  if (!sc) return;
  // 用文件座標（含捲動量），頁面捲到哪都得到同一個高度
  const top = sc.getBoundingClientRect().top + window.scrollY;
  const reserve = props.focus ? 10 : window.innerWidth < 700 ? 24 : 64;
  sc.style.setProperty("--th", Math.max(window.innerWidth < 700 ? 360 : 300, window.innerHeight - top - reserve) + "px");
  const tr = table.value?.querySelector("thead tr") as HTMLElement | null;
  if (tr) table.value?.style.setProperty("--h1", tr.offsetHeight + "px");
}
let ro: ResizeObserver | undefined;
onMounted(() => {
  fit();
  window.addEventListener("resize", fit);
  document.addEventListener("fullscreenchange", fit);
  ro = new ResizeObserver(() => fit());
  ro.observe(document.body);
  if (table.value) ro.observe(table.value);
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", fit);
  document.removeEventListener("fullscreenchange", fit);
  ro?.disconnect();
});
watch(() => [props.columns, props.view, props.diff, props.focus, props.dense], () => nextTick(fit));
</script>

<template>
  <div class="pnl-mx" :class="{ dense }">
    <div ref="wrap" class="pnl-scroll" tabindex="0" :aria-label="`${periodLabel} 損益表，可左右上下捲動`">
      <table ref="table">
        <thead>
          <tr>
            <th class="f" :rowspan="view === 'cmp' ? 2 : 1">科目（{{ periodLabel }}）</th>
            <th v-for="c in columns" :key="c.key" :colspan="span" :class="colCls(c)">
              {{ c.label }}
              <span v-if="c.sup.marks.noSup > 0 && c.sup.marks.noSup >= c.sup.n && c.sup.n > 0" class="tag alert">無督導資料</span>
              <button
                v-if="canEdit && c.kind === 'store' && months.length === 1"
                type="button"
                class="pnl-edit"
                :aria-label="`補改 ${c.label} ${periodLabel}`"
                @click="emit('edit', c)"
              >
                補改
              </button>
            </th>
          </tr>
          <tr v-if="view === 'cmp'">
            <template v-for="c in columns" :key="c.key">
              <th :class="colCls(c)">督導</th>
              <th class="hq" :class="colCls(c)">總部</th>
              <th v-if="diff" :class="colCls(c)">差異</th>
            </template>
          </tr>
        </thead>
        <tbody>
          <template v-for="row in PNL_ROWS" :key="row.id">
            <tr v-if="row.kind === 'sec'" class="sec">
              <td class="f">{{ row.label }}</td>
              <td :colspan="columns.length * span"></td>
            </tr>
            <tr v-else-if="row.special === 'adopted'" v-show="view === 'cmp'" class="ind adopted">
              <td class="f">{{ row.label }}</td>
              <td
                v-for="c in columns"
                :key="c.key"
                :colspan="span"
                class="ad"
                :class="[colCls(c), { und: isUndecided(row.id, c.final) }, neg(row, c, 'final')]"
                :title="isUndecided(row.id, c.final) ? '毛利額或營收毛利率尚未點選' : undefined"
              >
                {{ adoptedText(c, row) }}
                <span v-for="t in cellTags(row.id, c.final, 'final')" :key="t.text" class="tag" :class="t.cls">{{ t.text }}</span>
              </td>
            </tr>
            <tr v-else :class="[row.kind, { ind: row.kind === 'ind' }]">
              <td class="f">
                {{ row.label }}<span v-if="view === 'cmp' && row.hq" class="dot" title="總部欄有值"> ●</span
                ><span v-if="view === 'cmp' && row.pick && canPick" class="hand"> 點單店格選定採用</span>
              </td>
              <template v-for="c in columns" :key="c.key">
                <template v-if="view === 'cmp'">
                  <td
                    :class="[
                      colCls(c),
                      { tc: row.template },
                      row.pick && pickable(row, c, 'sup') ? 'pick' : '',
                      selCls(row, c, 'sup'),
                      neg(row, c, 'sup'),
                    ]"
                    :data-pick="row.pick ? 'sup' : undefined"
                    :tabindex="row.pick && pickable(row, c, 'sup') ? 0 : undefined"
                    :role="row.pick && pickable(row, c, 'sup') ? 'button' : undefined"
                    :aria-pressed="row.pick && pickable(row, c, 'sup') ? selCls(row, c, 'sup') === 'sel' : undefined"
                    :title="row.pick && pickable(row, c, 'sup') ? pickTitle(row, 'sup') : undefined"
                    @click="onPick(row, c, 'sup')"
                    @keydown.enter.prevent="onPick(row, c, 'sup')"
                    @keydown.space.prevent="onPick(row, c, 'sup')"
                  >
                    {{ cellText(row, c, "sup") }}
                    <span v-for="t in tags(row, c, 'sup')" :key="t.text" class="tag" :class="t.cls">{{ t.text }}</span>
                  </td>
                  <td
                    class="hq"
                    :class="[
                      colCls(c),
                      row.pick && pickable(row, c, 'hq') ? 'pick' : '',
                      selCls(row, c, 'hq'),
                    ]"
                    :tabindex="row.pick && pickable(row, c, 'hq') ? 0 : undefined"
                    :role="row.pick && pickable(row, c, 'hq') ? 'button' : undefined"
                    :aria-pressed="row.pick && pickable(row, c, 'hq') ? selCls(row, c, 'hq') === 'sel' : undefined"
                    :title="row.pick && pickable(row, c, 'hq') ? pickTitle(row, 'hq') : undefined"
                    @click="onPick(row, c, 'hq')"
                    @keydown.enter.prevent="onPick(row, c, 'hq')"
                    @keydown.space.prevent="onPick(row, c, 'hq')"
                  >
                    <template v-if="row.hq">
                      {{ cellText(row, c, "hq") }}
                      <span v-for="t in tags(row, c, 'hq')" :key="t.text" class="tag" :class="t.cls">{{ t.text }}</span>
                    </template>
                  </td>
                  <td v-if="diff" :class="[colCls(c), diffCls(row, c)]">{{ diffText(row, c) }}</td>
                </template>
                <td
                  v-else
                  :class="[colCls(c), { tc: row.template, und: isUndecided(row.id, c.final) }, neg(row, c, 'final')]"
                  :title="isUndecided(row.id, c.final) ? '尚未點選，暫用督導數字' : undefined"
                >
                  {{ cellText(row, c, "final") }}
                  <span v-for="t in tags(row, c, 'final')" :key="t.text" class="tag" :class="t.cls">{{ t.text }}</span>
                </td>
              </template>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
    <div v-if="!focus" class="legend">
      <template v-if="view === 'cmp'">
        <span><i class="sw hqsw"></i>總部目標（只有 ● 列有值）</span>
        <span><i class="sw selsw"></i>✓ 已選定採用</span>
        <span>點單店的「營收毛利額」「營收毛利率」格即選定採用該邊（營業額不可點，由毛利額÷毛利率反推）；季、年檢視點單店一格＝該店該期間各月一起選；再點一次取消</span>
      </template>
      <span v-else>未點選的毛利額、營收毛利率暫用督導數字，營業額由毛利額÷毛利率反推，以灰色斜體顯示</span>
      <span><i class="sw tcsw"></i>統一費用範本</span>
    </div>
  </div>
</template>

<style scoped>
.pnl-mx {
  --hd: color-mix(in srgb, var(--primary) 14%, var(--surface));
  --sub: color-mix(in srgb, var(--primary) 7%, var(--surface));
  --hqbg: color-mix(in srgb, #2e6f8e 9%, var(--surface));
  --tcbg: color-mix(in srgb, #d9a400 10%, var(--surface));
  --selbg: #fff1c2;
  --selink: #7a4d00;
  --red: #c4271f;
  --grn: #11804a;
}
:root[data-theme="dark"] .pnl-mx {
  --selbg: #3a3110;
  --selink: #f1c36b;
  --red: #ff9b92;
  --grn: #6fd6a4;
}
.pnl-scroll {
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  height: var(--th, 60vh);
  background: var(--surface);
}
table {
  border-collapse: separate;
  border-spacing: 0;
  font-size: 13.5px;
  width: max-content;
  min-width: 100%;
}
.dense table {
  font-size: 12px;
}
th,
td {
  padding: 5px 9px;
  border-bottom: 1px solid var(--line);
  border-right: 1px solid var(--line);
  white-space: nowrap;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.dense th,
.dense td {
  padding: 2px 6px;
}
thead th {
  position: sticky;
  top: 0;
  background: var(--hd);
  color: var(--ink);
  font-weight: 600;
  z-index: 2;
  text-align: center;
  font-size: inherit;
}
thead tr:nth-child(2) th {
  top: var(--h1, 33px);
}
th.f,
td.f {
  position: sticky;
  left: 0;
  background: var(--surface);
  text-align: left;
  z-index: 1;
  min-width: 190px;
}
@media (max-width: 700px) {
  th.f,
  td.f {
    min-width: 118px;
    max-width: 130px;
    white-space: normal;
  }
}
thead th.f {
  z-index: 3;
  background: var(--hd);
}
tr.sec td {
  background: var(--sub);
  font-weight: 600;
}
tr.sec td.f {
  background: var(--sub);
}
tr.tot td {
  font-weight: 800;
  border-top: 2px solid var(--ink);
}
tr.ratio td,
tr.muted td {
  color: var(--muted);
}
tr.ind td.f {
  padding-left: 22px;
}
td.tc {
  background: var(--tcbg);
}
td.hq,
th.hq {
  background: var(--hqbg);
}
th.st,
td.st {
  font-weight: 600;
}
th.gt,
td.gt {
  font-weight: 800;
}
td.pick {
  cursor: pointer;
  position: relative;
}
td.pick:hover {
  outline: 2px dashed var(--primary);
  outline-offset: -2px;
}
td.sel {
  background: var(--selbg) !important;
  color: var(--selink) !important;
  outline: 2px solid #d08a00;
  outline-offset: -2px;
  font-weight: 700;
  position: relative;
}
td.sel::before {
  content: "✓";
  position: absolute;
  left: 4px;
  font-size: 11px;
}
td.part::before {
  content: "部分";
  position: absolute;
  left: 3px;
  top: 0;
  color: var(--selink);
  font-size: 10px;
}
td.ad {
  text-align: center;
}
td.und {
  color: var(--muted) !important;
  font-style: italic;
}
.neg {
  color: var(--red) !important;
}
.pos {
  color: var(--grn);
}
.tag {
  display: inline-block;
  font-size: 11px;
  line-height: 1.5;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid #b06f00;
  color: var(--selink);
  margin-left: 4px;
  font-weight: 500;
  font-style: normal;
}
.tag.info {
  border-color: var(--primary);
  color: var(--primary);
}
.tag.alert {
  border-color: var(--red);
  color: var(--red);
}
.dot {
  color: var(--primary);
  font-size: 10px;
}
.hand {
  color: var(--selink);
  font-size: 11px;
}
.pnl-edit {
  min-height: 24px;
  padding: 0 7px;
  margin-left: 6px;
  font-size: 11px;
  font-weight: 500;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  font-size: 12px;
  color: var(--muted);
  margin: 6px 2px 0;
}
.sw {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  vertical-align: -1px;
  margin-right: 4px;
  border: 1px solid var(--line);
}
.hqsw {
  background: var(--hqbg);
}
.selsw {
  background: var(--selbg);
  border-color: #d08a00;
}
.tcsw {
  background: var(--tcbg);
}
</style>
